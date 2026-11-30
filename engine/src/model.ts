// 文档模型（SPEC 3.5、3.6）。
//
// 读入分两步：
//   1. 代码把 docx / Markdown 读成一串原始块 RawBlock：只有 id、文字片段和线索，不做判断。
//   2. 给每个原始块贴一个角色标签 Role（规则或模型给），assemble() 按标签把原始块装成 Doc。
// 模型只返回“块 id → 角色”，不回传文字；装配只搬运原始块里的片段，不改一个字。
// docText() 是取全文的规范函数，用来机械核对“排版前后文字一致”。

import { z } from 'zod'
import { recognizeCover } from './ingest/cover.ts'

// ---------------------------------------------------------------- 行内片段

/** 行内片段。文字原样保存，样式只是标记。 */
export type Inline =
  /**
   * 普通文字。b 加粗、i 斜体、sup 上标、sub 下标（作者原文里的，与引用标注无关）。
   * font 只在符号字体里没转成 Unicode 的字上有（Wingdings 2 这类，见 ingest/symbol.ts）：原稿的字体名。
   * 排版缺字时报出来，导出 Word 时照这个字体写回（装了这个字体的电脑上能显示）。
   */
  | { t: 'text'; text: string; b?: boolean; i?: boolean; sup?: boolean; sub?: boolean; font?: string }
  /**
   * 引用标注，text 是原文的样子，如 "[1]"、"[2,3]"、"[4-6]"。排成上标还是平排由档案定；档案写“照原稿”（asis）时
   * 按 sup 排：true 是原稿里这一处是上标，false 是平排（读入时记下）；没记（undefined）的按上标排。
   */
  | { t: 'cite'; text: string; sup?: boolean }
  /** 脚注标记。note 是脚注块的 id。标记符号（①②…）由引擎按页生成，不算正文文字。 */
  | { t: 'fnref'; note: string }
  /** 段内硬换行（docx 的 w:br、表格单元格里的分段）。 */
  | { t: 'br' }
  /**
   * 表格单元格里的图片（论文常把两三张图并排放在无框表格里，一格一张图、下面一格是图题）。只出现在单元格里；
   * 正文里的图片读成图（figure）块。src 同 figure 的 image.src；width、height 是原稿里的显示尺寸，磅。
   */
  | { t: 'image'; src: string; width?: number; height?: number }

const InlineSchema: z.ZodType<Inline> = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('text'),
    text: z.string(),
    b: z.boolean().optional(),
    i: z.boolean().optional(),
    sup: z.boolean().optional(),
    sub: z.boolean().optional(),
    font: z.string().optional(),
  }),
  z.object({ t: z.literal('cite'), text: z.string(), sup: z.boolean().optional() }),
  z.object({ t: z.literal('fnref'), note: z.string() }),
  z.object({ t: z.literal('br') }),
  z.object({ t: z.literal('image'), src: z.string(), width: z.number().optional(), height: z.number().optional() }),
])

// ---------------------------------------------------------------- 原始块（读入第一步的产物）

/** 读入时顺手记下的线索。全部可选，读入器有什么记什么，不做判断。 */
export interface Clues {
  /** 源文件里的结构：普通段落、表格、图片、公式。 */
  shape?: 'paragraph' | 'table' | 'image' | 'equation'
  /** 样式名（docx 的段落样式名；Markdown 的元素名，如 "h2"、"p"、"li"）。 */
  style?: string
  /** 大纲级别，1 起（docx outlineLvl + 1；Markdown 的 # 数）。 */
  outline?: number
  /** 段内主要字号，pt。 */
  size?: number
  /** 段内文字是否全部加粗。 */
  bold?: boolean
  align?: 'left' | 'center' | 'right' | 'justify'
  /** 自动编号显示出来的文字（Word 多级编号、列表编号），如 "1.1"、"[3]"。不在正文文字里。 */
  numbering?: string
  /** 来源位置，排错用，如 "word/document.xml#p123"。 */
  at?: string
  /** 段内（或包着这一段）的 Word 域的类型，如 "TOC"、"PAGEREF"、"SEQ"、"PAGE"。域的结果文字照常在正文文字里。 */
  fields?: string[]
  /** 这一块从新的一页开始（段前分页、分页符、分节符）。 */
  pageBreak?: boolean
  /** 首行缩进，pt；负数是悬挂缩进。手打的空格、制表符不算，它们原样在文字里。 */
  indent?: number
  /** 这一块来自文本框（正文里的文本框排在锚点所在段的后面；表格单元格里的排在这张表的后面）。 */
  textbox?: boolean
}

export interface RawCell {
  content: Inline[]
  colspan?: number
  rowspan?: number
}

export interface RawBlock {
  /** 稳定的 id，读入时生成，之后一直沿用（Doc 里同一段文字用同一个 id）。 */
  id: string
  /** 段落的文字片段。表格、图片可以为空。 */
  content: Inline[]
  clues: Clues
  /** shape 为 table 时的单元格。headerRows 是源文件标了“重复标题行”的行数。widths 是各列的相对宽度（docx 的 gridCol），没有就不写。 */
  table?: { rows: RawCell[][]; headerRows?: number; widths?: number[] }
  /** shape 为 image 时的图片。src 是读入时解出的文件路径；宽高 pt。 */
  image?: { src: string; width?: number; height?: number }
  /** shape 为 equation 时的公式源（omml 为原稿 Word 原生 <m:oMath> XML，导出 Word 时优先无损写回）。 */
  math?: { tex?: string; mathml?: string; omml?: string }
}

const RawCellSchema: z.ZodType<RawCell> = z.object({
  content: z.array(InlineSchema),
  colspan: z.number().int().positive().optional(),
  rowspan: z.number().int().positive().optional(),
})

export const RawBlockSchema: z.ZodType<RawBlock> = z.object({
  id: z.string().min(1),
  content: z.array(InlineSchema),
  clues: z.object({
    shape: z.enum(['paragraph', 'table', 'image', 'equation']).optional(),
    style: z.string().optional(),
    outline: z.number().int().positive().optional(),
    size: z.number().positive().optional(),
    bold: z.boolean().optional(),
    align: z.enum(['left', 'center', 'right', 'justify']).optional(),
    numbering: z.string().optional(),
    at: z.string().optional(),
    fields: z.array(z.string()).optional(),
    pageBreak: z.boolean().optional(),
    indent: z.number().optional(),
    textbox: z.boolean().optional(),
  }),
  table: z
    .object({ rows: z.array(z.array(RawCellSchema)), headerRows: z.number().int().nonnegative().optional(), widths: z.array(z.number().nonnegative()).optional() })
    .optional(),
  image: z.object({ src: z.string(), width: z.number().optional(), height: z.number().optional() }).optional(),
  math: z.object({ tex: z.string().optional(), mathml: z.string().optional(), omml: z.string().optional() }).optional(),
})

// ---------------------------------------------------------------- 角色标签

/**
 * 角色标签的取值表。键给代码用，值是给人看的名字（也是给模型的提示词里列出的选项）。
 * “开头”类角色会开启一个新的部分（Part），见 PART_START。
 */
export const ROLES = {
  cover: '封面上的内容',
  'declaration-title': '声明的标题',
  'abstract-title': '中文摘要的标题',
  'abstract-en-title': '英文摘要的标题',
  keywords: '中文关键词',
  'keywords-en': '英文关键词',
  'toc-title': '目录的标题',
  'toc-en-title': '英文目录的标题',
  'toc-entry': '目录条目（引擎重新生成目录，原条目不进正文）',
  heading1: '一级标题（章）',
  heading2: '二级标题（节）',
  heading3: '三级标题（目）',
  heading4: '四级标题',
  body: '正文段落',
  'list-item': '列表项',
  'table-caption': '表名',
  'table-unit': '表的单位',
  table: '表格',
  'table-source': '表的资料来源',
  'table-note': '表注',
  figure: '图',
  'figure-caption': '图名',
  'figure-source': '图的资料来源',
  'figure-note': '图注',
  equation: '公式',
  footnote: '脚注',
  'references-title': '参考文献的标题',
  'ref-entry': '参考文献条目',
  'appendix-title': '附录的标题',
  'acknowledgements-title': '致谢的标题',
  'achievements-title': '在学期间成果的标题',
  signature: '签名和日期',
} as const

export type Role = keyof typeof ROLES
export const ROLE_KEYS = Object.keys(ROLES) as Role[]
export function isRole(s: string): s is Role {
  return Object.hasOwn(ROLES, s)
}

// ---------------------------------------------------------------- Doc

/** 论文的部分。chapter 每章一个；declaration 每份声明一个。 */
export const PART_KINDS = [
  'cover',
  'declaration',
  'abstract-zh',
  'abstract-en',
  'toc',
  'toc-en',
  'chapter',
  'references',
  'appendix',
  'acknowledgements',
  'achievements',
  /** 第一个“开头”角色之前、又不是封面的内容。 */
  'front',
] as const
export type PartKind = (typeof PART_KINDS)[number]

/** 组合块里的一段文字（表名、资料来源、图名……），有自己的 id。 */
export interface TextPart {
  id: string
  content: Inline[]
}

export interface Heading {
  kind: 'heading'
  id: string
  level: 1 | 2 | 3 | 4
  /** 编号，如 "第一章"、"1.1"、"附录 A"。是正文文字的一部分，引擎不重编号。 */
  label?: string
  content: Inline[]
  /**
   * 题名的英文（不含编号），英文目录用。不算正文文字，不进取全文。没有就不写；
   * 引擎不翻译，英文目录里这一条的题名留空并给警告。
   */
  en?: string
}

export interface Paragraph {
  kind: 'paragraph'
  id: string
  /**
   * 来自哪个角色。body 是正文；cover、signature 是封面和声明页上的文字；toc-entry 是原目录条目。
   * table-caption、figure-caption 是旁边没有读到表或图的表题、图题（图在无框表格里、是 Word 画的形状、或没读进来）：
   * 单独成段，按档案里表题、图题的格式排（SPEC 3.14 第 4 条），装配时在 Doc.warnings 里提醒。
   */
  role: 'body' | 'cover' | 'signature' | 'toc-entry' | 'table-caption' | 'figure-caption'
  content: Inline[]
}

export interface ListBlock {
  kind: 'list'
  id: string
  items: { id: string; label?: string; content: Inline[] }[]
}

export interface TableCell {
  content: Inline[]
  colspan?: number
  rowspan?: number
}

export interface Table {
  kind: 'table'
  id: string
  caption?: TextPart
  unit?: TextPart
  /** 前 headerRows 行是表头。 */
  rows: TableCell[][]
  headerRows: number
  /** 各列的相对宽度（任意单位，按比例分版心宽度）。没有就由排版器自动定列宽。 */
  widths?: number[]
  /**
   * 表体中间的分隔线（把几组行隔开的细线）：画在这些行的下面。行号 0 起、含表头行，从小到大不重复；
   * 只能在表体里（不小于 headerRows、小于最后一行的行号），不能穿过跨行的格子。表头下的栏目线不在这里写。
   */
  dividers?: number[]
  /** 资料来源和表注，按原文顺序。 */
  notes: (TextPart & { role: 'source' | 'note' })[]
}

export interface Figure {
  kind: 'figure'
  id: string
  image: { src: string; width?: number; height?: number }
  caption?: TextPart
  notes: (TextPart & { role: 'source' | 'note' })[]
}

export interface Equation {
  kind: 'equation'
  id: string
  math: { tex?: string; mathml?: string; omml?: string }
  /** 公式的文字形式（读入时有就记），参与全文核对。 */
  content: Inline[]
}

export interface RefEntry {
  kind: 'ref'
  id: string
  /** 序号，如 "[1]"。来自自动编号或原文开头。 */
  label?: string
  content: Inline[]
}

export interface Keywords {
  kind: 'keywords'
  id: string
  lang: 'zh' | 'en'
  /** 原文整段，含“关键词：”字样。 */
  content: Inline[]
}

export type Block = Heading | Paragraph | ListBlock | Table | Figure | Equation | RefEntry | Keywords

export interface Footnote {
  id: string
  content: Inline[]
}

export interface Part {
  kind: PartKind
  /** 部分的 id 取它第一个块的 id。 */
  id: string
  blocks: Block[]
  footnotes: Footnote[]
}

export interface Doc {
  version: 1
  /**
   * 论文题目等元数据，页眉、封面要用。调用方给的优先；调用方没给的封面栏目（COVER_META_KEYS），装配时从原稿的封面块里认
   * （ingest/cover.ts），认出来的记在 metaFrom。
   */
  meta: { title?: string; titleEn?: string; [k: string]: string | undefined }
  /** 装配时从原稿封面认出来、填进 meta 的栏目：meta 的键 → 来自哪一块（块 id；表格单元格是“表 id#r行c列”）。没认出就不写。 */
  metaFrom?: Record<string, string>
  /** 装配时的提醒（表题、图题旁边没有表或图……）。没有就不写。 */
  warnings?: string[]
  parts: Part[]
}

/**
 * 封面栏目在 Doc.meta 里的键。文档里没有封面部分时，排版器用这些值加学校模板排封面（render/parts/cover.ts）。
 * 值原样印出（不算正文文字，不进取全文）；没给的栏目按模板留空或用模板的默认值。
 */
export const COVER_META_KEYS = {
  title: '论文题目（中文）',
  titleEn: '论文题目（英文；要在哪里换行就在那里写 \\n）',
  schoolCode: '学校编码',
  studentId: '学号',
  degreeLevel: '学位级别（硕士、博士）',
  degreeType: '学位类别（学术学位、专业学位）',
  author: '作者姓名',
  advisor: '指导教师姓名（含职称）',
  major: '专业名称',
  submitDate: '论文提交日期',
  defenseDate: '答辩日期',
  conferDate: '学位授予日期',
  coverDate: '封面底部的日期（如“2026 年 5 月”）',
  coverEmblem: '校名题字图片的文件路径（本机路径；不给就留出位置不印）',
  classNumber: '分类号',
  secretLevel: '密级',
  coAdvisor: '合作导师姓名',
  researchField: '研究方向',
  college: '所在学院',
  degreeGrantor: '培养单位（学校名称）',
  coverBadge: '校徽图片的文件路径（本机路径；不给就留出位置不印）',
  reviewers: '论文评阅人（姓名、职称、单位；一人一行）',
  committeeChair: '答辩委员会主席（姓名、职称、单位）',
  committee: '答辩委员会委员（一人一行）',
} as const
export type CoverMetaKey = keyof typeof COVER_META_KEYS

const TextPartSchema = z.object({ id: z.string().min(1), content: z.array(InlineSchema) })
const NoteSchema = TextPartSchema.extend({ role: z.enum(['source', 'note']) })
const BlockSchema: z.ZodType<Block> = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('heading'),
    id: z.string().min(1),
    level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
    label: z.string().optional(),
    content: z.array(InlineSchema),
    en: z.string().optional(),
  }),
  z.object({
    kind: z.literal('paragraph'),
    id: z.string().min(1),
    role: z.enum(['body', 'cover', 'signature', 'toc-entry', 'table-caption', 'figure-caption']),
    content: z.array(InlineSchema),
  }),
  z.object({
    kind: z.literal('list'),
    id: z.string().min(1),
    items: z.array(z.object({ id: z.string().min(1), label: z.string().optional(), content: z.array(InlineSchema) })),
  }),
  z.object({
    kind: z.literal('table'),
    id: z.string().min(1),
    caption: TextPartSchema.optional(),
    unit: TextPartSchema.optional(),
    rows: z.array(z.array(RawCellSchema)),
    headerRows: z.number().int().nonnegative(),
    widths: z.array(z.number().nonnegative()).optional(),
    dividers: z.array(z.number().int().nonnegative()).optional(),
    notes: z.array(NoteSchema),
  }),
  z.object({
    kind: z.literal('figure'),
    id: z.string().min(1),
    image: z.object({ src: z.string(), width: z.number().optional(), height: z.number().optional() }),
    caption: TextPartSchema.optional(),
    notes: z.array(NoteSchema),
  }),
  z.object({
    kind: z.literal('equation'),
    id: z.string().min(1),
    math: z.object({ tex: z.string().optional(), mathml: z.string().optional(), omml: z.string().optional() }),
    content: z.array(InlineSchema),
  }),
  z.object({ kind: z.literal('ref'), id: z.string().min(1), label: z.string().optional(), content: z.array(InlineSchema) }),
  z.object({ kind: z.literal('keywords'), id: z.string().min(1), lang: z.enum(['zh', 'en']), content: z.array(InlineSchema) }),
])

export const DocSchema: z.ZodType<Doc> = z.object({
  version: z.literal(1),
  meta: z.record(z.string(), z.string().optional()),
  metaFrom: z.record(z.string(), z.string()).optional(),
  warnings: z.array(z.string()).optional(),
  parts: z.array(
    z.object({
      kind: z.enum(PART_KINDS),
      id: z.string().min(1),
      blocks: z.array(BlockSchema),
      footnotes: z.array(TextPartSchema),
    }),
  ),
}) as z.ZodType<Doc>

/** 校验并返回 Doc（JSON 文件读进来以后用）。id 重复也算错。 */
export function parseDoc(json: unknown): Doc {
  const doc = DocSchema.parse(json)
  const seen = new Set<string>()
  for (const id of allIds(doc)) {
    if (seen.has(id)) throw new Error(`Doc 里 id 重复：${id}`)
    seen.add(id)
  }
  const bad = doc.parts.flatMap((p) => p.blocks).flatMap((b) => (b.kind === 'table' ? dividerProblems(b) : []))
  if (bad.length) throw new Error(`Doc 里表的分隔线写得不对：\n${bad.map((x) => `- ${x}`).join('\n')}`)
  return doc
}

/** 表体分隔线的校验：行号从小到大不重复，在表体里、不在最后一行下面，不穿过跨行的格子。 */
export function dividerProblems(t: Table): string[] {
  const ds = t.dividers ?? []
  const out: string[] = []
  ds.forEach((r, i) => {
    if (i > 0 && r <= ds[i - 1]!) out.push(`表 ${t.id}：分隔线的行号要从小到大、不重复（${ds.join(', ')}）`)
    if (r < t.headerRows) out.push(`表 ${t.id}：分隔线在第 ${r} 行下面，那是表头；表头下的栏目线不用写`)
    if (r >= t.rows.length - 1) out.push(`表 ${t.id}：分隔线在第 ${r} 行下面，不在表体中间（表共 ${t.rows.length} 行）`)
    t.rows.forEach((row, k) => {
      for (const c of row) if ((c.rowspan ?? 1) > 1 && k <= r && r < k + c.rowspan! - 1) out.push(`表 ${t.id}：分隔线在第 ${r} 行下面，穿过了第 ${k} 行起跨 ${c.rowspan} 行的格子`)
    })
  })
  return out
}

// ---------------------------------------------------------------- 取全文

/** 一个有文字的单元：块本身，或组合块里的一段（表名、单元格、资料来源……）。 */
export interface TextUnit {
  /** 块或片段的 id。表格单元格的 id 是 `<表 id>#r<行>c<列>`。 */
  id: string
  /** 所在块的 id。 */
  block: string
  text: string
}

/** 行内片段的文字。脚注标记、硬换行不算文字。 */
export function inlineText(content: readonly Inline[]): string {
  let s = ''
  for (const x of content) if (x.t === 'text' || x.t === 'cite') s += x.text
  return s
}

/**
 * 核对用的归一化：去掉所有空白，把数学字母数字区里能由 NFKC 唯一折回的字母/数字折回普通字形，
 * 并把康熙部首/CJK部首补充区（部分开源 CJK 字库在 Chromium PDF 子集化时写入 ToUnicode 的同形码位）折回对应汉字。
 * 只折叠同一个字符的同形码位，不折叠数学运算符或符号。
 */
export function normText(s: string): string {
  return [...s]
    .filter((ch) => {
      if (/[\s\u00a0\u200b-\u200d\u2060\u3000\ufeff]/u.test(ch)) return false
      const cp = ch.codePointAt(0)!
      // Unicode 变体选择符（如 ⚠️ 中的 U+FE0F）在 Chromium/Skia 渲染单色符号字体（如 Segoe UI Symbol）时不会写入 PDF ToUnicode，核对文字时与零宽控制符同等忽略
      if ((cp >= 0xfe00 && cp <= 0xfe0f) || (cp >= 0xe0100 && cp <= 0xe01ef)) return false
      return true
    })
    .map((ch) => {
      const cp = ch.codePointAt(0)!
      // 部分 CJK 字库（如 FandolSong）将列表圆点 U+2022（•）与间隔号 U+00B7（·）/U+30FB（・）映射到同一字形，
      // Chromium/Skia 子集化 PDF 时在 ToUnicode 中写回 U+00B7
      if (cp === 0x2022 || cp === 0x2219 || cp === 0x30fb) return '\u00b7'
      if (cp >= 0x2e80 && cp <= 0x2fd5) {
        const folded = ch.normalize('NFKC')
        return [...folded].length === 1 && /^\p{Script=Han}$/u.test(folded) ? folded : ch
      }
      if (cp < 0x1d400 || cp > 0x1d7ff) return ch
      const folded = ch.normalize('NFKC')
      return /^\p{L}$/u.test(folded) || /^\p{N}$/u.test(folded) ? folded : ch
    })
    .join('')
}

/**
 * 按 Doc 的规范顺序列出每段文字。顺序：各部分依次；部分内各块依次；
 * 标题是编号加题名；表是表名、单位、单元格（逐行）、资料来源和表注；图是图名、资料来源和表注；
 * 每个部分的脚注排在这个部分的末尾。原目录条目（role 为 toc-entry）不列，因为目录由引擎重新生成。
 */
export function textUnits(doc: Doc): TextUnit[] {
  const out: TextUnit[] = []
  const push = (id: string, block: string, text: string) => {
    if (text) out.push({ id, block, text })
  }
  for (const part of doc.parts) {
    for (const b of part.blocks) {
      switch (b.kind) {
        case 'heading':
          push(b.id, b.id, (b.label ?? '') + inlineText(b.content))
          break
        case 'paragraph':
          if (b.role !== 'toc-entry') push(b.id, b.id, inlineText(b.content))
          break
        case 'list':
          for (const it of b.items) push(it.id, b.id, (it.label ?? '') + inlineText(it.content))
          break
        case 'table':
          if (b.caption) push(b.caption.id, b.id, inlineText(b.caption.content))
          if (b.unit) push(b.unit.id, b.id, inlineText(b.unit.content))
          b.rows.forEach((row, r) => row.forEach((c, k) => push(`${b.id}#r${r}c${k}`, b.id, inlineText(c.content))))
          for (const n of b.notes) push(n.id, b.id, inlineText(n.content))
          break
        case 'figure':
          if (b.caption) push(b.caption.id, b.id, inlineText(b.caption.content))
          for (const n of b.notes) push(n.id, b.id, inlineText(n.content))
          break
        case 'equation':
        case 'keywords':
          push(b.id, b.id, inlineText(b.content))
          break
        case 'ref':
          push(b.id, b.id, (b.label ?? '') + inlineText(b.content))
          break
      }
    }
    for (const f of part.footnotes) push(f.id, f.id, inlineText(f.content))
  }
  return out
}

/** 取全文的规范函数：textUnits 依次拼接。比较前再过 normText。 */
export function docText(doc: Doc): string {
  return textUnits(doc)
    .map((u) => u.text)
    .join('\n')
}

function* allIds(doc: Doc): Generator<string> {
  for (const p of doc.parts) {
    for (const b of p.blocks) {
      yield b.id
      if (b.kind === 'list') for (const it of b.items) if (it.id !== b.id) yield it.id
      if (b.kind === 'table' || b.kind === 'figure') {
        if (b.caption) yield b.caption.id
        if (b.kind === 'table' && b.unit) yield b.unit.id
        for (const n of b.notes) yield n.id
      }
    }
    for (const f of p.footnotes) yield f.id
  }
}

// ---------------------------------------------------------------- 装配

/** 开启新部分的角色。heading1 在附录里不另开部分（附录下的一级标题仍属附录）。 */
const PART_START: Partial<Record<Role, PartKind>> = {
  'declaration-title': 'declaration',
  'abstract-title': 'abstract-zh',
  'abstract-en-title': 'abstract-en',
  'toc-title': 'toc',
  'toc-en-title': 'toc-en',
  heading1: 'chapter',
  'references-title': 'references',
  'appendix-title': 'appendix',
  'acknowledgements-title': 'acknowledgements',
  'achievements-title': 'achievements',
}

/** 各部分的标题角色装成几级标题。 */
const TITLE_LEVEL: Partial<Record<Role, 1 | 2 | 3 | 4>> = {
  'declaration-title': 1,
  'abstract-title': 1,
  'abstract-en-title': 1,
  'toc-title': 1,
  'toc-en-title': 1,
  heading1: 1,
  heading2: 2,
  heading3: 3,
  heading4: 4,
  'references-title': 1,
  'appendix-title': 1,
  'acknowledgements-title': 1,
  'achievements-title': 1,
}

/** 表、图的附属角色：紧挨着主体（之前或之后，连续）才归它。 */
const TABLE_BEFORE: ReadonlySet<Role> = new Set(['table-caption', 'table-unit'])
const TABLE_AFTER: ReadonlySet<Role> = new Set(['table-source', 'table-note', 'table-caption'])
const FIGURE_NEAR: ReadonlySet<Role> = new Set(['figure-caption', 'figure-source', 'figure-note'])
const FIGURE_BEFORE: ReadonlySet<Role> = new Set(['figure-caption'])

export class AssembleError extends Error {
  readonly problems: string[]
  constructor(problems: string[]) {
    super(`装配失败：\n${problems.map((p) => `- ${p}`).join('\n')}`)
    this.problems = problems
  }
}

/**
 * 标题开头的编号：第X章/节、附录 A、A.1、一、/（一）/（1）、1.1、1、或单独的一两位数字（“3 研究设计”）。
 * 后面要跟空白（“第X章”“一、”“（一）”等自带分隔标点的可以不跟空白）；三位以上的单个数字不算（多半是年份，如“1992 年以来”）。
 */
const LABEL_RE =
  /^(第[一二三四五六七八九十百零〇\d]+[章节篇部]|附录\s*[A-Z](?=\s)|[A-Z](?:\.\d+)+(?=\s)|\d{1,2}[.．][A-Z](?:[.．]\d+)*(?=\s)|[一二三四五六七八九十百零〇]+[、.．]|[（(][一二三四五六七八九十百零〇\d]{1,3}[）)]|\d{1,2}、(?=\S)|\d+(?:\.\d+)+(?=\s)|\d{1,2}[.．](?=\s|[^\d.．\s])|\d{1,2}(?=\s))\s*/

/**
 * 把标题开头的编号拆出来。只拆不改：编号 + 剩余文字 + 被吃掉的空白 = 原文。
 * clue 里有自动编号时直接用它，文字不动。
 */
export function splitHeadingLabel(content: Inline[], numbering?: string): { label?: string; content: Inline[] } {
  if (numbering) return { label: numbering, content }
  const first = content[0]
  if (!first || first.t !== 'text') return { content }
  const m = LABEL_RE.exec(first.text)
  if (!m || !m[1] || m[0].length === first.text.length) return { content }
  return { label: m[1], content: [{ ...first, text: first.text.slice(m[0].length) }, ...content.slice(1)] }
}

/** 参考文献条目开头的 "[1]"、"［1］"、"1." 序号；无序列表圆点符号不算参考文献序号。 */
const REF_LABEL_RE = /^([[［]\d+[\]］]|\d+\.)[\s　]*/
const REF_BULLET_RE = /^[•·●○◦▪▫◆◇➢✓\-–—]+$/

function splitRefLabel(content: Inline[], numbering?: string): { label?: string; content: Inline[] } {
  const cleanNum = numbering && !REF_BULLET_RE.test(numbering.trim()) ? numbering : undefined
  if (cleanNum) return { label: cleanNum, content }
  const first = content[0]
  if (!first || first.t !== 'text') return { content }
  const m = REF_LABEL_RE.exec(first.text)
  if (!m || !m[1]) return { content }
  return { label: m[1], content: [{ ...first, text: first.text.slice(m[0].length) }, ...content.slice(1)] }
}

/** 非标题、非列表的自动编号也是原文可见文字，放在段落内容最前面。 */
function prependNumbering(content: Inline[], numbering?: string): Inline[] {
  return numbering ? [{ t: 'text', text: numbering }, ...content] : content
}

/**
 * 按标签把原始块装成 Doc。
 * 校验：每个原始块恰好有一个标签、标签都在取值表里、没有多余的标签、id 不重复；有问题就抛 AssembleError，列出全部问题。
 * 表名、单位、资料来源、表注、图名这些附属块紧挨着它们的表或图时归它（表名、图名之间、和表图之间隔着的空段落、分页段落
 * 不成块，不算隔开）。旁边没有表或图的不报错（SPEC 3.14 第 4 条）：表题、图题保留角色单独成段，单位、资料来源、注按正文段落装，
 * 都在 Doc.warnings 里提醒。一张表前面有两行表名（中英文表名）时，紧挨着表的那行归表，前面的单独成段。
 * 装配完从原稿的封面块里认出栏目值（ingest/cover.ts），填进 meta 里调用方没给的封面栏目（COVER_META_KEYS），来源记在 metaFrom。
 */
export function assemble(raw: readonly RawBlock[], labels: Readonly<Record<string, string>>, meta: Doc['meta'] = {}): Doc {
  const problems: string[] = []
  const warnings: string[] = []
  const ids = new Set<string>()
  for (const b of raw) {
    if (ids.has(b.id)) problems.push(`原始块 id 重复：${b.id}`)
    ids.add(b.id)
    const r = labels[b.id]
    if (r === undefined) problems.push(`块 ${b.id} 没有标签`)
    else if (!isRole(r)) problems.push(`块 ${b.id} 的标签“${r}”不在取值表里`)
  }
  for (const id of Object.keys(labels)) if (!ids.has(id)) problems.push(`标签指向不存在的块：${id}`)
  if (problems.length) throw new AssembleError(problems)

  const role = (b: RawBlock) => labels[b.id] as Role
  const parts: Part[] = []
  let cur: Part | undefined
  const open = (kind: PartKind, id: string) => {
    cur = { kind, id, blocks: [], footnotes: [] }
    parts.push(cur)
    return cur
  }
  const used = new Set<number>()
  const head = (x: RawBlock) => {
    const s = inlineText(x.content).trim()
    return s.length > 24 ? `${s.slice(0, 24)}…` : s
  }
  /** 旁边没有表或图的附属块：表题、图题单独成段（保留角色），其余按正文段落；都提醒。 */
  const orphan = (part: Part, j: number, why: string) => {
    const x = raw[j]!
    const r = role(x)
    used.add(j)
    const content = prependNumbering(x.content, x.clues.numbering)
    if (r === 'table-caption' || r === 'figure-caption') {
      part.blocks.push({ kind: 'paragraph', id: x.id, role: r, content })
      warnings.push(`块 ${x.id}（${ROLES[r]}“${head(x)}”）旁边没有读到${r === 'table-caption' ? '表' : '图'}（${why}），单独成段，按${ROLES[r]}的格式排`)
    } else {
      part.blocks.push({ kind: 'paragraph', id: x.id, role: 'body', content })
      warnings.push(`块 ${x.id}（${ROLES[r]}“${head(x)}”）旁边没有读到${r.startsWith('table') ? '表' : '图'}（${why}），按正文段落装`)
    }
  }
  const neighbour = (k: number | undefined, side: '前面' | '后面') => {
    if (k === undefined || k < 0 || k >= raw.length) return side === '后面' ? '后面没有别的块了' : '前面没有别的块了'
    const r = role(raw[k]!)
    const hint = r === 'table' ? '；图可能放在表格里' : ''
    return `${side}紧挨着的是${ROLES[r]}${hint}`
  }

  for (let i = 0; i < raw.length; i++) {
    if (used.has(i)) continue
    const b = raw[i]!
    const r = role(b)

    // 部分的边界
    const start = PART_START[r]
    const isCoverEndingBody = (() => {
      if (r !== 'body' || cur?.kind !== 'cover' || !cur.blocks.length) return false
      if (b.clues.style === 'blockquote') return true
      const rawText = inlineText(b.content).trim()
      if (!rawText) return false
      if (/^(?:学校编码|学校代码|单位代码|学号|分类号|密级|UDC|作者|姓名|指导教师|导师|专业|学科|学位|培养单位|学院|院系|研究方向|论文题目|题目|日期|提交日期|答辩日期)/i.test(rawText)) {
        return false
      }
      const sentenceEnds = rawText.match(/[。！？]/g)?.length ?? 0
      return sentenceEnds >= 2 && normText(rawText).length >= 30
    })()
    if (start && !(r === 'heading1' && cur?.kind === 'appendix')) open(start, b.id)
    else if (r === 'cover' && cur?.kind !== 'cover') open('cover', b.id)
    else if (isCoverEndingBody) open('front', b.id)
    // 目录条目不进封面、声明：前面没有认出目录标题时，从第一条开一个目录部分（标题由排版器按档案写）
    else if (r === 'toc-entry' && (!cur || cur.kind === 'cover' || cur.kind === 'front' || cur.kind === 'declaration')) open('toc', b.id)
    else if (!cur) open('front', b.id)
    const part = cur!

    used.add(i)
    const level = TITLE_LEVEL[r]
    if (level) {
      const s = splitHeadingLabel(b.content, b.clues.numbering)
      part.blocks.push({ kind: 'heading', id: b.id, level, ...(s.label ? { label: s.label } : {}), content: s.content })
      // 若英文摘要前紧邻着期刊稿末尾的“Title”+英文题目段（落在前一部分末尾），将其移入英文摘要并提取 meta.titleEn，避免残留到参考文献末尾
      if (r === 'abstract-en-title' && parts.length >= 2) {
        const prev = parts[parts.length - 2]!
        const tail: Block[] = []
        while (tail.length < 2 && prev.blocks.length > 0) {
          const last = prev.blocks.at(-1)!
          if (last.kind !== 'paragraph' || last.role !== 'body') break
          const txt = inlineText(last.content).trim()
          const isTitleLabel = /^(?:english\s*)?title\s*[:：]?$|^英文(?:论文)?(?:题目|标题)\s*[:：]?$/i.test(txt)
          const isEnTitleLine = tail.length === 0 && /[A-Za-z]{4}/.test(txt) && !/[\u4e00-\u9fff]/.test(txt) && txt.length <= 240
          if (isTitleLabel) {
            tail.unshift(prev.blocks.pop()!)
            break
          }
          if (isEnTitleLine) {
            // 仅当前面紧跟着“Title”标签才吸走这一行，防止误吸英文参考文献末尾行
            const beforeLast = prev.blocks.at(-2)
            const beforeTxt = beforeLast?.kind === 'paragraph' && beforeLast.role === 'body' ? inlineText(beforeLast.content).trim() : ''
            if (/^(?:english\s*)?title\s*[:：]?$|^英文(?:论文)?(?:题目|标题)\s*[:：]?$/i.test(beforeTxt)) {
              tail.unshift(prev.blocks.pop()!)
              continue
            }
          }
          break
        }
        for (const tb of tail) {
          part.blocks.push(tb)
          if (tb.kind === 'paragraph') {
            const txt = inlineText(tb.content).trim()
            if (!/^(?:english\s*)?title\s*[:：]?$|^英文(?:论文)?(?:题目|标题)\s*[:：]?$/i.test(txt) && !meta.titleEn) {
              meta = { ...meta, titleEn: txt }
            }
          }
        }
      }
      continue
    }
    switch (r) {
      case 'body':
      case 'cover':
      case 'signature':
      case 'toc-entry':
        part.blocks.push({ kind: 'paragraph', id: b.id, role: r, content: prependNumbering(b.content, b.clues.numbering) })
        break
      case 'list-item': {
        const item = { id: b.id, ...(b.clues.numbering ? { label: b.clues.numbering } : {}), content: b.content }
        const last = part.blocks.at(-1)
        // 连续的列表项并成一个列表（中间没有隔着别的块）
        if (last?.kind === 'list' && i > 0 && role(raw[i - 1]!) === 'list-item') last.items.push(item)
        else part.blocks.push({ kind: 'list', id: b.id, items: [item] })
        break
      }
      case 'keywords':
      case 'keywords-en':
        part.blocks.push({ kind: 'keywords', id: b.id, lang: r === 'keywords' ? 'zh' : 'en', content: prependNumbering(b.content, b.clues.numbering) })
        break
      case 'ref-entry': {
        const s = splitRefLabel(b.content, b.clues.numbering)
        part.blocks.push({ kind: 'ref', id: b.id, ...(s.label ? { label: s.label } : {}), content: s.content })
        break
      }
      case 'equation':
        part.blocks.push({ kind: 'equation', id: b.id, math: b.math ?? {}, content: prependNumbering(b.content, b.clues.numbering) })
        break
      case 'footnote':
        part.footnotes.push({ id: b.id, content: prependNumbering(b.content, b.clues.numbering) })
        break
      case 'table': {
        if (!b.table) {
          problems.push(`块 ${b.id} 标成表格，但读入时不是表格（没有单元格）`)
          break
        }
        const t: Table = { kind: 'table', id: b.id, rows: b.table.rows, headerRows: b.table.headerRows ?? 0, ...(b.table.widths ? { widths: b.table.widths } : {}), notes: [] }
        // 向前吸收紧挨着的表名、单位（它们在前面已经被跳过，见下面附属块的处理）。紧挨着表的那个表名、单位归表，
        // 更前面的（中英文两行表名的第一行）单独成段，排在表的前面
        const before = pendingBefore(raw, i, used, labels, TABLE_BEFORE)
        const capAt = before.findLast((j) => role(raw[j]!) === 'table-caption')
        const unitAt = before.findLast((j) => role(raw[j]!) === 'table-unit')
        for (const j of before) {
          const x = raw[j]!
          if (j === capAt) t.caption = { id: x.id, content: prependNumbering(x.content, x.clues.numbering) }
          else if (j === unitAt) t.unit = { id: x.id, content: prependNumbering(x.content, x.clues.numbering) }
          else {
            orphan(part, j, '这张表已经有紧挨着的表名了')
            continue
          }
          used.add(j)
        }
        for (let j = i + 1; j < raw.length && TABLE_AFTER.has(role(raw[j]!)); j++) {
          const x = raw[j]!
          const xr = role(x)
          if (xr === 'table-caption') {
            // 已有表名，或者它后面紧跟着另一张表（中间最多隔一行单位）：那是下一张表的表名（和贴标签的规则一致）
            if (t.caption || nextIs(raw, j, labels, 'table')) break
            t.caption = { id: x.id, content: prependNumbering(x.content, x.clues.numbering) }
          } else t.notes.push({ id: x.id, role: xr === 'table-source' ? 'source' : 'note', content: prependNumbering(x.content, x.clues.numbering) })
          used.add(j)
        }
        part.blocks.push(t)
        break
      }
      case 'figure': {
        if (!b.image) {
          problems.push(`块 ${b.id} 标成图，但读入时不是图片`)
          break
        }
        const f: Figure = { kind: 'figure', id: b.id, image: b.image, notes: [] }
        const before = pendingBefore(raw, i, used, labels, new Set(['figure-caption']))
        for (const j of before) {
          if (j !== before.at(-1)) {
            orphan(part, j, '这张图已经有紧挨着的图名了')
            continue
          }
          used.add(j)
          f.caption = { id: raw[j]!.id, content: prependNumbering(raw[j]!.content, raw[j]!.clues.numbering) }
        }
        for (let j = i + 1; j < raw.length && FIGURE_NEAR.has(role(raw[j]!)); j++) {
          const x = raw[j]!
          const xr = role(x)
          if (xr === 'figure-caption') {
            // 图题默认在图下方：本图尚无图题时直接绑定，避免连续多图（图1+图名1+图2+图名2）向后错位一位
            if (f.caption) break
            f.caption = { id: x.id, content: prependNumbering(x.content, x.clues.numbering) }
          } else f.notes.push({ id: x.id, role: xr === 'figure-source' ? 'source' : 'note', content: prependNumbering(x.content, x.clues.numbering) })
          used.add(j)
        }
        part.blocks.push(f)
        break
      }
      case 'table-caption':
      case 'table-unit':
      case 'figure-caption': {
        // 先不装，等后面紧挨着的表或图来认领（中间只能隔着同一种附属块）；没有就单独成段
        used.delete(i)
        const next = nextUnclaimed(raw, i, labels)
        const want: Role = r === 'figure-caption' ? 'figure' : 'table'
        const kinds = r === 'figure-caption' ? FIGURE_BEFORE : TABLE_BEFORE
        let ok = next !== undefined && role(raw[next]!) === want
        for (let j = i + 1; ok && j < next!; j++) if (!kinds.has(role(raw[j]!))) ok = false
        if (!ok) orphan(part, i, neighbour(next, '后面'))
        break
      }
      case 'table-source':
      case 'table-note':
      case 'figure-source':
      case 'figure-note':
        used.delete(i)
        orphan(part, i, neighbour(i - 1, '前面'))
        break
      default:
        problems.push(`块 ${b.id} 的角色 ${r} 没有装配规则`)
    }
  }
  for (let i = 0; i < raw.length; i++) if (!used.has(i)) problems.push(`块 ${raw[i]!.id} 没有被装进 Doc`)
  if (problems.length) throw new AssembleError(problems)

  // 封面栏目：调用方没给的，从原稿的封面块里认
  const outMeta: Doc['meta'] = { ...meta }
  const metaFrom: Record<string, string> = {}
  for (const h of recognizeCover(coverBlocks(parts, raw))) {
    if (!Object.hasOwn(COVER_META_KEYS, h.key) || outMeta[h.key] !== undefined) continue
    outMeta[h.key] = h.value
    metaFrom[h.key] = h.from
  }
  return { version: 1, meta: outMeta, ...(Object.keys(metaFrom).length ? { metaFrom } : {}), ...(warnings.length ? { warnings } : {}), parts }
}

/** 认封面栏目用的原始块：封面部分的块，和第一个别的部分之前的块（原稿开头的封面表格常装进 front）。 */
function coverBlocks(parts: readonly Part[], raw: readonly RawBlock[]): RawBlock[] {
  const byId = new Map(raw.map((b) => [b.id, b]))
  const out: RawBlock[] = []
  let lead = true
  for (const p of parts) {
    if (p.kind !== 'cover' && p.kind !== 'front') lead = false
    if (p.kind !== 'cover' && !(p.kind === 'front' && lead)) continue
    for (const b of p.blocks) {
      const ids = b.kind === 'list' ? b.items.map((it) => it.id) : [b.id]
      for (const id of ids) {
        const x = byId.get(id)
        if (x) out.push(x)
      }
    }
  }
  return out
}

/** i 之前紧挨着、还没装的附属块（连续，属于 kinds）。按原文顺序返回下标。 */
function pendingBefore(raw: readonly RawBlock[], i: number, used: Set<number>, labels: Readonly<Record<string, string>>, kinds: ReadonlySet<Role>): number[] {
  const out: number[] = []
  for (let j = i - 1; j >= 0 && !used.has(j) && kinds.has(labels[raw[j]!.id] as Role); j--) out.unshift(j)
  return out
}

/** j 后面紧挨着的是 want（表的话中间可以隔一行单位）。 */
function nextIs(raw: readonly RawBlock[], j: number, labels: Readonly<Record<string, string>>, want: 'table' | 'figure'): boolean {
  const r = (k: number) => (k < raw.length ? (labels[raw[k]!.id] as Role) : undefined)
  return r(j + 1) === want || (want === 'table' && r(j + 1) === 'table-unit' && r(j + 2) === 'table')
}

/** i 之后第一个不是表名、单位、图名的块。 */
function nextUnclaimed(raw: readonly RawBlock[], i: number, labels: Readonly<Record<string, string>>): number | undefined {
  for (let j = i + 1; j < raw.length; j++) {
    const r = labels[raw[j]!.id] as Role
    if (r !== 'table-caption' && r !== 'table-unit' && r !== 'figure-caption') return j
  }
  return undefined
}

/** 所有块（含组合块）按顺序排开，渲染、对照表都用这个顺序。 */
export function* walkBlocks(doc: Doc): Generator<{ part: Part; block: Block }> {
  for (const part of doc.parts) for (const block of part.blocks) yield { part, block }
}
