// 排版流：Doc 的块拆成一串“流项”，每项是一个块级元素（标题、段落；以后是表名、表、资料来源……）。
// 每项带部位名（决定样式和前后间距）和它的文字单元（用来和 PDF 对照）。

import { type Block, type Doc, type Heading, type Inline, inlineText, type Part } from '../model.ts'
import type { PartName } from '../profile.ts'
import type { LayoutSpec } from './layout.ts'

export interface FlowItem {
  /** 块或片段的 id（对照表的键）。 */
  id: string
  /** 部位名，决定样式和与前一项的间距。 */
  part: PartName
  /** HTML 标签名。 */
  tag: string
  /** 标签里面的 HTML。 */
  inner: string
  /** 这一项按阅读顺序的文字单元。 */
  texts: { id: string; text: string }[]
  /** 标题等格式生成的前缀；不属于正文文字，对照时单独消费。 */
  prefix?: string
  /**
   * 表格：texts 按行分组（每行若干格，值是 texts 的下标）。PDF 里一行文字会横跨同一行的几个格子，
   * 对照时按格拆开。前 header 行是表头，跨页时浏览器会在下一页顶部重复，对照时认作重复表头。
   * place 和 rows 一一对应：每格从第几列起、占到第几行（有跨行的格子时，PDF 的一行会同时有上一行跨下来的格子和这一行的格子）。
   */
  grid?: { rows: number[][]; header: number; place?: { col: number; end: number }[][] }
  /** 没有文字的项（图片）：位置从 PDF 里的图片认，按排版顺序一一对应。 */
  box?: true
  /** 这一项里画出来的行内图片（表格单元格里的）有几张：按顺序认图片时跳过它们（不是图，不对应 box 项）。 */
  images?: number
  /**
   * 独立成行的公式（MathML 排的）：公式里的字用数学字体，对照时先从 PDF 的行里拿出来，按位置认回这一项，
   * 和 glyphs（公式里应有的字）比；texts 里的文字单元只按 label（编号）对照。见 blocks/equation.ts。
   */
  math?: { label: string; glyphs: string }
  /** 脚注：不排进正文流，由 footnote.ts 排到标记所在页的页底。 */
  foot?: true
  /** 原稿段首的空白已由档案首行缩进替代。只用于汇总提醒，不改变 Doc 的文字单元。 */
  leadingWhitespaceStripped?: true
  /** 结构相同、但使用部位专用样式的块（正文里的签名和日期）。 */
  cls?: string
}

export interface RenderCtx {
  spec: LayoutSpec
  part: Part
  /** 行内片段 → HTML。 */
  inline(content: readonly Inline[]): string
}

/** 每种块一个渲染器（blocks/ 下每种一个文件）。 */
export interface BlockRenderer<B extends Block = Block> {
  kind: B['kind']
  /** 这个块会用到哪些部位（排版前据此从档案里取样式、校准间距）。 */
  parts(block: B): PartName[]
  flow(block: B, ctx: RenderCtx): FlowItem[]
}

/** 这一版还不会排的东西：直接报错，不出半截的 PDF。 */
export class UnsupportedError extends Error {}

/** 部位名 → CSS 类名后缀。新部位在这里登记。 */
export const PART_CLASS: Partial<Record<PartName, string>> = {
  正文: 'body',
  一级标题: 'h1',
  二级标题: 'h2',
  三级标题: 'h3',
  四级标题: 'h4',
  表题: 'tcap',
  表内文字: 'tcell',
  表注: 'tnote',
  图: 'fig',
  图题: 'fcap',
  图注: 'fnote',
  公式: 'eq',
  参考文献: 'ref',
  目录: 'toc',
  英文目录: 'tocen',
  关键词: 'kw',
  中文摘要: 'abs',
  英文摘要: 'absen',
  // 表的单位行（“单位：万元”，表名下、表的右上方），见 blocks/table.ts
  表格: 'tunit',
  脚注: 'fn',
}

export function partClass(part: PartName): string {
  const c = PART_CLASS[part]
  if (!c) throw new UnsupportedError(`部位“${part}”还没有登记 CSS 类名（render/flow.ts 的 PART_CLASS）`)
  return `p-${c}`
}

export function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
}

/**
 * 整篇 Doc → 流项。脚注：正文里只排标记（<sup class="fnm" data-fn="脚注 id">，序号由 footnote.ts 按页填），
 * 每个部分的脚注按标记的先后接在这个部分的最后（foot 项，不进正文流，footnote.ts 排到页底）。
 */
export function buildFlow(doc: Doc, spec: LayoutSpec, renderers: Partial<Record<Block['kind'], BlockRenderer>>, inline: (c: readonly Inline[], spec: LayoutSpec) => string): FlowItem[] {
  const items: FlowItem[] = []
  for (const part of doc.parts) {
    const ctx: RenderCtx = { spec, part, inline: (c) => withMarks(c, (x) => inline(x, spec)) }
    const start = items.length
    for (const block of part.blocks) {
      const r = renderers[block.kind]
      if (!r) throw new UnsupportedError(`块 ${block.id}：${block.kind} 还没有实现`)
      items.push(...r.flow(block, ctx).map(fillerJustify))
    }
    markContinuedStarts(items.slice(start), spec)
    if (!part.footnotes.length) continue
    const seen = items.slice(start).flatMap((it) => [...it.inner.matchAll(/<sup class="fnm" data-fn="([^"]*)"/g)].map((m) => m[1]!))
    const order = (id: string) => (seen.indexOf(esc(id)) < 0 ? Infinity : seen.indexOf(esc(id)))
    for (const fn of [...part.footnotes].sort((a, b) => order(a.id) - order(b.id)))
      items.push({ id: fn.id, part: '脚注', tag: 'p', inner: ctx.inline(fn.content), texts: [{ id: fn.id, text: inlineText(fn.content) }], foot: true })
  }
  return items
}

/** 另起页的部位在同一部分里跟在标题或首段后面出现（摘要各段、第二条参考文献）：不另起页。注意不要和表格的 nlfm-cont 撞名。 */
export const CONT_START_CLASS = 'nlfm-cont-part'
export const HEADING_PART: Record<Heading['level'], PartName> = { 1: '一级标题', 2: '二级标题', 3: '三级标题', 4: '四级标题' }
export const HEADING_PARTS: ReadonlySet<PartName> = new Set<PartName>(['一级标题', '二级标题', '三级标题', '四级标题'])

/**
 * 原稿（如 Markdown 的 `#### *标题*`）把整条标题标为斜体做层级强调时，若档案未明确要求该级标题斜体，
 * 在渲染 HTML 与导出 DOCX 时剥除整条标题的斜体标记；若标题中仅局部外文词或变量为斜体（存在非空白正体片段），则保留局部斜体不动。
 * 不改动 Doc 原文字符。
 */
export function stripWholeHeadingItalic(content: readonly Inline[], keepItalic = false): Inline[] {
  if (keepItalic) return [...content]
  const nonBlankTexts = content.filter((x): x is Extract<Inline, { t: 'text' }> => x.t === 'text' && /\S/.test(x.text))
  if (!nonBlankTexts.length || !nonBlankTexts.every((x) => x.i === true)) return [...content]
  return content.map((x) => {
    if (x.t !== 'text' || !x.i) return x
    const { i: _, ...rest } = x
    return rest
  })
}
/** 这一项的部位是另起页的，而且是这一部分里真正另起页的那一项（标题照旧每个都另起页）。 */
export function startsPage(it: Pick<FlowItem, 'part' | 'cls'>, spec: LayoutSpec): boolean {
  return !!spec.styles.get(it.part)?.start && !it.cls?.split(' ').includes(CONT_START_CLASS)
}

/**
 * 档案的“起始规则 = 另起页”写在摘要正文、参考文献条目这类不是标题的部位上时，说的是这一部分另起页，不是每一段另起页
 * （H1：规范写“中文摘要另起页”，以前每一段摘要都另起一页，四段占了四页；或部分开头已有一级标题另起页时，紧跟的第一段摘要也另起一页把标题甩成孤页）。
 * 同一部分里非标题部位只有整部分的第一个非脚注流项保留另起页；其余非标题项（含标题后的首段）一律加 CONT_START_CLASS 接排。
 */
export function markContinuedStarts(items: FlowItem[], spec: LayoutSpec) {
  const firstBody = items.findIndex((it) => !it.foot)
  items.forEach((it, idx) => {
    if (it.foot || HEADING_PARTS.has(it.part) || !spec.styles.get(it.part)?.start) return
    if (idx === firstBody) return
    if (!it.cls?.split(' ').includes(CONT_START_CLASS)) it.cls = [it.cls, CONT_START_CLASS].filter(Boolean).join(' ')
  })
}

/**
 * 一长串重复的占位符号（模板里的“××××……”）：Word 把它们当中文字，行尾可以断开、两端对齐时字间也加距；
 * 浏览器把它们当成一个不能断的词（overflow-wrap 让它在行尾硬断），两端对齐也只在汉字、空格处加距，这几行顶不到版心右边。
 * 这种段落改成逐字加距（text-justify: inter-character），排出来和 Word 一样两端齐。平常的段落不受影响。
 */
export const FILLER_CLASS = 'nlfm-filler'
const FILLER_RUN = /([×÷●○■□▲△◆◇★☆※])\1{7,}/
function fillerJustify(it: FlowItem): FlowItem {
  if (it.tag !== 'p' || !it.texts.some((t) => FILLER_RUN.test(t.text))) return it
  return { ...it, cls: [it.cls, FILLER_CLASS].filter(Boolean).join(' ') }
}

/** 行内片段里的脚注标记换成占位的 <sup>（序号空着），其余交给 inline。 */
function withMarks(content: readonly Inline[], inline: (c: readonly Inline[]) => string): string {
  if (!content.some((x) => x.t === 'fnref')) return inline(content)
  let out = ''
  let run: Inline[] = []
  for (const x of content) {
    if (x.t !== 'fnref') {
      run.push(x)
      continue
    }
    if (run.length) out += inline(run)
    run = []
    out += `<sup class="fnm" data-fn="${esc(x.note)}"></sup>`
  }
  if (run.length) out += inline(run)
  return out
}
