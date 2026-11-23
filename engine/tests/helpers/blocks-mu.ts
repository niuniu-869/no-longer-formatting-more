// 独立量具（表、图、参考文献用）：mutool draw -F stext 取字，mutool trace 取横线和图片。和引擎的量测（pdfjs）无关。
// 只在测试里用。坐标 pt，原点在纸张左上角，y 向下；字的 y 是基线。

import { execFileSync } from 'node:child_process'
import type { MuChar } from './mutool.ts'

export interface MuLine {
  page: number
  y: number
  x0: number
  x1: number
  size: number
  /** 行里用到的字体（去掉子集前缀）。 */
  fonts: string[]
  /** 去空白的文字，按 x 排。 */
  text: string
  chars: MuChar[]
}

/** 按基线归行（pages 是 mutoolChars 的结果）；比邻行字号小得多、基线落在邻行字身里的（上标、下标）并进邻行，不单独成行。 */
export function muLines(pages: MuChar[][]): MuLine[][] {
  return pages.map((chars, p) => {
    const rows = new Map<number, MuChar[]>()
    for (const ch of chars) {
      if (!ch.c.trim()) continue
      const y = Math.round(ch.y * 10) / 10
      rows.set(y, [...(rows.get(y) ?? []), ch])
    }
    const list = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, cs]) => cs)
    const size = (cs: MuChar[]) => Math.max(...cs.map((c) => c.size))
    const merged = list.map((cs) => [...cs])
    const gone = new Set<number>()
    list.forEach((cs, i) => {
      const s = size(cs)
      for (const j of [i - 1, i + 1]) {
        const n = list[j]
        if (!n || gone.has(j)) continue
        const dy = cs[0]!.y - n[0]!.y
        if (s < 0.85 * size(n) && dy > -0.75 * size(n) && dy < 0.4 * size(n)) {
          merged[j]!.push(...cs)
          gone.add(i)
          break
        }
      }
    })
    return merged
      .filter((_, i) => !gone.has(i))
      .map((cs) => {
        cs.sort((a, b) => a.x0 - b.x0)
        const main = cs.filter((c) => c.size >= 0.85 * size(cs))
        return {
          page: p + 1,
          y: main[0]!.y,
          x0: cs[0]!.x0,
          x1: Math.max(...cs.map((c) => c.x1)),
          size: size(cs),
          fonts: [...new Set(cs.map((c) => c.font.replace(/^[A-Z]{6}\+/, '')))],
          text: cs.map((c) => c.c).join(''),
          chars: cs,
        }
      })
  })
}

export interface MuBox {
  page: number
  top: number
  bottom: number
  x0: number
  x1: number
}

/** 每页的填充矩形和图片（mutool trace）。矩形取细长的横条（表格的线），首尾相接的并成一条。 */
export function muShapes(pdf: string, pages: number): { rules: MuBox[]; images: MuBox[] } {
  const rules: MuBox[] = []
  const images: MuBox[] = []
  for (let p = 1; p <= pages; p++) {
    const xml = execFileSync('mutool', ['trace', pdf, String(p)], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })
    const box = (t: number[], pts: [number, number][]): MuBox => {
      const xs = pts.map(([x, y]) => t[0]! * x + t[2]! * y + t[4]!)
      const ys = pts.map(([x, y]) => t[1]! * x + t[3]! * y + t[5]!)
      const r = (v: number) => Math.round(v * 1000) / 1000
      return { page: p, top: r(Math.min(...ys)), bottom: r(Math.max(...ys)), x0: r(Math.min(...xs)), x1: r(Math.max(...xs)) }
    }
    const raw: MuBox[] = []
    for (const m of xml.matchAll(/<fill_path[^>]*transform="([^"]*)"[^>]*>([\s\S]*?)<\/fill_path>/g)) {
      const pts = [...m[2]!.matchAll(/x="([^"]*)" y="([^"]*)"/g)].map((q) => [Number(q[1]), Number(q[2])] as [number, number])
      const b = box(m[1]!.split(' ').map(Number), pts)
      if (b.bottom - b.top < 3 && b.x1 - b.x0 > 3) raw.push(b)
    }
    raw.sort((a, b) => a.top - b.top || a.x0 - b.x0)
    for (const b of raw) {
      const last = rules.at(-1)
      if (last && last.page === p && Math.abs(last.top - b.top) < 0.01 && Math.abs(last.bottom - b.bottom) < 0.01 && b.x0 <= last.x1 + 0.01) last.x1 = Math.max(last.x1, b.x1)
      else rules.push({ ...b })
    }
    for (const m of xml.matchAll(/<fill_image[^>]*transform="([^"]*)"/g)) {
      images.push(box(m[1]!.split(' ').map(Number), [[0, 0], [1, 0], [0, 1], [1, 1]]))
    }
  }
  return { rules, images }
}
