import { describe, expect, it } from 'vitest'
import type { ProgressEvent, SessionState } from '../src/shared.ts'
import { applyPatch, receive, StateStore } from '../src/state.ts'

const base = (): SessionState => ({
  session: 's1', mode: 'auto', step: 'format', rev: 1,
  paper: { parts: [] }, profile: { id: 'p', name: 'p', items: [] },
  rounds: [
    { id: 'format', title: '拆格式', about: '', status: 'waiting', slips: [{ id: 'a', label: 'A', status: 'waiting' }] },
    { id: 'verify', title: '验收', about: '', status: 'waiting', slips: [], progress: { done: 0, total: 10 } },
  ],
  asks: [],
})

describe('applyPatch', () => {
  it('step、round、slip、ask、output 各改各的，不动原对象', () => {
    const s0 = base()
    const s1 = applyPatch(s0, { op: 'round', round: 'format', status: 'running', at: 100 }, 2)
    expect(s1.rounds[0]).toMatchObject({ status: 'running', startedAt: 100 })
    expect(s0.rounds[0]!.status).toBe('waiting')
    const s2 = applyPatch(s1, { op: 'slip', round: 'format', slip: { id: 'a', label: 'A', status: 'done', result: '3 项' } }, 3)
    expect(s2.rounds[0]!.slips).toEqual([{ id: 'a', label: 'A', status: 'done', result: '3 项' }])
    const s3 = applyPatch(s2, { op: 'slip', round: 'format', slip: { id: 'b', label: 'B', status: 'running' } }, 4)
    expect(s3.rounds[0]!.slips.map((x) => x.id)).toEqual(['a', 'b'])
    const s4 = applyPatch(s3, { op: 'round', round: 'verify', status: 'running', progress: { done: 4, total: 10 } }, 5)
    expect(s4.rounds[1]!.progress).toEqual({ done: 4, total: 10 })
    const s5 = applyPatch(s4, { op: 'ask', ask: { id: 'q', title: 't', detail: 'd', options: [{ id: 'x', label: 'X' }] } }, 6)
    const s6 = applyPatch(s5, { op: 'ask', ask: { id: 'q', title: 't', detail: 'd', options: [{ id: 'x', label: 'X' }], chosen: 'x' } }, 7)
    expect(s6.asks).toHaveLength(1)
    expect(s6.asks[0]!.chosen).toBe('x')
    const s7 = applyPatch(s6, { op: 'step', step: 'deliver' }, 8)
    expect(s7).toMatchObject({ step: 'deliver', rev: 8 })
    const s8 = applyPatch(s7, { op: 'output', output: { pdf: 'x.pdf', pages: 2, map: [] } }, 9)
    expect(s8.output?.pages).toBe(2)
    expect(applyPatch(s8, { op: 'output', output: undefined }, 10).output).toBeUndefined()
    const s9 = applyPatch(s8, { op: 'set', fields: { step: 'content', error: '认结构没做成' } }, 11)
    expect(s9).toMatchObject({ step: 'content', error: '认结构没做成', rev: 11 })
    expect(applyPatch(s9, { op: 'set', fields: { asks: [] } }, 12).error).toBe('认结构没做成')
    expect(applyPatch(s9, { op: 'set', fields: { error: null } }, 13).error).toBeUndefined()
  })
})

describe('receive（面板按 rev 套进度流里的补丁）', () => {
  const ev = (rev: number, patch: Extract<ProgressEvent, { kind: 'state' }>['patch']): ProgressEvent => ({ kind: 'state', at: 0, session: 's1', rev, patch })
  it('比手上旧的丢掉，新的套上；别的事件不管', () => {
    const s = { ...base(), rev: 5 }
    expect(receive(s, ev(5, { op: 'step', step: 'verify' }))).toBe(s)
    expect(receive(s, ev(6, { op: 'step', step: 'verify' }))?.step).toBe('verify')
    expect(receive(s, { kind: 'log', at: 0, session: 's1', runId: 'r', message: 'x' })).toBe(s)
  })
  it('还没有状态时只认 replace', () => {
    expect(receive(undefined, ev(3, { op: 'step', step: 'verify' }))).toBeUndefined()
    expect(receive(undefined, ev(3, { op: 'replace', state: base() }))?.rev).toBe(3)
  })
})

describe('StateStore', () => {
  it('每改一次 rev 加 1，并把补丁作为 state 事件发出去', () => {
    const sent: ProgressEvent[] = []
    const store = new StateStore((e) => sent.push(e))
    expect(store.apply('s1', { op: 'step', step: 'verify' })).toBeUndefined()
    store.apply('s1', { op: 'replace', state: base() })
    store.apply('s1', { op: 'step', step: 'content' })
    expect(store.get('s1')).toMatchObject({ rev: 2, step: 'content' })
    expect(sent.map((e) => (e.kind === 'state' ? [e.rev, e.patch.op] : []))).toEqual([[1, 'replace'], [2, 'step']])
    // 面板只靠这些事件也能复原出同样的状态
    let s: SessionState | undefined
    for (const e of sent) s = receive(s, e)
    expect(s).toEqual(store.get('s1'))
  })
})
