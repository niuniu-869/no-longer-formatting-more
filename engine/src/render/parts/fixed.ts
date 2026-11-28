// 定版页（封面、声明页）：每页上的元素数量固定，位置由档案给，不和正文一起流。
//
// 排法：每页一节，节里一个绝对定位的栏，元素在栏里依次往下排（左右边界、字体字号、行高、对齐、首行缩进都按档案），
// 元素之间用 margin-top 定距离，折几行都不会压到下一个元素。
// 纵向位置按档案的写法：一页上第一个元素给“位置”（首行基线），之后每个元素给“段前”（上一个元素末行基线到它首行的距离）；
// 元素自己换行时行距是行高。这里和页眉页码一样“排、量、修”：排一遍，用量测模块量出每个元素首行的基线和行数，
// 按目标算出偏差，修 margin-top（整 px；前一个元素的偏差会带着后面的走，所以每个只修比前一个多出的部分），
// 直到修正量都是 0。目标值只来自档案，没有为哪一所学校手调的常数。
// 元素的文字有的来自 Doc（要进对照表、参加全文核对），有的是引擎按模板生成的（不算正文文字）。

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { FontTable } from '../../fonts.ts'
import { extractLines, type PageLines } from '../../measure/index.ts'
import type { FlowEntry } from '../../measure/stats.ts'
import { normText } from '../../model.ts'
import type { Align, PartName } from '../../profile.ts'
import { extractImages, type PageImage } from '../blocks/figure.ts'
import type { Residual } from '../calibrate.ts'
import type { PdfPrinter } from '../chrome.ts'
import { estimateBaseline, U } from '../css.ts'
import { esc } from '../flow.ts'
import { shrinkToPaper } from '../pdf.ts'
import { Faces } from '../page/faces.ts'

/** 一个元素的文字样式和水平位置。长度 pt。 */
export interface BoxStyle {
  cjk: string
  latin?: string
  size: number
  bold: boolean
  align: Align
  /** 块的左边、右边到纸边的距离。 */
  left: number
  right: number
  /** 块内行距（基线到基线）。 */
  pitch: number
  /** 首行缩进。 */
  indent: number
}

/** 一个元素：一段文字（可以折成几行）。 */
export interface FixedBox {
  /** 对照表的键：Doc 的块 id，或生成的 id（带 ~）。 */
  id: string
  /** 第几页（这一组定版页里，0 起）。 */
  page: number
  /** 对照表里记的部位。 */
  part: PartName
  style: BoxStyle
  /** 块里的 HTML（已转义）。 */
  html: string
  /** 块里的文字（认行用）。 */
  text: string
  /** Doc 的文字单元；引擎生成的元素为空。 */
  texts: { id: string; text: string }[]
  /** 首行基线：页上的绝对位置，或接在本页上一个元素后面，或和上一个元素的首行在同一条基线上（一行里的左右两栏）。 */
  at: { position: number } | { gap: number } | { line: true }
  /** 元素里额外的样式类（填写栏的定位用，见 form.ts）。 */
  cls?: string
  /** 目标值出自哪条格式项（报偏差用）。 */
  item?: string
  /**
   * 填写栏给值留了几行（下划线有几条）。值折出的行比这多时，本页后面写了绝对位置的元素跟着往下移多出的行
   * （模板里这些栏是普通段落，多一行下面的段落就往下推）；写“段前”的元素本来就接在上一个元素的末行后面。
   */
  reserve?: number
}

/** 一张图（校名题字）：上下左右四边，pt（左右是到纸左边、纸右边的距离）。 */
export interface FixedImage {
  id: string
  page: number
  src?: string
  top: number
  bottom: number
  left: number
  right: number
}

/**
 * 定版页上对不上的地方（要人看的事，不让整本失败）：元素的字没在 PDF 里全部找到（排到了纸外、和别的元素叠在一起、
 * 字体缺字），或 PDF 里多出认不回元素的行。page 是这一组 PDF 的页码（1 起）。
 */
export interface FixedProblem {
  page: number
  /** 元素 id；多出的行没有。 */
  id?: string
  /** 元素出自哪条格式项（“封面/title”这类）。 */
  item?: string
  kind: 'missing' | 'extra'
  /** 元素的文字（缺的）或多出的那一行。 */
  text: string
  /** 缺的元素首行的目标基线；多出的行的基线。 */
  y?: number
}

export interface FixedResult {
  pdf: Uint8Array
  pages: PageLines[]
  /** 每个元素在这一组 PDF 上的位置（页码从 1 起）。没对上的元素没有 segments。 */
  entries: FlowEntry[]
  /** 每个元素首行的目标基线和行数。 */
  targets: Map<string, { first: number; lines: number }>
  images: PageImage[]
  residuals: Residual[]
  converged: boolean
  rounds: number
  html: string
  /** 对不上的地方（见 FixedProblem）；全对上时为空。 */
  problems: FixedProblem[]
}

/**
 * 定版页的对照：每页上的元素各自认，一个元素认不上不拖累后面的。PDF 的一行按顺序从当前元素剩下的字里扣；
 * 扣不上时往后找第一个以这一行开头的元素（中间跳过的元素算缺字），都不是就算多出的行。
 * 一行里可以有好几个元素（左右两栏）。文字为空的元素（没给值的栏）不参加。
 */
export function alignFixed(boxes: readonly FixedBox[], got: readonly PageLines[]): { entries: FlowEntry[]; missing: number[]; extra: { page: number; baseline: number; text: string }[] } {
  const entries: FlowEntry[] = boxes.map((b) => ({ id: b.id, part: b.part, segments: [] }))
  const rem = boxes.map((b) => normText(b.text))
  const extra: { page: number; baseline: number; text: string }[] = []
  const assign = (i: number, line: PageLines['lines'][number]) => {
    const segs = entries[i]!.segments
    let seg = segs.at(-1)
    if (!seg || seg.page !== line.page) {
      seg = { page: line.page, baselines: [], x0: line.x0, x1: line.x1 }
      segs.push(seg)
    }
    if (seg.baselines.at(-1) !== line.baseline) seg.baselines.push(line.baseline)
    seg.x0 = Math.min(seg.x0, line.x0)
    seg.x1 = Math.max(seg.x1, line.x1)
  }
  for (const pg of got) {
    const idx = boxes.flatMap((b, i) => (b.page === pg.page - 1 && rem[i] ? [i] : []))
    let k = 0
    for (const line of pg.lines) {
      let t = normText(line.text)
      while (t) {
        let j = k
        while (j < idx.length && !(rem[idx[j]!] && (rem[idx[j]!]!.startsWith(t) || t.startsWith(rem[idx[j]!]!)))) j++
        if (j >= idx.length) {
          extra.push({ page: pg.page, baseline: line.baseline, text: line.text })
          break
        }
        k = j
        const i = idx[k]!
        const r = rem[i]!
        assign(i, line)
        if (r.startsWith(t)) {
          rem[i] = r.slice(t.length)
          t = ''
        } else {
          t = t.slice(r.length)
          rem[i] = ''
        }
        if (!rem[i]) k++
      }
    }
  }
  return { entries, missing: rem.flatMap((r, i) => (r ? [i] : [])), extra }
}

const MAX_ROUNDS = 6
/** 行高：可以是半 px（行距 24.45 这类值，逐行 24.4、24.5 交替，平均正好）。 */
export const lineBox = (pitch: number) => Math.round(pitch * U * 2) / 2
const px = (v: number) => `${Math.round(v * 1000) / 1000}px`

/** 字与字之间、半角空格的定宽空白（不产生文字）。 */
export const spacer = (pt: number) => `<span class="fx-sp" style="width:${px(pt * U)}"></span>`

const LATIN = /[\x21-\x7e\u00a0-\u024f]/
/**
 * 文字 → HTML：中文字之间的半角空格换成半个字宽的定宽空白（Word 里中文字体的半角空格就是半个字宽），全角空格换成一个字宽；
 * 挨着西文字母、数字的半角空格照常排（用西文字体的空格）。sep 给了时字与字之间另加 sep 磅的空。
 */
export function spacedHtml(text: string, size: number, sep = 0): string {
  const out: string[] = []
  const chars = [...text]
  // 一串半角空格两边的字：有一边是西文就照常排
  const latinSide = (i: number) => {
    let a = i
    while (a > 0 && chars[a - 1] === ' ') a--
    let b = i
    while (b < chars.length - 1 && chars[b + 1] === ' ') b++
    return LATIN.test(chars[a - 1] ?? '') || LATIN.test(chars[b + 1] ?? '')
  }
  chars.forEach((c, i) => {
    if (c === ' ' && latinSide(i)) out.push(' ')
    else if (c === ' ') out.push(spacer(size / 2))
    else if (c === '　') out.push(spacer(size))
    else {
      out.push(esc(c))
      if (sep && i < chars.length - 1 && chars[i + 1] !== ' ' && chars[i + 1] !== '　') out.push(spacer(sep))
    }
  })
  return out.join('')
}

function html(boxes: readonly FixedBox[], images: readonly FixedImage[], pages: number, margins: readonly number[], paper: { width: number; height: number }, fonts: FontTable, extraCss: (faces: Faces) => string, customPages?: ReadonlyMap<number, string>): string {
  const faces = new Faces(fonts, 'fx')
  const W = paper.width * U
  const H = paper.height * U
  const rules = [
    `@page{size:${px(W)} ${px(H)};margin:0}`,
    'html,body{margin:0;padding:0}',
    'body{font-variant-ligatures:none;font-kerning:none;text-spacing-trim:space-all;text-autospace:no-autospace;font-synthesis:weight style;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
    `section{position:relative;width:${px(W)};height:${px(H - 2)};overflow:hidden;margin:0;padding:0}`,
    'section+section{break-before:page}',
    '.fx-col{position:absolute;left:0;right:0;top:0;margin:0;padding:0}',
    '.fx{display:block;margin:0;padding:0;white-space:pre-wrap;overflow-wrap:anywhere}',
    '.fx-sp{display:inline-block}',
    'b{font-weight:700}',
    // 图按档案给的框排满（同 Word 模板：图的大小是定死的，长宽比不同时会拉伸）
    'img.fx-img{position:absolute;display:block}',
    '.nlfm-custom-page{position:relative;box-sizing:border-box;width:100%;height:100%;overflow:hidden;font-size:120px;line-height:1.5}',
  ]
  const extra = extraCss(faces)
  if (extra) rules.push(extra)
  boxes.forEach((b, i) => {
    const s = b.style
    rules.push(
      `.fx${i}{margin-left:${px(s.left * U)};margin-right:${px(s.right * U)};margin-top:${px(margins[i]!)};font-family:${faces.stack(s.cjk, s.latin)};font-size:${px(s.size * U)};` +
        `line-height:${px(lineBox(s.pitch))};font-weight:${s.bold ? 700 : 400};text-align:${s.align};text-align-last:${s.align === 'justify' ? 'left' : s.align};text-indent:${px(s.indent * U)}}`,
    )
  })
  const sections: string[] = []
  for (let p = 0; p < pages; p++) {
    const inner = boxes.map((b, i) => (b.page === p ? `<div class="fx fx${i}${b.cls ? ` ${b.cls}` : ''}" data-id="${esc(b.id)}">${b.html}</div>` : '')).join('')
    const imgs = images
      .filter((im) => im.page === p && im.src)
      .map(
        (im) =>
          `<img class="fx-img" src="${pathToFileURL(im.src!).href}" style="left:${px(im.left * U)};top:${px(im.top * U)};width:${px((paper.width - im.left - im.right) * U)};height:${px((im.bottom - im.top) * U)}">`,
      )
      .join('')
    sections.push(`<section>${imgs}<div class="fx-col">${customPages?.get(p) ?? inner}</div></section>`)
  }
  return `<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><style>\n${faces}\n${rules.join('\n')}\n</style></head><body>\n${sections.join('\n')}\n</body></html>\n`
}

/** 按档案的写法算每个元素首行的目标基线（行数用量出来的，没量到时当一行）。 */
function targetsOf(boxes: readonly FixedBox[], lines: ReadonlyMap<string, number>): Map<string, { first: number; lines: number }> {
  const out = new Map<string, { first: number; lines: number }>()
  let prev: FixedBox | undefined
  // 本页上填写栏的值多折出的行（见 FixedBox.reserve），后面写了绝对位置的元素往下移这么多
  let push = 0
  for (const b of boxes) {
    const n = lines.get(b.id) ?? 1
    if (prev && prev.page !== b.page) push = 0
    let first: number
    if ('position' in b.at) first = b.at.position + push
    else {
      if (!prev || prev.page !== b.page) throw new Error(`定版页元素 ${b.id} 写的是“段前”，但它是本页第一个元素`)
      const p = out.get(prev.id)!
      first = 'line' in b.at ? p.first : p.first + (p.lines - 1) * prev.style.pitch + b.at.gap
    }
    out.set(b.id, { first: Math.round(first * 1000) / 1000, lines: n })
    if (b.reserve !== undefined && n > b.reserve) push += (n - b.reserve) * b.style.pitch
    prev = b
  }
  return out
}

/**
 * 排一组定版页并校准。pages 是页数（可以有只放图的页）。
 * 返回的 entries 按 boxes 的顺序，页码是这一组 PDF 的页码（1 起）。
 */
export async function printFixed(
  name: string,
  boxes: readonly FixedBox[],
  images: readonly FixedImage[],
  pages: number,
  paper: { width: number; height: number },
  fonts: FontTable,
  printer: PdfPrinter,
  workDir: string,
  /** 元素自己带的样式（填写栏，见 form.ts），用这一组定版页的字体表。 */
  extraCss: (faces: Faces) => string = () => '',
  customPages?: ReadonlyMap<number, string>,
): Promise<FixedResult> {
  let lines = new Map<string, number>()
  let targets = targetsOf(boxes, lines)
  // 初值：和 css.ts 一样粗估基线在行框里的位置，第一个元素从栏顶量，其余从上一个元素的行框底量
  const base = (b: FixedBox) => estimateBaseline(lineBox(b.style.pitch), b.style.size * U)
  const margins = boxes.map((b, i) => {
    const prev = i > 0 && boxes[i - 1]!.page === b.page ? boxes[i - 1]! : undefined
    if (!prev) return Math.round(targets.get(b.id)!.first * U - base(b))
    const gap = 'gap' in b.at ? b.at.gap : 'line' in b.at ? 0 : b.at.position - targets.get(prev.id)!.first
    return Math.round(gap * U - (lineBox(prev.style.pitch) - base(prev)) - base(b))
  })
  let residuals: Residual[] = []
  let converged = false
  let rounds = 0
  let out: { pdf: Uint8Array; pages: PageLines[]; entries: FlowEntry[]; html: string; problems: FixedProblem[] } | undefined
  while (rounds < MAX_ROUNDS) {
    rounds++
    const doc = html(boxes, images, pages, margins, paper, fonts, extraCss, customPages)
    const file = path.join(workDir, `${name}-${rounds}.html`)
    fs.writeFileSync(file, doc)
    const pdf = await shrinkToPaper(await printer.print(file), paper)
    const got = await extractLines(pdf)
    // 每页一节、定高、超出的部分剪掉，页数不会变；变了是排版器自己的错
    if (got.length !== pages) throw new Error(`${name}：定版页排出 ${got.length} 页，应为 ${pages} 页`)
    // 文字对不上（排到了纸外、和别的元素叠在一起、字体缺字）不报错：照样出 PDF，列成要人看的事（problems）
    const al = alignFixed(boxes, got)
    const placed = (i: number) => {
      const e = al.entries[i]!
      return e.segments.length === 1 && e.segments[0]!.page === boxes[i]!.page + 1 && !al.missing.includes(i)
    }
    const problems: FixedProblem[] = [
      ...boxes.flatMap((b, i): FixedProblem[] =>
        normText(b.text) && !placed(i) ? [{ page: b.page + 1, id: b.id, ...(b.item ? { item: b.item } : {}), kind: 'missing', text: b.text, y: targets.get(b.id)!.first }] : [],
      ),
      ...al.extra.map((x): FixedProblem => ({ page: x.page, kind: 'extra', text: x.text, y: x.baseline })),
    ]
    out = { pdf, pages: got, entries: al.entries, html: doc, problems }
    // 行数：对上的元素用量出的；没全对上的（多半是折出的行压到了下面的栏）用已经认出的行数（若仍有余字未认完则至少加一行），
    // 下一遍按它把后面的元素往下排（见 FixedBox.reserve），叠在一起的就分开了
    const prevTargets = targets
    lines = new Map(
      al.entries.flatMap((e, i) => {
        if (placed(i)) return [[e.id, e.segments[0]!.baselines.length] as const]
        const seen = e.segments[0]?.page === boxes[i]!.page + 1 ? e.segments[0]!.baselines.length : 0
        const prevN = lines.get(e.id) ?? 0
        const extraWrap = boxes[i]!.reserve !== undefined && al.missing.includes(i) && seen >= boxes[i]!.reserve! ? seen + 1 : 0
        const n = Math.max(prevN, seen, extraWrap)
        return n ? [[e.id, n] as const] : []
      }),
    )
    targets = targetsOf(boxes, lines)
    residuals = []
    const errors = al.entries.map((e, i) => {
      if (!placed(i)) return undefined
      const t = targets.get(e.id)!
      const m = e.segments[0]!.baselines[0]!
      const error = Math.round((m - t.first) * 1000) / 1000
      residuals.push({ what: `position ${boxes[i]!.id}`, target: t.first, measured: m, error })
      return error
    })
    // 每个元素要挪多少（整 px）；前一个元素挪多少，后面的跟着挪多少，所以 margin 只修比前一个多出的部分。
    // 目标不在 0.1 磅的格子上时（如 51.45），偏差停在 ±0.05，修正量为 0 即收敛。
    // 量不到的元素（没有字、没对上）：若目标基线因上方填写栏多折行（push）下移了，照目标增量下移以拆开叠字；否则跟着前一个元素挪。
    const moves: number[] = []
    errors.forEach((e, i) => {
      const prev = i > 0 && boxes[i - 1]!.page === boxes[i]!.page ? moves[i - 1]! : 0
      if (e !== undefined) {
        moves.push(-Math.round(e * U))
      } else {
        const id = boxes[i]!.id
        const dt = (targets.get(id)?.first ?? 0) - (prevTargets.get(id)?.first ?? 0)
        moves.push(dt !== 0 ? prev + Math.round(dt * U) : prev)
      }
    })
    if (moves.every((m) => m === 0)) {
      converged = true
      break
    }
    moves.forEach((m, i) => {
      const prev = i > 0 && boxes[i - 1]!.page === boxes[i]!.page ? moves[i - 1]! : 0
      margins[i]! += m - prev
    })
  }
  const images_ = images.some((im) => im.src) ? await extractImages(out!.pdf) : []
  return { ...out!, targets, images: images_, residuals, converged, rounds, problems: out!.problems }
}
