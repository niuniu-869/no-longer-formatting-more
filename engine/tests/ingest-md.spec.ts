// Markdown 读入：合成样例论文的 Markdown 版对标准答案；各种写法逐条单测。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { ingestMarkdown, readMarkdown } from '../src/ingest/markdown.ts'
import { inlineText, normText, type RawBlock } from '../src/model.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../fixtures/sample')
const answer: { role: string; text: string; num?: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-md.json'), 'utf8'))
const blockText = (b: RawBlock) => (b.table ? b.table.rows.flatMap((r) => r.map((c) => inlineText(c.content))).join('') : inlineText(b.content))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-ingest-md-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('样例论文 Markdown', () => {
  const r = ingestMarkdown(path.join(SAMPLE, 'sample.md'), { imageDir: path.join(tmp, 'img') })

  it('块数、每块的文字和列表编号对得上标准答案，没有警告', () => {
    expect(r.warnings).toEqual([])
    expect(r.blocks.length).toBe(answer.length)
    r.blocks.forEach((b, i) => {
      expect(normText(blockText(b)), `${b.id} 的文字`).toBe(answer[i]!.text)
      expect(b.clues.numbering ?? '', `${b.id} 的编号`).toBe(answer[i]!.num ?? '')
    })
  })

  it('标题级别、加粗、脚注、图片复制、表格', () => {
    const find = (s: string) => r.blocks.find((b) => normText(blockText(b)).startsWith(normText(s)))!
    expect(r.blocks.find((b) => normText(blockText(b)) === '第一章绪论')!.clues).toMatchObject({ style: 'h1', outline: 1 })
    expect(find('2.1.3').clues).toMatchObject({ style: 'h3', outline: 3 })
    expect(find('（一）投入指标').clues).toMatchObject({ style: 'h4', outline: 4 })
    expect(find('学位论文原创性声明').clues.bold).toBe(true)
    expect(find('关键词').clues.bold).toBe(false)
    const k = r.blocks.findIndex((b) => b.content.some((x) => x.t === 'fnref'))
    expect(r.blocks[k + 1]!.id).toBe('fn-fn1')
    expect(r.blocks[k]!.content.find((x) => x.t === 'fnref')).toEqual({ t: 'fnref', note: 'fn-fn1' })
    const imgs = r.blocks.filter((b) => b.image)
    expect(imgs.map((b) => path.basename(b.image!.src))).toEqual(['fig1.png', 'fig2.png'])
    for (const b of imgs) expect(fs.existsSync(b.image!.src)).toBe(true)
    const t = r.blocks.find((b) => b.table && inlineText(b.table.rows[0]![0]!.content) === '分馆')!
    expect(t.table!.headerRows).toBe(1)
    expect(t.table!.rows[0]!.length).toBe(6)
    expect(find('随着城市').content.filter((x) => x.t === 'cite').map((x) => (x as { text: string }).text)).toEqual(['[1]', '[2]'])
    expect(find('在规模报酬不变').content.filter((x) => x.t === 'text' && x.sub).length).toBe(2)
  })
})

describe('Markdown 的各种写法', () => {
  const read = (s: string) => readMarkdown(s)
  const texts = (s: string) => read(s).blocks.map((b) => inlineText(b.content))

  it('行内：加粗、斜体、上下标、链接只留文字、行内代码、转义、实体', () => {
    const [b] = read('**粗**和*斜*，<sup>[3]</sup>上标，H<sub>2</sub>O，[链接](http://x.y "标题")，`a*b*c`，\\*星号\\*，&amp;。').blocks
    expect(b!.content).toEqual([
      { t: 'text', text: '粗', b: true },
      { t: 'text', text: '和' },
      { t: 'text', text: '斜', i: true },
      { t: 'text', text: '，' },
      { t: 'cite', text: '[3]' },
      { t: 'text', text: '上标，H' },
      { t: 'text', text: '2', sub: true },
      { t: 'text', text: 'O，链接，a*b*c，*星号*，&。' },
    ])
  })

  it('软换行：中文和中文之间直接相连，别的算一个空格；行尾两个空格是硬换行', () => {
    expect(texts('第一行\n第二行\nEnglish\nwords')).toEqual(['第一行第二行 English words'])
    expect(read('上一行  \n下一行').blocks[0]!.content).toEqual([{ t: 'text', text: '上一行' }, { t: 'br' }, { t: 'text', text: '下一行' }])
  })

  it('标题：ATX、Setext；有序列表按显示的编号，无序是 •；列表项可以跨行', () => {
    const r = read('# 一级\n\n二级\n---\n\n3. 第三\n3. 第四\n   接着第四\n\n- 甲\n* 乙\n\n正文')
    expect(r.blocks.map((b) => [b.clues.style, b.clues.outline, b.clues.numbering, inlineText(b.content)])).toEqual([
      ['h1', 1, undefined, '一级'],
      ['h2', 2, undefined, '二级'],
      ['li', undefined, '3.', '第三'],
      ['li', undefined, '4.', '第四接着第四'],
      ['li', undefined, '•', '甲'],
      ['li', undefined, '•', '乙'],
      ['p', undefined, undefined, '正文'],
    ])
  })

  it('表格：单元格里的竖线转义、行内格式；表格前后的段落各自成块', () => {
    const r = read('表名\n\n| 甲 | 乙 |\n|:--|--:|\n| **1** | a\\|b |\n\n资料来源：编的。')
    expect(r.blocks.map((b) => b.clues.shape)).toEqual(['paragraph', 'table', 'paragraph'])
    expect(r.blocks[1]!.table!.rows).toEqual([[{ content: [{ t: 'text', text: '甲' }] }, { content: [{ t: 'text', text: '乙' }] }], [{ content: [{ t: 'text', text: '1', b: true }] }, { content: [{ t: 'text', text: 'a|b' }] }]])
  })

  it('图片单独成块；图片的替代文字不丢，单独成一块跟在后面；段落里夹着图片时拆开', () => {
    const r = read('![图 1 示意](a.png)\n\n前文![](b.png)后文')
    expect(r.blocks.map((b) => [b.clues.shape, b.clues.style, b.image?.src, inlineText(b.content)])).toEqual([
      ['image', 'img', 'a.png', ''],
      ['paragraph', 'img-alt', undefined, '图 1 示意'],
      ['paragraph', 'p', undefined, '前文'],
      ['image', 'img', 'b.png', ''],
      ['paragraph', 'p', undefined, '后文'],
    ])
  })

  it('脚注：定义可以写在任何地方；没引用的定义放最后并警告；引用了没定义的也警告', () => {
    const r = read('[^a]: 甲注\n\n正文一[^a]，正文二[^b]。\n\n[^z]: 没人引用\n')
    expect(r.blocks.map((b) => [b.id, inlineText(b.content)])).toEqual([
      ['b1', '正文一，正文二。'],
      ['fn-a', '甲注'],
      ['fn-z', '没人引用'],
    ])
    expect(r.warnings.join('\n')).toMatch(/\[\^b\] 没有定义[\s\S]*没有引用/)
  })

  it('代码块、引用块、HTML 注释、YAML 头', () => {
    const r = read('---\ntitle: x\n---\n\n<!-- 注释 -->\n\n```\na  *b*\nc\n```\n\n> 引用的话\n> 第二行')
    expect(r.blocks.map((b) => [b.clues.style, inlineText(b.content)])).toEqual([
      ['code', 'a  *b*c'],
      ['blockquote', '引用的话第二行'],
    ])
    expect(r.blocks[0]!.content.some((x) => x.t === 'br')).toBe(true)
    expect(r.warnings.join()).toContain('YAML')
  })

  it('下划线在词中间不算强调', () => {
    expect(texts('snake_case_name 和 _斜_')).toEqual(['snake_case_name 和 斜'])
    expect(read('_斜_').blocks[0]!.content).toEqual([{ t: 'text', text: '斜', i: true }])
  })
})
