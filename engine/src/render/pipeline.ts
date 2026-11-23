// 一次排版：流项 + CSS → HTML 文件 → 浏览器出 PDF → 缩回纸张大小 → 量出每一行。

import fs from 'node:fs'
import path from 'node:path'
import type { FontTable } from '../fonts.ts'
import { extractLines, type PageLines } from '../measure/index.ts'
import { extractImages, type PageImage } from './blocks/figure.ts'
import type { PdfPrinter } from './chrome.ts'
import { buildCss, type CssParams } from './css.ts'
import { esc, type FlowItem, partClass } from './flow.ts'
import type { LayoutSpec } from './layout.ts'
import { shrinkToPaper } from './pdf.ts'

/** 流项可以多带一个 CSS 类（目录条目的级别）。 */
export type StyledItem = FlowItem & { cls?: string }

export function buildHtml(items: readonly StyledItem[], css: string, breakBefore: ReadonlySet<string> = new Set()): string {
  const body = items
    .map((it) => {
      const cls = `nlfm ${partClass(it.part)}${it.cls ? ` ${it.cls}` : ''}${breakBefore.has(it.id) ? ' nlfm-cal-break' : ''}`
      return `<${it.tag} class="${cls}" data-id="${esc(it.id)}">${it.inner}</${it.tag}>`
    })
    .join('\n')
  return `<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><style>\n${css}\n</style></head><body>\n${body}\n</body></html>\n`
}

export interface PrintJob {
  items: readonly StyledItem[]
  spec: LayoutSpec
  params: CssParams
  fonts: FontTable
  printer: PdfPrinter
  /** 放 HTML 文件的目录（已存在）。 */
  workDir: string
  name: string
  breakBefore?: ReadonlySet<string>
  /** 接在生成的 CSS 后面的规则（目录、英文标题的字体）。 */
  extraCss?: string
}

function convertDeclPhysicalUnits(val: string): string {
  let out = ''
  let i = 0
  while (i < val.length) {
    if (val[i] === '/' && val[i + 1] === '*') {
      const end = val.indexOf('*/', i + 2)
      if (end < 0) { out += val.slice(i); break }
      out += val.slice(i, end + 2)
      i = end + 2
      continue
    }
    if (val[i] === '"' || val[i] === "'") {
      const q = val[i]!
      let j = i + 1
      while (j < val.length) {
        if (val[j] === '\\') { j += 2; continue }
        if (val[j] === q) { j += 1; break }
        j += 1
      }
      out += val.slice(i, j)
      i = j
      continue
    }
    const urlMatch = /^url\s*\(/i.exec(val.slice(i))
    if (urlMatch && (i === 0 || !/[A-Za-z0-9_-]/.test(val[i - 1]!))) {
      let j = i + urlMatch[0].length
      let depth = 1
      while (j < val.length && depth > 0) {
        if (val[j] === '\\') { j += 2; continue }
        if (val[j] === '"' || val[j] === "'") {
          const q = val[j]!
          j += 1
          while (j < val.length) {
            if (val[j] === '\\') { j += 2; continue }
            if (val[j] === q) { j += 1; break }
            j += 1
          }
          continue
        }
        if (val[j] === '(') depth += 1
        else if (val[j] === ')') depth -= 1
        j += 1
      }
      out += val.slice(i, j)
      i = j
      continue
    }
    const prev = i > 0 ? val[i - 1]! : ''
    const unitMatch = /^(-?\d+(?:\.\d+)?)(pt|mm|cm)\b/i.exec(val.slice(i))
    if (unitMatch && !(unitMatch[1]!.startsWith('-') ? /[A-Za-z0-9_-]/.test(prev) : /[A-Za-z0-9_.-]/.test(prev))) {
      const n = Number(unitMatch[1])
      const u = unitMatch[2]!.toLowerCase()
      const pt = u === 'mm' ? (n * 72) / 25.4 : u === 'cm' ? (n * 72) / 2.54 : n
      const px = Math.round(pt * 10 * 1000) / 1000
      out += `${px}px`
      i += unitMatch[0].length
      continue
    }
    out += val[i]!
    i += 1
  }
  return out
}

/** 引擎按 1px = 0.1pt 放大 10 倍排版再缩回纸型，兜底将 extraCss 声明值里的 pt/mm/cm 换算为 10x px（不动选择器与字符串）。 */
export function sanitizeExtraCssUnits(css: string): string {
  if (!css || !/(?:pt|mm|cm)\b/i.test(css)) return css
  let out = ''
  let i = 0
  let braceDepth = 0
  while (i < css.length) {
    let stmt = ''
    let parenDepth = 0
    while (i < css.length) {
      if (css[i] === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2)
        if (end < 0) { stmt += css.slice(i); i = css.length; break }
        stmt += css.slice(i, end + 2)
        i = end + 2
        continue
      }
      if (css[i] === '"' || css[i] === "'") {
        const q = css[i]!
        let j = i + 1
        while (j < css.length) {
          if (css[j] === '\\') { j += 2; continue }
          if (css[j] === q) { j += 1; break }
          j += 1
        }
        stmt += css.slice(i, j)
        i = j
        continue
      }
      const ch = css[i]!
      if (ch === '(') { parenDepth += 1; stmt += ch; i += 1; continue }
      if (ch === ')') { parenDepth = Math.max(0, parenDepth - 1); stmt += ch; i += 1; continue }
      if (parenDepth === 0 && (ch === '{' || ch === '}' || ch === ';')) break
      stmt += ch
      i += 1
    }
    const term = i < css.length ? css[i]! : ''
    if (term) i += 1
    if (term === '{') {
      braceDepth += 1
      out += stmt + term
      continue
    }
    if (braceDepth > 0) {
      // 在 stmt 中找顶层冒号拆出 prop: value
      let colon = -1
      let pDepth = 0
      for (let k = 0; k < stmt.length; k += 1) {
        if (stmt[k] === '/' && stmt[k + 1] === '*') {
          const end = stmt.indexOf('*/', k + 2)
          k = end < 0 ? stmt.length : end + 1
          continue
        }
        if (stmt[k] === '"' || stmt[k] === "'") {
          const q = stmt[k]!
          k += 1
          while (k < stmt.length) {
            if (stmt[k] === '\\') { k += 1; continue }
            if (stmt[k] === q) break
            k += 1
          }
          continue
        }
        if (stmt[k] === '(') pDepth += 1
        else if (stmt[k] === ')') pDepth = Math.max(0, pDepth - 1)
        else if (stmt[k] === ':' && pDepth === 0) { colon = k; break }
      }
      if (colon > 0) {
        const propRaw = stmt.slice(0, colon)
        const propClean = propRaw.replace(/\/\*[\s\S]*?\*\//g, '').trim()
        if (/^(?:--[\w-]+|-?[A-Za-z_][\w-]*)$/.test(propClean)) {
          const valRaw = stmt.slice(colon + 1)
          stmt = `${propRaw}:${convertDeclPhysicalUnits(valRaw)}`
        }
      }
    }
    if (term === '}') braceDepth = Math.max(0, braceDepth - 1)
    out += stmt + term
  }
  return out
}

export async function printFlow(job: PrintJob): Promise<{ html: string; pdf: Uint8Array; pages: PageLines[]; images: PageImage[] }> {
  const extra = job.extraCss ? sanitizeExtraCssUnits(job.extraCss) : ''
  const css = buildCss(job.spec, job.params, job.fonts) + (extra ? `\n${extra}` : '')
  const html = buildHtml(job.items, css, job.breakBefore)
  const file = path.join(job.workDir, `${job.name}.html`)
  fs.writeFileSync(file, html)
  const big = await job.printer.print(file)
  const pdf = await shrinkToPaper(big, job.spec.paper)
  const pages = await extractLines(pdf)
  // 图片的位置（对照表里图的上沿、下沿）；没有图就不用读
  const images = job.items.some((it) => it.box) ? await extractImages(pdf) : []
  return { html, pdf, pages, images }
}
