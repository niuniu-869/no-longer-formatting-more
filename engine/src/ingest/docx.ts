// docx → 原始块（SPEC 3.6 第一步）。直接解 docx 里的 XML，只搬运文字、记线索，不判断角色。
//
// 读什么：正文（document.xml）的段落、表格、图片、公式、文本框，脚注和尾注（footnotes.xml、endnotes.xml）。
// 不读：页眉页脚（引擎重新生成）、批注、修订里删掉的文字（照 Word 的“接受修订”显示）。
//
// 文字的规矩：
// - w:t 原样；w:tab 是 "\t"；手打的空格、全角空格原样留着。
// - 域（fldChar / fldSimple）只取结果文字，不取指令；域的类型记进 clues.fields。
// - 自动编号显示出来的文字只进 clues.numbering，不进正文文字（Word 里它本来就不是文字）。
// - 脚注块紧跟在引用它的块（段落或表格）后面；段内的脚注标记是 { t: 'fnref', note: 脚注块 id }。
// - 没有文字的段落（空行、只装分页符的段落）不成块；它的分页记到下一块的 clues.pageBreak 上。
// - 段落里夹着图片时，按原顺序拆成“文字段、图片、文字段”几块，文字一个不少。
// - 文本框（DrawingML 的 wps:txbx 和 VML 的 v:textbox）里的段落、表格读成块，clues.textbox 为真：正文里的排在锚点所在段的后面，
//   表格单元格里的排在这张表的后面（块不能放进单元格里）。文本框里再套的文本框照样读，只读一份（AlternateContent 只取一支）。
// - 表格单元格里自动编号的段落：编号显示出来的文字写进单元格的文字（单元格没有 clues 可放）。
// - 读不进来的（Word 图表、只有形状没有图片和文字的图形、外部内容……）逐处记进 missed（位置、是什么）并提醒。表格单元格里的图片读成行内的图片。

import fs from 'node:fs'
import nodePath from 'node:path'
import type { Clues, Inline, RawBlock, RawCell } from '../model.ts'
import { finishInlines } from './inline.ts'
import { parseOmml } from './omml.ts'
import { codeOf, fromSymbolFont } from './symbol.ts'
import { Numbering } from './numbering.ts'
import { allText, descendants, kid, kids, onOff, parseXml, path, type XEl } from './xml.ts'
import { readZip, type ZipEntry } from './zip.ts'

export interface IngestOptions {
  /** 图片导出到哪个目录（不存在就建）。不给就不导出，image.src 写成包内路径，如 "word/media/image1.png"。 */
  imageDir?: string
}

export interface IngestResult {
  blocks: RawBlock[]
  /** 读得不完整、没读进来的东西（页眉页脚、批注不算，它们本来就不读）。 */
  warnings: string[]
  /** 原稿里没读进来的东西，一处一条（at 是位置，what 是什么）。warnings 里也各有一句。 */
  missed: { at: string; what: string }[]
}

// ---------------------------------------------------------------- 样式

interface PProps {
  jc?: string
  outline?: number
  numId?: string
  ilvl?: number
  pageBreakBefore?: boolean
  /** 首行缩进 twip；悬挂为负。 */
  firstLine?: number
  /** 首行缩进，百分之一字符；悬挂为负。 */
  firstLineChars?: number
}
interface RProps {
  b?: boolean
  i?: boolean
  sz?: number
  va?: string
  rStyle?: string
  /** 西文字体（w:rFonts 的 ascii，没有就 hAnsi）：Symbol 字体的字要转成 Unicode。 */
  font?: string
}
interface StyleDef {
  id: string
  name: string
  type: string
  basedOn?: string
  p: PProps
  r: RProps
}

const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>

/** 1 pt 合多少个各单位（OOXML 的“通用度量”：14.40pt、0.5in、1cm、5mm、1pc / 1pi）。 */
const PER_UNIT_PT: Record<string, number> = { pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12, pi: 12 }
/**
 * 读一个度量属性：纯数字按 base 单位（twip 是 1/20 pt、半磅是 1/2 pt），带单位的（Word 以外的软件、严格 OOXML 会写
 * “14.40pt”）换成 base 单位。认不出的（空、乱写的）返回 undefined，不让 NaN 进线索。
 */
function measureAttr(v: string | undefined, perPt: number): number | undefined {
  if (v === undefined) return undefined
  const m = /^\s*(-?\d+(?:\.\d+)?|-?\.\d+)\s*(pt|in|cm|mm|pc|pi)?\s*$/i.exec(v)
  if (!m) return undefined
  const n = Number(m[1])
  const unit = m[2]?.toLowerCase()
  const out = unit ? n * PER_UNIT_PT[unit]! * perPt : n
  return Number.isFinite(out) ? out : undefined
}
/** 整数属性（级别、跨几栏……）：认不出返回 undefined。 */
function intAttr(v: string | undefined): number | undefined {
  if (v === undefined) return undefined
  const n = Number.parseInt(v, 10)
  return Number.isFinite(n) ? n : undefined
}

function readPPr(el: XEl | undefined): PProps {
  if (!el) return {}
  const ind = kid(el, 'w:ind')
  const num = kid(el, 'w:numPr')
  const out = kid(el, 'w:outlineLvl')?.attrs['w:val']
  // 缩进是 twip（1/20 磅）；…Chars 是百分之一个字，只会是整数
  const twip = (k: string) => measureAttr(ind?.attrs[k], 20)
  const first = twip('w:firstLine')
  const hang = twip('w:hanging')
  const firstC = twip('w:firstLineChars')
  const hangC = twip('w:hangingChars')
  return defined({
    jc: kid(el, 'w:jc')?.attrs['w:val'],
    outline: intAttr(out),
    numId: kid(num, 'w:numId')?.attrs['w:val'],
    ilvl: kid(num, 'w:ilvl') ? (intAttr(kid(num, 'w:ilvl')!.attrs['w:val']) ?? 0) : undefined,
    pageBreakBefore: onOff(kid(el, 'w:pageBreakBefore')),
    firstLine: hang ? -hang : first,
    firstLineChars: hangC ? -hangC : firstC,
  })
}

function readRPr(el: XEl | undefined): RProps {
  if (!el) return {}
  const sz = kid(el, 'w:sz')?.attrs['w:val']
  return defined({
    b: onOff(kid(el, 'w:b')),
    i: onOff(kid(el, 'w:i')),
    sz: (() => {
      const v = measureAttr(sz, 2)
      return v !== undefined && v > 0 ? v / 2 : undefined
    })(),
    va: kid(el, 'w:vertAlign')?.attrs['w:val'],
    rStyle: kid(el, 'w:rStyle')?.attrs['w:val'],
    font: kid(el, 'w:rFonts')?.attrs['w:ascii'] ?? kid(el, 'w:rFonts')?.attrs['w:hAnsi'],
  })
}

class Styles {
  readonly defs = new Map<string, StyleDef>()
  readonly defaultPara?: string
  readonly docP: PProps
  readonly docR: RProps
  /** 编号样式 styleId → numId（解 numStyleLink 用）。 */
  readonly numStyles = new Map<string, string>()
  /** 表格样式 styleId → 自己写了的框线是不是看得见（没写的不在表里，沿 basedOn 找）。 */
  private tblLines = new Map<string, { visible: boolean; basedOn?: string }>()
  private memo = new Map<string, { p: PProps; r: RProps }>()

  constructor(xml: XEl | undefined) {
    this.docP = readPPr(path(xml, 'w:docDefaults', 'w:pPrDefault', 'w:pPr'))
    this.docR = readRPr(path(xml, 'w:docDefaults', 'w:rPrDefault', 'w:rPr'))
    for (const s of kids(xml, 'w:style')) {
      const id = s.attrs['w:styleId'] ?? ''
      const type = s.attrs['w:type'] ?? 'paragraph'
      const def: StyleDef = { id, type, name: kid(s, 'w:name')?.attrs['w:val'] ?? id, basedOn: kid(s, 'w:basedOn')?.attrs['w:val'], p: readPPr(kid(s, 'w:pPr')), r: readRPr(kid(s, 'w:rPr')) }
      this.defs.set(id, def)
      if (type === 'paragraph' && ['1', 'true', 'on'].includes(s.attrs['w:default'] ?? '')) this.defaultPara = id
      if (type === 'numbering' && def.p.numId) this.numStyles.set(id, def.p.numId)
      const lines = kid(kid(s, 'w:tblPr'), 'w:tblBorders')
      if (type === 'table') this.tblLines.set(id, { visible: lines ? bordersVisible(lines) : false, basedOn: lines ? undefined : def.basedOn })
    }
  }

  /** 样式链（basedOn）合并后的段落、文字属性。 */
  resolve(id: string | undefined): { p: PProps; r: RProps } {
    if (!id) return { p: {}, r: {} }
    const hit = this.memo.get(id)
    if (hit) return hit
    const chain: StyleDef[] = []
    for (let cur = this.defs.get(id); cur && chain.length < 20 && !chain.includes(cur); cur = cur.basedOn ? this.defs.get(cur.basedOn) : undefined) chain.unshift(cur)
    const out = { p: Object.assign({}, ...chain.map((s) => s.p)) as PProps, r: Object.assign({}, ...chain.map((s) => s.r)) as RProps }
    this.memo.set(id, out)
    return out
  }

  /** 表格样式带不带看得见的框线。 */
  tableLines(id: string | undefined): boolean {
    for (let k = 0, cur = id; cur && k < 20; k++) {
      const x = this.tblLines.get(cur)
      if (!x) return false
      if (x.basedOn === undefined) return x.visible
      cur = x.basedOn
    }
    return false
  }

  name(id: string | undefined): string | undefined {
    return id ? (this.defs.get(id)?.name ?? id) : undefined
  }
}

// ---------------------------------------------------------------- 一段的收集

type Seg = { kind: 'text'; inl: Inline[] } | { kind: 'image'; image: { src: string; width?: number; height?: number } }

interface Collect {
  segs: Seg[]
  fields: Set<string>
  /** 引用到的脚注、尾注（块 id）。 */
  notes: string[]
  /** 文本框里的内容（w:txbxContent），排在这一段后面。 */
  boxes: XEl[]
  /** 没读进来的图形（只有形状、图表），记位置用。 */
  shapes: string[]
  /** 分页符：出现在任何文字之前 → 本段从新页开始；之后 → 下一块从新页开始。 */
  breakBefore: boolean
  breakAfter: boolean
  /** 按字数统计的字号、加粗（只数非空白字）。 */
  sizes: Map<number, number>
  chars: number
  boldChars: number
  mathChars: number
  ommlCount: number
  ommlMathml?: string
  ommlXml?: string
}

const newCollect = (): Collect => ({ segs: [], fields: new Set(), notes: [], boxes: [], shapes: [], breakBefore: false, breakAfter: false, sizes: new Map(), chars: 0, boldChars: 0, mathChars: 0, ommlCount: 0 })

interface Field {
  instr: string
  sep: boolean
  type?: string
}

const fieldType = (instr: string) => /^\s*([A-Za-z]+)/.exec(instr)?.[1]?.toUpperCase()

const ALIGN: Record<string, Clues['align']> = { left: 'left', start: 'left', center: 'center', right: 'right', end: 'right', both: 'justify', distribute: 'justify', thaiDistribute: 'justify', lowKashida: 'justify', mediumKashida: 'justify', highKashida: 'justify' }

const EMU_PER_PT = 12700

// ---------------------------------------------------------------- 读入器

class DocxReader {
  readonly blocks: RawBlock[] = []
  readonly warnings: string[] = []
  readonly missed: { at: string; what: string }[] = []
  private seq = 0
  /** 正在读文本框里的内容（几层）。 */
  private inBox = 0
  private paraNo = 0
  private tblNo = 0
  private fields: Field[] = []
  private pendingBreak = false
  private notes = new Map<string, { el: XEl; part: string }>()
  private emittedNotes = new Set<string>()
  private exported = new Map<string, string>()
  private warned = new Set<string>()

  private zip: Map<string, ZipEntry>
  private styles: Styles
  private numbering: Numbering
  private rels: Map<string, { target: string; external: boolean }>
  private docPart: string
  private opts: IngestOptions

  constructor(zip: Map<string, ZipEntry>, styles: Styles, numbering: Numbering, rels: Map<string, { target: string; external: boolean }>, docPart: string, opts: IngestOptions) {
    this.zip = zip
    this.styles = styles
    this.numbering = numbering
    this.rels = rels
    this.docPart = docPart
    this.opts = opts
  }

  warn(msg: string) {
    if (!this.warned.has(msg)) {
      this.warned.add(msg)
      this.warnings.push(msg)
    }
  }

  /**
   * 符号字体的字转成 Unicode（ingest/symbol.ts）。没有对照的（Wingdings 2 这类）保留原字，记进 missed；
   * 这些字单独成段、记下原稿的字体（Inline 的 font），排版缺字时报得出来，导出 Word 时照原字体写回。
   */
  private symbols(font: string | undefined, text: string): { text: string; font?: string }[] {
    if (!text) return []
    const r = fromSymbolFont(font, text)
    if (!r.kept.length) return [{ text: r.text }]
    this.miss(`${this.docPart}#p${this.paraNo}`, `${font ?? '未知'} 字体的符号 ${[...new Set(r.kept.map(codeOf))].join('、')}（没有可靠的 Unicode 对照，按原字读入，成品里可能显示不出）`)
    const kept = new Set(r.kept)
    const out: { text: string; font?: string }[] = []
    for (const ch of r.text) {
      const f = kept.has(ch) ? (font ?? '未知') : undefined
      const last = out.at(-1)
      if (last && last.font === f) last.text += ch
      else out.push(f ? { text: ch, font: f } : { text: ch })
    }
    return out
  }

  /** 没读进来的东西：记一处，并提醒。 */
  miss(at: string, what: string) {
    if (this.missed.some((m) => m.at === at && m.what === what)) return
    this.missed.push({ at, what })
    this.warn(`${what}，没有读进来（${at}）`)
  }

  /** 读文本框里的内容时，块记上 textbox。 */
  private boxClue(): Pick<Clues, 'textbox'> {
    return this.inBox > 0 ? { textbox: true } : {}
  }

  addNotes(xml: XEl | undefined, kind: 'footnote' | 'endnote', part: string) {
    for (const n of kids(xml, `w:${kind}`)) {
      const type = n.attrs['w:type']
      if (type === 'separator' || type === 'continuationSeparator' || type === 'continuationNotice') continue
      this.notes.set(`${kind === 'footnote' ? 'fn' : 'en'}${n.attrs['w:id']}`, { el: n, part })
    }
  }

  private nextId() {
    return `b${++this.seq}`
  }

  // ---- 块级

  /** 一串块级元素（body、单元格、文本框、内容控件里面）。 */
  blockLevel(el: XEl) {
    for (const c of kids(el)) {
      switch (c.name) {
        case 'w:p':
          this.paragraph(c)
          break
        case 'w:tbl':
          this.table(c)
          break
        case 'w:sdt':
          this.blockLevel(kid(c, 'w:sdtContent') ?? c)
          break
        case 'w:customXml':
        case 'w:ins':
        case 'w:moveTo':
          this.blockLevel(c)
          break
        case 'mc:AlternateContent': {
          const choice = alternate(c)
          if (choice) this.blockLevel(choice)
          break
        }
        case 'w:altChunk':
          this.miss(`${this.docPart}#p${this.paraNo}`, '文档里嵌了外部内容（altChunk）')
          break
        default:
          break
      }
    }
  }

  private paraProps(p: XEl): { styleId?: string; pp: PProps; rp: RProps } {
    const pPr = kid(p, 'w:pPr')
    const styleId = kid(pPr, 'w:pStyle')?.attrs['w:val'] ?? this.styles.defaultPara
    const st = this.styles.resolve(styleId)
    const direct = readPPr(pPr)
    const pp: PProps = { ...this.styles.docP, ...st.p, ...direct }
    // 编号：段落直接写的 numPr 优先；只写了 numId 没写 ilvl 时，看样式和编号定义里绑定的级别
    if (direct.numId !== undefined) pp.ilvl = direct.ilvl ?? (st.p.numId === direct.numId ? st.p.ilvl : undefined)
    return { styleId, pp, rp: { ...this.styles.docR, ...st.r } }
  }

  private numberingOf(styleId: string | undefined, pp: PProps): string | undefined {
    if (pp.numId === undefined || pp.numId === '0') return undefined
    const ilvl = pp.ilvl ?? (styleId ? this.numbering.levelForStyle(pp.numId, styleId) : undefined) ?? 0
    return this.numbering.next(pp.numId, ilvl)
  }

  paragraph(p: XEl) {
    this.paraNo++
    const at = `${this.docPart}#p${this.paraNo}`
    const { styleId, pp, rp } = this.paraProps(p)
    const numbering = this.numberingOf(styleId, pp)
    const col = newCollect()
    for (const f of this.fields) if (f.sep && f.type) col.fields.add(f.type)
    this.inlineLevel(p, col, rp)
    const sect = path(p, 'w:pPr', 'w:sectPr')
    const sectBreak = !!sect && path(sect, 'w:type')?.attrs['w:val'] !== 'continuous'

    // 收尾：域的指令不会跨段，还没走到 separate 的域当作没有结果，免得后面的文字全被当成指令吞掉
    for (const f of this.fields) {
      if (f.sep) continue
      f.sep = true
      f.type = fieldType(f.instr)
      this.warn(`有一个域（${f.type ?? '?'}）在段落结束时还没有结果分隔符，按没有结果处理（${at}）`)
    }
    for (const what of col.shapes) this.miss(at, what)
    const segs = col.segs.filter((s) => s.kind === 'image' || s.inl.some(meaningful))
    if (!segs.length) {
      if (col.breakBefore || col.breakAfter || pp.pageBreakBefore || sectBreak) this.pendingBreak = true
      // 空段落里的脚注标记、文本框也不能丢
      this.flushBoxes(col)
      return
    }
    const size = majority(col.sizes)
    const raw = pp.firstLineChars !== undefined ? (pp.firstLineChars / 100) * (size ?? rp.sz ?? 10.5) : pp.firstLine !== undefined ? pp.firstLine / 20 : undefined
    const indent = raw !== undefined && Number.isFinite(raw) ? raw : undefined
    const base: Clues = defined({
      style: this.styles.name(styleId),
      outline: pp.outline !== undefined && pp.outline < 9 ? pp.outline + 1 : undefined,
      size,
      bold: col.chars ? col.boldChars === col.chars : undefined,
      align: pp.jc ? ALIGN[pp.jc] : undefined,
      numbering,
      at,
      fields: col.fields.size ? [...col.fields] : undefined,
      indent: indent !== undefined && indent !== 0 ? Math.round(indent * 100) / 100 : undefined,
      textbox: this.inBox > 0 || undefined,
    })
    let breakNext = this.pendingBreak || col.breakBefore || !!pp.pageBreakBefore
    let first = true
    if (segs.length > 1) this.warn(`段落里夹着图片，按原顺序拆成了几块（${at}）`)
    for (const s of segs) {
      const clues: Clues = { ...base }
      if (breakNext) clues.pageBreak = true
      breakNext = false
      if (!first) delete clues.numbering // 编号只属于第一块
      first = false
      if (s.kind === 'image') {
        delete clues.size
        delete clues.bold
        delete clues.fields
        this.blocks.push({ id: this.nextId(), content: [], clues: { shape: 'image', ...clues }, image: s.image })
      } else {
        const content = finishInlines(s.inl, true)
        const isMath = col.mathChars > 0 && col.mathChars === col.chars && segs.length === 1
        this.blocks.push({
          id: this.nextId(),
          content,
          clues: { shape: isMath ? 'equation' : 'paragraph', ...clues },
          ...(isMath
            ? {
                math: {
                  ...(col.ommlMathml ? { mathml: col.ommlMathml } : {}),
                  ...(col.ommlXml ? { omml: col.ommlXml } : {}),
                },
              }
            : {}),
        })
      }
    }
    this.flushNotes(col.notes)
    // 锚在这一段里的文本框和这一段在同一页：段后的分页落在文本框的内容后面
    const breakAfter = col.breakAfter || sectBreak
    this.pendingBreak = false
    this.flushBoxes(col)
    this.pendingBreak ||= breakAfter
  }

  private flushNotes(ids: readonly string[]) {
    for (const id of ids) {
      if (this.emittedNotes.has(id)) continue
      this.emittedNotes.add(id)
      const n = this.notes.get(id)
      if (!n) {
        this.warn(`脚注 ${id} 在脚注文件里找不到`)
        continue
      }
      const col = newCollect()
      const saved = this.fields
      this.fields = []
      let styleName: string | undefined
      let first = true
      for (const p of descendants(n.el, 'w:p')) {
        const { styleId, rp } = this.paraProps(p)
        styleName ??= this.styles.name(styleId)
        if (!first) pushInline(col, { t: 'br' })
        first = false
        this.inlineLevel(p, col, rp)
      }
      this.fields = saved
      const inl = col.segs.flatMap((s) => (s.kind === 'text' ? s.inl : []))
      if (col.segs.some((s) => s.kind === 'image')) this.miss(`${n.part}#${id}`, `脚注 ${id} 里有图片`)
      for (const what of col.shapes) this.miss(`${n.part}#${id}`, `脚注 ${id} 里${what}`)
      // 脚注里的文本框：读成块，排在脚注后面
      if (col.boxes.length) this.readBoxes(col.boxes)
      this.blocks.push({ id, content: finishInlines(inl, true), clues: defined({ shape: 'paragraph' as const, style: styleName, size: majority(col.sizes), at: `${n.part}#${id}` }) })
      // 脚注里再引用脚注（极少见）
      this.flushNotes(col.notes)
    }
  }

  private flushBoxes(col: Collect) {
    this.readBoxes(col.boxes)
  }

  private readBoxes(boxes: readonly XEl[]) {
    if (!boxes.length) return
    this.inBox++
    try {
      for (const box of boxes) this.blockLevel(box)
    } finally {
      this.inBox--
    }
  }

  table(tbl: XEl) {
    this.tblNo++
    const at = `${this.docPart}#tbl${this.tblNo}`
    const rows: RawCell[][] = []
    let headerRows = 0
    let headerDone = false
    const above = new Map<number, RawCell>() // 纵向合并：每一列正在延续的那个格子
    const notes: string[] = []
    const boxes: XEl[] = []
    const breakBefore = this.pendingBreak
    this.pendingBreak = false
    const trs = rowsOf(tbl)
    const stats: { chars: number; mathChars: number; ommlCount?: number; ommlMathml?: string; ommlXml?: string }[] = []
    let lines = false
    let r = 0
    for (const tr of trs) {
      const trPr = kid(tr, 'w:trPr')
      if (!headerDone && onOff(kid(trPr, 'w:tblHeader'))) headerRows++
      else headerDone = true
      let col = Number(kid(trPr, 'w:gridBefore')?.attrs['w:val'] ?? 0)
      const row: RawCell[] = []
      for (const tc of cellsOf(tr)) {
        const tcPr = kid(tc, 'w:tcPr')
        const span = Number(kid(tcPr, 'w:gridSpan')?.attrs['w:val'] ?? 1) || 1
        const vm = kid(tcPr, 'w:vMerge')
        const st: { chars: number; mathChars: number; ommlCount?: number; ommlMathml?: string; ommlXml?: string } = { chars: 0, mathChars: 0 }
        const content = this.cellContent(tc, notes, boxes, `${at} 第 ${r + 1} 行第 ${row.length + 1} 格`, st)
        const tcLines = kid(tcPr, 'w:tcBorders')
        if (tcLines && bordersVisible(tcLines)) lines = true
        if (vm && (vm.attrs['w:val'] ?? 'continue') === 'continue') {
          const origin = above.get(col)
          if (origin) {
            origin.rowspan = (origin.rowspan ?? 1) + 1
            // 被合并的格子里如果还有字（Word 不显示，但是文字），接到上面的格子里，不丢
            if (content.some((x) => x.t !== 'br')) origin.content = [...origin.content, { t: 'br' }, ...content]
            col += span
            continue
          }
        }
        const cell: RawCell = { content, ...(span > 1 ? { colspan: span } : {}) }
        stats.push(st)
        for (let k = col; k < col + span; k++) above.delete(k)
        if (vm) above.set(col, cell)
        row.push(cell)
        col += span
      }
      rows.push(row)
      r++
    }
    const tblPr = kid(tbl, 'w:tblPr')
    const jc = kid(tblPr, 'w:jc')?.attrs['w:val']
    // 放在无框表格里的公式（一行两三格，一格是公式，别的格是编号或空着）：读成带编号的公式块
    const own = kid(tblPr, 'w:tblBorders') ?? kid(kid(trs[0], 'w:tblPrEx'), 'w:tblBorders')
    lines ||= own ? bordersVisible(own) : this.styles.tableLines(kid(tblPr, 'w:tblStyle')?.attrs['w:val'])
    const eq = !lines && trs.length === 1 ? equationCells(rows[0] ?? [], stats) : undefined
    if (eq) {
      this.blocks.push({
        id: this.nextId(),
        content: finishInlines([...eq.math, ...(eq.label ? [{ t: 'text' as const, text: `\t${eq.label}` }] : [])], true),
        clues: defined({ shape: 'equation' as const, at, pageBreak: breakBefore || undefined, ...this.boxClue() }),
        math: {
          ...(eq.mathml ? { mathml: eq.mathml } : {}),
          ...(eq.omml ? { omml: eq.omml } : {}),
        },
      })
      this.flushNotes(notes)
      this.readBoxes(boxes)
      return
    }
    this.blocks.push({
      id: this.nextId(),
      content: [],
      clues: defined({ shape: 'table' as const, style: this.styles.name(kid(tblPr, 'w:tblStyle')?.attrs['w:val']), align: jc ? ALIGN[jc] : undefined, at, pageBreak: breakBefore || undefined, ...this.boxClue() }),
      table: { rows, ...(headerRows ? { headerRows } : {}) },
    })
    this.flushNotes(notes)
    // 单元格里的文本框：块放不进单元格，排在表的后面
    this.readBoxes(boxes)
  }

  /**
   * 单元格里的文字：多段之间用硬换行连起来；嵌套的表格摊平成文字。自动编号显示出来的文字写在这一段的最前面
   * （单元格没有 clues，编号只能进文字）。文本框收进 boxes（排在表的后面）；图片读成行内的图片（导出到 images 目录，
   * 同正文里的图）；Word 画的图形读不进来，逐处记下。
   */
  private cellContent(tc: XEl, notes: string[], boxes: XEl[], where: string, stats?: { chars: number; mathChars: number; ommlCount?: number; ommlMathml?: string; ommlXml?: string }): Inline[] {
    const out: Inline[] = []
    const walk = (el: XEl) => {
      for (const c of kids(el)) {
        if (c.name === 'w:p') {
          this.paraNo++
          const at = `${this.docPart}#p${this.paraNo}`
          const { styleId, pp, rp } = this.paraProps(c)
          const numbering = this.numberingOf(styleId, pp)
          const col = newCollect()
          this.inlineLevel(c, col, rp)
          if (stats) {
            stats.chars += col.chars
            stats.mathChars += col.mathChars
            stats.ommlCount = (stats.ommlCount ?? 0) + col.ommlCount
            if (stats.ommlCount === 1 && col.ommlMathml) stats.ommlMathml = col.ommlMathml
            else delete stats.ommlMathml
            if (stats.ommlCount === 1 && col.ommlXml) stats.ommlXml = col.ommlXml
            else delete stats.ommlXml
          }
          for (const what of col.shapes) this.miss(`${at}，${where}`, `表格单元格里${what.replace(/^有/, '有')}`)
          boxes.push(...col.boxes)
          // 单元格里的图片读成行内的图片（Inline 的 image），和文字按原来的先后排
          const inl = col.segs.flatMap((s): Inline[] => (s.kind === 'text' ? s.inl : [{ t: 'image', src: s.image.src, ...defined({ width: s.image.width, height: s.image.height }) }]))
          if (inl.some(meaningful)) {
            if (out.length) out.push({ t: 'br' })
            if (numbering) out.push({ t: 'text', text: numbering + (/[\x21-\x7e•·●○■□◆▪➢✓]$/.test(numbering) ? ' ' : '') })
            out.push(...inl)
          }
          notes.push(...col.notes)
        } else if (c.name === 'w:tbl') {
          this.warn('表格里套着表格，里面那张摊平成了文字')
          for (const tr of rowsOf(c)) for (const cc of cellsOf(tr)) walk(cc)
        } else if (c.name === 'w:sdt') walk(kid(c, 'w:sdtContent') ?? c)
        else if (c.name === 'w:customXml') walk(c)
      }
    }
    walk(tc)
    return finishInlines(out, true)
  }

  // ---- 行内

  private visible() {
    return this.fields.every((f) => f.sep)
  }

  /** 段落里（或超链接、内容控件等容器里）的行内内容。 */
  inlineLevel(el: XEl, col: Collect, prp: RProps) {
    for (const c of kids(el)) {
      switch (c.name) {
        case 'w:r':
          this.run(c, col, prp)
          break
        case 'w:hyperlink':
        case 'w:smartTag':
        case 'w:customXml':
        case 'w:ins':
        case 'w:moveTo':
        case 'w:dir':
        case 'w:bdo':
          this.inlineLevel(c, col, prp)
          break
        case 'w:sdt':
          this.inlineLevel(kid(c, 'w:sdtContent') ?? c, col, prp)
          break
        case 'w:fldSimple': {
          const instr = c.attrs['w:instr'] ?? ''
          const f: Field = { instr, sep: true, type: fieldType(instr) }
          if (f.type) col.fields.add(f.type)
          this.fields.push(f)
          this.inlineLevel(c, col, prp)
          this.fields.splice(this.fields.lastIndexOf(f), 1)
          break
        }
        case 'm:oMathPara':
        case 'm:oMath':
          if (this.visible()) {
            const parsed = parseOmml(c)
            for (const x of parsed.inlines) {
              if (x.t === 'text') {
                addText(
                  col,
                  x.text,
                  {
                    ...(x.b ? { b: true } : {}),
                    ...(x.i ? { i: true } : {}),
                    ...(x.sup ? { va: 'superscript' } : x.sub ? { va: 'subscript' } : {}),
                  },
                  true,
                )
              } else {
                pushInline(col, x)
              }
            }
            col.ommlCount++
            if (col.ommlCount === 1 && parsed.mathml) col.ommlMathml = parsed.mathml
            else delete col.ommlMathml
            if (col.ommlCount === 1 && parsed.omml) col.ommlXml = parsed.omml
            else delete col.ommlXml
          }
          break
        case 'mc:AlternateContent': {
          const choice = alternate(c)
          if (choice) this.inlineLevel(choice, col, prp)
          break
        }
        default:
          break
      }
    }
  }

  private run(r: XEl, col: Collect, prp: RProps) {
    const direct = readRPr(kid(r, 'w:rPr'))
    const cs = direct.rStyle ? this.styles.resolve(direct.rStyle).r : {}
    const rp: RProps = { ...prp, ...cs, ...direct }
    for (const c of kids(r)) this.runChild(c, col, rp)
  }

  private runChild(c: XEl, col: Collect, rp: RProps) {
    switch (c.name) {
      case 'w:t':
        if (this.visible()) for (const x of this.symbols(rp.font, allText(c))) addText(col, x.text, rp, false, x.font)
        break
      case 'w:instrText': {
        const top = this.fields.at(-1)
        if (top && !top.sep) top.instr += allText(c)
        break
      }
      case 'w:fldChar': {
        const t = c.attrs['w:fldCharType']
        if (t === 'begin') this.fields.push({ instr: '', sep: false })
        else if (t === 'separate') {
          const top = this.fields.at(-1)
          if (top) {
            top.sep = true
            top.type = fieldType(top.instr)
            if (top.type && this.visible()) col.fields.add(top.type)
          }
        } else if (t === 'end') this.fields.pop()
        break
      }
      case 'w:tab':
      case 'w:ptab':
        if (this.visible()) addText(col, '\t', rp)
        break
      case 'w:br': {
        if (!this.visible()) break
        const type = c.attrs['w:type']
        if (type === 'page' || type === 'column') {
          if (col.chars === 0) col.breakBefore = true
          else col.breakAfter = true
        } else pushInline(col, { t: 'br' })
        break
      }
      case 'w:cr':
        if (this.visible()) pushInline(col, { t: 'br' })
        break
      case 'w:noBreakHyphen':
        if (this.visible()) addText(col, '-', rp)
        break
      case 'w:sym': {
        const code = Number.parseInt(c.attrs['w:char'] ?? '', 16)
        if (this.visible() && Number.isFinite(code)) for (const x of this.symbols(c.attrs['w:font'] ?? rp.font, String.fromCodePoint(code))) addText(col, x.text, rp, false, x.font)
        break
      }
      case 'w:footnoteReference':
      case 'w:endnoteReference': {
        const id = `${c.name === 'w:footnoteReference' ? 'fn' : 'en'}${c.attrs['w:id']}`
        pushInline(col, { t: 'fnref', note: id })
        col.notes.push(id)
        break
      }
      case 'w:drawing':
        if (this.visible()) this.drawing(c, col)
        break
      case 'w:pict':
      case 'w:object':
        if (this.visible()) this.vml(c, col)
        break
      case 'mc:AlternateContent': {
        const choice = alternate(c)
        if (choice) for (const x of kids(choice)) this.runChild(x, col, rp)
        break
      }
      default:
        // w:rPr、w:lastRenderedPageBreak、w:footnoteRef、w:delText、w:softHyphen、批注标记……都不是文字
        break
    }
  }

  private drawing(d: XEl, col: Collect) {
    const box = boxesIn(d)
    if (box.length) col.boxes.push(...box)
    const blips = outside(d, 'a:blip')
    const ext = descendants(d, 'wp:extent')[0]
    if (!blips.length) {
      if (descendants(d, 'c:chart').length) col.shapes.push('有 Word 图表（chart），没有图片可导出')
      else if (!box.length) col.shapes.push('有 Word 画的图形（形状、组合图或画布），没有图片也没有文字')
      return
    }
    for (const b of blips) {
      const src = this.image(b.attrs['r:embed'] ?? b.attrs['r:link'])
      if (!src) continue
      const one = blips.length === 1 && ext
      col.segs.push({ kind: 'image', image: { src, ...(one ? { width: Number(ext.attrs.cx) / EMU_PER_PT, height: Number(ext.attrs.cy) / EMU_PER_PT } : {}) } })
    }
  }

  private vml(el: XEl, col: Collect) {
    const box = boxesIn(el)
    if (box.length) col.boxes.push(...box)
    if (el.name === 'w:object') this.warn('有嵌入对象（OLE，常见于 MathType 公式），按它的预览图读入')
    const before = col.segs.length
    for (const shape of [...outside(el, 'v:shape'), ...outside(el, 'v:rect')]) {
      const data = outside(shape, 'v:imagedata')[0]
      if (!data) continue
      const src = this.image(data.attrs['r:id'] ?? data.attrs['r:pict'])
      if (!src) continue
      const style = shape.attrs.style ?? ''
      const len = (k: string) => {
        const m = new RegExp(`${k}:\\s*([\\d.]+)(pt|in|cm|mm|px)?`).exec(style)
        if (!m) return undefined
        const v = Number(m[1])
        return ({ pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, px: 0.75 } as Record<string, number>)[m[2] ?? 'px']! * v
      }
      col.segs.push({ kind: 'image', image: { src, ...defined({ width: len('width'), height: len('height') }) } })
    }
    if (col.segs.length === before && !box.length) {
      // 没有预览图、也没有文字的：嵌入对象，或者只有线条、形状
      if (el.name === 'w:object') col.shapes.push('有嵌入对象（OLE），没有预览图')
      else if (VML_SHAPES.some((n) => outside(el, n).length)) col.shapes.push('有 Word 画的图形（VML 形状），没有图片也没有文字')
    }
  }

  /** 图片：按关系找到包里的文件，导出（给了目录时），返回 src。 */
  private image(rid: string | undefined): string | undefined {
    const rel = rid ? this.rels.get(rid) : undefined
    if (!rel) {
      this.miss(`${this.docPart}#p${this.paraNo}`, `有图片的关系 ${rid ?? ''} 找不到`)
      return undefined
    }
    if (rel.external) {
      this.miss(`${this.docPart}#p${this.paraNo}`, `有链接到外部文件的图片（${rel.target}），图片本身不在文档里`)
      return rel.target
    }
    const inZip = nodePath.posix.normalize(nodePath.posix.join(nodePath.posix.dirname(this.docPart), rel.target)).replace(/^\//, '')
    if (!this.opts.imageDir) return inZip
    const done = this.exported.get(inZip)
    if (done) return done
    const entry = this.zip.get(inZip)
    if (!entry) {
      this.warn(`图片 ${inZip} 在包里找不到`)
      return inZip
    }
    fs.mkdirSync(this.opts.imageDir, { recursive: true })
    let name = nodePath.posix.basename(inZip)
    if ([...this.exported.values()].some((f) => nodePath.basename(f) === name)) name = `${this.exported.size}-${name}`
    const file = nodePath.resolve(this.opts.imageDir, name)
    fs.writeFileSync(file, entry.read())
    this.exported.set(inZip, file)
    return file
  }
}

// ---------------------------------------------------------------- 小工具

/** 有文字意义的片段：非空白文字、引用标注、脚注标记。 */
const meaningful = (x: Inline) => (x.t === 'text' && x.text.trim() !== '') || x.t === 'cite' || x.t === 'fnref' || x.t === 'image'

const VML_SHAPES = ['v:shape', 'v:rect', 'v:line', 'v:oval', 'v:roundrect', 'v:polyline', 'v:arc', 'v:curve', 'v:group']

/**
 * 一个图形里的文本框内容（w:txbxContent）：不往文本框里面找（里面再套的文本框读里面那一段时再找），
 * AlternateContent 只看一支（Choice 和 Fallback 是同一个文本框的两种写法）。
 */
function boxesIn(el: XEl, out: XEl[] = []): XEl[] {
  for (const c of kids(el)) {
    if (c.name === 'w:txbxContent') out.push(c)
    else if (c.name === 'mc:AlternateContent') {
      const choice = alternate(c)
      if (choice) boxesIn(choice, out)
    } else boxesIn(c, out)
  }
  return out
}

/**
 * AlternateContent 取哪一支：平常取 Choice（新写法）；Choice 是 Word 画的图形（没有图片也没有文本框）、而 Fallback 里
 * 带着现成的图片（VML 的 v:imagedata 有 r:id，或 DrawingML 的 a:blip）时取 Fallback，按图片读进来。
 */
function alternate(el: XEl): XEl | undefined {
  const choice = kid(el, 'mc:Choice')
  const fallback = kid(el, 'mc:Fallback')
  if (choice && fallback && !outside(choice, 'a:blip').length && !boxesIn(choice).length) {
    const img = outside(fallback, 'v:imagedata').some((d) => d.attrs['r:id'] || d.attrs['r:pict']) || outside(fallback, 'a:blip').some((b) => b.attrs['r:embed'])
    if (img) return fallback
  }
  return choice ?? fallback
}

/** 后代里名字匹配的元素，但不进文本框（文本框里的内容另外按块读）。 */
function outside(el: XEl, name: string, out: XEl[] = []): XEl[] {
  for (const c of kids(el)) {
    if (c.name === name) out.push(c)
    if (c.name !== 'w:txbxContent') outside(c, name, out)
  }
  return out
}

/** 一行两三格里：恰好一格全是公式（OMML），别的格是公式编号或空着。返回公式的片段和编号。 */
function equationCells(
  row: readonly RawCell[],
  stats: readonly { chars: number; mathChars: number; ommlMathml?: string; ommlXml?: string }[],
): { math: Inline[]; label?: string; mathml?: string; omml?: string } | undefined {
  if (row.length < 2 || row.length > 3 || stats.length !== row.length) return undefined
  const isMath = (k: number) => stats[k]!.mathChars > 0 && stats[k]!.mathChars === stats[k]!.chars
  const mathAt = row.map((_, k) => k).filter(isMath)
  if (mathAt.length !== 1) return undefined
  let label: string | undefined
  for (const [k, c] of row.entries()) {
    if (k === mathAt[0]) continue
    if (c.content.some((x) => x.t !== 'text' && x.t !== 'br')) return undefined
    const t = c.content.map((x) => (x.t === 'text' ? x.text : '')).join('').trim()
    if (!t) continue
    if (label !== undefined || !EQ_NUMBER.test(t)) return undefined
    label = t
  }
  const mathml = stats[mathAt[0]!]!.ommlMathml
  const omml = stats[mathAt[0]!]!.ommlXml
  return { math: row[mathAt[0]!]!.content.filter((x) => x.t !== 'br'), ...(label ? { label } : {}), ...(mathml ? { mathml } : {}), ...(omml ? { omml } : {}) }
}

/** 一组框线（w:tblBorders、w:tcBorders）里有没有看得见的线。 */
function bordersVisible(el: XEl): boolean {
  return kids(el).some((b) => !['none', 'nil', ''].includes(b.attrs['w:val'] ?? 'none'))
}

/** 公式编号：（3.1）、(1-2)、（A.1）。 */
const EQ_NUMBER = /^[（(][\s\u3000]*([\dA-Z]+([\s\u3000]*[.．\-－—–][\s\u3000]*\d+)*)[\s\u3000]*[)）]$/

function rowsOf(tbl: XEl): XEl[] {
  const out: XEl[] = []
  for (const c of kids(tbl)) {
    if (c.name === 'w:tr') out.push(c)
    else if (c.name === 'w:sdt') out.push(...rowsOf(kid(c, 'w:sdtContent') ?? c))
    else if (c.name === 'w:customXml') out.push(...rowsOf(c))
  }
  return out
}

function cellsOf(tr: XEl): XEl[] {
  const out: XEl[] = []
  for (const c of kids(tr)) {
    if (c.name === 'w:tc') out.push(c)
    else if (c.name === 'w:sdt') out.push(...cellsOf(kid(c, 'w:sdtContent') ?? c))
    else if (c.name === 'w:customXml') out.push(...cellsOf(c))
  }
  return out
}

function lastTextSeg(col: Collect): Inline[] {
  const last = col.segs.at(-1)
  if (last?.kind === 'text') return last.inl
  const seg: Seg = { kind: 'text', inl: [] }
  col.segs.push(seg)
  return seg.inl
}

function pushInline(col: Collect, x: Inline) {
  lastTextSeg(col).push(x)
}

function addText(col: Collect, text: string, rp: RProps, math = false, font?: string) {
  if (!text) return
  const x: Inline = { t: 'text', text }
  if (font) x.font = font
  if (rp.b) x.b = true
  if (rp.i) x.i = true
  if (rp.va === 'superscript') x.sup = true
  if (rp.va === 'subscript') x.sub = true
  pushInline(col, x)
  const n = text.replace(/\s/g, '').length
  if (!n) return
  col.chars += n
  if (rp.b) col.boldChars += n
  if (math) col.mathChars += n
  if (rp.sz && !x.sup && !x.sub) col.sizes.set(rp.sz, (col.sizes.get(rp.sz) ?? 0) + n)
}

function majority(m: Map<number, number>): number | undefined {
  let best: number | undefined
  let n = -1
  for (const [k, v] of m) if (v > n) ((best = k), (n = v))
  return best
}

function readRels(zip: Map<string, ZipEntry>, part: string): Map<string, { target: string; external: boolean; type: string }> {
  const relPath = nodePath.posix.join(nodePath.posix.dirname(part), '_rels', `${nodePath.posix.basename(part)}.rels`)
  const out = new Map<string, { target: string; external: boolean; type: string }>()
  const e = zip.get(relPath)
  if (!e) return out
  for (const r of kids(parseXml(e.read().toString('utf8')))) {
    if (!r.name.endsWith('Relationship')) continue
    out.set(r.attrs.Id ?? '', { target: r.attrs.Target ?? '', external: r.attrs.TargetMode === 'External', type: r.attrs.Type ?? '' })
  }
  return out
}

function partXml(zip: Map<string, ZipEntry>, name: string | undefined): XEl | undefined {
  const e = name ? zip.get(name) : undefined
  return e ? parseXml(e.read().toString('utf8')) : undefined
}

// ---------------------------------------------------------------- 入口

/** docx 文件内容 → 原始块。 */
export function readDocx(data: Uint8Array, opts: IngestOptions = {}): IngestResult {
  const zip = readZip(data)
  // 主文档：_rels/.rels 里 officeDocument 指向的那个（通常是 word/document.xml）
  const root = readRels(zip, '')
  const main = [...root.values()].find((r) => r.type.endsWith('/officeDocument'))?.target.replace(/^\//, '') ?? 'word/document.xml'
  const docXml = partXml(zip, main)
  if (!docXml) throw new Error(`不是 Word 文档：包里没有 ${main}`)
  const rels = readRels(zip, main)
  const partOf = (suffix: string) => {
    const r = [...rels.values()].find((x) => x.type.endsWith(suffix) && !x.external)
    return r ? nodePath.posix.normalize(nodePath.posix.join(nodePath.posix.dirname(main), r.target)).replace(/^\//, '') : undefined
  }
  const styles = new Styles(partXml(zip, partOf('/styles')))
  const numbering = new Numbering(partXml(zip, partOf('/numbering')), styles.numStyles)
  const reader = new DocxReader(zip, styles, numbering, rels, main, opts)
  const fnPart = partOf('/footnotes')
  const enPart = partOf('/endnotes')
  reader.addNotes(partXml(zip, fnPart), 'footnote', fnPart ?? '')
  reader.addNotes(partXml(zip, enPart), 'endnote', enPart ?? '')
  const body = kid(docXml, 'w:body')
  if (!body) throw new Error('Word 文档里没有正文（w:body）')
  reader.blockLevel(body)
  const comments = partXml(zip, partOf('/comments'))
  if (comments && kids(comments, 'w:comment').length) reader.warn(`文档里有 ${kids(comments, 'w:comment').length} 条批注，批注没有读进来`)
  return { blocks: reader.blocks, warnings: reader.warnings, missed: reader.missed }
}

/** 读 docx 文件。 */
export function ingestDocx(file: string, opts: IngestOptions = {}): IngestResult {
  return readDocx(new Uint8Array(fs.readFileSync(file)), opts)
}
