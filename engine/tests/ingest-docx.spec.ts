// docx 读入：合成样例论文对标准答案；全部文字和 pandoc -t plain 独立取出的一致；各种“乱”的写法逐条单测。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ingestDocx, readDocx } from '../src/ingest/docx.ts'
import { formatNumber } from '../src/ingest/numbering.ts'
import { type Inline, inlineText, normText, type RawBlock } from '../src/model.ts'
import { buildDocx } from './helpers/docx-build.ts'
import { comparePlain, fldSimpleResults, hasPandoc, pandocPlain } from './helpers/pandoc-text.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../fixtures/sample')
const DOCX = path.join(SAMPLE, 'sample.docx')
interface Answer {
  role: string
  text: string
  num?: string
}
const answer: Answer[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))

const blockText = (b: RawBlock) => (b.table ? b.table.rows.flatMap((r) => r.map((c) => inlineText(c.content))).join('') : inlineText(b.content))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-ingest-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('样例论文 docx', () => {
  const r = ingestDocx(DOCX, { imageDir: path.join(tmp, 'img') })
  const by = (pred: (b: RawBlock) => boolean) => r.blocks.find(pred)!
  const byText = (s: string) => by((b) => normText(blockText(b)).startsWith(normText(s)))

  it('块数、每块的文字和自动编号都对得上标准答案，没有警告', () => {
    expect(r.warnings).toEqual([])
    expect(r.blocks.length).toBe(answer.length)
    r.blocks.forEach((b, i) => {
      expect(normText(blockText(b)), `${b.id} 的文字`).toBe(answer[i]!.text)
      expect(b.clues.numbering ?? '', `${b.id} 的自动编号`).toBe(answer[i]!.num ?? '')
    })
    expect(new Set(r.blocks.map((b) => b.id)).size).toBe(r.blocks.length)
  })

  it('线索：样式名、大纲级别（含 basedOn 继承）、字号、加粗、对齐、分页、首行缩进、域', () => {
    const ch1 = by((b) => normText(blockText(b)) === '第一章绪论')
    expect(ch1.clues).toMatchObject({ style: 'heading 1', outline: 1, bold: true, pageBreak: true })
    expect(byText('文献综述与理论基础').clues).toMatchObject({ style: 'Normal', size: 16, bold: true, align: 'center', numbering: '第二章', pageBreak: true })
    expect(byText('3.1.1').clues).toMatchObject({ style: '论文三级标题', outline: 3 }) // 自建样式，基于标题 3
    expect(byText('1.1.2').clues).toMatchObject({ style: 'Normal', size: 12, bold: true })
    expect(byText('1.1.2').clues.outline).toBeUndefined()
    expect(byText('目录').clues).toMatchObject({ pageBreak: true, align: 'center' })
    expect(byText('第一章绪论1').clues.fields).toEqual(['TOC', 'PAGEREF'])
    expect(byText('表3.1').clues.fields).toEqual(['STYLEREF', 'SEQ'])
    expect(byText('图1.1').clues.fields).toEqual(['SEQ'])
    expect(byText('本文以某市').clues.indent).toBe(24) // firstLineChars=200，小四
    expect(byText('声明人（签名）：导师').clues.align).toBe('right')
    expect(byText('关键词').clues.bold).toBe(false) // 只有“关键词：”加粗
  })

  it('自动编号：多级列表从第二章起、正规形式编号、参考文献从 [7] 起、（1）、项目符号', () => {
    const nums = r.blocks.map((b) => b.clues.numbering).filter(Boolean)
    expect(nums).toEqual([
      '（1）', '（2）', '（3）', '（4）',
      '第二章', '2.1', '2.1.1', '2.1.2', '2.1.3', '2.2', '2.2.1', '2.2.2', '2.3',
      '第三章', '3.1', '3.2', '3.3', '3.4', '•', '•', '•',
      '[7]', '[8]', '[9]', '[10]', '[11]', '[12]', '[13]', '[14]',
    ])
  })

  it('原样保留手打的缩进（全角空格、制表符、半角空格）', () => {
    expect(inlineText(byText('随着城市').content).startsWith('　　随着')).toBe(true)
    expect(inlineText(byText('样本来自').content).startsWith('\t样本来自')).toBe(true)
    expect(inlineText(byText('投入指标选取').content).startsWith('    投入')).toBe(true)
    expect(inlineText(by((b) => normText(blockText(b)) === '第一章绪论').content)).toBe('第一章　绪论')
  })

  it('表格：横向、纵向合并，重复标题行', () => {
    const t = byText('分馆馆舍面积').table!
    expect(t.headerRows).toBe(2)
    expect(t.rows[0]!.map((c) => [inlineText(c.content), c.colspan ?? 1, c.rowspan ?? 1])).toEqual([
      ['分馆', 1, 2], ['馆舍面积', 1, 2], ['馆藏', 1, 2], ['年度借阅', 3, 1],
    ])
    expect(t.rows[1]!.map((c) => inlineText(c.content))).toEqual(['第一年', '第二年', '第三年'])
    expect(t.rows.at(-1)!.map((c) => [inlineText(c.content), c.colspan ?? 1])).toEqual([['合计', 2], ['7.4', 1], ['6.7', 1], ['7.4', 1], ['8.4', 1]])
    expect(t.rows[2]![0]!.content).toEqual([{ t: 'text', text: 'A' }])
  })

  it('图片导出到指定目录，带宽高', () => {
    const imgs = r.blocks.filter((b) => b.image)
    expect(imgs.length).toBe(2)
    for (const b of imgs) {
      expect(b.clues.shape).toBe('image')
      expect(fs.existsSync(b.image!.src)).toBe(true)
      expect(path.dirname(b.image!.src)).toBe(path.join(tmp, 'img'))
      expect(fs.readFileSync(b.image!.src).subarray(1, 4).toString()).toBe('PNG')
    }
    expect(imgs[0]!.image!.width).toBeCloseTo((13 / 2.54) * 72, 1)
    // 不给目录时不导出，src 是包内路径
    expect(readDocx(new Uint8Array(fs.readFileSync(DOCX))).blocks.find((b) => b.image)!.image!.src).toBe('word/media/image1.png')
  })

  it('脚注块紧跟在引用它的段落后面，脚注标记指向它', () => {
    const k = r.blocks.findIndex((b) => b.content.some((x) => x.t === 'fnref'))
    const host = r.blocks[k]!
    const ref = host.content.find((x): x is Extract<Inline, { t: 'fnref' }> => x.t === 'fnref')!
    expect(r.blocks[k + 1]!.id).toBe(ref.note)
    expect(r.blocks[k + 1]!.clues.style).toBe('footnote text')
    expect(inlineText(r.blocks[k + 1]!.content).trim().startsWith('本文所称')).toBe(true)
  })

  it('引用标注：上标的、平排的都认成 cite；参考文献开头的 [1] 不认；上下标的格式保留', () => {
    const p = byText('随着城市')
    expect(p.content.filter((x) => x.t === 'cite').map((x) => (x as { text: string }).text)).toEqual(['[1]', '[2]'])
    expect(byText('造成这种局面').content.filter((x) => x.t === 'cite').map((x) => (x as { text: string }).text)).toEqual(['[3,4]'])
    expect(byText('从理论上看').content.filter((x) => x.t === 'cite').map((x) => (x as { text: string }).text)).toEqual(['[5-7]'])
    const ref = byText('[1]赵某某')
    expect(ref.content[0]).toMatchObject({ t: 'text' })
    expect(ref.content.some((x) => x.t === 'cite')).toBe(false)
    expect(byText('在规模报酬不变').content.filter((x) => x.t === 'text' && x.sub).map((x) => (x as { text: string }).text)).toEqual(['j', 'j'])
    expect(byText('为了检验').content.some((x) => x.t === 'text' && x.sup && x.text === '2')).toBe(true)
  })

  it.skipIf(!hasPandoc)('全部文字（含表格单元格、脚注）和 pandoc -t plain 独立取出的一致（空白不计）', () => {
    const notes = r.blocks.filter((b) => b.id.startsWith('fn'))
    const mine = [...r.blocks.filter((b) => !b.id.startsWith('fn')), ...notes].map(blockText).join('\n')
    const fld = fldSimpleResults(DOCX)
    const res = comparePlain(mine, pandocPlain(DOCX), notes.length, fld)
    expect(res.mismatch).toBeUndefined()
    expect(res.ok).toBe(true)
    expect(res.minePos).toBe(res.minLen)
    // 图名里那个 SEQ 简单域的结果 pandoc 不输出（pandoc 3.1.3 的缺陷），只放过这一处
    expect(fld).toEqual(['1'])
    expect(res.fldSimple).toBe(1)
    expect(res.skipped.fnmark).toBe(4)
    console.log(`pandoc 对照：${res.minLen} 字一致；跳过 pandoc 记号 ${JSON.stringify(res.skipped)}；放过 fldSimple ${res.fldSimple} 处`)
  })
})

// ---------------------------------------------------------------- 乱写法，逐条

const p = (inner: string, ppr = '') => `<w:p>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${inner}</w:p>`
const r = (t: string, rpr = '') => `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`
const read = (parts: Parameters<typeof buildDocx>[0]) => readDocx(buildDocx(parts))
const texts = (bs: RawBlock[]) => bs.map((b) => inlineText(b.content))
const fld = (instr: string, result: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${r(result)}<w:r><w:fldChar w:fldCharType="end"/></w:r>`

describe('docx 的各种写法', () => {
  it('命名空间前缀不是 w: 也能认', () => {
    const res = read({ body: p(r('前缀换了')), prefix: 'x' })
    expect(texts(res.blocks)).toEqual(['前缀换了'])
  })

  it('域：只取结果、不取指令；嵌套域；简单域；类型记进线索', () => {
    const res = read({
      body:
        p(`${r('第 ')}${fld('PAGE', '3')}${r(' 页')}`) +
        p(`${r('见表 ')}<w:fldSimple w:instr=" SEQ 表 \\* ARABIC ">${r('2')}</w:fldSimple>`) +
        p(`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> IF </w:instrText></w:r>${fld('DATE', '2026')}<w:r><w:instrText> = 1 </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${r('外层结果')}<w:r><w:fldChar w:fldCharType="end"/></w:r>`),
    })
    expect(texts(res.blocks)).toEqual(['第 3 页', '见表 2', '外层结果'])
    expect(res.blocks.map((b) => b.clues.fields)).toEqual([['PAGE'], ['SEQ'], ['IF']])
  })

  it('跨段的目录域：中间各段都记着 TOC', () => {
    const entry = (t: string) => `<w:hyperlink w:anchor="_Toc1">${r(t)}<w:r><w:tab/></w:r>${fld('PAGEREF _Toc1 \\h', '1')}</w:hyperlink>`
    const res = read({
      body:
        p(`<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o "1-3" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${entry('第一章 绪论')}`) +
        p(entry('1.1 背景')) +
        p('<w:r><w:fldChar w:fldCharType="end"/></w:r>') +
        p(r('正文')),
    })
    expect(texts(res.blocks)).toEqual(['第一章 绪论\t1', '1.1 背景\t1', '正文'])
    expect(res.blocks.map((b) => b.clues.fields)).toEqual([['TOC', 'PAGEREF'], ['TOC', 'PAGEREF'], undefined])
  })

  it('没有结果分隔符的域不会把后面的文字吞掉', () => {
    const res = read({ body: p(`${r('前')}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> XE "x" </w:instrText></w:r>`) + p(r('后面这段还在')) })
    expect(texts(res.blocks)).toEqual(['前', '后面这段还在'])
    expect(res.warnings.join()).toContain('没有结果分隔符')
  })

  it('修订：插入的算，删除的不算；AlternateContent 只取一份', () => {
    const res = read({
      body: p(`${r('保留')}<w:ins>${r('插入')}</w:ins><w:del><w:r><w:delText>删除</w:delText></w:r></w:del><mc:AlternateContent><mc:Choice Requires="w14">${r('新')}</mc:Choice><mc:Fallback>${r('旧')}</mc:Fallback></mc:AlternateContent>`),
    })
    expect(texts(res.blocks)).toEqual(['保留插入新'])
  })

  it('空段落不成块；分页符记到下一块；段首的分页符记到本段；分节符也算', () => {
    const res = read({
      body:
        p(r('一')) +
        p('') +
        p(r('   ')) +
        p('<w:r><w:br w:type="page"/></w:r>') +
        p(r('二')) +
        p(`<w:r><w:br w:type="page"/></w:r>${r('三')}`) +
        p(r('四'), '<w:sectPr/>') +
        p(r('五')) +
        p(`${r('六')}<w:r><w:br/></w:r>${r('六下')}`),
    })
    expect(texts(res.blocks)).toEqual(['一', '二', '三', '四', '五', '六六下'])
    expect(res.blocks.map((b) => !!b.clues.pageBreak)).toEqual([false, true, true, false, true, false])
    expect(res.blocks.at(-1)!.content).toEqual([{ t: 'text', text: '六' }, { t: 'br' }, { t: 'text', text: '六下' }])
  })

  it('样式链：自建样式基于标题 2，继承大纲级别和加粗；字号来自文档默认；直接格式压过样式', () => {
    const styles =
      '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="a"><w:name w:val="Normal"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="2"><w:name w:val="heading 2"/><w:basedOn w:val="a"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:customStyle="1" w:styleId="my"><w:name w:val="我的节标题"/><w:basedOn w:val="2"/><w:pPr><w:jc w:val="center"/></w:pPr></w:style>' +
      '<w:style w:type="character" w:styleId="em"><w:name w:val="强调"/><w:rPr><w:b w:val="0"/></w:rPr></w:style>'
    const res = read({
      styles,
      body:
        p(r('1.1 节'), '<w:pStyle w:val="my"/>') +
        p(r('正文'), '') +
        p(r('改大', '<w:sz w:val="32"/><w:b/>')) +
        p(`${r('一半', '<w:b/>')}${r('不粗')}`) +
        p(r('取消加粗', '<w:rStyle w:val="em"/>'), '<w:pStyle w:val="2"/>'),
    })
    expect(res.blocks.map((b) => b.clues)).toMatchObject([
      { style: '我的节标题', outline: 2, bold: true, size: 14, align: 'center' },
      { style: 'Normal', size: 12, bold: false },
      { style: 'Normal', size: 16, bold: true },
      { bold: false },
      { style: 'heading 2', outline: 2, bold: false, size: 14 },
    ])
  })

  it('自动编号：样式里绑定的编号、下级重新计数、startOverride、numId 0 取消、项目符号、中文计数', () => {
    const numbering =
      '<w:abstractNum w:abstractNumId="0">' +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="chineseCounting"/><w:pStyle w:val="H1"/><w:lvlText w:val="第%1章"/></w:lvl>' +
      '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:isLgl/><w:pStyle w:val="H2"/><w:lvlText w:val="%1.%2"/></w:lvl>' +
      '</w:abstractNum>' +
      '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimalEnclosedCircle"/><w:lvlText w:val="%1"/></w:lvl></w:abstractNum>' +
      '<w:abstractNum w:abstractNumId="2"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\uf06c"/></w:lvl></w:abstractNum>' +
      '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
      '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>' +
      '<w:num w:numId="3"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>' +
      '<w:num w:numId="4"><w:abstractNumId w:val="2"/></w:num>'
    const styles =
      '<w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="H2"><w:name w:val="heading 2"/><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr></w:style>'
    const num = (id: number, lvl = 0) => `<w:numPr><w:ilvl w:val="${lvl}"/><w:numId w:val="${id}"/></w:numPr>`
    const res = read({
      styles,
      numbering,
      body:
        p(r('绪论'), '<w:pStyle w:val="H1"/>') +
        p(r('背景'), '<w:pStyle w:val="H2"/>') +
        p(r('意义'), '<w:pStyle w:val="H2"/>') +
        p(r('不编号的一章'), `<w:pStyle w:val="H1"/>${num(0)}`) +
        p(r('综述'), '<w:pStyle w:val="H1"/>') +
        p(r('国外'), '<w:pStyle w:val="H2"/>') +
        p(r('甲'), num(2)) +
        p(r('乙'), num(2)) +
        p(r('丙'), num(3)) +
        p(r('点'), num(4)),
    })
    expect(res.blocks.map((b) => b.clues.numbering)).toEqual(['第一章', '1.1', '1.2', undefined, '第二章', '2.1', '①', '②', '①', '●'])
  })

  it.each([
    [1, 'chineseCounting', '一'], [10, 'chineseCounting', '十'], [11, 'chineseCounting', '十一'], [20, 'chineseCounting', '二十'],
    [23, 'chineseCounting', '二十三'], [100, 'chineseCounting', '一百'], [110, 'chineseCounting', '一百一十'],
    [3, 'chineseLegalSimplified', '叁'], [27, 'upperLetter', 'AA'], [4, 'lowerRoman', 'iv'], [3, 'decimalEnclosedCircle', '③'],
    [2, 'ideographTraditional', '乙'], [5, 'decimalZero', '05'], [12, 'decimalFullWidth', '１２'],
  ])('编号格式 %s %s → %s', (n, fmt, want) => {
    expect(formatNumber(n, fmt)).toBe(want)
  })

  it('表格：纵向合并里被合并的格子还有字时接到上面的格子，不丢；表格里的脚注排在表格后面', () => {
    const tc = (inner: string, pr = '') => `<w:tc>${pr ? `<w:tcPr>${pr}</w:tcPr>` : ''}${inner}</w:tc>`
    const res = read({
      footnotes: `<w:footnote w:id="5"><w:p>${r('表里的脚注')}</w:p></w:footnote>`,
      body:
        `<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr>${tc(p(r('甲')), '<w:vMerge w:val="restart"/>')}${tc(p(r('乙')) + p(r('乙二')))}</w:tr>` +
        `<w:tr>${tc(p(r('残字')), '<w:vMerge/>')}${tc(p(`${r('丙')}<w:r><w:footnoteReference w:id="5"/></w:r>`))}</w:tr></w:tbl>` +
        p(r('表后')),
    })
    const [t, fn, after] = res.blocks
    expect(t!.table!.headerRows).toBe(1)
    expect(t!.table!.rows[0]![0]).toEqual({ content: [{ t: 'text', text: '甲' }, { t: 'br' }, { t: 'text', text: '残字' }], rowspan: 2 })
    expect(t!.table!.rows[0]![1]!.content).toEqual([{ t: 'text', text: '乙' }, { t: 'br' }, { t: 'text', text: '乙二' }])
    expect(t!.table!.rows[1]!.length).toBe(1)
    expect(fn!.id).toBe('fn5')
    expect(inlineText(fn!.content)).toBe('表里的脚注')
    expect(inlineText(after!.content)).toBe('表后')
  })

  it('内容控件、超链接、公式、符号字符里的文字都在；只有公式的段落是公式块', () => {
    const res = read({
      body:
        `<w:sdt><w:sdtContent>${p(`<w:hyperlink r:id="x">${r('链接文字')}</w:hyperlink><w:sdt><w:sdtContent>${r('行内控件')}</w:sdtContent></w:sdt>`)}</w:sdtContent></w:sdt>` +
        p('<m:oMathPara><m:oMath><m:r><m:t>E=mc</m:t></m:r><m:sSup><m:e/><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:oMath></m:oMathPara>') +
        p(`${r('设 ')}<m:oMath><m:r><m:t>x</m:t></m:r></m:oMath>${r(' 为')}<w:r><w:sym w:font="Symbol" w:char="03B1"/></w:r>`),
    })
    expect(texts(res.blocks)).toEqual(['链接文字行内控件', 'E=mc2', '设 x 为α'])
    expect(res.blocks.map((b) => b.clues.shape)).toEqual(['paragraph', 'equation', 'paragraph'])
  })
})
