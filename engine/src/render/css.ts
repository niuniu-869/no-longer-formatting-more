// CSS 生成。按 SPEC 3.2：页面放大 10 倍，CSS 的 1px 当 0.1pt 排，出 PDF 后整页缩回（pdf.ts）。
//
// 纵向位置的推法（全部是通用规则，没有为哪一套格式手调的常数）：
//   每个部位的行框高 L（= 档案行距），基线在行框里离顶 b（与字体有关，靠校准页量出来）。
//   相邻两块 A、B 的基线距离 d = (L_A - b_A) + B 的 margin-top + b_B，所以 margin-top = d - (L_A - b_A) - b_B。
//   页面上边距 = 首行基线 - b_正文；另起页的部位用 padding-top 定位：padding = 位置 - 上边距 - b。
//   每页行数 N：版心高 = N × L_正文 + 半行余量，放得下 N 行、放不下 N + 1 行。
// 初值用一个粗估的 b（行框一半加三成字号），之后由 calibrate.ts 排校准页、量偏差、修正。
// 所有 px 取整：基线在 PDF 里对齐到整 px（0.1pt），取整后同一种排法在页面任何位置量出来都一样。

import { pathToFileURL } from 'node:url'
import { boldFaceFileForPdf, FONT_ALIASES, fontFileForPdf, type FontTable } from '../fonts.ts'
import { CSS_PX_PER_PT } from '../units.ts'
import { blockCss } from './blocks/index.ts'
import { mathFont } from './blocks/equation.ts'
import { aliasFaces, fallbackFonts } from './glyphs.ts'
import { CONT_START_CLASS, FILLER_CLASS, partClass } from './flow.ts'
import type { LayoutSpec, TextStyle } from './layout.ts'

/** CSS px / pt。 */
export const U = CSS_PX_PER_PT

/** 由档案推出、经校准修正的 CSS 参数，单位 px（0.1pt），都是整数。 */
export interface CssParams {
  /** 页面上边距、下边距。 */
  top: number
  bottom: number
  /** 页面左右边距。可以是小数：浏览器会把页面宽度取整到整 px，版心宽度靠校准补回来。 */
  left: number
  right: number
  /** 各部位的 line-height。 */
  lineHeight: Record<string, number>
  /** 另起页部位的 padding-top。 */
  padTop: Record<string, number>
  /** 键 "A>B"：B 紧跟在 A 后面时 B 的 margin-top。 */
  margin: Record<string, number>
  /** 表体分隔线的下沿离它所在行框下沿多远（档案写了线的位置时才有，见 blocks/table.ts）。 */
  divider?: number
  /** 正文之后接签名时的额外段前距（签名格式项的基线距离换算而来）。 */
  signatureMargin?: number
}

/** 粗估基线在行框里离顶多远（px）。只是校准的起点。 */
export function estimateBaseline(lineHeight: number, fontSize: number): number {
  return lineHeight / 2 + 0.3 * fontSize
}

/** 由档案直接推出的初始参数。 */
export function initialParams(spec: LayoutSpec): CssParams {
  const body = spec.styles.get('正文')!
  // 行高取到半 px：行距 24.45 这类值排出来逐行 24.4、24.5 交替，平均正好（整 px 的行距不受影响）
  const lh = (s: TextStyle) => Math.round(s.pitch * U * 2) / 2
  const base = (s: TextStyle) => estimateBaseline(lh(s), s.size * U)
  const top = Math.round(spec.firstBaseline * U - base(body))
  const p: CssParams = { top, bottom: 0, left: spec.left * U, right: spec.right * U, lineHeight: {}, padTop: {}, margin: {} }
  for (const [part, s] of spec.styles) {
    p.lineHeight[part] = lh(s)
    if (s.start && s.position !== undefined) p.padTop[part] = Math.round(s.position * U - top - base(s))
  }
  for (const g of spec.gaps) {
    const a = spec.styles.get(g.from)!
    const b = spec.styles.get(g.to)!
    p.margin[`${g.from}>${g.to}`] = Math.round(g.value * U - (lh(a) - base(a)) - base(b))
  }
  const cell = spec.styles.get('表内文字')
  const dtop = spec.table?.divider?.top
  if (cell && dtop !== undefined) p.divider = Math.round(lh(cell) - base(cell) - dtop * U)
  p.bottom = bottomMargin(spec, p)
  if (spec.signature && spec.signatureGap !== undefined) {
    const body = spec.styles.get('正文')!
    const bodyBase = base(body)
    const signBase = base(spec.signature)
    p.signatureMargin = Math.round((spec.signatureGap * U - (lh(body) - bodyBase) - signBase) * 1000) / 1000
  }
  return p
}

/**
 * 版心高 = N × 正文行高 + 半行余量；下边距由此推出（可以是小数）。
 * 档案写了版心下边界（spec.bottomLimit）时不留半行余量：版心底 = 基线落在下边界上的那一行正文的行框底（再留 0.4px，
 * 比基线能错开的最小一步 0.5px 小），基线再低一点的正文行放不下，挪到下一页。
 */
export function bottomMargin(spec: LayoutSpec, p: Pick<CssParams, 'top' | 'lineHeight'>): number {
  const L = p.lineHeight['正文']!
  const raw =
    spec.bottomLimit !== undefined
      ? spec.paper.height * U - p.top - (Math.round((spec.bottomLimit - spec.firstBaseline) * U) + L + 0.4)
      : spec.paper.height * U - p.top - (spec.linesPerPage * L + Math.floor(L / 2))
  return spec.paper.height >= 700 ? Math.max(24 * U, raw) : raw
}

/** 西文字体只管 ASCII、拉丁、希腊字母；其余（中文、全角标点、“”、—— 等）落到中文字体。和 Word 的默认分派一致。 */
const LATIN_RANGE = 'U+0020-007E, U+00A0-00B6, U+00B8-024F, U+0370-03FF'

class FontFaces {
  private faces = new Map<string, string>()
  private css: string[] = []
  /** 已经加了别名的真实字体名（排版器用到的字体）；没用到的字体的别名在 toString 里补（aliasFaces）。 */
  private aliased = new Set<string>()
  private readonly table: FontTable
  constructor(table: FontTable) {
    this.table = table
  }
  /** 字体名 → CSS 字体族名；latin 为真时只覆盖西文字符。 */
  family(name: string, latin: boolean): string {
    const key = `${name}|${latin ? 'l' : 'a'}`
    const got = this.faces.get(key)
    if (got) return got
    const files = this.table[name]
    if (!files) throw new Error(`字体表里没有“${name}”。已有：${Object.keys(this.table).join('、') || '（空）'}`)
    const fam = `nf${this.faces.size}`
    const range = latin ? `;unicode-range:${LATIN_RANGE}` : ''
    const face = (family: string, file: string, weight: number, style: string) =>
      `@font-face{font-family:${family};src:url("${pathToFileURL(file).href}");font-weight:${weight};font-style:${style}${range}}`
    const regFile = fontFileForPdf(files.regular)
    const boldFile = boldFaceFileForPdf(files)
    const italicFile = files.italic ? fontFileForPdf(files.italic) : undefined
    const boldItalicFile = files.boldItalic ? fontFileForPdf(files.boldItalic) : undefined
    this.css.push(face(fam, regFile, 400, 'normal'))
    if (boldFile) this.css.push(face(fam, boldFile, 700, 'normal'))
    if (italicFile) this.css.push(face(fam, italicFile, 400, 'italic'))
    if (boldItalicFile) this.css.push(face(fam, boldItalicFile, 700, 'italic'))
    // 自定义 CSS 使用学校规范里常见的真实字体名时，也指向同一份本地字体。
    for (const aliasName of [name, ...(FONT_ALIASES[name] ?? [])]) {
      this.aliased.add(aliasName)
      const alias = JSON.stringify(aliasName)
      this.css.push(face(alias, regFile, 400, 'normal'))
      if (boldFile) this.css.push(face(alias, boldFile, 700, 'normal'))
      if (italicFile) this.css.push(face(alias, italicFile, 400, 'italic'))
      if (boldItalicFile) this.css.push(face(alias, boldItalicFile, 700, 'italic'))
    }
    this.faces.set(key, fam)
    return fam
  }
  /** 西文字体（只管西文字符）、中文字体，再接缺字时的后备字体（glyphs.ts：西文字体不限范围、宋体）。 */
  stack(cjk: string, latin: string | undefined, fallbackLatin = latin): string {
    const fb = fallbackFonts(cjk, fallbackLatin, this.table).map((f) => this.family(f, false))
    return [latin ? this.family(latin, true) : undefined, this.family(cjk, false), ...fb].filter(Boolean).join(',')
  }
  toString() {
    return [...this.css, aliasFaces(this.table, FONT_ALIASES, LATIN_RANGE, this.aliased)].filter(Boolean).join('\n')
  }
}

const px = (v: number) => `${Math.round(v * 1000) / 1000}px`

export function buildCss(spec: LayoutSpec, p: CssParams, fonts: FontTable): string {
  const ff = new FontFaces(fonts)
  const rules: string[] = []
  const W = spec.paper.width * U
  const H = spec.paper.height * U
  // 公式编号伸出版心右边时（公式/右边距），浏览器会把页面内容区以外的部分裁掉：内容区往右放宽这么多，正文用 body 的右内边距收回
  const out = Math.max(0, Math.round((spec.equation?.numberOut ?? 0) * U))
  rules.push(`@page{size:${px(W)} ${px(H)};margin:${px(p.top)} ${px(p.right - out)} ${px(p.bottom)} ${px(p.left)}}`)
  // 和 Word 的默认一致：不用连字、不做字距调整、不压缩标点、中西文之间不自动加空；粗体缺字库时合成。孤行不控制。
  rules.push(
    'html,body{margin:0;padding:0}',
    // overflow-wrap：一串没有断行机会的字（如占位的“××××”、很长的网址）在行尾硬断，同 Word；不然整行冲出版心，
    // Chrome 打印时会把整页按比例缩小（字号全错）。只在一行放不下一个“词”时才起作用，平常的断行不变
    'body{font-variant-ligatures:none;font-kerning:none;text-spacing-trim:space-all;text-autospace:no-autospace;' +
      'font-synthesis:weight style;orphans:1;widows:1;overflow-wrap:break-word;-webkit-print-color-adjust:exact;print-color-adjust:exact}',
    '.nlfm{margin:0;padding:0;border:0}',
    // 校准页上每个样本另起一页；浏览器在强制分页后保留 margin-top，负的间距会把它顶回上一页，所以清零
    '.nlfm-cal-break{break-before:page;margin-top:0!important}',
    'b{font-weight:700;line-height:0} i{font-style:italic;line-height:0}',
    // 作者原文里的上下标：三分之二字号；line-height 0 不撑开行框
    '.x-sup,.x-sub{font-size:0.667em;line-height:0}',
    '.x-sup{vertical-align:super}.x-sub{vertical-align:sub}',
    `.cite{font-size:${px(spec.cite.size * U)};line-height:0;${spec.cite.position !== 'inline' ? 'vertical-align:super' : ''}}`,
    '.sep{display:inline-block}',
    // 一长串占位符号的段落逐字加距（见 flow.ts 的 FILLER_CLASS）
    `.${FILLER_CLASS}{text-justify:inter-character}`,
  )
  if (out) rules.push(`body{padding-right:${out}px}`)
  const bodyLatin = spec.styles.get('正文')?.latin
  for (const [part, s] of spec.styles) {
    const families = ff.stack(s.cjk, s.latin, s.latin ?? bodyLatin)
    const decl = [
      `font-family:${families}`,
      `font-size:${px(s.size * U)}`,
      `line-height:${px(p.lineHeight[part]!)}`,
      `font-weight:${s.bold ? 700 : 400}`,
      `font-style:${s.italic ? 'italic' : 'normal'}`,
      `text-align:${s.align}`,
      // 悬挂缩进：整段左缩进 hang，首行再往回 hang
      `text-indent:${px((s.indent - (s.hang ?? 0)) * U)}`,
    ]
    if (s.hang) decl.push(`padding-left:${px(s.hang * U)}`)
    if (part !== '正文') decl.push('break-after:avoid', 'break-inside:avoid')
    if (s.start) decl.push('break-before:page', `padding-top:${px(p.padTop[part] ?? 0)}`)
    rules.push(`.${partClass(part)}{${decl.join(';')}}`)
    // 同一部分里这个部位的第二项起不另起页（flow.ts 的 markContinuedStarts）
    if (s.start) rules.push(`.${partClass(part)}.${CONT_START_CLASS}{break-before:auto;padding-top:0}`)
    rules.push(`.${partClass(part)} .sep{width:${px(s.labelGap * U)}}`)
  }
  // 标题、题注和目录的字重由档案决定。原稿里的行内加粗只对正文保留；
  // 否则 `<b>` 会以更高的选择器优先级覆盖档案的“不加黑”。
  for (const part of ['一级标题', '二级标题', '三级标题', '四级标题', '表题', '图题', '目录', '英文目录'] as const)
    if (spec.styles.has(part)) rules.push(`.${partClass(part)} b{font-weight:inherit}`)
  if (spec.signature) {
    const s = spec.signature
    const families = ff.stack(s.cjk, s.latin, s.latin ?? bodyLatin)
    rules.push(
      `.p-body.signature{font-family:${families};font-size:${px(s.size * U)};line-height:${px(s.pitch * U)};font-weight:${s.bold ? 700 : 400};font-style:${s.italic ? 'italic' : 'normal'};text-align:${s.align};text-indent:${px(s.indent * U)}}`,
    )
  }
  for (const g of spec.gaps) {
    const m = p.margin[`${g.from}>${g.to}`]
    if (m !== undefined) rules.push(`.${partClass(g.from)}+.${partClass(g.to)}{margin-top:${px(m)}}`)
  }
  if (p.signatureMargin !== undefined) rules.push(`.p-body+.p-body.signature{margin-top:${px(p.signatureMargin)}}`)
  // 各种块自己的结构样式（表格的线、图、列表……），见 blocks/index.ts
  rules.push(blockCss(spec, (pt) => px(pt * U), p))
  // 独立公式的数学字体：不是学校的格式要求，引擎从字体表里挑（blocks/equation.ts 的 mathFont）；没有就用浏览器默认的数学字体
  const mf = spec.styles.has('公式') ? mathFont(fonts) : undefined
  if (mf) rules.push(`.${partClass('公式')} math{font-family:${ff.family(mf, false)}}`)
  return `${ff}\n${rules.join('\n')}`
}
