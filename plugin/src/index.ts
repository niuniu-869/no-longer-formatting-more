/**
 * 宿主端插件（profile 级，挂一次）：
 * - 进度总线 `nlfmProgress`：工具和 `workflow/*` 事件往里发，浏览器经 SSE 读。
 * - 会话状态仓库 `nlfmState`：排版员的工具（agent 端）改它，每改一次补丁作为 `state` 事件推进进度总线（src/state.ts），
 *   同时写一份到会话目录的 state.json（dsh 重启后排版员下次用到时从这里接着）。
 * - 路由（经 dsh 的 connection，和 /api/* 其他接口一样走浏览器登录鉴权）：
 *   GET  /api/nlfm/ping                          连通性检查
 *   GET  /api/nlfm/events?session=…              某会话的进度流（text/event-stream）
 *   GET  /api/nlfm/state?session=…&mode=…        某会话的状态（还没开始时给这个功能的起点，冷启动时从会话目录恢复）
 *   GET  /api/nlfm/file?session=…&name=…         会话目录里的预览文件（out.pdf、out.docx、input.pdf）
 *   GET  /api/nlfm/download?session=…&file=…     安全下载本会话交付物（PDF、Word、复核清单、检查报告、自测、格式清单）
 *   POST /api/nlfm/answer?session=…              记下面板上对一件事的选择，body {ask, option}（option 为 null 是撤回）
 *   POST /api/nlfm/cover?session=…               面板上改的封面栏目值，body {values: {键: 值}}；存进会话目录的 cover.json，下次排版时用
 *   POST /api/nlfm/format-item?session=…         面板上改的格式项，body {id?, part?, prop?, value} 或 {edits: [...]}；存进 user-edits.json 与 profile.json
 *   GET  /api/nlfm/profiles                      内置的学校格式（引擎 BUILTIN_PROFILES 里的学校），新会话页“格式要求”里选
 *   POST /api/nlfm/intake?session=…&mode=…       新会话页两个位置交的文件（dsh 附件的引用）和选的学校，body 见 src/intake.ts 的 parseIntake
 *   GET  /api/nlfm/debug                         总线状态、加载的引擎路径（开发用）
 *   GET  /api/nlfm/pdf-worker.mjs                面板显示 PDF 用的 pdf.js worker
 * 排版员 agent 本身（提示词、工具）在 `./agent`，挂在三个 agent preset 里。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-workflow'
import z from '@deepseek-ai/schemastery'
import { lstat, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { applyCoverValues, mergeCoverFile } from './cover.ts'
import { applyQuickFixToState, mergeQuickFixFile, parseQuickFixBody } from './quickfix.ts'
import { contentDisposition, resolveSessionDownload } from './download.ts'
import { type CheckReport, engine, engineUrl, type Profile, schoolProfiles } from './engine.ts'
import type { Honest } from './honest.ts'
import { parseIntake } from './intake.ts'
import { preflightSessionModel } from './model-preflight.ts'
import { markSearchedCandidateConfirmed, SEARCH_ASK_ID } from './search-format.ts'
import { ProgressBus, progressStream } from './progress.ts'
import { initialState } from './rounds.ts'
import { API_PREFIX, formatCheckSummaryLine, type HonestSummary, MODES, type Mode, modeOfPreset, type Output, PLUGIN, PROGRESS_SERVICE, type SelfTestResult, type SessionState, STATE_SERVICE, summarizeCheckCounts, type TurnFailure } from './shared.ts'
import { StateStore } from './state.ts'
import { UpdaterController } from './updater.ts'
import { recordUserEdits, type UserEditInput } from './useredit.ts'
import { RESULT_MARK } from './workflow.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** 与 shared.ts 的 PROGRESS_SERVICE 同名。 */
    nlfmProgress: ProgressBus
    /** 与 shared.ts 的 STATE_SERVICE 同名。 */
    nlfmState: StateStore
  }
}

export const name = 'nlfm-host'

export interface Config {
  /** 写进 ping 的版本标记，方便确认装上的是哪一版。 */
  build: string
}

export const Config: z<Config> = z.object({
  build: z.string().default('skeleton').description('ping 返回的版本标记。'),
})

/** dsh-host-webserver connection.fetch 中用到的部分（0.2.1-rc.2）。 */
interface FetchRoute { path: string; methods: readonly string[]; requestBody: 'buffered'; fetch: (r: Request) => Promise<Response> }
interface Connection { fetch: { register(route: FetchRoute): () => Promise<void> } }

const startedAt = Date.now()
/** pdf.js 的 worker，构建时从 pdfjs-dist 拷进 lib/（tsdown.config.ts）。 */
const PDF_WORKER = new URL('./pdf.worker.min.mjs', import.meta.url)
/** 预览文件路由只给这几个（会话目录里，不带路径）。 */
const SERVED: Record<string, string> = {
  'out.pdf': 'application/pdf',
  'input.pdf': 'application/pdf',
  'sample.pdf': 'application/pdf',
  'out.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
}

/** 安全解析当前会话目录下的普通预览文件（拒绝符号链接越界和路径穿越；sample.pdf 支持 format-src/sample.pdf 或 sample.pdf）。 */
export async function resolveSessionPreviewFile(dir: string, name: string): Promise<string | undefined> {
  if (!dir || !Object.hasOwn(SERVED, name)) return undefined
  const realRoot = await realpath(dir).catch(() => undefined)
  if (!realRoot) return undefined
  const relCandidates = name === 'sample.pdf' ? ['format-src/sample.pdf', 'sample.pdf'] : [name]
  for (const rel of relCandidates) {
    if (rel.startsWith('format-src/')) {
      const subSt = await lstat(join(dir, 'format-src')).catch(() => undefined)
      if (!subSt || !subSt.isDirectory() || subSt.isSymbolicLink()) continue
    }
    const target = resolve(dir, rel)
    if (!target.startsWith(`${resolve(dir)}${sep}`)) continue
    const st = await lstat(target).catch(() => undefined)
    if (!st || !st.isFile() || st.isSymbolicLink()) continue
    const realTarget = await realpath(target).catch(() => undefined)
    if (!realTarget || !realTarget.startsWith(`${realRoot}${sep}`)) continue
    const relParent = dirname(realTarget)
    if (rel.startsWith('format-src/') ? relParent !== join(realRoot, 'format-src') : relParent !== realRoot) continue
    return realTarget
  }
  return undefined
}

/** 面板交来的封面栏目值：只收这份格式封面上有的栏，值是字符串、不超过 500 字。 */
export function parseCoverValues(raw: unknown, known: ReadonlySet<string>): { ok: Record<string, string> } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'body 要 {values: {栏目: 值}}' }
  const entries = Object.entries(raw)
  if (!entries.length) return { error: '没有要改的栏' }
  const bad = entries.filter(([k, v]) => !known.has(k) || typeof v !== 'string' || v.length > 500).map(([k]) => k)
  if (bad.length) return { error: `这些栏不在这份格式的封面上，或者值不对：${bad.join('、')}` }
  return { ok: Object.fromEntries(entries.map(([k, v]) => [k, (v as string).replace(/\r\n?/g, '\n')])) }
}

export function pingBody(build: string): Record<string, unknown> {
  return { ok: true, plugin: PLUGIN, build, startedAt, now: Date.now() }
}

/** 把磁盘上的 honest.json 转成面板用的 HonestSummary（只帮我查时统一用不符项+按规范通过+按通用标准核对+待人工核对四数口径）。 */
export function toHonestSummary(
  h: Honest,
  mode: Mode,
  profileItems: readonly Profile['items'][number][] = [],
  report?: CheckReport,
): HonestSummary {
  const line =
    mode === 'check'
      ? report
        ? formatCheckSummaryLine(summarizeCheckCounts(profileItems, report, h))
        : h.line
            .replace(/按通行做法排/g, '按通用标准核对')
            .replace(/([\u4e00-\u9fff])\s+(\d)/g, '$1$2')
            .replace(/(\d)\s+([\u4e00-\u9fff])/g, '$1$2')
      : h.line
  return {
    pass: h.pass,
    default: h.default,
    review: h.review.map((r) => ({
      ...(r.id ? { id: r.id } : {}),
      part: r.part,
      prop: r.prop,
      say: r.say,
      why: mode === 'check' ? r.why.replace(/成品按通行做法排的/g, '当前按通用标准核对') : r.why,
      pages: r.pages,
      from: r.from,
      ...(r.clause ? { clause: r.clause } : {}),
      ...(r.quote ? { quote: r.quote } : {}),
    })),
    ...(h.notApplicable?.length ? { notApplicableCount: h.notApplicable.length } : {}),
    ...(h.omittedParts?.length ? { omittedParts: h.omittedParts } : {}),
    ...(h.referenceNotes?.length ? { referenceNotesCount: h.referenceNotes.length } : {}),
    ...(h.failedAreas?.length ? { failedAreas: h.failedAreas } : {}),
    line,
  }
}

async function readJsonIfExists<T>(filePath: string): Promise<T | undefined> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as T
  } catch {
    return undefined
  }
}

/** 补齐磁盘上已有但还没写进内存状态的检查结果、复核清单（如查 Word 的 check.json、交付的 honest.json）。 */
export async function hydrateStateFromDir(dir: string | undefined, state: SessionState): Promise<{ state: SessionState; changed: boolean }> {
  if (!dir) return { state, changed: false }
  const [honestRaw, checkRaw, selftestRaw, hasDocx, sampleFile] = await Promise.all([
    readJsonIfExists<Honest>(join(dir, 'honest.json')),
    !state.output?.report ? readJsonIfExists<CheckReport>(join(dir, 'check.json')) : Promise.resolve(undefined),
    !state.output?.selftest ? readJsonIfExists<SelfTestResult[]>(join(dir, 'selftest.json')) : Promise.resolve(undefined),
    !state.output?.word && state.mode !== 'check' ? stat(join(dir, 'out.docx')).then((s) => s.isFile(), () => false) : Promise.resolve(false),
    resolveSessionPreviewFile(dir, 'sample.pdf'),
  ])
  const samplePdfUrl = sampleFile ? `api/nlfm/file?session=${encodeURIComponent(state.session)}&name=sample.pdf` : undefined
  const effectiveReport = state.output?.report ?? checkRaw
  const honest = honestRaw ? toHonestSummary(honestRaw, state.mode, state.profile.items, effectiveReport) : undefined
  let output: Output | undefined = state.output
  let changed = false

  if (!output && checkRaw) {
    const isWord = checkRaw.pages === 0 || /\.(docx|doc)$/i.test(state.paper.name ?? state.intake?.paper.name ?? '')
    output = {
      pdf: isWord ? '' : `api/nlfm/file?session=${encodeURIComponent(state.session)}&name=${state.mode === 'check' ? 'input.pdf' : 'out.pdf'}`,
      ...(samplePdfUrl && !isWord ? { samplePdf: samplePdfUrl } : {}),
      pages: checkRaw.pages,
      ...(isWord ? { wordCheck: true } : {}),
      map: [],
      report: checkRaw,
      ...(selftestRaw ? { selftest: selftestRaw } : {}),
      ...(honest ? { honest } : {}),
    }
    changed = true
  } else if (output) {
    let nextOut = output
    if (honest && JSON.stringify(output.honest) !== JSON.stringify(honest)) {
      nextOut = { ...nextOut, honest }
      changed = true
    }
    if (checkRaw && !output.report) {
      nextOut = { ...nextOut, report: checkRaw }
      changed = true
    }
    if (selftestRaw && !output.selftest) {
      nextOut = { ...nextOut, selftest: selftestRaw }
      changed = true
    }
    if (hasDocx && !output.word) {
      nextOut = { ...nextOut, word: `api/nlfm/file?session=${encodeURIComponent(state.session)}&name=out.docx` }
      changed = true
    }
    if (samplePdfUrl && !output.wordCheck && !output.samplePdf) {
      nextOut = { ...nextOut, samplePdf: samplePdfUrl }
      changed = true
    }
    output = nextOut
  }
  return changed && output ? { state: { ...state, output }, changed: true } : { state, changed: false }
}

/** 宿主重启后 store 里还没有 dir 时，从 dsh 的 sessionQuery 或会话服务读取会话工作目录 `.nlfm/<session>`。 */
async function discoverSessionDir(ctx: Context, store: StateStore, session: string): Promise<string | undefined> {
  const known = store.dirOf(session)
  if (known) return known
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(session)) return undefined
  const checkCwd = async (cwd: unknown): Promise<string | undefined> => {
    if (typeof cwd !== 'string' || !cwd) return undefined
    const candidate = join(cwd, '.nlfm', session)
    if ((await stat(candidate).catch(() => undefined))?.isDirectory()) {
      store.setDir(session, candidate)
      return candidate
    }
    return undefined
  }
  const getSvc = (k: string): unknown => {
    try {
      return (ctx as unknown as { get?: (name: string) => unknown }).get?.(k)
    } catch {
      return undefined
    }
  }
  try {
    const query = getSvc('sessionQuery') as
      | {
          readTitleSnapshot?: (id: string) => Promise<{ header?: { cwd?: string } }>
          readSession?: (id: string) => Promise<{ session?: { cwd?: string } }>
        }
      | undefined
    if (query?.readTitleSnapshot) {
      const snap = await query.readTitleSnapshot(session).catch(() => undefined)
      const hit = await checkCwd(snap?.header?.cwd)
      if (hit) return hit
    }
    if (query?.readSession) {
      const loaded = await query.readSession(session).catch(() => undefined)
      const hit = await checkCwd(loaded?.session?.cwd)
      if (hit) return hit
    }
    const svc = getSvc('sessions') as
      | { get?: (id: string) => { header?: { cwd?: string; workingDirectory?: string } } | undefined }
      | undefined
    const s = svc?.get?.(session)
    const hit = await checkCwd(s?.header?.cwd ?? s?.header?.workingDirectory)
    if (hit) return hit
  } catch {
    // 宿主服务不可读时忽略
  }
  return undefined
}

/** 从会话事件序列末尾提取最近一轮未跑通的原因；若其后已有新一轮开始或最近一轮正常完成，返回 undefined。 */
export function extractLatestTurnFailure(events: readonly unknown[] | undefined): TurnFailure | undefined {
  if (!events?.length) return undefined
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i] as {
      type?: string
      time?: unknown
      data?: {
        reason?: {
          kind?: string
          reason?: { kind?: string }
          error?: { message?: unknown; code?: unknown; status?: unknown }
        }
      }
    }
    if (!e?.type) continue
    if (e.type === 'turn/start' || e.type === 'user/message') return undefined
    if (e.type !== 'turn/end') continue
    const r = e.data?.reason
    const at = typeof e.time === 'number' ? e.time : Date.now()
    if (!r?.kind || r.kind === 'completed' || r.kind === 'forked') return undefined
    if (r.kind === 'error' && r.error) {
      const message = typeof r.error.message === 'string' ? r.error.message : JSON.stringify(r.error.message ?? '')
      return {
        message,
        ...(typeof r.error.code === 'string' ? { code: r.error.code } : {}),
        ...(typeof r.error.status === 'number' ? { status: r.error.status } : {}),
        at,
      }
    }
    if (r.kind === 'aborted') {
      if (r.reason?.kind === 'parent') return undefined
      return { message: '本轮已停止', code: 'ABORTED', at }
    }
    if (r.kind === 'interrupted') return { message: '进程重启导致上一轮中断', code: 'INTERRUPTED', at }
    if (r.kind === 'blocked') return { message: '本轮请求被拦截', code: 'BLOCKED', at }
    if (r.kind === 'max-tokens') return { message: '已达到单轮输出上限', code: 'MAX_TOKENS', at }
    return undefined
  }
  return undefined
}

function detectSessionMode(headerPreset: unknown, events: readonly unknown[] | undefined): Mode | undefined {
  if (events?.length) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const e = events[i] as { type?: string; data?: { agentPreset?: unknown } }
      if (e?.type === 'agent-preset/selected' && typeof e.data?.agentPreset === 'string') {
        const hit = modeOfPreset(e.data.agentPreset)
        if (hit) return hit
      }
    }
  }
  return typeof headerPreset === 'string' ? modeOfPreset(headerPreset) : undefined
}

async function readSessionEvents(ctx: Context, session: string): Promise<readonly unknown[] | undefined> {
  const getSvc = (k: string): unknown => {
    try {
      return (ctx as unknown as { get?: (name: string) => unknown }).get?.(k)
    } catch {
      return undefined
    }
  }
  try {
    const svc = getSvc('sessions') as { get?: (id: string) => { snapshotEvents?: () => readonly unknown[] } | undefined } | undefined
    const live = svc?.get?.(session)?.snapshotEvents?.()
    if (live?.length) return live
    const query = getSvc('sessionQuery') as { readSession?: (id: string) => Promise<{ events?: readonly unknown[] }> } | undefined
    if (query?.readSession) {
      const loaded = await query.readSession(session).catch(() => undefined)
      if (loaded?.events?.length) return loaded.events
    }
  } catch {
    // 宿主会话读取不可用时忽略
  }
  return undefined
}

export function parseFormatEditBody(raw: unknown): { ok: UserEditInput[] } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '请求格式不对' }
  const b = raw as { edits?: unknown; id?: unknown; part?: unknown; prop?: unknown; value?: unknown }
  const list = Array.isArray(b.edits) ? b.edits : [b]
  const out: UserEditInput[] = []
  for (const x of list) {
    if (!x || typeof x !== 'object') return { error: '格式修改项不合法' }
    const r = x as Record<string, unknown>
    if (typeof r.value !== 'string' || !r.value.trim()) return { error: '请填写要改成的格式说法' }
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : undefined
    const part = typeof r.part === 'string' && r.part.trim() ? r.part.trim() : undefined
    const prop = typeof r.prop === 'string' && r.prop.trim() ? r.prop.trim() : undefined
    if (!id && (!part || !prop)) return { error: '请指定格式项的id，或者同时指定部位和属性' }
    out.push({ ...(id ? { id } : {}), ...(part ? { part } : {}), ...(prop ? { prop } : {}), value: r.value.trim() })
  }
  return out.length ? { ok: out } : { error: '没有要修改的格式项' }
}

export function apply(ctx: Context, config: Config): void {
  const bus = new ProgressBus()
  ctx.effect(() => ctx.provide(PROGRESS_SERVICE, bus), 'nlfm: progress bus')
  // 状态每改一次：推进进度流；会话目录登记过的，稍后写一份 state.json（同一会话合并成一次写）
  const dirty = new Map<string, ReturnType<typeof setTimeout>>()
  const store: StateStore = new StateStore((e) => {
    bus.publish(e)
    if (dirty.has(e.session)) return
    dirty.set(e.session, setTimeout(() => {
      dirty.delete(e.session)
      const dir = store.dirOf(e.session)
      const state = store.get(e.session)
      if (dir && state) void writeFile(join(dir, 'state.json'), JSON.stringify(state)).catch(() => undefined)
    }, 500))
  })
  ctx.effect(() => ctx.provide(STATE_SERVICE, store), 'nlfm: state store')
  ctx.effect(() => () => {
    for (const t of dirty.values()) clearTimeout(t)
  }, 'nlfm: state writer')

  const profileCtx = (() => {
    try {
      return (ctx as unknown as { get?: (k: string) => { name?: string; path?: string; dir?: string } | undefined }).get?.('profileContext')
    } catch {
      return undefined
    }
  })()
  const updater = new UpdaterController({
    env: {
      ...(profileCtx?.name ? { profileName: profileCtx.name } : {}),
      ...(profileCtx?.path ?? profileCtx?.dir ? { profileDir: profileCtx.path ?? profileCtx.dir } : {}),
    },
  })
  const hasAnyActiveSession = (): boolean => store.all().some((s) => Boolean(s.activeStage))
  if (!process.env.VITEST && process.env.NLFM_AUTO_UPDATE !== '0') {
    ctx.effect(() => updater.startAutoLoop(() => !hasAnyActiveSession()), 'nlfm: github auto-updater')
  }

  // workflow/* 事件只带运行身份；先按运行 id 发布，启动它的工具 bind 到会话后才送到面板。
  let workflowEvents = 0
  const count = (): void => {
    workflowEvents += 1
  }
  ctx.on('workflow/start', (info) => {
    count()
    bus.publishRun(info.id, { kind: 'workflow-start', at: Date.now(), runId: info.id, name: info.meta.name })
  })
  ctx.on('workflow/phase', (info, title) => {
    count()
    bus.publishRun(info.id, { kind: 'phase', at: Date.now(), runId: info.id, title })
  })
  ctx.on('workflow/log', (info, message) => {
    count()
    if (typeof message === 'string' && message.startsWith(RESULT_MARK)) {
      try {
        const { i, value } = JSON.parse(message.slice(RESULT_MARK.length)) as { i: number; value: unknown }
        bus.recordResult(info.id, i, value)
      } catch {
        // 半截的结果当没交
      }
      return
    }
    bus.publishRun(info.id, { kind: 'log', at: Date.now(), runId: info.id, message })
  })
  ctx.on('workflow/agent-start', (info, agent) => {
    count()
    bus.publishRun(info.id, {
      kind: 'agent-start', at: Date.now(), runId: info.id, seq: agent.seq, label: agent.label, childId: agent.childId,
      ...(agent.phase === undefined ? {} : { phase: agent.phase }),
    })
  })
  ctx.on('workflow/agent-end', (info, agent) => {
    count()
    bus.publishRun(info.id, { kind: 'agent-end', at: Date.now(), runId: info.id, seq: agent.seq, label: agent.label, outcome: agent.outcome })
  })
  ctx.on('workflow/end', (info, result) => {
    count()
    bus.publishRun(info.id, {
      kind: 'workflow-end', at: Date.now(), runId: info.id, stopReason: result.stopReason, agentsStarted: result.agentsStarted,
      ...(result.error === undefined ? {} : { error: result.error }),
    })
  })

  // 监听顶层会话的轮次开始与失败事件，让左侧输入框上方与右侧面板即时弹出「一键重试」
  ctx.on('session/event' as never, ((
    sessionObj: { id?: string; header?: { origin?: string; delegationDepth?: number; agentPreset?: string }; snapshotEvents?: () => readonly unknown[] },
    event: { type?: string; time?: number; data?: unknown },
  ) => {
    const sessionId = sessionObj?.id
    if (!sessionId || sessionObj?.header?.origin === 'subagent' || (sessionObj?.header?.delegationDepth ?? 0) > 0) return
    if (event?.type === 'turn/start' || event?.type === 'user/message') {
      if (store.get(sessionId)?.turnError) {
        store.apply(sessionId, { op: 'set', fields: { turnError: null } })
      }
      return
    }
    if (event?.type !== 'turn/end') return
    const tf = extractLatestTurnFailure([event])
    if (!tf) {
      if (store.get(sessionId)?.turnError) {
        store.apply(sessionId, { op: 'set', fields: { turnError: null } })
      }
      return
    }
    let cur = store.get(sessionId)
    if (!cur) {
      const detected = detectSessionMode(sessionObj?.header?.agentPreset, sessionObj?.snapshotEvents?.())
      if (!detected) return
      cur = store.apply(sessionId, { op: 'replace', state: initialState(sessionId, detected) })
    }
    if (!cur) return
    if (tf.code === 'ABORTED' && cur.step === 'deliver') return
    store.apply(sessionId, { op: 'set', fields: { turnError: tf, activeStage: null } })
  }) as never)

  ctx.inject(['connection'], (c) => {
    const conn = (c as unknown as { connection: Connection }).connection
    const json = (body: unknown, status = 200): Response =>
      Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/ping`, methods: ['GET'], requestBody: 'buffered',
      fetch: async () => json(pingBody(config.build)),
    }), 'nlfm: ping route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/events`, methods: ['GET'], requestBody: 'buffered',
      fetch: async (req) => {
        const session = new URL(req.url).searchParams.get('session') ?? ''
        if (!session) return json({ ok: false, error: '缺少session参数' }, 400)
        return progressStream(bus, session, req.signal)
      },
    }), 'nlfm: progress stream route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/debug`, methods: ['GET'], requestBody: 'buffered',
      fetch: async () => json({ ok: true, workflowEvents, orphanRuns: bus.orphanRuns, engine: engineUrl() }),
    }), 'nlfm: debug route')
    let pdfWorkerBytesPromise: Promise<Buffer> | undefined
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/pdf-worker.mjs`, methods: ['GET'], requestBody: 'buffered',
      fetch: async () => {
        if (!pdfWorkerBytesPromise) {
          pdfWorkerBytesPromise = readFile(PDF_WORKER).catch((err) => {
            pdfWorkerBytesPromise = undefined
            throw err
          })
        }
        return new Response(new Uint8Array(await pdfWorkerBytesPromise), {
          headers: {
            'Content-Type': 'text/javascript; charset=utf-8',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, max-age=86400',
          },
        })
      },
    }), 'nlfm: pdf worker route')

    const sessionOf = (req: Request): string => new URL(req.url).searchParams.get('session') ?? ''
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/state`, methods: ['GET'], requestBody: 'buffered',
      fetch: async (req) => {
        const session = sessionOf(req)
        const mode = new URL(req.url).searchParams.get('mode') as Mode | null
        if (!session) return json({ ok: false, error: '缺少session参数' }, 400)
        const dir = await discoverSessionDir(ctx, store, session)
        let state = store.get(session)
        if (dir) {
          const saved = await readJsonIfExists<SessionState>(join(dir, 'state.json'))
          if (saved && (!mode || saved.mode === mode) && (!state || saved.rev > state.rev)) {
            state = store.apply(session, { op: 'replace', state: saved })
          }
        }
        if (!state && mode && MODES.includes(mode)) {
          state = store.apply(session, { op: 'replace', state: initialState(session, mode) })
        }
        if (!state) return json({ ok: false, error: '这个会话还没有状态，要带mode（auto、step、check）' }, 404)
        const hydrated = await hydrateStateFromDir(dir, state)
        if (hydrated.changed && hydrated.state.output) {
          state = store.apply(session, { op: 'output', output: hydrated.state.output }) ?? hydrated.state
        }
        const events = await readSessionEvents(ctx, session)
        if (events) {
          const liveTurnErr = extractLatestTurnFailure(events)
          if (liveTurnErr && !(liveTurnErr.code === 'ABORTED' && state.step === 'deliver')) {
            if (!state.turnError || state.turnError.code !== liveTurnErr.code || state.turnError.message !== liveTurnErr.message) {
              state = store.apply(session, { op: 'set', fields: { turnError: liveTurnErr } }) ?? state
            }
          } else if (!liveTurnErr && state.turnError) {
            state = store.apply(session, { op: 'set', fields: { turnError: null } }) ?? state
          }
        }
        return json({ ok: true, state })
      },
    }), 'nlfm: state route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/file`, methods: ['GET'], requestBody: 'buffered',
      fetch: async (req) => {
        const url = new URL(req.url)
        const session = sessionOf(req)
        const name = url.searchParams.get('name') ?? ''
        const dir = await discoverSessionDir(ctx, store, session)
        const type = Object.hasOwn(SERVED, name) ? SERVED[name] : undefined
        if (!dir || !type) return json({ ok: false, error: '没有这个文件' }, 404)
        try {
          const headers: Record<string, string> = { 'Content-Type': type, 'Cache-Control': 'private, no-cache' }
          if (url.searchParams.get('download') === '1') {
            const state = store.get(session)
            const dl = await resolveSessionDownload({
              sessionDir: dir, sessionId: session, file: name,
              ...(state?.paper.name ? { paperName: state.paper.name } : state?.intake?.paper.name ? { paperName: state.intake.paper.name } : {}),
            })
            if (!dl.ok) return json({ ok: false, error: dl.error }, dl.status)
            headers['Content-Disposition'] = contentDisposition(dl.downloadName)
            return new Response(await readFile(dl.filePath), { headers })
          }
          const safeFile = await resolveSessionPreviewFile(dir, name)
          if (!safeFile) return json({ ok: false, error: '文件还没生成' }, 404)
          return new Response(await readFile(safeFile), { headers })
        } catch {
          return json({ ok: false, error: '文件还没生成' }, 404)
        }
      },
    }), 'nlfm: file route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/download`, methods: ['GET'], requestBody: 'buffered',
      fetch: async (req) => {
        const url = new URL(req.url)
        const session = sessionOf(req)
        const file = url.searchParams.get('file') ?? undefined
        const format = url.searchParams.get('format') ?? undefined
        const rawIdx = url.searchParams.get('index')
        const index = rawIdx !== null && /^\d+$/.test(rawIdx) ? Number(rawIdx) : undefined
        const dir = await discoverSessionDir(ctx, store, session)
        let state = store.get(session)
        if (!state && dir) state = await readJsonIfExists<SessionState>(join(dir, 'state.json'))
        const paperName = state?.paper.name ?? state?.intake?.paper.name
        const res = await resolveSessionDownload({
          sessionDir: dir,
          sessionId: session,
          ...(file !== undefined ? { file } : {}),
          ...(index !== undefined ? { index } : {}),
          ...(paperName ? { paperName } : {}),
          ...(state?.delivered ? { delivered: state.delivered } : {}),
          ...(format !== undefined ? { format } : {}),
        })
        if (!res.ok) return json({ ok: false, error: res.error }, res.status)
        try {
          const bytes = res.body !== undefined ? res.body : await readFile(res.filePath)
          return new Response(bytes, {
            headers: {
              'Content-Type': res.contentType,
              'Content-Disposition': contentDisposition(res.downloadName),
              'Cache-Control': 'private, no-store',
            },
          })
        } catch {
          return json({ ok: false, error: '读取交付文件失败' }, 404)
        }
      },
    }), 'nlfm: download route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/profiles`, methods: ['GET'], requestBody: 'buffered',
      fetch: async () => {
        try {
          return json({ ok: true, profiles: schoolProfiles(await engine()) })
        } catch (err) {
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500)
        }
      },
    }), 'nlfm: profiles route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/preflight`, methods: ['POST'], requestBody: 'buffered',
      fetch: async (req) => {
        const session = sessionOf(req) || undefined
        const body = (await req.json().catch(() => ({}))) as {
          adoptRoute?: { provider?: unknown; model?: unknown }
        }
        const adoptRoute =
          body?.adoptRoute &&
          typeof body.adoptRoute.provider === 'string' &&
          body.adoptRoute.provider &&
          typeof body.adoptRoute.model === 'string' &&
          body.adoptRoute.model
            ? { provider: body.adoptRoute.provider, model: body.adoptRoute.model }
            : undefined
        try {
          const res = await preflightSessionModel(ctx, session, adoptRoute ? { adoptRoute } : {})
          return json(res)
        } catch (err) {
          return json({
            ok: false,
            error: `模型连通性检测失败：${err instanceof Error ? err.message : String(err)}`,
          })
        }
      },
    }), 'nlfm: model preflight route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/intake`, methods: ['POST'], requestBody: 'buffered',
      fetch: async (req) => {
        const session = sessionOf(req)
        const mode = new URL(req.url).searchParams.get('mode') as Mode | null
        if (!session || !mode || !MODES.includes(mode)) return json({ ok: false, error: '要session和mode（auto、step、check）' }, 400)
        const current = store.get(session)
        if (current && current.mode !== mode) return json({ ok: false, error: '这个会话的功能和交件时选的不一样' }, 409)
        if (current && current.step !== 'intake') return json({ ok: false, error: '这个会话已经开始了，交件区只在开始之前用' }, 409)
        let profiles: Map<string, string>
        try {
          profiles = new Map(schoolProfiles(await engine()).map((p) => [p.id, p.name]))
        } catch (err) {
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500)
        }
        const parsed = parseIntake(mode, await req.json().catch(() => ({})), profiles)
        if ('error' in parsed) return json({ ok: false, error: parsed.error }, 400)
        if (!current) store.apply(session, { op: 'replace', state: initialState(session, mode) })
        const state = store.apply(session, { op: 'set', fields: { intake: parsed.intake, error: null, turnError: null } })
        return json({ ok: true, state })
      },
    }), 'nlfm: intake route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/answer`, methods: ['POST'], requestBody: 'buffered',
      fetch: async (req) => {
        const body = (await req.json().catch(() => ({}))) as { ask?: unknown; option?: unknown }
        const option = typeof body.option === 'string' ? body.option : body.option === null ? null : undefined
        if (typeof body.ask !== 'string' || option === undefined) return json({ ok: false, error: 'body要{ask, option}' }, 400)
        const session = sessionOf(req)
        const ask = store.get(session)?.asks.find((a) => a.id === body.ask)
        if (!ask || (option !== null && !ask.options.some((o) => o.id === option))) return json({ ok: false, error: '没有这件事，或者没有这个选项' }, 404)
        const { chosen: _c, outcome: _o, ...rest } = ask
        const isAsyncSearch = body.ask === 'spec-supplement' && option === 'search'
        const nextAsk =
          option === null
            ? rest
            : isAsyncSearch
              ? { ...rest, chosen: option, outcome: { status: 'pending' as const, message: '正在联网检索配套模板…', at: Date.now() } }
              : { ...rest, chosen: option }
        const state = store.apply(session, { op: 'ask', ask: nextAsk })
        if (body.ask === SEARCH_ASK_ID) {
          const dir = await discoverSessionDir(ctx, store, session)
          if (dir) await markSearchedCandidateConfirmed(dir, option === 'confirm')
        }
        return json({ ok: true, state })
      },
    }), 'nlfm: answer route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/cover`, methods: ['POST'], requestBody: 'buffered',
      fetch: async (req) => {
        const session = sessionOf(req)
        const state = store.get(session)
        const dir = await discoverSessionDir(ctx, store, session)
        if (!state?.cover || !dir) return json({ ok: false, error: '这个会话还没有排过版，没有封面栏目' }, 404)
        const body = (await req.json().catch(() => ({}))) as { values?: unknown }
        const values = parseCoverValues(body.values, new Set(state.cover.fields.map((f) => f.key)))
        if ('error' in values) return json({ ok: false, error: values.error }, 400)
        await mergeCoverFile(dir, values.ok)
        const next = store.apply(session, { op: 'set', fields: { cover: applyCoverValues(state.cover, values.ok) } })
        return json({ ok: true, state: next })
      },
    }), 'nlfm: cover route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/quick-fix`, methods: ['POST'], requestBody: 'buffered',
      fetch: async (req) => {
        const session = sessionOf(req)
        const state = store.get(session)
        const dir = await discoverSessionDir(ctx, store, session)
        if (!state || !dir) return json({ ok: false, error: '当前会话还没排过版，暂时无法保存补录内容' }, 404)
        if (state.mode === 'check') return json({ ok: false, error: '“只帮我查”只做检查，不修改论文内容' }, 409)
        const parsed = parseQuickFixBody(await req.json().catch(() => ({})))
        if ('error' in parsed) return json({ ok: false, error: parsed.error }, 400)
        await mergeQuickFixFile(dir, parsed.ok)
        let nextCover = state.cover
        if (parsed.ok.titleEn?.trim()) {
          await mergeCoverFile(dir, { titleEn: parsed.ok.titleEn.trim() })
          nextCover = applyCoverValues(state.cover, { titleEn: parsed.ok.titleEn.trim() })
        }
        const nextQuickFix = applyQuickFixToState(state.quickFix, parsed.ok)
        const next = store.apply(session, {
          op: 'set',
          fields: {
            ...(nextCover ? { cover: nextCover } : {}),
            ...(nextQuickFix ? { quickFix: nextQuickFix } : {}),
            error: null,
          },
        })
        return json({ ok: true, state: next, labels: parsed.labels })
      },
    }), 'nlfm: quick-fix route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/format-item`, methods: ['POST'], requestBody: 'buffered',
      fetch: async (req) => {
        const session = sessionOf(req)
        const state = store.get(session)
        const dir = await discoverSessionDir(ctx, store, session)
        if (!state || !dir) return json({ ok: false, error: '当前会话还没完成准备段，暂时没有格式清单可改' }, 404)
        if (state.mode === 'check') return json({ ok: false, error: '“只帮我查”只做检查，不修改格式和文件' }, 409)
        if (!state.profile.items.length) return json({ ok: false, error: '格式清单还没生成，请等准备段完成再改' }, 409)
        const parsed = parseFormatEditBody(await req.json().catch(() => ({})))
        if ('error' in parsed) return json({ ok: false, error: parsed.error }, 400)
        const e = await engine()
        const diskProfile = (await readJsonIfExists<Profile>(join(dir, 'profile.json'))) ?? {
          id: state.profile.id || 'custom',
          name: state.profile.name || '当前格式',
          version: '1.0',
          basis: '用户修改',
          items: state.profile.items,
        }
        const recorded = await recordUserEdits(e, dir, diskProfile, parsed.ok)
        if (!recorded.ok) return json({ ok: false, error: recorded.error }, 400)
        await writeFile(join(dir, 'profile.json'), `${JSON.stringify(recorded.profile, null, 2)}\n`, 'utf8')
        const next = store.apply(session, {
          op: 'set',
          fields: {
            profile: { id: recorded.profile.id, name: recorded.profile.name, items: recorded.profile.items },
            error: null,
          },
        })
        return json({ ok: true, state: next, applied: recorded.applied })
      },
    }), 'nlfm: format-item route')
    c.effect(() => conn.fetch.register({
      path: `${API_PREFIX}/update`, methods: ['GET', 'POST'], requestBody: 'buffered',
      fetch: async (req) => {
        try {
          if (req.method === 'GET') {
            const forceCheck = new URL(req.url).searchParams.get('check') === '1'
            return json({ ok: true, status: await updater.getStatus({ forceCheck }) })
          }
          const body = (await req.json().catch(() => ({}))) as {
            action?: string
            autoUpdate?: boolean
            forceRebuild?: boolean
          }
          if (body.action === 'settings') {
            if (typeof body.autoUpdate !== 'boolean') return json({ ok: false, error: '请提供布尔类型的 autoUpdate' }, 400)
            const status = await updater.setAutoUpdate(body.autoUpdate, () => !hasAnyActiveSession())
            return json({ ok: true, status })
          }
          if (body.action === 'apply') {
            if (hasAnyActiveSession()) {
              return json({ ok: false, error: '当前有会话正在执行排版或检查，请等本轮跑完再点一键更新' }, 409)
            }
            const res = await updater.apply({ ...(body.forceRebuild ? { forceRebuild: true } : {}) })
            return json({ ok: true, updated: res.updated, status: res.status })
          }
          const status = await updater.check({ fetchRemote: true })
          return json({ ok: true, status })
        } catch (err) {
          return json({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500)
        }
      },
    }), 'nlfm: github update route')
  })
}
