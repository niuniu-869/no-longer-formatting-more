// 量图形：横线（描边的线段、填充的扁矩形）、图片、加粗（字体名、描边加粗）。用 pdf-lib 画已知位置的东西。

import { PDFDocument, rgb, setLineWidth, setTextRenderingMode, StandardFonts, TextRenderingMode } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { extractLines } from '../src/measure/index.ts'

/** 1×1 的 PNG。 */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
  (c) => c.charCodeAt(0),
)

async function graphicsPdf() {
  const doc = await PDFDocument.create()
  const page = doc.addPage([595.28, 841.89])
  const H = page.getHeight()
  const times = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  // 页眉线：描边，中线 55.92、粗 0.72 → 上沿 55.56
  page.drawLine({ start: { x: 88.6, y: H - 55.92 }, end: { x: 506.676, y: H - 55.92 }, thickness: 0.72, color: rgb(0, 0, 0) })
  // 表格线：填充的扁矩形，上沿 300、粗 0.48
  page.drawRectangle({ x: 90, y: H - 300.48, width: 300, height: 0.48, color: rgb(0, 0, 0) })
  // 白色的扁矩形不是线
  page.drawRectangle({ x: 90, y: H - 400.48, width: 300, height: 0.48, color: rgb(1, 1, 1) })
  // 图片：x 100–300，上沿 450，下沿 550
  const img = await doc.embedPng(PNG)
  page.drawImage(img, { x: 100, y: H - 550, width: 200, height: 100 })
  // 字：普通、粗体字体、描边加粗
  page.drawText('Regular text', { x: 90, y: H - 200, size: 12, font: times })
  page.drawText('Bold by name', { x: 90, y: H - 230, size: 12, font: bold })
  page.pushOperators(setTextRenderingMode(TextRenderingMode.FillAndOutline), setLineWidth(0.343))
  page.drawText('Stroked bold', { x: 90, y: H - 260, size: 12, font: times })
  page.pushOperators(setTextRenderingMode(TextRenderingMode.Fill), setLineWidth(1))
  page.drawText('Regular again', { x: 90, y: H - 600, size: 12, font: times })
  return doc.save()
}

describe('量图形', () => {
  it('横线：描边线段的上沿和粗细、填充扁矩形；白色的不算', async () => {
    const [p] = await extractLines(await graphicsPdf())
    const rules = p!.rules!
    expect(rules).toHaveLength(2)
    expect(rules[0]).toMatchObject({ how: 'stroke' })
    expect(rules[0]!.top).toBeCloseTo(55.56, 3)
    expect(rules[0]!.thickness).toBeCloseTo(0.72, 3)
    expect(rules[0]!.x0).toBeCloseTo(88.6, 3)
    expect(rules[0]!.x1).toBeCloseTo(506.676, 3)
    expect(rules[1]).toMatchObject({ how: 'fill' })
    expect(rules[1]!.top).toBeCloseTo(300, 3)
    expect(rules[1]!.thickness).toBeCloseTo(0.48, 3)
  })

  it('图片：位置和大小', async () => {
    const [p] = await extractLines(await graphicsPdf())
    expect(p!.images).toHaveLength(1)
    const im = p!.images![0]!
    expect(im.kind).toBe('image')
    expect(im.x0).toBeCloseTo(100, 3)
    expect(im.x1).toBeCloseTo(300, 3)
    expect(im.top).toBeCloseTo(450, 3)
    expect(im.bottom).toBeCloseTo(550, 3)
  })

  it('加粗：字体名带 Bold，或 Tr 2 加线宽的描边加粗；其余不是', async () => {
    const [p] = await extractLines(await graphicsPdf())
    const at = (y: number) => p!.lines.find((l) => Math.abs(l.baseline - y) < 0.01)!
    expect(at(200).bold).toBeFalsy()
    expect(at(230).bold).toBe(true)
    expect(at(260).bold).toBe(true)
    expect(at(260).runs[0]!.stroke).toBeCloseTo(0.343, 3)
    expect(at(600).bold).toBeFalsy()
  })
})

describe('矢量画的图', () => {
  it('挨在一起的几个形状（外框、柱子、曲线）并成一张图；单独一个方框、横线不算', async () => {
    const doc = await PDFDocument.create()
    const page = doc.addPage([595.28, 841.89])
    const H = page.getHeight()
    // 图：外框 x 120–420、上沿 200、下沿 350，里面三根柱子和一条曲线
    page.drawRectangle({ x: 120, y: H - 350, width: 300, height: 150, borderColor: rgb(0, 0, 0), borderWidth: 0.75 })
    for (const [i, h] of [40, 90, 70].entries()) page.drawRectangle({ x: 150 + i * 80, y: H - 340, width: 40, height: h, color: rgb(0.3, 0.3, 0.6) })
    page.drawSvgPath('M 0 0 C 50 -60 100 -20 150 -80', { x: 200, y: H - 330, borderColor: rgb(1, 0, 0), borderWidth: 1 })
    // 单独一个方框：不是图
    page.drawRectangle({ x: 120, y: H - 600, width: 200, height: 60, borderColor: rgb(0, 0, 0), borderWidth: 0.5 })
    // 横线：不是图
    page.drawLine({ start: { x: 90, y: H - 700 }, end: { x: 505, y: H - 700 }, thickness: 0.5, color: rgb(0, 0, 0) })
    const [p] = await extractLines(await doc.save())
    const vec = p!.images!.filter((im) => im.kind === 'vector')
    expect(vec).toHaveLength(1)
    expect(vec[0]!.x0).toBeCloseTo(120, 0)
    expect(vec[0]!.x1).toBeCloseTo(420, 0)
    expect(vec[0]!.top).toBeCloseTo(200, 0)
    expect(vec[0]!.bottom).toBeCloseTo(350, 0)
  })
})
