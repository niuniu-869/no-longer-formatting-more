// 成品的页序：各段（封面声明、前置部分、正文部分）分别排出 PDF 以后，按“从奇数页开始”的规则插空白页、编号。
//
// 规则（按范文实测）：
//   - 要求从奇数页开始的部分（章，以及格式同章标题的摘要、目录、参考文献、附录、致谢、成果清单），
//     落在偶数页时前面插一张空白页。空白页也编页码、也有页眉（它总是偶数页）。
//   - 每段的页码从 1 起；一段的第一部分要从奇数页开始时，前一段补到偶数页为止（补的空白页算前一段）。
//   - 奇偶按这一段里的页码定（和 Word、LaTeX 一样）；因为每段都从奇数页起，和纸张的正反面一致。

import type { PageGroup } from './style.ts'

export interface GroupLayout {
  group: PageGroup
  /** 这一段排出来的 PDF 有几页。 */
  pages: number
  /** 各部分的起始页（这一段 PDF 的页码，1 起）和是否要从奇数页开始。下标就是部分的编号。 */
  parts: { start?: number; odd: boolean }[]
}

export interface PageSlot {
  /** 成品里的第几页（1 起）。 */
  page: number
  group: PageGroup
  /** 来自这一段 PDF 的第几页（1 起）；插进去的空白页没有。 */
  source?: number
  /** 这一段里的页序（1 起，空白页也算），就是印出来的页码数。 */
  seq: number
  /** 所在部分（GroupLayout.parts 的下标）；空白页算前一个部分。 */
  part: number
}

/** 一段之内：按页码奇偶插空白页。 */
export function sequenceGroup(g: GroupLayout): PageSlot[] {
  const out: PageSlot[] = []
  let part = 0
  for (let p = 1; p <= g.pages; p++) {
    const starting = g.parts.map((x, i) => (x.start === p ? i : -1)).filter((i) => i >= 0)
    if (starting.length) {
      // 第一页不用插：整段从奇数页起由 concatGroups 保证
      if (g.parts[starting[0]!]!.odd && out.length % 2 === 1) out.push({ page: 0, group: g.group, seq: out.length + 1, part })
      part = starting.at(-1)!
    }
    out.push({ page: 0, group: g.group, source: p, seq: out.length + 1, part })
  }
  return out
}

/**
 * 各段接起来：后一段第一部分要从奇数页开始、而前面已经是奇数页数时，前一段末尾补一张空白页。
 * recto：这些段要从奇数页（右页）起（双面印刷时的主体部分）。
 */
export function concatGroups(groups: { layout: GroupLayout; slots: PageSlot[] }[], opts: { recto?: readonly PageGroup[] } = {}): PageSlot[] {
  const out: PageSlot[] = []
  for (const { layout, slots } of groups) {
    if (!slots.length) continue
    const last = out.at(-1)
    if (last && (layout.parts[0]?.odd || opts.recto?.includes(layout.group)) && out.length % 2 === 1) {
      const { source: _, ...pad } = last
      out.push({ ...pad, seq: last.seq + 1 })
    }
    out.push(...slots)
  }
  out.forEach((s, i) => {
    s.page = i + 1
  })
  return out
}
