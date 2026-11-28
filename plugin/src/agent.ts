/**
 * 排版员 agent：挂在三个 agent preset（nlfm-auto / nlfm-step / nlfm-check）里，每个会话一份。
 * 工具只是薄壳，流程在 stages.ts：
 *   三个功能都通过 nlfm_prepare → nlfm_loop → nlfm_deliver 三段工具；一步步来只在三段之间停下
 *   旧阶段工具仍在源码里给历史会话兼容，但不再放进排版员的工具清单
 *   三个功能都有 nlfm_decide：记下用户对“要你定的事”的选择、封面栏目值（cover），以及用户要求修改的格式项（edits）
 * 工具返回给模型的是摘要（数量、不通过的项、要问的事），不把论文的文字塞回对话。
 *
 * 子 agent（workflow 起的）和排版员共用同一个 preset：默认看到排版员的全部工具和提示词。
 * 这里在 agent/created 时识别子 agent，按名字屏蔽继承来的工具（只留 structured_output），提示词换成子 agent 用的一段。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import { defineTool, type ToolDefinition, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-workflow'
/** 纯 JSON 值（同 @deepseek-ai/dsh-util-values 的 JsonValue）。 */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
import z from '@deepseek-ai/schemastery'
import { chmod, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join } from 'node:path'
import type { ProgressBus } from './progress.ts'
import { initialState } from './rounds.ts'
import { extOf, PAPER_EXTS as PAPER_EXTS_OF, SAMPLE_EXTS, SPEC_EXTS } from './intake.ts'
import { type BoundInputs, boundFromEnv, combineFormatSpecs, formatFilesProblem } from './inputs.ts'
import { hydrateStateFromDir } from './index.ts'
import { alignAgentRequestIfDefaultOfficialBroken, resolveAlignedRouteIfDefaultOfficialBroken } from './model-preflight.ts'
import { loadSearchedCandidate, markSearchedCandidateConfirmed, resolveSearchedSpecForPrepare, SEARCH_ASK_ID, searchFormatSpec } from './search-format.ts'
import { type Intake, type IntakeFile, MODE_LABELS, MODE_TOOLS, MODES, type Mode, PROGRESS_SERVICE, type SessionState, STATE_SERVICE, TOOL, type ToolName } from './shared.ts'
import {
  buildPaper, builtinProfiles, checkOnly, checkWord, chooseFormat, type CompanionFile, decide, deliver, ensureSelftest, type Fanout, FILES, type FormatRecord, honestOf, labelParts, load, openAsks, type PaperInput, prepare, readPaper, recognizePdf, runAuto, selfTest, setCover, setQuickFix, type Work, typesetLoop,
} from './stages.ts'
import { type CheckReport, engine, engineRoot, type Profile } from './engine.ts'
import type { StateStore } from './state.ts'
import { recordUserEdits } from './useredit.ts'
import { DEFAULT_HOST_SUBAGENTS, FANOUT_SCRIPT, MAX_SLOTS, ROUND_META } from './workflow.ts'
import { type ChildFailure, pooledFanout, type RunOne } from './fanout.ts'
import { SlotPool } from './pool.ts'

export const name = 'nlfm-agent'
export const inject = ['tools', 'systemPrompt', 'workflowEngine', PROGRESS_SERVICE, STATE_SERVICE]

export interface Config {
  mode: Mode
  childTools: 'none' | 'inherit'
  childModel: string
  reasoningEffort: string
  childReasoningEffort?: string
  hideHostTools: boolean
  fonts: string
  profile: string
  allTools: boolean
}

export const Config: z<Config> = z.object({
  mode: z.union(MODES.map((m) => z.const(m)) as [z<'auto'>, z<'step'>, z<'check'>]).default('auto').description('这个 preset 对应的功能。'),
  childTools: z.union([z.const('none'), z.const('inherit')]).default('inherit').description('workflow 子 agent 使用工作目录工具；workflow 类工具仍会被屏蔽。'),
  childModel: z.string().default('').description('子 agent 用的模型（agent() 的 model 选项）；留空继承排版员的模型。注意：换了模型的子 agent 不再继承推理强度，回落到适配器默认（DeepSeek 是 high），要配合 reasoningEffort。'),
  reasoningEffort: z.string().default('').description('非空时，本作用域内每个 agent（排版员和它的子 agent）的每次请求都强制用这个推理强度（agent/request 瀑布）。'),
  childReasoningEffort: z.string().default('').description('非空时覆盖子 agent 的推理强度；留空时若父会话为 max，子 agent 自动降为 low 以免多轮工具调用消耗巨额思考 Token。'),
  hideHostTools: z.boolean().default(true).description('排版员看不到宿主全局注册的工具（按名字屏蔽）。'),
  fonts: z.string().default('').description('字体目录；留空读环境变量 NLFM_FONTS。'),
  profile: z.string().default('').description('内置档案的 id；留空时按用户说的学校选，用户没说就从论文上认，认不出来问用户。不默认任何学校。'),
  allTools: z.boolean().default(false).description('无界面入口启用全部阶段工具，由任务提示选择当前功能。'),
})

/** 与 dsh-system-prompt 的 PERSONA_PREFIX_SECTION 同名：在 preset 作用域里顶替部署级人设。 */
const PERSONA_SECTION = 'deployment:persona-prefix'
/** 子 agent 提交结构化结果的工具（dsh-subagent/structured.ts），注册在子 agent 自己那一层，restrict 不会动它。 */
const STRUCTURED_OUTPUT_TOOL = 'structured_output'
/** 子 agent 按 schema 返回时 dsh 会给它这个工具；PTC 模式的 run_code 是保留名，restrict 会报错。 */
const RESERVED = new Set([STRUCTURED_OUTPUT_TOOL, 'run_code'])
const PAPER_EXTS = PAPER_EXTS_OF.auto
const PDF_EXTS = PAPER_EXTS_OF.check

export function isChildAgent(scope: unknown): boolean {
  const header = (scope as { session?: { header?: { origin?: string; delegationDepth?: number } } } | undefined)?.session?.header
  return header?.origin === 'subagent' || (header?.delegationDepth ?? 0) > 0
}

/**
 * 子会话对话出错结束时模型服务回的报错：最后一个 turn/end 的 reason（kind error）里的 error（message、code、status）。
 */
export function failureOfEvents(events: readonly unknown[] | undefined): ChildFailure | undefined {
  if (!events) return undefined
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i] as { type?: string; data?: { reason?: { kind?: string; error?: { message?: unknown; code?: unknown; status?: unknown } } } }
    if (e?.type !== 'turn/end') continue
    const r = e.data?.reason
    if (r?.kind !== 'error' || !r.error) return undefined
    const message = typeof r.error.message === 'string' ? r.error.message : JSON.stringify(r.error.message ?? '')
    return { message, ...(typeof r.error.code === 'string' ? { code: r.error.code } : {}), ...(typeof r.error.status === 'number' ? { status: r.error.status } : {}) }
  }
  return undefined
}

const COMMON = [
  '你不自己拆格式、不自己排版、不改论文的任何一个字；量格式、排版、验收都由工具里的代码完成，过没过由量出来的结果定。你只调用工具、汇总结果、把必须由用户定的事拿给用户。',
  '只照工具返回的结果说，不编造数字，不猜原因，不复述论文的内容。说话像朋友，简短自然，讲普通研究生一眼看懂的人话，严禁出现内部术语（如对照表、slot、twips、预算内没交、规则兜底），严禁在中英文和数字之间加空格（写“第3页”“PDF文件”“10项”“Word文档”）。不用表格，不贴文件路径（回复下方会自动附带可一键下载的交付卡片，右边「排版」面板顶部也有显眼的下载PDF和下载Word按钮）。',
  '工具报错时，把错误用一句话如实告诉用户，说清卡在哪一步；不要自己换别的办法，也不要编造接口或怪罪用户操作。',
  '工具结果里有 selfCheck 或 summary 时，三类项数（按规范核对通过、按通行做法、需要你复核）严格照工具返回的一份数字说，绝不自己另算另一套总数。',
  '工具结果里的 warnings 是排版引擎的其余提醒，挑要紧的用人话告诉用户，面板上也会列出来。',
  '排版的工具结果里另有四样，面板上都单独列着，你只用一两句话点到：review 是要用户看一眼的事（说第几页、哪一栏、怎么了）；cover 是封面上的栏（只有当 cover.panelEditable 为 true 时，fromPaper 是从原稿封面上认出来的、请用户在面板上看一眼对不对，empty 是还空着的，用户可以在面板上填好点“按新的封面重排”或在对话里告诉你；当 cover.panelEditable 为 false 时，封面照原稿排且右侧面板没有封面输入框，严禁让用户去面板填封面或点“按新的封面重排”）；notTypeset 是原稿里没有照排的块（封面、声明按学校模板重新生成的说一句就行，lostFromPdf 大于0的要说清成品PDF里少了这几块）；notRead 大于0时一定要告诉用户“原稿里有几处没读进来，成品里没有”，请他在面板上看是哪几处。这几样只照数量和原因说，不复述论文的文字，不问用户封面上填的是什么值。',
  '拆格式时不向用户要磅值、基线位置、页眉线粗细这类数值，也不要用户补交范文或解释规范：范文能量的由代码直接写入，规范没写的由代码按通行做法补齐，拆格式的结果只核对排版必需项齐不齐。missingForTypeset 不为空说明排不出来，如实告诉用户缺哪几项，不要硬往下排。',
  '拆格式的结果里有 unsure 时，要用户定的照 asks 一次列出来；unsureNotes 是拿不准但只有一种取法的，用一句话告诉用户现在按哪种处理。',
  `若准备段或循环返回的 asks 含 spec-supplement（规范引用了未上传的外部封面或声明附件），不要自行中断当前流程，如实告知用户；若用户选择让排版员联网补齐，再调用 ${TOOL.search}（传 supplement: true），等用户确认后再重跑准备、排版循环和交付。`,
  `若 asks 中包含引文体例转换（struct-citations）或混合编号统一（struct-numbering），或者用户要求补录英文题目/英文摘要、精简中文关键词、一键清理正文非正式表情符号，通过 ${TOOL.decide}（choices 或 quickFix）落地并重排；用户未确认前绝不擅自改写引文或编号。`,
]

/** 内置档案的 id 和名字（引擎的 BUILTIN_PROFILES）。 */
export interface ProfileInfo {
  id: string
  name: string
}

/** 用哪所学校的格式：内置档案读引擎的 BUILTIN_PROFILES，不默认任何学校（SPEC 3.4）。 */
function profileRule(profiles: readonly ProfileInfo[], tool: string, where: string): string {
  const list = profiles.length ? profiles.map((p) => `${p.name}（${p.id}）`).join('、') : '（引擎还没加载，清单见工具报错）'
  return [
    `内置的格式有：${list}。`,
    `用户说了内置学校（或者档案id），调用 ${tool} 时把对应的id放进 profile；若用户要求的学校或期刊不在内置清单里、且没有上传格式文件（比如用户请排版员上网搜某校或某期刊格式要求，或新会话页交代先搜索官方格式规定），先调用 ${TOOL.search} 上网检索官方格式规定，把搜到的名称、来源链接和核心格式要求列给用户确认，等用户明确确认后再调用 ${tool}！绝不在用户确认前直接开排。`,
    `用户既没传格式文件也没说学校时，不带 profile 调用 ${tool}，工具会按${where}上的校名认内置格式；认不出来时问用户是要你帮他上网搜该校规定，还是他自己传一份格式文件，不要替用户默认任何一所学校。`,
  ].join('')
}

/** 用户在新会话页的两个位置交了文件时，排版员怎么做。 */
function intakeRule(tool: string): string {
  return `用户可能是在新会话页的两个位置交的文件（论文和格式要求，或在格式要求里选了内置学校）：若消息写明按已知格式排且不是让搜索，直接调用 ${tool}，不用带 file、profile、spec、sample；若消息写明请先帮我搜索官方格式规范并列出规范来源和主要要求确认，必须先调用 ${TOOL.search}，展示来源与要点等用户确认后再调用 ${tool}。`
}

export function typesetterPrompt(mode: Mode, profiles: readonly ProfileInfo[] = []): string {
  const head = `你是论文排版工作台里的「排版员」，当前功能：${MODE_LABELS[mode]}。若用户想换别的功能，提醒他点左上角新建会话重选功能。`
  if (mode === 'auto') {
    return [
      head, ...COMMON,
      profileRule(profiles, TOOL.prepare, '论文封面和声明'),
      intakeRule(TOOL.prepare),
      `一键排完按三段自动走：先调用 ${TOOL.prepare}（读入和拆格式并发），再调用 ${TOOL.loop}（认结构、排整本、逐项量、按部位返工循环），最后调用 ${TOOL.deliver}（导出最后一轮PDF和Word）。`,
      `用户给了学校的格式规范或模板（还可能有范文），而且学校不在内置的格式里时，把 spec（和 sample）带给 ${TOOL.prepare}。`,
      '工具返回后，用三五句话说结果：排了多少页；按规范核对通过几项、规范没写按通行做法排几项、需要你复核几项（提醒用户在右边面板「需要你复核」里逐项点页码核对，并在面板顶部点「下载PDF」「下载Word」存到本地）；要用户看的事、封面上空着的栏、原稿里没读进来的（照上面说的点到）；哪些事要用户定（照 asks 列出来，告诉用户可以在右边面板里点选，也可以直接回复）。',
      `用户对要定的事做了选择、填了封面栏目，或在对话里提出修改某条格式项（如正文字号、标题对齐、行距、页边距），必须调用 ${TOOL.decide}（带 choices、cover 或 edits）真实落地修改；绝不口头答应却不调工具，也绝不骗用户去点不能改的地方。需要重排但 ${TOOL.decide} 返回 rebuild 为 true 且还没自动重排时调用 ${TOOL.loop}；若 ${TOOL.decide} 已完成重排（rebuilt 为 true），确认后直接调用 ${TOOL.deliver} 重新交付。`,
      '没找到论文时，请用户把文件作为附件发过来。',
    ].join('\n')
  }
  if (mode === 'step') {
    return [
      head, ...COMMON,
      profileRule(profiles, TOOL.prepare, '论文封面和声明'),
      `用户可能是在新会话页的两个位置交的文件（“论文”和“格式要求”，或者在“格式要求”里选了学校），消息里会写明哪个文件是什么：这些已经记在会话里，调用 ${TOOL.prepare} 时不用带 file、profile、spec、sample，也不用再问用户学校。`,
      '一步步来只停三处。每段做完先用两三句话说结果，问用户要不要改格式或封面、可不可以往下走；用户明确确认后再调下一段：',
      `1. ${TOOL.prepare} 准备：读入论文和拆格式并发。做完停下给用户看格式清单和要定的事（告诉用户在右边面板每条格式项右边点「改」就能改，也可以直接在对话里说出想改哪一项）。`,
      `2. ${TOOL.loop} 排版循环，分两次调：第一次认结构、排第一遍、逐项量和核对文字，排完第一遍停下（结果里 paused 为 true）给用户看页面，用户可以改格式项、结构、封面；用户确认后再调一次 ${TOOL.loop}，按部位派帮手查证并修改、代码统一重排，跑完停下等用户做交付前最后确认。`,
      `3. 交付前停下：说清最后一版的结果，用户确认后调用 ${TOOL.deliver} 导出最后一轮PDF和Word（提醒用户在面板顶部或交付卡片点「下载PDF」「下载Word」保存到本地）。`,
      `无论停在哪一处，只要用户在对话里要求修改格式项（例如“把正文字号改成五号”“章标题改成左对齐”“行距改成20磅”）、选了要定的事或给了封面信息，你必须立刻调用 ${TOOL.decide}（把格式修改放进 edits，choices 没选时传空数组 []）真实写入会话档案！严禁口头说改不了、严禁让用户自己去点只读文字、严禁不调工具就假装已改。若停在第3处（交付前）调用 ${TOOL.decide}，它会自动按新格式重排（返回 rebuilt: true），说清重排后的页数与结果，用户确认后调 ${TOOL.deliver}；若停在第1处或第2处，${TOOL.decide} 记下后等用户点头调 ${TOOL.loop} 就会按新格式排。`,
      `第2段的结果里要用户看的事、封面上的栏、原稿里没读进来的，照上面说的点到。`,
    ].join('\n')
  }
  return [
    head, ...COMMON,
    profileRule(profiles, TOOL.prepare, 'PDF或Word前几页'),
    intakeRule(TOOL.prepare),
    `只帮我查收排好的PDF或Word（docx）论文，也按三段走：${TOOL.prepare} 准备输入并拆格式；${TOOL.loop} 逐项测量PDF或逐节逐样式核对Word；${TOOL.deliver} 交付检查报告与复核清单。全程绝不改动用户的文件，也不要把“核对/检查”说成“排版”。`,
    '工具返回后，用三五句话说：格式按什么查的（结果里的 profileName）、按规范核对通过几项、规范没写按通用标准核对几项、哪几项不符（说是哪一项、在第几页或第几节第几段）、需要复核或Word源文件里看不出来的几项（提醒用户在右边面板直接看完整可读报告，也可点「下载检查报告」）；有“规范和范文不一样”要定的事（asks）就列出来，告诉用户可以在右边面板里点选。',
    `用户对要定的事做了选择（面板点选会自动发来一句话），调用 ${TOOL.decide} 记下；需要重查时重新调用 ${TOOL.loop}。`,
  ].join('\n')
}

export const CHILD_PROMPT = [
  '你是被排版员派出的帮手，只做任务里写明的那一件事，不要调用任务没要求的工具，不要改写或复述论文的文字。',
  '你有一个工作目录。可以在其中运行 bash、读写文件、调用 nlfm；工作目录之外只读引擎和本次交来的输入。不要启动 workflow、agent 或其他委派工具。',
  '工具包说明已经附在任务里，不用再去读 TOOLKIT.md，也不要浏览、搜索仓库（不读 SPEC.md、plugin/、engine/src、qa/、research/）；任务里写明了要读哪几个文件、交什么。需要自定义版式时可以写 CSS、HTML 或脚本，并把结果写回会话目录。',
  '有 structured_output 工具时，最终结果必须通过调用它提交，参数严格符合它的 schema；不要用普通文字作答。',
].join('\n')

function childTaskPrompt(cwd: string, task: string): string {
  return [CHILD_PROMPT, `工作目录：${cwd}`, `工具包命令：${join(cwd, 'nlfm')}`, '', task].join('\n')
}

interface TurnBoundary { openTurnStartSeq: number | null; lastTurn: number }
interface Projections { stateOf(session: unknown, key: string): unknown }
interface WorkingDirectory { ensure(agent: Agent, signal?: AbortSignal): Promise<string> }
interface Attachments { fileHostPath(ref: unknown): string | undefined }
interface SessionTitle { rename(session: unknown, title: string): unknown }

async function ensureReworkDir(w: Work): Promise<string> {
  const dir = join(w.dir, 'rework')
  await import('node:fs/promises').then(({ mkdir }) => mkdir(dir, { recursive: true }))
  return dir
}

/** 工具结果统一渲染成 JSON 文本给模型看。 */
const jsonOutput = {
  schema: { type: 'json' },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: JSON.stringify(value, null, 1) }],
} as const

/** 工具的返回值要是纯 JSON：过一遍 JSON，顺手去掉 undefined。 */
const asJson = (value: unknown): JsonValue => JSON.parse(JSON.stringify(value ?? null)) as JsonValue

/** 本会话里用户发来的文件附件（user/message 的 file 块），按发来的先后。id 是附件 id（文件字节的 sha256），msg 是第几条用户消息。 */
export function sessionFileAttachments(events: readonly { type: string; data?: unknown }[]): { name: string; bytes: number; id: string; msg: number; ref: unknown }[] {
  const out: { name: string; bytes: number; id: string; msg: number; ref: unknown }[] = []
  let msg = 0
  for (const event of events) {
    if (event.type !== 'user/message') continue
    msg += 1
    const message = event.data as UserMessage | undefined
    for (const block of message?.content ?? []) {
      if (block.type === 'file') out.push({ name: block.attachment.name, bytes: block.attachment.bytes, id: String(block.attachment.attachmentId), msg, ref: block.attachment })
    }
  }
  return out
}

/** 定下来的格式来源：内置档案，或规范、范文与多份配套原件（宿主路径和给人看的原名）。 */
export interface FormatChoice {
  profile?: string
  spec?: string
  sample?: string
  specName?: string
  sampleName?: string
  sameAllowed?: boolean
  companionFiles?: CompanionFile[]
}

/** 会话里的一个附件（带宿主路径）。 */
export interface Upload { name: string; path: string; id: string; msg: number }

/**
 * 交件区记下的文件，在会话附件里按附件 id 找（只认真发进了这个会话的）。
 * 交件之后用户又在对话里发了同类的新文件（exts），用最新的那份：用户在对话里换了文件。
 */
export function fromIntake(file: IntakeFile | undefined, ups: readonly Upload[], exts: readonly string[]): Upload | undefined {
  if (!file) return undefined
  const at = ups.findLast((u) => u.id === file.attachmentId)
  if (!at) return undefined
  return ups.filter((u) => u.msg > at.msg && exts.includes(extOf(u.name))).at(-1) ?? at
}

/** 交件区里的格式文件（规范、模板、范文）的宿主路径；交件之后用户在对话里给了规范（spec 参数）时不用。 */
export function intakeFormat(intake: Intake | undefined, ups: readonly Upload[]): { spec?: string; template?: string; sample?: string } {
  const spec = intake?.spec ? ups.findLast((u) => u.id === intake.spec!.attachmentId) : undefined
  const template = intake?.template ? ups.findLast((u) => u.id === intake.template!.attachmentId) : undefined
  const sample = intake?.sample ? ups.findLast((u) => u.id === intake.sample!.attachmentId) : undefined
  return {
    ...(spec ? { spec: spec.path } : {}),
    ...(template ? { template: template.path } : {}),
    ...(sample ? { sample: sample.path } : {}),
  }
}

export function apply(ctx: Context, config: Config): void {
  const bus = ctx.get(PROGRESS_SERVICE) as ProgressBus
  const store = ctx.get(STATE_SERVICE) as StateStore
  const getOptionalSvc = <T>(serviceName: string): T | undefined => {
    try {
      return (ctx as unknown as { get?: (k: string) => unknown }).get?.(serviceName) as T | undefined
    } catch {
      return undefined
    }
  }

  /**
   * 兼容不同 dsh 版本获取会话工作目录：
   * - dsh >= 0.2.1-rc.1 提供宿主 `workingDirectory` 服务；
   * - dsh 0.2.0.x 无 `workingDirectory` 服务（若写进静态 inject 会令 preset 卡在 waiting for workingDirectory），回退读 session.header.cwd 或进程目录。
   */
  async function resolveAgentCwd(agent: Agent, signal?: AbortSignal): Promise<string> {
    const wd = getOptionalSvc<WorkingDirectory>('workingDirectory')
    if (wd && typeof wd.ensure === 'function') {
      return wd.ensure(agent, signal)
    }
    const proj = getOptionalSvc<Projections>('sessionProjections')
    const projected = (() => {
      try {
        return proj?.stateOf?.(agent.session, 'workingDirectory')
      } catch {
        return undefined
      }
    })()
    const header = (agent.session as unknown as { header?: { cwd?: string; workingDirectory?: string } })?.header
    for (const cand of [projected, header?.cwd, header?.workingDirectory]) {
      if (typeof cand === 'string' && isAbsolute(cand) && (await stat(cand).catch(() => undefined))?.isDirectory()) {
        return cand
      }
    }
    return process.cwd()
  }

  let profiles: readonly ProfileInfo[] = []
  engine().then((e) => {
    profiles = builtinProfiles(e)
  }, () => {})

  const persona = {
    order: ctx.systemPrompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX'),
    text: (context: { scope?: object }) => (isChildAgent(context.scope) ? CHILD_PROMPT : typesetterPrompt(config.mode, profiles)),
    interpolate: false,
    complete: true,
  }
  ctx.effect(() => {
    try {
      return ctx.systemPrompt.section({ name: PERSONA_SECTION, ...persona })
    } catch {
      return ctx.systemPrompt.section({ name: 'nlfm:persona', ...persona })
    }
  }, 'nlfm: persona')

  const ours = new Set<string>(Object.values(TOOL))
  const hostTools = ctx.tools.schemas().map((t) => t.name).filter((n) => !ours.has(n) && !RESERVED.has(n))

  const explicitChildEffort = config.childReasoningEffort || process.env.NLFM_CHILD_EFFORT || ''
  // 旧版 DSH（无 agent.model.select）才走 agent/request 瀑布流回退；DSH 0.2.2+ 在 agent/created 里用 agent.model.select()，绝不在 step preparation 之后修改 provider/model/reasoningEffort
  ctx.on('agent/request', async (payload, next) => {
    const rawReq = await next()
    const agentObj = (payload as { agent?: unknown } | undefined)?.agent
    const hasModelSelect = typeof (agentObj as { model?: { select?: unknown } } | undefined)?.model?.select === 'function'
    if (hasModelSelect) return rawReq
    const req = await alignAgentRequestIfDefaultOfficialBroken(ctx, agentObj, rawReq)
    const baseEffort = config.reasoningEffort || (req as { reasoningEffort?: string }).reasoningEffort || ''
    const child = isChildAgent(agentObj)
    if (child) {
      if (explicitChildEffort) return { ...req, reasoningEffort: explicitChildEffort as never }
      if (baseEffort === 'max') return { ...req, reasoningEffort: 'low' as never }
    }
    if (config.reasoningEffort) return { ...req, reasoningEffort: config.reasoningEffort as never }
    return req
  })

  /** 这个会话的工作环境：会话自己的子目录、会话状态、派子 agent 的办法。 */
  async function workOf(exec: ToolExecution): Promise<{ w: Work; agent: Agent; cwd: string }> {
    const agent = exec.agent as Agent | undefined
    if (!agent) throw new Error('要在agent会话里调用')
    if (isChildAgent(agent)) throw new Error('子agent不能用排版员的工具')
    const session = String(agent.session.id)
    const cwd = await resolveAgentCwd(agent, exec.signal)
    const dir = join(cwd, '.nlfm', session)
    const nlfm = join(cwd, 'nlfm')
    const autoFonts = join(dir, 'auto-fonts')
    const engineCli = join(engineRoot(), 'bin/nlfm')
    await writeFile(
      nlfm,
      `#!/usr/bin/env sh\nif [ -z "\${NLFM_FONTS:-}" ] && [ -d "${autoFonts}" ]; then\n  export NLFM_FONTS="${autoFonts}"\nfi\nexec node "${engineCli}" "$@"\n`,
      { mode: 0o755 },
    ).catch(() => undefined)
    await chmod(nlfm, 0o755).catch(() => undefined)
    if (process.platform === 'win32') {
      await writeFile(
        `${nlfm}.cmd`,
        `@echo off\r\nif "%NLFM_FONTS%"=="" if exist "${autoFonts}" set "NLFM_FONTS=${autoFonts}"\r\nnode "${engineCli}" %*\r\n`,
      ).catch(() => undefined)
    }
    store.setDir(session, dir)
    const existing = store.get(session)
    if (!existing) {
      const saved = await load<SessionState>({ dir }, FILES.state)
      store.apply(session, { op: 'replace', state: saved && saved.mode === config.mode ? saved : initialState(session, config.mode) })
    } else if (existing.mode !== config.mode && existing.step === 'intake') {
      const aligned = initialState(session, config.mode)
      store.apply(session, { op: 'replace', state: existing.intake ? { ...aligned, intake: existing.intake } : aligned })
    }
    const w: Work = {
      session,
      mode: config.mode,
      dir,
      ...(config.fonts ? { fonts: config.fonts } : {}),
      state: {
        get: () => store.get(session)!,
        apply: (patch) => store.apply(session, patch)!,
      },
      fanout: fanoutFor(agent, session, cwd, exec.signal),
      detachedFanout: fanoutFor(agent, session, cwd, new AbortController().signal),
      slots: () => { const p = poolOf(session, agent); return { host: p.host(), capacity: p.capacity(), peak: p.pool.peak } },
      url: (file) => `api/nlfm/file?session=${encodeURIComponent(session)}&name=${encodeURIComponent(file)}`,
      agentic: true,
      cacheDir: process.env.NLFM_FORMAT_CACHE || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'nlfm', 'format-cache'),
      paperCacheDir: process.env.NLFM_PAPER_CACHE || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'nlfm', 'paper-cache'),
    }
    return { w, agent, cwd }
  }

  /** 把磁盘上的 check.json / selftest.json / honest.json 同步进面板状态（使面板、交付卡片和对话数字完全同源，查Word也有完整报告）。 */
  async function syncSessionArtifacts(w: Work): Promise<void> {
    const cur = w.state.get()
    const hydrated = await hydrateStateFromDir(w.dir, cur)
    if (hydrated.changed && hydrated.state.output) {
      w.state.apply({ op: 'output', output: hydrated.state.output })
    }
  }

  /** 记录当前活跃阶段和会话/本轮开始时间戳，面板据此显示实时步数与精确耗时（二次重排不叠加历史空闲时间）。 */
  async function withActiveStage<T>(w: Work, tool: string, label: string, fn: () => Promise<T>): Promise<T> {
    const now = Date.now()
    const cur = w.state.get()
    const isFollowupRun = cur.step === 'deliver' || tool === TOOL.decide || tool === TOOL.search
    w.state.apply({
      op: 'set',
      fields: {
        ...(cur.startedAt === undefined ? { startedAt: now } : {}),
        ...(isFollowupRun ? { currentRunStartedAt: now } : cur.currentRunStartedAt === undefined ? { currentRunStartedAt: cur.startedAt ?? now } : {}),
        activeStage: { tool, label, startedAt: now },
        error: null,
      },
    })
    try {
      const res = await fn()
      await syncSessionArtifacts(w)
      return res
    } finally {
      w.state.apply({ op: 'set', fields: { activeStage: null } })
    }
  }

  function hostSubagentLimit(): number {
    try {
      const svc = ctx.get('subagents' as never) as { config?: { maxActiveSubagents?: number | { get?: () => unknown } } } | undefined
      const v = svc?.config?.maxActiveSubagents
      const n = typeof v === 'number' ? v : typeof v?.get === 'function' ? Number(v.get()) : Number.NaN
      if (Number.isFinite(n) && n >= 1) return Math.floor(n)
    } catch { /* 读不到按默认 */ }
    return DEFAULT_HOST_SUBAGENTS
  }

  const childAgents = new Map<string, Agent>()
  const childFailures = new Map<string, ChildFailure>()
  const childFailure = (id: string): ChildFailure | undefined => {
    const live = childAgents.get(id)
    const f = childFailures.get(id) ?? (live ? failureOfEvents((live.session as unknown as { snapshotEvents?: () => readonly unknown[] }).snapshotEvents?.()) : undefined)
    childFailures.delete(id)
    return f
  }

  const pools = new Map<string, { pool: SlotPool; host: () => number; capacity: () => number }>()
  function poolOf(session: string, agent: Agent) {
    let p = pools.get(session)
    if (!p) {
      const self = isChildAgent(agent) ? 1 : 0
      const capacity = () => Math.max(1, Math.min(MAX_SLOTS, hostSubagentLimit() - self))
      p = { pool: new SlotPool(capacity), host: hostSubagentLimit, capacity }
      pools.set(session, p)
    }
    return p
  }

  function runOneFor(agent: Agent, session: string, cwd: string, signal: AbortSignal): RunOne {
    return async (round, task, budgetMs, hooks, cancel) => {
      const budget = Math.max(1_000, Math.round(budgetMs))
      let started = false
      let startedAt: number | undefined
      let endedAt: number | undefined
      let outcome: string | undefined
      let childId: string | undefined
      let logError: string | undefined
      let runId = ''
      let ended: import('./fanout.ts').OneRun | undefined
      const off = bus.subscribe(session, (e) => {
        if (!('runId' in e) || e.runId !== runId) return
        if (e.kind === 'agent-start') {
          started = true
          startedAt = e.at
          childId = e.childId
          hooks?.start?.(task, { childId: e.childId, at: e.at })
        } else if (e.kind === 'agent-end') {
          endedAt = e.at
          outcome = e.outcome
          hooks?.end?.(task, { outcome: e.outcome, at: e.at })
        } else if (e.kind === 'log' && typeof e.message === 'string' && e.message.includes(' 出错：')) {
          logError = e.message
        }
      })
      let unbind = () => {}
      let run: ReturnType<typeof ctx.workflowEngine.start> | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        run = ctx.workflowEngine.start({
          script: FANOUT_SCRIPT,
          meta: ROUND_META[round],
          args: {
            tasks: [{ ...task, prompt: childTaskPrompt(cwd, task.prompt) }] as never,
            limit: 1,
            phase: '派活',
            ...(config.childModel ? { model: config.childModel } : {}),
          },
          parent: agent,
          signal,
        })
        runId = String(run.id)
        unbind = bus.bind(runId, session)
        const expired = new Promise<'budget'>((resolve) => { timer = setTimeout(() => resolve('budget'), budget) })
        const dropped = new Promise<'cancel'>((resolve) => {
          if (cancel?.aborted) resolve('cancel')
          cancel?.addEventListener('abort', () => resolve('cancel'), { once: true })
        })
        const first = await Promise.race([run.result, expired, dropped])
        if (first === 'budget' || first === 'cancel') {
          run.cancel(first === 'budget' ? `nlfm: 这个子agent的预算${Math.round(budget / 1000)}秒用完` : 'nlfm: 同一件事加派的子agent已经交了')
          await run.result.catch(() => undefined)
          const got = bus.takeResults(runId)
          const result = got.get(0) ?? null
          return { result, started, ...(startedAt !== undefined ? { startedAt } : {}), endedAt: endedAt ?? Date.now(), outcome: outcome ?? 'cancelled', ...(childId ? { childId } : {}), timedOut: result === null && first === 'budget' }
        }
        const value = first.value as { results?: unknown[] } | null
        const got = bus.takeResults(runId)
        const result = value?.results?.[0] ?? got.get(0) ?? null
        const error = first.error === undefined ? logError : (typeof first.error === 'string' ? first.error : JSON.stringify(first.error))
        ended = { result, started, ...(startedAt !== undefined ? { startedAt } : {}), ...(endedAt !== undefined ? { endedAt } : {}), ...(outcome ? { outcome } : {}), ...(childId ? { childId } : {}), timedOut: false, ...(error ? { error } : {}) }
        return ended
      } catch (err) {
        return { result: null, started, timedOut: false, error: err instanceof Error ? err.message : String(err) }
      } finally {
        if (timer) clearTimeout(timer)
        if (run) await run.dispose()
        if (runId) bus.takeResults(runId)
        off()
        unbind()
        if (ended && ended.outcome === 'failed' && childId) {
          const f = childFailure(childId)
          if (f) ended.failure = f
        }
      }
    }
  }

  function fanoutFor(agent: Agent, session: string, cwd: string, signal: AbortSignal): Fanout {
    return pooledFanout(poolOf(session, agent).pool, runOneFor(agent, session, cwd, signal))
  }

  function uploadsOf(exec: ToolExecution): Upload[] {
    const agent = exec.agent as Agent
    const attachments = ctx.get('attachments') as Attachments | undefined
    return sessionFileAttachments(agent.session.snapshotEvents() as never).flatMap((a) => {
      const p = attachments?.fileHostPath(a.ref)
      return typeof p === 'string' ? [{ name: a.name, path: p, id: a.id, msg: a.msg }] : []
    })
  }

  async function findInput(exec: ToolExecution, cwd: string, exts: readonly string[], file?: string, intake?: IntakeFile, strict = false): Promise<PaperInput | undefined> {
    const all = uploadsOf(exec)
    const ups = all.filter((a) => exts.includes(extname(a.name).toLowerCase())).reverse()
    if (file) {
      const hit = ups.find((a) => a.name === file || basename(a.path) === file)
      if (hit) return { path: hit.path, name: hit.name }
      const p = isAbsolute(file) ? file : join(cwd, file)
      if (exts.includes(extname(p).toLowerCase()) && (await stat(p).catch(() => undefined))?.isFile()) return { path: p, name: basename(p) }
      if (strict) return undefined
    }
    const given = fromIntake(intake, all, exts)
    if (given && exts.includes(extOf(given.name))) return { path: given.path, name: given.name }
    if (ups[0]) return { path: ups[0].path, name: ups[0].name }
    const entries = await readdir(cwd, { withFileTypes: true }).catch(() => [])
    const local: { path: string; name: string; at: number }[] = []
    for (const en of entries) {
      if (!en.isFile() || !exts.includes(extname(en.name).toLowerCase()) || en.name.startsWith('~$')) continue
      local.push({ path: join(cwd, en.name), name: en.name, at: (await stat(join(cwd, en.name))).mtimeMs })
    }
    local.sort((a, b) => b.at - a.at)
    return local[0] ? { path: local[0].path, name: local[0].name } : undefined
  }

  function titleAfter(agent: Agent, name: string): void {
    try {
      const svc = ctx.get('sessionTitle') as SessionTitle | undefined
      svc?.rename(agent.session, name.replace(/\.[^.]+$/, ''))
    } catch {
      // 标题失败不影响排版
    }
  }

  const pending = new WeakMap<object, { session: { append(type: string, data: unknown): void }; turn: number; files: { path: string; description?: string }[] }>()
  function present(w: Work, exec: ToolExecution, agent: Agent, files: { path: string; description?: string }[]): void {
    w.state.apply({ op: 'set', fields: { delivered: files.map((f) => basename(f.path)) } })
    const projections = getOptionalSvc<Projections>('sessionProjections')
    const boundary = projections?.stateOf?.(agent.session, 'turnBoundary') as TurnBoundary | undefined
    if (!boundary || boundary.openTurnStartSeq === null || !files.length) return
    pending.set(exec, { session: agent.session as never, turn: boundary.lastTurn, files })
  }
  ctx.on('tools/result', (exec, result) => {
    const delivery = pending.get(exec)
    pending.delete(exec)
    if (delivery === undefined || result.isError) return
    delivery.session.append('deliverables/presented', { turn: delivery.turn, callId: exec.callId, files: delivery.files })
  })

  async function guarded<T>(w: Work, step: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn()
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      const line = msg.split('\n').map((s) => s.replace(/^\s*-\s*/, '').trim()).filter(Boolean).join('；').replace(/：；/g, '：')
      w.state.apply({ op: 'set', fields: { error: `${step}没做成：${line.length > 200 ? `${line.slice(0, 200)}…` : line}` } })
      throw err
    }
  }

  async function formatInputs(exec: ToolExecution, cwd: string, spec?: string, sample?: string): Promise<FormatChoice> {
    if (!spec && !sample) return {}
    const s = spec ? await findInput(exec, cwd, SPEC_EXTS, spec, undefined, true) : undefined
    if (spec && !s) throw new Error(`没有找到规范文档：${spec}（规范收${SPEC_EXTS.join('、')}；只认点名的这个文件）`)
    const p = sample ? await findInput(exec, cwd, SAMPLE_EXTS, sample, undefined, true) : undefined
    if (sample && !p) throw new Error(`没有找到范文：${sample}（只认点名的这个文件）`)
    return { ...(s ? { spec: s.path, specName: s.name } : {}), ...(p ? { sample: p.path, sampleName: p.name } : {}) }
  }

  /**
   * 用什么格式：支持交件区同时上传“规范 + 模板 + 范文”（不互相覆盖）。
   * 当同时有 spec 与 template 时，合并两份文件的文字内容作为 spec，若没单独传范文且 template 是 docx/pdf，同时拿 template 量样式与版式。
   */
  async function formatChoice(
    w: Work,
    exec: ToolExecution,
    cwd: string,
    intake: Intake | undefined,
    args: { profile?: string; spec?: string; sample?: string },
    bound?: BoundInputs,
  ): Promise<FormatChoice> {
    const mergeCompanions = (...lists: (readonly CompanionFile[] | undefined)[]): CompanionFile[] => {
      const out: CompanionFile[] = []
      for (const list of lists) {
        for (const item of list ?? []) {
          if (!out.some((x) => x.path === item.path)) out.push(item)
        }
      }
      return out
    }

    const applySupplementIfAny = async (
      primarySpec: { path: string; name: string } | undefined,
      fallbackChoice: FormatChoice,
    ): Promise<FormatChoice> => {
      if (!primarySpec) return fallbackChoice
      const cand = await loadSearchedCandidate(w.dir)
      if (!cand?.supplement) return fallbackChoice
      const sup = await resolveSearchedSpecForPrepare(await engine(), w.dir, w.state.get(), { baseSpec: primarySpec })
      if (sup.status === 'pending' && sup.candidate) {
        throw new Error(`搜到的配套模板与附件「${sup.candidate.title}」还在等用户确认：请先把来源链接和配套文件清单发给用户，等用户明确确认（点右侧面板“确认用这份规范排”或在对话回复确认后调 ${TOOL.decide}）再调用 ${TOOL.prepare}`)
      }
      if (sup.status === 'confirmed' && sup.spec) {
        const mergedCompanions = mergeCompanions(fallbackChoice.companionFiles, sup.companionFiles)
        return {
          spec: sup.spec,
          ...(sup.specName ? { specName: sup.specName } : {}),
          ...(fallbackChoice.sample
            ? { sample: fallbackChoice.sample, ...(fallbackChoice.sampleName ? { sampleName: fallbackChoice.sampleName } : {}) }
            : sup.sample
              ? { sample: sup.sample, ...(sup.sampleName ? { sampleName: sup.sampleName } : {}) }
              : {}),
          ...(mergedCompanions.length ? { companionFiles: mergedCompanions } : {}),
          sameAllowed: true,
        }
      }
      return fallbackChoice
    }

    if (bound && (bound.spec || bound.sample)) {
      const baseBoundChoice: FormatChoice = {
        ...(bound.spec ? { spec: bound.spec.path, specName: bound.spec.name } : {}),
        ...(bound.sample ? { sample: bound.sample.path, sampleName: bound.sample.name } : {}),
        sameAllowed: !!(bound.spec && bound.sample),
      }
      // 死守 run-headless.mjs 的 bindOk 不变量：没有经用户确认的 supplement 搜索结果时，100% 原样返回 bound
      const cand = await loadSearchedCandidate(w.dir)
      if (!cand?.supplement || !bound.spec) return baseBoundChoice
      const sup = await resolveSearchedSpecForPrepare(await engine(), w.dir, w.state.get(), { baseSpec: bound.spec })
      if (sup.status === 'confirmed' && sup.spec) {
        return {
          spec: sup.spec,
          ...(sup.specName ? { specName: sup.specName } : {}),
          ...(bound.sample
            ? { sample: bound.sample.path, sampleName: bound.sample.name }
            : sup.sample
              ? { sample: sup.sample, ...(sup.sampleName ? { sampleName: sup.sampleName } : {}) }
              : {}),
          ...(sup.companionFiles?.length ? { companionFiles: sup.companionFiles } : {}),
          sameAllowed: true,
        }
      }
      if (sup.status === 'pending' && sup.candidate) {
        throw new Error(`搜到的配套模板与附件「${sup.candidate.title}」还在等用户确认：请先把来源链接和配套文件清单发给用户，等用户明确确认后再调用 ${TOOL.prepare}`)
      }
      return baseBoundChoice
    }
    if (bound?.profile) return { profile: bound.profile }
    const ups = uploadsOf(exec)
    if (intake?.spec || intake?.template || intake?.sample) {
      const files = intakeFormat(intake, ups)
      const at = ups.findLast((u) => u.id === intake.paper.attachmentId)?.msg ?? 0
      const later = (name: string | undefined, exts: readonly string[]) => (name ? ups.findLast((u) => u.msg > at && exts.includes(extOf(u.name)) && (u.name === name || basename(u.path) === name)) : undefined)
      const s = later(args.spec, SPEC_EXTS)
      const m = later(args.sample, SAMPLE_EXTS)

      let specPart: { spec?: string; specName?: string } = {}
      let companionFiles: CompanionFile[] | undefined
      if (s) {
        specPart = { spec: s.path, specName: s.name }
      } else if (files.spec && files.template) {
        const specOrigName = intake.spec?.name ?? basename(files.spec)
        const tplOrigName = intake.template?.name ?? basename(files.template)
        const combined = await combineFormatSpecs(await engine(), join(w.dir, 'combined-spec.txt'), [
          { path: files.spec, name: specOrigName, label: '学校格式规范' },
          { path: files.template, name: tplOrigName, label: '学校格式模板' },
        ])
        specPart = { spec: combined.path, specName: combined.name }
        companionFiles = [
          { path: files.spec, name: specOrigName },
          { path: files.template, name: tplOrigName },
        ]
      } else if (files.spec) {
        specPart = { spec: files.spec, specName: intake.spec?.name ?? basename(files.spec) }
      } else if (files.template) {
        specPart = { spec: files.template, specName: intake.template?.name ?? basename(files.template) }
      }

      const templateCanBeSample = files.template && (SAMPLE_EXTS as readonly string[]).includes(extOf(intake.template?.name ?? files.template))
      const samplePart: { sample?: string; sampleName?: string } = m
        ? { sample: m.path, sampleName: m.name }
        : files.sample
          ? { sample: files.sample, sampleName: intake.sample?.name ?? basename(files.sample) }
          : templateCanBeSample
            ? { sample: files.template!, sampleName: intake.template?.name ?? basename(files.template!) }
            : {}

      const sameAllowed =
        (!s && !m && !!intake.spec && intake.spec.attachmentId === intake.sample?.attachmentId) ||
        (!m && !files.sample && !!templateCanBeSample)
      const baseIntakeChoice: FormatChoice = {
        ...specPart,
        ...samplePart,
        ...(companionFiles?.length ? { companionFiles } : {}),
        sameAllowed,
      }
      const primarySpec = specPart.spec
        ? { path: specPart.spec, name: specPart.specName ?? basename(specPart.spec) }
        : undefined
      return applySupplementIfAny(primarySpec, baseIntakeChoice)
    }
    if (args.spec || args.sample) {
      const direct = await formatInputs(exec, cwd, args.spec, args.sample)
      const primarySpec = direct.spec
        ? { path: direct.spec, name: direct.specName ?? basename(direct.spec) }
        : undefined
      return applySupplementIfAny(primarySpec, direct)
    }
    if (args.profile) return { profile: args.profile }
    const profile = intake?.profile || config.profile
    if (profile) return { profile }

    const prevRec = await load<FormatRecord>(w, FILES.format)
    const prevBaseSpec =
      prevRec?.specFile && (await stat(prevRec.specFile).catch(() => undefined))?.isFile()
        ? { path: prevRec.specFile, name: prevRec.spec ?? basename(prevRec.specFile) }
        : undefined
    const searched = await resolveSearchedSpecForPrepare(
      await engine(),
      w.dir,
      w.state.get(),
      prevBaseSpec ? { baseSpec: prevBaseSpec } : undefined,
    )
    if (searched.status === 'confirmed' && searched.spec) {
      return {
        spec: searched.spec,
        ...(searched.specName ? { specName: searched.specName } : {}),
        ...(searched.sample ? { sample: searched.sample } : {}),
        ...(searched.sampleName ? { sampleName: searched.sampleName } : {}),
        ...(searched.companionFiles?.length ? { companionFiles: searched.companionFiles } : {}),
        ...(searched.sameAllowed ? { sameAllowed: true } : {}),
      }
    }
    if (searched.status === 'pending' && searched.candidate) {
      throw new Error(`搜到的格式规范「${searched.candidate.title}」还在等用户确认：请先把来源链接和主要格式要求发给用户，等用户明确确认（点右侧面板“确认用这份规范排”或在对话回复确认后调 ${TOOL.decide}）再调用 ${TOOL.prepare}`)
    }
    if (searched.status === 'none' && intake?.searchQuery) {
      throw new Error(`用户要求先搜索「${intake.searchQuery}」的官方格式规范并给他确认：请先调用 ${TOOL.search}（query="${intake.searchQuery}"），把搜到的来源和主要要求给用户确认后再调用 ${TOOL.prepare}`)
    }
    return {}
  }

  async function paperInput(exec: ToolExecution, cwd: string, exts: readonly string[], file: string | undefined, intake: IntakeFile | undefined, bound?: BoundInputs): Promise<PaperInput | undefined> {
    if (bound?.paper) return { path: bound.paper.path, name: bound.paper.name }
    return findInput(exec, cwd, exts, file, intake)
  }

  async function checkedFormat(input: PaperInput, fmt: FormatChoice): Promise<{ profile?: string; spec?: string; sample?: string; specName?: string; sampleName?: string; companionFiles?: CompanionFile[] }> {
    const problem = await formatFilesProblem(input.path, fmt, { sameAllowed: fmt.sameAllowed === true })
    if (problem) throw new Error(problem)
    const { sameAllowed: _s, ...rest } = fmt
    return rest
  }

  let allowWebChildCount = 0
  const searchCacheDir = process.env.NLFM_SEARCH_CACHE || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'nlfm', 'search-cache')

  const tools: Record<ToolName, () => ToolDefinition> = {
    [TOOL.search]: () => defineTool({
      name: TOOL.search,
      description: '联网检索学校学位论文或期刊投稿的官方格式规范及配套附件，整理出规范名称、来源链接（URL）和核心格式要求，并在右侧面板生成确认卡片交给用户确认。注意：搜完必须停下让用户确认，用户确认前严禁调用 nlfm_prepare 或 nlfm_loop。',
      parameters: {
        query: { type: 'string', description: '要搜索的目标高校学位论文或学术期刊名称；不传时默认用交件区填写的搜索词或已上传规范提取的学校名' },
        refresh: { type: 'boolean', description: '用户觉得搜到的版本不对、要求重新搜索时传 true 跳过本地缓存' },
        supplement: { type: 'boolean', description: '已上传部分规范文件、仅需联网补齐规范引用的外部封面/声明/Word模板附件时传 true' },
      },
      output: jsonOutput,
      async execute(args, exec) {
        const { w } = await workOf(exec)
        const fmtRec = await load<FormatRecord>(w, FILES.format)
        const dangling = fmtRec?.danglingRefs
        const missingHints: string[] = []
        if (dangling) {
          if (dangling.danglingCover) {
            missingHints.push(dangling.coverHint ? `封面格式Word模板（${dangling.coverHint}）` : '封面格式Word模板')
          }
          for (const decl of dangling.danglingDeclarations) {
            missingHints.push(`《${decl}》完整正文或Word附件`)
          }
          if (dangling.missingMargins) {
            missingHints.push('学位论文Word模板（含页面设置与页边距）')
          }
        }
        const query = (args.query ?? w.state.get().intake?.searchQuery ?? dangling?.suggestedQuery ?? '').trim()
        return withActiveStage(w, TOOL.search, args.supplement ? `正在联网搜齐「${query || '目标学校'}」配套模板与附件` : `正在搜索「${query || '目标学校'}」官方格式规范`, async () => {
          const res = await guarded(w, '搜索格式规范', () =>
            searchFormatSpec(w, {
              query,
              ...(args.refresh ? { refresh: true } : {}),
              ...(args.supplement ? { supplement: true } : {}),
              ...(args.supplement && missingHints.length ? { missingHints } : {}),
              searchCacheDir,
              runWithWebTools: async (fn) => {
                allowWebChildCount += 1
                try {
                  return await fn()
                } finally {
                  allowWebChildCount = Math.max(0, allowWebChildCount - 1)
                }
              },
            }),
          )
          return asJson(res)
        })
      },
    }),
    [TOOL.prepare]: () => defineTool({
      name: TOOL.prepare,
      description: '第三版第一段 准备：一键排完和一步步来并发读入论文、拆格式；只帮我查并发准备PDF/Word和拆格式。一步步来在这里停下给用户看格式项和要定的事。',
      parameters: {
        file: { type: 'string', description: '论文或要查的PDF/docx/doc文件名；不给就用新会话页交的或最近附件' },
        profile: { type: 'string', description: '内置格式id；不给就按输入文件前部认' },
        spec: { type: 'string', description: '学校格式规范文件名' },
        sample: { type: 'string', description: '范文PDF或模板docx/doc文件名' },
      },
      output: jsonOutput,
      async execute(args, exec) {
        const { w, agent, cwd } = await workOf(exec)
        const exts = w.mode === 'check' ? PDF_EXTS : PAPER_EXTS
        const bound = boundFromEnv()
        const input = await paperInput(exec, cwd, exts, args.file, w.state.get().intake?.paper, bound)
        if (!input) throw new Error(w.mode === 'check' ? '没有找到要查的论文：请把PDF、docx或doc作为附件发过来' : '没有找到论文：请把docx、doc或md作为附件发过来')
        titleAfter(agent, input.name)
        return withActiveStage(w, TOOL.prepare, w.mode === 'check' ? '第1段·准备：读取文件与拆解格式要求' : '第1段·准备：并发读入论文与拆解格式要求', async () => {
          const fmt = await guarded(w, '准备', async () => checkedFormat(input, await formatChoice(w, exec, cwd, w.state.get().intake, args, bound)))
          return asJson(await guarded(w, '准备', () => prepare(w, input, fmt)))
        })
      },
    }),
    [TOOL.loop]: () => defineTool({
      name: TOOL.loop,
      description: '第三版第二段 排版循环：认结构、排第一遍、逐项量和核对文字；按部位派帮手查证并修改，统一重排后继续，直到没有改动、问题都有归属或时间到。只帮我查时只量和核对，不改用户文件。',
      parameters: {},
      output: jsonOutput,
      async execute(_args, exec) {
        const { w } = await workOf(exec)
        return withActiveStage(w, TOOL.loop, w.mode === 'check' ? '第2段·核对：逐项测量与复核' : '第2段·排版循环：认结构、排版测量与返工微调', async () => {
          const r = await guarded(w, '排版循环', () => typesetLoop(w))
          return asJson({ ...r, asks: openAsks(w.state.get()) })
        })
      },
    }),
    [TOOL.auto]: () => defineTool({
      name: TOOL.auto,
      description: '一键排完（兼容旧入口）。',
      parameters: {
        file: { type: 'string', description: '论文的文件名' },
        profile: { type: 'string', description: '内置格式的id' },
        redo: { type: 'string', enum: ['all', 'build'], description: 'all 或 build' },
        spec: { type: 'string', description: '学校格式规范的文件名' },
        sample: { type: 'string', description: '范文的文件名' },
      },
      output: jsonOutput,
      async execute(args, exec) {
        const { w, agent, cwd } = await workOf(exec)
        const intake = w.state.get().intake
        const bound = boundFromEnv()
        const input = args.redo === 'build' ? undefined : await paperInput(exec, cwd, PAPER_EXTS, args.file, intake?.paper, bound)
        if (args.redo !== 'build' && !input) throw new Error('没有找到论文：请把docx或md作为附件发过来')
        if (input) titleAfter(agent, input.name)
        return withActiveStage(w, TOOL.auto, '正在一键排完', async () => {
          const choice = await formatChoice(w, exec, cwd, intake, args, bound)
          const fmt = input ? await checkedFormat(input, choice) : choice
          const { files, ...r } = await guarded(w, '一键排完', () => runAuto(w, input, { ...fmt, ...(args.redo ? { redo: args.redo } : {}) }))
          present(w, exec, agent, files)
          return asJson({ ...r, delivered: files.map((f: { path: string }) => basename(f.path)) })
        })
      },
    }),
    [TOOL.read]: () => defineTool({
      name: TOOL.read,
      description: '第1步 读入（兼容旧入口）。',
      parameters: { file: { type: 'string' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { w, agent, cwd } = await workOf(exec)
        const input = await findInput(exec, cwd, PAPER_EXTS, args.file, w.state.get().intake?.paper)
        if (!input) throw new Error('没有找到论文：请把docx或md作为附件发过来')
        titleAfter(agent, input.name)
        return asJson(await guarded(w, '读入', () => readPaper(w, input)))
      },
    }),
    [TOOL.format]: () => defineTool({
      name: TOOL.format,
      description: '第2步 定格式（兼容旧入口）。',
      parameters: { profile: { type: 'string' }, spec: { type: 'string' }, sample: { type: 'string' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { w, cwd } = await workOf(exec)
        const { sameAllowed: _s, ...fmt } = await formatChoice(w, exec, cwd, w.state.get().intake, args, boundFromEnv())
        return asJson(await guarded(w, '定格式', () => chooseFormat(w, fmt)))
      },
    }),
    [TOOL.label]: () => defineTool({
      name: TOOL.label,
      description: '第3步 认结构（兼容旧入口）。',
      parameters: {},
      output: jsonOutput,
      async execute(_args, exec) {
        const { w } = await workOf(exec)
        const r = await guarded(w, '认结构', () => labelParts(w))
        return asJson({ ...r, asks: openAsks(w.state.get()) })
      },
    }),
    [TOOL.build]: () => defineTool({
      name: TOOL.build,
      description: '第4步 排版验收（兼容旧入口）。',
      parameters: {},
      output: jsonOutput,
      async execute(_args, exec) {
        const { w } = await workOf(exec)
        const r = await guarded(w, '排版验收', () => buildPaper(w))
        return asJson({ ...r, asks: openAsks(w.state.get()) })
      },
    }),
    [TOOL.selftest]: () => defineTool({
      name: TOOL.selftest,
      description: '第5步 自测（兼容旧入口）。',
      parameters: {},
      output: jsonOutput,
      async execute(_args, exec) {
        const { w } = await workOf(exec)
        return asJson(await guarded(w, '自测', () => selfTest(w)))
      },
    }),
    [TOOL.deliver]: () => defineTool({
      name: TOOL.deliver,
      description: '第三版第三段 交付：把排好的PDF、Word、自测报告和需要你复核清单作为交付物给用户（只帮我查交检查报告和复核清单）。',
      parameters: {},
      output: jsonOutput,
      async execute(_args, exec) {
        const { w, agent } = await workOf(exec)
        return withActiveStage(w, TOOL.deliver, '第3段·交付：导出成品文件与核对清单', async () => {
          const r = await guarded(w, '交付', () => deliver(w))
          present(w, exec, agent, r.files)
          return asJson({ files: r.files.map((f) => basename(f.path)), ...(r.selfCheck ? { selfCheck: r.selfCheck } : {}), ...(r.formatNotes ? { formatNotes: r.formatNotes } : {}) })
        })
      },
    }),
    [TOOL.recognize]: () => defineTool({
      name: TOOL.recognize,
      description: '认PDF（兼容旧入口）。',
      parameters: { file: { type: 'string' } },
      output: jsonOutput,
      async execute(args, exec) {
        const { w, cwd } = await workOf(exec)
        const input = await findInput(exec, cwd, PDF_EXTS, args.file, w.state.get().intake?.paper)
        if (!input) throw new Error('没有找到要查的文件：请把PDF、docx或doc作为附件发过来')
        if (/\.(docx|doc)$/i.test(input.path)) return asJson({ skipped: true, why: '交来的是Word，没有页面可认；直接调用nlfm_check' })
        return asJson(await guarded(w, '认PDF', () => recognizePdf(w, input)))
      },
    }),
    [TOOL.check]: () => defineTool({
      name: TOOL.check,
      description: '只帮我查（兼容旧入口）。',
      parameters: {
        file: { type: 'string' },
        profile: { type: 'string' },
        spec: { type: 'string' },
        sample: { type: 'string' },
        redo: { type: 'string', enum: ['none', 'check'] },
      },
      output: jsonOutput,
      async execute(args, exec) {
        const { w, agent, cwd } = await workOf(exec)
        return withActiveStage(w, TOOL.check, '正在检查论文格式', async () => {
          const checkedBefore = (await stat(join(w.dir, FILES.input)).catch(() => undefined))?.isFile() && (await stat(join(w.dir, FILES.profile)).catch(() => undefined))?.isFile()
          if (args.redo === 'check' && checkedBefore) return asJson(await guarded(w, '重查', () => checkOnly(w, undefined, { recheck: true })))
          const intake = w.state.get().intake
          const bound = boundFromEnv()
          const input = await paperInput(exec, cwd, PDF_EXTS, args.file, intake?.paper, bound)
            ?? ((await stat(join(w.dir, FILES.input)).catch(() => undefined))?.isFile() ? { path: join(w.dir, FILES.input), name: basename(join(w.dir, FILES.input)) } : undefined)
          if (!input) throw new Error('没有找到要查的论文：请把PDF、docx或doc作为附件发过来')
          titleAfter(agent, input.name)
          const fmt = await checkedFormat(input, await formatChoice(w, exec, cwd, intake, args, bound))
          if (/\.(docx|doc)$/i.test(input.path)) return asJson(await guarded(w, '检查', () => checkWord(w, input, fmt)))
          return asJson(await guarded(w, '检查', () => checkOnly(w, input, fmt)))
        })
      },
    }),
    [TOOL.rework]: () => defineTool({
      name: TOOL.rework,
      description: '记录返工意见（兼容旧入口）。',
      parameters: {
        stage: { type: 'string', enum: ['read', 'format', 'label', 'build', 'selftest', 'recognize'], required: true },
        notes: { type: 'array', items: { type: 'string' }, required: true },
      },
      output: jsonOutput,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const { w } = await workOf(exec)
        const dir = await ensureReworkDir(w)
        const file = join(dir, `${args.stage}-${Date.now()}.json`)
        await writeFile(file, `${JSON.stringify({ stage: args.stage, notes: args.notes }, null, 2)}\n`)
        return asJson({ stage: args.stage, accepted: true, file, message: '已记录返工意见；下一次调用对应步骤时会带上这份意见。' })
      },
    }),
    [TOOL.decide]: () => defineTool({
      name: TOOL.decide,
      description: '记下用户的选择或修改：1）choices 记对“要你定的事”的选择（ask 和 option 见 asks，没有就给空数组 []）；2）cover 记封面栏目值（title、author、advisor、studentId、major 等英文键）；3）edits 记用户要求修改的格式项（给 id 如 body.size、h1.align，或给 part 如 正文/一级标题/二级标题/页边距/页眉/页码 与 prop 如 字号/字体/行距/对齐/加粗/首行缩进/上边距/左边距，value 写规范说法如 五号、黑体、1.5倍行距、固定值20磅、左对齐、居中、不加粗、2字符、2.5厘米）。若排版循环已完成而用户在交付前改了格式或封面，本工具会自动按新设置重新生成PDF和Word（返回 rebuilt: true）。',
      parameters: {
        choices: {
          type: 'array',
          items: { type: 'object', additionalProperties: false, properties: { ask: { type: 'string', required: true }, option: { type: 'string', required: true } } },
        },
        cover: {
          type: 'array',
          items: { type: 'object', additionalProperties: false, properties: { key: { type: 'string', required: true }, value: { type: 'string', required: true } } },
        },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string' },
              part: { type: 'string' },
              prop: { type: 'string' },
              value: { type: 'string', required: true },
            },
          },
        },
        quickFix: {
          type: 'object',
          additionalProperties: false,
          description: '补录缺失的提交项或一键清理非正式表情符号（仅按用户明确提供或确认的值填写）',
          properties: {
            titleEn: { type: 'string' },
            abstractEn: { type: 'string' },
            keywordsEn: { type: 'string' },
            keywordsZh: { type: 'string' },
            stripEmoji: { type: 'boolean' },
          },
        },
        rebuildNow: {
          type: 'boolean',
          description: '面板上改过格式、封面或补录项后立即按新设置重排（排版循环已完成时使用）',
        },
      },
      output: jsonOutput,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const { w } = await workOf(exec)
        return withActiveStage(w, TOOL.decide, '正在保存你的修改并更新版式', async () => {
          const e = await engine()
          const r = decide(w, args.choices ?? [])
          const searchDecision = (args.choices ?? []).find((c) => c.ask === SEARCH_ASK_ID)
          if (searchDecision) {
            await markSearchedCandidateConfirmed(w.dir, searchDecision.option === 'confirm')
          }
          const cover = args.cover?.length ? await setCover(w, e, args.cover) : undefined
          const qf = args.quickFix && Object.keys(args.quickFix).length ? await setQuickFix(w, args.quickFix) : undefined
          let editedItems: { id: string; part: string; prop: string; say: string }[] | undefined
          if (args.edits?.length) {
            if (w.mode === 'check') throw new Error('“只帮我查”只做检查，不修改格式和文件')
            const curProfile = (await load<Profile>(w, FILES.profile)) ?? (w.state.get().profile.items.length
              ? { id: w.state.get().profile.id || 'custom', name: w.state.get().profile.name || '当前格式', version: '1.0', basis: '用户修改', items: w.state.get().profile.items }
              : undefined)
            if (!curProfile) throw new Error('还没有格式清单：请先运行 nlfm_prepare 准备格式')
            const rec = await recordUserEdits(e, w.dir, curProfile, args.edits)
            if (!rec.ok) throw new Error(rec.error)
            await writeFile(join(w.dir, FILES.profile), `${JSON.stringify(rec.profile, null, 2)}\n`, 'utf8')
            w.state.apply({ op: 'set', fields: { profile: { id: rec.profile.id, name: rec.profile.name, items: rec.profile.items }, error: null } })
            editedItems = rec.applied
          }
          const buildRec = await load<Record<string, unknown> & { pausedAfterFirst?: string; finalRound?: number; typesetRound?: number }>(w, FILES.build)
          const hasDoc = (await stat(join(w.dir, FILES.doc)).catch(() => undefined))?.isFile() === true
          const anyChange = r.rebuild || !!cover?.set.length || !!qf?.keys.length || !!editedItems?.length || args.rebuildNow === true
          // 若排版循环已完成（没有停在第一遍 pausedAfterFirst，且已有认好的结构），直接按新格式/封面重排更新成品，免得交付前再重跑整轮子 agent
          if (anyChange && hasDoc && buildRec && !buildRec.pausedAfterFirst) {
            const built = await guarded(w, '按新设置重排', () => buildPaper(w, { loop: true }))
            await ensureSelftest(w, '按用户修改重排')
            const nextRound = Number(buildRec.finalRound ?? buildRec.typesetRound ?? 1) + 1
            const latestBuild = (await load<Record<string, unknown>>(w, FILES.build)) ?? {}
            await writeFile(
              join(w.dir, FILES.build),
              `${JSON.stringify({ ...buildRec, ...latestBuild, typesetRound: nextRound, finalRound: nextRound, ...(built.word ? { wordRound: nextRound } : {}) }, null, 2)}\n`,
              'utf8',
            )
            const honest = await honestOf(w).catch(() => undefined)
            const report = await load<CheckReport>(w, FILES.check)
            return asJson({
              ...r,
              ...(cover ? { cover } : {}),
              ...(editedItems ? { edits: editedItems } : {}),
              rebuild: false,
              rebuilt: true,
              pages: built.pages,
              ...(report ? { check: report.summary } : {}),
              ...(honest ? { selfCheck: { pass: honest.pass, default: honest.default, review: honest.review.length, line: honest.line } } : {}),
              message: '已按你的新设置重新排好PDF和Word，右侧面板预览已更新；确认无误后可调用 nlfm_deliver 交付。',
            })
          }
          const builtBefore = (await load(w, FILES.check)) !== undefined
          return asJson({
            ...r,
            ...(cover ? { cover } : {}),
            ...(editedItems ? { edits: editedItems } : {}),
            ...(searchDecision ? { confirmedSearchedSpec: searchDecision.option === 'confirm' } : {}),
            rebuild: anyChange && builtBefore,
            rebuilt: false,
            message: searchDecision
              ? (searchDecision.option === 'confirm'
                  ? '已确认采用搜到的格式规范；现在可调用 nlfm_prepare 开始准备与拆解格式。'
                  : '已记下不使用这份检索规范；请让用户上传格式规范文件或换一个关键词重新搜索。')
              : editedItems?.length
                ? (builtBefore ? '已记下格式修改；用户确认继续后调用 nlfm_loop 会按新格式重排。' : '已记下格式修改；接下来调用 nlfm_loop 排第一遍时会自动用上。')
                : '已记下你的选择。',
          })
        })
      },
    }),
  }

  const visibleTools = config.allTools ? [...MODE_TOOLS[config.mode]] : MODE_TOOLS[config.mode]
  for (const t of visibleTools) ctx.effect(() => ctx.tools.register(tools[t]()), `nlfm: ${t}`)

  ctx.on('agent/created', async ({ agent }) => {
    const child = isChildAgent(agent)
    // DSH 0.2.2+ 在 agent/created（step preparation 之前）通过 agent.model.select() 对齐路由并降级子 agent 推理档位
    const modelApi = (agent as unknown as {
      model?: {
        current?: () => { provider?: string; model?: string; reasoningEffort?: string } | undefined
        select?: (sel: { provider: string; model: string; reasoningEffort?: string }) => void
      }
    }).model
    if (typeof modelApi?.current === 'function' && typeof modelApi?.select === 'function') {
      try {
        const cur = modelApi.current()
        if (cur?.provider && cur?.model) {
          const aligned = await resolveAlignedRouteIfDefaultOfficialBroken(ctx, agent, cur)
          const nextProvider = aligned?.provider ?? cur.provider
          const nextModel = aligned?.model ?? cur.model
          const baseEffort = config.reasoningEffort || aligned?.reasoningEffort || cur.reasoningEffort || ''
          const targetEffort = child
            ? (explicitChildEffort || (baseEffort === 'max' ? 'low' : config.reasoningEffort || cur.reasoningEffort))
            : (config.reasoningEffort || aligned?.reasoningEffort || cur.reasoningEffort)
          if (nextProvider !== cur.provider || nextModel !== cur.model || targetEffort !== cur.reasoningEffort) {
            modelApi.select({
              provider: nextProvider,
              model: nextModel,
              ...(targetEffort ? { reasoningEffort: targetEffort } : {}),
            })
          }
        }
      } catch {
        // 路由对齐失败不阻断 agent 创建
      }
    }

    if (!child) {
      const deny = [...new Set([...hostTools, ...agent.ctx.tools.schemas(agent).map((t) => t.name).filter((n) => !ours.has(n) && !RESERVED.has(n))])]
      if (config.hideHostTools && deny.length) {
        agent.ctx.effect(() => {
          try {
            return agent.ctx.tools.restrict({ deny })
          } catch {
            return () => {}
          }
        }, 'nlfm: no host tools')
      }
      return undefined
    }
    const childId = String(agent.session.id)
    childAgents.set(childId, agent)
    const deny = agent.ctx.tools.schemas(agent).map((s) => s.name).filter((n) => {
      if (RESERVED.has(n)) return false
      if (config.childTools === 'none') return true
      if (allowWebChildCount <= 0 && /^web_/i.test(n)) return true
      return /workflow|subagent|delegate|fork|agent|^nlfm_/i.test(n)
    })
    if (deny.length) agent.ctx.effect(() => agent.ctx.tools.restrict({ deny }), 'nlfm: child tool mask')
    return undefined
  })
  ctx.on('agent/disposed', ({ agent }) => {
    if (!isChildAgent(agent)) return
    const id = String(agent.session.id)
    childAgents.delete(id)
    const f = failureOfEvents((agent.session as unknown as { snapshotEvents?: () => readonly unknown[] }).snapshotEvents?.())
    if (!f) return
    childFailures.set(id, f)
    while (childFailures.size > 200) childFailures.delete(childFailures.keys().next().value!)
  })
}
