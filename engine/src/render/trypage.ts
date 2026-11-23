// 试排（P14，给拆格式的子 agent 用的量具 `nlfm try-page`）：拿交来的格式项排一份只含几个部位的合成文档，量出来给它看。
//
// - 格式项缺的，按 generic-cn 补同一部位、同一属性（同 level、slot、pair）的那条；段前段后按“同一对部位”算同一项。
//   版心那几项（页边距/上边距、页边距/下边距、正文/行距、正文/数量）交了任何一项时，不补正文/数量；交了正文/数量时也不补
//   页边距/下边距，免得补进来的和交来的拼不成一个自洽的版心（validateProfile 的“版心不自洽”）。补了哪些写在 filled。
// - 补完的档案先过 validateProfile，有问题就列问题、不排。
// - 合成文档按 parts 的顺序每个部位一块（sampleBlock 的合成文字：正文、参考文献、表注、图注是会折行的长段，标题、表题、图题是一行），
//   只排正文流（render），不排封面、目录、页眉页码。
// - 量法和 `nlfm measure-page` 相同：从写出的 PDF 取行（extractLines），每页 measurePage，按对照表的基线认回各部位的行。
//   对齐按档案的版心判断（页边距/左边距、右边距），不按这一页的行猜（试排的页行少，猜不准）。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FontTable } from '../fonts.ts'
import { extractLines } from '../measure/index.ts'
import { ALIGN_SAY, fontSay, type LineAlign, type MeasuredLine, measurePage, type MeasuredPage } from '../measure/page.ts'
import type { Block, Doc } from '../model.ts'
import { type FormatItem, itemKeyOf, type PartName, type ProfileProblem, type PropName, validateProfile, type Profile } from '../profile.ts'
import { genericCn } from '../profiles/generic-cn.ts'
import { sampleBlock } from './blocks/index.ts'
import type { ChromeOptions } from './chrome.ts'
import { render } from './index.ts'

/** 能试排的部位（sampleBlock 有样本的）。 */
export const TRY_PARTS: readonly PartName[] = ['正文', '一级标题', '二级标题', '三级标题', '四级标题', '表题', '表内文字', '表注', '表格', '图', '图题', '图注', '公式', '参考文献']
export const TRY_DEFAULT_PARTS: readonly PartName[] = ['正文', '一级标题', '二级标题']

const LONG: ReadonlySet<PartName> = new Set(['正文', '参考文献', '表注', '图注', '表内文字'])

export interface TryPageOptions {
  fonts: FontTable
  chrome?: ChromeOptions
  /** 排哪些部位、按什么顺序。不给排 正文、一级标题、二级标题。 */
  parts?: readonly PartName[]
  /** PDF 写到哪个目录（文件名 try-page.pdf）。不给就建一个系统临时目录，留着给人看。 */
  out?: string
}

/** 一个部位量出来的样子。数值 pt，基线从纸张上沿起算。 */
export interface TriedPart {
  part: PartName
  /** 合成文档里这一块的 id。 */
  id: string
  page?: number
  /** 这一块在第一页上的行号（measure-page 的行号）。 */
  lines: number[]
  /** 这一块排在页首时，首行基线离纸张上沿；不在页首不写（note 说明）。 */
  position?: number
  /** 和上一块在同一页时：上一块末行基线到这一块首行基线（段前段后量的就是这个）。 */
  gapBefore?: number
  size?: number
  /** 首行的字体（PDF 字体名，主体字数最多的那个）和认出的字体名；cjk、latin 是中文字、西文字各自用的字体。 */
  font?: string
  family?: string
  cjk?: { font: string; family?: string }
  latin?: { font: string; family?: string }
  bold?: boolean
  align?: LineAlign
  /** 同一块里相邻两行基线的距离（中位数）；只有一行时不写。 */
  pitch?: number
  left?: number
  right?: number
  note?: string
}

export interface TryPageResult {
  ok: boolean
  /** 补完的档案没过 validateProfile 时的问题（这时不排）。 */
  problems?: ProfileProblem[]
  /** 写出的 PDF。 */
  pdf?: string
  pages?: number
  parts: TriedPart[]
  /** 按 generic-cn 补的默认项。 */
  filled: { id: string; part: PartName; prop: PropName; say: string }[]
  /** 排版时的注意事项（render 的 warnings）。 */
  warnings: string[]
  /** 每页量出来的行（同 measure-page 的输出）。 */
  measured?: MeasuredPage[]
  ms: number
}

const BOX_KEYS = ['页边距|上边距', '页边距|下边距', '正文|行距', '正文|数量'].map((x) => `${x}|0||`)

/** 交来的格式项加上 generic-cn 补的项。id 和交来的重了的补项改名（加 .default，.front 留在最后）。 */
export function fillFromGeneric(items: readonly FormatItem[]): { items: FormatItem[]; filled: FormatItem[] } {
  const keyOf = (it: FormatItem) => (it.pair && (it.prop === '段前' || it.prop === '段后') ? `gap|${it.pair.from}>${it.pair.to}|${it.level ?? 0}|${it.slot ?? ''}` : itemKeyOf(it))
  const have = new Set(items.map(keyOf))
  const ids = new Set(items.map((it) => it.id))
  const box = BOX_KEYS.some((k) => have.has(k))
  const skip = new Set<string>(box ? [BOX_KEYS[3]!, ...(have.has(BOX_KEYS[3]!) ? [BOX_KEYS[1]!] : [])] : [])
  const filled: FormatItem[] = []
  for (const it of genericCn.items) {
    const k = keyOf(it)
    if (have.has(k) || skip.has(k)) continue
    filled.push(ids.has(it.id) ? { ...structuredClone(it), id: it.id.replace(/(\.front)?$/, '.default$1') } : structuredClone(it))
  }
  return { items: [...items, ...filled], filled }
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)]! : undefined
}
const r2 = (x: number) => Math.round(x * 100) / 100

/**
 * 一块的对齐：只有一行就看这一行；多行时末行居中（measure-page 的规则）、其余每一行（满行也算）的中点都在版心中线 3pt 以内
 * 算居中；否则看除末行外的行（多数）。只看末行会把悬挂缩进的参考文献末行凑巧居中认成居中。
 */
function blockAlign(ls: readonly MeasuredLine[], column: { left: number; right: number }): LineAlign | undefined {
  if (ls.length <= 1) return ls[0]?.align
  const mid = (column.left + column.right) / 2
  if (ls.at(-1)!.align === 'center' && ls.every((l) => Math.abs((l.x0 + l.x1) / 2 - mid) <= 3)) return 'center'
  const body = ls.slice(0, -1)
  const count = new Map<LineAlign, number>()
  for (const l of body) count.set(l.align, (count.get(l.align) ?? 0) + 1)
  const top = [...count.entries()].sort((a, b) => b[1] - a[1])[0]![0]
  return top
}

/** 读交来的格式项：数组，或 {items: 数组}。 */
function itemsOf(input: unknown): FormatItem[] | undefined {
  if (Array.isArray(input)) return input as FormatItem[]
  const items = (input as { items?: unknown } | null)?.items
  return Array.isArray(items) ? (items as FormatItem[]) : undefined
}

export async function tryPage(input: unknown, opts: TryPageOptions): Promise<TryPageResult> {
  const t0 = Date.now()
  const parts = [...(opts.parts?.length ? opts.parts : TRY_DEFAULT_PARTS)]
  const bad = parts.filter((p) => !TRY_PARTS.includes(p))
  if (bad.length) throw new Error(`这些部位不能试排：${bad.join('、')}（能试排的：${TRY_PARTS.join('、')}）`)
  const given = itemsOf(input)
  if (!given) return { ok: false, problems: [{ message: '格式项文件要是格式项数组，或 {"items": [...]}' }], parts: [], filled: [], warnings: [], ms: Date.now() - t0 }
  const { items, filled } = fillFromGeneric(given)
  const filledOut = filled.map((it) => ({ id: it.id, part: it.part, prop: it.prop, say: it.say }))
  const profile: Profile = { id: 'try-page', name: '试排', version: '0', basis: '交来的格式项；缺的按 generic-cn 补', items }
  const problems = validateProfile(profile)
  if (problems.length) return { ok: false, problems, parts: [], filled: filledOut, warnings: [], ms: Date.now() - t0 }

  const blocks: Block[] = parts.map((p, i) => sampleBlock(p, `try-${i + 1}`, LONG.has(p)))
  const doc: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'try', blocks, footnotes: [] }] }
  let r: Awaited<ReturnType<typeof render>>
  try {
    r = await render(doc, profile, { fonts: opts.fonts, ...(opts.chrome ? { chrome: opts.chrome } : {}) })
  } catch (e) {
    // 档案过了校验、排的时候才发现的问题（缺排版必需的项、几何数值不成立……）
    return { ok: false, problems: [{ message: e instanceof Error ? e.message : String(e) }], parts: [], filled: filledOut, warnings: [], ms: Date.now() - t0 }
  }
  const outDir = opts.out ?? fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-try-page-'))
  fs.mkdirSync(outDir, { recursive: true })
  const pdfFile = path.join(outDir, 'try-page.pdf')
  fs.writeFileSync(pdfFile, r.pdf)

  const pages = await extractLines(r.pdf)
  const column = { left: r.spec.left, right: r.spec.paper.width - r.spec.right }
  const measured = pages.map((p) => measurePage(pages, p.page, { column }))
  const entries = new Map(r.map.map((e) => [e.id, e]))
  const out: TriedPart[] = []
  let prev: { page: number; last: number } | undefined
  parts.forEach((part, i) => {
    const id = `try-${i + 1}`
    const e = entries.get(id)
    const seg = e?.segments[0]
    if (!seg || !seg.baselines.length) {
      out.push({ part, id, lines: [], note: part === '图' ? '图没有文字行，不量' : '这一块在 PDF 里没有认出来' })
      prev = undefined
      return
    }
    const m = measured.find((x) => x.page === seg.page)!
    const within = (l: MeasuredLine) => seg.baselines.some((b) => Math.abs(b - l.baseline) <= 0.3) && l.x1 >= seg.x0 - 1 && l.x0 <= seg.x1 + 1
    const ls = m.lines.filter(within)
    const atTop = !!ls[0] && ls[0].n === 1
    // 表内文字的第一行是表头（表头加粗看 表格/加粗），字号字体取表体的最后一行
    const first = part === '表内文字' ? ls.at(-1) : ls[0]
    const pitch = ls.length >= 2 ? median(seg.baselines.slice(1).map((b, k) => b - seg.baselines[k]!)) : undefined
    const align = blockAlign(ls, column)
    const notes: string[] = []
    if (!ls.length) notes.push(part === '图' ? '图没有文字行，只有和上一块的距离' : '这一块的行在 PDF 里没有认出来')
    else if (!atTop) notes.push('不在页首，没有位置')
    if (part === '表内文字' && ls.length) notes.push('字号字体取表体的行，表头行另看 lines 的第一行')
    if (e!.segments.length > 1) notes.push(`跨了 ${e!.segments.length} 页，只量第 ${seg.page} 页上的部分`)
    out.push({
      part,
      id,
      page: seg.page,
      lines: ls.map((l) => l.n),
      ...(atTop ? { position: r2(seg.baselines[0]!) } : {}),
      ...(prev && prev.page === seg.page ? { gapBefore: r2(seg.baselines[0]! - prev.last) } : {}),
      ...(first ? { size: first.size, font: first.font, ...(first.family ? { family: first.family } : {}), ...(first.cjk ? { cjk: first.cjk } : {}), ...(first.latin ? { latin: first.latin } : {}), bold: first.bold } : {}),
      ...(align ? { align } : {}),
      ...(pitch !== undefined ? { pitch: r2(pitch) } : {}),
      ...(ls.length ? { left: Math.min(...ls.map((l) => l.x0)), right: Math.max(...ls.map((l) => l.x1)) } : {}),
      ...(notes.length ? { note: notes.join('；') } : {}),
    })
    const last = e!.segments.at(-1)!
    prev = { page: last.page, last: last.baselines.at(-1)! }
  })
  return { ok: true, pdf: pdfFile, pages: pages.length, parts: out, filled: filledOut, warnings: r.warnings, measured, ms: Date.now() - t0 }
}

/** 补了哪些默认项：只列试排的这几个部位和页面（纸张、页边距、全文）的，其余报条数（--json 的 filled 里全有）。 */
function filledSay(r: TryPageResult): string {
  const tried = new Set<string>([...r.parts.map((p) => p.part), '纸张', '页边距', '全文'])
  const shown = r.filled.filter((x) => tried.has(x.part))
  const rest = r.filled.length - shown.length
  return `按 generic-cn 补的默认项 ${r.filled.length} 条${shown.length ? `，和这几个部位有关的：${shown.map((x) => `${x.id}（${x.part}/${x.prop} ${x.say}）`).join('、')}` : ''}${rest ? `；别的部位 ${rest} 条（--json 的 filled）` : ''}`
}

/** 给人看的结果。 */
export function tryPageText(r: TryPageResult): string {
  if (!r.ok)
    return [
      `没排：格式项有问题（${r.problems?.length ?? 0} 处）`,
      ...(r.problems ?? []).map((p) => `- ${p.id ? `${p.id}：` : ''}${p.message}`),
      ...(r.filled.length ? [`（按 generic-cn 补了 ${r.filled.length} 条默认项，补的项也在上面一起校验）`] : []),
    ].join('\n')
  return [
    `已排出 ${r.pdf}：${r.pages} 页（${(r.ms / 1000).toFixed(1)}s）。行号同 nlfm measure-page ${r.pdf} --page <页>`,
    filledSay(r),
    '部位\t页\t行号\t位置(页首基线)\t距上一块\t字号\t字体\t加粗\t对齐\t行距\t左–右',
    ...r.parts.map((p) =>
      [
        p.part,
        p.page ?? '—',
        p.lines.length ? `${p.lines[0]}–${p.lines.at(-1)}` : '—',
        p.position ?? '—',
        p.gapBefore ?? '—',
        p.size !== undefined ? `${p.size}pt` : '—',
        p.font ? fontSay(p as { font: string }) : '—',
        p.bold === undefined ? '—' : p.bold ? '加粗' : '不加粗',
        p.align ? ALIGN_SAY[p.align] : '—',
        p.pitch ?? '—',
        p.left !== undefined ? `${p.left}–${p.right}` : '—',
      ].join('\t') + (p.note ? `\t（${p.note}）` : ''),
    ),
    ...r.warnings.map((w) => `注意：${w}`),
  ].join('\n')
}
