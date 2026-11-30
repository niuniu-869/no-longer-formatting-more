/**
 * 开排前模型可用性预检与 DeepSeek 路由自动对齐（兼容 dsh 0.2.0.x – 0.2.2.x）：
 *
 * 1. 解决新建 profile（如 thesis）继承 `agent-default-model: { provider: "deepseek-official", model: "deepseek-flash" }`、
 *    未配 API Key 却已登录 DeepSeek 账号（`deepseek-account` 可用）时，首轮直接走 `deepseek-official` 触发 HTTP 401 的问题：
 *    若当前会话尚未显式手选 `deepseek-official`，而 `deepseek-official` 不可用且 `deepseek-account` 已加载可用模型并通过实测，
 *    自动把本会话和默认模型切到 `deepseek-account` 对应模型。
 * 2. 在用户点击「开始排 / 开始 / 开始检查 / 一键重试」时，先在插件层用极小 1-token 流式探针实测当前模型连通性与鉴权：
 *    - 可用（收到首个有效流分片或正常结束）才放行上传与对话轮次；
 *    - 不可用（401 API密钥无效、未配置凭证、账号退出登录、402 额度不足、网关超时等）当场在插件层拦截，不消耗空白会话，不上传半截消息。
 */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelPreflightResult } from './shared.ts'

export interface ModelRouteSelection {
  provider: string
  model: string
  reasoningEffort?: string
}

interface CatalogModelEntry {
  id: string
  name?: string
  reasoning?: {
    efforts?: readonly { id: string; name?: string }[]
    defaultEffort?: string
  }
}

interface CatalogGroup {
  id: string
  name: string
  models: readonly CatalogModelEntry[]
}

interface CatalogFailure {
  id: string
  name: string
  message: string
}

export interface ProviderCatalogSnapshot {
  defaultSelection?: ModelRouteSelection
  routableProviders: readonly string[]
  groups: readonly CatalogGroup[]
  failures: readonly CatalogFailure[]
}

interface ProbeOutcome {
  ok: boolean
  code?: string
  status?: number
  rawMessage?: string
}

const PROBE_SUCCESS_TTL_MS = 30_000
const CATALOG_TTL_MS = 10_000
const DEFAULT_PROBE_TIMEOUT_MS = 25_000

const probeSuccessCache = new Map<string, number>()
let cachedCatalog: { at: number; ctxRef: WeakRef<object>; value: ProviderCatalogSnapshot } | undefined

export function clearModelPreflightCache(): void {
  probeSuccessCache.clear()
  cachedCatalog = undefined
}

function getOptionalService<T>(ctx: Context, name: string): T | undefined {
  try {
    return (ctx as unknown as { get?: (k: string) => unknown }).get?.(name) as T | undefined
  } catch {
    return undefined
  }
}

function cleanSelection(raw: unknown): ModelRouteSelection | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as { provider?: unknown; model?: unknown; reasoningEffort?: unknown }
  if (typeof r.provider !== 'string' || !r.provider || typeof r.model !== 'string' || !r.model) return undefined
  return {
    provider: r.provider,
    model: r.model,
    ...(typeof r.reasoningEffort === 'string' && r.reasoningEffort ? { reasoningEffort: r.reasoningEffort } : {}),
  }
}

/** 读取当前会话准备使用的模型路由，并区分是会话内显式选定的还是回退读 `agentDefaultModel` 默认值。 */
export function inspectSessionModelSelection(
  ctx: Context,
  sessionId: string | undefined,
  sessionObjOverride?: unknown,
): { selection?: ModelRouteSelection; explicit: boolean } {
  const sessionsSvc = getOptionalService<{ get?: (id: string) => unknown }>(ctx, 'sessions')
  const sessionObj = (sessionObjOverride ?? (sessionId ? sessionsSvc?.get?.(sessionId) : undefined)) as
    | {
        requestHeader?: () => { config?: unknown } | undefined
        snapshotEvents?: () => readonly unknown[]
      }
    | undefined

  if (sessionObj) {
    const projections = getOptionalService<{
      stateOf?: (session: unknown, key: string) => { pending?: unknown; lastUsed?: unknown } | undefined
    }>(ctx, 'sessionProjections')
    try {
      const proj = projections?.stateOf?.(sessionObj, 'modelSelection')
      const fromProj = cleanSelection(proj?.pending) ?? cleanSelection(proj?.lastUsed)
      if (fromProj) return { selection: fromProj, explicit: true }
    } catch {
      // 忽略未注册投影
    }
    try {
      const fromHeader = cleanSelection(sessionObj.requestHeader?.()?.config)
      if (fromHeader) return { selection: fromHeader, explicit: true }
    } catch {
      // 忽略
    }
    try {
      const events = sessionObj.snapshotEvents?.()
      if (events?.length) {
        for (let i = events.length - 1; i >= 0; i -= 1) {
          const ev = events[i] as { type?: string; data?: unknown }
          if (ev?.type === 'model/selection') {
            const hit = cleanSelection(ev.data)
            if (hit) return { selection: hit, explicit: true }
          }
          if (ev?.type === 'request/header') {
            const hit = cleanSelection((ev.data as { header?: { config?: unknown } } | undefined)?.header?.config)
            if (hit) return { selection: hit, explicit: true }
          }
        }
      }
    } catch {
      // 忽略
    }
  }

  const defaultModelSvc = getOptionalService<{ currentSelection?: () => unknown }>(ctx, 'agentDefaultModel')
  const def = cleanSelection(defaultModelSvc?.currentSelection?.())
  return { ...(def ? { selection: def } : {}), explicit: false }
}

/** 获取当前已注册提供商的可用模型目录及失败诊断。 */
export async function loadProviderCatalog(ctx: Context, opts: { useCache?: boolean } = {}): Promise<ProviderCatalogSnapshot> {
  const now = Date.now()
  if (opts.useCache && cachedCatalog && cachedCatalog.ctxRef.deref() === (ctx as unknown as object) && now - cachedCatalog.at < CATALOG_TTL_MS) {
    return cachedCatalog.value
  }
  const controller = getOptionalService<{
    modelCatalog?: () => Promise<{
      default?: unknown
      routableProviders?: readonly string[]
      groups?: readonly CatalogGroup[]
      failures?: readonly CatalogFailure[]
    }>
  }>(ctx, 'sessionController')

  if (typeof controller?.modelCatalog === 'function') {
    const raw = await controller.modelCatalog()
    const def = cleanSelection(raw.default)
    const snap: ProviderCatalogSnapshot = {
      ...(def ? { defaultSelection: def } : {}),
      routableProviders: raw.routableProviders ?? (raw.groups ?? []).filter((g) => g.models.length > 0).map((g) => g.id),
      groups: raw.groups ?? [],
      failures: raw.failures ?? [],
    }
    cachedCatalog = { at: now, ctxRef: new WeakRef(ctx as unknown as object), value: snap }
    return snap
  }

  const llm = getOptionalService<{
    listProviders?: () => readonly { id: string; name: string }[]
    listModels?: (provider: string) => Promise<readonly { id: string; name?: string }[]>
    resolveModelInfo?: (provider: string, model: string) => Promise<{ reasoning?: CatalogModelEntry['reasoning'] }>
  }>(ctx, 'llm')
  if (!llm?.listProviders || !llm.listModels) {
    return { routableProviders: [], groups: [], failures: [] }
  }

  const providers = llm.listProviders()
  const groups: CatalogGroup[] = []
  const failures: CatalogFailure[] = []
  await Promise.all(
    providers.map(async (p) => {
      try {
        const listed = await llm.listModels!(p.id)
        const models: CatalogModelEntry[] = await Promise.all(
          listed.map(async (m) => {
            const info = await llm.resolveModelInfo?.(p.id, m.id).catch(() => undefined)
            return {
              id: m.id,
              ...(m.name ? { name: m.name } : {}),
              ...(info?.reasoning ? { reasoning: info.reasoning } : {}),
            }
          }),
        )
        if (models.length > 0) groups.push({ id: p.id, name: p.name, models })
      } catch (err) {
        failures.push({
          id: p.id,
          name: p.name,
          message: err instanceof Error ? err.message : String(err),
        })
      }
    }),
  )
  const def = inspectSessionModelSelection(ctx, undefined).selection
  const snap: ProviderCatalogSnapshot = {
    ...(def ? { defaultSelection: def } : {}),
    routableProviders: groups.map((g) => g.id),
    groups,
    failures,
  }
  cachedCatalog = { at: now, ctxRef: new WeakRef(ctx as unknown as object), value: snap }
  return snap
}

/** 在同系可用提供商（如 deepseek-account）里匹配对等模型与兼容的推理强度。 */
export function matchSiblingModel(
  group: CatalogGroup,
  requestedModel: string,
  requestedEffort?: string,
): ModelRouteSelection | undefined {
  if (!group.models.length) return undefined
  const lower = requestedModel.toLowerCase()
  const chosen =
    group.models.find((m) => m.id === requestedModel) ??
    (lower.includes('flash') ? group.models.find((m) => m.id.toLowerCase().includes('flash')) : undefined) ??
    (lower.includes('reasoner') ? group.models.find((m) => m.id.toLowerCase().includes('reasoner')) : undefined) ??
    (lower.includes('chat') ? group.models.find((m) => m.id.toLowerCase().includes('chat') || m.id.toLowerCase().includes('flash')) : undefined) ??
    group.models[0]!
  const supportedEfforts = chosen.reasoning?.efforts?.map((e) => e.id) ?? []
  const effort =
    requestedEffort && supportedEfforts.includes(requestedEffort)
      ? requestedEffort
      : chosen.reasoning?.defaultEffort
  return {
    provider: group.id,
    model: chosen.id,
    ...(effort ? { reasoningEffort: effort } : {}),
  }
}

async function applySelectionToSessionAndDefault(
  ctx: Context,
  sessionId: string | undefined,
  selection: ModelRouteSelection,
): Promise<void> {
  const controller = getOptionalService<{
    selectModel?: (req: { sessionId: string; provider: string; model: string; reasoningEffort?: string }) => Promise<unknown>
  }>(ctx, 'sessionController')
  if (sessionId && typeof controller?.selectModel === 'function') {
    await controller
      .selectModel({
        sessionId,
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
      })
      .catch(() => undefined)
  }
  const defaultModelSvc = getOptionalService<{
    saveSelection?: (next: ModelRouteSelection) => Promise<void>
  }>(ctx, 'agentDefaultModel')
  if (typeof defaultModelSvc?.saveSelection === 'function') {
    await defaultModelSvc.saveSelection(selection).catch(() => undefined)
  }
}

/** 用极小 1-token 请求实测模型路由真能调通；一收到首个有效内容分片立即中止流，成功结果短期缓存 30 秒，失败永不缓存。 */
export async function probeModelLive(
  ctx: Context,
  route: ModelRouteSelection,
  opts: { timeoutMs?: number; useCache?: boolean } = {},
): Promise<ProbeOutcome> {
  const llm = getOptionalService<{
    prepareCall?: (
      config: { provider: string; model: string; maxTokens?: number; reasoningEffort?: string },
      signal?: AbortSignal,
      configure?: (
        controls: Record<string, unknown>,
        modelInfo: { reasoning?: { efforts?: readonly { id: string }[] } },
      ) => Record<string, unknown>,
    ) => Promise<{
      config: { provider: string; model: string; maxTokens?: number; reasoningEffort?: string }
      stream: (options: Record<string, unknown>) => AsyncIterable<unknown>
    }>
    stream?: (options: Record<string, unknown>) => AsyncIterable<unknown>
  }>(ctx, 'llm')

  if (!llm || (typeof llm.prepareCall !== 'function' && typeof llm.stream !== 'function')) {
    return { ok: true }
  }

  const cacheKey = `${route.provider}::${route.model}`
  const now = Date.now()
  if (opts.useCache === true) {
    const hitAt = probeSuccessCache.get(cacheKey)
    if (hitAt !== undefined && now - hitAt < PROBE_SUCCESS_TTL_MS) {
      return { ok: true }
    }
  }

  const timeoutMs = Math.max(1_000, opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS)
  const abortCtl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    abortCtl.abort()
  }, timeoutMs)

  const messages = [{ role: 'user', content: [{ type: 'text', text: '1' }] }]

  try {
    let streamIter: AsyncIterable<unknown>
    if (typeof llm.prepareCall === 'function') {
      const prepared = await llm.prepareCall(
        { provider: route.provider, model: route.model, maxTokens: 16 },
        abortCtl.signal,
        (controls, modelInfo) => {
          const minEffort = modelInfo?.reasoning?.efforts?.[0]?.id
          return {
            ...controls,
            ...(minEffort ? { reasoningEffort: minEffort } : {}),
          }
        },
      )
      streamIter = prepared.stream({
        ...prepared.config,
        messages,
        signal: abortCtl.signal,
      })
    } else {
      streamIter = llm.stream!({
        provider: route.provider,
        model: route.model,
        maxTokens: 16,
        messages,
        signal: abortCtl.signal,
      })
    }

    let gotContent = false
    for await (const rawChunk of streamIter) {
      const chunk = rawChunk as {
        type?: string
        reason?: { kind?: string; failure?: { code?: unknown; status?: unknown; message?: unknown } }
      }
      if (!chunk?.type) continue
      if (
        chunk.type === 'text-delta' ||
        chunk.type === 'reasoning-delta' ||
        chunk.type === 'tool-call-delta' ||
        chunk.type === 'block-end'
      ) {
        gotContent = true
        abortCtl.abort()
        break
      }
      if (chunk.type === 'finish') {
        const kind = chunk.reason?.kind
        if (kind === 'stop' || kind === 'max-tokens' || kind === 'tool-calls') {
          gotContent = true
          break
        }
        if (kind === 'error' || kind === 'aborted') {
          if (gotContent) break
          const f = chunk.reason?.failure
          const code = timedOut ? 'TIMEOUT' : typeof f?.code === 'string' ? f.code : undefined
          const status = typeof f?.status === 'number' ? f.status : undefined
          const rawMessage = typeof f?.message === 'string' ? f.message : ''
          return {
            ok: false,
            ...(code ? { code } : {}),
            ...(status !== undefined ? { status } : {}),
            rawMessage,
          }
        }
      }
    }

    if (gotContent) {
      probeSuccessCache.set(cacheKey, Date.now())
      return { ok: true }
    }
    if (timedOut) {
      return { ok: false, code: 'TIMEOUT', rawMessage: '模型连接超时' }
    }
    probeSuccessCache.set(cacheKey, Date.now())
    return { ok: true }
  } catch (err) {
    if (timedOut) {
      return { ok: false, code: 'TIMEOUT', rawMessage: '模型连接超时' }
    }
    const e = err as { code?: unknown; status?: unknown; failure?: { code?: unknown; status?: unknown; message?: unknown }; message?: unknown }
    const code =
      typeof e?.code === 'string'
        ? e.code
        : typeof e?.failure?.code === 'string'
          ? e.failure.code
          : undefined
    const status =
      typeof e?.status === 'number'
        ? e.status
        : typeof e?.failure?.status === 'number'
          ? e.failure.status
          : /\bHTTP\s*401\b/i.test(String(e?.message ?? ''))
            ? 401
            : /\bHTTP\s*402\b/i.test(String(e?.message ?? ''))
              ? 402
              : /\bHTTP\s*429\b/i.test(String(e?.message ?? ''))
                ? 429
                : undefined
    const rawMessage =
      typeof e?.failure?.message === 'string'
        ? e.failure.message
        : err instanceof Error
          ? err.message
          : String(err)
    return {
      ok: false,
      ...(code ? { code } : {}),
      ...(status !== undefined ? { status } : {}),
      rawMessage,
    }
  } finally {
    clearTimeout(timer)
  }
}

export function formatPreflightFailureMessage(
  provider: string,
  model: string,
  code: string | undefined,
  status: number | undefined,
  rawMessage: string | undefined,
  hasAccountAlternative: boolean,
): string {
  const msg = (rawMessage ?? '').trim()
  const isSignIn =
    provider === 'deepseek-account' ||
    code === 'ACCOUNT_SIGN_IN_REQUIRED' ||
    code === 'ACCOUNT_SIGNED_OUT' ||
    /sign[\s_-]*in|登录.*deepseek/i.test(msg)
  const isAuth =
    code === 'AUTH' ||
    code === 'MISSING_CREDENTIAL' ||
    status === 401 ||
    status === 403 ||
    /api[\s_-]*key|no api key|credential|密钥|unauthorized|401/i.test(msg)
  const isQuota =
    code === 'QUOTA' ||
    code === 'ACCOUNT_QUOTA' ||
    status === 402 ||
    status === 429 ||
    /quota|insufficient|balance|额度|余额不足|rate[\s_-]*limit/i.test(msg)

  if (isAuth && hasAccountAlternative) {
    return '当前所选DeepSeek API密钥无效或未配置（HTTP 401），已拦截本次启动：可点右侧「改用已登录的DeepSeek账号开始」，或点「打开模型设置」填好有效API密钥后再试。'
  }
  if (isSignIn && (isAuth || code === 'ACCOUNT_SIGN_IN_REQUIRED' || code === 'ACCOUNT_SIGNED_OUT')) {
    return '当前DeepSeek账号登录状态不可用，已拦截本次启动：请先点左下角「设置」重新登录账号（或在「设置 → 模型」配置API密钥），确认可用后再点开始。'
  }
  if (isAuth) {
    return '当前模型不可用（API密钥无效或未配置），已拦截本次启动：请先点「打开模型设置」填好有效的API密钥（或在左下角「设置」登录DeepSeek账号），确认可用后再点开始。'
  }
  if (isQuota) {
    return '当前模型不可用（账户额度不足或请求受限），已拦截本次启动：请先充值额度、切换其他可用模型或稍候再点开始。'
  }
  if (code === 'TIMEOUT' || /timeout|timed out|econn|enotfound|fetch failed|transport/i.test(msg)) {
    return `连接模型服务（${provider}/${model}）超时或网络不可达，已拦截本次启动：请检查网络与模型地址设置后再点开始。`
  }
  if (code === 'NO_ADAPTER' || /no adapter|unavailable/i.test(msg)) {
    return `当前未找到可用的模型路由（${provider}/${model}），已拦截本次启动：请先在「设置 → 模型」配置可用模型后再点开始。`
  }
  const brief = msg.length > 80 ? `${msg.slice(0, 80)}…` : msg
  return `当前模型（${provider}/${model}）暂不可用${brief ? `（${brief}）` : ''}，已拦截本次启动：请先在「设置 → 模型」排查后再点开始。`
}

/**
 * 开排前完整预检：
 * 1. 若会话未显式选定 `deepseek-official`（只是继承 profile 默认值）且 `deepseek-official` 无可用密钥/列表报错，
 *    而 `deepseek-account` 已登录可用，则自动切换至 `deepseek-account` 并实测放行；
 * 2. 对最终选定路由做真实 1-token 流式连通性验证，不可用则返回 `ok: false` 供前端当场拦截。
 */
/**
 * 检测当前会话的沙箱策略与 PTC 工作流运行时 / 本地沙箱是否兼容：
 * 1. 当 ptcRuntime.sandboxMode === undefined 时，dsh-workflow-ptc 仅允许 danger-full-access；
 * 2. 在 Windows 等启用本地 ACL 沙箱（dsh-sandbox-local / windows-acl）的环境，非完全权限下实际预试
 *    `sandbox.confine()`，若工作区 ACL 写入失败（如 Win32 5 SetNamedSecurityInfoW / SANDBOX_PREPARATION_FAILED），
 *    在点击「开始排」的毫秒级当场拦截并提示用户切换到「完全权限」，避免进入工作流后所有子代理全军覆没。
 */
export async function checkWorkflowSandboxCompatibility(
  ctx: Context,
  sessionId: string | undefined,
): Promise<ModelPreflightResult | undefined> {
  const runtime = getOptionalService<{ sandboxMode?: string }>(ctx, 'ptcRuntime')
  const policySvc = getOptionalService<{
    resolve?: (req?: { session?: unknown }) => { mode?: string; workspaceRoot?: string; sessionId?: string } | undefined
  }>(ctx, 'sandboxPolicy')
  if (!policySvc?.resolve) return undefined
  const sessionsSvc = getOptionalService<{ get?: (id: string) => unknown }>(ctx, 'sessions')
  const sessionObj = sessionId ? sessionsSvc?.get?.(sessionId) : undefined
  let resolved: { mode?: string; workspaceRoot?: string; sessionId?: string } | undefined
  try {
    resolved = policySvc.resolve(sessionObj ? { session: sessionObj } : undefined)
  } catch {
    resolved = undefined
  }
  let mode = resolved?.mode
  let workspaceRoot = resolved?.workspaceRoot
  // 空白会话尚未挂进内存 sessions Map 时，兜底从 sessionQuery 读取最新 sandbox/mode 事件与工作区 cwd
  if (!sessionObj && sessionId) {
    const query = getOptionalService<{
      readSession?: (id: string) => Promise<{ session?: { cwd?: string }; events?: readonly unknown[] }>
    }>(ctx, 'sessionQuery')
    if (query?.readSession) {
      const loaded = await query.readSession(sessionId).catch(() => undefined)
      if (loaded?.session?.cwd) workspaceRoot = loaded.session.cwd
      if (loaded?.events?.length) {
        for (let i = loaded.events.length - 1; i >= 0; i -= 1) {
          const ev = loaded.events[i] as { type?: string; data?: { mode?: unknown } }
          if (ev?.type === 'sandbox/mode' && typeof ev.data?.mode === 'string') {
            mode = ev.data.mode
            break
          }
        }
      }
    }
  }
  if (!mode || mode === 'danger-full-access') return undefined
  const modeLabel = mode === 'workspace-write' ? '工作区内修改（workspace-write）' : mode === 'read-only' ? '仅可查看（read-only）' : mode
  if (runtime && runtime.sandboxMode === undefined) {
    return {
      ok: false,
      code: 'WORKFLOW_SANDBOX_UNSUPPORTED',
      sandboxMode: mode,
      workflowBlocked: true,
      error: `当前权限模式为「${modeLabel}」，当前工作流运行时无法在该模式下启动排版子代理。请先在左下角权限图标处切换到「完全权限」，再点开始。`,
    }
  }
  const sandboxSvc = getOptionalService<{
    confine?: (
      argv: readonly string[],
      policy: { mode: string; workspaceRoot: string; sessionId?: string },
      signal?: AbortSignal,
    ) => Promise<unknown>
  }>(ctx, 'sandbox')
  if (sandboxSvc?.confine && workspaceRoot) {
    try {
      const probePolicy: { mode: string; workspaceRoot: string; sessionId?: string } = {
        ...resolved,
        mode,
        workspaceRoot,
        ...(resolved?.sessionId ?? sessionId ? { sessionId: resolved?.sessionId ?? sessionId } : {}),
      }
      await sandboxSvc.confine([process.execPath, '-e', '0'], probePolicy, AbortSignal.timeout(5_000))
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err)
      const shortDetail = detail.length > 120 ? `${detail.slice(0, 120)}…` : detail
      return {
        ok: false,
        code: 'WORKFLOW_SANDBOX_UNSUPPORTED',
        sandboxMode: mode,
        workflowBlocked: true,
        error: `当前权限模式为「${modeLabel}」，但本机无法为工作区启用隔离沙箱（${shortDetail}），排版子代理将无法启动。请先在左下角权限图标处切换到「完全权限」，再点开始。`,
      }
    }
  }
  return undefined
}

export async function preflightSessionModel(
  ctx: Context,
  sessionId: string | undefined,
  opts: { adoptRoute?: { provider: string; model: string }; timeoutMs?: number; skipSandboxCheck?: boolean } = {},
): Promise<ModelPreflightResult> {
  if (!opts.skipSandboxCheck) {
    const sandboxBlock = await checkWorkflowSandboxCompatibility(ctx, sessionId)
    if (sandboxBlock) return sandboxBlock
  }
  const llm = getOptionalService<unknown>(ctx, 'llm')
  const controller = getOptionalService<unknown>(ctx, 'sessionController')
  if (!llm && !controller) {
    return { ok: true }
  }

  if (opts.adoptRoute?.provider && opts.adoptRoute?.model) {
    const adopted: ModelRouteSelection = { provider: opts.adoptRoute.provider, model: opts.adoptRoute.model }
    const probe = await probeModelLive(ctx, adopted, opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {})
    if (!probe.ok) {
      return {
        ok: false,
        provider: adopted.provider,
        model: adopted.model,
        ...(probe.code ? { code: probe.code } : {}),
        ...(probe.status !== undefined ? { status: probe.status } : {}),
        error: formatPreflightFailureMessage(adopted.provider, adopted.model, probe.code, probe.status, probe.rawMessage, false),
      }
    }
    await applySelectionToSessionAndDefault(ctx, sessionId, adopted)
    return { ok: true, provider: adopted.provider, model: adopted.model }
  }

  const { selection, explicit } = inspectSessionModelSelection(ctx, sessionId)
  const catalog = await loadProviderCatalog(ctx, { useCache: true })
  const accountGroup = catalog.groups.find((g) => g.id === 'deepseek-account' && g.models.length > 0)
  const officialGroup = catalog.groups.find((g) => g.id === 'deepseek-official' && g.models.length > 0)

  if (!selection) {
    const firstGroup = accountGroup ?? officialGroup ?? catalog.groups[0]
    if (!firstGroup || !firstGroup.models[0]) {
      return {
        ok: false,
        code: 'MISSING_CREDENTIAL',
        error: '当前尚未配置任何可用模型，已拦截本次启动：请先点「打开模型设置」填写API密钥，或在左下角「设置」登录DeepSeek账号后再点开始。',
      }
    }
    const fallback: ModelRouteSelection = { provider: firstGroup.id, model: firstGroup.models[0].id }
    const probe = await probeModelLive(ctx, fallback, opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {})
    if (!probe.ok) {
      return {
        ok: false,
        provider: fallback.provider,
        model: fallback.model,
        ...(probe.code ? { code: probe.code } : {}),
        ...(probe.status !== undefined ? { status: probe.status } : {}),
        error: formatPreflightFailureMessage(fallback.provider, fallback.model, probe.code, probe.status, probe.rawMessage, false),
      }
    }
    await applySelectionToSessionAndDefault(ctx, sessionId, fallback)
    return { ok: true, provider: fallback.provider, model: fallback.model }
  }

  // 情形 A：默认路由仍停在 deepseek-official，而目录阶段已知其无有效密钥（如 DSH 0.2.2-rc.5 的 /models 401 或空目录）
  if (selection.provider === 'deepseek-official' && !officialGroup) {
    const catFail = catalog.failures.find((f) => f.id === 'deepseek-official')
    if (accountGroup) {
      const sibling = matchSiblingModel(accountGroup, selection.model, selection.reasoningEffort)
      if (sibling) {
        const accountProbe = await probeModelLive(ctx, sibling, opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {})
        if (accountProbe.ok) {
          if (!explicit) {
            await applySelectionToSessionAndDefault(ctx, sessionId, sibling)
            return {
              ok: true,
              provider: sibling.provider,
              model: sibling.model,
              switchedFrom: 'deepseek-official',
            }
          }
          return {
            ok: false,
            code: 'AUTH',
            status: 401,
            provider: selection.provider,
            model: selection.model,
            error: formatPreflightFailureMessage(selection.provider, selection.model, 'AUTH', 401, catFail?.message, true),
            alternativeRoute: { provider: sibling.provider, model: sibling.model, label: '已登录的DeepSeek账号' },
          }
        }
      }
    }
    return {
      ok: false,
      code: 'AUTH',
      ...(catFail && /401/.test(catFail.message) ? { status: 401 } : {}),
      provider: selection.provider,
      model: selection.model,
      error: formatPreflightFailureMessage(selection.provider, selection.model, 'AUTH', 401, catFail?.message ?? 'API密钥无效或未配置', false),
    }
  }

  // 情形 B：实测当前路由 1-token 流式请求（拦截静态目录未验出的错填密钥、402 欠费或网络不通）
  const probe = await probeModelLive(ctx, selection, opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {})
  if (probe.ok) {
    return { ok: true, provider: selection.provider, model: selection.model }
  }

  const isOfficialAuthFail =
    selection.provider === 'deepseek-official' &&
    (probe.code === 'AUTH' ||
      probe.code === 'MISSING_CREDENTIAL' ||
      probe.status === 401 ||
      probe.status === 403 ||
      /api[\s_-]*key|no api key|credential|401|unauthorized/i.test(probe.rawMessage ?? ''))

  if (isOfficialAuthFail && accountGroup) {
    const sibling = matchSiblingModel(accountGroup, selection.model, selection.reasoningEffort)
    if (sibling) {
      const accountProbe = await probeModelLive(ctx, sibling, opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {})
      if (accountProbe.ok) {
        if (!explicit) {
          await applySelectionToSessionAndDefault(ctx, sessionId, sibling)
          return {
            ok: true,
            provider: sibling.provider,
            model: sibling.model,
            switchedFrom: 'deepseek-official',
          }
        }
        return {
          ok: false,
          code: probe.code ?? 'AUTH',
          ...(probe.status !== undefined ? { status: probe.status } : {}),
          provider: selection.provider,
          model: selection.model,
          error: formatPreflightFailureMessage(selection.provider, selection.model, probe.code ?? 'AUTH', probe.status ?? 401, probe.rawMessage, true),
          alternativeRoute: { provider: sibling.provider, model: sibling.model, label: '已登录的DeepSeek账号' },
        }
      }
    }
  }

  return {
    ok: false,
    provider: selection.provider,
    model: selection.model,
    ...(probe.code ? { code: probe.code } : {}),
    ...(probe.status !== undefined ? { status: probe.status } : {}),
    error: formatPreflightFailureMessage(selection.provider, selection.model, probe.code, probe.status, probe.rawMessage, false),
  }
}

/**
 * 在 `agent/created`（step preparation 之前）检查是否需要把失效的默认 `deepseek-official` 对齐到已登录的 `deepseek-account`；
 * 返回目标路由（无需切换返回 undefined）。避免在 DSH 0.2.2+ 的 `agent/request` 中修改 provider/model 触发契约报错。
 */
export async function resolveAlignedRouteIfDefaultOfficialBroken(
  ctx: Context,
  agent: unknown,
  cur: { provider?: string; model?: string; reasoningEffort?: string },
): Promise<ModelRouteSelection | undefined> {
  if (cur.provider !== 'deepseek-official' || !cur.model) return undefined
  const sessionObj = (agent as { session?: { id?: string } } | undefined)?.session
  const { explicit } = inspectSessionModelSelection(ctx, sessionObj?.id, sessionObj)
  if (explicit) return undefined
  try {
    const catalog = await loadProviderCatalog(ctx, { useCache: true })
    const officialGroup = catalog.groups.find((g) => g.id === 'deepseek-official' && g.models.length > 0)
    if (officialGroup) return undefined
    const accountGroup = catalog.groups.find((g) => g.id === 'deepseek-account' && g.models.length > 0)
    if (!accountGroup) return undefined
    const sibling = matchSiblingModel(accountGroup, cur.model, cur.reasoningEffort)
    if (!sibling) return undefined
    const defaultModelSvc = getOptionalService<{ saveSelection?: (next: ModelRouteSelection) => Promise<void> }>(ctx, 'agentDefaultModel')
    void defaultModelSvc?.saveSelection?.(sibling)?.catch(() => undefined)
    return sibling
  } catch {
    return undefined
  }
}

/**
 * 兜底：若用户未走插件按钮、直接在对话输入框发消息，且当前会话未显式指定 `deepseek-official`、
 * 但 profile 默认 `deepseek-official` 在目录层已不可用而 `deepseek-account` 可用，则在旧版 DSH 的 `agent/request` 自动切到账号路由。
 */
export async function alignAgentRequestIfDefaultOfficialBroken<T extends { provider?: string; model?: string; reasoningEffort?: unknown }>(
  ctx: Context,
  agent: unknown,
  req: T,
): Promise<T> {
  const sibling = await resolveAlignedRouteIfDefaultOfficialBroken(ctx, agent, {
    ...(req.provider ? { provider: req.provider } : {}),
    ...(req.model ? { model: req.model } : {}),
    ...(typeof req.reasoningEffort === 'string' ? { reasoningEffort: req.reasoningEffort } : {}),
  })
  if (!sibling) return req
  return {
    ...req,
    provider: sibling.provider,
    model: sibling.model,
    ...(sibling.reasoningEffort ? { reasoningEffort: sibling.reasoningEffort as T['reasoningEffort'] } : {}),
  }
}
