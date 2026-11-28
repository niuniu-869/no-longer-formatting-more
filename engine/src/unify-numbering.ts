// 混合标题编号（如 1. + 5.A + 5.B.2.1）与图表编号（如 表 3.B.1 / 表 2）的受控统一与正文交叉引用联动改写。
//
// 原则：
//   - 仅处理正文各章（chapter），绝不改动附录（appendix）里的合法字母编号（如“附录 A”“表 A.1”）。
//   - 标题编号按目标档案的 headingStyle 连续重编（保留标题正文一字不改）；
//   - 图表题注编号按目标档案（或分章默认“表 1.1”“图 1.1”）连续重编；
//   - 同步联动改写正文、列表、表注、图注、脚注中对应的交叉引用（如“见表 3.B.1”→“见表 3.1”，“第 5.A 节”→“第 5.1 节”）；
//   - 若紧挨着无表题表格之前的段落是短表题句（无句号、长度<=48字、以“表 N”开头），可选一并升格为正式表题。

import { type Block, type Doc, type Heading, type Inline, inlineText, type Part, type Table } from './model.ts'
import { findItem, type Profile } from './profile.ts'
import { headingStyle, labelValues, type NumberingChange, toChineseNumeral } from './render/numbering.ts'

export interface HeadingRemap {
  blockId: string
  level: 1 | 2 | 3 | 4
  from: string
  to: string
  titlePreview: string
}

export interface CaptionRemap {
  kind: 'table' | 'figure'
  blockId: string
  fromNum: string
  toNum: string
  fromPrefix: string
  toPrefix: string
  preview: string
}

export interface PromotableCaption {
  paraId: string
  tableId: string
  text: string
}

export interface NumberingMixDetection {
  /** 是否存在需要受控统一的混合/非规范编号。 */
  hasMix: boolean
  /** 存在字母混编标题（如 5.A、5.B.1）的数量。 */
  alphaHeadingCount: number
  /** 存在字母混编或跨规范图表编号的数量。 */
  captionIssueCount: number
  headingRemaps: HeadingRemap[]
  captionRemaps: CaptionRemap[]
  promotableCaptions: PromotableCaption[]
  reasons: string[]
}

export interface UnifyNumberingOptions {
  /** 是否同时把紧挨无表题表格前的短“表 N …”段落升格为表题（默认 true）。 */
  promoteAdjacentTableCaptions?: boolean
}

export interface UnifyNumberingResult {
  doc: Doc
  detection: NumberingMixDetection
  changes: NumberingChange[]
  crossRefCount: number
  promotedCaptionCount: number
}

const ALPHA_HEADING_RE = /^\d{1,2}[.．][A-Z](?:[.．]\d+)*$/
const CAPTION_HEAD_RE = /^(表|图)([\s\u3000]*)((?:[A-Z]\d*|\d+)(?:[.．\-－—][A-Za-z0-9]+)*)(?=[\s\u3000:：.。、]|$|[\u4e00-\u9fff])/

interface CaptionStyle {
  byChapter: boolean
  sep: '.' | '-'
  spaceAfterPrefix: string
}

function resolveCaptionStyle(profile: Profile, kind: 'table' | 'figure', chapterCount: number): CaptionStyle {
  const part = kind === 'table' ? '表题' : '图题'
  const altPart = kind === 'table' ? '表格' : '图'
  const it =
    findItem(profile, part, '编号格式') ??
    findItem(profile, altPart, '编号格式') ??
    findItem(profile, part, '其他')
  const raw = `${typeof it?.value === 'string' ? it.value : ''} ${it?.say ?? ''}`.trim()
  if (raw) {
    const mDash = /[图表](\s*)\d+\s*[-－—]\s*\d+/.exec(raw)
    if (mDash) return { byChapter: true, sep: '-', spaceAfterPrefix: mDash[1] ? ' ' : '' }
    const mDot = /[图表](\s*)\d+\s*[.．]\s*\d+/.exec(raw)
    if (mDot) return { byChapter: true, sep: '.', spaceAfterPrefix: mDot[1] ? ' ' : '' }
    if (/按章|分章|章序/.test(raw)) return { byChapter: true, sep: /[-－—]/.test(raw) ? '-' : '.', spaceAfterPrefix: ' ' }
    if (/全文(?:统一|连续)|通排|连续编号/.test(raw)) return { byChapter: false, sep: '.', spaceAfterPrefix: ' ' }
  }
  return { byChapter: chapterCount >= 2, sep: '.', spaceAfterPrefix: ' ' }
}

function fallbackHeadingFormat(level: 1 | 2 | 3 | 4, values: readonly number[]): string {
  const c1 = values[0] ?? 1
  if (level === 1) return `第${toChineseNumeral(c1)}章`
  return values.slice(0, level).join('.')
}

function headingKindTag(label: string): string {
  const s = label.replace(/[\s\u3000]+/g, '')
  if (/^第[一二三四五六七八九十百零〇\d]+章$/.test(s)) return 'chapter-cn'
  if (/^chapter\d+$/i.test(s)) return 'chapter-en'
  if (ALPHA_HEADING_RE.test(s)) return 'alphanum'
  if (/^\d+(?:[.．]\d+)+$/.test(s)) return 'dotted'
  if (/^\d+[.．、]?$/.test(s)) return 'arabic-single'
  if (/^[一二三四五六七八九十百零〇]+[、.．]?$/.test(s)) return 'cn-single'
  if (/^[（(][一二三四五六七八九十百零〇\d]+[）)]$/.test(s)) return 'wrapped'
  return 'other'
}

function isShortTableCaptionCandidate(block: Block, nextBlock: Block | undefined): boolean {
  if (block.kind !== 'paragraph' || block.role !== 'body') return false
  if (!nextBlock || nextBlock.kind !== 'table' || nextBlock.caption) return false
  const text = inlineText(block.content).trim()
  if (!text || text.length > 48 || /[。！？；!?]/.test(text)) return false
  const m = CAPTION_HEAD_RE.exec(text)
  if (!m || m[1] !== '表') return false
  // 排除完整主谓叙述句（如“表 2 报告了……”“表 3 展示了……”）
  const tail = text.slice(m[0].length).trim()
  if (/^(?:报告了|展示了|给出了|列示了|汇总了|呈现了|反映了|比较了|检验了|统计了|显示|表明|说明)/.test(tail)) return false
  return true
}

function parseCaptionPrefix(inlines: readonly Inline[]): { prefix: '表' | '图'; num: string; fullMatchLen: number; space: string } | undefined {
  const text = inlineText(inlines).trimStart()
  const m = CAPTION_HEAD_RE.exec(text)
  if (!m) return undefined
  return {
    prefix: m[1] as '表' | '图',
    space: m[2] ?? '',
    num: m[3]!,
    fullMatchLen: m[0].length,
  }
}

function replaceCaptionPrefix(inlines: readonly Inline[], oldPrefixLen: number, replacement: string): Inline[] {
  // 在第一个可见文本节点前导空白之后替换 oldPrefixLen 个字符，保留后续所有 inline 样式
  let remainingSkip = 0
  const full = inlineText(inlines)
  const leadWs = /^[\s\u3000]*/.exec(full)?.[0].length ?? 0
  const cutEnd = leadWs + oldPrefixLen
  let pos = 0
  let inserted = false
  const out: Inline[] = []
  for (const node of inlines) {
    if (node.t !== 'text') {
      out.push(node)
      continue
    }
    const start = pos
    const end = pos + node.text.length
    pos = end
    if (end <= leadWs) {
      out.push(node)
      continue
    }
    if (start >= cutEnd) {
      out.push(node)
      continue
    }
    const before = start < leadWs ? node.text.slice(0, leadWs - start) : ''
    const after = end > cutEnd ? node.text.slice(cutEnd - start) : ''
    const piece = `${before}${!inserted ? replacement : ''}${after}`
    inserted = true
    remainingSkip += 1
    if (piece) out.push({ ...node, text: piece })
  }
  if (!inserted && remainingSkip === 0) {
    out.unshift({ t: 'text', text: replacement })
  }
  return out
}

/** 扫描文档中正文各章的混合标题编号、异构/字母图表编号与可升格短表题（不改文档）。 */
export function detectNumberingMix(doc: Doc, profile: Profile): NumberingMixDetection {
  const chapters = doc.parts.filter((p) => p.kind === 'chapter')
  const chapterCount = chapters.length
  const hStyles = [undefined, headingStyle(profile, 1), headingStyle(profile, 2), headingStyle(profile, 3), headingStyle(profile, 4)] as const
  const tableStyle = resolveCaptionStyle(profile, 'table', chapterCount)
  const figureStyle = resolveCaptionStyle(profile, 'figure', chapterCount)

  const headingRemaps: HeadingRemap[] = []
  const captionRemaps: CaptionRemap[] = []
  const promotableCaptions: PromotableCaption[] = []
  const levelKinds = new Map<number, Set<string>>()
  let alphaHeadingCount = 0
  let alphaCaptionCount = 0
  let nonChapterAlignedCaptionCount = 0

  let chapterSeq = 0
  let globalTableSeq = 0
  let globalFigureSeq = 0

  for (const part of doc.parts) {
    if (part.kind !== 'chapter') continue
    chapterSeq += 1
    const firstH = part.blocks.find((b): b is Heading => b.kind === 'heading' && b.level === 1)
    const rawChapVal = labelValues(firstH?.label)?.[0]
    const chapNum = rawChapVal && rawChapVal >= 1 && rawChapVal <= 50 ? rawChapVal : chapterSeq
    const counts = [0, chapNum, 0, 0, 0]
    let chapTableSeq = 0
    let chapFigureSeq = 0

    for (let bi = 0; bi < part.blocks.length; bi++) {
      const block = part.blocks[bi]!
      const nextBlock = part.blocks[bi + 1]

      if (isShortTableCaptionCandidate(block, nextBlock)) {
        promotableCaptions.push({
          paraId: block.id,
          tableId: nextBlock!.id,
          text: inlineText((block as Extract<Block, { kind: 'paragraph' }>).content).trim(),
        })
      }

      if (block.kind === 'heading') {
        const lv = block.level
        const from = block.label?.trim() ?? ''
        if (from) {
          const compact = from.replace(/[\s\u3000]+/g, '')
          if (ALPHA_HEADING_RE.test(compact)) alphaHeadingCount += 1
          const tag = headingKindTag(compact)
          if (!levelKinds.has(lv)) levelKinds.set(lv, new Set())
          levelKinds.get(lv)!.add(tag)
        }
        if (lv === 1) {
          counts[1] = chapNum
          counts[2] = 0
          counts[3] = 0
          counts[4] = 0
        } else {
          counts[lv] = (counts[lv] ?? 0) + 1
          for (let k = lv + 1; k <= 4; k++) counts[k] = 0
        }
        if (!from) continue
        const values = counts.slice(1, lv + 1)
        const targetStyle = hStyles[lv]
        const to = targetStyle ? targetStyle.format(values) : fallbackHeadingFormat(lv, values)
        if (from !== to) {
          headingRemaps.push({
            blockId: block.id,
            level: lv,
            from,
            to,
            titlePreview: inlineText(block.content).trim().slice(0, 32),
          })
        }
        continue
      }

      const inspectCaption = (kind: 'table' | 'figure', capId: string, content: readonly Inline[]) => {
        const parsed = parseCaptionPrefix(content)
        if (!parsed) return
        if (kind === 'table') {
          chapTableSeq += 1
          globalTableSeq += 1
        } else {
          chapFigureSeq += 1
          globalFigureSeq += 1
        }
        const st = kind === 'table' ? tableStyle : figureStyle
        const seq = kind === 'table' ? (st.byChapter ? chapTableSeq : globalTableSeq) : st.byChapter ? chapFigureSeq : globalFigureSeq
        const toNum = st.byChapter ? `${chapNum}${st.sep}${seq}` : String(seq)
        const fromPrefix = `${parsed.prefix}${parsed.space}${parsed.num}`
        const toPrefix = `${parsed.prefix}${st.spaceAfterPrefix}${toNum}`
        if (/[A-Za-z]/.test(parsed.num)) alphaCaptionCount += 1
        if (parsed.num !== toNum) {
          nonChapterAlignedCaptionCount += 1
          captionRemaps.push({
            kind,
            blockId: capId,
            fromNum: parsed.num,
            toNum,
            fromPrefix,
            toPrefix,
            preview: inlineText(content).trim().slice(0, 40),
          })
        }
      }

      if (block.kind === 'table' && block.caption) {
        inspectCaption('table', block.caption.id, block.caption.content)
      } else if (block.kind === 'figure' && block.caption) {
        inspectCaption('figure', block.caption.id, block.caption.content)
      } else if (block.kind === 'paragraph' && block.role === 'table-caption') {
        inspectCaption('table', block.id, block.content)
      } else if (block.kind === 'paragraph' && block.role === 'figure-caption') {
        inspectCaption('figure', block.id, block.content)
      }
    }
  }

  const mixedLevels = [...levelKinds.entries()].filter(([, set]) => set.size > 1).map(([lv]) => lv)
  const reasons: string[] = []
  if (alphaHeadingCount > 0) reasons.push(`正文有 ${alphaHeadingCount} 处含字母混编的标题编号（如 5.A / 5.B.1）`)
  if (mixedLevels.length > 0) reasons.push(`第 ${mixedLevels.join('、')} 级标题混用了多种编号写法`)
  if (alphaCaptionCount > 0) reasons.push(`图表题注有 ${alphaCaptionCount} 处含字母编号（如 表 3.B.1）`)
  if (nonChapterAlignedCaptionCount > 0 && alphaCaptionCount === 0 && captionRemaps.length > 0) {
    reasons.push(`有 ${captionRemaps.length} 处图表编号与目标规范的章节编号体例不一致`)
  }
  if (promotableCaptions.length > 0) reasons.push(`有 ${promotableCaptions.length} 处紧邻表格的短表题段落未绑定为正式表题`)

  const captionIssueCount = captionRemaps.length
  const hasMix =
    alphaHeadingCount > 0 ||
    mixedLevels.length > 0 ||
    alphaCaptionCount > 0 ||
    (nonChapterAlignedCaptionCount > 0 && captionRemaps.length >= 2) ||
    promotableCaptions.length > 0

  return {
    hasMix,
    alphaHeadingCount,
    captionIssueCount,
    headingRemaps,
    captionRemaps,
    promotableCaptions,
    reasons,
  }
}

const escReg = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function rewriteCrossRefsInText(
  text: string,
  tableMap: ReadonlyMap<string, string>,
  figureMap: ReadonlyMap<string, string>,
  headingMap: ReadonlyMap<string, string>,
): { text: string; hits: { from: string; to: string }[] } {
  let out = text
  const hits: { from: string; to: string }[] = []

  const replaceKind = (prefix: '表' | '图', map: ReadonlyMap<string, string>) => {
    if (!map.size) return
    const keys = [...map.keys()].sort((a, b) => b.length - a.length)
    const rx = new RegExp(`(${prefix}[\\s\\u3000]*)(${keys.map(escReg).join('|')})(?![A-Za-z0-9.．\\-])`, 'g')
    out = out.replace(rx, (full, pre: string, oldNum: string) => {
      const nextNum = map.get(oldNum)
      if (!nextNum || nextNum === oldNum) return full
      const next = `${pre}${nextNum}`
      hits.push({ from: full, to: next })
      return next
    })
  }

  replaceKind('表', tableMap)
  replaceKind('图', figureMap)

  if (headingMap.size > 0) {
    // 1) 含字母的混合节号（如 5.A、5.B.1、5.C）特征唯一，正文中常无“第/节”前缀单独出现（如“汇总 5.B.1 – 5.B.3”“5.A 政策结构轴”），可直接按词边界联动替换（避开“表/图”前缀）
    const alphaKeys = [...headingMap.keys()]
      .filter((k) => ALPHA_HEADING_RE.test(k.replace(/[\s\u3000]+/g, '')))
      .sort((a, b) => b.length - a.length)
    if (alphaKeys.length > 0) {
      const alphaAlt = alphaKeys.map(escReg).join('|')
      const alphaRx = new RegExp(`(?<![A-Za-z0-9.．表图])(${alphaAlt})(?![A-Za-z0-9.．])`, 'g')
      out = out.replace(alphaRx, (full, key: string) => {
        const nextVal = headingMap.get(key)
        if (!nextVal || nextVal === key) return full
        hits.push({ from: full, to: nextVal })
        return nextVal
      })
    }

    // 2) 纯数字多级节号（如 1.1、2.3）仅在明确节号语境（第…/§…/Section…/…节）下联动替换，避免误伤正文普通小数
    const dottedNumericKeys = [...headingMap.keys()]
      .filter((k) => !ALPHA_HEADING_RE.test(k.replace(/[\s\u3000]+/g, '')) && /[.．]/.test(k))
      .sort((a, b) => b.length - a.length)
    if (dottedNumericKeys.length > 0) {
      const alt = dottedNumericKeys.map(escReg).join('|')
      const rx = new RegExp(
        `((?:第[\\s\\u3000]*|§[\\s\\u3000]*|(?:Section|Sec\\.)[\\s]+))(${alt})(?![A-Za-z0-9.．])|(?<![A-Za-z0-9.．])(${alt})([\\s\\u3000]*(?:小节|节|条|部分))`,
        'gi',
      )
      out = out.replace(rx, (full, p1?: string, k1?: string, k2?: string, s2?: string) => {
        const key = k1 ?? k2
        if (!key) return full
        const nextVal = headingMap.get(key)
        if (!nextVal || nextVal === key) return full
        const next = k1 ? `${p1 ?? ''}${nextVal}` : `${nextVal}${s2 ?? ''}`
        hits.push({ from: full, to: next })
        return next
      })
    }
  }

  return { text: out, hits }
}

/** 受控统一文档中的混合标题编号、图表编号，并联动同步正文交叉引用。 */
export function unifyDocumentNumbering(
  doc: Doc,
  profile: Profile,
  opts: UnifyNumberingOptions = {},
): UnifyNumberingResult {
  const promoteAdjacent = opts.promoteAdjacentTableCaptions !== false
  let workingDoc = doc
  let promotedCaptionCount = 0
  const changes: NumberingChange[] = []

  // 先处理紧邻无表题表格的短表题段落升格，确保其参与后续统一编号
  const preDetect = detectNumberingMix(workingDoc, profile)
  if (promoteAdjacent && preDetect.promotableCaptions.length > 0) {
    const promoteByPara = new Map(preDetect.promotableCaptions.map((x) => [x.paraId, x]))
    const nextParts = workingDoc.parts.map((part) => {
      if (part.kind !== 'chapter') return part
      const nextBlocks: Block[] = []
      for (let i = 0; i < part.blocks.length; i++) {
        const b = part.blocks[i]!
        const hit = promoteByPara.get(b.id)
        const nextB = part.blocks[i + 1]
        if (hit && b.kind === 'paragraph' && nextB?.kind === 'table' && nextB.id === hit.tableId && !nextB.caption) {
          const promotedTable: Table = {
            ...nextB,
            caption: { id: b.id, content: b.content },
          }
          nextBlocks.push(promotedTable)
          promotedCaptionCount += 1
          changes.push({
            kind: 'caption-number',
            id: b.id,
            from: hit.text,
            to: hit.text,
            reason: '紧邻无表题表格的短表题段落已绑定为正式表题',
          })
          i += 1
          continue
        }
        nextBlocks.push(b)
      }
      return { ...part, blocks: nextBlocks }
    })
    workingDoc = { ...workingDoc, parts: nextParts }
  }

  const detection = detectNumberingMix(workingDoc, profile)
  if (!detection.headingRemaps.length && !detection.captionRemaps.length && promotedCaptionCount === 0) {
    return { doc: workingDoc, detection, changes, crossRefCount: 0, promotedCaptionCount }
  }

  const headingByBlock = new Map(detection.headingRemaps.map((r) => [r.blockId, r]))
  const captionByBlock = new Map(detection.captionRemaps.map((r) => [r.blockId, r]))

  // 交叉引用映射表（仅当旧编号映射目标唯一时启用，防止多章都叫“表 1”导致张冠李戴）
  const buildUniqueMap = (pairs: readonly [string, string][]): Map<string, string> => {
    const multi = new Map<string, Set<string>>()
    for (const [from, to] of pairs) {
      if (from === to) continue
      if (!multi.has(from)) multi.set(from, new Set())
      multi.get(from)!.add(to)
    }
    const unique = new Map<string, string>()
    for (const [k, set] of multi) {
      if (set.size === 1) unique.set(k, [...set][0]!)
    }
    return unique
  }

  const tableRefMap = buildUniqueMap(detection.captionRemaps.filter((c) => c.kind === 'table').map((c) => [c.fromNum, c.toNum]))
  const figureRefMap = buildUniqueMap(detection.captionRemaps.filter((c) => c.kind === 'figure').map((c) => [c.fromNum, c.toNum]))
  const headingRefMap = buildUniqueMap(detection.headingRemaps.map((h) => [h.from, h.to]))

  let crossRefCount = 0

  const rewriteInlines = (blockId: string, inlines: readonly Inline[]): Inline[] => {
    let changed = false
    const next = inlines.map((node) => {
      if (node.t !== 'text') return node
      const r = rewriteCrossRefsInText(node.text, tableRefMap, figureRefMap, headingRefMap)
      if (r.text === node.text) return node
      changed = true
      for (const h of r.hits) {
        crossRefCount += 1
        changes.push({
          kind: 'cross-ref',
          id: blockId,
          from: h.from,
          to: h.to,
          reason: '标题或图表编号统一后联动同步正文交叉引用',
        })
      }
      return { ...node, text: r.text }
    })
    return changed ? next : [...inlines]
  }

  const nextParts: Part[] = workingDoc.parts.map((part) => {
    let partChanged = false
    const isChapter = part.kind === 'chapter'
    const blocks = part.blocks.map((block): Block => {
      if (isChapter && block.kind === 'heading') {
        const remap = headingByBlock.get(block.id)
        if (remap) {
          partChanged = true
          changes.push({
            kind: 'heading-number',
            id: block.id,
            from: remap.from,
            to: remap.to,
            reason: '混合标题编号统一为目标规范的连续编号体例，标题正文不变',
          })
          return { ...block, label: remap.to }
        }
        return block
      }

      if (block.kind === 'table') {
        let bChanged = false
        let caption = block.caption
        if (isChapter && caption) {
          const remap = captionByBlock.get(caption.id)
          const parsed = remap ? parseCaptionPrefix(caption.content) : undefined
          if (remap && parsed) {
            caption = {
              ...caption,
              content: replaceCaptionPrefix(caption.content, parsed.fullMatchLen, remap.toPrefix),
            }
            bChanged = true
            changes.push({
              kind: 'caption-number',
              id: caption.id,
              from: remap.fromPrefix,
              to: remap.toPrefix,
              reason: '表题编号统一为目标规范的编号体例',
            })
          }
        }
        const notes = block.notes.map((n) => {
          const nextContent = rewriteInlines(n.id, n.content)
          if (nextContent !== n.content && JSON.stringify(nextContent) !== JSON.stringify(n.content)) {
            bChanged = true
            return { ...n, content: nextContent }
          }
          return n
        })
        if (bChanged) partChanged = true
        return bChanged ? { ...block, caption, notes } : block
      }

      if (block.kind === 'figure') {
        let bChanged = false
        let caption = block.caption
        if (isChapter && caption) {
          const remap = captionByBlock.get(caption.id)
          const parsed = remap ? parseCaptionPrefix(caption.content) : undefined
          if (remap && parsed) {
            caption = {
              ...caption,
              content: replaceCaptionPrefix(caption.content, parsed.fullMatchLen, remap.toPrefix),
            }
            bChanged = true
            changes.push({
              kind: 'caption-number',
              id: caption.id,
              from: remap.fromPrefix,
              to: remap.toPrefix,
              reason: '图题编号统一为目标规范的编号体例',
            })
          }
        }
        const notes = block.notes.map((n) => {
          const nextContent = rewriteInlines(n.id, n.content)
          if (nextContent !== n.content && JSON.stringify(nextContent) !== JSON.stringify(n.content)) {
            bChanged = true
            return { ...n, content: nextContent }
          }
          return n
        })
        if (bChanged) partChanged = true
        return bChanged ? { ...block, caption, notes } : block
      }

      if (block.kind === 'paragraph') {
        if (isChapter && (block.role === 'table-caption' || block.role === 'figure-caption')) {
          const remap = captionByBlock.get(block.id)
          const parsed = remap ? parseCaptionPrefix(block.content) : undefined
          if (remap && parsed) {
            partChanged = true
            changes.push({
              kind: 'caption-number',
              id: block.id,
              from: remap.fromPrefix,
              to: remap.toPrefix,
              reason: `${block.role === 'table-caption' ? '表题' : '图题'}编号统一为目标规范的编号体例`,
            })
            return { ...block, content: replaceCaptionPrefix(block.content, parsed.fullMatchLen, remap.toPrefix) }
          }
        }
        if (block.role === 'body') {
          const nextContent = rewriteInlines(block.id, block.content)
          if (JSON.stringify(nextContent) !== JSON.stringify(block.content)) {
            partChanged = true
            return { ...block, content: nextContent }
          }
        }
        return block
      }

      if (block.kind === 'list') {
        let bChanged = false
        const items = block.items.map((it) => {
          const nextContent = rewriteInlines(it.id, it.content)
          if (JSON.stringify(nextContent) !== JSON.stringify(it.content)) {
            bChanged = true
            return { ...it, content: nextContent }
          }
          return it
        })
        if (bChanged) partChanged = true
        return bChanged ? { ...block, items } : block
      }

      return block
    })

    const footnotes = part.footnotes.map((fn) => {
      const nextContent = rewriteInlines(fn.id, fn.content)
      if (JSON.stringify(nextContent) !== JSON.stringify(fn.content)) {
        partChanged = true
        return { ...fn, content: nextContent }
      }
      return fn
    })

    return partChanged ? { ...part, blocks, footnotes } : part
  })

  return {
    doc: { ...workingDoc, parts: nextParts },
    detection,
    changes,
    crossRefCount,
    promotedCaptionCount,
  }
}
