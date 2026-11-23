// 基线距离 → Word 的行距、段前、段后、页边距、页眉页脚距离。
//
// 档案里的纵向位置都是“基线到基线”或“基线距纸张上沿”（SPEC 3.4），Word 用的是行距、段前段后、页边距。
// 这里把前者换算成后者。
//
// ！！这套换算没有在 Word 里验证过。本机没有 Word，也没有 LibreOffice；spikes/word-probe 的探针还没有在 Word 里
// 另存成 PDF 拿回来量。下面的假设只有范文的几个实测数和档案自己的说明作依据，每条都写明了出处。
// 拿到探针的 PDF 以后，先用它校 LINE_FACTOR、BASELINE_SHIFT 这几个常数和假设 D、F。
//
// 假设：
//   A. 单倍行距的一行高 = 字号 × 1.3（段里有中文字体时）或 × 1.15（只有西文字体时）。
//      1.3 出自档案 tsrc.pitch 的说明（“Word 小五号宋体的单倍行距，字号的 1.3 倍”）和范文网格表的行距 13.68 ≈ 五号 10.5 × 1.3；
//      1.15 是 Times New Roman 常见的单倍行高。
//   B. “几倍行距”的行高 = 倍数 × 单倍行高；“固定值”的行高就是那个值；“最小值”取它和单倍行高里大的。
//      按 A、B，小四号宋体 1.5 倍行距 = 1.5 × 15.6 = 23.4，和范文正文的行距相同。
//   C. 字身（基线以上 0.86、以下 0.14 个字号）在行框里上下居中：基线距行顶 = 行高 / 2 + 0.36 × 字号。
//      依据：范文正文首行基线 88.1 ≈ 上边距 72（2.54 厘米）+ 23.4 / 2 + 0.36 × 12 = 88.02。
//   D. 两段之间的距离 = 前段的段后 + 后段的段前（相加，不取大）。勾了“不在相同样式的段落间添加空格”的样式，
//      同样式的两段之间段前段后都不算。
//   E. 嵌入型图片：图片上沿就是行顶；图片下沿到行底是单倍行距里基线以下的那一截。
//   F. 一节开头（另起一页）的第一段，段前距保留。
//   G. 页眉距是纸张上沿到页眉首行行顶；页脚距是纸张下沿到页脚末行行底。
//
// 段前段后只能设在样式上，而档案给的是“哪两种块相邻时多远”。同一种块和不同的块相邻，距离各不相同（例如章标题后面
// 接正文 44.3、接节标题 54.9），Word 的样式只能照顾其中一种。solveSpacing 按固定的先后挑：先满足和正文相邻的，
// 再满足别的，最后是同种块相邻；照顾不到的那几对，算出 Word 里大概会差多少，列进结果，不瞒着。

/** 有中文字体时单倍行高 / 字号（假设 A）。 */
export const LINE_FACTOR_CJK = 1.3
/** 只有西文字体时单倍行高 / 字号（假设 A）。 */
export const LINE_FACTOR_LATIN = 1.15
/** 基线比行框正中低多少个字号（假设 C：0.86 − 0.5）。 */
export const BASELINE_SHIFT = 0.36

/** Word 的行距设置。auto 时 value 是倍数（1 单倍、1.5、2 双倍）；exact、atLeast 时是 pt。 */
export interface LineSpec {
  rule: 'auto' | 'exact' | 'atLeast'
  value: number
}

/** 一行的排法：字号、是否有中文字体、行距设置。 */
export interface LineBox {
  size: number
  cjk: boolean
  line: LineSpec
}

/** 行内基线的位置：基线距行顶 above、距行底 below（above + below = 行高）。 */
export interface LineMetrics {
  above: number
  below: number
}

/** 单倍行高（假设 A）。 */
export function singleLine(b: Pick<LineBox, 'size' | 'cjk'>): number {
  return b.size * (b.cjk ? LINE_FACTOR_CJK : LINE_FACTOR_LATIN)
}

/** 行高（假设 B）。 */
export function lineHeight(b: LineBox): number {
  const single = singleLine(b)
  if (b.line.rule === 'auto') return b.line.value * single
  if (b.line.rule === 'exact') return b.line.value
  return Math.max(b.line.value, single)
}

/** 基线在行框里的位置（假设 C）。 */
export function lineMetrics(b: LineBox): LineMetrics {
  const h = lineHeight(b)
  const above = h / 2 + BASELINE_SHIFT * b.size
  return { above, below: h - above }
}

/** 嵌入型图片所在的行（假设 E）：“基线”取图片上沿（作为后一块）和下沿（作为前一块），所以 above 为 0，below 是单倍行距的下半截。 */
export function imageMetrics(b: Pick<LineBox, 'size' | 'cjk'>): LineMetrics {
  return { above: 0, below: lineMetrics({ ...b, line: { rule: 'auto', value: 1 } }).below }
}

/**
 * 格式项的行距 → Word 的行距设置。先看 say 里有没有规范的说法（“1.5 倍行距”“单倍行距”“双倍行距”“固定值 20 磅”
 * “最小值 12 磅”），有就照它设；没有（“同范文”“同正文”这类）就用固定值，值取格式项的基线距离。
 */
export function lineFromSay(say: string, pitchPt: number | undefined): LineSpec | undefined {
  const s = say.replace(/\s+/g, '')
  let m: RegExpExecArray | null
  if ((m = /([\d.]+)倍行距/.exec(s))) return { rule: 'auto', value: Number(m[1]) }
  if (/单倍行距/.test(s)) return { rule: 'auto', value: 1 }
  if (/双倍行距/.test(s)) return { rule: 'auto', value: 2 }
  if ((m = /固定值([\d.]+)(磅|pt)/i.exec(s))) return { rule: 'exact', value: Number(m[1]) }
  if ((m = /最小值([\d.]+)(磅|pt)/i.exec(s))) return { rule: 'atLeast', value: Number(m[1]) }
  return pitchPt !== undefined ? { rule: 'exact', value: pitchPt } : undefined
}

/**
 * 行距设置：先按 say 的说法（几倍、单倍、固定值）；说法是“几倍”、而按模型算出来和档案量的行距
 * 差 0.3 磅以上（例如“单倍行距，对齐网格”：五号字单倍按模型 13.65，范文量出 15.6，是网格撑大的），
 * 改写成固定值（档案量的数），并给出原因。没有说法时也用固定值。
 */
export function lineFor(say: string, pitchPt: number | undefined, box: { size: number; cjk: boolean }): { line?: LineSpec; why?: string } {
  const line = lineFromSay(say, pitchPt)
  if (!line || line.rule !== 'auto' || pitchPt === undefined) return line ? { line } : {}
  const model = lineHeight({ ...box, line })
  if (Math.abs(model - pitchPt) <= 0.3) return { line }
  return {
    line: { rule: 'exact', value: pitchPt },
    why: `“${say}”按 ${line.value} 倍算是 ${round2(model)} 磅，和档案量的 ${pitchPt} 磅对不上，写成固定值 ${pitchPt} 磅`,
  }
}

// ---------------------------------------------------------------- 段前段后

/** 一对相邻块的基线距离要求（来自档案的段前、段后格式项）。 */
export interface GapNeed {
  /** 格式项 id。 */
  id: string
  from: string
  to: string
  /** 基线到基线，pt。 */
  target: number
  /** 格式项写在后一块上（段前）还是前一块上（段后）。 */
  side: 'before' | 'after'
}

export interface SpacingSolution {
  /** 各部位的段前、段后，pt（不会是负数）。 */
  before: Map<string, number>
  after: Map<string, number>
  /** 要勾“不在相同样式的段落间添加空格”的部位。 */
  contextual: Set<string>
  /** 每一对要求：按 Word 的设置估计出来的距离、和档案差多少。 */
  pairs: { id: string; from: string; to: string; target: number; predicted: number; residual: number; count: number }[]
}

/**
 * 按相邻两块的基线距离要求，定每个部位的段前段后（假设 D）。
 *
 *   要求 g(A→B) = A 的行底到基线 below(A) + A 的段后 + B 的段前 + B 的行顶到基线 above(B)。
 *   记 r(A→B) = g − below(A) − above(B)，就是 段后(A) + 段前(B) 该有的和。
 *
 * preset 里给定的值不再改：正文这类成片的文字（正文、摘要正文、表内文字）段前段后是 0，它们之间的距离就是行距本身；
 * 另起一页的部位（章标题）的段前由它在页面上的位置定（见 startBefore）。其余逐对处理，先定下来的不再改：
 *   - 这一对两边都还没定：定格式项写的那一边（段前写在后一块上，段后写在前一块上）= r，另一边定成 0。
 *     （另一边不定死的话，后面次数少的一对会改它，把这一对也带偏。）
 *   - 只定了一边：另一边 = r − 已定的一边。
 *   - 两边都定了：照顾不到，只算偏差。
 * 处理的先后：先按这份文档里这一对实际出现的次数（count，多的先；不给就都算 0），次数一样时先是和正文相邻的，
 * 再是别的两种块相邻，最后是同种块相邻（A→A）。同种块两边都定了而 r 近于 0，就勾“不在相同样式的段落间添加空格”。
 * 算出负数按 0。所有要求最后按定下来的值重算一遍，差多少写进 pairs。
 */
export function solveSpacing(
  metrics: ReadonlyMap<string, LineMetrics>,
  needs: readonly GapNeed[],
  preset: ReadonlyMap<string, { before?: number; after?: number }>,
  count: (from: string, to: string) => number = () => 0,
  body = '正文',
): SpacingSolution {
  const before = new Map<string, number>()
  const after = new Map<string, number>()
  for (const [k, v] of preset) {
    if (v.before !== undefined) before.set(k, v.before)
    if (v.after !== undefined) after.set(k, v.after)
  }
  const usable = needs.filter((n) => metrics.has(n.from) && metrics.has(n.to))
  const r = (n: GapNeed) => n.target - metrics.get(n.from)!.below - metrics.get(n.to)!.above
  const self = (n: GapNeed) => n.from === n.to
  const rank = (n: GapNeed) => (self(n) ? 2 : n.from === body || n.to === body ? 0 : 1)
  const order = usable.map((n, i) => ({ n, i, c: count(n.from, n.to) })).sort((a, b) => b.c - a.c || rank(a.n) - rank(b.n) || a.i - b.i)
  const contextual = new Set<string>()
  for (const { n } of order) {
    const want = r(n)
    const a = after.get(n.from)
    const b = before.get(n.to)
    if (a === undefined && b === undefined) {
      if (n.side === 'before' || self(n)) {
        before.set(n.to, Math.max(0, want))
        after.set(n.from, 0)
      } else {
        after.set(n.from, Math.max(0, want))
        before.set(n.to, 0)
      }
    } else if (a === undefined) after.set(n.from, Math.max(0, want - b!))
    else if (b === undefined) before.set(n.to, Math.max(0, want - a))
    // 同种块：两边都定了，同样式之间不加空格（距离就是行本身）更接近要求就勾上
    if (self(n) && n.from !== body && Math.abs(want) < Math.abs(after.get(n.from)! + before.get(n.to)! - want)) contextual.add(n.from)
  }
  const pairs = usable.map((n) => {
    const extra = self(n) && contextual.has(n.from) ? 0 : (after.get(n.from) ?? 0) + (before.get(n.to) ?? 0)
    const predicted = metrics.get(n.from)!.below + extra + metrics.get(n.to)!.above
    return { id: n.id, from: n.from, to: n.to, target: n.target, predicted: round2(predicted), residual: round2(predicted - n.target), count: count(n.from, n.to) }
  })
  return { before, after, contextual, pairs }
}

/** 另起一页的块（章标题、目录标题……）排在页首时首行基线在 position：段前 = position − 上边距 − above（假设 C、F）。 */
export function startBefore(position: number, top: number, m: LineMetrics): number {
  return Math.max(0, position - top - m.above)
}

// ---------------------------------------------------------------- 页面

export interface PageInput {
  pageHeight: number
  /** 满页正文首行基线距纸张上沿。 */
  firstBaseline: number
  /** 每页正文行数（档案的“正文/数量”，或由末行基线推出）。 */
  linesPerPage: number
  body: LineBox
  /** 页眉首行基线距纸张上沿，和页眉那一行的排法。 */
  header?: { baseline: number; box: LineBox }
  /** 页码基线距纸张上沿，和页脚那一行的排法。 */
  footer?: { baseline: number; box: LineBox }
}

export interface PageSolution {
  top: number
  bottom: number
  /** 页眉距、页脚距（假设 G）。 */
  header?: number
  footer?: number
  /** 按这些设置估计：每页能排几行正文、末行基线在哪。 */
  predicted: { linesPerPage: number; lastBaseline: number }
  warnings: string[]
}

/**
 * 页边距：上边距 = 首行基线 − 正文行的 above（假设 C）。下边距不直接用“末行基线”，而是让版心高度落在
 * (行数 + 0.5) × 行高：Word 的行高只要和估计差不到半行除以行数（29 行时约 0.4 磅），每页仍然是这么多行。
 * 页眉距 = 页眉基线 − 页眉行的 above；页脚距 = 纸张高 − (页码基线 + 页码行的 below)（假设 G）。
 */
export function solvePage(p: PageInput): PageSolution {
  const warnings: string[] = []
  const bm = lineMetrics(p.body)
  const h = lineHeight(p.body)
  const top = p.firstBaseline - bm.above
  const bottom = p.pageHeight - top - (p.linesPerPage + 0.5) * h
  const out: PageSolution = {
    top,
    bottom,
    predicted: { linesPerPage: Math.floor((p.pageHeight - top - bottom) / h + 1e-9), lastBaseline: round2(top + (p.linesPerPage - 1) * h + bm.above) },
    warnings,
  }
  if (p.header) {
    const m = lineMetrics(p.header.box)
    out.header = p.header.baseline - m.above
    if (out.header + lineHeight(p.header.box) > top) warnings.push(`页眉的位置（基线 ${p.header.baseline}）离正文太近，Word 会把正文往下推`)
  }
  if (p.footer) {
    const m = lineMetrics(p.footer.box)
    out.footer = p.pageHeight - (p.footer.baseline + m.below)
    if (out.footer + lineHeight(p.footer.box) > bottom) warnings.push(`页码的位置（基线 ${p.footer.baseline}）离正文太近，Word 会把正文的下边界往上提，每页的行数会变少`)
  }
  if (top <= 0 || bottom <= 0) warnings.push(`算出的页边距不合理（上 ${round2(top)}、下 ${round2(bottom)} 磅）`)
  return out
}

export const round2 = (v: number) => Math.round(v * 100) / 100
