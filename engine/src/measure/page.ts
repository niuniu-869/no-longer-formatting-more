// 量一页（P14，给拆格式的子 agent 用的量具 `nlfm measure-page`）：这一页每一行从页顶起算的基线、离页底多远、
// 左右端、字号、字体、加粗、对齐，带行号（从上往下 1 起）。取行用 extractLines（和 measure、check 同一套量法）。
//
// 对齐是相对这一页的版心判断的，规则（第一遍的判断，拿不准的看 x0、x1 自己定）：
//   版心：左端取至少两行共有的最左那一档、右端取至少两行共有的最右那一档（1pt 以内算一档），宽度要过半页
//         （column.from = lines）；凑不出就用全页最左、最右的端点（column.from = extent：行太少，对齐只能参考）。
//         调用方知道版心（比如自己排的页）时可以直接给（from = given）。
//   一行：左右两端都贴版心（各差 ≤ 1.5pt）→ justify；
//         两边各空出至少一个字、行中点离版心中线 ≤ 3pt → center（差不多满行的看不出是不是居中，不算）；
//         贴右边：左端离版心左边不超过 4 个字（首行缩进、悬挂缩进的满行）→ justify，否则 → right；
//         其余 → left（包括段落末行、首行缩进的短行、不两端对齐的长行）。

import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { matchesFont } from '../fonts.ts'
import { extractLines, type Line, type PageLines } from './index.ts'

export type LineAlign = 'left' | 'center' | 'right' | 'justify'

export interface MeasuredLine {
  /** 这一页上的行号，从上往下 1 起。 */
  n: number
  /** 基线离纸张上沿，pt。 */
  baseline: number
  /** 基线离纸张下沿，pt。 */
  fromBottom: number
  x0: number
  x1: number
  /** 本行主体的字号，pt。 */
  size: number
  /** PDF 里的字体名（去掉子集前缀），本行主体里字数最多的那个。 */
  font: string
  /** 认得出的字体：宋体、黑体、楷体、仿宋、Times New Roman、Arial、Courier New。 */
  family?: string
  /** 中文字（汉字和全角标点）用的字体：字数最多的那个。行里没有中文时不写。 */
  cjk?: { font: string; family?: string }
  /** 西文字母和数字用的字体：字数最多的那个。行里没有西文时不写。 */
  latin?: { font: string; family?: string }
  bold: boolean
  align: LineAlign
  /** 文字的前 40 个字。 */
  text: string
}

export interface MeasuredPage {
  page: number
  width: number
  height: number
  lines: MeasuredLine[]
  /** 判断对齐用的版心左右边界（离纸张左沿），pt；from 是怎么定的（见文件开头）。 */
  column: { left: number; right: number; from: 'lines' | 'extent' | 'given' }
}

const r2 = (x: number) => Math.round(x * 100) / 100
/** 贴版心边的容差，pt。 */
const EDGE_TOL = 1.5
/** 居中：行中点离版心中线的容差，pt。 */
const CENTER_TOL = 3
/** 贴右边的行，左端离版心左边不超过几个字算满行（缩进的满行）。 */
const INDENT_CHARS = 4

// 仿宋要排在宋体前面（FangSong 里有 Song），楷体、黑体同理先认
const FAMILIES = ['仿宋', '楷体', '黑体', '宋体', 'Times New Roman', 'Arial', 'Courier New'] as const

/** PDF 字体名 → 认得出的字体名；认不出返回 undefined。 */
export function fontFamily(pdfFont: string): string | undefined {
  return FAMILIES.find((f) => matchesFont(pdfFont, f))
}

/** 一组端点里至少 2 个共有的档（1pt 以内算一档）；side 为 left 取最左那一档，right 取最右那一档。返回这一档的中位数。 */
function sharedEdge(values: readonly number[], side: 'left' | 'right'): number | undefined {
  const xs = [...values].sort((a, b) => (side === 'left' ? a - b : b - a))
  for (let i = 0; i < xs.length; i++) {
    const band = xs.filter((x) => Math.abs(x - xs[i]!) <= 1)
    if (band.length >= 2) {
      band.sort((a, b) => a - b)
      return band[Math.floor(band.length / 2)]!
    }
  }
  return undefined
}

/** 这一页的版心（判断对齐用），规则见文件开头。 */
export function pageColumn(lines: readonly Line[], width: number): { left: number; right: number; from: 'lines' | 'extent' } {
  if (!lines.length) return { left: 0, right: 0, from: 'extent' }
  const left = sharedEdge(lines.map((l) => l.x0), 'left')
  const right = sharedEdge(lines.map((l) => l.x1), 'right')
  if (left !== undefined && right !== undefined && right - left >= width / 2) return { left, right, from: 'lines' }
  return { left: Math.min(...lines.map((l) => l.x0)), right: Math.max(...lines.map((l) => l.x1)), from: 'extent' }
}

const CJK = /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/gu
const LATIN = /[A-Za-z0-9]/g

/** 一行里某类字用得最多的字体（不算上下标和空白）。 */
function fontOf(l: Line, re: RegExp): { font: string; family?: string } | undefined {
  const n = new Map<string, number>()
  for (const r of l.runs) {
    if (r.space || r.script) continue
    const k = r.text.match(re)?.length ?? 0
    if (k) n.set(r.font, (n.get(r.font) ?? 0) + k)
  }
  const font = [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  if (!font) return undefined
  const family = fontFamily(font)
  return { font, ...(family ? { family } : {}) }
}

/** 一行相对版心的对齐，规则见文件开头。 */
export function lineAlign(l: { x0: number; x1: number; size: number }, column: { left: number; right: number }): LineAlign {
  const atLeft = Math.abs(l.x0 - column.left) <= EDGE_TOL
  const atRight = Math.abs(l.x1 - column.right) <= EDGE_TOL
  if (atLeft && atRight) return 'justify'
  if (l.x0 - column.left >= l.size && column.right - l.x1 >= l.size && Math.abs((l.x0 + l.x1) / 2 - (column.left + column.right) / 2) <= CENTER_TOL) return 'center'
  if (atRight) return l.x0 - column.left <= INDENT_CHARS * l.size ? 'justify' : 'right'
  return 'left'
}

/**
 * 量 pages 里的第 page 页（1 起）。没有这一页时报错，说明共几页（pages 要是整份 PDF 的页）。
 * opts.column：已知的版心（离纸张左沿的左右边界），给了就按它判断对齐。
 */
export function measurePage(pages: readonly PageLines[], page: number, opts: { column?: { left: number; right: number } } = {}): MeasuredPage {
  const p = pages.find((x) => x.page === page)
  if (!p) throw new Error(`没有第 ${page} 页：这份 PDF 共 ${pages.length} 页`)
  const lines = [...p.lines].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0)
  const column = opts.column ? { ...opts.column, from: 'given' as const } : pageColumn(lines, p.width)
  return {
    page: p.page,
    width: r2(p.width),
    height: r2(p.height),
    column: { left: r2(column.left), right: r2(column.right), from: column.from },
    lines: lines.map((l, i) => {
      const family = fontFamily(l.font)
      const cjk = fontOf(l, CJK)
      const latin = fontOf(l, LATIN)
      return {
        n: i + 1,
        baseline: r2(l.baseline),
        fromBottom: r2(p.height - l.baseline),
        x0: r2(l.x0),
        x1: r2(l.x1),
        size: r2(l.size),
        font: l.font,
        ...(family ? { family } : {}),
        ...(cjk ? { cjk } : {}),
        ...(latin ? { latin } : {}),
        bold: !!l.bold,
        align: lineAlign(l, column),
        text: [...l.text].slice(0, 40).join(''),
      }
    }),
  }
}

/** PDF 的页数。 */
export async function pdfPageCount(data: Uint8Array): Promise<number> {
  const lib = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const dir = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  const task = lib.getDocument({ data: new Uint8Array(data), verbosity: 0, standardFontDataUrl: pathToFileURL(path.join(dir, 'standard_fonts') + path.sep).href })
  const pdf = await task.promise
  try {
    return pdf.numPages
  } finally {
    await task.destroy()
  }
}

/** 从 PDF 量第 page 页：先查页数（超出范围报错并说明共几页），再只取这一页。 */
export async function measurePdfPage(data: Uint8Array, page: number): Promise<MeasuredPage> {
  const total = await pdfPageCount(data)
  if (!Number.isInteger(page) || page < 1 || page > total) throw new Error(`没有第 ${page} 页：这份 PDF 共 ${total} 页`)
  return measurePage(await extractLines(data, { pages: [page] }), page)
}

export const ALIGN_SAY: Record<LineAlign, string> = { left: '左对齐', center: '居中', right: '右对齐', justify: '两端对齐' }

const named = (f: { font: string; family?: string }) => `${f.font}${f.family ? `（${f.family}）` : ''}`
/** 字体一栏：中西文字体不同时分开写。 */
export function fontSay(l: Pick<MeasuredLine, 'font' | 'family' | 'cjk' | 'latin'>): string {
  if (l.cjk && l.latin && l.cjk.font !== l.latin.font) return `中 ${named(l.cjk)} / 西 ${named(l.latin)}`
  return named(l)
}

/** 给人看的一页：表头一行，之后每行一条。 */
export function measuredPageText(m: MeasuredPage): string {
  return [
    `第 ${m.page} 页（${m.width}×${m.height}pt），${m.lines.length} 行；判断对齐用的版心：左 ${m.column.left}、右 ${m.column.right}${m.column.from === 'extent' ? '（这一页凑不出两行共有的左右端，按最左最右的行估的，对齐只能参考）' : ''}`,
    '行号\t基线(距页顶)\t距页底\tx0–x1\t字号\t字体\t加粗\t对齐\t文字',
    ...m.lines.map((l) => `${l.n}\t${l.baseline}\t${l.fromBottom}\t${l.x0}–${l.x1}\t${l.size}pt\t${fontSay(l)}\t${l.bold ? '加粗' : '不加粗'}\t${ALIGN_SAY[l.align]}\t${l.text}`),
  ].join('\n')
}
