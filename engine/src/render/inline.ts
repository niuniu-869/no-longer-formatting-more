// 行内片段 → HTML。文字原样输出（只做 HTML 转义），样式由 css.ts 的类决定。

import type { Inline } from '../model.ts'
import { CSS_PX_PER_PT as U } from '../units.ts'
import { browserImage, imageUrl, inlineImageSize } from './blocks/figure.ts'
import { esc, UnsupportedError } from './flow.ts'
import type { LayoutSpec } from './layout.ts'

export function inlineHtml(content: readonly Inline[], spec: LayoutSpec): string {
  let out = ''
  for (const x of content) {
    switch (x.t) {
      case 'text': {
        let h = esc(x.text)
        if (x.sup) h = `<sup class="x-sup">${h}</sup>`
        if (x.sub) h = `<sub class="x-sub">${h}</sub>`
        if (x.i) h = `<i>${h}</i>`
        if (x.b) h = `<b>${h}</b>`
        out += h
        break
      }
      case 'cite':
        // 照原稿（asis）：原稿平排的（sup 为 false）照正文排、不缩小；没记的按上标排
        if (spec.cite.position === 'asis') out += x.sup === false ? `<span class="cite-flat">${esc(x.text)}</span>` : `<sup class="cite">${esc(x.text)}</sup>`
        else out += spec.cite.position === 'super' ? `<sup class="cite">${esc(x.text)}</sup>` : `<span class="cite">${esc(x.text)}</span>`
        break
      case 'br':
        out += '<br>'
        break
      case 'fnref':
        throw new UnsupportedError(`脚注标记（${x.note}）还没有实现`)
      case 'image':
        out += cellImageHtml(x)
        break
    }
  }
  return out
}

/**
 * 表格单元格里的图片：按原稿的显示尺寸，比格子宽就等比缩小（max-width、aspect-ratio）。浏览器画不出来的（WMF、EMF）
 * 和不知道尺寸的，留一块同样大小的空白（不画任何东西，也就不进 PDF 的图片），由调用方列成要人看的事（cellImageNotes）。
 */
export function cellImageHtml(x: { src: string; width?: number; height?: number }): string {
  const size = inlineImageSize(x)
  const w = size ? Math.max(1, Math.floor(size.width * U)) : undefined
  const h = size ? Math.max(1, Math.round(size.height * U)) : undefined
  const box = w && h ? `width:${w}px;max-width:100%;aspect-ratio:${w}/${h};height:auto` : ''
  if (!browserImage(x.src) || !w || !h) return `<span class="cell-img cell-img-blank" style="display:inline-block;vertical-align:bottom;${box || 'width:0;height:0'}"></span>`
  return `<img class="cell-img" src="${esc(imageUrl(x.src))}" style="display:inline-block;vertical-align:bottom;${box}" alt="">`
}
