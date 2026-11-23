// 论文的部分怎么分段、怎么叫：哪些部分编罗马数字页码、哪些编阿拉伯数字页码，页眉上的部分名，
// 附录里的小标题降一级。这里只看 Doc，不碰档案和 CSS。

import { type Heading, inlineText, normText, type Part, type PartKind } from '../../model.ts'
import { findItem, type Profile } from '../../profile.ts'
import type { PageGroup } from '../page/style.ts'

/** 部分 → 分页编号的段。封面、声明不编页码、没有页眉（定版页，见 cover-group.ts）；摘要到英文目录是前置部分；其余是正文部分。 */
export const GROUP_OF: Record<PartKind, PageGroup> = {
  cover: 'cover',
  declaration: 'cover',
  front: 'front',
  'abstract-zh': 'front',
  'abstract-en': 'front',
  toc: 'front',
  'toc-en': 'front',
  chapter: 'main',
  references: 'main',
  appendix: 'main',
  acknowledgements: 'main',
  achievements: 'main',
}

export const GROUP_ORDER: readonly PageGroup[] = ['cover', 'front', 'main']

// ---------------------------------------------------------------- 各部分的先后（档案“全文/顺序”）

/** 封面声明这一段里的页：封面、中文题名页、英文题名页（引擎按 Doc.meta 生成）、声明。 */
export type CoverKey = 'cover' | 'title-zh' | 'title-en' | 'declaration'

/**
 * “全文/顺序”里的名字 → 部分。名字去掉空白后整个比；一个名字可以对应几种部分（“摘要”是中英文摘要）。
 * 引言、正文、结论都是“章”：第一个出现的那个名字处放全部的章，主体部分（正文部分）从这里开始。
 * 认不出的名字（勘误页、序言、插图和附表清单、索引……文档模型里没有这些部分）跳过。
 */
const ORDER_NAMES: [RegExp, (PartKind | CoverKey)[]][] = [
  [/^(中文)?封面$/, ['cover']],
  [/^(中文)?(题名页|扉页|内封|内封面)$/, ['title-zh']],
  [/^(英文|外文)(题名页|扉页|封面)$/, ['title-en']],
  [/声明|授权书|授权说明|承诺书/, ['declaration']],
  [/^(摘要|提要)页?$/, ['abstract-zh', 'abstract-en']],
  [/^中英文(摘要|提要)页?$/, ['abstract-zh', 'abstract-en']],
  [/^中文(摘要|提要)页?$/, ['abstract-zh']],
  [/^(英文|外文)(摘要|提要)页?$|^abstract$/i, ['abstract-en']],
  [/^(目录|目次|中文目录)页?$/, ['toc']],
  [/^(英文|外文)(目录|目次)页?$|^contents$/i, ['toc-en']],
  [/^(引言|绪论|正文|结论|主体部分|各章|论文正文)$/, ['chapter']],
  [/^参考文献$/, ['references']],
  [/^附录$/, ['appendix']],
  [/^(致谢|后记)$/, ['acknowledgements']],
  [/^(作者简历|成果清单|在学期间成果|攻读学位期间成果)|^攻读.*(成果|论文|论著)$|^(个人简历|作者简介)$/, ['achievements']],
]

/** 一个部分名（档案里的写法）对应哪几种部分；认不出返回 undefined。 */
export function orderKinds(name: string): (PartKind | CoverKey)[] | undefined {
  // 括号里的说明（“图表清单（可选）”“ABSTRACT（英文摘要）”）不算名字；几部分并在一个名字里的（“中英文摘要和关键词”“序言或引言”）
  // 拆开各认（H1：以前整个比，“中英文摘要和关键词”“中文提要”认不出，摘要被排到了目录后面）
  const raw = normText(name).replace(/^(?:[（(][一二三四五六七八九十\d]{1,2}[)）]|\d{1,2}[.．、]|[①-⑳])/, '')
  const stripped = raw.replace(/[（(][^）)]*[）)]/g, '')
  const one = (x: string) => ORDER_NAMES.find(([re]) => re.test(x))?.[1]
  for (const cand of [stripped, raw]) {
    if (!cand) continue
    const direct = one(cand)
    if (direct) return direct
    const out: (PartKind | CoverKey)[] = []
    for (const piece of cand.split(/以及|和|及|与|或|[/／]/).filter(Boolean)) for (const k of one(piece) ?? []) if (!out.includes(k)) out.push(k)
    if (out.length) return out
  }
  return undefined
}

/** 档案没写顺序时的顺序（同 GROUP_OF）。 */
const DEFAULT_ORDER = '封面,声明,中文摘要,英文摘要,目录,英文目录,正文,参考文献,附录,致谢,成果清单'

export interface PartOrder {
  /** 封面声明这一段的页序。 */
  cover: CoverKey[]
  /** 部分的种类 → 排在第几（小的在前）。 */
  rank: Map<PartKind, number>
  /** 部分的种类 → 分页编号的段。 */
  group: Map<PartKind, PageGroup>
  /** 档案的顺序里认不出的名字（跳过了）。 */
  skipped: string[]
}

/**
 * 解档案的“全文/顺序”（逗号、顿号分隔的部分名）。在第一个“章”之前的部分是前置部分（罗马数字页码），之后的是正文部分
 * （阿拉伯数字页码）；封面、题名页、声明在最前面的封面声明这一段（不编页码、没有页眉）。
 * 顺序里没提到的部分：英文摘要、英文目录跟在中文的后面；“front”（第一个标题之前、又不是封面的内容）排在前置部分最前；
 * 其余照 GROUP_OF 分段，排在那一段的最后。
 */
export function resolveOrder(profile: Profile): PartOrder {
  const v = findItem(profile, '全文', '顺序')?.value
  const names = (typeof v === 'string' && v.trim() ? v : DEFAULT_ORDER)
    .split(/[,，、;；→➔➡]+|-(?=>)|(?<![0-9.．])(?=(?:\d{1,2}[.．、]|[（(][一二三四五六七八九十\d]{1,2}[)）]|[①-⑳]))/)
    .map((x) => normText(x.replace(/^>+/, '')))
    .filter(Boolean)
  const cover: CoverKey[] = []
  const rank = new Map<PartKind, number>()
  const group = new Map<PartKind, PageGroup>()
  const skipped: string[] = []
  let inMain = false
  let explicitCoverAt = -1
  let explicitDeclAt = -1
  names.forEach((name, i) => {
    const kinds = orderKinds(name)
    if (!kinds) {
      skipped.push(name)
      return
    }
    if (kinds.includes('cover') && !kinds.includes('declaration') && explicitCoverAt < 0) explicitCoverAt = i
    if (kinds.includes('declaration') && !kinds.includes('cover') && explicitDeclAt < 0) explicitDeclAt = i
    for (const k of kinds) {
      if (k === 'cover' || k === 'title-zh' || k === 'title-en' || k === 'declaration') {
        if (!cover.includes(k)) cover.push(k)
        if (k === 'cover' || k === 'declaration') group.set(k, 'cover')
        continue
      }
      if (k === 'chapter') inMain = true
      if (rank.has(k)) continue
      rank.set(k, i + kinds.indexOf(k) / 10)
      group.set(k, inMain ? 'main' : 'front')
    }
  })
  if (!group.has('chapter')) {
    // 顺序里没有章：前置、正文部分照 GROUP_OF 分
    for (const [k, g] of Object.entries(GROUP_OF) as [PartKind, PageGroup][]) if (rank.has(k)) group.set(k, g)
  }
  for (const [zh, en] of [['abstract-zh', 'abstract-en'], ['toc', 'toc-en']] as const)
    if (rank.has(zh) && !rank.has(en)) {
      rank.set(en, rank.get(zh)! + 0.05)
      group.set(en, group.get(zh)!)
    }
  if (!rank.has('front')) {
    rank.set('front', -1)
    group.set('front', 'front')
  }
  group.set('cover', 'cover')
  group.set('declaration', 'cover')
  if (!cover.includes('cover')) cover.unshift('cover')
  if (!cover.includes('declaration')) cover.push('declaration')
  if (!(explicitDeclAt >= 0 && explicitCoverAt >= 0 && explicitDeclAt < explicitCoverAt)) {
    const ci = cover.indexOf('cover')
    const di = cover.indexOf('declaration')
    if (ci > di && di >= 0) {
      cover.splice(ci, 1)
      cover.splice(di, 0, 'cover')
    }
  }
  for (const [k, g] of Object.entries(GROUP_OF) as [PartKind, PageGroup][])
    if (!group.has(k)) {
      group.set(k, g)
      rank.set(k, 1000 + Object.keys(GROUP_OF).indexOf(k))
    }
  return { cover, rank, group, skipped }
}

/** 按档案的顺序排文档的各部分（同一种部分保持原稿的先后）：返回前置部分、正文部分。封面、声明不在里面。 */
export function orderParts(parts: readonly Part[], order: PartOrder): { front: Part[]; main: Part[] } {
  const sorted = parts
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => order.group.get(p.kind) !== 'cover')
    .sort((a, b) => order.rank.get(a.p.kind)! - order.rank.get(b.p.kind)! || a.i - b.i)
    .map(({ p }) => p)
  return { front: sorted.filter((p) => order.group.get(p.kind) === 'front'), main: sorted.filter((p) => order.group.get(p.kind) === 'main') }
}

/** 部分的标题：第一个块是一级标题时就是它（装配时“开头”角色都装成一级标题）。 */
export function partTitle(part: Part): Heading | undefined {
  const b = part.blocks[0]
  return b?.kind === 'heading' && b.level === 1 ? b : undefined
}

/** 标题 → 编号和题名（页眉、目录用，纯文字）。 */
export function headingName(h: Heading): { label?: string; text: string } {
  return { ...(h.label ? { label: h.label } : {}), text: inlineText(h.content) }
}

/**
 * 附录：标题之后的小标题整体降级，让其中最高的一级成为二级标题（附录本身是章级，范文的“附录 A”排成节）。
 * 装配时附录下的“一级标题”不另开部分，所以这里要改级别。返回新的部分，块 id 不变。
 */
export function shiftAppendix(part: Part): Part {
  if (part.kind !== 'appendix') return part
  const [first, ...rest] = part.blocks
  const levels = rest.filter((b): b is Heading => b.kind === 'heading').map((b) => b.level)
  if (!first || !levels.length) return part
  const shift = 2 - Math.min(...levels)
  if (shift <= 0) return part
  return {
    ...part,
    blocks: [first, ...rest.map((b) => (b.kind === 'heading' ? { ...b, level: Math.min(4, b.level + shift) as Heading['level'] } : b))],
  }
}

/** 目录里列哪些标题：章列到 depth 级；附录列标题和它下面的小标题；参考文献、致谢、成果清单只列标题。 */
export function tocHeadings(part: Part, depth: number): Heading[] {
  const hs = part.blocks.filter((b): b is Heading => b.kind === 'heading' && b.level <= depth)
  if (part.kind === 'chapter' || part.kind === 'appendix') return hs
  const t = partTitle(part)
  return t ? [t] : []
}

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

/** 一到九十九的中文数字 → 数。认不出返回 undefined。 */
export function cnNumber(s: string): number | undefined {
  if (/^\d+$/.test(s)) return Number(s)
  const m = /^([一二三四五六七八九])?(十)?([一二三四五六七八九])?$/.exec(s)
  if (!m || !s) return undefined
  const [, a, ten, b] = m
  if (!ten) return a && !b ? CN_DIGIT[a] : undefined
  return (a ? CN_DIGIT[a]! : 1) * 10 + (b ? CN_DIGIT[b]! : 0)
}

/** 英文目录里的编号：第一章 → Chapter 1，附录 A → Appendix A，数字编号照抄。机械换算，不是翻译。 */
export function enLabel(label: string | undefined): string | undefined {
  if (!label) return undefined
  const ch = /^第(.+)章$/.exec(label)
  if (ch) {
    const n = cnNumber(ch[1]!)
    return n === undefined ? label : `Chapter ${n}`
  }
  const ap = /^附录\s*([A-Z])$/.exec(label)
  if (ap) return `Appendix ${ap[1]}`
  return label
}
