// 正文块：表的单位行、表体分隔线、独立公式、脚注。开浏览器排一份合成文档（自己的文字，和任何论文无关），
// 用 mutool（stext 取字、trace 取线，和引擎的 pdfjs 量测无关）逐项量，目标值从档案读，偏差不超过 0.05。
// 需要 NLFM_FONTS 和 STIX Two Math；没有就跳过并说明原因。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fontTableFromDir } from '../src/fonts.ts'
import { type Block, type Doc, type Inline, normText } from '../src/model.ts'
import { findItem, itemIndentPt, itemPt, itemSizePt, type PartName, type PropName } from '../src/profile.ts'

import { render, type RenderResult } from '../src/render/index.ts'
import { muLines, type MuLine, muShapes } from './helpers/blocks-mu.ts'
import { type MuChar, mutoolChars } from './helpers/mutool.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const FONTS = process.env.NLFM_FONTS
const STIX_CANDIDATES = [
  process.env.NLFM_STIX_MATH,
  ...(FONTS ? [path.join(FONTS, 'STIXTwoMath-Regular.otf'), path.join(FONTS, 'STIXTwoMath-Regular.ttf')] : []),
  '/usr/share/fonts/opentype/stix/STIXTwoMath-Regular.otf',
  '/usr/share/fonts/truetype/stix/STIXTwoMath-Regular.ttf',
  '/usr/local/share/fonts/STIXTwoMath-Regular.otf',
  '/Library/Fonts/STIXTwoMath-Regular.otf',
  (() => {
    try {
      const hit = execFileSync('fc-match', ['-f', '%{file}', 'STIX Two Math'], { encoding: 'utf8' }).trim()
      return /STIXTwoMath/i.test(hit) ? hit : undefined
    } catch {
      return undefined
    }
  })(),
].filter((x): x is string => Boolean(x))
const STIX = STIX_CANDIDATES.find((x) => fs.existsSync(x))
const ok = !!FONTS && fs.existsSync(FONTS) && Boolean(STIX && fs.existsSync(STIX))
const TOL = 0.05

/** 档案里的目标值（pt）。 */
const pt = (part: PartName, prop: PropName, opts: Parameters<typeof findItem>[3] = {}) => {
  const it = findItem(BASE, part, prop, opts)!
  return prop === '字号' ? itemSizePt(it)! : itemPt(it)!
}
const gap = (from: PartName, to: PartName, prop: PropName = '段前') => itemPt(findItem(BASE, to, prop, { pair: { from, to } }) ?? findItem(BASE, from, prop, { pair: { from, to } })!)!

const PHRASE = '这是检验脚注公式和表格排版用的合成文字，内容与任何论文无关，只用来占位排出若干行'
const text = (n: number, seed = 0) => {
  let s = ''
  let i = seed
  while (s.length < n) s += PHRASE[i++ % PHRASE.length]
  return s
}
const t = (s: string): Inline => ({ t: 'text', text: s })
const fn = (note: string): Inline => ({ t: 'fnref', note })
const p = (id: string, content: Inline[]): Block => ({ kind: 'paragraph', id, role: 'body', content })
const row = (...c: string[]) => c.map((x) => ({ content: [t(x)] }))
const MATHML = '<math display="block"><mrow><mi>y</mi><mo>=</mo><mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mrow><mn>2</mn><mi>c</mi></mrow></mfrac></mrow></math>'

/** 合成文档：第 1 页两条脚注；三个公式（MathML、TeX、只有文字）；跨页的表带单位行和三条分隔线；表前、表后各一条脚注。 */
function synth(p5: Inline[]): Doc {
  const blocks: Block[] = [
    { kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [t('合成测试')] },
    p('p1', [t(text(80)), fn('n1'), t(text(90, 5)), fn('n2'), t(`${text(150, 9)}。`)]),
    p('p2', [t(`${text(300, 3)}。`)]),
    { kind: 'equation', id: 'e1', math: { mathml: MATHML }, content: [t('y = (a + b) / 2c\t（1.1）')] },
    { kind: 'equation', id: 'e2', math: { tex: 'R_{lcs} = \\frac{LCS(X,Y)}{m}' }, content: [t('R_lcs = LCS(X,Y) / m\t（1.2）')] },
    p('p3', [t(`${text(120, 2)}。`)]),
    { kind: 'equation', id: 'e3', math: {}, content: [t('E = mc2\t（1.3）')] },
    p('p4', [t(`${text(500, 7)}。`)]),
    p('p5', p5),
    {
      kind: 'table', id: 't1', caption: { id: 't1c', content: [t('表 1.1：合成测试表')] }, unit: { id: 't1u', content: [t('单位：万元 RMB')] },
      rows: [row('项目', '甲', '乙'), ...Array.from({ length: 40 }, (_, i) => row(`第 ${i + 1} 行`, String(100 + i), String(200 + i)))],
      headerRows: 1, dividers: [6, 14, 27], widths: [2, 1, 1], notes: [{ id: 't1s', role: 'source', content: [t('资料来源：合成数据。')] }],
    },
    p('p6', [t(text(200, 4)), fn('n4'), t(`${text(100, 8)}。`)]),
  ]
  const notes = [
    { id: 'n1', content: [t('第一条脚注，短的。')] },
    { id: 'n2', content: [t(`第二条脚注，长一些，${text(70, 3)}，到这里结束。`)] },
    { id: 'n3', content: [t('第三条脚注 Footnote 2026。')] },
    { id: 'n4', content: [t('第四条脚注，在表的后面。')] },
  ]
  if (p5.some((x) => x.t === 'fnref' && x.note === 'n5')) notes.push({ id: 'n5', content: [t('第五条脚注：标记原来在一页的最后一行。')] })
  return { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'h1', blocks, footnotes: notes }] }
}
const P5 = text(400, 11)

const CIRCLED = /[①-⑳]/
const near = (a: number, b: number) => Math.abs(a - b) <= TOL

describe.skipIf(!HAS_BASE || (!ok))(baseTitle('正文块：单位行、分隔线、公式、脚注（合成文档，mutool 独立量）' + (!ok ? '（跳过：未设置 NLFM_FONTS 或找不到 STIX Two Math；可设 NLFM_STIX_MATH）' : '')), () => {
  let r: RenderResult
  let file: string
  let lines: MuLine[][]
  let chars: MuChar[][]
  let rules: ReturnType<typeof muShapes>['rules']
  let moved: { page: number; lastBefore: number; prev: number }
  let work: string
  let fonts: ReturnType<typeof fontTableFromDir> & { 'STIX Two Math': { regular: string } }

  afterAll(() => {
    if (work) fs.rmSync(work, { recursive: true, force: true })
  })

  beforeAll(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-body-'))
    fonts = { ...fontTableFromDir(FONTS!), 'STIX Two Math': { regular: STIX! } }
    // 先排一遍，找第 2 页最后一行落在 p5 的哪个字之后，把第五条脚注的标记放在那里（标记在一页的最后一行）
    const first = await render(synth([t(P5), fn('n3'), t(`${text(60, 1)}。`)]), BASE, { fonts, workDir: work })
    const e = first.map.find((x) => x.id === 'p5')!
    const seg = e.segments.find((s) => s.page === 2)!
    const lastY = seg.baselines.at(-1)!
    const before = e.segments.filter((s) => s.page < 2).flatMap((s) => s.baselines.map((y) => [s.page, y] as const))
    const len = (pg: number, y: number) => normText(first.pages[pg - 1]!.lines.find((l) => l.baseline === y)!.text.replace(CIRCLED, '')).length
    const off = [...before, ...seg.baselines.map((y) => [2, y] as const)].reduce((n, [pg, y]) => n + len(pg, y), 0)
    moved = { page: 2, lastBefore: lastY, prev: seg.baselines.at(-2)! }
    r = await render(synth([t(P5.slice(0, off)), fn('n5'), t(P5.slice(off)), fn('n3'), t(`${text(60, 1)}。`)]), BASE, { fonts, workDir: work })
    file = path.join(work, 'body.pdf')
    fs.writeFileSync(file, r.pdf)
    chars = mutoolChars(file)
    lines = muLines(chars)
    rules = muShapes(file, chars.length).rules
    // 看图用：单位行和分隔线、公式、脚注页
    execFileSync('mutool', ['draw', '-q', '-r', '80', '-o', path.join(work, 'page-%d.png'), file], { stdio: 'ignore' })
    console.log(`合成文档排成 ${chars.length} 页，图在 ${work}；脚注：排了 ${r.footnotes?.passes} 遍，${r.footnotes?.ms} ms；`, JSON.stringify(r.footnotes?.pages))
  }, 600_000)

  it('排版前后文字一致（脚注的文字也核对），没有多出来的字体', () => {
    expect(r.text.unmatched).toEqual([])
    expect(r.text.missing).toEqual([])
    expect(r.text.same).toBe(true)
    expect(r.warnings.filter((w) => !/奇数页|按文字排/.test(w))).toEqual([])
    expect(r.warnings.join()).toContain('公式 e3 按文字排')
  })

  it('脚注：每条和标记在同一页，每页从①编起；第 1 页两条；一页的最后一行上的标记跟着脚注走', () => {
    const rep = r.footnotes!
    expect(rep.pages.length).toBeGreaterThanOrEqual(3)
    expect(rep.pages.some((x) => x.notes.length >= 2)).toBe(true)
    for (const pg of rep.pages) {
      expect(pg.labels[0]).toBe('①')
      // 标记：正文行里的上标带圈数字（mutool 的字）
      const marks = chars[pg.page - 1]!.filter((c) => CIRCLED.test(c.c) && near(c.size, pt('脚注', '字号', { slot: 'mark' })))
      expect(marks.map((c) => c.c).sort()).toEqual([...pg.labels].sort())
    }
    // 第五条：原来在第 2 页最后一行；现在和它的脚注在同一页
    const n5 = rep.pages.find((x) => x.notes.includes('n5'))!
    expect(n5).toBeTruthy()
    console.log(`第五条脚注的标记原来在第 ${moved.page} 页最后一行（${moved.lastBefore}），排定后脚注在第 ${n5.page} 页`)
  })

  it('脚注的格式项（字体字号、行距、末行位置、序号、脚注线、离正文的距离）', () => {
    const want = {
      size: pt('脚注', '字号'),
      pitch: pt('脚注', '行距'),
      bottom: pt('脚注', '下边距'),
      sep: itemPt(findItem(BASE, '脚注', '分隔符')!)!,
      markSize: pt('脚注', '字号', { slot: 'mark' }),
      markRaise: pt('脚注', '位置', { slot: 'mark' }),
      numSize: pt('脚注', '字号', { slot: 'num' }),
      numRaise: pt('脚注', '位置', { slot: 'num' }),
      rule: findItem(BASE, '脚注', '线型')!.value as number,
      ruleLen: pt('脚注', '其他', { slot: 'rule' }),
      ruleAbove: pt('脚注', '位置', { slot: 'rule' }),
      clear: gap('正文', '脚注'),
    }
    const got: Record<string, number[]> = {}
    const put = (k: string, v: number) => (got[k] ??= []).push(Math.round(v * 1000) / 1000)
    for (const pg of r.footnotes!.pages) {
      const sep = rules.filter((x) => x.page === pg.page && near(x.x0, 90) && x.x1 - x.x0 < 200).at(-1)!
      expect(sep, `第 ${pg.page} 页的脚注线`).toBeTruthy()
      put('rule', sep.bottom - sep.top)
      put('ruleLen', sep.x1 - sep.x0)
      const foot = lines[pg.page - 1]!.filter((l) => l.y > sep.top)
      const body = lines[pg.page - 1]!.filter((l) => l.y < sep.top && l.y > 80)
      expect(foot.length).toBe(pg.lines)
      put('ruleAbove', foot[0]!.y - sep.top)
      put('bottom', foot.at(-1)!.y)
      put('clearMin', foot[0]!.y - body.at(-1)!.y)
      foot.slice(1).forEach((l, i) => put('pitch', l.y - foot[i]!.y))
      for (const l of foot) {
        const main = l.chars.filter((c) => c.size > want.numSize + 1)
        for (const c of main) put('size', c.size)
        expect(main.some((c) => /SimSun/.test(c.font))).toBe(true)
        const num = l.chars.filter((c) => CIRCLED.test(c.c))
        if (!num.length) continue
        put('numSize', num[0]!.size)
        put('numRaise', main[0]!.y - num[0]!.y)
        put('sep', main[0]!.x0 - num[0]!.x1)
        put('numX', num[0]!.x0)
      }
      const latin = foot.flatMap((l) => l.chars).filter((c) => /[A-Za-z0-9]/.test(c.c))
      for (const c of latin) expect(c.font).toMatch(/TimesNewRoman/)
      for (const l of body)
        for (const c of l.chars.filter((x) => CIRCLED.test(x.c))) {
          put('markSize', c.size)
          put('markRaise', l.y - c.y)
        }
    }
    console.log('脚注量到的值', JSON.stringify(got), '目标', JSON.stringify(want))
    for (const k of ['size', 'pitch', 'bottom', 'sep', 'markSize', 'markRaise', 'numSize', 'numRaise', 'rule', 'ruleLen', 'ruleAbove'] as const)
      for (const v of got[k]!) expect(Math.abs(v - want[k]), `${k} ${v} 目标 ${want[k]}`).toBeLessThanOrEqual(TOL)
    for (const v of got.numX!) expect(v).toBeCloseTo(90, 1)
    for (const v of got.clearMin!) expect(v).toBeGreaterThanOrEqual(want.clear - TOL)
  })

  it('没有脚注的页照常排：首行在页首；标记在末行的那一页只少了那一行（标记行带着脚注挪到下一页）', () => {
    const withNotes = new Set(r.footnotes!.pages.map((x) => x.page))
    const top = itemPt(findItem(BASE, '页边距', '上边距')!)!
    expect(withNotes.has(moved.page)).toBe(false)
    const body = lines[moved.page - 1]!.filter((l) => l.y > 80 && l.y < 760)
    expect(body[0]!.y).toBeCloseTo(top, 1)
    // 第 1 页有脚注，第 2 页的内容和第一遍一样（第一遍也已经按第 1 页的脚注排过），末行是原来的倒数第二行
    expect(Math.abs(body.at(-1)!.y - moved.prev)).toBeLessThanOrEqual(TOL)
    console.log(`第 ${moved.page} 页：原末行 ${moved.lastBefore}（带第五条标记），现末行 ${body.at(-1)!.y}`)
  })

  it('表的单位行：右上方，字体字号，和表名、表的距离', () => {
    const all = lines.flat()
    const unit = all.find((l) => l.text.startsWith('单位：万元'))!
    const cap = all.find((l) => l.text.startsWith('表1.1'))!
    const head = all.find((l) => l.page === unit.page && l.text.startsWith('项目') && l.y > unit.y)!
    const got = { right: unit.x1, size: unit.size, capUnit: unit.y - cap.y, unitRow: head.y - unit.y }
    const want = { right: 595.276 - 90, size: pt('表格', '字号'), capUnit: gap('表题', '表格'), unitRow: gap('表格', '表内文字', '段后') }
    console.log('单位行', JSON.stringify(got), '目标', JSON.stringify(want))
    for (const k of Object.keys(want) as (keyof typeof want)[]) expect(Math.abs(got[k] - want[k]), k).toBeLessThanOrEqual(TOL)
    expect(unit.chars.filter((c) => /[单位万元]/.test(c.c)).every((c) => /SimSun/.test(c.font))).toBe(true)
    expect(unit.chars.filter((c) => /[A-Z]/.test(c.c)).every((c) => /TimesNewRoman/.test(c.font) && !/Bold/.test(c.font))).toBe(true)
    // 续表不重复单位行
    expect(all.filter((l) => l.text.startsWith('单位：万元'))).toHaveLength(1)
  })

  it('表体分隔线：粗细、离上一行基线的距离、隔线两行的基线距离', () => {
    const all = lines.flat()
    const want = { thick: findItem(BASE, '表格', '线型', { slot: 'divider' })!.value as number, top: pt('表格', '位置', { slot: 'divider' }), across: pt('表内文字', '行距') }
    const out: { row: number; thick: number; top: number; across: number }[] = []
    for (const k of [6, 14, 27]) {
      const a = all.find((l) => l.text.startsWith(`第${k}行`))!
      const b = all.find((l) => l.text.startsWith(`第${k + 1}行`))!
      // 分隔线正好在断页处时，线留在上一页那一行下面，下一行在下一页
      const rule = rules.find((x) => x.page === a.page && x.top > a.y && (b.page !== a.page || x.top < b.y) && x.top < a.y + 10 && x.x1 - x.x0 > 300)!
      expect(rule, `第 ${k} 行下面的分隔线`).toBeTruthy()
      out.push({ row: k, thick: rule.bottom - rule.top, top: rule.top - a.y, across: b.page === a.page ? b.y - a.y : NaN })
    }
    console.log('分隔线', JSON.stringify(out), '目标', JSON.stringify(want))
    for (const x of out) {
      expect(Math.abs(x.thick - want.thick)).toBeLessThanOrEqual(TOL)
      expect(Math.abs(x.top - want.top)).toBeLessThanOrEqual(TOL)
      if (!Number.isNaN(x.across)) expect(Math.abs(x.across - (want.across + want.thick))).toBeLessThanOrEqual(TOL)
    }
  })

  it('公式：编号靠右伸出版心、字号、公式左边空两格，和前后的距离', () => {
    const all = lines.flat()
    const no = (k: number) => all.find((l) => l.text.endsWith(`（1.${k}）`))!
    // 正文行：有宋体字的小四行（公式的分子、分母那几行只有数学字体）
    const text = (x: MuLine) => x.size > 11.9 && x.chars.some((c) => /SimSun/.test(c.font))
    const before = (l: MuLine) => all.filter((x) => x.page === l.page && x.y < l.y - 1 && text(x)).at(-1)!
    const after = (l: MuLine) => all.filter((x) => x.page === l.page && x.y > l.y + 1 && text(x)).at(0)!
    const e1 = no(1)
    const e2 = no(2)
    const e3 = no(3)
    const indent = itemIndentPt(findItem(BASE, '公式', '首行缩进')!, pt('公式', '字号'))!
    const right = 595.276 - pt('公式', '右边距')
    const got = {
      right: [e1, e2, e3].map((l) => l.x1),
      size: [e1, e2, e3].map((l) => l.chars.filter((c) => /[（）\d.]/.test(c.c)).map((c) => c.size)).flat(),
      left: [e1, e2, e3].map((l) => l.x0 - 90),
      bodyEq: e1.y - before(e1).y,
      eqEq: e2.y - e1.y,
      eqBody: after(e2).y - e2.y,
    }
    const want = { right, size: pt('公式', '字号'), left: indent, bodyEq: gap('正文', '公式'), eqEq: gap('公式', '公式'), eqBody: gap('公式', '正文', '段后') }
    console.log('公式', JSON.stringify(got), '目标', JSON.stringify(want))
    for (const v of got.right) expect(Math.abs(v - want.right)).toBeLessThanOrEqual(TOL)
    for (const v of got.size) expect(Math.abs(v - want.size)).toBeLessThanOrEqual(TOL)
    for (const v of got.left) expect(Math.abs(v - want.left)).toBeLessThanOrEqual(0.5) // 公式的第一个字形有左侧空白，只量到半磅
    for (const k of ['bodyEq', 'eqEq', 'eqBody'] as const) expect(Math.abs(got[k] - want[k]), k).toBeLessThanOrEqual(TOL)
    // 编号括号宋体、数字 Times New Roman；公式的字用数学字体
    expect(e1.chars.filter((c) => /[（）]/.test(c.c)).every((c) => /SimSun/.test(c.font))).toBe(true)
    expect(e1.chars.filter((c) => /\d/.test(c.c)).every((c) => /TimesNewRoman/.test(c.font))).toBe(true)
    expect(all.some((l) => l.page === e1.page && l.chars.some((c) => c.c === '𝑦'))).toBe(true)
  })
})
