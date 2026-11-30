/**
 * 交付前核对（P14 第 6 项）：交出去的 PDF 和 Word，由代码再看三件事，不过的不能说“排好了”。
 *
 * 1. 编号齐不齐、连不连续：各级标题、图题表题、参考文献。期望的编号来自 Doc（标题、参考文献的 label，图题表题正文开头的“图2-1”），
 *    PDF 按对照表找到每一块的第一行、Word 按段落找到同一段，看印出来的编号和原稿的数值对不对得上（写法可以按规范换，数值不能变）。
 *    原稿自己跳号、重号的记成原稿的问题（owner 'source'），不挡交付；成品和原稿对不上的才是排版的问题（owner 'typeset'）。
 *    正文文字核对（textSame）对标题编号只看题名、对参考文献先去编号，编号整条丢了也能过，所以这里单独查。
 * 2. 康熙部首：PDF 文字层（mutool 取的就是复制、检索、查重拿到的字）和 Word 文字里不能有 U+2F00–U+2FDF、U+2E80–U+2EFF
 *    （看着是“文”，取出来是“⽂”）。原稿里本来就有的算原稿的。
 * 3. 看不见的字：PDF 里白字（下面没有深色底）、被后画的不透明色块或图片盖住、在页面外、被裁掉、文字模式 3、透明、小于 1 磅；
 *    Word 里 w:vanish、w:specVanish、和底色一样（含白字）、小于 1 磅。
 *
 * ok 只看 owner 为 typeset 的问题。量不了的（本机没有 mutool）写进 notChecked，不算过也不算不过，由调用方如实交代。
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import type { Doc, Engine, FlowEntry, PageLines, Profile } from './engine.ts'

export interface PreflightIssue {
  check: 'numbering' | 'kangxi' | 'invisible' | 'pagenum' | 'header' | 'blank' | 'declaration' | 'overlap' | 'emoji'
  where: 'pdf' | 'word'
  /** 一句人话，引的原文不超过 20 字。 */
  what: string
  page?: number
  pages?: number[]
  owner: 'typeset' | 'source'
}

export interface Preflight {
  ok: boolean
  issues: PreflightIssue[]
  counted: { headings: number; captions: number; refs: number; pdfChars: number; wordChars: number }
  /** 这一次没能查的（如本机没有 mutool，PDF 的文字层没查）。没有就不写。 */
  notChecked?: string[]
}

export interface PreflightInput {
  pdf: Uint8Array
  /** out.map.json 的 entries。 */
  map: FlowEntry[]
  /** 实际排进 PDF 的文档（doc.typeset.json）。 */
  doc: Doc
  docx?: Uint8Array
  /** 拿掉排不了的块以前的文档（doc.json）。给了它，Doc 里的跳号只有原稿本来就有的才算原稿的。 */
  original?: Doc
  /** 成品的格式档案与页表（给了时核对页码有无/连续、页眉占位词/文件名、多余空白页与重复声明页，P17a 第 13 项）。 */
  profile?: Profile
  pageTable?: readonly { page: number; group?: string; kind?: string; blank?: boolean; number?: string; header?: string }[]
  paperName?: string
  /** mutool 的路径，默认 PATH 里的 mutool。 */
  mutool?: string
}

type Kind = 'heading' | 'caption' | 'ref'

/** 读出来的编号。own 是这一级自己的号；key 相同的一组要从 1 连续往下数。 */
interface Num {
  path: number[]
  own: number
  /** 编号本身的写法（去空白），报问题时引用。 */
  text: string
  /** 图题表题：图 / 表 / Figure / Table（大小写、缩写归一）。 */
  word?: string
  letter?: string
  appendix?: boolean
}

interface Want {
  id: string
  kind: Kind
  level?: number
  /** 在章里的标题（连续性只查章里的标题）。 */
  chapter: boolean
  /** 编号后面的文字（去空白），用来在成品里认出编号在哪儿结束。 */
  body: string
  num?: Num
  key?: string
}

// ---------------------------------------------------------------- 编号的读法

const squash = (s: string) => s.replace(/[\s\u00a0\u3000\u200b-\u200d\ufeff]+/g, '')
const cut = (s: string, n = 20) => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s)

const CN: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
const CN_RE = '[〇零一二两三四五六七八九十百]'

function cnInt(s: string): number | undefined {
  if (/^\d+$/.test(s)) return Number(s)
  const cs = [...s]
  if (!cs.length || cs.some((c) => !(c in CN) && c !== '十' && c !== '百')) return undefined
  if (!cs.some((c) => c === '十' || c === '百')) return Number(cs.map((c) => CN[c]).join(''))
  let total = 0
  let digit = 0
  for (const c of cs) {
    if (c === '十' || c === '百') {
      total += (digit || 1) * (c === '十' ? 10 : 100)
      digit = 0
    } else digit = CN[c]!
  }
  return total + digit
}

const letterNo = (c: string) => c.toUpperCase().charCodeAt(0) - 64

/** 标题开头的编号（输入已去空白）：第X章、Chapter N、附录A、A.1、1.2.3、（一）、一、。读不出返回 undefined。 */
export function headingNumber(s: string): Num | undefined {
  let m: RegExpExecArray | null
  const one = (n: number | undefined, text: string, extra: Partial<Num> = {}): Num | undefined => (n === undefined ? undefined : { path: [n], own: n, text, ...extra })
  if ((m = new RegExp(`^第(${CN_RE}+|\\d+)章`).exec(s))) return one(cnInt(m[1]!), m[0])
  if ((m = /^chapter(\d+)/i.exec(s))) return one(Number(m[1]), m[0])
  if ((m = /^附录([A-Z])(?![a-z])/.exec(s))) return one(letterNo(m[1]!), m[0], { appendix: true })
  if ((m = /^([A-Z])((?:[.．]\d+)+)/.exec(s))) {
    const path = [letterNo(m[1]!), ...m[2]!.slice(1).split(/[.．]/).map(Number)]
    return { path, own: path.at(-1)!, text: m[0], appendix: true }
  }
  if ((m = new RegExp(`^[（(【\\[](${CN_RE}+|\\d+)[）)】\\]]`).exec(s))) return one(cnInt(m[1]!), m[0])
  if ((m = /^(\d{1,2})[.．]([A-Z])((?:[.．]\d+)*)(?![A-Za-z\d])/.exec(s))) {
    const tail = m[3] ? m[3].slice(1).split(/[.．]/).map(Number) : []
    const path = [Number(m[1]), letterNo(m[2]!), ...tail]
    return { path, own: path.at(-1)!, text: m[0] }
  }
  // 一两位数字起头（三位以上多半是年份，如“2020年以来”）
  if ((m = /^(\d{1,2}(?:[.．]\d+)*)(?!\d)/.exec(s))) {
    const path = m[1]!.split(/[.．]/).map(Number)
    return { path, own: path.at(-1)!, text: m[0] }
  }
  if ((m = new RegExp(`^(${CN_RE}+)[、.．]`).exec(s))) return one(cnInt(m[1]!), m[0])
  return undefined
}

/** 图题表题开头的编号（原文，可带空白）：图2-1、表 3.2、表 3.B.1、图 5.A.2、Figure 1-1、Table A1。续表不算。 */
export function captionNumber(raw: string): (Num & { end: number }) | undefined {
  const pm = /^\s*(图|表|(?:figure|table)(?![a-z])|(?:fig|tab)(?:\.|(?![a-z])))/i.exec(raw)
  if (!pm) return undefined
  const w = pm[1]!.toLowerCase()
  const word = w === '图' || w === '表' ? w : w.startsWith('f') ? 'Figure' : 'Table'
  let pos = pm[0].length
  let letter: string | undefined
  const lm = /^\s*([A-Z])(?![A-Za-z])\s*[-.．]?\s*(?=\d)/.exec(raw.slice(pos))
  if (lm) {
    letter = lm[1]!.toUpperCase()
    pos += lm[0].length
  }
  const first = /^\s*[-.．]?\s*(\d{1,3})(?!\d)/.exec(raw.slice(pos))
  if (!first) return undefined
  pos += first[0].length
  const path: number[] = [Number(first[1])]
  for (let depth = 0; depth < 5; depth += 1) {
    const segLetter = /^[-.．—–‐−_]([A-Z])(?![A-Za-z])/.exec(raw.slice(pos))
    if (segLetter) {
      path.push(letterNo(segLetter[1]!))
      pos += segLetter[0].length
      continue
    }
    const segNum = /^\s*[-.．—–‐−_]\s*(\d{1,3})(?!\d)/.exec(raw.slice(pos))
    if (segNum) {
      path.push(Number(segNum[1]))
      pos += segNum[0].length
      continue
    }
    break
  }
  return {
    path,
    own: path.at(-1)!,
    text: squash(raw.slice(0, pos)),
    word,
    ...(letter ? { letter } : {}),
    end: pos,
  }
}

/** 参考文献开头的序号：[1]、［1］、1.、(1)；整段只有数字（Word 自动编号“%1”）也算。开头是年份这类不带括号、标点的数字不算。 */
export function refNumber(s: string): Num | undefined {
  const t = squash(s)
  const m = /^[[［【(（](\d+)[\]］】)）]|^(\d+)[.．、)）]|^(\d+)$/.exec(t)
  if (!m) return undefined
  const n = Number(m[1] ?? m[2] ?? m[3])
  return { path: [n], own: n, text: m[0] }
}

const LEVEL = ['', '一级标题', '二级标题', '三级标题', '四级标题']
const nameOf = (w: { kind: Kind; level?: number; num?: Num }) =>
  w.kind === 'ref' ? '参考文献' : w.kind === 'heading' ? (LEVEL[w.level ?? 1] ?? '标题') : w.num?.word === '表' || w.num?.word === 'Table' ? '表题' : '图题'

/** 同一组（key 相同）要从 1 连续往下数。返回断开的地方。 */
function breaks<T extends { key?: string; num?: Num }>(seq: readonly T[]): { prev?: T; cur: T; why: 'skip' | 'dup' | 'start' }[] {
  const last = new Map<string, T>()
  const out: { prev?: T; cur: T; why: 'skip' | 'dup' | 'start' }[] = []
  for (const cur of seq) {
    if (!cur.key || !cur.num) continue
    const prev = last.get(cur.key)
    const want = (prev?.num?.own ?? 0) + 1
    if (cur.num.own !== want) out.push({ ...(prev ? { prev } : {}), cur, why: prev ? (cur.num.own === prev.num!.own ? 'dup' : 'skip') : 'start' })
    last.set(cur.key, cur)
  }
  return out
}

/** 给一串编号定组：标题按上一级分组（1.2 的组是“1”；“（1）”这类只写本级的，组是它前面最近的上一级标题），图表按词和章，参考文献一组。 */
function assignKeys<T extends { kind: Kind; level?: number; num?: Num; key?: string }>(seq: T[]): T[] {
  const parents: number[] = []
  seq.forEach((x, i) => {
    if (x.kind === 'heading') {
      const lv = x.level ?? 1
      parents[lv] = i
      parents.length = lv + 1
      if (!x.num) return
      const app = x.num.appendix ? 'A' : ''
      if (x.num.path.length >= 2) x.key = `h${app}:${x.num.path.slice(0, -1).join('.')}`
      else if (lv === 1) x.key = `h${app}1`
      else {
        const parent = [...parents.slice(1, lv)].reverse().find((p) => p !== undefined)
        x.key = `h${lv}@${parent ?? -1}`
      }
    } else if (x.kind === 'caption' && x.num) {
      x.key = `c:${x.num.word}${x.num.letter ?? ''}${x.num.path.length >= 2 ? `:${x.num.path.slice(0, -1).join('.')}` : ''}`
    } else if (x.kind === 'ref' && x.num) x.key = 'r'
  })
  return seq
}

function breakText(b: { prev?: { num?: Num }; cur: { kind: Kind; level?: number; num?: Num }; why: string }): string {
  const name = nameOf(b.cur)
  const cur = b.cur.num!.text
  if (b.why === 'dup') return `${name}编号“${cut(cur)}”重复`
  if (b.why === 'start') return `${name}“${cut(cur)}”前面缺号（这一组应从 1 开始）`
  return `${name}编号从“${cut(b.prev!.num!.text)}”跳到“${cut(cur)}”`
}

// ---------------------------------------------------------------- 从 Doc 取期望的编号

type Block = Doc['parts'][number]['blocks'][number]

function wantsOf(e: Engine, doc: Doc): { wants: Want[]; unlabeledRefs: { id: string; text: string }[] } {
  const wants: Want[] = []
  const refs: { id: string; text: string; labeled: boolean }[] = []
  const caption = (id: string, content: Parameters<Engine['inlineText']>[0]) => {
    const text = e.inlineText(content)
    const num = captionNumber(text)
    if (num) wants.push({ id, kind: 'caption', chapter: false, body: squash(text.slice(num.end)), num })
  }
  for (const part of doc.parts) {
    for (const b of part.blocks as Block[]) {
      if (b.kind === 'heading') {
        if (!b.label) continue
        const num = headingNumber(squash(b.label))
        wants.push({ id: b.id, kind: 'heading', level: b.level, chapter: part.kind === 'chapter', body: squash(e.inlineText(b.content)), ...(num ? { num } : {}) })
      } else if (b.kind === 'ref') {
        const num = b.label ? refNumber(b.label) : undefined
        refs.push({ id: b.id, text: e.inlineText(b.content), labeled: !!num })
        if (num) wants.push({ id: b.id, kind: 'ref', chapter: false, body: squash(e.inlineText(b.content)), num })
      } else if ((b.kind === 'table' || b.kind === 'figure') && b.caption) caption(b.caption.id, b.caption.content)
      else if (b.kind === 'paragraph' && (b.role === 'table-caption' || b.role === 'figure-caption')) caption(b.id, b.content)
    }
  }
  // 连续性：标题只看章里的，图表、参考文献看全部
  assignKeys(wants.filter((w) => w.kind !== 'heading' || w.chapter))
  const unlabeledRefs = refs.some((r) => r.labeled) ? refs.filter((r) => !r.labeled).map((r) => ({ id: r.id, text: r.text })) : []
  return { wants, unlabeledRefs }
}

/** 印出来的一行（去空白）里，编号到哪儿结束：找题名（或它的开头）在这一行里出现的位置，前面的就是编号。 */
function printedLabel(line: string, body: string): string {
  if (!body) return line
  for (let k = Math.min(body.length, line.length); k >= Math.min(2, body.length); k--) {
    const at = line.indexOf(body.slice(0, k))
    if (at >= 0) return line.slice(0, at)
  }
  return line
}

function parseAs(kind: Kind, s: string): Num | undefined {
  return kind === 'heading' ? headingNumber(s) : kind === 'caption' ? captionNumber(s) : refNumber(s)
}

/** 成品里的编号和原稿的比：读不出是缺编号；数值（和图表的词）不同是印错了。 */
function compare(w: Want, label: string, found: string): string | undefined {
  const name = nameOf(w)
  const what = cut(w.body || w.num?.text || '')
  const got = label ? parseAs(w.kind, label) : undefined
  if (!w.num) return label ? undefined : `${name}“${what}”${found}没有编号`
  if (!got) return `${name}“${what}”${found}没有编号（原稿是“${cut(w.num.text)}”）`
  const pathDiff = got.path.length >= 2 && w.num.path.length >= 2 && got.path.join('.') !== w.num.path.join('.')
  if (got.own !== w.num.own || pathDiff || (w.num.word && got.word && w.num.word !== got.word)) return `${name}“${what}”${found}编号印成“${cut(got.text)}”，原稿是“${cut(w.num.text)}”`
  return undefined
}

// ---------------------------------------------------------------- PDF：编号

function pdfLine(pages: PageLines[], entry: FlowEntry | undefined): { page: number; text: string } | undefined {
  const seg = entry?.segments[0]
  const base = seg?.baselines[0]
  if (!seg || base === undefined) return undefined
  const pl = pages.find((p) => p.page === seg.page)
  if (!pl) return undefined
  const runs = pl.lines
    .filter((l) => Math.abs(l.baseline - base) <= 2)
    .flatMap((l) => l.runs)
    .filter((r) => (r.x0 + r.x1) / 2 >= seg.x0 - 2 && (r.x0 + r.x1) / 2 <= seg.x1 + 2)
    .sort((a, b) => a.x0 - b.x0)
  if (!runs.length) return undefined
  return { page: seg.page, text: squash(runs.map((r) => r.text).join('')) }
}

const PART_KIND: Record<string, { kind: Kind; level?: number }> = {
  一级标题: { kind: 'heading', level: 1 },
  二级标题: { kind: 'heading', level: 2 },
  三级标题: { kind: 'heading', level: 3 },
  四级标题: { kind: 'heading', level: 4 },
  图题: { kind: 'caption' },
  表题: { kind: 'caption' },
  参考文献: { kind: 'ref' },
}

/** 不靠 Doc，只看成品自己：按对照表的部位取标题、图表题、参考文献的第一行，读开头的编号，查连不连续。 */
export function pdfObserved(pages: PageLines[], map: readonly FlowEntry[]): { kind: Kind; level?: number; num?: Num; key?: string; page: number; id: string }[] {
  const seq: { kind: Kind; level?: number; num?: Num; key?: string; page: number; id: string }[] = []
  for (const m of map) {
    const k = PART_KIND[m.part]
    if (!k) continue
    const line = pdfLine(pages, m)
    if (!line) continue
    const num = parseAs(k.kind, line.text)
    seq.push({ ...k, ...(num ? { num } : {}), page: line.page, id: m.id })
  }
  return assignKeys(seq)
}

// ---------------------------------------------------------------- PDF：文字层（mutool trace）

interface Box { x0: number; y0: number; x1: number; y1: number }
interface Glyph { c: string; order: number; x: number; y: number; w: number; size: number; white: boolean; alpha: number; clip?: Box; ignore: boolean }
interface Fill { order: number; box: Box; opaque: boolean; white: boolean }
interface TracePage { page: number; width: number; height: number; glyphs: Glyph[]; fills: Fill[] }

const KANGXI = /[\u2F00-\u2FDF\u2E80-\u2EFF]/

const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (_, x: string) => {
    if (x[0] === '#') return String.fromCodePoint(x[1] === 'x' || x[1] === 'X' ? Number.parseInt(x.slice(2), 16) : Number(x.slice(1)))
    return ({ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" } as Record<string, string>)[x.toLowerCase()]!
  })

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of s.matchAll(/([\w:.-]+)="([^"]*)"/g)) out[m[1]!] = decode(m[2]!)
  return out
}

const nums = (s: string | undefined) => (s ?? '').trim().split(/\s+/).filter(Boolean).map(Number)

function isWhite(space: string | undefined, color: number[]): boolean {
  if (!color.length) return false
  if (color.length === 4 || /cmyk/i.test(space ?? '')) return color.every((v) => v <= 0.06)
  return color.every((v) => v >= 0.94)
}

const apply = (m: number[], x: number, y: number): [number, number] => [m[0]! * x + m[2]! * y + m[4]!, m[1]! * x + m[3]! * y + m[5]!]
const inside = (b: Box, x: number, y: number) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1
const covers = (b: Box, a: Box) => b.x0 <= a.x0 && b.x1 >= a.x1 && b.y0 <= a.y0 && b.y1 >= a.y1
const meet = (a: Box | undefined, b: Box) => (a ? { x0: Math.max(a.x0, b.x0), y0: Math.max(a.y0, b.y0), x1: Math.min(a.x1, b.x1), y1: Math.min(a.y1, b.y1) } : b)

function bbox(pts: [number, number][]): Box {
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) }
}

/** 一个子路径、四个角在一个横平竖直的矩形上：这样的填充才算“盖住”（环形框、曲线形状不算）。 */
function rectOf(pts: [number, number][], moves: number): Box | undefined {
  if (moves !== 1 || pts.length < 4 || pts.length > 5) return undefined
  const b = bbox(pts)
  const on = pts.every(([x, y]) => (Math.abs(x - b.x0) < 0.05 || Math.abs(x - b.x1) < 0.05) && (Math.abs(y - b.y0) < 0.05 || Math.abs(y - b.y1) < 0.05))
  return on ? b : undefined
}

/** 读 mutool trace 的输出：每页的字（位置、颜色、透明度、当时的裁剪区）和按先后次序的不透明填充（矩形、图片）。 */
export function parseTrace(xml: string): TracePage[] {
  const pages: TracePage[] = []
  let page: TracePage | undefined
  let order = 0
  const clips: (Box | undefined)[] = []
  let mask = 0
  let tile = 0
  // 正在读的元素
  let text: { ctm: number[]; white: boolean; alpha: number; ignore: boolean; trm: number[] } | undefined
  let shape: { kind: 'fill' | 'clip'; ctm: number[]; pts: [number, number][]; moves: number; opaque: boolean; white: boolean } | undefined
  const clip = () => clips.reduce<Box | undefined>((a, b) => (b ? meet(a, b) : a), undefined)
  for (const m of xml.matchAll(/<(\/?)([a-z_]+)([^>]*?)(\/?)>/g)) {
    const [, close, name, rest, selfClose] = m as unknown as [string, string, string, string, string]
    if (name === 'page' && !close) {
      const mb = nums(attrs(rest).mediabox)
      page = { page: Number(attrs(rest).number), width: (mb[2] ?? 0) - (mb[0] ?? 0), height: (mb[3] ?? 0) - (mb[1] ?? 0), glyphs: [], fills: [] }
      pages.push(page)
      clips.length = 0
      mask = 0
      tile = 0
      continue
    }
    if (!page) continue
    if (close) {
      if ((name === 'fill_text' || name === 'stroke_text' || name === 'ignore_text') && text) text = undefined
      else if ((name === 'fill_path' || name === 'clip_path') && shape) {
        if (shape.pts.length) {
          if (shape.kind === 'clip') clips.push(bbox(shape.pts))
          else if (!mask && !tile) {
            const box = rectOf(shape.pts, shape.moves)
            if (box) page.fills.push({ order: order++, box, opaque: shape.opaque, white: shape.white })
          }
        } else if (shape.kind === 'clip') clips.push(undefined)
        shape = undefined
      }
      continue
    }
    const a = attrs(rest)
    switch (name) {
      case 'fill_text':
      case 'stroke_text':
      case 'ignore_text': {
        const alpha = a.alpha === undefined ? 1 : Number(a.alpha)
        text = { ctm: nums(a.transform), white: isWhite(a.colorspace, nums(a.color)), alpha, ignore: name === 'ignore_text', trm: [1, 0, 0, 1] }
        if (selfClose) text = undefined
        break
      }
      case 'span':
        if (text) text.trm = nums(a.trm)
        break
      case 'g': {
        if (!text || mask || tile || text.ctm.length < 6) break
        const c = a.unicode ?? ''
        const [x, y] = apply(text.ctm, Number(a.x), Number(a.y))
        const det = Math.abs(((text.trm[0] ?? 1) * (text.trm[3] ?? 1) - (text.trm[1] ?? 0) * (text.trm[2] ?? 0)) * (text.ctm[0]! * text.ctm[3]! - text.ctm[1]! * text.ctm[2]!))
        const size = Math.sqrt(det)
        page.glyphs.push({ c, order: order++, x, y, w: (Number(a.adv) || 0.5) * size, size, white: text.white, alpha: text.alpha, ignore: text.ignore, ...(clip() ? { clip: clip()! } : {}) })
        break
      }
      case 'fill_path':
      case 'clip_path': {
        shape = { kind: name === 'fill_path' ? 'fill' : 'clip', ctm: nums(a.transform), pts: [], moves: 0, opaque: (a.alpha === undefined ? 1 : Number(a.alpha)) >= 0.99, white: isWhite(a.colorspace, nums(a.color)) }
        if (selfClose) {
          if (shape.kind === 'clip') clips.push(undefined)
          shape = undefined
        }
        break
      }
      case 'moveto':
      case 'lineto':
      case 'curveto':
        if (shape && shape.ctm.length >= 6) {
          if (name === 'moveto') shape.moves++
          if (name === 'curveto') shape.moves += 10 // 曲线不当矩形
          shape.pts.push(apply(shape.ctm, Number(a.x ?? a.x3), Number(a.y ?? a.y3)))
        }
        break
      case 'fill_image': {
        const t = nums(a.transform)
        if (t.length >= 6 && !mask && !tile) {
          const box = bbox([apply(t, 0, 0), apply(t, 1, 0), apply(t, 0, 1), apply(t, 1, 1)])
          page.fills.push({ order: order++, box, opaque: (a.alpha === undefined ? 1 : Number(a.alpha)) >= 0.99, white: false })
        }
        break
      }
      // 用字、描边、图片蒙版做的裁剪：形状算不出来，记一层“不限”，等 pop_clip 弹掉
      case 'clip_text':
      case 'clip_stroke_text':
      case 'clip_stroke_path':
      case 'clip_image_mask':
        clips.push(undefined)
        break
      case 'pop_clip':
        clips.pop()
        break
      case 'begin_mask':
        mask++
        break
      case 'end_mask':
        mask = Math.max(0, mask - 1)
        clips.push(undefined)
        break
      case 'begin_tile':
        tile++
        break
      case 'end_tile':
        tile = Math.max(0, tile - 1)
        break
    }
  }
  return pages
}

type Hidden = 'white' | 'covered' | 'offpage' | 'clipped' | 'ignore' | 'tiny' | 'transparent'
const HIDDEN_SAY: Record<Hidden, string> = {
  white: '是白色的（下面没有深色底）',
  covered: '被后画的色块或图片盖住',
  offpage: '在页面外',
  clipped: '在裁剪区外（显示不出来）',
  ignore: '设成了不显示（文字模式 3）',
  tiny: '字号小于 1 磅',
  transparent: '是透明的',
}

/** 一个字为什么看不见；看得见返回 undefined。 */
function hiddenWhy(p: TracePage, g: Glyph): Hidden | undefined {
  const cx = g.x + g.w / 2
  const cy = g.y - 0.35 * g.size
  if (g.ignore) return 'ignore'
  if (cx < 0 || cx > p.width || cy < 0 || cy > p.height) return 'offpage'
  if (g.clip && !inside(g.clip, cx, cy)) return 'clipped'
  if (g.size < 1) return 'tiny'
  if (g.alpha <= 0.05) return 'transparent'
  // 盖住：后画的不透明矩形（或图片）盖满这个字的主体
  const core: Box = { x0: g.x + g.w * 0.2, x1: g.x + g.w * 0.8, y0: g.y - 0.6 * g.size, y1: g.y - 0.1 * g.size }
  if (p.fills.some((f) => f.order > g.order && f.opaque && covers(f.box, core))) return 'covered'
  if (g.white) {
    const under = p.fills.filter((f) => f.order < g.order && f.opaque && inside(f.box, cx, cy)).at(-1)
    if (!under || under.white) return 'white'
  }
  return undefined
}

async function runTrace(pdf: Uint8Array, mutool: string): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-preflight-'))
  try {
    const file = path.join(dir, 'out.pdf')
    fs.writeFileSync(file, pdf)
    return await new Promise<string>((resolve, reject) =>
      execFile(mutool, ['trace', file], { maxBuffer: 1 << 30, encoding: 'utf8' }, (err, stdout) => (err ? reject(err) : resolve(stdout))),
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------- Word：zip 和 XML

/** 读 zip（docx）：文件名 → 内容。只认不压缩和 deflate。 */
export function unzip(data: Uint8Array): Map<string, Buffer> {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('Word 文件不是 zip')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = new Map<string, Buffer>()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extra = buf.readUInt16LE(p + 30)
    const comment = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const raw = buf.subarray(start, start + size)
    if (method === 0) out.set(name, Buffer.from(raw))
    else if (method === 8) out.set(name, zlib.inflateRawSync(raw))
    p += 46 + nameLen + extra + comment
  }
  return out
}

interface XEl { name: string; attrs: Record<string, string>; kids: (XEl | string)[] }

function parseXml(s: string): XEl {
  const root: XEl = { name: '#root', attrs: {}, kids: [] }
  const stack = [root]
  for (const m of s.matchAll(/<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([^\s>/!?]+)([^>]*?)(\/?)>|([^<]+)/g)) {
    const top = stack.at(-1)!
    if (m[1] !== undefined) top.kids.push(m[1])
    else if (m[6] !== undefined) top.kids.push(decode(m[6]))
    else if (m[3]) {
      if (m[2]) {
        if (stack.length > 1) stack.pop()
      } else {
        const el: XEl = { name: m[3], attrs: attrs(m[4] ?? ''), kids: [] }
        top.kids.push(el)
        if (!m[5]) stack.push(el)
      }
    }
  }
  return root
}

const kid = (el: XEl | undefined, name: string) => el?.kids.find((k): k is XEl => typeof k !== 'string' && k.name === name)
const val = (el: XEl | undefined) => el?.attrs['w:val']
const on = (el: XEl | undefined) => !!el && !/^(0|false|off)$/i.test(el.attrs['w:val'] ?? 'true')

interface RunProps { color?: string; vanish?: boolean; specVanish?: boolean; sz?: number; shd?: string }

function readRPr(rPr: XEl | undefined): RunProps {
  if (!rPr) return {}
  const out: RunProps = {}
  const color = val(kid(rPr, 'w:color'))
  if (color) out.color = color
  const v = kid(rPr, 'w:vanish')
  if (v) out.vanish = on(v)
  const sv = kid(rPr, 'w:specVanish')
  if (sv) out.specVanish = on(sv)
  const sz = val(kid(rPr, 'w:sz'))
  if (sz) out.sz = Number(sz)
  const shd = kid(rPr, 'w:shd')?.attrs['w:fill']
  if (shd) out.shd = shd
  return out
}

interface WStyle { basedOn?: string; r: RunProps; shd?: string; numId?: string; ilvl?: number }

function readStyles(xml: Buffer | undefined): { styles: Map<string, WStyle>; defaults: RunProps } {
  const styles = new Map<string, WStyle>()
  if (!xml) return { styles, defaults: {} }
  const root = parseXml(xml.toString('utf8'))
  const top = kid(root, 'w:styles')
  const defaults = readRPr(kid(kid(kid(top, 'w:docDefaults'), 'w:rPrDefault'), 'w:rPr'))
  for (const s of top?.kids ?? []) {
    if (typeof s === 'string' || s.name !== 'w:style') continue
    const id = s.attrs['w:styleId']
    if (!id) continue
    const pPr = kid(s, 'w:pPr')
    const numPr = kid(pPr, 'w:numPr')
    const basedOn = val(kid(s, 'w:basedOn'))
    const shd = kid(pPr, 'w:shd')?.attrs['w:fill']
    const numId = val(kid(numPr, 'w:numId'))
    const ilvl = val(kid(numPr, 'w:ilvl'))
    styles.set(id, { ...(basedOn ? { basedOn } : {}), r: readRPr(kid(s, 'w:rPr')), ...(shd ? { shd } : {}), ...(numId ? { numId } : {}), ...(ilvl ? { ilvl: Number(ilvl) } : {}) })
  }
  return { styles, defaults }
}

/** 样式链（自己在前，往上找 basedOn）。 */
function chain(styles: Map<string, WStyle>, id: string | undefined): WStyle[] {
  const out: WStyle[] = []
  const seen = new Set<string>()
  while (id && !seen.has(id)) {
    seen.add(id)
    const s = styles.get(id)
    if (!s) break
    out.push(s)
    id = s.basedOn
  }
  return out
}

interface NumLevel { start: number; fmt: string; text: string }
interface NumDefs { num: Map<string, { abs: string; starts: Map<number, number> }>; abs: Map<string, Map<number, NumLevel>> }

function readNumbering(xml: Buffer | undefined): NumDefs {
  const defs: NumDefs = { num: new Map(), abs: new Map() }
  if (!xml) return defs
  const top = kid(parseXml(xml.toString('utf8')), 'w:numbering')
  for (const el of top?.kids ?? []) {
    if (typeof el === 'string') continue
    if (el.name === 'w:abstractNum') {
      const levels = new Map<number, NumLevel>()
      for (const l of el.kids) {
        if (typeof l === 'string' || l.name !== 'w:lvl') continue
        levels.set(Number(l.attrs['w:ilvl'] ?? 0), { start: Number(val(kid(l, 'w:start')) ?? 1), fmt: val(kid(l, 'w:numFmt')) ?? 'decimal', text: val(kid(l, 'w:lvlText')) ?? '' })
      }
      defs.abs.set(el.attrs['w:abstractNumId'] ?? '', levels)
    } else if (el.name === 'w:num') {
      const starts = new Map<number, number>()
      for (const o of el.kids) {
        if (typeof o === 'string' || o.name !== 'w:lvlOverride') continue
        const s = val(kid(o, 'w:startOverride'))
        if (s !== undefined) starts.set(Number(o.attrs['w:ilvl'] ?? 0), Number(s))
      }
      defs.num.set(el.attrs['w:numId'] ?? '', { abs: val(kid(el, 'w:abstractNumId')) ?? '', starts })
    }
  }
  return defs
}

const CN_FMT = '〇一二三四五六七八九'
function fmtNumber(n: number, fmt: string): string {
  if (/^chinese/i.test(fmt) || /ideograph/i.test(fmt)) {
    if (n < 10) return CN_FMT[n] ?? String(n)
    if (n < 20) return `十${n % 10 ? CN_FMT[n % 10] : ''}`
    if (n < 100) return `${CN_FMT[Math.floor(n / 10)]}十${n % 10 ? CN_FMT[n % 10] : ''}`
    return String(n)
  }
  if (fmt === 'upperLetter') return String.fromCharCode(64 + n)
  if (fmt === 'lowerLetter') return String.fromCharCode(96 + n)
  if (fmt === 'bullet' || fmt === 'none') return ''
  return String(n)
}

interface WRun { text: string; hidden?: 'vanish' | 'specVanish' | 'white' | 'tiny' }
interface WPara { file: string; style?: string; numId?: string; ilvl?: number; auto: string; runs: WRun[] }

const hex = (c: string | undefined): number[] | undefined => (c && /^[0-9a-f]{6}$/i.test(c) ? [0, 2, 4].map((i) => Number.parseInt(c.slice(i, i + 2), 16)) : undefined)

/** 一个 Word 部件（正文、页眉、页脚、脚注）里的段落：每段的样式、自动编号、每段文字和看不看得见。 */
function wordParas(file: string, xml: Buffer, styles: Map<string, WStyle>, defaults: RunProps): WPara[] {
  const out: WPara[] = []
  const walk = (el: XEl, para: WPara | undefined, paraShd: string | undefined, pStyle: string | undefined) => {
    for (const k of el.kids) {
      if (typeof k === 'string') continue
      if (k.name === 'w:del' || k.name === 'mc:Fallback' || k.name === 'w:instrText' || k.name === 'w:pPr' || k.name === 'w:sectPr') continue
      if (k.name === 'w:p') {
        const pPr = kid(k, 'w:pPr')
        const style = val(kid(pPr, 'w:pStyle'))
        const numPr = kid(pPr, 'w:numPr')
        const sc = chain(styles, style)
        const numId = val(kid(numPr, 'w:numId')) ?? sc.find((s) => s.numId)?.numId
        const ilvlRaw = val(kid(numPr, 'w:ilvl')) ?? sc.find((s) => s.ilvl !== undefined)?.ilvl
        const p: WPara = { file, ...(style ? { style } : {}), ...(numId && numId !== '0' ? { numId, ilvl: Number(ilvlRaw ?? 0) } : {}), auto: '', runs: [] }
        out.push(p)
        walk(k, p, kid(pPr, 'w:shd')?.attrs['w:fill'] ?? sc.find((s) => s.shd)?.shd, style)
        continue
      }
      if (k.name === 'w:r' && para) {
        const rPr = kid(k, 'w:rPr')
        const direct = readRPr(rPr)
        const rs = chain(styles, val(kid(rPr, 'w:rStyle')))
        const ps = chain(styles, pStyle)
        // 优先级：直接设的 > 字符样式 > 段落样式 > 文档默认
        const pick = <K extends keyof RunProps>(key: K): RunProps[K] => direct[key] ?? rs.find((s) => s.r[key] !== undefined)?.r[key] ?? ps.find((s) => s.r[key] !== undefined)?.r[key] ?? defaults[key]
        const color = pick('color')
        const bg = hex(pick('shd') && pick('shd') !== 'auto' ? pick('shd') : paraShd && paraShd !== 'auto' ? paraShd : 'FFFFFF') ?? [255, 255, 255]
        const fg = hex(color)
        const sz = pick('sz')
        const hidden: WRun['hidden'] = pick('vanish') ? 'vanish' : pick('specVanish') ? 'specVanish' : fg && fg.every((v, i) => Math.abs(v - bg[i]!) <= 16) ? 'white' : sz !== undefined && sz < 2 ? 'tiny' : undefined
        let text = ''
        for (const t of k.kids) {
          if (typeof t === 'string') continue
          if (t.name === 'w:t') text += t.kids.filter((x): x is string => typeof x === 'string').join('')
          else if (t.name === 'w:tab') text += '\t'
          else if (t.name === 'w:noBreakHyphen') text += '-'
        }
        if (text) para.runs.push({ text, ...(hidden ? { hidden } : {}) })
        // 文本框里的段落
        walk(k, undefined, undefined, undefined)
        continue
      }
      walk(k, para, paraShd, pStyle)
    }
  }
  walk(parseXml(xml.toString('utf8')), undefined, undefined, undefined)
  return out
}

/** 按 Word 的规则算自动编号显示的字（同一抽象编号共用计数，某一级出现时更低的级别重来）。 */
function applyAutoNumbers(paras: WPara[], defs: NumDefs) {
  const counters = new Map<string, number[]>()
  for (const p of paras) {
    if (!p.numId) continue
    const num = defs.num.get(p.numId)
    const levels = num ? defs.abs.get(num.abs) : undefined
    if (!num || !levels) continue
    const ilvl = p.ilvl ?? 0
    const c = counters.get(num.abs) ?? []
    for (let i = 0; i <= ilvl; i++) if (c[i] === undefined) c[i] = (num.starts.get(i) ?? levels.get(i)?.start ?? 1) - (i === ilvl ? 1 : 0)
    c[ilvl] = c[ilvl]! + 1
    c.length = ilvl + 1
    counters.set(num.abs, c)
    const lv = levels.get(ilvl)
    if (!lv) continue
    p.auto = lv.text.replace(/%(\d)/g, (_, d: string) => fmtNumber(c[Number(d) - 1] ?? 1, levels.get(Number(d) - 1)?.fmt ?? 'decimal'))
  }
}

const WORD_PART = (f: string) => (/header/.test(f) ? '页眉' : /footer/.test(f) ? '页脚' : /footnotes/.test(f) ? '脚注' : /endnotes/.test(f) ? '尾注' : '正文')
const STYLE_KIND = (s: string | undefined): { kind: Kind | 'toc'; level?: number } | undefined => {
  if (!s) return undefined
  const h = /^Heading([1-4])$/i.exec(s)
  if (h) return { kind: 'heading', level: Number(h[1]) }
  if (/^TOC/i.test(s)) return { kind: 'toc' }
  if (/Caption$/i.test(s)) return { kind: 'caption' }
  if (/^Bibliography$/i.test(s)) return { kind: 'ref' }
  return undefined
}
const visible = (p: WPara) => squash(p.auto + p.runs.filter((r) => !r.hidden).map((r) => r.text).join(''))

// ---------------------------------------------------------------- 主函数

const HEADER_PLACEHOLDER_RE = /博士\s*[/／]\s*硕士|硕士\s*[/／]\s*博士|[×✕✖]{2,}|(?<![A-Za-z])[XＸ]{2,}(?:大学|学院|专业|学位)|（\s*论文题目\s*）/u
const ROMAN_VAL: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }

function parsePrintedPageNo(raw: string): { kind: 'upper-roman' | 'lower-roman' | 'arabic'; n: number; text: string } | undefined {
  const s = raw.trim().replace(/^[-—–─\s]+|[-—–─\s]+$/g, '')
  const mZh = /^第\s*(\d+)\s*页$/.exec(s)
  if (mZh) return { kind: 'arabic', n: Number(mZh[1]), text: s }
  if (/^\d{1,4}$/.test(s)) return { kind: 'arabic', n: Number(s), text: s }
  if (/^[IVXLCDM]{1,8}$/.test(s) || /^[ivxlcdm]{1,8}$/.test(s)) {
    const up = s.toUpperCase()
    let total = 0
    for (let i = 0; i < up.length; i++) {
      const cur = ROMAN_VAL[up[i]!] ?? 0
      const nxt = ROMAN_VAL[up[i + 1] ?? ''] ?? 0
      total += cur < nxt ? -cur : cur
    }
    if (total > 0 && total < 500) return { kind: s === up ? 'upper-roman' : 'lower-roman', n: total, text: s }
  }
  return undefined
}

const HIDDEN_WORD: Record<NonNullable<WRun['hidden']>, string> = {
  vanish: '设成了隐藏文字（w:vanish）',
  specVanish: '设成了隐藏文字（w:specVanish）',
  white: '和底色一样（看不见）',
  tiny: '字号小于 1 磅',
}

export async function preflight(e: Engine, input: PreflightInput): Promise<Preflight> {
  const issues: PreflightIssue[] = []
  const notChecked: string[] = []
  const { wants, unlabeledRefs } = wantsOf(e, input.doc)
  const byId = new Map(input.map.map((m) => [m.id, m]))
  const pages = await e.extractLines(input.pdf)
  const pageOf = (id: string) => byId.get(id)?.segments[0]?.page

  // ---- 原稿自己的跳号、重号（owner source），以及排版时拿掉块造成的跳号（给了 original 时，owner typeset）
  const wantSeq = wants.filter((w) => w.kind !== 'heading' || w.chapter)
  const docBreaks = breaks(wantSeq)
  const origBreaks = input.original ? new Set(breaks(wantsOf(e, input.original).wants.filter((w) => w.kind !== 'heading' || w.chapter)).map(breakText)) : undefined
  for (const b of docBreaks) {
    const text = breakText(b)
    const page = pageOf(b.cur.id)
    const dropped = origBreaks && !origBreaks.has(text)
    issues.push({ check: 'numbering', where: 'pdf', what: dropped ? `${text}（原稿这里是连续的，排版时拿掉了中间的块）` : `原稿${text}`, ...(page ? { page } : {}), owner: dropped ? 'typeset' : 'source' })
  }
  for (const r of unlabeledRefs) {
    const page = pageOf(r.id)
    issues.push({ check: 'numbering', where: 'pdf', what: `原稿这条参考文献没有编号（“${cut(squash(r.text))}”）`, ...(page ? { page } : {}), owner: 'source' })
  }

  // ---- 原稿体例硬伤确定性检查（owner='source'，不阻断 preflight.ok，同步透出给用户复核）
  {
    // 1) 裸表提醒：正文章节或附录中缺少表题的表格
    const barePages: number[] = []
    let bareCount = 0
    for (const part of input.doc.parts) {
      if (part.kind !== 'chapter' && part.kind !== 'appendix') continue
      const blks = part.blocks as Block[]
      for (let bi = 0; bi < blks.length; bi += 1) {
        const b = blks[bi]!
        if (b.kind !== 'table') continue
        const hasCap = !!b.caption && squash(e.inlineText(b.caption.content)).length > 0
        if (hasCap) continue
        const prev = blks[bi - 1]
        if (prev?.kind === 'paragraph' && prev.role === 'table-caption') continue
        const next = blks[bi + 1]
        const hasCellText = b.rows.some((row) => row.some((c) => squash(e.inlineText(c.content)).length > 0))
        if (!hasCellText && next?.kind === 'paragraph' && next.role === 'figure-caption') continue
        bareCount += 1
        const pg = pageOf(b.id)
        if (pg !== undefined && !barePages.includes(pg)) barePages.push(pg)
      }
    }
    barePages.sort((a, b) => a - b)
    if (bareCount > 0) {
      const pgText = barePages.length ? `第${barePages.join('、')}页有` : '原稿有'
      issues.push({
        check: 'numbering',
        where: 'pdf',
        what: `${pgText}${bareCount}张表格缺少表题编号`,
        ...(barePages[0] !== undefined ? { page: barePages[0], pages: barePages } : {}),
        owner: 'source',
      })
    }

    // 2) 正文/表格残留非正式 Emoji 或图形符号提醒（排除常规学术标点、箭头、几何符号）
    const isInformalEmoji = (ch: string): boolean => {
      const cp = ch.codePointAt(0)
      if (cp === undefined || !/\p{Extended_Pictographic}/u.test(ch)) return false
      if (
        cp === 0x00a9 || cp === 0x00ae || cp === 0x203c || cp === 0x2049 || cp === 0x2122 || cp === 0x2139 ||
        (cp >= 0x2194 && cp <= 0x21aa) || (cp >= 0x25a0 && cp <= 0x25ff) ||
        cp === 0x2611 || cp === 0x2640 || cp === 0x2642 || cp === 0x267e || cp === 0x269b || cp === 0x26aa || cp === 0x26ab ||
        cp === 0x2714 || cp === 0x2716 || cp === 0x2795 || cp === 0x2796 || cp === 0x2797 || cp === 0x27a1 ||
        cp === 0x2934 || cp === 0x2935 || (cp >= 0x2b05 && cp <= 0x2b1c) || cp === 0x3030
      ) {
        return false
      }
      return true
    }
    const CONTENT_PART_KINDS = new Set(['abstract-zh', 'abstract-en', 'chapter', 'appendix', 'acknowledgements', 'references', 'achievements'])
    let emojiHits = 0
    const emojiPagesSet = new Set<number>()
    const emojiSymbols: string[] = []
    const scanTextForEmoji = (txt: string, pg: number | undefined) => {
      for (const ch of txt) {
        if (!isInformalEmoji(ch)) continue
        emojiHits += 1
        if (pg !== undefined) emojiPagesSet.add(pg)
        if (!emojiSymbols.includes(ch) && emojiSymbols.length < 6) emojiSymbols.push(ch)
      }
    }
    for (const part of input.doc.parts) {
      if (!CONTENT_PART_KINDS.has(part.kind)) continue
      for (const b of part.blocks as Block[]) {
        const bPg = pageOf(b.id)
        if ('content' in b) scanTextForEmoji(e.inlineText(b.content), bPg)
        if (b.kind === 'table') {
          if (b.caption) scanTextForEmoji(e.inlineText(b.caption.content), pageOf(b.caption.id) ?? bPg)
          if (b.unit) scanTextForEmoji(e.inlineText(b.unit.content), pageOf(b.unit.id) ?? bPg)
          for (const row of b.rows) for (const c of row) scanTextForEmoji(e.inlineText(c.content), bPg)
          for (const n of b.notes) scanTextForEmoji(e.inlineText(n.content), pageOf(n.id) ?? bPg)
        } else if (b.kind === 'figure') {
          if (b.caption) scanTextForEmoji(e.inlineText(b.caption.content), pageOf(b.caption.id) ?? bPg)
          for (const n of b.notes) scanTextForEmoji(e.inlineText(n.content), pageOf(n.id) ?? bPg)
        }
      }
      for (const fn of part.footnotes) {
        scanTextForEmoji(e.inlineText(fn.content), pageOf(fn.id))
      }
    }
    if (emojiHits > 0) {
      const emojiPages = [...emojiPagesSet].sort((a, b) => a - b)
      const pgPrefix = emojiPages.length ? `第${emojiPages.join('、')}页` : '原稿正文或表格中'
      issues.push({
        check: 'emoji',
        where: 'pdf',
        what: `${pgPrefix}残留非正式表情或图形符号“${emojiSymbols.join('')}”（共${emojiHits}处）`,
        ...(emojiPages[0] !== undefined ? { page: emojiPages[0], pages: emojiPages } : {}),
        owner: 'source',
      })
    }

    // 3) 引文体例与顺序编码制冲突提醒
    if (input.profile) {
      const nonDefaultAuthorYear = input.profile.items.some(
        (it) =>
          it.source.kind !== 'default' &&
          (it.part === '参考文献' || it.part === '引用标注') &&
          /(?:著者|作者).{0,4}(?:出版)?年|author[-–\s]*year|\bAPA\b/i.test(`${String(it.value)} ${it.say ?? ''}`),
      )
      const nonDefaultSeq = input.profile.items.some(
        (it) =>
          it.source.kind !== 'default' &&
          ((it.part === '参考文献' && it.prop === '编号格式' && /\[\s*1\s*\]|［\s*1\s*］/.test(String(it.value))) ||
            (it.part === '参考文献' && (it.prop === '顺序' || it.prop === '其他') && /(?:出现|引用).{0,6}(?:先后|顺序|次序)|顺序编码/.test(`${String(it.value)} ${it.say ?? ''}`)) ||
            (it.part === '引用标注' && it.prop === '位置' && it.value === 'super') ||
            (it.part === '引用标注' && /\[\s*1\s*\]|上标|顺序编码/.test(`${String(it.value)} ${it.say ?? ''}`))),
      )
      const wantsSeqCite =
        !(nonDefaultAuthorYear && !nonDefaultSeq) &&
        input.profile.items.some(
          (it) =>
            (it.part === '参考文献' && it.prop === '编号格式' && /\[\s*1\s*\]|［\s*1\s*］/.test(String(it.value))) ||
            (it.part === '参考文献' && (it.prop === '顺序' || it.prop === '其他') && /(?:出现|引用).{0,6}(?:先后|顺序|次序)|顺序编码/.test(`${String(it.value)} ${it.say ?? ''}`)) ||
            (it.part === '引用标注' && it.prop === '位置' && it.value === 'super'),
        )
      if (wantsSeqCite) {
        const citeSuperRequired = e.findItem(input.profile, '引用标注', '位置')?.value === 'super'
        let seqCiteCount = 0
        let authorYearCount = 0
        const citePagesSet = new Set<number>()
        const parenCiteRe = /[（(]\s*(?:[A-Z][A-Za-z'-]+(?:\s+(?:et\s+al\.?|and|&)\s*[A-Z]?[A-Za-z'-]*|\s*等)?|[\u4e00-\u9fff]{2,8}(?:[和与、][\u4e00-\u9fff]{2,8}|等)?)\s*[,，]\s*(?:19|20)\d{2}[a-z]?(?:\s*[;；][^（）()]{1,40})?\s*[）)]/g
        const narrativeCiteRe = /(?:[A-Z][A-Za-z'-]{1,24}(?:\s+et\s+al\.?|\s+(?:and|&)\s+[A-Z][A-Za-z'-]{1,24}|\s*等)?)\s*[（(](?:19|20)\d{2}[a-z]?[）)]/g
        const countInlineSeqCites = (inlines: Parameters<Engine['inlineText']>[0]) => {
          for (const node of inlines) {
            if (node.t === 'cite') seqCiteCount += 1
            else if (node.t === 'text' && node.sup && /\[\s*\d+/.test(node.text)) seqCiteCount += 1
          }
          if (!citeSuperRequired) {
            const plain = e.inlineText(inlines)
            for (const _ of plain.matchAll(/\[\s*\d{1,3}(?:\s*[-–—,，]\s*\d{1,3})*\s*\]/g)) seqCiteCount += 1
          }
        }
        for (const part of input.doc.parts) {
          if (part.kind !== 'chapter') continue
          for (const b of part.blocks as Block[]) {
            if ('content' in b) countInlineSeqCites(b.content)
            if (b.kind === 'paragraph' && b.role === 'body') {
              const txt = e.inlineText(b.content)
              let blockHits = 0
              for (const _ of txt.matchAll(parenCiteRe)) blockHits += 1
              const stripped = txt.replace(parenCiteRe, ' ')
              for (const _ of stripped.matchAll(narrativeCiteRe)) blockHits += 1
              if (blockHits > 0) {
                authorYearCount += blockHits
                const pg = pageOf(b.id)
                if (pg !== undefined) citePagesSet.add(pg)
              }
            }
          }
        }
        if (seqCiteCount === 0 && authorYearCount >= 3) {
          const citePages = [...citePagesSet].sort((a, b) => a - b)
          issues.push({
            check: 'numbering',
            where: 'pdf',
            what: '正文检出多处著者-出版年括号引文，未使用规范要求的方括号顺序编码上标，请核对正文引文与文末文献顺序',
            ...(citePages[0] !== undefined ? { page: citePages[0], pages: citePages } : {}),
            owner: 'source',
          })
        }
      }
    }
  }

  // ---- PDF：每个编号对得上原稿
  const kinds = new Set(wants.map((w) => w.kind))
  for (const w of wants) {
    const line = pdfLine(pages, byId.get(w.id))
    if (!line) {
      issues.push({ check: 'numbering', where: 'pdf', what: `${nameOf(w)}“${cut(w.body || w.num?.text || w.id)}”在 PDF 里没找到`, owner: 'typeset' })
      continue
    }
    const bad = compare(w, printedLabel(line.text, w.body), '在 PDF 里')
    if (bad) issues.push({ check: 'numbering', where: 'pdf', what: bad, page: line.page, owner: 'typeset' })
  }
  // Doc 里没有这一类编号时（比如调用方没给 Doc），只看成品自己连不连续
  for (const b of breaks(pdfObserved(pages, input.map).filter((x) => !kinds.has(x.kind)))) issues.push({ check: 'numbering', where: 'pdf', what: `PDF 里${breakText(b)}`, page: b.cur.page, owner: 'typeset' })

  // ---- 页级核对（P17a 第 13 项）：页码有无与连续、页眉占位词/文件名、多余空白页、重复声明页
  const rawStem = input.paperName ? path.basename(input.paperName, path.extname(input.paperName)).trim() : ''
  const badHeaderStem = rawStem && squash(rawStem) !== squash(input.doc.meta.title ?? '') && (/^[A-Za-z0-9_.-]+$/.test(rawStem) || !input.doc.meta.title?.trim()) ? squash(rawStem) : ''
  if (input.profile) {
    let furn: ReturnType<Engine['resolveFurniture']>['furniture'] | undefined
    try { furn = e.resolveFurniture(input.profile).furniture } catch { furn = undefined }
    const ptList = input.pageTable ?? []
    if (furn && ptList.length) {
      const seqByGroup: Record<'front' | 'main', number[]> = { front: [], main: [] }
      for (let idx = 0; idx < ptList.length; idx++) {
        const pt = ptList[idx]!
        const pl = pages.find((p) => p.page === pt.page)
        if (pt.blank) {
          const prev = ptList[idx - 1]
          const next = ptList[idx + 1]
          if (pt.page % 2 === 1 || prev?.blank) {
            issues.push({ check: 'blank', where: 'pdf', what: `第 ${pt.page} 页是多余空白页（奇数页或连续空白页）`, page: pt.page, owner: 'typeset' })
            continue
          }
          const nextPartName: Record<string, string> = {
            cover: '封面', 'title-page': '题名页', declaration: '声明页',
            'abstract-zh': '中文摘要', 'abstract-en': '英文摘要', toc: '目录', 'toc-en': '英文目录',
            chapter: '一级标题', references: '参考文献', acknowledgements: '致谢', appendix: '附录', achievements: '成果清单',
          }
          const isOddRule = (v: unknown) => v === 'odd-page' || v === 'odd'
          const pName = next?.kind ? nextPartName[next.kind] : undefined
          const explicitRule = pName ? e.findItem(input.profile, pName as never, '起始规则')?.value : undefined
          const h1Odd = isOddRule(e.findItem(input.profile, '一级标题', '起始规则')?.value)
          const coverOdd = isOddRule(e.findItem(input.profile, '封面', '起始规则')?.value)
          const declOdd = isOddRule(e.findItem(input.profile, '声明页', '起始规则')?.value)
          const duplex = e.findItem(input.profile, '全文', '单双面')?.value === '双面'
          const partWantsOdd = explicitRule !== undefined
            ? isOddRule(explicitRule)
            : !!next?.kind && next.kind !== 'cover' && next.kind !== 'title-page' && next.kind !== 'declaration' && next.kind !== 'front' && h1Odd
          const coverJustified = (prev?.kind === 'cover' && coverOdd) || (prev?.kind === 'declaration' && declOdd)
          const nextJustified = !!next && !next.blank && (partWantsOdd || (duplex && next.group === 'main' && pt.group !== 'main'))
          const trailingJustified = !next && duplex
          if (!coverJustified && !nextJustified && !trailingJustified) {
            issues.push({ check: 'blank', where: 'pdf', what: `第 ${pt.page} 页是多余空白页（规范未要求奇数页起）`, page: pt.page, owner: 'typeset' })
          }
          // 双面印刷下占页码的空白背面页（如偶数空白页计作第 8 页，不印字但下一页从 9 起）：同步推进该段页码序列，避免误报“从 7 跳到 9”
          if ((pt.group === 'front' || pt.group === 'main') && pt.number) {
            const blankPn = parsePrintedPageNo(pt.number)
            if (blankPn) seqByGroup[pt.group].push(blankPn.n)
          }
          continue
        }
        const group = pt.group
        const kind = pt.kind
        const pgBase = furn.pagenum?.baseline
        const hdrBase = furn.header?.baseline
        const shouldNum = !!furn.pagenum && (group === 'front' || group === 'main') && !!kind && e.presentOn(furn.pagenum.on, group, kind as never)
        const numLine = pl?.lines.find((l) => ((pgBase !== undefined && Math.abs(l.baseline - pgBase) <= 14) || l.baseline >= pl.height - 95) && !!parsePrintedPageNo(l.text))
        const parsedNum = numLine ? parsePrintedPageNo(numLine.text) : undefined
        if (shouldNum && !parsedNum) {
          issues.push({ check: 'pagenum', where: 'pdf', what: `第 ${pt.page} 页应编页码，但页面上没有页码`, page: pt.page, owner: 'typeset' })
        } else if (furn.pagenum && !shouldNum && parsedNum) {
          issues.push({ check: 'pagenum', where: 'pdf', what: `第 ${pt.page} 页按规范不编页码，但印了页码“${cut(parsedNum.text, 8)}”`, page: pt.page, owner: 'typeset' })
        } else if (shouldNum && parsedNum && (group === 'front' || group === 'main')) {
          const prevSeq = seqByGroup[group].at(-1)
          if (prevSeq !== undefined && parsedNum.n !== prevSeq + 1) {
            issues.push({ check: 'pagenum', where: 'pdf', what: `第 ${pt.page} 页页码从 ${prevSeq} 跳到 ${parsedNum.n}（不连续）`, page: pt.page, owner: 'typeset' })
          }
          seqByGroup[group].push(parsedNum.n)
        }
        // 页眉占位词与文件名误入页眉
        const hdrLines = (pl?.lines ?? []).filter((l) => (hdrBase !== undefined && Math.abs(l.baseline - hdrBase) <= 14) || l.baseline < 70)
        for (const hl of hdrLines) {
          if (HEADER_PLACEHOLDER_RE.test(hl.text)) {
            issues.push({ check: 'header', where: 'pdf', what: `页眉残留模板占位词（“${cut(squash(hl.text), 16)}”）`, page: pt.page, owner: 'typeset' })
            break
          }
          if (badHeaderStem && (squash(hl.text) === badHeaderStem || hl.runs.some((r) => squash(r.text) === badHeaderStem))) {
            issues.push({ check: 'header', where: 'pdf', what: `页眉把输入文件名“${cut(rawStem, 16)}”当成了论文题目`, page: pt.page, owner: 'typeset' })
            break
          }
        }
      }
    }
    // 重复声明页
    let seenOrig: number | undefined
    let seenAuth: number | undefined
    for (const pl of pages.slice(0, 8)) {
      const top = pl.lines.slice(0, 5).map((l) => squash(l.text)).join(' ')
      const all = squash(pl.lines.map((l) => l.text).join(''))
      if (!/签名|签字/.test(all)) continue
      // 剥掉同时写“原创性声明”和“使用授权”的总标题行，再看本页实际排了哪份声明的正文
      const withoutUmbrella = pl.lines
        .map((l) => squash(l.text))
        .filter((t) => !(/(?:原创性|独创性)声明/.test(t) && /(?:使用授权|版权使用|著作权)/.test(t)))
        .join(' ')
      if (/(?:原创性|独创性)声明/.test(top) && /(?:郑重声明|独立进行|独立完成|原创性声明|独创性声明)/.test(withoutUmbrella)) {
        if (seenOrig !== undefined && seenOrig !== pl.page) issues.push({ check: 'declaration', where: 'pdf', what: `原创性声明重复出现（第 ${seenOrig} 页与第 ${pl.page} 页）`, page: pl.page, owner: 'typeset' })
        else seenOrig = pl.page
      }
      if (/(?:使用授权|版权使用|著作权使用)(?:声明|书|说明)/.test(withoutUmbrella) || (/(?:原创性|独创性)声明/.test(top) && /(?:保留.*使用|编入.*数据库|汇编本学位论文|查阅和借阅)/.test(withoutUmbrella))) {
        if (seenAuth !== undefined && seenAuth !== pl.page) issues.push({ check: 'declaration', where: 'pdf', what: `使用授权声明重复出现（第 ${seenAuth} 页与第 ${pl.page} 页）`, page: pl.page, owner: 'typeset' })
        else seenAuth = pl.page
      }
    }
  }

  // ---- 前6页固定页（封面、扉页、声明）文字重叠检测
  {
    let hdrBase: number | undefined
    let pgBase: number | undefined
    if (input.profile) {
      try {
        const f = e.resolveFurniture(input.profile).furniture
        hdrBase = f.header?.baseline
        pgBase = f.pagenum?.baseline
      } catch {
        /* 残缺档案只按页脚位置排除页码 */
      }
    }
    const ptList = input.pageTable ?? []
    for (const pl of pages.filter((p) => p.page <= 6)) {
      const pt = ptList.find((x) => x.page === pl.page)
      if (ptList.length > 0) {
        if (pt?.blank) continue
        const isFixed = pt?.group === 'cover' || pt?.kind === 'cover' || pt?.kind === 'title-page' || pt?.kind === 'declaration'
        if (!isFixed) continue
      } else {
        const textSample = pl.lines.slice(0, 6).map((l) => squash(l.text)).join(' ')
        if (/^第[一二三四五六七八九十\d]+章|^摘\s*要$|^abstract$|^目\s*[录次]$/i.test(textSample)) continue
      }
      const contentLines = pl.lines.filter((l) => {
        if (!squash(l.text) || l.size <= 0) return false
        if (hdrBase !== undefined && Math.abs(l.baseline - hdrBase) <= 12) return false
        if (pgBase !== undefined && Math.abs(l.baseline - pgBase) <= 12 && !!parsePrintedPageNo(l.text)) return false
        if (l.baseline >= pl.height - 85 && !!parsePrintedPageNo(l.text)) return false
        return true
      })
      let overlapPairs = 0
      for (let i = 0; i < contentLines.length; i++) {
        const a = contentLines[i]!
        // 同一基线（<=2pt）被归并进同一Line的异文片段若横向重叠超25pt，同样计为叠字（排除伪粗体重复绘制同字）
        const inkRuns = a.runs.filter((r) => !r.space && squash(r.text).length > 0)
        for (let ri = 0; ri < inkRuns.length; ri++) {
          const ra = inkRuns[ri]!
          for (let rj = ri + 1; rj < inkRuns.length; rj++) {
            const rb = inkRuns[rj]!
            if (squash(ra.text) === squash(rb.text)) continue
            const rvDiff = Math.abs(ra.baseline - rb.baseline)
            const rhOverlap = Math.min(ra.x1, rb.x1) - Math.max(ra.x0, rb.x0)
            if (rvDiff < 0.55 * Math.min(ra.size, rb.size) && rhOverlap > 25) {
              overlapPairs++
            }
          }
        }
        for (let j = i + 1; j < contentLines.length; j++) {
          const b = contentLines[j]!
          const vDiff = Math.abs(a.baseline - b.baseline)
          const hOverlap = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
          if (vDiff < 0.55 * Math.min(a.size, b.size) && hOverlap > 25) {
            overlapPairs++
          }
        }
      }
      if (overlapPairs >= 2) {
        issues.push({
          check: 'overlap',
          where: 'pdf',
          what: `第${pl.page}页文字发生严重重叠，请检查封面与声明分页`,
          page: pl.page,
          owner: 'typeset',
        })
      }
    }
  }

  // ---- PDF 文字层：康熙部首、看不见的字
  const srcKangxi = new Map<string, number>()
  const srcText = e.docText(input.doc) + Object.values(input.doc.meta ?? {}).join('')
  for (const c of srcText) if (KANGXI.test(c)) srcKangxi.set(c, (srcKangxi.get(c) ?? 0) + 1)
  let pdfChars = 0
  let trace: TracePage[] | undefined
  try {
    trace = parseTrace(await runTrace(input.pdf, input.mutool ?? process.env.NLFM_MUTOOL ?? 'mutool'))
  } catch (err) {
    notChecked.push(`PDF 文字层的康熙部首和看不见的字没查（mutool 用不了：${cut(err instanceof Error ? err.message : String(err), 40)}）`)
  }
  if (trace) {
    const left = new Map(srcKangxi)
    for (const p of trace) {
      const glyphs = p.glyphs.filter((g) => g.c && !/^\s$/.test(g.c))
      pdfChars += glyphs.length
      const kx = { typeset: [] as string[], source: [] as string[] }
      const hidden = new Map<Hidden, string[]>()
      for (const g of glyphs) {
        if (KANGXI.test(g.c)) {
          const n = left.get(g.c) ?? 0
          if (n > 0) {
            left.set(g.c, n - 1)
            kx.source.push(g.c)
          } else kx.typeset.push(g.c)
        }
        const why = hiddenWhy(p, g)
        if (why) hidden.set(why, hidden.get(why) ?? []).get(why)!.push(g.c)
      }
      for (const owner of ['typeset', 'source'] as const) {
        const cs = kx[owner]
        if (cs.length) issues.push({ check: 'kangxi', where: 'pdf', what: `${owner === 'source' ? '原稿里就有的' : ''}${cs.length} 个字在文字层里是康熙部首（${cut([...new Set(cs)].join(''), 10)}），复制、检索出来不是普通汉字`, page: p.page, owner })
      }
      for (const [why, cs] of hidden) issues.push({ check: 'invisible', where: 'pdf', what: `${cs.length} 个字${HIDDEN_SAY[why]}（“${cut(cs.join(''))}”）`, page: p.page, owner: 'typeset' })
    }
  }
  // 非上下标、非数学符号的普通文字若实测字号 > 0 && < 4.5 磅（如 10x 引擎误写 18pt 缩成 2.4pt），报 invisible 拦截漏网交付（G-04）
  {
    const traceTinyPages = new Set(
      issues.filter((x) => x.check === 'invisible' && x.where === 'pdf' && x.page !== undefined && /小于 1 磅/.test(x.what)).map((x) => x.page!),
    )
    const mathFontRe = /math|cmmi|cmsy|cmex|msam|msbm|stix|cambria\s*math|latin\s*modern\s*math|symbol/i
    for (const pl of pages) {
      let minMicro: number | undefined
      const microSamples: string[] = []
      for (const l of pl.lines) {
        for (const r of l.runs) {
          if (r.script || r.space) continue
          if (!(r.size > 0 && r.size < 4.5)) continue
          if (r.size < 1 && traceTinyPages.has(pl.page)) continue
          if (mathFontRe.test(r.font ?? '')) continue
          const txt = squash(r.text)
          if (!txt || !/[A-Za-z0-9\u4e00-\u9fff]/.test(txt)) continue
          minMicro = minMicro === undefined ? r.size : Math.min(minMicro, r.size)
          if (microSamples.join('').length < 24) microSamples.push(txt)
        }
      }
      if (minMicro !== undefined && microSamples.length) {
        const sz = Math.round(minMicro * 100) / 100
        issues.push({
          check: 'invisible',
          where: 'pdf',
          what: `字号仅${sz}磅，缩小成难以辨认的细点（“${cut(microSamples.join(''), 16)}”）`,
          page: pl.page,
          owner: 'typeset',
        })
      }
    }
  }

  // ---- Word
  let wordChars = 0
  if (input.docx) {
    const files = unzip(input.docx)
    const { styles, defaults } = readStyles(files.get('word/styles.xml'))
    const defs = readNumbering(files.get('word/numbering.xml'))
    const parts = [...files.keys()].filter((f) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(f)).sort((a, b) => (a === 'word/document.xml' ? -1 : b === 'word/document.xml' ? 1 : a.localeCompare(b)))
    const left = new Map(srcKangxi)
    let body: WPara[] = []
    for (const f of parts) {
      const paras = wordParas(f, files.get(f)!, styles, defaults)
      if (f === 'word/document.xml') {
        applyAutoNumbers(paras, defs)
        body = paras
      }
      const kx = { typeset: [] as string[], source: [] as string[] }
      const hidden = new Map<NonNullable<WRun['hidden']>, string[]>()
      for (const p of paras)
        for (const r of p.runs) {
          const cs = [...r.text].filter((c) => !/\s/.test(c))
          wordChars += cs.length
          for (const c of cs)
            if (KANGXI.test(c)) {
              const n = left.get(c) ?? 0
              if (n > 0) {
                left.set(c, n - 1)
                kx.source.push(c)
              } else kx.typeset.push(c)
            }
          if (r.hidden && cs.length) hidden.set(r.hidden, hidden.get(r.hidden) ?? []).get(r.hidden)!.push(...cs)
        }
      const where = WORD_PART(f)
      for (const owner of ['typeset', 'source'] as const) {
        const cs = kx[owner]
        if (cs.length) issues.push({ check: 'kangxi', where: 'word', what: `Word ${where}里${owner === 'source' ? '原稿里就有的' : ''} ${cs.length} 个字是康熙部首（${cut([...new Set(cs)].join(''), 10)}）`, owner })
      }
      for (const [why, cs] of hidden) issues.push({ check: 'invisible', where: 'word', what: `Word ${where}里 ${cs.length} 个字${HIDDEN_WORD[why]}（“${cut(cs.join(''))}”）`, owner: 'typeset' })
      if (where === '页眉' && input.profile) {
        const hdrText = paras.map(visible).join(' ')
        if (HEADER_PLACEHOLDER_RE.test(hdrText)) issues.push({ check: 'header', where: 'word', what: `Word 页眉残留模板占位词（“${cut(squash(hdrText), 16)}”）`, owner: 'typeset' })
        else if (badHeaderStem && paras.some((p) => squash(visible(p)) === badHeaderStem || p.runs.some((r) => squash(r.text) === badHeaderStem))) {
          issues.push({ check: 'header', where: 'word', what: `Word 页眉把输入文件名“${cut(rawStem, 16)}”当成了论文题目`, owner: 'typeset' })
        }
      }
    }

    // 编号：按题名认出 Word 里的同一段，看编号
    const used = new Set<number>()
    const cls = body.map((p) => STYLE_KIND(p.style))
    const texts = body.map(visible)
    for (const w of wants) {
      const fits = (i: number, strict: boolean) => {
        if (used.has(i) || cls[i]?.kind === 'toc') return false
        const s = texts[i]!
        if (!w.body) return strict && cls[i]?.kind === w.kind && !!w.num && s.startsWith(w.num.text)
        const at = s.lastIndexOf(w.body)
        return at >= 0 && at + w.body.length === s.length && at <= 30 && (!strict || cls[i]?.kind === w.kind)
      }
      let i = body.findIndex((_, j) => fits(j, true))
      if (i < 0) i = body.findIndex((_, j) => fits(j, false))
      if (i < 0) {
        issues.push({ check: 'numbering', where: 'word', what: `${nameOf(w)}“${cut(w.body || w.num?.text || w.id)}”在 Word 里没找到`, owner: 'typeset' })
        continue
      }
      used.add(i)
      const p = body[i]!
      const s = texts[i]!
      const label = w.body ? s.slice(0, s.length - w.body.length) : s
      const bad = compare(w, label, '在 Word 里')
      if (bad) issues.push({ check: 'numbering', where: 'word', what: bad, owner: 'typeset' })
      else if (p.auto && squash(p.auto) && parseAs(w.kind, squash(label.slice(squash(p.auto).length)))) issues.push({ check: 'numbering', where: 'word', what: `${nameOf(w)}“${cut(w.body)}”在 Word 里编号出现两遍（自动编号加手打的）`, owner: 'typeset' })
      else if (p.auto && w.kind === 'heading' && p.ilvl !== undefined && p.ilvl !== (w.level ?? 1) - 1)
        issues.push({ check: 'numbering', where: 'word', what: `${nameOf(w)}“${cut(w.body)}”在 Word 里用的是第 ${p.ilvl + 1} 级自动编号`, owner: 'typeset' })
    }
    // Doc 里没有这一类编号时，只看 Word 自己连不连续
    const seq = assignKeys(
      body
        .map((p, j) => ({ c: cls[j], s: texts[j]! }))
        .filter((x): x is { c: { kind: Kind; level?: number }; s: string } => !!x.c && x.c.kind !== 'toc' && !kinds.has(x.c.kind as Kind))
        .map((x) => {
          const num = parseAs(x.c.kind, x.s)
          return { kind: x.c.kind, ...(x.c.level ? { level: x.c.level } : {}), ...(num ? { num } : {}) } as { kind: Kind; level?: number; num?: Num; key?: string }
        }),
    )
    for (const b of breaks(seq)) issues.push({ check: 'numbering', where: 'word', what: `Word 里${breakText(b)}`, owner: 'typeset' })
  }

  const count = (k: Kind) => wants.filter((w) => w.kind === k).length
  return {
    ok: !issues.some((i) => i.owner === 'typeset'),
    issues,
    counted: { headings: count('heading'), captions: count('caption'), refs: count('ref'), pdfChars, wordChars },
    ...(notChecked.length ? { notChecked } : {}),
  }
}
