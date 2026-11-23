// 贴标签：真实模板上常见的几类误贴（任务 E2 第 4 条）。只把通用规律写进规则，每条一个自编文字的例子；拿不准的留待定。

import { describe, expect, it } from 'vitest'
import { labelBlocks } from '../src/ingest/label.ts'
import { assemble, type Inline, type RawBlock } from '../src/model.ts'

let seq = 0
const P = (text: string, clues: RawBlock['clues'] = {}, content?: Inline[]): RawBlock => ({ id: `y${++seq}`, content: content ?? [{ t: 'text', text }], clues: { shape: 'paragraph', ...clues } })
const T = (): RawBlock => ({ id: `y${++seq}`, content: [], clues: { shape: 'table' }, table: { rows: [[{ content: [{ t: 'text', text: '甲' }] }]] } })
const I = (): RawBlock => ({ id: `y${++seq}`, content: [], clues: { shape: 'image' }, image: { src: 'a.png' } })
const BODY = '这是一段编出来的正文，足够长，读起来像论文里的一段话，没有任何标题的特征，也不像封面上的栏目。'
const H1 = (t: string) => P(t, { style: 'heading 1', outline: 1 })
const label = (blocks: RawBlock[]) => {
  const r = labelBlocks(blocks)
  return blocks.map((b) => r.sure[b.id] ?? `?${r.pending.find((p) => p.id === b.id)!.candidates.join('|')}`)
}
const firstOf = (blocks: RawBlock[]) => {
  const r = labelBlocks(blocks)
  const out: Record<string, string> = { ...r.sure }
  for (const p of r.pending) out[p.id] = p.candidates[0]!
  return out
}

describe('目录条目', () => {
  it('用了目录样式、末尾是页码：不在目录部分里（规范文档里的目录示例）也是目录条目；只有目录样式、没有页码的不算', () => {
    const bs = [H1('第一章 写作要求'), P(BODY), P('没有页码的一行', { style: 'toc 1' }), P('目录示例', { align: 'center' }), P('第 1 章 引言\t1', { style: 'toc 1' }), P('1.1 背景\t2', { style: 'toc 2' }), P('结    论\t30', { style: 'toc 1' }), P('参考文献\t31', { style: 'toc 1' })]
    const got = label(bs)
    expect(got.slice(4)).toEqual(['toc-entry', 'toc-entry', 'toc-entry', 'toc-entry'])
    expect(got[2]).not.toBe('toc-entry')
  })
})

describe('公式', () => {
  it('嵌入公式对象的域代码漏成了文字（“EMBED Equation.3 （1-1）”）：是公式；句子里提到的不算', () => {
    const bs = [H1('第二章 方法'), P(' EMBED Equation.DSMT4                  （2-1）', { align: 'right' }), P(' EMBED Equation.3 '), P('式中各符号的含义见 EMBED Equation.3 的说明。')]
    expect(label(bs)).toEqual(['heading1', 'equation', 'equation', 'body'])
    // 装配成公式块，文字留着（参与全文核对）
    const doc = assemble(bs, firstOf(bs))
    expect(doc.parts[0]!.blocks.filter((b) => b.kind === 'equation')).toHaveLength(2)
  })
})

describe('表名、图名', () => {
  it('英文表名、图名紧挨着表或图：认；“Table 2 lists …”这样的句子不算', () => {
    const bs = [H1('Chapter 1 Introduction'), P('Table 1.1 Sample sizes'), T(), I(), P('Fig. 1.2 The research route'), P(BODY), P('TABLE II. Parameters'), T(), P(BODY), P('Table 2 lists the values used here.'), T()]
    expect(label(bs)).toEqual(['heading1', 'table-caption', 'table', 'figure', 'figure-caption', 'body', 'table-caption', 'table', 'body', 'body', 'table'])
  })

  it('自动编号写着“图 1.”“Fig. 1.”的题注：按图名认，不当列表项', () => {
    const bs = [H1('第一章 绪论'), P(BODY), I(), P('示意图', { numbering: 'Fig. 1.', style: 'figure caption' }), P(BODY), P('编的表名', { numbering: '表 2' }), T()]
    expect(label(bs)).toEqual(['heading1', 'body', 'figure', 'figure-caption', 'body', 'table-caption', 'table'])
  })

  it('图下面的分图说明“(a) 甲”“(b) 乙”紧跟在图后：是图注，后面的图名还归这张图；不挨着图的待定', () => {
    const fig = I()
    const bs = [H1('第一章 绪论'), P(BODY), fig, P('（a）第一种情形', { style: '图题' }), P('（b）第二种情形'), P('图 1.1 两种情形的对比'), P('图 1.2 下一张图的图名'), I(), P(BODY), P('(c)'), I()]
    const got = label(bs)
    expect(got.slice(2, 8)).toEqual(['figure', 'figure-note', 'figure-note', 'figure-caption', 'figure-caption', 'figure'])
    expect(got[9]).toBe('?figure-note|body')
    const doc = assemble(bs, firstOf(bs))
    const f = doc.parts[0]!.blocks.find((b) => b.id === fig.id)!
    expect(f.kind === 'figure' && [f.caption?.id, f.notes.map((n) => n.role)]).toEqual([bs[5]!.id, ['note', 'note']])
    // 下一张图的图名归下一张图
    const f2 = doc.parts[0]!.blocks.find((b) => b.id === bs[7]!.id)!
    expect(f2.kind === 'figure' && f2.caption?.id).toBe(bs[6]!.id)
  })
})

describe('参考文献', () => {
  it('“References:”“参考文献：”：后面紧跟文献条目或本身加粗居中，是参考文献的标题；否则是一行引导语，待定', () => {
    const a = [H1('第五章 结论'), P(BODY), P('References:', { bold: true, align: 'center' }), P('[1] 某某. 编的题名[J]. 某刊, 2021, 3(2): 1-9.'), P('[2] 某某. 另一篇[M]. 北京: 某出版社, 2019.')]
    expect(label(a)).toEqual(['heading1', 'body', 'references-title', 'ref-entry', 'ref-entry'])
    const b = [H1('第三章 格式说明'), P(BODY), P('参考文献：'), P('字体：宋体，五号')]
    expect(label(b)[2]).toBe('?body|references-title')
  })

  it('参考文献部分里没有序号、文献类型标识、年份，又以冒号或句号结尾的说明句：待定，正文排前面', () => {
    const bs = [P('参考文献'), P('下面按著录规则列出本文引用的文献：'), P('[1] 某某. 编的题名[J]. 某刊, 2021, 3(2): 1-9.'), P('某某. 没有序号的一条文献[D]. 某地: 某大学, 2018.')]
    expect(label(bs)).toEqual(['references-title', '?body|ref-entry', 'ref-entry', 'ref-entry'])
  })
})

describe('不编号的清单标题', () => {
  it('插图索引、表格索引、符号对照表：角色表里没有专门的角色，按不编号的一级标题待定（首选一级标题）', () => {
    const bs = [P('摘要'), P(BODY), P('插图索引', { bold: true, align: 'center' }), P('图 1.1 编的图名\t3'), P('表格索引', { bold: true, align: 'center' }), P('表 1.1 编的表名\t5'), P('符号对照表', { bold: true, align: 'center' }), P('α　编的符号'), H1('第一章 绪论')]
    const got = label(bs)
    expect([got[2], got[4], got[6]]).toEqual(['?heading1|body', '?heading1|body', '?heading1|body'])
    expect(got[3]).toBe('?toc-entry|body')
  })
})

describe('封面和不是论文的文档', () => {
  it('封面上的短栏目、日期（作者、导师、“二〇二六年四月”“2026 年 4 月”）贴封面', () => {
    const bs = [P('某某大学'), P('硕士学位论文'), P('编的论文题目'), P('作者姓名：张小明'), P('指导教师：王大海 教授'), P('2026 年 4 月'), P('二〇二六年四月'), P('摘要'), P(BODY)]
    expect(label(bs).slice(0, 7)).toEqual(['cover', 'cover', 'cover', 'cover', 'cover', 'cover', 'cover'])
  })

  it('规范、说明这类文档：第一页上没有封面栏目、日期、表格、图片，就是成句的长段落——没有封面，按标题和正文认', () => {
    const bs = [
      P('某某大学研究生学位论文写作规范', { size: 18, bold: true, align: 'center' }),
      P('总则', { size: 15, bold: true }),
      P(`${BODY}${BODY}`, { size: 12 }),
      P('学校代码：填写本校代码；', { size: 12 }),
      P(`${BODY}这一段说的是封面怎么填。`, { size: 12 }),
    ]
    const got = label(bs)
    expect(got[0]).toMatch(/^\?heading1/)
    expect(got[1]).toMatch(/^\?heading/)
    expect(got[2]).toBe('body')
    expect(got.every((x) => !x.includes('cover') || x.startsWith('?body'))).toBe(true)
    // 有封面的照旧：栏目在长段落之前
    const thesis = [P('某某大学'), P('作者：张小明'), P(BODY), P('摘要'), P(BODY)]
    expect(label(thesis).slice(0, 2)).toEqual(['cover', 'cover'])
  })

  it('正文里的签字处（“指导教师（签名）”“年 月 日”）和一行封面栏目（意见页、第二个封面上的）：不当标题，待定', () => {
    const bs = [H1('第一部分 意见'), P(BODY), P('指导教师（签名）', { bold: true }), P('年　　月　　日', { bold: true }), P('所在学院\t　　某学院', { bold: true, size: 16 }), P('研究方向：编的方向，见下文说明。')]
    expect(label(bs).slice(2)).toEqual(['?signature|body', '?signature|body', '?body|cover', 'body'])
  })

  it('声明里字中间有空格的签名行（“签 名：”“日 期：”）也是签名行', () => {
    const bs = [P('某某大学'), P('学位论文原创性声明', { bold: true, align: 'center' }), P(BODY), P('签 名：　　　　　日 期：'), P('摘要'), P(BODY)]
    expect(label(bs)[3]).toBe('signature')
  })
})

describe('模板里带括号说明的部分标题、目录条目、表单（任务 E2b 第 3、5 条）', () => {
  it('“致谢（单面打印）”“摘要（中文）（单面打印）”“目录（示例）（右页起页打印）”“参考文献（示例）”：去掉括号里的说明再认部分标题', () => {
    const bs = [
      P('某某大学'),
      P('作者：张小明'),
      P('致谢（单面打印）', { bold: true, align: 'center', pageBreak: true }),
      P(BODY),
      P('摘要（中文）（单面打印）', { bold: true, align: 'center', pageBreak: true }),
      P(BODY),
      P('Abstract（英文）（单面打印）', { bold: true, align: 'center', pageBreak: true }),
      P('This is an invented abstract sentence that is long enough to be a paragraph of the abstract.'),
      P('目录（示例）（右页起页打印）', { bold: true, align: 'center', pageBreak: true }),
      P('1 绪论\t1', { style: 'toc 1' }),
      H1('1 绪论'),
      P(BODY),
      P('参考文献（顺序编码制示例）', { bold: true, align: 'center', pageBreak: true }),
      P('[1] 某某. 编的题名[J]. 某刊, 2021, 3(2): 1-9.'),
    ]
    expect(label(bs)).toEqual(['cover', 'cover', 'acknowledgements-title', 'body', 'abstract-title', 'body', 'abstract-en-title', 'body', 'toc-title', 'toc-entry', 'heading1', 'body', 'references-title', 'ref-entry'])
  })

  it('括号里写的是格式（“摘 要（小二号黑体）”，规范文档在讲这个标题怎么排）：不去掉括号，不当部分标题', () => {
    const bs = [H1('第三章 前置部分'), P(BODY), P('摘 要（小二号黑体）', { bold: true, align: 'center' }), P('3.5 英文摘要', { bold: true })]
    const got = label(bs)
    expect(got[2]).not.toBe('abstract-title')
    expect(got[3]).toBe('heading2')
  })

  it('目录域里的第一段是“目录（示例）”：是目录的标题，不是条目', () => {
    const bs = [P('某某大学'), P('目录（示例）', { fields: ['TOC'], bold: true, align: 'center' }), P('1 绪论\t1', { fields: ['TOC', 'PAGEREF'] }), H1('1 绪论'), P(BODY)]
    expect(label(bs)).toEqual(['cover', 'toc-title', 'toc-entry', 'heading1', 'body'])
  })

  it('参考文献里带自动编号、文字恰好是“参考文献”的占位条目：是条目，不是新的参考文献标题', () => {
    const bs = [P('参考文献'), P('[1] 某某. 编的题名[J]. 某刊, 2021.'), P('参考文献', { numbering: '2.' }), P('参考文献', { numbering: '3.' })]
    expect(label(bs)).toEqual(['references-title', 'ref-entry', 'ref-entry', 'ref-entry'])
  })

  it('论文后面附的表单标题（任务书、记录表、考核）：不贴成一章，待定、正文排前面', () => {
    const bs = [P('致谢'), P(BODY), P('本科生毕业论文（设计）任务书', { bold: true, size: 18, align: 'center', pageBreak: true }), P('毕 业 论 文 考 核', { bold: true, size: 18, align: 'center', pageBreak: true }), P('现场答辩记录表（示例）', { bold: true, size: 18, align: 'center' })]
    expect(label(bs).slice(2)).toEqual(['?body|heading1', '?body|heading1', '?body|heading1'])
  })

  it('装配：前面没有目录标题的目录条目不进封面，单独开一个目录部分', () => {
    const bs = [P('某某大学'), P('作者：张小明'), P('1 绪论\t1', { style: 'toc 1' }), P('2 方法\t5', { style: 'toc 1' }), H1('1 绪论'), P(BODY)]
    const doc = assemble(bs, firstOf(bs))
    expect(doc.parts.map((p) => [p.kind, p.blocks.length])).toEqual([['cover', 2], ['toc', 2], ['chapter', 2]])
  })
})
