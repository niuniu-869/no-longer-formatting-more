// 独立量具：pandoc -t plain 取出的 docx 文字，和读入器的文字比。只在测试里用。
//
// pandoc 的纯文本里有它自己加的东西，比较时允许跳过（只允许跳过这些，别的字多一个少一个都算不一致）：
//   表格的横线、竖线；列表记号（pandoc 自己编的 1. 2. -）；上下标的 ^( ) 和 _( )；图片的 []；
//   脚注标记 [n]（正文里一个、文末脚注列表里一个，跳过的个数必须恰好是脚注数的两倍）。
// 另有一处已知的 pandoc 3.1.3 缺陷：w:fldSimple（简单域）的结果文字它不输出。这些结果文字从 document.xml 里
// 用正则独立取出来，读入器这边多出来的只能是它们，而且要按顺序一个个对上。

import { execFileSync } from 'node:child_process'

export const hasPandoc = (() => {
  try {
    execFileSync('pandoc', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

export function pandocPlain(docx: string): string {
  return execFileSync('pandoc', ['-f', 'docx', '-t', 'plain', '--wrap=none', docx], { encoding: 'utf8', maxBuffer: 1 << 28 })
}

/** document.xml 里每个 w:fldSimple 的结果文字（去空白）。用 unzip 和正则取，不经过读入器。 */
export function fldSimpleResults(docx: string): string[] {
  const xml = execFileSync('unzip', ['-p', docx, 'word/document.xml'], { encoding: 'utf8', maxBuffer: 1 << 28 })
  const out: string[] = []
  for (const m of xml.matchAll(/<w:fldSimple\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:fldSimple>)/g)) {
    const t = [...(m[1] ?? '').matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((x) => x[1]).join('')
    const s = t.replace(/\s+/g, '')
    if (s) out.push(s)
  }
  return out
}

/** document.xml 里图片的替代文字（wp:docPr 的 descr）。pandoc 把它当成图片的文字输出成 [替代文字]，它不是正文。 */
export function imageAlts(docx: string): string[] {
  const xml = execFileSync('unzip', ['-p', docx, 'word/document.xml'], { encoding: 'utf8', maxBuffer: 1 << 28 })
  return [...xml.matchAll(/<wp:docPr\b[^>]*\bdescr="([^"]*)"/g)].map((m) => m[1]!.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')).filter(Boolean)
}

type Kind = 'rule' | 'list' | 'supsub' | 'image' | 'fnmark'

export interface PlainCompare {
  ok: boolean
  /** 第一处对不上的地方（前后文）。 */
  mismatch?: { mine: string; pandoc: string }
  /** 各类被跳过的 pandoc 记号，整段跳过的个数。 */
  skipped: Record<Kind, number>
  /** 读入器多出来、按已知缺陷放过的 fldSimple 结果。 */
  fldSimple: number
  minePos: number
  minLen: number
}

const WS = /[\s\u00a0\u200b-\u200d\u2060　\ufeff]/

/** pandoc 能换成 Unicode 上下标字符时就换（R² 而不是 R^(2)）；两边都换回普通字符再比。 */
const SCRIPT: Record<string, string> = Object.fromEntries([
  ...[...'⁰¹²³⁴⁵⁶⁷⁸⁹'].map((c, k) => [c, String(k)]),
  ...[...'₀₁₂₃₄₅₆₇₈₉'].map((c, k) => [c, String(k)]),
  ['⁺', '+'], ['⁻', '-'], ['⁼', '='], ['⁽', '('], ['⁾', ')'], ['₊', '+'], ['₋', '-'], ['₌', '='], ['₍', '('], ['₎', ')'],
])
const script = (c: string) => SCRIPT[c] ?? c

/**
 * mine：读入器的全部文字（按 pandoc 的顺序：正文各块依次，脚注放最后）。
 * plain：pandoc 的输出。footnotes：脚注个数。
 */
export function comparePlain(mine: string, plain: string, footnotes: number, fld: readonly string[] = [], alts: readonly string[] = []): PlainCompare {
  // pandoc 那边逐字标出哪些是它加的记号
  const kind: (Kind | undefined)[] = new Array(plain.length)
  const span: number[] = new Array(plain.length).fill(-1)
  let spans = 0
  const mark = (a: number, b: number, k: Kind) => {
    const s = spans++
    for (let i = a; i < b; i++) {
      kind[i] = k
      span[i] = s
    }
  }
  const spanKind: Kind[] = []
  const markRe = (re: RegExp, k: Kind, group?: number) => {
    for (const m of plain.matchAll(re)) {
      let a = m.index
      let text = m[0]
      if (group !== undefined && m[group] !== undefined) {
        a += m[0].indexOf(m[group])
        text = m[group]
      }
      spanKind[spans] = k
      mark(a, a + text.length, k)
    }
  }
  markRe(/^[ \t]*[-=+:|][-=+:| \t]*$/gm, 'rule')
  for (const m of plain.matchAll(/^[ \t]*\|.*$/gm)) for (let i = m.index; i < m.index + m[0].length; i++) if (plain[i] === '|') ((spanKind[spans] = 'rule'), mark(i, i + 1, 'rule'))
  markRe(/^[ \t]*((?:\d+|[a-zA-Z]|[ivxlcdmIVXLCDM]+)[.)]|\(\d+\)|[-*+•])(?=[ \t])/gm, 'list', 1)
  for (const m of plain.matchAll(/[\^_]\(/g)) {
    spanKind[spans] = 'supsub'
    mark(m.index, m.index + 2, 'supsub')
    const close = plain.indexOf(')', m.index + 2)
    if (close > 0) {
      spanKind[spans] = 'supsub'
      mark(close, close + 1, 'supsub')
    }
  }
  markRe(/\[\]/g, 'image')
  for (const alt of new Set(alts)) markRe(new RegExp(`\\[${alt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]`, 'g'), 'image')
  markRe(/\[\d+\]/g, 'fnmark')

  const pan: { c: string; k?: Kind; s: number }[] = []
  for (let i = 0; i < plain.length; i++) if (!WS.test(plain[i]!)) pan.push({ c: script(plain[i]!), k: kind[i], s: span[i]! })
  const me = [...mine].filter((c) => !WS.test(c)).map(script).join('')

  const used = new Map<number, number>() // span → 被跳过的字数
  const size = new Map<number, number>()
  for (const p of pan) if (p.s >= 0) size.set(p.s, (size.get(p.s) ?? 0) + 1)
  const queue = [...fld]
  let fldUsed = 0
  let i = 0
  let j = 0
  while (i < me.length || j < pan.length) {
    if (i < me.length && j < pan.length && me[i] === pan[j]!.c) {
      i++
      j++
      continue
    }
    if (j < pan.length && pan[j]!.k) {
      used.set(pan[j]!.s, (used.get(pan[j]!.s) ?? 0) + 1)
      j++
      continue
    }
    const q = queue.findIndex((x) => me.startsWith(x, i))
    if (i < me.length && q >= 0) {
      i += queue[q]!.length
      queue.splice(q, 1)
      fldUsed++
      continue
    }
    const skipped = countSkipped(used, size, spanKind)
    return { ok: false, mismatch: { mine: me.slice(Math.max(0, i - 20), i + 20), pandoc: pan.slice(Math.max(0, j - 20), j + 20).map((x) => x.c).join('') }, skipped, fldSimple: fldUsed, minePos: i, minLen: me.length }
  }
  const skipped = countSkipped(used, size, spanKind)
  const ok = skipped.fnmark === 2 * footnotes
  return { ok, skipped, fldSimple: fldUsed, minePos: i, minLen: me.length, ...(ok ? {} : { mismatch: { mine: `脚注标记跳过了 ${skipped.fnmark} 个，应是 ${2 * footnotes} 个`, pandoc: '' } }) }
}

function countSkipped(used: Map<number, number>, size: Map<number, number>, spanKind: Kind[]): Record<Kind, number> {
  const out: Record<Kind, number> = { rule: 0, list: 0, supsub: 0, image: 0, fnmark: 0 }
  for (const [s, n] of used) if (n === size.get(s)) out[spanKind[s]!]++
  return out
}
