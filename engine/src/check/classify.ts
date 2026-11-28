// 认块：给 PDF 里的每一行定一个部位（正文、二级标题、表题……），并把行归成块（段落、表、参考文献条目……）。
//
// 有对照表（自己排出来的 PDF）时，对照表覆盖到的行直接用它的部位和块；对照表没有的行（页眉、页码）照常按特征认。
// 没有对照表时按特征认，分三步：
//   1. 估计版心：正文字号（最常见的字号）、正文行距、版心左右边界。都从这份 PDF 本身统计，不用档案里的数，
//      这样档案的数值写错了（比如字号、边距）也不影响认块，只影响检查结论。
//   2. 页眉页码：版心上沿以上、下沿以下的小字。上下沿取档案的上边距、下边距（满页正文首行、末行基线），留出大半行余量。
//   3. 分部分：章标题式的行（比正文大、居中）按文字认出是哪一部分（第 X 章、摘要、目录、参考文献、致谢……），
//      再在各部分里按文字形式（“表 3.1”“图 3.1”“资料来源：”“1.1”“[1]”）、字号、粗细、缩进认行。
// 认不出的行不给部位，不参与检查。

import { declarationOf, FIXED_LEVEL, HEADING_RELATIVE, type NumStyle, numStyleOf, partTitleOf, type PartTitleKind, relativeLevels } from '../ingest/vocab.ts'
import type { ImageBox, Line, PageLines, Rule } from '../measure/index.ts'
import type { FlowEntry } from '../measure/stats.ts'
import { type Align, findItem, itemIndentPt, itemPt, itemSizePt, type PartName, type Profile } from '../profile.ts'

export type SectionKind = 'chapter' | '中文摘要' | '英文摘要' | '目录' | '英文目录' | '参考文献' | '附录' | '致谢' | '成果清单' | '声明页' | 'other' | 'front'

/** 一行，带上认出来的部位和块。 */
export interface LLine {
  page: number
  baseline: number
  x0: number
  x1: number
  size: number
  bold: boolean
  line: Line
  /** 看得见的文字（去掉比本行小得多的同基线碎字，如 Word 隐藏的编号）。只在内部用，不进检查结果。 */
  raw: string
  /** raw 去掉空白。 */
  text: string
  section: SectionKind
  part?: PartName
  /** 目录条目的级别：1 章、2 节、3 目。 */
  level?: number
  /** 块 id。同一块的行在同一段落 / 同一张表 / 同一条参考文献里。 */
  block?: string
  /** 这一行是某一部分的标题（章标题式的行）。 */
  title?: SectionKind
  /** 页眉、页码、页脚。 */
  furniture?: boolean
  /** 落在哪张图（或公式）的范围里：这样的行不单独参与间距和行距。 */
  inside?: string
}

/** 一张图或一个公式（Word 的公式是表单对象）。 */
export interface Figure extends ImageBox {
  id: string
  part: '图' | '公式'
}

export interface PageInfo {
  page: number
  width: number
  height: number
  /** 这一页所有的行，按基线从上到下。 */
  lines: LLine[]
  rules: Rule[]
  images: Figure[]
  /** 前置部分（摘要到英文目录）的页：页码是罗马数字，或者（没有页码、页码不是罗马数字时）内容都在摘要、目录里。 */
  front?: boolean
}

export interface Geometry {
  /** 正文字号、行距，从 PDF 统计。 */
  bodySize: number
  bodyPitch: number
  /** 版心左右边界（正文续行的左端、满行的右端），从 PDF 统计。 */
  left: number
  right: number
  center: number
  /** 页眉、页码的分界：基线在 headerBelow 以上是页眉区，在 footerAbove 以下是页脚区。 */
  headerBelow: number
  footerAbove: number
}

export interface Labeled {
  pages: PageInfo[]
  geom: Geometry
  labeling: 'map' | 'features' | 'agent'
}

// ---------------------------------------------------------------- 文字形式

const CJK = /[㐀-鿿豈-﫿]/
const LEADERS = /[.．·•…]{3,}|(?:\.\s){3,}/
const PAGE_NUM = /^[-–—\s]*(?:\d{1,4}|[ivxlcdm]{1,7}|[IVXLCDM]{1,7})[-–—\s]*$|^第\s*\d+\s*页/
const ROMAN = /^[-–—\s]*(?:[ivxlcdm]{1,7}|[IVXLCDM]{1,7})[-–—\s]*$/
/** 表名、图名（跨页接着的表、图前面加“续”）。 */
const CAPTION = /^续?(表|图|Table|Fig\.?|Figure)\s*[\dA-Za-z一二三四五六七八九十]+(?:[.．\-—－_]\d+)*(?![\d.])/
const TABLE_CAPTION = /^续?(表|Table)/i
const FIGURE_CAPTION = /^续?(图|Fig)/i
const NOTE = /^(资料来源|数据来源|来源|注|说明|Source|Note)[：:]/i
/** 表的单位行：“单位：万元”“（单位：%）”。 */
const UNIT_LINE = /^[（(]?\s*单位\s*[：:]/
const REF_LABEL = /^[[［]\d+[\]］]|^\d+[.．、](?!\d)/
/**
 * 二到四级标题的编号：十进制的（1.1、1.1.1、1.1.1.1）按位数定级；一、（一）、（1）这类相对的写法，
 * 级别先按档案写明的编号格式，档案没写的认块时先临时给一个（下面这张表），全部认完以后按全文的上下文重定（settleHeadings）。
 */
const HEADINGS: [RegExp, PartName][] = [
  [/^\d+\.\d+\.\d+\.\d+(?![.\d])/, '四级标题'],
  [/^\d+\.\d+\.\d+(?![.\d])/, '三级标题'],
  [/^\d+\.\d+(?![.\d])/, '二级标题'],
  [/^[一二三四五六七八九十]+[、．.]/, '二级标题'],
  [/^[（(][一二三四五六七八九十]+[)）]/, '三级标题'],
  [/^[（(]\d+[)）]/, '四级标题'],
  [/^\d+[)）、](?!\d)/, '四级标题'],
]
const LEVEL_PART: Record<number, PartName> = { 2: '二级标题', 3: '三级标题', 4: '四级标题' }
const SENTENCE_END = /[。；;]$/
const HEAD_LEVEL: Partial<Record<PartName, number>> = { 二级标题: 2, 三级标题: 3, 四级标题: 4 }
const OPEN_PUNCT = /^[“‘（《〈【「『(［[]/
const CLOSE_PUNCT = /[，。、；：！？）」』”’》〉】,.;:!?)\]］]$/
const FOOTNOTE = /^[①-⑳❶-❿]/

/** 通用同义词表（ingest/vocab.ts）里的部分标题 → 部分。没有自己部位的（插图清单、符号说明、序言……）是 other。 */
const PART_TITLE_SECTION: Record<PartTitleKind, SectionKind> = {
  abstract: '中文摘要',
  'abstract-en': '英文摘要',
  toc: '目录',
  'toc-en': '英文目录',
  references: '参考文献',
  appendix: '附录',
  acknowledgements: '致谢',
  achievements: '成果清单',
  lists: 'other',
  symbols: 'other',
  preface: 'other',
  index: 'other',
  errata: 'other',
  dataset: 'other',
}

/** 章标题式的行写的是哪一部分。认不出返回 null。叫法用通用同义词表，不只认某一所学校的写法。 */
export function titleKind(text: string): SectionKind | null {
  const s = text.replace(/\s+/g, '')
  if (/^第[一二三四五六七八九十百零〇两\d]+章/.test(s) || /^chapter\d+/i.test(s)) return 'chapter'
  // “1 绪论”这种只写数字的章标题（“2025 年”之类的日期不算）
  if (/^\d{1,2}(?![\d.．年月])\S/.test(s)) return 'chapter'
  if (/^(中文)?摘要$|^内容(摘要|提要)$/.test(s)) return '中文摘要'
  if (/^abstract$/i.test(s)) return '英文摘要'
  if (/^(目录|目次)$/.test(s)) return '目录'
  if (/^(tableof)?contents$/i.test(s)) return '英文目录'
  if (/^参考文献$/.test(s) || /^(references|bibliography)$/i.test(s)) return '参考文献'
  if (/^附录/.test(s) || /^appendi(x|ces)/i.test(s)) return '附录'
  if (/^(致谢|致谢辞|谢辞|后记)$/.test(s) || /^acknowledge?ments?$/i.test(s)) return '致谢'
  if (/(在学期间|在读期间|攻读.{0,8}期间).*(成果|论文|科研)|^(个人简历|作者简介)/.test(s)) return '成果清单'
  if (/声明$|授权书$/.test(s)) return '声明页'
  // 同义词表里的其他叫法（作者简历、主要参考文献、插图和附表清单、符号说明、独创性声明……）
  const kind = partTitleOf(s)
  if (kind) return PART_TITLE_SECTION[kind]
  if (declarationOf(s)) return '声明页'
  // 模板上带括注的标题：“摘要（中文）（单面打印）”“目录（示例）（右页起页打印）”，去掉末尾的括注再认（不认成章）
  const bare = s.replace(/(?:[（(][^（）()]*[)）])+$/, '')
  if (bare && bare !== s) {
    const k = titleKind(bare)
    if (k && k !== 'chapter') return k
  }
  return null
}

/** 各部分的标题行是什么部位。 */
const TITLE_PART: Partial<Record<SectionKind, PartName>> = {
  chapter: '一级标题',
  中文摘要: '一级标题',
  英文摘要: '一级标题',
  目录: '一级标题',
  英文目录: '一级标题',
  参考文献: '一级标题',
  附录: '一级标题',
  致谢: '一级标题',
  成果清单: '一级标题',
  声明页: '声明页',
}

/** 编号的标题（第 X 章）以外的章标题式标题（摘要、目录、参考文献……）：章标题的编号格式不查它们。 */
export function isUnnumberedTitle(text: string): boolean {
  const k = titleKind(text)
  return k !== null && k !== 'chapter'
}

// ---------------------------------------------------------------- 统计

/** 一组数里最密的一段（宽 width）里的分位数（默认中位数）。 */
function densityMode(values: number[], width: number, q = 0.5): number | undefined {
  if (!values.length) return undefined
  const v = [...values].sort((a, b) => a - b)
  let best = 0
  let bi = 0
  let j = 0
  for (let i = 0; i < v.length; i++) {
    while (v[i]! - v[j]! > width) j++
    if (i - j + 1 > best) {
      best = i - j + 1
      bi = j
    }
  }
  const win = v.slice(bi, bi + best)
  return win[Math.min(win.length - 1, Math.floor(win.length * q))]
}

function estimateGeometry(pages: readonly PageLines[], profile: Profile): Geometry {
  // 正文字号：按字数加权最常见的字号（只看 15 字以上的行）
  const sizeCount = new Map<number, number>()
  for (const p of pages)
    for (const l of p.lines) {
      const n = l.text.replace(/\s+/g, '').length
      if (n < 15) continue
      const k = Math.round(l.size * 4) / 4
      sizeCount.set(k, (sizeCount.get(k) ?? 0) + n)
    }
  const bodyKey = [...sizeCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 12
  const bodyLines = pages.flatMap((p) => p.lines.filter((l) => Math.abs(l.size - bodyKey) < 0.3 && l.text.replace(/\s+/g, '').length >= 15))
  const bodySize = densityMode(bodyLines.map((l) => l.size), 0.05) ?? bodyKey
  const width = pages[0]?.width ?? 595.276
  const height = pages[0]?.height ?? 841.89
  // 版心边界：正文续行左端、两端对齐的满行右端最集中的一簇。字距取整只会让满行比版心短一点、不会长，
  // 所以右边界取这一簇的上端（九成分位），左边界取下端（一成分位）。
  // 以开引号、括号开头的行左端可能挤压，以标点结尾的行右端可能挤压或出头：都不拿来定边界。
  const right = densityMode(bodyLines.filter((l) => !CLOSE_PUNCT.test(l.text.trim())).map((l) => l.x1), 0.6, 0.9) ?? 0.85 * width
  // 左边界只看段落的续行（上一行是伸到右边界的满行）：单行短段多、首行缩进的行比续行还多的文档（模板、表单），
  // 拿所有行的左端会定成首行缩进的位置。续行太少（不到 5 行）时退回所有行。
  const cont: number[] = []
  for (const p of pages) {
    const ls = p.lines.filter((l) => Math.abs(l.size - bodyKey) < 0.3)
    for (let i = 1; i < ls.length; i++) {
      const a = ls[i - 1]!
      const b = ls[i]!
      if (b.baseline - a.baseline > 2.5 * b.size || a.x1 < right - 0.5 * a.size || OPEN_PUNCT.test(b.text.trim())) continue
      cont.push(b.x0)
    }
  }
  const left =
    (cont.length >= 5 ? densityMode(cont, 0.6, 0.1) : undefined) ??
    densityMode(bodyLines.filter((l) => !OPEN_PUNCT.test(l.text.trim())).map((l) => l.x0), 0.6, 0.1) ??
    0.15 * width
  // 正文行距：同一页上相邻两行正文字号的行之间最常见的距离
  const dists: number[] = []
  for (const p of pages) {
    const ls = p.lines.filter((l) => Math.abs(l.size - bodySize) < 0.3)
    for (let i = 1; i < ls.length; i++) {
      const d = ls[i]!.baseline - ls[i - 1]!.baseline
      if (d > 0.9 * bodySize && d < 3 * bodySize) dists.push(d)
    }
  }
  const bodyPitch = densityMode(dists, 0.1) ?? 1.5 * bodySize
  const pt = (prop: '上边距' | '下边距') => {
    const it = findItem(profile, '页边距', prop)
    return it ? itemPt(it) : undefined
  }
  const top = pt('上边距') ?? 0.105 * height
  const bottom = pt('下边距') ?? 0.883 * height
  return { bodySize, bodyPitch, left, right, center: (left + right) / 2, headerBelow: top - 0.6 * bodyPitch, footerAbove: bottom + 0.6 * bodyPitch }
}

// ---------------------------------------------------------------- 认块

interface Ctx {
  g: Geometry
  pages: PageInfo[]
  /** 块编号。 */
  n: number
  /** 档案里二到四级标题的字号、粗细（认不编号的小标题用）。 */
  heads: { part: PartName; level: number; size: number; bold: boolean }[]
  /** 这一章里上一个标题的级别（1 是章标题）。 */
  lastHead: number
  /** 档案里认块用的定性特征。 */
  looks: Looks
}

/**
 * 档案里认块要用的特征：只取定性的（对齐、编号写法、目录各级缩进），字号、行距、边界这些数值从 PDF 本身统计，
 * 这样档案的数值写错了也不影响认块，只影响检查结论。
 */
interface Looks {
  /** 一级标题（章标题，以及摘要、参考文献这些不编号的标题）的对齐。 */
  h1Align?: Align
  /** 表题、图题的对齐。 */
  capAlign: Partial<Record<'表题' | '图题', Align>>
  /** 档案的编号格式写明了级别的相对写法（如四级标题写“（1）”）。 */
  styleLevel: Map<NumStyle, number>
  /** 当作标题编号的相对写法：通用的几种（一、（一）、（1）、1)、1、），加上档案编号格式里写的。 */
  headingStyles: Set<NumStyle>
  /** 目录各级条目首行到版心左边界的缩进，pt，按级别排。 */
  tocInsets: { level: number; inset: number }[]
}

function profileLooks(profile: Profile): Looks {
  const align = (part: PartName): Align | undefined => {
    const v = findItem(profile, part, '对齐')?.value
    return v === 'left' || v === 'center' || v === 'right' || v === 'justify' ? v : undefined
  }
  const styleLevel = new Map<NumStyle, number>()
  ;(['二级标题', '三级标题', '四级标题'] as const).forEach((part, i) => {
    const v = findItem(profile, part, '编号格式')?.value
    const s = typeof v === 'string' ? numStyleOf(`${v} 题`) : undefined
    if (s && FIXED_LEVEL[s] === undefined && !styleLevel.has(s)) styleLevel.set(s, i + 2)
  })
  const bodySize = (() => {
    const it = findItem(profile, '正文', '字号')
    return (it && itemSizePt(it)) ?? 12
  })()
  const tocInsets: Looks['tocInsets'] = []
  for (const level of [1, 2, 3, 4]) {
    const it = findItem(profile, '目录', '首行缩进', { level })
    const size = findItem(profile, '目录', '字号', { level })
    const pt = it ? itemIndentPt(it, (size && itemSizePt(size)) ?? bodySize) : undefined
    if (pt !== undefined) tocInsets.push({ level, inset: pt })
  }
  return {
    h1Align: align('一级标题'),
    capAlign: { 表题: align('表题'), 图题: align('图题') },
    styleLevel,
    headingStyles: new Set([...HEADING_RELATIVE, ...styleLevel.keys()]),
    tocInsets,
  }
}

/**
 * 目录条目的级别。条目自己带着定级的编号（第 1 章、第一节、1、1.1、1.1.1……）就按编号；
 * 否则按档案各级条目的缩进：几级缩进一样时取最高的一级（不编号的“参考文献”“致谢”是章一级），
 * 在相邻两级之间按比例插，四舍五入，两头按最近两级的级差往外推。档案没写两级以上的缩进时，按每级缩进两个正文字算。
 */
function tocLevel(c: Ctx, first: LLine): number {
  // “附录 A”不算：目录里有“附录”一条时，它是下一级
  const style = numStyleOf(first.raw.trim())
  if (style && style !== 'appendix' && style !== 'a-sec' && FIXED_LEVEL[style] !== undefined) return FIXED_LEVEL[style]!
  const off = first.x0 - c.g.left
  const ins = c.looks.tocInsets
  let lv: number
  const same = ins.filter((x) => Math.abs(off - x.inset) <= 0.25 * c.g.bodySize)
  if (same.length) lv = Math.min(...same.map((x) => x.level))
  else if (ins.length >= 2) {
    let k = 1
    while (k < ins.length - 1 && off > ins[k]!.inset) k++
    const a = ins[k - 1]!
    const b = ins[k]!
    lv = b.inset === a.inset ? b.level : Math.round(a.level + ((off - a.inset) * (b.level - a.level)) / (b.inset - a.inset))
  } else lv = Math.round(off / (2 * c.g.bodySize)) + 1
  return Math.min(4, Math.max(1, lv))
}

const newBlock = (c: Ctx, part: string) => `${part}#${c.n++}`

/** 一行看得见的文字：上下标保留，同基线上比本行小得多的碎字（不到六成）去掉。 */
export function visibleText(l: Line): string {
  return l.runs
    .filter((r) => r.script || r.space || r.size >= 0.6 * l.size)
    .map((r) => r.text)
    .join('')
}

/** 合并同一高度上首尾相接的横线段（Word 的表格线是一格一段）。 */
function mergeRules(rules: readonly Rule[]): Rule[] {
  const out: Rule[] = []
  for (const r of [...rules].sort((a, b) => a.top - b.top || a.x0 - b.x0)) {
    const last = out.at(-1)
    if (last && Math.abs(last.top - r.top) < 0.05 && Math.abs(last.thickness - r.thickness) < 0.05 && r.x0 - last.x1 < 2) last.x1 = Math.max(last.x1, r.x1)
    else out.push({ ...r })
  }
  return out
}

export interface LabelOptions {
  /** 对照表：块 id → 每页的行基线（自己排出来的 PDF 带）。 */
  map?: readonly FlowEntry[]
  /** 对照表没覆盖的行不再按特征猜部位。 */
  mapOnly?: boolean
  /** 对照表由子 agent 认出。 */
  labeling?: 'map' | 'agent'
}

export function labelPages(input: readonly PageLines[], profile: Profile, opts: LabelOptions = {}): Labeled {
  const g = estimateGeometry(input, profile)
  const pages: PageInfo[] = input.map((p) => ({
    page: p.page,
    width: p.width,
    height: p.height,
    rules: p.rules ?? [],
    images: (p.images ?? [])
      .filter((im) => im.x1 - im.x0 > 10 && im.bottom - im.top > 10 && (im.x1 - im.x0) * (im.bottom - im.top) < 0.8 * p.width * p.height)
      .filter((im) => im.kind !== 'vector' || nearFigureCaption(im, p.lines, g))
      .map((im, k) => ({ ...im, id: `img:${p.page}:${k}`, part: '图' as const })),
    lines: p.lines.map((l) => {
      const raw = visibleText(l)
      return {
        page: p.page,
        baseline: l.baseline,
        x0: l.x0,
        x1: l.x1,
        size: l.size,
        bold: !!l.bold,
        line: l,
        raw,
        text: raw.replace(/\s+/g, ''),
        section: 'front' as SectionKind,
      }
    }),
  }))
  const c: Ctx = { g, pages, n: 0, heads: headingLooks(profile), lastHead: 1, looks: profileLooks(profile) }
  markFurniture(c)
  classifyContent(c)
  settleHeadings(c)
  segment(c)
  markFront(c)
  let labeling: Labeled['labeling'] = 'features'
  if (opts.map?.length) {
    applyMap(c, opts.map, opts.labeling === 'agent')
    labeling = opts.labeling === 'agent' ? 'agent' : 'map'
    if (opts.mapOnly) {
      for (const p of c.pages) for (const l of p.lines) if (!l.block?.startsWith('map:') && !l.furniture) { delete l.part; delete l.block; delete l.title; delete l.level }
    }
  }
  return { pages, geom: g, labeling }
}

/**
 * 矢量画的图（一簇形状）要附近有图名才算图：图名在它下方（或上方）三行以内、左右和它有重叠。
 * 没有图名的一簇形状多半是底纹、方框、装饰线，不当图。
 */
function nearFigureCaption(im: ImageBox, lines: readonly Line[], g: Geometry): boolean {
  const reach = 3 * g.bodyPitch
  return lines.some((l) => {
    const t = visibleText(l).replace(/\s+/g, '')
    if (!CAPTION.test(t) || !FIGURE_CAPTION.test(t)) return false
    const below = l.baseline > im.bottom && l.baseline - im.bottom < reach
    const above = l.baseline < im.top && im.top - l.baseline < reach
    return (below || above) && l.x1 > im.x0 && l.x0 < im.x1
  })
}

/** 前置部分包括哪几部分（页眉、页码的位置可以和正文不同，档案里用 .front 的格式项）。 */
const FRONT_SECTIONS: ReadonlySet<SectionKind> = new Set(['中文摘要', '英文摘要', '目录', '英文目录'])

/**
 * 标出前置部分的页：页码是罗马数字的页；没有页码（或页码是阿拉伯数字）的页，内容都在摘要、目录里的算前置部分；
 * 什么内容都没有的空白页随前一页。
 */
function markFront(c: Ctx) {
  let prev = false
  let roman = false
  for (const p of c.pages) {
    const pn = p.lines.find((l) => l.part === '页码')
    const secs = p.lines.filter((l) => !l.furniture).map((l) => l.section)
    let front: boolean
    if (pn && ROMAN.test(pn.raw)) front = roman = true
    // 前面已经有罗马数字页码、这一页换成了阿拉伯数字：正文部分开始了（章标题没认出来时，部分还留在目录）
    else if (pn && roman) front = false
    else if (secs.length) front = secs.every((s) => FRONT_SECTIONS.has(s))
    else front = pn ? false : prev // 空白页：有阿拉伯数字页码的是正文部分，没有页码的随前一页
    if (front) p.front = true
    prev = front
  }
}

/** 页眉、页码、页脚。 */
function markFurniture(c: Ctx) {
  const { g } = c
  for (const p of c.pages) {
    for (const l of p.lines) {
      if (l.size > g.bodySize + 0.5) continue
      if (l.baseline < g.headerBelow) {
        l.furniture = true
        l.part = '页眉'
      } else if (l.baseline > g.footerAbove) {
        // 页脚区：页码；比正文小的字是脚注（带圈的序号）或页脚；正文字号的行是排到了下沿以下的正文，不算
        // 排到下沿以下的表格（下面紧跟着表格线）里的字不是页脚
        const inTable = p.rules.some((r) => r.top > l.baseline && r.top < l.baseline + 8 && r.x0 < l.x1 && r.x1 > l.x0)
        if (PAGE_NUM.test(l.raw.trim())) {
          l.furniture = true
          l.part = '页码'
        } else if (l.size < g.bodySize - 0.5 && !inTable) {
          if (FOOTNOTE.test(l.text)) l.part = '脚注'
          else {
            l.furniture = true
            l.part = '页脚'
          }
        }
      }
    }
    for (const l of p.lines) if (l.part) l.block = newBlock(c, l.part)
  }
}

const centered = (l: LLine, g: Geometry, tol = 3) => Math.abs((l.x0 + l.x1) / 2 - g.center) <= tol && l.x0 > g.left + 6 && l.x1 < g.right - 6
/** 顶格：左端在版心左边界上（容差约三分之一个字），右边没顶满。 */
const flushLeft = (l: LLine, g: Geometry) => Math.abs(l.x0 - g.left) <= 0.3 * l.size + 1 && l.x1 < g.right - l.size
/** 居右：右端在版心右边界上，左边空着。 */
const flushRight = (l: LLine, g: Geometry) => Math.abs(l.x1 - g.right) <= 0.3 * l.size + 1 && l.x0 > g.left + 2 * l.size

/** 这一行的对齐合不合档案写的对齐（居中的总算；档案写顶格、居右的，顶格、居右的也算）。 */
function alignedAs(l: LLine, g: Geometry, align: Align | undefined, tol = 3): boolean {
  if (centered(l, g, tol)) return true
  if (align === 'left') return flushLeft(l, g)
  if (align === 'right') return flushRight(l, g)
  return false
}

/** 章标题的样子：比正文大，按档案的对齐（居中，或档案说顶格的顶格），没有引导点，不长。 */
function titleLook(l: LLine, c: Ctx): boolean {
  return l.size >= c.g.bodySize + 1 && alignedAs(l, c.g, c.looks.h1Align) && !LEADERS.test(l.raw) && l.text.length <= 40
}

/** 章标题式的行：章标题的样子；不居中的还要写着章的编号或部分的名字（顶格的“2.1 节标题”是二级标题，不是章标题）。 */
function titleCandidate(l: LLine, c: Ctx): boolean {
  return titleLook(l, c) && (centered(l, c.g) || titleKind(l.raw) !== null)
}

/** 写着摘要、ABSTRACT、目录、CONTENTS、参考文献这类部分名的标题（居中，或按档案的对齐）：加粗就算，不要求比正文大（有的英文摘要、英文目录标题用正文字号）。 */
function namedTitle(l: LLine, c: Ctx): boolean {
  const k = titleKind(l.raw)
  return k !== null && k !== 'chapter' && k !== '声明页' && (l.bold || l.size >= c.g.bodySize + 1) && alignedAs(l, c.g, c.looks.h1Align) && !LEADERS.test(l.raw) && l.text.length <= 30
}

/** 档案里二到四级标题的字号、粗细。 */
function headingLooks(profile: Profile): Ctx['heads'] {
  const out: Ctx['heads'] = []
  ;(['二级标题', '三级标题', '四级标题'] as const).forEach((part, i) => {
    const size = findItem(profile, part, '字号')
    const pt = size ? itemSizePt(size) : undefined
    if (pt !== undefined) out.push({ part, level: i + 2, size: pt, bold: findItem(profile, part, '加粗')?.value === true })
  })
  return out
}

/** 编号的标题（1.1、1.1.1、一、（一）、（1）……）。 */
export function isNumberedHeading(text: string): boolean {
  const t = text.replace(/\s+/g, '')
  return HEADINGS.some(([re]) => re.test(t))
}

function classifyContent(c: Ctx) {
  const { g } = c
  let section: SectionKind = 'front'
  let inTable: { bottom?: number; top?: Rule } | null = null
  /** 上一个有部位的内容行（跨页）。 */
  let prev: LLine | undefined
  /** 参考文献、目录的当前条目。 */
  let entry: string | undefined
  let tocPending: LLine[] = []

  for (const p of c.pages) {
    const content = p.lines.filter((l) => !l.furniture)
    const headerLines = p.lines.filter((l) => l.part === '页眉')
    // 图片范围里的字（图里的标注）归到图，不当正文。基线落在图的高度范围里、左右和图有重叠的行都算。
    // 里面有字、又不高（三行以内）的表单对象是公式（Word 的公式这样画），归到公式。
    for (const im of p.images) {
      const inside = content.filter((l) => l.baseline > im.top - 1 && l.baseline < im.bottom + 1 && l.x1 > im.x0 && l.x0 < im.x1)
      if (im.kind === 'form' && inside.length && im.bottom - im.top <= 3 * g.bodyPitch) im.part = '公式'
      for (const l of inside) {
        l.part = im.part
        l.block = im.id
        l.inside = im.id
      }
    }
    // 表格线：去掉页眉线
    const rules = mergeRules(p.rules).filter((r) => r.x1 - r.x0 >= 0.3 * (g.right - g.left) && !headerLines.some((h) => r.top > h.baseline - 2 && r.top < h.baseline + 15))
    const tableBottom = (fromY: number): number | undefined => {
      // 从 fromY 往下的表格线：连续的一串，直到中间夹了表注、表名、标题或正文
      const rs = rules.filter((r) => r.top > fromY)
      let bottom: number | undefined
      let lastY = fromY
      for (const r of rs) {
        const between = content.filter((l) => l.baseline > lastY && l.baseline < r.top)
        if (between.some((l) => NOTE.test(l.text) || CAPTION.test(l.text) || titleCandidate(l, c))) break
        bottom = r.top
        lastY = r.top
      }
      return bottom
    }
    /** fromY 往下的第一条表格线（表的上线）。 */
    const tableTop = (fromY: number) => rules.find((r) => r.top > fromY)
    /** 紧贴在 baseline 上方的表格顶线（用于表题在表下方或无表题三线表的识别）。 */
    const ruleJustAbove = (baseline: number, size: number) =>
      [...rules].reverse().find((r) => r.top > g.headerBelow && r.top < baseline && baseline - r.top < 1.8 * size)
    // 跨页的表：上一页末尾还在表里，这一页从顶上接着认
    if (inTable) inTable = { bottom: tableBottom(0) }

    for (let i = 0; i < content.length; i++) {
      const l = content[i]!
      if (l.part) {
        prev = l
        continue
      }
      const next = content[i + 1]
      const gapBefore = i > 0 ? l.baseline - content[i - 1]!.baseline : Infinity
      const gapAfter = next ? next.baseline - l.baseline : Infinity

      // ---- 章标题式的行：换部分
      if (titleCandidate(l, c) || namedTitle(l, c)) {
        let kind = titleKind(l.raw)
        const firstOnPage = i === 0
        if (kind || (firstOnPage && l.size >= g.bodySize + 2)) {
          kind ??= 'other'
          // 两行的标题（下一行同样大、居中、挨得近）
          const lines = [l]
          for (let k = i + 1; k < content.length; k++) {
            const m = content[k]!
            // 换行的标题：同样的样子、同样大、挨得近，而且不带下一级的编号
            if (m.part || !titleLook(m, c) || Math.abs(m.size - l.size) > 0.3 || m.baseline - lines.at(-1)!.baseline > 2.2 * l.size) break
            if (!centered(m, g) && numStyleOf(m.raw) && FIXED_LEVEL[numStyleOf(m.raw)!] !== 1) break
            const mk = titleKind(m.raw)
            if (mk && kind === 'other') kind = mk
            lines.push(m)
          }
          section = kind
          c.lastHead = 1
          const part = TITLE_PART[kind]
          const id = newBlock(c, part ?? 'title')
          for (const m of lines) {
            m.title = kind
            m.section = kind
            if (part) {
              m.part = part
              m.block = id
            }
          }
          i += lines.length - 1
          inTable = null
          entry = undefined
          tocPending = []
          prev = lines.at(-1)
          continue
        }
      }
      l.section = section

      switch (section) {
        case 'front':
        case 'other':
          break
        case '声明页':
        case '致谢':
        case '成果清单':
          l.part = section
          break
        case '中文摘要':
        case '英文摘要':
          // 关键词一段（可能换行）：“关键词：”“Key Words:”开头，以及它后面接着的行
          if (/^(关键[词字]|key\s*words?)[：:]/i.test(l.raw.trim()) || prev?.part === '关键词') l.part = '关键词'
          else l.part = section
          break
        case '参考文献':
          // 新的一条：序号开头、而且顶格（续行有悬挂缩进；续行开头的“2019.”不是序号）
          if ((REF_LABEL.test(l.text) && l.x0 < g.left + 0.5 * l.size) || !entry) entry = newBlock(c, '参考文献')
          l.part = '参考文献'
          l.block = entry
          break
        case '目录':
        case '英文目录': {
          tocPending.push(l)
          const ends = LEADERS.test(l.raw) || /(\d+|[IVXLCDM]+)$/i.test(l.text)
          if (ends && l.x1 > g.right - 3 * g.bodySize) {
            const id = newBlock(c, section)
            const first = tocPending[0]!
            const level = tocLevel(c, first)
            for (const m of tocPending) {
              m.part = section
              m.block = id
              m.level = level
            }
            tocPending = []
          }
          break
        }
        case 'chapter':
        case '附录':
          if (!inTable && !CAPTION.test(l.text) && !NOTE.test(l.text) && !FOOTNOTE.test(l.text)) {
            const topR = ruleJustAbove(l.baseline, l.size)
            const botY = topR ? tableBottom(topR.top) : undefined
            if (topR && botY !== undefined && botY > l.baseline) {
              inTable = { bottom: botY, top: topR }
            }
          }
          classifyChapterLine(c, l, { section, i, content, gapBefore, gapAfter, prev, next }, (v) => (inTable = v), inTable, tableBottom, tableTop)
          break
      }
      if (l.part) prev = l
    }
    // 这一页末尾不在表里了
    const last = content.filter((l) => l.part).at(-1)
    if (inTable && last && last.part !== '表内文字' && last.part !== '表题') inTable = null
  }
}

interface LineCtx {
  section: SectionKind
  i: number
  content: LLine[]
  gapBefore: number
  gapAfter: number
  prev?: LLine
  next?: LLine
}

function classifyChapterLine(
  c: Ctx,
  l: LLine,
  x: LineCtx,
  setTable: (v: { bottom?: number; top?: Rule } | null) => void,
  inTable: { bottom?: number; top?: Rule } | null,
  tableBottom: (fromY: number) => number | undefined,
  tableTop: (fromY: number) => Rule | undefined,
) {
  const { g } = c
  const t = l.text
  const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol
  const short = l.x1 < g.right - 0.5 * l.size

  // 表名、图名：居中（或按档案的对齐），或者加粗的短行
  const capAlign = c.looks.capAlign[TABLE_CAPTION.test(t) ? '表题' : '图题']
  if (CAPTION.test(t) && near(l.size, g.bodySize, 1.6) && (alignedAs(l, g, capAlign, 0.3 * l.size + 1) || (l.bold && short))) {
    const isTable = TABLE_CAPTION.test(t)
    l.part = isTable ? '表题' : '图题'
    l.block = newBlock(c, l.part)
    if (isTable) {
      const top = tableTop(l.baseline)
      setTable({ bottom: tableBottom(l.baseline), ...(top ? { top } : {}) })
    } else setTable(null)
    return
  }
  // 换行的表名、图名：紧跟在表名、图名下面，同样大小、同样粗细、居中
  if (x.prev && (x.prev.part === '表题' || x.prev.part === '图题') && x.prev.page === l.page && near(l.size, x.prev.size, 0.3) && l.bold === x.prev.bold && alignedAs(l, g, c.looks.capAlign[x.prev.part], 0.3 * l.size + 1) && x.gapBefore < 1.6 * l.size) {
    l.part = x.prev.part
    l.block = x.prev.block!
    return
  }
  // 资料来源、注
  if (NOTE.test(t)) {
    const nextIsFig = x.next && CAPTION.test(x.next.text) && FIGURE_CAPTION.test(x.next.text)
    const afterTable = inTable || x.prev?.part === '表内文字' || x.prev?.part === '表题' || x.prev?.part === '表注'
    const afterFig = x.prev?.part === '图' || x.prev?.part === '图题' || x.prev?.part === '图注'
    l.part = nextIsFig ? '图注' : afterTable ? '表注' : afterFig ? '图注' : undefined
    if (l.part) l.block = newBlock(c, l.part)
    setTable(null)
    return
  }
  // 资料来源换行：紧挨着上一行资料来源，同样大小，左端不比它更靠右太多
  const adjacent = x.prev !== undefined && x.prev === x.content[x.i - 1]
  if (adjacent && (x.prev!.part === '表注' || x.prev!.part === '图注') && near(l.size, x.prev!.size, 0.3) && x.gapBefore < 1.8 * l.size && l.x0 < g.left + 2.5 * l.size && !CAPTION.test(t)) {
    l.part = x.prev!.part
    l.block = x.prev!.block!
    return
  }
  // 脚注：比正文小、带圈序号开头
  if (FOOTNOTE.test(t) && l.size < g.bodySize - 1) {
    l.part = '脚注'
    l.block = newBlock(c, '脚注')
    return
  }
  // 表内。有表格线的看是不是在线以内；没有表格线的，字比正文小、或者像表的一行（几栏之间空得开，或者紧接着上一行表的短行）
  if (inTable) {
    // 单位行：表名下面、表的上线之上紧挨着的短行，以“单位”开头，靠右（对齐表的右端或版心右边）。部位是“表格”（同对照表）
    const top = inTable.top
    if (
      top &&
      x.prev?.part === '表题' &&
      x.prev.page === l.page &&
      UNIT_LINE.test(t) &&
      l.baseline < top.top &&
      top.top - l.baseline < 1.5 * l.size &&
      l.x1 - l.x0 < 0.6 * (g.right - g.left) &&
      (Math.abs(l.x1 - top.x1) <= 1.5 * l.size || Math.abs(l.x1 - g.right) <= 1.5 * l.size) &&
      l.x0 > (g.left + g.right) / 2
    ) {
      l.part = '表格'
      l.block = newBlock(c, '表格')
      return
    }
    const inRules = inTable.bottom !== undefined && l.baseline < inTable.bottom + 1
    const small = l.size < g.bodySize - 0.5
    // 有表格线、但这一页上的线在表头下就没了（表跨到下一页，底线在后面的页上）：线下面紧接着的、几栏之间空得开的行还是表
    const continued = inTable.bottom !== undefined && x.prev?.part === '表内文字' && x.prev === x.content[x.i - 1] && x.gapBefore <= 2.2 * l.size && wideGaps(l)
    if (inRules || continued || (inTable.bottom === undefined && (small || tableRow(l, x, g)))) {
      l.part = '表内文字'
      l.block = x.prev?.part === '表内文字' && x.prev.block ? x.prev.block : newBlock(c, '表内文字')
      return
    }
    setTable(null)
  }
  // 各级标题：编号 + 像标题（加粗、或比正文大、或前后空得多），顶格或缩进不多，不长
  if (!LEADERS.test(l.raw) && t.length <= 60 && !SENTENCE_END.test(t) && l.x0 < g.left + 3 * g.bodySize) {
    const h = numberedLevel(c, l)
    if (h) {
      const looks = l.bold || l.size >= g.bodySize + 1 || x.gapBefore >= 1.2 * g.bodyPitch || x.gapAfter >= 1.2 * g.bodyPitch
      if (looks && (short || l.bold)) {
        l.part = x.section === '附录' ? '附录' : h
        l.block = newBlock(c, l.part)
        c.lastHead = HEAD_LEVEL[h] ?? c.lastHead
        return
      }
    }
  }
  // 不编号的小标题：整行加粗（或比正文大）、不长、不以句末标点结尾、顶格或缩进不多、不居中、自成一行；
  // 按档案里各级标题的字号和粗细认级别，几级都对得上时取上一个标题的下一级
  const head = unnumberedHeading(c, l, x, short)
  if (head) {
    l.part = x.section === '附录' ? '附录' : head
    l.block = newBlock(c, l.part)
    c.lastHead = HEAD_LEVEL[head] ?? c.lastHead
    return
  }
  // 正文：正文字号，左端在版心左边界附近（含首行缩进），不是整行加粗
  if (near(l.size, g.bodySize, 0.6) && !l.bold && l.x0 > g.left - 1.5 * l.size && l.x0 < g.left + 2.5 * g.bodySize && l.x1 < g.right + 1.5 * l.size) {
    l.part = x.section === '附录' ? '附录' : '正文'
    return
  }
  // 附录里其余的行都归附录（附录不查正文的格式）
  if (x.section === '附录') l.part = '附录'
}

/**
 * 编号的标题是几级（相对写法这里给的是临时的，全部认完以后由 settleHeadings 按上下文重定）。不像标题编号返回 undefined。
 * 十进制编号按位数；档案的编号格式写了这种写法的按档案；“第一节”是二级；其余相对写法先按常见的用法。
 */
function numberedLevel(c: Ctx, l: LLine): PartName | undefined {
  const st = numStyleOf(l.text)
  const byProfile = st ? c.looks.styleLevel.get(st) : undefined
  if (byProfile) return LEVEL_PART[byProfile]
  const h = HEADINGS.find(([re]) => re.test(l.text))
  if (h) return h[1]
  if (st === 'section') return '二级标题'
  return undefined
}

/**
 * 相对写法（一、（一）、（1）……）的标题按全文的上下文重定级别：每种写法第一次出现在一串标题里时排在前一个标题的下一级，
 * 全文取票数最多的那一级（ingest/vocab.ts 的 relativeLevels）；档案的编号格式写明了级别的照档案。
 * 这样“3.1.2”下面的“（一）”是四级，而不是固定当三级。
 */
function settleHeadings(c: Ctx) {
  const seq: { style?: NumStyle; level?: number; chapter?: boolean; block?: string }[] = []
  let last: string | undefined
  for (const p of c.pages)
    for (const l of p.lines) {
      if (l.title) {
        if (last !== `title:${l.block}`) seq.push({ chapter: true })
        last = `title:${l.block}`
        continue
      }
      const lv = l.part ? HEAD_LEVEL[l.part] : undefined
      if (!lv || l.block === last) continue
      last = l.block
      const st = numStyleOf(l.text)
      const relative = st !== undefined && FIXED_LEVEL[st] === undefined && c.looks.headingStyles.has(st) && !c.looks.styleLevel.has(st)
      seq.push(relative ? { style: st, block: l.block } : { level: lv, ...(st ? { style: st } : {}) })
    }
  const levels = relativeLevels(seq, c.looks.styleLevel)
  const move = new Map<string, PartName>()
  for (const h of seq) if (h.block && h.style && levels.has(h.style)) move.set(h.block, LEVEL_PART[levels.get(h.style)!]!)
  if (!move.size) return
  for (const p of c.pages)
    for (const l of p.lines) {
      const to = l.block ? move.get(l.block) : undefined
      if (to && l.part && HEAD_LEVEL[l.part]) l.part = to
    }
}

/** 几栏之间空得开（相邻两段字之间超过 1.5 个字）。 */
function wideGaps(l: LLine): boolean {
  const ink = l.line.runs.filter((r) => !r.space && r.text.trim()).sort((a, b) => a.x0 - b.x0)
  return ink.slice(1).some((r, i) => r.x0 - ink[i]!.x1 > 1.5 * l.size)
}

/** 没有表格线的表里的一行：几栏之间空得开（超过 1.5 个字），或者是紧接着上一行表的短行（只有一格有字）。 */
function tableRow(l: LLine, x: LineCtx, g: Geometry): boolean {
  if (wideGaps(l)) return true
  const prevRow = x.prev?.part === '表内文字' && x.prev.page === l.page && x.prev === x.content[x.i - 1]
  return prevRow && l.x1 < g.right - 2 * l.size && x.gapBefore <= 2.2 * l.size && !SENTENCE_END.test(l.text)
}

/** 不编号的小标题是哪一级（认不出返回 undefined）。 */
function unnumberedHeading(c: Ctx, l: LLine, x: LineCtx, short: boolean): PartName | undefined {
  const { g } = c
  const t = l.text
  if (!(l.bold || l.size >= g.bodySize + 1) || !short || t.length > 40 || LEADERS.test(l.raw) || SENTENCE_END.test(t) || /[，,、]$/.test(t)) return undefined
  if (l.x0 > g.left + 2.5 * g.bodySize || centered(l, g) || CAPTION.test(t) || NOTE.test(t)) return undefined
  // 自成一行：上一行不是同样加粗、同样大小的满行（那是加粗段落的末行）
  const above = x.content[x.i - 1]
  if (above && above.page === l.page && above.bold === l.bold && Math.abs(above.size - l.size) < 0.3 && above.x1 > g.right - l.size && l.baseline - above.baseline < 1.6 * l.size) return undefined
  const cands = c.heads.filter((h) => Math.abs(h.size - l.size) <= 0.3 && (h.bold === l.bold || l.size >= g.bodySize + 1))
  if (!cands.length) return undefined
  if (cands.length === 1) return cands[0]!.part
  return (cands.find((h) => h.level > c.lastHead) ?? cands.at(-1)!).part
}

/** 段落类部位把相邻的行归成段落；已经有块的（标题、表、条目）不动。 */
const FLOW_PARTS: ReadonlySet<string> = new Set(['正文', '中文摘要', '英文摘要', '关键词', '致谢', '附录', '成果清单', '声明页'])
/** 插在段落中间、不打断段落的东西（浮动的表和图、公式、脚注、认不出的行）。 */
const FLOAT_PARTS: ReadonlySet<string> = new Set(['表题', '表内文字', '表注', '图', '图题', '图注', '公式', '脚注'])

function segment(c: Ctx) {
  const { g } = c
  /** 上一行段落类的行；中间只隔了浮动的东西时还算“开着”。 */
  let open: LLine | undefined
  let interrupted = false
  for (const p of c.pages) {
    const content = p.lines.filter((l) => !l.furniture)
    for (const l of content) {
      if (!l.part || FLOAT_PARTS.has(l.part)) {
        if (open) interrupted = true
        continue
      }
      if (!FLOW_PARTS.has(l.part) || l.block) {
        open = undefined
        continue
      }
      const prev = open
      let cont = false
      if (prev && prev.part === l.part) {
        const indented = l.x0 > g.left + 0.5 * l.size
        const prevShort = prev.x1 < g.right - l.size
        if (prev.page === l.page && !interrupted) {
          const pitchOk = Math.abs(l.baseline - prev.baseline - g.bodyPitch) < 3 || l.part !== '正文'
          cont = !indented && !prevShort && pitchOk
        } else {
          // 跨页，或者中间插了表、图、公式：上一行是满行、这一行不缩进，是同一段接着排
          cont = !indented && !prevShort
        }
        if (l.part === '关键词') cont = true
      }
      l.block = cont ? prev!.block! : newBlock(c, l.part)
      open = l
      interrupted = false
    }
  }
}

/** 有自己部位的部分：对照表按块的角色写成“正文”“二级标题”的，在这些部分里换成这一部分的部位（和按特征认的一致）。 */
const OWN_PART: Partial<Record<SectionKind, PartName>> = { 中文摘要: '中文摘要', 英文摘要: '英文摘要', 致谢: '致谢', 附录: '附录', 成果清单: '成果清单', 声明页: '声明页' }
const OWN_PARTS: ReadonlySet<string> = new Set([...Object.values(OWN_PART), '关键词'])
const FURNITURE_PARTS: ReadonlySet<string> = new Set(['页眉', '页码', '页脚'])

/** 对照表里这些部位的块自己就定了所在的部分（不靠前面的标题）。 */
const MAP_SECTION: Partial<Record<string, SectionKind>> = { 封面: 'front', 声明页: '声明页' }

const KNOWN_SECTIONS: ReadonlySet<string> = new Set([
  'chapter', '中文摘要', '英文摘要', '目录', '英文目录', '参考文献', '附录', '致谢', '成果清单', '声明页', 'other', 'front',
])

/** 归一外来对照表里的 section 写法（如 recognizePdf 交的“正文”“第一章”“摘要”“abstract”“目次”）。 */
export function normalizeMapSection(raw: string | undefined): SectionKind | undefined {
  if (!raw) return undefined
  const s = raw.trim()
  if (!s) return undefined
  if (KNOWN_SECTIONS.has(s)) return s as SectionKind
  if (s === '正文' || /^第.+[章节篇]|^chapter\b/i.test(s)) return 'chapter'
  if (s === '摘要' || s === '内容摘要' || s === '内容提要') return '中文摘要'
  if (/^abstract$/i.test(s) || /^english\s*abstract$/i.test(s)) return '英文摘要'
  if (s === '目次') return '目录'
  if (/^(?:table\s*of\s*)?contents$/i.test(s)) return '英文目录'
  if (s === '封面' || s === '扉页' || s === '题名页') return 'front'
  if (/声明|授权/.test(s)) return '声明页'
  if (/^references$|^bibliography$/i.test(s)) return '参考文献'
  if (/^appendi(?:x|ces)/i.test(s)) return '附录'
  if (/^acknowledge?ments?$/i.test(s) || s === '谢辞' || s === '后记') return '致谢'
  return undefined
}

/**
 * 对照表覆盖到的行，部位和块以对照表为准（摘要、附录、致谢这些部分里的块换成这一部分的部位）。
 * 所在的部分也按对照表重算：对照表里的一级标题开一个部分（按标题的文字认是哪一部分，认不出是一章），
 * 封面、声明页的块就在封面、声明页；按特征认出的部分（认块时章标题的样子认不出来也不要紧）只留给对照表没有的行。
 */
function applyMap(c: Ctx, map: readonly FlowEntry[], agentMode = false) {
  const byPage = new Map<number, LLine[]>()
  for (const p of c.pages) byPage.set(p.page, p.lines)
  const hit = new Map<LLine, FlowEntry>()
  const entryLines = new Map<FlowEntry, LLine[]>()
  for (const e of map)
    for (const seg of e.segments) {
      const lines = byPage.get(seg.page) ?? []
      for (const b of seg.baselines)
        for (const l of lines)
          if (Math.abs(l.baseline - b) <= 0.05) {
            hit.set(l, e)
            const list = entryLines.get(e) ?? []
            list.push(l)
            entryLines.set(e, list)
          }
    }
  // 子 agent 认 PDF 时常把“摘 要”“参考文献”“致 谢”这一行部分标题标成所在部分的部位（如“参考文献”“致谢”），
  // 导致检查器拿正文/条目的字号、对齐去量标题行，冒出一大批假不符（H1 G-12）。单独成行的部分标题统一归回一级标题。
  const promotedTitle = new Set<LLine>()
  if (agentMode) {
    for (const [l, e] of hit) {
      if (FURNITURE_PARTS.has(e.part) || e.part === '封面' || e.part === '声明页' || e.part === '一级标题') continue
      const tk = titleKind(l.raw)
      if (!tk || tk === 'chapter' || tk === '声明页' || LEADERS.test(l.raw) || l.text.length > 20) continue
      const sameBlockLines = entryLines.get(e) ?? [l]
      const looksLikeHeading = l.bold || l.size >= c.g.bodySize + 0.8 || centered(l, c.g, 6)
      if (!looksLikeHeading) continue
      if (sameBlockLines.length === 1 || sameBlockLines[0] === l) promotedTitle.add(l)
    }
  }
  // 按阅读顺序重算部分
  let section: SectionKind | undefined
  let titleId: string | undefined
  for (const p of c.pages)
    for (const l of p.lines) {
      const e = hit.get(l)
      if (!e || FURNITURE_PARTS.has(e.part)) continue
      const fixed = MAP_SECTION[e.part]
      const isTitle = e.part === '一级标题' || promotedTitle.has(l)
      if (fixed) section = fixed
      else if (isTitle) {
        if (promotedTitle.has(l) || e.id !== titleId) section = (e.section ? normalizeMapSection(e.section) : undefined) ?? titleKind(l.raw) ?? 'chapter'
        l.title = section
      }
      titleId = isTitle ? (promotedTitle.has(l) ? `${e.id}~title` : e.id) : undefined
      if (section) l.section = section
    }
  const tocFirst = new Map<string, LLine>()
  for (const [l, e] of hit) {
    const isTitle = e.part === '一级标题' || promotedTitle.has(l)
    const own = OWN_PART[l.section]
    const keepKeywordFromHeuristic =
      l.part === '关键词' && (e.part === '关键词' || /^[【[]?(?:关键[词字]|key\s*-?words?)/i.test(l.raw.trim()))
    l.part = isTitle
      ? '一级标题'
      : FLOAT_PARTS.has(e.part)
        ? (e.part as PartName)
        : own && !FURNITURE_PARTS.has(e.part)
          ? (OWN_PARTS.has(e.part) ? (e.part as PartName) : keepKeywordFromHeuristic || (l.part && l.part !== '关键词' && OWN_PARTS.has(l.part)) ? l.part! : own)
          : (e.part as PartName)
    if (e.section && !isTitle) {
      const normSec = normalizeMapSection(e.section)
      if (normSec) l.section = normSec
    }
    l.block = promotedTitle.has(l) ? `map:${e.id}~title` : `map:${e.id}`
    l.furniture = e.part === '页眉' || e.part === '页码' || e.part === '页脚'
    if (l.part === '目录' || l.part === '英文目录') {
      const f = tocFirst.get(l.block)
      if (!f || f.page > l.page || (f.page === l.page && f.baseline > l.baseline)) tocFirst.set(l.block, l)
    }
  }
  // 目录条目的级别：特征认块没认出来的（档案的章标题样子和这份 PDF 对不上时），按条目首行的缩进定
  for (const [block, first] of tocFirst) {
    const lines = c.pages.flatMap((p) => p.lines.filter((l) => l.block === block))
    if (lines.some((l) => l.level === undefined)) {
      const level = tocLevel(c, first)
      for (const l of lines) l.level ??= level
    }
  }
  // 前置部分的页按重算后的部分再标一遍
  for (const p of c.pages) delete p.front
  markFront(c)
}
