import { degrees, PDFDocument, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { extractLines, groupLines, type Run } from '../src/measure/index.ts'
import { type FlowEntry, layoutStats } from '../src/measure/stats.ts'

/** 用 pdf-lib 画一页已知位置的字：y 是从纸张上沿量的基线。 */
async function knownPdf() {
  const doc = await PDFDocument.create()
  const page = doc.addPage([595.28, 841.89])
  const helv = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const H = page.getHeight()
  const put = (text: string, x: number, y: number, size: number, font = helv) => page.drawText(text, { x, y: H - y, size, font })
  put('Hello World', 100, 200, 12)
  const w = helv.widthOfTextAtSize('Hello World', 12)
  put('[1]', 100 + w, 196, 8) // 上标：小字、基线高 4pt
  put('Second line', 90, 223.4, 12)
  put('Heading', 90, 260, 14, bold)
  put('footnote text', 90, 760, 9)
  return { bytes: await doc.save(), w }
}

describe('从 PDF 取行', () => {
  it('基线、左右边界、字号、字体、文字，上标并进所在行', async () => {
    const { bytes, w } = await knownPdf()
    const [page] = await extractLines(bytes)
    expect(page!.height).toBeCloseTo(841.89, 3)
    const lines = page!.lines
    expect(lines.map((l) => l.text)).toEqual(['Hello World[1]', 'Second line', 'Heading', 'footnote text'])
    const [a, b, c, d] = lines as [(typeof lines)[0], (typeof lines)[0], (typeof lines)[0], (typeof lines)[0]]
    expect(a.baseline).toBeCloseTo(200, 2)
    expect(a.x0).toBeCloseTo(100, 2)
    expect(a.size).toBeCloseTo(12, 3)
    expect(a.font).toBe('Helvetica')
    expect(a.runs.find((r) => r.text === '[1]')).toMatchObject({ script: 'super' })
    expect(a.x1).toBeGreaterThan(100 + w) // 含上标
    expect(b.baseline - a.baseline).toBeCloseTo(23.4, 2)
    expect(b.x0).toBeCloseTo(90, 2)
    expect(c.font).toBe('Helvetica-Bold')
    expect(c.size).toBeCloseTo(14, 3)
    expect(d.baseline).toBeCloseTo(760, 2)
    expect(d.size).toBeCloseTo(9, 3)
  })

  it('下标并进上面一行；离得远的小字自成一行', () => {
    const run = (text: string, x0: number, baseline: number, size: number): Run => ({ text, x0, x1: x0 + 10, baseline, size, font: 'F' })
    const lines = groupLines(1, [run('H', 90, 100, 12), run('2', 100, 102, 8), run('O', 110, 100, 12), run('note', 90, 140, 8), run(' ', 200, 100, 12)])
    expect(lines.map((l) => l.text)).toEqual(['H2O ', 'note'])
    expect(lines[0]!.runs[1]).toMatchObject({ script: 'sub' })
    expect(lines[0]!.x1).toBe(120) // 空白不算位置
  })

  it('同一基线上相距很远的字仍是一行（不拆栏）；小字号的上下标并进所在行', () => {
    const run = (text: string, x0: number, baseline: number, size = 12): Run => ({ text, x0, x1: x0 + 10, baseline, size, font: 'F' })
    expect(groupLines(1, [run('左栏', 90, 100), run('右栏', 300, 100)]).map((l) => l.text)).toEqual(['左栏右栏'])
    expect(groupLines(1, [run('H', 90, 100), run('2', 100, 102, 8), run('O', 110, 100)]).map((l) => l.text)).toEqual(['H2O'])
  })

  it('行首上标后面还有正文时，基线和字号取正文主体', () => {
    const script: Run = { text: '[12]', x0: 90, x1: 104, baseline: 95.9, size: 8, font: 'SimSun' }
    const body: Run = { text: '正文主体文字', x0: 104, x1: 194, baseline: 100, size: 12, font: 'SimSun' }
    const [line] = groupLines(1, [script, body])
    expect(line).toMatchObject({ text: '[12]正文主体文字', baseline: 100, size: 12, font: 'SimSun' })
    expect(line!.runs[0]).toMatchObject({ script: 'super' })
  })
})

describe('版式统计', () => {
  const seg = (page: number, first: number, n: number, pitch: number, x0 = 90, x1 = 505) => ({
    page,
    baselines: Array.from({ length: n }, (_, i) => first + i * pitch),
    x0,
    x1,
  })
  it('间距、行距、页首位置、满页的末行和行数、左右边界', () => {
    const entries: FlowEntry[] = [
      { id: 'h1', part: '一级标题', segments: [seg(1, 117, 1, 23.4, 250, 340)] },
      { id: 'h2', part: '二级标题', segments: [seg(1, 171.9, 1, 23.4, 90, 200)] },
      { id: 'p1', part: '正文', segments: [seg(1, 204.5, 5, 23.4)] },
      { id: 'p2', part: '正文', segments: [seg(1, 321.5, 18, 23.4), seg(2, 88.1, 29, 23.4), seg(3, 88.1, 3, 23.4)] },
      { id: 'h3', part: '三级标题', segments: [seg(3, 88.1 + 2 * 23.4 + 35.4, 1, 23.4, 90, 150)] },
    ]
    const s = layoutStats(entries, 595.276)
    expect(s.gaps['一级标题>二级标题']).toEqual([54.9])
    expect(s.gaps['正文>正文']).toEqual([23.4])
    expect(s.gaps['正文>三级标题']).toEqual([35.4])
    expect(s.gaps['正文>二级标题']).toBeUndefined()
    expect(new Set(s.pitch['正文'])).toEqual(new Set([23.4]))
    expect(s.position).toEqual({ 一级标题: [117], 正文: [88.1, 88.1] })
    // 第 2 页整页正文、第 3 页第一行也是正文：算满页
    expect(s.lastBaseline).toEqual([743.3])
    expect(s.linesPerPage).toEqual([29])
    expect(s.marginLeft['正文']).toBe(90)
    expect(s.marginRight['正文']).toBe(90.276)
  })
})

describe('斜体、旋转', () => {
  it('合成的斜体（文字矩阵带错切）照常取出、标成斜体；字体名带 Italic 的也是；竖排、旋转的字不取，记个数', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595.28, 841.89])
    const helv = await doc.embedFont(StandardFonts.Helvetica)
    const italic = await doc.embedFont(StandardFonts.TimesRomanItalic)
    const H = page.getHeight()
    // pdf-lib 的 ySkew 写进文字矩阵的 c（字往右斜，基线不动），即 Word、浏览器合成斜体的做法
    page.drawText('Slanted by matrix', { x: 90, y: H - 200, size: 12, font: helv, ySkew: degrees(12) })
    page.drawText('Italic by name', { x: 90, y: H - 230, size: 12, font: italic })
    page.drawText('Upright', { x: 90, y: H - 260, size: 12, font: helv })
    page.drawText('Turned', { x: 300, y: H - 400, size: 12, font: helv, rotate: degrees(90) })
    const [p] = await extractLines(await doc.save())
    const at = (y: number) => p!.lines.find((l) => Math.abs(l.baseline - y) < 0.01)
    expect(at(200)?.text).toBe('Slanted by matrix')
    expect(at(200)!.size).toBeCloseTo(12, 3)
    expect(at(200)!.runs[0]!.italic).toBe(true)
    expect(at(230)!.runs[0]!.italic).toBe(true)
    expect(at(260)!.runs[0]!.italic).toBeUndefined()
    expect(p!.lines.map((l) => l.text)).not.toContain('Turned')
    expect(p!.unread).toBe(1)
    expect(p!.rotate).toBeUndefined()
  })

  it('整页旋转 90 度的页：记下旋转角度', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595.28, 841.89])
    page.setRotation(degrees(90))
    page.drawText('Landscape page', { x: 90, y: 700, size: 12, font: await doc.embedFont(StandardFonts.Helvetica), rotate: degrees(90) })
    const [p] = await extractLines(await doc.save())
    expect(p!.rotate).toBe(90)
    expect(p!.width).toBeCloseTo(841.89, 2)
    expect(p!.height).toBeCloseTo(595.28, 2)
    expect(p!.lines.map((l) => l.text)).toContain('Landscape page')
  })

  it('反向文字的左右坐标取小和大', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595.28, 841.89])
    page.drawText('Backwards', { x: 200, y: 600, size: 12, font: await doc.embedFont(StandardFonts.Helvetica), rotate: degrees(180) })
    const [p] = await extractLines(await doc.save())
    const line = p!.lines.find((l) => l.text.includes('Backwards'))!
    expect(line.x1).toBeGreaterThan(line.x0)
  })
})
