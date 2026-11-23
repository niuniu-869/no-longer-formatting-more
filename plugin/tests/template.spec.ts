// 规范是 Word 模板时，代码读它的节设置、正文和各级标题的最终格式、页眉文字（template.ts，P14 第 3 项；A1 盲审根因 2a）。
// 合成的小 docx（不是哪所学校的文件）在测试里现造；第三次全跑留下的那份模板只读地跑一遍（不在就跳过）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine } from '../src/engine.ts'
import { toItem } from '../src/formatting.ts'
import { readWordTemplate } from '../src/template.ts'

let e: Engine
const made: string[] = []
beforeAll(async () => { e = await engine() })
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }) })

/** 不压缩的 zip（docx 就是 zip）。 */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8')
    const n = Buffer.from(name, 'utf8')
    const crc = zlib.crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42)
    locals.push(local, n, data)
    centrals.push(central, n)
    offset += 30 + n.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const run = (t: string, rPr = '') => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`
const para = (body: string, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${body}</w:p>`
/** 正文占位文字：不讲格式、不带“应”“须”。 */
const FILLER = '这里是正文内容的占位文字，排版时换成论文自己的段落，长度足够认出来。'

function docx(o: { body: string; header?: string; headerEven?: string; evenOdd?: boolean }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p14-template-'))
  made.push(dir)
  const file = path.join(dir, 'tpl.docx')
  const styles = `<?xml version="1.0" encoding="UTF-8"?><w:styles ${NS}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="21"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/><w:pPr><w:spacing w:line="400" w:lineRule="exact"/><w:ind w:firstLineChars="200" w:firstLine="480"/><w:jc w:val="both"/></w:pPr><w:rPr><w:sz w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/><w:basedOn w:val="a"/><w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="120"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="36"/></w:rPr></w:style>
</w:styles>`
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
<Relationship Id="rIdH2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header2.xml"/>
</Relationships>`
  const hdr = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${NS}>${body}</w:hdr>`
  const files: Record<string, string> = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/styles.xml': styles,
    'word/_rels/document.xml.rels': rels,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${o.body}</w:body></w:document>`,
    'word/settings.xml': `<?xml version="1.0" encoding="UTF-8"?><w:settings ${NS}>${o.evenOdd ? '<w:evenAndOddHeaders/>' : ''}</w:settings>`,
  }
  if (o.header !== undefined) files['word/header1.xml'] = hdr(o.header)
  if (o.headerEven !== undefined) files['word/header2.xml'] = hdr(o.headerEven)
  fs.writeFileSync(file, zip(files))
  return file
}

/** 封面一节（页边距 2.54/3.17 厘米），正文一节（上下 1985、左右 1814 twips，页眉“某某大学博士学位论文”）。 */
function template(o: { headings?: boolean; prose?: string; header?: string; headerEven?: string; evenOdd?: boolean } = {}) {
  const h = o.headings ?? true
  const body = o.prose ?? FILLER
  const coverSect = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1797" w:right="1797" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>'
  const mainSect = `<w:sectPr>${o.header !== undefined ? '<w:headerReference w:type="default" r:id="rIdH1"/>' : ''}${o.headerEven !== undefined ? '<w:headerReference w:type="even" r:id="rIdH2"/>' : ''}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1985" w:bottom="1985" w:left="1814" w:right="1814" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>`
  const ch = (t: string) => para(`${run(t)}<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="宋体"/></w:rPr><w:commentReference w:id="1"/></w:r>`, '<w:pStyle w:val="1"/>')
  const sec = (t: string) => para(run(t, '<w:rFonts w:ascii="黑体" w:hAnsi="黑体" w:eastAsia="黑体"/><w:sz w:val="32"/>'), '<w:spacing w:before="120" w:after="120"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:outlineLvl w:val="1"/>')
  return docx({
    body: [
      para(run('某某大学博士学位论文'), `<w:jc w:val="center"/>${coverSect}`),
      ...(h ? [ch('第一章  绪论')] : []),
      para(run(body)), para(run(body)),
      ...(h ? [sec('1.1  研究背景')] : []),
      para(run(body)), para(run(body)),
      ...(h ? [ch('第二章  方法')] : []),
      para(run(body)),
      `<w:tbl><w:tr><w:tc>${para(run('表格里的字不算正文段落，长度也够了够了够了。'))}</w:tc></w:tr></w:tbl>`,
      mainSect,
    ].join(''),
    ...(o.header !== undefined ? { header: o.header } : {}),
    ...(o.headerEven !== undefined ? { headerEven: o.headerEven } : {}),
    ...(o.evenOdd ? { evenOdd: true } : {}),
  })
}

const pick = (items: ReturnType<typeof readWordTemplate>['items'], part: string, prop: string) => items.find((x) => x.part === part && x.prop === prop)

describe('Word 模板：节设置、正文、标题、页眉', () => {
  it('读出正文那一节的页边距、正文和一级标题的最终格式、页眉固定文字', () => {
    const r = readWordTemplate(e, template({ header: para(run('某某大学博士学位论文')) }), 'tpl.docx')
    const v = (part: string, prop: string) => { const x = pick(r.items, part, prop); return x ? `${x.value} ${x.unit}` : undefined }
    // 1985、1814 twips：3.5、3.2 厘米（35、32 毫米）
    expect(v('页边距', '上边距')).toBe('3.5 厘米')
    expect(v('页边距', '下边距')).toBe('3.5 厘米')
    expect(v('页边距', '左边距')).toBe('3.2 厘米')
    expect(v('页边距', '右边距')).toBe('3.2 厘米')
    expect(v('页边距', '页眉距')).toBe('1.5 厘米')
    expect(v('纸张', '纸张大小')).toBe('A4 无')
    expect(v('正文', '字体')).toBe('宋体 无')
    expect(v('正文', '字号')).toBe('小四 字号名')
    expect(v('正文', '行距')).toBe('20 磅')
    expect(pick(r.items, '正文', '行距')!.say).toBe('固定值 20 磅')
    expect(v('正文', '首行缩进')).toBe('2 字符')
    expect(v('正文', '对齐')).toBe('justify 无')
    // 正文没有英文、数字：不出西文字体
    expect(pick(r.items, '正文', '西文字体')).toBeUndefined()
    expect(v('一级标题', '字体')).toBe('黑体 无')
    expect(v('一级标题', '字号')).toBe('小二 字号名')
    expect(v('一级标题', '对齐')).toBe('center 无')
    expect(v('一级标题', '加粗')).toBe('false 无')
    expect(v('一级标题', '段前')).toBe('12 磅')
    expect(v('二级标题', '字号')).toBe('三号 字号名')
    expect(v('页眉', '内容')).toBe('text:某某大学博士学位论文 无')
    // 封面那一节页边距不一样：说一声，取正文的那一节
    expect(r.notes.join('\n')).toMatch(/别的节页边距不一样（第 1 节/)
    for (const it of r.items) {
      expect(it.id.startsWith('tpl.')).toBe(true)
      expect(it.source).toBe('sample')
      expect(it.refFile).toBe('tpl.docx')
      expect(it.measured).toMatch(/Word 模板/)
      // 和拆格式子 agent 交的项一样能转成格式项：出处是 sample，ref 是模板
      const { item } = toItem(it)
      expect(item.source).toMatchObject({ kind: 'sample', ref: { file: 'tpl.docx' } })
    }
    expect(r.summary).toMatch(/上边距 3\.5/)
  })

  it('没有章标题的不出正文、标题、节设置的项', () => {
    const r = readWordTemplate(e, template({ headings: false, header: para(run('某某大学博士学位论文')) }), 'tpl.docx')
    expect(r.items).toEqual([])
    expect(r.notes.join('\n')).toMatch(/没认出正文章节/)
  })

  it('写作指南、格式规定排成“第一章”的样子，不当模板', () => {
    const r = readWordTemplate(e, template({ prose: '学位论文应结构合理、层次分明，引用他人成果须注明出处，这一条是学校的规定。' }), 'tpl.docx')
    expect(r.items).toEqual([])
    expect(r.notes.join('\n')).toMatch(/写作指南或格式规定/)
  })

  it('页眉：STYLEREF 域写 part，手打的章标题也写 part，奇偶页不同写 odd/even', () => {
    const styleRef = `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> STYLEREF  "标题 1" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('第一章  绪论')}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`
    const r1 = readWordTemplate(e, template({ header: para(run('某某大学博士学位论文')), headerEven: styleRef, evenOdd: true }), 'tpl.docx')
    expect(pick(r1.items, '页眉', '内容')!.value).toBe('odd:text:某某大学博士学位论文,even:part')
    const r2 = readWordTemplate(e, template({ header: para(run('第一章 绪论')) }), 'tpl.docx')
    expect(pick(r2.items, '页眉', '内容')!.value).toBe('part')
    // 页眉里只有页码：不出页眉内容
    const page = `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run('3')}<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`
    const r3 = readWordTemplate(e, template({ header: page }), 'tpl.docx')
    expect(pick(r3.items, '页眉', '内容')).toBeUndefined()
    // 文档没设奇偶页不同：偶数页页眉不用
    const r4 = readWordTemplate(e, template({ header: para(run('某某大学博士学位论文')), headerEven: styleRef }), 'tpl.docx')
    expect(pick(r4.items, '页眉', '内容')!.value).toBe('text:某某大学博士学位论文')
  })
})

// 第三次全跑留下的一份学校 Word 模板（规范文件本身）；只读
const RUN = path.resolve(import.meta.dirname, '../../qa/agentic-1/runs/v3-dev30c-20261119-1245')
const REAL = path.join(RUN, 'whut-doctor-word-auto-messy/format-src/spec.docx')
describe.skipIf(!fs.existsSync(REAL))('第三次全跑的一份学校 Word 模板', () => {
  it('页边距 35/35/32/32 毫米、正文固定值 20 磅、一二三级标题 18/16/14 磅、页眉固定文字', () => {
    const r = readWordTemplate(e, REAL, 'spec.docx')
    const mm = (prop: string) => Number(pick(r.items, '页边距', prop)!.value) * 10
    expect(mm('上边距')).toBeCloseTo(35, 0)
    expect(mm('下边距')).toBeCloseTo(35, 0)
    expect(mm('左边距')).toBeCloseTo(32, 0)
    expect(mm('右边距')).toBeCloseTo(32, 0)
    expect(pick(r.items, '正文', '行距')).toMatchObject({ value: '20', unit: '磅', say: '固定值 20 磅' })
    expect(pick(r.items, '正文', '字号')).toMatchObject({ value: '小四' })
    expect(pick(r.items, '一级标题', '字号')).toMatchObject({ value: '小二' })
    expect(pick(r.items, '二级标题', '字号')).toMatchObject({ value: '三号' })
    expect(pick(r.items, '三级标题', '字号')).toMatchObject({ value: '四号' })
    expect(pick(r.items, '一级标题', '字体')).toMatchObject({ value: '黑体' })
    expect(String(pick(r.items, '页眉', '内容')!.value)).toMatch(/^text:.+学位论文$/)
  })

  it('段落序号和 nlfm docx-format 的一样（子 agent 拿 --paras 能翻到同一段）', () => {
    const r = readWordTemplate(e, REAL, 'spec.docx')
    const h1 = pick(r.items, '一级标题', '字号')!
    const n = Number(/¶(\d+)/.exec(h1.measured)![1])
    const paras = (e.docxFormat(REAL) as { paragraphs: { index: number; text: string }[] }).paragraphs
    expect(paras.find((p) => p.index === n)!.text).toMatch(/^第.+章/)
  })
})
