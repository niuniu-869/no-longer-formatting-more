/**
 * 会话状态的补丁怎么套（宿主端和浏览器端共用，不 import 运行时代码），以及宿主端按会话存状态的小仓库。
 *
 * 宿主端每改一次状态：rev 加 1，同时把补丁作为 `state` 事件推进进度总线；
 * 面板先取一份完整状态，再按 rev 套用进度流里比手上新的补丁。
 */
import type { ProgressEvent, Round, SessionState, StatePatch } from './shared.ts'

/** 套一个补丁，返回新状态（不改原对象）。rev 由调用方给。 */
export function applyPatch(state: SessionState, patch: StatePatch, rev: number): SessionState {
  switch (patch.op) {
    case 'replace':
      return { ...patch.state, rev }
    case 'step':
      return { ...state, step: patch.step, rev }
    case 'round':
      return {
        ...state,
        rev,
        rounds: state.rounds.map((r): Round =>
          r.id !== patch.round
            ? r
            : {
                ...r,
                status: patch.status,
                ...(patch.progress ? { progress: patch.progress } : {}),
                ...(patch.status === 'running' && patch.at !== undefined ? { startedAt: patch.at } : {}),
                ...((patch.status === 'done' || patch.status === 'failed') && patch.at !== undefined ? { endedAt: patch.at } : {}),
              },
        ),
      }
    case 'slip':
      return {
        ...state,
        rev,
        rounds: state.rounds.map((r) => {
          if (r.id !== patch.round) return r
          const i = r.slips.findIndex((s) => s.id === patch.slip.id)
          const slips = i < 0 ? [...r.slips, patch.slip] : r.slips.map((s, k) => (k === i ? patch.slip : s))
          return { ...r, slips }
        }),
      }
    case 'output': {
      const { output: _old, ...rest } = state
      return patch.output ? { ...rest, output: patch.output, rev } : { ...rest, rev }
    }
    case 'ask': {
      const i = state.asks.findIndex((a) => a.id === patch.ask.id)
      const asks = i < 0 ? [...state.asks, patch.ask] : state.asks.map((a, k) => (k === i ? patch.ask : a))
      return { ...state, asks, rev }
    }
    case 'set': {
      const { error, activeStage, turnError, quickFix, currentRunStartedAt, ...rest } = patch.fields
      const { error: _old, activeStage: _oldStage, turnError: _oldTurnErr, quickFix: _oldQf, currentRunStartedAt: _oldCurRun, ...base } = state
      let next: SessionState = { ...base, ...rest, rev }
      const keepError = error === undefined ? state.error : error === null ? undefined : error
      const keepStage = activeStage === undefined ? state.activeStage : activeStage === null ? undefined : activeStage
      const keepTurnError = turnError === undefined ? state.turnError : turnError === null ? undefined : turnError
      const keepQuickFix = quickFix === undefined ? state.quickFix : quickFix === null ? undefined : quickFix
      const keepCurRun = currentRunStartedAt === undefined ? state.currentRunStartedAt : currentRunStartedAt === null ? undefined : currentRunStartedAt
      if (keepError !== undefined) next = { ...next, error: keepError }
      if (keepStage !== undefined) next = { ...next, activeStage: keepStage }
      if (keepTurnError !== undefined) next = { ...next, turnError: keepTurnError }
      if (keepQuickFix !== undefined) next = { ...next, quickFix: keepQuickFix }
      if (keepCurRun !== undefined) next = { ...next, currentRunStartedAt: keepCurRun }
      return next
    }
  }
}

/**
 * 面板收到一条 state 事件：比手上新才套用。
 * 进度流会先补发历史（可能早于手上的状态），所以 rev 不大于当前的直接丢掉。
 */
export function receive(state: SessionState | undefined, event: ProgressEvent): SessionState | undefined {
  if (event.kind !== 'state') return state
  if (event.patch.op === 'replace') return state && event.rev <= state.rev ? state : applyPatch(event.patch.state, event.patch, event.rev)
  if (!state || event.rev <= state.rev) return state
  return applyPatch(state, event.patch, event.rev)
}

/**
 * 宿主端：按会话存状态，改的时候顺手发布补丁。agent 端（排版员的工具）经服务 nlfmState 拿到同一个仓库来改，
 * 宿主的路由读它，面板经进度流看到每一次改动。还记着每个会话的工作目录（宿主的文件路由只从这里取文件）。
 */
export class StateStore {
  private readonly states = new Map<string, SessionState>()
  private readonly dirs = new Map<string, string>()
  private readonly publish: (event: ProgressEvent) => void

  // 不用参数属性：Node 自带的去类型不支持，脚本（scripts/make-fixtures.mts）要直接跑这个文件
  constructor(publish: (event: ProgressEvent) => void) {
    this.publish = publish
  }

  /** 记下会话自己的工作目录（agent 端第一次用到时登记）。 */
  setDir(session: string, dir: string): void {
    this.dirs.set(session, dir)
  }

  dirOf(session: string): string | undefined {
    return this.dirs.get(session)
  }

  get(session: string): SessionState | undefined {
    return this.states.get(session)
  }

  all(): SessionState[] {
    return [...this.states.values()]
  }

  /** 改一次状态并发布补丁；会话没有状态时只接受 replace。返回改完的状态。 */
  apply(session: string, patch: StatePatch): SessionState | undefined {
    const current = this.states.get(session)
    if (!current && patch.op !== 'replace') return undefined
    const rev = (current?.rev ?? 0) + 1
    const next = applyPatch(current ?? (patch as { state: SessionState }).state, patch, rev)
    this.states.set(session, next)
    this.publish({ kind: 'state', at: Date.now(), session, rev, patch: patch.op === 'replace' ? { op: 'replace', state: next } : patch })
    return next
  }

  delete(session: string): void {
    this.states.delete(session)
  }
}
