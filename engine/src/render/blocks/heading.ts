// 各级标题。编号和题名之间的空白按档案的“分隔符”排成一个空的行内块，不产生文字。

import { type Heading, inlineText } from '../../model.ts'
import type { PartName } from '../../profile.ts'
import { type BlockRenderer, esc, UnsupportedError } from '../flow.ts'

export const HEADING_PART: Record<Heading['level'], PartName> = { 1: '一级标题', 2: '二级标题', 3: '三级标题', 4: '四级标题' }

export const heading: BlockRenderer<Heading> = {
  kind: 'heading',
  parts: (b) => [HEADING_PART[b.level]],
  flow(b, ctx) {
    const part = HEADING_PART[b.level]
    if (!ctx.spec.styles.has(part)) throw new UnsupportedError(`块 ${b.id} 是${part}，但档案里没有${part}的格式`)
    const label = b.label ? `${esc(b.label)}<span class="sep"></span>` : ''
    return [{ id: b.id, part, tag: `h${b.level}`, inner: label + ctx.inline(b.content), ...(b.label ? { prefix: b.label } : {}), texts: [{ id: b.id, text: inlineText(b.content) }] }]
  },
}
