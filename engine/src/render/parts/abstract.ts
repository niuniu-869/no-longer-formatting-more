// 摘要：中英文摘要的正文和关键词有自己的行距和间距（范文的摘要行距比正文大），标题的位置也和章标题差一点。
// 档案给“中文摘要”“英文摘要”“关键词”写了字体、字号、行距时，摘要里的正文段落改用对应部位的样式排，关键词行用“关键词”的样式；
// 没写时照旧按正文排（typeset 给警告）。标题仍是一级标题（字体字号同章标题），档案写了 slot 为 title 的“位置”时，
// 只把它的上边距多加“这个位置 − 章标题位置”，章标题校准好的基线跟着平移，不另起校准。

import type { Part, PartKind } from '../../model.ts'
import { type FormatItem, findItem, itemPt, type PartName, type Profile } from '../../profile.ts'

export const ABSTRACT_PART: Partial<Record<PartKind, PartName>> = { 'abstract-zh': '中文摘要', 'abstract-en': '英文摘要' }

/** 由正文段落改样式而来的部位（校准页上用正文的样本，改成这些部位排）。 */
export const RESTYLED_PARTS: ReadonlySet<PartName> = new Set(['中文摘要', '英文摘要', '关键词'])

/** 档案给这个部位写了排版要的三项（字体、字号、行距）。 */
export const hasOwnStyle = (profile: Profile, part: PartName) =>
  !!findItem(profile, part, '字体') && !!findItem(profile, part, '字号') && !!findItem(profile, part, '行距')

/** 摘要部分里哪些块改用哪个部位排：块 id → 部位。档案没写摘要的样式时返回 undefined。 */
export function restyleOf(part: Part, profile: Profile): Record<string, PartName> | undefined {
  const abs = ABSTRACT_PART[part.kind]
  if (!abs || !hasOwnStyle(profile, abs)) return undefined
  const kw = hasOwnStyle(profile, '关键词')
  const out: Record<string, PartName> = {}
  for (const b of part.blocks) {
    if (b.kind === 'paragraph' && b.role === 'body') out[b.id] = abs
    else if (b.kind === 'keywords') out[b.id] = kw ? '关键词' : abs
  }
  return out
}

/** 摘要标题的位置（档案 中文摘要/位置、英文摘要/位置，slot 为 title）。 */
export function titlePosition(profile: Profile, kind: PartKind): number | undefined {
  const abs = ABSTRACT_PART[kind]
  const it = abs ? findItem(profile, abs, '位置', { slot: 'title' }) : undefined
  return it ? itemPt(it) : undefined
}

/**
 * 标题用的西文字体：slot 为 title 的那条；没有就是不带 slot 的那条（有的档案不带 slot 的“英文摘要/西文字体”“英文目录/西文字体”
 * 写的是标题用的 Arial）。返回 [格式项, 它是不是不带 slot 的那条]。
 */
export function titleFontItem(profile: Profile, part: PartName): { item?: FormatItem; plain: boolean } {
  const slotted = findItem(profile, part, '西文字体', { slot: 'title' })
  if (slotted) return { item: slotted, plain: false }
  const plain = findItem(profile, part, '西文字体')
  return plain ? { item: plain, plain: true } : { plain: false }
}
