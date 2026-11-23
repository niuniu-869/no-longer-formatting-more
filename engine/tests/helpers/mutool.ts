// 独立量具：mutool draw -F stext。和引擎的量测模块（pdfjs）完全无关的另一套读法，按 spikes/measure 的做法
// 逐字取基线（字的 y），按基线归行，按字号和粗细认块，再算版式数值。只在测试里用。

import { execFileSync } from 'node:child_process'

export interface MuChar {
  c: string
  x0: number
  x1: number
  y: number
  size: number
  font: string
}

export interface MuRow {
  y: number
  chars: MuChar[]
  size: number
  bold: boolean
  text: string
}

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENT[e] ?? `&${e};`),
  )
const attr = (s: string, k: string) => new RegExp(`\\b${k}="([^"]*)"`).exec(s)?.[1]

/** 每页的字。 */
export function mutoolChars(pdfPath: string): MuChar[][] {
  const xml = execFileSync('mutool', ['draw', '-q', '-F', 'stext', '-o', '-', pdfPath], { maxBuffer: 1 << 28, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const pages: MuChar[][] = []
  let font = ''
  let size = 0
  for (const m of xml.matchAll(/<(page|font|char)\b([^>]*)>/g)) {
    const [, tag, a] = m as unknown as [string, string, string]
    if (tag === 'page') pages.push([])
    else if (tag === 'font') {
      font = attr(a, 'name') ?? ''
      size = Number(attr(a, 'size'))
    } else {
      const q = (attr(a, 'quad') ?? '').split(' ').map(Number)
      pages.at(-1)!.push({ c: decode(attr(a, 'c') ?? ''), x0: q[0]!, x1: q[2]!, y: Number(attr(a, 'y')), size, font })
    }
  }
  return pages
}

/** 按基线（字的 y，取到 0.1）归行；字号小于 minSize 的字（上标）不进行。 */
export function mutoolRows(pages: MuChar[][], minSize: number): MuRow[][] {
  return pages.map((chars) => {
    const rows = new Map<number, MuChar[]>()
    for (const ch of chars) {
      if (!ch.c.trim() || ch.size < minSize) continue
      const y = Math.round(ch.y * 10) / 10
      rows.set(y, [...(rows.get(y) ?? []), ch])
    }
    return [...rows.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([y, cs]) => {
        cs.sort((a, b) => a.x0 - b.x0)
        return { y: cs[0]!.y, chars: cs, size: Math.max(...cs.map((c) => c.size)), bold: cs.filter((c) => /Bold|Hei|T3|Black/i.test(c.font)).length * 2 > cs.length, text: cs.map((c) => c.c).join('') }
      })
  })
}

/** 全部字（去空白）按码位排序后拼起来：和顺序无关的文字核对（上标排在哪一行不影响）。 */
export function mutoolCharBag(pages: MuChar[][]): string {
  return [...pages.flat().map((c) => c.c).join('').replace(/\s+/g, '')].sort().join('')
}

export interface MuMetrics {
  /** 相邻两行（同页）的基线距离，键 "前>后"，用块的种类名。 */
  gaps: Record<string, number[]>
  /** 每页第一行的基线，按种类。 */
  position: Record<string, number[]>
  /** 满页正文（整页都是正文、下一页第一行也是正文）的末行基线和行数。 */
  last: number[]
  lines: number[]
  /** 正文行最左、最右边界到纸边。 */
  left: number
  right: number
}

/** 按种类算数。kindOf 由调用方按档案的字号给（章、节、目、文）。 */
export function mutoolMetrics(rows: MuRow[][], kindOf: (r: MuRow) => string, paperWidth: number): MuMetrics {
  const m: MuMetrics = { gaps: {}, position: {}, last: [], lines: [], left: Infinity, right: Infinity }
  const kinds = rows.map((page) => page.map(kindOf))
  rows.forEach((page, p) => {
    const k = kinds[p]!
    if (page.length) (m.position[k[0]!] ??= []).push(page[0]!.y)
    for (let i = 1; i < page.length; i++) (m.gaps[`${k[i - 1]}>${k[i]}`] ??= []).push(page[i]!.y - page[i - 1]!.y)
    page.forEach((r, i) => {
      if (k[i] !== '文') return
      m.left = Math.min(m.left, r.chars[0]!.x0)
      m.right = Math.min(m.right, paperWidth - r.chars.at(-1)!.x1)
    })
    if (page.length && k.every((x) => x === '文') && kinds[p + 1]?.[0] === '文') {
      m.last.push(page.at(-1)!.y)
      m.lines.push(page.length)
    }
  })
  return m
}
