// Doc + 档案 → docx（SPEC 3.9）。PDF 是量过的定稿；这份 Word 是同格式的可编辑副本，分页不保证和 PDF 一致。
//
// 本机没有 Word，渲染出来什么样量不了。这里能保证的是：结构对（分节、页码、页眉、目录域、脚注、三线表、图），
// 样式按档案设（styles.ts），文字一字不差（每段文字原样写进 w:t，编号也是文字）。
//
// 结构：
//   - 分节：封面和声明一节（不编页码、没有页眉）；前置部分（摘要到英文目录）、正文部分（各章到成果清单）每个部分一节，
//     各部分按档案从奇数页开始（奇数页分节符）。前置部分页码罗马数字、正文部分阿拉伯数字，各从 1 起。
//   - 页眉：奇偶页不同。正文部分奇数页是章名，用样式引用域（STYLEREF 1）取本页的一级标题；前置部分奇数页写本部分的标题；
//     偶数页是论文题目。域里同时写好结果文字，不更新也能看。
//   - 目录：中文目录是目录域（TOC \o），里面写好按文档结构生成的条目（页码空着），打开时 Word 会提示更新域；
//     英文目录 Word 生成不了，写成固定的条目，页码用 PAGEREF 域指向各标题的书签。
//   - 表：三线表样式（顶线、底线）+ 表头末行的下边框（栏目线），表头行跨页重复；表名在上、资料来源和表注在下。
//   - 图：嵌入型图片；图名、资料来源的上下位置按档案。
//   - 脚注：Word 的脚注；编号格式、每页重新编号按档案。
//   - 公式：这一批按文字写入（不转 Word 公式对象），给提醒。

import fs from 'node:fs'
import nodePath from 'node:path'
import { type Block, type Doc, type Figure, type Footnote, type Heading, type Inline, inlineText, normText, type Part, type Table } from '../model.ts'
import { type Align, findItem, type Profile } from '../profile.ts'
import { applyProfileNumbering } from '../render/numbering.ts'
import { applyRefContainerItalics } from '../render/ref-italic.ts'
import { DECL_NAME, type Declaration, type DeclKey, declarationsFromDoc, declKeysInText, declOrder, declTemplate, declTitle, hasDeclLayout, hasDeclarationBody } from '../render/parts/declaration.ts'
import { enLabel, GROUP_OF, orderParts, partTitle, resolveOrder, shiftAppendix, tocHeadings } from '../render/parts/plan.ts'
import { HEADING_PART, stripWholeHeadingItalic } from '../render/flow.ts'
import { stripLeadingParagraphWhitespace } from '../render/blocks/paragraph.ts'
import { HEADER_POS, type HeaderContent, type PageGroup, presentOn } from '../render/page/style.ts'
import { fillTemplate, formRows, resolvePlaceholders } from '../render/parts/form.ts'
import { splitEquationLabel } from '../render/blocks/equation.ts'
import { resolveEquationOmml } from './omml.ts'
import { round2 } from './spacing.ts'
import { FONT_ALIASES, type PageGeometry, planWord, SID, stylesXml, type WordPlan } from './styles.ts'
import { writeZip, type ZipFile } from './zip.ts'

export interface ExportOptions {
  /** Doc 里写相对路径的图片按这个目录找（命令行给 doc.json 所在的目录）。不给按当前目录。 */
  baseDir?: string
}

export interface ExportReport {
  bytes: number
  ms: number
  counts: {
    sections: number
    paragraphs: number
    headings: number
    tables: number
    figures: number
    images: number
    footnotes: number
    equations: number
    tocEntries: number
  }
  /** 用到的样式：样式 id、名字、按档案的哪个部位设。 */
  styles: { id: string; name: string; part?: string }[]
  page: {
    paper: { width: number; height: number }
    /** 各种页的页边距、页眉页脚距离，pt。 */
    cover: PageGeometry
    front: PageGeometry
    main: PageGeometry
    /** 文档网格不开；这是网格的行距（打开网格时用），pt。 */
    gridPitch: number
  }
  /** 基线距离换算成的段前段后（spacing.ts，没在 Word 里验证）：各部位的值和每一对要求的估计偏差。 */
  spacing: {
    parts: Record<string, { before: number; after: number; contextual?: boolean }>
    /** count：这一对在这份文档里出现了几次（段前段后先照顾出现得多的）。 */
    pairs: { id: string; from: string; to: string; target: number; predicted: number; residual: number; count: number }[]
  }
  /** 位置、行距、每页行数：档案的值和按 Word 设置估计的值。 */
  predicted: WordPlan['predicted']
  warnings: string[]
  /** 档案没写、用了默认值的设置。 */
  defaults: string[]
  /** 档案里没有写进 Word 的格式项（内容性规则、量法，和这一批不处理的）。 */
  unusedItems: { id: string; part: string; prop: string; say: string }[]
  /** 导出时加进去、不算正文文字的字：生成的目录条目、页眉。 */
  generated: { where: string; text: string }[]
  /** 不在目录部分里的目录条目（插图清单、表格清单这类）：按普通段落照原文导出了，逐个部分列出条数。 */
  tocOutside: { part: string; partId: string; count: number }[]
}

export interface ExportResult {
  docx: Uint8Array
  report: ExportReport
}

// ---------------------------------------------------------------- XML 小工具

const W_NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'
const DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml'

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s: string) => escText(s).replace(/"/g, '&quot;')
/** XML 1.0 不许出现的字符：C0 控制符（\t \n \r 除外）、U+FFFE/FFFF、落单的代理项。 */
const BAD_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g
const tw = (pt: number) => Math.round(pt * 20)
const EMU_PER_PT = 12700

const fld = (instr: string, result = '') =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${escText(instr)} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
  (result ? `<w:r><w:t xml:space="preserve">${escText(result)}</w:t></w:r>` : '') +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>'

type Elem = { t: 'p'; style?: string; pPr?: string; body: string; sectPr?: string } | { t: 'tbl'; xml: string }

interface Section {
  group: PageGroup
  /** 用哪一种页面设置。 */
  page: keyof WordPlan['pages']
  start: 'nextPage' | 'oddPage'
  pgNum?: { fmt: string; start?: number }
  headers?: { default: string; even?: string }
  footers?: { default: string; even?: string }
}

interface TocItem {
  id: string
  level: number
  label?: string
  text: string
  en?: string
}

// ---------------------------------------------------------------- 写入器

class Writer {
  readonly body: Elem[] = []
  readonly warnings: string[] = []
  readonly generated: ExportReport['generated'] = []
  readonly tocOutside: ExportReport['tocOutside'] = []
  readonly files: ZipFile[] = []
  readonly rels: { id: string; type: string; target: string }[] = []
  readonly footnotes: string[] = []
  readonly counts: ExportReport['counts'] = { sections: 0, paragraphs: 0, headings: 0, tables: 0, figures: 0, images: 0, footnotes: 0, equations: 0, tocEntries: 0 }
  private plan: WordPlan
  private doc: Doc
  private opts: ExportOptions
  private bookmarks = new Map<string, string>()
  private bmId = 0
  private drawingId = 0
  private hfNo = 0
  private media = new Map<string, string>()
  private fnWord = new Map<string, number>()
  private fnAll = new Map<string, Footnote>()
  private badChars = 0
  private warnOnce = new Set<string>()
  private leadingWhitespaceParagraphs = 0
  private sections: { sect: Section; end: number }[] = []
  readonly tocItems: TocItem[] = []

  constructor(doc: Doc, plan: WordPlan, opts: ExportOptions) {
    this.doc = doc
    this.plan = plan
    this.opts = opts
    for (const p of doc.parts) for (const f of p.footnotes) this.fnAll.set(f.id, f)
    // 目录条目：正文部分的标题（和排版器 typeset 同一个取法），每条一个书签
    for (const p of doc.parts) {
      if (GROUP_OF[p.kind] !== 'main') continue
      for (const h of tocHeadings(shiftAppendix(p), plan.toc.depth)) {
        this.bookmarks.set(h.id, `_Toc${String(100000001 + this.bookmarks.size)}`)
        this.tocItems.push({ id: h.id, level: h.level, ...(h.label ? { label: h.label } : {}), text: inlineText(h.content), ...(h.en ? { en: h.en } : {}) })
      }
    }
  }

  warn(s: string) {
    if (this.warnOnce.has(s)) return
    this.warnOnce.add(s)
    this.warnings.push(s)
  }

  rel(type: string, target: string): string {
    const id = `rId${this.rels.length + 1}`
    this.rels.push({ id, type: `${REL}/${type}`, target })
    return id
  }

  // ---- 行内

  private clean(s: string): string {
    return s.replace(BAD_XML, () => {
      this.badChars++
      return ''
    })
  }

  private textRun(text: string, rPr = ''): string {
    const pieces = this.clean(text)
      .split(/(\t|\r\n|\n|\r)/)
      .map((x) => (x === '\t' ? '<w:tab/>' : x === '\n' || x === '\r' || x === '\r\n' ? '<w:br/>' : x ? `<w:t xml:space="preserve">${escText(x)}</w:t>` : ''))
      .join('')
    return pieces ? `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}${pieces}</w:r>` : ''
  }

  /** 行内片段 → w:r。inNote：在脚注里（脚注里的脚注标记不再展开）。 */
  runs(content: readonly Inline[], inNote = false): string {
    let out = ''
    for (const x of content) {
      switch (x.t) {
        case 'text': {
          // 符号字体里没转成 Unicode 的字：照原稿的字体写回（装了这个字体的电脑上 Word 能显示）
          const f = x.font ? `<w:rFonts w:ascii="${escAttr(x.font)}" w:hAnsi="${escAttr(x.font)}" w:cs="${escAttr(x.font)}"/>` : ''
          const rPr = `${f}${x.b ? '<w:b/><w:bCs/>' : ''}${x.i ? '<w:i/><w:iCs/>' : ''}${x.sup ? '<w:vertAlign w:val="superscript"/>' : x.sub ? '<w:vertAlign w:val="subscript"/>' : ''}`
          out += this.textRun(x.text, rPr)
          break
        }
        case 'cite':
          // 照原稿：原稿里平排的引用标注压回平排（引用标注样式是上标）
          out += this.textRun(x.text, `<w:rStyle w:val="${SID.cite}"/>${this.plan.cite.asis && x.sup === false ? '<w:vertAlign w:val="baseline"/>' : ''}`)
          break
        case 'br':
          out += '<w:r><w:br/></w:r>'
          break
        case 'fnref':
          out += inNote ? this.noteInNote(x.note) : this.footnoteRef(x.note)
          break
        case 'image':
          out += this.inlineDrawing(x)
          break
      }
    }
    return out
  }

  private noteInNote(id: string): string {
    this.warn(`脚注里又有脚注标记（${id}），Word 不支持，没有写这个标记`)
    return ''
  }

  private footnoteRef(id: string): string {
    if (this.fnWord.has(id)) {
      this.warn(`同一个脚注（${id}）被引用了不止一次；Word 的脚注只能有一个标记，后面的标记没有写`)
      return ''
    }
    const f = this.fnAll.get(id)
    if (!f) {
      this.warn(`脚注标记指向不存在的脚注（${id}），没有写这个标记`)
      return ''
    }
    const n = this.fnWord.size + 1
    this.fnWord.set(id, n)
    this.counts.footnotes++
    this.footnotes.push(
      `<w:footnote w:id="${n}"><w:p><w:pPr><w:pStyle w:val="${SID.fnText}"/></w:pPr><w:r><w:rPr><w:rStyle w:val="${SID.fnRef}"/></w:rPr><w:footnoteRef/></w:r>${this.runs(f.content, true)}</w:p></w:footnote>`,
    )
    return `<w:r><w:rPr><w:rStyle w:val="${SID.fnRef}"/></w:rPr><w:footnoteReference w:id="${n}"/></w:r>`
  }

  // ---- 块

  p(style: string | undefined, body: string, pPr = '') {
    this.body.push({ t: 'p', ...(style && style !== SID.body ? { style } : {}), ...(pPr ? { pPr } : {}), body })
    this.counts.paragraphs++
  }

  private headingText(h: Heading): { label: string; body: string } {
    const sep = this.plan.headingSep[h.level - 1] ?? '　'
    const keepItalic = findItem(this.plan.reader.profile, HEADING_PART[h.level], '斜体')?.value === true
    return { label: h.label ? h.label + sep : '', body: this.runs(stripWholeHeadingItalic(h.content, keepItalic)) }
  }

  heading(h: Heading, style: string) {
    const { label, body } = this.headingText(h)
    const bm = this.bookmarks.get(h.id)
    const inner = this.textRun(label) + body
    const id = bm ? this.bmId++ : 0
    this.p(style, bm ? `<w:bookmarkStart w:id="${id}" w:name="${bm}"/>${inner}<w:bookmarkEnd w:id="${id}"/>` : inner)
    this.counts.headings++
  }

  /** 部分的标题用哪个样式。 */
  private titleStyle(kind: Part['kind']): string {
    switch (kind) {
      case 'abstract-zh':
        return SID.absTitle
      case 'abstract-en':
        return SID.absTitleEn
      case 'toc':
        return SID.tocTitle
      case 'toc-en':
        return SID.tocTitleEn
      case 'declaration':
        return SID.declTitle
      case 'references':
        return SID.refTitle
      case 'appendix':
        return SID.appTitle
      case 'acknowledgements':
        return SID.ackTitle
      case 'achievements':
        return SID.achTitle
      default:
        return SID.heading[0]
    }
  }

  private bodyStyle(kind: Part['kind']): string {
    const has = (id: string) => this.plan.styles.some((s) => s.id === id)
    if (kind === 'abstract-zh' && has(SID.absBody)) return SID.absBody
    if (kind === 'abstract-en' && has(SID.absBodyEn)) return SID.absBodyEn
    if (kind === 'declaration' && has(SID.declBody)) return SID.declBody
    return SID.body
  }

  part(part: Part) {
    const p = shiftAppendix(part)
    const title = partTitle(p)
    let skippedToc = 0
    let outside = 0
    if (!title && (p.kind === 'toc' || p.kind === 'toc-en')) {
      // 文档里的目录没有标题：用档案写的标题（生成的字），描述性条款回退标准标题名
      const rawT = p.kind === 'toc' ? this.plan.toc.title : this.plan.toc.titleEn
      const t = rawT && rawT.trim().length <= 16 && !/[的及与和页码章节示明至少]/.test(rawT) ? rawT.trim() : p.kind === 'toc' ? '目录' : 'Contents'
      if (t) {
        this.p(p.kind === 'toc' ? SID.tocTitle : SID.tocTitleEn, this.textRun(t))
        this.generated.push({ where: p.kind === 'toc' ? '目录' : '英文目录', text: t })
      }
      if (p.kind === 'toc') this.tocZh()
      else this.tocEn()
    }
    p.blocks.forEach((b, i) => {
      if (i === 0 && title && b === title) {
        this.heading(b as Heading, this.titleStyle(p.kind))
        if (p.kind === 'toc') this.tocZh()
        if (p.kind === 'toc-en') this.tocEn()
        return
      }
      if (b.kind === 'paragraph' && b.role === 'toc-entry') {
        if (p.kind === 'toc' || p.kind === 'toc-en') {
          skippedToc++
          return
        }
        // 不在目录部分里的（插图清单、表格清单的条目）：生成的目录里没有它们，照原文按普通段落导出
        outside++
        this.p(this.bodyStyle(p.kind), this.runs(b.content))
        return
      }
      this.block(b, p)
    })
    if (skippedToc) this.warn(`原文的目录条目（${skippedToc} 条）没有照抄，换成了按标题生成的目录（目录域）`)
    if (outside) {
      this.tocOutside.push({ part: p.kind, partId: p.id, count: outside })
      this.warn(`有 ${outside} 条目录条目不在目录部分里（在 ${p.kind} 部分 ${p.id}，多半是插图清单、表格清单），按普通段落照原文导出，页码是原稿的`)
    }
    // 没有被引用的脚注：文字不能丢，在这个部分末尾补一段只有脚注标记的段落
    const left = part.footnotes.filter((f) => !this.fnWord.has(f.id))
    if (left.length) {
      this.p(this.bodyStyle(p.kind), left.map((f) => this.footnoteRef(f.id)).join(''))
      this.warn(`有 ${left.length} 个脚注正文里没有标记（${left.map((f) => f.id).join('、')}），在所在部分的末尾补了标记`)
    }
  }

  block(b: Block, part: Part) {
    switch (b.kind) {
      case 'heading':
        this.heading(b, SID.heading[b.level - 1]!)
        break
      case 'paragraph':
        {
          // 旁边没有表或图的表题、图题（装配时单独成段）：用表题、图题的样式
          const style =
            b.role === 'cover' ? SID.cover : b.role === 'signature' ? SID.signature : b.role === 'table-caption' ? SID.tableCaption : b.role === 'figure-caption' ? SID.figureCaption : this.bodyStyle(part.kind)
          const look = this.plan.styles.find((s) => s.id === style)?.look
          const clean = b.role === 'body' && look && look.indent.first > 0 && look.align !== 'center' ? stripLeadingParagraphWhitespace(b.content) : { content: [...b.content], stripped: false }
          if (clean.stripped) this.leadingWhitespaceParagraphs++
          this.p(style, this.runs(clean.content))
        }
        break
      case 'list':
        for (const it of b.items) {
          const label = it.label ? it.label + (/[\x21-\x7e•·●○■□◆▪➢✓]$/.test(it.label) ? ' ' : '') : ''
          this.p(SID.list, this.textRun(label) + this.runs(it.content))
        }
        break
      case 'keywords':
        this.p(b.lang === 'zh' ? SID.keywords : SID.keywordsEn, this.runs(b.content))
        break
      case 'ref':
        this.p(SID.ref, this.textRun(b.label ? `${b.label} ` : '') + this.runs(b.content))
        break
      case 'equation': {
        this.counts.equations++
        const { label, rest } = splitEquationLabel(b.content)
        const omml = resolveEquationOmml(b.math)
        const eqLeft = this.plan.equationAlign === 'left'
        if (omml) {
          if (label) {
            const pPr = '<w:jc w:val="left"/>'
            const tab = '<w:r><w:tab/></w:r>'
            const body = eqLeft ? `${omml}${tab}${this.textRun(label)}` : `${tab}${omml}${tab}${this.textRun(label)}`
            this.p(SID.equation, body, pPr)
          } else if (eqLeft) {
            this.p(SID.equation, omml)
          } else {
            this.p(SID.equation, `<m:oMathPara>${omml}</m:oMathPara>`)
          }
          break
        }
        let body = this.runs(rest)
        if (!inlineText(rest).trim() && (b.math.tex || b.math.mathml)) {
          body = this.textRun(b.math.tex ?? b.math.mathml ?? '')
          this.warn(`公式 ${b.id} 没有文字形式，写的是${b.math.tex ? ' TeX ' : ' MathML '}源码（不算正文文字，文字核对时会多出来）`)
        }
        if (label) {
          const pPr = '<w:jc w:val="left"/>'
          const tab = '<w:r><w:tab/></w:r>'
          this.p(SID.equation, eqLeft ? `${body}${tab}${this.textRun(label)}` : `${tab}${body}${tab}${this.textRun(label)}`, pPr)
        } else {
          this.p(SID.equation, body)
        }
        this.warn('部分公式未含可转换的公式源，按普通文字写入')
        break
      }
      case 'table':
        this.table(b)
        break
      case 'figure':
        this.figure(b)
        break
    }
  }

  // ---- 表

  table(t: Table) {
    this.counts.tables++
    const above = this.plan.placement.tableCaptionAbove
    if (t.caption && above) this.p(SID.tableCaption, this.runs(t.caption.content))
    if (t.unit) this.p(SID.tableUnit, this.runs(t.unit.content))
    if (this.body.at(-1)?.t === 'tbl') this.p(SID.body, '') // 两张表紧挨着，Word 会把它们并成一张
    this.body.push({ t: 'tbl', xml: this.tableXml(t) })
    if (t.caption && !above) this.p(SID.tableCaption, this.runs(t.caption.content))
    for (const n of t.notes) this.p(SID.tableNote, this.runs(n.content))
  }

  private tableXml(t: Table): string {
    // 网格：逐行放格子，记下被上面跨行的格子占住的列（Word 里那一格写成纵向合并的续格）
    type Item = { cell?: Table['rows'][number][number]; col: number; span: number; rowspan: number }
    const occ: ({ until: number; span: number } | undefined)[] = []
    const grid: { items: Item[]; width: number }[] = []
    t.rows.forEach((row, r) => {
      const items: Item[] = []
      let col = 0
      const take = () => {
        for (let o = occ[col]; o && o.until > r; o = occ[col]) {
          items.push({ col, span: o.span, rowspan: 0 })
          col += o.span
        }
      }
      for (const cell of row) {
        take()
        const span = Math.max(1, cell.colspan ?? 1)
        const rowspan = Math.max(1, cell.rowspan ?? 1)
        items.push({ cell, col, span, rowspan })
        if (rowspan > 1) occ[col] = { until: r + rowspan, span }
        col += span
      }
      take()
      grid.push({ items, width: col })
    })
    const ncols = Math.max(1, ...grid.map((g) => g.width))
    const widths = this.columnWidths(t, ncols)
    const mid = this.plan.tableMidRule
    const rows = grid.map((g, r) => {
      const head = r < t.headerRows
      const lastHead = t.headerRows > 0 && r === t.headerRows - 1
      const trPr = `${head ? '<w:tblHeader/>' : ''}<w:cantSplit/>${g.width < ncols ? `<w:gridAfter w:val="${ncols - g.width}"/>` : ''}`
      const cells = g.items.map((it) => {
        const w = widths.slice(it.col, it.col + it.span).reduce((a, x) => a + x, 0)
        const tcPr =
          `<w:tcW w:w="${tw(w)}" w:type="dxa"/>${it.span > 1 ? `<w:gridSpan w:val="${it.span}"/>` : ''}` +
          (it.cell ? (it.rowspan > 1 ? '<w:vMerge w:val="restart"/>' : '') : '<w:vMerge/>') +
          (lastHead && mid ? `<w:tcBorders><w:bottom w:val="single" w:sz="${Math.max(2, Math.round(mid * 8))}" w:space="0" w:color="000000"/></w:tcBorders>` : '') +
          '<w:vAlign w:val="center"/>'
        const content = it.cell ? this.runs(it.cell.content) : ''
        return `<w:tc><w:tcPr>${tcPr}</w:tcPr><w:p><w:pPr><w:pStyle w:val="${head ? SID.tableHead : SID.tableText}"/></w:pPr>${content}</w:p></w:tc>`
      })
      return `<w:tr><w:trPr>${trPr}</w:trPr>${cells.join('')}</w:tr>`
    })
    const bdr = (side: string, w: number) => `<w:${side} w:val="single" w:sz="${Math.max(2, Math.round(w * 8))}" w:space="0" w:color="000000"/>`
    const explicitBorders =
      `<w:tblBorders>${bdr('top', this.plan.tableTopRule)}<w:left w:val="nil"/>${bdr('bottom', this.plan.tableBottomRule)}<w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders>`
    return (
      `<w:tbl><w:tblPr><w:tblStyle w:val="${SID.threeLine}"/><w:tblW w:w="5000" w:type="pct"/><w:jc w:val="center"/><w:tblLayout w:type="fixed"/>` +
      `${explicitBorders}<w:tblLook w:val="04A0" w:firstRow="1" w:lastRow="0" w:firstColumn="1" w:lastColumn="0" w:noHBand="0" w:noVBand="1"/></w:tblPr>` +
      `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${tw(w)}"/>`).join('')}</w:tblGrid>${rows.join('')}</w:tbl>`
    )
  }

  /** 列宽：Doc 给了就按比例分版心宽；没给按各列最长的格子估（中文一个字、西文 0.58 字，短数值/单位列优先保护防折行）。 */
  private columnWidths(t: Table, ncols: number): number[] {
    const total = this.plan.textWidth
    let w = t.widths && t.widths.length === ncols && t.widths.some((x) => x > 0) ? t.widths.map((x) => Math.max(0, x)) : undefined
    if (w) {
      const sum = w.reduce((a, x) => a + x, 0)
      return w.map((x) => (x / sum) * total)
    }
    const cellSize = this.plan.styles.find((s) => s.id === SID.tableText)?.look?.size ?? 10.5
    const cellPad = (0.19 * 72) / 2.54
    const need = new Array<number>(ncols).fill(2 * cellSize + 2 * cellPad)
    for (const row of t.rows) {
      let col = 0
      for (const c of row) {
        const span = c.colspan ?? 1
        if (span === 1 && col < ncols) {
          const lines = inlineText(c.content).split('\n')
          const ems = Math.max(...lines.map((s) => [...s].reduce((a, ch) => a + (/[\u0000-\u024f]/.test(ch) ? 0.58 : 1), 0)))
          need[col] = Math.max(need[col]!, ems * cellSize + 2 * cellPad + 1.5)
        }
        col += span
      }
    }
    const sum = need.reduce((a, x) => a + x, 0)
    if (sum <= total || !(sum > 0)) return need.map((x) => (x / (sum || 1)) * total)
    const fair = total / ncols
    const shortCap = Math.min(total * 0.28, fair * 1.35)
    const short = need.map((x) => x <= shortCap)
    const shortSum = need.reduce((a, x, i) => a + (short[i] ? x : 0), 0)
    const useShort = shortSum <= total * 0.75 ? short : need.map((x) => x <= fair)
    const rest = total - need.reduce((a, x, i) => a + (useShort[i] ? x : 0), 0)
    const long = need.reduce((a, x, i) => a + (useShort[i] ? 0 : x), 0)
    if (!(long > 0)) return need.map((x) => (x / sum) * total)
    return need.map((x, i) => (useShort[i] ? x : (rest * x) / long))
  }

  // ---- 图

  figure(f: Figure) {
    this.counts.figures++
    const { figureCaptionAbove: capAbove, figureNotesBeforeCaption: notesFirst } = this.plan.placement
    const cap = () => f.caption && this.p(SID.figureCaption, this.runs(f.caption.content))
    const notes = () => {
      for (const n of f.notes) this.p(SID.figureNote, this.runs(n.content))
    }
    if (capAbove) cap()
    this.p(SID.figure, this.drawing(f))
    if (capAbove) notes()
    else if (notesFirst) {
      notes()
      cap()
    } else {
      cap()
      notes()
    }
  }

  private drawing(f: Figure): string {
    const img = this.loadImage(f.image.src, f.id)
    if (!img) return ''
    let w = f.image.width ?? img.width
    let h = f.image.height ?? img.height
    if (w === undefined || h === undefined || !(w > 0) || !(h > 0)) {
      w = this.plan.textWidth * 0.6
      h = w * 0.6
      this.warn(`图 ${f.id} 不知道尺寸，按版心宽的六成排（宽高比 0.6）`)
    }
    if (w > this.plan.textWidth + 0.01) {
      h = (h * this.plan.textWidth) / w
      w = this.plan.textWidth
      this.warn(`图 ${f.id} 比版心宽，等比缩到版心宽`)
    }
    return this.drawingXml(img, w, h)
  }

  /** 表格单元格里的图片：原稿的显示尺寸（没有就按图片文件的），比版心宽的等比缩到版心宽；单元格比它窄时 Word 自己缩。 */
  private inlineDrawing(x: { src: string; width?: number; height?: number }): string {
    const img = this.loadImage(x.src, 'cell')
    if (!img) return ''
    let w = x.width ?? img.width
    let h = x.height ?? (w !== undefined && img.width && img.height ? (img.height * w) / img.width : img.height)
    if (w === undefined || h === undefined || !(w > 0) || !(h > 0)) {
      this.warn(`表格单元格里的图片 ${img.name} 不知道尺寸，没有写`)
      return ''
    }
    if (w > this.plan.textWidth + 0.01) {
      h = (h * this.plan.textWidth) / w
      w = this.plan.textWidth
    }
    return this.drawingXml(img, w, h)
  }

  private drawingXml(img: { rel: string; name: string }, w: number, h: number): string {
    const cx = Math.round(w * EMU_PER_PT)
    const cy = Math.round(h * EMU_PER_PT)
    const id = ++this.drawingId
    this.counts.images++
    return (
      `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
      `<wp:docPr id="${id}" name="图片 ${id}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>` +
      '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
      `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="${escAttr(img.name)}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${img.rel}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic>` +
      '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    )
  }

  private imageCache = new Map<string, { rel: string; name: string; width?: number; height?: number } | undefined>()

  private loadImage(src: string, id: string): { rel: string; name: string; width?: number; height?: number } | undefined {
    if (this.imageCache.has(src)) return this.imageCache.get(src)
    let data: Buffer | undefined
    try {
      const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(src)
      if (m) data = m[2] ? Buffer.from(m[3]!, 'base64') : Buffer.from(decodeURIComponent(m[3]!), 'utf8')
      else data = fs.readFileSync(nodePath.resolve(this.opts.baseDir ?? process.cwd(), src))
    } catch (e) {
      this.warn(`图 ${id} 的图片读不到（${src.slice(0, 80)}：${e instanceof Error ? e.message : String(e)}），只写了图名和资料来源`)
      this.imageCache.set(src, undefined)
      return undefined
    }
    const kind = imageKind(data, src)
    if (kind.ext === 'svg') this.warn(`图 ${id} 是 SVG，旧版 Word 可能显示不了`)
    if (kind.ext === 'bin') this.warn(`图 ${id} 认不出图片格式，原样嵌入`)
    const name = `image${this.media.size + 1}.${kind.ext}`
    this.media.set(src, name)
    this.files.push({ name: `word/media/${name}`, data })
    const rel = this.rel('image', `media/${name}`)
    const out = { rel, name, ...kind.size }
    this.imageCache.set(src, out)
    return out
  }

  // ---- 目录

  /** 一条目录：题名、制表符（右对齐带点）、PAGEREF 页码域，整条是指向标题书签的超链接。返回 [样式, 段落内容]。 */
  private tocLine(it: TocItem, text: string, first: string): [string, string] {
    const bm = this.bookmarks.get(it.id)!
    const style = SID.toc[Math.min(it.level, this.plan.toc.depth) - 1]!
    const inner = `${this.textRun(text)}<w:r><w:tab/></w:r>${fld(`PAGEREF ${bm} \\h`)}`
    return [style, `${first}<w:hyperlink w:anchor="${bm}" w:history="1">${inner}</w:hyperlink>`]
  }

  /** 中文目录：目录域，域结果里写好按当前标题生成的条目（页码空着，Word 更新域时填）。 */
  tocZh() {
    const begin = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-${this.plan.toc.depth}" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>`
    const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    const items = this.tocItems
    if (!items.length) {
      this.p(SID.toc[0], begin + end)
      return
    }
    items.forEach((it, i) => {
      const sep = this.plan.headingSep[it.level - 1] ?? '　'
      const text = (it.label ? it.label + sep : '') + it.text
      const [style, body] = this.tocLine(it, text, i === 0 ? begin : '')
      this.p(style, body + (i === items.length - 1 ? end : ''))
      this.generated.push({ where: '目录', text })
      this.counts.tocEntries++
    })
  }

  /** 英文目录：Word 生成不了，写成固定条目；页码是指向各标题书签的 PAGEREF 域。 */
  tocEn() {
    const missing: string[] = []
    for (const it of this.tocItems) {
      const el = enLabel(it.label)
      if (!it.en) missing.push(`${it.label ?? ''}${it.text}`)
      const text = [el, it.en].filter(Boolean).join(el && it.en ? ' ' : '')
      const [style, body] = this.tocLine(it, text, '')
      this.p(style, body)
      if (text) this.generated.push({ where: '英文目录', text })
      this.counts.tocEntries++
    }
    if (missing.length) this.warn(`这些标题没有英文名，英文目录里题名留空：${missing.join('、')}`)
    this.warn('英文目录是固定条目：标题改了要手动改；页码是 PAGEREF 域，更新域时会填')
  }

  // ---- 分节、页眉页脚

  openSection(sect: Section) {
    if (this.sections.length) this.closeSection()
    this.sections.push({ sect, end: -1 })
  }

  closeSection() {
    const cur = this.sections.at(-1)
    if (!cur || cur.end >= 0) return
    if (this.body.at(-1)?.t !== 'p' || this.body.length === 0) this.p(SID.body, '')
    cur.end = this.body.length - 1
  }

  headerPart(kind: 'hdr' | 'ftr', style: string, body: string, pPrExtra = ''): string {
    const n = ++this.hfNo
    const name = `${kind === 'hdr' ? 'header' : 'footer'}${n}.xml`
    this.files.push({ name: `word/${name}`, data: `${DECL}<w:${kind} ${W_NS}><w:p><w:pPr><w:pStyle w:val="${style}"/>${pPrExtra}</w:pPr>${body}</w:p></w:${kind}>` })
    return this.rel(kind === 'hdr' ? 'header' : 'footer', name)
  }

  sectPr(s: Section, geom: PageGeometry, fn: boolean): string {
    const p = this.plan
    let x = '<w:sectPr>'
    if (s.headers) x += `<w:headerReference w:type="default" r:id="${s.headers.default}"/>${s.headers.even ? `<w:headerReference w:type="even" r:id="${s.headers.even}"/>` : ''}`
    if (s.footers) x += `<w:footerReference w:type="default" r:id="${s.footers.default}"/>${s.footers.even ? `<w:footerReference w:type="even" r:id="${s.footers.even}"/>` : ''}`
    if (fn) x += `<w:footnotePr><w:numFmt w:val="${p.footnote.numFmt}"/><w:numRestart w:val="${p.footnote.restart}"/></w:footnotePr>`
    x += `<w:type w:val="${s.start}"/><w:pgSz w:w="${tw(p.paper.width)}" w:h="${tw(p.paper.height)}"/>`
    x += `<w:pgMar w:top="${tw(geom.top)}" w:right="${tw(geom.right)}" w:bottom="${tw(geom.bottom)}" w:left="${tw(geom.left)}" w:header="${tw(geom.header)}" w:footer="${tw(geom.footer)}" w:gutter="0"/>`
    if (s.pgNum) x += `<w:pgNumType w:fmt="${s.pgNum.fmt}"${s.pgNum.start !== undefined ? ` w:start="${s.pgNum.start}"` : ''}/>`
    x += `<w:cols w:space="425"/><w:docGrid w:linePitch="${tw(p.gridPitch)}"/></w:sectPr>`
    return x
  }

  /** 把 sectPr 挂到每一节的最后一段上；最后一节的 sectPr 放在 body 末尾。 */
  finishSections(fn: boolean) {
    this.closeSection()
    this.sections.forEach((s, i) => {
      const geom = this.plan.pages[s.sect.page]
      const xml = this.sectPr(s.sect, geom, fn)
      if (i === this.sections.length - 1) return
      const el = this.body[s.end]
      if (el?.t === 'p') el.sectPr = xml
    })
    this.counts.sections = this.sections.length
  }

  lastSectPr(fn: boolean): string {
    const s = this.sections.at(-1)
    return s ? this.sectPr(s.sect, this.plan.pages[s.sect.page], fn) : ''
  }

  get badCharCount() {
    return this.badChars
  }

  get leadingWhitespaceCount() {
    return this.leadingWhitespaceParagraphs
  }
}

// ---------------------------------------------------------------- 图片

function imageKind(data: Buffer, src: string): { ext: string; size?: { width: number; height: number } } {
  const px = (w: number, h: number) => ({ width: w * 0.75, height: h * 0.75 }) // 没有 dpi 信息时按 96 dpi
  if (data.length > 24 && data.readUInt32BE(0) === 0x89504e47) return { ext: 'png', size: px(data.readUInt32BE(16), data.readUInt32BE(20)) }
  if (data.length > 4 && data[0] === 0xff && data[1] === 0xd8) {
    for (let i = 2; i + 9 < data.length; ) {
      if (data[i] !== 0xff) break
      const marker = data[i + 1]!
      const len = data.readUInt16BE(i + 2)
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { ext: 'jpeg', size: px(data.readUInt16BE(i + 7), data.readUInt16BE(i + 5)) }
      i += 2 + len
    }
    return { ext: 'jpeg' }
  }
  if (data.subarray(0, 4).toString('latin1') === 'GIF8') return { ext: 'gif', size: px(data.readUInt16LE(6), data.readUInt16LE(8)) }
  if (data.subarray(0, 2).toString('latin1') === 'BM') return { ext: 'bmp' }
  if (/\.svg$/i.test(src) || /^\s*(<\?xml[^>]*>\s*)?<svg/.test(data.subarray(0, 200).toString('utf8'))) return { ext: 'svg' }
  return { ext: 'bin' }
}

const MEDIA_TYPES: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', bin: 'application/octet-stream' }

// ---------------------------------------------------------------- 入口

/** 档案提供了学校规范声明模板（preferTemplate）时，生成与 PDF 一致的声明部分列表。 */
function resolveWordDeclParts(
  rawDeclParts: readonly Part[],
  hasCoverPart: boolean,
  profile: Profile,
): { parts: Part[]; generated: { where: string; text: string }[]; warnings: string[]; usedIds: string[] } {
  // 局部正文片段（既无原稿声明页，也无原稿封面）不凭空补声明节，也不读取声明格式项
  if (!rawDeclParts.length && !hasCoverPart) return { parts: [], generated: [], warnings: [], usedIds: [] }
  const usedIds = new Set<string>()
  const note = (it: { id: string } | undefined) => { if (it) usedIds.add(it.id) }
  note(findItem(profile, '封面', '内容', { slot: 'rows' }))
  const coverForm = formRows(profile, '封面', 'rows') !== undefined
  note(findItem(profile, '声明页', '顺序'))
  const want = declOrder(profile)
  for (const prop of ['字体', '字号', '行距'] as const) {
    for (const slot of ['title', 'body', undefined] as const) {
      note(findItem(profile, '声明页', prop, slot ? { slot } : {}))
    }
  }
  const hasSpecDecl =
    hasDeclLayout(profile) &&
    (coverForm ||
      want.some((k) => {
        const it = findItem(profile, '声明页', '内容', { slot: k })
        note(it)
        return hasDeclarationBody(declTemplate(profile, k)) && it !== undefined && it.source.kind !== 'default'
      }))
  if (!hasSpecDecl) return { parts: [...rawDeclParts], generated: [], warnings: [], usedIds: [...usedIds] }

  const warnings: string[] = []
  const generated: { where: string; text: string }[] = []
  let fromDoc: Declaration[]
  try {
    fromDoc = declarationsFromDoc(rawDeclParts)
  } catch (e) {
    warnings.push(`Word：原稿声明无法直接转换（${(e as Error).message}），改用档案模板文字`)
    fromDoc = []
  }
  const list: Declaration[] = []
  const emittedKeys = new Set<DeclKey>()
  const usedDoc = new Set<Declaration>()
  const bodyKeysOf = (d: Declaration) => declKeysInText(d.paras.filter((x) => x.kind !== 'T').map((x) => inlineText(x.content)).join(''))
  const markEmittedDoc = (d: Declaration) => {
    if (d.key) emittedKeys.add(d.key)
    for (const k of bodyKeysOf(d)) emittedKeys.add(k)
  }
  const markEmittedTpl = (key: DeclKey, d: Declaration) => {
    emittedKeys.add(key)
    for (const k of bodyKeysOf(d)) if (k === key || !hasDeclarationBody(declTemplate(profile, k))) emittedKeys.add(k)
  }
  const docCovering = (key: DeclKey) => fromDoc.find((x) => !usedDoc.has(x) && (x.key === key || bodyKeysOf(x).includes(key)))

  for (const key of want) {
    if (emittedKeys.has(key)) continue
    const d = fromDoc.find((x) => !usedDoc.has(x) && x.key === key) ?? docCovering(key)
    const tplItem = findItem(profile, '声明页', '内容', { slot: key })
    note(tplItem)
    const rawParas = declTemplate(profile, key)
    const paras = hasDeclarationBody(rawParas) ? rawParas : undefined
    const preferTemplate = !!paras && (coverForm || (tplItem !== undefined && tplItem.source.kind !== 'default'))
    if (d && !preferTemplate) {
      usedDoc.add(d)
      list.push(d)
      markEmittedDoc(d)
    } else {
      if (d) {
        const dKeys = bodyKeysOf(d)
        const tplKeys = paras ? declKeysInText(paras.filter((x) => x.kind !== 'T').map((p) => inlineText(p.content)).join('')) : []
        const uncovered = dKeys.filter((k) => {
          if (k === key || tplKeys.includes(k)) return false
          note(findItem(profile, '声明页', '内容', { slot: k }))
          return !hasDeclarationBody(declTemplate(profile, k))
        })
        if (uncovered.length) {
          usedDoc.add(d)
          list.push(d)
          markEmittedDoc(d)
          continue
        }
        usedDoc.add(d)
        const same = normText(d.paras.map((x) => inlineText(x.content)).join('')) === normText(paras!.map((x) => inlineText(x.content)).join(''))
        if (!same) warnings.push(`Word：原稿里的${declTitle(d) || DECL_NAME[key]}和档案模板文字不同，按模板文字导出`)
      }
      if (!paras) continue
      const genDecl: Declaration = { key, paras, parts: [] }
      list.push(genDecl)
      for (const k of bodyKeysOf(genDecl)) note(findItem(profile, '声明页', '内容', { slot: k }))
      markEmittedTpl(key, genDecl)
    }
  }
  for (const o of fromDoc.filter((x) => !usedDoc.has(x))) {
    const oKeys = declKeysInText(o.paras.map((p) => inlineText(p.content)).join(''))
    if (coverForm || (oKeys.length > 0 && oKeys.every((k) => emittedKeys.has(k)))) continue
    list.push(o)
    markEmittedDoc(o)
  }

  let seq = 0
  const parts: Part[] = []
  for (const d of list) {
    if (d.parts.length) {
      parts.push(...d.parts)
      continue
    }
    const pid = `~decl-${d.key ?? ++seq}`
    const blocks: Block[] = d.paras.map((p, bi) => {
      const text = inlineText(p.content)
      if (text) generated.push({ where: '声明页', text })
      if (p.kind === 'T') return { id: `${pid}-b${bi}`, kind: 'heading', level: 1, content: p.content }
      const role = p.kind === 'S' || p.kind === 'D' ? 'signature' : 'body'
      const content: Inline[] = p.kind === 'H' || p.kind === 'K' ? p.content.map((c) => (c.t === 'text' ? { ...c, b: true } : c)) : p.content
      return { id: `${pid}-b${bi}`, kind: 'paragraph', role, content }
    })
    parts.push({ kind: 'declaration', id: pid, blocks, footnotes: [] })
  }
  return { parts, generated, warnings, usedIds: [...usedIds] }
}

/** Doc + 档案 → docx 的字节和一份报告。 */
export function exportDocx(rawDoc: Doc, profile: Profile, opts: ExportOptions = {}): ExportResult {
  const t0 = performance.now()
  // 和 PDF 排版一样：按档案重编各级标题编号，并按“全文/顺序”重排各部分先后（避免 PDF 改好了而 Word 还是原稿旧顺序和旧编号）
  const numbered = applyProfileNumbering(rawDoc, profile)
  const refItalic = applyRefContainerItalics(numbered.doc, profile)
  const order = resolveOrder(profile)
  const rawCoverOnly = refItalic.doc.parts.filter((p) => order.group.get(p.kind) === 'cover' && p.kind !== 'declaration')
  const rawDeclOnly = refItalic.doc.parts.filter((p) => p.kind === 'declaration')
  const resolvedDecl = resolveWordDeclParts(rawDeclOnly, rawCoverOnly.length > 0, profile)
  const coverParts = [...rawCoverOnly, ...resolvedDecl.parts]
    .map((p, i) => ({ p, i }))
    .sort((a, b) => {
      const ra = order.cover.indexOf(a.p.kind === 'declaration' ? 'declaration' : 'cover')
      const rb = order.cover.indexOf(b.p.kind === 'declaration' ? 'declaration' : 'cover')
      return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb) || a.i - b.i
    })
    .map(({ p }) => p)
  const { front, main } = orderParts(refItalic.doc.parts, order)
  const doc: Doc = { ...refItalic.doc, parts: [...coverParts, ...front, ...main] }
  const plan = planWord(profile, doc)
  for (const id of resolvedDecl.usedIds) plan.reader.used.add(id)
  for (const id of refItalic.usedItemIds) plan.reader.used.add(id)
  for (const id of numbered.usedItemIds ?? []) plan.reader.used.add(id)
  const w = new Writer(doc, plan, opts)
  w.generated.push(...resolvedDecl.generated)
  w.warnings.push(...numbered.warnings, ...resolvedDecl.warnings, ...plan.warnings)
  const title = doc.meta.title?.split('\n')[0]?.trim() || undefined
  const hp = plan.header
  const pnPlan = plan.pageNumbers
  const usesTitle = !!hp && (hp.odd === 'title' || hp.even === 'title' || HEADER_POS.some((pos) => hp.pieces?.[pos]?.odd === 'title' || hp.pieces?.[pos]?.even === 'title'))
  if (usesTitle && !title) w.warn('文档没有论文题目（meta.title），页眉上该写题目的页空着')
  // 奇偶页页眉或页码对齐不一样时才开奇偶页不同
  const headerKey = (c: HeaderContent | undefined) => (!c ? 'none' : typeof c === 'string' ? c : `text:${c.text}`)
  const headerDiff = !!hp && (hp.pieces ? HEADER_POS.some((pos) => headerKey(hp.pieces?.[pos]?.odd) !== headerKey(hp.pieces?.[pos]?.even)) : headerKey(hp.odd) !== headerKey(hp.even))
  const footerDiff = !!pnPlan && (pnPlan.alignOdd ?? pnPlan.align) !== (pnPlan.alignEven ?? pnPlan.align)
  const evenOdd = headerDiff || footerDiff
  const jcAttr = (al: Align | undefined, base: Align) => (!al || al === base ? '' : `<w:jc w:val="${al === 'justify' ? 'both' : al}"/>`)
  // 页眉的固定文字可以引 Doc.meta（同 PDF 排版的 headerFill），并清理残留模板占位词
  const headerText = (text: string) => {
    const f = fillTemplate(text, doc.meta)
    for (const k of f.missing) w.warn(`页眉“${text}”：文档没有给 meta.${k}，这一处空着`)
    const cleaned = resolvePlaceholders(f.text, doc.meta)
    for (const u of cleaned.unresolved) w.warn(`页眉模板含占位词「${u}」，文档元数据未给对应值，已留空`)
    return cleaned.text
  }

  // 分节：封面和声明一节；前置、正文部分里每个有标题的部分另起一节
  let cur: Section | undefined
  let hadHeaderInDoc = false
  let hadFooterInDoc = false
  const numberedGroupStarted = new Set<PageGroup>()
  for (const part of doc.parts) {
    const group = order.group.get(part.kind) ?? GROUP_OF[part.kind]
    const title0 = partTitle(part)
    const isTocPart = part.kind === 'toc' || part.kind === 'toc-en'
    const decl = part.kind === 'declaration'
    if (!cur || group !== cur.group || (group !== 'cover' && (title0 || isTocPart)) || decl) {
      // 封面单独一节；每份声明一节（档案要求时另起奇数页）；前置、正文部分按规范奇数页起始规则或双面正文首节另起奇数页
      const partOdd = plan.oddParts.includes(part.kind)
      const mainFirstDuplex = Boolean(cur && cur.group !== 'main' && group === 'main' && plan.duplex)
      const odd =
        group === 'cover'
          ? decl && (plan.declarationOdd || partOdd)
          : mainFirstDuplex || partOdd || (!!(title0 || isTocPart) && plan.oddStart)
      const sect: Section = { group, page: decl ? 'declaration' : group, start: cur && odd ? 'oddPage' : 'nextPage' }
      const namedInCover = (on: typeof pnPlan extends undefined ? never : NonNullable<typeof pnPlan>['on']) =>
        on.kinds.includes(part.kind) && !on.except?.includes(part.kind)
      const wantFooter = !!pnPlan && (group === 'cover' ? namedInCover(pnPlan.on) : presentOn(pnPlan.on, group, part.kind))
      const wantHeader = !!hp && (group === 'cover' ? namedInCover(hp.on) : presentOn(hp.on, group, part.kind))
      if (pnPlan && wantFooter) {
        const numGroup: 'front' | 'main' = group === 'main' ? 'main' : 'front'
        const fmt = numGroup === 'front' ? pnPlan.front : pnPlan.main
        const isFirstNumbered = !numberedGroupStarted.has(numGroup)
        numberedGroupStarted.add(numGroup)
        sect.pgNum = { fmt, ...(isFirstNumbered ? { start: 1 } : {}) }
        const footer = fld('PAGE')
        const oddAl = numGroup === 'front' && pnPlan.frontAlign ? pnPlan.frontAlign : pnPlan.alignOdd
        const evenAl = numGroup === 'front' && pnPlan.frontAlign ? pnPlan.frontAlign : pnPlan.alignEven
        sect.footers = {
          default: w.headerPart('ftr', SID.footer, footer, jcAttr(oddAl, pnPlan.align)),
          ...(evenOdd ? { even: w.headerPart('ftr', SID.footer, footer, jcAttr(evenAl, pnPlan.align)) } : {}),
        }
        hadFooterInDoc = true
      } else if (pnPlan && group !== 'cover' && hadFooterInDoc) {
        // Word 默认继承上一节的页脚（linkToPrevious）：显式写空页脚，避免“目录不编页码”继承摘要的页码
        sect.footers = {
          default: w.headerPart('ftr', SID.footer, ''),
          ...(evenOdd ? { even: w.headerPart('ftr', SID.footer, '') } : {}),
        }
      }
      if (hp && wantHeader) {
        const style = group === 'front' ? hp.frontStyle : SID.header
        const content = (src: HeaderContent | undefined) => {
          if (!src || src === 'none') return ''
          if (typeof src === 'object') {
            const text = headerText(src.text)
            if (text) w.generated.push({ where: '页眉', text })
            return text ? `<w:r><w:t xml:space="preserve">${escText(text)}</w:t></w:r>` : ''
          }
          if (src === 'title') {
            if (title) w.generated.push({ where: '页眉', text: title })
            return title ? `<w:r><w:t xml:space="preserve">${escText(title)}</w:t></w:r>` : ''
          }
          if (!title0) {
            if (!isTocPart) return ''
            const rawTocT = part.kind === 'toc' ? plan.toc.title : plan.toc.titleEn
            const text = rawTocT && rawTocT.trim().length <= 16 && !/[的及与和页码章节示明至少]/.test(rawTocT) ? rawTocT.trim() : part.kind === 'toc' ? '目录' : 'Contents'
            w.generated.push({ where: '页眉', text })
            return `<w:r><w:t xml:space="preserve">${escText(text)}</w:t></w:r>`
          }
          const text = (title0.label ? title0.label + (plan.headingSep[0] ?? '　') : '') + inlineText(title0.content)
          w.generated.push({ where: '页眉', text })
          // 章标题是一级标题样式：用样式引用域取本页的章名；别的部分（摘要、目录、参考文献、致谢……）各是一节，写固定文字
          return part.kind === 'chapter' ? fld('STYLEREF 1 \\* MERGEFORMAT', text) : `<w:r><w:t xml:space="preserve">${escText(text)}</w:t></w:r>`
        }
        const renderLine = (parity: 'odd' | 'even') => {
          if (!hp.multiSlot || !hp.pieces) return content(parity === 'odd' ? hp.odd : hp.even)
          const l = content(hp.pieces.left?.[parity])
          const c = content(hp.pieces.center?.[parity])
          const r = content(hp.pieces.right?.[parity])
          if (!l && !c && !r) return ''
          const tab = '<w:r><w:tab/></w:r>'
          return r ? `${l}${tab}${c}${tab}${r}` : c ? `${l}${tab}${c}` : l
        }
        sect.headers = {
          default: w.headerPart('hdr', style, renderLine('odd')),
          ...(evenOdd ? { even: w.headerPart('hdr', style, renderLine('even')) } : {}),
        }
        hadHeaderInDoc = true
      } else if (hp && group !== 'cover' && hadHeaderInDoc) {
        // 显式写无底框的空页眉，避免不排页眉的节继承上一节的页眉和页眉线
        sect.headers = {
          default: w.headerPart('hdr', SID.body, ''),
          ...(evenOdd ? { even: w.headerPart('hdr', SID.body, '') } : {}),
        }
      }
      w.openSection(sect)
      cur = sect
    }
    w.part(part)
  }
  if (!doc.parts.length) w.openSection({ group: 'main', page: 'main', start: 'nextPage' })
  const hasFn = w.footnotes.length > 0
  w.finishSections(hasFn)
  if (w.badCharCount) w.warn(`有 ${w.badCharCount} 个 XML 不允许的控制字符（看不见的字），没有写进 Word`)
  if (w.leadingWhitespaceCount) {
    const body = plan.styles.find((s) => s.id === SID.body)?.look
    const chars = body && body.size > 0 ? Math.round(body.indent.first / body.size) : 0
    w.warn(`原稿有 ${w.leadingWhitespaceCount} 段用空格缩进，已改成首行缩进 ${chars} 字符`)
  }

  // ---- document.xml
  const bodyXml = w.body
    .map((e) => {
      if (e.t === 'tbl') return e.xml
      const pPr = `${e.style ? `<w:pStyle w:val="${e.style}"/>` : ''}${e.pPr ?? ''}${e.sectPr ?? ''}`
      return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${e.body}</w:p>`
    })
    .join('')
  const document = `${DECL}<w:document ${W_NS}><w:body>${bodyXml}${w.lastSectPr(hasFn)}</w:body></w:document>`

  // ---- 其他部件
  const body = plan.styles.find((s) => s.id === SID.body)!.look!
  const fonts = new Set<string>()
  for (const s of plan.styles) if (s.look) for (const f of [s.look.cjk, s.look.latin]) if (f) fonts.add(f)
  const fontTable =
    `${DECL}<w:fonts xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    [...fonts]
      .map((f) => {
        const a = FONT_ALIASES[f]
        return `<w:font w:name="${escAttr(f)}">${a ? `<w:altName w:val="${a.alt}"/><w:charset w:val="${a.charset}"/>` : ''}<w:family w:val="auto"/><w:pitch w:val="variable"/></w:font>`
      })
      .join('') +
    '</w:fonts>'
  const settings =
    `${DECL}<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:zoom w:percent="100"/><w:defaultTabStop w:val="420"/>` +
    (evenOdd ? '<w:evenAndOddHeaders/>' : '') +
    '<w:characterSpacingControl w:val="doNotCompress"/><w:updateFields w:val="true"/>' +
    (hasFn ? `<w:footnotePr><w:numFmt w:val="${plan.footnote.numFmt}"/><w:numRestart w:val="${plan.footnote.restart}"/><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>` : '') +
    '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>' +
    '<w:themeFontLang w:val="en-US" w:eastAsia="zh-CN"/><w:decimalSymbol w:val="."/><w:listSeparator w:val=","/></w:settings>'
  const sepPara = (kind: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLineChars="0" w:firstLine="0"/></w:pPr><w:r><w:${kind}/></w:r></w:p>`
  const footnotes =
    `${DECL}<w:footnotes ${W_NS}><w:footnote w:type="separator" w:id="-1">${sepPara('separator')}</w:footnote>` +
    `<w:footnote w:type="continuationSeparator" w:id="0">${sepPara('continuationSeparator')}</w:footnote>${w.footnotes.join('')}</w:footnotes>`

  w.rel('styles', 'styles.xml')
  w.rel('settings', 'settings.xml')
  w.rel('fontTable', 'fontTable.xml')
  if (hasFn) w.rel('footnotes', 'footnotes.xml')
  const docRels = `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${w.rels.map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${escAttr(r.target)}"/>`).join('')}</Relationships>`
  const rootRels =
    `${DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>` +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
    `<Relationship Id="rId3" Type="${REL}/extended-properties" Target="docProps/app.xml"/></Relationships>`
  const core =
    `${DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `${title ? `<dc:title>${escText(title.replace(BAD_XML, ''))}</dc:title>` : ''}<dc:creator>nlfm</dc:creator></cp:coreProperties>`
  const app = `${DECL}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>nlfm-engine</Application></Properties>`

  const parts: ZipFile[] = [
    { name: 'word/document.xml', data: document },
    { name: 'word/styles.xml', data: stylesXml(plan.styles, body) },
    { name: 'word/settings.xml', data: settings },
    { name: 'word/fontTable.xml', data: fontTable },
    ...(hasFn ? [{ name: 'word/footnotes.xml', data: footnotes }] : []),
    ...w.files,
    { name: 'word/_rels/document.xml.rels', data: docRels },
    { name: '_rels/.rels', data: rootRels },
    { name: 'docProps/core.xml', data: core },
    { name: 'docProps/app.xml', data: app },
  ]
  const exts = new Set(parts.map((p) => nodePath.posix.extname(p.name).slice(1)).filter((e) => e && e !== 'xml' && e !== 'rels'))
  const override = (name: string, type: string) => `<Override PartName="/${name}" ContentType="${type}"/>`
  const types =
    `${DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    [...exts].map((e) => `<Default Extension="${e}" ContentType="${MEDIA_TYPES[e] ?? 'application/octet-stream'}"/>`).join('') +
    override('word/document.xml', `${CT}.document.main+xml`) +
    override('word/styles.xml', `${CT}.styles+xml`) +
    override('word/settings.xml', `${CT}.settings+xml`) +
    override('word/fontTable.xml', `${CT}.fontTable+xml`) +
    (hasFn ? override('word/footnotes.xml', `${CT}.footnotes+xml`) : '') +
    parts
      .filter((p) => /^word\/(header|footer)\d+\.xml$/.test(p.name))
      .map((p) => override(p.name, `${CT}.${p.name.includes('header') ? 'header' : 'footer'}+xml`))
      .join('') +
    override('docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml') +
    override('docProps/app.xml', 'application/vnd.openxmlformats-officedocument.extended-properties+xml') +
    '</Types>'
  const docx = writeZip([{ name: '[Content_Types].xml', data: types }, ...parts])

  const P = plan.reader
  const report: ExportReport = {
    bytes: docx.byteLength,
    ms: Math.round(performance.now() - t0),
    counts: w.counts,
    styles: plan.styles.map((s) => ({ id: s.id, name: s.name, ...(s.part ? { part: s.part } : {}) })),
    page: { paper: plan.paper, ...plan.pages, gridPitch: round2(plan.gridPitch) },
    spacing: {
      parts: Object.fromEntries(
        [...new Set([...plan.spacing.before.keys(), ...plan.spacing.after.keys()])].map((k) => [
          k,
          { before: round2(plan.spacing.before.get(k) ?? 0), after: round2(plan.spacing.after.get(k) ?? 0), ...(plan.spacing.contextual.has(k) ? { contextual: true } : {}) },
        ]),
      ),
      pairs: plan.spacing.pairs.filter((x) => x.count > 0 || profile.items.find((it) => it.id === x.id)?.pair?.from === x.from),
    },
    predicted: plan.predicted,
    warnings: w.warnings,
    defaults: P.defaults,
    unusedItems: profile.items.filter((it) => !P.used.has(it.id)).map((it) => ({ id: it.id, part: it.part, prop: it.prop, say: it.say })),
    generated: w.generated,
    tocOutside: w.tocOutside,
  }
  return { docx, report }
}
