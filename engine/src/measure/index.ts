// 量测：从 PDF 取出每一行的基线、左右边界、字体、字号、是否加粗、文字，以及每页的横线和图片（SPEC 3.7 的前半）。
// 用 pdfjs-dist，纯 JS。坐标：pt，原点在纸张左上角，y 向下，y 指基线。
// 文字来自 getTextContent；加粗、横线、图片来自 operator list（graphics.ts）。

import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { baseFontName } from '../fonts.ts'
import { type ImageBox, type OpsTable, type Rule, type TextPaint, walkOperators } from './graphics.ts'

/** 一段同字体同字号、同基线的文字。 */
export interface Run {
  text: string
  x0: number
  x1: number
  baseline: number
  size: number
  /** 去掉子集前缀的字体名，如 SimSun、TimesNewRomanPSMT。 */
  font: string
  /** PDF 字体类型（Type3 多半是浏览器合成粗体生成的）。 */
  fontType?: string
  /** 比本行主体小、基线偏上 / 偏下的片段（上标、下标）。 */
  script?: 'super' | 'sub'
  /** 只有空白的片段：拼进行的文字里，但不算位置、字号、字体。 */
  space?: boolean
  /** 加粗：字体名带 Bold/Black 之类；或描边加粗（Tr 2 加线宽，Word、LuaTeX 的做法）；或浏览器合成粗体（Type3）。 */
  bold?: boolean
  /** 描边加粗的线宽，pt。 */
  stroke?: number
  /** 斜体：字体名带 Italic/Oblique，或文字矩阵带倾斜（浏览器给中文字体合成的斜体）。 */
  italic?: boolean
}

export interface Line {
  /** 页码，1 起。 */
  page: number
  baseline: number
  x0: number
  x1: number
  /** 本行主体（不含上下标）的最大字号。 */
  size: number
  /** 本行主体里字数最多的字体。 */
  font: string
  /** 按 x 排好的文字（含上下标）。 */
  text: string
  runs: Run[]
  /** 本行主体一半以上的字是粗体。 */
  bold?: boolean
}

export interface PageLines {
  page: number
  width: number
  height: number
  lines: Line[]
  /** 横线（描边线段或扁矩形），从上到下。 */
  rules?: Rule[]
  /** 图片（位图、较大的表单对象、矢量画的图）。 */
  images?: ImageBox[]
  /** 页面的旋转角度（PDF 的 /Rotate，0 不写）。 */
  rotate?: number
  /** 没读进来的文字片段数：不是横排的（旋转、竖排）。 */
  unread?: number
}

type PdfjsModule = typeof import('pdfjs-dist/legacy/build/pdf.mjs')
let pdfjsPromise: Promise<PdfjsModule> | undefined
function pdfjs(): Promise<PdfjsModule> {
  pdfjsPromise ??= import('pdfjs-dist/legacy/build/pdf.mjs')
  return pdfjsPromise
}

/** pdfjs 自带的标准字体和预置 CMap：别人交来的 PDF 常有不嵌入的字体（宋体用 Adobe-GB1 预置编码）。 */
const PDFJS_DIR = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))

/** Skia 子集化部分开源 CJK 字库（Fandol / Noto CJK / 思源）时，会把共用 GID 的汉字映到康熙部首码位（如“用”→U+2F64）；读回时还原。 */
function foldSkiaCjkRadicals(str: string): string {
  let changed = false
  const out = [...str].map((ch) => {
    const cp = ch.codePointAt(0)!
    if (cp >= 0x2e80 && cp <= 0x2fd5) {
      const folded = ch.normalize('NFKC')
      if ([...folded].length === 1 && /^\p{Script=Han}$/u.test(folded)) {
        changed = true
        return folded
      }
    }
    return ch
  })
  return changed ? out.join('') : str
}

/** 同一行的基线容差。浏览器排出来的基线对齐到 0.1pt，别家的 PDF 会有小抖动。 */
const SAME_BASELINE = 0.25

/** 从 PDF 取出每一页的行。 */
export interface ExtractOptions { pages?: readonly number[] }

export async function extractLines(data: Uint8Array, opts: ExtractOptions = {}): Promise<PageLines[]> {
  const lib = await pdfjs()
  // pdfjs 会接管传入的 buffer，复制一份
  // fontExtraProperties：字体对象带上真名（name）；不开只拿得到内部 id
  const task = lib.getDocument({
    data: new Uint8Array(data),
    disableFontFace: true,
    fontExtraProperties: true,
    verbosity: 0,
    standardFontDataUrl: pathToFileURL(path.join(PDFJS_DIR, 'standard_fonts') + path.sep).href,
    cMapUrl: pathToFileURL(path.join(PDFJS_DIR, 'cmaps') + path.sep).href,
    cMapPacked: true,
  })
  const pdf = await task.promise
  try {
    // 浏览器（Skia）出的 PDF 里，合成粗体是 Type3 字体；引擎自己排的 PDF 也是浏览器出的
    const meta = await pdf.getMetadata().catch(() => undefined)
    const info = (meta?.info ?? {}) as { Producer?: unknown; Creator?: unknown }
    const synthBold = /skia|chrom|nlfm-engine/i.test(`${String(info.Producer ?? '')} ${String(info.Creator ?? '')}`)
    const pages: PageLines[] = []
    const wanted = opts.pages ? new Set(opts.pages) : undefined
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      if (wanted && !wanted.has(n)) {
        page.cleanup()
        continue
      }
      const rotate = ((page.rotate % 360) + 360) % 360
      const viewport = page.getViewport({ scale: 1, rotation: rotate })
      const width = viewport.width
      const height = viewport.height
      const tc = await page.getTextContent({ disableNormalization: true })
      // 字体的真名要等字体对象解出来才有，先跑一遍 operator list；顺便从里面取加粗、横线、图片
      const ops = await page.getOperatorList()
      const gfx = walkOperators(ops, lib.OPS as unknown as OpsTable, page.view as number[], (id) =>
        page.commonObjs.has(id) ? (page.commonObjs.get(id) as { fontMatrix?: number[]; isType3Font?: boolean }) : undefined,
      )
      const strokeOf = strokeIndex(gfx.paints)
      const fontInfo = new Map<string, { name: string; type?: string }>()
      const fontOf = (id: string) => {
        let f = fontInfo.get(id)
        if (!f) {
          const obj = page.commonObjs.has(id) ? (page.commonObjs.get(id) as { name?: string; type?: string } | null) : null
          f = { name: baseFontName(obj?.name ?? id), ...(obj?.type ? { type: obj.type } : {}) }
          fontInfo.set(id, f)
        }
        return f
      }
      const runs: Run[] = []
      let unread = 0
      for (const it of tc.items) {
        if (!('str' in it) || !it.str) continue
        const [a, b, c, d, e, f] = it.transform as number[]
        const matrix = viewport.transform
        const point = (x: number, y: number): [number, number] => [matrix[0]! * x + matrix[2]! * y + matrix[4]!, matrix[1]! * x + matrix[3]! * y + matrix[5]!]
        // 用文字矩阵的基线方向算终点，再经过页面旋转的 viewport 变换。
        // 这样整页旋转 90/270 度时，原来沿 y 轴的文字会恢复成阅读方向；单独旋转的字仍会被丢弃。
        const dir = Math.hypot(a!, b!) || 1
        const start = point(e!, f!)
        const end = point(e! + (it.width * a!) / dir, f! + (it.width * b!) / dir)
        const dx = end[0] - start[0]
        const dy = end[1] - start[1]
        if (Math.abs(dy) > 1e-3 * Math.max(1, Math.abs(dx))) {
          if (it.str.trim()) unread++
          continue
        }
        const size = Math.abs(a! * d! - b! * c!) / dir
        const slanted = Math.abs(c!) > 1e-3 * Math.max(1, size) && Math.abs(b!) <= 1e-3 * Math.max(1, Math.abs(a!))
        const fi = fontOf(it.fontName)
        const x0 = Math.min(start[0], end[0])
        const x1 = Math.max(start[0], end[0])
        const baseline = (start[1] + end[1]) / 2
        const runText = synthBold ? foldSkiaCjkRadicals(it.str) : it.str
        const space = !runText.trim()
        const stroke = space ? 0 : strokeOf(Math.min(x0, x1), Math.max(x0, x1), baseline, size)
        const bold = !space && (BOLD_NAME.test(fi.name) || stroke > 0 || (fi.type === 'Type3' && synthBold))
        const italic = !space && (slanted || ITALIC_NAME.test(fi.name))
        runs.push({
          text: runText,
          x0,
          x1,
          baseline,
          size,
          font: fi.name,
          ...(fi.type ? { fontType: fi.type } : {}),
          ...(space ? { space: true } : {}),
          ...(bold ? { bold: true } : {}),
          ...(stroke > 0 ? { stroke } : {}),
          ...(italic ? { italic: true } : {}),
        })
      }
      const rules = [...gfx.rules].sort((p, q) => p.top - q.top || p.x0 - q.x0)
      pages.push({
        page: n,
        width,
        height,
        lines: groupLines(n, runs),
        rules,
        images: gfx.images,
        ...(rotate ? { rotate } : {}),
        ...(unread ? { unread } : {}),
      })
      page.cleanup()
    }
    return pages
  } finally {
    await task.destroy()
  }
}

/** 字体名里看得出的粗体、斜体。 */
const BOLD_NAME = /bold|black|heavy|semibold|demi|extrabold|ultrabold/i
const ITALIC_NAME = /italic|oblique/i

/**
 * 描边加粗的索引：给一段字（x 范围、基线、字号），返回覆盖它的绘制里描边加粗的线宽（按重叠长度过半才算），否则 0。
 * 线宽太细（不到字号的 1%）不算加粗。
 */
function strokeIndex(paints: readonly TextPaint[]): (x0: number, x1: number, baseline: number, size: number) => number {
  const buckets = new Map<number, TextPaint[]>()
  for (const p of paints) {
    const k = Math.round(p.baseline)
    for (const b of [k - 1, k, k + 1]) (buckets.get(b) ?? buckets.set(b, []).get(b)!).push(p)
  }
  return (x0, x1, baseline, size) => {
    let all = 0
    let stroked = 0
    let width = 0
    for (const p of buckets.get(Math.round(baseline)) ?? []) {
      if (Math.abs(p.baseline - baseline) > 0.3) continue
      const ov = Math.min(x1, p.x1) - Math.max(x0, p.x0)
      if (ov <= 0) continue
      all += ov
      const strokes = p.mode === 1 || p.mode === 2 || p.mode === 5 || p.mode === 6
      if (strokes && p.stroke >= 0.01 * size) {
        stroked += ov
        width = Math.max(width, p.stroke)
      }
    }
    return all > 0 && stroked * 2 > all ? width : 0
  }
}

/**
 * 和本行同样大的上标、下标（P15）：档案把引用标注的字号写成和正文一样（“小四号上标”），浏览器照这个字号把 [1] 抬高排，
 * 它和本行字号一样，按“字号明显小”认不出来，自成一行，而且基线在上面、排在本行前面，校准页、整本的文字核对从这里起全部错位
 * （一所学校校准页“多出 711 行，缺 570 段”）。认法：基线偏离不到半个字号（真正的上下两行至少差将近一个字号）、
 * 字号不比本行大、字不多（≤ 12 个）、和本行的字左右不重叠、紧挨着本行某一段字（间隙不到半个字号；页眉左右两段这种隔得远的不算）。
 */
function sameSizeScript(c: readonly Run[], n: readonly Run[], s: number, ns: number, dy: number): boolean {
  // 上下标不比本行的字大（比本行大的那一簇才是本行，别把正文并进旁边的小字下标里）
  if (s > 1.05 * ns) return false
  if (Math.abs(dy) > 0.45 * ns || Math.abs(dy) <= SAME_BASELINE) return false
  const ink = c.filter((r) => !r.space)
  const main = n.filter((r) => !r.space)
  if (!ink.length || !main.length) return false
  if (ink.reduce((k, r) => k + r.text.trim().length, 0) > 12) return false
  const overlaps = ink.some((r) => main.some((m) => Math.min(r.x1, m.x1) - Math.max(r.x0, m.x0) > 0.5))
  if (overlaps) return false
  const x0 = Math.min(...ink.map((r) => r.x0))
  const x1 = Math.max(...ink.map((r) => r.x1))
  return main.some((m) => Math.max(m.x0 - x1, x0 - m.x1) <= 0.5 * ns)
}

/** 把片段按基线归成行；字号明显小、基线落在邻近一行字身里的片段并进那一行（上下标）；和本行一样大的上下标见 sameSizeScript。 */
export function groupLines(page: number, input: Run[]): Line[] {
  const runs = input.map((r) => (r.text.trim() || r.space ? r : { ...r, space: true }))
  const sorted = [...runs].sort((p, q) => p.baseline - q.baseline || p.x0 - q.x0)
  const clusters: { baseline: number; runs: Run[] }[] = []
  for (const r of sorted) {
    const last = clusters.at(-1)
    if (last && Math.abs(r.baseline - last.baseline) <= SAME_BASELINE) last.runs.push(r)
    else clusters.push({ baseline: r.baseline, runs: [r] })
  }
  const maxSize = (c: { runs: Run[] }) => Math.max(...c.runs.filter((r) => !r.space).map((r) => r.size))
  // 小字号的一簇，找最近的、字号大得多、且它落在那行字身范围里的一簇并进去
  const merged = new Set<number>()
  for (let i = 0; i < clusters.length; i++) {
    const c = clusters[i]!
    const s = maxSize(c)
    let best = -1
    let bestDist = Infinity
    for (const j of [i - 1, i + 1]) {
      const n = clusters[j]
      if (!n || merged.has(j)) continue
      const ns = maxSize(n)
      const dy = c.baseline - n.baseline // 负数：在上面（上标）
      const small = s < 0.85 * ns && dy > -0.75 * ns && dy < 0.4 * ns
      if ((small || sameSizeScript(c.runs, n.runs, s, ns, dy)) && Math.abs(dy) < bestDist) {
        best = j
        bestDist = Math.abs(dy)
      }
    }
    if (best >= 0) {
      const n = clusters[best]!
      for (const r of c.runs) n.runs.push({ ...r, script: r.baseline < n.baseline ? 'super' : 'sub' })
      merged.add(i)
    }
  }
  const lines: Line[] = []
  clusters.forEach((c, i) => {
    if (merged.has(i)) return
    const rs = c.runs.sort((p, q) => p.x0 - q.x0)
    const ink = rs.filter((r) => !r.space)
    if (!ink.length) return // 只有空白
    const main = ink.filter((r) => !r.script)
    const count = new Map<string, number>()
    for (const r of main) count.set(r.font, (count.get(r.font) ?? 0) + r.text.length)
    const font = [...count.entries()].sort((p, q) => q[1] - p[1])[0]?.[0] ?? ''
    const chars = main.reduce((n, r) => n + r.text.trim().length, 0)
    const boldChars = main.reduce((n, r) => n + (r.bold ? r.text.trim().length : 0), 0)
    lines.push({
      page,
      baseline: c.baseline,
      x0: Math.min(...ink.map((r) => r.x0)),
      x1: Math.max(...ink.map((r) => r.x1)),
      size: Math.max(...main.map((r) => r.size)),
      font,
      text: rs.map((r) => r.text).join(''),
      runs: rs,
      ...(chars > 0 && boldChars * 2 > chars ? { bold: true } : {}),
    })
  })
  return lines.sort((p, q) => p.baseline - q.baseline || p.x0 - q.x0)
}

/** 全部页的文字按阅读顺序拼起来（每行一行）。 */
export function pagesText(pages: readonly PageLines[]): string {
  return pages.flatMap((p) => p.lines.map((l) => l.text)).join('\n')
}

export { layoutStats, type LayoutStats, type FlowEntry } from './stats.ts'
export type { Rule, ImageBox, TextPaint } from './graphics.ts'
