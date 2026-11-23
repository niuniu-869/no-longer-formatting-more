// 校准：排一份合成的校准页，量出每个目标值的偏差，修正 CSS 参数，再排，直到修正量都小于 1px（0.1pt）。
// 校准页上每个目标单独占一页：正文在页首（首行位置、行距）；每个部位一段长文字（行距；另起页的部位还量位置）；
// 档案里每一对相邻部位一页（基线距离）。文字是固定的合成文字，与用户论文无关。
// 量法和正式排版完全相同（同一个浏览器、同一套 CSS 生成、同一个量测模块），所以修正量能直接搬到正式排版上。

import type { FontTable } from '../fonts.ts'
import type { Block, Doc } from '../model.ts'
import type { PartName } from '../profile.ts'
import { dividerSample, RENDERERS, sampleBlock } from './blocks/index.ts'
import type { PdfPrinter } from './chrome.ts'
import { bottomMargin, type CssParams, initialParams, U } from './css.ts'
import { buildFlow, CONT_START_CLASS, HEADING_PARTS } from './flow.ts'
import { alignBody } from './footnote.ts'
import { inlineHtml } from './inline.ts'
import type { LayoutSpec } from './layout.ts'
import { RESTYLED_PARTS } from './parts/abstract.ts'
import { printFlow } from './pipeline.ts'

export interface Residual {
  /** 量的是什么，如 "gap 正文>二级标题"、"position 一级标题"。 */
  what: string
  target: number
  measured: number
  /** 实测 − 目标，pt。 */
  error: number
}

export interface Calibration {
  params: CssParams
  /** 排了几遍校准页。 */
  rounds: number
  /** 最后一遍校准页上的偏差。 */
  residuals: Residual[]
  /** 最后一遍的修正量都是 0（再修也不会更好）。为假时 residuals 是修正之前的，偏差可能更大。 */
  converged: boolean
  chrome: string
}

type Probe =
  | { kind: 'top'; id: string }
  /** 版心左右边界：长段正文的续行左端、两端对齐行的右端。 */
  | { kind: 'edges'; id: string }
  | { kind: 'pitch'; part: PartName; id: string }
  | { kind: 'position'; part: PartName; id: string }
  | { kind: 'gap'; from: PartName; to: PartName; a: string; b: string }
  /** 表体分隔线的位置：线的上沿离上一行基线多远（样本表头一行、表体两行，第一行下面有分隔线）。 */
  | { kind: 'divider'; id: string }

const MAX_ROUNDS = 6
const cache = new Map<string, Calibration>()

function cacheKey(spec: LayoutSpec, fonts: FontTable, chrome: string, extraCss = ''): string {
  return JSON.stringify({ spec: { ...spec, styles: [...spec.styles.entries()] }, fonts, chrome, extraCss })
}

export async function calibrate(spec: LayoutSpec, fonts: FontTable, printer: PdfPrinter, workDir: string, extraCss = ''): Promise<Calibration> {
  const key = cacheKey(spec, fonts, printer.version, extraCss)
  const hit = cache.get(key)
  if (hit) return structuredClone(hit)

  // 校准页
  const blocks: Block[] = []
  const breaks = new Set<string>()
  const probes: Probe[] = []
  let n = 0
  // 摘要正文、关键词是正文段落改样式排的（parts/abstract.ts）：校准页上用正文的样本，排成这些部位
  const restyle = new Map<string, PartName>()
  const add = (part: PartName, long: boolean, brk: boolean) => {
    const id = `cal-${n++}`
    if (RESTYLED_PARTS.has(part)) restyle.set(id, part)
    blocks.push(sampleBlock(RESTYLED_PARTS.has(part) ? '正文' : part, id, long))
    if (brk) breaks.add(id)
    return id
  }
  const top = add('正文', true, true)
  probes.push({ kind: 'top', id: top }, { kind: 'pitch', part: '正文', id: top })
  if (spec.styles.get('正文')!.align === 'justify') probes.push({ kind: 'edges', id: top })
  for (const [part, s] of spec.styles) {
    if (part === '正文' || s.box) continue // 图没有文字行，不量行距
    const id = add(part, true, true)
    probes.push({ kind: 'pitch', part, id })
    if (s.start) probes.push({ kind: 'position', part, id })
  }
  for (const g of spec.gaps) probes.push({ kind: 'gap', from: g.from, to: g.to, a: add(g.from, false, true), b: add(g.to, false, false) })
  if (spec.table?.divider?.top !== undefined) {
    const id = `cal-${n++}`
    blocks.push(dividerSample(id))
    breaks.add(id)
    probes.push({ kind: 'divider', id })
  }
  const doc: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'cal', blocks, footnotes: [] }] }
  // 校准页把所有探针放在同一章里：breaks 里的探针（页首位置、长段行距、间距前项）各自另起一页；
  // 间距探针的后项（!breaks.has）要紧跟前项留在同一页量基线差，不能被另起页拆走。
  const items = buildFlow(doc, spec, RENDERERS, inlineHtml).map((it) => {
    const part = restyle.get(it.id) ?? it.part
    const tokens = (it.cls ?? '').split(' ').filter((c) => c && c !== CONT_START_CLASS)
    if (!breaks.has(it.id) && !HEADING_PARTS.has(part) && spec.styles.get(part)?.start) tokens.push(CONT_START_CLASS)
    return { ...it, part, ...(tokens.length ? { cls: tokens.join(' ') } : { cls: undefined }) }
  })

  const params = initialParams(spec)
  let residuals: Residual[] = []
  let rounds = 0
  let converged = false
  while (rounds < MAX_ROUNDS) {
    rounds++
    const { pages, images } = await printFlow({ items, spec, params, fonts, printer, workDir, name: `calibrate-${rounds}`, breakBefore: breaks, extraCss })
    const al = alignBody(items, pages, images, spec)
    if (!al.ok) {
      // 第一处多出的只是几个字（“[1]”之类）：多半是上标、下标排得太大，认行时成了单独一行，不是字体问题（P15：以前一律说字体问题，
      // 返工的子 agent 去换字体，四次都没对上；真正的原因是引用标注的上标字号写得和正文一样大）
      const first = al.unmatched[0]
      const short = !!first && first.text.replace(/\s+/g, '').length <= 6
      const why = short ? '多半是上标、下标（引用标注、脚注号）的字号太大，认行时成了单独一行：看引用标注、脚注号的字号和位置' : '多半是字体问题'
      throw new Error(
          `校准页的文字和 PDF 对不上（${why}）：多出 ${al.unmatched.length} 行，缺 ${al.missing.length} 段，缺 ${al.missingBoxes.length} 张图` +
          (first ? `；第一处多出的在第 ${first.page} 页：${first.text}` : ''),
      )
    }
    const at = new Map(al.entries.map((e) => [e.id, e]))
    const first = (id: string) => at.get(id)!.segments[0]!
    residuals = []
    const fix = { top: 0, left: 0, right: 0, divider: 0, pad: new Map<string, number>(), lh: new Map<string, number>(), margin: new Map<string, number>() }
    const note = (what: string, target: number, measured: number) => {
      residuals.push({ what, target, measured, error: Math.round((measured - target) * 1000) / 1000 })
      return Math.round((target - measured) * U)
    }
    for (const p of probes) {
      if (p.kind === 'top') fix.top = note('position 正文', spec.firstBaseline, first(p.id).baselines[0]!)
      else if (p.kind === 'edges') {
        // 第一行有首行缩进、最后一行不两端对齐，都不算
        const lines = pages.flatMap((pg) => pg.lines).filter((l) => first(p.id).baselines.includes(l.baseline) && l.page === first(p.id).page)
        const inner = lines.slice(1, -1)
        if (inner.length) {
          const x0 = Math.min(...inner.map((l) => l.x0))
          const x1 = Math.max(...inner.map((l) => l.x1))
          // 浏览器把页面宽度和版心宽度都取整到整 px，所以左右边界也只能按整 px 修；不到半 px 的偏差修不掉
          const fine = (v: number) => Math.round(v)
          residuals.push({ what: 'margin-left 正文', target: spec.left, measured: x0, error: Math.round((x0 - spec.left) * 1000) / 1000 })
          const mr = spec.paper.width - x1
          residuals.push({ what: 'margin-right 正文', target: spec.right, measured: mr, error: Math.round((mr - spec.right) * 1000) / 1000 })
          fix.left = fine((spec.left - x0) * U)
          fix.right = fine((spec.right - mr) * U)
        }
      }
      else if (p.kind === 'divider') {
        // 样本表上的线从上到下：顶线、栏目线、分隔线、底线（每格各画一段，按上沿归并）
        const s = first(p.id)
        const tops = [...new Set((pages[s.page - 1]?.rules ?? []).map((r) => Math.round(r.top * 1000) / 1000))].sort((a, b) => a - b)
        if (tops.length === 4 && s.baselines.length >= 2) fix.divider = -note('divider 表格', spec.table!.divider!.top!, tops[2]! - s.baselines[1]!)
      } else if (p.kind === 'position') fix.pad.set(p.part, note(`position ${p.part}`, spec.styles.get(p.part)!.position!, first(p.id).baselines[0]!))
      else if (p.kind === 'pitch') {
        const bl = first(p.id).baselines
        if (bl.length < 2) continue // 样本没折行，量不到
        const mean = (bl.at(-1)! - bl[0]!) / (bl.length - 1)
        fix.lh.set(p.part, note(`pitch ${p.part}`, spec.styles.get(p.part)!.pitch, mean))
      } else {
        const a = at.get(p.a)!.segments.at(-1)!
        const b = first(p.b)
        if (a.page !== b.page) throw new Error(`校准页上 ${p.from} 和 ${p.to} 没排在同一页`)
        const target = spec.gaps.find((g) => g.from === p.from && g.to === p.to)!.value
        fix.margin.set(`${p.from}>${p.to}`, note(`gap ${p.from}>${p.to}`, target, b.baselines[0]! - a.baselines.at(-1)!))
      }
    }
    const moves = [fix.top, fix.left, fix.right, fix.divider, ...fix.pad.values(), ...fix.lh.values(), ...fix.margin.values()]
    if (moves.every((m) => m === 0)) {
      converged = true
      break
    }
    params.top += fix.top
    params.left += fix.left
    params.right += fix.right
    if (params.divider !== undefined) params.divider += fix.divider
    // 上边距一动，另起页部位的位置跟着动，padding 要扣掉
    for (const [part, e] of fix.pad) params.padTop[part] = (params.padTop[part] ?? 0) + e - fix.top
    for (const [part, e] of fix.lh) params.lineHeight[part] = params.lineHeight[part]! + e
    for (const [k, e] of fix.margin) params.margin[k] = (params.margin[k] ?? 0) + e
    params.bottom = bottomMargin(spec, params)
  }
  const out: Calibration = { params, rounds, residuals, converged, chrome: printer.version }
  cache.set(key, structuredClone(out))
  return out
}
