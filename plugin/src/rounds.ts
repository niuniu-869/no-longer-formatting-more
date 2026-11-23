/**
 * 会话状态的起点和三轮的说明文字（宿主端、agent 端共用，不碰引擎）。
 */
import type { Mode, Round, RoundId, SessionState, Slip } from './shared.ts'

const ROUND_TEXT: Record<RoundId, { title: string; about: (n: number) => string }> = {
  format: { title: '拆格式', about: (n) => `规范和范文拆成${n}个部位，${n}个帮手各看一个，把要求一条条定下来` },
  content: { title: '排内容', about: (n) => `论文分成${n}段并认结构，${n}个帮手各认一段：哪句是标题、哪段是正文、哪个是表名。正文一个字不动` },
  verify: { title: '验收', about: (n) => (n ? `整篇排好以后，${n}项要求逐项量一遍，再按部位自测，过没过由证据说了算` : '整篇排好以后逐项量一遍，再按部位自测，过没过由证据说了算') },
}

export function roundText(id: RoundId, n: number): Pick<Round, 'title' | 'about'> {
  return { title: ROUND_TEXT[id].title, about: ROUND_TEXT[id].about(n) }
}

export function freshRound(id: RoundId, n: number, slips: Slip[] = []): Round {
  return { id, ...roundText(id, n), status: 'waiting', slips }
}

/** 某个功能的起点：还没交材料。只帮我查只有验收一轮。 */
export function initialState(session: string, mode: Mode): SessionState {
  return {
    session,
    mode,
    step: 'intake',
    rev: 0,
    paper: { parts: [] },
    profile: { id: '', name: '', items: [] },
    rounds: mode === 'check' ? [freshRound('verify', 0)] : [freshRound('format', 8), freshRound('content', 0), freshRound('verify', 0)],
    asks: [],
  }
}
