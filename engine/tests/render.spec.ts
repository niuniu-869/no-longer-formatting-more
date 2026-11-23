// 排版验收：论文第一章 + 基线档案（engine/local-profiles）命中范文实测值；另一份数值完全不同的档案也命中它自己的目标。
// 每个数值用两套量具各量一遍：引擎自己的量测模块（pdfjs + 对照表），和独立的 mutool draw -F stext（按字号认块）。
// 要设 NLFM_THESIS_DIR 和 NLFM_FONTS，否则跳过。测试串行，同一时间只开一个浏览器。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fontTableFromDir } from '../src/fonts.ts'
import { type Block, type Doc, docText, normText } from '../src/model.ts'
import { layoutStats, type LayoutStats } from '../src/measure/stats.ts'

import { render, type RenderResult } from '../src/render/index.ts'
import { ProfileUnusableError } from '../src/render/layout.ts'
import { UnsupportedError } from '../src/render/flow.ts'
import { findGap, findItem, itemPt, itemSizePt, type Profile } from '../src/profile.ts'
import { type MuMetrics, type MuRow, mutoolCharBag, mutoolChars, mutoolMetrics, mutoolRows } from './helpers/mutool.ts'
import { skipTitle } from './helpers/skip.ts'
import { tex2doc } from './helpers/tex2doc.ts'
import { TEST_TARGETS, testProfile } from './helpers/test-profile.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const THESIS = process.env.NLFM_THESIS_DIR
const FONTS = process.env.NLFM_FONTS
const TOL = 0.05

/** mutool 那边按字号和粗细认块：章、节按字号；和正文同字号但加粗的是目。 */
const kindOf = (h1: number, h2: number) => (r: MuRow) => (Math.abs(r.size - h1) < 0.3 ? '章' : Math.abs(r.size - h2) < 0.3 ? '节' : r.bold ? '目' : '文')
const KIND: Record<string, string> = { 一级标题: '章', 二级标题: '节', 三级标题: '目', 正文: '文' }

interface Metric {
  name: string
  target: number
  tol?: number
  ours: (s: LayoutStats) => number[] | undefined
  mu: (m: MuMetrics) => number[] | undefined
}

const gapMetric = (name: string, from: string, to: string, target: number): Metric => ({
  name,
  target,
  ours: (s) => s.gaps[`${from}>${to}`],
  mu: (m) => m.gaps[`${KIND[from]}>${KIND[to]}`],
})

function metrics(t: { first: number; last: number; pitch: number; lines: number; left: number; right: number; h1: number }, gaps: [string, string, string, number][]): Metric[] {
  return [
    { name: '正文首行基线', target: t.first, ours: (s) => s.position['正文'], mu: (m) => m.position['文'] },
    { name: '正文末行基线', target: t.last, ours: (s) => s.lastBaseline, mu: (m) => m.last },
    { name: '行距', target: t.pitch, ours: (s) => [...(s.pitch['正文'] ?? []), ...(s.gaps['正文>正文'] ?? [])], mu: (m) => m.gaps['文>文'] },
    { name: '整页行数', target: t.lines, tol: 0, ours: (s) => s.linesPerPage, mu: (m) => m.lines },
    { name: '左边界', target: t.left, ours: (s) => [s.marginLeft['正文']!], mu: (m) => [m.left] },
    { name: '右边界', target: t.right, ours: (s) => [s.marginRight['正文']!], mu: (m) => [m.right] },
    { name: '章标题基线', target: t.h1, ours: (s) => s.position['一级标题'], mu: (m) => m.position['章'] },
    ...gaps.map(([n, a, b, v]) => gapMetric(n, a, b, v)),
  ]
}

const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b)

/** 排一份、两套量具各量一遍。 */
async function run(doc: Doc, profile: Profile, h1: number, h2: number, minSize: number, dir: string, name: string) {
  const r = await render(doc, profile, { fonts: fontTableFromDir(FONTS!) })
  const file = path.join(dir, `${name}.pdf`)
  fs.writeFileSync(file, r.pdf)
  const chars = mutoolChars(file)
  const mu = mutoolMetrics(mutoolRows(chars, minSize), kindOf(h1, h2), r.spec.paper.width)
  return { r, stats: layoutStats(r.map, r.spec.paper.width), mu, bag: mutoolCharBag(chars) }
}

function checkAll(get: () => { stats: LayoutStats; mu: MuMetrics }, list: Metric[]) {
  for (const m of list) {
    it(`${m.name}：命中 ${m.target}，两套量具一致`, () => {
      const { stats, mu } = get()
      const ours = m.ours(stats) ?? []
      const theirs = m.mu(mu) ?? []
      const tol = m.tol ?? TOL
      expect(ours.length, '引擎量测没量到').toBeGreaterThan(0)
      for (const v of ours) expect(Math.abs(v - m.target), `引擎量测 ${v}`).toBeLessThanOrEqual(tol + 1e-9)
      for (const v of theirs) expect(Math.abs(v - m.target), `mutool ${v}`).toBeLessThanOrEqual(tol + 1e-9)
      // 两边量到的样本一一对上（同样多，逐个差不超过 0.01）
      expect(theirs.length, 'mutool 量到的样本数').toBe(ours.length)
      const a = sorted(ours)
      const b = sorted(theirs)
      a.forEach((v, i) => expect(Math.abs(v - b[i]!), `第 ${i} 个样本：引擎 ${v}，mutool ${b[i]}`).toBeLessThanOrEqual(0.01))
    })
  }
}

describe.skipIf(!HAS_BASE || (!THESIS || !FONTS))(baseTitle(skipTitle('论文第一章 + 基线档案', { NLFM_THESIS_DIR: THESIS, NLFM_FONTS: FONTS })), () => {
  let dir: string
  let doc: Doc
  let got: Awaited<ReturnType<typeof run>>
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-test-'))
    doc = tex2doc(path.join(THESIS!, 'ch1.tex'), 1)
    got = await run(doc, BASE, 15, 14, 10, dir, 'ch1')
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  checkAll(
    () => got,
    metrics({ first: 88.1, last: 743.3, pitch: 23.4, lines: 29, left: 90, right: 90, h1: 117.0 }, [
      ['章到节', '一级标题', '二级标题', itemPt(findGap(BASE, '一级标题', '二级标题')!)!],
      ['节到正文', '二级标题', '正文', 32.6],
      ['正文到节', '正文', '二级标题', 52.0],
      ['正文到目', '正文', '三级标题', 35.4],
      ['目到正文', '三级标题', '正文', 29.4],
      ['节到目（范文注释推出）', '二级标题', '三级标题', 38.6],
    ]),
  )

  it('排版前后全文一致（取全文函数 vs PDF 文字，空白不计）', () => {
    const { r, bag } = got
    expect(r.text).toEqual({ same: true, unmatched: [], missing: [], replacements: [] })
    // 独立量具：mutool 取出的字（不论顺序）和 Doc 全文的字一模一样
    expect(bag).toBe([...normText(docText(doc))].sort().join(''))
  })

  it('对照表：每个块都有页码和基线；校准收敛', () => {
    const { r } = got
    const ids = doc.parts.flatMap((p) => p.blocks.map((b) => b.id))
    expect(r.map.map((e) => e.id)).toEqual(ids)
    for (const e of r.map) expect(e.segments.length, e.id).toBeGreaterThan(0)
    expect(r.calibration.converged).toBe(true)
    for (const x of r.calibration.residuals) expect(Math.abs(x.error), x.what).toBeLessThanOrEqual(TOL)
    expect(r.pages.every((p) => Math.abs(p.width - 595.2756) < 1e-3 && Math.abs(p.height - 841.8898) < 1e-3)).toBe(true)
    expect(r.warnings.join()).toContain('奇数页')
  })

  it('字体和字号', () => {
    const { r } = got
    const body = r.pages.flatMap((p) => p.lines).filter((l) => l.size > 11.9 && l.size < 12.1 && l.font === 'SimSun')
    expect(body.length).toBeGreaterThan(100)
    expect(body.some((l) => l.runs.some((x) => x.font.startsWith('TimesNewRoman')))).toBe(true)
    const h1 = r.pages[0]!.lines[0]!
    expect(h1.size).toBeCloseTo(15, 2)
    expect(h1.runs.map((x) => x.font)).toContain('SimHei')
    // 上标引用：字号按档案（范文是正文字号的三分之二，8 磅）
    const sup = r.pages.flatMap((p) => p.lines.flatMap((l) => l.runs)).filter((x) => x.script === 'super')
    expect(sup.length).toBeGreaterThan(10)
    for (const x of sup) expect(x.size).toBeCloseTo(itemSizePt(findItem(BASE, '引用标注', '字号')!)!, 2)
  })
})

/** 第一章、第二章，再加一章：第一章的正文段落排两遍（凑出整页都是正文的页）。只在内存里。 */
function longDoc(): Doc {
  const a = tex2doc(path.join(THESIS!, 'ch1.tex'), 1)
  const b = tex2doc(path.join(THESIS!, 'ch2.tex'), 2)
  const paras = a.parts[0]!.blocks.filter((x) => x.kind === 'paragraph')
  const blocks: Block[] = [
    { kind: 'heading', id: 'ch3-h', level: 1, label: '第三章', content: [{ t: 'text', text: '重复的正文' }] },
    ...[...paras, ...paras].map((x, i) => ({ ...x, id: `ch3-p${i}` })),
  ]
  return { version: 1, meta: {}, parts: [...a.parts, ...b.parts, { kind: 'chapter', id: 'ch3-h', blocks, footnotes: [] }] }
}

describe.skipIf(!THESIS || !FONTS)(skipTitle('另一份数值完全不同的档案（第一、二章，加一章重复正文）', { NLFM_THESIS_DIR: THESIS, NLFM_FONTS: FONTS }), () => {
  let dir: string
  let got: Awaited<ReturnType<typeof run>>
  let doc: Doc
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-test-'))
    doc = longDoc()
    got = await run(doc, testProfile, TEST_TARGETS.sizes.h1, TEST_TARGETS.sizes.h2, 9, dir, 'other')
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  const t = TEST_TARGETS
  checkAll(
    () => got,
    metrics(
      { first: t.first, last: t.last, pitch: t.pitch, lines: t.lines, left: t.left, right: t.right, h1: t.h1 },
      Object.entries(t.gaps)
        .filter(([k]) => k !== '正文>正文')
        .map(([k, v]) => {
          const [a, b] = k.split('>') as [string, string]
          return [`${a}到${b}`, a, b, v] as [string, string, string, number]
        }),
    ),
  )

  it('全文一致，三章各自另起一页', () => {
    const { r, bag } = got
    expect(r.text.same).toBe(true)
    expect(bag).toBe([...normText(docText(doc))].sort().join(''))
    expect(got.stats.position['一级标题']).toHaveLength(3)
    expect(r.calibration.converged).toBe(true)
    // 楷体缺“ø”：用确定的后备字体（这一部位的西文字体，再是宋体）补，并报出来；不再让浏览器拿系统字体补
    expect(r.warnings.join()).toContain('「ø」楷体里没有，改用宋体排')
    expect(r.warnings.join()).not.toContain('字体表以外的字体')
  })
})

describe('排不了的就报错，不出半截 PDF', () => {
  it('封面段落还没有实现', async () => {
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [{ kind: 'cover', id: 'c', blocks: [{ kind: 'paragraph', id: 'p', role: 'cover', content: [{ t: 'text', text: '封面' }] }], footnotes: [] }],
    }
    await expect(render(doc, BASE, { fonts: {} })).rejects.toBeInstanceOf(UnsupportedError)
  })

  it('档案缺排版要用的项', async () => {
    const doc: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'p', blocks: [{ kind: 'paragraph', id: 'p', role: 'body', content: [] }], footnotes: [] }] }
    const thin = { ...BASE, items: BASE.items.filter((x) => x.part !== '正文') }
    await expect(render(doc, thin, { fonts: {} })).rejects.toBeInstanceOf(ProfileUnusableError)
  })
})
