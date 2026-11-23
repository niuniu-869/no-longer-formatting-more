// P14 量具 try-page：交来的格式项缺的按 generic-cn 补；档案不合格时列问题不排；排出来量的一级标题位置、字号和交的一致。
// 补项和校验不开浏览器；真排要 NLFM_FONTS，没有就跳过。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { main } from '../src/cli.ts'
import type { FormatItem } from '../src/profile.ts'
import { genericCn } from '../src/profiles/index.ts'
import { fillFromGeneric, tryPage, type TryPageResult } from '../src/render/trypage.ts'
import { skipTitle } from './helpers/skip.ts'

const FONTS = process.env.NLFM_FONTS
const user = { kind: 'user' as const }
const h1Position: FormatItem = { id: 'h1.position', part: '一级标题', prop: '位置', value: 120, unit: '磅', say: '章标题首行基线距纸张上沿 120 磅', source: user }
const h1Size: FormatItem = { id: 'h1.size', part: '一级标题', prop: '字号', value: '小二', unit: '字号名', say: '小二号', source: user }
const bodyPitch: FormatItem = { id: 'body.pitch', part: '正文', prop: '行距', value: 20, unit: '磅', say: '固定值 20 磅', source: user }

describe('try-page 补项和校验（不开浏览器）', () => {
  it('同一部位同一属性不补；版心交了一项就不补正文/数量', () => {
    const { items, filled } = fillFromGeneric([h1Position, h1Size, bodyPitch])
    const ids = filled.map((x) => x.id)
    expect(ids).not.toContain('h1.position')
    expect(ids).not.toContain('h1.size')
    expect(ids).not.toContain('body.pitch')
    expect(ids).not.toContain('body.lines')
    expect(ids).toContain('page.bottom')
    expect(ids).toContain('h1.font')
    expect(items).toHaveLength(3 + filled.length)
    expect(filled.length).toBe(genericCn.items.length - 4)
  })

  it('交了正文/数量就也不补页边距/下边距；段前段后按同一对部位算；id 撞了的补项改名', () => {
    const lines: FormatItem = { id: 'body.lines', part: '正文', prop: '数量', value: 30, unit: '行', say: '每页 30 行', source: user }
    // 交的是“一级标题→二级标题”的段后（写在前一块），generic-cn 的那一对写的是段前：不再补
    const after: FormatItem = { id: 'gap.h1-h2', part: '一级标题', prop: '段后', pair: { from: '一级标题', to: '二级标题' }, value: 40, unit: '磅', say: '空 40 磅', source: user }
    // id 和 generic-cn 的 h1.font 撞了、但说的是别的属性
    const clash: FormatItem = { id: 'h1.font', part: '二级标题', prop: '字体', value: '楷体', unit: '无', say: '楷体', source: user }
    const { filled } = fillFromGeneric([lines, after, clash])
    const ids = filled.map((x) => x.id)
    expect(ids).not.toContain('page.bottom')
    expect(filled.some((x) => x.pair?.from === '一级标题' && x.pair?.to === '二级标题')).toBe(false)
    expect(ids).not.toContain('h2.font')
    expect(ids).toContain('h1.font.default')
    expect(filled.find((x) => x.id === 'h1.font.default')).toMatchObject({ part: '一级标题', prop: '字体' })
  })

  it('档案不合格：列出 validateProfile 的问题，不排、不崩', async () => {
    const bad = [{ ...h1Size, value: '超大' }]
    const r = await tryPage({ items: bad }, { fonts: {} })
    expect(r.ok).toBe(false)
    expect(r.problems?.some((p) => p.id === 'h1.size' && p.message.includes('字号'))).toBe(true)
    expect(r.parts).toEqual([])
    const r2 = await tryPage({ nope: 1 }, { fonts: {} })
    expect(r2.ok).toBe(false)
    await expect(tryPage([], { fonts: {}, parts: ['封面'] })).rejects.toThrow(/不能试排/)
  })

  it('命令行：不合格的格式项退出 1，--parts 有不能排的部位退出 2', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p14-try-'))
    try {
      const f = path.join(dir, 'bad.json')
      fs.writeFileSync(f, JSON.stringify([{ ...h1Size, value: '超大' }]))
      let out = ''
      expect(await main(['try-page', '--items', f, '--fonts', dir], (s) => (out += s))).toBe(1)
      expect(out).toContain('h1.size')
      expect(await main(['try-page', '--items', f, '--fonts', dir, '--parts', '正文,封面'], () => {})).toBe(2)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe.skipIf(!FONTS)(skipTitle('try-page 真排（合成文字）', { NLFM_FONTS: FONTS }), () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p14-try-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('一级标题的位置和交的值差不超过 1pt、字号一致；正文行距照交的；PDF 写到 --out', async () => {
    const items = path.join(dir, 'items.json')
    fs.writeFileSync(items, JSON.stringify({ items: [h1Position, h1Size, bodyPitch] }))
    let out = ''
    const t0 = Date.now()
    const code = await main(['try-page', '--items', items, '--fonts', FONTS!, '--out', path.join(dir, 'out'), '--json'], (s) => (out += s))
    expect(code).toBe(0)
    expect(Date.now() - t0).toBeLessThan(120_000)
    const r = JSON.parse(out) as TryPageResult
    expect(r.ok).toBe(true)
    expect(r.pdf).toBe(path.join(dir, 'out', 'try-page.pdf'))
    expect(fs.existsSync(r.pdf!)).toBe(true)
    expect(r.parts.map((p) => p.part)).toEqual(['正文', '一级标题', '二级标题'])

    const h1 = r.parts.find((p) => p.part === '一级标题')!
    expect(Math.abs(h1.position! - 120)).toBeLessThanOrEqual(1)
    expect(h1.size).toBe(18)
    expect(h1.cjk?.family).toBe('黑体')
    expect(h1.bold).toBe(true)
    expect(h1.align).toBe('center')

    const body = r.parts.find((p) => p.part === '正文')!
    expect(body.pitch).toBeCloseTo(20, 1)
    expect(body.size).toBe(12)
    expect(body.align).toBe('justify')
    expect(body.position).toBeCloseTo(80.9, 1) // generic-cn 的上边距（满页正文首行基线）

    const h2 = r.parts.find((p) => p.part === '二级标题')!
    expect(h2.position).toBeUndefined()
    expect(h2.gapBefore).toBeCloseTo(36, 1) // generic-cn 的 一级标题→二级标题
    expect(r.filled.some((x) => x.id === 'h1.font')).toBe(true)
    expect(r.filled.some((x) => x.id === 'h1.position')).toBe(false)

    // 行号和 measure-page 一致
    let m = ''
    expect(await main(['measure-page', r.pdf!, '--page', String(h1.page), '--json'], (s) => (m += s))).toBe(0)
    const line = JSON.parse(m).lines.find((l: { n: number }) => l.n === h1.lines[0])
    expect(line.baseline).toBeCloseTo(h1.position!, 2)
  })
})
