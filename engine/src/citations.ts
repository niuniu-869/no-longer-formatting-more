// 著者-出版年制 → 顺序编码制（[1] 上标 + 按正文首次出现顺序重排文末文献）的检测与受控转换。
//
// 关键原则：
//   1. 叙述体引文（如“Ding 等（2024）”“Smith & Lee (2023)”“张三等（2022）”）转换时**必须保留括号年份**，
//      写成“Ding 等（2024）[1]”（[1] 为上标引用），绝不删除括号里的年份。
//   2. 括号体引文（如“（Ding 等, 2024）”“(Smith, 2023; Wang, 2022)”）全部子项都匹配到文末参考文献且无额外说明词时，
//      替换为合并压缩后的上标编号（如“[1]”“[1,2]”“[1-3]”）；带说明词（如“参见”）或含未匹配项时保留原文字，绝不误删正文。
//   3. 检测正文中已有的顺序编号叙述体引文是否缺失括号年份（如“Ding 等[1]”），提供明确清单并支持受控补全为“Ding 等（2024）[1]”。
//   4. 文末未被引用的文献条目不删除，顺延排在已引用文献之后并在报告中标出，由作者自行决定取舍。

import { type Block, type Doc, type Inline, inlineText, type Part, type RefEntry } from './model.ts'
import { findItem, type Profile } from './profile.ts'
import type { NumberingChange } from './render/numbering.ts'

export interface ParsedRefMeta {
  id: string
  index: number
  text: string
  year?: string
  yearSuffix?: string
  /** 规范化后的第一作者姓氏/姓名候选集合（小写）。 */
  firstAuthorKeys: string[]
  /** 规范化后的全部作者姓氏/姓名候选集合（小写）。 */
  allAuthorKeys: string[]
  /** 是否多作者。 */
  multiAuthor: boolean
}

export interface UnmatchedCitation {
  blockId: string
  raw: string
  reason: string
}

export interface BareNarrativeCite {
  blockId: string
  authorText: string
  citeText: string
  refNumbers: number[]
  suggestedYear?: string
  rawSnippet: string
}

export interface CitationStyleAnalysis {
  /** 目标格式档案是否要求顺序编码制（方括号序号 + 按出现先后排列 / 上标）。 */
  wantsSequential: boolean
  /** 参考文献序号样式（如 "[1]"、"［1］"）。 */
  bracketStyle: 'ascii' | 'fullwidth'
  /** 正文检出的著者-出版年引文总数（叙述体 + 括号体）。 */
  authorYearCount: number
  /** 成功精确匹配到文末参考文献的著者-出版年引文数。 */
  matchedCount: number
  /** 叙述体著者-年引文数（转换后保留括号年份并追加上标）。 */
  narrativeCount: number
  /** 括号体著者-年引文数。 */
  parentheticalCount: number
  /** 正文已有顺序编码方括号引文数。 */
  seqCiteCount: number
  /** 已有顺序编号但叙述体缺括号年份的处数（如“Ding 等[1]”）。 */
  bareNarrativeCites: BareNarrativeCite[]
  /** 未能精确匹配到文末文献的正文著者-年引文。 */
  unmatchedCitations: UnmatchedCitation[]
  /** 文末参考文献中正文未引用的条目（转换时会保留在末尾顺延编号）。 */
  uncitedRefs: { id: string; text: string }[]
  /** 文末参考文献总数。 */
  refCount: number
  /** 是否存在可执行的著者-年 → 顺序编码转换。 */
  convertible: boolean
}

export interface ConvertCitationsOptions {
  /** 是否为无末尾句点的参考文献条目自动补英文句点 `.`（默认 true）。 */
  ensureRefTrailingPeriod?: boolean
  /** 是否对已有的缺年裸叙述体引文（如“Ding 等[1]”）按对应文献年份自动补回括号年份（默认 true）。 */
  fillBareNarrativeYears?: boolean
  /** 是否执行著者-年 → 顺序编码转换（默认 true）。 */
  convertAuthorYear?: boolean
}

export interface ConvertCitationsResult {
  doc: Doc
  analysis: CitationStyleAnalysis
  convertedCount: number
  filledBareYearCount: number
  reorderedRefs: boolean
  trailingPeriodsAdded: number
  changes: NumberingChange[]
  warnings: string[]
}

const YEAR_ONLY_RE = /(?:19|20)\d{2}/
const CJK_CHAR_RE = /[\u4e00-\u9fff]/
const LATIN_UPPER_CLS = 'A-Z\\u00C0-\\u00D6\\u00D8-\\u00DE'
const LATIN_LETTER_CLS = 'A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u024F'
/** 支持西欧变音字母（Böhm）、连字符（Al-Mansoor）与姓内撇号（Dell’Acqua / Dell’ Acqua / O'Brien）的拉丁姓氏单元。 */
const LATIN_SURNAME_PAT = `[${LATIN_UPPER_CLS}][${LATIN_LETTER_CLS}-]{0,28}(?:['’]\\s*[${LATIN_LETTER_CLS}][${LATIN_LETTER_CLS}-]{0,24})?`

/** 常见期刊/会议缩写 → 全称关键词映射，用于同第一作者同年份时的确定性消歧。 */
const VENUE_EXPANSIONS: Readonly<Record<string, readonly string[]>> = {
  aer: ['american economic review', 'aer'],
  qje: ['quarterly journal of economics', 'qje'],
  jpe: ['journal of political economy', 'jpe'],
  ecta: ['econometrica'],
  restud: ['review of economic studies'],
  jf: ['journal of finance'],
  jfe: ['journal of financial economics'],
  rfs: ['review of financial studies'],
  nber: ['nber', 'national bureau of economic research'],
  icml: ['icml', 'international conference on machine learning'],
  neurips: ['neurips', 'neural information processing systems'],
  nips: ['neurips', 'neural information processing systems'],
  iclr: ['iclr', 'international conference on learning representations'],
  acl: ['acl', 'association for computational linguistics'],
  emnlp: ['emnlp', 'empirical methods in natural language processing'],
  aaai: ['aaai'],
  pnas: ['pnas', 'proceedings of the national academy of sciences'],
}

function normSearchText(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function extractContextTokens(raw: string): string[] {
  const out: string[] = []
  for (const m of raw.matchAll(/[A-Za-z\u00C0-\u024F][A-Za-z0-9\u00C0-\u024F-]{2,28}/g)) {
    const tok = normSearchText(m[0])
    if (tok === 'the' || tok === 'and' || tok === 'for' || tok === 'with' || tok === 'from' || tok === 'that' || tok === 'this' || tok === 'see' || tok === 'also' || tok === 'page') continue
    if (!out.includes(tok)) out.push(tok)
  }
  return out
}

function refMatchesHintToken(refTextNorm: string, token: string): boolean {
  const expanded = VENUE_EXPANSIONS[token]
  if (expanded) return expanded.some((phrase) => refTextNorm.includes(phrase))
  const rx = new RegExp(`(?<![a-z0-9])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9])`, 'i')
  return rx.test(refTextNorm)
}

/** 目标格式档案是否要求顺序编码制。 */
export function wantsSequentialCitations(profile: Profile): { wants: boolean; bracketStyle: 'ascii' | 'fullwidth' } {
  const nonDefaultAuthorYear = profile.items.some(
    (it) =>
      it.source.kind !== 'default' &&
      (it.part === '参考文献' || it.part === '引用标注') &&
      /(?:著者|作者).{0,4}(?:出版)?年|author[-–\s]*year|\bAPA\b/i.test(`${String(it.value)} ${it.say ?? ''}`),
  )
  const nonDefaultSeq = profile.items.some(
    (it) =>
      it.source.kind !== 'default' &&
      ((it.part === '参考文献' && it.prop === '编号格式' && /\[\s*1\s*\]|［\s*1\s*］/.test(String(it.value))) ||
        (it.part === '参考文献' && (it.prop === '顺序' || it.prop === '其他') && /(?:出现|引用).{0,6}(?:先后|顺序|次序)|顺序编码/.test(`${String(it.value)} ${it.say ?? ''}`)) ||
        (it.part === '引用标注' && it.prop === '位置' && it.value === 'super') ||
        (it.part === '引用标注' && /\[\s*1\s*\]|［\s*1\s*］|上标|顺序编码/.test(`${String(it.value)} ${it.say ?? ''}`))),
  )
  const wants =
    !(nonDefaultAuthorYear && !nonDefaultSeq) &&
    profile.items.some(
      (it) =>
        (it.part === '参考文献' && it.prop === '编号格式' && /\[\s*1\s*\]|［\s*1\s*］/.test(String(it.value))) ||
        (it.part === '参考文献' && (it.prop === '顺序' || it.prop === '其他') && /(?:出现|引用).{0,6}(?:先后|顺序|次序)|顺序编码/.test(`${String(it.value)} ${it.say ?? ''}`)) ||
        (it.part === '引用标注' && it.prop === '位置' && it.value === 'super'),
    )
  const refFmt = findItem(profile, '参考文献', '编号格式')
  const rawFmt = `${typeof refFmt?.value === 'string' ? refFmt.value : ''} ${refFmt?.say ?? ''}`
  const bracketStyle: 'ascii' | 'fullwidth' = /［\s*1\s*］|全角方括号/.test(rawFmt) ? 'fullwidth' : 'ascii'
  return { wants, bracketStyle }
}

/** 格式化一个或多个参考文献序号为方括号引文标记（如 [1]、[1,2]、[1-3]）。 */
export function formatCiteNumbers(nums: readonly number[], bracketStyle: 'ascii' | 'fullwidth' = 'ascii'): string {
  const uniq = [...new Set(nums.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b)
  if (!uniq.length) return ''
  const groups: string[] = []
  let start = uniq[0]!
  let prev = start
  const flush = () => {
    if (prev === start) groups.push(String(start))
    else if (prev === start + 1) groups.push(`${start},${prev}`)
    else groups.push(`${start}-${prev}`)
  }
  for (let i = 1; i < uniq.length; i++) {
    const cur = uniq[i]!
    if (cur === prev + 1) {
      prev = cur
    } else {
      flush()
      start = cur
      prev = cur
    }
  }
  flush()
  const body = groups.join(',')
  return bracketStyle === 'fullwidth' ? `［${body}］` : `[${body}]`
}

function normAuthorKey(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s\u3000.'’`·•]+/g, '')
    .toLowerCase()
}

const SURNAME_PARTICLES = new Set(['de', 'del', 'della', 'di', 'du', 'la', 'le', 'van', 'von', 'der', 'den', 'st', 'san', 'al', 'el', 'bin', 'ibn', 'mac', 'mc'])

const LATIN_SURNAME_BEFORE_COMMA_RE = new RegExp(`^[${LATIN_LETTER_CLS}][${LATIN_LETTER_CLS}\\s'’\\-]{0,40}$`)
const LATIN_TOKEN_RE = new RegExp(`^[${LATIN_LETTER_CLS}][${LATIN_LETTER_CLS}'’\\-]*\\.?$`)
const LATIN_INITIALS_COMMA_RE = new RegExp(`,\\s*[${LATIN_UPPER_CLS}]\\.(?:\\s*[${LATIN_UPPER_CLS}]\\.)*,`)
const LATIN_INITIALS_SPLIT_RE = new RegExp(`(?<=[${LATIN_UPPER_CLS}]\\.),\\s*|\\s*\\|\\s*`)
const LATIN_SIMPLE_SPLIT_RE = new RegExp(`\\s*\\|\\s*|,\\s*(?=[${LATIN_UPPER_CLS}][${LATIN_LETTER_CLS}'’]{1,})`)
const LATIN_FIRST_WORD_RE = new RegExp(`^(${LATIN_SURNAME_PAT})(?=[\\s,，.]|$)`)

function extractLatinAuthorKeys(segment: string): string[] {
  const cleaned = segment
    .replace(/^\s*(?:&|and)\s+/i, '')
    .replace(/\bet\s+al\.?\s*$/i, '')
    .replace(/\s*\([^)]*\)\s*/g, ' ')
    .trim()
  if (!cleaned) return []
  const keys = new Set<string>()
  // "Ding, X." / "Van Der Berg, J." / "Dell’Acqua, F." / "Böhm, J."
  const commaIdx = cleaned.indexOf(',')
  if (commaIdx > 0) {
    const before = cleaned.slice(0, commaIdx).trim()
    if (before && LATIN_SURNAME_BEFORE_COMMA_RE.test(before)) {
      keys.add(normAuthorKey(before))
      const parts = before.split(/\s+/).filter(Boolean)
      if (parts.length > 1) keys.add(normAuthorKey(parts.at(-1)!))
    }
  }
  // "Ding X" / "J. Smith" / "John Smith"
  const tokens = cleaned.replace(/,/g, ' ').split(/\s+/).filter((t) => LATIN_TOKEN_RE.test(t))
  const words = tokens.map((t) => t.replace(/\.$/, '')).filter((t) => t.length >= 2)
  if (tokens.length >= 1) {
    // 若第一个词是长度>=2的实词，且后面跟首字母缩写（如 "Ding X" 或 "Ding X Y"），则首词是姓
    const first = tokens[0]!.replace(/\.$/, '')
    const restAreInitials = tokens.length >= 2 && tokens.slice(1).every((t) => /^[A-Z]\.?$|^[A-Z]{1,3}$/.test(t))
    if (first.length >= 2 && restAreInitials) {
      keys.add(normAuthorKey(first))
    }
    // 否则也把末词及含介词的复姓加入候选
    if (words.length >= 1) {
      keys.add(normAuthorKey(words[0]!))
      keys.add(normAuthorKey(words.at(-1)!))
      if (words.length >= 2 && SURNAME_PARTICLES.has(words[words.length - 2]!.toLowerCase())) {
        keys.add(normAuthorKey(`${words[words.length - 2]!}${words.at(-1)!}`))
      }
    }
  }
  return [...keys].filter((k) => k.length >= 2)
}

function extractCjkAuthorKeys(segment: string): string[] {
  const cleaned = segment
    .replace(/^\s*(?:和|与|及|、|，|,)\s*/, '')
    .replace(/\s*(?:等|编著|主编|著|译)\s*$/, '')
    .trim()
  if (!cleaned) return []
  const m = /^[\u4e00-\u9fff]{2,5}$/.exec(cleaned)
  return m ? [m[0]] : []
}

/** 从文末参考文献条目提取作者键与出版年。 */
export function parseReferenceEntry(entry: RefEntry, index: number): ParsedRefMeta {
  const raw = inlineText(entry.content).replace(/\s+/g, ' ').trim()
  // 去掉条目开头可能残留在 content 里的序号
  const text = raw.replace(/^(?:\[\s*\d+\s*\]|［\s*\d+\s*］|\(\s*\d+\s*\)|（\s*\d+\s*）|\d+[.．、])\s*/, '').trim()

  // 提取出版年：优先括号内年份，其次标准分隔符旁年份，最后任意合法年份
  let year: string | undefined
  let yearSuffix: string | undefined
  const parenYear = /[（(]\s*((?:19|20)\d{2})([a-z])?\s*[）)]/i.exec(text)
  const gbYear = /(?:[,，.。]\s*|\s+)((?:19|20)\d{2})([a-z])?(?=\s*[,，.。:：(（\[]|$)/i.exec(text)
  const anyYear = /\b((?:19|20)\d{2})([a-z])?\b/i.exec(text)
  const ym = parenYear ?? gbYear ?? anyYear
  if (ym) {
    year = ym[1]
    yearSuffix = ym[2]?.toLowerCase()
  }

  // 截取作者区段：括号年份之前，或第一个句点/文献类型标识之前
  let authorZone = text
  if (parenYear && parenYear.index > 1 && parenYear.index < 180) {
    authorZone = text.slice(0, parenYear.index)
  } else {
    const stopIdx = (() => {
      const mType = /\[\s*(?:J|M|C|D|R|S|P|N|EB|DB|CP|OL|G|Z)(?:\/[A-Z]+)?\s*\]/.exec(text)
      // 在标题前的句点：中文文献通常是 "张三, 李四. 题目"；英文文献 "Ding, X., Li, Y. Title" 或 "Ding X, Li Y. Title"
      const cjkDot = /^[\u4e00-\u9fff\s,，、·•等]{2,60}?[.。]/.exec(text)
      if (cjkDot) return cjkDot[0].length - 1
      // 英文文献常见首句点在作者串后（避免在首字母缩写 "X." 处误截）
      const enDot = /^.{2,160}?(?<![A-Z]\s?)(?<!\b[A-Z])(?<!\bet\s+al)\.\s+(?=[A-Z“"‘'\u4e00-\u9fff])/.exec(text)
      const candidates = [mType?.index, enDot ? enDot[0].lastIndexOf('.') : undefined].filter((n): n is number => n !== undefined && n > 1)
      return candidates.length ? Math.min(...candidates) : Math.min(text.length, 140)
    })()
    authorZone = text.slice(0, stopIdx)
  }
  authorZone = authorZone.replace(/[.。:：,，;；\s]+$/, '').trim()

  const firstAuthorKeys: string[] = []
  const allAuthorKeys: string[] = []
  let multiAuthor = /\bet\s+al\.?|等\b|&|\band\b|[、；;]/i.test(authorZone)

  if (CJK_CHAR_RE.test(authorZone)) {
    const parts = authorZone.split(/[，,、;；]|(?:\s*(?:和|与|及)\s*)/).map((s) => s.trim()).filter(Boolean)
    if (parts.length > 1) multiAuthor = true
    parts.forEach((p, idx) => {
      const ks = extractCjkAuthorKeys(p)
      for (const k of ks) {
        if (idx === 0 && !firstAuthorKeys.includes(k)) firstAuthorKeys.push(k)
        if (!allAuthorKeys.includes(k)) allAuthorKeys.push(k)
      }
    })
  } else {
    // 英文作者切分：兼顾 "Ding, X., Li, Y., & Wang, Z."、"Böhm, J., et al."、"Dell’Acqua, F., et al." 与 "Ding X, Li Y, Wang Z"
    const normalized = authorZone.replace(/;\s*/g, ' | ').replace(/\s+(?:&|and)\s+/gi, ' | ')
    const rawSegs = LATIN_INITIALS_COMMA_RE.test(normalized)
      ? normalized.split(LATIN_INITIALS_SPLIT_RE)
      : normalized.split(LATIN_SIMPLE_SPLIT_RE)
    const segs = rawSegs.map((s) => s.trim()).filter(Boolean)
    if (segs.length > 1) multiAuthor = true
    segs.forEach((seg, idx) => {
      const ks = extractLatinAuthorKeys(seg)
      for (const k of ks) {
        if (idx === 0 && !firstAuthorKeys.includes(k)) firstAuthorKeys.push(k)
        if (!allAuthorKeys.includes(k)) allAuthorKeys.push(k)
      }
    })
    // 兜底：整段第一个英文实词作为第一作者姓氏候选
    const firstWord = LATIN_FIRST_WORD_RE.exec(authorZone)
    if (firstWord) {
      const k = normAuthorKey(firstWord[1]!)
      if (!firstAuthorKeys.includes(k)) firstAuthorKeys.push(k)
      if (!allAuthorKeys.includes(k)) allAuthorKeys.push(k)
    }
  }

  return {
    id: entry.id,
    index,
    text,
    ...(year ? { year } : {}),
    ...(yearSuffix ? { yearSuffix } : {}),
    firstAuthorKeys,
    allAuthorKeys,
    multiAuthor,
  }
}

interface CiteQuery {
  authors: string[]
  isEtAl: boolean
  year: string
  yearSuffix?: string
  raw: string
  /** 括号内刊名/会议附注或紧邻上文的专名线索（仅在同第一作者同年份多条候选时用于确定性消歧）。 */
  contextHints?: string[]
  /** 括号内是否带有刊名等非页码附注（存在时保留原文不删）。 */
  hasExtraNote?: boolean
}

function matchRefMeta(query: CiteQuery, refs: readonly ParsedRefMeta[]): ParsedRefMeta | undefined {
  const firstKey = normAuthorKey(query.authors[0] ?? '')
  if (!firstKey || !query.year) return undefined
  const secondKey = query.authors[1] ? normAuthorKey(query.authors[1]) : undefined

  const byYear = refs.filter((r) => r.year === query.year && (!query.yearSuffix || !r.yearSuffix || r.yearSuffix === query.yearSuffix))
  if (!byYear.length) return undefined

  // 严格匹配第一作者（绝不把未收录第一作者误挂到其他论文的共同作者上）
  let hits = byYear.filter((r) => r.firstAuthorKeys.includes(firstKey))
  // 同后缀优先
  if (query.yearSuffix && hits.length > 1) {
    const exactSuffix = hits.filter((r) => r.yearSuffix === query.yearSuffix)
    if (exactSuffix.length) hits = exactSuffix
  }
  // 第二/后续作者消歧
  if (secondKey && hits.length > 1) {
    const both = hits.filter((r) => r.allAuthorKeys.includes(secondKey))
    if (both.length) hits = both
  }
  // et al. / 等 vs 单作者消歧
  if (hits.length > 1) {
    const multiFiltered = hits.filter((r) => (query.isEtAl || !!secondKey ? r.multiAuthor : !r.multiAuthor))
    if (multiFiltered.length) hits = multiFiltered
  }
  // 同第一作者同年份仍有多条时，按刊名附注或紧邻专名（如 AER / SimCity）做唯一命中消歧
  if (hits.length > 1 && query.contextHints?.length) {
    for (const tok of query.contextHints) {
      const byHint = hits.filter((r) => refMatchesHintToken(normSearchText(r.text), tok))
      if (byHint.length === 1) return byHint[0]
      if (byHint.length > 1 && byHint.length < hits.length) hits = byHint
    }
  }
  if (hits.length === 1) return hits[0]
  return undefined
}

const PAGE_SPEC_ONLY_RE = /^(?:pp?\.?\s*\d+(?:[-–—]\d+)?|第?\s*\d+(?:[-–—]\d+)?\s*页)$/i
const SINGLE_SPEC_RE = new RegExp(
  `^([${LATIN_LETTER_CLS}\\u4e00-\\u9fff][${LATIN_LETTER_CLS}\\u4e00-\\u9fff\\s&.'’\\-、和与等,，]{1,80}?)\\s*[,，]\\s*((?:19|20)\\d{2}[a-z]?(?:\\s*[,，、]\\s*(?:19|20)\\d{2}[a-z]?)*)(?:\\s*[,，:]\\s*([^（）()；;]{1,36}))?$`,
  'i',
)

function parseSingleAuthorYearSpec(rawItem: string): CiteQuery[] | undefined {
  const s = rawItem.trim()
  if (!s) return undefined
  // 支持 "Ding et al., 2024a, 2024b"、"Ding 等, 2024, AER: Insights"、"Smith & Lee, 2023"、"Bini, Cong, Huang & Jin, 2025"
  const m = SINGLE_SPEC_RE.exec(s)
  if (!m) return undefined
  const authorPart = m[1]!.trim()
  const yearsPart = m[2]!
  const extraNote = m[3]?.trim()
  // 附注不能像完整中文句子（防误把普通括号说明当引文）
  if (extraNote && /[。！？]/.test(extraNote)) return undefined
  const years = [...yearsPart.matchAll(/((?:19|20)\d{2})([a-z])?/gi)].map((ym) => ({
    year: ym[1]!,
    ...(ym[2] ? { suffix: ym[2].toLowerCase() } : {}),
  }))
  if (!years.length) return undefined
  const isEtAl = /et\s+al\.?$|等$/.test(authorPart)
  const stripped = authorPart.replace(/\s*et\s+al\.?$/i, '').replace(/\s*等$/, '').trim()
  const authors = CJK_CHAR_RE.test(stripped)
    ? stripped.split(/[和与、，,]+/).map((x) => x.trim()).filter(Boolean)
    : stripped.split(/\s*(?:,?\s*(?:&|\band\b)|,)\s*/i).map((x) => x.trim()).filter(Boolean)
  if (!authors.length) return undefined
  const isPageOnly = !extraNote || PAGE_SPEC_ONLY_RE.test(extraNote)
  const contextHints = extraNote && !isPageOnly ? extractContextTokens(extraNote) : []
  return years.map((y) => ({
    authors,
    isEtAl,
    year: y.year,
    ...(y.suffix ? { yearSuffix: y.suffix } : {}),
    raw: s,
    ...(contextHints.length ? { contextHints } : {}),
    ...(!isPageOnly ? { hasExtraNote: true } : {}),
  }))
}

const LEAD_PREFIX_RE = /^(?:(?:参见|见|如|例如|另见|参阅|详见|引自)\s*|(?:see\s+also|see|e\.g\.,?|cf\.?|for\s+example,?|adapted\s+from|cited\s+in)\s+)/i

/** 括号体著者-年引文正则：识别括弧内含作者+4位年份的引文簇。 */
const PAREN_CITE_CAND_RE = /[（(]([^（）()]{4,180})[）)]/g

/**
 * 英文/西文叙述体著者-年引文正则：
 * 支持单作者、多作者逗号+&列举（如 Bini, Cong, Huang & Jin (2025)）、et al./等（如 Dell’ Acqua 等 (2023)、Böhm 等 (2025)），
 * 以及括号内带刊名/会议附注（如 Ding 等 (2024, AER: Insights)、Aher 等 (2023, ICML)）。
 */
const EN_NARRATIVE_RE = new RegExp(
  `(?<![${LATIN_LETTER_CLS}])(${LATIN_SURNAME_PAT}(?:\\s*,\\s*${LATIN_SURNAME_PAT}){0,5}(?:\\s*,?\\s*(?:&|and)\\s+${LATIN_SURNAME_PAT}|\\s+et\\s+al\\.?|\\s*等)?)\\s*([（(]\\s*((?:19|20)\\d{2})([a-z])?(?:\\s*[,，]\\s*([^（）()；;]{1,36}))?\\s*[）)])`,
  'g',
)

/** 中文多作者或“等”叙述体正则：捕获括号年份前的一段中文（随后按已知作者库精确截取真实起点，避免把前面虚词“而/如/据”吞进人名）。 */
const ZH_MULTI_NARRATIVE_RE =
  /([\u4e00-\u9fff]{2,6}(?:[和与、][\u4e00-\u9fff]{2,4}|等))\s*([（(]\s*((?:19|20)\d{2})([a-z])?\s*[）)])/g

const ZH_LEAD_STOP_RE = /^(?:但是|然而|因此|此外|同时|另外|并且|而且|可见|显示|表明|认为|指出|发现|证明|提出|采用|参照|参考|遵循|借鉴|根据|按照|基于|结合|通过|对于|关于|例如|比如|譬如|而|如|据|由|见|与|和|及|为|被|将|把|对|向|从|在|于|同|经|按|但|且|则|又|亦|即|就|才|都|也|还)+/

function trimCjkAuthorPrefix(rawHead: string, knownCjkFirstAuthors: ReadonlySet<string>): { author: string; offset: number } {
  for (const len of [4, 3, 2]) {
    if (rawHead.length >= len) {
      const tail = rawHead.slice(rawHead.length - len)
      if (knownCjkFirstAuthors.has(tail)) {
        return { author: tail, offset: rawHead.length - len }
      }
    }
  }
  const stripped = rawHead.replace(ZH_LEAD_STOP_RE, '')
  if (stripped.length >= 2 && stripped.length <= 4) {
    return { author: stripped, offset: rawHead.length - stripped.length }
  }
  const fallbackLen = Math.min(3, rawHead.length)
  return { author: rawHead.slice(rawHead.length - fallbackLen), offset: rawHead.length - fallbackLen }
}

/** 合并相邻格式完全相同的普通文本片段，避免作者名与括号年份被 Word run 拆分导致漏检。 */
function coalesceTextInlines(inlines: readonly Inline[]): Inline[] {
  const out: Inline[] = []
  for (const node of inlines) {
    const prev = out.at(-1)
    if (
      node.t === 'text' &&
      prev?.t === 'text' &&
      !!prev.b === !!node.b &&
      !!prev.i === !!node.i &&
      !!prev.sup === !!node.sup &&
      !!prev.sub === !!node.sub &&
      prev.font === node.font
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + node.text }
    } else {
      out.push({ ...node })
    }
  }
  return out
}

interface TextSegmentHit {
  start: number
  end: number
  kind: 'parenthetical' | 'narrative'
  raw: string
  queries: CiteQuery[]
  /** 括号体中保留的前缀说明（如“参见 ”）。 */
  leadPrefix?: string
  /** 叙述体原文（保留括号年份，在其后追加上标）。 */
  keepText?: string
  /** 是否允许整段替换为上标（括号体无前缀说明且全部子项均可解析时为 true）。 */
  replaceable: boolean
}

function scanTextForAuthorYear(
  text: string,
  knownCjkFirstAuthors: ReadonlySet<string>,
): TextSegmentHit[] {
  const hits: TextSegmentHit[] = []
  const occupied: [number, number][] = []
  const overlaps = (s: number, e: number) => occupied.some(([a, b]) => s < b && e > a)

  // 1) 括号体引文（先扫，避免括号里的 "Ding 等, 2024" 被误切）
  for (const m of text.matchAll(PAREN_CITE_CAND_RE)) {
    const start = m.index!
    const end = start + m[0].length
    const innerRaw = m[1]!.trim()
    if (!YEAR_ONLY_RE.test(innerRaw)) continue
    let body = innerRaw
    let leadPrefix: string | undefined
    const pm = LEAD_PREFIX_RE.exec(body)
    if (pm) {
      leadPrefix = pm[0]
      body = body.slice(pm[0].length).trim()
    }
    const subItems = body.split(/[;；]/).map((x) => x.trim()).filter(Boolean)
    if (!subItems.length) continue
    const prevContext = extractContextTokens(text.slice(Math.max(0, start - 48), start))
    const parsedAll: CiteQuery[] = []
    let allValid = true
    for (const sub of subItems) {
      const qs = parseSingleAuthorYearSpec(sub)
      if (!qs) {
        allValid = false
        break
      }
      for (const q of qs) {
        const mergedHints = [...(q.contextHints ?? []), ...prevContext.filter((t) => !(q.contextHints ?? []).includes(t))]
        parsedAll.push(mergedHints.length ? { ...q, contextHints: mergedHints } : q)
      }
    }
    if (!allValid || !parsedAll.length) continue
    const hasExtraNote = parsedAll.some((q) => q.hasExtraNote)
    occupied.push([start, end])
    hits.push({
      start,
      end,
      kind: 'parenthetical',
      raw: m[0],
      queries: parsedAll,
      ...(leadPrefix ? { leadPrefix } : {}),
      replaceable: !leadPrefix && !hasExtraNote,
    })
  }

  // 2) 英文/西文叙述体引文
  for (const m of text.matchAll(EN_NARRATIVE_RE)) {
    const start = m.index!
    const end = start + m[0].length
    if (overlaps(start, end)) continue
    const authorPart = m[1]!.trim()
    const year = m[3]!
    const yearSuffix = m[4]?.toLowerCase()
    const extraNote = m[5]?.trim()
    if (extraNote && /[。！？]/.test(extraNote)) continue
    const isEtAl = /et\s+al\.?$|等$/.test(authorPart)
    const stripped = authorPart.replace(/\s*et\s+al\.?$/i, '').replace(/\s*等$/, '').trim()
    const authors = stripped.split(/\s*(?:,?\s*(?:&|\band\b)|,)\s*/i).map((x) => x.trim()).filter(Boolean)
    if (!authors.length) continue
    const isPageOnly = !extraNote || PAGE_SPEC_ONLY_RE.test(extraNote)
    // 单个无等/et al./多作者标记的英文词配非页码附注（如 "Figure (2024, left)"）容易误报，仅在明确作者形式下放行
    if (!isPageOnly && !isEtAl && authors.length < 2) continue
    const contextHints = extraNote && !isPageOnly ? extractContextTokens(extraNote) : []
    occupied.push([start, end])
    hits.push({
      start,
      end,
      kind: 'narrative',
      raw: m[0],
      queries: [
        {
          authors,
          isEtAl,
          year,
          ...(yearSuffix ? { yearSuffix } : {}),
          raw: m[0],
          ...(contextHints.length ? { contextHints } : {}),
          ...(!isPageOnly ? { hasExtraNote: true } : {}),
        },
      ],
      keepText: m[0],
      replaceable: false,
    })
  }

  // 3) 中文多作者或“等”叙述体引文
  for (const m of text.matchAll(ZH_MULTI_NARRATIVE_RE)) {
    const rawAuthorPart = m[1]!
    const end = m.index! + m[0].length
    const isEtAl = /等$/.test(rawAuthorPart)
    let startOffset = 0
    let authors: string[]
    if (isEtAl) {
      const head = rawAuthorPart.slice(0, -1)
      const trimmed = trimCjkAuthorPrefix(head, knownCjkFirstAuthors)
      startOffset = trimmed.offset
      authors = [trimmed.author]
    } else {
      const sepMatch = /^([\u4e00-\u9fff]{2,6})([和与、])([\u4e00-\u9fff]{2,4})$/.exec(rawAuthorPart)
      if (!sepMatch) continue
      const trimmed = trimCjkAuthorPrefix(sepMatch[1]!, knownCjkFirstAuthors)
      startOffset = trimmed.offset
      authors = [trimmed.author, sepMatch[3]!]
    }
    const start = m.index! + startOffset
    if (overlaps(start, end)) continue
    const year = m[3]!
    const yearSuffix = m[4]?.toLowerCase()
    const raw = text.slice(start, end)
    if (!authors.length) continue
    occupied.push([start, end])
    hits.push({
      start,
      end,
      kind: 'narrative',
      raw,
      queries: [{ authors, isEtAl, year, ...(yearSuffix ? { yearSuffix } : {}), raw }],
      keepText: raw,
      replaceable: false,
    })
  }

  // 4) 中文单作者叙述体（严格限定为文末参考文献已知的中文第一作者，杜绝误伤“标准（2024）”等普通词）
  if (knownCjkFirstAuthors.size > 0) {
    const singleZhRe = /([\u4e00-\u9fff]{2,4})\s*([（(]\s*((?:19|20)\d{2})([a-z])?\s*[）)])/g
    for (const m of text.matchAll(singleZhRe)) {
      const fullEnd = m.index! + m[0].length
      const nameCand = m[1]!
      // 从长到短尝试末尾 4/3/2 字是否命中已知中文作者名
      let matchedName: string | undefined
      for (const len of [4, 3, 2]) {
        if (nameCand.length >= len) {
          const tail = nameCand.slice(nameCand.length - len)
          if (knownCjkFirstAuthors.has(tail)) {
            matchedName = tail
            break
          }
        }
      }
      if (!matchedName) continue
      const start = m.index! + (nameCand.length - matchedName.length)
      if (overlaps(start, fullEnd)) continue
      const year = m[3]!
      const yearSuffix = m[4]?.toLowerCase()
      const raw = text.slice(start, fullEnd)
      occupied.push([start, fullEnd])
      hits.push({
        start,
        end: fullEnd,
        kind: 'narrative',
        raw,
        queries: [{ authors: [matchedName], isEtAl: false, year, ...(yearSuffix ? { yearSuffix } : {}), raw }],
        keepText: raw,
        replaceable: false,
      })
    }
  }

  return hits.sort((a, b) => a.start - b.start)
}

function parseCiteNumbersFromText(citeText: string): number[] {
  const inner = citeText.trim().replace(/^[\[［]/, '').replace(/[\]］]$/, '')
  const out: number[] = []
  for (const part of inner.split(/[,，、]/)) {
    const range = /^\s*(\d+)\s*[-–—~]\s*(\d+)\s*$/.exec(part)
    if (range) {
      const a = Number(range[1])
      const b = Number(range[2])
      if (b >= a && b - a <= 50) for (let n = a; n <= b; n++) out.push(n)
    } else {
      const single = /^\s*(\d+)\s*$/.exec(part)
      if (single) out.push(Number(single[1]))
    }
  }
  return out
}

const BARE_EN_AUTHOR_TAIL_RE = new RegExp(
  `(${LATIN_SURNAME_PAT}(?:\\s*,\\s*${LATIN_SURNAME_PAT}){0,5}(?:\\s*,?\\s*(?:&|and)\\s+${LATIN_SURNAME_PAT}|\\s+et\\s+al\\.?|\\s*等))\\s*$`,
)
const BARE_ZH_AUTHOR_TAIL_RE = /([\u4e00-\u9fff]{2,4}(?:[和与、][\u4e00-\u9fff]{2,4}|等))\s*$/

type PlainTextRun = Extract<Inline, { t: 'text' }>

function isPlainTextRun(node: Inline): node is PlainTextRun {
  return node.t === 'text' && !node.sup && !node.sub
}

function isCiteLikeNode(node: Inline | undefined): boolean {
  return !!node && (node.t === 'cite' || (node.t === 'text' && !!node.sup && /^[\[［]\s*\d+/.test(node.text.trim())))
}

/** 按字符区间 [from, to) 从一组连续普通文本 run 中无损切片，保留各自粗体/斜体/字体属性。 */
function slicePlainRuns(runs: readonly PlainTextRun[], from: number, to: number): PlainTextRun[] {
  if (to <= from) return []
  const out: PlainTextRun[] = []
  let pos = 0
  for (const run of runs) {
    const start = pos
    const end = pos + run.text.length
    pos = end
    if (end <= from) continue
    if (start >= to) break
    const s = Math.max(from, start) - start
    const e = Math.min(to, end) - start
    const piece = run.text.slice(s, e)
    if (piece) out.push({ ...run, text: piece })
  }
  return out
}

function findBareNarrativeAuthorTail(
  prevText: string,
  refNum: number | undefined,
  refByNum: ReadonlyMap<number, ParsedRefMeta>,
): { authorText: string; isCjkContext: boolean } | undefined {
  // 已有括号年份结尾（如 "Ding 等（2024）"）则不缺年
  if (/[（(]\s*(?:19|20)\d{2}[a-z]?\s*[）)]\s*$/.test(prevText)) return undefined
  const enM = BARE_EN_AUTHOR_TAIL_RE.exec(prevText)
  if (enM) {
    const authorText = enM[1]!
    const isCjkContext = CJK_CHAR_RE.test(prevText)
    return { authorText, isCjkContext }
  }
  const zhM = BARE_ZH_AUTHOR_TAIL_RE.exec(prevText)
  if (zhM) {
    return { authorText: zhM[1]!, isCjkContext: true }
  }
  // 单一已知作者直接跟 [n]（如 "Ding[1]" 或 "张三[1]"）
  const ref = refNum !== undefined ? refByNum.get(refNum) : undefined
  if (ref) {
    for (const k of ref.firstAuthorKeys) {
      if (CJK_CHAR_RE.test(k)) {
        if (prevText.trimEnd().endsWith(k)) return { authorText: k, isCjkContext: true }
      } else {
        const rx = new RegExp(`\\b(${k})\\s*$`, 'i')
        const m = rx.exec(prevText)
        if (m) return { authorText: m[1]!, isCjkContext: CJK_CHAR_RE.test(prevText) }
      }
    }
  }
  return undefined
}

function collectRefs(doc: Doc): { refPartIndex: number; entries: RefEntry[]; metas: ParsedRefMeta[] } {
  const refPartIndex = doc.parts.findIndex((p) => p.kind === 'references')
  if (refPartIndex < 0) return { refPartIndex: -1, entries: [], metas: [] }
  const entries = doc.parts[refPartIndex]!.blocks.filter((b): b is RefEntry => b.kind === 'ref')
  const metas = entries.map((e, i) => parseReferenceEntry(e, i))
  return { refPartIndex, entries, metas }
}

function isScannablePart(part: Part): boolean {
  return part.kind === 'chapter' || part.kind === 'abstract-zh' || part.kind === 'abstract-en' || part.kind === 'appendix' || part.kind === 'front'
}

function walkBlockInlines(
  block: Block,
  fn: (id: string, inlines: Inline[], replace: (next: Inline[]) => void) => void,
): Block {
  switch (block.kind) {
    case 'paragraph': {
      let content = block.content
      if (block.role === 'body' || block.role === 'table-caption' || block.role === 'figure-caption') {
        fn(block.id, content, (next) => { content = next })
      }
      return content === block.content ? block : { ...block, content }
    }
    case 'list': {
      let changed = false
      const items = block.items.map((it) => {
        let content = it.content
        fn(it.id, content, (next) => { content = next })
        if (content !== it.content) changed = true
        return content === it.content ? it : { ...it, content }
      })
      return changed ? { ...block, items } : block
    }
    case 'table': {
      let changed = false
      const rows = block.rows.map((row, r) =>
        row.map((cell, c) => {
          let content = cell.content
          fn(`${block.id}#r${r}c${c}`, content, (next) => { content = next })
          if (content !== cell.content) changed = true
          return content === cell.content ? cell : { ...cell, content }
        }),
      )
      const notes = block.notes.map((n) => {
        let content = n.content
        fn(n.id, content, (next) => { content = next })
        if (content !== n.content) changed = true
        return content === n.content ? n : { ...n, content }
      })
      return changed ? { ...block, rows, notes } : block
    }
    case 'figure': {
      let changed = false
      const notes = block.notes.map((n) => {
        let content = n.content
        fn(n.id, content, (next) => { content = next })
        if (content !== n.content) changed = true
        return content === n.content ? n : { ...n, content }
      })
      return changed ? { ...block, notes } : block
    }
    default:
      return block
  }
}

/** 分析文档引文体例与目标格式档案的冲突情况（不修改文档）。 */
export function detectCitationStyleConflict(doc: Doc, profile: Profile): CitationStyleAnalysis {
  const { wants: wantsSequential, bracketStyle } = wantsSequentialCitations(profile)
  const { entries, metas } = collectRefs(doc)
  const knownCjkFirst = new Set<string>()
  for (const m of metas) {
    for (const k of m.firstAuthorKeys) if (CJK_CHAR_RE.test(k)) knownCjkFirst.add(k)
  }

  // 建立已有序号 → RefMeta 的映射，用于检测“Ding 等[1]”缺年引文
  const refByExistingNum = new Map<number, ParsedRefMeta>()
  entries.forEach((e, idx) => {
    const labelNum = e.label ? /\d+/.exec(e.label)?.[0] : undefined
    const n = labelNum ? Number(labelNum) : idx + 1
    if (Number.isInteger(n) && n > 0 && !refByExistingNum.has(n)) {
      refByExistingNum.set(n, metas[idx]!)
    }
  })

  let authorYearCount = 0
  let matchedCount = 0
  let narrativeCount = 0
  let parentheticalCount = 0
  let seqCiteCount = 0
  const citedRefIds = new Set<string>()
  const unmatchedCitations: UnmatchedCitation[] = []
  const bareNarrativeCites: BareNarrativeCite[] = []

  const inspectInlines = (blockId: string, rawInlines: readonly Inline[]) => {
    const inlines = coalesceTextInlines(rawInlines)
    let i = 0
    while (i < inlines.length) {
      const node = inlines[i]!
      if (isCiteLikeNode(node)) {
        seqCiteCount += 1
        const citeText = (node as Extract<Inline, { t: 'cite' | 'text' }>).text
        const nums = parseCiteNumbersFromText(citeText)
        for (const n of nums) {
          const rm = refByExistingNum.get(n)
          if (rm) citedRefIds.add(rm.id)
        }
        const prev = i > 0 ? inlines[i - 1] : undefined
        if (prev && isPlainTextRun(prev) && nums.length === 1) {
          const bare = findBareNarrativeAuthorTail(prev.text, nums[0], refByExistingNum)
          if (bare) {
            const rm = refByExistingNum.get(nums[0]!)
            bareNarrativeCites.push({
              blockId,
              authorText: bare.authorText,
              citeText,
              refNumbers: nums,
              ...(rm?.year ? { suggestedYear: `${rm.year}${rm.yearSuffix ?? ''}` } : {}),
              rawSnippet: `${bare.authorText}${citeText}`,
            })
          }
        }
        i += 1
        continue
      }
      if (!isPlainTextRun(node)) {
        i += 1
        continue
      }
      // 聚合连续普通文本 run（跨斜体/粗体，例如 "Ding 等 (2024, " + italic "AER: Insights" + ")"）
      const group: PlainTextRun[] = []
      while (i < inlines.length && isPlainTextRun(inlines[i]!)) {
        group.push(inlines[i] as PlainTextRun)
        i += 1
      }
      const combined = group.map((r) => r.text).join('')
      const nextIsCite = isCiteLikeNode(inlines[i])
      const hits = scanTextForAuthorYear(combined, knownCjkFirst)
      for (const h of hits) {
        if (h.kind === 'narrative' && nextIsCite && h.end >= combined.trimEnd().length) {
          continue
        }
        authorYearCount += 1
        if (h.kind === 'narrative') narrativeCount += 1
        else parentheticalCount += 1
        let anyMatched = false
        for (const q of h.queries) {
          const hitRef = matchRefMeta(q, metas)
          if (hitRef) {
            anyMatched = true
            citedRefIds.add(hitRef.id)
          } else {
            unmatchedCitations.push({
              blockId,
              raw: q.raw,
              reason: metas.length === 0 ? '文档缺少参考文献列表' : `文末参考文献中未找到与「${q.raw}」精确匹配的条目`,
            })
          }
        }
        if (anyMatched) matchedCount += 1
      }
    }
  }

  for (const part of doc.parts) {
    if (!isScannablePart(part)) continue
    for (const b of part.blocks) {
      walkBlockInlines(b, (id, inl) => inspectInlines(id, inl))
    }
    for (const fn of part.footnotes) {
      inspectInlines(fn.id, fn.content)
    }
  }

  const uncitedRefs = metas
    .filter((m) => !citedRefIds.has(m.id))
    .map((m) => ({ id: m.id, text: m.text.slice(0, 80) }))

  const convertible =
    wantsSequential &&
    ((authorYearCount >= 2 && matchedCount >= 1 && seqCiteCount === 0) ||
      bareNarrativeCites.some((b) => Boolean(b.suggestedYear)))

  return {
    wantsSequential,
    bracketStyle,
    authorYearCount,
    matchedCount,
    narrativeCount,
    parentheticalCount,
    seqCiteCount,
    bareNarrativeCites,
    unmatchedCitations,
    uncitedRefs,
    refCount: metas.length,
    convertible,
  }
}

/**
 * 受控转换著者-出版年引文为顺序编码制：
 * - 叙述体“Ding 等（2024）”严格保留括号年份并追加上标编号 → “Ding 等（2024）[1]”；
 * - 括号体“（Ding 等, 2024）”无说明词且全部匹配时转为上标“[1]”；
 * - 按正文首次出现顺序重排文末参考文献并统一编号，未引用文献顺延保留在末尾；
 * - 可选补全已有缺年裸叙述体引文（如“Ding 等[1]”→“Ding 等（2024）[1]”）和参考文献末尾句点。
 */
export function convertAuthorYearCitations(
  doc: Doc,
  profile: Profile,
  opts: ConvertCitationsOptions = {},
): ConvertCitationsResult {
  const analysis = detectCitationStyleConflict(doc, profile)
  const convertAuthorYear = opts.convertAuthorYear !== false
  const fillBareNarrativeYears = opts.fillBareNarrativeYears !== false
  const ensureRefTrailingPeriod = opts.ensureRefTrailingPeriod !== false

  const { refPartIndex, entries, metas } = collectRefs(doc)
  const knownCjkFirst = new Set<string>()
  for (const m of metas) {
    for (const k of m.firstAuthorKeys) if (CJK_CHAR_RE.test(k)) knownCjkFirst.add(k)
  }

  const bracketStyle = analysis.bracketStyle
  const refLabelOf = (n: number) => (bracketStyle === 'fullwidth' ? `［${n}］` : `[${n}]`)
  const changes: NumberingChange[] = []
  const warnings: string[] = []

  // 第一阶段：按正文出现顺序给匹配到的参考文献分配编号
  const assignedNum = new Map<string, number>()
  const orderedRefIds: string[] = []
  const assignRef = (refId: string): number => {
    const cur = assignedNum.get(refId)
    if (cur !== undefined) return cur
    const n = orderedRefIds.length + 1
    assignedNum.set(refId, n)
    orderedRefIds.push(refId)
    return n
  }

  // 现有序号查表（供补全缺年裸引文用）
  const refByExistingNum = new Map<number, ParsedRefMeta>()
  entries.forEach((e, idx) => {
    const labelNum = e.label ? /\d+/.exec(e.label)?.[0] : undefined
    const n = labelNum ? Number(labelNum) : idx + 1
    if (Number.isInteger(n) && n > 0 && !refByExistingNum.has(n)) {
      refByExistingNum.set(n, metas[idx]!)
    }
  })

  let convertedCount = 0
  let filledBareYearCount = 0

  const transformInlines = (blockId: string, rawInlines: readonly Inline[]): Inline[] => {
    const inlines = coalesceTextInlines(rawInlines)
    let modified = false
    const out: Inline[] = []

    let i = 0
    while (i < inlines.length) {
      const node = inlines[i]!

      // A) 补全已有顺序引文中缺失的叙述体括号年份（如“Ding 等[1]”→“Ding 等（2024）[1]”）
      if (fillBareNarrativeYears && isCiteLikeNode(node)) {
        const citeText = (node as Extract<Inline, { t: 'cite' | 'text' }>).text
        const nums = parseCiteNumbersFromText(citeText)
        const prev = out.at(-1)
        if (nums.length === 1 && prev && isPlainTextRun(prev)) {
          const bare = findBareNarrativeAuthorTail(prev.text, nums[0], refByExistingNum)
          const rm = refByExistingNum.get(nums[0]!)
          if (bare && rm?.year) {
            const yr = `${rm.year}${rm.yearSuffix ?? ''}`
            const parenYear = bare.isCjkContext ? `（${yr}）` : ` (${yr})`
            const trimmedEnd = prev.text.replace(/\s+$/, '')
            const nextPrevText = `${trimmedEnd}${parenYear}`
            out[out.length - 1] = { ...prev, text: nextPrevText }
            filledBareYearCount += 1
            modified = true
            changes.push({
              kind: 'citation-style',
              id: blockId,
              from: `${bare.authorText}${citeText}`,
              to: `${bare.authorText}${parenYear}${citeText}`,
              reason: '叙述体引文保留作者后补全括号出版年，符合顺序编码制答辩规范',
            })
          }
        }
        out.push(node)
        i += 1
        continue
      }

      // B) 转换著者-出版年引文（聚合连续普通文本 run，跨斜体/粗体完整保留原有行内格式）
      if (!convertAuthorYear || !analysis.wantsSequential || analysis.seqCiteCount > 0 || !isPlainTextRun(node)) {
        out.push(node)
        i += 1
        continue
      }
      const group: PlainTextRun[] = []
      while (i < inlines.length && isPlainTextRun(inlines[i]!)) {
        group.push(inlines[i] as PlainTextRun)
        i += 1
      }
      const combined = group.map((r) => r.text).join('')
      const nextIsCite = isCiteLikeNode(inlines[i])
      const hits = scanTextForAuthorYear(combined, knownCjkFirst)
      if (!hits.length) {
        out.push(...group)
        continue
      }

      let cursor = 0
      const pushSlice = (from: number, to: number) => {
        if (to > from) out.push(...slicePlainRuns(group, from, to))
      }

      for (const h of hits) {
        if (h.kind === 'narrative' && nextIsCite && h.end >= combined.trimEnd().length) {
          continue
        }
        const matchedNums: number[] = []
        let allMatched = true
        for (const q of h.queries) {
          const rm = matchRefMeta(q, metas)
          if (rm) {
            matchedNums.push(assignRef(rm.id))
          } else {
            allMatched = false
          }
        }
        if (!matchedNums.length) continue

        pushSlice(cursor, h.start)
        const citeStr = formatCiteNumbers(matchedNums, bracketStyle)
        if (h.kind === 'narrative') {
          // 硬性红线：叙述体引文原样保留“作者（年份…）”（含斜体刊名），在其后紧跟上标编号
          pushSlice(h.start, h.end)
          out.push({ t: 'cite', text: citeStr, sup: true })
          convertedCount += 1
          modified = true
          changes.push({
            kind: 'citation-style',
            id: blockId,
            from: h.raw,
            to: `${h.keepText!}${citeStr}`,
            reason: '叙述体著者-年引文保留括号出版年并追加顺序编码上标',
          })
        } else if (h.replaceable && allMatched) {
          // 纯括号体且全部子项精确匹配：替换为顺序编码上标
          out.push({ t: 'cite', text: citeStr, sup: true })
          convertedCount += 1
          modified = true
          changes.push({
            kind: 'citation-style',
            id: blockId,
            from: h.raw,
            to: citeStr,
            reason: '括号体著者-年引文转为顺序编码上标',
          })
        } else {
          // 带引导词（如“参见”）、含刊名附注或部分未匹配项：保留原文括号及斜体，在括号后追加已匹配条目的上标，绝不删正文
          pushSlice(h.start, h.end)
          out.push({ t: 'cite', text: citeStr, sup: true })
          convertedCount += 1
          modified = true
          changes.push({
            kind: 'citation-style',
            id: blockId,
            from: h.raw,
            to: `${h.raw}${citeStr}`,
            reason: '含引导词、刊名附注或部分未匹配的括号引文保留原文并追加已匹配顺序编码上标',
          })
        }
        cursor = h.end
      }
      if (cursor < combined.length) pushSlice(cursor, combined.length)
    }

    return modified ? coalesceTextInlines(out) : [...rawInlines]
  }

  let anyBodyChanged = false
  const nextParts: Part[] = doc.parts.map((part) => {
    if (!isScannablePart(part)) return part
    let partChanged = false
    const blocks = part.blocks.map((b) =>
      walkBlockInlines(b, (id, inl, replace) => {
        const next = transformInlines(id, inl)
        if (next !== inl && JSON.stringify(next) !== JSON.stringify(inl)) {
          replace(next)
          partChanged = true
        }
      }),
    )
    const footnotes = part.footnotes.map((fn) => {
      const next = transformInlines(fn.id, fn.content)
      if (JSON.stringify(next) !== JSON.stringify(fn.content)) {
        partChanged = true
        return { ...fn, content: next }
      }
      return fn
    })
    if (partChanged) anyBodyChanged = true
    return partChanged ? { ...part, blocks, footnotes } : part
  })

  // 第二阶段：重排参考文献列表、重写编号、补齐尾句点
  let reorderedRefs = false
  let trailingPeriodsAdded = 0
  if (refPartIndex >= 0 && entries.length > 0 && (convertedCount > 0 || filledBareYearCount > 0)) {
    const refPart = nextParts[refPartIndex]!
    const entryById = new Map(entries.map((e) => [e.id, e]))
    const finalOrderIds: string[] = [...orderedRefIds]
    for (const e of entries) {
      if (!assignedNum.has(e.id)) finalOrderIds.push(e.id)
    }
    const origOrderIds = entries.map((e) => e.id)
    const shouldReorder = convertedCount > 0 && finalOrderIds.length === origOrderIds.length
    if (shouldReorder && finalOrderIds.some((id, idx) => id !== origOrderIds[idx])) {
      reorderedRefs = true
    }

    const orderedEntries = (shouldReorder ? finalOrderIds : origOrderIds).map((id, idx) => {
      const orig = entryById.get(id)!
      const nextLabel = refLabelOf(idx + 1)
      let content = orig.content
      // 若 content 开头残留旧序号，剥除后用 label 承载
      if (content.length > 0 && content[0]!.t === 'text') {
        const cleanedFirst = content[0]!.text.replace(/^(?:\[\s*\d+\s*\]|［\s*\d+\s*］|\(\s*\d+\s*\)|（\s*\d+\s*）|\d+[.．、])\s*/, '')
        if (cleanedFirst !== content[0]!.text) {
          content = cleanedFirst ? [{ ...content[0]!, text: cleanedFirst }, ...content.slice(1)] : content.slice(1)
        }
      }
      // 补齐末尾句点 `.`
      if (ensureRefTrailingPeriod) {
        const plain = inlineText(content).trimEnd()
        if (plain.length > 4 && !/[.。?!？！]$/.test(plain)) {
          const nextContent = [...content]
          let patched = false
          for (let k = nextContent.length - 1; k >= 0; k--) {
            const item = nextContent[k]!
            if (item.t === 'text' && item.text.trim()) {
              nextContent[k] = { ...item, text: `${item.text.trimEnd()}.` }
              patched = true
              break
            }
          }
          if (!patched) nextContent.push({ t: 'text', text: '.' })
          content = nextContent
          trailingPeriodsAdded += 1
        }
      }
      if (orig.label !== nextLabel) {
        changes.push({
          kind: 'ref-number',
          id: orig.id,
          from: orig.label ?? '',
          to: nextLabel,
          reason: shouldReorder ? '按正文首次出现顺序重排参考文献并统一顺序编码序号' : '统一参考文献顺序编码序号',
        })
      }
      return { ...orig, label: nextLabel, content }
    })

    // 保留参考文献部分中的非 ref 块（如标题），把 ref 块替换为新顺序
    let refCursor = 0
    const nextRefBlocks = refPart.blocks.map((b) => (b.kind === 'ref' ? orderedEntries[refCursor++]! : b))
    nextParts[refPartIndex] = { ...refPart, blocks: nextRefBlocks }
    anyBodyChanged = true
  }

  if (analysis.unmatchedCitations.length > 0 && convertedCount > 0) {
    warnings.push(
      `有 ${analysis.unmatchedCitations.length} 处正文著者-年引文未在文末参考文献中找到精确匹配，已原样保留供人工核对（如：${analysis.unmatchedCitations
        .slice(0, 3)
        .map((x) => x.raw)
        .join('、')}）`,
    )
  }
  if (analysis.uncitedRefs.length > 0 && convertedCount > 0) {
    warnings.push(`文末有 ${analysis.uncitedRefs.length} 条参考文献在正文中未检出对应引用，已顺延保留在参考文献列表末尾供核对`)
  }

  return {
    doc: anyBodyChanged ? { ...doc, parts: nextParts } : doc,
    analysis,
    convertedCount,
    filledBareYearCount,
    reorderedRefs,
    trailingPeriodsAdded,
    changes,
    warnings,
  }
}
