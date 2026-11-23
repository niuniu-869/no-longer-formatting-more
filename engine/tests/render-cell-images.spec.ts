// 表格单元格里的图片（几张图并排放在无框表格里，一格一张图、下面一格是子图题）：排进格子、认图时不和后面的图搞混、
// 浏览器画不出来的格式（WMF）留空白并列成要人看的事、导出 Word 时写成格子里的图片。图片和文字都是合成的。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { exportDocx } from '../src/export/index.ts'
import { fontTableFromDir, type FontTable } from '../src/fonts.ts'
import { readZip } from '../src/ingest/zip.ts'
import type { Doc, Inline } from '../src/model.ts'
import { genericCn } from '../src/profiles/index.ts'
import { extractImages } from '../src/render/blocks/figure.ts'
import { typeset } from '../src/render/index.ts'
import { png } from './helpers/tex2doc.ts'

const FONTS = process.env.NLFM_FONTS
const t = (text: string): Inline => ({ t: 'text', text })

describe.skipIf(!FONTS)('表格单元格里的图片', () => {
  let fonts: FontTable
  let dir: string
  let doc: Doc
  beforeAll(() => {
    fonts = fontTableFromDir(FONTS!)
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-cellimg-'))
    const img = (name: string, w: number, h: number, k: number) => {
      const f = path.join(dir, name)
      fs.writeFileSync(f, png(w, h, (x, y) => (x * k + y) & 0xff))
      return f
    }
    const wmf = path.join(dir, 'formula.wmf')
    fs.writeFileSync(wmf, Buffer.from([0xd7, 0xcd, 0xc6, 0x9a, 0, 0]))
    const cell = (content: Inline[]) => ({ content })
    doc = {
      version: 1,
      meta: {},
      parts: [
        {
          kind: 'chapter',
          id: 'c1',
          footnotes: [],
          blocks: [
            { kind: 'heading', id: 'h1', level: 1, label: '1', content: [t('合成的标题')] },
            { kind: 'paragraph', id: 'p1', role: 'body', content: [t('下面是并排的两张合成图。')] },
            {
              kind: 'table',
              id: 'tb1',
              headerRows: 0,
              notes: [],
              // 宽 200 磅的两张图并排，比版心一半宽：格子里等比缩小
              rows: [
                [cell([{ t: 'image', src: img('a.png', 200, 100, 3), width: 260, height: 130 }]), cell([{ t: 'image', src: img('b.png', 200, 100, 5), width: 260, height: 130 }])],
                [cell([t('(a) 合成子图甲')]), cell([t('(b) 合成子图乙')])],
              ],
            },
            { kind: 'paragraph', id: 'p2', role: 'figure-caption', content: [t('图 1.1 合成的并排图')] } as unknown as Doc['parts'][number]['blocks'][number],
            { kind: 'figure', id: 'f1', image: { src: img('c.png', 120, 60, 7), width: 120, height: 60 }, caption: { id: 'f1c', content: [t('图 1.2 合成的单张图')] }, notes: [] },
            { kind: 'table', id: 'tb2', headerRows: 0, notes: [], rows: [[cell([{ t: 'image', src: wmf, width: 30, height: 15 }]), cell([t('（1.1）')])]] },
            { kind: 'paragraph', id: 'p3', role: 'body', content: [t('后面的正文。')] },
          ],
        },
      ],
    }
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('排进格子、比格子宽的等比缩小；后面的图认到自己的图片；WMF 留空白、列成要人看的事', async () => {
    const r = await typeset(doc, genericCn, { fonts, workDir: dir })
    expect(r.text).toEqual({ same: true, unmatched: [], missing: [], replacements: [] })
    const imgs = await extractImages(r.pdf)
    expect(imgs).toHaveLength(3) // 两张格子里的图 + 一张图；WMF 不进 PDF
    const [a, b, c] = [...imgs].sort((x, y) => x.page - y.page || x.top - y.top || x.x0 - y.x0)
    // 并排：同一行，左右排开，宽高比不变，没有超出版心
    expect(Math.abs(a!.top - b!.top)).toBeLessThan(1)
    expect(a!.x1).toBeLessThanOrEqual(b!.x0)
    expect(b!.x1).toBeLessThanOrEqual(r.spec.paper.width - r.spec.right + 0.5)
    expect((a!.x1 - a!.x0) / (a!.bottom - a!.top)).toBeCloseTo(2, 1)
    expect(a!.x1 - a!.x0).toBeLessThan(260)
    // 图 f1 认到的是第三张图片（不是格子里的）
    const f1 = r.map.find((e) => e.id === 'f1')!
    expect(f1.segments[0]).toMatchObject({ page: c!.page, baselines: [c!.top, c!.bottom] })
    // 子图题照常对上；并排图后面的图题不当成“旁边没有图”
    expect(r.map.find((e) => e.id === 'tb1')!.segments.length).toBeGreaterThan(0)
    expect(r.review?.some((x) => x.where.includes('p2'))).toBe(false)
    expect(r.review).toContainEqual(expect.objectContaining({ where: '表 tb2', what: expect.stringContaining('formula.wmf') }))
  })

  it('导出 Word：格子里的图片写成格子里的 w:drawing', () => {
    const out = exportDocx(doc, genericCn, { baseDir: dir })
    const xml = readZip(out.docx).get('word/document.xml')!.read().toString('utf8')
    const cells = [...xml.matchAll(/<w:tc>(.*?)<\/w:tc>/gs)].map((m) => m[1]!)
    expect(cells.filter((c) => c.includes('<w:drawing>'))).toHaveLength(3)
    // 260 磅宽的图按原稿的显示尺寸写（单元格比它窄时 Word 自己缩）
    expect(xml).toContain(`cx="${260 * 12700}"`)
  })
})
