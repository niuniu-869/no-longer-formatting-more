// 对照表：把 PDF 里量出的行按文字逐字认回到流项上，得到“块 id → 每页的基线”。
// 引擎不改文字，所以按排版顺序把每行文字（去空白）从块的文字里依次扣掉，就能对上。
// 表格另有两件事：
//   - 一行文字横跨同一行表格的几个格子（每格各占一段），按格拆开：每格扣掉的都是它剩下文字的开头，
//     拆分点优先落在 PDF 文字片段的边界上（不同格子的字不会在同一个片段里）。有跨行的格子时，PDF 的一行
//     还会有从上面跨下来的格子的字，所以按列排好“这一行的格子 + 跨下来还没扣完的格子 + 它跨到的几行的格子”一起拆。
//   - 跨页时浏览器在下一页顶部重复表头：这些行认作重复表头（repeats），算在表上，但不消耗表头的文字。
// 图片没有文字，按排版顺序和 PDF 里的图片一一对应（images），上沿、下沿记作它的首行、末行“基线”。
// 扣不上的行（以后的页眉、页码，或者文字真的变了）记进 unmatched；没扣完的文字单元记进 missing。
// 浏览器排不出来的字（字体里没有字形）在 PDF 里取出来是 U+0000：扣字时它顶一个字，这个字记进 notdef，接着往下认，
// 不让一个字带出后面整串“对不上”。

import { normText } from '../model.ts'
import type { FlowEntry } from '../measure/stats.ts'
import type { Line, PageLines } from '../measure/index.ts'
import type { PageImage } from './blocks/figure.ts'
import type { FlowItem } from './flow.ts'

export interface AlignResult {
  entries: FlowEntry[]
  /** 认不回任何块的行。 */
  unmatched: { page: number; baseline: number; text: string }[]
  /** 文字没有在 PDF 里完整出现的文字单元 id。 */
  missing: string[]
  /** 表格跨页时在下一页顶部重复的表头行。文字算在表上，但不是 Doc 里多出来的字。 */
  repeats: { page: number; baseline: number; text: string }[]
  /** 在 PDF 里没找到对应图片的项（图）。 */
  missingBoxes: string[]
  /** 排不出来的字（PDF 里取出来是 U+0000 的字）：哪个文字单元、哪个字、在哪一行。 */
  notdef: { id: string; char: string; page: number; baseline: number }[]
  ok: boolean
}

const NOTDEF = '\u0000'


/**
 * 行文字 t 和单元剩下的文字 rem 从头比，PDF 里的 U+0000 顶 rem 的一个字（按码位）。
 * 比到 t 完（t 是 rem 的开头）或 rem 完（一行里还有下一个单元）为止；中途有别的字不同就返回 undefined。
 */
function wildPrefix(rem: string, t: string): { rem: number; t: number; holes: string[] } | undefined {
  const a = [...rem]
  const b = [...t]
  const holes: string[] = []
  let i = 0
  for (; i < a.length && i < b.length; i++) {
    if (b[i] === NOTDEF) holes.push(a[i]!)
    else if (b[i] !== a[i]) return undefined
  }
  return { rem: a.slice(0, i).join('').length, t: b.slice(0, i).join('').length, holes }
}

interface Unit {
  k: number
  id: string
  text: string
}

/** 表格的对照状态。rows：每行的文字单元下标（units 的下标，空格子不算）；cells：有文字的格子从第几列起、占原表的哪几行。 */
interface TableState {
  rows: number[][]
  header: number
  cells: { u: number; row: number; col: number; end: number }[]
  lastPage?: number
  /** 正在认的重复表头：认到第几行，各格扣掉了多少。 */
  rep?: { row: number; offs: Map<number, number> }
}

export function alignFlow(items: readonly FlowItem[], pages: readonly PageLines[], images: readonly PageImage[] = []): AlignResult {
  const units: Unit[] = []
  const prefixes = new Map<number, string>()
  const tables = new Map<number, TableState>()
  items.forEach((item, k) => {
    const at = item.texts.map((t) => {
      const text = normText(t.text)
      if (!text) return -1
      units.push({ k, id: t.id, text })
      return units.length - 1
    })
    if (item.prefix && at.some((x) => x >= 0)) prefixes.set(at.find((x) => x >= 0)!, normText(item.prefix))
    if (item.grid) {
      const g = item.grid
      // cells 的行号是原表的行号（rows 去掉了没有字的行，行号另算）
      const cells = g.rows.flatMap((r, ri) => r.flatMap((i, j) => (at[i]! >= 0 ? [{ u: at[i]!, row: ri, col: g.place?.[ri]?.[j]?.col ?? j, end: g.place?.[ri]?.[j]?.end ?? ri }] : [])))
      tables.set(k, { rows: g.rows.map((r) => r.map((i) => at[i]!).filter((u) => u >= 0)).filter((r) => r.length), header: g.header, cells })
    }
  })
  const rowOf = new Map<number, { k: number; r: number }>()
  for (const [k, t] of tables) t.rows.forEach((row, r) => row.forEach((u) => rowOf.set(u, { k, r })))

  const entries: FlowEntry[] = items.map((it) => ({ id: it.id, part: it.part, segments: [] }))
  const unmatched: AlignResult['unmatched'] = []
  const repeats: AlignResult['repeats'] = []
  const notdef: AlignResult['notdef'] = []
  const offs = new Array<number>(units.length).fill(0)
  let u = 0
  const done = (i: number) => offs[i]! >= units[i]!.text.length
  const advance = () => {
    while (u < units.length && done(u)) u++
  }
  const assign = (k: number, line: Line) => {
    const segs = entries[k]!.segments
    let seg = segs.at(-1)
    if (!seg || seg.page !== line.page) {
      seg = { page: line.page, baselines: [], x0: line.x0, x1: line.x1 }
      segs.push(seg)
    }
    if (seg.baselines.at(-1) !== line.baseline) seg.baselines.push(line.baseline)
    seg.x0 = Math.min(seg.x0, line.x0)
    seg.x1 = Math.max(seg.x1, line.x1)
  }

  /** 表格里的一行文字：按格拆开扣掉。认上了返回 true。 */
  const tableLine = (k: number, line: Line, t: string): boolean => {
    const tab = tables.get(k)!
    const cuts = runCuts(line)
    const gaps = runGaps(line)
    const cur = rowOf.get(u)!.r
    // 新的一页、表头已经排过：先看是不是重复的表头
    if (tab.header > 0 && tab.lastPage !== undefined && line.page !== tab.lastPage && cur >= tab.header && !tab.rep) tab.rep = { row: 0, offs: new Map() }
    tab.lastPage = line.page
    if (tab.rep) {
      const rep = tab.rep
      const row = tab.rows[rep.row]!
      const got = splitRow(t, row.map((i) => units[i]!.text.slice(rep.offs.get(i) ?? 0)), cuts, gaps)
      if (got) {
        row.forEach((i, j) => rep.offs.set(i, (rep.offs.get(i) ?? 0) + got[j]!))
        while (rep.row < tab.header && tab.rows[rep.row]!.every((i) => (rep.offs.get(i) ?? 0) >= units[i]!.text.length)) rep.row++
        if (rep.row >= tab.header) tab.rep = undefined
        repeats.push({ page: line.page, baseline: line.baseline, text: line.text })
        assign(k, line)
        return true
      }
      tab.rep = undefined // 这一页没有重复表头
    }
    // 先只拿这一行的格子，加上从上面跨下来、还没扣完的格子（跨行的格子），按列排；拆不开时再一并看跨行格子跨到的几行
    // （跨行格子的字和下面几行的字排在同一行上）。先窄后宽：宽的窗口里下面几行的格子也能顶上这一行的字（如“-”“4”顶到
    // 下面行的“-”“40”上），这一行拆得开就不用它
    const r0 = tab.cells.find((c) => c.u === u)!.row
    const narrow = tab.cells.filter((c) => c.row === r0 || (c.row < r0 && c.end >= r0 && !done(c.u))).sort((a, b) => a.col - b.col || a.row - b.row).map((c) => c.u)
    let row = narrow
    let got = splitRow(t, row.map((i) => units[i]!.text.slice(offs[i]!)), cuts, gaps)
    if (!got) {
      row = window(tab, r0)
      got = splitRow(t, row.map((i) => units[i]!.text.slice(offs[i]!)), cuts, gaps)
    }
    if (!got) return false
    row.forEach((i, j) => (offs[i]! += got[j]!))
    assign(k, line)
    advance()
    return true
  }

  /** 第 r 行（原表的行号）起的一个窗口：没扣完、又跨到窗口里的格子，按列、行排好的 units 下标。 */
  const window = (tab: TableState, r: number): number[] => {
    let last = r
    for (const c of tab.cells) if (c.row <= r && c.end > last && !done(c.u)) last = c.end
    return tab.cells
      .filter((c) => (c.row >= r && c.row <= last) || (c.row < r && c.end >= r && !done(c.u)))
      .sort((a, b) => a.col - b.col || a.row - b.row)
      .map((c) => c.u)
  }

  for (const pg of pages) {
    for (const original of pg.lines) {
      const line = original
      let t = normText(line.text)
      while (t) {
        const unit = units[u]
        if (!unit) {
          unmatched.push({ page: pg.page, baseline: line.baseline, text: line.text })
          break
        }
        const prefix = prefixes.get(u)
        if (prefix && offs[u] === 0) {
          if (!t.startsWith(prefix)) {
            unmatched.push({ page: pg.page, baseline: line.baseline, text: line.text })
            break
          }
          prefixes.delete(u)
          t = t.slice(prefix.length)
          assign(unit.k, line)
          if (!t) break
        }
        if (tables.has(unit.k)) {
          // 表格的行只含表格的字
          if (!tableLine(unit.k, line, t)) unmatched.push({ page: pg.page, baseline: line.baseline, text: line.text })
          break
        }
        const rem = unit.text.slice(offs[u])
        if (rem.startsWith(t)) {
          assign(unit.k, line)
          offs[u]! += t.length
          t = ''
        } else if (t.startsWith(rem)) {
          // 一行里有好几个文字单元
          assign(unit.k, line)
          t = t.slice(rem.length)
          offs[u] = unit.text.length
        } else if (t.includes(NOTDEF) && wildPrefix(rem, t)) {
          // 有排不出来的字：U+0000 顶一个字，记下是哪个字
          const w = wildPrefix(rem, t)!
          for (const ch of w.holes) notdef.push({ id: unit.id, char: ch, page: pg.page, baseline: line.baseline })
          assign(unit.k, line)
          offs[u]! += w.rem
          t = t.slice(w.t)
        } else {
          unmatched.push({ page: pg.page, baseline: line.baseline, text: line.text })
          break
        }
        advance()
      }
    }
  }

  // 图片：按排版顺序一一对应；表格单元格里的图片（items 的 images）不是图，按张数跳过
  const imgs = [...images].sort((a, b) => a.page - b.page || a.top - b.top || a.x0 - b.x0)
  const missingBoxes: string[] = []
  let at = 0
  items.forEach((it, k) => {
    if (it.images) at += it.images
    if (!it.box) return
    const im = imgs[at++]
    if (!im) missingBoxes.push(it.id)
    else entries[k]!.segments.push({ page: im.page, baselines: [im.top, im.bottom], x0: im.x0, x1: im.x1 })
  })

  const missing = units.filter((_, i) => !done(i)).map((x) => x.id)
  return { entries, unmatched, missing, repeats, missingBoxes, notdef, ok: unmatched.length === 0 && missing.length === 0 && missingBoxes.length === 0 && notdef.length === 0 }
}

/** 一行里各文字片段（按 x 排好）的边界，换算成去空白后文字的下标。 */
function runCuts(line: Line): Set<number> {
  const cuts = new Set<number>()
  let n = 0
  for (const r of line.runs) {
    n += normText(r.text).length
    cuts.add(n)
  }
  return cuts
}

/**
 * 一行里片段之间隔着空当（比 0.6 个字宽）的位置：多半是两个格子的分界（同一格里的字是挨着排的，片段一般只在换字体处断开）。
 * 拆格子时先不让一格的字跨过这种位置；拆不开再放开（格子里两端对齐、字距拉得很大的情况）。
 */
function runGaps(line: Line): Set<number> {
  const gaps = new Set<number>()
  let n = 0
  let prev: number | undefined
  for (const r of line.runs) {
    const k = normText(r.text).length
    if (!k) continue
    if (prev !== undefined && r.x0 - prev > 0.6 * (r.size || line.size)) gaps.add(n)
    n += k
    prev = r.x1
  }
  return gaps
}

/**
 * 把一行文字 t 拆成依次属于各格的几段：第 j 段是 rems[j]（第 j 格剩下的文字）的开头，可以为空。
 * 返回每格扣掉的字数；拆不开返回 undefined。拆分点优先落在片段边界上，同样优先时让前面的格子多拿。
 */
export function splitRow(t: string, rems: readonly string[], cuts: ReadonlySet<number> = new Set(), gaps?: ReadonlySet<number>): number[] | undefined {
  // 有 gaps 时先拆一遍不让一格的字跨过空当的，拆不开再照常拆
  if (gaps?.size) {
    const strict = splitRowWith(t, rems, cuts, gaps)
    if (strict) return strict
  }
  return splitRowWith(t, rems, cuts)
}

function splitRowWith(t: string, rems: readonly string[], cuts: ReadonlySet<number>, gaps?: ReadonlySet<number>): number[] | undefined {
  const out = new Array<number>(rems.length).fill(0)
  let budget = 10_000
  const go = (pos: number, j: number): boolean => {
    if (pos === t.length) return true
    if (j >= rems.length || --budget < 0) return false
    const rem = rems[j]!
    let max = 0
    while (max < rem.length && pos + max < t.length && rem[max] === t[pos + max] && !(max > 0 && gaps?.has(pos + max))) max++
    const lens: number[] = []
    for (let L = max; L >= 0; L--) if (cuts.has(pos + L) || pos + L === t.length) lens.push(L)
    for (let L = max; L >= 0; L--) if (!lens.includes(L)) lens.push(L)
    for (const L of lens) {
      out[j] = L
      if (go(pos + L, j + 1)) return true
    }
    out[j] = 0
    return false
  }
  return go(0, 0) ? out : undefined
}
