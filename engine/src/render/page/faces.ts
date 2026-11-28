// 页面层自己的 @font-face（页眉页码叠加层、目录、英文标题要用）。和 css.ts 的字体族分开命名（前缀不同），
// 放进同一份 CSS 也不会撞名。西文字体只管 ASCII、拉丁、希腊字母，范围和 css.ts 一致。

import { pathToFileURL } from 'node:url'
import { boldFaceFileForPdf, FONT_ALIASES, fontFileForPdf, type FontTable } from '../../fonts.ts'
import { aliasFaces, fallbackFonts } from '../glyphs.ts'

const LATIN_RANGE = 'U+0020-007E, U+00A0-00B6, U+00B8-024F, U+0370-03FF'

export class Faces {
  private readonly faces = new Map<string, string>()
  private readonly css: string[] = []
  private readonly table: FontTable
  private readonly prefix: string
  constructor(table: FontTable, prefix: string) {
    this.table = table
    this.prefix = prefix
  }

  /** 字体名 → CSS 字体族名；latin 为真时只覆盖西文字符。 */
  family(name: string, latin: boolean): string {
    const key = `${name}|${latin ? 'l' : 'a'}`
    const got = this.faces.get(key)
    if (got) return got
    const files = this.table[name]
    if (!files) throw new Error(`字体表里没有“${name}”。已有：${Object.keys(this.table).join('、') || '（空）'}`)
    const fam = `${this.prefix}${this.faces.size}`
    const range = latin ? `;unicode-range:${LATIN_RANGE}` : ''
    const face = (file: string, weight: number, style: string) =>
      `@font-face{font-family:${fam};src:url("${pathToFileURL(file).href}");font-weight:${weight};font-style:${style}${range}}`
    const regFile = fontFileForPdf(files.regular)
    const boldFile = boldFaceFileForPdf(files)
    const italicFile = files.italic ? fontFileForPdf(files.italic) : undefined
    const boldItalicFile = files.boldItalic ? fontFileForPdf(files.boldItalic) : undefined
    this.css.push(face(regFile, 400, 'normal'))
    if (boldFile) this.css.push(face(boldFile, 700, 'normal'))
    if (italicFile) this.css.push(face(italicFile, 400, 'italic'))
    if (boldItalicFile) this.css.push(face(boldItalicFile, 700, 'italic'))
    this.faces.set(key, fam)
    return fam
  }

  /** 西文字体在前、中文字体在后的 font-family 值；再接缺字时的后备字体（glyphs.ts）。 */
  stack(cjk: string, latin?: string): string {
    const fb = fallbackFonts(cjk, latin, this.table).map((f) => this.family(f, false))
    return [latin ? this.family(latin, true) : undefined, this.family(cjk, false), ...fb].filter(Boolean).join(',')
  }

  /** 再加上字体表里每个字体的真实名字（自定义样式、固定页的版面用真实字体名时指向本地字体，P15 续）。 */
  toString(): string {
    return [...this.css, aliasFaces(this.table, FONT_ALIASES, LATIN_RANGE)].filter(Boolean).join('\n')
  }
}
