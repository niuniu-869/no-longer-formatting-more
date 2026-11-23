// 脚注：排在标记所在那一页的页底（规格见 footnote-spec.ts）。另外两处正文流的对照（公式的字、脚注）也从这里走：alignBody。
//
// 浏览器不会排脚注，所以分三步：
//   1. 量每条脚注排出来有几行：每条单独排一页（同时校准脚注区的位置：最后一行脚注的基线落在“脚注/下边距”）。
//   2. 排正文，从 PDF 里找出每个标记落在哪一页的哪一行，按页编序号（序号填回标记再排）。
//      一页上的脚注占 行数 × 脚注行距；正文末行基线要比第一条脚注首行基线高出“正文>脚注”的距离。
//      放不下时，在这一页能留住的最后一行之后强制分页：段落从下一行起拆成两段，表格从下一行所在的那一行表格之前分页，
//      标题、表名、单位行跟着下一块走；再排一遍。每一遍只动每一段（另起页的部分各是一段，互不影响）里第一个放不下的页，
//      这一页之前的版面不再变，所以一定会停；最多排 MAX_PASSES 遍。
//   3. 脚注按页排成一份叠加层（每页一节，脚注从页底往上排），叠到正文 PDF 上，再按第一条脚注的位置画脚注线。
// 正文里的标记占位见 flow.ts（<sup class="fnm" data-fn="脚注 id">，序号空着）。
//
// 对照（alignBody）：成品上脚注线以下的行认作脚注，按脚注的文字另外对照；正文里的标记、脚注前的序号先从行里拿掉
// （按字号和“是上标”认，只拿编号格式的字）。公式的字先拿出来再认回公式（blocks/equation.ts）。

import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { PDFDocument, rgb } from 'pdf-lib'
import type { FontTable } from '../fonts.ts'
import { normText } from '../model.ts'
import type { Line, PageLines, Run } from '../measure/index.ts'
import { extractLines } from '../measure/index.ts'
import type { Rule } from '../measure/graphics.ts'
import type { PartName } from '../profile.ts'
import { alignFlow, type AlignResult } from './align.ts'
import { attachMath, mathFont, takeMath } from './blocks/equation.ts'
import type { PageImage } from './blocks/figure.ts'
import { estimateBaseline, U } from './css.ts'
import { esc, type FlowItem, partClass, startsPage, UnsupportedError } from './flow.ts'
import { type FootSpec, footLabel } from './footnote-spec.ts'
import type { LayoutSpec } from './layout.ts'
import { Faces } from './page/faces.ts'
import { shrinkToPaper } from './pdf.ts'
import { printFlow, type PrintJob, type StyledItem } from './pipeline.ts'

const MAX_PASSES = 30
/** 标题、表名、单位行不留在页底：分页点在它们后面时，挪到它们前面。 */
const KEEP_NEXT: ReadonlySet<PartName> = new Set(['一级标题', '二级标题', '三级标题', '四级标题', '表题', '表格'])
const MARK_RE = /<sup class="fnm" data-fn="([^"]*)"><\/sup>/g

type Printed = Awaited<ReturnType<typeof printFlow>>

export interface FootReport {
  /** 正文排了几遍。 */
  passes: number
  /** 脚注区位置的校准排了几遍。 */
  sheetRounds: number
  /** 排脚注总共用了多少毫秒（不含没有脚注时的那一遍）。 */
  ms: number
  /** 有脚注的页：页号（这一段 PDF 里的）、脚注 id、序号、脚注行数、第一条脚注首行的基线、脚注线的上沿。 */
  pages: { page: number; notes: string[]; labels: string[]; lines: number; first: number; rule: number }[]
}

export type BodyPrint = Printed & { warnings: string[]; footnotes?: FootReport }

/** 排正文流：没有脚注时就是 printFlow；有脚注时按上面的三步排，返回叠好脚注的 PDF。 */
export async function printBody(job: PrintJob): Promise<BodyPrint> {
  const warnings = equationWarnings(job.items, job.fonts)
  const stripped = job.items.filter((it) => it.leadingWhitespaceStripped).length
  if (stripped) {
    const body = job.spec.styles.get('正文')
    const chars = body && body.size > 0 ? Math.round(body.indent / body.size) : 0
    warnings.push(`原稿有 ${stripped} 段用空格缩进，已改成首行缩进 ${chars} 字符`)
  }
  const notes = job.items.filter((it) => it.foot)
  const body = job.items.filter((it) => !it.foot)
  const refs: { k: number; note: string }[] = []
  body.forEach((it, k) => {
    for (const m of it.inner.matchAll(MARK_RE)) refs.push({ k, note: m[1]! })
  })
  if (!notes.length && !refs.length) return { ...(await printFlow(job)), warnings }
  const spec = job.spec
  const fs = spec.footnote
  if (!fs) throw new UnsupportedError('文档里有脚注，排版规格里却没有脚注（resolveLayout 的部位要有“脚注”）')
  const t0 = Date.now()
  const byId = new Map(notes.map((n) => [esc(n.id), n]))
  const lost = [...new Set(refs.filter((r) => !byId.has(r.note)).map((r) => r.note))]
  if (lost.length) warnings.push(`这些脚注标记找不到脚注：${lost.join('、')}`)
  const orphan = notes.filter((n) => !refs.some((r) => r.note === esc(n.id)))
  if (orphan.length) warnings.push(`这些脚注正文里没有标记，排不进页底：${orphan.map((n) => n.id).join('、')}`)

  // 1. 每条脚注几行；脚注区的位置
  const placed = notes.filter((n) => !orphan.includes(n))
  const sheet = placed.length ? await noteSheet(job, fs, placed) : { lines: new Map<string, number>(), bottom: 0, rounds: 0 }

  // 2. 排正文，必要时提前分页
  const cuts: Cuts = { before: new Set(), rows: new Map(), splits: new Map() }
  const failed = new Set<string>()
  const startOf = partStarts(body, spec)
  let labels = refs.map(() => footLabel(fs.format, 1))
  let passes = 0
  let r!: Printed
  let at: Mark[] = []
  let used: string[] = []
  for (;;) {
    passes++
    used = labels
    const items = applyCuts(body, cuts, labels)
    r = await printFlow({
      ...job,
      items,
      name: `${job.name}-fn${passes}`,
      breakBefore: new Set([...(job.breakBefore ?? []), ...[...cuts.before].map((k) => body[k]!.id)]),
      extraCss: [job.extraCss, footCss(spec)].filter(Boolean).join('\n'),
    })
    const pre = prepare(r.pages, spec, false)
    if (pre.marks.length !== refs.length) throw new Error(`脚注标记在 PDF 里认出 ${pre.marks.length} 个，正文里有 ${refs.length} 个（多半是标记的字体缺字）`)
    at = pre.marks
    labels = labelsFor(refs, at, fs, startOf)
    const m = takeMath(items, pre.body)
    const pages = m?.pages ?? pre.body
    const al = alignFlow(items.map(mathLabelOnly), pages, r.images)
    const moved = planCuts({ items, body, refs, at, pages, al, fs, spec, job, sheet: sheet.lines, cuts, failed, warnings })
    const same = labels.every((l, j) => l === used[j])
    if (!moved && same) break
    if (passes >= MAX_PASSES) {
      warnings.push(`脚注排了 ${passes} 遍还没排定，最后一遍的版面可能有脚注放不下或序号不对`)
      break
    }
  }

  // 3. 叠脚注、画脚注线
  const pageOf = new Map<string, number>()
  refs.forEach((ref, j) => {
    if (byId.has(ref.note) && !pageOf.has(ref.note)) pageOf.set(ref.note, at[j]!.page)
  })
  const labelOf = new Map<string, string>()
  refs.forEach((ref, j) => {
    if (!labelOf.has(ref.note)) labelOf.set(ref.note, used[j]!)
  })
  const pagesWith = [...new Set(pageOf.values())].sort((a, b) => a - b)
  const sections = pagesWith.map((page) => ({
    page,
    notes: [...pageOf.entries()].filter(([, p]) => p === page).map(([id]) => ({ item: byId.get(id)!, label: labelOf.get(id)! })),
  }))
  const report: FootReport = { passes, sheetRounds: sheet.rounds, ms: 0, pages: [] }
  if (!sections.length) return { ...r, warnings, footnotes: { ...report, ms: Date.now() - t0 } }
  const ov = await printNotes(job, fs, sections.map((s) => s.notes), sheet.bottom, `${job.name}-fnlayer`)
  const final = prepare(r.pages, spec, false)
  const doc = await PDFDocument.load(r.pdf)
  const emb = await doc.embedPdf(ov.pdf, sections.map((_, i) => i))
  const out = doc.getPages()
  sections.forEach((s, i) => {
    const lines = ov.pages[i]!.lines
    const first = lines[0]?.baseline ?? fs.bottom
    const last = lines.at(-1)?.baseline ?? fs.bottom
    const want = s.notes.reduce((n, x) => n + (sheet.lines.get(x.item.id) ?? 1), 0)
    if (lines.length !== want) warnings.push(`第 ${s.page} 页的脚注排出来 ${lines.length} 行，量的时候是 ${want} 行`)
    if (Math.abs(last - fs.bottom) > 0.05) warnings.push(`第 ${s.page} 页最后一行脚注的基线在 ${last}，应在 ${fs.bottom}`)
    const bodyLast = Math.max(-Infinity, ...(final.body[s.page - 1]?.lines ?? []).map((l) => l.baseline))
    if (bodyLast + fs.clear > first + 0.05) warnings.push(`第 ${s.page} 页的脚注太长，和正文挨得太近（正文末行 ${bodyLast}，脚注首行 ${first}）`)
    const page = out[s.page - 1]!
    page.drawPage(emb[i]!)
    // 保护不至于压到上移的脚注序号上沿
    const safeAbove = Math.max(fs.rule.above, fs.num.raise + fs.num.size * 0.85 + 1.5)
    const ruleAbove = fs.rule.above >= fs.num.raise + fs.num.size * 0.7 ? fs.rule.above : safeAbove
    const top = Math.round((first - ruleAbove) * 1000) / 1000
    // pdf-lib 的 y 从纸张下沿往上量
    page.drawRectangle({ x: spec.left, y: spec.paper.height - top - fs.rule.thickness, width: fs.rule.length, height: fs.rule.thickness, color: rgb(0, 0, 0) })
    report.pages.push({ page: s.page, notes: s.notes.map((x) => x.item.id), labels: s.notes.map((x) => x.label), lines: lines.length, first, rule: top })
  })
  doc.setProducer('nlfm-engine')
  doc.setCreator('nlfm-engine')
  const pdf = await doc.save()
  report.ms = Date.now() - t0
  return { html: r.html, pdf, pages: await extractLines(pdf), images: r.images, warnings, footnotes: report }
}

/**
 * 正文流的对照：没有公式、脚注时就是 alignFlow。有的话先把公式的字、脚注标记、脚注（脚注线以下的行）分出来，
 * 正文和脚注各自对照，再把公式的字认回公式。entries 和 items 一一对应。
 */
export function alignBody(items: readonly FlowItem[], pages: readonly PageLines[], images: readonly PageImage[], spec: LayoutSpec): AlignResult {
  const foot = items.some((it) => it.foot)
  const marks = items.some((it) => !it.foot && it.inner.includes('class="fnm"'))
  if (!foot && !marks && !items.some((it) => it.math)) return alignFlow(items, pages, images)
  const pre = foot || marks ? prepare(pages, spec, foot) : { body: [...pages], foot: [], marks: [] }
  const bi: number[] = []
  const fi: number[] = []
  items.forEach((it, k) => (it.foot ? fi : bi).push(k))
  const bItems = bi.map((k) => mathLabelOnly(items[k]!))
  const m = takeMath(bItems, pre.body)
  const a = alignFlow(bItems, m?.pages ?? pre.body, images)
  const missing = [...a.missing]
  const unmatched = [...a.unmatched]
  if (m) attachMath(bItems, m.rows, a.entries, missing, unmatched)
  const f = fi.length ? alignFlow(fi.map((k) => items[k]!), pre.foot) : undefined
  if (!f) for (const pg of pre.foot) for (const l of pg.lines) unmatched.push({ page: l.page, baseline: l.baseline, text: l.text })
  const entries: AlignResult['entries'] = new Array(items.length)
  bi.forEach((k, i) => (entries[k] = a.entries[i]!))
  fi.forEach((k, i) => (entries[k] = f!.entries[i]!))
  if (f) {
    unmatched.push(...f.unmatched)
    missing.push(...f.missing)
  }
  const notdef = [...a.notdef, ...(f?.notdef ?? [])]
  return { entries, unmatched, missing, repeats: a.repeats, missingBoxes: a.missingBoxes, notdef, ok: !unmatched.length && !missing.length && !a.missingBoxes.length && !notdef.length }
}

/** 用 MathML 排的公式，PDF 里按文字认的只有编号（公式的字另外认，见 attachMath）。 */
function mathLabelOnly(it: FlowItem): FlowItem {
  if (!it.math) return it
  return { ...it, texts: it.math.label ? [{ id: it.texts[0]?.id ?? it.id, text: it.math.label }] : [] }
}

/** 公式要提醒的事：按文字排的公式，字体表里没有数学字体。 */
export function equationWarnings(items: readonly FlowItem[], fonts: FontTable): string[] {
  const out: string[] = []
  for (const it of items) {
    if (it.part !== '公式' || it.math) continue
    const why = /data-why="([^"]*)"/.exec(it.inner)?.[1]
    out.push(`公式 ${it.id} 按文字排${why ? `：${why}` : ''}`)
  }
  if (items.some((it) => it.math) && !mathFont(fonts)) out.push('字体表里没有数学字体（如 STIX Two Math），公式用浏览器自带的数学字体排')
  return out
}

// ---------------------------------------------------------------- 从 PDF 的行里分出标记、脚注

interface Mark {
  page: number
  /** 标记所在行的基线。 */
  baseline: number
  x: number
}

/**
 * 脚注编号是排版器按档案生成的，不在 Doc 的文字单元里。
 *
 * 不要只看档案示例里的一个字：footLabel() 对带圈数字会继续生成 ㉑…㊿，
 * 再往后按渲染器的实现生成 (51)。同样，`[1]`、`注1`、`*` 等写法都要
 * 认成同一套编号，而不是把脚注正文里原本就有的数字放过去。
 */
function generatedLabelTest(format: string): (text: string) => boolean {
  const lit = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const one = format.includes('①')
    ? lit(format).replace('①', '(?:[\\u2460-\\u2473\\u3251-\\u325f\\u32b1-\\u32bf]|\\(\\d+\\))')
    : format.includes('1')
      ? lit(format).replace('1', '\\d+')
      : `${lit(format)}\\d+`
  const re = new RegExp(`^(?:${one})$`)
  return (text) => re.test(normText(text))
}

/** 一种序号（正文里的标记，或脚注前的序号）：字号对得上、字是档案生成的编号。 */
function numberTest(fs: FootSpec, size: number, script: Run['script'] | undefined = 'super'): (r: Run) => boolean {
  const label = generatedLabelTest(fs.format)
  return (r) => (script === undefined || r.script === script) && Math.abs(r.size - size) <= 0.3 && label(r.text)
}

/**
 * 脚注编号有时和后面的空格一起被 PDF 量具读成普通基线（尤其是 ①）。
 * 只从脚注行最左端、且后面确实有分隔空白的编号前缀中剥掉生成字，
 * 这样脚注正文原本写的“①”“注1”等仍会进入文字核对。
 */
function stripFootnoteNumber(l: Line, fs: FootSpec, left: number): Line | undefined {
  const label = generatedLabelTest(fs.format)
  const first = l.runs.findIndex((r) => !r.space && r.text.trim())
  if (first < 0) return l
  const head = l.runs[first]!
  if (Math.abs(head.x0 - left) > 2) return l
  const remove = new Set<number>()
  let got = ''
  let sawGap = false
  for (let i = first; i < l.runs.length; i++) {
    const r = l.runs[i]!
    if (r.space) {
      sawGap = true
      if (label(got)) break
      continue
    }
    if (Math.abs(r.size - fs.num.size) > 0.3) break
    got += r.text
    remove.add(i)
    if (label(got)) {
      const next = l.runs.slice(i + 1).find((x) => !x.space && x.text.trim())
      // 编号和正文分得开：中间有空白、隔开了半个字，或者紧挨着但字号不同（编号按 fs.num.size 排、正文按脚注字号排，
      // 编号和文字之间的距离是 0 时也认得出编号到哪为止；P13：分隔符取 0 的档案，脚注编号整行没剥掉，正文核对对不上）
      const separated = sawGap || !next || next.x0 - r.x1 > 0.5 * fs.num.size || Math.abs(next.size - fs.num.size) > 0.3
      if (!separated) return l
      break
    }
  }
  if (!label(got)) return l
  // 只移除编号本身；后面的空白保留不影响 normText，也能保持量测坐标。
  const runs = l.runs.filter((_, i) => !remove.has(i))
  if (!runs.some((r) => !r.space && r.text.trim())) return undefined
  return { ...l, text: runs.map((r) => r.text).join(''), runs }
}

/** 脚注线：粗细、长度对得上，从版心左边起；一页有几条取最下面的。 */
function separator(pg: PageLines, spec: LayoutSpec): Rule | undefined {
  const fs = spec.footnote!
  return (pg.rules ?? [])
    .filter((r) => Math.abs(r.thickness - fs.rule.thickness) <= 0.15 && Math.abs(r.x1 - r.x0 - fs.rule.length) <= 1 && Math.abs(r.x0 - spec.left) <= 1)
    .sort((a, b) => b.top - a.top)[0]
}

function strip(l: Line, test: (r: Run) => boolean, found?: (r: Run) => void): Line | undefined {
  if (!l.runs.some(test)) return l
  const runs = l.runs.filter((r) => {
    if (!test(r)) return true
    found?.(r)
    return false
  })
  if (!runs.some((r) => !r.space && r.text.trim())) return undefined
  return { ...l, text: runs.map((r) => r.text).join(''), runs }
}

/** 每页分成正文的行（拿掉标记）和脚注的行（脚注线以下，拿掉序号）；记下标记的位置（按阅读顺序）。 */
function prepare(pages: readonly PageLines[], spec: LayoutSpec, withFoot: boolean): { body: PageLines[]; foot: PageLines[]; marks: Mark[] } {
  const fs = spec.footnote
  if (!fs) return { body: [...pages], foot: [], marks: [] }
  const isMark = numberTest(fs, fs.mark.size)
  const marks: Mark[] = []
  const body: PageLines[] = []
  const foot: PageLines[] = []
  for (const pg of pages) {
    const sep = withFoot ? separator(pg, spec) : undefined
    const b: Line[] = []
    const f: Line[] = []
    for (const l of pg.lines) {
      if (sep && l.baseline > sep.top) {
        const x = stripFootnoteNumber(l, fs, spec.left + fs.indent)
        if (x) f.push(x)
        continue
      }
      const x = strip(l, isMark, (r) => marks.push({ page: pg.page, baseline: l.baseline, x: r.x0 }))
      if (x) b.push(x)
    }
    body.push({ ...pg, lines: b })
    foot.push({ ...pg, lines: f })
  }
  return { body, foot, marks }
}

// ---------------------------------------------------------------- 序号

/** 每个部分从哪个正文项开始（另起页的部位开头），按章编号时用。 */
function partStarts(body: readonly FlowItem[], spec: LayoutSpec): number[] {
  const out: number[] = []
  let n = 0
  body.forEach((it, k) => {
    if (k > 0 && startsPage(it, spec)) n++
    out.push(n)
  })
  return out
}

/** 按标记所在的页（或部分、全文）编序号。同一条脚注在同一个范围里再次引用，用同一个序号。 */
function labelsFor(refs: readonly { k: number; note: string }[], at: readonly Mark[], fs: FootSpec, partOf: readonly number[]): string[] {
  const count = new Map<string, number>()
  const seen = new Map<string, string>()
  return refs.map((ref, j) => {
    const scope = fs.restart === 'page' ? `p${at[j]!.page}` : fs.restart === 'part' ? `s${partOf[ref.k]}` : 'doc'
    const key = `${scope}|${ref.note}`
    const had = seen.get(key)
    if (had) return had
    const n = (count.get(scope) ?? 0) + 1
    count.set(scope, n)
    const l = footLabel(fs.format, n)
    seen.set(key, l)
    return l
  })
}

// ---------------------------------------------------------------- 提前分页

interface Cuts {
  /** 在这些正文项（下标）之前分页。 */
  before: Set<number>
  /** 表格（下标）在这些行之前分页。 */
  rows: Map<number, Set<number>>
  /** 段落（下标）从第 off 个字（去空白、不算标记）起拆开，拆点之前有 refs 个标记。 */
  splits: Map<number, { off: number; refs: number }[]>
}

/** 正文的一行（或一张图）：哪一项、是这一项的第几行、前面有多少字；表格还有它在第几行表格里。 */
interface LineRec {
  page: number
  y: number
  k: number
  idx: number
  off: number
  row?: number
  /** 跨页重复的表头。 */
  rep?: true
}

function lineTable(items: readonly FlowItem[], pages: readonly PageLines[], al: AlignResult): Map<number, LineRec[]> {
  const len = new Map<string, number>()
  for (const pg of pages) for (const l of pg.lines) len.set(`${pg.page}@${l.baseline}`, normText(l.text).length)
  const reps = new Set(al.repeats.map((x) => `${x.page}@${x.baseline}`))
  const out = new Map<number, LineRec[]>()
  const add = (x: LineRec) => {
    const a = out.get(x.page) ?? []
    a.push(x)
    out.set(x.page, a)
  }
  items.forEach((it, k) => {
    const e = al.entries[k]
    if (!e) return
    if (it.box) {
      for (const s of e.segments) add({ page: s.page, y: s.baselines.at(-1)!, k, idx: 0, off: 0 })
      return
    }
    const rowLen = it.grid?.rows.map((row) => row.reduce((n, i) => n + normText(it.texts[i]!.text).length, 0))
    let idx = 0
    let off = 0
    let r = 0
    let used = 0
    const skipEmpty = () => {
      while (rowLen && r < rowLen.length && rowLen[r] === 0) r++
    }
    skipEmpty()
    for (const s of e.segments)
      for (const y of s.baselines) {
        const key = `${s.page}@${y}`
        const n = len.get(key) ?? 0
        if (rowLen && reps.has(key)) add({ page: s.page, y, k, idx: idx++, off, rep: true })
        else if (rowLen) {
          add({ page: s.page, y, k, idx: idx++, off, row: r })
          used += n
          while (r < rowLen.length && used >= rowLen[r]!) {
            used -= rowLen[r]!
            r++
            skipEmpty()
          }
        } else add({ page: s.page, y, k, idx: idx++, off })
        off += n
      }
  })
  for (const a of out.values()) a.sort((p, q) => p.y - q.y)
  return out
}

interface PlanCtx {
  items: readonly FlowItem[]
  body: readonly FlowItem[]
  refs: readonly { k: number; note: string }[]
  at: readonly Mark[]
  pages: readonly PageLines[]
  al: AlignResult
  fs: FootSpec
  spec: LayoutSpec
  job: PrintJob
  sheet: ReadonlyMap<string, number>
  cuts: Cuts
  failed: Set<string>
  warnings: string[]
}

/** 找每一段里第一个放不下脚注的页，加一个分页点。加了返回 true。 */
function planCuts(c: PlanCtx): boolean {
  const { fs, refs, at } = c
  const table = lineTable(c.items, c.pages, c.al)
  const notesOf = (page: number, upTo: number) => {
    const ids = new Set<string>()
    refs.forEach((ref, j) => {
      if (at[j]!.page === page && at[j]!.baseline <= upTo + 0.01 && c.sheet.has(unesc(ref.note))) ids.add(unesc(ref.note))
    })
    return [...ids]
  }
  // 脚注已经在前面的页上出现过的，不再算（同一条脚注引用两次）
  const firstPage = new Map<string, number>()
  refs.forEach((ref, j) => {
    if (!firstPage.has(ref.note)) firstPage.set(ref.note, at[j]!.page)
  })
  let moved = false
  let done = false
  for (const page of [...table.keys()].sort((a, b) => a - b)) {
    const ls = table.get(page)!
    const head = ls[0]!
    const hi = c.items[head.k]!
    if (head.idx === 0 && (startsPage(hi, c.spec) || c.job.breakBefore?.has(hi.id))) done = false
    if (done) continue
    const fits = (n: number) => {
      const ids = notesOf(page, ls[n - 1]!.y).filter((id) => firstPage.get(esc(id)) === page)
      const T = ids.reduce((s, id) => s + c.sheet.get(id)!, 0)
      return T === 0 || ls[n - 1]!.y + fs.clear <= fs.bottom - (T - 1) * fs.pitch + 0.01
    }
    let n = ls.length
    while (n > 0 && !fits(n)) n--
    if (n === ls.length) continue
    // 已经知道放不下、也分不了的页，留着不动，接着看后面的页
    const key = `${page}:${n}:${ls[n]!.k}:${ls[n]!.idx}`
    if (c.failed.has(key)) continue
    done = true
    const cut = n > 0 ? cutAt(c, ls, n, table) : undefined
    if (!cut || !addCut(c.cuts, cut)) {
      c.failed.add(key)
      c.warnings.push(n === 0 ? `第 ${page} 页的脚注太长，这一页放不下` : `第 ${page} 页的脚注放不下，又找不到合适的分页点`)
      continue
    }
    moved = true
  }
  return moved
}

type Cut = { kind: 'before'; k: number } | { kind: 'row'; k: number; r: number } | { kind: 'split'; k: number; off: number; refs: number }

/** 在 ls[n] 之前分页（ls[0..n-1] 留在这一页）。 */
function cutAt(c: PlanCtx, ls: readonly LineRec[], n: number, table: Map<number, LineRec[]>): Cut | undefined {
  const rec = ls[n]!
  const it = c.items[rec.k]!
  const linesOf = (k: number) => [...table.values()].flat().filter((x) => x.k === k)
  const startedHere = linesOf(rec.k).some((x) => x.idx === 0 && x.page === rec.page)
  let cut: Cut
  if (rec.idx === 0) cut = { kind: 'before', k: rec.k }
  else if (it.grid) {
    if (rec.rep || rec.row === undefined) return undefined
    const rows = ls.filter((x) => x.k === rec.k && !x.rep && x.y < rec.y)
    if (startedHere && rec.row <= it.grid.header) cut = { kind: 'before', k: rec.k }
    else if (!rows.some((x) => x.row! < rec.row! && x.row! >= it.grid!.header)) {
      // 这一页上这张表在分页点之前只有表头：整张表挪走（表从这一页开始时），否则分不了
      if (!startedHere) return undefined
      cut = { kind: 'before', k: rec.k }
    } else cut = { kind: 'row', k: rec.k, r: rec.row }
  } else if (it.math || it.box) cut = { kind: 'before', k: rec.k }
  else if (startedHere && it.part !== '正文') cut = { kind: 'before', k: rec.k }
  else if (it.tag === 'p' || it.tag === 'li' || it.tag === 'div') {
    const refs = c.refs.filter((r, j) => r.k === rec.k && (c.at[j]!.page < rec.page || (c.at[j]!.page === rec.page && c.at[j]!.baseline < rec.y - 0.01))).length
    cut = { kind: 'split', k: rec.k, off: rec.off, refs }
  } else return undefined
  if (cut.kind === 'before') {
    let k = cut.k
    while (k > 0) {
      const prev = c.items[k - 1]!
      const last = linesOf(k - 1).at(-1)
      if (!prev.foot && KEEP_NEXT.has(prev.part) && last?.page === rec.page) k--
      else break
    }
    // 整页都挪走就没有意义了
    if (ls[0]!.k === k && ls[0]!.idx === 0) return undefined
    cut = { kind: 'before', k }
  }
  return cut
}

function addCut(cuts: Cuts, cut: Cut): boolean {
  if (cut.kind === 'before') {
    if (cuts.before.has(cut.k)) return false
    cuts.before.add(cut.k)
  } else if (cut.kind === 'row') {
    const s = cuts.rows.get(cut.k) ?? new Set<number>()
    if (s.has(cut.r)) return false
    s.add(cut.r)
    cuts.rows.set(cut.k, s)
  } else {
    const a = cuts.splits.get(cut.k) ?? []
    if (a.some((x) => x.off === cut.off)) return false
    a.push({ off: cut.off, refs: cut.refs })
    cuts.splits.set(cut.k, a)
  }
  return true
}

/** 按分页点和序号改正文项：标记填序号；表格的行加分页；段落拆成几段（外层换成 div）。 */
function applyCuts(body: readonly FlowItem[], cuts: Cuts, labels: readonly string[]): StyledItem[] {
  let j = 0
  return body.map((it, k) => {
    let inner = it.inner.replace(MARK_RE, (_, id: string) => `<sup class="fnm" data-fn="${id}">${esc(labels[j++] ?? '')}</sup>`)
    for (const r of cuts.rows.get(k) ?? []) inner = inner.replace(`<tr data-r="${r}">`, `<tr data-r="${r}" class="fn-break">`)
    const sp = cuts.splits.get(k)
    if (!sp?.length) return { ...it, inner }
    return { ...it, tag: it.tag === 'p' ? 'div' : it.tag, inner: splitInner(inner, sp) }
  })
}

const VOID = new Set(['br', 'img', 'wbr', 'hr', 'col'])

/**
 * 把一段的 HTML 从几个位置拆开，每段放进一个 div：除最后一段，末行和段中的行一样排（fn-j）；除第一段，另起一页、
 * 首行不缩进（fn-c）。位置按字数（去空白，不算脚注标记）和前面的标记数给；拆点处没关的行内标签先关上、再在下一段重新打开。
 */
export function splitInner(html: string, cuts: readonly { off: number; refs: number }[]): string {
  const todo = [...cuts].sort((a, b) => a.off - b.off || a.refs - b.refs)
  const parts: string[] = []
  const stack: { name: string; raw: string }[] = []
  let cur = ''
  let count = 0
  let refs = 0
  let inMark = false
  let ci = 0
  const at = () => {
    while (ci < todo.length && count >= todo[ci]!.off && refs >= todo[ci]!.refs) {
      cur += stack
        .map((x) => `</${x.name}>`)
        .reverse()
        .join('')
      parts.push(cur)
      cur = stack.map((x) => x.raw).join('')
      ci++
    }
  }
  for (const m of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)[^>]*>|&#?[\w]+;|[\s\S]/g)) {
    const tok = m[0]
    if (m[2]) {
      const name = m[2].toLowerCase()
      if (!m[1] && name === 'sup' && tok.includes('class="fnm"')) {
        at()
        refs++
        inMark = true
      } else if (m[1] && name === 'sup' && inMark) inMark = false
      else if (!m[1] && !VOID.has(name) && !tok.endsWith('/>')) stack.push({ name, raw: tok })
      else if (m[1]) {
        const i = stack.map((x) => x.name).lastIndexOf(name)
        if (i >= 0) stack.splice(i, 1)
      }
      cur += tok
      continue
    }
    const n = inMark ? 0 : normText(decode(tok)).length
    if (n) at()
    cur += tok
    count += n
  }
  parts.push(cur)
  return parts.map((p, i) => `<div class="${[i > 0 ? 'fn-c' : '', i < parts.length - 1 ? 'fn-j' : ''].filter(Boolean).join(' ')}">${p}</div>`).join('')
}

function decode(tok: string): string {
  if (tok.length < 3 || tok[0] !== '&') return tok
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  const e = tok.slice(1, -1)
  if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)))
  return named[e] ?? tok
}

function unesc(s: string): string {
  return s.replace(/&(amp|lt|gt|quot);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"' })[e]!)
}

/** 正文里的标记、拆开的段落、表格里的分页。 */
function footCss(spec: LayoutSpec): string {
  const fs = spec.footnote!
  const px = (v: number) => `${Math.round(v * U * 1000) / 1000}px`
  const out = [
    `sup.fnm{font-size:${px(fs.mark.size)};line-height:0;vertical-align:${px(fs.mark.raise)}}`,
    '.fn-j,.fn-c{margin:0;padding:0;border:0}',
    '.fn-c{text-indent:0!important;break-before:page}',
    'tr.fn-break{break-before:page}',
  ]
  // 拆开的前一段：末行在原来是段中的行，两端对齐的部位照样撑满
  for (const [part, s] of spec.styles) if (s.align === 'justify') out.push(`.${partClass(part)}>.fn-j{text-align-last:justify}`)
  return out.join('\n')
}

// ---------------------------------------------------------------- 脚注区

/** 每条脚注单独排一页：量行数，校准脚注区的位置（最后一行的基线落在 fs.bottom）。位置按版式缓存。 */
const sheetCache = new Map<string, number>()

async function noteSheet(job: PrintJob, fs: FootSpec, notes: readonly FlowItem[]): Promise<{ lines: Map<string, number>; bottom: number; rounds: number }> {
  const key = JSON.stringify({ fs, paper: job.spec.paper, left: job.params.left, right: job.params.right, fonts: job.fonts, chrome: job.printer.version })
  const H = job.spec.paper.height * U
  const L = Math.round(fs.pitch * U * 2) / 2
  let bottom = sheetCache.get(key) ?? Math.round(H - 2 - (fs.bottom * U + L - estimateBaseline(L, fs.size * U)))
  let rounds = 0
  let pages: PageLines[] = []
  while (rounds < 6) {
    rounds++
    pages = (await printNotes(job, fs, notes.map((item) => [{ item, label: footLabel(fs.format, 1) }]), bottom, `${job.name}-fnsheet${rounds}`)).pages
    const last = pages[0]?.lines.at(-1)?.baseline
    if (last === undefined) break
    const fix = Math.round((last - fs.bottom) * U)
    if (fix === 0) break
    bottom += fix
  }
  sheetCache.set(key, bottom)
  return { lines: new Map(notes.map((n, i) => [n.id, Math.max(1, pages[i]?.lines.length ?? 1)])), bottom, rounds }
}

/** 排脚注区：每节一页，脚注从页底往上排（区的下沿离页底 bottom px）。 */
async function printNotes(job: PrintJob, fs: FootSpec, sections: readonly { item: FlowItem; label: string }[][], bottom: number, name: string): Promise<{ pdf: Uint8Array; pages: PageLines[] }> {
  const spec = job.spec
  const W = spec.paper.width * U
  const H = spec.paper.height * U
  const px = (v: number) => `${Math.round(v * 1000) / 1000}px`
  const faces = new Faces(job.fonts, 'nff')
  const family = faces.stack(fs.cjk, fs.latin)
  const css = [
    `@page{size:${px(W)} ${px(H)};margin:0}`,
    'html,body{margin:0;padding:0}',
    'body{font-variant-ligatures:none;font-kerning:none;text-spacing-trim:space-all;text-autospace:no-autospace;font-synthesis:weight style;orphans:1;widows:1;overflow-wrap:break-word}',
    `section{position:relative;width:${px(W)};height:${px(H - 2)};overflow:hidden;break-after:page}`,
    'section:last-child{break-after:auto}',
    `.fa{position:absolute;left:${px(job.params.left)};width:${px(W - job.params.left - job.params.right)};bottom:${px(bottom)}}`,
    `.fn{margin:0;padding:0;font-family:${family};font-size:${px(fs.size * U)};line-height:${px(Math.round(fs.pitch * U * 2) / 2)};font-weight:400;font-style:normal;text-align:${fs.align};text-indent:${px(fs.indent * U)}}`,
    `.fnl{font-size:${px(fs.num.size * U)};line-height:0;vertical-align:${px(fs.num.raise * U)}}`,
    `.fns{display:inline-block;width:${px(fs.labelGap * U)}}`,
    'b{font-weight:700} i{font-style:italic}',
    '.x-sup,.x-sub{font-size:0.667em;line-height:0}.x-sup{vertical-align:super}.x-sub{vertical-align:sub}',
    `.cite{font-size:${px(spec.cite.size * U)};line-height:0;${spec.cite.position !== 'inline' ? 'vertical-align:super' : ''}}`,
  ].join('\n')
  const body = sections
    .map((notes) => `<section><div class="fa">${notes.map((n) => `<p class="fn" data-id="${esc(n.item.id)}"><sup class="fnl">${esc(n.label)}</sup><span class="fns"></span>${n.item.inner}</p>`).join('')}</div></section>`)
    .join('\n')
  const html = `<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><style>\n${faces}\n${css}\n</style></head><body>\n${body}\n</body></html>\n`
  const file = path.join(job.workDir, `${name}.html`)
  writeFileSync(file, html)
  const pdf = await shrinkToPaper(await job.printer.print(file), spec.paper)
  return { pdf, pages: await extractLines(pdf) }
}
