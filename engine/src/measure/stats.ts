// 从对照表（块 → 每页的行基线）算版式统计：相邻两块的基线距离、块内行距、页首位置、满页的末行和行数、左右边界。
// 排版器的校准和测试都用它。完整的“逐项检查”是下一轮的事，这里只算数。

export interface FlowSegment {
  page: number
  /** 这一块在这一页上每一行的基线，从上到下。 */
  baselines: number[]
  x0: number
  x1: number
}

/** 对照表里的一项：按排版顺序排列的一个块。part 是部位名（正文、二级标题……）。 */
export interface FlowEntry {
  id: string
  part: string
  /** 外来对照表可直接给出所属部分（如 中文摘要、正文、附录）。 */
  section?: string
  segments: FlowSegment[]
}

export interface LayoutStats {
  /** 键是 "前一块部位>后一块部位"，值是同一页上前一块末行到后一块首行的基线距离。 */
  gaps: Record<string, number[]>
  /** 同一块里相邻两行的基线距离。 */
  pitch: Record<string, number[]>
  /** 每页第一行的基线，按这一行所属的部位归类。 */
  position: Record<string, number[]>
  /** 满页正文（整页都是正文、分页落在正文中间）的末行基线和行数。 */
  lastBaseline: number[]
  linesPerPage: number[]
  /** 各部位所有行的最左边界到纸左边、最右边界到纸右边。 */
  marginLeft: Record<string, number>
  marginRight: Record<string, number>
}

const r3 = (x: number) => Math.round(x * 1000) / 1000
const push = (m: Record<string, number[]>, k: string, v: number) => (m[k] ??= []).push(r3(v))

export function layoutStats(entries: readonly FlowEntry[], paperWidth: number, bodyPart = '正文'): LayoutStats {
  const s: LayoutStats = { gaps: {}, pitch: {}, position: {}, lastBaseline: [], linesPerPage: [], marginLeft: {}, marginRight: {} }
  const byPage = new Map<number, { part: string; baselines: number[] }[]>()
  const lefts: Record<string, number[]> = {}
  const rights: Record<string, number[]> = {}
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    for (const seg of e.segments) {
      for (let k = 1; k < seg.baselines.length; k++) push(s.pitch, e.part, seg.baselines[k]! - seg.baselines[k - 1]!)
      const list = byPage.get(seg.page) ?? []
      if (!list.length) push(s.position, e.part, seg.baselines[0]!)
      list.push({ part: e.part, baselines: seg.baselines })
      byPage.set(seg.page, list)
      push(lefts, e.part, seg.x0)
      push(rights, e.part, seg.x1)
    }
    const next = entries[i + 1]
    const a = e.segments.at(-1)
    const b = next?.segments[0]
    if (next && a && b && a.page === b.page) push(s.gaps, `${e.part}>${next.part}`, b.baselines[0]! - a.baselines.at(-1)!)
  }
  for (const [page, list] of byPage) {
    const after = byPage.get(page + 1)
    if (list.every((x) => x.part === bodyPart) && after?.[0]?.part === bodyPart) {
      s.lastBaseline.push(r3(list.at(-1)!.baselines.at(-1)!))
      s.linesPerPage.push(list.reduce((n, x) => n + x.baselines.length, 0))
    }
  }
  // 左右边界按满行定（P14：以前取最靠边的那一块，范文里有几行标点、西文溢出版心的，右边距就小了 3 毫米多——
  // 有一份范文 104 行长行里 92 行右界 510.2–510.3，3 行到 517.9–519.9，取成了 75.4 磅）。
  // 做法：离最靠边的那一块不到 15 磅的块里，按 0.5 磅取整后最多的那个位置；一样多时取靠里的。
  for (const [part, xs] of Object.entries(lefts)) s.marginLeft[part] = r3(edgeMode(xs, 'left'))
  for (const [part, xs] of Object.entries(rights)) s.marginRight[part] = r3(paperWidth - edgeMode(xs, 'right'))
  return s
}

/** 一组块的左（右）边界里，满行的那个位置：离最靠边的不到 15 磅的里面，0.5 磅取整后出现最多的；一样多取靠里的。 */
function edgeMode(xs: readonly number[], side: 'left' | 'right'): number {
  const edge = side === 'left' ? Math.min(...xs) : Math.max(...xs)
  const near = xs.filter((x) => Math.abs(x - edge) < 15)
  const count = new Map<number, number[]>()
  for (const x of near) { const k = Math.round(x * 2) / 2; count.set(k, [...(count.get(k) ?? []), x]) }
  const best = [...count.entries()].sort((a, b) => b[1].length - a[1].length || (side === 'left' ? b[0] - a[0] : a[0] - b[0]))[0]
  if (!best) return edge
  // 取那一档里实际量到的值的中位数（不丢掉零点几磅的精度）
  const v = [...best[1]].sort((a, b) => a - b)
  return v[Math.floor(v.length / 2)]!
}
