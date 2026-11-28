// 档案 → Word 的样式、页面、页眉页脚、脚注设置。
//
// 每种角色一个命名样式；有 Word 内置样式的用内置名（Normal、heading 1–4、TOC Heading、toc 1–4、caption、
// footnote text、header、footer、Bibliography、List Paragraph、Signature），没有的用中文名。字体、字号、加粗、对齐、
// 缩进、行距、段前段后全写在样式上，正文段落不带直接格式。
// 行距按格式项 say 里规范的说法设（“1.5 倍行距”就设 1.5 倍）；段前段后、页边距由基线距离换算（spacing.ts，没在 Word 里验证）。
// 档案没写、只能用默认值的设置记进 defaults；读过的格式项记进 used，没读过的由调用方列出来。

import type { Doc, PartKind } from '../model.ts'
import { resolveFigurePlacement, resolveTableCaptionAbove } from '../placement.ts'
import { ALIGNS, type Align, findGap, findItem, type FormatItem, itemIndentPt, itemPt, itemQueryKey, itemSizePt, noteItemUse, paperSize, type PartName, type Profile, type PropName } from '../profile.ts'
import { HEADER_POS, type HeaderContent, type HeaderPos, parseHeaderContent, parsePairs, type Presence, resolveFurniture, sanitizeHeaderRule } from '../render/page/style.ts'
import { partTitle, shiftAppendix } from '../render/parts/plan.ts'
import {
  type GapNeed,
  imageMetrics,
  type LineBox,
  lineFor,
  lineHeight,
  type LineMetrics,
  lineMetrics,
  type LineSpec,
  type PageSolution,
  round2,
  solvePage,
  solveSpacing,
  type SpacingSolution,
  startBefore,
} from './spacing.ts'

// ---------------------------------------------------------------- 读档案（记下读过哪些项）

export class ProfileReader {
  readonly used = new Set<string>()
  readonly defaults: string[] = []
  /** 读档案时发现、要报给人的事（会并进导出报告的 warnings）。 */
  readonly warnings: string[] = []
  readonly profile: Profile
  constructor(profile: Profile) {
    this.profile = profile
  }
  item(part: PartName, prop: PropName, opts: { level?: number; slot?: string; pair?: { from: PartName; to: PartName } } = {}): FormatItem | undefined {
    const it = findItem(this.profile, part, prop, opts)
    if (it) this.used.add(it.id)
    return it
  }
  /** 分级的部位（目录）：先找这一级的，没有找不分级的。 */
  leveled(part: PartName, prop: PropName, level: number): FormatItem | undefined {
    return this.item(part, prop, { level }) ?? this.item(part, prop)
  }
  byId(id: string): FormatItem | undefined {
    const it = this.profile.items.find((x) => x.id === id)
    if (it) this.used.add(it.id)
    // 记账（P14，profile.ts 的 trackItemUse）：按 id 取的，只记 id
    noteItemUse(it)
    return it
  }
  gap(from: PartName, to: PartName): FormatItem | undefined {
    const it = findGap(this.profile, from, to)
    if (it) this.used.add(it.id)
    return it
  }
  /** 前置部分的变体：档案里有 `<id>.front` 就用它（SPEC 3.12）。 */
  front(it: FormatItem | undefined): FormatItem | undefined {
    return it ? (this.byId(`${it.id}.front`) ?? it) : undefined
  }
  note(s: string) {
    if (!this.defaults.includes(s)) this.defaults.push(s)
  }
  warn(s: string) {
    if (!this.warnings.includes(s)) this.warnings.push(s)
  }
}

// ---------------------------------------------------------------- 一个部位的文字样式

export interface Indent {
  /** 首行缩进（负数是悬挂），pt。 */
  first: number
  /** 首行缩进按字符写时的字符数（Word 的 firstLineChars / 100）。 */
  chars?: number
  /** 整段左缩进，pt。 */
  left?: number
  leftChars?: number
}

export interface Look {
  cjk: string
  latin?: string
  size: number
  bold: boolean
  italic: boolean
  align: Align
  indent: Indent
  line: LineSpec
}

const box = (l: Look): LineBox => ({ size: l.size, cjk: true, line: l.line })

/** 读一个部位的字体、字号、加粗、对齐、缩进、行距；档案没写的取 base。noLatin：这个部位的西文字体项另有所指（英文摘要、英文目录的标题）。 */
function readLook(P: ProfileReader, part: PartName, base: Look, opts: { noLatin?: boolean; level?: number; slot?: string } = {}): Look {
  const get = (prop: PropName) => (opts.level ? P.leveled(part, prop, opts.level) : P.item(part, prop, opts.slot ? { slot: opts.slot } : {}))
  const font = get('字体')
  const latin = opts.noLatin ? undefined : get('西文字体')
  const sizeIt = get('字号')
  const size = (sizeIt ? itemSizePt(sizeIt) : undefined) ?? base.size
  const bold = get('加粗')
  const italic = get('斜体')
  const align = get('对齐')
  const indentIt = get('首行缩进')
  const hangIt = get('悬挂缩进')
  const pitch = get('行距')
  let indent = base.indent
  if (indentIt && typeof indentIt.value === 'number') {
    const pt = itemIndentPt(indentIt, size) ?? 0
    indent = indentIt.unit === '字符' || indentIt.unit === '字' ? { first: pt, chars: indentIt.value } : { first: pt }
  }
  if (hangIt) {
    const pt = itemIndentPt(hangIt, size)
    if (pt) indent = { first: -pt, left: pt }
  }
  let line = base.line
  if (pitch) {
    const r = lineFor(pitch.say, itemPt(pitch), { size, cjk: true })
    if (r.line) line = r.line
    if (r.why) P.warn(`${part}行距：${r.why}（${pitch.id}）`)
  }
  return {
    cjk: typeof font?.value === 'string' ? font.value : base.cjk,
    ...(typeof latin?.value === 'string' ? { latin: latin.value } : base.latin ? { latin: base.latin } : {}),
    size,
    bold: typeof bold?.value === 'boolean' ? bold.value : base.bold,
    italic: typeof italic?.value === 'boolean' ? italic.value : base.italic,
    align: align && (ALIGNS as readonly unknown[]).includes(align.value) ? (align.value as Align) : base.align,
    indent,
    line,
  }
}

// ---------------------------------------------------------------- Word 样式

export interface WStyle {
  id: string
  name: string
  type: 'paragraph' | 'character' | 'table'
  basedOn?: string
  next?: string
  /** 按档案的哪个部位设的（说明用）。 */
  part?: string
  qFormat?: boolean
  uiPriority?: number
  semiHidden?: boolean
  look?: Look
  /** 只写这些文字属性（字符样式用）。 */
  run?: { vertAlign?: 'superscript' | 'subscript'; bold?: boolean }
  keepNext?: boolean
  keepLines?: boolean
  pageBreakBefore?: boolean
  outline?: number
  before?: number
  after?: number
  contextual?: boolean
  /** 段落下边框：粗细 pt、和文字的距离 pt。 */
  bottomRule?: { width: number; space: number }
  /** 左右缩进（负数伸出版心），pt。 */
  sideIndent?: number
  tabs?: { val: 'right' | 'center' | 'left'; pos: number; leader?: 'dot' }[]
  /** 表格样式：顶线、底线粗细 pt。 */
  table?: { top: number; bottom: number }
}

export const SID = {
  body: 'Normal',
  heading: ['Heading1', 'Heading2', 'Heading3', 'Heading4'] as const,
  absTitle: 'AbstractTitle',
  refTitle: 'ReferencesTitle',
  appTitle: 'AppendixTitle',
  ackTitle: 'AcknowledgementsTitle',
  achTitle: 'AchievementsTitle',
  absTitleEn: 'AbstractTitleEn',
  tocTitle: 'TOCHeading',
  tocTitleEn: 'TOCHeadingEn',
  declTitle: 'DeclarationTitle',
  toc: ['TOC1', 'TOC2', 'TOC3', 'TOC4'] as const,
  caption: 'Caption',
  tableCaption: 'TableCaption',
  tableUnit: 'TableUnit',
  tableText: 'TableText',
  tableHead: 'TableHeading',
  tableNote: 'TableNote',
  figure: 'Figure',
  figureCaption: 'FigureCaption',
  figureNote: 'FigureNote',
  equation: 'Equation',
  ref: 'Bibliography',
  keywords: 'Keywords',
  keywordsEn: 'KeywordsEn',
  list: 'ListParagraph',
  cover: 'Cover',
  signature: 'Signature',
  absBody: 'AbstractText',
  absBodyEn: 'AbstractTextEn',
  declBody: 'DeclarationText',
  fnText: 'FootnoteText',
  fnRef: 'FootnoteReference',
  header: 'Header',
  headerFront: 'HeaderFront',
  footer: 'Footer',
  cite: 'Citation',
  tableNormal: 'TableNormal',
  threeLine: 'ThreeLineTable',
} as const

export type HeaderSource = 'part' | 'title' | 'none'
export type { HeaderContent }
export type PageNumFormat = 'upperRoman' | 'lowerRoman' | 'decimal'

/** 一种页面（封面声明、前置部分、正文部分）的页边距和页眉页脚距离，pt。 */
export interface PageGeometry {
  top: number
  bottom: number
  left: number
  right: number
  header: number
  footer: number
}

export interface WordPlan {
  styles: WStyle[]
  paper: { width: number; height: number }
  pages: { cover: PageGeometry; declaration: PageGeometry; front: PageGeometry; main: PageGeometry }
  /** 文档网格：档案没有这一项，导出不开网格，只记下行距÷倍数作为网格的行距（用户在 Word 里打开网格时用）。 */
  gridPitch: number
  /** 奇数页、偶数页页眉写什么：part、title、none，或固定文字（{ text }，可以引 Doc.meta 的栏目）；分栏时 pieces 按 left/center/right 给。 */
  header?: {
    odd: HeaderContent
    even: HeaderContent
    pieces?: Partial<Record<HeaderPos, { odd: HeaderContent; even: HeaderContent }>>
    multiSlot?: boolean
    on: Presence
    frontStyle: string
  }
  pageNumbers?: {
    front: PageNumFormat
    main: PageNumFormat
    on: Presence
    align: Align
    alignOdd?: Align
    alignEven?: Align
    frontAlign?: Align
  }
  /** 各部分是否从奇数页开始（章标题的起始规则）；声明是否每份另起奇数页（声明页的起始规则）。 */
  oddStart: boolean
  declarationOdd: boolean
  /** 全文是否双面打印（双面时主体部分从奇数页右页起，与 PDF typeset 一致）。 */
  duplex: boolean
  /** 档案单独指定了“起始规则 = odd-page”的部位对应的 PartKind。 */
  oddParts: PartKind[]
  footnote: { numFmt: string; restart: 'eachPage' | 'eachSect' | 'continuous' }
  /** asis：档案写“照原稿”，原稿里平排的那几处（cite.sup === false）单独压回平排。 */
  cite: { superscript: boolean; asis: boolean }
  /** 标题的编号和题名之间写什么（1 到 4 级）。 */
  headingSep: string[]
  toc: { depth: number; title?: string; titleEn?: string }
  /** 三线表顶线、栏目线（表头下）、底线的粗细，pt。 */
  tableTopRule: number
  tableMidRule?: number
  tableBottomRule: number
  /** 独立公式主体对齐方式（默认居中，配合右对齐编号制表位）。 */
  equationAlign: Align
  /** 表名在表上还是表下；图名在图上还是图下、资料来源在图名之上还是之下（档案的“位置”文字说明）。 */
  placement: { tableCaptionAbove: boolean; figureCaptionAbove: boolean; figureNotesBeforeCaption: boolean }
  /** 整页版心宽，pt（目录的右对齐制表位用）。 */
  textWidth: number
  spacing: SpacingSolution
  /** 按 spacing.ts 的模型估计的位置（没在 Word 里验证）。 */
  predicted: { id: string; what: string; target: number; predicted: number }[]
  warnings: string[]
  /** 读过哪些格式项、哪些设置用了默认值。 */
  reader: ProfileReader
}

const BODY_FALLBACK: Look = { cjk: '宋体', latin: 'Times New Roman', size: 12, bold: false, italic: false, align: 'justify', indent: { first: 24, chars: 2 }, line: { rule: 'auto', value: 1.5 } }
const SINGLE: LineSpec = { rule: 'auto', value: 1 }
const NO_INDENT: Indent = { first: 0 }

const NUM_FORMATS: Record<string, PageNumFormat> = { 'upper-roman': 'upperRoman', 'lower-roman': 'lowerRoman', arabic: 'decimal' }

/** 脚注编号格式：档案 fn.label 的示例值 → Word 的 numFmt。 */
const FN_FORMATS: Record<string, string> = { '①': 'decimalEnclosedCircleChinese', '1': 'decimal', '[1]': 'decimal', '*': 'chicago', a: 'lowerLetter', i: 'lowerRoman' }

export function planWord(profile: Profile, doc: Doc): WordPlan {
  const P = new ProfileReader(profile)
  const warnings: string[] = []
  const paper = paperSize(profile)
  P.item('纸张', '纸张大小')

  // ---- 正文
  const bodyFont = P.item('正文', '字体')
  const bodySize = P.item('正文', '字号')
  if (!bodyFont) P.note('正文/字体：档案没写，用宋体')
  if (!bodySize) P.note('正文/字号：档案没写，用小四号')
  const body = readLook(P, '正文', BODY_FALLBACK)
  if (!P.item('正文', '行距')) P.note('正文/行距：档案没写，用 1.5 倍行距')
  const bodyPitchIt = P.item('正文', '行距')
  const bodyBox = box(body)

  // ---- 标题
  const plain = (l: Look): Look => ({ ...l, bold: false, italic: false, align: 'left', indent: NO_INDENT })
  const h: Look[] = []
  const HEAD_PARTS = ['一级标题', '二级标题', '三级标题', '四级标题'] as const
  HEAD_PARTS.forEach((part, i) => {
    const base = i === 0 ? { ...plain(body), align: 'center' as const } : h[i - 1] ? { ...h[i - 1]!, align: 'left' as const, indent: NO_INDENT } : plain(body)
    if (!P.item(part, '字号')) P.note(`${part}/字号：档案没写，同${i ? HEAD_PARTS[i - 1] : '正文'}`)
    h.push(readLook(P, part, { ...base, line: bodyPitchIt ? { rule: 'exact', value: lineHeight(bodyBox) } : base.line }))
  })
  const h1 = h[0]!
  const h1Pos = P.item('一级标题', '位置')
  const h1Start = P.item('一级标题', '起始规则')
  const isOddVal = (v: unknown) => v === 'odd-page' || v === 'odd'
  const oddStart = isOddVal(h1Start?.value)
  const ODD_PART_MAP: readonly [PartName, PartKind][] = [
    ['中文摘要', 'abstract-zh'],
    ['英文摘要', 'abstract-en'],
    ['目录', 'toc'],
    ['英文目录', 'toc-en'],
    ['一级标题', 'chapter'],
    ['参考文献', 'references'],
    ['附录', 'appendix'],
    ['致谢', 'acknowledgements'],
    ['成果清单', 'achievements'],
    ['声明页', 'declaration'],
  ]
  const oddParts: PartKind[] = []
  for (const [partName, kind] of ODD_PART_MAP) {
    if (isOddVal(findItem(profile, partName, '起始规则')?.value)) oddParts.push(kind)
  }

  // ---- 页面
  const left = ptOf(P.item('页边距', '左边距')) ?? 90
  const right = ptOf(P.item('页边距', '右边距')) ?? 90
  if (!findItem(profile, '页边距', '左边距') || !findItem(profile, '页边距', '右边距')) P.note('页边距/左边距、右边距：档案没写全，没写的用 3.17 厘米')
  const firstIt = P.item('页边距', '上边距')
  const lastIt = P.item('页边距', '下边距')
  const linesIt = P.item('正文', '数量')
  const explicitMarginPt = (it: FormatItem | undefined, side: 'top' | 'bottom'): number | undefined => {
    if (!it || it.source.kind === 'sample') return undefined
    if (it.unit === '毫米' || it.unit === '厘米' || it.unit === '英寸') return itemPt(it)
    const text = `${it.say ?? ''} ${it.source.kind === 'spec' ? it.source.ref.quote : ''}`
    const sideRe =
      side === 'top'
        ? /上(?:页)?(?:边距)?\s*[：:为是]?\s*(\d+(?:\.\d+)?)\s*(厘米|cm|毫米|mm|英寸|in(?![a-z]))/i
        : /下(?:页)?(?:边距)?\s*[：:为是]?\s*(\d+(?:\.\d+)?)\s*(厘米|cm|毫米|mm|英寸|in(?![a-z]))/i
    const m =
      sideRe.exec(text) ??
      /上下(?:页)?(?:边距)?[^0-9]{0,6}(\d+(?:\.\d+)?)\s*(厘米|cm|毫米|mm|英寸|in(?![a-z]))/i.exec(text) ??
      /(\d+(?:\.\d+)?)\s*(厘米|cm|毫米|mm|英寸|in(?![a-z]))/i.exec(text)
    if (m) {
      const v = Number(m[1])
      const u = m[2]!.toLowerCase()
      const pt = u === '厘米' || u === 'cm' ? (v * 72) / 2.54 : u === '毫米' || u === 'mm' ? (v * 72) / 25.4 : v * 72
      if (pt >= 14 && pt <= 150) return round2(pt)
    }
    if (it.source.kind === 'default') return 72
    return undefined
  }
  const explicitTop = explicitMarginPt(firstIt, 'top')
  const explicitBottom = explicitMarginPt(lastIt, 'bottom')
  const first = explicitTop !== undefined ? round2(explicitTop + lineMetrics(bodyBox).above) : (firstIt ? itemPt(firstIt) : undefined) ?? 72 + lineMetrics(bodyBox).above
  if (!firstIt) P.note('页边距/上边距（正文首行基线）：档案没写，按上边距 2.54 厘米算')
  const pitch = lineHeight(bodyBox)
  const last = explicitBottom !== undefined ? undefined : lastIt ? itemPt(lastIt) : undefined
  const topTarget = explicitTop ?? Math.max(28, first - lineMetrics(bodyBox).above)
  // 正文/数量 是通用默认（32 行）而 页边距/下边距 已由规范或范文定好时，优先按真实上下边距或上下基线推每页行数，绝不拿默认末行基线 658.33 减出超大下边距
  const preferExplicitBottom =
    explicitBottom !== undefined &&
    (!linesIt || linesIt.source.kind === 'default' || bodySize?.source.kind === 'user' || (linesIt.source.kind === 'sample' && lastIt?.source.kind !== 'sample'))
  const lines =
    linesIt && !preferExplicitBottom && typeof linesIt.value === 'number'
      ? linesIt.value
      : explicitBottom !== undefined
        ? Math.max(1, Math.floor((paper.height - topTarget - explicitBottom + 0.05) / pitch))
        : last !== undefined
          ? Math.max(1, Math.round((last - first) / pitch) + 1)
          : typeof linesIt?.value === 'number'
            ? linesIt.value
            : Math.floor((paper.height - 144) / pitch)
  if (!linesIt && last === undefined && explicitBottom === undefined) P.note('正文/数量（每页行数）：档案没写，按上下边距 2.54 厘米算')

  // 页眉、页码
  const headerLook = (front: boolean) => {
    const pos = front ? P.front(P.item('页眉', '位置')) : P.item('页眉', '位置')
    return pos ? itemPt(pos) : undefined
  }
  const hdr: Look | undefined = profile.items.some((it) => it.part === '页眉') ? readLook(P, '页眉', { ...plain(body), size: 9, align: 'center', line: SINGLE }) : undefined
  const ftr: Look | undefined = profile.items.some((it) => it.part === '页码') ? readLook(P, '页码', { ...plain(hdr ?? body), size: hdr?.size ?? 9, align: 'center', line: SINGLE }) : undefined
  const pageOf = (front: boolean): PageSolution => {
    const hb = hdr ? headerLook(front) : undefined
    const fpIt = ftr ? (front ? P.front(P.item('页码', '位置')) : P.item('页码', '位置')) : undefined
    const fb = fpIt ? itemPt(fpIt) : undefined
    return solvePage({
      pageHeight: paper.height,
      firstBaseline: first,
      linesPerPage: lines,
      body: bodyBox,
      ...(hdr && hb !== undefined ? { header: { baseline: hb, box: box(hdr) } } : {}),
      ...(ftr && fb !== undefined ? { footer: { baseline: fb, box: box(ftr) } } : {}),
    })
  }
  const mainPage = pageOf(false)
  const frontPage = pageOf(true)
  warnings.push(...new Set([...mainPage.warnings, ...frontPage.warnings]))
  const geom = (s: PageSolution): PageGeometry => {
    const bottom = preferExplicitBottom ? Math.max(round2(explicitBottom!), round2(s.footer ?? 0)) : s.bottom
    return { top: s.top, bottom, left, right, header: s.header ?? 42.55, footer: s.footer ?? 49.6 }
  }
  const coverMargin = (prop: PropName, dflt: number) => {
    const it = P.item('封面', prop)
    return (it ? itemPt(it) : undefined) ?? dflt
  }
  const main = geom(mainPage)
  const cover: PageGeometry = { ...main, top: coverMargin('上边距', main.top), bottom: coverMargin('下边距', main.bottom), left: coverMargin('左边距', left), right: coverMargin('右边距', right) }
  const declMargin = (prop: PropName, dflt: number) => ptOf(P.item('声明页', prop)) ?? dflt
  const declaration: PageGeometry = { ...cover, top: declMargin('上边距', cover.top), bottom: declMargin('下边距', cover.bottom), left: declMargin('左边距', cover.left), right: declMargin('右边距', cover.right) }
  P.item('封面', '起始规则') // 封面单独一页：封面一节，下一节另起奇数页
  const declarationOdd = P.item('声明页', '起始规则')?.value === 'odd-page'
  const textWidth = paper.width - left - right

  // ---- 其他部位
  const part = (p: PartName, base: Look, opts: { noLatin?: boolean } = {}) => readLook(P, p, base, opts)
  const centered = (l: Look): Look => ({ ...plain(l), align: 'center' })
  const tcap = part('表题', centered(body))
  const tcell = part('表内文字', { ...plain(body), line: SINGLE })
  const tnote = part('表注', { ...plain(body), line: SINGLE })
  const fcap = part('图题', tcap)
  const fnote = part('图注', tnote)
  const ref = part('参考文献', body)
  const kw = part('关键词', body)
  const fnLook = part('脚注', { ...plain(body), size: 9, line: SINGLE })
  if (!P.item('脚注', '字号')) P.note('脚注/字号：档案没写，用小五号')
  const eq = part('公式', centered(body))
  const coverLook = part('封面', centered(body))
  if (doc.parts.some((p) => p.kind === 'cover')) P.note('封面：档案只有页边距，封面上的文字一律居中、用正文的字体字号（学校封面格式没有写进档案）')
  const signLook = readLook(P, '正文', { ...plain(body), align: 'right' }, { slot: 'signature' })
  const signGap = P.item('正文', '段前', { slot: 'signature', pair: { from: '正文', to: '正文' } })
  const signBox = box(signLook)
  const signBefore = signGap && itemPt(signGap) !== undefined ? Math.max(0, itemPt(signGap)! - lineMetrics(bodyBox).below - lineMetrics(signBox).above) : 0
  const hasProps = (p: PartName, props: PropName[]) => props.some((x) => findItem(profile, p, x))
  const LOOK_PROPS: PropName[] = ['字体', '字号', '加粗', '对齐', '首行缩进', '行距']
  const absBody = hasProps('中文摘要', LOOK_PROPS) ? part('中文摘要', body) : undefined
  // 英文摘要的西文字体项只管标题（ABSTRACT），不用在摘要正文上
  const absBodyEn = hasProps('英文摘要', LOOK_PROPS) ? part('英文摘要', body, { noLatin: true }) : undefined
  const declBody = hasProps('声明页', LOOK_PROPS) ? part('声明页', body) : undefined
  const enTitleFont = (p: PartName) => {
    const it = P.item(p, '西文字体')
    return typeof it?.value === 'string' ? it.value : undefined
  }
  const absEnFont = enTitleFont('英文摘要')
  const tocEnFont = enTitleFont('英文目录')

  // 目录
  const depthIt = P.item('目录', '数量')
  const depth = typeof depthIt?.value === 'number' ? Math.min(4, Math.max(1, depthIt.value)) : 3
  const tocLooks: Look[] = []
  for (let l = 1; l <= depth; l++) {
    const lk = readLook(P, '目录', { ...plain(h[l - 1] ?? body), bold: false, line: bodyBox.line }, { level: l })
    // 目录条目的“首行缩进”是整条左缩进
    tocLooks.push({ ...lk, indent: { first: 0, left: lk.indent.first, ...(lk.indent.chars !== undefined ? { leftChars: lk.indent.chars } : {}) } })
  }
  const tocTitle = P.item('目录', '内容')
  const tocTitleEn = P.item('英文目录', '内容')

  // 表名、图名、资料来源的上下位置
  P.item('表题', '位置')
  P.item('图题', '位置')
  P.item('图注', '位置')
  const figPlacement = resolveFigurePlacement(profile)
  const placement = {
    tableCaptionAbove: resolveTableCaptionAbove(profile),
    figureCaptionAbove: figPlacement.captionAbove,
    figureNotesBeforeCaption: figPlacement.notesBeforeCaption,
  }

  // ---- 段前段后（spacing.ts）
  const metrics = new Map<string, LineMetrics>([
    ['正文', lineMetrics(bodyBox)],
    ['表题', lineMetrics(box(tcap))],
    ['表内文字', lineMetrics(box(tcell))],
    ['表注', lineMetrics(box(tnote))],
    ['图', imageMetrics({ size: body.size, cjk: true })],
    ['图注', lineMetrics(box(fnote))],
    ['图题', lineMetrics(box(fcap))],
    ['参考文献', lineMetrics(box(ref))],
    ['公式', lineMetrics(box(eq))],
  ])
  HEAD_PARTS.forEach((p, i) => metrics.set(p, lineMetrics(box(h[i]!))))
  // 摘要的标题不是章标题样式：“一级标题→摘要正文”这一对实际是摘要标题到摘要正文，单算一个部位
  const absTitle = readLook(P, '中文摘要', h1, { slot: 'title' })
  const absTitleEn = readLook(P, '英文摘要', absEnFont ? { ...h1, latin: absEnFont } : h1, { slot: 'title', noLatin: true })
  // 参考文献、附录、致谢、成果清单的标题同理：格式同章标题，但各是一个角色、一个样式，段后各自照顾自己后面接的块
  metrics.set('中文摘要标题', lineMetrics(box(absTitle)))
  metrics.set('英文摘要标题', lineMetrics(box(absTitleEn)))
  for (const t of BACK_TITLES) metrics.set(t, lineMetrics(box(h1)))
  if (absBody) metrics.set('中文摘要', lineMetrics(box(absBody)))
  if (absBodyEn) metrics.set('英文摘要', lineMetrics(box(absBodyEn)))
  metrics.set('关键词', lineMetrics(box(kw)))
  const needs: GapNeed[] = []
  for (const it of profile.items) {
    if ((it.prop !== '段前' && it.prop !== '段后') || !it.pair || it.level || it.slot) continue
    const v = itemPt(it)
    if (v === undefined) continue
    const side = it.prop === '段前' ? 'before' : 'after'
    // 摘要正文前面只会是摘要的标题；别的“一级标题→X”对每种部分标题都适用
    const abs = it.pair.from === '一级标题' ? ABS_TITLE_OF[it.pair.to] : undefined
    const froms = abs ? [abs] : it.pair.from === '一级标题' ? ['一级标题', ...BACK_TITLES] : [it.pair.from]
    for (const from of froms) {
      if (!metrics.has(from) || !metrics.has(it.pair.to)) continue
      P.used.add(it.id)
      noteItemUse(it, itemQueryKey(it.part, it.prop, { pair: it.pair }))
      needs.push({ id: it.id, from, to: it.pair.to, target: v, side })
    }
  }
  const h1Before = h1Pos && itemPt(h1Pos) !== undefined ? startBefore(itemPt(h1Pos)!, main.top, lineMetrics(box(h1))) : 0
  if (!h1Pos) P.note('一级标题/位置：档案没写，章标题排在页首不加段前')
  const titlePos = (p: PartName) => ptOf(P.item(p, '位置', { slot: 'title' })) ?? (h1Pos ? itemPt(h1Pos) : undefined)
  const absPos = titlePos('中文摘要')
  const absEnPos = titlePos('英文摘要')
  const preset = new Map<string, { before?: number; after?: number }>([
    ['正文', { before: 0, after: 0 }],
    ['中文摘要', { before: 0, after: 0 }],
    ['英文摘要', { before: 0, after: 0 }],
    ['表内文字', { before: 0, after: 0 }],
    ['一级标题', { before: h1Before }],
    ...BACK_TITLES.map((t) => [t, { before: h1Before }] as const),
    ['中文摘要标题', { before: absPos !== undefined ? startBefore(absPos, main.top, metrics.get('中文摘要标题')!) : h1Before }],
    ['英文摘要标题', { before: absEnPos !== undefined ? startBefore(absEnPos, main.top, metrics.get('英文摘要标题')!) : h1Before }],
  ])
  const counts = adjacency(doc, { absBody: !!absBody, absBodyEn: !!absBodyEn, declBody: !!declBody, ...placement })
  const spacing = solveSpacing(metrics, needs, preset, (a, b) => counts.get(`${a}>${b}`) ?? 0)
  const sp = (p: string) => ({ before: spacing.before.get(p) ?? 0, after: spacing.after.get(p) ?? 0, ...(spacing.contextual.has(p) ? { contextual: true } : {}) })

  // 目录：章条目前多出的距离、标题到第一条
  const tocPitchIt = P.item('目录', '行距')
  const tocPitch = (tocPitchIt ? itemPt(tocPitchIt) : undefined) ?? lineHeight(bodyBox)
  const l1GapIt = profile.items.find((it) => it.part === '目录' && it.prop === '段前' && it.level === 1)
  if (l1GapIt) P.used.add(l1GapIt.id)
  noteItemUse(l1GapIt, itemQueryKey('目录', '段前', { level: 1 }))
  const l1Gap = l1GapIt ? itemPt(l1GapIt) : undefined
  const tocBefore1 = l1Gap !== undefined ? Math.max(0, l1Gap - tocPitch) : 0
  const tocFirstIt = P.item('目录', '位置')
  const tocFirst = tocFirstIt ? itemPt(tocFirstIt) : undefined
  const h1m = lineMetrics(box(h1))
  const toc1m = tocLooks[0] ? lineMetrics(box(tocLooks[0])) : undefined
  const h1Position = h1Pos ? itemPt(h1Pos) : undefined
  const tocTitleAfter =
    tocFirst !== undefined && h1Position !== undefined && toc1m ? Math.max(0, tocFirst - h1Position - h1m.below - toc1m.above - tocBefore1) : sp('一级标题').after

  // ---- 页眉、页码、脚注、引用
  const hc = P.item('页眉', '内容')
  const hcSlotted = HEADER_POS.map((pos) => [pos, P.item('页眉', '内容', { slot: pos })] as const).filter(([, it]) => !!it)
  // 和 PDF 排版共用一个解析：认 text:固定文字（P14：以前只认 part/title/none，固定文字被当成部分标题）
  const hsrc = parseHeaderContent(hc?.value)
  if (hc && !hsrc) warnings.push(`页眉内容写法认不出：“${String(hc.value)}”（要写成 part、title、none、text:固定文字，或 odd:……,even:……），按部分标题排`)
  let resolvedHeader: ReturnType<typeof resolveFurniture>['furniture']['header'] | undefined
  let resolvedPagenum: ReturnType<typeof resolveFurniture>['furniture']['pagenum'] | undefined
  try {
    const rf = resolveFurniture(profile)
    resolvedHeader = rf.furniture.header
    resolvedPagenum = rf.furniture.pagenum
  } catch {
    /* 局部残缺档案退回本地解析 */
  }
  const headerPieces: Partial<Record<HeaderPos, { odd: HeaderContent; even: HeaderContent }>> = {}
  if (resolvedHeader?.pieces) {
    Object.assign(headerPieces, resolvedHeader.pieces)
  } else {
    if (hc || !hcSlotted.length) {
      const pos: HeaderPos = hdr?.align === 'left' ? 'left' : hdr?.align === 'right' ? 'right' : 'center'
      headerPieces[pos] = { odd: hsrc?.odd ?? 'part', even: hsrc?.even ?? 'part' }
    }
    for (const [pos, it] of hcSlotted) {
      const v = parseHeaderContent(it!.value)
      if (v) headerPieces[pos] = v
    }
  }
  const activePositions = HEADER_POS.filter((pos) => headerPieces[pos] !== undefined)
  const defaultHeaderPos: HeaderPos = hdr?.align === 'left' ? 'left' : hdr?.align === 'right' ? 'right' : 'center'
  const multiSlotHeader = activePositions.length > 1 || (activePositions.length === 1 && activePositions[0] !== defaultHeaderPos && hcSlotted.length > 0)
  const ruleOf = (it: FormatItem | undefined, baseline?: number) => {
    if (!it) return undefined
    const c = it.check
    const sanitized = c?.metric === 'rule' ? sanitizeHeaderRule(c.target, baseline) : undefined
    const width = typeof it.value === 'number' && it.unit === '磅' ? it.value : sanitized?.thickness
    if (width === undefined) return undefined
    return { width, top: sanitized?.top, overhang: sanitized?.overhang ?? 0 }
  }
  const ruleMain = ruleOf(P.item('页眉', '线型'), headerLook(false))
  const ruleFrontIt = P.byId(`${findItem(profile, '页眉', '线型')?.id ?? 'header.rule'}.front`)
  const ruleFront = ruleOf(ruleFrontIt, headerLook(true))
  const pnf = P.item('页码', '页码格式')
  const pn = parsePairs(pnf?.value, ['front', 'main'], ['upper-roman', 'lower-roman', 'arabic'])
  if (pnf && !pn) warnings.push(`页码格式“${String(pnf.value)}”认不出（要写成 front:upper-roman,main:arabic 这样），前置部分用大写罗马数字、正文用阿拉伯数字`)
  const duplexDoc = P.item('全文', '单双面')?.value === '双面'
  const pnOddAl = duplexDoc ? P.item('页码', '对齐', { slot: 'odd' })?.value : undefined
  const pnEvenAl = duplexDoc ? P.item('页码', '对齐', { slot: 'even' })?.value : undefined
  const fnLabel = P.item('脚注', '编号格式')
  const fnRestart = P.item('脚注', '起始规则')
  P.item('脚注', '位置')
  const fnFmt = typeof fnLabel?.value === 'string' ? FN_FORMATS[fnLabel.value] : undefined
  if (fnLabel && !fnFmt) warnings.push(`脚注编号格式“${String(fnLabel.value)}”没有对应的 Word 编号格式，用阿拉伯数字`)
  const restart = typeof fnRestart?.value === 'string' ? (/页/.test(fnRestart.value) ? 'eachPage' : /章|节/.test(fnRestart.value) ? 'eachSect' : 'continuous') : 'continuous'
  const citePos = P.item('引用标注', '位置')
  P.item('表格', '位置') // 单位在表的右上方：表的单位样式右对齐
  P.item('页眉', '起始规则')
  P.item('页码', '起始规则')
  P.item('目录', '其他') // 引导点、页码右对齐：目录样式的右对齐制表位带点

  // 标题编号后的空白：档案“分隔符”写 n 个字就是 n 个全角空格；写磅值就按字号折成全角空格（至少一个）
  const headingSep = HEAD_PARTS.map((p, i) => {
    const it = P.item(p, '分隔符')
    const size = h[i]!.size
    const pt = it ? itemIndentPt(it, size) : size
    return '　'.repeat(Math.max(1, Math.round((pt ?? size) / size)))
  })

  // ---- 样式表
  const S: WStyle[] = []
  const add = (s: WStyle) => S.push(s)
  const bodySp = sp('正文')
  add({ id: SID.body, name: 'Normal', type: 'paragraph', part: '正文', qFormat: true, look: body, before: bodySp.before, after: bodySp.after })
  HEAD_PARTS.forEach((p, i) =>
    add({ id: SID.heading[i]!, name: `heading ${i + 1}`, type: 'paragraph', part: p, basedOn: SID.body, next: SID.body, qFormat: true, uiPriority: 9, look: h[i]!, outline: i, keepNext: true, keepLines: true, ...sp(p) }),
  )
  const titleSp = sp('一级标题')
  const titleStyle = (id: string, name: string, look: Look, part: string, spc: { before: number; after: number }): WStyle => ({
    id, name, type: 'paragraph', part, basedOn: SID.body, next: SID.body, qFormat: true, look, keepNext: true, keepLines: true, before: spc.before, after: spc.after,
  })
  // 参考文献、附录、致谢、成果清单的标题：大纲级别 1，导航窗格和目录域（\u）都认
  for (const [id, name, key] of [
    [SID.refTitle, '参考文献标题', '参考文献标题'],
    [SID.appTitle, '附录标题', '附录标题'],
    [SID.ackTitle, '致谢标题', '致谢标题'],
    [SID.achTitle, '成果标题', '成果标题'],
  ] as const)
    add({ ...titleStyle(id, name, h1, '一级标题', sp(key)), outline: 0 })
  add(titleStyle(SID.absTitle, '摘要标题', absTitle, '中文摘要', sp('中文摘要标题')))
  add(titleStyle(SID.absTitleEn, '英文摘要标题', absTitleEn, '英文摘要', sp('英文摘要标题')))
  add({ ...titleStyle(SID.tocTitle, 'TOC Heading', h1, '一级标题', { before: titleSp.before, after: tocTitleAfter }), uiPriority: 39 })
  add(titleStyle(SID.tocTitleEn, '英文目录标题', tocEnFont ? { ...h1, latin: tocEnFont } : h1, '一级标题', { before: titleSp.before, after: tocTitleAfter }))
  // 声明的标题：档案的声明页（slot title）有就按它，没有同章标题；段前由标题位置定，段后由“标题到正文”（slot body）定
  const declTitle = readLook(P, '声明页', h1, { slot: 'title' })
  const declTitlePos = ptOf(P.item('声明页', '位置', { slot: 'title' }))
  const declBodyGap = ptOf(P.item('声明页', '段前', { slot: 'body', pair: { from: '声明页', to: '声明页' } }))
  const dtm = lineMetrics(box(declTitle))
  const dbm = lineMetrics(box(declBody ?? body))
  add(
    titleStyle(SID.declTitle, '声明标题', declTitle, '声明页', {
      before: declTitlePos !== undefined ? startBefore(declTitlePos, declaration.top, dtm) : 0,
      after: declBodyGap !== undefined ? Math.max(0, declBodyGap - dtm.below - dbm.above) : titleSp.after,
    }),
  )
  tocLooks.forEach((lk, i) =>
    add({
      id: SID.toc[i]!, name: `toc ${i + 1}`, type: 'paragraph', part: '目录', basedOn: SID.body, next: SID.body, uiPriority: 39, look: lk,
      before: i === 0 ? tocBefore1 : 0, after: 0, tabs: [{ val: 'right', pos: textWidth, leader: 'dot' }],
    }),
  )
  add({ id: SID.caption, name: 'caption', type: 'paragraph', part: '表题', basedOn: SID.body, next: SID.body, qFormat: true, uiPriority: 35, look: tcap })
  add({ id: SID.tableCaption, name: '表题', type: 'paragraph', part: '表题', basedOn: SID.caption, next: SID.tableText, qFormat: true, look: tcap, keepNext: true, keepLines: true, ...sp('表题') })
  add({ id: SID.tableUnit, name: '表的单位', type: 'paragraph', part: '表内文字', basedOn: SID.body, look: { ...tcell, align: 'right' }, keepNext: true, before: 0, after: 0 })
  add({ id: SID.tableText, name: '表内文字', type: 'paragraph', part: '表内文字', basedOn: SID.body, qFormat: true, look: tcell, before: 0, after: 0 })
  const headBold = P.item('表格', '加粗')?.value === true
  add({ id: SID.tableHead, name: '表头', type: 'paragraph', part: '表内文字', basedOn: SID.tableText, look: { ...tcell, bold: headBold || tcell.bold }, before: 0, after: 0 })
  add({ id: SID.tableNote, name: '表注', type: 'paragraph', part: '表注', basedOn: SID.body, qFormat: true, look: tnote, ...sp('表注') })
  add({ id: SID.figure, name: '图', type: 'paragraph', part: '图', basedOn: SID.body, look: { ...centered(body), line: SINGLE }, keepNext: true, ...sp('图') })
  add({ id: SID.figureCaption, name: '图题', type: 'paragraph', part: '图题', basedOn: SID.caption, next: SID.body, qFormat: true, look: fcap, keepLines: true, ...sp('图题') })
  add({ id: SID.figureNote, name: '图注', type: 'paragraph', part: '图注', basedOn: SID.body, qFormat: true, look: fnote, keepNext: true, ...sp('图注') })
  add({
    id: SID.equation,
    name: '公式',
    type: 'paragraph',
    part: '公式',
    basedOn: SID.body,
    look: eq,
    tabs: [
      { val: 'center', pos: textWidth / 2 },
      { val: 'right', pos: textWidth },
    ],
    ...sp('公式'),
  })
  add({ id: SID.ref, name: 'Bibliography', type: 'paragraph', part: '参考文献', basedOn: SID.body, uiPriority: 37, look: ref, ...sp('参考文献') })
  add({ id: SID.keywords, name: '关键词', type: 'paragraph', part: '关键词', basedOn: SID.body, qFormat: true, look: kw, ...sp('关键词') })
  add({ id: SID.keywordsEn, name: '英文关键词', type: 'paragraph', part: '关键词', basedOn: SID.keywords, look: kw, ...sp('关键词') })
  add({ id: SID.list, name: 'List Paragraph', type: 'paragraph', part: '正文', basedOn: SID.body, uiPriority: 34, qFormat: true, look: body, before: bodySp.before, after: bodySp.after })
  add({ id: SID.cover, name: '封面', type: 'paragraph', part: '封面', basedOn: SID.body, look: coverLook, before: 0, after: 0 })
  add({ id: SID.signature, name: 'Signature', type: 'paragraph', part: '正文', basedOn: SID.body, look: signLook, before: signBefore, after: 0 })
  if (absBody) add({ id: SID.absBody, name: '摘要正文', type: 'paragraph', part: '中文摘要', basedOn: SID.body, look: absBody, ...sp('中文摘要') })
  if (absBodyEn) add({ id: SID.absBodyEn, name: '英文摘要正文', type: 'paragraph', part: '英文摘要', basedOn: SID.body, look: absBodyEn, ...sp('英文摘要') })
  if (declBody) add({ id: SID.declBody, name: '声明正文', type: 'paragraph', part: '声明页', basedOn: SID.body, look: declBody, before: bodySp.before, after: bodySp.after })
  add({ id: SID.fnText, name: 'footnote text', type: 'paragraph', part: '脚注', basedOn: SID.body, uiPriority: 99, look: fnLook, before: 0, after: 0 })
  add({ id: SID.fnRef, name: 'footnote reference', type: 'character', uiPriority: 99, run: { vertAlign: 'superscript' } })
  const headerStyle = (id: string, name: string, rule: ReturnType<typeof ruleOf>, distance: number): WStyle => {
    const baseLk = hdr ?? centered({ ...body, size: 9, line: SINGLE })
    const lk = multiSlotHeader ? { ...baseLk, align: 'left' as Align } : baseLk
    const lineBottom = distance + lineHeight(box(lk))
    return {
      id, name, type: 'paragraph', part: '页眉', basedOn: SID.body, uiPriority: 99, look: lk, before: 0, after: 0,
      ...(multiSlotHeader ? { tabs: [{ val: 'center' as const, pos: textWidth / 2 }, { val: 'right' as const, pos: textWidth }] } : {}),
      ...(rule ? { bottomRule: { width: rule.width, space: Math.max(0, rule.top !== undefined ? rule.top - lineBottom : 1) }, sideIndent: -(rule.overhang ?? 0) } : {}),
    }
  }
  add(headerStyle(SID.header, 'header', ruleMain, main.header))
  const frontGeom = geom(frontPage)
  const frontStyle = ruleFront ? SID.headerFront : SID.header
  if (ruleFront) add({ ...headerStyle(SID.headerFront, '页眉（前置部分）', ruleFront, frontGeom.header), basedOn: SID.header })
  add({ id: SID.footer, name: 'footer', type: 'paragraph', part: '页码', basedOn: SID.body, uiPriority: 99, look: ftr ?? centered({ ...body, size: 9, line: SINGLE }), before: 0, after: 0 })
  add({ id: SID.cite, name: '引用标注', type: 'character', part: '引用标注', run: citePos?.value === 'inline' ? {} : { vertAlign: 'superscript' } })
  const rules = [1, 2, 3].map((l) => P.item('表格', '线型', { level: l }))
  const ruleW = (i: number, d: number) => {
    const it = rules[i]
    return it && typeof it.value === 'number' && it.unit === '磅' ? it.value : d
  }
  if (rules.some((x) => !x)) P.note('表格/线型：档案没写全三条线的粗细，没写的按顶线、底线 1 磅，栏目线 0.5 磅')
  add({ id: SID.tableNormal, name: 'Normal Table', type: 'table', uiPriority: 99, semiHidden: true })
  add({ id: SID.threeLine, name: '三线表', type: 'table', basedOn: SID.tableNormal, part: '表格', table: { top: ruleW(0, 1), bottom: ruleW(2, 1) } })
  P.item('表格', '线型') // 三线表（文字说明）

  // ---- 估计值（按 spacing.ts 的模型）
  const predicted: WordPlan['predicted'] = []
  const pred = (id: string | undefined, what: string, target: number | undefined, value: number) => {
    if (id && target !== undefined) predicted.push({ id, what, target, predicted: round2(value) })
  }
  pred(bodyPitchIt?.id, '正文行距', bodyPitchIt ? itemPt(bodyPitchIt) : undefined, pitch)
  pred(firstIt?.id, '正文首行基线', first, main.top + lineMetrics(bodyBox).above)
  pred(lastIt?.id, '正文末行基线', last, mainPage.predicted.lastBaseline)
  pred(linesIt?.id, '每页行数', lines, mainPage.predicted.linesPerPage)
  pred(h1Pos?.id, '章标题基线', h1Position, main.top + h1Before + h1m.above)
  pred(findItem(profile, '中文摘要', '位置', { slot: 'title' })?.id, '摘要标题基线', absPos, main.top + sp('中文摘要标题').before + lineMetrics(box(absTitle)).above)
  pred(findItem(profile, '英文摘要', '位置', { slot: 'title' })?.id, '英文摘要标题基线', absEnPos, main.top + sp('英文摘要标题').before + lineMetrics(box(absTitleEn)).above)
  pred(findItem(profile, '声明页', '位置', { slot: 'title' })?.id, '声明标题基线', declTitlePos, declaration.top + (S.find((x) => x.id === SID.declTitle)!.before ?? 0) + dtm.above)
  pred(tocFirstIt?.id, '目录第一条基线', tocFirst, h1Position !== undefined && toc1m ? main.top + h1Before + h1m.above + h1m.below + tocTitleAfter + tocBefore1 + toc1m.above : 0)
  for (const [p, lk] of [['表内文字', tcell], ['表注', tnote], ['图注', fnote], ['参考文献', ref], ['目录', tocLooks[0]]] as const) {
    const it = findItem(profile, p as PartName, '行距')
    if (it && lk) pred(it.id, `${p}行距`, itemPt(it), lineHeight(box(lk)))
  }
  if (hdr) {
    const it = findItem(profile, '页眉', '位置')
    pred(it?.id, '页眉基线', it ? itemPt(it) : undefined, main.header + lineMetrics(box(hdr)).above)
  }
  if (ftr) {
    const it = findItem(profile, '页码', '位置')
    pred(it?.id, '页码基线', it ? itemPt(it) : undefined, paper.height - main.footer - lineMetrics(box(ftr)).below)
  }
  warnings.push(...P.warnings)
  for (const x of predicted) if (Math.abs(x.predicted - x.target) > 0.05) warnings.push(`${x.what}：档案 ${x.target}，按 Word 的设置估计 ${x.predicted}（${x.id}）`)
  for (const x of spacing.pairs)
    if (x.count > 0 && Math.abs(x.residual) > 0.5)
      warnings.push(`${x.from}→${x.to} 的距离（文中 ${x.count} 处）：档案 ${x.target}，按样式的段前段后估计 ${x.predicted}（${x.id}；样式的段前段后只能照顾一种前后搭配）`)

  return {
    styles: S,
    paper,
    pages: { cover, declaration, front: frontGeom, main },
    gridPitch: bodyBox.line.rule === 'auto' ? pitch / bodyBox.line.value : pitch,
    ...(hdr
      ? {
          header: {
            odd: hsrc?.odd ?? headerPieces[activePositions[0] ?? 'center']?.odd ?? 'part',
            even: hsrc?.even ?? headerPieces[activePositions[0] ?? 'center']?.even ?? 'part',
            pieces: headerPieces,
            ...(multiSlotHeader ? { multiSlot: true } : {}),
            on: resolvedHeader?.on ?? { groups: ['front', 'main'], kinds: [] },
            frontStyle,
          },
        }
      : {}),
    ...(ftr
      ? {
          pageNumbers: {
            front: NUM_FORMATS[pn?.front ?? resolvedPagenum?.formats.front ?? 'upper-roman']!,
            main: NUM_FORMATS[pn?.main ?? resolvedPagenum?.formats.main ?? 'arabic']!,
            on: resolvedPagenum?.on ?? { groups: ['front', 'main'], kinds: [] },
            align: ftr.align,
            ...((ALIGNS as readonly unknown[]).includes(pnOddAl) ? { alignOdd: pnOddAl as Align } : resolvedPagenum?.alignOdd ? { alignOdd: resolvedPagenum.alignOdd } : {}),
            ...((ALIGNS as readonly unknown[]).includes(pnEvenAl) ? { alignEven: pnEvenAl as Align } : resolvedPagenum?.alignEven ? { alignEven: resolvedPagenum.alignEven } : {}),
            ...(resolvedPagenum?.frontAlign ? { frontAlign: resolvedPagenum.frontAlign } : {}),
          },
        }
      : {}),
    oddStart,
    declarationOdd,
    duplex: duplexDoc,
    oddParts,
    footnote: { numFmt: fnFmt ?? 'decimal', restart },
    cite: { superscript: citePos?.value !== 'inline', asis: citePos?.value === 'asis' },
    headingSep,
    toc: { depth, ...(typeof tocTitle?.value === 'string' ? { title: tocTitle.value } : {}), ...(typeof tocTitleEn?.value === 'string' ? { titleEn: tocTitleEn.value } : {}) },
    placement,
    tableTopRule: ruleW(0, 1),
    tableMidRule: ruleW(1, 0.5),
    tableBottomRule: ruleW(2, 1),
    equationAlign: eq.align,
    textWidth,
    spacing,
    predicted,
    warnings,
    reader: P,
  }
}

const ptOf = (it: FormatItem | undefined) => (it ? itemPt(it) : undefined)

const HEADING_PARTS = ['一级标题', '二级标题', '三级标题', '四级标题'] as const
/** 部分标题在段前段后换算里的部位名（摘要标题、参考文献等标题各算一个，章标题就是一级标题）。 */
const PART_TITLE: Partial<Record<string, string>> = {
  chapter: '一级标题',
  references: '参考文献标题',
  appendix: '附录标题',
  acknowledgements: '致谢标题',
  achievements: '成果标题',
  'abstract-zh': '中文摘要标题',
  'abstract-en': '英文摘要标题',
}
const BACK_TITLES = ['参考文献标题', '附录标题', '致谢标题', '成果标题'] as const
const ABS_TITLE_OF: Partial<Record<string, string>> = { 中文摘要: '中文摘要标题', 英文摘要: '英文摘要标题' }

/**
 * 这份文档里相邻两块各出现了几次（键是“前一块部位>后一块部位”，部位名同 solveSpacing）。
 * 段前段后照顾不到所有搭配时，先照顾出现得多的。
 */
function adjacency(
  doc: Doc,
  o: { absBody: boolean; absBodyEn: boolean; declBody: boolean; tableCaptionAbove: boolean; figureCaptionAbove: boolean; figureNotesBeforeCaption: boolean },
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const part of doc.parts) {
    const p = shiftAppendix(part)
    const title = partTitle(p)
    const bodyPart = p.kind === 'abstract-zh' && o.absBody ? '中文摘要' : p.kind === 'abstract-en' && o.absBodyEn ? '英文摘要' : p.kind === 'declaration' && o.declBody ? '声明页' : '正文'
    let prev: string | undefined
    for (const b of p.blocks) {
      let seq: string[] = []
      switch (b.kind) {
        case 'heading':
          seq = [b === title ? (PART_TITLE[p.kind] ?? '其他标题') : HEADING_PARTS[b.level - 1]!]
          break
        case 'paragraph':
          seq = b.role === 'toc-entry' ? [] : [b.role === 'body' ? bodyPart : b.role === 'table-caption' ? '表题' : b.role === 'figure-caption' ? '图题' : '其他']
          break
        case 'list':
          seq = b.items.map(() => '正文')
          break
        case 'keywords':
          seq = ['关键词']
          break
        case 'ref':
          seq = ['参考文献']
          break
        case 'equation':
          seq = ['公式']
          break
        case 'table':
          seq = [...(b.caption && o.tableCaptionAbove ? ['表题'] : []), '表内文字', ...(b.caption && !o.tableCaptionAbove ? ['表题'] : []), ...b.notes.map(() => '表注')]
          break
        case 'figure': {
          const cap = b.caption ? ['图题'] : []
          const notes = b.notes.map(() => '图注')
          seq = o.figureCaptionAbove ? [...cap, '图', ...notes] : o.figureNotesBeforeCaption ? ['图', ...notes, ...cap] : ['图', ...cap, ...notes]
          break
        }
      }
      for (const x of seq) {
        if (prev) counts.set(`${prev}>${x}`, (counts.get(`${prev}>${x}`) ?? 0) + 1)
        prev = x
      }
    }
  }
  return counts
}

// ---------------------------------------------------------------- styles.xml

const tw = (pt: number) => Math.round(pt * 20)
const W_NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

/** 字体名 → fontTable 里的英文别名和字符集（让不认中文字体名的 Word 也能找到字体）。 */
export const FONT_ALIASES: Readonly<Record<string, { alt: string; charset: string }>> = {
  宋体: { alt: 'SimSun', charset: '86' },
  黑体: { alt: 'SimHei', charset: '86' },
  仿宋: { alt: 'FangSong', charset: '86' },
  楷体: { alt: 'KaiTi', charset: '86' },
  微软雅黑: { alt: 'Microsoft YaHei', charset: '86' },
}

function rFonts(l: Look): string {
  const latin = l.latin ?? l.cjk
  const a = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return `<w:rFonts w:ascii="${a(latin)}" w:hAnsi="${a(latin)}" w:eastAsia="${a(l.cjk)}" w:cs="${a(latin)}"/>`
}

/** 一种文字样式的 rPr 内容（顺序按 CT_RPr）。 */
export function lookRPr(l: Look): string {
  return `${rFonts(l)}${l.bold ? '<w:b/><w:bCs/>' : '<w:b w:val="0"/><w:bCs w:val="0"/>'}${l.italic ? '<w:i/><w:iCs/>' : '<w:i w:val="0"/><w:iCs w:val="0"/>'}<w:sz w:val="${Math.round(l.size * 2)}"/><w:szCs w:val="${Math.round(l.size * 2)}"/>`
}

function lineAttr(l: LineSpec): string {
  return l.rule === 'auto' ? `w:line="${Math.round(l.value * 240)}" w:lineRule="auto"` : `w:line="${tw(l.value)}" w:lineRule="${l.rule}"`
}

/**
 * 缩进。Word 的 *Chars 属性（按字符计）写了就盖过同名的缇值，所以只在真按字符缩进时写；
 * Normal 的首行缩进按字符写（firstLineChars），继承它的样式要显式写 firstLineChars="0" 才能清掉。
 */
function indXml(ind: Indent, side?: number): string {
  const a: string[] = [`w:left="${tw((ind.left ?? 0) + (side ?? 0))}"`]
  if (ind.leftChars) a.push(`w:leftChars="${Math.round(ind.leftChars * 100)}"`)
  a.push(`w:right="${tw(side ?? 0)}"`)
  if (ind.first < 0) a.push(`w:hanging="${tw(-ind.first)}"`, 'w:firstLineChars="0"')
  else a.push(`w:firstLineChars="${ind.chars ? Math.round(ind.chars * 100) : 0}"`, `w:firstLine="${tw(ind.first)}"`)
  return `<w:ind ${a.join(' ')}/>`
}

const JC: Record<Align, string> = { left: 'left', center: 'center', right: 'right', justify: 'both' }

function styleXml(s: WStyle): string {
  const attrs = `w:type="${s.type}"${s.id === SID.body || s.id === SID.tableNormal ? ' w:default="1"' : ''} w:styleId="${s.id}"`
  let x = `<w:style ${attrs}><w:name w:val="${s.name}"/>`
  if (s.basedOn) x += `<w:basedOn w:val="${s.basedOn}"/>`
  if (s.next) x += `<w:next w:val="${s.next}"/>`
  if (s.uiPriority !== undefined) x += `<w:uiPriority w:val="${s.uiPriority}"/>`
  if (s.semiHidden) x += '<w:semiHidden/><w:unhideWhenUsed/>'
  if (s.qFormat) x += '<w:qFormat/>'
  if (s.type === 'paragraph' && s.look) {
    const l = s.look
    let p = ''
    if (s.keepNext) p += '<w:keepNext/>'
    if (s.keepLines) p += '<w:keepLines/>'
    p += s.pageBreakBefore ? '<w:pageBreakBefore/>' : ''
    if (s.bottomRule) p += `<w:pBdr><w:bottom w:val="single" w:sz="${Math.max(2, Math.round(s.bottomRule.width * 8))}" w:space="${Math.round(s.bottomRule.space)}" w:color="000000"/></w:pBdr>`
    if (s.tabs?.length) p += `<w:tabs>${s.tabs.map((t) => `<w:tab w:val="${t.val}"${t.leader ? ` w:leader="${t.leader}"` : ''} w:pos="${tw(t.pos)}"/>`).join('')}</w:tabs>`
    p += '<w:snapToGrid w:val="0"/>'
    p += `<w:spacing w:before="${tw(s.before ?? 0)}" w:beforeLines="0" w:beforeAutospacing="0" w:after="${tw(s.after ?? 0)}" w:afterLines="0" w:afterAutospacing="0" ${lineAttr(l.line)}/>`
    p += indXml(l.indent, s.sideIndent)
    if (s.contextual) p += '<w:contextualSpacing/>'
    p += `<w:jc w:val="${JC[l.align]}"/>`
    if (s.outline !== undefined) p += `<w:outlineLvl w:val="${s.outline}"/>`
    x += `<w:pPr>${p}</w:pPr><w:rPr>${lookRPr(l)}</w:rPr>`
  } else if (s.type === 'character' && s.run) {
    let r = ''
    if (s.run.bold) r += '<w:b/><w:bCs/>'
    if (s.run.vertAlign) r += `<w:vertAlign w:val="${s.run.vertAlign}"/>`
    x += `<w:rPr>${r}</w:rPr>`
  } else if (s.type === 'table') {
    const cellMar = '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>'
    if (s.table) {
      const b = (side: string, w: number) => `<w:${side} w:val="single" w:sz="${Math.max(2, Math.round(w * 8))}" w:space="0" w:color="000000"/>`
      x += `<w:tblPr><w:jc w:val="center"/><w:tblBorders>${b('top', s.table.top)}<w:left w:val="nil"/>${b('bottom', s.table.bottom)}<w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>${cellMar}</w:tblPr>`
    } else x += `<w:tblPr><w:tblInd w:w="0" w:type="dxa"/>${cellMar}</w:tblPr>`
  }
  return `${x}</w:style>`
}

export function stylesXml(styles: readonly WStyle[], body: Look): string {
  const defaults =
    `<w:docDefaults><w:rPrDefault><w:rPr>${rFonts(body)}<w:kern w:val="2"/><w:sz w:val="${Math.round(body.size * 2)}"/><w:szCs w:val="${Math.round(body.size * 2)}"/><w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>` +
    '<w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>'
  const dpf = '<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style>'
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:styles ${W_NS}>${defaults}${dpf}${styles.map(styleXml).join('')}</w:styles>`
}
