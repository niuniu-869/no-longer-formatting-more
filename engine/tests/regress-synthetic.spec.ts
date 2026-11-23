// 回归：只用合成数据（自己编的文字，和任何论文、范文无关），只依赖字体目录 NLFM_FONTS。
// 打不开用户论文和范文的人跑测试时，靠这一组发现量测、检查、排版主链路的回归（2026-11-16 那一类）。
//
// 排一本合成的整本：目录；一章里有一到四级标题、三线表（一张跨页、两张同页、一张带分隔线）、图、两条同页的脚注、
// 独立公式；参考文献。上标引用放在四种位置：行首、行尾、单独成行、一页的第一行（排两遍：第一遍找出某页第一行
// 从长段落的哪个字起，第二遍把引用插在那里）。
// 断言：排版前后文字一致（引擎核对 + mutool 字袋）；四种位置的行，基线和字号取正文主体；带对照表检查全部通过、
// 该量的都量到；不带对照表的结论和带对照表一致（公式、脚注没有对照表按规定不量）；关键数值用 mutool 独立核对；
// 改掉档案的几个值正好这几项不通过；两端对齐每段除末行外每行都量。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkPdf, type CheckReport } from '../src/check/index.ts'
import { fontTableFromDir } from '../src/fonts.ts'
import { type Line, type PageLines } from '../src/measure/index.ts'
import { type Block, type Doc, type Inline, normText, type Table } from '../src/model.ts'
import { type Profile } from '../src/profile.ts'

import { typeset, type TypesetResult } from '../src/render/index.ts'
import { type MuBox, type MuLine, muLines, muShapes } from './helpers/blocks-mu.ts'
import { type MuChar, mutoolChars } from './helpers/mutool.ts'
import { synthDoc } from './helpers/regress-doc.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const FONTS = process.env.NLFM_FONTS
const TOL = 0.05
const PAPER_W = 595.276

// ---------------------------------------------------------------- 工具

const item = (r: CheckReport, id: string) => r.items.find((x) => x.id === id)!
const inkRuns = (l: Line) => l.runs.filter((r) => !r.space && r.text.trim())
/** 正文区的行（不含页眉、页码、脚注区）。 */
const bodyLines = (p: PageLines) => p.lines.filter((l) => l.baseline > 75 && l.baseline < 745)

function mutate(base: Profile, change: (id: string, c: Record<string, unknown>) => void): Profile {
  const p = structuredClone(base)
  for (const it of p.items) if (it.check) change(it.id, it.check as unknown as Record<string, unknown>)
  return p
}

/** 只要求对照表认块的项（公式、脚注）：没有对照表时按规定标“没量”。 */
const NEEDS_MAP = (id: string) => /^(eq\.|fn\.|gap\.(body-eq|eq-eq|eq-body|body-fn))/.test(id)

// ---------------------------------------------------------------- 测试

describe.skipIf(!HAS_BASE || (!FONTS))(baseTitle('回归：合成整本（表、图、参考文献、目录、脚注、公式、四级标题、四种位置的上标引用）'), () => {
  let dir: string
  let doc: Doc
  let r: TypesetResult
  let file: string
  let chars: MuChar[][]
  let mu: MuLine[][]
  let rules: MuBox[]
  let withMap: CheckReport
  let without: CheckReport
  /** 第二遍插引用的那一页。 */
  let firstLinePage = 0

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-regress-'))
    const fonts = fontTableFromDir(FONTS!)
    // 第一遍：找出长段落在哪一页从页首接着排，那一行从第几个字起
    const first = await typeset(synthDoc(dir), BASE, { fonts, workDir: dir })
    expect(first.text, '第一遍排版：前后文字就对不上').toEqual({ same: true, unmatched: [], missing: [], replacements: [] })
    const e = first.map.find((x) => x.id === 'p-long')!
    const seg = e.segments.find((s, i) => i > 0 && Math.abs(s.baselines[0]! - 88.1) < 0.2)!
    expect(seg, '长段落没有跨到下一页的页首').toBeTruthy()
    firstLinePage = seg.page
    let off = 0
    for (const s of e.segments) {
      if (s === seg) break
      for (const y of s.baselines) off += normText(first.pages[s.page - 1]!.lines.find((l) => l.baseline === y)!.text).length
    }
    doc = synthDoc(dir, off)
    r = await typeset(doc, BASE, { fonts, workDir: dir })
    file = path.join(dir, 'regress.pdf')
    fs.writeFileSync(file, r.pdf)
    chars = mutoolChars(file)
    mu = muLines(chars)
    rules = muShapes(file, chars.length).rules
    withMap = await checkPdf(r.pdf, BASE, { map: r.map })
    without = await checkPdf(r.pdf, BASE)
  }, 600_000)
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('排版前后文字一致：引擎逐行核对；mutool 的字（正文各页去掉页眉页码）= Doc 全文 + 脚注序号 + 续表重复的表头', () => {
    expect(r.text).toEqual({ same: true, unmatched: [], missing: [], replacements: [] })
    // 第一章、参考文献所在的页（目录、封面声明是生成的，不比）
    const main = new Set(r.map.filter((x) => !x.id.startsWith('toc')).flatMap((x) => x.segments.map((s) => s.page)))
    const got = [...main].flatMap((p) => chars[p - 1]!.filter((c) => c.c.trim() && c.y > 70 && c.y < 770).map((c) => c.c))
    const docChars = [...doc.parts.slice(1).flatMap((p) => [...p.blocks.map(blockText), ...p.footnotes.map((f) => f.content.map(inl).join(''))]).join('').replace(/\s+/g, '')]
    // 续表：跨几页就在后面几页的顶上重复几次表头
    const tables = doc.parts.flatMap((p) => p.blocks).filter((b): b is Table => b.kind === 'table')
    const repeats = tables.flatMap((tb) => {
      const n = r.map.find((x) => x.id === tb.id)!.segments.length - 1
      const head = tb.rows.slice(0, tb.headerRows).flat().map((c) => c.content.map(inl).join('')).join('').replace(/\s+/g, '')
      return Array.from({ length: n }, () => [...head]).flat()
    })
    expect(repeats.length, '跨页的表').toBeGreaterThan(0)
    const notes = doc.parts.flatMap((p) => p.footnotes).length
    const marks = ['①', '②', '③', '④'].slice(0, notes).flatMap((c) => [c, c]) // 正文里的标记、脚注前的序号各一个
    const bag = (xs: readonly string[]) => [...xs].sort().join('')
    expect(minus(docChars, got), '排进 PDF 里少了的字').toEqual([])
    expect(bag(minus(got, docChars)), '多出来的字只能是脚注序号和续表的表头').toBe(bag([...marks, ...repeats]))
  })

  it('四种位置的上标引用都排出来了：每一行的基线和字号取正文主体，和 mutool 量到的一致', () => {
    const lines = r.pages.flatMap((p) => bodyLines(p).map((l) => ({ p, l })))
    // 正文的行（主体 12 磅；脚注区的行是 9 磅，序号也是上标，不算在这里）
    const sup = lines.filter(({ l }) => inkRuns(l).some((x) => x.script === 'super') && inkRuns(l).some((x) => !x.script && Math.abs(x.size - 12) < 0.5))
    const startOf = (l: Line) => inkRuns(l)[0]!
    const lastOf = (l: Line) => inkRuns(l).at(-1)!
    const cases = {
      // 行首（段首缩进之后，或版心左边）、主体在后面
      lineStart: sup.filter(({ l }) => startOf(l).script === 'super' && normText(l.text).length > 5),
      // 行尾：最后一个字是上标，而且不是段落的末行（不是“引用加句号”）
      lineEnd: sup.filter(({ l }) => lastOf(l).script === 'super' && inkRuns(l).filter((x) => !x.script).length > 0),
      // 单独成行：只有一个引用和一个句号
      alone: sup.filter(({ l }) => normText(l.text).length <= 5 && inkRuns(l).some((x) => x.script === 'super')),
      // 一页的第一行
      pageFirst: sup.filter(({ p, l }) => p.page === firstLinePage && l === bodyLines(p)[0] && startOf(l).script === 'super'),
    }
    for (const [k, v] of Object.entries(cases)) expect(v.length, `${k} 没排出来`).toBeGreaterThan(0)
    expect(cases.lineStart.some(({ l }) => Math.abs(startOf(l).x0 - 90) < 0.1), '版心左边起头的行首引用').toBe(true)
    expect(cases.lineStart.some(({ l }) => Math.abs(startOf(l).x0 - 114) < 0.1), '段首缩进之后的行首引用').toBe(true)
    expect(cases.lineStart.every(({ l }) => startOf(l).x1 - startOf(l).x0 > 24), '行首的引用比两个正文字宽').toBe(true)
    for (const { p, l } of [...cases.lineStart, ...cases.lineEnd, ...cases.alone, ...cases.pageFirst]) {
      const what = `第 ${p.page} 页 ${l.baseline.toFixed(1)}`
      expect(l.size, `${what} 的字号`).toBeCloseTo(12, 2)
      // mutool：同一页这一行主体字（12 磅）的基线
      const m = mu[p.page - 1]!.find((x) => Math.abs(x.y - l.baseline) <= 0.3)
      expect(m, `${what}：mutool 在这条基线上没有行`).toBeTruthy()
      expect(m!.chars.filter((c) => c.size > 11).every((c) => Math.abs(c.y - l.baseline) <= 0.01), what).toBe(true)
      const sups = m!.chars.filter((c) => c.size < 9)
      expect(sups.length, `${what}：上标并在这一行里`).toBeGreaterThan(0)
      for (const c of sups) expect(c.size).toBeCloseTo(8, 1)
    }
    // 引擎量到的行里没有只有 8 磅上标的“行”（上标没有被量成单独一行；脚注是 9 磅）
    expect(lines.filter(({ l }) => inkRuns(l).every((x) => x.size < 8.5)).map(({ p, l }) => `${p.page}:${l.baseline}`)).toEqual([])
    // 一页的第一行：这一页正文首行就是带引用的那一行，基线在版心上沿
    const pf = cases.pageFirst[0]!
    expect(pf.l.baseline).toBeCloseTo(88.1, 1)
  })

  it('带对照表检查：没有不通过；正文、标题、引用、表、图、参考文献、目录、脚注、公式的项都量到了', () => {
    expect(withMap.labeling).toBe('map')
    expect(withMap.items.filter((x) => x.status === 'fail').map((x) => `${x.id}=${x.measured}(${x.failed}/${x.samples})`)).toEqual([])
    const must = [
      'page.margin-left', 'page.margin-right', 'page.top', 'page.bottom', 'body.lines', 'body.font', 'body.latin', 'body.size', 'body.pitch', 'body.indent', 'body.align', 'gap.body-body',
      'h1.position', 'h1.size', 'h1.bold', 'h1.label', 'gap.h1-h2', 'gap.h2-body', 'gap.body-h2', 'h2.label', 'h3.size', 'h3.label', 'gap.body-h3', 'gap.h3-body', 'h4.font', 'h4.size', 'h4.bold',
      'cite.format', 'cite.size', 'header.position', 'header.rule', 'pagenum.position',
      'tcap.label', 'tcap.align', 'gap.body-tcap', 'gap.tcap-table', 'table.size', 'table.pitch', 'gap.table-tsrc', 'gap.tsrc-body', 'table.rule-divider',
      'fcap.label', 'fcap.align', 'gap.fcap-body',
      'ref.size', 'ref.pitch', 'ref.hang', 'ref.label', 'gap.ref-ref',
      'toc.first', 'toc.pitch', 'toc.l1.size', 'toc.l2.indent', 'toc.l3.indent',
      'fn.size', 'fn.pitch', 'fn.bottom', 'fn.rule', 'fn.rule-length', 'eq.number', 'gap.eq-eq',
    ]
    for (const id of must) expect(item(withMap, id)?.status, id).toBe('pass')
    // 两条脚注同页：脚注线只有一条、末行只量一处
    expect(item(withMap, 'fn.bottom').samples).toBe(1)
    expect(item(withMap, 'fn.rule').samples).toBe(1)
  })

  it('不带对照表：每一项的结论和量值同带对照表（公式、脚注的项按规定不量；公式行没有对照表时认成正文，只影响正文段距里挨着公式的几处）', () => {
    expect(without.labeling).toBe('features')
    // 公式只能按文字排（字体目录里没有数学字体），没有对照表时认块把公式行认成正文：
    // 正文到正文的段距里会多出挨着公式的几处（改动之前的引擎也这样）。这几处之外，正文段距照样要和带对照表一致。
    const eqYs = r.map.filter((x) => x.part === '公式').flatMap((x) => x.segments.flatMap((s) => s.baselines.map((y) => ({ page: s.page, y }))))
    expect(eqYs.length).toBe(2)
    const nearEq = (w: { page: number; y: number }) => eqYs.some((e) => e.page === w.page && Math.abs(w.y - e.y) < 40)
    for (const a of withMap.items) {
      const b = item(without, a.id)
      if (NEEDS_MAP(a.id) && a.status !== 'unmeasured') {
        expect(b.status, a.id).toBe('unmeasured')
        expect(b.why, a.id).toMatch(/对照表/)
        continue
      }
      if (a.id === 'gap.body-body') {
        expect(a.status).toBe('pass')
        expect(b.failed, a.id).toBe(eqYs.length + 1)
        for (const w of b.where!) expect(nearEq(w), `${a.id} 第 ${w.page} 页 ${w.y}`).toBe(true)
        continue
      }
      expect({ status: b.status, measured: b.measured }, a.id).toEqual({ status: a.status, measured: a.measured })
    }
  })

  it('两端对齐：每一段除末行以外的每一行都量（处数等于对照表算出的行数），包括行尾是引用的行', () => {
    const body = r.map.filter((x) => x.part === '正文')
    const lines = body.reduce((n, x) => n + Math.max(0, x.segments.reduce((k, s) => k + s.baselines.length, 0) - 1), 0)
    expect(item(withMap, 'body.align').samples).toBe(lines)
  })

  it('改掉档案的几个值：正好这几项不通过、每一处都不符（带不带对照表都一样）', async () => {
    const changed: Record<string, (c: Record<string, unknown>) => void> = {
      'body.size': (c) => (c.target = 11),
      'body.pitch': (c) => (c.target = 23),
      'h4.size': (c) => (c.target = 13),
      'h3.label': (c) => (c.pattern = '^第'),
      'table.pitch': (c) => (c.target = 15),
      'cite.size': (c) => (c.target = 7),
    }
    const bad = mutate(BASE, (id, c) => changed[id]?.(c))
    for (const [map, base] of [[r.map, withMap], [undefined, without]] as const) {
      const rep = await checkPdf(r.pdf, bad, map ? { map } : {})
      const before = base.items.filter((x) => x.status === 'fail').map((x) => x.id)
      expect(rep.items.filter((x) => x.status === 'fail').map((x) => x.id).sort(), map ? '带对照表' : '不带对照表').toEqual([...new Set([...before, ...Object.keys(changed)])].sort())
      for (const id of Object.keys(changed)) expect(item(rep, id).failed, id).toBe(item(rep, id).samples)
      for (const a of base.items) {
        if (a.id in changed) continue
        expect({ status: item(rep, a.id).status, measured: item(rep, a.id).measured }, a.id).toEqual({ status: a.status, measured: a.measured })
      }
    }
  })

  it('关键数值 mutool 独立核对：首行、行距、满页末行和行数、左右边界、引用字号、表内行距、三线表和分隔线、脚注线、公式编号', () => {
    const W = PAPER_W
    const all = mu.flat()
    const bodyRows = (p: number) => mu[p - 1]!.filter((l) => l.y > 75 && l.y < 745 && Math.abs(l.size - 12) < 0.1 && l.fonts.some((f) => /SimSun/.test(f)))
    // 正文页：每页正文第一行在 88.1（章首页除外），相邻正文行 23.4
    const chapterPages = [...new Set(r.map.filter((x) => x.part === '正文').flatMap((x) => x.segments.map((s) => s.page)))]
    let pitches = 0
    for (const p of chapterPages) {
      const ls = bodyRows(p)
      for (let i = 1; i < ls.length; i++) {
        const d = ls[i]!.y - ls[i - 1]!.y
        if (d < 30) {
          expect(Math.abs(d - 23.4), `第 ${p} 页 ${ls[i]!.y} 行距 ${d}`).toBeLessThanOrEqual(TOL)
          pitches++
        }
      }
    }
    expect(pitches).toBeGreaterThan(50)
    const pf = bodyRows(firstLinePage)[0]!
    expect(Math.abs(pf.y - 88.1), '插了引用的那一页的首行').toBeLessThanOrEqual(TOL)
    expect(pf.chars[0]!.size, '首行最前面是上标').toBeLessThan(9)
    // 满页：29 行，末行 743.3
    const full = chapterPages.filter((p) => bodyRows(p).length === 29)
    expect(full.length).toBeGreaterThan(0)
    for (const p of full) expect(Math.abs(bodyRows(p).at(-1)!.y - 743.3), `第 ${p} 页末行`).toBeLessThanOrEqual(TOL)
    // 左右边界：每段除末行外，行的右端都在 505.276（行尾是上标的那一行也是）；续行左端 90、首行左端 114
    let justified = 0
    for (const e of r.map.filter((x) => x.part === '正文')) {
      const ys = e.segments.flatMap((s) => s.baselines.map((y) => ({ page: s.page, y })))
      ys.slice(0, -1).forEach((w, i) => {
        const l = mu[w.page - 1]!.find((x) => Math.abs(x.y - w.y) <= 0.3)!
        expect(Math.abs(l.x1 - (W - 90)), `${e.id} 第 ${w.page} 页 ${w.y} 右端 ${l.x1}`).toBeLessThanOrEqual(TOL)
        expect(Math.abs(l.x0 - (i === 0 ? 114 : 90)), `${e.id} 第 ${w.page} 页 ${w.y} 左端 ${l.x0}`).toBeLessThanOrEqual(TOL)
        justified++
      })
    }
    expect(justified).toBeGreaterThan(50)
    // 引用：8 磅，比正文基线高
    const sups = all.flatMap((l) => l.chars.filter((c) => c.size < 9 && /[[\]\d,-]/.test(c.c) && l.size > 11).map((c) => ({ c, l })))
    expect(sups.length).toBeGreaterThan(20)
    for (const { c, l } of sups) {
      expect(c.size).toBeCloseTo(8, 1)
      expect(c.y).toBeLessThan(l.y - 2)
    }
    // 表内行距 15.6（同一页上相邻两行表内文字，中间没有分隔线）
    const cells = all.filter((l) => Math.abs(l.size - 10.5) < 0.1 && /^第\d+行/.test(l.text))
    let tp = 0
    for (let i = 1; i < cells.length; i++) {
      const a = cells[i - 1]!
      const b = cells[i]!
      if (a.page !== b.page) continue
      if (rules.some((x) => x.page === a.page && x.top > a.y && x.top < b.y)) continue
      expect(Math.abs(b.y - a.y - 15.6), `第 ${a.page} 页 ${a.y} 表内行距`).toBeLessThanOrEqual(TOL)
      tp++
    }
    expect(tp).toBeGreaterThan(20)
    // 横线：表的线都横跨版心、0.5 磅；跨页的表每段有顶线和栏目线，底线只在最后一段；分隔线一条；脚注线 0.6 磅、144 磅长
    const tablePages = new Set(r.map.filter((x) => x.part === '表内文字').flatMap((x) => x.segments.map((s) => s.page)))
    const tableRules = rules.filter((x) => tablePages.has(x.page) && x.x1 - x.x0 > 300 && x.top > 60) // 正文页的页眉线在 55.6
    for (const x of tableRules) {
      expect(Math.abs(x.x0 - 90), `第 ${x.page} 页的线左端`).toBeLessThanOrEqual(TOL)
      expect(Math.abs(x.x1 - (W - 90)), `第 ${x.page} 页的线右端`).toBeLessThanOrEqual(TOL)
      expect(Math.abs(x.bottom - x.top - 0.5), `第 ${x.page} 页的线粗`).toBeLessThanOrEqual(TOL)
    }
    const t1 = r.map.find((x) => x.id === 't1')!
    expect(t1.segments.length, '表 1.1 跨页').toBeGreaterThan(1)
    const inT1 = (s: (typeof t1.segments)[0]) => tableRules.filter((x) => x.page === s.page && x.top > s.baselines[0]! - 20 && x.top < s.baselines.at(-1)! + 10)
    const counts = t1.segments.map(inT1).map((xs) => xs.length)
    // 每段：顶线、栏目线（续表重复表头下也有）；最后一段加底线
    expect(counts.reduce((a, b) => a + b, 0)).toBe(2 * t1.segments.length + 1)
    // 分隔线：只有表 1.2 的一条（栏目线、同页另一张表的顶线底线都不算）；表 1.2、1.3 在同一页
    const t2 = r.map.find((x) => x.id === 't2')!
    const t3 = r.map.find((x) => x.id === 't3')!
    expect([...t2.segments, ...t3.segments].map((s) => s.page)).toEqual([t2.segments[0]!.page, t2.segments[0]!.page])
    expect(tableRules.filter((x) => x.page === t2.segments[0]!.page).length, '同页两张表的线').toBe(3 + 4)
    for (const rep of [withMap, without]) expect(item(rep, 'table.rule-divider').samples, `分隔线量到的处数（${rep.labeling}）`).toBe(1)
    const footRules = rules.filter((x) => x.x1 - x.x0 < 200 && x.top > 600)
    expect(footRules.length).toBe(1)
    expect(Math.abs(footRules[0]!.bottom - footRules[0]!.top - 0.6)).toBeLessThanOrEqual(TOL)
    expect(Math.abs(footRules[0]!.x1 - footRules[0]!.x0 - 144)).toBeLessThanOrEqual(TOL)
    // 公式编号右端离纸边 77.9
    for (const k of [1, 2]) {
      const l = all.find((x) => x.text.endsWith(`（1.${k}）`))!
      expect(l, `公式（1.${k}）`).toBeTruthy()
      expect(Math.abs(W - l.x1 - 77.9), `公式（1.${k}）右端`).toBeLessThanOrEqual(TOL)
    }
  })
})

// ---------------------------------------------------------------- 文字

function inl(x: Inline): string {
  return 'text' in x && typeof x.text === 'string' ? x.text : ''
}
function blockText(b: Block): string {
  switch (b.kind) {
    case 'heading':
      return (b.label ?? '') + b.content.map(inl).join('')
    case 'table':
      return [b.caption, b.unit, ...b.notes].map((x) => x?.content.map(inl).join('') ?? '').join('') + b.rows.flat().map((c) => c.content.map(inl).join('')).join('')
    case 'figure':
      return [b.caption, ...b.notes].map((x) => x?.content.map(inl).join('') ?? '').join('')
    case 'equation':
      return b.content.map(inl).join('').replace(/\s+/g, '')
    case 'ref':
      return (b.label ?? '') + b.content.map(inl).join('')
    default:
      return 'content' in b ? (b.content as Inline[]).map(inl).join('') : ''
  }
}
/** 多重集合的差：a 里去掉 b 里有的（每个字只去一次）。 */
function minus(a: readonly string[], b: readonly string[]): string[] {
  const left = new Map<string, number>()
  for (const c of b) left.set(c, (left.get(c) ?? 0) + 1)
  const out: string[] = []
  for (const c of a) {
    const n = left.get(c) ?? 0
    if (n > 0) left.set(c, n - 1)
    else out.push(c)
  }
  return out
}
