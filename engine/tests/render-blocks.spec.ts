// 表、图、列表、参考文献的排版验收：论文第三、四章 + 参考文献，基线档案（engine/local-profiles）命中范文实测值；测试档案命中它自己的目标。
// 每个数值两套量具：引擎的对照表（pdfjs），和 mutool（draw -F stext 取字，trace 取横线和图片）。mutool 那边按字号、
// “表 3.1：”这样的编号、是否居中和上下文认部位，不看引擎的对照表。
// 论文里的图是 tikz 画的，换成合成的 PNG；另加一段合成的行内公式（论文里的公式只有 ÷）。PDF 和图片放系统临时目录。
// 要设 NLFM_THESIS_DIR 和 NLFM_FONTS，否则跳过。测试串行，同一时间只开一个浏览器。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fontTableFromDir } from '../src/fonts.ts'
import { type Block, type Doc, docText, type Figure, inlineText, type ListBlock, normText, type RefEntry, type Table } from '../src/model.ts'
import { layoutStats, type LayoutStats } from '../src/measure/stats.ts'
import { findGap, findItem, type FormatItem, itemPt, type Profile } from '../src/profile.ts'
import { render, type RenderResult } from '../src/render/index.ts'
import { type MuBox, type MuLine, muLines, muShapes } from './helpers/blocks-mu.ts'
import { mutoolCharBag, mutoolChars } from './helpers/mutool.ts'
import { BASE, BASE_NEED, HAS_BASE } from './helpers/base-profile.ts'
import { skipTitle } from './helpers/skip.ts'
import { refs2doc, tex2doc } from './helpers/tex2doc.ts'
import { TEST_BLOCK_TARGETS as B, TEST_TARGETS, testProfile } from './helpers/test-profile.ts'

const THESIS = process.env.NLFM_THESIS_DIR
const FONTS = process.env.NLFM_FONTS
const TOL = 0.05

interface Setup {
  name: string
  profile: Profile
  left: number
  right: number
  /** mutool 认部位用的字号。 */
  sizes: { h1: number; h2: number; h3: number; body: number; cell: number; notes: number[] }
  rules: { top: number; mid: number; bottom: number }
  indent: number
  hang: number
  /** 加一段合成的行内公式。正文没有西文字体的档案不加：浏览器给中文字体合成的斜体是斜切的字，量测模块（measure/）把斜切的字当成非横排丢掉，见汇报。 */
  math: boolean
  /** [名字, 键, 目标]。键：“甲>乙”是相邻两块的基线距离；“same:甲”是同一部位相邻两行（块内和块间）；“pitch:甲”只算块内。 */
  metrics: [string, string, number][]
}

/** 基线档案里的长度；发布树里是占位档案，取不到的给 NaN（这一组跳过）。 */
const basePt = (it: FormatItem | undefined): number => (it ? itemPt(it)! : NaN)

const BASE_SETUP: Setup = {
  name: 'base',
  profile: BASE,
  left: 90,
  right: 90,
  sizes: { h1: 15, h2: 14, h3: 12, body: 12, cell: 10.5, notes: [9] },
  // 线的粗细、表名到表头、表内行距、参考文献条目之间从档案读（C 从范文重量后改了值）
  rules: { top: findItem(BASE, '表格', '线型', { level: 1 })!.value as number, mid: findItem(BASE, '表格', '线型', { level: 2 })!.value as number, bottom: findItem(BASE, '表格', '线型', { level: 3 })!.value as number },
  indent: 24,
  hang: 22,
  math: true,
  metrics: [
    ['正文到表名', '正文>表题', 46.8],
    ['表名到表头首行', '表题>表内文字', basePt(findGap(BASE, '表题', '表内文字'))],
    ['表内行距', 'same:表内文字', basePt(findItem(BASE, '表内文字', '行距'))],
    ['末行到资料来源', '表内文字>表注', 19.5],
    ['资料来源到正文', '表注>正文', 47.8],
    ['表注、资料来源的行距', 'same:表注', 11.7],
    ['正文到图', '正文>图', 25.1],
    ['图到资料来源', '图>图注', 12.1],
    ['图的资料来源到图名', '图注>图题', 20.6],
    ['图名到正文', '图题>正文', 46.8],
    ['参考文献标题到第一条', '一级标题>参考文献', 41.0],
    ['参考文献条目内行距', 'pitch:参考文献', 16.1],
    ['参考文献条目之间', '参考文献>参考文献', basePt(findGap(BASE, '参考文献', '参考文献'))],
  ],
}

const OTHER: Setup = {
  name: 'other',
  profile: testProfile,
  left: TEST_TARGETS.left,
  right: TEST_TARGETS.right,
  sizes: { ...TEST_TARGETS.sizes, cell: B.fonts['表内文字']![1], notes: [B.fonts['表注']![1], B.fonts['图注']![1]] },
  rules: B.rules,
  indent: 2 * TEST_TARGETS.sizes.body,
  hang: B.hang,
  math: false,
  metrics: [
    ['正文到表名', '正文>表题', B.gaps['正文>表题']!],
    ['表名到表头首行', '表题>表内文字', B.gaps['表题>表内文字']!],
    ['表内行距', 'same:表内文字', B.pitch['表内文字']!],
    ['末行到资料来源', '表内文字>表注', B.gaps['表内文字>表注']!],
    ['资料来源到正文', '表注>正文', B.gaps['表注>正文']!],
    ['表注、资料来源的行距', 'same:表注', B.pitch['表注']!],
    ['正文到图', '正文>图', B.gaps['正文>图']!],
    ['图到图名', '图>图题', B.gaps['图>图题']!],
    ['图名到资料来源', '图题>图注', B.gaps['图题>图注']!],
    ['资料来源到正文', '图注>正文', B.gaps['图注>正文']!],
    ['参考文献标题到第一条', '一级标题>参考文献', B.gaps['一级标题>参考文献']!],
    ['参考文献条目内行距', 'pitch:参考文献', B.pitch['参考文献']!],
    ['参考文献条目之间', '参考文献>参考文献', B.gaps['参考文献>参考文献']!],
  ],
}

/** 合成的一段行内公式（不是论文的文字）。 */
const MATH: Block = {
  kind: 'paragraph',
  id: 'syn-math',
  role: 'body',
  content: [
    { t: 'text', text: '合成的行内公式：完成率等于' },
    { t: 'text', text: 'x', i: true },
    { t: 'text', text: '÷' },
    { t: 'text', text: 'y', i: true },
    { t: 'text', text: '，其中 ' },
    { t: 'text', text: 'x', i: true },
    { t: 'text', text: ' 是实际值。' },
  ],
}

interface MuItem {
  page: number
  kind: string
  /** 字的基线，或图片的上沿、下沿。 */
  top: number
  bottom: number
  x0: number
  x1: number
  size: number
  text: string
  line?: MuLine
}

const near = (a: number, b: number) => Math.abs(a - b) < 0.3
const r3 = (v: number) => Math.round(v * 1000) / 1000

/** mutool 认部位：按页、自上而下，每行（和每张图）定一个部位。 */
function muItems(lines: MuLine[][], images: MuBox[], s: Setup, paperWidth: number): MuItem[] {
  const center = (s.left + paperWidth - s.right) / 2
  let inRefs = false
  const out: MuItem[] = []
  lines.forEach((ls, p) => {
    const page: MuItem[] = [
      ...ls.map((l) => ({ page: l.page, kind: '', top: l.y, bottom: l.y, x0: l.x0, x1: l.x1, size: l.size, text: l.text, line: l })),
      ...images.filter((b) => b.page === p + 1).map((b) => ({ page: b.page, kind: '图', top: b.top, bottom: b.bottom, x0: b.x0, x1: b.x1, size: 0, text: '' })),
    ].sort((a, b) => a.top - b.top)
    page.forEach((it, i) => {
      if (it.kind) return
      const prev = page[i - 1]
      const centered = Math.abs((it.x0 + it.x1) / 2 - center) < 1
      const chars = it.line!.chars
      // 黑体、粗体；合成的粗体在浏览器出的 PDF 里是 Type3 字体（mutool 叫 Unnamed-T3）
      const hei = chars.filter((c) => /Hei|Bold|T3|Black/i.test(c.font)).length * 2 > chars.length
      if (near(it.size, s.sizes.h1)) {
        it.kind = '一级标题'
        if (it.text === '参考文献') inRefs = true
      } else if (inRefs) it.kind = '参考文献'
      else if (centered && /^[表图]\d+\.\d+：/.test(it.text)) it.kind = it.text.startsWith('表') ? '表题' : '图题'
      else if (centered && prev && (prev.kind === '表题' || prev.kind === '图题') && near(it.size, prev.size)) it.kind = prev.kind
      else if (near(it.size, s.sizes.h2)) it.kind = '二级标题'
      else if (near(it.size, s.sizes.h3) && hei) it.kind = '三级标题'
      else if (near(it.size, s.sizes.body)) it.kind = '正文'
      else if (near(it.size, s.sizes.cell)) it.kind = '表内文字'
      else if (s.sizes.notes.some((n) => near(it.size, n))) {
        const back = page.slice(0, i).reverse().find((x) => x.kind !== '表注' && x.kind !== '图注')
        it.kind = back && (back.kind === '图' || back.kind === '图题') ? '图注' : '表注'
      } else it.kind = `?${it.size}`
    })
    out.push(...page)
  })
  return out
}

function muGaps(items: readonly MuItem[]): Record<string, number[]> {
  const g: Record<string, number[]> = {}
  for (let i = 1; i < items.length; i++) {
    const a = items[i - 1]!
    const b = items[i]!
    if (a.page !== b.page) continue
    const key = a.kind !== b.kind ? `${a.kind}>${b.kind}` : a.kind === '参考文献' ? (/^\[\d+\]/.test(b.text) ? '参考文献>参考文献' : 'pitch:参考文献') : `same:${a.kind}`
    ;(g[key] ??= []).push(r3(b.top - a.bottom))
  }
  return g
}

function ourGaps(s: LayoutStats, key: string): number[] {
  const k = key.slice(key.indexOf(':') + 1)
  if (key.startsWith('same:')) return [...(s.pitch[k] ?? []), ...(s.gaps[`${k}>${k}`] ?? [])]
  if (key.startsWith('pitch:')) return s.pitch[k] ?? []
  return s.gaps[key] ?? []
}

/** 从 lines[from] 起依次取行，直到取完 text 里的字；每行的字都得是 text 里还没取走的。 */
function consume(lines: readonly MuItem[], from: number, text: string, what: string): MuItem[] {
  const left = [...normText(text)]
  const got: MuItem[] = []
  let k = from
  while (left.length) {
    const l = lines[k++]
    if (!l) throw new Error(`${what}：PDF 里的字不够，还差「${left.join('')}」`)
    for (const c of l.text) {
      const at = left.indexOf(c)
      if (at < 0) throw new Error(`${what}：第 ${l.page} 页基线 ${l.top} 的行「${l.text}」里的「${c}」对不上`)
      left.splice(at, 1)
    }
    got.push(l)
  }
  return got
}

interface Fragment {
  page: number
  lines: MuItem[]
  /** 表头最后一行、表体第一行的基线（这一段里有的话）。 */
  headerLast?: number
  bodyFirst?: number
}

interface TableWalk {
  table: Table
  rows: { page: number; ys: number[] }[]
  repeats: MuItem[]
  frags: Fragment[]
}

/** 按 Doc 的表逐行走 mutool 的表内文字行：每行在哪一页、哪几条基线；换页处先认重复的表头；一行拆到两页就报错。 */
function walkTables(doc: Doc, items: readonly MuItem[]): TableWalk[] {
  const tables = doc.parts.flatMap((p) => p.blocks).filter((b): b is Table => b.kind === 'table')
  const lines = items.filter((i) => i.kind === '表内文字')
  let k = 0
  const walks = tables.map((t) => {
    const w: TableWalk = { table: t, rows: [], repeats: [], frags: [] }
    const header: string[] = []
    t.rows.forEach((row, i) => {
      const text = normText(row.map((c) => inlineText(c.content)).join(''))
      const pos = { page: 0, ys: [] as number[] }
      w.rows.push(pos)
      if (!text) return
      const first = lines[k]
      if (!first) throw new Error(`表 ${t.id}：PDF 里的表内文字不够`)
      if (!w.frags.length || first.page !== w.frags.at(-1)!.page) {
        const f: Fragment = { page: first.page, lines: [] }
        w.frags.push(f)
        if (w.frags.length > 1 && t.headerRows > 0) {
          for (const h of header) {
            const l = lines[k++]!
            expect(l.text, `表 ${t.id} 第 ${l.page} 页顶部的重复表头`).toBe(h)
            expect(l.page).toBe(f.page)
            w.repeats.push(l)
            f.lines.push(l)
            f.headerLast = l.top
          }
        }
      }
      const f = w.frags.at(-1)!
      const got = consume(lines, k, text, `表 ${t.id} 第 ${i + 1} 行`)
      k += got.length
      for (const l of got) {
        expect(l.page, `表 ${t.id} 第 ${i + 1} 行被拆到了两页`).toBe(f.page)
        pos.ys.push(l.top)
        f.lines.push(l)
      }
      pos.page = f.page
      if (i < t.headerRows) {
        header.push(...got.map((l) => l.text))
        f.headerLast = got.at(-1)!.top
      } else f.bodyFirst ??= got[0]!.top
    })
    return w
  })
  expect(k, '多出来的表内文字行').toBe(lines.length)
  return walks
}

interface Got {
  doc: Doc
  r: RenderResult
  stats: LayoutStats
  items: MuItem[]
  rules: MuBox[]
  bag: string
  tables: TableWalk[]
}

async function run(s: Setup, dir: string): Promise<Got> {
  const blocks = { imageDir: fs.mkdtempSync(path.join(dir, 'img-')) }
  const ch3 = tex2doc(path.join(THESIS!, 'ch3.tex'), 3, { blocks })
  const ch4 = tex2doc(path.join(THESIS!, 'ch4.tex'), 4, { blocks })
  if (s.math) ch4.parts[0]!.blocks.push(MATH)
  const refs = refs2doc(path.join(THESIS!, 'refs.tex'))
  const doc: Doc = { version: 1, meta: {}, parts: [...ch3.parts, ...ch4.parts, ...refs.parts] }
  const r = await render(doc, s.profile, { fonts: fontTableFromDir(FONTS!) })
  const file = path.join(dir, `${s.name}.pdf`)
  fs.writeFileSync(file, r.pdf)
  const chars = mutoolChars(file)
  const shapes = muShapes(file, chars.length)
  const items = muItems(muLines(chars), shapes.images, s, r.spec.paper.width)
  return { doc, r, stats: layoutStats(r.map, r.spec.paper.width), items, rules: shapes.rules, bag: mutoolCharBag(chars), tables: walkTables(doc, items) }
}

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b)

function suite(s: Setup) {
  let dir: string
  let got: Got
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), `nlfm-blocks-${s.name}-`))
    got = await run(s, dir)
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('mutool 认得出每一行的部位；校准收敛', () => {
    expect(got.items.filter((i) => i.kind.startsWith('?')).map((i) => `${i.page}:${i.text}`)).toEqual([])
    expect(got.r.calibration.converged).toBe(true)
    for (const x of got.r.calibration.residuals) expect(Math.abs(x.error), x.what).toBeLessThanOrEqual(TOL)
  })

  for (const [name, key, target] of s.metrics) {
    it(`${name}：命中 ${target}，两套量具一致`, () => {
      const ours = ourGaps(got.stats, key)
      const theirs = muGaps(got.items)[key] ?? []
      expect(ours.length, '引擎量测没量到').toBeGreaterThan(0)
      for (const v of ours) expect(Math.abs(v - target), `引擎量测 ${v}`).toBeLessThanOrEqual(TOL + 1e-9)
      for (const v of theirs) expect(Math.abs(v - target), `mutool ${v}`).toBeLessThanOrEqual(TOL + 1e-9)
      expect(theirs.length, 'mutool 量到的样本数').toBe(ours.length)
      const a = sorted(ours)
      const b = sorted(theirs)
      a.forEach((v, i) => expect(Math.abs(v - b[i]!), `第 ${i} 个样本：引擎 ${v}，mutool ${b[i]}`).toBeLessThanOrEqual(0.01))
    })
  }

  it('三线表的线（mutool trace）：粗细、横跨版心、顶线和栏目线每段都有、底线只在最后一段', () => {
    const W = got.r.spec.paper.width
    const { top, mid, bottom } = s.rules
    for (const x of got.rules) {
      expect(Math.abs(x.x0 - s.left), `第 ${x.page} 页的线左端 ${x.x0}`).toBeLessThan(0.05)
      expect(Math.abs(x.x1 - (W - s.right)), `第 ${x.page} 页的线右端 ${x.x1}`).toBeLessThan(0.05)
    }
    let expected = 0
    for (const w of got.tables) {
      w.frags.forEach((f, i) => {
        const last = i === w.frags.length - 1
        const head = w.table.headerRows > 0
        const y0 = f.lines[0]!.top
        const y1 = f.lines.at(-1)!.top
        const pitch = ourGaps(got.stats, 'same:表内文字')[0]!
        const mine = got.rules.filter((x) => x.page === f.page && x.top > y0 - pitch && x.top < y1 + pitch)
        const want = [top, ...(head ? [mid] : []), ...(last ? [bottom] : [])]
        expect(mine.map((x) => r3(x.bottom - x.top)), `表 ${w.table.id} 第 ${f.page} 页的线`).toEqual(want.map((t) => expect.closeTo(t, 2)))
        for (const [k, x] of mine.entries()) expect(Math.abs(x.bottom - x.top - want[k]!)).toBeLessThan(0.005)
        expect(mine[0]!.bottom, '顶线在第一行之上').toBeLessThan(y0 - s.sizes.cell * 0.7)
        if (head) {
          const m = mine[1]!
          expect(m.top, '栏目线在表头之下').toBeGreaterThan(f.headerLast!)
          if (f.bodyFirst !== undefined) expect(m.bottom, '栏目线在表体之上').toBeLessThan(f.bodyFirst - s.sizes.cell * 0.7)
        }
        if (last) expect(mine.at(-1)!.top, '底线在末行之下').toBeGreaterThan(y1)
        expected += mine.length
      })
    }
    expect(got.rules.length, '多出来的线').toBe(expected)
  })

  it('跨页的表：后一页顶部重复表头，表体的行不拆开（mutool）', () => {
    const continued = got.tables.filter((w) => w.frags.length > 1 && w.table.headerRows > 0)
    expect(continued.length).toBeGreaterThan(0)
    for (const w of continued) {
      for (const f of w.frags.slice(1)) {
        const first = got.items.find((i) => i.page === f.page)!
        expect(first, `表 ${w.table.id} 第 ${f.page} 页最上面是重复的表头`).toBe(f.lines[0])
        expect(w.repeats.some((l) => l === first)).toBe(true)
      }
    }
    // walkTables 已经逐行核过：每一行的字都在同一页（拆开会报错）
    for (const w of got.tables) for (const [i, row] of w.rows.entries()) if (row.ys.length) expect(row.page, `表 ${w.table.id} 第 ${i + 1} 行`).toBeGreaterThan(0)
  })

  it('对照表：每个表的每一行都对得上页码和基线（和 mutool 逐行比）', () => {
    for (const w of got.tables) {
      const e = got.r.map.find((x) => x.id === w.table.id)!
      expect(e.part).toBe('表内文字')
      const ours = e.segments.flatMap((g) => g.baselines.map((y) => [g.page, y] as const))
      const theirs = w.frags.flatMap((f) => f.lines.map((l) => [l.page, l.top] as const))
      expect(ours.length, `表 ${w.table.id} 的行数`).toBe(theirs.length)
      ours.forEach(([p, y], i) => {
        expect(p).toBe(theirs[i]![0])
        expect(Math.abs(y - theirs[i]![1]), `表 ${w.table.id} 第 ${i} 条基线`).toBeLessThanOrEqual(0.01)
      })
      for (const [i, row] of w.rows.entries()) {
        if (!row.ys.length) continue
        const seg = e.segments.find((g) => g.page === row.page)
        expect(seg, `表 ${w.table.id} 第 ${i + 1} 行所在的页`).toBeDefined()
        for (const y of row.ys) expect(seg!.baselines.some((b) => Math.abs(b - y) <= 0.01), `表 ${w.table.id} 第 ${i + 1} 行基线 ${y}`).toBe(true)
      }
    }
  })

  it('排版前后全文一致（含单元格；mutool 的字 = Doc 全文 + 重复的表头）', () => {
    const { r, doc, bag, tables } = got
    expect(r.text).toEqual({ same: true, unmatched: [], missing: [], replacements: [] })
    const repeats = tables.flatMap((w) => w.repeats.map((l) => l.text)).join('')
    expect(bag).toBe([...normText(docText(doc)) + repeats].sort().join(''))
  })

  it('图：按原比例缩进版心、居中，和图名、资料来源在同一页；引擎和 mutool 量到的图片位置一致', () => {
    const W = got.r.spec.paper.width
    const text = W - s.left - s.right
    const figs = got.doc.parts.flatMap((p) => p.blocks).filter((b): b is Figure => b.kind === 'figure')
    const imgs = got.items.filter((i) => i.kind === '图')
    expect(imgs.length).toBe(figs.length)
    figs.forEach((f, i) => {
      const m = imgs[i]!
      const e = got.r.map.find((x) => x.id === f.id)!
      expect(e.segments).toHaveLength(1)
      const g = e.segments[0]!
      expect(g.page).toBe(m.page)
      for (const [a, b] of [[g.baselines[0]!, m.top], [g.baselines[1]!, m.bottom], [g.x0, m.x0], [g.x1, m.x1]] as const) expect(Math.abs(a - b)).toBeLessThanOrEqual(0.01)
      const want = { width: Math.min(f.image.width!, text), height: (f.image.height! * Math.min(f.image.width!, text)) / f.image.width! }
      expect(Math.abs(m.x1 - m.x0 - want.width), `图 ${f.id} 宽`).toBeLessThan(0.11)
      expect(Math.abs(m.bottom - m.top - want.height), `图 ${f.id} 高`).toBeLessThan(0.11)
      // 版心的左右边界和正文一样允许 0.05 的偏差（浏览器把页宽取整到 0.1pt）
      expect(m.x0).toBeGreaterThanOrEqual(s.left - TOL)
      expect(m.x1).toBeLessThanOrEqual(W - s.right + TOL)
      expect(Math.abs((m.x0 + m.x1) / 2 - (s.left + W - s.right) / 2), `图 ${f.id} 居中`).toBeLessThan(0.1)
      for (const id of [f.caption?.id, ...f.notes.map((n) => n.id)].filter(Boolean)) {
        const x = got.r.map.find((y) => y.id === id)!
        expect(x.segments.map((y) => y.page), `${id} 和图同页`).toEqual([g.page])
      }
    })
  })

  it('参考文献：序号顶格，换行后悬挂缩进（mutool）', () => {
    const refs = got.doc.parts.flatMap((p) => p.blocks).filter((b): b is RefEntry => b.kind === 'ref')
    const lines = got.items.filter((i) => i.kind === '参考文献')
    let k = 0
    let wrapped = 0
    for (const b of refs) {
      const got1 = consume(lines, k, (b.label ?? '') + inlineText(b.content), `参考文献 ${b.id}`)
      k += got1.length
      expect(Math.abs(got1[0]!.x0 - s.left), `${b.id} 首行`).toBeLessThan(0.05)
      for (const l of got1.slice(1)) expect(Math.abs(l.x0 - (s.left + s.hang)), `${b.id} 续行`).toBeLessThan(0.05)
      wrapped += got1.length - 1
    }
    expect(k).toBe(lines.length)
    expect(wrapped).toBeGreaterThan(10)
  })

  it('列表：编号在缩进里，正文和续行对齐（mutool）', () => {
    const lists = got.doc.parts.flatMap((p) => p.blocks).filter((b): b is ListBlock => b.kind === 'list')
    // 论文第三、四章 11-15 晚改过以后没有列表了：没有就不量
    if (!lists.length) return
    const body = got.items.filter((i) => i.kind === '正文')
    for (const b of lists) {
      for (const it of b.items) {
        const text = normText((it.label ?? '') + inlineText(it.content))
        const from = body.findIndex((l) => text.startsWith(l.text.slice(0, 8)))
        expect(from, `列表项 ${it.id}`).toBeGreaterThanOrEqual(0)
        const ls = consume(body, from, text, `列表项 ${it.id}`)
        expect(ls.length).toBeGreaterThan(1)
        const [label, first] = ls[0]!.line!.chars
        expect(label!.c).toBe(it.label)
        expect(label!.x1, '编号在缩进里').toBeLessThanOrEqual(s.left + s.indent + 0.01)
        expect(label!.x0, '编号不出版心').toBeGreaterThanOrEqual(s.left - 0.01)
        expect(Math.abs(first!.x0 - (s.left + s.indent)), '首行正文').toBeLessThan(0.05)
        for (const l of ls.slice(1)) expect(Math.abs(l.x0 - (s.left + s.indent)), '续行').toBeLessThan(0.05)
      }
    }
  })

  it.skipIf(!s.math)('行内公式：字母排斜体（mutool 看字体）', () => {
    const l = got.items.find((i) => i.text.startsWith('合成的行内公式'))!
    expect(l).toBeDefined()
    const letters = l.line!.chars.filter((c) => /[xy]/.test(c.c))
    expect(letters.length).toBe(3)
    for (const c of letters) expect(c.font, c.c).toMatch(/Italic/i)
    expect(l.line!.chars.filter((c) => c.c === '÷').length).toBe(1)
    for (const c of l.line!.chars.filter((c) => /[一-鿿]/.test(c.c))) expect(c.font).not.toMatch(/Italic/i)
  })
}

describe.skipIf(!HAS_BASE || !THESIS || !FONTS)(skipTitle('论文第三、四章 + 参考文献 + 基线档案：表、图、列表、参考文献', { [BASE_NEED]: HAS_BASE, NLFM_THESIS_DIR: THESIS, NLFM_FONTS: FONTS }), () => suite(BASE_SETUP))
describe.skipIf(!THESIS || !FONTS)(skipTitle('同一份论文 + 测试档案：表、图、参考文献命中它自己的目标', { NLFM_THESIS_DIR: THESIS, NLFM_FONTS: FONTS }), () => suite(OTHER))
