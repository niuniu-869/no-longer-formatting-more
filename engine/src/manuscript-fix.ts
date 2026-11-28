// 论文缺项补录与非正式符号受控清理（P23-C）：
//   - 检测缺英文题目 / 缺英文摘要、中文关键词超上限、正文/表格残留非正式 Emoji 符号；
//   - 根据用户在面板或对话里提交的补录/清理指令无损更新 Doc（正文文字不作任何未授权改动）。

import { type Block, type Doc, type Inline, inlineText, type Part } from './model.ts'
import { findItem, type Profile } from './profile.ts'
import type { NumberingChange } from './render/numbering.ts'

export interface ManuscriptQuickFixPatch {
  titleEn?: string
  abstractEn?: string
  keywordsEn?: string
  keywordsZh?: string
  stripEmoji?: boolean
}

export interface ManuscriptQuickFixDetection {
  missingTitleEn: boolean
  missingAbstractEn: boolean
  currentTitleEn?: string
  currentAbstractEn?: string
  currentKeywordsEn?: string
  keywordsZh?: {
    blockId: string
    current: string
    count: number
    max: number
    suggested?: string
  }
  emoji: {
    count: number
    symbols: string[]
  }
  hasAny: boolean
}

export interface ApplyQuickFixesResult {
  doc: Doc
  changes: NumberingChange[]
  emojiRemoved: number
  appliedKeys: string[]
}

const CONTENT_PART_KINDS = new Set(['abstract-zh', 'abstract-en', 'chapter', 'appendix', 'acknowledgements', 'references', 'achievements'])

/** 判断单个字符是否为论文中不应出现的非正式表情/图形符号（排除版权号、箭头、几何符号、数学算子与常用对勾）。 */
export function isInformalEmoji(ch: string): boolean {
  const cp = ch.codePointAt(0)
  if (cp === undefined || !/\p{Extended_Pictographic}/u.test(ch)) return false
  if (
    cp === 0x00a9 ||
    cp === 0x00ae ||
    cp === 0x203c ||
    cp === 0x2049 ||
    cp === 0x2122 ||
    cp === 0x2139 ||
    (cp >= 0x2194 && cp <= 0x21aa) ||
    (cp >= 0x25a0 && cp <= 0x25ff) ||
    cp === 0x2611 ||
    cp === 0x2640 ||
    cp === 0x2642 ||
    cp === 0x267e ||
    cp === 0x269b ||
    cp === 0x26aa ||
    cp === 0x26ab ||
    cp === 0x2714 ||
    cp === 0x2716 ||
    cp === 0x2795 ||
    cp === 0x2796 ||
    cp === 0x2797 ||
    cp === 0x27a1 ||
    cp === 0x2934 ||
    cp === 0x2935 ||
    (cp >= 0x2b05 && cp <= 0x2b1c) ||
    cp === 0x3030
  ) {
    return false
  }
  return true
}

/** 清理字符串中的非正式 Emoji（连带其紧随的变体选择符 FE0E/FE0F）。 */
export function stripInformalEmojiText(text: string): { text: string; removed: number } {
  const chars = [...text]
  const out: string[] = []
  let removed = 0
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!
    if (isInformalEmoji(ch)) {
      removed += 1
      const next = chars[i + 1]
      if (next === '\ufe0f' || next === '\ufe0e' || next === '\u200d') i += 1
      continue
    }
    out.push(ch)
  }
  if (!removed) return { text, removed: 0 }
  return { text: out.join('').replace(/[ \t]{2,}/g, ' '), removed }
}

function parseKeywordsMax(profile?: Profile): number {
  if (!profile) return 5
  const it = findItem(profile, '关键词', '数量') ?? profile.items.find((x) => x.part === '关键词' && /\d+\s*[-~～至到]\s*\d+\s*个/.test(`${String(x.value)} ${x.say ?? ''}`))
  if (!it) return 5
  if (typeof it.value === 'number' && it.value >= 2 && it.value <= 12) return Math.floor(it.value)
  const raw = `${typeof it.value === 'string' ? it.value : ''} ${it.say ?? ''}`
  const range = /(\d+)\s*[-~～至到—–]\s*(\d+)\s*个?/.exec(raw)
  if (range) {
    const hi = Number(range[2])
    if (hi >= 2 && hi <= 12) return hi
  }
  const single = /(?:不超过|最多|至多|为)\s*(\d+)\s*个/.exec(raw)
  if (single) {
    const hi = Number(single[1])
    if (hi >= 2 && hi <= 12) return hi
  }
  return 5
}

const ZH_KW_PREFIX_RE = /^(关\s*键\s*[词字]\s*[：:]\s*)/

function splitChineseKeywords(rawText: string): { prefix: string; items: string[]; sep: string } {
  const trimmed = rawText.trim()
  const pm = ZH_KW_PREFIX_RE.exec(trimmed)
  const prefix = pm ? pm[1]! : ''
  const body = (pm ? trimmed.slice(pm[0].length) : trimmed).replace(/[。.;；]+$/, '').trim()
  if (!body) return { prefix, items: [], sep: '；' }
  const sep = /；/.test(body) ? '；' : /;/.test(body) ? '; ' : /、/.test(body) ? '、' : /，/.test(body) ? '，' : /,/.test(body) ? ', ' : '；'
  const items = body
    .split(/[；;，,、]+|\u3000+|\s{2,}/)
    .map((s) => s.trim())
    .filter(Boolean)
  return { prefix, items, sep }
}

function profileExpectsEnglishParts(profile?: Profile): { titleEn: boolean; abstractEn: boolean } {
  if (!profile) return { titleEn: false, abstractEn: false }
  const hasEnTitle = profile.items.some(
    (it) =>
      (it.part === '题名页' && it.slot === 'en') ||
      (it.part === '封面' && typeof it.value === 'string' && it.value.includes('{titleEn')) ||
      it.part === '英文摘要',
  )
  const hasEnAbstract = profile.items.some((it) => it.part === '英文摘要')
  return { titleEn: hasEnTitle, abstractEn: hasEnAbstract }
}

/** 检测当前文稿缺少的提交项与可清理的非正式符号。 */
export function detectManuscriptQuickFixes(doc: Doc, profile?: Profile): ManuscriptQuickFixDetection {
  const expects = profileExpectsEnglishParts(profile)
  const hasZhAbstract = doc.parts.some((p) => p.kind === 'abstract-zh')
  const absEnPart = doc.parts.find((p) => p.kind === 'abstract-en')
  const absEnParas = absEnPart
    ? absEnPart.blocks
        .filter((b): b is Extract<Block, { kind: 'paragraph' }> => b.kind === 'paragraph' && b.role === 'body')
        .map((b) => inlineText(b.content).trim())
        .filter(Boolean)
    : []
  const kwEnBlock = absEnPart?.blocks.find((b): b is Extract<Block, { kind: 'keywords' }> => b.kind === 'keywords')
  const currentKeywordsEn = kwEnBlock ? inlineText(kwEnBlock.content).trim() : undefined

  const currentTitleEn = doc.meta.titleEn?.trim() || undefined
  const missingTitleEn = Boolean((expects.titleEn || hasZhAbstract) && !currentTitleEn)
  const missingAbstractEn = Boolean((expects.abstractEn || hasZhAbstract) && absEnParas.length === 0)

  // 中文关键词检测
  const maxKw = parseKeywordsMax(profile)
  let keywordsZh: ManuscriptQuickFixDetection['keywordsZh']
  for (const part of doc.parts) {
    if (part.kind !== 'abstract-zh' && part.kind !== 'front') continue
    const kwBlock = part.blocks.find((b): b is Extract<Block, { kind: 'keywords' }> => b.kind === 'keywords' && b.lang === 'zh')
    if (!kwBlock) continue
    const raw = inlineText(kwBlock.content).trim()
    const parsed = splitChineseKeywords(raw)
    if (parsed.items.length > maxKw) {
      const suggested = `${parsed.prefix || '关键词：'}${parsed.items.slice(0, maxKw).join(parsed.sep)}`
      keywordsZh = {
        blockId: kwBlock.id,
        current: raw,
        count: parsed.items.length,
        max: maxKw,
        suggested,
      }
    }
    break
  }

  // 非正式 Emoji 扫描
  let emojiCount = 0
  const emojiSymbols: string[] = []
  const scanStr = (s: string) => {
    for (const ch of s) {
      if (!isInformalEmoji(ch)) continue
      emojiCount += 1
      if (!emojiSymbols.includes(ch) && emojiSymbols.length < 6) emojiSymbols.push(ch)
    }
  }
  for (const part of doc.parts) {
    if (!CONTENT_PART_KINDS.has(part.kind)) continue
    for (const b of part.blocks) {
      if ('content' in b) scanStr(inlineText(b.content))
      if (b.kind === 'list') {
        for (const it of b.items) scanStr(inlineText(it.content))
      } else if (b.kind === 'table') {
        if (b.caption) scanStr(inlineText(b.caption.content))
        if (b.unit) scanStr(inlineText(b.unit.content))
        for (const row of b.rows) for (const c of row) scanStr(inlineText(c.content))
        for (const n of b.notes) scanStr(inlineText(n.content))
      } else if (b.kind === 'figure') {
        if (b.caption) scanStr(inlineText(b.caption.content))
        for (const n of b.notes) scanStr(inlineText(n.content))
      }
    }
    for (const fn of part.footnotes) scanStr(inlineText(fn.content))
  }

  const hasAny = missingTitleEn || missingAbstractEn || Boolean(keywordsZh) || emojiCount > 0
  return {
    missingTitleEn,
    missingAbstractEn,
    ...(currentTitleEn ? { currentTitleEn } : {}),
    ...(absEnParas.length ? { currentAbstractEn: absEnParas.join('\n') } : {}),
    ...(currentKeywordsEn ? { currentKeywordsEn } : {}),
    ...(keywordsZh ? { keywordsZh } : {}),
    emoji: { count: emojiCount, symbols: emojiSymbols },
    hasAny,
  }
}

function stripEmojiInlines(inlines: readonly Inline[]): { inlines: Inline[]; removed: number } {
  let removed = 0
  const out: Inline[] = []
  for (const node of inlines) {
    if (node.t !== 'text') {
      out.push(node)
      continue
    }
    const r = stripInformalEmojiText(node.text)
    if (r.removed > 0) {
      removed += r.removed
      if (r.text) out.push({ ...node, text: r.text })
    } else {
      out.push(node)
    }
  }
  return removed > 0 ? { inlines: out.length ? out : [{ t: 'text', text: '' }], removed } : { inlines: [...inlines], removed: 0 }
}

/** 按用户确认的补录/清理项无损更新 Doc。 */
export function applyManuscriptQuickFixes(doc: Doc, patch: ManuscriptQuickFixPatch): ApplyQuickFixesResult {
  const changes: NumberingChange[] = []
  const appliedKeys: string[] = []
  let meta = { ...doc.meta }
  let parts: Part[] = doc.parts
  let emojiRemoved = 0

  if (typeof patch.titleEn === 'string' && patch.titleEn.trim()) {
    const nextVal = patch.titleEn.trim()
    if (meta.titleEn !== nextVal) {
      meta = { ...meta, titleEn: nextVal }
      appliedKeys.push('titleEn')
    }
  }

  if (typeof patch.keywordsZh === 'string' && patch.keywordsZh.trim()) {
    const rawVal = patch.keywordsZh.trim()
    let updated = false
    parts = parts.map((part) => {
      if (part.kind !== 'abstract-zh' && part.kind !== 'front') return part
      const blocks = part.blocks.map((b) => {
        if (b.kind !== 'keywords' || b.lang !== 'zh') return b
        const oldText = inlineText(b.content).trim()
        const oldPrefix = ZH_KW_PREFIX_RE.exec(oldText)?.[1] ?? '关键词：'
        const finalText = ZH_KW_PREFIX_RE.test(rawVal) ? rawVal : `${oldPrefix}${rawVal}`
        if (finalText === oldText) return b
        updated = true
        changes.push({
          kind: 'manuscript-fix',
          id: b.id,
          from: oldText,
          to: finalText,
          reason: '按用户确认的中文关键词修订',
        })
        // 保留“关键词：”原加粗风格
        const prefixBold = b.content[0]?.t === 'text' && Boolean(b.content[0].b)
        const pm = ZH_KW_PREFIX_RE.exec(finalText)
        const nextContent: Inline[] =
          prefixBold && pm
            ? [{ t: 'text', text: pm[1]!, b: true }, { t: 'text', text: finalText.slice(pm[0].length) }]
            : [{ t: 'text', text: finalText }]
        return { ...b, content: nextContent }
      })
      return updated ? { ...part, blocks } : part
    })
    if (updated) appliedKeys.push('keywordsZh')
  }

  const hasAbsEnInput = typeof patch.abstractEn === 'string' && patch.abstractEn.trim().length > 0
  const hasKwEnInput = typeof patch.keywordsEn === 'string' && patch.keywordsEn.trim().length > 0
  if (hasAbsEnInput || hasKwEnInput) {
    const paras = hasAbsEnInput
      ? patch.abstractEn!
          .replace(/\r\n?/g, '\n')
          .split(/\n+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : []
    const kwEnLine = hasKwEnInput
      ? (/^key\s*-?\s*words?\s*[:：]/i.test(patch.keywordsEn!.trim()) ? patch.keywordsEn!.trim() : `Key words: ${patch.keywordsEn!.trim()}`)
      : undefined
    const existingIdx = parts.findIndex((p) => p.kind === 'abstract-en')
    if (existingIdx >= 0) {
      const oldPart = parts[existingIdx]!
      const heading = oldPart.blocks.find((b) => b.kind === 'heading') ?? {
        id: '~abs-en-h',
        kind: 'heading' as const,
        level: 1 as const,
        content: [{ t: 'text' as const, text: 'ABSTRACT' }],
      }
      const existingBody = oldPart.blocks.filter((b) => b.kind === 'paragraph')
      const bodyBlocks: Block[] = paras.length
        ? paras.map((txt, idx) => ({ id: `~abs-en-p${idx + 1}`, kind: 'paragraph' as const, role: 'body' as const, content: [{ t: 'text' as const, text: txt }] }))
        : existingBody
      const existingKw = oldPart.blocks.find((b) => b.kind === 'keywords')
      const kwBlock: Block | undefined = kwEnLine
        ? { id: existingKw?.id ?? '~abs-en-kw', kind: 'keywords' as const, lang: 'en' as const, content: [{ t: 'text' as const, text: kwEnLine }] }
        : existingKw
      const nextPart: Part = {
        ...oldPart,
        blocks: [heading, ...bodyBlocks, ...(kwBlock ? [kwBlock] : [])],
      }
      parts = parts.map((p, i) => (i === existingIdx ? nextPart : p))
    } else if (paras.length > 0) {
      const newPart: Part = {
        kind: 'abstract-en',
        id: '~abs-en',
        blocks: [
          { id: '~abs-en-h', kind: 'heading', level: 1, content: [{ t: 'text', text: 'ABSTRACT' }] },
          ...paras.map((txt, idx) => ({
            id: `~abs-en-p${idx + 1}`,
            kind: 'paragraph' as const,
            role: 'body' as const,
            content: [{ t: 'text' as const, text: txt }],
          })),
          ...(kwEnLine ? [{ id: '~abs-en-kw', kind: 'keywords' as const, lang: 'en' as const, content: [{ t: 'text' as const, text: kwEnLine }] }] : []),
        ],
        footnotes: [],
      }
      const zhIdx = parts.findIndex((p) => p.kind === 'abstract-zh')
      const insertAt = zhIdx >= 0 ? zhIdx + 1 : Math.max(0, parts.findIndex((p) => p.kind === 'toc' || p.kind === 'chapter'))
      parts = [...parts.slice(0, insertAt), newPart, ...parts.slice(insertAt)]
    }
    if (hasAbsEnInput) appliedKeys.push('abstractEn')
    if (hasKwEnInput) appliedKeys.push('keywordsEn')
  }

  if (patch.stripEmoji === true) {
    parts = parts.map((part) => {
      if (!CONTENT_PART_KINDS.has(part.kind)) return part
      let partChanged = false
      const blocks = part.blocks.map((b): Block => {
        if (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'ref' || b.kind === 'keywords' || b.kind === 'equation') {
          const r = stripEmojiInlines(b.content)
          if (r.removed > 0) {
            partChanged = true
            emojiRemoved += r.removed
            return { ...b, content: r.inlines }
          }
          return b
        }
        if (b.kind === 'list') {
          let changed = false
          const items = b.items.map((it) => {
            const r = stripEmojiInlines(it.content)
            if (r.removed > 0) {
              changed = true
              emojiRemoved += r.removed
              return { ...it, content: r.inlines }
            }
            return it
          })
          if (changed) partChanged = true
          return changed ? { ...b, items } : b
        }
        if (b.kind === 'table') {
          let changed = false
          const caption = b.caption
            ? (() => {
                const r = stripEmojiInlines(b.caption.content)
                if (r.removed > 0) {
                  changed = true
                  emojiRemoved += r.removed
                  return { ...b.caption, content: r.inlines }
                }
                return b.caption
              })()
            : undefined
          const unit = b.unit
            ? (() => {
                const r = stripEmojiInlines(b.unit.content)
                if (r.removed > 0) {
                  changed = true
                  emojiRemoved += r.removed
                  return { ...b.unit, content: r.inlines }
                }
                return b.unit
              })()
            : undefined
          const rows = b.rows.map((row) =>
            row.map((cell) => {
              const r = stripEmojiInlines(cell.content)
              if (r.removed > 0) {
                changed = true
                emojiRemoved += r.removed
                return { ...cell, content: r.inlines }
              }
              return cell
            }),
          )
          const notes = b.notes.map((n) => {
            const r = stripEmojiInlines(n.content)
            if (r.removed > 0) {
              changed = true
              emojiRemoved += r.removed
              return { ...n, content: r.inlines }
            }
            return n
          })
          if (changed) partChanged = true
          return changed ? { ...b, ...(caption ? { caption } : {}), ...(unit ? { unit } : {}), rows, notes } : b
        }
        if (b.kind === 'figure') {
          let changed = false
          const caption = b.caption
            ? (() => {
                const r = stripEmojiInlines(b.caption.content)
                if (r.removed > 0) {
                  changed = true
                  emojiRemoved += r.removed
                  return { ...b.caption, content: r.inlines }
                }
                return b.caption
              })()
            : undefined
          const notes = b.notes.map((n) => {
            const r = stripEmojiInlines(n.content)
            if (r.removed > 0) {
              changed = true
              emojiRemoved += r.removed
              return { ...n, content: r.inlines }
            }
            return n
          })
          if (changed) partChanged = true
          return changed ? { ...b, ...(caption ? { caption } : {}), notes } : b
        }
        return b
      })
      const footnotes = part.footnotes.map((fn) => {
        const r = stripEmojiInlines(fn.content)
        if (r.removed > 0) {
          partChanged = true
          emojiRemoved += r.removed
          return { ...fn, content: r.inlines }
        }
        return fn
      })
      return partChanged ? { ...part, blocks, footnotes } : part
    })
    if (emojiRemoved > 0) {
      appliedKeys.push('stripEmoji')
      changes.push({
        kind: 'manuscript-fix',
        id: 'emoji',
        from: `${emojiRemoved}处非正式表情符号`,
        to: '',
        reason: '按用户确认一键清理正文和表格中的非正式表情符号',
      })
    }
  }

  return {
    doc: appliedKeys.length > 0 ? { ...doc, meta, parts } : doc,
    changes,
    emojiRemoved,
    appliedKeys,
  }
}
