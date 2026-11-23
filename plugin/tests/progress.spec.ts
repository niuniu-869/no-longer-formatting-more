import { describe, expect, it } from 'vitest'
import { ProgressBus, progressStream } from '../src/progress.ts'
import type { ProgressEvent } from '../src/shared.ts'

const phase = (runId: string, title: string) => ({ kind: 'phase' as const, at: 1, runId, title })

describe('ProgressBus', () => {
  it('按会话分路，只推给订阅了这个会话的人', () => {
    const bus = new ProgressBus()
    const a: ProgressEvent[] = []
    const b: ProgressEvent[] = []
    bus.subscribe('s1', (e) => a.push(e))
    bus.subscribe('s2', (e) => b.push(e))
    bus.publish({ kind: 'tool-progress', at: 1, session: 's1', callId: 'c', tool: 't', done: 1, total: 2, message: '' })
    expect(a).toHaveLength(1)
    expect(b).toHaveLength(0)
  })

  it('运行先发事件、后绑定会话：绑定时按顺序补发', () => {
    const bus = new ProgressBus()
    bus.publishRun('r1', phase('r1', '并行'))
    bus.publishRun('r1', phase('r1', '汇总'))
    expect(bus.orphanRuns).toBe(1)
    const got: ProgressEvent[] = []
    bus.subscribe('s1', (e) => got.push(e))
    const unbind = bus.bind('r1', 's1')
    expect(got.map((e) => (e.kind === 'phase' ? e.title : ''))).toEqual(['并行', '汇总'])
    bus.publishRun('r1', phase('r1', '之后'))
    expect(got).toHaveLength(3)
    expect(got.every((e) => e.session === 's1')).toBe(true)
    unbind()
    bus.publishRun('r1', phase('r1', '解绑后'))
    expect(got).toHaveLength(3)
  })

  it('历史只留最近 200 条', () => {
    const bus = new ProgressBus()
    for (let i = 0; i < 250; i++) bus.publish({ kind: 'log', at: i, session: 's', runId: 'r', message: String(i) })
    const h = bus.history('s')
    expect(h).toHaveLength(200)
    expect(h[0]).toMatchObject({ message: '50' })
  })

  it('一个订阅方抛错不影响其他订阅方', () => {
    const bus = new ProgressBus()
    let ok = 0
    bus.subscribe('s', () => {
      throw new Error('坏')
    })
    bus.subscribe('s', () => {
      ok++
    })
    bus.publish({ kind: 'log', at: 0, session: 's', runId: 'r', message: 'x' })
    expect(ok).toBe(1)
  })
})

describe('progressStream（SSE）', () => {
  it('先补历史，再推实时事件，中止后结束', async () => {
    const bus = new ProgressBus()
    bus.publish({ kind: 'log', at: 0, session: 's', runId: 'r', message: '历史' })
    const abort = new AbortController()
    const res = progressStream(bus, 's', abort.signal, 60_000)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const reader = res.body!.getReader()
    const decoder = new TextDecoder()
    const open = decoder.decode((await reader.read()).value)
    expect(open).toBe(': open\n\n')
    const first = decoder.decode((await reader.read()).value)
    expect(first).toMatch(/^data: .*"历史"/)
    bus.publish({ kind: 'log', at: 1, session: 's', runId: 'r', message: '实时' })
    const second = decoder.decode((await reader.read()).value)
    expect(second).toContain('"实时"')
    abort.abort()
    expect((await reader.read()).done).toBe(true)
  })
})
