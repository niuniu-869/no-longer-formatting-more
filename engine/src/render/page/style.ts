// 页面上的固定元素（页眉、页眉线、页码）的格式：从档案的“页眉”“页码”格式项解出来。
// 档案里没有页眉（页码）的格式项就不排页眉（页码）；写了一部分但缺排版要用的项，报 ProfileUnusableError。
//
// 页眉的内容可以分左、中、右三个位置写（“页眉/内容”带 slot left、center、right），每个位置放所在部分的标题（part）、
// 论文题目（title）、不写（none）或固定文字（text:……），奇偶页可以不同（odd:……,even:……）。不带 slot 的“页眉/内容”是旧写法，
// 排在“页眉/对齐”的位置上。哪些段、哪些部分有页眉、页码由“页眉/起始规则”“页码/起始规则”定（没写就是前置部分和正文部分都有）。
// 页码的对齐：“页码/对齐”不带 slot 的那条；双面印刷（“全文/单双面”是双面）时奇数页、偶数页可以另写（slot odd、even）。

import type { PartKind } from '../../model.ts'
import { ALIGNS, type Align, findItem, type FormatItem, itemPt, itemQueryKey, itemSizePt, noteItemUse, type PartName, type Profile } from '../../profile.ts'
import { ProfileUnusableError } from '../layout.ts'
import { orderKinds, resolveOrder } from '../parts/plan.ts'

/** 页眉内容取什么：part 这一页所在部分的标题，title 论文题目，none 不写字。 */
export type HeaderSource = 'part' | 'title' | 'none'
/** 页眉一个位置上的内容：HeaderSource，或固定文字。 */
export type HeaderContent = HeaderSource | { text: string }
export const HEADER_POS = ['left', 'center', 'right'] as const
export type HeaderPos = (typeof HEADER_POS)[number]

/** 哪些段、哪些部分有页眉（页码）。 */
export interface Presence {
  groups: PageGroup[]
  kinds: PartKind[]
  /** 点名不排的部分（“目录不编页码”）：groups、kinds 里有也不排。 */
  except?: PartKind[]
  /** 档案写的是一句话（不是逗号分隔的部分名）时，代码读成了什么（给人核对）；没读懂的写 understood: false。 */
  read?: { text: string; understood: boolean; say: string }
}
export const presentOn = (p: Presence, group: PageGroup, kind: PartKind | undefined) =>
  (p.groups.includes(group) || (kind !== undefined && p.kinds.includes(kind))) && !(kind !== undefined && p.except?.includes(kind))
export type NumberFormat = 'upper-roman' | 'lower-roman' | 'arabic'
/** 分页编号的段：封面声明（不编页码）、前置部分（摘要到英文目录）、正文部分（正文到成果清单）。 */
export type PageGroup = 'cover' | 'front' | 'main'

export interface TextLook {
  cjk: string
  latin?: string
  size: number
  align: Align
  /** 基线距纸张上沿，pt。 */
  baseline: number
}

export interface HeaderStyle extends TextLook {
  /** 不带 slot 的“页眉/内容”（排在 align 的位置上）：part、title、none 或固定文字。 */
  odd: HeaderContent
  even: HeaderContent
  /** 各位置的内容（奇数页、偶数页）。不带 slot 的那条也在这里（align 的位置）。 */
  pieces: Partial<Record<HeaderPos, { odd: HeaderContent; even: HeaderContent }>>
  /** 页眉线：上沿距纸张上沿、粗细、比版心左右各宽出多少，pt。 */
  rule?: { top: number; thickness: number; overhang: number; even?: number }
  /** 哪些段、部分有页眉。 */
  on: Presence
}

export interface PageNumberStyle extends TextLook {
  formats: { front: NumberFormat; main: NumberFormat }
  /** 双面印刷时奇数页、偶数页的对齐（按本段逻辑页序号）；单面或没写时都用 align。 */
  alignOdd?: Align
  alignEven?: Align
  /** 前置部分明确单独约定了对齐（如前置罗马页码居中、正文奇偶两侧排列）时优先使用。 */
  frontAlign?: Align
  /** 哪些段、部分有页码。 */
  on: Presence
}

/** 前置部分（摘要、目录）和正文不同的位置：档案里 id 加后缀 .front 的格式项（SPEC 3.12）；没有时沿用正文的值。 */
export interface FrontFurniture {
  header?: { baseline: number; rule?: HeaderStyle['rule'] }
  pagenum?: { baseline: number }
}

export interface Furniture {
  header?: HeaderStyle
  pagenum?: PageNumberStyle
  /** 前置部分用的位置（字体字号、对齐、内容同正文）。只写了和正文不同的那几项。 */
  front?: FrontFurniture
  /** 续页上的表题（画在叠加层上，见 typeset.ts）的样式；baseline 不用。 */
  caption?: TextLook & { bold: boolean }
}

/** 某一段（前置部分 / 正文部分）的页眉基线、页眉线、页码基线。 */
export function furnitureOf(f: Furniture, group: PageGroup): { header?: number; rule?: HeaderStyle['rule']; number?: number } {
  const fr = group === 'front' ? f.front : undefined
  return {
    ...(f.header ? { header: fr?.header?.baseline ?? f.header.baseline } : {}),
    ...(f.header && (fr?.header?.rule ?? f.header.rule) ? { rule: fr?.header?.rule ?? f.header.rule } : {}),
    ...(f.pagenum ? { number: fr?.pagenum?.baseline ?? f.pagenum.baseline } : {}),
  }
}

const FRONT = '.front'
/** 同一部位同一属性：正文用的那条（id 不带 .front）和前置部分用的那条（id 是正文那条加 .front）。 */
function pick(profile: Profile, part: PartName, prop: Parameters<typeof findItem>[2]): { main?: FormatItem; front?: FormatItem } {
  const all = profile.items.filter((it) => it.part === part && it.prop === prop && !it.level && !it.pair && !it.slot)
  const main = all.find((it) => !it.id.endsWith(FRONT))
  const front = (main && all.find((it) => it.id === `${main.id}${FRONT}`)) ?? all.find((it) => it.id.endsWith(FRONT))
  // 记账（P14，profile.ts 的 trackItemUse）：这里不经过 findItem
  noteItemUse(main, itemQueryKey(part, prop))
  noteItemUse(front)
  return { ...(main ? { main } : {}), ...(front ? { front } : {}) }
}

/** 页眉线的位置和宽出量只在量法的目标值里有；若误采到高于页眉基线或贯通纸边的装饰框线，钳回基线下方与版心附近。 */
export function sanitizeHeaderRule(rule: HeaderStyle['rule'], baseline?: number): HeaderStyle['rule'] {
  if (!rule) return undefined
  const badTop = baseline !== undefined && rule.top <= baseline + 1
  const badOverhang = rule.overhang > 15 || rule.overhang < 0
  if (!badTop && !badOverhang) return rule
  return {
    ...rule,
    top: badTop ? Math.round((baseline + 4) * 100) / 100 : rule.top,
    overhang: Math.min(Math.max(0, rule.overhang), 12),
  }
}

function ruleOf(it: FormatItem | undefined, warnings: string[], baseline?: number): HeaderStyle['rule'] {
  if (!it) return undefined
  const c = it.check
  if (c?.metric === 'rule') return sanitizeHeaderRule(c.target, baseline)
  if (typeof it.value === 'number' && it.unit === '磅') warnings.push(`页眉线只写了粗细（${it.value} 磅），没写位置；不画页眉线（${it.id}）`)
  return undefined
}

const has = (p: Profile, part: PartName) => p.items.some((it) => it.part === part)

export function resolveFurniture(profile: Profile): { furniture: Furniture; warnings: string[] } {
  const warnings: string[] = []
  const missing: string[] = []
  const look = (part: PartName, fallbackCjk?: string): TextLook | undefined => {
    const font = findItem(profile, part, '字体')
    const latin = findItem(profile, part, '西文字体')
    const size = findItem(profile, part, '字号')
    const pos = pick(profile, part, '位置').main
    const align = findItem(profile, part, '对齐')
    const cjk = typeof font?.value === 'string' ? font.value : (fallbackCjk ?? (typeof latin?.value === 'string' ? latin.value : undefined))
    const sizePt = size ? itemSizePt(size) : undefined
    const baseline = pos ? itemPt(pos) : undefined
    if (!cjk) missing.push(`${part}/字体（或西文字体）`)
    if (sizePt === undefined) missing.push(`${part}/字号`)
    if (baseline === undefined) missing.push(`${part}/位置（基线距纸张上沿）`)
    if (!cjk || sizePt === undefined || baseline === undefined) return undefined
    return {
      cjk,
      ...(typeof latin?.value === 'string' ? { latin: latin.value } : {}),
      size: sizePt,
      align: align && (ALIGNS as readonly unknown[]).includes(align.value) ? (align.value as Align) : 'center',
      baseline,
    }
  }

  const furniture: Furniture = {}
  if (has(profile, '页眉')) {
    const l = look('页眉')
    if (l) {
      const pieces: HeaderStyle['pieces'] = {}
      const content = findItem(profile, '页眉', '内容')
      // 不带 slot 的那条和带 slot 的一样认 text:固定文字（P14：以前只认 part/title/none，“text:××大学硕士学位论文”被当成部分标题排）
      const parsed = parseHeaderContent(content?.value)
      if (content && !parsed) warnings.push(`页眉内容写法认不出：“${String(content.value)}”（要写成 part、title、none、text:固定文字，或 odd:……,even:……），按部分标题排`)
      const odd: HeaderContent = parsed?.odd ?? 'part'
      const even: HeaderContent = parsed?.even ?? 'part'
      const slotted = HEADER_POS.map((pos) => [pos, findItem(profile, '页眉', '内容', { slot: pos })] as const).filter(([, it]) => it)
      // 不带 slot 的一条排在“页眉/对齐”的位置上；只写了带 slot 的时候它不排
      if (content || !slotted.length) pieces[l.align === 'left' ? 'left' : l.align === 'right' ? 'right' : 'center'] = { odd, even }
      for (const [pos, it] of slotted) {
        const v = parseHeaderContent(it!.value)
        if (!v) warnings.push(`页眉${pos}的内容“${it!.value}”引擎认不出（要写成 part、title、none、text:固定文字，或 odd:……,even:……），这个位置不排`)
        else pieces[pos] = v
      }
      const rules = pick(profile, '页眉', '线型')
      const rule = ruleOf(rules.main, warnings, l.baseline)
      furniture.header = { ...l, odd, even, pieces, ...(rule ? { rule } : {}), on: applyPartExclusions(profile, '页眉', presence(profile, '页眉', warnings)) }
    }
  }
  if (has(profile, '页码')) {
    const l = look('页码', furniture.header?.cjk)
    if (l) {
      const fmt = findItem(profile, '页码', '页码格式')
      const parsed = parsePairs(fmt?.value, ['front', 'main'], ['upper-roman', 'lower-roman', 'arabic'])
      if (fmt && !parsed) warnings.push(`页码格式“${fmt.value}”引擎认不出（要写成 front:upper-roman,main:arabic 这样），前置部分按大写罗马数字、正文按阿拉伯数字排`)
      const duplex = findItem(profile, '全文', '单双面')?.value === '双面'
      const oddIt = findItem(profile, '页码', '对齐', { slot: 'odd' })
      const evenIt = findItem(profile, '页码', '对齐', { slot: 'even' })
      const useOddEven = duplex || Boolean(oddIt?.source.kind === 'spec' && !/双面/.test(oddIt.say)) || Boolean(evenIt?.source.kind === 'spec' && !/双面/.test(evenIt.say))
      const al = (it: FormatItem | undefined) => (it && (ALIGNS as readonly unknown[]).includes(it.value) ? (it.value as Align) : undefined)
      const alignOdd = useOddEven ? al(oddIt) : undefined
      const alignEven = useOddEven ? al(evenIt) : undefined
      const alignPicks = pick(profile, '页码', '对齐')
      const mainAlignIt = alignPicks.main
      const frontAlignExplicit = al(alignPicks.front)
      const mainSayQuote = `${mainAlignIt?.say ?? ''} ${mainAlignIt?.source.kind === 'spec' ? mainAlignIt.source.ref.quote : ''}`
      const oddEvenSayQuote = `${oddIt?.say ?? ''} ${evenIt?.say ?? ''} ${oddIt?.source.kind === 'spec' ? oddIt.source.ref.quote : ''} ${evenIt?.source.kind === 'spec' ? evenIt.source.ref.quote : ''}`
      const frontCentered =
        l.align === 'center' &&
        (alignOdd !== undefined || alignEven !== undefined) &&
        (/前置|罗马|摘要|目次|目录/.test(mainSayQuote) || (!/单面/.test(mainAlignIt?.say ?? '') && !/前置|罗马|全文|所有页|各页/.test(oddEvenSayQuote)))
      const frontAlign = frontAlignExplicit ?? (frontCentered ? 'center' : undefined)
      furniture.pagenum = {
        ...l,
        formats: { front: (parsed?.front as NumberFormat | undefined) ?? 'upper-roman', main: (parsed?.main as NumberFormat | undefined) ?? 'arabic' },
        ...(alignOdd ? { alignOdd } : {}),
        ...(alignEven ? { alignEven } : {}),
        ...(frontAlign ? { frontAlign } : {}),
        on: applyPartExclusions(profile, '页码', presence(profile, '页码', warnings)),
      }
    }
  }
  // 前置部分的位置（.front）
  const front: FrontFurniture = {}
  if (furniture.header) {
    const pos = pick(profile, '页眉', '位置').front
    const baseline = pos ? itemPt(pos) : undefined
    const rule = ruleOf(pick(profile, '页眉', '线型').front, warnings, baseline ?? furniture.header.baseline)
    if (baseline !== undefined || rule) front.header = { baseline: baseline ?? furniture.header.baseline, ...(rule ?? furniture.header.rule ? { rule: rule ?? furniture.header.rule } : {}) }
  }
  if (furniture.pagenum) {
    const pos = pick(profile, '页码', '位置').front
    const baseline = pos ? itemPt(pos) : undefined
    if (baseline !== undefined) front.pagenum = { baseline }
  }
  if (front.header || front.pagenum) furniture.front = front
  if (missing.length) throw new ProfileUnusableError(profile.id, missing)
  return { furniture, warnings }
}

/** 本段第 seq 页（逻辑页序号，从 1 起）上页码的对齐。 */
export function numberAlign(p: PageNumberStyle, seq: number, group: PageGroup = 'main'): Align {
  if (group === 'front' && p.frontAlign) return p.frontAlign
  return (seq % 2 === 1 ? p.alignOdd : p.alignEven) ?? p.align
}

/**
 * 页眉一个位置的内容：part、title、none、text:固定文字，或 odd:……,even:……（固定文字里不要写“,even:”）。
 * PDF 排版（resolveFurniture）和 Word 导出（export/styles.ts 的 planWord）共用这一个解析。
 */
export function parseHeaderContent(value: unknown): { odd: HeaderContent; even: HeaderContent } | undefined {
  if (typeof value !== 'string') return undefined
  const one = (v: string): HeaderContent | undefined => {
    const t = v.trim()
    if (t === 'part' || t === 'title' || t === 'none') return t
    if (t.startsWith('text:') && t.length > 5) return { text: t.slice(5) }
    return undefined
  }
  if (value.trim().startsWith('odd:')) {
    const v = value.trim()
    const k = v.indexOf(',even:')
    if (k < 0) return undefined
    const odd = one(v.slice(4, k))
    const even = one(v.slice(k + 6))
    return odd && even ? { odd, even } : undefined
  }
  const both = one(value)
  return both ? { odd: both, even: both } : undefined
}

/**
 * 哪些段、部分有页眉（页码）：“页眉/起始规则”“页码/起始规则”的值，逗号分隔。每页（前置部分和正文部分）、前置部分、正文部分，
 * 或“全文/顺序”里的部分名（摘要、目次、致谢……）。没写时前置部分和正文部分都有（封面、题名页、声明这一段总是没有）。
 */
export function presence(profile: Profile, part: '页眉' | '页码', warnings: string[] = []): Presence {
  const primary = findItem(profile, part, '起始规则')
  const rawItems = profile.items.filter((x) => x.part === part && x.prop === '起始规则' && typeof x.value === 'string' && x.value.trim())
  const hasNonDefault = rawItems.some((x) => x.source.kind !== 'default')
  const startItems = hasNonDefault ? rawItems.filter((x) => x.source.kind !== 'default') : rawItems
  for (const x of startItems) if (x !== primary) noteItemUse(x)
  const all: Presence = { groups: ['front', 'main'], kinds: [] }
  if (!startItems.length) return all
  const combinedValue = startItems.map((x) => String(x.value).trim()).join('；')
  const out: Presence = { groups: [], kinds: [] }
  const bad: string[] = []
  if (startItems.length === 1) {
    for (const raw of combinedValue.split(/[,，、]/)) {
      const name = raw.trim()
      if (!name) continue
      if (name === '每页') out.groups.push('front', 'main')
      else if (name === '前置部分') out.groups.push('front')
      else if (name === '正文部分' || name === '正文和后置部分' || name === '主体部分' || name === '正文') out.groups.push('main')
      else {
        const kinds = orderKinds(name)?.filter((k): k is PartKind => k !== 'title-zh' && k !== 'title-en')
        if (kinds?.length) out.kinds.push(...kinds)
        else bad.push(name)
      }
    }
    if (!bad.length) return out.groups.length || out.kinds.length ? out : all
  }
  // 不是逗号分隔的部分名，或是拆成多条 slot 的起始规则（如 start-front / start-excluded / start-main）：
  // 按句读哪几部分不排、从哪部分起排到哪部分。
  const read = readPresenceText(profile, combinedValue)
  if (!read.understood) {
    warnings.push(`${part}的起始规则里认不出：${(bad.length ? bad : [combinedValue]).join('、')}（要写每页、前置部分、正文部分或部分名），按前置部分和正文部分都有排`)
    return { ...all, read: { text: combinedValue, understood: false, say: '没读懂，按前置部分和正文部分都有排' } }
  }
  return { groups: read.groups, kinds: read.kinds, ...(read.except.length ? { except: read.except } : {}), read: { text: combinedValue, understood: true, say: read.say } }
}

/** 一句话里点到的部分名（按出现先后；长的写法在前）。 */
const PRESENCE_NAMES: [RegExp, PartKind[], string][] = [
  [/前置部分|前置各页|前部分/y, ['abstract-zh', 'abstract-en', 'toc', 'toc-en'], '前置部分'],
  [/正文和后置部分|正文部分/y, ['chapter', 'references', 'appendix', 'acknowledgements', 'achievements'], '正文部分'],
  [/后置部分|结尾部分/y, ['references', 'appendix', 'acknowledgements', 'achievements'], '后置部分'],
  [/中英文(摘要|提要)/y, ['abstract-zh', 'abstract-en'], '中英文摘要'],
  [/中文(摘要|提要)/y, ['abstract-zh'], '中文摘要'],
  [/(英文|外文)(摘要|提要)|abstract/iy, ['abstract-en'], '英文摘要'],
  [/摘要|提要/y, ['abstract-zh', 'abstract-en'], '摘要'],
  [/英文目录/y, ['toc-en'], '英文目录'],
  [/目录|目次/y, ['toc', 'toc-en'], '目录'],
  [/封面/y, ['cover'], '封面'],
  [/(独创性|原创性|版权|著作权|使用授权|授权)?(声明|授权书|承诺书)/y, ['declaration'], '声明'],
  [/正文|绪论|引言|第一章|主体部分/y, ['chapter'], '正文'],
  [/参考文献/y, ['references'], '参考文献'],
  [/附录/y, ['appendix'], '附录'],
  [/致谢|后记/y, ['acknowledgements'], '致谢'],
  [/(攻读[^，。；]{0,8})?(研究)?成果|作者简[介历]|个人简历/y, ['achievements'], '成果清单'],
]

function scanNames(s: string): { at: number; end: number; kinds: PartKind[]; name: string }[] {
  const out: { at: number; end: number; kinds: PartKind[]; name: string }[] = []
  for (let i = 0; i < s.length; ) {
    let hit: (typeof out)[number] | undefined
    for (const [re, kinds, name] of PRESENCE_NAMES) {
      re.lastIndex = i
      const m = re.exec(s)
      if (m && m[0].length) {
        hit = { at: i, end: i + m[0].length, kinds, name }
        break
      }
    }
    if (hit) {
      out.push(hit)
      i = hit.end
    } else i++
  }
  return out
}

const NEGATIVE = /不编|不排|不设|不加|不印|不要|无需|不需|不用|没有|无页码|无页眉|无页脚|无页眉页脚|不标|不计|不打印/
const EVERY = /每页|各页|所有页|全部页|全文各页|每一页|其余部分|其余各页|其他各页|其他部分/

const PART_KIND_BY_PART_NAME: Partial<Record<PartName, PartKind[]>> = {
  封面: ['cover'],
  声明页: ['declaration'],
  中文摘要: ['abstract-zh'],
  英文摘要: ['abstract-en'],
  目录: ['toc'],
  英文目录: ['toc-en'],
  正文: ['chapter'],
  参考文献: ['references'],
  附录: ['appendix'],
  致谢: ['acknowledgements'],
  成果清单: ['achievements'],
}

/**
 * 档案没有写“页眉/起始规则”“页码/起始规则”（或只写了宽泛范围），但把排除条款写进了“页码/其他”“目录/其他”等项
 * （H1 C-02：“目录部分不编页码”落在 目录/其他，页码/其他 写“除封面、扉页、独创性声明、目录外，其余部分均编页码”）：
 * 把这些明确条款并进 Presence，并记入 itemUse。
 */
function applyPartExclusions(profile: Profile, part: '页眉' | '页码', base: Presence): Presence {
  let out: Presence = {
    groups: [...base.groups],
    kinds: [...base.kinds],
    ...(base.except ? { except: [...base.except] } : {}),
    ...(base.read ? { read: base.read } : {}),
  }
  const hasExplicitStart = !!findItem(profile, part, '起始规则')
  const explicitScopePhrase = /从|自|起|开始|不设|无页眉|不加|除.*外|不编|无页码|所有页|全文|各页|每页|正文/
  const incidentalCoverNote = /密级|封面首行|右上角|左上角/
  if (!hasExplicitStart) {
    const scopeIt = profile.items.find(
      (it) =>
        (it.part === part || (part === '页码' && it.part === '页脚')) &&
        it.prop === '其他' &&
        typeof it.value === 'string' &&
        !incidentalCoverNote.test(`${it.say} ${it.value}`) &&
        explicitScopePhrase.test(`${it.say} ${it.value}`) &&
        (scanNames(`${it.say} ${it.value}`).length > 0 || NEGATIVE.test(`${it.say} ${it.value}`)),
    )
    if (scopeIt && typeof scopeIt.value === 'string') {
      const text = scanNames(scopeIt.value).length ? scopeIt.value : `${scopeIt.say}；${scopeIt.value}`
      const read = readPresenceText(profile, text)
      if (read.understood) {
        noteItemUse(scopeIt)
        out = { groups: read.groups, kinds: read.kinds, ...(read.except.length ? { except: read.except } : {}), read: { text, understood: true, say: read.say } }
      }
    }
  }
  const except = new Set<PartKind>(out.except ?? [])
  const targetWord = part === '页码' ? /页码/ : /页眉/
  const explicitNeg = part === '页码'
    ? /不编页码|无页码|无页脚|无页眉页脚|不标页码|不计页码|不设页码|不排页码|不印页码|不要页码|没有页码/
    : /不加页眉|无页眉|无页眉页脚|不设页眉|不排页眉|不印页眉|不要页眉|没有页眉/
  for (const it of profile.items) {
    if (it.prop !== '其他' && it.prop !== '起始规则') continue
    if (it.part === part && it.prop === '起始规则') continue
    const combined = `${it.say ?? ''} ${typeof it.value === 'string' ? it.value : ''}`.replace(/\s+/g, '')
    if (!targetWord.test(combined)) continue
    const ownKinds = PART_KIND_BY_PART_NAME[it.part]
    if (ownKinds && explicitNeg.test(combined)) {
      noteItemUse(it)
      for (const k of ownKinds) {
        except.add(k)
        // 中文“目录不编页码”默认连英文目录一起管（除非英文目录单独写了编页码）
        if (k === 'toc' && !profile.items.some((x) => x.part === '英文目录' && /页码/.test(`${x.say} ${String(x.value)}`) && !NEGATIVE.test(`${x.say} ${String(x.value)}`))) except.add('toc-en')
      }
      continue
    }
    if (it.part === part || (part === '页码' && it.part === '页脚')) {
      const read = readPresenceText(profile, typeof it.value === 'string' && scanNames(it.value).length ? it.value : `${it.say}；${String(it.value)}`)
      if (read.understood && read.except.length) {
        noteItemUse(it)
        for (const k of read.except) except.add(k)
      }
    }
  }
  if (except.size) {
    out.except = [...except]
    out.kinds = out.kinds.filter((k) => !except.has(k))
  }
  // 规范在“页码/页码格式”里明确写了 main:...（如 front:upper-roman,main:arabic），但起始规则子句只提到前置范围、
  // 又未排除正文时，正文和后置部分必须编页码（避免只排前置罗马页码、整篇正文漏编阿拉伯页码）
  if (part === '页码') {
    const fmtIt = findItem(profile, '页码', '页码格式')
    if (fmtIt && fmtIt.source.kind !== 'default' && typeof fmtIt.value === 'string' && /(?:^|,)\s*main\s*:/.test(fmtIt.value)) {
      const grp = resolveOrder(profile).group
      const hasMain = out.groups.includes('main') || out.kinds.some((k) => grp.get(k) === 'main')
      if (!hasMain && !except.has('chapter')) out.groups = [...out.groups, 'main']
    }
  }
  // 硬不变量：只要档案定义了页眉（非 default 的内容/字体/字号），且未明确排除正文（chapter），主体部分（main）必须有页眉，
  // 防止封面/密级等零星附注把整篇正文页眉清空。
  if (part === '页眉') {
    const hasHeaderRule = profile.items.some(
      (it) => it.part === '页眉' && (it.prop === '内容' || it.prop === '字体' || it.prop === '字号') && it.source.kind !== 'default',
    )
    if (hasHeaderRule || base.groups.includes('main')) {
      const grp = resolveOrder(profile).group
      const hasMain = out.groups.includes('main') || out.kinds.some((k) => grp.get(k) === 'main')
      if (!hasMain && !except.has('chapter')) out.groups = [...out.groups, 'main']
    }
  }
  return out
}

/**
 * 规范的一句话 → 哪些部分有页眉（页码）。按“；。”分句、再按“，”分小句：小句里有“不编、不排、不设……”或“除……外”的，点到的部分不排；
 * “从（自）X 开始（起）……到（至、直至）Y（之前）”排 X 到 Y 的部分（按档案“全文/顺序”的先后，Y 带“之前”不含 Y，没写 Y 到全文最后）；
 * 别的小句点到的部分排。只有不排的、没点到排哪些时，前置部分和正文部分都排。一个部分名都没认出来的，understood 为 false。
 */
export function readPresenceText(profile: Profile, text: string): { groups: PageGroup[]; kinds: PartKind[]; except: PartKind[]; understood: boolean; say: string } {
  const order = resolveOrder(profile)
  const ranked = [...order.rank.entries()].filter(([k]) => order.group.get(k) !== 'cover').sort((a, b) => a[1] - b[1])
  const kinds = new Set<PartKind>()
  const except = new Set<PartKind>()
  const groups = new Set<PageGroup>()
  let understood = false
  const sayIn: string[] = []
  const sayOut: string[] = []
  for (let clause of text.split(/[；;。\n]/)) {
    // 先处理“除……外（以外、之外），……”结构（因为“除封面，扉页外”内部可能含逗号）
    const excM = /^\s*除(?:了)?(.+?)(?:以?外|之?外)[，,、\s]*(.*)$/.exec(clause)
    if (excM) {
      const exNames = scanNames(excM[1]!.replace(/\s+/g, ''))
      if (exNames.length) {
        understood = true
        for (const n of exNames) {
          for (const k of n.kinds) except.add(k)
          sayOut.push(n.name)
        }
      }
      clause = excM[2] ?? ''
    }
    // “从摘要开始，至目录之前”被逗号拆成两半会丢失上界：合并紧跟“至/到/直至/直到”的逗号
    clause = clause.replace(/[，,]\s*(?=(?:直至|直到|至|到|止于))/g, '')
    for (const sub of clause.split(/[，,]/)) {
      const s = sub.replace(/\s+/g, '')
      if (!s) continue
      const subExc = /^除(?:了)?(.+?)(?:以?外|之?外)(.*)$/.exec(s)
      if (subExc) {
        const exNames = scanNames(subExc[1]!)
        if (exNames.length) {
          understood = true
          for (const n of exNames) {
            for (const k of n.kinds) except.add(k)
            sayOut.push(n.name)
          }
        }
        const tail = subExc[2]!
        if (!tail) continue
        if (!NEGATIVE.test(tail) && EVERY.test(tail)) {
          groups.add('front').add('main')
          understood = true
          sayIn.push('每页')
        }
        continue
      }
      const names = scanNames(s)
      const neg = NEGATIVE.test(s)
      if (!names.length) {
        if (!neg && EVERY.test(s)) {
          groups.add('front').add('main')
          understood = true
          sayIn.push('每页')
        }
        continue
      }
      understood = true
      if (neg) {
        for (const n of names) {
          for (const k of n.kinds) except.add(k)
          sayOut.push(n.name)
        }
        continue
      }
      const from = /^(从|自|由)/.test(s) || /(从|自|由)$/.test(s.slice(0, names[0]!.at)) || /(开始|起)/.test(s.slice(names[0]!.end, names[0]!.end + 6)) ? names[0] : undefined
      if (from) {
        const endM = /(到|至|直至|直到)/.exec(s.slice(from.end))
        const untilNames = endM ? names.filter((n) => n.at >= from.end + endM.index) : []
        const lastUntil = untilNames.at(-1)
        const before = lastUntil ? /^(之前|以前|前)/.test(s.slice(lastUntil.end)) : false
        const lo = Math.min(...from.kinds.map((k) => order.rank.get(k) ?? Infinity))
        const hiKinds = untilNames.flatMap((u) => u.kinds)
        const hi = hiKinds.length ? (before ? Math.min(...hiKinds.map((k) => order.rank.get(k) ?? Infinity)) : Math.max(...hiKinds.map((k) => order.rank.get(k) ?? -Infinity))) : Infinity
        for (const [k, r] of ranked) if (r >= lo && (before ? r < hi : r <= hi)) kinds.add(k)
        if (!before) for (const k of hiKinds) kinds.add(k)
        sayIn.push(`${from.name}起${lastUntil ? `到${untilNames.map((u) => u.name).join('、')}${before ? '之前' : ''}` : '到最后'}`)
        continue
      }
      for (const n of names) {
        if (n.name === '前置部分') groups.add('front')
        else if (n.name === '正文部分') groups.add('main')
        for (const k of n.kinds) kinds.add(k)
        sayIn.push(n.name)
      }
    }
  }
  if (!kinds.size && !groups.size) groups.add('front').add('main')
  for (const k of except) kinds.delete(k)
  const say = `${sayIn.length ? sayIn.join('、') : '前置部分和正文部分'}${sayOut.length ? `；不排：${[...new Set(sayOut)].join('、')}` : ''}`
  return { groups: [...groups], kinds: [...kinds], except: [...except], understood, say }
}

/** "a:x,b:y" → { a: 'x', b: 'y' }。键或值不在表里返回 undefined。 */
export function parsePairs(value: unknown, keys: readonly string[], values: readonly string[]): Record<string, string> | undefined {
  if (typeof value !== 'string') return undefined
  const out: Record<string, string> = {}
  for (const kv of value.split(',')) {
    const [k, v] = kv.split(':').map((s) => s.trim())
    if (!k || !v || !keys.includes(k) || !values.includes(v)) return undefined
    out[k] = v
  }
  return Object.keys(out).length ? out : undefined
}

/** 页码数字 → 文字。 */
export function formatPageNumber(n: number, fmt: NumberFormat): string {
  if (fmt === 'arabic') return String(n)
  const s = toRoman(n)
  return fmt === 'upper-roman' ? s : s.toLowerCase()
}

export function toRoman(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 3999) throw new Error(`罗马数字只能写 1 到 3999：${n}`)
  const table: [number, string][] = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'],
    [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I'],
  ]
  let s = ''
  for (const [v, r] of table) while (n >= v) {
    s += r
    n -= v
  }
  return s
}
