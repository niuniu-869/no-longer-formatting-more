// 第一轮“拆格式”（SPEC 4.1）：规范原文和范文的量测数值按部位拆给子 agent，各交这个部位的格式项。
// 怎么拆是写死的（八个部位，同面板格式清单的八组）；子 agent 只交 JSON，代码校验：validateProfile、原句逐字校验（checkQuotes）。
// 规范和范文对不上的两个值都留下，交给用户定。

import type { Engine, FormatItem, PageLines, Profile } from './engine.ts'
import { fillMissing, wordScriptSize } from './buildfix.ts'
import { GROUPS, type GroupId, partName } from './groups.ts'
import { parseAmount, tidySpecItem, type WordSetting, wordToBaselines } from './wordspec.ts'
import { canonicalPlace, type DroppedItem, levelSizeMismatchInQuote, type Normalized, normalizeWording, quoteFound } from './normalize.ts'

export { levelSizeMismatchInQuote }

export interface Area {
  id: GroupId
  label: string
  parts: string[]
}

export const AREAS: Area[] = GROUPS.map((g) => ({ id: g.id, label: g.label, parts: [...g.parts] }))

/** 规范原文按空行分段，每段带编号“[n]”（段内换行并掉；原句校验不看空白）。 */
export function numberSpec(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.replace(/\s*\n\s*/g, '').trim())
    .filter(Boolean)
    .map((p, i) => `[${i + 1}] ${p}`)
    .join('\n')
}

// ---------------------------------------------------------------- 范文的量测数值

export interface PartStats {
  lines: number
  size?: number
  bold?: boolean
  font?: string
  pitch?: number
  firstBaseline?: number
  left?: number
  right?: number
}

export interface RuleStats {
  top: number
  thickness: number
  overhang: number
  n: number
  evenThickness?: number
}

export interface SampleStats {
  paper: { width: number; height: number }
  pages: number
  parts: Record<string, PartStats>
  /** "前一块部位>后一块部位" → 基线距离的众数和处数。 */
  gaps: Record<string, { mode: number; n: number }>
  linesPerPage?: number
  lastBaseline?: number
  rules?: {
    header?: RuleStats
    table?: { top: number; mid: number; bottom: number }
    footnote?: { thickness: number; length: number; above: number }
  }
  /**
   * 参照档案认不出范文的正文时（P15），按版面量的版心左右边界：全文字数最多的那个字号的各行里，
   * 左端、右端的满行位置（同引擎 edgeMode：离最靠边的不到 15 磅的里面取出现最多的；先去掉零星几处溢出的行）。
   */
  frame?: { left: number; right: number; size: number; lines: number; pages: number }
  /** 范文中同一页紧邻的图注与图题的上下先后统计。 */
  figureNoteOrder?: { value: '图名之上' | '图名之下'; above: number; below: number }
}

/** 认不出范文正文时按版面统计量的版心边界：source.measured 以这几个字开头（honest.ts 据此列进复核，不算按模板核对通过）。 */
export const FRAME_MEASURED = '范文版心'

/** 认不出正文时最少要这么多行、这么多页同一字号的字，才按版面量版心左右边界。 */
const FRAME_MIN_LINES = 30
const FRAME_MIN_PAGES = 3

/**
 * 一组左（右）端位置里的版心边界：0.5 磅一档，取最靠外、至少占一成行数的一档（零星溢出版心的网址、悬挂的标点不算；
 * 不取“离最靠边 15 磅以内最多的一档”：中文不两端对齐时多数行停在离版心边一两个字以内，最多的一档在版心里面）。
 */
function frameEdge(xs: readonly number[], side: 'left' | 'right'): number | undefined {
  const bins = new Map<number, number[]>()
  for (const x of xs) { const k = Math.round(x * 2) / 2; bins.set(k, [...(bins.get(k) ?? []), x]) }
  const floor = Math.max(3, Math.ceil(xs.length * 0.1))
  const kept = [...bins.entries()].filter(([, v]) => v.length >= floor)
  if (!kept.length) return undefined
  const best = kept.sort((a, b) => (side === 'left' ? a[0] - b[0] : b[0] - a[0]))[0]!
  const v = [...best[1]].sort((p, q) => p - q)
  return v[Math.floor(v.length / 2)]
}

/**
 * 范文的版心左右边界，不靠认部位：全文字数最多的那个字号（正文）的各行，左右端的满行位置。
 * 用在参照档案认不出范文正文的时候（P15：一所学校交的范文是 LaTeX 模板排的，章标题是“1 一个 Chapter”、正文仿宋，
 * 内置参照档案认不出章标题，整本正文都没认成正文，左右边距、正文的项一项没量出来，右边距落到通行做法的 20 毫米，模板是 25 毫米）。
 */
export function measureFrame(pages: readonly PageLines[], paperWidth: number): SampleStats['frame'] {
  const all = pages.flatMap((p) => p.lines.map((l) => ({ page: p.page, x0: l.x0, x1: l.x1, size: Math.round(l.size * 2) / 2, chars: l.text.replace(/\s+/g, '').length })))
  const weight = new Map<number, number>()
  for (const l of all) weight.set(l.size, (weight.get(l.size) ?? 0) + l.chars)
  const size = [...weight.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  if (size === undefined) return undefined
  // 太短的行（页码、单个符号）不算
  const body = all.filter((l) => l.size === size && l.chars >= 4)
  const pageCount = new Set(body.map((l) => l.page)).size
  if (body.length < FRAME_MIN_LINES || pageCount < FRAME_MIN_PAGES) return undefined
  const edges = (ls: typeof body) => ({ left: frameEdge(ls.map((l) => l.x0), 'left'), right: frameEdge(ls.map((l) => l.x1), 'right') })
  const { left, right } = edges(body)
  if (left === undefined || right === undefined || right - left < paperWidth * 0.4) return undefined
  // 各页的版心左右边界分成两拨（双面印刷的对称页边距，左右对调；PDF 的页序和印出来的奇偶不一定对得上，所以按每页量的分拨，不按页序奇偶）：
  // 合在一起量出来的是两边的外沿，不是哪一边的左右边距。不量，交给复核
  const perPage = [...new Set(body.map((l) => l.page))].map((pg) => {
    const ls = body.filter((l) => l.page === pg)
    // 一页至少 8 行才算这一页量得出（只有几行短行的页不算）；这一页的左（右）端取最靠边、至少 3 行的那一档（首行缩进、列表靠里的不算）
    const edge1 = (xs: number[], side: 'left' | 'right') => {
      const m = new Map<number, number>()
      for (const x of xs) { const k = Math.round(x * 2) / 2; m.set(k, (m.get(k) ?? 0) + 1) }
      const ok = [...m.entries()].filter(([, n]) => n >= 3).map(([k]) => k)
      return ok.length ? (side === 'left' ? Math.min(...ok) : Math.max(...ok)) : undefined
    }
    if (ls.length < 8) return undefined
    const l = edge1(ls.map((x) => x.x0), 'left')
    const r = edge1(ls.map((x) => x.x1), 'right')
    return l !== undefined && r !== undefined ? { left: l, right: r } : undefined
  }).filter((x): x is { left: number; right: number } => !!x)
  // 按（左端、右端）把各页分拨（相差 2 磅以内算一拨）：最大的两拨各占两成以上、左右两端都不一样，就是左右对调。
  // 只有左端靠里的页（整页列表、引文、参考文献的缩进）右端照旧，不算
  const groups: { left: number; right: number; n: number }[] = []
  for (const p of perPage) {
    const g = groups.find((x) => Math.abs(x.left - p.left) <= 2 && Math.abs(x.right - p.right) <= 2)
    if (g) g.n += 1
    else groups.push({ ...p, n: 1 })
  }
  groups.sort((a, b) => b.n - a.n)
  const [g1, g2] = groups
  const need = Math.max(2, perPage.length * 0.2)
  if (g1 && g2 && g2.n >= need && Math.abs(g1.left - g2.left) > 2 && Math.abs(g1.right - g2.right) > 2) return undefined
  return { left: r1(left), right: r1(paperWidth - right), size, lines: body.length, pages: pageCount }
}

const r1 = (x: number) => Math.round(x * 10) / 10
function mode<T extends string | number>(xs: readonly T[]): T | undefined {
  const m = new Map<T, number>()
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
}

/** 用引擎量范文：认出每行的部位，再按部位整理字号、粗细、字体、行距、页首行位置、左右边界和两块之间的距离。不取文字。 */
export function measureSample(
  e: Engine,
  pages: readonly PageLines[],
  labeled: readonly {
    page: number
    width: number
    height: number
    lines: readonly {
      part?: string
      baseline: number
      size: number
      bold: boolean
      line: { font: string; runs?: readonly { font: string; text: string; space?: boolean }[] }
      furniture?: boolean
      inside?: string
    }[]
    images?: readonly { top: number; bottom: number; part?: string }[]
  }[],
  map: Parameters<Engine['layoutStats']>[0],
): SampleStats {
  const first = labeled[0]
  const paper = { width: r1(first?.width ?? 595.3), height: r1(first?.height ?? 841.9) }
  const st = e.layoutStats(map, paper.width)
  const parts: Record<string, PartStats> = {}
  const lines = labeled.flatMap((p) => p.lines).filter((l) => l.part)
  for (const part of new Set(lines.map((l) => l.part!))) {
    const ls = lines.filter((l) => l.part === part)
    const pitch = mode((st.pitch[part] ?? []).map(r1))
    const pos = mode((st.position[part] ?? []).map(r1))
    // 编号标题（2.1 / 2.1.1.1）与带点导引线的目录行里，整行众数字体常被西文字体（ArialMT/TimesNewRomanPSMT）抢走；
    // 中文部位优先只从含汉字的 run 里统计中文字体，避免把西文字体误当成该部位的中文字体。
    const latinOnlyPart = part === '英文摘要' || part === '英文目录' || part === '页码'
    const cjkRunFonts = latinOnlyPart
      ? []
      : ls.flatMap((l) => (l.line.runs ?? []).filter((r) => !r.space && /[\u4e00-\u9fff]/.test(r.text)).map((r) => r.font))
    parts[part] = {
      lines: ls.length,
      size: mode(ls.map((l) => r1(l.size))),
      bold: ls.filter((l) => l.bold).length * 2 > ls.length,
      font: cjkRunFonts.length ? mode(cjkRunFonts) : mode(ls.map((l) => l.line.font)),
      ...(pitch !== undefined ? { pitch } : {}),
      ...(pos !== undefined ? { firstBaseline: pos } : {}),
      ...(st.marginLeft[part] !== undefined ? { left: r1(st.marginLeft[part]!) } : {}),
      ...(st.marginRight[part] !== undefined ? { right: r1(st.marginRight[part]!) } : {}),
    }
  }
  const gaps: SampleStats['gaps'] = {}
  for (const [k, xs] of Object.entries(st.gaps)) {
    const m = mode(xs.map(r1))
    if (m !== undefined) gaps[k] = { mode: m, n: xs.length }
  }
  const lpp = mode(st.linesPerPage)
  const last = mode(st.lastBaseline.map(r1))

  // 认不出正文（或正文没量出左右边界）时，按版面量版心左右边界（P15）
  const frame = parts['正文']?.left === undefined || parts['正文']?.right === undefined ? measureFrame(pages, paper.width) : undefined
  const leftEdge = parts['正文']?.left ?? frame?.left
  const rightEdge = parts['正文']?.right !== undefined ? paper.width - parts['正文']!.right! : frame?.right !== undefined ? paper.width - frame.right : undefined

  // 线也由代码量：页眉线按页眉文字下方的长线认（过滤贴近纸边的框线/去水印线及高于页眉基线的装饰线），表线按其余长线的粗细众数认。
  // 认不出的线不影响拆格式，generic-cn 会补上通行值。
  const pageRules = pages.flatMap((p) => (p.rules ?? []).map((r) => ({ ...r, page: p.page, width: p.width })))
  const headerRules = pageRules.filter((r) => {
    if (r.x0 < 25 || r.width - r.x1 < 25) return false
    if (leftEdge !== undefined && Math.abs(leftEdge - r.x0) > 15) return false
    if (rightEdge !== undefined && Math.abs(r.x1 - rightEdge) > 15) return false
    const hs = labeled.find((p) => p.page === r.page)?.lines.filter((l) => l.part === '页眉') ?? []
    return hs.some((h) => r.top > h.baseline + 0.5 && r.top <= h.baseline + 16 && r.x1 - r.x0 > 0.5 * r.width)
  })
  const headerRule = headerRules.length
    ? (() => {
        const byPage = new Map<number, typeof headerRules[number]>()
        for (const r of headerRules) if (!byPage.has(r.page)) byPage.set(r.page, r)
        const odd = [...byPage.values()].filter((r) => r.page % 2 === 1)
        const even = [...byPage.values()].filter((r) => r.page % 2 === 0)
        const pick = (xs: readonly typeof headerRules[number][], f: (r: typeof headerRules[number]) => number) => mode(xs.map((r) => r1(f(r))))
        const top = pick([...byPage.values()], (r) => r.top)
        const thickness = pick(odd.length ? odd : [...byPage.values()], (r) => r.thickness)
        const overhang = pick([...byPage.values()], (r) => (leftEdge !== undefined ? Math.min(12, Math.max(0, leftEdge - r.x0)) : 0))
        const evenThickness = even.length ? pick(even, (r) => r.thickness) : undefined
        return top !== undefined && thickness !== undefined
          ? { top, thickness, overhang: overhang ?? 0, n: byPage.size, ...(evenThickness !== undefined ? { evenThickness } : {}) }
          : undefined
      })()
    : undefined
  const tableCandidates = pageRules.filter((r) => r.x0 >= 25 && r.width - r.x1 >= 25 && r.x1 - r.x0 > 0.35 * r.width && !headerRules.some((h) => h.page === r.page && Math.abs(h.top - r.top) < 1))
  const tableThickness = mode(tableCandidates.map((r) => r1(r.thickness)))
  const table = tableThickness === undefined ? undefined : { top: tableThickness, mid: Math.max(0.5, r1(tableThickness / 2)), bottom: tableThickness }
  const footCandidates = pageRules.filter((r) => {
    const fs = labeled.find((p) => p.page === r.page)?.lines.filter((l) => l.part === '脚注') ?? []
    return fs.length > 0 && r.top < Math.min(...fs.map((f) => f.baseline)) && r.x1 - r.x0 < 0.6 * r.width
  })
  const footnote = footCandidates.length
    ? { thickness: mode(footCandidates.map((r) => r1(r.thickness))) ?? 0.5, length: mode(footCandidates.map((r) => r1(r.x1 - r.x0))) ?? 110, above: mode(footCandidates.map((r) => r1(Math.min(...(labeled.find((p) => p.page === r.page)?.lines.filter((l) => l.part === '脚注').map((f) => f.baseline) ?? [r.top])!) - r.top))) ?? 8 }
    : undefined
  const rules = headerRule || table || footnote ? { ...(headerRule ? { header: headerRule } : {}), ...(table ? { table } : {}), ...(footnote ? { footnote } : {}) } : undefined
  let figNoteAbove = 0
  let figNoteBelow = 0
  for (const p of labeled) {
    const rawItems: { kind: 'line' | 'image'; part: string; top: number; bottom: number }[] = []
    for (const l of p.lines) {
      if (!l.part || l.furniture || l.inside || l.part === '页眉' || l.part === '页码' || l.part === '页脚') continue
      rawItems.push({ kind: 'line', part: l.part, top: l.baseline, bottom: l.baseline })
    }
    for (const im of p.images ?? []) {
      rawItems.push({ kind: 'image', part: im.part ?? '图', top: im.top, bottom: im.bottom })
    }
    rawItems.sort((a, b) => a.top - b.top)
    const seq: { part: string; top: number; bottom: number }[] = []
    for (const it of rawItems) {
      const prev = seq.at(-1)
      if (it.kind === 'line' && prev && prev.part === it.part && prev.part !== '图' && prev.part !== '公式') {
        prev.bottom = Math.max(prev.bottom, it.bottom)
      } else {
        seq.push({ part: it.part, top: it.top, bottom: it.bottom })
      }
    }
    for (let i = 0; i + 1 < seq.length; i += 1) {
      const a = seq[i]!
      const b = seq[i + 1]!
      const dist = b.top - a.bottom
      if (dist < -2 || dist > 80) continue
      if (a.part === '图注' && b.part === '图题') {
        figNoteAbove += 1
        i += 1
      } else if (a.part === '图题' && b.part === '图注') {
        figNoteBelow += 1
        i += 1
      }
    }
  }
  const figureNoteOrder: SampleStats['figureNoteOrder'] =
    figNoteAbove + figNoteBelow > 0 && figNoteAbove !== figNoteBelow
      ? { value: figNoteAbove > figNoteBelow ? '图名之上' : '图名之下', above: figNoteAbove, below: figNoteBelow }
      : undefined
  return {
    paper,
    pages: pages.length,
    parts,
    gaps,
    ...(lpp !== undefined ? { linesPerPage: lpp } : {}),
    ...(last !== undefined ? { lastBaseline: last } : {}),
    ...(rules ? { rules } : {}),
    ...(frame ? { frame } : {}),
    ...(figureNoteOrder ? { figureNoteOrder } : {}),
  }
}

const sampleFont = (font: string | undefined): string | undefined => {
  if (!font) return undefined
  if (/simsun|song|宋体|noto\s*serif\s*cjk|source\s*han\s*serif|思源宋体|stsong|fz.*song/i.test(font)) return '宋体'
  if (/simhei|hei|黑体|noto\s*sans\s*cjk|source\s*han\s*sans|思源黑体|stheiti|microsoft\s*yahei|msyh/i.test(font)) return '黑体'
  if (/kaiti|楷体/i.test(font)) return '楷体'
  if (/fangsong|仿宋/i.test(font)) return '仿宋'
  if (/times|roman|tinos|liberation\s*serif|nimbus\s*roman|tex\s*gyre\s*termes/i.test(font)) return 'Times New Roman'
  if (/^arial|arialmt|helvetica|liberation\s*sans/i.test(font)) return 'Arial'
  return font
}

const PURE_LATIN_FONT_RE = /^(?:times\s*new\s*roman|arial|helvetica|calibri|cambria|courier(?:\s*new)?|tinos|georgia|verdana|tahoma|symbol|liberation\s*(?:serif|sans))$/i
const LATIN_ONLY_PARTS = new Set(['英文摘要', '英文目录', '页码'])

/** 范文不该从整行众数推导加粗的部位（含行内加粗或分级加粗，统一按整部位判加粗只会造假告警）。 */
const SAMPLE_SKIP_BOLD = new Set(['表内文字', '正文', '关键词', '目录', '英文目录'])
/** 范文只对真正另起页或固定在页首/页脚的部位量 firstBaseline；正文已由 page.top（页边距/上边距）覆盖，不再重复造 body.position 与规范冲突。 */
const SAMPLE_POSITION_PARTS = new Set(['一级标题', '页眉', '页码', '页脚', '中文摘要', '英文摘要', '目录', '英文目录', '参考文献'])

/** 把量具已经认出的值直接变成格式项；范文数值不再经过子 agent 转写。 */
export function sampleItems(s: SampleStats): FormatItem[] {
  const out: FormatItem[] = []
  const source = (measured: string, n?: number, mode: number | string | boolean = 0): FormatItem['source'] => ({ kind: 'sample', measured, ...(n !== undefined ? { stats: { n, mode } } : {}) })
  const add = (x: FormatItem) => out.push(x)
  const p = (part: string) => s.parts[part]
  const partIds: Record<string, string> = { 正文: 'body', '一级标题': 'h1', '二级标题': 'h2', '三级标题': 'h3', '四级标题': 'h4', 表题: 'table-caption', 表内文字: 'table', 表注: 'table-note', 图题: 'figure-caption', 图注: 'figure-note', 参考文献: 'ref', 页眉: 'header', 页码: 'pagenum', 页脚: 'footer', 脚注: 'fn', 中文摘要: 'abs', 英文摘要: 'abs-en', 关键词: 'kw', 目录: 'toc', 英文目录: 'toc-en' }
  const gapPartId = (part: string) => partIds[part] ?? `part-${Object.keys(partIds).length + part.length}`
  for (const [part, id] of Object.entries(partIds)) {
    const x = p(part)
    if (!x) continue
    const src = (what: string, mode: number | string | boolean = 0): FormatItem['source'] => source(`范文中${part}${what}`, x.lines, mode)
    const rawFont = part === '参考文献' && /times|roman/i.test(x.font ?? '') ? '宋体' : sampleFont(x.font)
    // 中文部位绝不把纯西文字体（Arial / Times New Roman 等）当成中文字体写入，否则会导致缺字回退宋体并击穿自查
    const font = rawFont && !LATIN_ONLY_PARTS.has(part) && PURE_LATIN_FONT_RE.test(rawFont) ? undefined : rawFont
    if (font) add({ id: `${id}.font`, part: part as FormatItem['part'], prop: '字体', say: `${part}字体同范文`, value: font, unit: '无', source: src('字体', font), ...(part === '正文' ? { check: { metric: 'font', of: '正文', script: 'cjk', target: font } as const } : {}) })
    if (x.size !== undefined) add({ id: `${id}.size`, part: part as FormatItem['part'], prop: '字号', say: `${part}字号同范文`, value: x.size, unit: '磅', source: src('字号', x.size), check: { metric: 'font-size', of: part as never, target: x.size, tol: 0.3 } })
    if (x.bold !== undefined && !SAMPLE_SKIP_BOLD.has(part)) add({ id: `${id}.bold`, part: part as FormatItem['part'], prop: '加粗', say: `${part}是否加粗同范文`, value: x.bold, unit: '无', source: src('加粗', x.bold), check: { metric: 'bold', of: part as never, target: x.bold } })
    if (x.pitch !== undefined) add({ id: `${id}.pitch`, part: part as FormatItem['part'], prop: '行距', say: `${part}行距同范文`, value: x.pitch, unit: '磅', source: src('行距', x.pitch), check: { metric: 'pitch', of: part as never, target: x.pitch, tol: 0.3 } })
    const skipTocMultiPagePos =
      (part === '目录' && s.gaps['一级标题>目录'] !== undefined) ||
      (part === '英文目录' && s.gaps['一级标题>英文目录'] !== undefined)
    if (x.firstBaseline !== undefined && SAMPLE_POSITION_PARTS.has(part) && !skipTocMultiPagePos && !(part === '图注' && s.figureNoteOrder)) add({ id: `${id}.position`, part: part as FormatItem['part'], prop: '位置', say: `${part}位置同范文`, value: x.firstBaseline, unit: '磅', source: src('页首基线', x.firstBaseline), check: { metric: 'position', of: part as never, target: x.firstBaseline, tol: 0.6 } })
    if (part === '脚注' && x.size !== undefined) {
      add({ id: 'sample.fn.mark-size', part: '脚注', prop: '字号', slot: 'mark', say: '正文里的脚注标记字号同范文', value: x.size, unit: '磅', source: src('正文脚注标记字号', x.size), check: { metric: 'font-size', of: '脚注', target: x.size, tol: 0.3 } })
      add({ id: 'sample.fn.num-size', part: '脚注', prop: '字号', slot: 'num', say: '脚注前序号字号同范文', value: x.size, unit: '磅', source: src('脚注前序号字号', x.size), check: { metric: 'font-size', of: '脚注', target: x.size, tol: 0.3 } })
    }
  }
  const body = p('正文')
  if (body?.left !== undefined) add({ id: 'page.margin-left', part: '页边距', prop: '左边距', say: '左边距同范文', value: body.left, unit: '磅', source: source('范文正文左边界', body.lines, body.left), check: { metric: 'margin-left', of: '正文', target: body.left, tol: 0.6 } })
  if (body?.right !== undefined) add({ id: 'page.margin-right', part: '页边距', prop: '右边距', say: '右边距同范文', value: body.right, unit: '磅', source: source('范文正文右边界', body.lines, body.right), check: { metric: 'margin-right', of: '正文', target: body.right, tol: 0.6 } })
  // 参照档案认不出正文：按版面量的版心左右边界（字数最多的字号的满行左右端）
  const f = s.frame
  if (body?.left === undefined && f) add({ id: 'page.margin-left', part: '页边距', prop: '左边距', say: '左边距同范文', value: f.left, unit: '磅', source: source(`${FRAME_MEASURED}左边界（没认出正文，按 ${f.size} 磅字的满行左端量，${f.pages} 页）`, f.lines, f.left), check: { metric: 'margin-left', of: '正文', target: f.left, tol: 0.6 } })
  if (body?.right === undefined && f) add({ id: 'page.margin-right', part: '页边距', prop: '右边距', say: '右边距同范文', value: f.right, unit: '磅', source: source(`${FRAME_MEASURED}右边界（没认出正文，按 ${f.size} 磅字的满行右端量，${f.pages} 页）`, f.lines, f.right), check: { metric: 'margin-right', of: '正文', target: f.right, tol: 0.6 } })
  if (s.parts['正文']?.firstBaseline !== undefined) add({ id: 'page.top', part: '页边距', prop: '上边距', say: '上边距同范文', value: s.parts['正文']!.firstBaseline!, unit: '磅', source: source('范文满页正文首行基线', body?.lines, s.parts['正文']!.firstBaseline!), check: { metric: 'position', of: '正文', target: s.parts['正文']!.firstBaseline!, tol: 0.6 } })
  if (s.lastBaseline !== undefined) add({ id: 'page.bottom', part: '页边距', prop: '下边距', say: '下边距同范文', value: s.lastBaseline, unit: '磅', source: source('范文满页正文末行基线', body?.lines, s.lastBaseline), check: { metric: 'last-baseline', of: '正文', target: s.lastBaseline, tol: 0.6 } })
  if (s.linesPerPage !== undefined) add({ id: 'body.lines', part: '正文', prop: '数量', say: '每页行数同范文', value: s.linesPerPage, unit: '行', source: source('范文满页正文行数', body?.lines, s.linesPerPage), check: { metric: 'lines-per-page', of: '正文', target: s.linesPerPage, tol: 0 } })
  if (s.figureNoteOrder) {
    add({
      id: 'figure-note.position',
      part: '图注',
      prop: '位置',
      say: s.figureNoteOrder.value === '图名之上' ? '图的资料来源在图名之上（同范文）' : '资料来源置于图名下方（同范文）',
      value: s.figureNoteOrder.value,
      unit: '无',
      source: source('范文中图注与图题的上下顺序', s.figureNoteOrder.above + s.figureNoteOrder.below, s.figureNoteOrder.value),
    })
  }
  const furnitureGapParts = new Set(['页眉', '页码', '页脚'])
  for (const [key, g] of Object.entries(s.gaps)) {
    const [from, to] = key.split('>')
    if (!from || !to) continue
    if (furnitureGapParts.has(from) || furnitureGapParts.has(to) || g.mode < 0) continue
    const id = `sample.gap.${gapPartId(from!)}-${gapPartId(to!)}`
    const prop = to === '正文' || from === to ? '段后' : '段前'
    add({ id, part: (prop === '段前' ? to : from) as FormatItem['part'], prop, pair: { from: from as FormatItem['part'], to: to as FormatItem['part'] }, say: `${from}和${to}的距离同范文`, value: g.mode, unit: '磅', source: source(`范文${from}到${to}的基线距离`, g.n, g.mode), check: { metric: 'gap', from: from as never, to: to as never, target: g.mode, tol: 0.6 } })
  }
  if (s.rules?.header) {
    const r = s.rules.header
    add({ id: 'header.rule', part: '页眉', prop: '线型', say: '页眉线同范文', value: r.thickness, unit: '磅', source: source('范文页眉线', r.n, r.thickness), check: { metric: 'rule', of: '页眉', target: { top: r.top, thickness: r.thickness, overhang: r.overhang, ...(r.evenThickness !== undefined ? { even: r.evenThickness } : {}) }, tol: 0.6 } })
  }
  if (s.rules?.table) for (const [level, value] of [[1, s.rules.table.top], [2, s.rules.table.mid], [3, s.rules.table.bottom]] as const) add({ id: `table.rule-${level}`, part: '表格', prop: '线型', level, say: '表格线同范文', value, unit: '磅', source: source('范文表格横线', undefined, value) })
  if (s.rules?.footnote) {
    add({ id: 'fn.rule', part: '脚注', prop: '线型', slot: 'rule', say: '脚注线同范文', value: s.rules.footnote.thickness, unit: '磅', source: source('范文脚注线', undefined, s.rules.footnote.thickness) })
    add({ id: 'fn.rule-length', part: '脚注', prop: '其他', slot: 'rule', say: '脚注线长度同范文', value: s.rules.footnote.length, unit: '磅', source: source('范文脚注线长度', undefined, s.rules.footnote.length) })
    add({ id: 'fn.rule-above', part: '脚注', prop: '位置', slot: 'rule', say: '脚注线位置同范文', value: s.rules.footnote.above, unit: '磅', source: source('范文脚注线位置', undefined, s.rules.footnote.above) })
  }
  return out
}

/** 某个部位范围的量测数值写成几行字（给子 agent）。单位都是磅（pt），基线从纸的上边量。 */
export function statsText(s: SampleStats, area: Area): string {
  const out: string[] = []
  if (area.id === 'page') {
    out.push(`纸张 ${s.paper.width}×${s.paper.height} 磅，共 ${s.pages} 页`)
    if (s.linesPerPage !== undefined) out.push(`满页正文每页 ${s.linesPerPage} 行，末行基线 ${s.lastBaseline}`)
  }
  for (const part of area.parts) {
    const p = s.parts[part]
    if (!p) continue
    const bits = [`${p.lines} 行`, p.size !== undefined ? `字号 ${p.size}` : '', p.bold ? '加粗' : '不加粗', p.font ? `字体 ${p.font}` : '',
      p.pitch !== undefined ? `块内行距 ${p.pitch}` : '', p.firstBaseline !== undefined ? `在页首时基线 ${p.firstBaseline}` : '',
      p.left !== undefined ? `左边界距纸左 ${p.left}` : '', p.right !== undefined ? `右边界距纸右 ${p.right}` : ''].filter(Boolean)
    out.push(`${part}：${bits.join('，')}`)
  }
  for (const [k, g] of Object.entries(s.gaps)) {
    const [a, b] = k.split('>')
    if (area.parts.includes(a!) || area.parts.includes(b!)) out.push(`${a} 末行到 ${b} 首行的基线距离：${g.mode}（${g.n} 处的众数）`)
  }
  return out.length ? out.join('\n') : '（范文里没量到这几个部位）'
}

// ---------------------------------------------------------------- 给子 agent 的任务

export function areaPrompt(o: { area: Area; spec: string; stats: string; vocab: { parts: readonly string[]; props: readonly string[]; units: readonly string[] }; keys?: string; template?: string; how?: string }): string {
  // 前缀缓存布局：所有部位共用的规则、学校规范全文、模板共性摘要与通用做法统一放在最前面，
  // 保证并发的 10+ 个拆格式子 agent 100% 共享前缀 KV 缓存；仅把当前子 agent 负责的部位名、键表和该部位范文数值放在末尾。
  return [
    '你在帮排版员把一所学校或期刊的论文格式要求拆成结构化格式项。',
    '材料有两份：一、学校/期刊规范原文（按段编号；表格一行一段，格子之间用“ | ”隔开）；二、范文排出来的量测数值（代码量的，单位磅，按部位整理）。范文数值会由代码直接写成 source=sample 的格式项，你不要转写或臆测。',
    '通用提取要求：',
    '- 一条格式项是一个部位的一个属性。part 只能用末尾指定的本任务负责部位；prop 只能用：' + o.vocab.props.join('、') + '；unit 只能用：' + o.vocab.units.join('、') + '。',
    '- say 用规范自己的说法（如“小三号”“黑体”“居中”“固定值 20 磅”“段前 0.5 行”），一条只说这一个属性。',
    '- 你只交 source=spec 的项：clause 写段号如“[5]”，quote 从规范原文里逐字抄一句连续的原话，一个字都不能改、不能省略。不要交 sample/default；范文实测和通用默认由代码直接补。',
    '- value 一律写成字符串，valueType 说明它是 number、string 还是 boolean。数照规范原话的数和单位写，不要自己换算（换算由代码做）：',
    '  字号写字号名（“小四”，unit 字号名）或磅数（unit 磅）；行距写倍数（“1.5”，unit 倍；单倍行距写 1）或固定值的磅数（unit 磅）；',
    '  页边距照规范写厘米或毫米；段前、段后写磅或行（“0.5”，unit 行）；缩进写字符数（unit 字符）；规范给的是范围（如“30～36 磅”）就照抄范围，代码取中间。',
    '- 段前、段后写的是这一块自己的段前、段后间距（Word 里的段落间距），pairFrom、pairTo 留空字符串；只有规范明说“A 和 B 之间”的距离时才写 pairFrom、pairTo（A 在前、B 在后）。',
    '- 页眉距边界、页脚距边界：part 写“页边距”，prop 写“页眉距”“页脚距”。',
    '- 下面几种属性的 value 要写成排版器认的词：',
    '  加粗、斜体：true 或 false（valueType boolean）。对齐：left、center、right、justify（顶格、居左算 left，两端对齐是 justify）。',
    '  起始规则（这一部分从哪一页起，写在这一部分自己身上，如每一章从哪一页起写在一级标题上）：page（另起一页）或 odd-page（从奇数页、右页起）。part 正文 指的是每一段正文文字，不是“正文部分”：“正文从奇数页开始”“每章另起一页”都写在一级标题上。',
    '  单双面（part 全文）：单面 或 双面。',
    '  脚注的编号格式（part 脚注，prop 编号格式）：写序号的样子，带圈数字写 ①，阿拉伯数字写 1（带括号的照写，如 [1]）；脚注每页重新编号还是连续编（prop 起始规则）：每页、每章 或 全文连续。',
    '  页眉的内容（part 页眉，prop 内容）：odd:甲,even:乙。甲、乙取 part（这一部分的标题，如章标题）、title（论文题目）、none（不写）或 text:固定文字（如 text:××大学硕士学位论文）；奇偶页一样就只写一个（如 part）。',
    '  页码的页码格式：front:甲,main:乙（front 是摘要、目录这些前置部分，main 是正文和后面的部分），甲、乙取 upper-roman（大写罗马数字）、lower-roman（小写罗马数字）、arabic（阿拉伯数字）。',
    '  声明页的内容（part 声明页，prop 内容，slot 取 original 原创性声明、copyright 著作权使用声明、ai 人工智能工具声明）是那一份声明整页的模板文字，排版器逐行照排：每行写成“种类|文字”，种类取 T 标题、P 正文、H 小标题、K 楷体栏目名、S 签名栏、D 日期栏，行与行之间换行（如“T|学位论文原创性声明”换行“P|本人郑重声明……”换行“S|作者签名：”换行“D|日期：　年　月　日”）。只是记下规范对声明的要求（要签名、要日期、标题叫什么）的，不要用这三个 slot，prop 写“其他”。',
    '- 位置、线型一般要的是数（距纸边多远、线多粗），但表题、表注、图题、图注的上下相对位置例外（如“居表上方”“置表格左下方”“居图下方”“置图左下方”“图名之下”），prop 写“位置”、unit 写“无”、value 照抄原话；其余只写了文字说明的（“页码在页脚居中”“页眉线用文武线”“三线表”“英文参考文献中的期刊名和书名用斜体”），prop 写“其他”，value 照抄原话。',
    '- 拿不准的：规范对这一项给了两种写法任选、前后两处说得不一样、或者说法含糊得定不下一个值，value 先写你认为最该用的那种，unsure 写一句拿不准在哪；有另一种取法时 altSay、altValue、altUnit 写另一种，altQuote 逐字抄另一种依据的原话（和 quote 是同一句就照抄 quote）。排版员会把这些汇总起来问用户一次。只报会改变排出来的样子的（字号、字体、加粗、对齐、行距、间距、编号和页码的写法这类）；字数、篇数、印刷装订这类排版管不着的不报；封面/封皮/书脊/学位论文袋自身的版心尺寸只归封面或装订，不算正文页边距的拿不准；仅举例章号不同的同构编号（如 1.1.1.1 与 2.1.2.1）也不算拿不准。拿得准的，这几栏都留空字符串。规范给了一个范围不算拿不准。',
    '- level 只给分级的（如目录的第几级），其余写 0。slot 是同一部位同一属性分几处时的小名，只用小写英文字母、数字、连字符（如 title、label、cn、en），没有就空字符串。',
    '- 规范没写的不要为了补齐而编造；代码会用范文实测和 generic-cn 默认档案补齐。',
    '- 这几个部位规范一项都没写的：items 交空数组，在 notSpecified 里写理由，并逐字抄一句规范原话作依据（比如规范列出它管哪些内容的那一句）。规范写了的就交 items，notSpecified 不用填。',
    '  代码会在规范里找这几个部位的名字和格式用语（字号、字体、行距、厘米、point、margin……）同句或相邻句出现的地方：找到了就不接受“规范没写”，会把那几句退回给你拆成格式项。只是文字说明、落不到一个数的，prop 写“其他”、unit 写“无”、value 照抄原话。',
    '- 只交本任务负责部位的格式项，宁少勿错；通过 structured_output 交。',
    '',
    '一、学校规范原文',
    o.spec,
    ...(o.template ? ['', '二、规范是 Word 模板：代码读到的节设置和样式（这些已经由代码成项，source=sample；规范文字写了的以文字为准）', o.template] : []),
    ...(o.how ? [o.how] : []),
    '',
    `三、本任务负责的部位范围（「${o.area.label}」）`,
    `- 你只管「${o.area.label}」这几个部位：${o.area.parts.join('、')}。`,
    `- id 只用小写字母、数字、点和连字符，并以这个范围开头，如 ${o.area.id}.xxx。`,
    ...(o.keys ? [
      '- 排版器认的位置（部位/属性、级别、小名、前后部位）只有下面这些，交的项尽量落在这些位置上：一个部位的文字本身（正文、摘要正文、目录条目、参考文献条目）不写 slot；标题本身写在各级标题上，不写在正文上；摘要、目录、声明这类另起一页的部分自己的标题写 slot=title；英文那一处的字体写成西文字体。不在这张表上的要求照样交（规范写了就交），代码会如实告诉用户这一项排版器用不上、要他复核。',
      `  ${o.keys}`,
    ] : []),
    '- 范文的量测数值（本部位）：',
    o.stats,
  ].join('\n')
}

export function areaSchema(area: Area, vocab: { parts: readonly string[]; props: readonly string[]; units: readonly string[] }): Record<string, unknown> {
  const s = (description: string, extra: Record<string, unknown> = {}) => ({ type: 'string', description, ...extra })
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      items: {
        type: 'array',
        description: `「${area.label}」的格式项`,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: s('小写字母、数字、点、连字符'),
            part: s('部位', { enum: [...area.parts] }),
            prop: s('属性', { enum: [...vocab.props] }),
            level: { type: 'integer', description: '级别，没有写 0' },
            slot: s('同一部位同一属性分几处时的小名（如脚注的 mark、num、rule），没有就空'),
            pairFrom: s('段前段后：前一个部位，否则空', { enum: ['', ...vocab.parts] }),
            pairTo: s('段前段后：后一个部位，否则空', { enum: ['', ...vocab.parts] }),
            say: s('规范的说法'),
            value: s('值（字符串）'),
            valueType: s('值的类型', { enum: ['number', 'string', 'boolean'] }),
            unit: s('单位', { enum: [...vocab.units] }),
            source: s('出处', { enum: ['spec', 'sample', 'default'] }),
            clause: s('spec：段号'),
            quote: s('spec：逐字抄的原话'),
            measured: s('sample：依据哪条量测（量规范文件本身时写哪一页哪一行、量到多少）'),
            refPage: { type: 'integer', description: 'sample 且量的是规范文件本身时：规范文件的页码（从 1 起）；别的写 0' },
            refLine: { type: 'integer', description: 'sample 且量的是规范 PDF 时：measure-page 给的行号（从 1 起）；别的写 0' },
            why: s('default：理由'),
            sampleValue: s('规范和范文不一样时，范文量得的值；一样就空'),
            unsure: s('规范这一项拿不准时写一句拿不准在哪；拿得准就空'),
            altSay: s('拿不准时另一种取法的说法；没有就空'),
            altValue: s('另一种取法的值（字符串）；没有就空'),
            altUnit: s('另一种取法的单位；没有就空', { enum: ['', ...vocab.units] }),
            altQuote: s('另一种取法依据的原话，逐字抄；没有就空'),
          },
          required: ['id', 'part', 'prop', 'level', 'slot', 'pairFrom', 'pairTo', 'say', 'value', 'valueType', 'unit', 'source', 'clause', 'quote', 'measured', 'refPage', 'refLine', 'why', 'sampleValue', 'unsure', 'altSay', 'altValue', 'altUnit', 'altQuote'],
        },
      },
      notSpecified: {
        type: 'object',
        additionalProperties: false,
        description: '规范明确没有写这个部位时填写；必须给出依据。',
        properties: {
          reason: { type: 'string' },
          quote: { type: 'string' },
        },
        required: ['reason', 'quote'],
      },
    },
    required: ['items'],
  }
}

// ---------------------------------------------------------------- 收回来：转成格式项、校验

export interface Flat {
  id: string
  part: string
  prop: string
  level: number
  slot?: string
  pairFrom: string
  pairTo: string
  say: string
  value: string
  valueType: 'number' | 'string' | 'boolean'
  unit: string
  source: 'spec' | 'sample' | 'default'
  clause: string
  quote: string
  measured: string
  why: string
  sampleValue: string
  /** source 是 sample、量的是规范文件本身（排好的模板示例）时：规范文件第几页（从 1 起）；别的写 0。refFile 由代码填规范的原名。 */
  refPage?: number
  /** measure-page 给的行号（从 1 起）；0 或不写表示没写行号。 */
  refLine?: number
  refFile?: string
  /** 拿不准在哪（空 = 拿得准）；另一种取法。 */
  unsure?: string
  altSay?: string
  altValue?: string
  altUnit?: string
  altQuote?: string
}

/** 规范里拿不准的一项：子 agent 说了拿不准在哪、另一种取法和依据，排版员问用户一次。 */
export interface Unsure {
  id: string
  part: string
  prop?: string
  value?: FormatItem['value']
  unit?: string
  say: string
  why: string
  clause: string
  quote: string
  alt?: { say: string; value: string; unit: string; quote: string }
}

export interface Conflict {
  id: string
  part: string
  say: string
  spec: FormatItem['value']
  sample: FormatItem['value']
  clause: string
  quote: string
}

function parseValue(v: string, t: Flat['valueType']): FormatItem['value'] {
  if (t === 'number') {
    // “30～36”这样的范围留着原文，整理写法时取中间并写明（wordspec.ts）；“两”“半”“单倍”也认
    const a = parseAmount(v)
    return a && !a.range ? a.value : v
  }
  if (t === 'boolean') return /^(true|是|加粗|yes|1)$/i.test(String(v).trim())
  return String(v)
}

function canonicalFontKey(v: unknown): string {
  const raw = String(v ?? '').trim().toLowerCase().replace(/[\s　\-‐‑–—－_]+/g, '')
  if (/^(?:楷体|楷体gb2312|楷体gbk|楷体sc|kaiti|kaitigb2312|kaitigbk|kaitisc|stkaiti|simkai|华文楷体)$/.test(raw)) return '楷体'
  if (/^(?:仿宋|仿宋体|仿宋gb2312|仿宋gbk|仿宋sc|fangsong|fangsonggb2312|fangsonggbk|fangsongsc|stfangsong|华文仿宋)$/.test(raw)) return '仿宋'
  if (/^(?:宋体|新宋体|宋体gb2312|宋体gbk|宋体sc|simsun|nsimsun|songti|songtisc|stsong|华文宋体)$/.test(raw)) return '宋体'
  if (/^(?:黑体|黑体gb2312|黑体gbk|黑体sc|simhei|heiti|heitisc|stheiti|华文黑体)$/.test(raw)) return '黑体'
  if (/^(?:timesnewroman|timesnewromanpsmt|times)$/.test(raw)) return 'timesnewroman'
  if (/^(?:arial|arialmt|arialboldmt|arialbold)$/.test(raw)) return 'arial'
  return raw
}

export function sameFontAlias(a: unknown, b: unknown, e?: Pick<Engine, 'matchesFont'>): boolean {
  const sa = String(a ?? '').trim()
  const sb = String(b ?? '').trim()
  if (!sa || !sb) return false
  if (canonicalFontKey(sa) === canonicalFontKey(sb)) return true
  if (e) {
    try {
      if (e.matchesFont(sa, sb) || e.matchesFont(sb, sa)) return true
    } catch {
      /* ignore */
    }
  }
  return false
}

/** 子 agent 交的一条 → 引擎的格式项（不带量法）；规范和范文不一样的另记一条分歧（字体同名别名不记分歧）。 */
export function toItem(f: Flat): { item: FormatItem; conflict?: Conflict } {
  let value = parseValue(f.value, f.valueType)
  // 引擎需要可执行的脚注编号模板；规范代理常把“带圆圈的阿拉伯数字”
  // 原样交回，保留 say/source 的规范说法，但把 value 归一成 ①。
  if (f.part === '脚注' && f.prop === '编号格式' && typeof value === 'string' && /圆|圈/.test(value)) value = '①'
  const source: FormatItem['source'] =
    f.source === 'spec'
      ? { kind: 'spec', ref: { clause: f.clause || '规范', quote: f.quote } }
      : f.source === 'sample'
        ? { kind: 'sample', measured: f.measured || '范文实测', ...(f.refFile ? { ref: { file: f.refFile, ...(Number(f.refPage) >= 1 ? { page: Number(f.refPage) } : {}), ...(Number(f.refLine) >= 1 && Number.isInteger(Number(f.refLine)) ? { line: Number(f.refLine) } : {}) } } : {}) }
        : { kind: 'default', why: f.why || '惯例' }
  const item = {
    id: f.id,
    part: f.part,
    prop: f.prop,
    // 各级标题的级别已经在部位名里（一级标题……），再写 level 排版器就找不到这一项
    ...(f.level > 0 && !/级标题$/.test(f.part) ? { level: f.level } : {}),
    ...(f.slot ? { slot: f.slot } : {}),
    ...(f.pairFrom && f.pairTo ? { pair: { from: f.pairFrom, to: f.pairTo } } : {}),
    say: f.say,
    value,
    unit: f.unit,
    source,
  } as FormatItem
  const sv = f.source === 'spec' && f.sampleValue.trim() ? parseValue(f.sampleValue, f.valueType) : undefined
  const isFontAlias = (f.prop === '字体' || f.prop === '西文字体') && sv !== undefined && sameFontAlias(value, sv)
  return { item, ...(sv !== undefined && !isFontAlias && String(sv) !== String(value) ? { conflict: { id: f.id, part: f.part, say: f.say, spec: value, sample: sv, clause: f.clause, quote: f.quote } } : {}) }
}

/** 能直接量的属性给出量法（字号、加粗、对齐、行距、段前段后、位置）。量法和本条对不上时 validateProfile 会报，由调用方丢掉。 */
export function deriveCheck(e: Engine, it: FormatItem): FormatItem['check'] | undefined {
  if (it.check?.metric === 'none') return it.check
  const of = it.part
  // 分元素的（摘要的标题、关键词的标签）：量法只认部位，量的是这个部位所有的行，对不上这一项
  if (it.slot) return undefined
  if (it.pair) {
    // 正文和脚注之间：排版器把它当“至少多远”（render/footnote-spec.ts），页没排满时实际更远；gap 量法按等于量，不给
    if (it.pair.to === '脚注') return undefined
    if ((it.prop === '段前' || it.prop === '段后') && it.unit === '磅' && typeof it.value === 'number') return { metric: 'gap', from: it.pair.from, to: it.pair.to, target: it.value, tol: 0.6 }
    return undefined
  }
  if (it.level !== undefined) return undefined
  if (it.prop === '字号') {
    const pt = e.itemSizePt(it)
    return pt !== undefined ? { metric: 'font-size', of, target: pt, tol: 0.3 } : undefined
  }
  if (it.prop === '加粗' && typeof it.value === 'boolean') return { metric: 'bold', of, target: it.value }
  // 引擎的对齐量法拿每行和版心比（check/index.ts 的 align）：表格里的字是在格子里居中、靠左，跟版心比不出来，不给量法
  if (it.prop === '对齐' && it.part === '表内文字') return undefined
  if (it.prop === '对齐' && typeof it.value === 'string' && (e.ALIGNS as readonly string[]).includes(it.value)) return { metric: 'align', of, target: it.value as never }
  if (it.prop === '行距' && it.unit === '磅' && typeof it.value === 'number') return { metric: 'pitch', of, target: it.value, tol: 0.3 }
  if (it.prop === '位置' && it.unit === '磅' && typeof it.value === 'number') return { metric: 'position', of, target: it.value, tol: 0.6 }
  if (it.prop === '位置' && typeof it.value === 'string' && (of === '表题' || of === '表注' || of === '图题' || of === '图注')) {
    const parsed = e.parseRelativePlacement(of, it.value, it.say)
    if (parsed) return { metric: 'order', of, relation: parsed.relation, anchor: parsed.anchor }
  }
  return undefined
}

/** 排版器至少要能排的部位（论文里常见的都算上）。 */
const LAYOUT_PARTS = ['正文', '一级标题', '二级标题', '三级标题', '表格', '表题', '表内文字', '图题', '参考文献', '脚注']

export const areaOfPart = (part: string): GroupId => AREAS.find((a) => a.parts.includes(part))?.id ?? 'page'

/**
 * 合并各部位交来的格式项成一份档案并校验：validateProfile 的问题、规范原句找不到的，按部位分给对应的子 agent。
 * id 重复的（不同部位撞了名）由代码加部位前缀，不算错。量法由代码补；补的量法不合格就不要量法。
 */
export function mergeAndCheck(e: Engine, byArea: ReadonlyMap<GroupId, readonly Flat[]>, specText: string) {
  return mergeAndCheckWithDefaults(e, byArea, specText)
}

export interface MergeDefaults {
  sample?: readonly FormatItem[]
  defaults?: readonly FormatItem[]
  /** 代码从 Word 模板、Word 范文读出的项（template.ts 的 readWordTemplate），source sample、带 refFile。 */
  template?: readonly Flat[]
}

/**
 * 规范的值和范文量到的值是不是真的不一样（不一样才交给用户定）：
 * 字号名换成磅再比（“小四”和 12 磅是一回事）；中文字体和西文字体不比（范文量到的是一行里占多数的字体，标题里的数字是西文字体）；
 * 单位不同（“1.5 倍”和 23.4 磅）比不了，不算不一样；长度换成磅比，差不到 1 磅不算不一样（规范的 Word 设置换算成基线距离，本来就有零点几磅的出入）。
 */
export function specSampleDiffer(e: Engine, spec: FormatItem, sample: FormatItem): boolean {
  if (String(spec.value) === String(sample.value)) return false
  if (spec.prop === '字号') {
    const a = e.itemSizePt(spec)
    const b = e.itemSizePt(sample)
    if (a !== undefined && b !== undefined) return Math.abs(a - b) > 0.3
  }
  const la = e.itemPt(spec)
  const lb = e.itemPt(sample)
  if (la !== undefined && lb !== undefined) return Math.abs(la - lb) >= 1
  if (spec.prop === '字体' || spec.prop === '西文字体') {
    if (sameFontAlias(spec.value, sample.value, e)) return false
    if (spec.prop === '字体') {
      const cjk = (v: unknown) => /宋|黑|楷|仿宋|song|hei|kai|fang|ming/i.test(String(v))
      if (cjk(spec.value) !== cjk(sample.value)) return false
    }
  }
  return spec.unit === sample.unit
}

const HEADER_PIECE = /^(part|title|none|text:.+)$/
/**
 * 排版器认固定写法的几种属性（提示词里给了写法）：写得不对，说清楚该怎么写，交回子 agent 返工。
 * 只看写法，不替子 agent 读规范；返工两次还不对的这一条拿掉，用通用做法。
 */
export function wordingProblem(it: FormatItem, e?: Pick<Engine, 'itemSizePt'>): string | undefined {
  const v = typeof it.value === 'string' ? it.value.trim() : it.value
  const lvMismatch = it.source?.kind === 'spec' ? levelSizeMismatchInQuote(e, it, it.source.ref?.quote) : undefined
  if (lvMismatch) return lvMismatch
  // 数值不合常理的（多半是规范的笔误被照字面读了，如“行距：11.5”）：整本会排不出来，退回去让子 agent 标拿不准
  const n = typeof it.value === 'number' ? it.value : Number.NaN
  if (it.prop === '行距' && ((it.unit === '磅' && n > 60) || (it.unit === '倍' && n > 4)))
    return `行距“${it.say ?? String(it.value)}”换算下来是 ${n} ${it.unit}，一页只排得下几行，不合常理：规范这里多半是笔误（比如“11.5”其实是 1.5 倍）。value 写最可能的那种，unsure 写一句拿不准在哪，altSay、altValue、altUnit 写另一种取法`
  if ((it.prop === '段前' || it.prop === '段后') && it.unit === '磅' && n > 120)
    return `${it.prop}“${it.say ?? String(it.value)}”换算下来是 ${n} 磅，不合常理（多半是跟着一个不对的行距换算的）；按规范原话重写，拿不准就写 unsure`
  if (it.prop === '字号' && it.unit === '磅' && n > 72) return `字号 ${n} 磅不合常理，按规范原话重写`
  if (it.prop === '起始规则' && !['页眉', '页码', '脚注', '全文'].includes(it.part) && v !== 'page' && v !== 'odd-page')
    return `起始规则的值要写 page（另起一页）或 odd-page（从奇数页起），现在是“${String(it.value)}”；说的不是从哪一页起的，prop 写“其他”`
  // 排版器里“正文”是每一段正文：写在它身上的另起一页会让每一段都另起一页
  if (it.prop === '起始规则' && it.part === '正文') return 'part 正文 是每一段正文文字，起始规则写在这里每一段都会另起一页；“正文部分从哪一页起”“每章另起一页”写在一级标题上'
  // 分隔符写成距离（编号和文字之间空多少）时，排版器只认字符、字和长度单位；“个”认不出来，排版时按 0 排（P13：脚注编号和正文贴在一起）
  if (it.prop === '分隔符' && typeof it.value === 'number' && !['字符', '字', '磅', '厘米', '毫米', '英寸'].includes(it.unit))
    return `分隔符“${it.say ?? String(it.value)}”是编号和文字之间的距离，unit 要写字符、字或磅、厘米、毫米，现在是“${it.unit}”：空 1 个半角字符写 0.5、unit 字符，空 1 个全角字符（一个字）写 1、unit 字符`
  if (it.prop === '单双面' && v !== '单面' && v !== '双面') return `单双面的值要写“单面”或“双面”，现在是“${String(it.value)}”`
  // 排版器照这个样子替换序号，之后要在 PDF 里认回脚注标记：只认 ①、1，外面可以带一对括号（“注1”这样带字的认不回来，整本排不出）
  if (it.part === '脚注' && it.prop === '编号格式' && !it.slot && !(typeof v === 'string' && /^[[［(（]?[①1][\]］)）]?$/.test(v)))
    return `脚注的编号格式要写序号的样子：带圈数字写 ①，阿拉伯数字写 1（带括号的照写，如 [1]），现在是“${String(it.value)}”；每页重新编号还是连续编写在起始规则（每页、每章、全文连续）`
  if (it.part === '页码' && it.prop === '页码格式') {
    const ok = typeof v === 'string' && v.split(',').every((kv) => /^(front|main):(upper-roman|lower-roman|arabic)$/.test(kv.trim()))
    if (!ok) return `页码格式要写成 front:甲,main:乙（甲乙取 upper-roman、lower-roman、arabic），现在是“${String(it.value)}”`
  }
  if (it.part === '页眉' && it.prop === '内容' && (!it.slot || ['left', 'center', 'right'].includes(it.slot))) {
    const one = (x: string) => HEADER_PIECE.test(x.trim())
    const ok = typeof v === 'string' && (v.startsWith('odd:') ? (() => {
      const k = v.indexOf(',even:')
      return k > 4 && one(v.slice(4, k)) && one(v.slice(k + 6))
    })() : one(v))
    if (!ok) return `页眉的内容要写成 odd:甲,even:乙（甲乙取 part、title、none 或 text:固定文字），奇偶页一样只写一个，现在是“${String(it.value)}”`
  }
  if (it.part === '页眉' && it.prop === '内容' && (it.slot === 'odd' || it.slot === 'even')) return '奇数页、偶数页的页眉写进同一条：value 写 odd:甲,even:乙，slot 留空'
  // 声明页的内容在这三个 slot 上是整页模板（引擎 render/parts/declaration.ts 的 parseDeclTemplate 逐行认“种类|文字”）：写法不对整本排不出来
  if (it.part === '声明页' && it.prop === '内容' && it.slot && (DECL_TEMPLATE_SLOTS as readonly string[]).includes(it.slot)) {
    const lines = typeof v === 'string' ? v.split('\n') : []
    const bad = lines.filter((l) => !DECL_TEMPLATE_LINE.test(l))
    if (!lines.length || bad.length) {
      return `声明页的内容（slot ${it.slot}）是这一份声明整页的模板，排版器逐行照排：每行写成“种类|文字”，种类取 T 标题、P 正文、H 小标题、K 楷体栏目名、S 签名栏、D 日期栏（如“T|原创性声明”“P|本人郑重声明……”“S|作者签名：”“D|日期：　年　月　日”）；这几行不合写法：${(bad.length ? bad : [String(it.value)]).slice(0, 3).map((l) => `“${l.slice(0, 30)}”`).join('、')}。只是记下规范对声明的要求（要签名、要日期、标题叫什么）的，prop 写“其他”，slot 不要用 ${DECL_TEMPLATE_SLOTS.join('、')}`
    }
  }
  return undefined
}

/** 声明页/内容 当整页模板用的 slot（引擎 render/parts/declaration.ts 的 DECL_KEYS）和每行的写法。 */
export const DECL_TEMPLATE_SLOTS = ['original', 'copyright', 'ai'] as const
const DECL_TEMPLATE_LINE = /^[TPHKSD]\|/

/** 页眉、页码排出来要有的几项（引擎 render/page/style.ts 的 resolveFurniture：缺了整本排不出来）。 */
const FURNITURE_NEEDS: readonly { part: '页眉' | '页码'; props: readonly FormatItem['prop'][] }[] = [
  { part: '页眉', props: ['字号', '位置'] },
  { part: '页码', props: ['字号', '位置'] },
]

/**
 * 合并优先级：规范（子 agent）→ 范文实测（代码）→ 通用默认档案。
 * 规范项先整理写法（wordspec.ts 的 tidySpecItem），合并之后 Word 的说法换成基线距离（wordToBaselines）；
 * 范文项和默认项用副本，不改引擎里内置档案的对象。
 */
export function mergeAndCheckWithDefaults(e: Engine, byArea: ReadonlyMap<GroupId, readonly Flat[]>, specText: string, extras: MergeDefaults = {}) {
  const candidates: { item: FormatItem; area: GroupId; conflict?: Conflict }[] = []
  const conflicts: Conflict[] = []
  const word = new Map<FormatItem, WordSetting>()
  const sampleItems = structuredClone([...(extras.sample ?? [])])
  const defaultItems = structuredClone([...(extras.defaults ?? [])])
  // 子 agent 的 id 和代码补的范文项、默认项撞名的，也加部位前缀（P14：以前报“id 重复”整份退回）
  const seenIds = new Set<string>([...sampleItems, ...defaultItems].map((it) => it.id))
  const unsureOf = new Map<FormatItem, Flat>()
  const fromAgent = new Set<FormatItem>()
  /** 代码归一了的写法和依据（P14 第 2、8 项）。 */
  const normalized: Normalized[] = []
  /** 子 agent 交了、代码拿掉的项（没拆出来）：写法归一不了、和别的项重了、数不合常理……不退回子 agent，交付时列进“需要你复核”。 */
  const droppedItems: DroppedItem[] = []
  /** 合并后的 id → 子 agent 交的原 id 和部位组（id 撞名改过的也认得回来）。 */
  const origin = new Map<string, { area: GroupId; id: string }>()
  const dropRecord = (it: FormatItem, why: string): DroppedItem => ({ id: it.id, part: it.part, prop: it.prop, say: String(it.say ?? it.value), why, ...(it.source.kind === 'spec' ? { clause: it.source.ref.clause, quote: it.source.ref.quote } : {}) })
  // “其他”是兜底的属性，同一部位可以有多条（validateProfile 也不查重），每条各占一个位置
  const keyOf = (it: FormatItem) => (it.prop === '其他' && !it.pair ? `${it.part}|其他|${it.id}` : `${it.part}|${it.pair ? `pair:${it.pair.from}>${it.pair.to}` : `${it.prop}|${it.level ?? 0}`}|${it.slot ?? ''}`)
  /** 小名、级别归一（第 8 项）：先记下要挪到哪，等所有子 agent 项都到齐了，挪过去的位置没有别的子 agent 项才挪。 */
  const moves: { item: FormatItem; to: NonNullable<ReturnType<typeof canonicalPlace>> }[] = []
  // 规范是 Word 模板（或范文是 Word）时代码读的节设置、样式（template.ts）：和子 agent 交的项走同一套归一、换算，排在子 agent 的后面（规范文字优先）
  const lists: [GroupId, readonly Flat[]][] = [...byArea, ...(extras.template ?? []).map((f): [GroupId, Flat[]] => [areaOfPart(f.part), [f]])]
  for (const [area, list] of lists) {
    for (const f of list) {
      const { item: raw, conflict } = toItem(f)
      if (f.source === 'spec' && f.unsure?.trim()) unsureOf.set(raw, f)
      fromAgent.add(raw)
      const { item, word: w } = tidySpecItem(e, raw)
      if (w) word.set(item, w)
      if (seenIds.has(item.id)) item.id = `${area}.${item.id}`.replace(/[^a-z0-9.-]/g, '-')
      for (let n = 2; seenIds.has(item.id); n += 1) item.id = `${item.id.replace(/-\d+$/, '')}-${n}`
      seenIds.add(item.id)
      origin.set(item.id, { area, id: f.id })
      for (const what of normalizeWording(e, item)) normalized.push({ id: item.id, what })
      const to = canonicalPlace(item)
      if (to) moves.push({ item, to })
      candidates.push({ item, area, ...(conflict ? { conflict: { ...conflict, id: item.id } } : {}) })
    }
  }
  const agentKeys = new Set(candidates.filter((c) => !moves.some((m) => m.item === c.item)).map((c) => keyOf(c.item)))
  for (const m of moves) {
    const target = keyOf({ ...m.item, part: m.to.part as FormatItem['part'], prop: m.to.prop as FormatItem['prop'], ...(m.to.level !== undefined ? { level: m.to.level } : { level: undefined }), slot: m.to.slot } as FormatItem)
    if (agentKeys.has(target)) {
      agentKeys.add(keyOf(m.item))
      continue
    }
    const from = `${m.item.part}/${m.item.prop}${m.item.level !== undefined ? ` 级别 ${m.item.level}` : ''}${m.item.slot ? ` 小名 ${m.item.slot}` : ''}`
    m.item.part = m.to.part as FormatItem['part']
    m.item.prop = m.to.prop as FormatItem['prop']
    if (m.to.level !== undefined) m.item.level = m.to.level as FormatItem['level']
    else delete m.item.level
    if (m.to.slot) m.item.slot = m.to.slot
    else delete m.item.slot
    agentKeys.add(target)
    normalized.push({ id: m.item.id, what: `${from}：${m.to.why}` })
  }
  for (const item of sampleItems) candidates.push({ item, area: areaOfPart(item.part) })
  for (const item of defaultItems) candidates.push({ item, area: areaOfPart(item.part) })
  const extraSpace: { item: FormatItem; word: WordSetting }[] = []
  const collided: { spec: FormatItem; sample: FormatItem }[] = []

  // 段前和段后在同一对部位上只能留一条（validateProfile 也是按 pair 去重），
  // 所以 pair 项的 key 不再把 prop 算进去；否则 sample 的“段后”会和 default
  // 的“段前”同时留下，反而把一份本来可用的档案弄坏。
  const chosen = new Map<string, { item: FormatItem; source: 'spec' | 'sample' | 'default' }>()
  /** 和留下的那条同一位置、同一值的规范项（重复的）：它的 id → 留下的那条的 id。 */
  const duplicates = new Map<string, string>()
  const sourceKind = (it: FormatItem): 'spec' | 'sample' | 'default' => it.source.kind === 'spec' ? 'spec' : it.source.kind === 'sample' ? 'sample' : 'default'
  for (const c of candidates) {
    const k = keyOf(c.item)
    const kind = sourceKind(c.item)
    const old = chosen.get(k)
    if (!old) {
      chosen.set(k, { item: c.item, source: kind })
      if (c.conflict) conflicts.push(c.conflict)
      continue
    }
    // 同一规范项重复交回仍交给 validateProfile 报错；只有自动补的 sample/default 走优先级合并。
    // 两样例外：同一对部位上的段前和段后（如“正文段前 0、段后 0”）是 Word 的两个设置，换算时相加，留一条；值一模一样的重复留一条。
    if (kind === 'spec' && old.source === 'spec') {
      const w = word.get(c.item)
      if (w?.kind === 'space' && word.get(old.item)?.kind === 'space') {
        extraSpace.push({ item: c.item, word: w })
        continue
      }
      // 值一样的重复（两份都交了同一句规范，如页边距那份和页眉那份都交了“页眉距边界 2 厘米”）：留第一条，记下这一条并进了哪一条（P15：交没交按它算）
      if (String(c.item.value) === String(old.item.value) && c.item.unit === old.item.unit) { duplicates.set(c.item.id, old.item.id); continue }
      // 同一属性写了两条、值不一样：留第一条，这一条记进“没拆出来”（P14：以前整份退回）
      droppedItems.push(dropRecord(c.item, `和 ${old.item.id} 是同一部位同一属性（${keyOf(c.item).replace(/\|/g, '/')}），值不一样（${String(old.item.value)} / ${String(c.item.value)}），留了第一条`))
      continue
    }
    if (old.source === 'spec') {
      // 规范和范文的值换算到同一种说法以后再比（见下面 wordToBaselines 之后）
      if (kind === 'sample') collided.push({ spec: old.item, sample: c.item })
      continue
    }
    if (kind === 'sample' && old.source === 'default') {
      chosen.set(k, { item: c.item, source: kind })
      continue
    }
    // sample > default，sample > sample 保留先量到的那一条。
  }
  // 1) 若拆格式子 agent 只把“居表上方正中 / 置表格左下方 / 居图下方的正中 / 置图左下方”拆进了同部位的对齐、字号等项（未单独交 位置），
  //    从已通过原句核对的同部位规范项自动补齐 source=spec 的相对位置项，确保只帮我查（discountDrafted / honest）不把规范要求当成 default 折掉。
  // 2) 同时提供了规范文本和范文、规范完全未提图注上下位置而范文量出了罕见的“图名之上”时：默认仍保持“图名之下”并生成冲突供用户选择。
  const figNotePosKey = '图注|位置|0|'
  let guardedFigNoteFallback: FormatItem | undefined
  if (specText.trim().length > 0) {
    const validSpecItems = candidates
      .map((c) => c.item)
      .filter((it) => it.source.kind === 'spec' && quoteFound(it.source.ref.quote, specText))
    const inferCap = chosen.get('图题|位置|0|')?.item
    const capParsed = inferCap ? e.parseRelativePlacement('图题', inferCap.value, inferCap.say) : undefined
    const figCapAbove = capParsed?.relation === 'above' && capParsed.anchor === '图'

    for (const part of ['表题', '表注', '图题', '图注'] as const) {
      const posKey = `${part}|位置|0|`
      if (chosen.get(posKey)?.source === 'spec') continue
      let matchedRef: { clause: string; quote: string } | undefined
      let matchedParsed: ReturnType<Engine['parseRelativePlacement']>
      for (const it of validSpecItems) {
        if (it.part !== part || it.source.kind !== 'spec') continue
        const p = e.parseRelativePlacement(part, it.say, it.source.ref.quote, { figureCaptionAbove: figCapAbove })
        if (p) {
          matchedRef = it.source.ref
          matchedParsed = p
          break
        }
      }
      if (!matchedRef || !matchedParsed) continue
      const stdValue =
        part === '表题'
          ? matchedParsed.relation === 'below' ? '表下方' : '表上方'
          : part === '表注'
            ? matchedParsed.relation === 'above' ? '表上方' : '表下方'
            : part === '图题'
              ? matchedParsed.relation === 'above' ? '图上方' : '图下方'
              : matchedParsed.ambiguousBelowFigure
                ? '图名之下'
                : matchedParsed.relation === 'above'
                  ? '图名之上'
                  : '图名之下'
      const baseDefault = defaultItems.find((it) => keyOf(it) === posKey)
      const fallbackId =
        baseDefault?.id ??
        (part === '表题' ? 'table-caption.position' : part === '表注' ? 'table-note.position' : part === '图题' ? 'figure-caption.position' : 'figure-note.position')
      const say =
        part === '图注' && matchedParsed.ambiguousBelowFigure
          ? '图的资料来源置于图名下方（规范未明写与图名先后）'
          : baseDefault?.say ?? `${part}置于${stdValue}`
      const inferredSpecPos: FormatItem = {
        ...(baseDefault ? structuredClone(baseDefault) : { id: fallbackId, part, prop: '位置', unit: '无', value: stdValue, say, source: { kind: 'spec', ref: matchedRef } }),
        say,
        value: stdValue,
        unit: '无',
        source: { kind: 'spec', ref: { clause: matchedRef.clause, quote: matchedRef.quote } },
      }
      delete inferredSpecPos.check
      fromAgent.add(inferredSpecPos)
      const prevSample = sampleItems.find((it) => keyOf(it) === posKey)
      chosen.set(posKey, { item: inferredSpecPos, source: 'spec' })
      if (prevSample) collided.push({ spec: inferredSpecPos, sample: prevSample })
      if (part === '图注' && prevSample?.value === '图名之上') guardedFigNoteFallback = inferredSpecPos
    }

    const curFigNote = chosen.get(figNotePosKey)
    const sampleFigNote = sampleItems.find((it) => keyOf(it) === figNotePosKey && it.value === '图名之上')
    const defaultFigNote = defaultItems.find((it) => keyOf(it) === figNotePosKey && it.value === '图名之下')
    if (sampleFigNote && defaultFigNote && !guardedFigNoteFallback) {
      const specNoteItem = validSpecItems.find((it) => it.part === '图注')
      const specNoteRef = specNoteItem?.source.kind === 'spec' ? specNoteItem.source.ref : undefined
      guardedFigNoteFallback = {
        ...structuredClone(defaultFigNote),
        ...(specNoteRef
          ? {
              say: '图的资料来源置于图名下方（规范未明写与图名先后）',
              source: { kind: 'spec', ref: { clause: specNoteRef.clause, quote: specNoteRef.quote } },
            }
          : {}),
      }
      if (curFigNote?.source === 'sample' && curFigNote.item === sampleFigNote) {
        chosen.set(figNotePosKey, { item: guardedFigNoteFallback, source: specNoteRef ? 'spec' : 'default' })
        conflicts.push({
          id: guardedFigNoteFallback.id,
          part: '图注',
          say: '图的资料来源置于图名下方（规范未明写与图名先后）',
          spec: '图名之下',
          sample: '图名之上',
          clause: specNoteRef?.clause ?? '通行出版规范',
          quote: specNoteRef?.quote ?? '规范未写明资料来源与图名的上下先后',
        })
      }
    }
  }
  // “行距：11.5”这类规范原句没有单位，模型很容易把它误读成 11.5 磅。
  // 范文量到的 1.5 倍行距是可执行的排版值；保留冲突供用户查看，但先用
  // sample 作为可排版值，避免一份明显过小的行距把校准页挤成无法对齐的文字层。
  for (const [k, picked] of chosen) {
    if (picked.source !== 'spec' || picked.item.part !== '正文' || picked.item.prop !== '行距' || typeof picked.item.value !== 'number' || picked.item.unit !== '磅') continue
    const sampled = sampleItems.find((it) => keyOf(it) === k)
    if (sampled && typeof sampled.value === 'number' && sampled.value >= picked.item.value * 1.5) chosen.set(k, { item: sampled, source: 'sample' })
  }
  // 字号写“与正文相同”“同章标题”的：在基线距离换算前先照那个部位合并后的字号解析（P14 第 2 项 / P17a：换算前解析才能让行距和段距按真实字号算）
  const chosenItems = [...chosen.values()].map((x) => x.item)
  for (const it of chosenItems) {
    const ref = (it as FormatItem & { sizeOf?: string }).sizeOf
    if (!ref) continue
    delete (it as FormatItem & { sizeOf?: string }).sizeOf
    const src = chosenItems.find((x) => x.part === ref && x.prop === '字号' && !x.slot && x.level === undefined && !x.pair && e.itemSizePt(x) !== undefined)
    if (src) {
      normalized.push({ id: it.id, what: `${it.part}/字号：照${ref}的字号 ${String(src.value)}${src.unit === '磅' ? ' 磅' : ''}（${src.source.kind === 'spec' ? '规范' : src.source.kind === 'sample' ? '范文' : '通行做法'}）` })
      it.value = src.value
      it.unit = src.unit
    }
  }
  // 保存换算前的原始字段快照：后面拿掉不合格项、补回默认项再次调用 convert 时先还原，避免二次换算把磅值再当原始设置算一遍（P17a）
  type RawSnap = { prop: FormatItem['prop']; pair?: FormatItem['pair']; value: FormatItem['value']; unit: FormatItem['unit']; say: string; source: FormatItem['source']; note?: string; check?: FormatItem['check'] }
  const rawSnap = new Map<FormatItem, RawSnap>()
  const remember = (it: FormatItem) => {
    if (!rawSnap.has(it)) {
      rawSnap.set(it, {
        prop: it.prop,
        ...(it.pair ? { pair: { ...it.pair } } : {}),
        value: structuredClone(it.value),
        unit: it.unit,
        say: it.say,
        source: structuredClone(it.source),
        ...(it.note !== undefined ? { note: it.note } : {}),
        ...(it.check !== undefined ? { check: structuredClone(it.check) } : {}),
      })
    }
  }
  const restore = (it: FormatItem) => {
    const s = rawSnap.get(it)
    if (!s) { remember(it); return }
    it.prop = s.prop
    if (s.pair) it.pair = { ...s.pair }
    else delete it.pair
    it.value = structuredClone(s.value)
    it.unit = s.unit
    it.say = s.say
    it.source = structuredClone(s.source)
    if (s.note !== undefined) it.note = s.note
    else delete it.note
    if (s.check !== undefined) it.check = structuredClone(s.check)
    else delete it.check
  }
  for (const it of chosenItems) remember(it)
  for (const x of extraSpace) remember(x.item)
  // 上面的重复规范项用于触发校验；自动补的项目不能因同 key 再次出现。
  const convert = (items: FormatItem[]) => {
    for (const it of items) restore(it)
    for (const x of extraSpace) restore(x.item)
    return wordToBaselines(e, items, word, { defaults: extras.defaults ?? [], extraSpace })
  }
  const mergedItems = convert(chosenItems)
  for (const { spec, sample } of collided) {
    const s = spec.source
    if (!mergedItems.includes(spec) || s.kind !== 'spec') continue
    // Word 模板读出来的 sample（word.has(sample)）停留在原始 Word 单位（如 3 厘米），绝不能拿换算成 PDF 基线后的 spec（如 99.36 磅）去硬比！
    // 两者同为 Word 设置时用换算前的原始快照（rawSnap）在规范 Word 单位下比较；PDF 范文实测（!word.has(sample)）才与换算后的 PDF 基线比较。
    if (word.has(sample)) {
      const snap = rawSnap.get(spec)
      const specCmp = snap ? ({ ...spec, prop: snap.prop, value: snap.value, unit: snap.unit } as FormatItem) : spec
      if (!specSampleDiffer(e, specCmp, sample)) continue
      const fmtVal = (v: FormatItem['value'], u: string): FormatItem['value'] => (u && u !== '无' && u !== '字号名' && u !== '其他' && typeof v === 'number' ? `${v} ${u}` : v)
      conflicts.push({
        id: spec.id,
        part: spec.part,
        say: spec.say,
        spec: fmtVal(specCmp.value, specCmp.unit),
        sample: fmtVal(sample.value, sample.unit),
        clause: s.ref.clause,
        quote: s.ref.quote,
      })
    } else {
      if (!specSampleDiffer(e, spec, sample)) continue
      // PDF 范文实测（!word.has(sample)）与 Word 换算基线（word.has(spec)）比对时，剔除三类已知的 PDF 粗量测伪影：
      // 1) Word→基线换算本身的 1~2.5pt 字体度量微差（上边距、段前、段后）；
      // 2) 跨图/跨表/跨页底留白量出的超大假段距（sample > 48pt 且 spec <= 32pt，如 正文>图题 165.9pt、正文>脚注 50pt）；
      // 3) 单行一级标题量到下一元素的超大假行距（sample > 1.8 * spec）。
      const specPt = e.itemPt(spec)
      const samplePt = e.itemPt(sample)
      if (word.has(spec) && specPt !== undefined && samplePt !== undefined) {
        const diff = Math.abs(specPt - samplePt)
        if ((spec.prop === '上边距' || spec.prop === '下边距' || spec.prop === '段前' || spec.prop === '段后') && diff < 2.5) continue
        if (spec.prop === '行距' && diff < 1.5) continue
        if ((spec.prop === '段前' || spec.prop === '段后') && samplePt > 48 && specPt <= 32) continue
        if (spec.part === '一级标题' && spec.prop === '行距' && samplePt > specPt * 1.8) continue
      }
      const fmtVal = (v: FormatItem['value'], u: string): FormatItem['value'] => (u && u !== '无' && u !== '字号名' && u !== '其他' && typeof v === 'number' ? `${v} ${u}` : v)
      conflicts.push({
        id: spec.id,
        part: spec.part,
        say: spec.say,
        spec: fmtVal(spec.value, spec.unit),
        sample: fmtVal(sample.value, sample.unit),
        clause: s.ref.clause,
        quote: s.ref.quote,
      })
    }
  }
  // 引用标注是上标、字号写得和正文一样大：按 Word 印出来的上标字号排（P15 第 3 类，buildfix.ts 的 wordScriptSize）
  {
    const ws = wordScriptSize(e, { id: '', name: '', version: '', basis: '', items: mergedItems })
    ws.profile.items.forEach((it, i) => {
      if (it === mergedItems[i]) return
      Object.assign(mergedItems[i]!, it)
      for (const what of ws.notes) normalized.push({ id: it.id, what })
    })
  }
  const profile: Profile = { id: 'from-spec', name: '按规范、范文和通用做法生成的格式', version: '1', basis: '学校规范原文、范文实测（代码量测）和 generic-cn 默认档案', items: mergedItems }
  /** 退回子 agent 返工的问题：只有红线（原话在规范里找不到）。写法问题由代码归一，归一不了的拿掉记“没拆出来”（P14 第 2 项）。 */
  const problems = new Map<GroupId, string[]>()
  const add = (id: string | undefined, msg: string) => {
    const it = id ? mergedItems.find((x) => x.id === id) : undefined
    if (it && !fromAgent.has(it)) return
    const a = it ? areaOfPart(it.part) : 'page'
    problems.set(a, [...(problems.get(a) ?? []), `${id ? `${id}：` : ''}${msg}`])
  }
  const bad = new Set<string>()
  const drop = (id: string | undefined, why: string) => {
    if (!id) return
    const it = mergedItems.find((x) => x.id === id)
    if (!it || bad.has(id)) return
    bad.add(id)
    if (fromAgent.has(it)) droppedItems.push(dropRecord(it, why))
  }
  for (const p of e.validateProfile(profile)) drop(p.id, p.message)
  // 多级目录或各级标题的字号与规范引文中对应层级的字号错位：既记入 problems 让拆格式子 agent 返工修正，也拦截进 droppedItems 绝不放进 profile.items 混成假通过
  for (const it of mergedItems) {
    if (it.source?.kind !== 'spec' || bad.has(it.id)) continue
    const q = it.source.ref?.quote ?? ''
    const lvMsg = q ? levelSizeMismatchInQuote(e, it, q) : undefined
    if (lvMsg && quoteFound(q, specText)) {
      add(it.id, lvMsg)
      drop(it.id, lvMsg)
    }
  }
  for (const it of mergedItems) {
    const msg = it.source.kind === 'spec' && !bad.has(it.id) ? wordingProblem(it, e) : undefined
    if (msg) drop(it.id, msg)
  }
  // 行距比字号还小（规范笔误照字面读，如“行距：11.5”读成固定值 11.5 磅而正文小四 12 磅）：行会叠在一起，整本排不出来
  for (const it of mergedItems) {
    if (it.source.kind !== 'spec' || it.prop !== '行距' || bad.has(it.id) || it.unit === '倍') continue
    const pitch = e.itemPt(it)
    const size = mergedItems.find((x) => x.part === it.part && x.prop === '字号' && !x.slot && (x.level ?? 0) === (it.level ?? 0))
    const pt = size ? e.itemSizePt(size) : undefined
    if (pitch === undefined || pt === undefined || pitch >= pt) continue
    drop(it.id, `行距 ${pitch} 磅比这个部位的字号 ${pt} 磅还小，行会叠在一起，不合常理（规范这里多半是笔误）`)
  }
  // 红线：规范项的原话要在规范里找得到（全角半角、空白、引号不算差别）；找不到的退回子 agent，只退这几项
  const quoteMiss = mergedItems.filter((it) => !bad.has(it.id) && it.source.kind === 'spec' && !quoteFound(it.source.ref.quote, specText)).map((it) => ({ id: it.id, quote: it.source.kind === 'spec' ? it.source.ref.quote : '' }))
  for (const q of quoteMiss) {
    add(q.id, `引用的原话在规范里找不到（要逐字抄）：“${q.quote}”`)
    bad.add(q.id)
  }
  // 模型偶尔会把没有原句的“默认项”伪装成 spec。丢掉这条后，按同一部位/属性
  // 重新从代码量到的 sample 或 generic-cn default 补回，避免一个幻觉项挡住兜底。
  const fallback = new Map<string, FormatItem>()
  for (const it of defaultItems) fallback.set(keyOf(it), it)
  for (const it of sampleItems) fallback.set(keyOf(it), it)
  if (guardedFigNoteFallback) fallback.set(figNotePosKey, guardedFigNoteFallback)
  const replacements: FormatItem[] = []
  for (const id of bad) {
    const old = mergedItems.find((it) => it.id === id)
    if (!old) continue
    const repl = fallback.get(keyOf(old))
    if (repl && (repl.source.kind !== 'spec' || !bad.has(repl.id)) && !replacements.some((it) => keyOf(it) === keyOf(repl)) && !mergedItems.includes(repl)) {
      replacements.push(repl)
      if (repl === guardedFigNoteFallback && !conflicts.some((c) => c.id === repl.id)) {
        const ref = repl.source.kind === 'spec' ? repl.source.ref : undefined
        conflicts.push({
          id: repl.id,
          part: '图注',
          say: '图的资料来源置于图名下方（规范未明写与图名先后）',
          spec: '图名之下',
          sample: '图名之上',
          clause: ref?.clause ?? '通行出版规范',
          quote: ref?.quote ?? '规范未写明资料来源与图名的上下先后',
        })
      }
    }
  }
  let good = mergedItems.filter((it) => !bad.has(it.id)).concat(replacements)
  // 页眉、页码排出来要的几项（字号、位置）：规范项拿掉以后缺了的，从通用档案补
  for (const need of FURNITURE_NEEDS) {
    if (!good.some((it) => it.part === need.part)) continue
    for (const prop of need.props) {
      const has = good.some((it) => it.part === need.part && it.prop === prop && !it.pair && !it.slot && it.level === undefined && (prop !== '位置' || e.itemPt(it) !== undefined))
      const repl = has ? undefined : defaultItems.find((it) => it.part === need.part && it.prop === prop && !it.slot && !it.id.endsWith('.front'))
      if (repl && !good.includes(repl)) good.push(repl)
    }
  }
  // 补回来的默认项也按这份格式的行距、页边距换算（同一套换算再做一遍，规范项的结果不变）
  if (replacements.length) good = convert(good)
  profile.items = good
  // 量法：子 agent 交的项按属性补上量法（再校验一遍，不合格的量法拿掉）；代码量的范文项带着自己的量法；通用默认项只用 generic-cn 自己写了的量法，
  // 不替它加：排版器没照这些项排的部位（照原稿排的封面、声明）加了量法只会冒出假的不通过
  for (const it of good) {
    if (!fromAgent.has(it)) continue
    const c = deriveCheck(e, it)
    if (c) it.check = c
  }
  const again = new Set(e.validateProfile({ ...profile, items: good }).map((p) => p.id).filter(Boolean) as string[])
  for (const it of good) if (again.has(it.id)) delete it.check
  // 排版必需的项：排版器缺哪几项，分给对应部位补
  // 排版必需的项由代码保证齐全（P10）：纸张大小写成排版器认不出的样子（如“A4（21.0cm×29.7cm）”）时，取出里面的纸型名，
  // 取不出就换成通用档案的；resolveLayout 报缺的项从通用档案补（出处是“规范没写·按通行做法”），补完再查一遍。
  // 以前 paperSize 抛的是普通错误、没有 missing，被当成“不缺”放过去了，排版时才报“没有可用的纸张大小”。
  const paperProblem = (): string | undefined => {
    try {
      e.paperSize({ ...profile, items: good })
      return undefined
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    }
  }
  const filled: string[] = []
  if (paperProblem()) {
    const names = Object.keys(e.PAPER)
    const old = good.filter((it) => it.part === '纸张' && it.prop === '纸张大小')
    good = good.filter((it) => !old.includes(it))
    const named = old.map((it) => ({ it, name: names.find((n) => new RegExp(`(^|[^A-Za-z])${n}([^0-9A-Za-z]|$)`, 'i').test(String(it.value))) })).find((x) => x.name)
    if (named) {
      good.push({ ...named.it, value: named.name!, unit: '无' })
    } else {
      const repl = defaultItems.find((it) => it.part === '纸张' && it.prop === '纸张大小')
      if (repl) {
        good.push(repl)
        filled.push('纸张/纸张大小')
      }
    }
    for (const it of old.filter((x) => fromAgent.has(x) && !named)) droppedItems.push(dropRecord(it, `纸张大小写的是“${String(it.value)}”，认不出是 ${names.join('、')} 哪一种，按通行做法`))
  }
  const layoutMissing = (): string[] => {
    const paper = paperProblem()
    if (paper) return ['纸张/纸张大小']
    try {
      e.resolveLayout({ ...profile, items: good }, LAYOUT_PARTS as never)
      return []
    } catch (err) {
      return (err as { missing?: string[] }).missing ?? [err instanceof Error ? err.message : String(err)]
    }
  }
  let missing = layoutMissing()
  for (let round = 0; missing.length && round < 2; round++) {
    const f = fillMissing(good, missing, defaultItems)
    if (!f.filled.length) break
    for (const m of f.filled) if (!filled.includes(m)) filled.push(m)
    good = convert(f.items)
    missing = layoutMissing()
  }
  profile.items = good
  // 排版必需的项从通用档案补了还缺的，记在 missing 里（排版前的核对交子 agent），不退回拆格式的子 agent
  const specItems = mergedItems.filter((it) => it.source.kind === 'spec').length
  // 拿不准的：另一种取法的原话也要能在规范里找到，找不到就只说拿不准、不给另一种
  const hay = specText.replace(/\s+/g, '')
  const unsure: Unsure[] = []
  for (const [it, f] of unsureOf) {
    if (!good.includes(it) || it.source.kind !== 'spec') continue
    const altQuote = (f.altQuote ?? '').trim()
    // 另一种取法和现在的值一样（换算成格式项后相同）就不是另一种
    const tidy = (x: Flat) => tidySpecItem(e, toItem(x).item).item
    const altItem = f.altValue?.trim() ? tidy({ ...f, value: f.altValue.trim(), unit: f.altUnit?.trim() || f.unit }) : undefined
    const now = tidy(f)
    const fontSame = (it.prop === '字体' || it.prop === '西文字体') && altItem !== undefined && sameFontAlias(altItem.value, now.value, e)
    const same = fontSame || (altItem !== undefined && String(altItem.value) === String(now.value) && altItem.unit === now.unit)
    const alt = !same && f.altValue?.trim() && f.altSay?.trim() && altQuote && hay.includes(altQuote.replace(/\s+/g, '')) ? { say: f.altSay.trim(), value: f.altValue.trim(), unit: f.altUnit?.trim() || f.unit, quote: altQuote } : undefined
    unsure.push({ id: it.id, part: it.part, prop: it.prop, value: it.value, unit: it.unit, say: it.say, why: f.unsure!.trim(), clause: it.source.ref.clause, quote: it.source.ref.quote, ...(alt ? { alt } : {}) })
  }
  return { missing, filled, profile: { ...profile, items: good }, conflicts: conflicts.filter((c) => !bad.has(c.id)), unsure, problems, bad, quotes: { spec: specItems, ok: specItems - quoteMiss.length }, normalized, droppedItems: droppedItems.filter((d) => !quoteMiss.some((q) => q.id === d.id)), origin, duplicates }
}

const ALIGN_HUMAN: Readonly<Record<string, string>> = { left: '居左', center: '居中', right: '居右', justify: '两端对齐' }

function humanizeValue(v: unknown, prop?: string, unit?: string): string {
  if (typeof v === 'boolean') {
    if (prop === '斜体') return v ? '斜体' : '不斜体'
    if (prop === '加粗' || prop === undefined) return v ? '加粗' : '不加粗'
    return v ? '是' : '否'
  }
  const s = String(v ?? '').trim()
  if (ALIGN_HUMAN[s]) return ALIGN_HUMAN[s]!
  if (s === 'page') return '另起一页'
  if (s === 'odd-page') return '奇数页起'
  const u = unit && unit !== '无' && unit !== '字号名' && unit !== '其他' && !s.endsWith(unit) ? `${unit === '磅' ? ' ' : ''}${unit}` : ''
  return `${s}${u}`
}

/** 剥掉首尾成对引号，并清理截断残留在文字里的半边未闭合引号。 */
function stripAndBalanceQuotes(raw: string): string {
  let s = raw.trim()
  const PAIRS: readonly [string, string][] = [
    ['「', '」'],
    ['『', '』'],
    ['“', '”'],
    ['‘', '’'],
    ['"', '"'],
    ["'", "'"],
  ]
  let stripped = true
  while (stripped && s.length >= 2) {
    stripped = false
    for (const [open, close] of PAIRS) {
      if (s.startsWith(open) && s.endsWith(close)) {
        const inner = s.slice(1, -1)
        if (open === close ? !inner.includes(open) : !inner.includes(close)) {
          s = inner.trim()
          stripped = true
          break
        }
      }
    }
  }
  const dropIdx = new Set<number>()
  for (const [open, close] of [
    ['「', '」'],
    ['『', '』'],
    ['“', '”'],
    ['‘', '’'],
  ] as const) {
    const stack: number[] = []
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      if (ch === open) stack.push(i)
      else if (ch === close) {
        if (stack.length) stack.pop()
        else dropIdx.add(i)
      }
    }
    for (const idx of stack) dropIdx.add(idx)
  }
  const dqIdx: number[] = []
  const sqIdx: number[] = []
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '"') dqIdx.push(i)
    else if (s[i] === "'" && !(/[A-Za-z]/.test(s[i - 1] ?? '') && /[A-Za-z]/.test(s[i + 1] ?? ''))) sqIdx.push(i)
  }
  if (dqIdx.length % 2 === 1) dropIdx.add(dqIdx.at(-1)!)
  if (sqIdx.length % 2 === 1) dropIdx.add(sqIdx.at(-1)!)
  if (!dropIdx.size) return s
  return [...s].filter((_, i) => !dropIdx.has(i)).join('').trim()
}

/** 清理选项说法：去掉开头的“按/采用/使用”重复前缀、残缺半边引号与重复“号”字（如“五号号”→“五号”）；“模式一”这类抽象词附上具体值。 */
export function cleanOptionSay(say: string, value?: unknown, prop?: string, unit?: string): string {
  let s = stripAndBalanceQuotes(say.trim().replace(/^(?:按|采用|使用|设为|取)\s*/, ''))
    .replace(/([初一二三四五六七八])号号+/g, '$1号')
  if (/^(?:模式|方式|方案|样式|格式)\s*[一二三四五六1-6A-Da-d]$/.test(s) && value !== undefined) {
    const hv = humanizeValue(value, prop, unit)
    if (hv && hv !== s) s = `${s}（${hv}）`
  }
  return s || humanizeValue(value, prop, unit)
}

/** 判断一条 unsure 是否属于可执行且值得打扰用户的真实排版分歧（剔除物理印刷色、纯自然语言套话伪二选一、规范排印残缺的范围猜测）。 */
export function isActionableUnsure(u: Unsure): boolean {
  if (!u.alt) return false
  // 1) 物理印刷/装订与纯写作字数属性：PDF/Word 引擎不渲染，问用户二选一不会产生任何版面差异
  if ((u.part === '封面' && u.prop === '颜色') || u.part === '装订' || u.part === '书脊' || u.prop === '字数') return false
  const s1 = cleanOptionSay(u.say, u.value, u.prop, u.unit).trim()
  const s2 = cleanOptionSay(u.alt.say, u.alt.value, u.prop, u.alt.unit).trim()
  if (!s1 || !s2 || s1 === s2) return false
  // 2) 规范自身排印残缺（如 “1(1.5”）且已有通行默认取法时，静默落位到格式清单允许微调即可，不强行弹窗
  if (/排印残缺/.test(u.why) && /照范围取中/.test(s2)) return false
  // 2b) 编号示例仅数字不同但结构完全同构（如 1.1.1.1 vs 2.1.2.1），或一侧只是另一侧的展开说明（如“第1章” vs “阿拉伯数字加‘第’‘章’二字：第1章、第2章……”）；避免误伤“1.1”与“1.1.1”这类真层级分歧
  if (u.prop === '编号格式') {
    const skel = (s: string) => s.replace(/\d+/g, 'N').replace(/[\s　]+/g, '')
    if (/\d/.test(s1) && /\d/.test(s2) && skel(s1) === skel(s2)) return false
    const c1 = s1.replace(/[\s　]+/g, '')
    const c2 = s2.replace(/[\s　]+/g, '')
    const isExplanationOf = (short: string, long: string) =>
      short.length >= 2 && long.includes(short) && long.length >= short.length * 2 && /[：:，,、…加字例]/.test(long)
    if (isExplanationOf(c1, c2) || isExplanationOf(c2, c1)) return false
  }
  // 3) 伪二选一拦截：编号格式/其他/内容/顺序类若两项均为泛泛的中文长句原则（不含具体样式/编号范例），选哪个都不驱动引擎
  if (u.prop === '编号格式' || u.prop === '其他' || u.prop === '内容' || u.prop === '顺序') {
    const looksConcrete = (s: string) =>
      /[0-9A-Za-z]|\[|［|【|第[一二三\d]|（[一二三\d]）|\([一二三\d]\)|冒号|参考文献[：:]|左顶格|居中|居左|居右|加粗|斜体|宋体|黑体|仿宋|楷体|小[三四五]|[三四五]号|磅|倍|厘米|毫米|顺序编码|著者|出版年/.test(s)
    if (!looksConcrete(s1) && !looksConcrete(s2) && [...s1].length >= 8 && [...s2].length >= 8) {
      return false
    }
  }
  return true
}

/** 合并同一文档中高度重复的体制/模式二选一分歧卡及同条款强耦合选项（如参考文献标题写法与对齐），保留代表卡片并把关联格式项收进 items。 */
export function dedupeAsks<T extends { id: string; title: string; detail: string; options: { id: string; label: string }[]; items?: string[]; chosen?: string }>(
  asks: readonly T[],
): (T & { items?: string[] })[] {
  const out: T[] = []
  const byKey = new Map<string, T>()
  const rawIdOf = (askId: string) => askId.replace(/^(?:unsure-|fmt-)/, '')
  const normOpt = (label: string) =>
    stripAndBalanceQuotes(label.replace(/^按/, '').trim())
      .replace(/[\s　]+/g, '')
      .toLowerCase()

  const fingerprintOf = (a: T): string | undefined => {
    const joined = `${a.title} ${a.options.map((o) => o.label).join(' ')} ${a.detail}`
    if (a.id.startsWith('unsure-')) {
      if (/顺序编码/.test(joined) && /著者.{0,4}出版年|作者.{0,4}出版年|author.?year/i.test(joined)) {
        return 'unsure:regime-citation'
      }
      const modeMatch = joined.match(/(模式|方式|方案|样式|体制)\s*[一1A][\s\S]{0,60}?\1\s*[二2B]/)
      if (modeMatch) return `unsure:regime-${modeMatch[1]}`
      // 同部位且引自规范同一原文条款的强耦合二选一（如“参考文献：”左顶格 vs “［参考文献］”居中；或同条款 4 条页边距）合并为一张套组卡
      const partPrefix = /^([^「·：:的\s]{2,8})/.exec(a.title)?.[1]
      const quoteSame = /规范\s*\S+\s*写“([^”]{8,})”/.exec(a.detail)
      if (partPrefix && quoteSame && a.options.length === 2 && (/或/.test(quoteSame[1]!) || partPrefix === '页边距')) {
        return `unsure:coupled:${partPrefix}|${quoteSame[1]}`
      }
      if (a.options.length === 2) {
        const o0 = normOpt(a.options[0]!.label)
        const o1 = normOpt(a.options[1]!.label)
        const isGenericBool = /^(?:加粗|不加粗|加黑|不加黑|斜体|不斜体|是|否|居中|居左|居右|两端对齐)$/.test(o0)
        if (o0 && o1 && o0 !== o1 && !isGenericBool) {
          return `unsure:opts:${[o0, o1].sort().join('|')}`
        }
        const quoteM = /规范\s*\S+\s*写“([^”]{6,})”/.exec(a.detail)
        if (quoteM && o0 && o1) {
          return `unsure:quote:${quoteM[1]}|${[o0, o1].sort().join('|')}`
        }
      }
      return undefined
    }
    if (a.id.startsWith('fmt-')) {
      const m = /取\s*(.+?)；范文量得\s*(.+?)。/.exec(a.detail)
      const quoteM = /写“([^”]{6,})”/.exec(a.detail)
      if (m && quoteM) return `fmt:${quoteM[1]}|${m[1]!.trim()}|${m[2]!.trim()}`
    }
    return undefined
  }

  for (const a of asks) {
    const cleanedOptions = a.options.map((o) => ({ ...o, label: stripAndBalanceQuotes(o.label) || o.label }))
    const cleanedTitle = stripAndBalanceQuotes(a.title) || a.title
    const item: T = { ...a, title: cleanedTitle, options: cleanedOptions }
    const fp = fingerprintOf(item)
    if (!fp) {
      out.push(item)
      continue
    }
    const existing = byKey.get(fp)
    if (!existing) {
      byKey.set(fp, item)
      out.push(item)
      continue
    }
    const mergedItems = [...new Set([...(existing.items ?? [rawIdOf(existing.id)]), ...(item.items ?? [rawIdOf(item.id)])])]
    existing.items = mergedItems
    // 耦合套组打包时把关联维度拼进选项文案（如 按「参考文献：· 左顶格」 / 按「［参考文献］· 居中」）
    if (fp.startsWith('unsure:coupled:') && existing.options.length === 2 && item.options.length === 2) {
      const cleanVal = (l: string) => stripAndBalanceQuotes(l.replace(/^按/, '').trim())
      for (let idx = 0; idx < 2; idx++) {
        const v1 = cleanVal(existing.options[idx]!.label)
        const v2 = cleanVal(item.options[idx]!.label)
        if (v2 && !v1.includes(v2)) {
          existing.options[idx] = { ...existing.options[idx]!, label: `按「${v1} · ${v2}」` }
        }
      }
    }
  }

  for (const a of out) {
    if (a.items && a.items.length > 1 && !a.detail.includes('项关联格式设置')) {
      a.detail = `${a.detail.replace(/[。.]$/, '')}（共${a.items.length}项关联格式设置，选一次同步生效）。`
    }
  }
  return out
}

/** 规范里拿不准的一项问用户：有另一种取法时两个选项（按现在的、按另一种）；没有就只让用户知道一声。 */
export function unsureAsk(u: Unsure) {
  // “可选择加粗或不加粗” vs “不加粗”这类规范给二选一、say 却抄了整句“可选择…”的：拆成两个具体选项，避免伪二选一
  if (u.alt && (/可选择|均可|任选/.test(u.say) || typeof u.value === 'boolean' && /或/.test(u.say))) {
    const a = typeof u.value === 'boolean' ? humanizeValue(u.value, u.prop, u.unit) : cleanOptionSay(u.say, u.value, u.prop, u.unit)
    const altBool = /^(?:true|是|加粗|斜体|1)$/i.test(u.alt.value) ? true : /^(?:false|否|不加粗|不斜体|0)$/i.test(u.alt.value) ? false : undefined
    const b = altBool !== undefined ? humanizeValue(altBool, u.prop, u.alt.unit) : cleanOptionSay(u.alt.say, u.alt.value, u.prop, u.alt.unit)
    if (a && b && a !== b) {
      return {
        id: `unsure-${u.id}`,
        title: `${partName(u.part)}${u.prop ? `·${u.prop}` : ''}：规范允许「${a}」或「${b}」`,
        detail: `${u.why.replace(/[。.]$/, '')}。规范 ${u.clause} 写“${u.quote}”${u.alt.quote !== u.quote ? `，另一处写“${u.alt.quote}”` : ''}。现在按「${a}」，也可以改成「${b}」。`,
        options: [{ id: 'spec', label: `按「${a}」` }, { id: 'alt', label: `按「${b}」` }],
      }
    }
  }
  const s1 = cleanOptionSay(u.say, u.value, u.prop, u.unit)
  const s2 = u.alt ? cleanOptionSay(u.alt.say, u.alt.value, u.prop, u.alt.unit) : ''
  return {
    id: `unsure-${u.id}`,
    title: `${partName(u.part)}「${s1}」：规范这里拿不准`,
    detail: `${u.why.replace(/[。.]$/, '')}。规范 ${u.clause} 写“${u.quote}”${u.alt && u.alt.quote !== u.quote ? `，另一处写“${u.alt.quote}”` : ''}。现在按「${s1}」${u.alt ? `，也可以按「${s2}」` : ''}。`,
    options: u.alt ? [{ id: 'spec', label: `按「${s1}」` }, { id: 'alt', label: `按「${s2}」` }] : [{ id: 'spec', label: '就按这样' }],
  }
}

export function conflictAsk(c: Conflict) {
  const s = cleanOptionSay(c.say, c.spec)
  const specText = humanizeValue(c.spec)
  const sampleText = humanizeValue(c.sample)
  return {
    id: `fmt-${c.id}`,
    title: `${partName(c.part)}「${s}」：规范和范文不一样`,
    detail: `规范 ${c.clause} 写“${c.quote}”，取 ${specText}；范文量得 ${sampleText}。现在按规范，可以改成按范文。`,
    options: [{ id: 'spec', label: '按规范' }, { id: 'sample', label: '按范文' }],
  }
}
