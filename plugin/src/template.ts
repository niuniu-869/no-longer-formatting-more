// 规范是 Word 模板时，代码读它的节设置和样式（P14 第 3 项；A1 盲审根因 2a）。
//
// 第三次全跑里有一所的规范就是学校发的 Word 模板：节设置里页边距上下 35、左右 32 毫米，正文段落固定值 20 磅，
// 一二三级标题 18/16/14 磅，正文节页眉是学校名加“博士学位论文”。拆格式的子 agent 只读了模板里的文字，这几样都没拆出来，
// 档案用的是通行做法（2.5/2.0 厘米、小三号……），自查拿通行做法当目标，还记了“通过”。
//
// 这里由代码直接读模板（只当 zip 和 XML 读，不执行宏），出成和拆格式子 agent 交的一样的格式项（source 是 sample，refFile 是模板），
// 数照 Word 的设置写（页边距厘米、行距倍数或固定值、段前段后磅或行），和规范项走同一套换算（wordspec.ts）。
//
// 读法：
// - 先认模板的“正文章节”：带“第×章”（或大纲 1 级、标题 1 样式的“1 绪论”）的一级标题，到它后面第一个不是章的一级标题（致谢、参考文献……）为止。
//   认不出（没有章标题，或者这是一份“第×条”写成的规定）就不出正文、标题、节设置的项：那样的文档自己的排版不一定是论文的格式。
// - 节设置取正文章节所在的那一节（Word 里一节没写页眉的，沿用前一节的）；别的节页边距不一样的，在 notes 里说。
// - 正文：正文章节里不是标题、不在表格和文本框里、字数够多、不在讲格式（不含“小四”“宋体”“行距”这类词）的段落，最常见的那一种最终格式。
//   最终格式按 Word 的继承算：文档默认 → 段落样式链 → 段落直接格式；字体、字号、加粗按每一段里有字的 run 算（字符样式链 → run 直接格式），
//   不看没有字的 run（批注引用、书签这类 run 常带着别的字体）。主题字体按 theme1.xml 换成字体名。
// - 一二三级标题：正文章节里文字像“第一章 ……”“1.1 ……”“1.1.1 ……”的短段落（不在目录样式里、不带制表符），各级最常见的那一种格式。
// - 页眉：正文那一节奇数页（default）和偶数页（even，文档设了奇偶页不同才用）页眉里的字：域代码（STYLEREF）那一边写 part，
//   没有域的纯文字写 text:那段文字，页码域（PAGE）不算页眉内容。

import fs from 'node:fs'
import zlib from 'node:zlib'
import type { Engine } from './engine.ts'
import type { Flat } from './formatting.ts'

export interface TemplateRead { items: Flat[]; notes: string[]; summary: string }

// ---------------------------------------------------------------- zip 和 XML（最小实现，只读）

/** 只读中央目录，按需解压（stored / deflate）；不支持 zip64 和加密（docx 用不到），遇到就报错。 */
function readZip(buf: Buffer): Map<string, () => Buffer> {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是 zip 文件（找不到中央目录）')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  if (p === 0xffffffff) throw new Error('zip64 格式不支持')
  const out = new Map<string, () => Buffer>()
  for (let k = 0; k < count; k += 1) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 中央目录损坏')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const nlen = buf.readUInt16LE(p + 28)
    const xlen = buf.readUInt16LE(p + 30)
    const clen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nlen).toString(flags & 0x800 ? 'utf8' : 'latin1')
    p += 46 + nlen + xlen + clen
    if (flags & 1) continue
    out.set(name, () => {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
      const data = buf.subarray(start, start + csize)
      if (method === 0) return Buffer.from(data)
      if (method === 8) return zlib.inflateRawSync(data)
      throw new Error(`zip 里的 ${name} 用了不支持的压缩方式 ${method}`)
    })
  }
  return out
}

interface El { n: string; a: Record<string, string>; c: (El | string)[] }

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
const decode = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, k: string) => (k[0] === '#' ? String.fromCodePoint(k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : Number(k.slice(1))) : ENT[k] ?? m))

/** 最小的 XML 读法：元素、属性、文字；注释、处理指令、DOCTYPE 跳过。docx 的 XML 都是规整的。 */
function parseXml(xml: string): El {
  const root: El = { n: '#root', a: {}, c: [] }
  const stack: El[] = [root]
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<![^>]*>|<(\/?)([^\s>/]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g
  let last = 0
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const top = stack[stack.length - 1]!
    if (m.index > last) top.c.push(decode(xml.slice(last, m.index)))
    last = re.lastIndex
    if (m[1] !== undefined) { top.c.push(m[1]); continue }
    if (!m[3]) continue
    if (m[2]) { if (stack.length > 1) stack.pop(); continue }
    const a: Record<string, string> = {}
    for (const am of (m[4] ?? '').matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) a[am[1]!] = decode(am[2] ?? am[3] ?? '')
    const el: El = { n: m[3], a, c: [] }
    top.c.push(el)
    if (!m[5]) stack.push(el)
  }
  return root
}

const isEl = (x: El | string): x is El => typeof x !== 'string'
const kid = (el: El | undefined, n: string) => el?.c.find((x): x is El => isEl(x) && x.n === n)
const kidsOf = (el: El | undefined, n?: string) => (el?.c ?? []).filter((x): x is El => isEl(x) && (n === undefined || x.n === n))
function walk(el: El, fn: (x: El) => boolean | void): void {
  for (const k of el.c) if (isEl(k) && fn(k) !== false) walk(k, fn)
}
function desc(el: El | undefined, n: string): El[] {
  const out: El[] = []
  if (el) walk(el, (x) => { if (x.n === n) out.push(x) })
  return out
}
const textOf = (el: El): string => el.c.map((x) => (isEl(x) ? textOf(x) : x)).join('')
/** 一个 run 显示出来的字（w:t，制表符记成 \t）；不进文本框（那是别的段落）。 */
function runText(r: El): string {
  let out = ''
  walk(r, (x) => {
    if (x.n === 'w:txbxContent') return false
    if (x.n === 'w:t') { out += textOf(x); return false }
    if (x.n === 'w:tab') out += '\t'
    return true
  })
  return out
}
const val = (el: El | undefined) => el?.a['w:val']
const num = (s: string | undefined) => (s === undefined || s === '' || !Number.isFinite(Number(s)) ? undefined : Number(s))
/** 开关属性：<w:b/> 是开，w:val 是 0、false、off 是关。 */
const onOff = (el: El | undefined) => (el === undefined ? undefined : !['0', 'false', 'off'].includes(String(el.a['w:val'] ?? 'true').toLowerCase()))

// ---------------------------------------------------------------- 格式的继承

interface RunProps { cjk?: string; cjkTheme?: string; latin?: string; latinTheme?: string; halfPt?: number; bold?: boolean }
interface ParaProps { jc?: string; line?: number; lineRule?: string; before?: number; beforeLines?: number; after?: number; afterLines?: number; firstLine?: number; firstLineChars?: number; hanging?: number; hangingChars?: number; outline?: number }

function runPropsOf(rPr: El | undefined): RunProps {
  if (!rPr) return {}
  const f = kid(rPr, 'w:rFonts')
  const out: RunProps = {}
  // 同一层里写了主题字体的，主题字体优先（Word 的规矩）；一层写了某一种字体，就盖掉前面各层的这一种
  if (f && (f.a['w:eastAsia'] !== undefined || f.a['w:eastAsiaTheme'] !== undefined)) { out.cjk = f.a['w:eastAsia']; out.cjkTheme = f.a['w:eastAsiaTheme'] }
  if (f && (f.a['w:ascii'] !== undefined || f.a['w:asciiTheme'] !== undefined || f.a['w:hAnsi'] !== undefined || f.a['w:hAnsiTheme'] !== undefined)) {
    out.latin = f.a['w:ascii'] ?? f.a['w:hAnsi']
    out.latinTheme = f.a['w:asciiTheme'] ?? f.a['w:hAnsiTheme']
  }
  const sz = num(val(kid(rPr, 'w:sz')))
  if (sz !== undefined) out.halfPt = sz
  const b = onOff(kid(rPr, 'w:b'))
  if (b !== undefined) out.bold = b
  return out
}
function mergeRun(...xs: RunProps[]): RunProps {
  const out: RunProps = {}
  for (const x of xs) {
    if ('cjk' in x || 'cjkTheme' in x) { out.cjk = x.cjk; out.cjkTheme = x.cjkTheme }
    if ('latin' in x || 'latinTheme' in x) { out.latin = x.latin; out.latinTheme = x.latinTheme }
    if (x.halfPt !== undefined) out.halfPt = x.halfPt
    if (x.bold !== undefined) out.bold = x.bold
  }
  return out
}
function paraPropsOf(pPr: El | undefined): ParaProps {
  if (!pPr) return {}
  const out: ParaProps = {}
  const jc = val(kid(pPr, 'w:jc'))
  if (jc) out.jc = jc
  const sp = kid(pPr, 'w:spacing')
  if (sp) {
    const set = (k: keyof ParaProps, a: string) => { const v = num(sp.a[a]); if (v !== undefined) (out as Record<string, unknown>)[k] = v }
    set('line', 'w:line'); set('before', 'w:before'); set('beforeLines', 'w:beforeLines'); set('after', 'w:after'); set('afterLines', 'w:afterLines')
    if (sp.a['w:line'] !== undefined) out.lineRule = sp.a['w:lineRule'] ?? 'auto'
  }
  const ind = kid(pPr, 'w:ind')
  if (ind) {
    const set = (k: keyof ParaProps, a: string) => { const v = num(ind.a[a]); if (v !== undefined) (out as Record<string, unknown>)[k] = v }
    set('firstLine', 'w:firstLine'); set('firstLineChars', 'w:firstLineChars'); set('hanging', 'w:hanging'); set('hangingChars', 'w:hangingChars')
  }
  const ol = num(val(kid(pPr, 'w:outlineLvl')))
  if (ol !== undefined) out.outline = ol + 1
  return out
}
const mergePara = (...xs: ParaProps[]): ParaProps => Object.assign({}, ...xs)

interface Style { id: string; name: string; type: string; basedOn?: string; isDefault: boolean; p: ParaProps; r: RunProps }

/** 主题字体：minorEastAsia → 主题里中文那一种，minorHAnsi → 西文那一种。 */
function themeFonts(theme: El | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, tag] of [['minor', 'a:minorFont'], ['major', 'a:majorFont']] as const) {
    const f = theme ? desc(theme, tag)[0] : undefined
    if (!f) continue
    const latin = kid(f, 'a:latin')?.a.typeface
    const hans = kidsOf(f, 'a:font').find((x) => x.a.script === 'Hans')?.a.typeface
    const ea = kid(f, 'a:ea')?.a.typeface || hans
    if (latin) { out[`${key}HAnsi`] = latin; out[`${key}Ascii`] = latin }
    if (ea) out[`${key}EastAsia`] = ea
  }
  return out
}

// ---------------------------------------------------------------- 段落

interface Para {
  /** 1 起，和 nlfm docx-format 的段落序号一样（文档里所有段落按先后数）。 */
  index: number
  text: string
  section: number
  inTable: boolean
  inBox: boolean
  styleName: string
  /** 标题样式的级别（标题 1、Heading 1……）。 */
  styleLevel?: number
  p: ParaProps
  /** 有字的 run：字和最终的字体、字号、加粗。 */
  runs: { text: string; cjk?: string; latin?: string; pt?: number; bold: boolean }[]
}

const CJK = /[㐀-鿿豈-﫿]/g
const LATIN = /[A-Za-z0-9]/g
const count = (s: string, re: RegExp) => s.match(re)?.length ?? 0

/** 一段里按字数加权最多的那个值。 */
function weighted<T>(xs: readonly { w: number; v: T | undefined }[]): T | undefined {
  const m = new Map<string, { v: T; w: number }>()
  for (const x of xs) {
    if (x.v === undefined || x.w <= 0) continue
    const k = JSON.stringify(x.v)
    const cur = m.get(k)
    if (cur) cur.w += x.w
    else m.set(k, { v: x.v, w: x.w })
  }
  return [...m.values()].sort((a, b) => b.w - a.w)[0]?.v
}

/** 一段的字体、字号、加粗：中文字体按汉字数，西文字体按字母数字数，字号、加粗按字数。 */
function lookOf(p: Para) {
  return {
    cjk: weighted(p.runs.map((r) => ({ w: count(r.text, CJK), v: r.cjk }))),
    latin: weighted(p.runs.map((r) => ({ w: count(r.text, LATIN), v: r.latin }))),
    pt: weighted(p.runs.map((r) => ({ w: r.text.replace(/\s/g, '').length, v: r.pt }))),
    bold: weighted(p.runs.map((r) => ({ w: r.text.replace(/\s/g, '').length, v: r.bold }))) ?? false,
    hasLatin: p.runs.some((r) => count(r.text, LATIN) > 0),
  }
}

// ---------------------------------------------------------------- 认模板

const CHAPTER = /^第\s*[一二三四五六七八九十百零〇\d]+\s*章/
const LEVEL1_NUM = /^\d{1,2}(?![.．\d])\s*[^\s\d.．]/
const LEVEL2 = /^\d{1,2}[.．]\d{1,2}(?![.．\d])\s*\S/
const LEVEL3 = /^\d{1,2}[.．]\d{1,2}[.．]\d{1,2}(?![.．\d])\s*\S/
const ARTICLE = /^第\s*[一二三四五六七八九十百零〇\d]+\s*条/
/** 在讲格式的段落（规范的话、模板里写着“正文用宋体小四号”的说明）：它自己的排版不一定就是它说的格式，不拿来当正文。 */
const FORMAT_TALK = /初号|小初|[一二三四五六七八]号|小[一二三四五六]|宋体|黑体|楷体|仿宋|Times|Arial|行距|行间距|磅|厘米|毫米|居中|缩进|加粗|页边距|页眉|页脚|字号|字体|段前|段后/
const TOC_STYLE = /^(toc\s*\d|目录\s*\d|toc heading|目录标题)/i
/** 规定、写作指南的章节标题里常见的词：这样的文档自己排成什么样，不等于论文该排成什么样。 */
const RULE_HEADING = /要求|规范|格式|撰写|说明|规定|装订|印刷|书写|编排|编写|论文的|总则|附则|细则|办法|写作|提交|评阅|答辩|标准|须知|注意事项|内容要素|组成|结构|排版|著录|使用方法|模板|模版/
/** 规定、指南的正文常用的情态词。论文模板的占位文字（“本部分内容如下×××”“正文内容”）不用这些词。 */
const RULE_BODY = /应|须|必须|不得|不宜|要求|规定|一律|一般为/

const SIZE_NAMES: Readonly<Record<string, number>> = { 初号: 42, 小初: 36, 一号: 26, 小一: 24, 二号: 22, 小二: 18, 三号: 16, 小三: 15, 四号: 14, 小四: 12, 五号: 10.5, 小五: 9, 六号: 7.5, 小六: 6.5, 七号: 5.5, 八号: 5 }
const sizeName = (pt: number) => Object.entries(SIZE_NAMES).find(([, v]) => Math.abs(v - pt) < 0.01)?.[0]
const r2 = (v: number) => Math.round(v * 100) / 100
const cm = (twips: number) => r2(Math.abs(twips) / 566.929)
/** 对齐的写法归一：没写是左对齐（Word 默认），start、end 是左、右。 */
const jcOf = (jc: string | undefined) => (jc === undefined || jc === 'start' ? 'left' : jc === 'end' ? 'right' : jc)
const ALIGN_WORD: Record<string, { value: string; say: string }> = {
  both: { value: 'justify', say: '两端对齐' }, justify: { value: 'justify', say: '两端对齐' }, distribute: { value: 'justify', say: '分散对齐' },
  left: { value: 'left', say: '左对齐' }, start: { value: 'left', say: '左对齐' },
  center: { value: 'center', say: '居中' }, right: { value: 'right', say: '右对齐' }, end: { value: 'right', say: '右对齐' },
}

const isZipBuffer = (buf: Buffer): boolean =>
  buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04

interface RawDocxFormatSection {
  index?: number
  startParagraph?: number
  endParagraph?: number
  page?: { widthPt?: number; heightPt?: number }
  margins?: {
    topPt?: number
    bottomPt?: number
    leftPt?: number
    rightPt?: number
    gutterPt?: number
    headerPt?: number
    footerPt?: number
  }
  differentOddEven?: boolean
  headers?: {
    default?: { text?: string }
    even?: { text?: string }
  }
}

interface RawDocxFormatParagraph {
  index?: number
  text?: string
  section?: number
  sectionIndex?: number
  sectionBreak?: boolean
  hasSectionBreak?: boolean
  inTable?: boolean
  inTextbox?: boolean
  inBox?: boolean
  outlineLevel?: number
  style?: { id?: string; name?: string; displayName?: string }
  direct?: {
    font?: { cjk?: string; latin?: string }
    sizePt?: number
    bold?: boolean
    align?: string
    indent?: { firstChars?: number; firstPt?: number; hangingChars?: number; hangingPt?: number }
    spacing?: { beforePt?: number; afterPt?: number; beforeLines?: number; afterLines?: number; line?: number; lineRule?: string; multiple?: number; fixedPt?: number }
  }
  resolved?: {
    font?: { value?: { cjk?: string; latin?: string } }
    sizePt?: { value?: number }
    bold?: { value?: boolean }
    align?: { value?: string }
    indent?: { value?: { firstChars?: number; firstPt?: number; hangingChars?: number; hangingPt?: number } }
    spacing?: { value?: { beforePt?: number; afterPt?: number; beforeLines?: number; afterLines?: number; line?: number; lineRule?: string; multiple?: number; fixedPt?: number } }
  }
}

function flat(name: string, o: { id: string; part: string; prop: string; say: string; value: string; valueType: Flat['valueType']; unit: string; measured: string }): Flat {
  return {
    id: `tpl.${o.id}`, part: o.part, prop: o.prop, level: 0, slot: '', pairFrom: '', pairTo: '', say: o.say, value: o.value, valueType: o.valueType, unit: o.unit,
    source: 'sample', clause: '', quote: '', measured: o.measured, refPage: 0, refFile: name, why: '', sampleValue: '', unsure: '', altSay: '', altValue: '', altUnit: '', altQuote: '',
  }
}

/**
 * 从已抽取好的段落数组（来自 OOXML 或异构 `.doc` 的 `e.docxFormat`）执行统一的
 * “认正文章节 + 排除规定条文/写作指南/格式说明文字”防误判护栏，并提取正文与一二三级标题格式项。
 */
function extractBodyAndHeadingsFromParas(
  paras: readonly Para[],
  name: string,
  notes: string[],
  items: Flat[],
  summary: string[],
): { region: Para[]; bodySection: number | undefined; headingLevel: (p: Para) => number | undefined } {
  const isToc = (p: Para) => TOC_STYLE.test(p.styleName) || p.text.includes('\t')
  const short = (p: Para) => p.text.trim().length > 0 && p.text.trim().length <= 40
  const headingLevel = (p: Para): number | undefined => {
    if (p.inTable || p.inBox || isToc(p) || !short(p)) return undefined
    const t = p.text.trim()
    if (LEVEL3.test(t)) return 3
    if (LEVEL2.test(t)) return 2
    if (CHAPTER.test(t)) return 1
    if (LEVEL1_NUM.test(t) && (p.p.outline === 1 || p.styleLevel === 1)) return 1
    return undefined
  }
  const articles = paras.filter((p) => ARTICLE.test(p.text.trim())).length
  const chapters = paras.filter((p) => headingLevel(p) === 1)
  let region: Para[] = []
  if (articles >= 3) notes.push(`这份 Word 有 ${articles} 段“第×条”，是规定的条文，不是论文模板：它自己的排版不拿来当论文格式，正文、标题、节设置都不出项`)
  else if (!chapters.length) notes.push('Word 模板里没认出正文章节（没有“第×章”或大纲 1 级的“1 ……”这样的章标题）：正文、标题、节设置都不出项')
  else {
    const first = paras.indexOf(chapters[0]!)
    const lastCh = paras.indexOf(chapters[chapters.length - 1]!)
    let end = paras.length
    for (let i = lastCh + 1; i < paras.length; i += 1) {
      const p = paras[i]!
      if ((p.p.outline === 1 || p.styleLevel === 1) && short(p) && !isToc(p) && headingLevel(p) !== 1) { end = i; break }
    }
    region = paras.slice(first, end)
    // 写作指南、格式规定本身也常排成“第一章 ……”“1.1 ……”的样子（标题讲的是要求，正文满是“应”“须”）：不当模板
    const heads = region.filter((p) => headingLevel(p) !== undefined)
    const ruleHeads = heads.filter((p) => RULE_HEADING.test(p.text))
    const prose = region.filter((p) => !p.inTable && !p.inBox && !isToc(p) && headingLevel(p) === undefined && p.text.replace(/\s/g, '').length >= 15)
    const ruleProse = prose.filter((p) => RULE_BODY.test(p.text))
    if (heads.length && ruleHeads.length / heads.length >= 0.25) {
      notes.push(`这份 Word 的章节标题有 ${ruleHeads.length}/${heads.length} 个在讲要求（如“${ruleHeads[0]!.text.trim().slice(0, 20)}”），是写作指南或格式规定，不是论文模板：它自己的排版不拿来当论文格式，正文、标题、节设置都不出项`)
      region = []
    } else if (prose.length >= 3 && ruleProse.length / prose.length >= 0.3) {
      notes.push(`这份 Word 正文章节里 ${ruleProse.length}/${prose.length} 段在讲规定（带“应”“须”“要求”这类词，如“${ruleProse[0]!.text.trim().slice(0, 20)}”），是写作指南或格式规定，不是论文模板：正文、标题、节设置都不出项`)
      region = []
    }
  }

  const where = (ps: readonly Para[]) => `¶${ps.slice(0, 3).map((p) => p.index).join('、¶')}${ps.length > 3 ? ` 等 ${ps.length} 段` : ''}`

  // ---- 正文
  const bodyCands = region.filter((p) => !p.inTable && !p.inBox && !isToc(p) && headingLevel(p) === undefined && p.text.replace(/\s/g, '').length >= 15 && !/^(图|表)\s*[\d一二三四五六七八九十]/.test(p.text.trim()))
  const talk = bodyCands.filter((p) => FORMAT_TALK.test(p.text))
  const bodyParas = bodyCands.filter((p) => !FORMAT_TALK.test(p.text))
  let bodySection: number | undefined
  if (region.length) {
    const normJc = (jc: string | undefined) => (jc === 'justify' ? 'both' : jcOf(jc))
    const sig = (p: Para) => { const l = lookOf(p); return JSON.stringify([l.cjk, l.pt, p.p.line, p.p.lineRule, p.p.firstLine, p.p.firstLineChars, normJc(p.p.jc)]) }
    const groups = new Map<string, Para[]>()
    for (const p of bodyParas) groups.set(sig(p), [...(groups.get(sig(p)) ?? []), p])
    const best = [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? []
    if (bodyCands.length && talk.length / bodyCands.length > 0.3) notes.push(`模板正文章节里 ${bodyCands.length} 段像正文的段落有 ${talk.length} 段在讲格式（说明文字），正文不出项`)
    else if (best.length < 3 || best.length * 2 < bodyParas.length) notes.push(`模板正文章节里像正文的段落 ${bodyParas.length} 段，最常见的一种格式只有 ${best.length} 段，认不准，正文不出项`)
    else {
      const l = lookOf(best[0]!)
      const pp = best[0]!.p
      const src = `Word 模板正文段落（${where(best)}）的最终格式`
      const said: string[] = []
      if (l.cjk) { items.push(flat(name, { id: 'body.font', part: '正文', prop: '字体', say: l.cjk, value: l.cjk, valueType: 'string', unit: '无', measured: `${src}：中文字体 ${l.cjk}` })); said.push(l.cjk) }
      const latinUsed = best.some((p) => lookOf(p).hasLatin)
      if (l.latin && latinUsed) { items.push(flat(name, { id: 'body.latin', part: '正文', prop: '西文字体', say: l.latin, value: l.latin, valueType: 'string', unit: '无', measured: `${src}：西文字体 ${l.latin}` })); said.push(`西文 ${l.latin}`) }
      if (l.pt !== undefined) {
        const n = sizeName(l.pt)
        items.push(flat(name, { id: 'body.size', part: '正文', prop: '字号', say: n ?? `${l.pt} 磅`, value: n ?? String(l.pt), valueType: n ? 'string' : 'number', unit: n ? '字号名' : '磅', measured: `${src}：字号 ${l.pt} 磅` }))
        said.push(n ?? `${l.pt} 磅`)
      }
      if (pp.line !== undefined) {
        const ls = lineSay(pp.line, pp.lineRule)
        items.push(flat(name, { id: 'body.pitch', part: '正文', prop: '行距', say: ls.say, value: String(ls.value), valueType: 'number', unit: ls.unit, measured: `${src}：w:spacing line=${pp.line} lineRule=${pp.lineRule ?? 'auto'}` }))
        said.push(ls.say)
      }
      const ind = indentSay(pp)
      if (ind) { items.push(flat(name, { id: 'body.indent', part: '正文', prop: '首行缩进', say: ind.say, value: String(ind.value), valueType: 'number', unit: ind.unit, measured: `${src}：${ind.raw}` })); said.push(ind.say) }
      if (pp.jc && ALIGN_WORD[pp.jc]) { const a = ALIGN_WORD[pp.jc]!; items.push(flat(name, { id: 'body.align', part: '正文', prop: '对齐', say: a.say, value: a.value, valueType: 'string', unit: '无', measured: `${src}：w:jc ${pp.jc}` })); said.push(a.say) }
      summary.push(`正文（${where(best)}）：${said.join('，')}`)
      const secs = new Map<number, number>()
      for (const p of best) secs.set(p.section, (secs.get(p.section) ?? 0) + 1)
      bodySection = [...secs.entries()].sort((a, b) => b[1] - a[1])[0]![0]
    }
  }

  // ---- 一二三级标题
  const PART = ['', '一级标题', '二级标题', '三级标题'] as const
  for (const lv of [1, 2, 3] as const) {
    const hs = region.filter((p) => headingLevel(p) === lv)
    if (!hs.length) { if (region.length) notes.push(`模板正文章节里没有${PART[lv]}的段落（像“${['', '第一章 ……', '1.1 ……', '1.1.1 ……'][lv]}”），${PART[lv]}不出项`); continue }
    // 标题只有一行：两端对齐、没写对齐（Word 默认左对齐）排出来都是左对齐
    const sig = (p: Para) => { const l = lookOf(p); const j = jcOf(p.p.jc); return JSON.stringify([l.cjk, l.pt, l.bold, j === 'both' || j === 'justify' ? 'left' : j]) }
    const groups = new Map<string, Para[]>()
    for (const p of hs) groups.set(sig(p), [...(groups.get(sig(p)) ?? []), p])
    const sorted = [...groups.values()].sort((a, b) => b.length - a.length)
    const best = sorted[0]!
    if (sorted[1] && sorted[1].length === best.length) { notes.push(`模板里${PART[lv]}有两种格式一样多（${where(best)} 和 ${where(sorted[1])}），${PART[lv]}不出项`); continue }
    const l = lookOf(best[0]!)
    const pp = best[0]!.p
    const src = `Word 模板${PART[lv]}（${where(best)}，“${best[0]!.text.trim().slice(0, 16)}”）的最终格式`
    const said: string[] = []
    const id = `h${lv}`
    if (l.cjk) { items.push(flat(name, { id: `${id}.font`, part: PART[lv], prop: '字体', say: l.cjk, value: l.cjk, valueType: 'string', unit: '无', measured: `${src}：中文字体 ${l.cjk}` })); said.push(l.cjk) }
    if (l.latin && best.some((p) => lookOf(p).hasLatin)) items.push(flat(name, { id: `${id}.latin`, part: PART[lv], prop: '西文字体', say: l.latin, value: l.latin, valueType: 'string', unit: '无', measured: `${src}：西文字体 ${l.latin}` }))
    if (l.pt !== undefined) {
      const n = sizeName(l.pt)
      items.push(flat(name, { id: `${id}.size`, part: PART[lv], prop: '字号', say: n ?? `${l.pt} 磅`, value: n ?? String(l.pt), valueType: n ? 'string' : 'number', unit: n ? '字号名' : '磅', measured: `${src}：字号 ${l.pt} 磅` }))
      said.push(n ?? `${l.pt} 磅`)
    }
    items.push(flat(name, { id: `${id}.bold`, part: PART[lv], prop: '加粗', say: l.bold ? '加粗' : '不加粗', value: String(l.bold), valueType: 'boolean', unit: '无', measured: `${src}：${l.bold ? '加粗' : '没有加粗'}` }))
    said.push(l.bold ? '加粗' : '不加粗')
    const jc = pp.jc ?? 'left'
    const a = jc === 'both' || jc === 'justify' ? { value: 'left', say: '两端对齐（标题一行，即左对齐）' } : ALIGN_WORD[jc]
    if (a) { items.push(flat(name, { id: `${id}.align`, part: PART[lv], prop: '对齐', say: a.say, value: a.value, valueType: 'string', unit: '无', measured: `${src}：w:jc ${pp.jc ?? '（没写，Word 默认左对齐）'}` })); said.push(a.say) }
    for (const side of ['before', 'after'] as const) {
      const lines = pp[`${side}Lines`]
      const tw = pp[side]
      const prop = side === 'before' ? '段前' : '段后'
      if (lines !== undefined && lines !== 0) {
        items.push(flat(name, { id: `${id}.${side}`, part: PART[lv], prop, say: `${prop} ${r2(lines / 100)} 行`, value: String(r2(lines / 100)), valueType: 'number', unit: '行', measured: `${src}：w:spacing ${side}Lines=${lines}` }))
        said.push(`${prop} ${r2(lines / 100)} 行`)
      } else if (tw !== undefined) {
        items.push(flat(name, { id: `${id}.${side}`, part: PART[lv], prop, say: `${prop} ${r2(tw / 20)} 磅`, value: String(r2(tw / 20)), valueType: 'number', unit: '磅', measured: `${src}：w:spacing ${side}=${tw}` }))
        said.push(`${prop} ${r2(tw / 20)} 磅`)
      }
    }
    if (sorted.length > 1) notes.push(`模板里${PART[lv]}有 ${sorted.length} 种格式，取最多的那种（${best.length}/${hs.length} 段）`)
    summary.push(`${PART[lv]}（${where(best)}）：${said.join('，')}`)
    if (bodySection === undefined) bodySection = best[0]!.section
  }

  return { region, bodySection, headingLevel }
}

/**
 * 无 LibreOffice 时针对非 ZIP `.doc` 模板走 `e.docxFormat(file)` 安全回退提取（P22）。
 * 严格复用与 OOXML 路径完全一致的正文章节识别与防规定条文误判护栏。
 */
function readWordTemplateFromDocxFormat(e: Engine, file: string, name: string): TemplateRead {
  const notes: string[] = []
  const items: Flat[] = []
  const summary: string[] = []
  const fmt = e.docxFormat(file) as unknown as {
    sections?: RawDocxFormatSection[]
    paragraphs?: RawDocxFormatParagraph[]
  }
  const rawParas = Array.isArray(fmt?.paragraphs) ? fmt.paragraphs : []
  const rawSections = Array.isArray(fmt?.sections) ? fmt.sections : []

  let hasExplicitSection = false
  let runningSec = 1
  const paras: Para[] = rawParas.map((fp, idx) => {
    const pIdx = typeof fp.index === 'number' ? fp.index : idx + 1
    let sec = runningSec
    if (typeof fp.section === 'number' && fp.section >= 1) {
      sec = fp.section
      hasExplicitSection = true
    } else if (typeof fp.sectionIndex === 'number' && fp.sectionIndex >= 1) {
      sec = fp.sectionIndex
      hasExplicitSection = true
    } else {
      const spanHit = rawSections.findIndex(
        (s) => typeof s.startParagraph === 'number' && typeof s.endParagraph === 'number' && pIdx >= s.startParagraph && pIdx <= s.endParagraph,
      )
      if (spanHit >= 0) {
        sec = rawSections[spanHit]!.index ?? spanHit + 1
        hasExplicitSection = true
      }
    }
    if (fp.sectionBreak || fp.hasSectionBreak) {
      hasExplicitSection = true
      runningSec = sec + 1
    }

    const styleLabel = (fp.style?.displayName || fp.style?.name || fp.style?.id || '').trim()
    const lvMatch =
      /^(?:heading|标题)\s*([1-9])$/i.exec(styleLabel) ??
      /^(?:heading|标题)\s*([1-9])$/i.exec((fp.style?.name ?? '').trim()) ??
      /^(?:heading|标题)\s*([1-9])$/i.exec((fp.style?.id ?? '').trim())

    const sp = fp.resolved?.spacing?.value ?? fp.direct?.spacing
    const ind = fp.resolved?.indent?.value ?? fp.direct?.indent
    const alignVal = fp.resolved?.align?.value ?? fp.direct?.align
    const pp: ParaProps = {}
    if (alignVal) pp.jc = alignVal
    if (sp) {
      if (sp.line !== undefined) {
        pp.line = sp.line
        pp.lineRule = sp.lineRule ?? 'auto'
      } else if (sp.fixedPt !== undefined) {
        pp.line = Math.round(sp.fixedPt * 20)
        pp.lineRule = sp.lineRule === 'atLeast' ? 'atLeast' : 'exact'
      } else if (sp.multiple !== undefined) {
        pp.line = Math.round(sp.multiple * 240)
        pp.lineRule = 'auto'
      }
      if (sp.beforeLines !== undefined && sp.beforeLines !== 0) {
        pp.beforeLines = sp.beforeLines <= 20 ? Math.round(sp.beforeLines * 100) : Math.round(sp.beforeLines)
      } else if (sp.beforePt !== undefined) {
        pp.before = Math.round(sp.beforePt * 20)
      }
      if (sp.afterLines !== undefined && sp.afterLines !== 0) {
        pp.afterLines = sp.afterLines <= 20 ? Math.round(sp.afterLines * 100) : Math.round(sp.afterLines)
      } else if (sp.afterPt !== undefined) {
        pp.after = Math.round(sp.afterPt * 20)
      }
    }
    if (ind) {
      if (ind.firstChars !== undefined && ind.firstChars !== 0) {
        pp.firstLineChars = Math.round(ind.firstChars * 100)
      } else if (ind.firstPt !== undefined) {
        pp.firstLine = Math.round(ind.firstPt * 20)
      }
      if (ind.hangingChars !== undefined && ind.hangingChars !== 0) {
        pp.hangingChars = Math.round(ind.hangingChars * 100)
      } else if (ind.hangingPt !== undefined) {
        pp.hanging = Math.round(ind.hangingPt * 20)
      }
    }
    if (typeof fp.outlineLevel === 'number' && fp.outlineLevel >= 1) {
      pp.outline = fp.outlineLevel
    }

    const text = String(fp.text ?? '')
    const cjk = fp.resolved?.font?.value?.cjk ?? fp.direct?.font?.cjk
    const latin = fp.resolved?.font?.value?.latin ?? fp.direct?.font?.latin
    const pt = fp.resolved?.sizePt?.value ?? fp.direct?.sizePt
    const bold = Boolean(fp.resolved?.bold?.value ?? fp.direct?.bold ?? false)
    const runs = text.trim() || text.includes('\t')
      ? [{ text, ...(cjk ? { cjk } : {}), ...(latin ? { latin } : {}), ...(pt !== undefined ? { pt } : {}), bold }]
      : []

    return {
      index: pIdx,
      text,
      section: sec,
      inTable: Boolean(fp.inTable),
      inBox: Boolean(fp.inTextbox || fp.inBox),
      styleName: styleLabel,
      ...(lvMatch ? { styleLevel: Number(lvMatch[1]) } : {}),
      p: pp,
      runs,
    }
  })

  const { region, bodySection, headingLevel } = extractBodyAndHeadingsFromParas(paras, name, notes, items, summary)

  if (bodySection !== undefined && rawSections.length > 0) {
    let secIdx = hasExplicitSection
      ? Math.min(rawSections.length - 1, Math.max(0, bodySection - 1))
      : rawSections.length - 1
    if (!rawSections[secIdx]?.margins && !rawSections[secIdx]?.page) {
      const fallbackIdx = [...rawSections.keys()].reverse().find((i) => rawSections[i]?.margins || rawSections[i]?.page)
      if (fallbackIdx !== undefined) secIdx = fallbackIdx
    }
    const sec = rawSections[secIdx]!
    const dispSecNo = sec.index ?? secIdx + 1
    const secName = `Word 模板第 ${dispSecNo} 节（正文所在的那一节）`

    const wPt = sec.page?.widthPt
    const hPt = sec.page?.heightPt
    if (typeof wPt === 'number' && typeof hPt === 'number' && wPt > 0 && hPt > 0) {
      const [wp, hp] = [Math.min(wPt, hPt), Math.max(wPt, hPt)]
      const paper = Object.entries(e.PAPER).find(([, p]) => Math.abs(p.width - wp) < 2 && Math.abs(p.height - hp) < 2)?.[0]
      if (paper) items.push(flat(name, { id: 'page.paper', part: '纸张', prop: '纸张大小', say: paper, value: paper, valueType: 'string', unit: '无', measured: `${secName} page ${r2(wp)}×${r2(hp)} pt` }))
      else notes.push(`${secName}纸张 ${r2(wp)}×${r2(hp)} 磅，不是认得的纸型，不出项`)
    }

    const ptToCm = (pt: number) => r2(Math.abs(pt) / 28.3464567)
    const said: string[] = []
    for (const [field, idKey, prop] of [
      ['topPt', 'top', '上边距'],
      ['bottomPt', 'bottom', '下边距'],
      ['leftPt', 'left', '左边距'],
      ['rightPt', 'right', '右边距'],
      ['gutterPt', 'gutter', '装订线'],
      ['headerPt', 'header', '页眉距'],
      ['footerPt', 'footer', '页脚距'],
    ] as const) {
      const v = sec.margins?.[field]
      if (typeof v !== 'number' || !Number.isFinite(v) || (idKey === 'gutter' && v === 0)) continue
      const cVal = ptToCm(v)
      items.push(flat(name, { id: `page.${idKey}`, part: '页边距', prop, say: `${prop} ${cVal} 厘米`, value: String(cVal), valueType: 'number', unit: '厘米', measured: `${secName} margins.${field}=${r2(v)} pt` }))
      said.push(`${prop} ${cVal}`)
    }
    if (said.length) summary.unshift(`页面（${secName}）：${said.join('，')} 厘米`)

    const oddRaw = sec.headers?.default?.text?.replace(/\s+/g, ' ').trim() ?? ''
    const evenRaw = sec.differentOddEven ? (sec.headers?.even?.text?.replace(/\s+/g, ' ').trim() ?? '') : ''
    if (oddRaw && !/^\d+$/.test(oddRaw)) {
      const h1Texts = new Set(paras.filter((p) => headingLevel(p) === 1).map((p) => p.text.replace(/\s+/g, '')))
      const isChapter = (t: string) => CHAPTER.test(t) || LEVEL1_NUM.test(t) || h1Texts.has(t.replace(/\s+/g, ''))
      const pieceOf = (t: string) => (!t ? 'none' : isChapter(t) ? 'part' : `text:${t}`)
      const oddPiece = pieceOf(oddRaw)
      const evenPiece = evenRaw && !/^\d+$/.test(evenRaw) ? pieceOf(evenRaw) : undefined
      const v = evenPiece && evenPiece !== oddPiece ? `odd:${oddPiece},even:${evenPiece}` : oddPiece
      const sayOf = (t: string, pc: string) => (pc === 'part' ? `为章标题（模板里写的“${t}”）` : t ? `“${t}”` : '空')
      const say = evenPiece && evenPiece !== oddPiece
        ? `奇数页页眉${sayOf(oddRaw, oddPiece)}，偶数页页眉${sayOf(evenRaw, evenPiece)}`
        : `页眉${sayOf(oddRaw, oddPiece)}`
      items.push(flat(name, { id: 'header.content', part: '页眉', prop: '内容', say, value: v, valueType: 'string', unit: '无', measured: `${secName}页眉：纯文字“${oddRaw}”` }))
      summary.push(`页眉：${say}`)
    }
  } else if (region.length) {
    notes.push('没认出正文所在的节，节设置不出项')
  }

  const summaryText = summary.length
    ? [`规范是 Word 模板，代码读了它的节设置和样式（下面这些已经由代码写成格式项，source 是 sample，你不用重交；规范文字和这些不一样时以规范文字为准）：`, ...summary.map((s) => `- ${s}`)].join('\n')
    : ''
  return { items, notes, summary: summaryText }
}

/**
 * 读 Word 模板的节设置、正文和一二三级标题的最终格式、正文节的页眉文字，出成格式项。
 * 若输入为非 ZIP 异构 `.doc`，先试 `e.ensureDocAsDocx?.(file)`，不可用时回退走 `e.docxFormat(file)` 并复用全套防误判护栏。
 */
export function readWordTemplate(e: Engine, file: string, name: string): TemplateRead {
  let rawBuf = fs.readFileSync(file)
  if (!isZipBuffer(rawBuf)) {
    const ensureFn = (e as Partial<Engine> & { ensureDocAsDocx?: (f: string) => string | undefined }).ensureDocAsDocx
    const converted = typeof ensureFn === 'function' ? ensureFn(file) : undefined
    if (converted && fs.existsSync(converted)) {
      const convBuf = fs.readFileSync(converted)
      if (isZipBuffer(convBuf)) {
        rawBuf = convBuf
      } else {
        return readWordTemplateFromDocxFormat(e, file, name)
      }
    } else {
      return readWordTemplateFromDocxFormat(e, file, name)
    }
  }

  const notes: string[] = []
  const items: Flat[] = []
  const zip = readZip(rawBuf)
  const part = (n: string) => { const r = zip.get(n); return r ? parseXml(r().toString('utf8')) : undefined }
  const docXml = part('word/document.xml')
  if (!docXml) throw new Error('不是 Word 文档：包里没有 word/document.xml')
  const stylesXml = part('word/styles.xml')
  const settings = part('word/settings.xml')
  const theme = themeFonts(part('word/theme/theme1.xml'))
  const rels = new Map(desc(part('word/_rels/document.xml.rels'), 'Relationship').map((r) => [r.a.Id ?? '', r.a.Target ?? '']))

  // 样式和文档默认
  const dd = desc(stylesXml, 'w:docDefaults')[0]
  const defR = runPropsOf(kid(kid(dd, 'w:rPrDefault'), 'w:rPr'))
  const defP = paraPropsOf(kid(kid(dd, 'w:pPrDefault'), 'w:pPr'))
  const styles = new Map<string, Style>()
  for (const s of desc(stylesXml, 'w:style')) {
    const id = s.a['w:styleId'] ?? ''
    styles.set(id, { id, name: val(kid(s, 'w:name')) ?? id, type: s.a['w:type'] ?? 'paragraph', basedOn: val(kid(s, 'w:basedOn')), isDefault: s.a['w:default'] === '1' || s.a['w:default'] === 'true', p: paraPropsOf(kid(s, 'w:pPr')), r: runPropsOf(kid(s, 'w:rPr')) })
  }
  const chain = (id: string | undefined): Style[] => {
    const out: Style[] = []
    const seen = new Set<string>()
    for (let cur = id; cur && !seen.has(cur); cur = styles.get(cur)?.basedOn) { seen.add(cur); const s = styles.get(cur); if (s) out.unshift(s) }
    return out
  }
  const defaultPara = [...styles.values()].find((s) => s.type === 'paragraph' && s.isDefault)?.id
  const fontName = (explicit: string | undefined, themeKey: string | undefined) => (themeKey ? theme[themeKey] ?? explicit : explicit)

  // 段落（按文档先后，和 docx-format 一样数），带所在的节
  const body = kid(kid(docXml, 'w:document'), 'w:body')
  const paras: Para[] = []
  let section = 1
  let index = 0
  const runsOf = (p: El): El[] => {
    const out: El[] = []
    walk(p, (x) => {
      if (x.n === 'w:txbxContent' || x.n === 'w:p') return false
      if (x.n === 'w:r') { out.push(x); return false }
      return true
    })
    return out
  }
  const visit = (el: El, inTable: boolean, inBox: boolean): void => {
    for (const x of kidsOf(el)) {
      if (x.n === 'w:p') {
        index += 1
        const pPr = kid(x, 'w:pPr')
        const sid = val(kid(pPr, 'w:pStyle')) ?? defaultPara
        const sc = chain(sid)
        const style = sid ? styles.get(sid) : undefined
        const sName = style?.name ?? ''
        const lv = /^(?:heading|标题)\s*([1-9])$/i.exec(sName.trim())
        const pp = mergePara(defP, ...sc.map((s) => s.p), paraPropsOf(pPr))
        const runs = runsOf(x).flatMap((r) => {
          const t = runText(r)
          if (!t.trim() && !t.includes('\t')) return []
          const rPr = kid(r, 'w:rPr')
          const rs = chain(val(kid(rPr, 'w:rStyle')))
          const rp = mergeRun(defR, ...sc.map((s) => s.r), ...rs.map((s) => s.r), runPropsOf(rPr))
          const cjk = fontName(rp.cjk, rp.cjkTheme)
          const latin = fontName(rp.latin, rp.latinTheme)
          return [{ text: t, ...(cjk ? { cjk } : {}), ...(latin ? { latin } : {}), ...(rp.halfPt !== undefined ? { pt: rp.halfPt / 2 } : {}), bold: rp.bold ?? false }]
        })
        paras.push({ index, text: runs.map((r) => r.text).join(''), section, inTable, inBox, styleName: sName, ...(lv ? { styleLevel: Number(lv[1]) } : {}), p: pp, runs })
        // 段落里的文本框也有段落（文档先后在这一段之后）
        walk(x, (y) => { if (y.n === 'w:txbxContent') { visit(y, inTable, true); return false } return true })
        if (kid(pPr, 'w:sectPr')) section += 1
      } else if (x.n === 'w:tbl') visit(x, true, inBox)
      else if (x.n !== 'w:sectPr') visit(x, inTable, inBox)
    }
  }
  if (body) visit(body, false, false)

  // 节：段落里的 sectPr 按先后，最后是 body 的
  const sects = [...desc(body, 'w:pPr').map((p) => kid(p, 'w:sectPr')).filter((x): x is El => !!x), ...(kid(body, 'w:sectPr') ? [kid(body, 'w:sectPr')!] : [])]
  const evenOdd = onOff(kid(settings ? kid(settings, 'w:settings') : undefined, 'w:evenAndOddHeaders')) ?? false

  // ---- 认正文章节
  const isToc = (p: Para) => TOC_STYLE.test(p.styleName) || p.text.includes('\t')
  const short = (p: Para) => p.text.trim().length > 0 && p.text.trim().length <= 40
  const headingLevel = (p: Para): number | undefined => {
    if (p.inTable || p.inBox || isToc(p) || !short(p)) return undefined
    const t = p.text.trim()
    if (LEVEL3.test(t)) return 3
    if (LEVEL2.test(t)) return 2
    if (CHAPTER.test(t)) return 1
    if (LEVEL1_NUM.test(t) && (p.p.outline === 1 || p.styleLevel === 1)) return 1
    return undefined
  }
  const articles = paras.filter((p) => ARTICLE.test(p.text.trim())).length
  const chapters = paras.filter((p) => headingLevel(p) === 1)
  let region: Para[] = []
  if (articles >= 3) notes.push(`这份 Word 有 ${articles} 段“第×条”，是规定的条文，不是论文模板：它自己的排版不拿来当论文格式，正文、标题、节设置都不出项`)
  else if (!chapters.length) notes.push('Word 模板里没认出正文章节（没有“第×章”或大纲 1 级的“1 ……”这样的章标题）：正文、标题、节设置都不出项')
  else {
    const first = paras.indexOf(chapters[0]!)
    const lastCh = paras.indexOf(chapters[chapters.length - 1]!)
    let end = paras.length
    for (let i = lastCh + 1; i < paras.length; i += 1) {
      const p = paras[i]!
      if ((p.p.outline === 1 || p.styleLevel === 1) && short(p) && !isToc(p) && headingLevel(p) !== 1) { end = i; break }
    }
    region = paras.slice(first, end)
    // 写作指南、格式规定本身也常排成“第一章 ……”“1.1 ……”的样子（标题讲的是要求，正文满是“应”“须”）：不当模板
    const heads = region.filter((p) => headingLevel(p) !== undefined)
    const ruleHeads = heads.filter((p) => RULE_HEADING.test(p.text))
    const prose = region.filter((p) => !p.inTable && !p.inBox && !isToc(p) && headingLevel(p) === undefined && p.text.replace(/\s/g, '').length >= 15)
    const ruleProse = prose.filter((p) => RULE_BODY.test(p.text))
    if (heads.length && ruleHeads.length / heads.length >= 0.25) {
      notes.push(`这份 Word 的章节标题有 ${ruleHeads.length}/${heads.length} 个在讲要求（如“${ruleHeads[0]!.text.trim().slice(0, 20)}”），是写作指南或格式规定，不是论文模板：它自己的排版不拿来当论文格式，正文、标题、节设置都不出项`)
      region = []
    } else if (prose.length >= 3 && ruleProse.length / prose.length >= 0.3) {
      notes.push(`这份 Word 正文章节里 ${ruleProse.length}/${prose.length} 段在讲规定（带“应”“须”“要求”这类词，如“${ruleProse[0]!.text.trim().slice(0, 20)}”），是写作指南或格式规定，不是论文模板：正文、标题、节设置都不出项`)
      region = []
    }
  }

  const where = (ps: readonly Para[]) => `¶${ps.slice(0, 3).map((p) => p.index).join('、¶')}${ps.length > 3 ? ` 等 ${ps.length} 段` : ''}`
  const summary: string[] = []

  // ---- 正文
  const bodyCands = region.filter((p) => !p.inTable && !p.inBox && !isToc(p) && headingLevel(p) === undefined && p.text.replace(/\s/g, '').length >= 15 && !/^(图|表)\s*[\d一二三四五六七八九十]/.test(p.text.trim()))
  const talk = bodyCands.filter((p) => FORMAT_TALK.test(p.text))
  const bodyParas = bodyCands.filter((p) => !FORMAT_TALK.test(p.text))
  let bodySection: number | undefined
  if (region.length) {
    const sig = (p: Para) => { const l = lookOf(p); return JSON.stringify([l.cjk, l.pt, p.p.line, p.p.lineRule, p.p.firstLine, p.p.firstLineChars, jcOf(p.p.jc)]) }
    const groups = new Map<string, Para[]>()
    for (const p of bodyParas) groups.set(sig(p), [...(groups.get(sig(p)) ?? []), p])
    const best = [...groups.values()].sort((a, b) => b.length - a.length)[0] ?? []
    if (bodyCands.length && talk.length / bodyCands.length > 0.3) notes.push(`模板正文章节里 ${bodyCands.length} 段像正文的段落有 ${talk.length} 段在讲格式（说明文字），正文不出项`)
    else if (best.length < 3 || best.length * 2 < bodyParas.length) notes.push(`模板正文章节里像正文的段落 ${bodyParas.length} 段，最常见的一种格式只有 ${best.length} 段，认不准，正文不出项`)
    else {
      const l = lookOf(best[0]!)
      const pp = best[0]!.p
      const src = `Word 模板正文段落（${where(best)}）的最终格式`
      const said: string[] = []
      if (l.cjk) { items.push(flat(name, { id: 'body.font', part: '正文', prop: '字体', say: l.cjk, value: l.cjk, valueType: 'string', unit: '无', measured: `${src}：中文字体 ${l.cjk}` })); said.push(l.cjk) }
      const latinUsed = best.some((p) => lookOf(p).hasLatin)
      if (l.latin && latinUsed) { items.push(flat(name, { id: 'body.latin', part: '正文', prop: '西文字体', say: l.latin, value: l.latin, valueType: 'string', unit: '无', measured: `${src}：西文字体 ${l.latin}` })); said.push(`西文 ${l.latin}`) }
      if (l.pt !== undefined) {
        const n = sizeName(l.pt)
        items.push(flat(name, { id: 'body.size', part: '正文', prop: '字号', say: n ?? `${l.pt} 磅`, value: n ?? String(l.pt), valueType: n ? 'string' : 'number', unit: n ? '字号名' : '磅', measured: `${src}：字号 ${l.pt} 磅` }))
        said.push(n ?? `${l.pt} 磅`)
      }
      if (pp.line !== undefined) {
        const ls = lineSay(pp.line, pp.lineRule)
        items.push(flat(name, { id: 'body.pitch', part: '正文', prop: '行距', say: ls.say, value: String(ls.value), valueType: 'number', unit: ls.unit, measured: `${src}：w:spacing line=${pp.line} lineRule=${pp.lineRule ?? 'auto'}` }))
        said.push(ls.say)
      }
      const ind = indentSay(pp)
      if (ind) { items.push(flat(name, { id: 'body.indent', part: '正文', prop: '首行缩进', say: ind.say, value: String(ind.value), valueType: 'number', unit: ind.unit, measured: `${src}：${ind.raw}` })); said.push(ind.say) }
      if (pp.jc && ALIGN_WORD[pp.jc]) { const a = ALIGN_WORD[pp.jc]!; items.push(flat(name, { id: 'body.align', part: '正文', prop: '对齐', say: a.say, value: a.value, valueType: 'string', unit: '无', measured: `${src}：w:jc ${pp.jc}` })); said.push(a.say) }
      summary.push(`正文（${where(best)}）：${said.join('，')}`)
      const secs = new Map<number, number>()
      for (const p of best) secs.set(p.section, (secs.get(p.section) ?? 0) + 1)
      bodySection = [...secs.entries()].sort((a, b) => b[1] - a[1])[0]![0]
    }
  }

  // ---- 一二三级标题
  const PART = ['', '一级标题', '二级标题', '三级标题'] as const
  for (const lv of [1, 2, 3] as const) {
    const hs = region.filter((p) => headingLevel(p) === lv)
    if (!hs.length) { if (region.length) notes.push(`模板正文章节里没有${PART[lv]}的段落（像“${['', '第一章 ……', '1.1 ……', '1.1.1 ……'][lv]}”），${PART[lv]}不出项`); continue }
    // 标题只有一行：两端对齐、没写对齐（Word 默认左对齐）排出来都是左对齐
    const sig = (p: Para) => { const l = lookOf(p); return JSON.stringify([l.cjk, l.pt, l.bold, jcOf(p.p.jc) === 'both' ? 'left' : jcOf(p.p.jc)]) }
    const groups = new Map<string, Para[]>()
    for (const p of hs) groups.set(sig(p), [...(groups.get(sig(p)) ?? []), p])
    const sorted = [...groups.values()].sort((a, b) => b.length - a.length)
    const best = sorted[0]!
    if (sorted[1] && sorted[1].length === best.length) { notes.push(`模板里${PART[lv]}有两种格式一样多（${where(best)} 和 ${where(sorted[1])}），${PART[lv]}不出项`); continue }
    const l = lookOf(best[0]!)
    const pp = best[0]!.p
    const src = `Word 模板${PART[lv]}（${where(best)}，“${best[0]!.text.trim().slice(0, 16)}”）的最终格式`
    const said: string[] = []
    const id = `h${lv}`
    if (l.cjk) { items.push(flat(name, { id: `${id}.font`, part: PART[lv], prop: '字体', say: l.cjk, value: l.cjk, valueType: 'string', unit: '无', measured: `${src}：中文字体 ${l.cjk}` })); said.push(l.cjk) }
    if (l.latin && best.some((p) => lookOf(p).hasLatin)) items.push(flat(name, { id: `${id}.latin`, part: PART[lv], prop: '西文字体', say: l.latin, value: l.latin, valueType: 'string', unit: '无', measured: `${src}：西文字体 ${l.latin}` }))
    if (l.pt !== undefined) {
      const n = sizeName(l.pt)
      items.push(flat(name, { id: `${id}.size`, part: PART[lv], prop: '字号', say: n ?? `${l.pt} 磅`, value: n ?? String(l.pt), valueType: n ? 'string' : 'number', unit: n ? '字号名' : '磅', measured: `${src}：字号 ${l.pt} 磅` }))
      said.push(n ?? `${l.pt} 磅`)
    }
    items.push(flat(name, { id: `${id}.bold`, part: PART[lv], prop: '加粗', say: l.bold ? '加粗' : '不加粗', value: String(l.bold), valueType: 'boolean', unit: '无', measured: `${src}：${l.bold ? '加粗' : '没有加粗'}` }))
    said.push(l.bold ? '加粗' : '不加粗')
    // 标题只有一行：两端对齐排出来就是左对齐
    const jc = pp.jc ?? 'left'
    const a = jc === 'both' ? { value: 'left', say: '两端对齐（标题一行，即左对齐）' } : ALIGN_WORD[jc]
    if (a) { items.push(flat(name, { id: `${id}.align`, part: PART[lv], prop: '对齐', say: a.say, value: a.value, valueType: 'string', unit: '无', measured: `${src}：w:jc ${pp.jc ?? '（没写，Word 默认左对齐）'}` })); said.push(a.say) }
    for (const side of ['before', 'after'] as const) {
      const lines = pp[`${side}Lines`]
      const tw = pp[side]
      const prop = side === 'before' ? '段前' : '段后'
      if (lines !== undefined && lines !== 0) {
        items.push(flat(name, { id: `${id}.${side}`, part: PART[lv], prop, say: `${prop} ${r2(lines / 100)} 行`, value: String(r2(lines / 100)), valueType: 'number', unit: '行', measured: `${src}：w:spacing ${side}Lines=${lines}` }))
        said.push(`${prop} ${r2(lines / 100)} 行`)
      } else if (tw !== undefined) {
        items.push(flat(name, { id: `${id}.${side}`, part: PART[lv], prop, say: `${prop} ${r2(tw / 20)} 磅`, value: String(r2(tw / 20)), valueType: 'number', unit: '磅', measured: `${src}：w:spacing ${side}=${tw}` }))
        said.push(`${prop} ${r2(tw / 20)} 磅`)
      }
    }
    if (sorted.length > 1) notes.push(`模板里${PART[lv]}有 ${sorted.length} 种格式，取最多的那种（${best.length}/${hs.length} 段）`)
    summary.push(`${PART[lv]}（${where(best)}）：${said.join('，')}`)
    if (bodySection === undefined) bodySection = best[0]!.section
  }

  // ---- 节设置和页眉：正文所在的那一节
  if (bodySection !== undefined && sects[bodySection - 1]) {
    const s = sects[bodySection - 1]!
    const sz = kid(s, 'w:pgSz')
    const mar = kid(s, 'w:pgMar')
    const secName = `Word 模板第 ${bodySection} 节（正文所在的那一节）`
    const w = num(sz?.a['w:w'])
    const h = num(sz?.a['w:h'])
    if (w !== undefined && h !== undefined) {
      const [wp, hp] = [Math.min(w, h) / 20, Math.max(w, h) / 20]
      const paper = Object.entries(e.PAPER).find(([, p]) => Math.abs(p.width - wp) < 2 && Math.abs(p.height - hp) < 2)?.[0]
      if (paper) items.push(flat(name, { id: 'page.paper', part: '纸张', prop: '纸张大小', say: paper, value: paper, valueType: 'string', unit: '无', measured: `${secName} w:pgSz w=${w} h=${h} twips` }))
      else notes.push(`${secName}纸张 ${r2(wp)}×${r2(hp)} 磅，不是认得的纸型，不出项`)
    }
    const said: string[] = []
    for (const [k, prop] of [['top', '上边距'], ['bottom', '下边距'], ['left', '左边距'], ['right', '右边距'], ['gutter', '装订线'], ['header', '页眉距'], ['footer', '页脚距']] as const) {
      const v = num(mar?.a[`w:${k}`])
      if (v === undefined || (k === 'gutter' && v === 0)) continue
      items.push(flat(name, { id: `page.${k}`, part: '页边距', prop, say: `${prop} ${cm(v)} 厘米`, value: String(cm(v)), valueType: 'number', unit: '厘米', measured: `${secName} w:pgMar ${k}=${v} twips` }))
      said.push(`${prop} ${cm(v)}`)
    }
    if (said.length) summary.unshift(`页面（${secName}）：${said.join('，')} 厘米`)
    const key = (x: El) => JSON.stringify(['top', 'bottom', 'left', 'right', 'gutter'].map((k) => kid(x, 'w:pgMar')?.a[`w:${k}`]))
    const others = sects.map((x, i) => ({ x, i: i + 1 })).filter((x) => x.i !== bodySection && key(x.x) !== key(s))
    if (others.length) notes.push(`模板别的节页边距不一样（第 ${others.map((x) => x.i).join('、')} 节，多半是封面、声明这些页），取的是正文所在的第 ${bodySection} 节`)
    // 页眉：这一节没写的，沿用前面最近一节写了的
    const headerOf = (type: string): { text: string; field: boolean; page: boolean; file: string } | undefined => {
      for (let i = bodySection! - 1; i >= 0; i -= 1) {
        const ref = kidsOf(sects[i], 'w:headerReference').find((r) => (r.a['w:type'] ?? 'default') === type)
        if (!ref) continue
        const target = rels.get(ref.a['r:id'] ?? '') ?? ''
        const file = `word/${target.replace(/^\/?(word\/)?/, '')}`
        const x = part(file)
        return x ? { ...headerText(x), file } : undefined
      }
      return undefined
    }
    const odd = headerOf('default')
    const even = evenOdd ? headerOf('even') : undefined
    // 页眉里手打的就是章标题（“第2章 ……”“1 引言”，或者和模板里某个一级标题一样）：说的是“页眉写章标题”，写 part
    const h1Texts = new Set(paras.filter((p) => headingLevel(p) === 1).map((p) => p.text.replace(/\s+/g, '')))
    const isChapter = (t: string) => CHAPTER.test(t) || LEVEL1_NUM.test(t) || h1Texts.has(t.replace(/\s+/g, ''))
    const piece = (x: NonNullable<typeof odd>) => (x.field || (x.text && isChapter(x.text)) ? 'part' : x.text ? `text:${x.text}` : 'none')
    if (odd) {
      const v = even && piece(even) !== piece(odd) ? `odd:${piece(odd)},even:${piece(even)}` : piece(odd)
      const sayOf = (x: NonNullable<typeof odd>) => (piece(x) === 'part' ? `为章标题${x.field ? '' : `（模板里写的“${x.text}”）`}` : x.text ? `“${x.text}”` : '空')
      const say = even && piece(even) !== piece(odd) ? `奇数页页眉${sayOf(odd)}，偶数页页眉${sayOf(even)}` : odd.text || odd.field ? `页眉${sayOf(odd)}` : '没有页眉'
      if (v === 'none' && odd.page) notes.push(`${secName}页眉里只有页码，不出页眉内容项`)
      else {
        items.push(flat(name, { id: 'header.content', part: '页眉', prop: '内容', say, value: v, valueType: 'string', unit: '无', measured: `${secName}页眉（${odd.file}${even ? `、${even.file}` : ''}）：${[odd, ...(even ? [even] : [])].map((x) => (x.field ? '有 STYLEREF 域' : `纯文字“${x.text}”`)).join('；')}` }))
        summary.push(`页眉：${say}`)
      }
    } else notes.push(`${secName}没有页眉`)
  } else if (region.length) notes.push('没认出正文所在的节，节设置不出项')
  const summaryText = summary.length ? [`规范是 Word 模板，代码读了它的节设置和样式（下面这些已经由代码写成格式项，source 是 sample，你不用重交；规范文字和这些不一样时以规范文字为准）：`, ...summary.map((s) => `- ${s}`)].join('\n') : ''
  return { items, notes, summary: summaryText }
}

/** 行距：auto 是倍数（line/240），exact 是固定值，atLeast 是最小值（line/20 磅）。 */
function lineSay(line: number, rule: string | undefined): { value: number; unit: string; say: string } {
  if (!rule || rule === 'auto') {
    const m = r2(line / 240)
    return { value: m, unit: '倍', say: m === 1 ? '单倍行距' : `${m} 倍行距` }
  }
  const pt = r2(line / 20)
  return rule === 'atLeast' ? { value: pt, unit: '磅', say: `最小值 ${pt} 磅` } : { value: pt, unit: '磅', say: `固定值 ${pt} 磅` }
}

/** 首行缩进：写了字符数（firstLineChars）的按字符，Word 也是它优先；否则按 twips 换成磅。 */
function indentSay(p: ParaProps): { value: number; unit: string; say: string; raw: string } | undefined {
  if (p.firstLineChars !== undefined && p.firstLineChars !== 0) return { value: r2(p.firstLineChars / 100), unit: '字符', say: `首行缩进 ${r2(p.firstLineChars / 100)} 字符`, raw: `w:ind firstLineChars=${p.firstLineChars}` }
  if (p.firstLine !== undefined) return { value: r2(p.firstLine / 20), unit: '磅', say: `首行缩进 ${r2(p.firstLine / 20)} 磅`, raw: `w:ind firstLine=${p.firstLine}` }
  return undefined
}

/** 页眉的字：域（STYLEREF 这类）的结果不算固定文字；页码域（PAGE）另记。 */
function headerText(hdr: El): { text: string; field: boolean; page: boolean } {
  let field = false
  let page = false
  const fixed: string[] = []
  for (const p of desc(hdr, 'w:p')) {
    let depth = 0
    let instr = ''
    let inResult = false
    const take = (r: El) => {
      for (const fc of desc(r, 'w:fldChar')) {
        const t = fc.a['w:fldCharType']
        if (t === 'begin') { depth += 1; instr = ''; inResult = false } else if (t === 'separate') { inResult = true; if (/STYLEREF/i.test(instr)) field = true; if (/\bPAGE\b|NUMPAGES/i.test(instr)) page = true } else if (t === 'end') { depth = Math.max(0, depth - 1); inResult = false }
      }
      for (const it of desc(r, 'w:instrText')) instr += textOf(it)
      const t = desc(r, 'w:t').map(textOf).join('')
      if (t && depth === 0) fixed.push(t)
      else if (t && !inResult && depth > 0) { /* 域代码里的字（不显示） */ }
    }
    walk(p, (x) => {
      if (x.n === 'w:fldSimple') {
        const ins = x.a['w:instr'] ?? ''
        if (/STYLEREF/i.test(ins)) field = true
        if (/\bPAGE\b|NUMPAGES/i.test(ins)) page = true
        return false
      }
      if (x.n === 'w:r') { take(x); return false }
      return x.n !== 'w:txbxContent'
    })
    // begin 和 end 不在同一段的，按段收尾
    if (depth > 0 && /STYLEREF/i.test(instr)) field = true
  }
  return { text: fixed.join('').replace(/\s+/g, ' ').trim(), field, page }
}

// ---------------------------------------------------------------- 每一节管哪几段（P15：只帮我查交 Word 时按节核对页面设置）

/** Word 的一节：第几节（1 起）、管的段落（段号和 docx-format 一样，按文档先后数，含表格、文本框里的段）、这一节里的短段落文字（认这一节是哪一部分用）。 */
export interface WordSectionSpan { index: number; first: number; last: number; texts: string[] }

/** 读 Word 每一节从第几段到第几段（段落里的 sectPr 结束一节，最后一节到文末）。只当 zip 和 XML 读。 */
export function wordSectionSpans(file: string): WordSectionSpan[] {
  const zip = readZip(fs.readFileSync(file))
  const r = zip.get('word/document.xml')
  if (!r) throw new Error('不是 Word 文档：包里没有 word/document.xml')
  const doc = parseXml(r().toString('utf8'))
  const spans: WordSectionSpan[] = []
  let cur: WordSectionSpan = { index: 1, first: 1, last: 0, texts: [] }
  let index = 0
  for (const p of desc(doc, 'w:p')) {
    index += 1
    cur.last = index
    const t = textOf(p).replace(/\s+/g, ' ').trim()
    if (t && t.length <= 24 && cur.texts.length < 40) cur.texts.push(t)
    if (kid(kid(p, 'w:pPr'), 'w:sectPr')) {
      spans.push(cur)
      cur = { index: cur.index + 1, first: index + 1, last: index, texts: [] }
    }
  }
  // 文末 body 上的 sectPr 是最后一节（docx-format 同样数它），哪怕它一段都不管
  const tail = kid(kid(kid(doc, 'w:document'), 'w:body'), 'w:sectPr')
  if (tail || cur.last >= cur.first || !spans.length) spans.push(cur)
  return spans
}
