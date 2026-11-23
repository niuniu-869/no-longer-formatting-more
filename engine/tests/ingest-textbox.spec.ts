// 读入：文本框、表格单元格里的自动编号和图片、读不进来的东西（任务 E2，SPEC 3.14 第 5 条）。文字都是自己编的。
//   - 文本框（DrawingML 的 wps:txbx、VML 的 v:textbox）读成块，标 textbox：正文里的排在锚点段后面，表格单元格里的排在表后面；
//     AlternateContent 的两支只读一份；文本框里套文本框各读一次；文本框里的表格照样是表格。
//   - 表格单元格里自动编号的段落，编号写进单元格的文字。
//   - 表格单元格里的图片读成格子里的行内图片；AlternateContent 的新写法是 Word 画的图形、备用写法带着现成图片的，按图片读。
//   - 读不进来的（只有形状的图形、Word 图表）逐处记进 missed，并提醒。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { readDocx } from '../src/ingest/docx.ts'
import { inlineText, type RawBlock } from '../src/model.ts'
import { buildDocx } from './helpers/docx-build.ts'

const NS =
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"'
const p = (t: string, ppr = '') => `<w:p>${ppr}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`
/** 一个文本框：DrawingML 写一份、VML 写一份（Word 的存法），内容一样。 */
const dmlBox = (inner: string) =>
  `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor ${NS}><wp:extent cx="100" cy="100"/><a:graphic><a:graphicData><wps:wsp><wps:txbx><w:txbxContent>${inner}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>` +
  `<mc:Fallback><w:pict><v:shape ${NS}><v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`
const vmlBox = (inner: string) => `<w:r><w:pict><v:shape ${NS}><v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`
const tbl = (cells: string[][]) => `<w:tbl>${cells.map((r) => `<w:tr>${r.map((c) => `<w:tc>${c}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`
const txt = (b: RawBlock) => (b.table ? b.table.rows.map((r) => r.map((c) => inlineText(c.content)).join('|')).join('/') : inlineText(b.content))

describe('文本框', () => {
  it('正文里的文本框排在锚点段后面，标 textbox，两种写法只读一份；锚点段后面的分页落在文本框内容后面', () => {
    const docx = buildDocx({
      body: [
        `<w:p><w:r><w:t>锚在这一段里</w:t></w:r>${dmlBox(p('框里的第一段') + p('框里的第二段'))}<w:r><w:br w:type="page"/></w:r></w:p>`,
        p('分页后的一段'),
        `<w:p>${vmlBox(p('只有 VML 写法的框'))}</w:p>`,
      ].join(''),
    })
    const r = readDocx(docx)
    expect(r.blocks.map(txt)).toEqual(['锚在这一段里', '框里的第一段', '框里的第二段', '分页后的一段', '只有 VML 写法的框'])
    expect(r.blocks.map((b) => !!b.clues.textbox)).toEqual([false, true, true, false, true])
    expect(r.blocks.map((b) => !!b.clues.pageBreak)).toEqual([false, false, false, true, false])
    expect(r.missed).toEqual([])
  })

  it('文本框里套文本框：各读一次；文本框里的表格是表格块', () => {
    const inner = `<w:p><w:r><w:t>外框的字</w:t></w:r>${dmlBox(p('里框的字'))}</w:p>${tbl([[p('框里表格的格子')]])}`
    const r = readDocx(buildDocx({ body: `<w:p>${dmlBox(inner)}</w:p>${p('后面的正文')}` }))
    expect(r.blocks.map(txt)).toEqual(['外框的字', '里框的字', '框里表格的格子', '后面的正文'])
    expect(r.blocks.map((b) => b.clues.shape)).toEqual(['paragraph', 'paragraph', 'table', 'paragraph'])
    expect(r.blocks.map((b) => !!b.clues.textbox)).toEqual([true, true, true, false])
  })

  it('表格单元格里的文本框：格子里的字照旧，框里的字排在这张表后面（标 textbox），不再说“没有读进来”', () => {
    const cellWithBox = `<w:p><w:r><w:t>研究生</w:t></w:r>${vmlBox(p('←格子边上的提示框'))}</w:p>`
    const r = readDocx(buildDocx({ body: tbl([[cellWithBox, p('张小明')]]) + p('表后面的一段') }))
    expect(r.blocks.map(txt)).toEqual(['研究生|张小明', '←格子边上的提示框', '表后面的一段'])
    expect(r.blocks[1]!.clues.textbox).toBe(true)
    expect(r.warnings.join('\n')).not.toMatch(/文本框.*没有读进来/)
    expect(r.missed).toEqual([])
  })
})

describe('表格单元格里的自动编号和图片', () => {
  const numbering =
    '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>' +
    '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:lvlText w:val="（%1）"/></w:lvl></w:abstractNum>' +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>'
  const np = (id: number, t: string) => p(t, `<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${id}"/></w:numPr></w:pPr>`)

  it('自动编号显示出来的文字写进格子的文字，计数接着走（表外的编号段落接着数）', () => {
    const r = readDocx(buildDocx({ numbering, body: tbl([[np(1, '第一条要求') + np(1, '第二条要求'), np(2, '甲项')]]) + np(1, '表外的第三条') }))
    expect(inlineText(r.blocks[0]!.table!.rows[0]![0]!.content)).toBe('1. 第一条要求2. 第二条要求')
    expect(r.blocks[0]!.table!.rows[0]![0]!.content.some((x) => x.t === 'br')).toBe(true)
    expect(inlineText(r.blocks[0]!.table!.rows[0]![1]!.content)).toBe('（一）甲项')
    expect(r.blocks[1]!.clues.numbering).toBe('3.')
    expect(r.warnings.join('\n')).not.toMatch(/编号没有读进来/)
  })

  it('格子里的图片读成格子里的行内图片（导出到 images 目录）；只有形状的图形、Word 图表读不进来，逐处记下位置和是什么', () => {
    const blip = `<w:r><w:drawing><wp:inline ${NS}><wp:extent cx="1270000" cy="635000"/><a:graphic><a:graphicData><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rIdPic1"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
    const shape = `<w:r><w:drawing><wp:anchor ${NS}><a:graphic><a:graphicData><wps:wsp><wps:spPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>`
    const chart = `<w:r><w:drawing><wp:inline ${NS}><a:graphic><a:graphicData><c:chart r:id="rIdChart1"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`
    const docx = buildDocx({
      rels: [{ id: 'rIdPic1', type: 'image', target: 'media/image1.png' }],
      files: [['word/media/image1.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47])]],
      body: tbl([[`<w:p>${blip}</w:p><w:p><w:r><w:t>(a) 子图甲</w:t></w:r></w:p>`, p('(b) 子图乙')]]) + `<w:p><w:r><w:t>画了个流程图</w:t></w:r>${shape}</w:p>` + `<w:p>${chart}</w:p>`,
    })
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-cellimg-'))
    try {
      const r = readDocx(docx, { imageDir: dir })
      const cell = r.blocks[0]!.table!.rows[0]![0]!.content
      expect(cell).toEqual([{ t: 'image', src: path.join(dir, 'image1.png'), width: 100, height: 50 }, { t: 'br' }, { t: 'text', text: '(a) 子图甲' }])
      expect(fs.existsSync(path.join(dir, 'image1.png'))).toBe(true)
      expect(r.missed).toHaveLength(2)
      expect(r.missed[0]!.what).toMatch(/Word 画的图形/)
      expect(r.missed[1]!.what).toMatch(/Word 图表/)
      // 每一处也各有一句提醒
      for (const m of r.missed) expect(r.warnings).toContain(`${m.what}，没有读进来（${m.at}）`)
      // 格子里的字、段落里的字不受影响
      expect(r.blocks.map(txt)).toEqual(['(a) 子图甲|(b) 子图乙', '画了个流程图'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('AlternateContent：新写法是 Word 画的图形、备用写法带着现成图片的，按图片读；备用写法也是空的，照旧记下', () => {
    const shape = `<wps:wsp><wps:spPr/></wps:wsp>`
    const alt = (fallback: string) =>
      `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor ${NS}><a:graphic><a:graphicData>${shape}</a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent></w:r></w:p>`
    const withImg = `<w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="width:120pt;height:60pt"><v:imagedata r:id="rIdPic1" o:title=""/></v:shape></w:pict>`
    const empty = `<w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="width:120pt;height:60pt"><v:imagedata o:title=""/></v:shape></w:pict>`
    const docx = buildDocx({
      rels: [{ id: 'rIdPic1', type: 'image', target: 'media/image1.png' }],
      files: [['word/media/image1.png', new Uint8Array([0x89, 0x50, 0x4e, 0x47])]],
      body: alt(withImg) + alt(empty),
    })
    const r = readDocx(docx)
    expect(r.blocks.filter((b) => b.clues.shape === 'image').map((b) => b.image)).toEqual([{ src: 'word/media/image1.png', width: 120, height: 60 }])
    expect(r.missed).toHaveLength(1)
    expect(r.missed[0]!.what).toMatch(/Word 画的图形/)
  })
})
