/**
 * 插件自带的固定工作流脚本（不让模型临场写）。两轮子 agent 共用一个脚本：
 * 每项起一个子 agent，各按自己的 JSON Schema 交结果；同时最多 limit 个，多的排队（SPEC 4.1：dsh 默认同时最多 8 个子 agent）。
 * 怎么拆、给每个子 agent 什么输入、交上来以后怎么校验，都在插件代码里（labeling.ts、formatting.ts、stages.ts），脚本只管派。
 *
 * 脚本跑在 dsh-workflow-ptc 的 Node VM 里：纯 JavaScript、顶层 await、以 return 结尾；
 * 只有 agent() / parallel() / pipeline() / phase() / log() / args 这几个全局量。
 * agent() 只认 label、phase、schema、provider、model 五个选项（effort、agentType 等会被拒绝）。
 * 普通子 agent 失败时 agent() 返回 null；这里再兜一层 try，一项出错不连累同一个“工位”后面排队的项。
 */
import type { WorkflowMeta } from '@deepseek-ai/dsh-workflow'

/**
 * 一次 workflow 运行里同时最多几个子 agent。现在每个子 agent 单独一次运行（名额由会话的名额池统一分配，见 pool.ts），
 * 这个数只给旧的成批调用和脚本测试用。
 */
export const MAX_PARALLEL = 8

/** 宿主 maxActiveSubagents 读不到时按它的默认值 8（DSH-FACTS 5.4）。 */
export const DEFAULT_HOST_SUBAGENTS = 8
/** 名额池最多用几个：读入加拆格式约 16 个，宿主上限再高也不多开（网关压力）。 */
export const MAX_SLOTS = 16

/** 脚本每交回一项就用 log 发一行带这个前缀的 JSON（{ i, value }）：一步的预算用完时，已经交了的照用。 */
export const RESULT_MARK = '@@nlfm-result '

/**
 * 子 agent 的预算（毫秒），从它真正开始（领到名额）算，排队不算。
 * - format 是拆格式这一段的总预算（含返工），从拆格式第一个子 agent 真正开始算。依据：formal-20261118-0630 拆格式子 agent 第一次 120–460 秒、
 *   返工约 120 秒，8 分钟内交齐；W15 的 480 秒是从准备段开始算、被读入的排队吃掉的，W15b 放到 15 分钟后一篇总时长超 30 分钟。
 *   v3-p12-20261119-0127（8.5 分钟）同样的提示，网关慢了约 1.7 倍：「页面和正文」第一次 443–509 秒、「封面和声明」386–509 秒，
 *   到点被撤下的 3 个都在这两个部位。预算放到 10 分钟，「页面和正文」另拆成三份（stages.ts 的 formatUnits）；
 *   循环的截止按墙钟算，准备段多用的从循环里扣，总时长不变。
 * - 其余是每个子 agent 的上限；排版循环里还受循环的截止时间约束。
 */
export const STEP_BUDGET_MS: Record<'read' | 'format' | 'label' | 'build' | 'selftest' | 'recognize' | 'content' | 'check' | 'fonts', number> = {
  fonts: 60_000,
  read: 3 * 60_000,
  format: 10 * 60_000,
  label: 4 * 60_000,
  content: 4 * 60_000,
  build: 5 * 60_000,
  selftest: 4 * 60_000,
  recognize: 6 * 60_000,
  /** 只帮我查交来的是 Word：按部位对照样式。 */
  check: 7 * 60_000,
}

/** 宿主对单次工具调用有20分钟硬超时；单次 nlfm_prepare / nlfm_loop 墙钟预算封顶在16.5分钟内安全收尾返回。 */
export const MAX_TOOL_CALL_MS = 16.5 * 60_000

/** 一篇论文的总用时目标（毫秒）。排版循环的截止 = 循环开始 + 30 分钟 − 准备段实际用时 − 留给排版员模型和交付的时间。 */
export const TOTAL_BUDGET_MS = 30 * 60_000
/**
 * 一键排完：循环截止（从准备段开始按墙钟算）之后还要留的时间：循环结束到排版员调交付、交付、最后回一句话，再加余量。
 * 依据：v3-p12-20261119-0127 四篇一键排完总用时减三段工具用时 26–30 秒，有一例排版员在两段之间想了 190 秒。
 */
export const MODEL_RESERVE_MS = 2.5 * 60_000
/** 循环至少给多少（准备段超时很多时也要排出一版）。 */
export const MIN_LOOP_MS = 6 * 60_000
/** 循环最多几轮“查证并改 → 统一重排”。 */
export const MAX_LOOP_ROUNDS = 2
/** 一轮查证并改至少要留给子 agent 的时间；不够就不再开新的一轮。 */
export const MIN_FIX_MS = 2.5 * 60_000
/** 排版、自测按剩下的时间给预算时的下限（毫秒）。 */
export const MIN_STEP_BUDGET_MS = { build: 5 * 60_000, selftest: 3 * 60_000 } as const

/**
 * 排版、自测这一步的预算：总预算减去别的步实际用掉的时间（agents.json 各步的 ms），不低于下限。
 * used 是别的步的用时；前面的步快，后面的步就多给（返工环一次就要几分钟）。
 */
export function remainingBudget(step: keyof typeof MIN_STEP_BUDGET_MS, used: number): number {
  return Math.max(MIN_STEP_BUDGET_MS[step], TOTAL_BUDGET_MS - Math.max(0, used))
}

/** 交给脚本的一项。 */
export interface FanoutTask {
  /** 条子 id（论文的部分、格式的部位）。 */
  readonly id: string
  /** 子 agent 的标签（进度事件里带着它，用来对回条子）。同一次运行里不重复。 */
  readonly label: string
  readonly prompt: string
  /** 结构化结果的 schema（dsh-tools 的 JSON Schema 子集）。 */
  readonly schema: Record<string, unknown>
}

export interface FanoutArgs {
  readonly tasks: readonly FanoutTask[]
  readonly limit: number
  readonly phase: string
  readonly model?: string
}

/** 两轮各自的 meta（只用于展示；phases 的 title 和脚本里 phase() 的字符串对应）。 */
export const ROUND_META: Record<'read' | 'format' | 'label' | 'build' | 'selftest' | 'recognize' | 'content' | 'check' | 'fonts' | 'prepare' | 'loop' | 'deliver', WorkflowMeta> = {
  fonts: { name: 'nlfm-fonts', description: '自动查找本机可用字体文件。', phases: [{ title: '派活', detail: '只读搜索常见目录中的字库文件' }, { title: '收齐', detail: '校验字库表并写入本机缓存' }] },
  prepare: { name: 'nlfm-prepare', description: '第三版第一段：读入和拆格式并行。', phases: [{ title: '并行准备', detail: '读入论文和拆格式同时进行' }, { title: '准备完成', detail: '合并并校对准备结果' }] },
  loop: { name: 'nlfm-loop', description: '第三版第二段：认结构、排版、量测和按部位返工循环。', phases: [{ title: '排版循环', detail: '认结构、排版、量测、按部位返工' }, { title: '循环完成', detail: '保留最后一次重排的成品' }] },
  deliver: { name: 'nlfm-deliver', description: '第三版第三段：交付最后一次重排的产物。', phases: [{ title: '导出', detail: '导出 PDF 和 Word' }, { title: '交付完成', detail: '写交付说明' }] },
  read: { name: 'nlfm-read', description: '第二版第一步：并发核对读入内容。', phases: [{ title: '派活', detail: '按论文段落核对原稿' }, { title: '收齐', detail: '代码校验' }] },
  format: {
    name: 'nlfm-format',
    description: '第一轮：规范原文和范文的量测数值按部位拆给子 agent，各交这个部位的格式项。',
    phases: [{ title: '派活', detail: '每个部位一个子 agent' }, { title: '收齐', detail: '代码校验' }],
  },
  content: {
    name: 'nlfm-content',
    description: '第二轮：论文按部分拆给子 agent，各交这一部分每个块的角色（块 id → 角色），不回传文字。',
    phases: [{ title: '派活', detail: '每个部分一个子 agent' }, { title: '收齐', detail: '代码校验' }],
  },
  label: { name: 'nlfm-label', description: '第二版第三步：并发识别论文结构。', phases: [{ title: '派活', detail: '按论文部分识别' }, { title: '收齐', detail: '代码校验' }] },
  build: { name: 'nlfm-build', description: '第二版第四步：并发处理排版问题。', phases: [{ title: '派活', detail: '按问题部位修复' }, { title: '收齐', detail: '重新排版' }] },
  selftest: { name: 'nlfm-selftest', description: '第二版第五步：并发按部位自测。', phases: [{ title: '派活', detail: '按部位核对' }, { title: '收齐', detail: '汇总自测' }] },
  check: { name: 'nlfm-check-word', description: '只帮我查：并发按部位对照 Word 的实际样式和格式清单。', phases: [{ title: '派活', detail: '按部位对照' }, { title: '收齐', detail: '代码汇总' }] },
  recognize: { name: 'nlfm-recognize', description: '只帮我查：并发识别 PDF 行的部位。', phases: [{ title: '派活', detail: '按页识别' }, { title: '收齐', detail: '代码校验' }] },
}

/** 脚本正文。args = FanoutArgs；返回 { results }，和 tasks 一一对应，子 agent 没交结果的是 null。 */
export const FANOUT_SCRIPT = String.raw`
// 第三版阶段提示名：prepare / loop / deliver 的宿主事件由工具触发；子批次仍沿用下面的“派活/收齐”。
// phase('并行准备'); phase('准备完成'); phase('排版循环'); phase('循环完成'); phase('导出'); phase('交付完成')
phase('派活')
const tasks = args.tasks
const limit = Math.max(1, Math.min(args.limit || 1, tasks.length))
log('共 ' + tasks.length + ' 项，同时最多 ' + limit + ' 个')
const results = tasks.map(() => null)
let next = 0
const worker = async () => {
  while (next < tasks.length) {
    const i = next++
    const t = tasks[i]
    try {
      results[i] = await agent(t.prompt, { label: t.label, phase: args.phase, schema: t.schema, ...(args.model ? { model: args.model } : {}) })
      if (results[i] !== null && results[i] !== undefined) log('${RESULT_MARK}' + JSON.stringify({ i, value: results[i] }))
    } catch (err) {
      results[i] = null
      log(t.label + ' 出错：' + String(err && err.message || err))
    }
  }
}
await parallel(Array.from({ length: limit }, () => worker))
phase('收齐')
log('交回 ' + results.filter((r) => r !== null).length + ' / ' + tasks.length)
return { results }
`
