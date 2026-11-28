/**
 * 派子 agent：每个任务先在会话的名额池里领名额（pool.ts），领到才起，一个任务一次 workflow 运行。
 * 预算从这个子 agent 真正开始算（领到名额的时候），排队的时间不算；另可给一个绝对截止时间（这一段的总预算）。
 * 起子 agent 失败（多半是宿主名额被别处占着：ACTIVATION_LIMIT_REACHED）不算它交了也不算它失败，等几秒在预算内再起，最多几次。
 * 起来了但这一轮对话出错结束（outcome failed：网关回 Upstream service temporarily unavailable 之类）也一样，在同一个名额上等一会儿再起，
 * 不算返工；子 agent 自己结束却没交结构化结果（outcome completed）的才算“失败”，交给调用方带说明返工。
 *
 * 这里只管派和记账，不认识论文和格式；阶段函数（stages.ts）照旧调 Fanout.run。
 */
import type { SlotPool } from './pool.ts'
import { type FanoutTask, STEP_BUDGET_MS } from './workflow.ts'

export type FanoutRound = 'read' | 'format' | 'label' | 'build' | 'selftest' | 'recognize' | 'content' | 'check' | 'fonts'

/** 一个子 agent 的开始和结束。 */
export interface AgentRun {
  task: string
  label: string
  childId?: string
  startedAt: number
  endedAt?: number
  outcome?: string
}

export interface FanoutHooks {
  start?(task: FanoutTask, info: { childId: string; at: number }): void
  end?(task: FanoutTask, info: { outcome: string; at: number }): void
}

export interface FanoutOptions {
  /** 每个子 agent 从它真正开始算的预算（毫秒）；不给用 STEP_BUDGET_MS[round]。 */
  budgetMs?: number
  /**
   * 绝对截止时间（毫秒时间戳）：领到名额时离截止不够 MIN_START_MS 就不起；起了的预算也不超过截止。
   * 可以是函数，领到名额时才求值（拆格式这一段的截止从它第一个子 agent 真正开始才定）。
   */
  until?: number | (() => number | undefined)
  /** 数字小的先领名额（准备段：拆格式 0，读入 1）。 */
  priority?: number
  /** 交了以后给同一条道（轮次 + 任务 id）留名额一小会儿：代码核对完马上要派返工时用。 */
  keepLane?: boolean
  /** 不要了（同一件事加派的那个先交了）：还在排队的不起，起了的撤下，记“撤回”。 */
  signal?: AbortSignal
}

export interface FanoutOutcome {
  /** 和 tasks 一一对应，子 agent 没交结果的是 null。 */
  results: unknown[]
  /** completed；有任务因预算没交、或一直没起来是 timeout（交了的照用）。 */
  stopReason: string
  error?: string
  runs: AgentRun[]
  /** 这一批从派出到收齐的墙钟时间。 */
  ms: number
  /** 起了、预算用完还没交的任务下标。 */
  timedOut?: number[]
  /** 没起的任务下标（领到名额时预算已经不够，或起子 agent 一直失败）。 */
  notStarted?: number[]
  /** 起了、结束了但没交结构化结果的任务下标。 */
  failed?: number[]
  /** 这一批每个子 agent 的预算上限（毫秒）。 */
  budgetMs?: number
  /** 排队等名额的时间（各任务相加，毫秒）。 */
  queuedMs?: number
  /** 起来了但对话出错结束、在同一个名额上重起的次数（各任务相加）。 */
  errorRetries?: number
  /** 因为不要了（signal）没起或被撤下的任务下标。 */
  cancelled?: number[]
  /** 模型服务拒收（认证、内容审核、余额不足）或宿主契约永久报错的任务下标：没交、也不重起同一个请求（P15）。 */
  rejected?: number[]
  /** 拒收的报错原文（按任务）。 */
  rejections?: Rejection[]
  /** 确定性环境/沙箱阻断或批次熔断原因（非超时）。 */
  fatalError?: string
}

/** 派一批子 agent（agent.ts 用名额池 + workflowEngine.start 实现；测试里换成假的）。 */
export interface Fanout {
  run(round: FanoutRound, tasks: readonly FanoutTask[], hooks?: FanoutHooks, opts?: FanoutOptions): Promise<FanoutOutcome>
}

/** 一个子 agent 跑一次的结果（agent.ts 的一次 workflow 运行）。 */
export interface OneRun {
  /** 交的结构化结果；没交是 null。 */
  result: unknown
  /** 子 agent 真的起来了（收到 agent-start）。 */
  started: boolean
  startedAt?: number
  endedAt?: number
  outcome?: string
  childId?: string
  /** 预算用完被撤下。 */
  timedOut: boolean
  /** 没起来或出错时的原因。 */
  error?: string
  /** 对话出错结束（outcome failed）时模型服务回的报错；读不到为空（按暂时的出错处理）。 */
  failure?: ChildFailure
}

export type RunOne = (round: FanoutRound, task: FanoutTask, budgetMs: number, hooks?: FanoutHooks, signal?: AbortSignal) => Promise<OneRun>

/** 子会话出错结束时模型服务回的报错（子会话 turn/end 的 reason.error，agent.ts 从子 agent 的会话事件里读）。 */
export interface ChildFailure { message: string; code?: string; status?: number }

/**
 * 启动子 agent（started=false）时是否属于确定性环境/沙箱/契约拒启：
 * 如 Windows 下 ptcRuntime 无沙箱时遇到 workspace-write 策略，重试多少次都一样，应 0 重试并立即熔断。
 */
export function isFatalStartError(error: string | undefined): boolean {
  if (!error) return false
  return /workflow runtime cannot enforce|workflow execution failed \((?:sandbox-unavailable|worker-exit)\)|SANDBOX_UNAVAILABLE|SANDBOX_PREPARATION_FAILED|SANDBOX_INVALID_TEMP_ROOT|sandbox-local:|windows-acl|SetNamedSecurityInfoW|CreateRestrictedToken|requires the Node TypeScript PTC runtime|no subagent provider registered|PRESET_UNAVAILABLE|SubagentDepthError/i.test(error)
}

/**
 * 出错分两类（P15）：
 * - 确定的（auth / quota / rejected / permanent）：模型服务拒收或宿主协议/契约永久报错（如 DSH 0.2.2+ 禁止在 agent/request 改 reasoningEffort）。
 *   同一个请求重发多少次都一样，不在同一名额上重起，交给调用方换一种喂法或如实交代。
 * - 暂时的（transient）：网关抖动（upstream_error、5xx、429）、超时、模型回的工具参数不是合法 JSON 之类，按 ERROR_BACKOFF 在同一名额上重起。
 */
export function failureKind(f: ChildFailure | undefined): 'auth' | 'rejected' | 'quota' | 'permanent' | 'transient' {
  if (!f) return 'transient'
  if (/after step preparation fixed|use agent\.model\.select\(\)|workflow runtime cannot enforce|SANDBOX_UNAVAILABLE|PRESET_UNAVAILABLE|SubagentDepthError/i.test(f.message)) {
    return 'permanent'
  }
  if (f.status === 401 || f.status === 403 || /^(?:AUTH|MISSING_CREDENTIAL|ACCOUNT_SIGN(?:ED_OUT|_IN_REQUIRED))$/i.test(f.code ?? '') || /invalid api key|missing credential|authentication failed|unauthorized|密钥无效|未配置凭证|登录状态/i.test(f.message)) return 'auth'
  if (f.status === 402 || /^QUOTA$/i.test(f.code ?? '') || /insufficient balance|余额不足/i.test(f.message)) return 'quota'
  if (/content exists risk|content[_ ]?(filter|policy|moderation)|risk control|sensitive|safety|内容(审核|安全|风险)|违规/i.test(f.message)) return 'rejected'
  if ((f.status === 400 || f.status === 422) && /INVALID_REQUEST|BAD_REQUEST/i.test(f.code ?? 'INVALID_REQUEST')) return 'rejected'
  return 'transient'
}

/** 被模型服务拒收或宿主永久阻断的一次（按任务记）。 */
export interface Rejection { index: number; label: string; kind: 'auth' | 'rejected' | 'quota' | 'permanent'; message: string; code?: string; status?: number }

/** 剩下的不够一个子 agent 起来干点什么，就不起了。 */
export const MIN_START_MS = 30_000
/** 起子 agent 失败后再起的等待（毫秒），依次用。 */
export const START_RETRY_MS = [2_000, 5_000, 10_000] as const
/**
 * 子 agent 起来了但对话出错结束（outcome failed：网关回 upstream_error 一类，DSH-FACTS 5 节；agent() 返回 null、拿不到报错原文）后，
 * 在同一个名额上再起：等待按指数退避加抖动（10 秒起、每次翻倍、封顶 60 秒；每次取这个数的 50%–100% 之间随机），
 * 一直重起到离截止不够起一个，最多 maxRetries 次（P13）。
 * 依据：v3-p12-20261119-0344 开头几分钟网关成片出错，每次 30 秒左右就结束；v3-p13-20261119-1037（10:38–10:51 共 64 个）、
 * v3-p13-20261119-1056（10:57–11:15 共 51 个）一阵一阵地回 “upstream_error: Upstream service temporarily unavailable”，
 * 而且尖峰（10:48–10:49 34 个、11:07–11:08 22 个）正好在拆格式到截止、一批子 agent 同时撤下又同时起的时候。
 * 以前固定 10、20、30、30 秒、四次用完就记失败：几分钟的一阵就把整份耗掉，也是一批子 agent 齐刷刷地同时重起。
 */
export const ERROR_BACKOFF = { baseMs: 10_000, capMs: 60_000, maxRetries: 20 } as const

/** 第 n 次（从 0 起）出错重起前等多久：min(封顶, 起点 × 2^n) 的 50%–100%。 */
export function errorBackoffMs(n: number, o: { baseMs: number; capMs: number } = ERROR_BACKOFF, random: () => number = Math.random): number {
  const top = Math.min(o.capMs, o.baseMs * 2 ** n)
  return Math.round(top * (0.5 + 0.5 * random()))
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

export function pooledFanout(pool: SlotPool, runOne: RunOne, opts: { retryMs?: readonly number[]; errorBackoff?: { baseMs: number; capMs: number; maxRetries: number }; random?: () => number } = {}): Fanout {
  const retryMs = opts.retryMs ?? START_RETRY_MS
  const backoff = opts.errorBackoff ?? ERROR_BACKOFF
  const random = opts.random ?? Math.random
  return {
    async run(round, tasks, hooks, o = {}) {
      const t0 = Date.now()
      const cap = Math.max(1, Math.round(o.budgetMs ?? STEP_BUDGET_MS[round]))
      const untilOf = () => (typeof o.until === 'function' ? o.until() : o.until)
      const runs: AgentRun[] = []
      const results: unknown[] = tasks.map(() => null)
      const timedOut: number[] = []
      const notStarted: number[] = []
      const failed: number[] = []
      const cancelled: number[] = []
      const rejected: number[] = []
      const rejections: Rejection[] = []
      const errors: string[] = []
      let queuedMs = 0
      let errorRetries = 0
      let envBlocked = false
      let fatalError: string | undefined
      const batchAbort = new AbortController()
      const onCallerAbort = () => batchAbort.abort(o.signal?.reason)
      if (o.signal) {
        if (o.signal.aborted) batchAbort.abort(o.signal.reason)
        else o.signal.addEventListener('abort', onCallerAbort, { once: true })
      }
      const runSignal = tasks.length <= 1 ? o.signal : batchAbort.signal
      const tripBatch = (reason: string, isEnv: boolean) => {
        if (!fatalError) fatalError = reason
        if (isEnv) envBlocked = true
        if (!batchAbort.signal.aborted) batchAbort.abort(reason)
      }
      // 批次级快速失败同指纹熔断：同一批次内若连续 3 次在 3s 内以完全相同的非空错误指纹失败（常见于宿主协议/契约变更），立即熔断防止派生数百僵尸子代理
      let lastFastFp = ''
      let fastFailCount = 0
      const fastFailFingerprint = (msg: string | undefined): string =>
        (msg ?? '').replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>').replace(/\s+/g, ' ').trim().slice(0, 96)

      try {
        await Promise.all(tasks.map(async (task, i) => {
          if (batchAbort.signal.aborted) {
            cancelled.push(i)
            return
          }
          const q0 = Date.now()
          const lease = await pool.acquire(o.priority ?? 1, `${round}:${task.id}`)
          queuedMs += Date.now() - q0
          let keep = false
          let errored = 0
          try {
            for (let attempt = 0; ; attempt += 1) {
              if (o.signal?.aborted || batchAbort.signal.aborted) {
                cancelled.push(i)
                return
              }
              const now = Date.now()
              const until = untilOf()
              const budget = Math.min(cap, until === undefined ? Number.POSITIVE_INFINITY : until - now)
              if (budget < MIN_START_MS) {
                notStarted.push(i)
                return
              }
              const one = await runOne(round, task, budget, hooks, runSignal)
            const elapsed = Date.now() - now
            if (one.started) {
              runs.push({ task: task.id, label: task.label, ...(one.childId ? { childId: one.childId } : {}), startedAt: one.startedAt ?? now, ...(one.endedAt !== undefined ? { endedAt: one.endedAt } : {}), ...(one.outcome ? { outcome: one.outcome } : {}) })
            }
            if (one.result !== null && one.result !== undefined) {
              fastFailCount = 0
              results[i] = one.result
              keep = o.keepLane === true
              return
            }
            if (o.signal?.aborted || batchAbort.signal.aborted) {
              cancelled.push(i)
              return
            }
            if (one.timedOut) {
              timedOut.push(i)
              return
            }
            // 模型服务拒收或宿主永久契约错误：不重试，立即停止（永久契约/环境错误直接熔断整批）
            const kind = one.started && one.outcome === 'failed' ? failureKind(one.failure) : 'transient'
            if (kind !== 'transient') {
              rejected.push(i)
              rejections.push({ index: i, label: task.label, kind, message: one.failure!.message, ...(one.failure!.code ? { code: one.failure!.code } : {}), ...(one.failure!.status !== undefined ? { status: one.failure!.status } : {}) })
              const cleanMsg = one.failure!.message.replace(/\s*\(request_id[^)]*\)/, '')
              const kindText = kind === 'auth' ? '认证失败' : kind === 'quota' ? '余额不足' : kind === 'permanent' ? '宿主/契约错误' : '拒收'
              errors.push(`${task.label}：${kind === 'permanent' ? '' : '模型服务'}${kindText}（${cleanMsg}）`)
              if (kind === 'permanent') tripBatch(cleanMsg, true)
              return
            }
            // 同指纹极速失败熔断（仅当错误带有具体报错信息且耗时 < 3s 时计数，避免误杀正常的空 failure 瞬态退避测试）
            if (one.started && one.outcome === 'failed') {
              const fp = fastFailFingerprint(one.failure?.message ?? one.error)
              if (fp && elapsed < 3_000) {
                if (fp === lastFastFp) fastFailCount += 1
                else { lastFastFp = fp; fastFailCount = 1 }
                if (fastFailCount >= 3 && !/upstream|temporarily|rate.?limit|50[0234]|429|timeout|timed out|network|econn/i.test(fp)) {
                  rejected.push(i)
                  const rawMsg = one.failure?.message ?? one.error ?? fp
                  rejections.push({ index: i, label: task.label, kind: 'permanent', message: rawMsg })
                  errors.push(`${task.label}：连续快速失败已熔断（${rawMsg}）`)
                  tripBatch(rawMsg, true)
                  return
                }
              }
            }
            // 对话出错结束（网关、宿主报错）：不是子 agent 不交，等一会儿在同一个名额上再起，预算照样从再起时算、不超过截止
            if (one.started && one.outcome === 'failed' && errored < backoff.maxRetries) {
              const wait = errorBackoffMs(errored, backoff, random)
              errored += 1
              const u = untilOf()
              if (u === undefined || u - Date.now() - wait >= MIN_START_MS) {
                errorRetries += 1
                await sleep(wait)
                attempt = -1
                continue
              }
            }
            if (one.started) {
              failed.push(i)
              if (one.error) errors.push(`${task.label}：${one.error}`)
              keep = o.keepLane === true
              return
            }
            // 确定性启动阻断（如 Windows workspace-write 沙箱不兼容）：0 重试，立即熔断整批并透传真实错误
            if (isFatalStartError(one.error)) {
              notStarted.push(i)
              const cleanErr = (one.error ?? '').trim()
              errors.push(`${task.label}：${cleanErr}`)
              tripBatch(cleanErr, true)
              return
            }
            // 没起来：多半是宿主名额被别处占着，等一会儿再起
            if (attempt >= retryMs.length) {
              notStarted.push(i)
              if (one.error) errors.push(`${task.label}：${one.error}`)
              return
            }
            await sleep(retryMs[attempt]!)
          }
        } finally {
          lease.release(keep)
        }
      }))
      } finally {
        o.signal?.removeEventListener('abort', onCallerAbort)
      }
      const sort = (xs: number[]) => xs.sort((a, b) => a - b)
      return {
        results,
        // 环境/沙箱确定性阻断记 env_blocked，绝不伪装成 timeout；仅真正超时或槽位未能启动才记 timeout
        stopReason: envBlocked ? 'env_blocked' : timedOut.length || notStarted.length ? 'timeout' : 'completed',
        ...(fatalError ? { fatalError } : {}),
        ...(errors.length ? { error: errors.slice(0, 5).join('；') } : {}),
        runs,
        ms: Date.now() - t0,
        ...(timedOut.length ? { timedOut: sort(timedOut) } : {}),
        ...(notStarted.length ? { notStarted: sort(notStarted) } : {}),
        ...(failed.length ? { failed: sort(failed) } : {}),
        budgetMs: cap,
        queuedMs,
        ...(errorRetries ? { errorRetries } : {}),
        ...(cancelled.length ? { cancelled: sort(cancelled) } : {}),
        ...(rejected.length ? { rejected: sort(rejected), rejections: rejections.sort((a, b) => a.index - b.index) } : {}),
      }
    },
  }
}
