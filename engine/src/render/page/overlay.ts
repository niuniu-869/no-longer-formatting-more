// 页眉、页码单独排一份（每页一节，绝对定位），缩回纸张大小后逐页叠到正文页上（SPEC 3.2）。
// 页眉线不交给浏览器，用 pdf-lib 按档案的位置和粗细直接画矩形：浏览器会把背景色块对齐到整像素。
// 叠加层的基线位置和正文一样“排、量、修”：排一遍、量出页眉页码的基线、按偏差修 top，直到修正量为 0。
// 前置部分的页眉、页眉线、页码位置可以和正文不同（档案 .front 项，见 style.ts 的 furnitureOf），两段分开修。

import fs from 'node:fs'
import path from 'node:path'
import { PDFDocument, rgb } from 'pdf-lib'
import type { FontTable } from '../../fonts.ts'
import { extractLines, type PageLines } from '../../measure/index.ts'
import { normText } from '../../model.ts'
import type { Residual } from '../calibrate.ts'
import type { PdfPrinter } from '../chrome.ts'
import { estimateBaseline, U } from '../css.ts'
import { esc } from '../flow.ts'
import { shrinkToPaper } from '../pdf.ts'
import { Faces } from './faces.ts'
import type { PageSlot } from './plan.ts'
import type { Align } from '../../profile.ts'
import { type Furniture, furnitureOf, HEADER_POS, type HeaderPos, type PageGroup, type TextLook } from './style.ts'


export interface PageDecor {
  /** 成品第几页（1 起）。 */
  page: number
  /** 所在的段（前置部分的页眉页码位置可以和正文不同）。不写当正文部分。 */
  group?: PageGroup
  /** 页眉文字，按位置（左、中、右）各一段：编号和题名分开给，中间按一个字宽空开（不产生文字）。 */
  header?: HeaderPiece[]
  /** 印出来的页码。 */
  number?: string
  /** 页码的对齐（双面印刷时奇偶页不同）；不写用档案的“页码/对齐”。 */
  numberAlign?: Align
  /** 其他画在叠加层上的文字（续页的表题）：基线 pt，样式是 Furniture.caption，在版心里居中。 */
  texts?: { text: string; baseline: number }[]
  /** 画不画页眉线。 */
  rule: boolean
}

export interface Geometry {
  paper: { width: number; height: number }
  left: number
  right: number
}

/** 页眉、页码行框的 top（CSS px），按段分开。 */
interface Offset {
  header: number
  number: number
}
/** text：续页表题的校准量（px）。 */
type Offsets = Record<'front' | 'main', Offset> & { text?: number }
const groupOf = (d: PageDecor): 'front' | 'main' => (d.group === 'front' ? 'front' : 'main')

const MAX_ROUNDS = 5
const cache = new Map<string, Offsets>()

const lineHeight = (look: TextLook) => Math.round(look.size * U * 1.2)

/** 页眉一个位置上的文字。 */
export interface HeaderPiece {
  pos: HeaderPos
  label?: string
  text: string
}

/** 页眉的文字（核对用）：各位置从左到右，编号 + 题名。 */
export const headerText = (h: readonly HeaderPiece[]) =>
  [...h]
    .sort((a, b) => HEADER_POS.indexOf(a.pos) - HEADER_POS.indexOf(b.pos))
    .map((x) => `${x.label ?? ''}${x.text}`)
    .join('')

function overlayHtml(decor: readonly PageDecor[], f: Furniture, g: Geometry, fonts: FontTable, off: Offsets): string {
  const faces = new Faces(fonts, 'pg')
  const W = g.paper.width * U
  const H = g.paper.height * U
  const box = (cls: string, look: TextLook, top: number) =>
    `.${cls}{position:absolute;left:${g.left * U}px;right:${g.right * U}px;top:${top}px;margin:0;padding:0;` +
    `font-family:${faces.stack(look.cjk, look.latin)};font-size:${look.size * U}px;line-height:${lineHeight(look)}px;text-align:${look.align};white-space:nowrap}`
  const rules = [
    `@page{size:${W}px ${H}px;margin:0}`,
    'html,body{margin:0;padding:0}',
    'body{font-variant-ligatures:none;font-kerning:none;text-spacing-trim:space-all;text-autospace:no-autospace;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
    // 比纸短 2px：整节正好一页，不会溢出成两页
    `section{position:relative;width:${W}px;height:${H - 2}px;overflow:hidden;margin:0;padding:0}`,
    'section+section{break-before:page}',
    // 里面的字 line-height 为 0：行框只由外层的字体字号决定，不管页眉是中文还是英文，基线都在同一处
    '.x{line-height:0}',
    '.sep{display:inline-block}',
  ]
  for (const g of ['main', 'front'] as const) {
    if (f.header) rules.push(box(`hd-${g}`, f.header, off[g].header), `.hd-${g} .sep{width:${f.header.size * U}px}`)
    if (f.pagenum) rules.push(box(`no-${g}`, f.pagenum, off[g].number))
  }
  // 续页的表题：同一个样式，位置各页不同（框的 top 按目标基线粗估，再加校准量 off.text）
  const cap = f.caption
  if (cap) rules.push(box('ct', cap, 0), `.ct{font-weight:${cap.bold ? 700 : 400}}`)
  const capTop = (baseline: number) => Math.round(baseline * U - estimateBaseline(lineHeight(cap!), cap!.size * U)) + (off.text ?? 0)
  // 页眉分左、中、右几段时各是一个同样大小的框，只是对齐不同：基线都在同一处。页码的对齐（双面时奇偶页不同）同理。写在框的样式后面
  rules.push('section .ha-left{text-align:left}section .ha-center{text-align:center}section .ha-right{text-align:right}')
  const sections = decor.map((d) => {
    const g = groupOf(d)
    const hd = (d.header ?? [])
      .filter((x) => `${x.label ?? ''}${x.text}`)
      .map((x) => `<div class="hd-${g} ha-${x.pos}"><span class="x">${x.label ? `${esc(x.label)}<span class="sep"></span>` : ''}${esc(x.text)}</span></div>`)
      .join('')
    const no = d.number ? `<div class="no-${g}${d.numberAlign ? ` ha-${d.numberAlign === 'justify' ? 'center' : d.numberAlign}` : ''}"><span class="x">${esc(d.number)}</span></div>` : ''
    const tx = cap ? (d.texts ?? []).map((t) => `<div class="ct" style="top:${capTop(t.baseline)}px"><span class="x">${esc(t.text)}</span></div>`).join('') : ''
    return `<section>${hd}${no}${tx}</section>`
  })
  return `<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><style>\n${faces}\n${rules.join('\n')}\n</style></head><body>\n${sections.join('\n')}\n</body></html>\n`
}

/**
 * 在叠加层的一页上找页眉、页码那一行的基线。页眉分几段时，同一基线上的几段量出来是一行（文字从左到右拼起来）；
 * 量测把它们分成几行时，按第一段找。
 */
function measured(page: PageLines | undefined, d: PageDecor): { header?: number; number?: number } {
  const find = (text: string) => page?.lines.find((l) => normText(l.text) === normText(text))?.baseline
  const first = d.header?.find((x) => `${x.label ?? ''}${x.text}`)
  return {
    ...(d.header && headerText(d.header) ? { header: find(headerText(d.header)) ?? find(`${first!.label ?? ''}${first!.text}`) } : {}),
    ...(d.number ? { number: find(d.number) } : {}),
  }
}

export interface OverlayResult {
  pdf: Uint8Array
  residuals: Residual[]
  converged: boolean
  /**
   * 叠加层上没认出来的页眉、页码、续表题（太长折了行、几段叠在一起、缺字）：照样叠上去，这几处不参加校准，
   * 由 typeset 列成要人看的事（SPEC 3.14），不让整本失败。page 是成品的页码。
   */
  missing: { page: number; what: '页眉' | '页码' | '续表的表题'; text: string }[]
}

/** 排叠加层（带校准）。decor 为空时返回 undefined。 */
export async function printOverlay(
  decor: readonly PageDecor[],
  f: Furniture,
  g: Geometry,
  fonts: FontTable,
  printer: PdfPrinter,
  workDir: string,
): Promise<OverlayResult | undefined> {
  if (!decor.length || (!f.header && !f.pagenum && !decor.some((d) => d.texts?.length))) return undefined
  const key = JSON.stringify({ f: { header: f.header, pagenum: f.pagenum, front: f.front, caption: f.caption }, g, fonts, chrome: printer.version })
  const target = { main: furnitureOf(f, 'main'), front: furnitureOf(f, 'front') }
  const initOf = (grp: 'front' | 'main'): Offset => ({
    header: f.header ? Math.round(target[grp].header! * U - estimateBaseline(lineHeight(f.header), f.header.size * U)) : 0,
    number: f.pagenum ? Math.round(target[grp].number! * U - estimateBaseline(lineHeight(f.pagenum), f.pagenum.size * U)) : 0,
  })
  const cached = cache.get(key)
  const off: Offsets = cached ? structuredClone(cached) : { main: initOf('main'), front: initOf('front') }
  let residuals: Residual[] = []
  let converged = false
  let pdf: Uint8Array = new Uint8Array()
  let missing: OverlayResult['missing'] = []
  for (let round = 1; round <= MAX_ROUNDS; round++) {
    const file = path.join(workDir, `overlay-${round}.html`)
    fs.writeFileSync(file, overlayHtml(decor, f, g, fonts, off))
    pdf = await shrinkToPaper(await printer.print(file), g.paper)
    const pages = await extractLines(pdf)
    if (pages.length !== decor.length) throw new Error(`页眉页码叠加层排出 ${pages.length} 页，应为 ${decor.length} 页`)
    residuals = []
    missing = []
    const worst = { main: { header: 0, number: 0 }, front: { header: 0, number: 0 } }
    const seen = { main: { header: false, number: false }, front: { header: false, number: false } }
    const note = (d: PageDecor, grp: 'front' | 'main', what: 'header' | 'number', got: number | undefined) => {
      if (got === undefined) {
        missing.push({ page: d.page, what: what === 'header' ? '页眉' : '页码', text: what === 'header' ? headerText(d.header ?? []) : (d.number ?? '') })
        return
      }
      const error = Math.round((got - target[grp][what]!) * 1000) / 1000
      seen[grp][what] = true
      if (Math.abs(error) > Math.abs(worst[grp][what])) worst[grp][what] = error
      return error
    }
    decor.forEach((d, i) => {
      const m = measured(pages[i], d)
      const grp = groupOf(d)
      if ('header' in m) note(d, grp, 'header', m.header)
      if ('number' in m) note(d, grp, 'number', m.number)
    })
    let moved = false
    // 续页的表题：各页的目标基线不同，偏差都一样（同一个样式），取最大的那个修
    let worstText = 0
    let seenText = false
    decor.forEach((d, i) => {
      for (const t of d.texts ?? []) {
        const got = pages[i]?.lines.find((l) => normText(l.text) === normText(t.text))?.baseline
        if (got === undefined) {
          missing.push({ page: d.page, what: '续表的表题', text: t.text })
          continue
        }
        const e = Math.round((got - t.baseline) * 1000) / 1000
        seenText = true
        if (Math.abs(e) > Math.abs(worstText)) worstText = e
      }
    })
    if (seenText) {
      residuals.push({ what: 'position 续表的表题（相对目标）', target: 0, measured: worstText, error: worstText })
      const fx = Math.round(-worstText * U)
      if (fx !== 0) moved = true
      off.text = (off.text ?? 0) + fx
    }
    for (const grp of ['main', 'front'] as const) {
      const sfx = grp === 'front' ? '（前置部分）' : ''
      for (const what of ['header', 'number'] as const) {
        if (!seen[grp][what]) continue
        const t = target[grp][what]!
        const e = worst[grp][what]
        residuals.push({ what: `position ${what === 'header' ? '页眉' : '页码'}${sfx}`, target: t, measured: Math.round((t + e) * 1000) / 1000, error: e })
        const fx = Math.round(-e * U)
        if (fx !== 0) moved = true
        off[grp][what] += fx
      }
    }
    if (!moved) {
      converged = true
      break
    }
  }
  if (converged && !missing.length) cache.set(key, structuredClone(off))
  return { pdf, residuals, converged, missing }
}

/**
 * 拼成品：按页序从各段 PDF 取页、插空白页，叠上页眉页码，画页眉线。
 * overlay 的第 k 页叠到 decor[k] 那一页上。
 */
export async function assemble(
  sources: ReadonlyMap<PageGroup, Uint8Array>,
  slots: readonly PageSlot[],
  decor: readonly PageDecor[],
  overlay: Uint8Array | undefined,
  f: Furniture,
  g: Geometry,
): Promise<Uint8Array> {
  const out = await PDFDocument.create()
  const copied = new Map<PageGroup, Awaited<ReturnType<typeof out.copyPages>>>()
  for (const [group, bytes] of sources) {
    const src = await PDFDocument.load(bytes)
    copied.set(group, await out.copyPages(src, src.getPageIndices()))
  }
  for (const s of slots) {
    if (s.source === undefined) out.addPage([g.paper.width, g.paper.height])
    else {
      const p = copied.get(s.group)?.[s.source - 1]
      if (!p) throw new Error(`第 ${s.page} 页：${s.group} 段没有第 ${s.source} 页`)
      out.addPage(p)
    }
  }
  const pages = out.getPages()
  if (overlay && decor.length) {
    const emb = await out.embedPdf(overlay, decor.map((_, i) => i))
    decor.forEach((d, i) => pages[d.page - 1]!.drawPage(emb[i]!))
  }
  for (const d of decor) {
    const rule = furnitureOf(f, groupOf(d)).rule
    if (!d.rule || !rule) continue
    // 档案写了偶数页的粗细（Word 奇偶页不同的页眉各设一次下框线）时，偶数页用它；奇偶按成品页码（同 check 的量法）
    const thickness = d.page % 2 === 0 && rule.even !== undefined ? rule.even : rule.thickness
    // pdf-lib 的 y 从纸张下沿往上量
    pages[d.page - 1]!.drawRectangle({
      x: g.left - rule.overhang,
      y: g.paper.height - rule.top - thickness,
      width: g.paper.width - g.left - g.right + 2 * rule.overhang,
      height: thickness,
      color: rgb(0, 0, 0),
    })
  }
  out.setProducer('nlfm-engine')
  out.setCreator('nlfm-engine')
  return out.save()
}
