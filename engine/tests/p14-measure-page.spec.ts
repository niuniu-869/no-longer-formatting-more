// P14 量具 measure-page：行号、从页顶起算的基线、对齐（相对版心）、字体名。
// 前半用合成的行；后半用 pdf-lib 画一页（标准字体 Helvetica，不需要字体目录），走命令行的整条路。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { afterAll, describe, expect, it } from 'vitest'
import { main } from '../src/cli.ts'
import type { Line, PageLines } from '../src/measure/index.ts'
import { fontFamily, type MeasuredPage, measurePage } from '../src/measure/page.ts'

const H = 841.89
const line = (baseline: number, x0: number, x1: number, text: string, extra: Partial<Line> = {}): Line => ({ page: 1, baseline, x0, x1, size: 12, font: 'SimSun', text, runs: [], ...extra })

describe('measurePage（合成的行）', () => {
  // 版心 90–505（中线 297.5）
  const page: PageLines = {
    page: 1,
    width: 595.28,
    height: H,
    lines: [
      // 故意打乱顺序：行号按基线从上往下编
      line(150, 90, 505, '满行'),
      line(126, 114, 505, '首行缩进两个字的满行'),
      line(100, 220, 375, '居中的标题', { size: 16, font: 'SimHei', bold: true }),
      line(174, 90, 505, '满行二'),
      line(198, 90, 300, '段落末行'),
      line(222, 420, 505, '右对齐的落款'),
    ],
  }
  const m = measurePage([page], 1)

  it('行号从上往下 1 起，基线从页顶起算，距页底 = 页高 − 基线', () => {
    expect(m.lines.map((l) => l.n)).toEqual([1, 2, 3, 4, 5, 6])
    expect(m.lines.map((l) => l.baseline)).toEqual([100, 126, 150, 174, 198, 222])
    expect(m.lines[0]!.fromBottom).toBeCloseTo(H - 100, 2)
    expect(m.lines[0]!.text).toBe('居中的标题')
  })

  it('版心取主字号的行共有的左右端；对齐按版心判断', () => {
    expect(m.column).toEqual({ left: 90, right: 505, from: 'lines' })
    expect(m.lines.map((l) => l.align)).toEqual(['center', 'justify', 'justify', 'justify', 'left', 'right'])
    expect(m.lines[0]).toMatchObject({ size: 16, font: 'SimHei', family: '黑体', bold: true })
    expect(m.lines[2]).toMatchObject({ family: '宋体', bold: false })
  })

  it('居中容差约 3pt：偏 2pt 算居中，偏 5pt 不算', () => {
    const at = (dx: number) => measurePage([{ ...page, lines: [...page.lines.filter((l) => l.baseline !== 100), line(100, 220 + dx, 375 + dx, 't')] }], 1).lines[0]!.align
    expect(at(2)).toBe('center')
    expect(at(-2.5)).toBe('center')
    expect(at(5)).toBe('left')
  })

  it('给了版心就按给的判断', () => {
    const g = measurePage([{ ...page, lines: [line(100, 220, 375, 't')] }], 1, { column: { left: 90, right: 505 } })
    expect(g.column.from).toBe('given')
    expect(g.lines[0]!.align).toBe('center')
  })

  it('页码超出范围报错，说明共几页', () => {
    expect(() => measurePage([page], 3)).toThrow(/没有第 3 页.*共 1 页/)
  })

  it('认字体：仿宋不认成宋体', () => {
    expect(fontFamily('FangSong')).toBe('仿宋')
    expect(fontFamily('FangSong_GB2312')).toBe('仿宋')
    expect(fontFamily('SimSun')).toBe('宋体')
    expect(fontFamily('KaiTi')).toBe('楷体')
    expect(fontFamily('SimHei')).toBe('黑体')
    expect(fontFamily('TimesNewRomanPS-BoldMT')).toBe('Times New Roman')
    expect(fontFamily('Helvetica')).toBe('Arial')
    expect(fontFamily('SomethingElse')).toBeUndefined()
  })
})

describe('nlfm measure-page（pdf-lib 画的一页）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p14-measure-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('命令行：--json 的行号、页顶基线、居中；超出页码退出 1', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595.28, H])
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const size = 12
    const body = 'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor'
    const w = font.widthOfTextAtSize(body, size)
    const left = 72
    // 页顶基线 100 的标题（居中于 left..left+w），下面三行同宽的正文，再一行短的
    const title = 'Centered Title'
    const tw = font.widthOfTextAtSize(title, 16)
    page.drawText(title, { x: left + (w - tw) / 2, y: H - 100, size: 16, font })
    for (const y of [130, 150, 170]) page.drawText(body, { x: left, y: H - y, size, font })
    page.drawText('Short', { x: left, y: H - 190, size, font })
    const file = path.join(dir, 'one.pdf')
    fs.writeFileSync(file, await doc.save())

    let out = ''
    expect(await main(['measure-page', file, '--page', '1', '--json'], (s) => (out += s))).toBe(0)
    const m = JSON.parse(out) as MeasuredPage
    expect(m.lines.map((l) => l.n)).toEqual([1, 2, 3, 4, 5])
    expect(m.lines[0]!.baseline).toBeCloseTo(100, 1)
    expect(m.lines[0]!.fromBottom).toBeCloseTo(H - 100, 1)
    expect(m.lines[0]!.size).toBeCloseTo(16, 1)
    expect(m.lines[0]!.align).toBe('center')
    expect(m.lines[0]!.family).toBe('Arial')
    expect(m.lines[1]!.align).toBe('justify')
    expect(m.lines[4]!.align).toBe('left')
    expect(m.column.from).toBe('lines')
    expect(m.column.left).toBeCloseTo(left, 1)

    let human = ''
    expect(await main(['measure-page', file, '--page', '1'], (s) => (human += s))).toBe(0)
    expect(human.split('\n').filter((x) => /^\d+\t/.test(x))).toHaveLength(5)
    expect(human).toContain('居中')

    expect(await main(['measure-page', file, '--page', '2'], () => {})).toBe(1)
    expect(await main(['measure-page', file], () => {})).toBe(2)
  })
})
