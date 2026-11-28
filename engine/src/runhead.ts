// 段首加粗短词同行接排起段（如 `\runhead{关键词}\quad 正文` / `**关键词：**正文`）的检测与无损升格。

import { type Block, type Doc, type Heading, type Inline, inlineText, normText, splitHeadingLabel } from './model.ts'
import type { Profile } from './profile.ts'
import { headingStyle, labelValues, type NumberingChange, toChineseNumeral } from './render/numbering.ts'

export interface RunInHit {
  blockId: string
  partId: string
  parentId?: string
  parentLevel?: 1 | 2 | 3 | 4
  targetLevel?: 2 | 3 | 4
  canPromote: boolean
  headText: string
  restPreview: string
  hasSeparator: boolean
  strippedPunct?: string
}

export interface RunInCluster {
  partId: string
  parentId?: string
  parentTitle?: string
  parentLevel?: 1 | 2 | 3 | 4
  targetLevel?: 2 | 3 | 4
  canPromote: boolean
  hits: RunInHit[]
}

export interface RunInDetection {
  hits: RunInHit[]
  clusters: RunInCluster[]
  promotableIds: string[]
}

const WS_ONLY_RE = /^[ \t\u00a0\u3000]+$/
const LEAD_WS_RE = /^[ \t\u00a0\u3000]+/
const TRAIL_WS_RE = /[ \t\u00a0\u3000]+$/
const HEAD_TRAIL_PUNCT_RE = /(?:[:：.。—–]+|-+)$/
const REST_LEAD_PUNCT_RE = /^(?:[:：.。]|[—–]{1,2}|--)/
const INTRA_SENTENCE_CONT_RE = /^[，,、；;）》」』】]/
const POST_STRIP_FORBIDDEN_LEAD_RE = /^[，,、；;。！!？?]/
const CLAUSE_CONNECTOR_START_RE = /^(?:但|但是|不过|然而|而且|并且|因为|所以|因此|如果|虽然|尽管|即使|哪怕|除非|只有|只要|或者|还是|也就是说|换句话说)/
const HAS_LETTER_OR_HAN_RE = /[A-Za-z\u3400-\u9fff]/
const FORBIDDEN_HEAD_PUNCT_RE = /[！？；!?;，,]/
const SENTENCE_END_IN_PARA_RE = /[。！？；;!?]/
const NO_SEP_PREDICATE_START_RE = /^(?:的|了|着|过|地|得|与|和|及|或|并|是|为|有|在|于|对|向|从|由|把|被|将|使|让|占|达|呈)/
const WITH_SEP_PARTICLE_START_RE = /^(?:的|了|着|过)[，。、；！？]/

/** 排除非小标题引导词（资料来源、注、说明、关键词、图表名、证明/解/答/例等）。 */
export function isExcludedRunInLead(headCore: string): boolean {
  const s = headCore.trim()
  if (!s) return true
  if (
    /^[（(【\[]?\s*(?:(?:资料|数据|图片?|文献|图表)?来源|(?:注|注释|说明|备注)\s*\d*|关键[词字]|证明|证毕|解|答|例\s*\d*|定理\s*[\d.]*|引理\s*[\d.]*|定义\s*[\d.]*|命题\s*[\d.]*|推论\s*[\d.]*|假设\s*[A-Za-z\d.]*)\s*[）)】\]]?$/i.test(
      s,
    )
  ) {
    return true
  }
  if (/^[（(【\[]?(?:续)?[图表]\s*[\dA-Za-z一二三四五六七八九十]/.test(s)) return true
  if (
    /^[（(【\[]?(?:key\s*-?\s*words?|source|notes?|remarks?|figure|fig\.?|table|tab\.?|proof|lemma|theorem|definition|proposition|corollary|example)\b/i.test(
      s,
    )
  ) {
    return true
  }
  return false
}

interface ParsedRunIn {
  headInlines: Inline[]
  restInlines: Inline[]
  headText: string
  restPreview: string
  hasSeparator: boolean
  strippedPunct?: string
}

function stripBoldFlag(x: Extract<Inline, { t: 'text' }>): Extract<Inline, { t: 'text' }> {
  const { b: _b, ...rest } = x
  return rest
}

function parseRunInParagraph(content: readonly Inline[]): ParsedRunIn | undefined {
  let idx = 0
  let firstSliceOffset = 0
  while (idx < content.length) {
    const item = content[idx]!
    if (item.t !== 'text') return undefined
    if (WS_ONLY_RE.test(item.text)) {
      idx++
      continue
    }
    const m = LEAD_WS_RE.exec(item.text)
    firstSliceOffset = m ? m[0].length : 0
    if (!item.b) return undefined
    break
  }
  if (idx >= content.length) return undefined

  const boldPieces: Extract<Inline, { t: 'text' }>[] = []
  while (idx < content.length) {
    const item = content[idx]!
    if (item.t === 'text' && item.b) {
      const text = boldPieces.length === 0 && firstSliceOffset > 0 ? item.text.slice(firstSliceOffset) : item.text
      if (text) boldPieces.push({ ...stripBoldFlag(item), text })
      idx++
      continue
    }
    break
  }
  if (!boldPieces.length || idx >= content.length) return undefined

  const tailRaw = content.slice(idx)
  // 若在紧随的可见正文前有硬换行，说明已独立成行，不算同行接排
  for (const t of tailRaw) {
    if (t.t === 'br') return undefined
    if ((t.t === 'text' && !WS_ONLY_RE.test(t.text) && t.text.length > 0) || t.t === 'cite') break
  }

  let hadBoldEndWs = false
  let strippedPunct = ''

  const trimBoldEndWs = () => {
    while (boldPieces.length > 0) {
      const last = boldPieces[boldPieces.length - 1]!
      const m = TRAIL_WS_RE.exec(last.text)
      if (!m) break
      hadBoldEndWs = true
      const nextText = last.text.slice(0, last.text.length - m[0].length)
      if (nextText) {
        boldPieces[boldPieces.length - 1] = { ...last, text: nextText }
        break
      }
      boldPieces.pop()
    }
  }

  trimBoldEndWs()
  if (!boldPieces.length) return undefined

  // 剥除粗体末尾可选引导标点（保留纯编号如 "1." 不剥）
  {
    const last = boldPieces[boldPieces.length - 1]!
    const m = HEAD_TRAIL_PUNCT_RE.exec(last.text)
    if (m) {
      const punct = m[0]
      const beforeAll = inlineText(boldPieces).slice(0, inlineText(boldPieces).length - punct.length)
      const isBareNumberDot = punct === '.' && /^\d+(?:\.\d+)*$/.test(beforeAll.trim())
      if (!isBareNumberDot) {
        strippedPunct += punct
        const nextText = last.text.slice(0, last.text.length - punct.length)
        if (nextText) boldPieces[boldPieces.length - 1] = { ...last, text: nextText }
        else boldPieces.pop()
        trimBoldEndWs()
      }
    }
  }
  if (!boldPieces.length) return undefined

  // 处理紧随其后的非粗体部分开头空白与单个引导标点
  const restInlines: Inline[] = tailRaw.map((x) => ({ ...x }))
  let hadRestStartWs = false
  const trimRestStartWs = () => {
    while (restInlines.length > 0) {
      const first = restInlines[0]!
      if (first.t !== 'text') break
      if (!first.text) {
        restInlines.shift()
        continue
      }
      const m = LEAD_WS_RE.exec(first.text)
      if (!m) break
      hadRestStartWs = true
      const nextText = first.text.slice(m[0].length)
      if (nextText) {
        restInlines[0] = { ...first, text: nextText }
        break
      }
      restInlines.shift()
    }
  }

  trimRestStartWs()
  if (!strippedPunct && restInlines.length > 0) {
    const first = restInlines[0]!
    if (first.t === 'text' && !first.b) {
      const m = REST_LEAD_PUNCT_RE.exec(first.text)
      if (m) {
        strippedPunct += m[0]
        const nextText = first.text.slice(m[0].length)
        if (nextText) restInlines[0] = { ...first, text: nextText }
        else restInlines.shift()
        trimRestStartWs()
      }
    }
  }
  if (!restInlines.length) return undefined

  // 校验粗体短词 headCore
  const headText = inlineText(boldPieces).trim()
  const normHead = normText(headText)
  const normHeadLen = [...normHead].length
  if (normHeadLen < 2 || normHeadLen > 18) return undefined
  if (!HAS_LETTER_OR_HAN_RE.test(headText)) return undefined
  if (FORBIDDEN_HEAD_PUNCT_RE.test(headText)) return undefined
  if (CLAUSE_CONNECTOR_START_RE.test(headText)) return undefined
  if (isExcludedRunInLead(headText)) return undefined

  // 校验紧随其后的非粗体正文 rest
  const hasNonBoldContent = restInlines.some((x) => (x.t === 'text' && !x.b && normText(x.text).length > 0) || x.t === 'cite')
  if (!hasNonBoldContent) return undefined

  const restText = inlineText(restInlines)
  const normRest = normText(restText)
  const normRestLen = [...normRest].length
  if (normRestLen < 12) return undefined
  if (!SENTENCE_END_IN_PARA_RE.test(restText) && normRestLen < 24) return undefined

  const hasSeparator = Boolean(hadBoldEndWs || hadRestStartWs || strippedPunct)
  const restTrimmed = restText.trimStart()
  if (INTRA_SENTENCE_CONT_RE.test(restTrimmed) || POST_STRIP_FORBIDDEN_LEAD_RE.test(restTrimmed)) {
    return undefined
  }
  if (!hasSeparator) {
    if (!normRest.startsWith(normHead) && NO_SEP_PREDICATE_START_RE.test(restTrimmed)) {
      return undefined
    }
  } else if (WITH_SEP_PARTICLE_START_RE.test(restTrimmed)) {
    return undefined
  }

  const cleanRest = restTrimmed.replace(/\s+/g, ' ')
  const restPreview = [...cleanRest].slice(0, 24).join('')
  return {
    headInlines: boldPieces,
    restInlines,
    headText,
    restPreview,
    hasSeparator,
    ...(strippedPunct ? { strippedPunct } : {}),
  }
}

function headingDisplayTitle(h: Heading): string {
  const body = inlineText(h.content).trim()
  const label = h.label?.trim() ?? ''
  if (label && body) return `${label} ${body}`
  return label || body
}

interface CandidateGroup {
  key: string
  partId: string
  parentId?: string
  parentTitle?: string
  parentLevel?: 1 | 2 | 3 | 4
  candidates: RunInHit[]
}

export function detectRunInHeadings(doc: Doc): RunInDetection {
  const groups: CandidateGroup[] = []
  const groupMap = new Map<string, CandidateGroup>()

  for (const part of doc.parts) {
    if (part.kind !== 'chapter') continue
    let parent: Heading | undefined
    for (const block of part.blocks) {
      if (block.kind === 'heading') {
        parent = block
        continue
      }
      if (block.kind !== 'paragraph' || block.role !== 'body') continue
      const parsed = parseRunInParagraph(block.content)
      if (!parsed) continue
      const parentLevel = parent?.level
      const targetLevel: 2 | 3 | 4 | undefined =
        parentLevel === undefined ? 2 : parentLevel < 4 ? ((parentLevel + 1) as 2 | 3 | 4) : undefined
      const canPromote = targetLevel !== undefined
      const key = `${part.id}:${parent?.id ?? 'root'}`
      let grp = groupMap.get(key)
      if (!grp) {
        const parentTitle = parent ? headingDisplayTitle(parent) : undefined
        grp = {
          key,
          partId: part.id,
          ...(parent ? { parentId: parent.id, parentLevel: parent.level } : {}),
          ...(parentTitle ? { parentTitle } : {}),
          candidates: [],
        }
        groupMap.set(key, grp)
        groups.push(grp)
      }
      grp.candidates.push({
        blockId: block.id,
        partId: part.id,
        ...(parent ? { parentId: parent.id, parentLevel: parent.level } : {}),
        ...(targetLevel ? { targetLevel } : {}),
        canPromote,
        headText: parsed.headText,
        restPreview: parsed.restPreview,
        hasSeparator: parsed.hasSeparator,
        ...(parsed.strippedPunct ? { strippedPunct: parsed.strippedPunct } : {}),
      })
    }
  }

  const totalWithSep = groups.reduce((acc, g) => acc + g.candidates.filter((c) => c.hasSeparator).length, 0)
  const clusters: RunInCluster[] = []
  for (const g of groups) {
    // 禁止无分隔符的强调句搭同节带冒号/空格分隔小标题的便车；仅允许各自同构聚类（保留纯无分隔符的规范同簇，如“角色设定/环境与感知/调度与恢复”）
    const withSep = g.candidates.filter((c) => c.hasSeparator)
    const noSep = g.candidates.filter((c) => !c.hasSeparator)
    const keepWithSep = withSep.length >= 2 || (totalWithSep >= 3 && withSep.length >= 1)
    const keepNoSep = noSep.length >= 2
    const selected = g.candidates.filter((c) => (c.hasSeparator ? keepWithSep : keepNoSep))
    if (!selected.length) continue
    const targetLevel: 2 | 3 | 4 | undefined =
      g.parentLevel === undefined ? 2 : g.parentLevel < 4 ? ((g.parentLevel + 1) as 2 | 3 | 4) : undefined
    const canPromote = targetLevel !== undefined
    clusters.push({
      partId: g.partId,
      ...(g.parentId ? { parentId: g.parentId } : {}),
      ...(g.parentTitle ? { parentTitle: g.parentTitle } : {}),
      ...(g.parentLevel ? { parentLevel: g.parentLevel } : {}),
      ...(targetLevel ? { targetLevel } : {}),
      canPromote,
      hits: selected,
    })
  }

  const hits = clusters.flatMap((c) => c.hits)
  const promotableIds = hits.filter((h) => h.canPromote).map((h) => h.blockId)
  return { hits, clusters, promotableIds }
}

type ParentNumScheme =
  | { kind: 'decimal'; prefix: number[]; sep: '.' | '．' }
  | { kind: 'alphanum'; rawPrefix: string; sep: '.' | '．' }
  | { kind: 'cn-dun' } // 一、 -> （一）
  | { kind: 'cn-paren'; fullWidth: boolean } // （一） -> 1、
  | { kind: 'arabic-dun' } // 1、 / 1. -> （1）
  | { kind: 'arabic-paren'; fullWidth: boolean }

function detectHeadingScheme(
  parent: Heading | undefined,
  counts: readonly number[],
  chapterUsesDecimal: boolean,
): ParentNumScheme {
  const label = parent?.label?.replace(/[\s\u3000]+/g, '') ?? ''
  if (label) {
    const alphanum = /^(\d{1,2}([.．])[A-Z](?:[.．]\d+)*)$/.exec(label)
    if (alphanum) {
      return { kind: 'alphanum', rawPrefix: alphanum[1]!, sep: alphanum[2] === '．' ? '．' : '.' }
    }
    const dotted = /^(\d+(?:([.．])\d+)+)/.exec(label)
    if (dotted) {
      const sep: '.' | '．' = dotted[2] === '．' ? '．' : '.'
      return { kind: 'decimal', prefix: dotted[1]!.split(/[.．]/).map(Number), sep }
    }
    if (/^[一二三四五六七八九十百零〇两]+[、.．]$/.test(label)) return { kind: 'cn-dun' }
    const cnParen = /^([（(])[一二三四五六七八九十百零〇两]+[）)]$/.exec(label)
    if (cnParen) return { kind: 'cn-paren', fullWidth: cnParen[1] === '（' }
    if (/^\d+[、.．)]$/.test(label) && (parent?.level ?? 1) >= 2) return { kind: 'arabic-dun' }
    const arParen = /^([（(])\d+[）)]$/.exec(label)
    if (arParen) return { kind: 'arabic-paren', fullWidth: arParen[1] === '（' }
    if (/^第[一二三四五六七八九十百零〇两\d]+章|^chapter\d+/i.test(label) || /^\d+$/.test(label)) {
      if (chapterUsesDecimal) return { kind: 'decimal', prefix: [counts[1] || 1], sep: '.' }
      return { kind: 'cn-dun' }
    }
  }
  const lv = parent?.level ?? 1
  return { kind: 'decimal', prefix: counts.slice(1, lv + 1).map((n) => n || 1), sep: '.' }
}

function formatFallbackLabel(scheme: ParentNumScheme, counts: readonly number[], targetLevel: 2 | 3 | 4): string {
  const idx = counts[targetLevel] || 1
  switch (scheme.kind) {
    case 'alphanum':
      return `${scheme.rawPrefix}${scheme.sep}${idx}`
    case 'decimal': {
      const base = scheme.prefix.length === targetLevel - 1 ? scheme.prefix : counts.slice(1, targetLevel).map((n) => n || 1)
      return [...base, idx].join(scheme.sep)
    }
    case 'cn-dun':
      return `（${toChineseNumeral(idx)}）`
    case 'cn-paren':
      return `${idx}、`
    case 'arabic-dun':
      return `（${idx}）`
    case 'arabic-paren':
      return [...counts.slice(1, targetLevel).map((n) => n || 1), idx].join('.')
  }
}

export function promoteRunInHeadings(
  doc: Doc,
  profile?: Profile,
  opts?: { blockIds?: ReadonlySet<string> },
): { doc: Doc; promoted: RunInHit[]; changes: NumberingChange[] } {
  const detection = detectRunInHeadings(doc)
  const allowIds = new Set(
    detection.hits.filter((h) => h.canPromote && (!opts?.blockIds || opts.blockIds.has(h.blockId))).map((h) => h.blockId),
  )
  if (!allowIds.size) return { doc, promoted: [], changes: [] }

  const hitByBlockId = new Map(detection.hits.map((h) => [h.blockId, h]))
  const existingIds = new Set<string>()
  for (const p of doc.parts) {
    for (const b of p.blocks) existingIds.add(b.id)
    for (const f of p.footnotes) existingIds.add(f.id)
  }

  // 检查全书是否有十进制多级标题（用于当章只有章标题“第一章”而无二三级标题时定默认风格）
  const docHasChineseSec = doc.parts.some(
    (p) =>
      p.kind === 'chapter' &&
      p.blocks.some((b) => b.kind === 'heading' && b.level === 2 && /^[一二三四五六七八九十]+[、.．]/.test((b.label ?? '').trim())),
  )

  const profileStyles = profile
    ? ([undefined, headingStyle(profile, 1), headingStyle(profile, 2), headingStyle(profile, 3), headingStyle(profile, 4)] as const)
    : undefined

  const promoted: RunInHit[] = []
  const changes: NumberingChange[] = []
  const counts = [0, 0, 0, 0, 0]
  let anyChanged = false

  const nextParts = doc.parts.map((part) => {
    if (part.kind !== 'chapter') return part
    const chapterHasDecimalSub = part.blocks.some(
      (b) => b.kind === 'heading' && b.level >= 2 && /^\d+[.．]\d+/.test((b.label ?? '').trim()),
    )
    const chapterHasChineseSub = part.blocks.some(
      (b) => b.kind === 'heading' && b.level >= 2 && /^[一二三四五六七八九十]+[、.．]|^[（(][一二三四五六七八九十]+[）)]/.test((b.label ?? '').trim()),
    )
    const chapterUsesDecimal = chapterHasDecimalSub || (!chapterHasChineseSub && !docHasChineseSec)

    let parent: Heading | undefined
    let partChanged = false
    const nextBlocks: Block[] = []

    for (const block of part.blocks) {
      if (block.kind === 'heading') {
        parent = block
        const lv = block.level
        const raw = labelValues(block.label)
        if (raw?.length) {
          const path = raw.length < lv ? [...counts.slice(1, lv - raw.length + 1), ...raw] : raw.slice(0, lv)
          for (let k = 1; k <= 4; k++) if (k <= path.length) counts[k] = path[k - 1]!
          for (let k = lv + 1; k <= 4; k++) counts[k] = 0
        } else {
          counts[lv] = (counts[lv] ?? 0) + 1
          for (let k = lv + 1; k <= 4; k++) counts[k] = 0
        }
        nextBlocks.push(block)
        continue
      }

      if (block.kind !== 'paragraph' || block.role !== 'body' || !allowIds.has(block.id)) {
        nextBlocks.push(block)
        continue
      }

      const hit = hitByBlockId.get(block.id)
      const parsed = hit?.targetLevel ? parseRunInParagraph(block.content) : undefined
      if (!hit || !hit.targetLevel || !parsed) {
        nextBlocks.push(block)
        continue
      }

      const targetLevel = hit.targetLevel
      // 若章内此前还没有一级标题，确保章号至少为 1
      if (counts[1] === 0) counts[1] = 1
      for (let k = 2; k < targetLevel; k++) if (counts[k] === 0) counts[k] = 1

      let headingId = `${block.id}~rh`
      let suffix = 2
      while (existingIds.has(headingId)) headingId = `${block.id}~rh${suffix++}`
      existingIds.add(headingId)

      const ownSplit = splitHeadingLabel(parsed.headInlines)
      const hasOwnLabel = Boolean(ownSplit.label && normText(inlineText(ownSplit.content)).length > 0)
      let label: string
      let headContent: Inline[]

      if (hasOwnLabel) {
        label = ownSplit.label!
        headContent = ownSplit.content
        const raw = labelValues(label)
        if (raw?.length) {
          const path = raw.length < targetLevel ? [...counts.slice(1, targetLevel - raw.length + 1), ...raw] : raw.slice(0, targetLevel)
          for (let k = 1; k <= 4; k++) if (k <= path.length) counts[k] = path[k - 1]!
          for (let k = targetLevel + 1; k <= 4; k++) counts[k] = 0
        } else {
          counts[targetLevel] = (counts[targetLevel] ?? 0) + 1
          for (let k = targetLevel + 1; k <= 4; k++) counts[k] = 0
        }
      } else {
        counts[targetLevel] = (counts[targetLevel] ?? 0) + 1
        for (let k = targetLevel + 1; k <= 4; k++) counts[k] = 0
        headContent = parsed.headInlines
        const pStyle = profileStyles?.[targetLevel]
        if (pStyle) {
          const vals = targetLevel > 1 && pStyle.depth === 1 ? [counts[targetLevel]!] : counts.slice(1, targetLevel + 1)
          label = pStyle.format(vals)
        } else {
          const scheme = detectHeadingScheme(parent, counts, chapterUsesDecimal)
          label = formatFallbackLabel(scheme, counts, targetLevel)
        }
        changes.push({
          kind: 'heading-number',
          id: headingId,
          from: '',
          to: label,
          reason: '段首加粗引题升格为次级标题并补齐连续编号',
        })
      }

      if (parsed.strippedPunct) {
        changes.push({
          kind: 'runhead-punct',
          id: block.id,
          from: parsed.strippedPunct,
          to: '',
          reason: '段首加粗引题升格为次级标题时去掉引导标点',
        })
      }

      nextBlocks.push(
        {
          kind: 'heading',
          id: headingId,
          level: targetLevel,
          ...(label ? { label } : {}),
          content: headContent,
        },
        {
          kind: 'paragraph',
          id: block.id,
          role: 'body',
          content: parsed.restInlines,
        },
      )
      promoted.push(hit)
      partChanged = true
    }

    if (!partChanged) return part
    anyChanged = true
    return { ...part, blocks: nextBlocks }
  })

  return {
    doc: anyChanged ? { ...doc, parts: nextParts } : doc,
    promoted,
    changes,
  }
}
