/**
 * 宿主端、agent 端、浏览器端共用的名字和数据形状。这里不能 import 任何运行时代码（浏览器端也会打包它），
 * 引擎的类型只用 `import type`（打包时擦掉）。
 */
import type { CheckReport, CheckResult, FlowEntry, FormatItem } from './engine.ts'

export type { CheckReport, CheckResult, FlowEntry, FormatItem }

export const PLUGIN = 'dsh-plugin-no-longer-formatting-more'
/** 宿主路由前缀；浏览器端用相对 document.baseURI 的 `api/nlfm/...`。 */
export const API_PREFIX = '/api/nlfm'

/** 宿主端提供给 agent 端的服务名（ctx.provide / inject）：进度总线、会话状态仓库。 */
export const PROGRESS_SERVICE = 'nlfmProgress'
export const STATE_SERVICE = 'nlfmState'

/** 三个功能，对应三个 agent preset 的 `config.id`。 */
export const MODES = ['auto', 'step', 'check'] as const
export type Mode = (typeof MODES)[number]
export const PRESET_IDS: Record<Mode, string> = { auto: 'nlfm-auto', step: 'nlfm-step', check: 'nlfm-check' }
export const MODE_LABELS: Record<Mode, string> = { auto: '一键排完', step: '一步步来', check: '只帮我查' }

/** preset id → 功能；不是本插件的 preset 返回 undefined。 */
export function modeOfPreset(preset: string | undefined): Mode | undefined {
  return MODES.find((m) => PRESET_IDS[m] === preset)
}

/**
 * 排版员的工具（名字是 agent 端和浏览器端之间的协议）。流程写死在代码里，工具只是薄壳：
 * - 三段工具：prepare、loop、deliver；一步步来只在三段之间停下；
 * - 旧阶段函数和工具定义保留给兼容调用，但不再列入排版员工具清单；
 * - decide：记下用户对“要你定的事”的选择（三个功能都有；只帮我查里是“规范和范文不一样”按哪个查）。
 */
export const TOOL = {
  /** 搜索学校/期刊官方格式规范并交用户确认（确认前不开始排版）。 */
  search: 'nlfm_search_format',
  /** 第三版三段工具：准备、排版循环、交付。 */
  prepare: 'nlfm_prepare',
  loop: 'nlfm_loop',
  auto: 'nlfm_auto',
  read: 'nlfm_read',
  format: 'nlfm_format',
  label: 'nlfm_label',
  build: 'nlfm_build',
  selftest: 'nlfm_selftest',
  deliver: 'nlfm_deliver',
  recognize: 'nlfm_recognize',
  check: 'nlfm_check',
  rework: 'nlfm_rework',
  decide: 'nlfm_decide',
} as const
export type ToolName = (typeof TOOL)[keyof typeof TOOL]

/** 每个功能的排版员看得到哪些工具。 */
export const MODE_TOOLS: Record<Mode, readonly ToolName[]> = {
  auto: [TOOL.search, TOOL.prepare, TOOL.loop, TOOL.deliver, TOOL.decide],
  step: [TOOL.search, TOOL.prepare, TOOL.loop, TOOL.deliver, TOOL.decide],
  check: [TOOL.search, TOOL.prepare, TOOL.loop, TOOL.deliver, TOOL.decide],
}

// ---------------------------------------------------------------- 会话状态（SPEC 4.3）：面板只认这个形状

/**
 * 进行到哪一步。三个功能共用一套名字：
 * - intake  等用户交材料
 * - format  准备（拆格式）
 * - content / verify  排版循环（认结构、排版、量测、返工）
 * - deliver 可以交付了
 */
export const STEPS = ['intake', 'format', 'content', 'verify', 'deliver'] as const
export type Step = (typeof STEPS)[number]

/** 一个子 agent 的条子。 */
export type SlipStatus = 'waiting' | 'running' | 'done' | 'rework' | 'failed'
export interface Slip {
  /** 条子在这一轮里的标识（部位或论文部分的 id）。 */
  id: string
  /** 条子上的名字：部位（各级标题）或论文的一部分（第三章）。 */
  label: string
  status: SlipStatus
  /** 做完时的一句话结果（“12 项”“4 表 1 图”）；返工、失败时写原因。 */
  result?: string
  /** 做完了，但结果里有要你看一眼的地方（“原稿里没有”），结果文字标成黄色。 */
  warn?: boolean
  /** dsh 子会话 id（workflow/agent-start 的 childId），以后可以点开看。 */
  childId?: string
  /** 交了几次（第一次算 1；返工一次就是 2）。 */
  tries?: number
}

/** 三轮：拆格式、排内容、验收。 */
export const ROUNDS = ['format', 'content', 'verify'] as const
export type RoundId = (typeof ROUNDS)[number]
export type RoundStatus = 'waiting' | 'running' | 'done' | 'skipped' | 'failed'
export interface Round {
  id: RoundId
  /** “拆格式”“排内容”“验收”。 */
  title: string
  /** 这一轮做什么，一句话。 */
  about: string
  status: RoundStatus
  /** 验收这一轮没有子 agent，slips 为空，进度看 progress。 */
  slips: Slip[]
  /** 没有条子的轮（验收）用的进度：done / total。 */
  progress?: { done: number; total: number }
  startedAt?: number
  endedAt?: number
}

/** 论文的一个部分（封面、摘要、目录、每一章、参考文献、致谢……）。 */
export interface PaperPart {
  id: string
  /** 引擎的部分种类（chapter、references……）。 */
  kind: string
  title: string
  /** 原始块数。 */
  blocks: number
  /** 一句提醒（“原稿里没有”“有 3 处拿不准”）。 */
  note?: string
}

/** “需要你复核”的一项（来自 honest.json）。 */
export interface HonestReviewItem {
  id?: string
  part: string
  prop: string
  say: string
  why: string
  pages: number[]
  from: 'spec' | 'template' | 'sample' | 'user' | 'area'
  clause?: string
  quote?: string
}

/** 自查三类汇总（来自 honest.json，面板、交付卡片和排版员共用同一份数字）。 */
export interface HonestSummary {
  pass: number
  default: number
  review: HonestReviewItem[]
  line: string
  /** 原稿中未出现的元素/部件或未启用的表单槽位（不进主告警，折叠展示）。 */
  notApplicableCount?: number
  /** 规范提及但原稿缺失的独立学位论文部件（已合并为至多 1 条缺件提示）。 */
  omittedParts?: string[]
  /** 规范中的纯写作/印刷体例参考（引擎不渲染、尺子无法量测，折叠供参考）。 */
  referenceNotesCount?: number
  /** 格式拆解未完成或失败的部位 id（用于顶部汇总与底部清单口径统一，区分“未拆解兜底”与“规范未写”）。 */
  failedAreas?: string[]
}

/** 成品。 */
export interface Output {
  /** PDF 地址，相对 document.baseURI（`api/nlfm/...`）。查 Word 时为空串。 */
  pdf: string
  /** 范文 PDF 地址（会话中提供了 PDF 范文时可用于左右并排对照，相对 document.baseURI）。 */
  samplePdf?: string
  /** Word 地址（有就给）。 */
  word?: string
  pages: number
  /** 对照表：块 → 每页的行基线（引擎 render 的 map）。别人交来的 PDF 是按特征认出来的块，可能不全。 */
  map: FlowEntry[]
  /** 逐项检查的结果。还没查完时没有。 */
  report?: CheckReport
  /** 排版和导出 Word 时引擎给的其余提醒（已在下面几样里列过的不重复；程序里的词换成了给人看的说法）。 */
  warnings?: string[]
  /** 原稿里没有照排进成品的块（引擎的 leftOut，加上这一版排不了、拿掉了的）。 */
  leftOut?: LeftOutBlock[]
  /** 要人看的事（引擎的 review）：排出来了，但哪一页、哪一栏要人过一眼。 */
  review?: ReviewNote[]
  /** 第二版按部位的自测摘要。 */
  selftest?: SelfTestResult[]
  /** 自查分三类结果与逐项复核清单（P14/P17：面板与交付卡片同源）。 */
  honest?: HonestSummary
  /** 只帮我查里交来的是 Word 文档（没有 PDF 页面预览）。 */
  wordCheck?: boolean
}

export interface SelfTestResult {
  part: string
  /** 部位的名字（页面和正文、各级标题……）。 */
  label?: string
  checked: number
  found: number
  changed: number
  report?: string
  /** 仍没解决的问题。 */
  remaining?: { id: string; reason: string; owner: string }[]
  /** 自测里实际看到、量到的格式特征或格式项 id。 */
  mentions?: string[]
  /** 子 agent 在预算内没交，这一份是代码按检查结果写的。 */
  fallback?: boolean
}

/** 原稿里没有照排的一块。 */
export interface LeftOutBlock {
  /** 原稿的块 id（协议用，界面不显示）。 */
  id: string
  /** 在原稿的哪一部分：封面、声明，或论文分段的名字（“第二章 文献综述”）。 */
  section: string
  /** 这一块开头的字（最多 30 个字）。 */
  text: string
  /** 为什么没照排，给人看的一句。 */
  why: string
  /** 成品 PDF 里没有这块内容（这一版排不了、拿掉了；Word 里有）。封面、声明按模板重新生成的不算。 */
  lost?: boolean
}

/** 要人看的一件事。 */
export interface ReviewNote {
  /** 成品的第几页（1 起）。 */
  page?: number
  /** 哪一页上的哪一栏、哪一块（给人看的说法）。 */
  where: string
  what: string
  /** 超出多少磅（排不下的事才有；“看数值”时显示）。 */
  over?: number
  /** 原稿的块 id：能在对照表里找到时，点了框出这一块。 */
  block?: string
}

/** 原稿里没读进来的一处。 */
export interface MissedNote {
  /** 在原稿的哪里：论文的哪一部分、哪一段附近、表格的第几行第几格。 */
  where: string
  /** 是什么：文本框里的图形、表格格子里的图片…… */
  what: string
}

/**
 * 封面、题名页上的一栏。值的来处：
 * - user      你在面板上填的，或在对话里告诉排版员的；
 * - paper     从原稿的封面上认出来的（seen 是原稿那一处的字），要你看一眼；
 * - file      原稿上没认出题目，暂用文件名；
 * - empty     还空着（成品上这一栏留空；fallback 是空着时模板印的字）。
 */
export interface CoverField {
  /** 栏目的键（引擎 Doc.meta 的键，协议用，界面不显示）。 */
  key: string
  /** 栏目名，用目标学校模板上的说法（“申请人姓名”“年级与专业”）。 */
  label: string
  /** 出现在哪几页：封面、题名页、英文题名页。 */
  pages: string[]
  value: string
  from: 'user' | 'paper' | 'file' | 'empty'
  /** 从原稿哪里认出来的：原稿那一处的字。 */
  seen?: string
  /** 空着时模板印的字。 */
  fallback?: string
  /** 一人一行的栏（评阅人、答辩委员）、可以换行的栏（英文题目）。 */
  lines?: boolean
  /** 怎么填（栏目说明里括号中的话，如“含职称”“一人一行”）。 */
  hint?: string
}

/** 封面怎么排、要哪些栏。 */
export interface CoverState {
  /**
   * form：目标格式的封面是填写式的，按栏目值生成，原稿的封面不照排；
   * asIs：目标格式照原稿的封面排（fields 为空）；
   * meta：原稿里没有封面，按栏目值和学校模板排。
   */
  how: 'form' | 'asIs' | 'meta'
  fields: CoverField[]
}

/** 论文缺失提交项快速补录与非正式符号一键清理状态（P23）。 */
export interface QuickFixState {
  missingTitleEn?: boolean
  missingAbstractEn?: boolean
  titleEn?: string
  abstractEn?: string
  keywordsEn?: string
  keywordsZh?: {
    current: string
    count: number
    max: number
    suggested?: string
  }
  emoji?: {
    count: number
    symbols: string[]
    cleaned?: boolean
  }
}

/** 要用户定的事。 */
export interface AskOption {
  id: string
  label: string
}
/** 异步动作型 Ask（如联网搜配套模板）的实时执行状态。 */
export interface AskOutcome {
  status: 'pending' | 'succeeded' | 'failed'
  message?: string
  at?: number
}
export interface Ask {
  id: string
  title: string
  /** 说明：为什么要问、现在是怎么处理的。 */
  detail: string
  /** 第一个是推荐的做法。 */
  options: AskOption[]
  /** 用户选了哪个（option id）。 */
  chosen?: string
  /** 异步动作执行状态（如联网检索进行中/失败；普通决策型 Ask 不设置）。 */
  outcome?: AskOutcome
  /** 和哪几条格式项有关（点标题能在页面上找到）。 */
  items?: string[]
}

/** 交来的一个文件：dsh 附件的引用（attachmentId 是文件字节的 sha256，同 dsh-attachment 的 FileAttachmentRef）。 */
export interface IntakeFile {
  attachmentId: string
  name: string
  bytes: number
}

/**
 * 新会话页上两个位置交来的东西（src/intake.ts、client/Intake.tsx）：
 * “论文”（只帮我查是要查的 PDF）必交；“格式要求”里的规范文档、范文可选，都不给时用 profile 选的内置格式。
 * 面板在开始时记到宿主（/api/nlfm/intake），排版员的工具直接从这里知道哪个文件是干什么的。
 */
export interface Intake {
  paper: IntakeFile
  /** 学校的格式规范（docx、doc、pdf、txt、md、html）。 */
  spec?: IntakeFile
  /** 学校的格式模板或第二份规范说明（docx、doc、pdf、txt、md、html）。 */
  template?: IntakeFile
  /** 范文（pdf、docx 或 doc）：只量版式，不读文字。 */
  sample?: IntakeFile
  /** 没交格式文件时，用户选的内置格式（引擎 BUILTIN_PROFILES 的 id）。 */
  profile?: string
  /** 选的内置格式的名字（给人看）。 */
  profileName?: string
  /** 没交格式文件也没选内置学校时，用户要求排版员联网检索并交他确认的学校/期刊名。 */
  searchQuery?: string
  at: number
}

export interface ActiveStage {
  tool: string
  label: string
  startedAt: number
}

/** 最近一轮请求未跑通（如API密钥无效、额度不足、请求中断），由宿主实时同步并在新一轮开始时清零。 */
export interface TurnFailure {
  message: string
  code?: string
  status?: number
  at: number
}

export interface SessionState {
  /** dsh 会话 id。 */
  session: string
  mode: Mode
  step: Step
  /** 新会话页两个位置交来的文件和选的学校（没用交件区、直接在对话里发附件时没有）。 */
  intake?: Intake
  /** 每改一次加 1；进度流里的补丁带着它，面板丢掉不比手上新的。 */
  rev: number
  /** 论文的各部分；missed 是原稿里没读进来的东西（读入时逐处记下，没有就不写）。 */
  paper: { name?: string; parts: PaperPart[]; missed?: MissedNote[] }
  /** 档案的格式项（引擎 FormatItem 原样）。 */
  profile: { id: string; name: string; items: FormatItem[] }
  /** 三轮进度。只帮我查只有验收一轮。 */
  rounds: Round[]
  output?: Output
  /** 封面栏目（排过版以后才有；只帮我查没有）。 */
  cover?: CoverState
  /** 缺失提交项补录与非正式符号清理项（排过版以后才有；只帮我查没有）。 */
  quickFix?: QuickFixState
  asks: Ask[]
  /** 卡住了：一句话说清哪一步、为什么（面板顶上显示）。 */
  error?: string
  /** 哪几步有子 agent 在预算内没交、退回了规则（面板“排版提醒”里列出）。 */
  timeouts?: string[]
  /** 本会话第一次开始跑工具的时间戳（面板算总已用时间）。 */
  startedAt?: number
  /** 二次重排/快捷修复/改封面等新运行轮次的起点时间戳（用于横幅精确计时）。 */
  currentRunStartedAt?: number
  /** 当前正在执行的阶段工具（面板实时显示“正在做哪一步”）。 */
  activeStage?: ActiveStage
  /** 已通过 deliverables/presented 交付的文件名列表（按顺序对应交付卡片）。 */
  delivered?: string[]
  /** 一步步来第一遍排完停下等用户审阅时为 true，继续或完成后为 false（G-13）。 */
  loopPaused?: boolean
  /** 最近一轮对话请求失败或中断摘要（新一轮开始或正常完成时自动清除）。 */
  turnError?: TurnFailure
}

/** 'set' 补丁能整体换掉的字段。 */
export type StateFields = Partial<Pick<SessionState, 'step' | 'paper' | 'profile' | 'rounds' | 'asks' | 'intake' | 'cover' | 'timeouts' | 'startedAt' | 'delivered' | 'loopPaused'>> & {
  error?: string | null
  activeStage?: ActiveStage | null
  turnError?: TurnFailure | null
  quickFix?: QuickFixState | null
  currentRunStartedAt?: number | null
}

/** 只帮我查统一统计口径（C-05）：保证 specPass + stdPass === passTotal 且 specPass + stdPass + fail + unmeasured === total。 */
export interface CheckCounts {
  total: number
  fail: number
  unmeasured: number
  passTotal: number
  specPass: number
  stdPass: number
}

export function summarizeCheckCounts(
  profileItems: readonly FormatItem[],
  report: CheckReport,
  honest?: Pick<HonestSummary, 'pass' | 'default'>,
): CheckCounts {
  const total = report.items.length
  const fail = report.items.filter((r) => r.status === 'fail').length
  const unmeasured = report.items.filter((r) => r.status === 'unmeasured').length
  const passTotal = report.items.filter((r) => r.status === 'pass').length
  let specPass: number
  if (honest) {
    specPass = Math.min(passTotal, Math.max(0, honest.pass))
  } else if (profileItems.length > 0) {
    const sourceById = new Map(profileItems.map((it) => [it.id, it.source.kind]))
    const fromSpec = report.items.filter((r) => r.status === 'pass' && sourceById.get(r.id) !== 'default').length
    specPass = Math.min(passTotal, Math.max(0, fromSpec))
  } else {
    specPass = passTotal
  }
  const stdPass = Math.max(0, passTotal - specPass)
  return { total, fail, unmeasured, passTotal, specPass, stdPass }
}

export function formatCheckSummaryLine(counts: CheckCounts): string {
  return `共核对${counts.total}项：发现不符${counts.fail}项，按规范核对通过${counts.specPass}项，规范未单独规定、按通用标准核对${counts.stdPass}项，待人工核对${counts.unmeasured}项`
}

/** 会话状态的补丁。宿主端改状态时同时把补丁推进进度流；面板按 rev 顺序套用。 */
export type StatePatch =
  | { op: 'replace'; state: SessionState }
  | { op: 'step'; step: Step }
  | { op: 'round'; round: RoundId; status: RoundStatus; at?: number; progress?: { done: number; total: number } }
  | { op: 'slip'; round: RoundId; slip: Slip }
  | { op: 'output'; output: Output | undefined }
  | { op: 'ask'; ask: Ask }
  /** 整体换掉几个字段（error 为 null 是清掉）。 */
  | { op: 'set'; fields: StateFields }

/** 开排前模型连通性与工作流沙箱预检结果（宿主端与浏览器端共用）。 */
export interface ModelPreflightResult {
  ok: boolean
  provider?: string
  model?: string
  switchedFrom?: string
  code?: string
  status?: number
  error?: string
  sandboxMode?: string
  workflowBlocked?: boolean
  alternativeRoute?: { provider: string; model: string; label: string }
}

/** GitHub 自动更新与一键更新状态（宿主端与浏览器端共用）。 */
export interface UpdateCommitItem {
  sha: string
  subject: string
}

export interface UpdateStatus {
  supported: boolean
  reason?: string
  repoSlug?: string
  branch?: string
  currentSha?: string
  currentShort?: string
  bootShort?: string
  remoteSha?: string
  remoteShort?: string
  behind: number
  ahead: number
  dirty: boolean
  commits: UpdateCommitItem[]
  autoUpdate: boolean
  updating: boolean
  phase?: string
  lastCheckedAt?: number
  lastUpdatedAt?: number
  needsRestart: boolean
  updatedProfiles?: string[]
  error?: string
}

// ---------------------------------------------------------------- 进度流

/** 推给浏览器的一条进度。`session` 是 dsh 的会话 id，面板按它订阅。 */
export type ProgressEvent =
  | { kind: 'workflow-start'; at: number; session: string; runId: string; name: string }
  | { kind: 'phase'; at: number; session: string; runId: string; title: string }
  | { kind: 'log'; at: number; session: string; runId: string; message: string }
  | { kind: 'agent-start'; at: number; session: string; runId: string; seq: number; label: string; phase?: string; childId: string }
  | { kind: 'agent-end'; at: number; session: string; runId: string; seq: number; label: string; outcome: string }
  | { kind: 'workflow-end'; at: number; session: string; runId: string; stopReason: string; agentsStarted: number; error?: string }
  | { kind: 'tool-progress'; at: number; session: string; callId: string; tool: string; done: number; total: number; message: string }
  /** 会话状态变了。rev 是改完之后的版本号。 */
  | { kind: 'state'; at: number; session: string; rev: number; patch: StatePatch }

/** 进度事件去掉 `session` 后的形状（发布方先不知道会话时用）。 */
export type ProgressBody = ProgressEvent extends infer E ? (E extends ProgressEvent ? Omit<E, 'session'> : never) : never
