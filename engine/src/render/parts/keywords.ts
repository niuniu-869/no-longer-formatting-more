// 关键词行（中文“关键词：……”、英文“Key Words: ……”）：原文整段照排，样式同摘要正文（档案里关键词和摘要都是小四号宋体，
// 和正文相同；不同时 typeset 会给警告）。“关键词：”几个字加不加粗跟原文走（读入时记下的加粗）。

import { inlineText, type Keywords } from '../../model.ts'
import type { BlockRenderer } from '../flow.ts'

export const keywords: BlockRenderer<Keywords> = {
  kind: 'keywords',
  parts: () => ['正文'],
  flow: (b, ctx) => [{ id: b.id, part: '正文', tag: 'p', inner: ctx.inline(b.content), texts: [{ id: b.id, text: inlineText(b.content) }] }],
}
