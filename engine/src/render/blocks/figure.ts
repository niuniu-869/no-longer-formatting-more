// 图：图片、资料来源（图注）、图名（图题），各是一个流项，前后间距按档案校准。
//
// - 图片按原比例放进版心：比版心宽就按版心宽缩小；太高（一页放不下图和图名）也缩小。水平居中。
// - 三者的先后按档案：图题/位置“图上方”就把图名放在图前；图注/位置写“图名之上”就把资料来源放在图名前面。
// - 图和图名不拆到两页：图、资料来源都不在后面分页（break-after: avoid），整组排不下就一起移到下一页。
// - 图片没有基线。它在对照表里的首行、末行“基线”是图的上沿和下沿；这些位置从 PDF 里的图片量出来（extractImages）。
// - image.src 为空时不排图片，只排图名和资料来源（校准页给图名、资料来源单独造样本用）。

import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { type Figure, type Inline, inlineText } from '../../model.ts'
import type { PartName } from '../../profile.ts'
import { CSS_PX_PER_PT as U } from '../../units.ts'
import { type BlockRenderer, esc, type FlowItem, partClass, UnsupportedError } from '../flow.ts'
import type { LayoutSpec } from '../layout.ts'

const CAPTION_SPLIT_RE = /^((?:图|表|Figure|Table|Fig\.?|Tab\.?)\s*[A-Z]?\s*\d+(?:[-.．]\d+)*)(?:[\s\u3000]+|(?=[A-Za-z\u4e00-\u9fff]))(\S[\s\S]*)$/i

/** 当档案显式指定图题/表题的“分隔符”宽度时，将题注编号与题名用 <span class="sep"></span> 拉开精确间距（不改动文字内容）。 */
export function captionInner(content: readonly Inline[], inline: (xs: readonly Inline[]) => string, useSep: boolean): string {
  if (!useSep || !content.length) return inline(content)
  const first = content[0]!
  if (first.t !== 'text') return inline(content)
  const trimmed = first.text.trimStart()
  const m = CAPTION_SPLIT_RE.exec(trimmed)
  if (!m) return inline(content)
  const restHead: Inline = { ...first, text: m[2]! }
  return `${esc(m[1]!)}<span class="sep"></span>${inline([restHead, ...content.slice(1)])}`
}

export const figure: BlockRenderer<Figure> = {
  kind: 'figure',
  parts: (b) => {
    const out: PartName[] = []
    if (b.image.src) out.push('图')
    if (b.notes.length) out.push('图注')
    if (b.caption) out.push('图题')
    return out
  },
  flow(b, ctx) {
    const s = ctx.spec
    const img: FlowItem[] = []
    if (b.image.src) {
      const { width, height } = fitImage(b, s)
      // 取整到 0.1pt，宽度只舍不入：比版心宽哪怕一点，浏览器就会把整页缩小
      const style = `width:${Math.floor(width * U + 1e-6)}px;height:${Math.round(height * U)}px`
      img.push({ id: b.id, part: '图', tag: 'div', inner: `<img src="${esc(imageUrl(b.image.src))}" style="${style}" alt="">`, texts: [], box: true })
    }
    const notes = b.notes.map((n): FlowItem => ({ id: n.id, part: '图注', tag: 'p', inner: ctx.inline(n.content), texts: [{ id: n.id, text: inlineText(n.content) }] }))
    const useSep = Boolean(s.styles.get('图题')?.explicitLabelGap)
    const cap: FlowItem[] = b.caption ? [{ id: b.caption.id, part: '图题', tag: 'p', inner: captionInner(b.caption.content, ctx.inline, useSep), texts: [{ id: b.caption.id, text: inlineText(b.caption.content) }] }] : []
    const byPart: Record<string, FlowItem[]> = { 图: img, 图注: notes, 图题: cap }
    return figureParts(s).flatMap((p) => byPart[p]!)
  },
}

/** 一组图里各部位的先后（按档案的图题/位置、图注/位置）。 */
export function figureParts(spec: LayoutSpec): PartName[] {
  const o = spec.figure ?? { captionAbove: false, notesBeforeCaption: false }
  if (o.captionAbove) return ['图题', '图', '图注']
  return o.notesBeforeCaption ? ['图', '图注', '图题'] : ['图', '图题', '图注']
}

export function imageUrl(src: string): string {
  return /^(data|file|https?):/.test(src) ? src : pathToFileURL(path.resolve(src)).href
}

/** 图片在版面上的宽高，pt：原比例；不超过版心宽；高度留出一页里图名和资料来源的位置。 */
export function fitImage(b: Figure, spec: LayoutSpec): { width: number; height: number } {
  let { width, height } = b.image
  if (!(width && height)) {
    const px = intrinsicSize(b.image.src)
    if (!px) throw new UnsupportedError(`图 ${b.id}：没有给宽高，也读不出图片文件的尺寸（${b.image.src}）`)
    width = (px.width * 72) / px.dpi
    height = (px.height * 72) / px.dpi
  }
  const body = spec.styles.get('正文')!
  const maxW = spec.paper.width - spec.left - spec.right
  // 一页的版心高减去三行正文（资料来源、图名和它们之间的距离大致要这么多）
  const maxH = (spec.linesPerPage - 3) * body.pitch
  const k = Math.min(1, maxW / width, maxH / height)
  return { width: width * k, height: height * k }
}

/** 浏览器能直接画的图片（按扩展名或 data: 的类型）。WMF、EMF、TIFF 这些画不出来。 */
export function browserImage(src: string): boolean {
  const m = /^data:([^;,]*)/.exec(src)
  if (m) return /^image\/(png|jpe?g|gif|bmp|webp|svg\+xml)$/i.test(m[1]!)
  return /\.(png|jpe?g|gif|bmp|webp|svg)$/i.test(src.split(/[?#]/)[0]!)
}

/** 行内图片（表格单元格里的）的显示尺寸，pt：原稿的显示尺寸，没有就按图片文件的像素和分辨率；都没有返回 undefined。 */
export function inlineImageSize(x: { src: string; width?: number; height?: number }): { width: number; height: number } | undefined {
  if (x.width && x.height) return { width: x.width, height: x.height }
  const px = intrinsicSize(x.src)
  if (!px) return undefined
  const width = (px.width * 72) / px.dpi
  const height = (px.height * 72) / px.dpi
  if (x.width) return { width: x.width, height: (height * x.width) / width }
  return { width, height }
}

/** 读 PNG、JPEG 文件头里的像素尺寸和分辨率（没写分辨率按 96 dpi）。读不出返回 undefined。 */
export function intrinsicSize(src: string): { width: number; height: number; dpi: number } | undefined {
  let buf: Buffer
  try {
    const m = /^data:[^;,]*;base64,(.*)$/s.exec(src)
    buf = m ? Buffer.from(m[1]!, 'base64') : fs.readFileSync(src.startsWith('file:') ? new URL(src) : src)
  } catch {
    return undefined
  }
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    let dpi = 96
    // pHYs：每米多少像素，单位 1 是米
    const at = buf.indexOf('pHYs')
    if (at > 0 && buf[at + 12] === 1) dpi = Math.round(buf.readUInt32BE(at + 4) * 0.0254) || 96
    return { width, height, dpi }
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let dpi = 96
    let i = 2
    while (i + 9 < buf.length && buf[i] === 0xff) {
      const marker = buf[i + 1]!
      const len = buf.readUInt16BE(i + 2)
      if (marker === 0xe0 && buf.toString('latin1', i + 4, i + 9) === 'JFIF\0' && buf[i + 11] === 1) dpi = buf.readUInt16BE(i + 12) || 96
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), dpi }
      i += 2 + len
    }
  }
  return undefined
}

export function figureCss(spec: LayoutSpec): string {
  const out: string[] = []
  if (spec.styles.has('图')) {
    const fig = `.${partClass('图')}`
    out.push(`${fig}{text-align:center;line-height:0}`, `${fig} img{display:block;margin:0 auto}`)
  }
  // 图、图名、资料来源成组，组内不分页：每一项只和排在它后面的组员连在一起（资料来源可以连着几条），组的最后一项之后可以分页
  const order = figureParts(spec).filter((p) => spec.styles.has(p))
  order.forEach((p, i) => {
    const next = [...order.slice(i + 1), ...(p === '图注' ? ['图注' as PartName] : [])].map((x) => `+ .${partClass(x)}`)
    const me = `.${partClass(p)}`
    out.push(next.length ? `${me}:not(:has(${next.join(',')})){break-after:auto}` : `${me}{break-after:auto}`)
  })
  return out.join('\n')
}

// ---------------------------------------------------------------- 从 PDF 里认图片

/** PDF 里的一张图片：页码（1 起）、上下沿（距纸张上沿）、左右边界，pt。 */
export interface PageImage {
  page: number
  top: number
  bottom: number
  x0: number
  x1: number
}

type Pdfjs = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let pdfjsPromise: Promise<Pdfjs> | undefined
const PDFJS_DIR = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))

/** 按绘制顺序取出每页的图片位置（跟踪变换矩阵，图片是单位正方形经当前矩阵映射后的外框）。 */
export async function extractImages(data: Uint8Array): Promise<PageImage[]> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs')
  const lib = await pdfjsPromise
  const { OPS } = lib
  const task = lib.getDocument({ data: new Uint8Array(data), disableFontFace: true, verbosity: 0, standardFontDataUrl: pathToFileURL(path.join(PDFJS_DIR, 'standard_fonts') + path.sep).href })
  const pdf = await task.promise
  const out: PageImage[] = []
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      const [vx0, , , vy1] = page.view as [number, number, number, number]
      const ops = await page.getOperatorList()
      type M = [number, number, number, number, number, number]
      let ctm: M = [1, 0, 0, 1, 0, 0]
      const stack: M[] = []
      const mul = (m: M, t: M): M => [
        t[0] * m[0] + t[1] * m[2],
        t[0] * m[1] + t[1] * m[3],
        t[2] * m[0] + t[3] * m[2],
        t[2] * m[1] + t[3] * m[3],
        t[4] * m[0] + t[5] * m[2] + m[4],
        t[4] * m[1] + t[5] * m[3] + m[5],
      ]
      const found: PageImage[] = []
      for (let i = 0; i < ops.fnArray.length; i++) {
        const fn = ops.fnArray[i]
        const args = ops.argsArray[i] as unknown[]
        if (fn === OPS.save) stack.push(ctm)
        else if (fn === OPS.restore) ctm = stack.pop() ?? ctm
        else if (fn === OPS.transform) ctm = mul(ctm, args as unknown as M)
        else if (fn === OPS.paintFormXObjectBegin) {
          stack.push(ctm)
          const m = args[0] as M | null
          if (m) ctm = mul(ctm, m)
        } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm
        else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject) {
          const xs = [ctm[4], ctm[0] + ctm[4], ctm[2] + ctm[4], ctm[0] + ctm[2] + ctm[4]]
          const ys = [ctm[5], ctm[1] + ctm[5], ctm[3] + ctm[5], ctm[1] + ctm[3] + ctm[5]]
          const r = (v: number) => Math.round(v * 1000) / 1000
          found.push({ page: n, top: r(vy1 - Math.max(...ys)), bottom: r(vy1 - Math.min(...ys)), x0: r(Math.min(...xs) - vx0), x1: r(Math.max(...xs) - vx0) })
        }
      }
      out.push(...found.sort((a, b) => a.top - b.top || a.x0 - b.x0))
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }
  return out
}
