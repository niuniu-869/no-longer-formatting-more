import { type Doc, type PartKind } from '../model.ts'
import { findItem, type Profile } from '../profile.ts'

export interface NumberingChange {
  kind: 'heading-number' | 'static-toc' | 'runhead-punct' | 'ref-number' | 'citation-style' | 'caption-number' | 'cross-ref' | 'manuscript-fix'
  id: string
  from: string
  to: string
  reason: string
}

export interface HeadingStyle {
  /** 模板中的编号深度和写法；values 是原稿保留下来的数字路径。 */
  format: (values: readonly number[]) => string
  depth: number
}

const CN_DIGITS = '〇一二三四五六七八九'

export function toChineseNumeral(n: number): string {
  if (n < 10) return CN_DIGITS[n] ?? String(n)
  if (n < 20) return n === 10 ? '十' : `十${CN_DIGITS[n - 10]}`
  if (n < 100) return `${CN_DIGITS[Math.floor(n / 10)]}十${n % 10 ? CN_DIGITS[n % 10] : ''}`
  return String(n)
}

function chinese(n: number): string {
  return toChineseNumeral(n)
}

function styleFor(part: PartNameForHeading, value: unknown): HeadingStyle | undefined {
  if (typeof value !== 'string') return undefined
  let s = value.replace(/[\s　]+/g, '')
  // 规范常把示例列成一串（“1、2、3……”“1.1、1.2……”“第一章、第二章”）：去掉省略号后若有并列示例，取第一个示例看样式
  if (/(?:\.{2,}|…+)/.test(s) || /^(\d+(?:[.．]\d+)*)[、,，]\d/.test(s) || /^第[一二三四五六七八九十百零〇\d]+[章节][、,，]第/.test(s)) {
    s = s.replace(/(?:\.{2,}|…+)$/g, '').split(/[、,，/／]/)[0]?.trim() ?? s
  }
  // 一个编号的样子不会夹着冒号、分号、“例如”这类说明文字（P15：一条“章：第一章；节：1.1；条：1.1.1”被整句当成编号，
  // 前缀“章：第一章；节：”、后缀“；条：1.1.1”原样排进了每个标题，标题的编号没了）。认不出就不定样式，保留原稿的编号
  if (!s || /[：:；;…]|例如|如[:：]?$/.test(s) || s.length > 16) return undefined
  const chapter = /^第([一二三四五六七八九十百零〇\d]+)章$/.exec(s)
  if (chapter) {
    const cn = /[一二三四五六七八九十百零〇]/.test(chapter[1]!)
    return { depth: 1, format: (v) => `第${cn ? chinese(v[0] ?? 1) : v[0] ?? 1}章` }
  }
  if (/^chapter\d+$/i.test(s)) return { depth: 1, format: (v) => `Chapter ${v[0] ?? 1}` }
  const numeric = /^([^\d]*)(\d+(?:[.．]\d+)*)([^\d]*)$/.exec(s)
  const chinesePattern = /^([^\d一二三四五六七八九十百零〇]*)([一二三四五六七八九十百零〇]+)([、.．])/.exec(s)
  const wrapped = /^([^\d一二三四五六七八九十百零〇]*)([（(])([一二三四五六七八九十百零〇\d]+)([）)])/.exec(s)
  if (!numeric && !chinesePattern && !wrapped) return undefined
  const token = numeric ? numeric[2]! : chinesePattern ? chinesePattern[2]! : wrapped![3]!
  const depth = (token.match(/[.．]/g)?.length ?? 0) + 1
  const cn = /[一二三四五六七八九十百零〇]/.test(token)
  const sep = token.includes('．') ? '．' : chinesePattern ? chinesePattern[3]! : '.'
  return {
    depth,
    format: (v) => {
      const values = v.slice(0, depth)
      const body = values.map((n) => (cn ? chinese(n) : String(n))).join(sep)
      if (wrapped) return `${wrapped[1]}${wrapped[2]}${body}${wrapped[4]}`
      return `${(numeric ?? chinesePattern)![1]}${body}${(numeric ?? chinesePattern)![3] ?? ''}`
    },
  }
}

type PartNameForHeading = '一级标题' | '二级标题' | '三级标题' | '四级标题'

export function headingStyle(profile: Profile, level: 1 | 2 | 3 | 4): HeadingStyle | undefined {
  const part = (['', '一级标题', '二级标题', '三级标题', '四级标题'] as const)[level]
  const item = findItem(profile, part, '编号格式')
  if (item) return styleFor(part, item.value)
  const whole = findItem(profile, '全文', '编号格式')
  if (typeof whole?.value === 'string') {
    const candidates = wholeCandidates(whole.value)
    // 有一段认不出（是说明文字）就整句不用：分错了级会把别一级的编号写法套到这一级上
    if (candidates.some((c) => c && !styleFor(part, c))) return undefined
    return styleFor(part, candidates[level - 1] ?? (candidates.length === 1 ? candidates[0] : undefined))
  }
  return undefined
}

/** 层级的名字：写成“章：第一章；节：1.1”时按名字认是第几级。 */
const LEVEL_NAMES: readonly [RegExp, number][] = [[/^(章|一级|一级标题|chapter)$/i, 1], [/^(节|二级|二级标题|section)$/i, 2], [/^(条|三级|三级标题|subsection)$/i, 3], [/^(款|四级|四级标题)$/i, 4]]

/**
 * 全文/编号格式 一句话写了几级的编号：按 / 、 , ， ; ； 换行分开；“章：第一章”这种带层级名的按名字放到那一级，
 * 名字认不出的去掉名字按先后放（P15：以前不按分号分，整句当成一级的编号）。
 */
export function wholeCandidates(value: string): string[] {
  const parts = value.split(/[\/、,，;；\n]+/).map((x) => x.trim()).filter(Boolean)
  const byLevel: string[] = []
  const rest: string[] = []
  for (const p of parts) {
    const m = /^([^：:]{1,6})[：:](.+)$/.exec(p)
    const lv = m ? LEVEL_NAMES.find(([rx]) => rx.test(m[1]!.trim()))?.[1] : undefined
    if (m && lv && byLevel[lv - 1] === undefined) byLevel[lv - 1] = m[2]!.trim()
    else rest.push(m ? m[2]!.trim() : p)
  }
  if (!byLevel.length) return rest
  return Array.from({ length: byLevel.length }, (_, i) => byLevel[i] ?? '')
}

function shouldNumber(part: PartKind): boolean {
  return part === 'chapter'
}

const CHINESE_DIGIT = new Map<string, number>([['〇', 0], ['零', 0], ['一', 1], ['二', 2], ['两', 2], ['三', 3], ['四', 4], ['五', 5], ['六', 6], ['七', 7], ['八', 8], ['九', 9]])

function chineseNumber(s: string): number | undefined {
  if (!s) return undefined
  if ([...s].every((c) => CHINESE_DIGIT.has(c))) {
    let n = 0
    for (const c of s) n = n * 10 + CHINESE_DIGIT.get(c)!
    return n
  }
  let total = 0
  let section = 0
  let digit = 0
  for (const c of s) {
    const d = CHINESE_DIGIT.get(c)
    if (d !== undefined) {
      digit = d
      continue
    }
    const unit = c === '十' ? 10 : c === '百' ? 100 : undefined
    if (unit === undefined) return undefined
    section += (digit || 1) * unit
    digit = 0
  }
  return total + section + digit
}

/** 把标题开头的常见编号写法读成数字路径；读不懂的标签保持原样。 */
export function labelValues(label: string | undefined): number[] | undefined {
  if (!label) return undefined
  const s = label.replace(/[\s　]+/g, '')
  const chapter = /^第([一二三四五六七八九十百零〇两\d]+)章/.exec(s)
  if (chapter) {
    const n = /^\d+$/.test(chapter[1]!) ? Number(chapter[1]) : chineseNumber(chapter[1]!)
    return n === undefined ? undefined : [n]
  }
  const wrapped = /^[（(【\[]([一二三四五六七八九十百零〇两\d]+)[）)】\]]/.exec(s)
  if (wrapped) {
    const n = /^\d+$/.test(wrapped[1]!) ? Number(wrapped[1]) : chineseNumber(wrapped[1]!)
    return n === undefined ? undefined : [n]
  }
  const alphanum = /^(\d{1,2})[.．]([A-Z])((?:[.．]\d+)*)$/.exec(s)
  if (alphanum) {
    const tail = alphanum[3] ? alphanum[3].slice(1).split(/[.．]/).map(Number) : []
    return [Number(alphanum[1]), alphanum[2]!.charCodeAt(0) - 64, ...tail]
  }
  const dotted = /^(\d+(?:[.．]\d+)*)/.exec(s)
  if (dotted) return dotted[1]!.split(/[.．]/).map(Number)
  const chinese = /^([一二三四五六七八九十百零〇两]+)(?=[、.．]|$)/.exec(s)
  if (chinese) {
    const n = chineseNumber(chinese[1]!)
    return n === undefined ? undefined : [n]
  }
  const single = /^(\d+)(?=[、.．]|$)/.exec(s)
  return single ? [Number(single[1])] : undefined
}

function samePrefix(a: readonly number[], b: readonly number[]): boolean {
  if (a.length < 2 || b.length < 2) return true
  if (a.length !== b.length) return false
  return a.slice(0, -1).every((n, i) => n === b[i])
}

function refNumberStyle(profile: Profile): { fmt: (n: number) => string; itemId: string } | undefined {
  const it = findItem(profile, '参考文献', '编号格式')
  if (!it) return undefined
  const raw = `${typeof it.value === 'string' ? it.value : ''} ${it.say ?? ''}`.trim()
  if (!raw) return undefined
  if (/［\s*1\s*］|全角方括号/.test(raw)) return { fmt: (n) => `［${n}］`, itemId: it.id }
  if (/\[\s*\d*\s*\]|方括号|中括号/.test(raw)) return { fmt: (n) => `[${n}]`, itemId: it.id }
  if (/（\s*1\s*）/.test(raw)) return { fmt: (n) => `（${n}）`, itemId: it.id }
  if (/\(\s*1\s*\)|圆括号/.test(raw)) return { fmt: (n) => `(${n})`, itemId: it.id }
  if (/^1[.．]$/.test(String(it.value ?? '').trim())) {
    const dot = String(it.value).includes('．') ? '．' : '.'
    return { fmt: (n) => `${n}${dot}`, itemId: it.id }
  }
  return undefined
}

/** Apply profile spelling while retaining the source heading number values. */
export function applyProfileNumbering(doc: Doc, profile: Profile): { doc: Doc; changes: NumberingChange[]; warnings: string[]; usedItemIds?: string[] } {
  const styles = [undefined, headingStyle(profile, 1), headingStyle(profile, 2), headingStyle(profile, 3), headingStyle(profile, 4)] as const
  const hasUnlabeledRefs = doc.parts.some((p) => {
    if (p.kind !== 'references') return false
    const refs = p.blocks.filter((b) => b.kind === 'ref')
    return refs.length > 0 && refs.every((b) => !b.label?.trim())
  })
  const refStyle = hasUnlabeledRefs ? refNumberStyle(profile) : undefined
  const usedItemIds: string[] = []
  const changes: NumberingChange[] = []
  const anomalies: string[] = []
  const lastByLevel = new Map<number, { values: number[]; label: string }>()
  const counts = [0, 0, 0, 0, 0]
  let anyPartChanged = false
  const parts = doc.parts.map((part) => {
    if (part.kind === 'references' && refStyle) {
      const refs = part.blocks.filter((b) => b.kind === 'ref')
      if (refs.length > 0 && refs.every((b) => !b.label?.trim())) {
        if (!usedItemIds.includes(refStyle.itemId)) usedItemIds.push(refStyle.itemId)
        let refIdx = 0
        const nextBlocks = part.blocks.map((block) => {
          if (block.kind !== 'ref') return block
          const next = refStyle.fmt(++refIdx)
          changes.push({ kind: 'ref-number', id: block.id, from: '', to: next, reason: '规范要求参考文献带序号，已为无序号文献条目按原顺序补齐序号' })
          return { ...block, label: next }
        })
        anyPartChanged = true
        return { ...part, blocks: nextBlocks }
      }
    }
    if (!shouldNumber(part.kind)) return part
    let blockChanged = false
    const blocks = part.blocks.map((block) => {
      if (block.kind !== 'heading') return block
      const level = block.level
      const from = block.label ?? ''
      const raw = labelValues(block.label)
      let values: number[]
      if (raw?.length) {
        // Relative labels such as “（1）” inherit the already known parent values.
        const path = raw.length < level ? [...counts.slice(1, level - raw.length + 1), ...raw] : raw.slice(0, level)
        values = level > 1 && styles[level]?.depth === 1 ? [raw.at(-1)!] : path
        const previous = lastByLevel.get(level)
        if (previous && samePrefix(path, previous.values) && path.at(-1) !== previous.values.at(-1)! + 1)
          anomalies.push(`${previous.label}→${from}`)
        lastByLevel.set(level, { values: path, label: from })
        for (let k = 1; k <= 4; k++) if (k <= path.length) counts[k] = path[k - 1]!
        for (let k = level + 1; k <= 4; k++) counts[k] = 0
      } else {
        counts[level] = (counts[level] ?? 0) + 1
        for (let k = level + 1; k <= 4; k++) counts[k] = 0
        values = counts.slice(1, level + 1)
      }
      const style = styles[level]
      if (!style) return block
      const next = style.format(values.length ? values : counts.slice(1, style.depth + 1))
      if (from === next) return block
      changes.push({ kind: 'heading-number', id: block.id, from, to: next, reason: '规范规定了标题编号写法，保留原稿编号数值；标题文字保持原样' })
      blockChanged = true
      return { ...block, label: next }
    })
    if (!blockChanged) return part
    anyPartChanged = true
    return { ...part, blocks }
  })
  const warnings = anomalies.length ? [`原稿标题编号有跳号、重复或不连续，已保留原样：${anomalies.join('、')}`] : []
  return { doc: anyPartChanged ? { ...doc, parts } : doc, changes, warnings, ...(usedItemIds.length ? { usedItemIds } : {}) }
}
