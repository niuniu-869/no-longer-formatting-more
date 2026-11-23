// 参考文献条目。字体、字号、行距、条目之间的距离按档案的“参考文献”部位；序号顶格，后面空档案的分隔符，
// 续行按档案的悬挂缩进（layout.ts 解出 hang，css.ts 排成 padding-left + 负的首行缩进）。

import { inlineText, type RefEntry } from '../../model.ts'
import { type BlockRenderer, esc, partClass } from '../flow.ts'
import type { LayoutSpec } from '../layout.ts'

export const ref: BlockRenderer<RefEntry> = {
  kind: 'ref',
  parts: () => ['参考文献'],
  flow: (b, ctx) => [
    {
      id: b.id,
      part: '参考文献',
      tag: 'p',
      inner: (b.label ? `${esc(b.label)}<span class="sep"></span>` : '') + ctx.inline(b.content),
      texts: [{ id: b.id, text: (b.label ?? '') + inlineText(b.content) }],
    },
  ],
}

export function refCss(spec: LayoutSpec): string {
  if (!spec.styles.has('参考文献')) return ''
  // 条目之间可以分页（一条不拆开）；很长的网址、DOI 可以在任意处折行
  return `.${partClass('参考文献')}{break-after:auto;overflow-wrap:anywhere}`
}
