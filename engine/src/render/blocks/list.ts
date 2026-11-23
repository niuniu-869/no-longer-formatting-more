// 列表（有序、无序）。每一项按正文排（字体、字号、行距、前后间距都同正文），整项左缩进一个正文首行缩进，
// 编号（“1.”“（1）”“•”，来自原文的自动编号）悬在缩进里、右对齐，和文字之间空正文的分隔符（档案没写就是一个字）。
// 没有编号的项不补编号：引擎不添字。

import { inlineText, type ListBlock } from '../../model.ts'
import { type BlockRenderer, esc, partClass } from '../flow.ts'
import type { LayoutSpec } from '../layout.ts'

export const list: BlockRenderer<ListBlock> = {
  kind: 'list',
  parts: () => ['正文'],
  flow: (b, ctx) =>
    b.items.map((it) => ({
      id: it.id,
      part: '正文' as const,
      tag: 'li',
      inner: (it.label ? `<span class="li-lab">${esc(it.label)}</span>` : '') + ctx.inline(it.content),
      texts: [{ id: it.id, text: (it.label ?? '') + inlineText(it.content) }],
    })),
}

export function listCss(spec: LayoutSpec, pt: (v: number) => string): string {
  const body = spec.styles.get('正文')!
  const li = `li.${partClass('正文')}`
  return [
    `${li}{display:block;position:relative;list-style:none;padding-left:${pt(body.indent)};text-indent:0}`,
    // 编号用绝对定位放进缩进：留在行内的话，两端对齐会在编号和文字之间也撑开空隙，首行文字就不齐了
    `${li} .li-lab{position:absolute;left:0;width:${pt(body.indent)};box-sizing:border-box;padding-right:${pt(body.labelGap)};text-align:right;white-space:nowrap}`,
  ].join('\n')
}
