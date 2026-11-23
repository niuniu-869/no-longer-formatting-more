// 测试用：把论文的一章 LaTeX 源文件临时转成 Doc（只在内存里，不落盘进夹具）。
// 默认只认 \chapter、\section、\subsection、\cite、\ref，图表环境整段去掉（做法和 spikes/html-engine/spike.py 的 tex2html 相同）。
// 给了 blocks 选项时还转表、图、列表和行内数学：
//   - 表：\caption 成表名（“表 3.1：”按章编号）；tabularx 的列格式换成相对列宽（p{..em} 按五号字算，Y 等宽分剩下的）；
//     \toprule 到第一个 \midrule 之间是表头（\nohdr 表示没有表头），\multicolumn 成跨列；\tabnote、\source 成表注、资料来源。
//   - 图：论文里的图是 tikz 画的，换成合成的 PNG（写进 blocks.imageDir），版面尺寸由 figureSize 给；图名、资料来源照录。
//   - itemize / enumerate 成列表（编号“●”“1.”；“●”四种中文字体都有，“•”楷体、黑体、仿宋没有）；$…$ 里的字母排斜体，\div 这类运算符换成字符。
// refs2doc 把 refs.tex 的 \bibitem 转成参考文献部分。

import fs from 'node:fs'
import path from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import type { Block, Doc, Inline, TableCell } from '../../src/model.ts'

const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十']

export interface Tex2DocOptions {
  blocks?: {
    /** 合成图片放在哪（系统临时目录）。 */
    imageDir: string
    /** 第 n 张图（0 起）的版面尺寸，pt。 */
    figureSize?: (n: number) => { width: number; height: number }
    /** 表体中间的 \midrule 记成表体分隔线（Table.dividers）。默认丢掉（这一版以前的测试按三条线量）。 */
    dividers?: boolean
  }
}

/** 版心宽（A4 左右各 90），只用来把 LaTeX 的列宽换成比例。 */
const TEXT_WIDTH = 595.276 - 180

export function tex2doc(file: string, chapterNo: number, opts: Tex2DocOptions = {}): Doc {
  let s = fs.readFileSync(file, 'utf8')
  const envs: Block[][] = []
  const counters = { table: 0, figure: 0 }
  let n = 0
  const id = () => `ch${chapterNo}-b${n++}`
  const keyNo = new Map<string, number>()
  const inl = (src: string) => inlines(src, keyNo)
  if (opts.blocks) {
    const b = opts.blocks
    s = s.replace(/\\begin\{(figure|table|itemize|enumerate)\}[\s\S]*?\\end\{\1\}/g, (env, kind: string) => {
      envs.push(kind === 'table' ? [parseTable(env, chapterNo, ++counters.table, id, inl, !!b.dividers)] : kind === 'figure' ? [parseFigure(env, chapterNo, ++counters.figure, id, inl, b)] : [parseList(env, kind === 'enumerate', id, inl)])
      return `\n\n\\nlfmblock{${envs.length - 1}}\n\n`
    })
  } else s = s.replace(/\\begin\{(figure|table)\}[\s\S]*?\\end\{\1\}/g, '')
  s = s.replace(/\\(enchap|ensec|ensub|label)\{[^}]*\}/g, '')
  const blocks: Block[] = []
  let sec = 0
  let sub = 0
  for (const raw of s.split(/\n\s*\n/)) {
    const blk = raw.trim()
    if (!blk) continue
    const env = /^\\nlfmblock\{(\d+)\}$/.exec(blk)
    if (env) {
      blocks.push(...envs[Number(env[1])]!)
      continue
    }
    const m = /^\\(chapter|section|subsection)\{(.+?)\}\s*$/s.exec(blk)
    if (m) {
      const [, kind, title] = m as unknown as [string, string, string]
      const content: Inline[] = [{ t: 'text', text: title }]
      if (kind === 'chapter') blocks.push({ kind: 'heading', id: id(), level: 1, label: `第${CN[chapterNo]}章`, content })
      else if (kind === 'section') {
        sec++
        sub = 0
        blocks.push({ kind: 'heading', id: id(), level: 2, label: `${chapterNo}.${sec}`, content })
      } else {
        sub++
        blocks.push({ kind: 'heading', id: id(), level: 3, label: `${chapterNo}.${sec}.${sub}`, content })
      }
      continue
    }
    blocks.push({ kind: 'paragraph', id: id(), role: 'body', content: inl(blk) })
  }
  return { version: 1, meta: {}, parts: [{ kind: 'chapter', id: blocks[0]!.id, blocks, footnotes: [] }] }
}

/** 参考文献：refs.tex 的 \bibitem 依次编号 [1]、[2]……，前面一个“参考文献”标题。 */
export function refs2doc(file: string): Doc {
  const blocks: Block[] = [{ kind: 'heading', id: 'refs-h', level: 1, content: [{ t: 'text', text: '参考文献' }] }]
  let k = 0
  for (const m of fs.readFileSync(file, 'utf8').matchAll(/\\bibitem\{[^}]*\}\s*(.+)/g)) {
    k++
    blocks.push({ kind: 'ref', id: `ref-${k}`, label: `[${k}]`, content: [{ t: 'text', text: clean(m[1]!.trim()) }] })
  }
  return { version: 1, meta: {}, parts: [{ kind: 'references', id: 'refs-h', blocks, footnotes: [] }] }
}

// ---------------------------------------------------------------- 行内

function clean(t: string): string {
  return t
    .replace(/\\ref\{[^}]*\}/g, '1.1')
    .replace(/\\%/g, '%')
    .replace(/\\&/g, '&')
    .replace(/\\textasciitilde(\{\})?/g, '~')
    .replace(/\\[ ,;!]/g, ' ')
    .replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?/g, '')
    .replace(/[{}]/g, '')
    .replace(/~/g, ' ')
    .replace(/\s*\n\s*/g, '')
}

const MATH: Record<string, string> = { div: '÷', times: '×', pm: '±', leq: '≤', le: '≤', geq: '≥', ge: '≥', cdot: '·', approx: '≈', neq: '≠' }

/** 一段 LaTeX 文字 → 行内片段：\cite 成引用标注，$…$ 里的字母成斜体，\textsuperscript 成上标。 */
function inlines(src: string, keyNo: Map<string, number>): Inline[] {
  const out: Inline[] = []
  const text = (t: string, extra: Partial<Extract<Inline, { t: 'text' }>> = {}) => {
    if (t) out.push({ t: 'text', text: t, ...extra })
  }
  let last = 0
  for (const c of src.matchAll(/\\cite\{([^}]*)\}|\$([^$]*)\$|\\textsuperscript\{([^}]*)\}/g)) {
    text(clean(src.slice(last, c.index)))
    if (c[1] !== undefined) {
      const nums = c[1].split(',').map((k) => {
        const key = k.trim()
        if (!keyNo.has(key)) keyNo.set(key, keyNo.size + 1)
        return keyNo.get(key)!
      })
      out.push({ t: 'cite', text: `[${[...new Set(nums)].sort((a, b) => a - b).join(',')}]` })
    } else if (c[2] !== undefined) {
      const m = c[2].replace(/\\([a-zA-Z]+)/g, (_, w: string) => MATH[w] ?? '').replace(/[{}\s]/g, '')
      for (const part of m.match(/[A-Za-z]+|[^A-Za-z]+/g) ?? []) text(part, /[A-Za-z]/.test(part) ? { i: true } : {})
    } else text(clean(c[3]!), { sup: true })
    last = c.index! + c[0].length
  }
  text(clean(src.slice(last)))
  return out
}

/** 从 at（指向“{”）起取一个配对的花括号参数，返回里面的文字和结束位置。 */
function braced(s: string, at: number): { arg: string; end: number } {
  let depth = 0
  for (let i = at; i < s.length; i++) {
    if (s[i] === '\\') {
      i++
      continue
    }
    if (s[i] === '{') depth++
    else if (s[i] === '}' && --depth === 0) return { arg: s.slice(at + 1, i), end: i + 1 }
  }
  throw new Error(`花括号不配对：${s.slice(at, at + 40)}`)
}

function cmdArg(s: string, cmd: string): string | undefined {
  const i = s.indexOf(`\\${cmd}{`)
  return i < 0 ? undefined : braced(s, i + cmd.length + 1).arg
}

/** \tabnote、\source 按出现的先后。 */
function notesOf(env: string, id: () => string, inl: (s: string) => Inline[]) {
  const out: { id: string; role: 'source' | 'note'; content: Inline[] }[] = []
  for (const m of env.matchAll(/\\(tabnote|source)\{/g)) {
    const { arg } = braced(env, m.index! + m[0].length - 1)
    out.push({ id: id(), role: m[1] === 'source' ? 'source' : 'note', content: inl(`${m[1] === 'source' ? '资料来源：' : '注：'}${arg}`) })
  }
  return out
}

// ---------------------------------------------------------------- 表

function parseTable(env: string, ch: number, no: number, id: () => string, inl: (s: string) => Inline[], keepDividers = false): Block {
  const tid = id()
  const caption = { id: id(), content: inl(`表 ${ch}.${no}：${cmdArg(env, 'caption') ?? ''}`) }
  const start = env.indexOf('\\begin{tabularx}')
  const a1 = braced(env, env.indexOf('{', start + '\\begin{tabularx}'.length))
  const spec = braced(env, a1.end).arg
  const bodyEnd = env.indexOf('\\end{tabularx}')
  const body = env.slice(braced(env, a1.end).end, bodyEnd)
  // 列宽：p{w em} 按五号字（10.5 磅）加两侧 6 磅；其余列等分剩下的。
  // 列前列后的 >{…}、<{…}、@{…}、!{…} 不是列（里面的 \raggedright 这类命令的字母不能当成 l、c、r 列）
  const colSpec = spec.replace(/[<>@!]\{(?:[^{}]|\{[^{}]*\})*\}/g, '')
  const cols = [...colSpec.matchAll(/p\{([\d.]+)em\}|[YRCXlcr]/g)].map((m) => (m[1] ? Number(m[1]) * 10.5 + 12 : undefined))
  const fixed = cols.reduce<number>((s, w) => s + (w ?? 0), 0)
  const flex = cols.filter((w) => w === undefined).length
  const widths = cols.map((w) => w ?? (TEXT_WIDTH - fixed) / flex)
  const inner = body.slice(body.indexOf('\\toprule') + '\\toprule'.length, body.lastIndexOf('\\bottomrule'))
  const noHeader = /^\s*\\nohdr/.test(inner)
  const firstMid = inner.indexOf('\\midrule')
  const rows: TableCell[][] = []
  const dividers: number[] = []
  let headerRows = 0
  const addRows = (chunk: string, body: boolean) => {
    for (const raw of chunk.split(/\\\\/)) {
      // 表体里的 \midrule：分隔线画在上一行下面
      if (keepDividers && body && rows.length > headerRows && /\\midrule/.test(raw) && dividers.at(-1) !== rows.length - 1) dividers.push(rows.length - 1)
      const r = raw.replace(/\\(midrule|nohdr|cmidrule\{[^}]*\})/g, '').trim()
      if (!r) continue
      rows.push(
        r.split(/(?<!\\)&/).map((cell): TableCell => {
          const mc = /^\s*\\multicolumn\{(\d+)\}\{[^}]*\}\{([\s\S]*)\}\s*$/.exec(cell)
          return mc ? { content: inl(mc[2]!.trim()), colspan: Number(mc[1]) } : { content: inl(cell.trim()) }
        }),
      )
    }
  }
  if (!noHeader && firstMid >= 0) {
    addRows(inner.slice(0, firstMid), false)
    headerRows = rows.length
    addRows(inner.slice(firstMid + '\\midrule'.length), true)
  } else addRows(inner, true)
  return { kind: 'table', id: tid, caption, rows, headerRows, widths, ...(dividers.length ? { dividers } : {}), notes: notesOf(env, id, inl) }
}

// ---------------------------------------------------------------- 图

const FIG_SIZES = [
  { width: 340, height: 170 },
  { width: 560, height: 280 }, // 比版心宽：按版心宽缩小
  { width: 300, height: 220 },
  { width: 415, height: 150 },
]

function parseFigure(env: string, ch: number, no: number, id: () => string, inl: (s: string) => Inline[], opts: NonNullable<Tex2DocOptions['blocks']>): Block {
  const fid = id()
  const size = (opts.figureSize ?? ((k: number) => FIG_SIZES[k % FIG_SIZES.length]!))(no - 1)
  const src = path.join(opts.imageDir, `fig-${ch}-${no}.png`)
  fs.writeFileSync(src, png(96, 48, (x, y) => ((x * 5 + y * 3 + no * 40) & 0xff)))
  return { kind: 'figure', id: fid, image: { src, ...size }, caption: { id: id(), content: inl(`图 ${ch}.${no}：${cmdArg(env, 'caption') ?? ''}`) }, notes: notesOf(env, id, inl) }
}

/** 一张灰度 PNG。 */
export function png(w: number, h: number, px: (x: number, y: number) => number): Buffer {
  const raw = Buffer.alloc((w + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = px(x, y)
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(td) >>> 0)
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

// ---------------------------------------------------------------- 列表

function parseList(env: string, ordered: boolean, id: () => string, inl: (s: string) => Inline[]): Block {
  const items = env
    .replace(/\\(begin|end)\{(itemize|enumerate)\}/g, '')
    .split(/\\item\s*/)
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x, k) => ({ id: id(), label: ordered ? `${k + 1}.` : '●', content: inl(x) }))
  return { kind: 'list', id: items[0]!.id, items }
}
