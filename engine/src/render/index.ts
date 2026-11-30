// 排版：Doc + 档案 → PDF，同时给出对照表（块 id → 每页的基线）。
//
// 流程：解档案（layout.ts）→ 排校准页量偏差、修正 CSS 参数（calibrate.ts）→ 正式排版（pipeline.ts）
//       → 量每一行（measure/）→ 按文字认回到块上（align.ts）。
// 这一版会排：章、节、目、四级标题，正文段落，上标引用，章前分页；表（三线表、跨页重复表头、单位行、表体分隔线）、图、列表、
// 参考文献条目，行内斜体（简单的数学符号按斜体变量排），独立成行的公式（blocks/equation.ts），脚注（footnote.ts）。
// render 只排正文流；整本（摘要、目录、页码分段、章另起奇数页、页眉页码）用 typeset（typeset.ts）。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { baseFontName, type FontTable, inspectFontFile, matchesFont } from '../fonts.ts'
import { type Doc, inlineText, normText, type PartKind, textUnits } from '../model.ts'
import type { FlowEntry } from '../measure/stats.ts'
import type { PageLines } from '../measure/index.ts'
import type { PartName, Profile } from '../profile.ts'
import type { AlignResult } from './align.ts'
import { RENDERERS } from './blocks/index.ts'
import { cellImageNotes } from './blocks/table.ts'
import { calibrate, type Calibration } from './calibrate.ts'
import { type ChromeOptions, type PdfPrinter, withPrinter } from './chrome.ts'
import { buildFlow, type FlowItem } from './flow.ts'
import { alignBody, type FootReport, printBody } from './footnote.ts'
import { fallbackWarning, flowFallbacks, type GlyphHole, prepareGlyphs } from './glyphs.ts'
import { inlineHtml } from './inline.ts'
import { type LayoutSpec, resolveLayout } from './layout.ts'
import { applyProfileNumbering, type NumberingChange } from './numbering.ts'
export { applyProfileNumbering } from './numbering.ts'

export interface RenderOptions {
  fonts: FontTable
  chrome?: ChromeOptions
  /** 复用已启动的浏览器实例（调用方负责在 finally 中关闭）。 */
  printer?: PdfPrinter
  /** 放临时 HTML 的目录。不给就建一个系统临时目录，用完删掉。 */
  workDir?: string
}

/** 原稿里没有照排的块（SPEC 3.14：填写式封面的原稿封面块、按模板排的声明的原稿声明块……）。不参加正文流的文字核对。 */
export interface LeftOut {
  /** 块 id。 */
  id: string
  /** 所在部分的 id 和种类；原稿静态目录条目改由 text.replacements 记录，不重复放进 leftOut。 */
  part: string
  kind: PartKind | 'toc-entry'
  /** 文字开头（最多 30 个字）。 */
  text: string
  /** 为什么没排。 */
  why: string
}

/** 要人看的事（SPEC 3.14）：排出来了、但需要人确认的地方。不让整本失败，也不改退出码。 */
export interface ReviewItem {
  /** 成品的第几页（1 起）。 */
  page?: number
  /** 哪一部分、哪一栏（“封面/title「题目……」”“图题 f3c”这类）。 */
  where: string
  /** 要人看什么。 */
  what: string
  /** 超出多少，pt（排不下的事才有）。 */
  over?: number
}

/** 排不出来的一个字（text.unrendered）。 */
export interface Unrendered {
  /** 文字单元 id（封面栏目值是 meta.<栏目>）。 */
  id: string
  char: string
  /** 码位，如 U+F0CE。 */
  code: string
  /** 成品第几页（量得到时）。 */
  page?: number
  /** 原稿的字体（符号字体里没转的字才知道）。 */
  font?: string
  /** placeholder：排前查出来、换成了占位字；notdef：PDF 里取出来是 U+0000。 */
  how: 'placeholder' | 'notdef'
}

/** 排不出来的字：排前换成占位字的（holes，页码按对照表找）和 PDF 里是 U+0000 的（al.notdef），合在一起。 */
export function unrenderedOf(holes: readonly GlyphHole[], al: AlignResult, map: readonly FlowEntry[]): Unrendered[] {
  const pageOf = new Map(map.map((e) => [e.id, e.segments[0]?.page]))
  const out: Unrendered[] = holes.map((h) => {
    const page = pageOf.get(h.block) ?? pageOf.get(h.id)
    return { id: h.id, char: h.char, code: h.code, ...(page !== undefined ? { page } : {}), ...(h.font ? { font: h.font } : {}), how: 'placeholder' as const }
  })
  for (const x of al.notdef) out.push({ id: x.id, char: x.char, code: `U+${x.char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`, page: x.page, how: 'notdef' })
  return out
}

export interface RenderResult {
  pdf: Uint8Array
  /** 对照表：按排版顺序，每个块在每一页上的行基线。 */
  map: FlowEntry[]
  /** 从 PDF 量出的每一行。 */
  pages: PageLines[]
  calibration: Calibration
  /**
   * 排版前后文字核对：Doc 的全文（docText）和 PDF 里的文字去空白后逐字相同。
   * unrendered：排不出来的字（所有字体里都没有，成品里是占位字；或 PDF 里取出来是 U+0000），逐字列出；有它时 same 为 false。
   */
  text: { same: boolean; unmatched: AlignResult['unmatched']; missing: string[]; unrendered?: Unrendered[]; replacements: NumberingChange[] }
  html: string
  spec: LayoutSpec
  /** 档案要求了、但这一版还没做到的事。 */
  warnings: string[]
  /** 有脚注时：排了几遍、用了多久、每页放了哪些脚注（footnote.ts）。 */
  footnotes?: FootReport
  /** 原稿里没有照排的块（整本排版才有，见 LeftOut）。 */
  leftOut?: LeftOut[]
  /** 要人看的事（见 ReviewItem）。 */
  review?: ReviewItem[]
}

/** Doc 用到了哪些部位（由各块渲染器申报；决定档案里哪些格式项是必需的）。正文总是要的。 */
export function partsUsed(doc: Doc): PartName[] {
  const s = new Set<PartName>(['正文'])
  for (const p of doc.parts) for (const b of p.blocks) for (const x of RENDERERS[b.kind]?.parts(b) ?? []) s.add(x)
  if (doc.parts.some((p) => p.footnotes.length)) s.add('脚注')
  return [...s]
}

export async function render(doc: Doc, profile: Profile, opts: RenderOptions): Promise<RenderResult> {
  const numbered = applyProfileNumbering(doc, profile)
  doc = numbered.doc
  // 排版前查缺字：缺的字找字体顶上，哪儿都没有的换成占位字（glyphs.ts）
  const glyphs = prepareGlyphs(doc, profile, opts.fonts)
  doc = glyphs.doc
  opts = { ...opts, fonts: glyphs.fonts }
  const spec = resolveLayout(profile, partsUsed(doc))
  const items = buildFlow(doc, spec, RENDERERS, inlineHtml)
  const warnings: string[] = [...numbered.warnings, ...glyphs.warnings, ...(glyphs.holeSummary ? [glyphs.holeSummary] : []), ...cellImageNotes(doc).map((x) => `表 ${x.table}：${x.what}`)]
  for (const s of spec.styles.values())
    if (s.start === 'odd-page') warnings.push(`${s.part}要求从奇数页开始；这一版只做到另起一页`)

  const own = !opts.workDir
  const workDir = opts.workDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-render-'))
  try {
    return await withPrinter(opts.chrome, async (printer) => {
      // 自定义 CSS 只覆盖正式文档；校准页保持内置样式，避免任意用户选择器污染探针文字。
      const calibration = await calibrate(spec, opts.fonts, printer, workDir)
      if (!calibration.converged) warnings.push(`校准 ${calibration.rounds} 遍没有收敛，偏差见 calibration.residuals`)
      const { html, pdf, pages, images, warnings: notes, footnotes } = await printBody({ items, spec, params: calibration.params, fonts: opts.fonts, printer, workDir, name: 'doc', extraCss: profile.css })
      warnings.push(...notes)
      const al = alignBody(items, pages, images, spec)
      const fb = fallbackWarning(flowFallbacks(items, spec.styles, opts.fonts, spec.signature))
      if (fb) warnings.push(fb)
      const stray = strayFonts(pages, opts.fonts)
      if (stray.length) warnings.push(`有字用了字体表以外的字体（档案的字体缺字，浏览器拿系统字体补）：${stray.map((x) => `${x.font}「${x.text}」`).join('；')}`)
      if (al.missingBoxes.length) warnings.push(`有图没在 PDF 里找到：${al.missingBoxes.join('、')}`)
      const unrendered = unrenderedOf(glyphs.holes, al, al.entries)
      const same = sameText(doc, items, al) && !unrendered.length
      return {
        pdf,
        map: al.entries,
        pages,
        calibration,
        text: { same, unmatched: al.unmatched, missing: al.missing, replacements: numbered.changes, ...(unrendered.length ? { unrendered } : {}) },
        html,
        spec,
        warnings,
        ...(footnotes ? { footnotes } : {}),
      }
    })
  } finally {
    if (own) fs.rmSync(workDir, { recursive: true, force: true })
  }
}

/**
 * 排版前后文字一致：
 *   1. 流项的文字单元和 Doc 的取全文单元（textUnits）一一相同（排版器没有丢字、改字）；
 *   2. PDF 的每一行都逐字扣进了文字单元，每个单元都扣完（align.ts）。跨页重复的表头不算多出来的字。
 * 表格的格子在 PDF 里是逐行交错的，所以不能直接拿整篇文字比，要按单元比。
 */
export function sameText(doc: Doc, items: readonly FlowItem[], al: AlignResult): boolean {
  const want = textUnits(doc)
    .map((u) => {
      const block = doc.parts.flatMap((p) => p.blocks).find((b) => b.id === u.block)
      return block?.kind === 'heading' ? { ...u, text: inlineText(block.content) } : u
    })
    .filter((u) => normText(u.text))
  const got = items.flatMap((it) => it.texts).filter((t) => normText(t.text))
  if (want.length !== got.length) return false
  const byId = new Map(got.map((t) => [t.id, normText(t.text)]))
  return want.every((u) => byId.get(u.id) === normText(u.text)) && al.unmatched.length === 0 && al.missing.length === 0 && al.notdef.length === 0
}

/** PDF 里用到、却不在字体表里的字体（缺字时浏览器的系统补字），每种列出前几个字。 */
export function strayFonts(pages: readonly PageLines[], fonts: FontTable): { font: string; text: string }[] {
  const families = Object.keys(fonts)
  const hasEmojiFallback = Object.entries(fonts).some(([k, f]) => /emoji/i.test(k) || /emoji/i.test(f.regular))
  const configuredFaces = new Set<string>()
  for (const files of Object.values(fonts)) {
    for (const f of [files.regular, files.bold, files.italic, files.boldItalic]) {
      if (!f) continue
      const info = inspectFontFile(f)
      if (!info) continue
      for (const name of [...info.postScriptNames, ...info.families]) {
        const tok = name.replace(/[\s_-]+/g, '').toLowerCase()
        if (tok) configuredFaces.add(tok)
      }
    }
  }
  const matchesConfigured = (pdfFont: string, runText: string): boolean => {
    if (hasEmojiFallback && pdfFont === 'Unnamed-T3' && [...runText].every((ch) => (ch.codePointAt(0) ?? 0) >= 0x2000)) return true
    if (families.some((f) => matchesFont(pdfFont, f))) return true
    if (!configuredFaces.size) return false
    const n = baseFontName(pdfFont).replace(/[\s_-]+/g, '').toLowerCase()
    if (!n) return false
    for (const tok of configuredFaces) {
      if (n.includes(tok) || tok.includes(n)) return true
    }
    return false
  }
  const out = new Map<string, string>()
  for (const p of pages)
    for (const l of p.lines)
      for (const r of l.runs) {
        if (r.space || matchesConfigured(r.font, r.text)) continue
        const t = out.get(r.font) ?? ''
        if (t.length < 20) out.set(r.font, t + r.text)
      }
  return [...out.entries()].map(([font, text]) => ({ font, text }))
}

export { UnsupportedError } from './flow.ts'
export { resolveLayout, type LayoutSpec, type TextStyle, type Gap, ProfileUnusableError } from './layout.ts'
export type { Calibration, Residual } from './calibrate.ts'
export type { CssParams } from './css.ts'
export type { ChromeOptions } from './chrome.ts'
// 整本排：前置部分、目录、正文部分，奇数页起章，页眉页码（typeset.ts）
export { typeset, type TypesetResult, type PageInfo, type TocLine } from './typeset.ts'
