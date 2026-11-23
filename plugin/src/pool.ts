/**
 * 一个会话里在线子 agent 的名额（SPEC 5.5 “并发的真正限制”，DSH-FACTS 5.4）。
 *
 * 宿主的 maxActiveSubagents 是一棵 activation 树里所有在线子 agent 共用的，超了不排队、直接报 ACTIVATION_LIMIT_REACHED；
 * workflow-ptc 的 maxConcurrentAgents 只管一次 workflow 运行自己的子 agent，两次运行同时跑就会一起撞上宿主上限。
 * 所以名额由插件在会话里统一分配：每个子 agent 先领名额再起（一次 workflow 运行只起这一个），交了、超时被撤下、
 * 子会话释放完以后才还名额。
 *
 * - 先来后到，但优先级数字小的先领（准备段拆格式 0、读入 1：拆格式先占名额，读入排在后面）。
 * - 名额总数每次领的时候现读（宿主上限可以在网页里改）。
 * - “接着用”：同一条道（lane，例如“拆格式·页面和正文”）上一个任务刚交，代码在核对它交的东西、马上要派返工时，
 *   名额先给这条道留一小会儿，不让排在后面的别的任务插进来；留的时间到了没人接，就还给大家。
 */

export interface Lease {
  /** 还名额。keep：给同一条道留 stickyMs 毫秒（马上要派返工时用）。 */
  release(keep?: boolean): void
}

interface Waiter {
  priority: number
  seq: number
  lane?: string
  grant: (lease: Lease) => void
}

export class SlotPool {
  private active = 0
  private seq = 0
  private readonly waiters: Waiter[] = []
  /** 留给某条道的名额（算在 active 里）。 */
  private readonly kept = new Map<string, ReturnType<typeof setTimeout>>()
  /** 用过的最多同时在线数（记账、测试用）。 */
  peak = 0

  constructor(
    private readonly capacity: () => number,
    private readonly stickyMs = 3_000,
  ) {}

  private cap(): number {
    const n = Math.floor(this.capacity())
    return Number.isFinite(n) && n >= 1 ? n : 1
  }

  /** 现在在线（含留给道的）几个。 */
  get inUse(): number {
    return this.active
  }

  /** 排着队的几个。 */
  get queued(): number {
    return this.waiters.length
  }

  /** 领一个名额；没有空的就排队。 */
  acquire(priority = 1, lane?: string): Promise<Lease> {
    if (lane !== undefined) {
      const timer = this.kept.get(lane)
      if (timer !== undefined) {
        clearTimeout(timer)
        this.kept.delete(lane)
        return Promise.resolve(this.lease(lane))
      }
    }
    if (this.active < this.cap() && !this.waiters.length) {
      this.active += 1
      this.peak = Math.max(this.peak, this.active)
      return Promise.resolve(this.lease(lane))
    }
    return new Promise((resolve) => {
      this.waiters.push({ priority, seq: ++this.seq, ...(lane !== undefined ? { lane } : {}), grant: resolve })
      this.pump()
    })
  }

  private lease(lane?: string): Lease {
    let done = false
    return {
      release: (keep = false) => {
        if (done) return
        done = true
        if (keep && lane !== undefined && this.stickyMs > 0) {
          const old = this.kept.get(lane)
          if (old !== undefined) clearTimeout(old)
          this.kept.set(lane, setTimeout(() => {
            this.kept.delete(lane)
            this.active -= 1
            this.pump()
          }, this.stickyMs))
          return
        }
        this.active -= 1
        this.pump()
      },
    }
  }

  private pump(): void {
    while (this.waiters.length && this.active < this.cap()) {
      let best = 0
      for (let i = 1; i < this.waiters.length; i += 1) {
        const a = this.waiters[i]!
        const b = this.waiters[best]!
        if (a.priority < b.priority || (a.priority === b.priority && a.seq < b.seq)) best = i
      }
      const w = this.waiters.splice(best, 1)[0]!
      this.active += 1
      this.peak = Math.max(this.peak, this.active)
      w.grant(this.lease(w.lane))
    }
  }
}
