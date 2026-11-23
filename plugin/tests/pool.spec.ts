/**
 * 名额池和按名额派子 agent（SPEC 5.5“并发的真正限制”）：
 * - 会话里同时在线的子 agent 永远不超过名额数（宿主上限）；
 * - 准备段拆格式优先领名额，读入、认 PDF 排在后面；宿主上限够两边同时起时就真的同时起；
 * - 每个子 agent 的预算从它领到名额、真正开始算，排队不算；
 * - 同一条道交了马上要返工的，名额先给它留着，不让排在后面的插进来；
 * - 起子 agent 失败（宿主名额被别处占着）等一会儿再起，起不来的记“没起”，不记“交了”。
 */
import { describe, expect, it } from 'vitest'
import { type FanoutTask } from '../src/workflow.ts'
import { ERROR_BACKOFF, errorBackoffMs, MIN_START_MS, type OneRun, pooledFanout, type RunOne } from '../src/fanout.ts'
import { SlotPool } from '../src/pool.ts'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const task = (id: string): FanoutTask => ({ id, label: id, prompt: id, schema: { type: 'object' } })

/** 假的一次运行：记下同时在线几个、谁先起、给它的预算多少。 */
function fakeRunner(opts: { ms?: (t: FanoutTask) => number; result?: (t: FanoutTask, n: number) => OneRun | undefined } = {}) {
  let live = 0
  const log = { peak: 0, order: [] as string[], budgets: new Map<string, number>(), tries: new Map<string, number>() }
  const run: RunOne = async (_round, t, budgetMs, hooks) => {
    const n = (log.tries.get(t.id) ?? 0) + 1
    log.tries.set(t.id, n)
    const forced = opts.result?.(t, n)
    if (forced && !forced.started) return forced
    live += 1
    log.peak = Math.max(log.peak, live)
    log.order.push(t.id)
    log.budgets.set(t.id, budgetMs)
    const at = Date.now()
    hooks?.start?.(t, { childId: `c-${t.id}`, at })
    try {
      await sleep(opts.ms?.(t) ?? 5)
      return forced ?? { result: { id: t.id }, started: true, startedAt: at, endedAt: Date.now(), outcome: 'completed', timedOut: false }
    } finally {
      live -= 1
    }
  }
  return { run, log }
}

describe('名额池', () => {
  it('同时在线不超过名额；拆格式（优先级 0）先领名额，读入（1）排在后面，哪怕读入先交上来', async () => {
    const pool = new SlotPool(() => 8)
    const { run, log } = fakeRunner({ ms: (t) => (t.id.startsWith('f') ? 30 : 10) })
    const fan = pooledFanout(pool, run)
    const read = fan.run('read', Array.from({ length: 8 }, (_, i) => task(`r${i}`)), undefined, { priority: 1 })
    const format = Promise.all(Array.from({ length: 8 }, (_, i) => fan.run('format', [task(`f${i}`)], undefined, { priority: 0 })))
    await Promise.all([read, format])
    expect(log.peak).toBeLessThanOrEqual(8)
    expect(pool.peak).toBeLessThanOrEqual(8)
    // 读入先交上来的那一批先占了名额（它们先到），但名额一空出来，后到的拆格式先领
    const firstFormat = log.order.findIndex((x) => x.startsWith('f'))
    const lastFormat = log.order.map((x) => x.startsWith('f')).lastIndexOf(true)
    const readsAfterFirstFormat = log.order.slice(firstFormat, lastFormat + 1).filter((x) => x.startsWith('r'))
    expect(readsAfterFirstFormat).toEqual([])
  })

  it('拆格式先派、读入后派（准备段的做法）：拆格式的 8 个先全部起来，读入等名额', async () => {
    const pool = new SlotPool(() => 8)
    const { run, log } = fakeRunner({ ms: () => 20 })
    const fan = pooledFanout(pool, run)
    await Promise.all([
      Promise.all(Array.from({ length: 8 }, (_, i) => fan.run('format', [task(`f${i}`)], undefined, { priority: 0 }))),
      fan.run('read', Array.from({ length: 8 }, (_, i) => task(`r${i}`)), undefined, { priority: 1 }),
    ])
    expect(log.order.slice(0, 8).every((x) => x.startsWith('f'))).toBe(true)
    expect(log.peak).toBe(8)
  })

  it('宿主上限 16：拆格式和读入真的同时起', async () => {
    const pool = new SlotPool(() => 16)
    const { run, log } = fakeRunner({ ms: () => 20 })
    const fan = pooledFanout(pool, run)
    await Promise.all([
      Promise.all(Array.from({ length: 8 }, (_, i) => fan.run('format', [task(`f${i}`)], undefined, { priority: 0 }))),
      fan.run('read', Array.from({ length: 8 }, (_, i) => task(`r${i}`)), undefined, { priority: 1 }),
    ])
    expect(log.peak).toBe(16)
  })

  it('名额数现读：宿主上限调低以后不再接纳新的', async () => {
    let cap = 4
    const pool = new SlotPool(() => cap)
    const { run, log } = fakeRunner({ ms: () => 15 })
    const fan = pooledFanout(pool, run)
    const p = fan.run('read', Array.from({ length: 6 }, (_, i) => task(`r${i}`)))
    cap = 2
    await p
    expect(log.peak).toBeLessThanOrEqual(4)
  })

  it('预算从领到名额算，排队的时间不算；离截止不够起一个的不起，记“没起”', async () => {
    const pool = new SlotPool(() => 1)
    const { run, log } = fakeRunner({ ms: () => 40 })
    const fan = pooledFanout(pool, run)
    const out = await fan.run('read', [task('a'), task('b')], undefined, { budgetMs: 100_000 })
    expect(log.budgets.get('a')).toBe(100_000)
    expect(log.budgets.get('b')).toBe(100_000)
    expect(out.queuedMs).toBeGreaterThanOrEqual(30)
    // 截止已经不够 MIN_START_MS：一个都不起
    const late = await fan.run('read', [task('c')], undefined, { until: Date.now() + MIN_START_MS - 1 })
    expect(late.notStarted).toEqual([0])
    expect(late.results).toEqual([null])
    expect(late.stopReason).toBe('timeout')
    // 截止是函数：领到名额时才求值
    let deadline = Date.now() + 10
    const lazy = fan.run('read', [task('d')], undefined, { until: () => deadline })
    deadline = Date.now() + 200_000
    await lazy
    expect(log.budgets.get('d')!).toBeGreaterThan(150_000)
  })

  it('同一条道交了以后名额留给它的返工，排在后面的读入插不进来', async () => {
    const pool = new SlotPool(() => 1, 500)
    const { run, log } = fakeRunner({ ms: () => 10 })
    const fan = pooledFanout(pool, run)
    const first = fan.run('format', [task('page')], undefined, { priority: 0, keepLane: true })
    const reads = fan.run('read', [task('r1')], undefined, { priority: 1 })
    await first
    // 代码核对了一会儿，再派返工
    await sleep(20)
    const again = fan.run('format', [task('page')], undefined, { priority: 0, keepLane: true })
    await Promise.all([again, reads])
    expect(log.order).toEqual(['page', 'page', 'r1'])
  })

  it('起子 agent 失败的等一会儿再起；一直起不来的记“没起”，不算交了也不算超时', async () => {
    const pool = new SlotPool(() => 2)
    const { run, log } = fakeRunner({
      result: (t, n) => (t.id === 'flaky' && n === 1 ? { result: null, started: false, timedOut: false, error: 'ACTIVATION_LIMIT_REACHED' }
        : t.id === 'dead' ? { result: null, started: false, timedOut: false, error: 'ACTIVATION_LIMIT_REACHED' } : undefined),
    })
    const fan = pooledFanout(pool, run, { retryMs: [1, 1] })
    const out = await fan.run('format', [task('flaky'), task('dead'), task('ok')])
    expect(out.results[0]).toEqual({ id: 'flaky' })
    expect(out.results[1]).toBeNull()
    expect(out.results[2]).toEqual({ id: 'ok' })
    expect(out.notStarted).toEqual([1])
    expect(out.timedOut).toBeUndefined()
    expect(log.tries.get('dead')).toBe(3)
    expect(out.error).toContain('ACTIVATION_LIMIT_REACHED')
  })

  it('不要了（signal）：还在排队的不起，记“撤回”；起了的交给 runOne 撤下', async () => {
    const pool = new SlotPool(() => 1)
    const ctl = new AbortController()
    let got: AbortSignal | undefined
    const { run } = fakeRunner({ ms: () => 30 })
    const spy: RunOne = (r, t, b, h, sig) => { got = sig; return run(r, t, b, h, sig) }
    const fan = pooledFanout(pool, spy)
    const first = fan.run('format', [task('a')])
    const second = fan.run('format', [task('b')], undefined, { signal: ctl.signal })
    ctl.abort()
    const [, out] = await Promise.all([first, second])
    expect(out.cancelled).toEqual([0])
    expect(out.results).toEqual([null])
    expect(out.runs).toEqual([])
    const ctl2 = new AbortController()
    await fan.run('format', [task('c')], undefined, { signal: ctl2.signal })
    expect(got).toBe(ctl2.signal)
  })

  it('加派（优先级 0.5）排在还没起的拆格式（0）后面、读入（1）前面', async () => {
    const pool = new SlotPool(() => 1)
    const { run, log } = fakeRunner({ ms: () => 10 })
    const fan = pooledFanout(pool, run)
    const busy = fan.run('format', [task('f0')], undefined, { priority: 0 })
    const later = Promise.all([
      fan.run('read', [task('r1')], undefined, { priority: 1 }),
      fan.run('format', [task('f0-hedge')], undefined, { priority: 0.5 }),
      fan.run('format', [task('f1')], undefined, { priority: 0 }),
    ])
    await Promise.all([busy, later])
    expect(log.order).toEqual(['f0', 'f1', 'f0-hedge', 'r1'])
  })

  it('起来了但对话出错结束（网关报错）：在同一个名额上等一会儿再起，不算失败；一直出错的到次数用完才记失败', async () => {
    const pool = new SlotPool(() => 1)
    const { run, log } = fakeRunner({
      result: (t, n) => (t.id === 'flaky' && n <= 2 ? { result: null, started: true, timedOut: false, outcome: 'failed' }
        : t.id === 'down' ? { result: null, started: true, timedOut: false, outcome: 'failed' } : undefined),
    })
    const fan = pooledFanout(pool, run, { errorBackoff: { baseMs: 1, capMs: 1, maxRetries: 3 } })
    const out = await fan.run('format', [task('flaky'), task('down'), task('ok')])
    expect(out.results).toEqual([{ id: 'flaky' }, null, { id: 'ok' }])
    expect(log.tries.get('flaky')).toBe(3)
    expect(log.tries.get('down')).toBe(4)
    expect(out.failed).toEqual([1])
    expect(out.errorRetries).toBe(2 + 3)
    // 出错重起的那几次也算“起了”（runs 里有），一个名额，同时在线不超过 1
    expect(out.runs.filter((r) => r.task === 'flaky')).toHaveLength(3)
    expect(log.peak).toBe(1)
    // 等完以后离截止不够再起一个的，不再起
    const late = await pooledFanout(new SlotPool(() => 1), fakeRunner({ result: () => ({ result: null, started: true, timedOut: false, outcome: 'failed' }) }).run, { errorBackoff: { baseMs: 1_000, capMs: 1_000, maxRetries: 3 }, random: () => 1 })
      .run('format', [task('x')], undefined, { until: Date.now() + MIN_START_MS + 500 })
    expect(late.failed).toEqual([0])
    expect(late.errorRetries).toBeUndefined()
  })

  it('出错重起的等待：10 秒起、翻倍、封顶 60 秒，每次取 50%–100% 之间随机（不齐刷刷同时重起）', () => {
    expect([0, 1, 2, 3, 4, 8].map((n) => errorBackoffMs(n, ERROR_BACKOFF, () => 1))).toEqual([10_000, 20_000, 40_000, 60_000, 60_000, 60_000])
    expect([0, 1, 2, 3].map((n) => errorBackoffMs(n, ERROR_BACKOFF, () => 0))).toEqual([5_000, 10_000, 20_000, 30_000])
    // 同一时刻出错的一批，等待各不相同
    const waits = new Set(Array.from({ length: 20 }, () => errorBackoffMs(2)))
    expect(waits.size).toBeGreaterThan(10)
    for (const w of waits) { expect(w).toBeGreaterThanOrEqual(20_000); expect(w).toBeLessThanOrEqual(40_000) }
  })

  it('对话出错结束（网关 upstream_error）：一直在同一个名额上再起，直到离截止不够或到上限（P13）', async () => {
    const failed = { result: null, started: true, timedOut: false, outcome: 'failed' }
    const { run, log } = fakeRunner({ result: (t, n) => (t.id === 'gateway' && n <= 6 ? failed : t.id === 'down' ? failed : undefined) })
    const out = await pooledFanout(new SlotPool(() => 2), run, { errorBackoff: { baseMs: 1, capMs: 2, maxRetries: 8 } }).run('format', [task('gateway'), task('down')])
    expect(out.results).toEqual([{ id: 'gateway' }, null])
    expect(log.tries.get('gateway')).toBe(7)
    expect(log.tries.get('down')).toBe(9)
    expect(out.failed).toEqual([1])
    // 离截止不够再起一个：不再起，记失败
    const late = await pooledFanout(new SlotPool(() => 1), fakeRunner({ result: () => failed }).run, { errorBackoff: { baseMs: 1_000, capMs: 1_000, maxRetries: 8 }, random: () => 1 })
      .run('format', [task('x')], undefined, { until: Date.now() + MIN_START_MS + 500 })
    expect(late.failed).toEqual([0])
  })

  it('起了、自己结束却没交结构化结果的记“失败”（交给调用方返工）；预算用完没交的记“超时”', async () => {
    const pool = new SlotPool(() => 4)
    const { run } = fakeRunner({
      result: (t) => (t.id === 'silent' ? { result: null, started: true, timedOut: false, outcome: 'completed' }
        : t.id === 'slow' ? { result: null, started: true, timedOut: true, outcome: 'cancelled' } : undefined),
    })
    const out = await pooledFanout(pool, run).run('selftest', [task('silent'), task('slow'), task('ok')])
    expect(out.failed).toEqual([0])
    expect(out.timedOut).toEqual([1])
    expect(out.runs.map((r) => r.task).sort()).toEqual(['ok', 'silent', 'slow'])
  })
})
