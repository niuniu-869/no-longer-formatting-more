/**
 * 进度总线：宿主进程内的发布/订阅，按会话分路，供右侧面板经 SSE 实时读取。
 *
 * - 工具（长任务、并行子 agent）直接 publish 带会话 id 的事件。
 * - `workflow/*` 事件只带运行 id、不带会话，先按运行 id 缓存；启动它的工具拿到 run.id 后 bind 到会话再放出来。
 * - 每个会话只保留最近 HISTORY 条，面板晚打开也能补上。
 */
import type { ProgressBody, ProgressEvent } from './shared.ts'

const HISTORY = 200
/** 没人认领的运行最多缓存几条（别的插件起的工作流不归我们画）。 */
const ORPHAN_LIMIT = 50

type Listener = (event: ProgressEvent) => void

export class ProgressBus {
  private readonly listeners = new Map<string, Set<Listener>>()
  private readonly recent = new Map<string, ProgressEvent[]>()
  private readonly runs = new Map<string, string>()
  private readonly orphans = new Map<string, ProgressBody[]>()
  /** 工作流里已经交回的子 agent 结果（按运行 id、任务下标）：预算用完时照用。 */
  private readonly results = new Map<string, Map<number, unknown>>()

  recordResult(runId: string, index: number, value: unknown): void {
    const m = this.results.get(runId) ?? new Map<number, unknown>()
    m.set(index, value)
    this.results.set(runId, m)
  }

  /** 取走一个运行已经交回的结果（取了就清掉）。 */
  takeResults(runId: string): Map<number, unknown> {
    const m = this.results.get(runId) ?? new Map<number, unknown>()
    this.results.delete(runId)
    return m
  }

  publish(event: ProgressEvent): void {
    const list = this.recent.get(event.session) ?? []
    list.push(event)
    if (list.length > HISTORY) list.splice(0, list.length - HISTORY)
    this.recent.set(event.session, list)
    for (const fn of this.listeners.get(event.session) ?? []) {
      try {
        fn(event)
      } catch {
        // 一个订阅方出错不影响其他订阅方
      }
    }
  }

  /** 发布只知道运行 id 的事件；运行还没绑定会话时先缓存。 */
  publishRun(runId: string, body: ProgressBody): void {
    const session = this.runs.get(runId)
    if (session !== undefined) {
      this.publish({ ...body, session } as ProgressEvent)
      return
    }
    const pending = this.orphans.get(runId) ?? []
    if (pending.length < ORPHAN_LIMIT) pending.push(body)
    this.orphans.set(runId, pending)
  }

  /** 把运行归到会话下，并放出此前缓存的事件。返回解绑函数。 */
  bind(runId: string, session: string): () => void {
    this.runs.set(runId, session)
    const pending = this.orphans.get(runId) ?? []
    this.orphans.delete(runId)
    for (const body of pending) this.publish({ ...body, session } as ProgressEvent)
    return () => {
      this.runs.delete(runId)
      this.orphans.delete(runId)
    }
  }

  subscribe(session: string, fn: Listener): () => void {
    const set = this.listeners.get(session) ?? new Set<Listener>()
    set.add(fn)
    this.listeners.set(session, set)
    return () => {
      set.delete(fn)
      if (set.size === 0) this.listeners.delete(session)
    }
  }

  history(session: string): readonly ProgressEvent[] {
    return this.recent.get(session) ?? []
  }

  /** 未绑定运行的数量（测试和调试用）。 */
  get orphanRuns(): number {
    return this.orphans.size
  }
}

const encoder = new TextEncoder()
const frame = (event: ProgressEvent): Uint8Array => encoder.encode(`data: ${JSON.stringify(event)}\n\n`)

/**
 * 一个会话的进度流（text/event-stream）：先补发历史，再推实时事件，每 15 秒一行注释保活。
 * @param signal - 请求的中止信号；浏览器关掉 EventSource 时结束订阅。
 */
export function progressStream(bus: ProgressBus, session: string, signal?: AbortSignal, heartbeatMs = 15_000): Response {
  let stop = (): void => {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      // 先写一行注释：dsh 的 connection 桥在第一块数据写出时才把响应头发出去，没有它浏览器会一直等。
      controller.enqueue(encoder.encode(': open\n\n'))
      for (const event of bus.history(session)) controller.enqueue(frame(event))
      const unsubscribe = bus.subscribe(session, (event) => controller.enqueue(frame(event)))
      const timer = setInterval(() => controller.enqueue(encoder.encode(': keep-alive\n\n')), heartbeatMs)
      stop = () => {
        clearInterval(timer)
        unsubscribe()
      }
      signal?.addEventListener('abort', () => {
        stop()
        try {
          controller.close()
        } catch {
          // 已经关了
        }
      }, { once: true })
    },
    cancel() {
      stop()
    },
  })
  return new Response(body, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' },
  })
}
