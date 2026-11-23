// Markdown → 原始块（SPEC 3.6 第一步）。只搬运文字、记线索，不判断角色。
//
// 认得：ATX 和 Setext 标题、段落、GFM 管道表格、图片、有序和无序列表、引用块、代码块、
// 脚注（[^名字] 和 [^名字]: 内容）、行内加粗斜体、<sup>/<sub>、链接（只留文字）。
// 规矩和 docx 读入器一样：列表的编号只进 clues.numbering；脚注块紧跟在引用它的块后面；
// 图片单独成块，图片的替代文字（alt）不丢，单独成一个段落块跟在图片后面。
// 段内的软换行：两边都是中日韩文字时直接相连，否则算一个空格（和渲染出来的样子一致）。

import fs from 'node:fs'
import nodePath from 'node:path'
import type { Clues, Inline, RawBlock, RawCell } from '../model.ts'
import type { IngestResult } from './docx.ts'
import { finishInlines } from './inline.ts'

export interface MarkdownOptions {
  /** 图片相对路径的起点（一般是 md 文件所在目录）。 */
  baseDir?: string
  /** 图片复制到哪个目录。不给就不复制，src 是解析后的绝对路径（有 baseDir 时）或原样。 */
  imageDir?: string
}

type Fmt = { b?: boolean; i?: boolean; sup?: boolean; sub?: boolean }
type Piece = { kind: 'inl'; x: Inline } | { kind: 'img'; src: string; alt: string }

const TAG_FMT: Record<string, keyof Fmt> = { sup: 'sup', sub: 'sub', b: 'b', strong: 'b', i: 'i', em: 'i' }
const BR = '\u2028' // 硬换行的占位（行尾两个空格或反斜杠）
const CJK = /[⺀-鿿豈-﫿＀-￯　-〿]/

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', mdash: '—', ndash: '–', hellip: '…', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', middot: '·', times: '×' }

function joinLines(lines: readonly string[]): string {
  let s = ''
  lines.forEach((raw, k) => {
    let line = raw.replace(/^[ \t]+/, '')
    let hard = false
    if (k < lines.length - 1) {
      if (/ {2,}$/.test(line)) hard = true
      else if (/\\$/.test(line)) {
        hard = true
        line = line.slice(0, -1)
      }
    }
    line = line.replace(/[ \t]+$/, '')
    if (k > 0) {
      const prev = s.at(-1) ?? ''
      if (prev !== BR && !(CJK.test(prev) && CJK.test(line[0] ?? ''))) s += ' '
    }
    s += line
    if (hard) s += BR
  })
  return s
}

// ---------------------------------------------------------------- 行内

class InlineParser {
  readonly refs: Map<string, string>
  readonly notes: string[] = []
  constructor(refs: Map<string, string>) {
    this.refs = refs
  }

  parse(s: string, base: Fmt = {}): Piece[] {
    const out: Piece[] = []
    let buf = ''
    let cur: Fmt = { ...base }
    const flush = () => {
      if (buf) out.push({ kind: 'inl', x: { t: 'text', text: buf, ...cur } })
      buf = ''
    }
    let k = 0
    // 打开着的 HTML 格式标签（<sup>、<b>……）；当前格式 = 外层格式 + 这些标签
    const tagStack: (keyof Fmt)[] = []
    const retag = () => {
      flush()
      cur = { ...base }
      for (const t of tagStack) cur[t] = true
    }
    while (k < s.length) {
      const c = s[k]!
      if (c === '\\' && k + 1 < s.length && /[!-/:-@[-`{-~]/.test(s[k + 1]!)) {
        buf += s[k + 1]
        k += 2
        continue
      }
      if (c === BR) {
        flush()
        out.push({ kind: 'inl', x: { t: 'br' } })
        k++
        continue
      }
      if (c === '`') {
        const run = /^`+/.exec(s.slice(k))![0]
        const end = s.indexOf(run, k + run.length)
        if (end > 0) {
          buf += s.slice(k + run.length, end).replace(/^ (.*) $/, '$1')
          k = end + run.length
          continue
        }
      }
      if (c === '&') {
        const m = /^&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/.exec(s.slice(k))
        if (m) {
          const e = m[1]!
          const v = e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e]
          if (v !== undefined) {
            buf += v
            k += m[0].length
            continue
          }
        }
      }
      if (c === '!' && s[k + 1] === '[') {
        const m = this.link(s, k + 1)
        if (m) {
          flush()
          out.push({ kind: 'img', src: m.url, alt: m.text })
          k = m.end
          continue
        }
      }
      if (c === '[') {
        const fn = /^\[\^([^\]\s]+)\]/.exec(s.slice(k))
        if (fn) {
          flush()
          out.push({ kind: 'inl', x: { t: 'fnref', note: fn[1]! } })
          this.notes.push(fn[1]!)
          k += fn[0].length
          continue
        }
        const m = this.link(s, k)
        if (m) {
          flush()
          out.push(...this.parse(m.text, cur))
          k = m.end
          continue
        }
      }
      if (c === '<') {
        const auto = /^<((?:https?|ftp|mailto):[^\s<>]+)>/i.exec(s.slice(k))
        if (auto) {
          buf += auto[1]
          k += auto[0].length
          continue
        }
        const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>/.exec(s.slice(k))
        if (tag) {
          const close = tag[1] === '/'
          const name = tag[2]!.toLowerCase()
          const key = TAG_FMT[name]
          if (name === 'br') {
            flush()
            out.push({ kind: 'inl', x: { t: 'br' } })
          } else if (key) {
            if (!close) tagStack.push(key)
            else if (tagStack.lastIndexOf(key) >= 0) tagStack.splice(tagStack.lastIndexOf(key), 1)
            retag()
          }
          // 其他 HTML 标签不是文字，去掉，标签之间的文字照留
          k += tag[0].length
          continue
        }
        if (s.startsWith('<!--', k)) {
          const end = s.indexOf('-->', k)
          if (end > 0) {
            k = end + 3
            continue
          }
        }
      }
      if (c === '*' || c === '_') {
        const m = this.emphasis(s, k)
        if (m) {
          flush()
          out.push(...this.parse(m.inner, { ...cur, ...(m.len >= 2 ? { b: true } : {}), ...(m.len !== 2 ? { i: true } : {}) }))
          k = m.end
          continue
        }
      }
      buf += c
      k++
    }
    flush()
    return out
  }

  /** [文字](地址 "标题")、[文字][引用]、[引用]（有定义时）。k 指向 '['。 */
  private link(s: string, k: number): { text: string; url: string; end: number } | undefined {
    let depth = 0
    let j = k
    for (; j < s.length; j++) {
      if (s[j] === '\\') {
        j++
        continue
      }
      if (s[j] === '[') depth++
      else if (s[j] === ']' && --depth === 0) break
    }
    if (j >= s.length) return undefined
    const text = s.slice(k + 1, j)
    if (s[j + 1] === '(') {
      const m = /^\(\s*(<[^>]*>|[^\s)]*)(?:\s+("[^"]*"|'[^']*'|\([^)]*\)))?\s*\)/.exec(s.slice(j + 1))
      if (m) return { text, url: m[1]!.replace(/^<|>$/g, ''), end: j + 1 + m[0].length }
      return undefined
    }
    if (s[j + 1] === '[') {
      const m = /^\[([^\]]*)\]/.exec(s.slice(j + 1))
      if (m) {
        const url = this.refs.get((m[1] || text).toLowerCase())
        if (url !== undefined) return { text, url, end: j + 1 + m[0].length }
      }
      return undefined
    }
    const url = this.refs.get(text.toLowerCase())
    return url !== undefined ? { text, url, end: j + 1 } : undefined
  }

  /** *斜体*、**加粗**、***加粗斜体***（_ 同理，但 _ 不在词中间起止）。 */
  private emphasis(s: string, k: number): { inner: string; len: number; end: number } | undefined {
    const ch = s[k]!
    const run = new RegExp(`^\\${ch}{1,3}`).exec(s.slice(k))![0]
    const len = run.length
    const after = s[k + len] ?? ''
    if (!after || /\s/.test(after)) return undefined
    if (ch === '_' && /[\p{L}\p{N}]/u.test(s[k - 1] ?? '')) return undefined
    const closer = ch.repeat(len)
    for (let j = s.indexOf(closer, k + len); j > 0; j = s.indexOf(closer, j + 1)) {
      if (/\s/.test(s[j - 1]!)) continue
      if (s[j + len] === ch) continue // 更长的分隔符串，不是这一对
      if (ch === '_' && /[\p{L}\p{N}]/u.test(s[j + len] ?? '')) continue
      return { inner: s.slice(k + len, j), len, end: j + len }
    }
    return undefined
  }
}

// ---------------------------------------------------------------- 块

interface MdBlock {
  kind: 'heading' | 'p' | 'li' | 'table' | 'quote' | 'code'
  text: string
  line: number
  level?: number
  numbering?: string
  rows?: string[][]
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/
const INDENT_CODE = /^(?: {4}|\t)/
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const LIST = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)$/
const QUOTE = /^ {0,3}> ?(.*)$/
const DELIM = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/

function splitRow(line: string): string[] {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  let code = false
  for (let k = 0; k < s.length; k++) {
    const c = s[k]!
    if (c === '\\' && s[k + 1] === '|') {
      cur += '|'
      k++
    } else if (c === '`') {
      code = !code
      cur += c
    } else if (c === '|' && !code) {
      cells.push(cur.trim())
      cur = ''
    } else cur += c
  }
  cells.push(cur.trim())
  return cells
}

function blocksOf(lines: readonly string[], first: number): MdBlock[] {
  const out: MdBlock[] = []
  let i = 0
  const n = lines.length
  const startsBlock = (k: number) => {
    const l = lines[k]!
    return !l.trim() || INDENT_CODE.test(l) || FENCE.test(l) || ATX.test(l) || HR.test(l) || QUOTE.test(l) || (LIST.test(l) && /^[ \t]*([-*+]|1[.)])[ \t]/.test(l)) || (l.includes('|') && k + 1 < n && DELIM.test(lines[k + 1]!) && lines[k + 1]!.includes('-'))
  }
  const listCounters = new Map<number, { next: number; delim: string }>()
  while (i < n) {
    const line = lines[i]!
    const at = first + i
    if (!line.trim()) {
      i++
      continue
    }
    const fence = FENCE.exec(line)
    if (fence) {
      const close = new RegExp(`^ {0,3}${fence[1]![0]}{${fence[1]!.length},}[ \\t]*$`)
      const body: string[] = []
      i++
      while (i < n && !close.test(lines[i]!)) body.push(lines[i++]!)
      i++
      out.push({ kind: 'code', text: body.join(BR), line: at })
      continue
    }
    if (INDENT_CODE.test(line)) {
      const body: string[] = []
      while (i < n) {
        const l = lines[i]!
        if (INDENT_CODE.test(l)) {
          body.push(l)
          i++
          continue
        }
        // A blank line belongs to an indented code block only when another
        // indented line follows it.  Keep it verbatim in that case.
        if (!l.trim() && i + 1 < n && INDENT_CODE.test(lines[i + 1]!)) {
          body.push(l)
          i++
          continue
        }
        break
      }
      out.push({ kind: 'code', text: body.join(BR), line: at })
      continue
    }
    const atx = ATX.exec(line)
    if (atx) {
      out.push({ kind: 'heading', level: atx[1]!.length, text: atx[2] ?? '', line: at })
      i++
      continue
    }
    if (line.trimStart().startsWith('<!--')) {
      while (i < n && !lines[i]!.includes('-->')) i++
      i++
      continue
    }
    if (line.includes('|') && i + 1 < n && DELIM.test(lines[i + 1]!) && lines[i + 1]!.includes('-')) {
      const rows = [splitRow(line)]
      i += 2
      while (i < n && lines[i]!.trim() && lines[i]!.includes('|')) rows.push(splitRow(lines[i++]!))
      out.push({ kind: 'table', text: '', rows, line: at })
      continue
    }
    if (HR.test(line)) {
      i++
      continue
    }
    const li = LIST.exec(line)
    if (!li) listCounters.clear() // 不在列表里了：列表的计数清掉
    const q = QUOTE.exec(line)
    if (q) {
      const body: string[] = []
      while (i < n && lines[i]!.trim() && (QUOTE.test(lines[i]!) || !startsBlock(i))) body.push(QUOTE.exec(lines[i++]!)?.[1] ?? lines[i - 1]!)
      // 引用块里面按块再读一遍，标成 quote
      for (const b of blocksOf(body, at)) out.push({ ...b, kind: b.kind === 'p' ? 'quote' : b.kind })
      continue
    }
    if (li) {
      const indent = li[1]!.replace(/\t/g, '    ').length
      const marker = li[2]!
      const body = [li[4]!]
      const contIndent = indent + marker.length + (li[3]!.length || 1)
      i++
      while (i < n) {
        const l = lines[i]!
        if (!l.trim()) {
          // 空行后面缩进够的行还属于这一项（多段的列表项），否则结束
          const nx = lines[i + 1]
          if (nx !== undefined && nx.trim() && nx.replace(/\t/g, '    ').search(/\S/) >= contIndent && !LIST.test(nx)) {
            body.push('')
            i++
            continue
          }
          break
        }
        if (LIST.test(l) || (startsBlock(i) && l.replace(/\t/g, '    ').search(/\S/) < contIndent)) break
        body.push(l)
        i++
      }
      let numbering: string
      if (/^\d/.test(marker)) {
        const delim = marker.at(-1)!
        const c = listCounters.get(indent)
        const start = Number.parseInt(marker, 10)
        const v = c && c.delim === delim ? c.next : start
        listCounters.set(indent, { next: v + 1, delim })
        numbering = `${v}${delim}`
      } else numbering = '•'
      for (const k of [...listCounters.keys()]) if (k > indent) listCounters.delete(k)
      const paras = body.join('\n').split(/\n\s*\n/)
      out.push({ kind: 'li', text: joinLines(paras[0]!.split('\n')), numbering, line: at })
      for (const p of paras.slice(1)) out.push({ kind: 'p', text: joinLines(p.split('\n')), line: at })
      continue
    }
    // 段落；下一行是 === 或 --- 时是 Setext 标题
    const body: string[] = [line]
    i++
    let level: number | undefined
    while (i < n) {
      const l = lines[i]!
      if (/^ {0,3}=+[ \t]*$/.test(l)) {
        level = 1
        i++
        break
      }
      if (/^ {0,3}-+[ \t]*$/.test(l)) {
        level = 2
        i++
        break
      }
      if (startsBlock(i)) break
      body.push(l)
      i++
    }
    if (level) out.push({ kind: 'heading', level, text: joinLines(body), line: at })
    else out.push({ kind: 'p', text: joinLines(body), line: at })
  }
  return out
}

// ---------------------------------------------------------------- 入口

export function readMarkdown(src: string, opts: MarkdownOptions = {}): IngestResult {
  const warnings: string[] = []
  let lines = src.replace(/\r\n?/g, '\n').replace(/^\ufeff/, '').split('\n')
  let offset = 1
  // YAML 头
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex((l, k) => k > 0 && /^(---|\.\.\.)\s*$/.test(l))
    if (end > 0 && end < 80) {
      warnings.push('文件开头的 YAML 头（元数据）没有读进来')
      lines = lines.slice(end + 1)
      offset += end + 1
    }
  }
  // 脚注定义、链接定义先拿出来。代码块里的行必须原样留下，不能被当成定义。
  const notes = new Map<string, string[]>()
  const refs = new Map<string, string>()
  const kept: string[] = []
  const keptLine: number[] = []
  let fence: { ch: string; len: number } | undefined
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k]!
    if (fence) {
      kept.push(l)
      keptLine.push(k + offset)
      const close = new RegExp(`^ {0,3}${fence.ch}{${fence.len},}[ \\t]*$`)
      if (close.test(l)) fence = undefined
      continue
    }
    const opening = FENCE.exec(l)
    if (opening) {
      fence = { ch: opening[1]![0]!, len: opening[1]!.length }
      kept.push(l)
      keptLine.push(k + offset)
      continue
    }
    if (INDENT_CODE.test(l)) {
      kept.push(l)
      keptLine.push(k + offset)
      continue
    }
    const fn = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/.exec(l)
    if (fn) {
      const body = [fn[2]!]
      while (k + 1 < lines.length && (/^( {2,}|\t)\S/.test(lines[k + 1]!) || (lines[k + 1]!.trim() === '' && /^( {4,}|\t)\S/.test(lines[k + 2] ?? '')))) body.push(lines[++k]!.trim())
      notes.set(fn[1]!, body.filter((x) => x !== ''))
      kept.push('')
      keptLine.push(k + offset)
      continue
    }
    const ref = /^ {0,3}\[([^\]^][^\]]*)\]:\s*(<[^>]*>|\S+)(?:\s+("[^"]*"|'[^']*'|\([^)]*\)))?\s*$/.exec(l)
    if (ref) {
      refs.set(ref[1]!.toLowerCase(), ref[2]!.replace(/^<|>$/g, ''))
      kept.push('')
      keptLine.push(k + offset)
      continue
    }
    kept.push(l)
    keptLine.push(k + offset)
  }

  const blocks: RawBlock[] = []
  let seq = 0
  const nextId = () => `b${++seq}`
  const emitted = new Set<string>()
  const ip = new InlineParser(refs)
  const noteId = (label: string) => `fn-${label}`
  const imageSrc = (url: string) => {
    if (/^[a-z]+:\/\//i.test(url) || url.startsWith('data:')) {
      warnings.push(`图片 ${url.slice(0, 60)} 不是本地文件，没有复制`)
      return url
    }
    const abs = opts.baseDir ? nodePath.resolve(opts.baseDir, decodeURI(url)) : url
    if (!opts.imageDir) return abs
    if (!fs.existsSync(abs)) {
      warnings.push(`图片 ${url} 找不到`)
      return abs
    }
    fs.mkdirSync(opts.imageDir, { recursive: true })
    const file = nodePath.resolve(opts.imageDir, nodePath.basename(abs))
    if (nodePath.resolve(abs) !== file) fs.copyFileSync(abs, file)
    return file
  }

  const inlinesOf = (pieces: Piece[]): Inline[] => pieces.flatMap((p) => (p.kind === 'inl' ? [fixNote(p.x)] : []))
  const fixNote = (x: Inline): Inline => (x.t === 'fnref' ? { t: 'fnref', note: noteId(x.note) } : x)

  const flushNotes = (labels: string[]) => {
    for (const label of labels) {
      const id = noteId(label)
      if (emitted.has(id)) continue
      emitted.add(id)
      const body = notes.get(label)
      if (!body) {
        warnings.push(`脚注 [^${label}] 没有定义`)
        continue
      }
      const sub = new InlineParser(refs)
      const content = finishInlines(inlinesOf(sub.parse(joinLines(body))))
      blocks.push({ id, content, clues: { shape: 'paragraph', style: 'footnote' } })
      flushNotes(sub.notes)
    }
  }

  const textClues = (content: Inline[]): Partial<Clues> => {
    const texts = content.filter((x): x is Extract<Inline, { t: 'text' }> => x.t === 'text' && x.text.trim() !== '')
    return texts.length ? { bold: texts.every((x) => x.b) } : {}
  }

  for (const b of blocksOf(kept, 0)) {
    const at = `line ${keptLine[b.line] ?? b.line + offset}`
    ip.notes.length = 0
    if (b.kind === 'table') {
      const rows: RawCell[][] = b.rows!.map((r) => r.map((c) => ({ content: finishInlines(inlinesOf(ip.parse(c))) })))
      blocks.push({ id: nextId(), content: [], clues: { shape: 'table', style: 'table', at }, table: { rows, headerRows: 1 } })
      flushNotes([...ip.notes])
      continue
    }
    if (b.kind === 'code') {
      // 代码块原样：不解析行内格式，换行是硬换行
      const content: Inline[] = b.text.split(BR).flatMap((line, k) => [...(k ? [{ t: 'br' } as const] : []), ...(line ? [{ t: 'text' as const, text: line }] : [])])
      if (content.length) blocks.push({ id: nextId(), content, clues: { shape: 'paragraph', style: 'code', at } })
      continue
    }
    const pieces = ip.parse(b.text)
    const style = b.kind === 'heading' ? `h${b.level}` : b.kind === 'quote' ? 'blockquote' : b.kind
    // 图片单独成块；替代文字（alt）跟在图片后面单独成一个段落块
    let segs: Piece[][] = [[]]
    for (const p of pieces) {
      if (p.kind === 'img') segs.push([p], [])
      else segs.at(-1)!.push(p)
    }
    segs = segs.filter((s) => s.length && (s[0]!.kind === 'img' || s.some((p) => p.kind === 'inl' && ((p.x.t === 'text' && p.x.text.trim()) || p.x.t === 'fnref'))))
    let first = true
    for (const s of segs) {
      const head = s[0]!
      if (head.kind === 'img') {
        blocks.push({ id: nextId(), content: [], clues: { shape: 'image', style: 'img', at }, image: { src: imageSrc(head.src) } })
        if (head.alt.trim()) {
          const content = finishInlines(inlinesOf(new InlineParser(refs).parse(head.alt)))
          blocks.push({ id: nextId(), content, clues: { shape: 'paragraph', style: 'img-alt', at } })
        }
        continue
      }
      const content = finishInlines(inlinesOf(s))
      const clues: Clues = { shape: 'paragraph', style, ...(b.level ? { outline: b.level } : {}), ...textClues(content), ...(first && b.numbering ? { numbering: b.numbering } : {}), at }
      if (b.kind === 'heading') delete clues.bold
      blocks.push({ id: nextId(), content, clues })
      first = false
    }
    if (segs.length > 1) warnings.push(`段落里夹着图片，按原顺序拆成了几块（${at}）`)
    flushNotes([...ip.notes])
  }
  const left = [...notes.keys()].filter((l) => !emitted.has(noteId(l)))
  if (left.length) {
    warnings.push(`有 ${left.length} 个脚注定义了但正文里没有引用，放在最后：${left.join('、')}`)
    flushNotes(left)
  }
  return { blocks, warnings, missed: [] }
}

export function ingestMarkdown(file: string, opts: Omit<MarkdownOptions, 'baseDir'> = {}): IngestResult {
  return readMarkdown(fs.readFileSync(file, 'utf8'), { ...opts, baseDir: nodePath.dirname(nodePath.resolve(file)) })
}
