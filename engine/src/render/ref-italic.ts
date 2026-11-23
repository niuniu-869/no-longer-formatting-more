// 英文参考文献中的期刊名与书名局部斜体标定（不增删、不改动任何字符，严守 textSame 红线）。
//
// 当格式档案要求“英文/外文参考文献中的期刊名、书名用斜体（论文题目不用斜体）”或采用 APA 著录标准时，
// 若原稿某条英文参考文献全段均无斜体标记（例如学生从知网/谷歌学术按 GB/T 7714 纯正体粘贴），
// 自动识别该条文献中的刊名（[J] 后、APA 卷号前、引号论文名后）或专著书名（[M] 前、APA 出版年前后），
// 仅将该子串拆分为 { i: true } 行内片段，供 PDF（<i>）与 Word（<w:i/>）双端同步输出，并由 checkPdf 实测核验。

import { type Doc, type Inline, inlineText, type RefEntry } from '../model.ts'
import type { FormatItem, Profile } from '../profile.ts'

const NEGATED_CONTAINER_ITALIC_RE = /(?:期刊名|刊名|书名|专著|外文文献|英文文献)[^。；，,\n]{0,8}(?:不用|不加|不要|无需|不)斜体/i
const EXPLICIT_CONTAINER_ITALIC_RE =
  /(?:期刊|刊名|书名|专著|出版物|journal|book|periodical)[^。；\n]{0,26}斜体|斜体[^。；\n]{0,22}(?:期刊|刊名|书名|专著|出版物|journal|book|periodical)/i

/** 判断一条格式项是否为“参考文献中英文期刊名/书名局部斜体”的显式要求。 */
export function isRefContainerItalicItem(it: FormatItem): boolean {
  if (it.part !== '参考文献' || it.source.kind === 'default') return false
  const text = `${it.say ?? ''} ${String(it.value ?? '')}`
  if (NEGATED_CONTAINER_ITALIC_RE.test(text)) return false
  if (it.prop === '斜体' && it.value === true && Boolean(it.slot && /^(?:journal|book|container|title|italic|en|periodical)/i.test(it.slot))) {
    return true
  }
  return EXPLICIT_CONTAINER_ITALIC_RE.test(text)
}

/** 判断档案是否启用英文参考文献刊名/书名局部斜体，并返回可计入 itemUse/check 的显式格式项。 */
export function wantsRefContainerItalic(profile: Profile): { active: boolean; explicitItems: FormatItem[] } {
  const negated = profile.items.some(
    (it) => it.part === '参考文献' && it.source.kind !== 'default' && NEGATED_CONTAINER_ITALIC_RE.test(`${it.say ?? ''} ${String(it.value ?? '')}`),
  )
  if (negated) return { active: false, explicitItems: [] }
  const explicitItems = profile.items.filter(isRefContainerItalicItem)
  const apaImplied = profile.items.some(
    (it) =>
      it.part === '参考文献' &&
      it.source.kind !== 'default' &&
      it.prop === '著录标准' &&
      /\bAPA\b/i.test(`${it.say ?? ''} ${String(it.value ?? '')}`),
  )
  return { active: explicitItems.length > 0 || apaImplied, explicitItems }
}

function trimSpan(text: string, start: number, end: number): [number, number] | undefined {
  let s = start
  let e = end
  while (s < e && /[\s.,;:：，；/]/.test(text[s]!)) s += 1
  while (e > s && /[\s,;：，；/]/.test(text[e - 1]!)) e -= 1
  // 去掉末尾不属于缩写词的句号（如紧跟年份前的分隔句号），但保留 J. Financ. Econ. 这类单词缩写点
  if (e - s > 3 && text[e - 1] === '.' && !/\b[A-Z][a-z]{0,3}\.$/.test(text.slice(s, e))) {
    e -= 1
  }
  const slice = text.slice(s, e)
  if (e <= s || !/[A-Za-z]{2}/.test(slice)) return undefined
  // 不能把整条文献全标成斜体（作者+题名必须保持正体）
  if (s === 0 && e >= text.trim().length) return undefined
  return [s, e]
}

function findSpanInEnglishLine(line: string): [number, number] | undefined {
  if (/[\u3400-\u9fff]/.test(line) || !/[A-Za-z]{4}/.test(line)) return undefined

  // 1. GB/T 7714 期刊/报纸：[J]. Journal Name, 2018, 12(3): 45-61. 或 [J/OL]. Journal Name, ...
  const mJournalTag = /\[\s*(?:J(?:\s*\/\s*OL)?|N)\s*\]\s*[.,:：]?\s*([^\n,;]+?)(?=\s*(?:,\s*(?:19|20)\d{2}\b|,\s*\d+\s*[(（:]|,\s*(?:vol|no|pp|issue)\b|\.\s*(?:19|20)\d{2}\b))/i.exec(
    line,
  )
  if (mJournalTag && mJournalTag[1]) {
    const idx = line.indexOf(mJournalTag[1], mJournalTag.index + mJournalTag[0].indexOf(mJournalTag[1]))
    if (idx >= 0) {
      const got = trimSpan(line, idx, idx + mJournalTag[1].length)
      if (got) return got
    }
  }

  // 2. GB/T 7714 析出文献：[C]//Proceedings Name. City: Publisher...
  const mProcTag = /\[\s*C\s*\]\s*\/\/\s*([^\n.]+?)(?=\s*\.)/i.exec(line)
  if (mProcTag && mProcTag[1]) {
    const idx = line.indexOf(mProcTag[1], mProcTag.index)
    if (idx >= 0) {
      const got = trimSpan(line, idx, idx + mProcTag[1].length)
      if (got) return got
    }
  }

  // 3. GB/T 7714 专著/学位论文/报告：Author. Book Title[M]. City: Publisher, 2015.
  const mBookTag = /\[\s*(?:M(?:\s*\/\s*OL)?|D|R|G)\s*\]/i.exec(line)
  if (mBookTag && mBookTag.index > 3) {
    const beforeTag = line.slice(0, mBookTag.index)
    // 若含 (2015). 优先取年份括号后的书名
    const mAfterYear = /\(\s*(?:19|20)\d{2}[a-z]?\s*\)\.\s+(.+)$/.exec(beforeTag)
    if (mAfterYear && mAfterYear[1]) {
      const start = mBookTag.index - mAfterYear[1].length
      const got = trimSpan(line, start, mBookTag.index)
      if (got) return got
    }
    // 跳过开头的作者段（如 "Zoe M. "、"Doe, J. M., & Roe, R. K. "、"World Bank. "），找第一个接完整词的句号边界
    for (const mDot of beforeTag.matchAll(/\.\s+(?=[A-Z][a-z]{2,}|[A-Z]{2,}\b)/g)) {
      const candStart = mDot.index! + mDot[0].length
      const got = trimSpan(line, candStart, mBookTag.index)
      if (got) return got
    }
  }

  // 4. IEEE / Chicago / MLA 带引号论文名："Article title," Journal Name, vol. 12...
  const mQuoted = /["“][^"”]{4,}["”],?\s+([A-Z][^\n,;]+?)(?=\s*(?:,\s*(?:vol|no|pp|19|20|\d)|\.\s*(?:19|20)\d{2}\b|\.\s*$))/i.exec(line)
  if (mQuoted && mQuoted[1]) {
    const idx = line.indexOf(mQuoted[1], mQuoted.index)
    if (idx >= 0) {
      const got = trimSpan(line, idx, idx + mQuoted[1].length)
      if (got) return got
    }
  }

  // 5. APA / Harvard 作者—年份期刊：Author (2018). Article title. Journal Name, 12(3), 45-61.
  const mYear = /(?:\(\s*(?:19|20)\d{2}[a-z]?(?:,\s*[A-Za-z]+(?:\s+\d+)?)?\s*\)|\b(?:19|20)\d{2}[a-z]?)\s*[.,]\s+/.exec(line)
  if (mYear) {
    const afterYearStart = mYear.index + mYear[0].length
    const rest = line.slice(afterYearStart)
    // 5a. 期刊：Article title. Journal Name, 12(3)...
    const mApaJournal = /^(.+?)[.?!]\s+([A-Z][^\n,;]+?)(?=\s*(?:,\s*\d+\b|\s+\d+\s*\())/.exec(rest)
    if (mApaJournal && mApaJournal[2]) {
      const relIdx = rest.indexOf(mApaJournal[2], mApaJournal[1]!.length)
      if (relIdx >= 0) {
        const got = trimSpan(line, afterYearStart + relIdx, afterYearStart + relIdx + mApaJournal[2].length)
        if (got) return got
      }
    }
    // 5b. 专著：Book title (2nd ed.). Publisher.
    if (!/,\s*\d+\s*(?:\([^)]+\))?\s*[,:]\s*\d+/.test(rest)) {
      const mApaBook = /^([^.\n(]+?)(?:\s*\([^)]*(?:ed\.|edition)[^)]*\))?\.\s+[A-Z]/.exec(rest)
      if (mApaBook && mApaBook[1]) {
        const got = trimSpan(line, afterYearStart, afterYearStart + mApaBook[1].length)
        if (got) return got
      }
    }
  }

  return undefined
}

/**
 * 在参考文献条目纯文本中定位应设为斜体的英文期刊名或书名区间 [start, end)。
 * 支持纯英文条目，以及“中文文献换行附英文译文”双语条目的英文行。
 */
export function findEnglishRefContainerSpan(text: string): [number, number] | undefined {
  if (!text || !/[A-Za-z]{4}/.test(text)) return undefined
  if (!text.includes('\n')) return findSpanInEnglishLine(text)
  let offset = 0
  for (const line of text.split('\n')) {
    const span = findSpanInEnglishLine(line)
    if (span) return [offset + span[0], offset + span[1]]
    offset += line.length + 1
  }
  return undefined
}

/** 在不改变 inlineText 任何字符的前提下，将 [start, end) 范围内的 text 片段标记为 i: true。 */
export function italicizeInlineSpan(content: readonly Inline[], start: number, end: number): Inline[] {
  if (end <= start) return [...content]
  const out: Inline[] = []
  let pos = 0
  for (const item of content) {
    if (item.t === 'br') {
      out.push(item)
      pos += 1
      continue
    }
    if (item.t !== 'text') {
      out.push(item)
      if (item.t === 'cite') pos += item.text.length
      continue
    }
    const len = item.text.length
    const nodeStart = pos
    const nodeEnd = pos + len
    pos = nodeEnd
    if (nodeEnd <= start || nodeStart >= end || item.i) {
      out.push(item)
      continue
    }
    const s = Math.max(0, start - nodeStart)
    const e = Math.min(len, end - nodeStart)
    if (s > 0) out.push({ ...item, text: item.text.slice(0, s) })
    if (e > s) out.push({ ...item, text: item.text.slice(s, e), i: true })
    if (e < len) out.push({ ...item, text: item.text.slice(e) })
  }
  return out
}

/** 对文档中未标斜体的英文参考文献条目自动标定刊名/书名斜体。 */
export function applyRefContainerItalics(
  doc: Doc,
  profile: Profile,
): { doc: Doc; usedItemIds: string[]; italicizedCount: number } {
  const { active, explicitItems } = wantsRefContainerItalic(profile)
  if (!active) return { doc, usedItemIds: [], italicizedCount: 0 }

  let italicizedCount = 0
  let docChanged = false
  const nextParts = doc.parts.map((part) => {
    let partChanged = false
    const nextBlocks = part.blocks.map((block) => {
      if (block.kind !== 'ref') return block
      const refBlock = block as RefEntry
      // 原稿本身已带局部斜体的条目完全尊重原稿，不重复覆盖
      if (refBlock.content.some((c) => c.t === 'text' && c.i)) return block
      const plain = inlineText(refBlock.content)
      const span = findEnglishRefContainerSpan(plain)
      if (!span) return block
      const updated = italicizeInlineSpan(refBlock.content, span[0], span[1])
      // 硬断言：绝不改变任何一个字符
      if (inlineText(updated) !== plain) return block
      partChanged = true
      docChanged = true
      italicizedCount += 1
      return { ...refBlock, content: updated }
    })
    return partChanged ? { ...part, blocks: nextBlocks } : part
  })

  return {
    doc: docChanged ? { ...doc, parts: nextParts } : doc,
    usedItemIds: explicitItems.map((it) => it.id),
    italicizedCount,
  }
}
