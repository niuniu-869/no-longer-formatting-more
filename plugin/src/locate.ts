/**
 * 在对照表（引擎 render 的 map：块 → 每页的行基线）上找位置。宿主端（示例的检查结果）和浏览器端（点清单定位）共用，
 * 不 import 运行时代码。坐标单位 pt，原点在纸的左上角，y 是基线。
 */
import type { FlowEntry } from './shared.ts'

/** 页面上的一处：页码、从哪条基线到哪条基线、左右边界。 */
export interface Spot {
  page: number
  /** 第一条基线。 */
  y: number
  /** 最后一条基线（同一处只有一行时等于 y）。 */
  yEnd: number
  x0: number
  x1: number
  /** 这一处是两块之间的空距（段前、段后）：从前一块末行基线量到后一块首行基线。 */
  gap?: boolean
}

/** 某部位在某页上第一次出现的那一段。 */
export function firstSpot(map: readonly FlowEntry[], part: string, page?: number): Spot | undefined {
  for (const e of map) {
    if (e.part !== part) continue
    for (const s of e.segments) {
      if (page !== undefined && s.page !== page) continue
      const y = s.baselines[0]
      if (y === undefined) continue
      return { page: s.page, y, yEnd: s.baselines.at(-1) ?? y, x0: s.x0, x1: s.x1 }
    }
  }
  return undefined
}

/** 同一页上前一块是 from、紧接着后一块是 to 的每一处，v 是两条基线的距离。 */
export function pairSpots(map: readonly FlowEntry[], from: string, to: string): (Spot & { v: number })[] {
  const out: (Spot & { v: number })[] = []
  for (let i = 0; i + 1 < map.length; i++) {
    const a = map[i]!
    const b = map[i + 1]!
    if (a.part !== from || b.part !== to) continue
    const sa = a.segments.at(-1)
    const sb = b.segments[0]
    const ya = sa?.baselines.at(-1)
    const yb = sb?.baselines[0]
    if (!sa || !sb || ya === undefined || yb === undefined || sa.page !== sb.page) continue
    out.push({ page: sb.page, y: ya, yEnd: yb, x0: Math.min(sa.x0, sb.x0), x1: Math.max(sa.x1, sb.x1), gap: true, v: yb - ya })
  }
  return out
}

/** 每个部位的块从哪一页开始（按排版顺序）。 */
export function startPages(map: readonly FlowEntry[], part: string): { page: number; y: number }[] {
  return map.filter((e) => e.part === part && e.segments[0]).map((e) => ({ page: e.segments[0]!.page, y: e.segments[0]!.baselines[0] ?? 0 }))
}

/** 一页上的块，按排版顺序；跨页的块只取这一页那一段。 */
export function pageEntries(map: readonly FlowEntry[], page: number): { id: string; part: string; baselines: number[]; x0: number; x1: number }[] {
  const out: { id: string; part: string; baselines: number[]; x0: number; x1: number }[] = []
  for (const e of map) for (const s of e.segments) if (s.page === page && s.baselines.length) out.push({ id: e.id, part: e.part, baselines: s.baselines, x0: s.x0, x1: s.x1 })
  return out
}
