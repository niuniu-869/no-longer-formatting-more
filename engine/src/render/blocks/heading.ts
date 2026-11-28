// 各级标题。编号和题名之间的空白按档案的“分隔符”排成一个空的行内块，不产生文字。

import { type Heading, inlineText } from '../../model.ts'
import { type BlockRenderer, esc, HEADING_PART, stripWholeHeadingItalic, UnsupportedError } from '../flow.ts'

export { HEADING_PART, stripWholeHeadingItalic }

export const heading: BlockRenderer<Heading> = {
  kind: 'heading',
  parts: (b) => [HEADING_PART[b.level]],
  flow(b, ctx) {
    const part = HEADING_PART[b.level]
    const style = ctx.spec.styles.get(part)
    if (!style) throw new UnsupportedError(`块 ${b.id} 是${part}，但档案里没有${part}的格式`)
    const label = b.label ? `${esc(b.label)}<span class="sep"></span>` : ''
    const content = stripWholeHeadingItalic(b.content, style.italic)
    return [{ id: b.id, part, tag: `h${b.level}`, inner: label + ctx.inline(content), ...(b.label ? { prefix: b.label } : {}), texts: [{ id: b.id, text: inlineText(b.content) }] }]
  },
}
