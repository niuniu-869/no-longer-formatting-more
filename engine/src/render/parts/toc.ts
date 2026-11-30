// 目录：由正文里的标题生成，带引导点和右对齐的页码。中文目录、英文目录同一套排法。
//
// 排法：每个条目是一个 flex 行（题名、引导点、页码三格），三格的行框都用同一种字体字号和行高，
// 格子里的字 line-height 为 0，所以不论条目是哪一级、用什么字体，基线在行框里的位置都一样：
// 条目之间的基线距离正好是行高，章条目前多出的距离正好是 margin。只有“标题到第一条”要校准。
// 引导点是真的句点字符（和 Word 一样能被提取），个数要量出来：先排一遍不带点的，从 PDF 量出题名末尾和页码开头，
// 再按点的宽度算个数，排第二遍。点的宽度在校准页上量（每级两行，各放已知个数的点，看点区左端差多少）。
// 目录条目是引擎生成的，不是正文文字：流项的 texts 为空，对照表里它们的位置由这里的 matchGenerated 认。

import type { FontTable } from '../../fonts.ts'
import type { Line } from '../../measure/index.ts'
import type { FlowSegment } from '../../measure/stats.ts'
import { normText } from '../../model.ts'
import { findItem, itemIndentPt, itemPt, itemSizePt, type PartName, type Profile } from '../../profile.ts'
import type { Residual } from '../calibrate.ts'
import { estimateBaseline, U, type CssParams } from '../css.ts'
import { esc, type FlowItem } from '../flow.ts'
import { type LayoutSpec, ProfileUnusableError } from '../layout.ts'
import { Faces } from '../page/faces.ts'

export type TocLevelNo = 1 | 2 | 3 | 4
export type Lang = 'zh' | 'en'

export interface TocLevel {
  cjk: string
  latin?: string
  size: number
  bold: boolean
  /** 本级目录行距（仅当与通用目录行距不同时设置），pt。 */
  pitch?: number
  /** 左缩进，pt。 */
  indent: number
  /** 编号和题名之间的空白，pt（中文目录、英文目录）。 */
  sep: number
  sepEn: number
}

export interface TocStyle {
  /** 列到第几级标题。 */
  depth: number
  /** 条目之间的基线距离，pt。 */
  pitch: number
  /** 目录标题基线到第一条的基线距离，pt。 */
  firstGap: number
  /** 章条目和上一条的基线距离，pt。 */
  l1Gap: number
  levels: Partial<Record<TocLevelNo, TocLevel>>
  /** 行框用的字体字号（取正文的）：只决定基线在行框里的位置，看不到。 */
  strut: { cjk: string; latin?: string; size: number }
}

/** 一个条目：一个标题。 */
export interface TocEntry {
  /** 标题块的 id。 */
  id: string
  level: TocLevelNo
  label?: string
  text: string
}

/** 目录条目流项的 id。 */
export const tocItemId = (lang: Lang, headingId: string) => `${lang === 'zh' ? 'toc' : 'toc-en'}:${headingId}`
export const TOC_PART: Record<Lang, PartName> = { zh: '目录', en: '英文目录' }

export function resolveToc(profile: Profile, spec: LayoutSpec): TocStyle {
  const missing: string[] = []
  const body = spec.styles.get('正文')!
  const h1 = spec.styles.get('一级标题')
  const lvl = (prop: Parameters<typeof findItem>[2], level: number) => findItem(profile, '目录', prop, { level }) ?? findItem(profile, '目录', prop)
  const depthIt = findItem(profile, '目录', '数量')
  const depth = typeof depthIt?.value === 'number' ? Math.min(4, Math.max(1, depthIt.value)) : 3
  const rawPitchIt = findItem(profile, '目录', '行距')
  const levelPitches = ([1, 2, 3, 4] as const)
    .map((l) => findItem(profile, '目录', '行距', { level: l }))
    .filter((x): x is NonNullable<typeof x> => !!x && itemPt(x) !== undefined)
  const specLevelPitch = levelPitches.find((x) => x.source.kind !== 'default')
  // 若目录行距是按级（level 1/2/3）从规范拆出的，优先用规范的分级行距，不被 generic-cn 的默认 18pt 压住
  const pitchIt = rawPitchIt && (rawPitchIt.source.kind !== 'default' || !specLevelPitch) ? rawPitchIt : (specLevelPitch ?? rawPitchIt)
  const pitch = (pitchIt ? itemPt(pitchIt) : undefined) ?? body.pitch
  const firstIt = findItem(profile, '目录', '位置')
  const first = firstIt ? itemPt(firstIt) : undefined
  const h1TocGapIt = findItem(profile, '目录', '段前', { pair: { from: '一级标题', to: '目录' } }) ?? findItem(profile, '一级标题', '段后', { pair: { from: '一级标题', to: '目录' } })
  const h1TocGap = (h1TocGapIt ? itemPt(h1TocGapIt) : undefined) ?? spec.gaps.find((g) => g.from === '一级标题' && g.to === '目录')?.value
  // 若档案有非默认的一级标题→目录实测/规范间距（如 sample.gap.h1-toc），而 目录/位置 不是显式规范（default 或由多页目录第2页误采/几何修复出的 sample），优先用真实间距
  const preferGap = h1TocGap !== undefined && (!firstIt || (firstIt.source.kind !== 'spec' && h1TocGapIt?.source.kind !== 'default'))
  // 第一条的位置是相对纸张上沿的；目录标题同章标题，排在章标题的位置上，所以换算成标题到第一条的距离
  const firstGap = preferGap
    ? h1TocGap!
    : first !== undefined && h1?.position !== undefined
      ? first - h1.position
      : (h1TocGap ?? spec.gaps.find((g) => g.from === '一级标题' && g.to === '正文')?.value ?? pitch)
  const l1It = findItem(profile, '目录', '段前', { level: 1, pair: { from: '目录', to: '目录' } })
  const l1Gap = (l1It ? itemPt(l1It) : undefined) ?? pitch
  const levels: TocStyle['levels'] = {}
  for (let l = 1 as TocLevelNo; l <= depth; l = (l + 1) as TocLevelNo) {
    const font = lvl('字体', l)
    const sizeIt = lvl('字号', l)
    const size = sizeIt ? itemSizePt(sizeIt) : undefined
    if (typeof font?.value !== 'string') missing.push(`目录/字体（第 ${l} 级）`)
    if (size === undefined) missing.push(`目录/字号（第 ${l} 级）`)
    if (typeof font?.value !== 'string' || size === undefined) continue
    const latin = lvl('西文字体', l)
    const indentIt = lvl('首行缩进', l)
    const sepIt = lvl('分隔符', l)
    const sep = (sepIt ? itemIndentPt(sepIt, size) : undefined) ?? size
    const sepEnIt = findItem(profile, '英文目录', '分隔符', { level: l })
    const lvPitchIt = findItem(profile, '目录', '行距', { level: l })
    const lvPitch = lvPitchIt ? itemPt(lvPitchIt) : undefined
    levels[l] = {
      cjk: font.value,
      ...(typeof latin?.value === 'string' ? { latin: latin.value } : {}),
      size,
      bold: lvl('加粗', l)?.value === true,
      ...(lvPitch !== undefined && Math.abs(lvPitch - pitch) > 0.05 ? { pitch: lvPitch } : {}),
      indent: (indentIt ? itemIndentPt(indentIt, size) : undefined) ?? 0,
      sep,
      sepEn: (sepEnIt ? itemIndentPt(sepEnIt, size) : undefined) ?? sep,
    }
  }
  if (!h1) missing.push('一级标题（目录标题同章标题）')
  if (missing.length) throw new ProfileUnusableError(profile.id, missing)
  return { depth, pitch, firstGap, l1Gap, levels, strut: { cjk: body.cjk, ...(body.latin ? { latin: body.latin } : {}), size: body.size } }
}

// ---------------------------------------------------------------- 流项和 CSS

/** 一行目录：题名、引导点、页码三格。dots 是点的个数（第一遍为 0）。 */
export function tocItem(lang: Lang, e: TocEntry, page: string, dots: number): FlowItem & { cls: string } {
  const label = e.label ? `${esc(e.label)}<span class="sep"></span>` : ''
  return {
    id: tocItemId(lang, e.id),
    part: TOC_PART[lang],
    tag: 'div',
    cls: `toc-l${e.level}`,
    inner:
      `<span class="toc-tt"><span class="toc-x">${label}${esc(e.text)}</span></span>` +
      `<span class="toc-ld"><span class="toc-x">${'.'.repeat(dots)}</span></span>` +
      `<span class="toc-pg"><span class="toc-x">${esc(page)}</span></span>`,
    texts: [],
  }
}

/** 目录的排版参数（CSS px），由 calibrateToc 量出来。 */
export interface TocParams {
  /** 标题到第一条：第一条的 margin-top。 */
  margin: number
  /** 条目的行高。 */
  lineHeight: number
  /** 章条目额外的 margin-top。 */
  l1Extra: number
}

export function initialTocParams(style: TocStyle, spec: LayoutSpec, params: CssParams): TocParams {
  const h1 = spec.styles.get('一级标题')!
  const L = Math.round(style.pitch * U)
  const Lh = params.lineHeight['一级标题'] ?? Math.round(h1.pitch * U)
  return {
    margin: Math.round(style.firstGap * U - (Lh - estimateBaseline(Lh, h1.size * U)) - estimateBaseline(L, style.strut.size * U)),
    lineHeight: L,
    l1Extra: Math.round((style.l1Gap - style.pitch) * U),
  }
}

export function tocCss(style: TocStyle, p: TocParams, fonts: FontTable): string {
  const faces = new Faces(fonts, 'tc')
  const both = (s: string) => `.p-toc${s},.p-tocen${s}`
  const rules = [
    `${both('')}{display:flex;align-items:flex-end;font-family:${faces.stack(style.strut.cjk, style.strut.latin)};font-size:${style.strut.size * U}px;` +
      `line-height:${p.lineHeight}px;font-weight:400;font-style:normal;text-align:left;text-indent:0;break-inside:avoid}`,
    `${both('>span')}{display:block}`,
    '.toc-tt{flex:0 1 auto;min-width:0}',
    '.toc-ld{flex:1 1 0;min-width:0;text-align:right;white-space:nowrap}',
    '.toc-pg{flex:none;white-space:nowrap}',
    '.toc-x{line-height:0}',
    `.p-h1+.p-toc,.p-h1+.p-tocen{margin-top:${p.margin}px}`,
    `.p-toc+.p-toc,.p-tocen+.p-tocen{margin-top:0}`,
    `.p-toc+.p-toc.toc-l1,.p-tocen+.p-tocen.toc-l1{margin-top:${p.l1Extra}px}`,
  ]
  for (const [k, lv] of Object.entries(style.levels)) {
    const c = `.toc-l${k}`
    const lhRule = lv.pitch !== undefined ? `;line-height:${Math.round(lv.pitch * U)}px` : ''
    rules.push(
      `${both(c)}{padding-left:${lv.indent * U}px${lhRule}}`,
      `${both(`${c} .toc-x`)}{font-family:${faces.stack(lv.cjk, lv.latin)};font-size:${lv.size * U}px;font-weight:${lv.bold ? 700 : 400}}`,
      `.p-toc${c} .sep{width:${lv.sep * U}px}`,
      `.p-tocen${c} .sep{width:${lv.sepEn * U}px}`,
    )
  }
  return `${faces}\n${rules.join('\n')}`
}

// ---------------------------------------------------------------- 在 PDF 里认出生成的行

/** 引擎生成的一项：目录标题（档案给的字），或一个目录条目。 */
export interface Generated {
  id: string
  /** 编号 + 题名（条目）或标题文字，去空白前的原样。 */
  text: string
  /** 条目的页码；目录标题没有。 */
  page?: string
}

export interface GeneratedHit {
  id: string
  segments: FlowSegment[]
  /** 这一项占的行（按顺序）。 */
  lines: Line[]
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 在对照没认上的行里，按顺序认出生成的各项。lines 是没认上的行（阅读顺序）。
 * 条目的一行是“编号题名 + 若干点 + 页码”；题名太长折行时，前几行是它的前缀。
 * 返回认出的各项，和剩下的（真的对不上的）行。
 */
export function matchGenerated(gen: readonly Generated[], lines: readonly Line[]): { hits: GeneratedHit[]; missing: string[]; rest: Line[] } {
  const hits: GeneratedHit[] = []
  const missing: string[] = []
  const rest: Line[] = []
  let i = 0
  for (const g of gen) {
    const want = normText(g.text)
    const full = g.page === undefined ? new RegExp(`^${reEsc(want)}$`) : new RegExp(`^${reEsc(want)}\\.*${reEsc(normText(g.page))}$`)
    // 从 i 往后找第一处连续几行合起来正好是这一项的地方；跳过的行是对不上的
    let found: [number, number] | undefined
    for (let s = i; s < lines.length && !found; s++) {
      let acc = ''
      for (let e = s; e < lines.length; e++) {
        acc += normText(lines[e]!.text)
        if (full.test(acc)) {
          found = [s, e]
          break
        }
        if (!(acc.length < want.length && want.startsWith(acc))) break
      }
    }
    if (!found) {
      missing.push(g.id)
      continue
    }
    rest.push(...lines.slice(i, found[0]))
    const taken = lines.slice(found[0], found[1] + 1)
    i = found[1] + 1
    const segments: FlowSegment[] = []
    for (const l of taken) {
      let seg = segments.at(-1)
      if (!seg || seg.page !== l.page) {
        seg = { page: l.page, baselines: [], x0: l.x0, x1: l.x1 }
        segments.push(seg)
      }
      seg.baselines.push(l.baseline)
      seg.x0 = Math.min(seg.x0, l.x0)
      seg.x1 = Math.max(seg.x1, l.x1)
    }
    hits.push({ id: g.id, segments, lines: taken })
  }
  rest.push(...lines.slice(i))
  return { hits, missing, rest }
}

/**
 * 第一遍（没有引导点）的条目：量出题名右端和页码左右端。PDF 里题名和页码之间隔着空白，是分开的两段文字；
 * 页码是最后一段。折行的条目，题名右端取各行最靠右的（题名格子的右边界）。认不出返回 undefined。
 */
export function leaderOf(hit: GeneratedHit, page: string): { titleEnd: number; pageX0: number; pageX1: number } | undefined {
  const last = hit.lines.at(-1)
  if (!last) return undefined
  const runs = (l: Line) => [...l.runs].filter((r) => !r.space).sort((a, b) => a.x0 - b.x0)
  const lr = runs(last)
  const pg = lr.at(-1)
  if (!pg || normText(pg.text) !== normText(page)) return undefined
  const ends = [...hit.lines.slice(0, -1).flatMap((l) => runs(l).map((r) => r.x1)), ...lr.slice(0, -1).map((r) => r.x1)]
  return { titleEnd: ends.length ? Math.max(...ends) : pg.x0, pageX0: pg.x0, pageX1: pg.x1 }
}

/** 条目里有几个引导点：认出来的整段文字 = 编号题名 + 点 + 页码。 */
export function dotCount(hit: GeneratedHit, g: Generated): number {
  const all = hit.lines.map((l) => normText(l.text)).join('')
  return all.length - normText(g.text).length - normText(g.page ?? '').length
}

/** 按第一遍量出的题名右端和页码左端，算能放下几个点。留 0.05pt 余量，不让点挤到页码上。 */
export function dotsFor(lead: { titleEnd: number; pageX0: number }, dotWidth: number): number {
  return Math.max(0, Math.floor((lead.pageX0 - lead.titleEnd - 0.05) / dotWidth))
}

// ---------------------------------------------------------------- 校准页

export interface TocCalibration {
  params: TocParams
  /** 各级引导点一个点的宽度，pt。 */
  dot: Partial<Record<TocLevelNo, number>>
  residuals: Residual[]
  converged: boolean
  rounds: number
}

/**
 * 校准页上的条目：每级两条，点数不同（SHEET_DOTS[0]、[1]），先排完少的一轮再排多的一轮。
 * 点是右对齐贴着页码的，两条的点区左端差 = 点数差 × 点宽；这样不用在 PDF 里把点和页码拆开。
 */
export const SHEET_DOTS = [20, 40] as const
export function sheetEntries(style: TocStyle): (TocEntry & { dots: number })[] {
  const lv = Object.keys(style.levels).map(Number) as TocLevelNo[]
  const label: Record<TocLevelNo, string> = { 1: '第一章', 2: '1.1', 3: '1.1.1', 4: '1.1.1.1' }
  // 题名只用汉字：点是西文字体，和题名分属两种字体，PDF 里一定是分开的两段，量得出点区的左端
  return SHEET_DOTS.flatMap((dots, round) => lv.map((l) => ({ id: `cal-toc-${round}-${l}`, level: l, label: label[l], text: '校准用的条目', dots })))
}

/**
 * 量校准页：标题到第一条、条目之间、章条目前的基线距离，各级一个点的宽度。
 * title 是标题的基线；hits 按 entries 的顺序，lines 是各条的末行。
 */
export function measureSheet(entries: readonly (TocEntry & { dots: number })[], title: number, hits: readonly GeneratedHit[]) {
  const base = hits.map((h) => h.segments[0]!.baselines[0]!)
  const res: { firstGap: number; pitch: number[]; l1Gap: number[]; dot: Partial<Record<TocLevelNo, number>> } = { firstGap: base[0]! - title, pitch: [], l1Gap: [], dot: {} }
  for (let i = 1; i < base.length; i++) (entries[i]!.level === 1 ? res.l1Gap : res.pitch).push(base[i]! - base[i - 1]!)
  // 点区左端：末行里第一段以句点开头的文字
  const dotsX0 = (h: GeneratedHit) => h.lines.at(-1)?.runs.filter((r) => !r.space && r.text.trim().startsWith('.')).sort((a, b) => a.x0 - b.x0)[0]?.x0
  for (const lv of new Set(entries.map((e) => e.level))) {
    const [a, b] = entries.map((e, i) => (e.level === lv ? i : -1)).filter((i) => i >= 0)
    if (a === undefined || b === undefined) continue
    const xa = dotsX0(hits[a]!)
    const xb = dotsX0(hits[b]!)
    if (xa !== undefined && xb !== undefined) res.dot[lv] = (xa - xb) / (entries[b]!.dots - entries[a]!.dots)
  }
  return res
}
