// 整本排（typeset）：在 render 的正文流之上加页面级、部分级的东西。
//
//   1. 分段：前置部分（摘要、英文摘要、目录、英文目录）和正文部分（各章、参考文献、附录、致谢、成果清单）各排一份 PDF，
//      页码各从 1 起（档案“页码格式”：前置部分罗马数字、正文阿拉伯数字）。封面、声明是最前面的一段（定版页，parts/cover-group.ts），
//      每页从奇数页开始，不编页码、没有页眉；文档里没有时按档案的模板生成。
//   2. 先排正文部分，量出每个标题在第几页；要从奇数页开始的部分（章，和格式同章标题的部分）落在偶数页的，前面插空白页。
//   3. 由这些页码生成目录，排前置部分：第一遍不带引导点，量出题名末尾和页码开头；第二遍按量出的空填句点。
//   4. 页眉、页码单独排一份叠上去，页眉线直接画（page/overlay.ts）。空白页也有页眉页码（范文如此）。
//   5. 在成品上重新对照一遍文字：去掉页眉、页码和生成的目录行，其余逐单元等于 Doc 的取全文。对照的是正文流（SPEC 3.14）：
//      封面、题名页、声明是表单，不参加；它们在定版页上自己对照（parts/fixed.ts），对不上列成要人看的事（review）。
//      原稿里没有照排的块（填写式封面的原稿封面块这类）列在 leftOut 里。
// 校准（正文的间距、目录、页眉页码的位置）都是“排一遍、量、修”，量法和检查用的是同一个量测模块。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FONT_ALIASES, type FontTable } from '../fonts.ts'
import { extractLines, type Line, type PageLines } from '../measure/index.ts'
import type { FlowEntry, FlowSegment } from '../measure/stats.ts'
import { type Doc, type Heading, inlineText, type Part, type PartKind, normText } from '../model.ts'
import { ALIGNS, type Align, findItem, itemSizePt, noteItemUse, paperSize, type PartName, type Profile } from '../profile.ts'
import { alignFlow, type AlignResult } from './align.ts'
import { RENDERERS } from './blocks/index.ts'
import { extractImages } from './blocks/figure.ts'
import { calibrate, type Residual } from './calibrate.ts'
import { type PdfPrinter, withPrinter } from './chrome.ts'
import { type CssParams, U } from './css.ts'
import { buildFlow, markContinuedStarts, startsPage } from './flow.ts'
import { type LeftOut, partsUsed, type RenderOptions, type RenderResult, type ReviewItem, sameText, strayFonts, unrenderedOf } from './index.ts'
import { inlineHtml } from './inline.ts'
import { type LayoutSpec, ProfileUnusableError, resolveLayout } from './layout.ts'
import { Faces } from './page/faces.ts'
import { assemble, type HeaderPiece, headerText, type PageDecor, printOverlay } from './page/overlay.ts'
import { concatGroups, type GroupLayout, type PageSlot, sequenceGroup } from './page/plan.ts'
import { formatPageNumber, furnitureOf, HEADER_POS, type NumberFormat, numberAlign, type PageGroup, type Presence, presentOn, resolveFurniture } from './page/style.ts'
import { enLabel, headingName, orderParts, partTitle, resolveOrder, shiftAppendix, tocHeadings } from './parts/plan.ts'
import { fallbackWarning, fixedFallbacks, flowFallbacks, furnitureFallbacks, prepareGlyphs } from './glyphs.ts'
import { cellImageNotes, CONT_CLASS, continuedCaption } from './blocks/table.ts'
import { restyleOf, titleFontItem, titlePosition } from './parts/abstract.ts'
import { planCover, runCover } from './parts/cover-group.ts'
import { fillTemplate, resolvePlaceholders } from './parts/form.ts'
import { orphanNotes } from './blocks/paragraph.ts'
import {
  dotCount,
  dotsFor,
  type Generated,
  type GeneratedHit,
  initialTocParams,
  type Lang,
  leaderOf,
  matchGenerated,
  measureSheet,
  resolveToc,
  sheetEntries,
  type TocCalibration,
  tocCss,
  type TocEntry,
  tocItem,
  tocItemId,
  type TocLevelNo,
  type TocStyle,
} from './parts/toc.ts'
import { printFlow, type StyledItem } from './pipeline.ts'
// 正文流里的脚注、公式：排（printBody）和对照（alignBody）见 footnote.ts
import { alignBody, printBody } from './footnote.ts'
import { applyProfileNumbering, type NumberingChange } from './numbering.ts'
import { applyRefContainerItalics, wantsRefContainerItalic } from './ref-italic.ts'
import { detectRunInHeadings } from '../runhead.ts'

/** 成品的一页。 */
export interface PageInfo {
  /** 第几页（1 起）。 */
  page: number
  group: PageGroup
  /** 为了让下一部分从奇数页开始插进去的空白页。 */
  blank: boolean
  /** 印出来的页码；封面、声明没有。 */
  number?: string
  /** 所在部分（空白页算前一部分）。 */
  part?: string
  kind?: PartKind
  /** 页眉文字（编号和题名之间的空不算字）。 */
  header?: string
}

/** 生成的一条目录。 */
export interface TocLine {
  lang: Lang
  /** 标题块的 id。 */
  id: string
  level: TocLevelNo
  /** 编号 + 题名（英文目录没有英文名时题名为空）。 */
  text: string
  /** 印出来的页码。 */
  page: string
  /** 这个标题在成品的第几页。 */
  target?: number
  /** 这一条在成品上的位置（末行）。 */
  at?: { page: number; baseline: number }
  /** 引导点的个数。 */
  dots: number
}

export interface TypesetResult extends RenderResult {
  pageTable: PageInfo[]
  toc: TocLine[]
  /** 页眉页码叠加层的校准偏差。 */
  furniture: { residuals: Residual[]; converged: boolean }
  tocCalibration?: TocCalibration
  /** 封面、声明页（定版页）的位置校准偏差。没有封面声明时没有。 */
  cover?: { residuals: Residual[]; converged: boolean; rounds: number }
  /** 原稿里没有照排的块（SPEC 3.14）。 */
  leftOut: LeftOut[]
  /** 要人看的事（SPEC 3.14）：定版页对不上、排不下，图题表题旁边没有图表……页码是成品的页码。 */
  review: ReviewItem[]
}

/** 一个部分排版前的准备。 */
interface Prepared {
  /** 排版用的部分（附录的小标题已降级）。 */
  part: Part
  /** Doc 里这一部分的标题。 */
  title?: Heading
  /** 这一部分是目录。 */
  toc?: Lang
  /** 目录没有标题时用档案里写的字（引擎生成，不算正文文字）。 */
  genTitle?: string
  /** 标题的西文字体和章标题不同时（英文摘要、英文目录用 Arial）。 */
  titleFont?: string
  /** 摘要：哪些块改用摘要、关键词的样式排（块 id → 部位，parts/abstract.ts）。 */
  restyle?: Record<string, PartName>
  /** 摘要标题的位置（和章标题不同时）。 */
  titlePosition?: number
  /** 这一部分标题的对齐和章标题不同时（档案 <部位>/对齐，slot 为 title：目次居中这类）。 */
  titleAlign?: Align
  /**
   * 这一部分标题自己的字体、西文字体、字号、加粗（档案 <部位>/字体|西文字体|字号|加粗，slot 为 title）。没写的照章标题。
   * P14：Word 导出早就按 slot title 读这几项（export/styles.ts 的 readLook），PDF 这边一直照章标题排，目录、摘要标题的字号字体排错了。
   */
  titleLook?: { cjk?: string; latin?: string; size?: number; bold?: boolean }
}

/** 部分的种类 → 档案里写它的标题格式用的部位（“目录/对齐” slot title 这类）。 */
const TITLE_PART: Partial<Record<PartKind, PartName>> = {
  'abstract-zh': '中文摘要',
  'abstract-en': '英文摘要',
  toc: '目录',
  'toc-en': '英文目录',
  references: '参考文献',
  appendix: '附录',
  acknowledgements: '致谢',
  achievements: '成果清单',
}

interface Env {
  spec: LayoutSpec
  params: CssParams
  fonts: FontTable
  printer: PdfPrinter
  workDir: string
  /** 排正文流时的提醒（脚注、公式），收进 typeset 的 warnings。 */
  warn?: (s: string) => void
}

interface TocInput {
  entries: Record<Lang, TocEntry[]>
  /** 标题 id → 印出来的页码。 */
  pageLabel: Map<string, string>
  /** 目录条目流项 id → 引导点个数。 */
  dots: Map<string, number>
}

/** 原稿自带的静态目录条目；目录部分和误标到别的部分的都由成品目录取代。 */
export function staticTocEntries(doc: Doc): { part: Part; block: Extract<Part['blocks'][number], { kind: 'paragraph' }> }[] {
  return doc.parts.flatMap((part) => part.blocks.filter((block): block is Extract<Part['blocks'][number], { kind: 'paragraph' }> => block.kind === 'paragraph' && block.role === 'toc-entry').map((block) => ({ part, block })))
}

/** 原稿把中文目录标题写成英文时，避免在没有任何英文题名的情况下输出空英文目录。 */
export function shouldFallbackEnglishToc(entries: Record<Lang, readonly TocEntry[]>): boolean {
  const hasEnglish = entries.en.some((e) => `${e.label ?? ''}${e.text}`.trim().length > 0)
  const hasChinese = entries.zh.some((e) => `${e.label ?? ''}${e.text}`.trim().length > 0)
  return !hasEnglish && hasChinese
}

interface GroupRun {
  group: PageGroup
  /** 页序（封面声明这一段直接给出）；不给就按各部分第一项的样式推。 */
  layout?: GroupLayout
  parts: Prepared[]
  items: StyledItem[]
  /** 每个流项属于哪个部分（parts 的下标）。 */
  itemPart: number[]
  html: string
  pdf: Uint8Array
  pages: PageLines[]
  /** 对照表（这一段 PDF 的页码）；生成的项的位置已填上。 */
  entries: FlowEntry[]
  hits: GeneratedHit[]
  gen: Generated[]
  genMissing: string[]
}

const DEFAULT_FORMATS: Record<'front' | 'main', NumberFormat> = { front: 'upper-roman', main: 'arabic' }

export async function typeset(doc: Doc, profile: Profile, opts: RenderOptions): Promise<TypesetResult> {
  const numbered = applyProfileNumbering(doc, profile)
  doc = numbered.doc
  const refItalic = applyRefContainerItalics(doc, profile)
  doc = refItalic.doc
  for (const it of wantsRefContainerItalic(profile).explicitItems) noteItemUse(it)
  // 排版前查缺字：缺的字找字体顶上，哪儿都没有的换成占位字，排完逐处列进 review（glyphs.ts）
  const glyphs = prepareGlyphs(doc, profile, opts.fonts)
  doc = glyphs.doc
  opts = { ...opts, fonts: glyphs.fonts }
  const warnings: string[] = [...numbered.warnings, ...glyphs.warnings]
  // 各部分的先后和分段（前置部分、正文部分）按档案的“全文/顺序”
  const order = resolveOrder(profile)
  const { front, main } = orderParts(doc.parts, order)
  const coverPlan = planCover(doc, profile, paperSize(profile))
  if (coverPlan) warnings.push(...coverPlan.warnings)
  const leftOut: LeftOut[] = [...(coverPlan?.leftOut ?? [])]
  const replacements: NumberingChange[] = [...numbered.changes]
  // 原目录条目（toc-entry）不照排，目录按标题重新生成；条目所在的部分不是目录的（目录标题被标成了章、插图清单这类），逐条记入 replacements
  const listed = new Set(leftOut.map((x) => x.id))
  const originalToc = staticTocEntries(doc)
  for (const { part: p, block: b } of originalToc) {
    if (listed.has(b.id)) continue
    const text = ('content' in b ? inlineText(b.content) : '').replace(/\s+/g, ' ').trim()
    replacements.push({ kind: 'static-toc', id: b.id, from: text, to: '', reason: '原稿自带的静态目录由按排好标题生成的目录取代' })
  }
  if (originalToc.length) {
    const parts = [...new Set(originalToc.map((x) => x.part.id))]
    warnings.push(`有 ${originalToc.length} 条原稿静态目录条目（在 ${parts.join('、')}），由成品按标题重新生成，处理记录在 text.replacements 里`)
  }
  const review: ReviewItem[] = []
  const covers = coverPlan?.docParts ?? []
  const ordered: Doc = { ...doc, parts: [...covers, ...front, ...main] }
  if (ordered.parts.some((p, i) => p !== doc.parts[i])) warnings.push('文档里各部分的顺序和成品不同；成品按档案的顺序（全文/顺序）排')

  let fp = front.map((p) => prepare(p, profile))
  const mp = main.map((p) => prepare(p, profile))
  const layoutDoc: Doc = { ...doc, parts: [...fp, ...mp].map((x) => x.part) }
  const used = new Set<PartName>(partsUsed(layoutDoc))
  if (fp.some((x) => x.toc)) used.add('一级标题')
  for (const x of fp) for (const part of Object.values(x.restyle ?? {})) used.add(part)
  const spec = resolveLayout(profile, [...used])
  // 英文摘要的西文字体：档案里不带 slot 的“英文摘要/西文字体”写的是标题用的字体（Arial），正文的西文同正文
  const enTitle = titleFontItem(profile, '英文摘要')
  const enBody = spec.styles.get('英文摘要')
  if (enBody && enTitle.plain) {
    const bodyLatin = spec.styles.get('正文')!.latin
    spec.styles.set('英文摘要', { ...enBody, ...(bodyLatin ? { latin: bodyLatin } : {}) })
    if (!bodyLatin) delete spec.styles.get('英文摘要')!.latin
  }
  const fr = resolveFurniture(profile)
  warnings.push(...fr.warnings)
  const furniture = fr.furniture
  const fmt = furniture.pagenum?.formats ?? DEFAULT_FORMATS
  const tocStyle = fp.some((x) => x.toc) ? resolveToc(profile, spec) : undefined
  warnings.push(...abstractWarnings(doc, profile, spec))
  const h = furniture.header
  if (h && Object.values(h.pieces).some((x) => x.odd === 'title' || x.even === 'title') && !doc.meta.title) warnings.push('文档没有论文题目（meta.title），页眉上该写题目的页空着')
  // 双面排的成品里，档案要求单面打印的部分（格式项的值写“单面”）：引擎不在它们后面插空白页，要人知道
  if (findItem(profile, '全文', '单双面')?.value === '双面') {
    const singleItems = profile.items.filter((it) => it.value === '单面')
    for (const it of singleItems) noteItemUse(it)
    const single = [...new Set(singleItems.map((it) => it.part))]
    if (single.length) {
      const x: ReviewItem = { where: '全文/单双面', what: `档案要求这几部分单面打印：${single.join('、')}。成品是一份按双面排的 PDF，这些页后面没有留空白页，页码连着编；打印时这几页另选单面（模板留空白页、空白页计不计页码，见档案“页码/起始规则”的说明）` }
      review.push(x)
      warnings.push(`${x.where}：${x.what}`)
    }
  }

  // 目录条目：正文部分的标题
  const entries: Record<Lang, TocEntry[]> = { zh: [], en: [] }
  const noEn: string[] = []
  if (tocStyle)
    for (const x of mp)
      for (const hd of tocHeadings(x.part, tocStyle.depth)) {
        const level = hd.level as TocLevelNo
        entries.zh.push({ id: hd.id, level, ...(hd.label ? { label: hd.label } : {}), text: inlineText(hd.content) })
        const el = enLabel(hd.label)
        entries.en.push({ id: hd.id, level, ...(el ? { label: el } : {}), text: hd.en ?? '' })
        if (!hd.en) noEn.push(`${hd.label ?? ''}${inlineText(hd.content)}`)
      }
  // Word 文档有时把中文目录标题误写成“Table of Contents”。如果所有正文标题都没有英文名，
  // 输出空英文目录比按已有中文条目生成目录更糟，按条目实际语言纠正这一个部分。
  if (shouldFallbackEnglishToc(entries) && fp.some((x) => x.toc === 'en')) {
    fp = fp.map((p) => {
      if (p.toc !== 'en') return p
      const { titleFont: _titleFont, ...rest } = p
      return { ...rest, part: { ...p.part, kind: 'toc' }, toc: 'zh' }
    })
    warnings.push('原稿目录标题写成英文但条目没有英文题名，已按中文目录排，避免生成空目录')
  } else if (noEn.length && fp.some((x) => x.toc === 'en')) warnings.push(`这些标题没有英文名，英文目录里题名留空：${noEn.join('、')}`)

  const own = !opts.workDir
  const workDir = opts.workDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-typeset-'))
  try {
    return await withPrinter(opts.chrome, async (printer) => {
      // 自定义 CSS 只覆盖正式文档；校准页保持内置样式。
      const calibration = await calibrate(spec, opts.fonts, printer, workDir)
      if (!calibration.converged) warnings.push(`校准 ${calibration.rounds} 遍没有收敛，偏差见 calibration.residuals`)
      const env: Env = { spec, params: calibration.params, fonts: opts.fonts, printer, workDir, warn: (s) => void (warnings.includes(s) || warnings.push(s)) }
      const alignCss = titleAlignCss([...fp, ...mp])
      const titleCss = `${titleFontCss([...fp, ...mp], spec, opts.fonts, env.warn)}\n${titleShiftCss(fp, spec, calibration.params, calibration.residuals)}${alignCss ? `\n${alignCss}` : ''}${profile.css ? `\n${profile.css}` : ''}`

      // 封面声明页与正文部分互不依赖，并发在同浏览器两个标签页中排版；用 allSettled 等待两者都结束后再抛错，防止 finally 提前删除 workDir
      const [cvRes, mainRes] = await Promise.allSettled([
        coverPlan?.pages ? runCover(coverPlan, spec.paper, opts.fonts, printer, workDir) : Promise.resolve(undefined),
        mp.length ? runGroup(env, 'main', 'main', mp, titleCss) : Promise.resolve(undefined),
      ])
      if (cvRes.status === 'rejected') throw cvRes.reason
      if (mainRes.status === 'rejected') throw mainRes.reason
      const cv = cvRes.value
      const mainRun = mainRes.value
      if (cv && !cv.converged) warnings.push(`封面声明页的位置校准 ${cv.rounds} 遍没有收敛，偏差见 cover.residuals`)
      if (cv) warnings.push(...cv.warnings)
      const coverRun: GroupRun | undefined =
        cv && coverPlan
          ? {
              group: 'cover',
              layout: { group: 'cover', pages: coverPlan.pages, parts: coverPlan.odd.map((odd, i) => ({ start: i + 1, odd })) },
              parts: coverPlan.pageParts.map((part) => ({ part })),
              items: cv.items,
              itemPart: cv.itemPage,
              html: cv.html,
              pdf: cv.pdf,
              pages: cv.pages,
              entries: cv.entries,
              hits: [],
              gen: [],
              genMissing: [],
            }
          : undefined
      const mainSlots = mainRun ? sequenceGroup(layoutOf(mainRun, spec, profile)) : []
      const mainSeq = new Map(mainSlots.filter((s) => s.source !== undefined).map((s) => [s.source!, s.seq]))
      const pageLabel = new Map<string, string>()
      for (const e of mainRun?.entries ?? []) {
        const p = e.segments[0]?.page
        if (p !== undefined) pageLabel.set(e.id, formatPageNumber(mainSeq.get(p)!, fmt.main))
      }

      // 前置部分：带目录时排两遍（第二遍填引导点）
      let frontRun: GroupRun | undefined
      let tocCal: TocCalibration | undefined
      if (fp.length) {
        let css = titleCss
        let toc: TocInput | undefined
        if (tocStyle) {
          tocCal = await calibrateToc(env, tocStyle, titleCss)
          if (!tocCal.converged) warnings.push(`目录校准 ${tocCal.rounds} 遍没有收敛，偏差见 tocCalibration.residuals`)
          css = `${css}\n${tocCss(tocStyle, tocCal.params, opts.fonts)}`
          const lost = [...entries.zh].filter((e) => !pageLabel.has(e.id))
          if (lost.length) warnings.push(`这些标题在正文里没找到，目录页码写成“?”：${lost.map((e) => e.id).join('、')}`)
          toc = { entries, pageLabel, dots: new Map() }
        }
        frontRun = await runGroup(env, 'front', 'front', fp, css, toc)
        if (toc && tocCal) {
          const levelOf = new Map<string, TocLevelNo>()
          for (const lang of ['zh', 'en'] as const) for (const e of entries[lang]) levelOf.set(tocItemId(lang, e.id), e.level)
          const leads = new Map<string, NonNullable<ReturnType<typeof leaderOf>>>()
          for (const hit of frontRun.hits) {
            const page = frontRun.gen.find((g) => g.id === hit.id)?.page
            const lv = levelOf.get(hit.id)
            const lead = page === undefined ? undefined : leaderOf(hit, page)
            const w = lv === undefined ? undefined : tocCal.dot[lv]
            if (lead && w) {
              leads.set(hit.id, lead)
              toc.dots.set(hit.id, dotsFor(lead, w))
            }
          }
          const before = frontRun.hits.map((x) => `${x.id}@${x.lines.map((l) => `${l.page}:${l.baseline}`).join(',')}`).join(';')
          frontRun = await runGroup(env, 'front', 'front-dots', fp, css, toc)
          // 填了点以后版面不该变：各条的行不动、点数对、页码不动。点在题名和页码之间的格子里右对齐，
          // 个数按量出的空算，所以不会压到题名；这里的文字片段分不出单个字的位置，逐字的位置由测试用 mutool 另量。
          const after = frontRun.hits.map((x) => `${x.id}@${x.lines.map((l) => `${l.page}:${l.baseline}`).join(',')}`).join(';')
          if (after !== before) warnings.push('目录填上引导点以后条目的行变了')
          const bad: string[] = []
          for (const hit of frontRun.hits) {
            const want = toc.dots.get(hit.id)
            const lead = leads.get(hit.id)
            const g = frontRun.gen.find((x) => x.id === hit.id)
            if (want === undefined || !lead || !g) continue
            const ok = dotCount(hit, g) === want && Math.abs(hit.lines.at(-1)!.x1 - lead.pageX1) <= 0.05
            if (!ok) bad.push(hit.id)
          }
          if (bad.length) warnings.push(`这些目录条目的引导点没排对：${bad.join('、')}`)
        }
      }

      // 页序：插空白页、编页码
      const runs = [coverRun, frontRun, mainRun].filter((r): r is GroupRun => !!r)
      // 双面印刷：主体部分从右页（奇数页）起
      const recto: PageGroup[] = findItem(profile, '全文', '单双面')?.value === '双面' ? ['main'] : []
      const slots = concatGroups(
        runs.map((r) => ({ layout: r.layout ?? layoutOf(r, spec, profile), slots: r === mainRun ? mainSlots : sequenceGroup(r.layout ?? layoutOf(r, spec, profile)) })),
        { recto },
      )
      const runOf = (g: PageGroup) => runs.find((r) => r.group === g)!
      const nameOf = (pp: Prepared | undefined) => (pp?.title ? headingName(pp.title) : { text: pp?.genTitle ?? '' })
      // 续表：续页顶上（表头前空出的那一行）写表题（档案 表题/内容 slot continued），画在叠加层上。
      // 基线 = 续页上重复表头的首行基线 − 第一页上表题末行到表头首行的距离
      const contAt = new Map<string, { text: string; baseline: number }[]>()
      if (spec.tableContinued)
        for (const r of [frontRun, mainRun]) {
          if (!r) continue
          r.items.forEach((it, k) => {
            if (!it.cls?.split(' ').includes(CONT_CLASS)) return
            // 表有单位行时，表题和表之间还隔着一项“单位”；向前找最近的表题。
            const cap = [...r.items.slice(0, k)].reverse().find((x) => x.part === '表题')
            const te = r.entries[k]
            const capIndex = cap ? r.items.indexOf(cap) : -1
            const ce = capIndex >= 0 ? r.entries[capIndex] : undefined
            if (cap?.part !== '表题' || !te || !ce?.segments.length || te.segments.length < 2) return
            const d = te.segments[0]!.baselines[0]! - ce.segments.at(-1)!.baselines.at(-1)!
            const text = continuedCaption(spec.tableContinued!, cap.texts.map((x) => x.text).join(''))
            for (const sg of te.segments.slice(1)) {
              const key = `${r.group}:${sg.page}`
              contAt.set(key, [...(contAt.get(key) ?? []), { text, baseline: Math.round((sg.baselines[0]! - d) * 1000) / 1000 }])
            }
          })
        }
      // 页眉的固定文字可以引 Doc.meta（“××大学{degreeLevel|硕士}学位论文”）；没给值、用了档案写的默认时提醒一次；残留占位词清掉并记入 review
      const notedHeaderIssues = new Set<string>()
      const headerFill = (text: string, page: number) => {
        const f = fillTemplate(text, doc.meta)
        for (const [k, d] of f.defaulted) {
          const w = `页眉“${text}”：文档没有给 meta.${k}${k === 'degreeLevel' ? '（学位层次）' : ''}，按档案的默认写“${d}”`
          if (!warnings.includes(w)) warnings.push(w)
        }
        for (const k of f.missing) {
          const w = `页眉“${text}”：文档没有给 meta.${k}，这一处空着`
          if (!warnings.includes(w)) warnings.push(w)
        }
        const cleaned = resolvePlaceholders(f.text, doc.meta)
        for (const u of cleaned.unresolved) {
          const key = `ph:${u}`
          if (!notedHeaderIssues.has(key)) {
            notedHeaderIssues.add(key)
            const what = `页眉模板含占位词「${u}」，文档元数据未提供对应值，已留空，请核对页眉内容`
            review.push({ page, where: '页眉', what })
            warnings.push(`第 ${page} 页 页眉：${what}`)
          }
        }
        return cleaned.text
      }
      // 封面声明这一段：档案的起始规则点名了的部分（如“承诺书（声明）”）也排页眉、页码，位置和页码格式同前置部分；
      // 页码从这一段里第一个编号的页起编，前置部分接着往下编（规则“前置部分用罗马数字单独编连续码，封面不编”）。
      // 前置部分内部若前几页不编页码（如目录在前且目录不编页码），从前置部分第一个编页码的页起算 I。
      const pn = furniture.pagenum
      const kindOf = (s: (typeof slots)[number]) => runOf(s.group).parts[s.part]?.part.kind
      const coverSlots = slots.filter((s) => s.group === 'cover')
      const named = (on: Presence | undefined, kind: PartKind | undefined) => !!on && kind !== undefined && on.kinds.includes(kind) && !on.except?.includes(kind)
      const firstNumbered = coverSlots.findIndex((s) => s.source !== undefined && named(pn?.on, kindOf(s)))
      const lead = firstNumbered < 0 ? 0 : coverSlots.length - firstNumbered
      // 自动插入的空白页（s.source === undefined）：只有档案明确对章节/部分设定了 odd-page 起始规则，
      // 且该空白页的逻辑奇偶与物理页奇偶一致时，才按范文惯例编页码和印页眉；否则（如仅因双面主体页垫出的过渡空白页，或物理/逻辑奇偶错位的空白页）真正留白。
      const NON_PART_START: ReadonlySet<PartName> = new Set(['封面', '题名页', '声明页', '页眉', '页码', '页脚', '脚注'])
      const hasPartOddStart = profile.items.some(
        (it) => !NON_PART_START.has(it.part) && it.prop === '起始规则' && (it.value === 'odd-page' || it.value === 'odd'),
      )
      const shouldDecorateBlank = (s: (typeof slots)[number], seq: number): boolean =>
        s.group !== 'cover' &&
        hasPartOddStart &&
        s.page % 2 === seq % 2 &&
        s.page % 2 === (s.seq + (s.group === 'front' ? lead : 0)) % 2
      const frontSlots = slots.filter((s) => s.group === 'front')
      const frontSeqMap = new Map<number, number>()
      if (pn) {
        let fSeq = lead
        let started = lead > 0
        for (let i = 0; i < frontSlots.length; i++) {
          const fs = frontSlots[i]!
          const fk = kindOf(fs)
          const nextSeq = fSeq + 1
          const numbered =
            fs.source !== undefined
              ? presentOn(pn.on, 'front', fk)
              : started && presentOn(pn.on, 'front', undefined) && shouldDecorateBlank(fs, nextSeq)
          if (numbered) {
            started = true
            fSeq = nextSeq
            frontSeqMap.set(fs.page, fSeq)
          }
        }
      }
      const seqOf = (s: (typeof slots)[number]): number | undefined =>
        s.group === 'cover'
          ? (firstNumbered >= 0 && coverSlots.indexOf(s) >= firstNumbered ? coverSlots.indexOf(s) - firstNumbered + 1 : undefined)
          : s.group === 'front'
            ? (frontSeqMap.get(s.page) ?? s.seq + lead)
            : s.seq
      const decor: PageDecor[] = slots
        .filter((s) => {
          if (s.group === 'cover') return s.source !== undefined && (named(h?.on, kindOf(s)) || named(pn?.on, kindOf(s)))
          if (s.source === undefined) return shouldDecorateBlank(s, seqOf(s) ?? s.seq)
          return true
        })
        .map((s) => {
          const pp = runOf(s.group).parts[s.part]
          const kind = pp?.part.kind
          // 封面声明这一段里排页眉页码的页，位置、页码格式按前置部分
          const group: 'front' | 'main' = s.group === 'main' ? 'main' : 'front'
          const seq = seqOf(s) ?? s.seq
          // 页眉：哪些段、部分有页眉按档案（页眉/起始规则）；左、中、右各位置的内容按奇偶页（页码的奇偶）
          const withHeader = !!h && presentOn(h.on, s.group, kind)
          const header: HeaderPiece[] = []
          if (h && withHeader)
            for (const pos of HEADER_POS) {
              const c = h.pieces[pos]
              const src = c ? (seq % 2 === 1 ? c.odd : c.even) : 'none'
              if (src === 'title' && !doc.meta.title?.trim() && !notedHeaderIssues.has(`missing-title:${s.page}`)) {
                notedHeaderIssues.add(`missing-title:${s.page}`)
                const what = '页眉要求印论文题目，但原稿封面上未认出题目，页眉已留空（未用文件名代替），请补充论文题目'
                review.push({ page: s.page, where: '页眉', what })
                warnings.push(`第 ${s.page} 页 页眉：${what}`)
              }
              const headerTitle = (doc.meta.title ?? '').split('\n')[0]?.trim() ?? ''
              const v = src === 'part' ? nameOf(pp) : src === 'title' ? { text: headerTitle } : src === 'none' ? undefined : { text: headerFill(src.text, s.page) }
              if (v && (`${v.label ?? ''}${v.text}`).trim()) header.push({ pos, ...v })
            }
          const number = pn && presentOn(pn.on, s.group, kind) && (s.group !== 'front' ? seqOf(s) !== undefined : frontSeqMap.has(s.page)) ? formatPageNumber(seq, fmt[group]) : undefined
          // 页码的对齐：按本段逻辑页序号（与页眉奇偶一致），前置部分单独约定了居中的按前置排
          const align = pn ? numberAlign(pn, seq, group) : undefined
          const texts = contAt.get(`${s.group}:${s.source}`)
          return {
            page: s.page,
            group,
            ...(header.length ? { header } : {}),
            ...(texts ? { texts } : {}),
            ...(number ? { number, ...(align && align !== pn!.align ? { numberAlign: align } : {}) } : {}),
            // 封面、声明页以及无页眉文字的页不画页眉横线，杜绝封面顶部误渗页眉底线
            rule: withHeader && s.group !== 'cover' && kind !== 'declaration' && header.length > 0,
          }
        })

      // 页眉页码叠上去
      const geometry = { paper: spec.paper, left: spec.left, right: spec.right }
      const capStyle = spec.styles.get('表题')
      const overlayFurniture = contAt.size && capStyle ? { ...furniture, caption: { cjk: capStyle.cjk, ...(capStyle.latin ? { latin: capStyle.latin } : {}), size: capStyle.size, align: capStyle.align, baseline: 0, bold: capStyle.bold } } : furniture
      const ov = await printOverlay(decor, overlayFurniture, geometry, opts.fonts, printer, workDir)
      if (ov && !ov.converged) warnings.push('页眉页码的位置校准没有收敛，偏差见 furniture.residuals')
      // 页眉、页码、续表题在叠加层上没认出来（太长折了行、左右两段叠在一起、缺字）：照样叠上去，要人看
      for (const m of ov?.missing ?? []) {
        const x: ReviewItem = { page: m.page, where: m.what, what: `「${[...m.text].slice(0, 30).join('')}${[...m.text].length > 30 ? '…' : ''}」没有排成一行（太长折了行、和同一行的另一段叠在一起，或缺字），要人看一下` }
        review.push(x)
        warnings.push(`第 ${x.page} 页 ${x.where}：${x.what}`)
      }
      const pdf = await assemble(new Map(runs.map((r) => [r.group, r.pdf])), slots, decor, ov?.pdf, furniture, geometry)

      // 在成品上对照文字：去掉页眉、页码、生成的目录行
      const pages = await extractLines(pdf)
      const physOf = new Map(slots.filter((s) => s.source !== undefined).map((s) => [`${s.group}:${s.source}`, s.page]))
      const genSegs = new Map<string, FlowSegment[]>()
      const genAt = new Set<string>()
      for (const g of cv?.generated ?? []) genAt.add(`${physOf.get(`cover:${g.page}`)}@${g.baseline}`)
      for (const r of runs)
        for (const hit of r.hits) {
          genSegs.set(hit.id, hit.segments.map((sg) => ({ ...sg, page: physOf.get(`${r.group}:${sg.page}`)! })))
          for (const l of hit.lines) genAt.add(`${physOf.get(`${r.group}:${l.page}`)}@${l.baseline}`)
        }
      const decorOf = new Map(decor.map((d) => [d.page, d]))
      const lost: string[] = []
      // 叠加层上没认出来的页眉页码（见上）：这几页上凡是叠加层印上去的行都去掉（按基线和文字），不算正文流
      const ovMiss = new Set((ov?.missing ?? []).map((m) => m.page))
      const ovLines = new Set<string>()
      if (ov && ovMiss.size) {
        const op = await extractLines(ov.pdf)
        decor.forEach((d, i) => {
          if (ovMiss.has(d.page)) for (const l of op[i]?.lines ?? []) ovLines.add(`${d.page}@${l.baseline}@${normText(l.text)}`)
        })
      }
      const bodyPages = pages.map((pg) => {
        let lines = pg.lines.filter((l) => !genAt.has(`${pg.page}@${l.baseline}`) && !ovLines.has(`${pg.page}@${l.baseline}@${normText(l.text)}`))
        if (ovMiss.has(pg.page)) return { ...pg, lines }
        const d = decorOf.get(pg.page)
        const drop = (what: string, baseline: number, text: string) => {
          const i = lines.findIndex((l) => Math.abs(l.baseline - baseline) <= 0.05 && normText(l.text) === normText(text))
          if (i < 0) lost.push(`第 ${pg.page} 页的${what}`)
          else lines = lines.filter((_, k) => k !== i)
        }
        const at = d ? furnitureOf(furniture, d.group ?? 'main') : {}
        if (d?.header && headerText(d.header)) {
          // 页眉分几段时量出来多半是拼成的一行；量测把它们分开时逐段去掉
          const whole = lines.some((l) => Math.abs(l.baseline - at.header!) <= 0.05 && normText(l.text) === normText(headerText(d.header!)))
          if (whole) drop('页眉', at.header!, headerText(d.header))
          else for (const x of d.header) if (`${x.label ?? ''}${x.text}`) drop('页眉', at.header!, `${x.label ?? ''}${x.text}`)
        }
        if (d?.number) drop('页码', at.number!, d.number)
        for (const t of d?.texts ?? []) drop('续表的表题', t.baseline, t.text)
        return { ...pg, lines }
      })
      if (lost.length) warnings.push(`成品上没找到：${lost.join('、')}`)
      const genMissing = runs.flatMap((r) => r.genMissing)
      if (genMissing.length) warnings.push(`这些目录行没在 PDF 里认出来：${genMissing.join('、')}`)
      const items = runs.flatMap((r) => r.items)
      // 正文流的对照不含封面声明这一段（定版页在 runCover 里自己对照过）：这一段的页当空页，它的元素用定版页上量的位置
      const coverPages = new Set(slots.filter((s) => s.group === 'cover').map((s) => s.page))
      const flowItems = runs.filter((r) => r.group !== 'cover').flatMap((r) => r.items)
      const flowPages = bodyPages.map((pg) => (coverPages.has(pg.page) ? { ...pg, lines: [] } : pg))
      const images = flowItems.some((it) => it.box) ? (await extractImages(pdf)).filter((im) => !coverPages.has(im.page)) : []
      const al: AlignResult = alignBody(flowItems, flowPages, images, spec)
      if (al.missingBoxes.length) warnings.push(`有图没在 PDF 里找到：${al.missingBoxes.join('、')}`)
      const coverEntries = (cv?.entries ?? []).map((e) => ({ ...e, segments: e.segments.map((sg) => ({ ...sg, page: physOf.get(`cover:${sg.page}`)! })) }))
      const map = [...coverEntries, ...al.entries.map((e) => (genSegs.has(e.id) ? { ...e, segments: genSegs.get(e.id)! } : e))]
      for (const x of cv?.review ?? []) review.push({ ...x, ...(x.page !== undefined ? { page: physOf.get(`cover:${x.page}`)! } : {}) })
      // 图题、表题旁边没有图表（装配保留成单独的一段）：按图题、表题的格式排了，列出来
      for (const x of orphanNotes(flowItems, map)) {
        review.push(x)
        warnings.push(`第 ${x.page ?? '?'} 页 ${x.where}：${x.what}`)
      }
      // 未升格的段首加粗短词同行接排起段簇：提示人工复核是否应改用独立成行的次一级标题
      const unpromotedRunIn = detectRunInHeadings({ ...ordered, parts: main })
      for (const cluster of unpromotedRunIn.clusters) {
        const firstId = cluster.hits[0]?.blockId
        const page = firstId ? map.find((e) => e.id === firstId)?.segments[0]?.page : undefined
        const where = cluster.parentTitle ? `正文（${[...cluster.parentTitle].slice(0, 16).join('')}）` : '正文'
        const examples = cluster.hits
          .slice(0, 3)
          .map((h) => `「${h.headText}」`)
          .join('、')
        const advice =
          cluster.parentLevel === 4
            ? '当前已在四级标题下，建议改为带括号序号的独立行或直接融入正文叙述'
            : '学位论文通常建议改用独立成行的次一级标题'
        const what = `这一处有 ${cluster.hits.length} 段以加粗短词（如${examples}${cluster.hits.length > 3 ? '等' : ''}）同行接排起段，${advice}`
        const item: ReviewItem = { ...(page !== undefined ? { page } : {}), where, what }
        review.push(item)
        warnings.push(`${page !== undefined ? `第 ${page} 页 ` : ''}${where}：${what}`)
      }
      // 表格单元格里排不出来的图片（WMF 这类）：列成要人看的事
      const tablePage = new Map(map.map((e) => [e.id, e.segments[0]?.page]))
      for (const x of cellImageNotes({ ...ordered, parts: [...front, ...main] })) {
        const page = tablePage.get(x.table)
        const item: ReviewItem = { ...(page !== undefined ? { page } : {}), where: `表 ${x.table}`, what: x.what }
        review.push(item)
        warnings.push(`${page !== undefined ? `第 ${page} 页 ` : ''}${item.where}：${x.what}`)
      }
      // 排不出来的字（排前换成占位字的、PDF 里是 U+0000 的）：逐处列进 review；没照排的块里的不算
      const skipped = new Set([...leftOut.map((x) => x.id), ...originalToc.map((x) => x.block.id)])
      const unrendered = unrenderedOf(
        glyphs.holes.filter((h) => !skipped.has(h.block)),
        al,
        map,
      )
      for (const x of unrendered) {
        const what =
          `「${x.char}」${x.code}${x.font ? `（原稿字体 ${x.font}）` : ''}` +
          (x.how === 'placeholder' ? `档案的字体、字体表和本机已装的字体里都没有这个字，成品里排成了“${glyphs.placeholder}”` : '排不出来（PDF 里这个字没有字形）') +
          '；要换个写法，或装上有这个字的字体再排'
        const item: ReviewItem = { ...(x.page !== undefined ? { page: x.page } : {}), where: `块 ${x.id}`, what }
        review.push(item)
        warnings.push(`${x.page !== undefined ? `第 ${x.page} 页 ` : ''}${item.where}：${what}`)
      }
      const foundFallbacks = flowFallbacks(items, spec.styles, opts.fonts, spec.signature)
      if (coverPlan) {
        for (const [ch, x] of fixedFallbacks(coverPlan.boxes, opts.fonts)) if (!foundFallbacks.has(ch)) foundFallbacks.set(ch, x)
      }
      const furnitureTexts: { text: string; style: { cjk: string; latin?: string } }[] = []
      for (const d of decor) {
        if (d.header && furniture.header) for (const x of d.header) furnitureTexts.push({ text: `${x.label ?? ''}${x.text}`, style: furniture.header })
        if (d.number && furniture.pagenum) furnitureTexts.push({ text: d.number, style: furniture.pagenum })
        if (d.texts && overlayFurniture.caption) for (const x of d.texts) furnitureTexts.push({ text: x.text, style: overlayFurniture.caption })
      }
      for (const [ch, x] of furnitureFallbacks(furnitureTexts, opts.fonts)) if (!foundFallbacks.has(ch)) foundFallbacks.set(ch, x)
      const fb = fallbackWarning(foundFallbacks)
      if (fb) warnings.push(fb)
      const stray = strayFonts(pages, opts.fonts)
      if (stray.length) warnings.push(`有字用了字体表以外的字体（档案的字体缺字，浏览器拿系统字体补）：${stray.map((x) => `${x.font}「${x.text}」`).join('；')}`)

      const pageTable: PageInfo[] = slots.map((s) => {
        const pp = runOf(s.group).parts[s.part]
        const d = decorOf.get(s.page)
        return {
          page: s.page,
          group: s.group,
          blank: s.source === undefined,
          ...(d?.number ? { number: d.number } : {}),
          ...(pp ? { part: pp.part.id, kind: pp.part.kind } : {}),
          ...(d?.header && headerText(d.header) ? { header: headerText(d.header) } : {}),
        }
      })
      for (const x of abstractOverflowNotes(runs, map, pageTable, profile)) {
        review.push(x)
        warnings.push(`第 ${x.page} 页 ${x.where}：${x.what}`)
      }
      const target = new Map(map.map((e) => [e.id, e.segments[0]?.page]))
      const toc: TocLine[] = []
      for (const lang of ['zh', 'en'] as const) {
        if (!frontRun || !fp.some((x) => x.toc === lang)) continue
        for (const e of entries[lang]) {
          const id = tocItemId(lang, e.id)
          const seg = genSegs.get(id)?.at(-1)
          const hit = frontRun.hits.find((x) => x.id === id)
          const page = pageLabel.get(e.id) ?? '?'
          const t = target.get(e.id)
          toc.push({
            lang,
            id: e.id,
            level: e.level,
            text: `${e.label ?? ''}${e.text}`,
            page,
            ...(t !== undefined ? { target: t } : {}),
            ...(seg ? { at: { page: seg.page, baseline: seg.baselines.at(-1)! } } : {}),
            dots: hit ? dotCount(hit, { id, text: `${e.label ?? ''}${e.text}`, page }) : 0,
          })
        }
      }
      return {
        pdf,
        map,
        pages,
        calibration,
        text: { same: sameText({ ...ordered, parts: [...front, ...main] }, flowItems, al) && !unrendered.length, unmatched: al.unmatched, missing: al.missing, replacements, ...(unrendered.length ? { unrendered } : {}) },
        html: mainRun?.html ?? frontRun?.html ?? '',
        spec,
        warnings,
        pageTable,
        toc,
        furniture: { residuals: ov?.residuals ?? [], converged: ov?.converged ?? true },
        ...(tocCal ? { tocCalibration: tocCal } : {}),
        ...(cv ? { cover: { residuals: cv.residuals, converged: cv.converged, rounds: cv.rounds } } : {}),
        leftOut,
        review,
      }
    }, opts.printer)
  } finally {
    if (own) fs.rmSync(workDir, { recursive: true, force: true })
  }
}

function prepare(p: Part, profile: Profile): Prepared {
  const title = partTitle(p)
  const toc: Lang | undefined = p.kind === 'toc' ? 'zh' : p.kind === 'toc-en' ? 'en' : undefined
  const font = p.kind === 'abstract-en' ? titleFontItem(profile, '英文摘要').item : p.kind === 'toc-en' ? titleFontItem(profile, '英文目录').item : undefined
  const restyle = restyleOf(p, profile)
  const pos = title ? titlePosition(profile, p.kind) : undefined
  const tp = TITLE_PART[p.kind]
  const al = tp ? findItem(profile, tp, '对齐', { slot: 'title' })?.value : undefined
  const titleLook = tp ? titleLookOf(profile, tp, !!font) : undefined
  const out: Prepared = {
    part: shiftAppendix(p),
    ...(title ? { title } : {}),
    ...(toc ? { toc } : {}),
    ...(typeof font?.value === 'string' ? { titleFont: font.value } : {}),
    ...(restyle ? { restyle } : {}),
    ...(pos !== undefined ? { titlePosition: pos } : {}),
    ...((ALIGNS as readonly unknown[]).includes(al) ? { titleAlign: al as Align } : {}),
    ...(titleLook ? { titleLook } : {}),
  }
  if (toc && !title) {
    const slotted = findItem(profile, toc === 'zh' ? '目录' : '英文目录', '内容', { slot: 'title' })?.value
    const plain = findItem(profile, toc === 'zh' ? '目录' : '英文目录', '内容')?.value
    const pick = [slotted, plain].find(
      (v): v is string => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 16 && !/[的及与和页码章节示明至少]/.test(v),
    )
    out.genTitle = pick?.trim() ?? (toc === 'zh' ? '目录' : 'Contents')
  }
  return out
}

const ABSTRACT_SINGLE_PAGE_RE =
  /(?:[一1]\s*页(?:之?内|为限|以内)|不超[过出]\s*[一1]\s*页|控制在?\s*[一1]\s*页|同\s*一?\s*页(?:之?内)?)/
const ABSTRACT_SINGLE_PAGE_NEG_RE = /(?:不限|不必|无需|不要求)[^。；，,\n]{0,6}(?:[一1]\s*页|同\s*一?\s*页)/

/** 判断档案是否对指定摘要（或关键词）提出置于一页内 / 同页的要求（检查 profile.items 的 value / say）。 */
export function wantsAbstractSinglePage(profile: Profile, kind: 'abstract-zh' | 'abstract-en'): boolean {
  const ownPart: PartName = kind === 'abstract-zh' ? '中文摘要' : '英文摘要'
  const otherPart: PartName = kind === 'abstract-zh' ? '英文摘要' : '中文摘要'
  let matched = false
  for (const it of profile.items) {
    const sayVal = `${it.say ?? ''} ${typeof it.value === 'string' ? it.value : ''}`
    if (!ABSTRACT_SINGLE_PAGE_RE.test(sayVal) || ABSTRACT_SINGLE_PAGE_NEG_RE.test(sayVal)) continue
    if (it.part === ownPart || it.part === '关键词') {
      noteItemUse(it)
      matched = true
      continue
    }
    if (it.part === otherPart || it.part === '全文' || it.part === '其他') {
      const mentionsThis =
        kind === 'abstract-zh'
          ? /中文摘要|中[、和及与]?英文摘要/.test(sayVal)
          : /英文摘要|外文摘要|abstract|中[、和及与]?英文摘要/i.test(sayVal)
      if (mentionsThis) {
        noteItemUse(it)
        matched = true
      }
    }
  }
  return matched
}

const KW_PREFIX_RE = /^(?:关键词|关键字|Key\s*words?)\s*[：:]/i

/** 检查中英文摘要与关键词是否违反“一页内”要求或出现关键词单独落到下一页的孤页现象。 */
function abstractOverflowNotes(
  runs: readonly GroupRun[],
  map: readonly FlowEntry[],
  pageTable: readonly PageInfo[],
  profile: Profile,
): ReviewItem[] {
  const blankPages = new Set(pageTable.filter((p) => p.blank).map((p) => p.page))
  const entryById = new Map(map.map((e) => [e.id, e]))
  const out: ReviewItem[] = []
  for (const r of runs) {
    if (r.group === 'cover') continue
    r.parts.forEach((pp, partIdx) => {
      const kind = pp.part.kind
      if (kind !== 'abstract-zh' && kind !== 'abstract-en') return
      const kwIds = new Set(
        pp.part.blocks
          .filter((b) => b.kind === 'keywords' || (b.kind === 'paragraph' && KW_PREFIX_RE.test(inlineText(b.content).trim())))
          .map((b) => b.id),
      )
      const allPages = new Set<number>()
      const kwPages = new Set<number>()
      const nonKwPages = new Set<number>()
      r.items.forEach((it, idx) => {
        if (r.itemPart[idx] !== partIdx || it.foot) return
        const entry = entryById.get(it.id)
        for (const sg of entry?.segments ?? []) {
          if (!sg.baselines.length || blankPages.has(sg.page)) continue
          allPages.add(sg.page)
          if (kwIds.has(it.id)) kwPages.add(sg.page)
          else nonKwPages.add(sg.page)
        }
      })
      const pages = [...allPages].sort((a, b) => a - b)
      if (pages.length < 2) return
      const lastPage = pages.at(-1)!
      const orphanKw = kwPages.has(lastPage) && !nonKwPages.has(lastPage)
      const singlePageRule = wantsAbstractSinglePage(profile, kind)
      if (!singlePageRule && !orphanKw) return
      const where = kind === 'abstract-zh' ? '中文摘要' : '英文摘要'
      const kwName = kind === 'abstract-zh' ? '关键词' : '英文关键词'
      const page = orphanKw && !singlePageRule ? lastPage : pages[1]!
      const what = orphanKw
        ? singlePageRule
          ? `${where}与${kwName}排成了${pages.length}页（${kwName}单独落到了第${lastPage}页），规范要求置于一页内，建议精简摘要字数以置入一页内`
          : `${where}与${kwName}排成了${pages.length}页，${kwName}单独落到了第${lastPage}页，建议精简摘要字数以置入一页内`
        : `${where}${kwPages.size ? `与${kwName}` : ''}排成了${pages.length}页，规范要求置于一页内，建议精简摘要字数以置入一页内`
      out.push({ page, where, what })
    })
  }
  return out
}

/** 摘要、关键词按正文的样式排；档案给它们写了和正文不同的字体字号时，报出来。 */
function abstractWarnings(doc: Doc, profile: Profile, spec: LayoutSpec): string[] {
  const body = spec.styles.get('正文')!
  const out: string[] = []
  const check = (part: PartName) => {
    const f = findItem(profile, part, '字体')
    const s = findItem(profile, part, '字号')
    const size = s ? itemSizePt(s) : undefined
    if (typeof f?.value === 'string' && f.value !== body.cjk) out.push(`${part}要求${f.value}，这一版按正文的${body.cjk}排`)
    if (size !== undefined && size !== body.size) out.push(`${part}要求 ${size} 磅字，这一版按正文的 ${body.size} 磅排`)
  }
  // 摘要用了自己的样式（parts/abstract.ts）时不用报
  const plain = doc.parts.filter((p) => !restyleOf(p, profile))
  const kinds = new Set(plain.map((p) => p.kind))
  if (kinds.has('abstract-zh')) check('中文摘要')
  if (kinds.has('abstract-en')) check('英文摘要')
  if (plain.some((p) => p.blocks.some((b) => b.kind === 'keywords'))) check('关键词')
  return out
}

/** 部分标题自己的样子：slot 为 title 的字体、西文字体（英文摘要、英文目录的西文字体另由 titleFont 管）、字号、加粗。一项都没写返回 undefined。 */
function titleLookOf(profile: Profile, part: PartName, latinElsewhere: boolean): Prepared['titleLook'] {
  const font = findItem(profile, part, '字体', { slot: 'title' })?.value
  const latin = latinElsewhere ? undefined : findItem(profile, part, '西文字体', { slot: 'title' })?.value
  const sizeIt = findItem(profile, part, '字号', { slot: 'title' })
  const size = sizeIt ? itemSizePt(sizeIt) : undefined
  const bold = findItem(profile, part, '加粗', { slot: 'title' })?.value
  const out: NonNullable<Prepared['titleLook']> = {
    ...(typeof font === 'string' && font ? { cjk: font } : {}),
    ...(typeof latin === 'string' && latin ? { latin } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(typeof bold === 'boolean' ? { bold } : {}),
  }
  return Object.keys(out).length ? out : undefined
}

/** 档案里写的字体名对到字体表里的名字（“SimSun”“楷体_GB2312”这类写法认成表里的宋体、楷体）；对不上返回 undefined。 */
function tableFont(fonts: FontTable, name: string): string | undefined {
  if (fonts[name]) return name
  const n = name.replace(/[\s_-]/g, '').toLowerCase()
  return Object.keys(fonts).find((k) => [k, ...(FONT_ALIASES[k] ?? [])].some((a) => n.includes(a.replace(/[\s_-]/g, '').toLowerCase())))
}

const titleClass = (kind: PartKind) => `nlfm-tf-${kind}`

/**
 * 部分标题换字体、字号、加粗（英文摘要、英文目录的西文字体；slot 为 title 的项）：包一层 line-height 为 0 的 span，
 * 行框还是章标题的，基线位置不变（章标题的位置已校准）。字体表里没有的字体不换，报一句。
 */
function titleFontCss(parts: readonly Prepared[], spec: LayoutSpec, fonts: FontTable, warn: (s: string) => void = () => {}): string {
  const h1 = spec.styles.get('一级标题')
  const want = parts.filter((p) => (p.titleFont || p.titleLook) && (p.title || p.genTitle))
  if (!h1 || !want.length) return ''
  const faces = new Faces(fonts, 'tf')
  const pick = (p: Prepared, name: string | undefined) => {
    if (!name) return undefined
    const got = tableFont(fonts, name)
    if (!got) warn(`${TITLE_PART[p.part.kind] ?? p.part.kind}的标题要用“${name}”，字体表里没有，按章标题的字体排`)
    return got
  }
  const rules = want.map((p) => {
    const cjk = pick(p, p.titleLook?.cjk)
    const latin = p.titleFont ?? pick(p, p.titleLook?.latin)
    const decl = [
      ...(p.titleFont || cjk || latin ? [`font-family:${faces.stack(cjk ?? h1.cjk, latin ?? (p.titleFont ? undefined : h1.latin))}`] : []),
      ...(p.titleLook?.size !== undefined ? [`font-size:${Math.round(p.titleLook.size * U * 1000) / 1000}px`] : []),
      ...(p.titleLook?.bold !== undefined ? [`font-weight:${p.titleLook.bold ? 700 : 400}`] : []),
      'line-height:0',
    ]
    return `.${titleClass(p.part.kind)}{${decl.join(';')}}`
  })
  return `${faces}\n${[...new Set(rules)].join('\n')}`
}

const shiftClass = (kind: PartKind) => `nlfm-pos-${kind}`
const alignClass = (kind: PartKind) => `nlfm-al-${kind}`

/** 不编号的标题（目次、摘要……）的对齐和章标题不同时：只改这一个标题的 text-align（基线不动）。 */
function titleAlignCss(parts: readonly Prepared[]): string {
  return [...new Set(parts.filter((p) => p.titleAlign).map((p) => `.p-h1.${alignClass(p.part.kind)}{text-align:${p.titleAlign};text-indent:0}`))].join('\n')
}

/** 摘要标题的位置和章标题不同时：上边距按章标题实际校准后的基线位置补偿，避免两次取整叠出 >0.06pt 偏差。 */
function titleShiftCss(parts: readonly Prepared[], spec: LayoutSpec, params: CssParams, residuals: readonly Residual[] = []): string {
  const h1 = spec.styles.get('一级标题')
  if (h1?.position === undefined) return ''
  const h1Actual = residuals.find((r) => r.what === 'pos 一级标题')?.measured ?? h1.position
  return parts
    .filter((p) => p.title && p.titlePosition !== undefined && p.titlePosition !== h1.position)
    .map((p) => `.p-h1.${shiftClass(p.part.kind)}{padding-top:${(params.padTop['一级标题'] ?? 0) + Math.round((p.titlePosition! - h1Actual) * U)}px}`)
    .join('\n')
}

const flowOf = (part: Part, spec: LayoutSpec): StyledItem[] => buildFlow({ version: 1, meta: {}, parts: [part] }, spec, RENDERERS, inlineHtml)

const lineAt = (pages: readonly PageLines[]) => (u: { page: number; baseline: number; text: string }) =>
  pages[u.page - 1]?.lines.find((l) => l.baseline === u.baseline && l.text === u.text)

/** 排一段（前置部分或正文部分）：流项 → PDF → 对照；生成的目录行另外认。 */
async function runGroup(env: Env, group: PageGroup, name: string, parts: Prepared[], css: string, toc?: TocInput): Promise<GroupRun> {
  const items: StyledItem[] = []
  const itemPart: number[] = []
  const gen: Generated[] = []
  parts.forEach((pp, k) => {
    let out = flowOf(pp.part, env.spec)
    if (pp.toc && toc) {
      let head: StyledItem[] = []
      if (pp.title) [head, out] = [out.slice(0, 1), out.slice(1)]
      else if (pp.genTitle) {
        const t: Heading = { kind: 'heading', id: `${pp.part.id}~title`, level: 1, content: [{ t: 'text', text: pp.genTitle }] }
        head = flowOf({ ...pp.part, blocks: [t] }, env.spec).map((x) => ({ ...x, texts: [] }))
        gen.push({ id: t.id, text: pp.genTitle })
      }
      const lang = pp.toc
      const lines = toc.entries[lang].map((e) => {
        const page = toc.pageLabel.get(e.id) ?? '?'
        const it = tocItem(lang, e, page, toc.dots.get(tocItemId(lang, e.id)) ?? 0)
        gen.push({ id: it.id, text: `${e.label ?? ''}${e.text}`, page })
        return it
      })
      out = [...head, ...lines, ...out]
    }
    if (pp.titleFont || pp.titleLook) {
      const ids = [pp.title?.id, `${pp.part.id}~title`]
      out = out.map((x) => (x.part === '一级标题' && ids.includes(x.id) ? { ...x, inner: `<span class="${titleClass(pp.part.kind)}">${x.inner}</span>` } : x))
    }
    if (pp.restyle) {
      const to = pp.restyle
      out = out.map((x) => (to[x.id] ? { ...x, part: to[x.id]! } : x))
    }
    // restyle 把摘要各段从“正文”改成“中文摘要/英文摘要”之后再标一次续排（否则中文摘要写了另起页时每一段都会另起页）
    markContinuedStarts(out, env.spec)
    if (pp.titlePosition !== undefined && pp.title) {
      const id = pp.title.id
      out = out.map((x) => (x.id === id ? { ...x, cls: [x.cls, shiftClass(pp.part.kind)].filter(Boolean).join(' ') } : x))
    }
    if (pp.titleAlign) {
      const ids = [pp.title?.id, `${pp.part.id}~title`]
      out = out.map((x) => (x.part === '一级标题' && ids.includes(x.id) ? { ...x, cls: [x.cls, alignClass(pp.part.kind)].filter(Boolean).join(' ') } : x))
    }
    items.push(...out)
    itemPart.push(...out.map(() => k))
  })
  const { html, pdf, pages, images, warnings: notes } = await printBody({ items, ...env, name, extraCss: css })
  for (const w of notes) env.warn?.(w)
  const al = alignBody(items, pages, images, env.spec)
  const m = matchGenerated(gen, al.unmatched.map(lineAt(pages)).filter((l): l is Line => !!l))
  const hitOf = new Map(m.hits.map((x) => [x.id, x]))
  const entries = al.entries.map((e) => (hitOf.has(e.id) ? { ...e, segments: hitOf.get(e.id)!.segments } : e))
  return { group, parts, items, itemPart, html, pdf, pages, entries, hits: m.hits, gen, genMissing: m.missing }
}

/** 一段里各部分从第几页开始、要不要从奇数页开始（先看该部分自己的起始规则，没写才看它第一项的样式）。 */
function layoutOf(r: GroupRun, spec: LayoutSpec, profile: Profile): GroupLayout {
  return {
    group: r.group,
    pages: r.pages.length,
    parts: r.parts.map((pp, k) => {
      const first = r.itemPart.indexOf(k)
      const shown = r.entries.findIndex((e, j) => r.itemPart[j] === k && e.segments.length)
      const ownPart = TITLE_PART[pp.part.kind]
      const ownStart = ownPart ? findItem(profile, ownPart, '起始规则')?.value : undefined
      const odd =
        ownStart === 'odd-page' || ownStart === 'odd'
          ? true
          : ownStart === 'page' || ownStart === 'new-page' || ownStart === 'any'
            ? false
            : first >= 0 && startsPage(r.items[first]!, spec) && spec.styles.get(r.items[first]!.part)?.start === 'odd-page'
      return {
        ...(shown >= 0 ? { start: r.entries[shown]!.segments[0]!.page } : {}),
        odd,
      }
    }),
  }
}

const tocCache = new Map<string, TocCalibration>()
const MAX_TOC_ROUNDS = 6

/**
 * 目录校准页对不上时按真实原因报（P13：以前一律说“多半是字体问题”，实际是档案里目录第一条的位置在目录标题上面，第一条被顶进标题那一行）。
 * 依次查：标题到第一条的距离不到一个条目字号（档案的几何数值不成立）；条目排到了第二页（放不下）；标题或条目没认出来（缺字或字体）。
 */
function tocCalibrationError(style: TocStyle, title: number | undefined, m: { missing: readonly string[]; hits: readonly { segments: readonly { page: number }[] }[] }): string {
  const size = style.strut.size
  if (style.firstGap < 0.8 * size)
    return `目录的几何数值不成立：目录第一条的基线离目录标题的基线只有 ${Math.round(style.firstGap * 100) / 100} 磅（目录/位置 − 一级标题/位置），不到一个条目字号（${size} 磅），第一条被顶进了标题那一行；目录/位置要在一级标题/位置下面至少一行`
  if (m.hits.some((x) => x.segments.length !== 1 || x.segments[0]!.page !== 1))
    return '目录校准页的条目排到了第二页：一页放不下标题和几级条目（目录的行距、条目间距或页边距太大）'
  if (title === undefined) return '目录校准页的标题没有在 PDF 里认出来（多半是字体缺字或字体名不对）'
  return `目录校准页的 ${m.missing.length} 个条目没有在 PDF 里认出来（多半是字体缺字或字体名不对）`
}

/** 目录的校准页：标题加各级条目，量“标题到第一条”、条目之间、章条目前的距离和点的宽度，修到修正量为 0。 */
async function calibrateToc(env: Env, style: TocStyle, css: string): Promise<TocCalibration> {
  const key = JSON.stringify({ style, h1: env.spec.styles.get('一级标题'), params: env.params, paper: env.spec.paper, fonts: env.fonts, chrome: env.printer.version, css })
  const hit = tocCache.get(key)
  if (hit) return structuredClone(hit)
  const entries = sheetEntries(style)
  const page = '88'
  const title: Heading = { kind: 'heading', id: 'cal-toc-title', level: 1, content: [{ t: 'text', text: '校准用的目录 Contents' }] }
  const head = flowOf({ kind: 'toc', id: title.id, blocks: [title], footnotes: [] }, env.spec)
  const params = initialTocParams(style, env.spec, env.params)
  let residuals: Residual[] = []
  let dot: TocCalibration['dot'] = {}
  let converged = false
  let rounds = 0
  while (rounds < MAX_TOC_ROUNDS) {
    rounds++
    const items: StyledItem[] = [...head, ...entries.map((e) => tocItem('zh', e, page, e.dots))]
    const { pages } = await printFlow({ items, ...env, name: `toc-calibrate-${rounds}`, extraCss: `${css}\n${tocCss(style, params, env.fonts)}` })
    const al = alignFlow(items, pages)
    const t = al.entries[0]?.segments[0]?.baselines[0]
    const m = matchGenerated(
      entries.map((e) => ({ id: tocItemId('zh', e.id), text: `${e.label ?? ''}${e.text}`, page })),
      al.unmatched.map(lineAt(pages)).filter((l): l is Line => !!l),
    )
    if (t === undefined || m.missing.length || m.hits.some((x) => x.segments.length !== 1 || x.segments[0]!.page !== 1))
      throw new Error(tocCalibrationError(style, t, m))
    const meas = measureSheet(entries, t, m.hits)
    dot = meas.dot
    residuals = []
    const note = (what: string, target: number, got: number) => {
      residuals.push({ what, target, measured: got, error: Math.round((got - target) * 1000) / 1000 })
      return Math.round((target - got) * U)
    }
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    const fm = note('gap 一级标题>目录', style.firstGap, meas.firstGap)
    const fl = meas.pitch.length ? note('pitch 目录', style.pitch, mean(meas.pitch)) : 0
    const fe = meas.l1Gap.length ? note('gap 目录>目录（章）', style.l1Gap, mean(meas.l1Gap)) - fl : 0
    if (fm === 0 && fl === 0 && fe === 0) {
      converged = true
      break
    }
    params.margin += fm
    params.lineHeight += fl
    params.l1Extra += fe
  }
  for (const l of Object.keys(style.levels).map(Number) as TocLevelNo[])
    if (!dot[l]) throw new Error(`目录校准页上没量到第 ${l} 级引导点的宽度`)
  const out: TocCalibration = { params, dot, residuals, converged, rounds }
  if (converged) tocCache.set(key, structuredClone(out))
  return out
}
