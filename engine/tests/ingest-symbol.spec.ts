// 读入：符号字体的字转成 Unicode；引用标注记下原稿里是不是上标（任务 E2b 第 1、2 条）。文字都是自己编的。

import { describe, expect, it } from 'vitest'
import { exportDocx } from '../src/export/index.ts'
import { readDocx } from '../src/ingest/docx.ts'
import { fromSymbolFont } from '../src/ingest/symbol.ts'
import { readZip } from '../src/ingest/zip.ts'
import { type Doc, inlineText } from '../src/model.ts'
import { zjuUndergraduate } from '../src/profiles/index.ts'
import { buildDocx } from './helpers/docx-build.ts'

const run = (t: string, rpr = '') => `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`
const sym = (font: string, ch: string) => `<w:r><w:sym w:font="${font}" w:char="${ch}"/></w:r>`
const SYMBOL = '<w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/>'

describe('符号字体', () => {
  it('Symbol 的对照表：私用区码位和 ASCII 码位都转；没有对照的码位留着', () => {
    expect(fromSymbolFont('Symbol', '').text).toBe('−×π')
    expect(fromSymbolFont('Symbol', 'a+b').text).toBe('α+β')
    expect(fromSymbolFont('Symbol', '')).toEqual({ text: '', kept: [''] })
    expect(fromSymbolFont('Times New Roman', 'a+b')).toEqual({ text: 'a+b', kept: [] })
    // Wingdings 里字形明确的码位转（勾选框），对照表里没有的留着；ZapfDingbats（Monotype Sorts）按 Adobe 的编码转
    expect(fromSymbolFont('Wingdings', '\uf0fe\uf0fc\uf06c')).toEqual({ text: '☑✓●', kept: [] })
    expect(fromSymbolFont('Wingdings', '\uf041').kept).toEqual(['\uf041'])
    expect(fromSymbolFont('Monotype Sorts', '\uf035\uf033\uf0ac\uf0d5').text).toBe('✕✓①→')
    expect(fromSymbolFont('Wingdings 2', '\uf0ce').kept).toEqual(['\uf0ce'])
  })

  it('w:sym、字体是 Symbol 的普通 run、段落样式里定的 Symbol 字体：都转成 Unicode；没有对照的（Wingdings 2）保留原字、记进 missed、记下原稿字体', () => {
    const styles = '<w:style w:type="paragraph" w:styleId="eq"><w:name w:val="公式"/><w:rPr><w:rFonts w:ascii="Symbol" w:hAnsi="Symbol"/></w:rPr></w:style>'
    const r = readDocx(
      buildDocx({
        styles,
        body: [
          `<w:p>${run('温度变化')}${sym('Symbol', 'F02D')}${run('5 ℃，放大')}${sym('Symbol', 'F0B4')}${run('10，取')}${sym('Symbol', 'F070')}</w:p>`,
          `<w:p>${run('希腊字母')}${run('abg', SYMBOL)}</w:p>`,
          `<w:p><w:pPr><w:pStyle w:val="eq"/></w:pPr>${run('')}${run('m', '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/>')}</w:p>`,
          `<w:p>${sym('Wingdings', 'F0FE')}${run('已阅读')}</w:p>`,
          `<w:p>${run('行距 1')}${sym('Wingdings 2', 'F0CE')}${run('1.5')}</w:p>`,
        ].join(''),
      }),
    )
    expect(r.blocks.map((b) => inlineText(b.content))).toEqual(['温度变化−5 ℃，放大×10，取π', '希腊字母αβγ', 'μm', '☑已阅读', '行距 1\uf0ce1.5'])
    expect(r.blocks[4]!.content).toEqual([{ t: 'text', text: '行距 1' }, { t: 'text', text: '\uf0ce', font: 'Wingdings 2' }, { t: 'text', text: '1.5' }])
    expect(r.missed).toEqual([{ at: expect.any(String), what: expect.stringMatching(/Wingdings 2 字体的符号 U\+F0CE（没有可靠的 Unicode 对照/) }])
    expect(r.warnings.join('\n')).not.toMatch(/Symbol|Wingdings 字体/)
  })
})

describe('项目符号按编号的字体转', () => {
  it('Symbol 字体的项目符号按 Symbol 的对照表转（F06B 是 κ）；没写字体的 Wingdings 常见符号照旧', () => {
    const lvl = (id: string, ch: string, font?: string) =>
      `<w:abstractNum w:abstractNumId="${id}"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="${ch}"/>${font ? `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr>` : ''}</w:lvl></w:abstractNum><w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`
    const p = (s: string, num: string) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${num}"/></w:numPr></w:pPr><w:r><w:t>${s}</w:t></w:r></w:p>`
    const raw = readDocx(buildDocx({ body: p('传输系数', '1') + p('列表项', '2') + p('列表项', '3'), numbering: lvl('1', '\uf06b', 'Symbol') + lvl('2', '\uf06c') + lvl('3', '\uf035', 'Monotype Sorts') })).blocks
    expect(raw.map((b) => b.clues.numbering)).toEqual(['κ', '●', '✕'])
  })
})

describe('引用标注是不是上标', () => {
  it('docx：run 属性或字符样式是上标的记 sup: true，平排的记 sup: false', () => {
    const styles = '<w:style w:type="character" w:styleId="ref"><w:name w:val="引用"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>'
    const r = readDocx(
      buildDocx({
        styles,
        body: `<w:p>${run('有研究指出')}${run('[1]', '<w:vertAlign w:val="superscript"/>')}${run('，也有')}${run('[2,3]', '<w:rStyle w:val="ref"/>')}${run('，见文献[4]的说明。')}</w:p>`,
      }),
    )
    const cites = r.blocks[0]!.content.filter((x) => x.t === 'cite')
    expect(cites).toEqual([
      { t: 'cite', text: '[1]', sup: true },
      { t: 'cite', text: '[2,3]', sup: true },
      { t: 'cite', text: '[4]', sup: false },
    ])
  })

  it('导出 Word：档案写“照原稿”时，原稿里平排的那一处压回平排；上标的、没记的用引用标注样式（上标）', () => {
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [
        {
          kind: 'chapter',
          id: 'c1',
          footnotes: [],
          blocks: [{ kind: 'paragraph', id: 'p1', role: 'body', content: [{ t: 'text', text: '编的正文' }, { t: 'cite', text: '[1]', sup: true }, { t: 'text', text: '，见文献' }, { t: 'cite', text: '[2]', sup: false }, { t: 'cite', text: '[3]' }] }],
        },
      ],
    }
    const xml = readZip(exportDocx(doc, zjuUndergraduate).docx).get('word/document.xml')!.read().toString('utf8')
    const runOf = (t: string) => /<w:r>(?:(?!<w:r>).)*?<\/w:r>/s.exec(xml.slice(xml.lastIndexOf('<w:r>', xml.indexOf(`>${t}<`))))![0]
    expect(runOf('[1]')).not.toContain('baseline')
    expect(runOf('[2]')).toContain('<w:vertAlign w:val="baseline"/>')
    expect(runOf('[3]')).not.toContain('baseline')
  })
})
