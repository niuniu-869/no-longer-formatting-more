// 读入和贴标签不只认一所学校的写法（任务 Z2b）。文字都是自己编的。
//   - 读入：缩进、字号写成带单位的度量（“14.40pt”，Word 以外的软件和严格 OOXML 会这样写）也读得出，
//     数值线索都是有限数，读出的原始块能通过自己的校验，贴标签不崩（IEEE 模板的那个崩溃）。
//   - 贴标签：浙大的封面栏目、“独创性声明”“学位论文版权使用授权书”、章节编号“1”“1.1”“1.1.1”；
//     各种叫法的不编号标题（同义词表）；相对编号（一、（一）、（1））的候选按上下文排；
//     真实 Word 模板测试（qa/realdocx/REPORT.md）里的几类贴错：插图目录这类清单标题、目录里的“参考文献”“致谢”条目、
//     封面上的“年 月”、规范文档读进来时封面和声明整片吞掉后面几十块、声明里带编号的小标题被当成声明标题。

import { describe, expect, it } from 'vitest'
import { readDocx } from '../src/ingest/docx.ts'
import { labelBlocks } from '../src/ingest/label.ts'
import { coverFieldOf, declarationOf, numStyleOf, partTitleOf, relativeLevels } from '../src/ingest/vocab.ts'
import { type Inline, type RawBlock, RawBlockSchema } from '../src/model.ts'
import { buildDocx } from './helpers/docx-build.ts'

let seq = 0
const P = (text: string, clues: RawBlock['clues'] = {}, content?: Inline[]): RawBlock => ({ id: `g${++seq}`, content: content ?? [{ t: 'text', text }], clues: { shape: 'paragraph', ...clues } })
const T = (): RawBlock => ({ id: `g${++seq}`, content: [], clues: { shape: 'table' }, table: { rows: [[{ content: [{ t: 'text', text: 'a' }] }]] } })
const BODY = '这是一段足够长的正文，用来让规则知道正文用的是几号字，里面没有任何标题的特征，读起来像论文的正文。'
const z = { size: 12 }
const label = (blocks: RawBlock[]) => {
  const r = labelBlocks(blocks)
  return blocks.map((b) => r.sure[b.id] ?? `?${r.pending.find((p) => p.id === b.id)!.candidates.join('|')}`)
}

describe('读入：带单位的度量', () => {
  const para = (ind: string, sz: string, text: string) => `<w:p><w:pPr><w:ind ${ind}/></w:pPr><w:r><w:rPr><w:sz w:val="${sz}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`
  const docx = buildDocx({
    styles: '<w:style w:type="paragraph" w:styleId="Body"><w:name w:val="Body Text"/><w:pPr><w:ind w:firstLine="14.40pt"/></w:pPr></w:style>',
    body: [
      `<w:p><w:pPr><w:pStyle w:val="Body"/></w:pPr><w:r><w:t>${BODY}</w:t></w:r></w:p>`,
      para('w:start="17.70pt" w:hanging="17.70pt"', '20', '悬挂缩进写成磅的一段，编的文字。'),
      para('w:firstLine="0.5in"', '24', '首行缩进写成英寸的一段，编的文字。'),
      para('w:firstLine="1cm"', '21', '首行缩进写成厘米的一段，编的文字。'),
      para('w:firstLine="乱写的"', '乱写的', '缩进和字号都乱写的一段，编的文字。'),
      para('w:firstLine="480"', '24', '纯数字（twip）的一段，编的文字。'),
    ].join(''),
  })
  const r = readDocx(docx)

  it('带单位的换成磅；认不出的不写（不是 NaN）；数值线索全是有限数，过得了自己的校验', () => {
    expect(r.blocks.map((b) => b.clues.indent)).toEqual([14.4, -17.7, 36, 28.35, undefined, 24])
    expect(r.blocks.map((b) => b.clues.size)).toEqual([undefined, 10, 12, 10.5, undefined, 12])
    for (const b of r.blocks)
      for (const [k, v] of Object.entries(b.clues)) if (typeof v === 'number') expect(Number.isFinite(v), `${b.id}.${k}=${v}`).toBe(true)
    // 写成 JSON 再读回来（命令行 ingest → label 就是这样）
    const back = JSON.parse(JSON.stringify(r.blocks))
    expect(() => RawBlockSchema.array().parse(back)).not.toThrow()
    expect(() => labelBlocks(RawBlockSchema.array().parse(back))).not.toThrow()
  })
})

describe('同义词表和编号写法', () => {
  it('部分标题：各校的叫法', () => {
    const cases: [string, string | undefined][] = [
      ['摘　要', 'abstract'], ['论文摘要', 'abstract'], ['内容提要', 'abstract'], ['外文摘要', 'abstract-en'], ['ABSTRACT', 'abstract-en'],
      ['目  次', 'toc'], ['参考文献表', 'references'], ['参考书目', 'references'], ['鸣谢', 'acknowledgements'], ['后记', 'acknowledgements'],
      ['作者简历及在学期间所取得的科研成果', 'achievements'], ['个人简历', 'achievements'], ['攻读学位期间发表的学术论文', 'achievements'],
      ['插图和附表清单', 'lists'], ['插图目录', 'lists'], ['附表目录', 'lists'], ['图表清单', 'lists'], ['List of Figures', 'lists'],
      ['符号和缩略语说明', 'symbols'], ['主要符号对照表', 'symbols'], ['缩略词表', 'symbols'], ['索引', 'index'], ['勘误表', 'errata'],
      ['学位论文数据集', 'dataset'],
      // 不是部分标题
      ['硕士学位论文', undefined], ['研究生学位论文（实践成果报告）', undefined], ['图 1.1 合成的图', undefined], ['目录中的说明', undefined],
    ]
    for (const [t, k] of cases) expect(partTitleOf(t), t).toBe(k)
  })

  it('声明：各校的叫法（带校名的前缀也认）；带编号的小标题、正文里的句子不算', () => {
    const cases: [string, string | undefined][] = [
      ['浙江大学研究生学位论文独创性声明', 'original'], ['学位论文版权使用授权书', 'copyright'], ['学位论文原创性声明', 'original'],
      ['著作权使用声明', 'copyright'], ['关于论文使用授权的说明', 'copyright'], ['学位论文知识产权权属声明', 'copyright'],
      ['承诺书', 'original'],
      ['某某大学学位论文独创性声明及使用授权声明', 'combined'], ['使用人工智能工具声明', 'ai'], ['未使用人工智能工具声明', 'ai'],
      ['使用边界与责任说明', undefined], ['本人郑重声明', undefined], ['论文提交日期', undefined],
    ]
    for (const [t, k] of cases) expect(declarationOf(t), t).toBe(k)
  })

  it('封面栏目：浙大的“申请人姓名”“所在学院”“专业学位类别”和各校的叫法；以栏目名开头的长句不算', () => {
    const cases: [string, string | undefined][] = [
      ['申请人姓名：', 'author'], ['指导教师：', 'advisor'], ['合作导师：', 'coAdvisor'], ['专业名称：', 'major'], ['研究方向：', 'researchField'],
      ['所在学院：', 'college'], ['专业学位类别：', 'degreeCategory'], ['专业学位领域：', 'field'], ['单位代码：10335', 'schoolCode'],
      ['分　类　号：', 'classNumber'], ['密　级：', 'secretLevel'], ['学　　号：', 'studentId'], ['论文提交日期', 'submitDate'],
      ['研究生姓名', 'author'], ['培养单位', 'college'], ['学科专业', 'major'], ['答辩日期', 'defenseDate'], ['Student Name: ×××', 'author'],
      ['专业学位研究生教育是以职业需求为导向、以实践能力培养为重点的一种研究生教育形式，这一句是编的长句子。', undefined],
    ]
    for (const [t, k] of cases) expect(coverFieldOf(t), t).toBe(k)
  })

  it('题名页委员会栏目映射到排版使用的三个键', () => {
    expect(coverFieldOf('评阅人：')).toBe('reviewers')
    expect(coverFieldOf('论文评阅人：')).toBe('reviewers')
    expect(coverFieldOf('答辩委员会主席：')).toBe('committeeChair')
    expect(coverFieldOf('答辩委员会委员：')).toBe('committee')
    expect(coverFieldOf('答辩委员：')).toBe('committee')
  })

  it('编号写法', () => {
    const cases: [string, string | undefined][] = [
      ['第一章 绪论', 'chapter'], ['第 1 章 绪论', 'chapter'], ['1 绪论', 'd1'], ['1.1 背景', 'd2'], ['1.1.1 甲', 'd3'], ['1.1.1.1 乙', 'd4'],
      ['一、总则', 'cn'], ['（一）投入', 'cn-paren'], ['1. 背景', 'ar-dot'], ['1、背景', 'ar-comma'], ['（1）甲', 'ar-paren'], ['1) 甲', 'ar-half'],
      ['① 甲', 'circled'], ['第一节 甲', 'section'], ['2025 年以来', undefined], ['1.5%的增长', undefined],
    ]
    for (const [t, k] of cases) expect(numStyleOf(t), t).toBe(k)
  })

  it('相对写法的级别：跟在几级标题下面就是下一级，全文取多数；档案写明的照档案', () => {
    const lv = relativeLevels([
      { chapter: true }, { level: 2, style: 'd2' }, { level: 3, style: 'd3' }, { style: 'cn-paren' }, { style: 'cn-paren' },
      { chapter: true }, { level: 2, style: 'd2' }, { style: 'ar-paren' }, { level: 3, style: 'd3' }, { style: 'ar-paren' }, { level: 4, style: 'd4' }, { style: 'ar-paren' },
    ])
    expect(lv.get('cn-paren')).toBe(4)
    // （1）三次开头：一次在 1.1 下（三级）、一次在 1.1.1 下（四级）、一次在 1.1.1.1 下（到顶，四级）：取四级
    expect(lv.get('ar-paren')).toBe(4)
    expect(relativeLevels([{ chapter: true }, { style: 'cn' }, { style: 'cn-paren' }, { style: 'ar-dot' }]).get('cn')).toBe(2)
    expect(relativeLevels([{ chapter: true }, { style: 'cn' }], new Map([['cn', 3]])).get('cn')).toBe(3)
  })
})

describe('贴标签：浙大的写法', () => {
  it('封面（申请人姓名、所在学院……）、独创性声明和版权使用授权书、章节编号“1”“1.1”“1.1.1”', () => {
    const bs = [
      P('分类号：', z), P('单位代码：10335', z), P('密　级：', z), P('学　　号：', z),
      P('硕士学位论文', { size: 24, align: 'center' }), P('合成的论文题目', { size: 18, bold: true, align: 'center' }), P('A Synthetic Title', { size: 16, bold: true, align: 'center' }),
      P('申请人姓名：某某', { size: 14 }), P('指导教师：某某', { size: 14 }), P('合作导师：', { size: 14 }), P('专业名称：某专业', { size: 14 }),
      P('研究方向：某方向', { size: 14 }), P('所在学院：某学院', { size: 14 }), P('论文提交日期', { size: 15, bold: true, align: 'center' }),
      P('浙江大学研究生学位论文独创性声明', { size: 18, align: 'center' }), P(BODY, z), P('学位论文作者签名：　　　签字日期：　　年　月　日', z),
      P('学位论文版权使用授权书', { size: 18, align: 'center' }), P(BODY, z), P('（保密的学位论文在解密后适用本授权书）', z),
      P('学位论文作者签名：　　　　导师签名：', z), P('签字日期：　　年　月　日　　签字日期：　　年　月　日', z),
      P('摘要', { size: 15, bold: true }), P(BODY, z), P('关键词：合成；占位', z),
      P('1 绪论', { size: 15, bold: true }), P(BODY, z), P('1.1 研究背景', { size: 14, bold: true }), P(BODY, z), P('1.1.1 第一个小节', z), P(BODY, z),
      P('2 研究设计', { size: 15, bold: true }), P('2.1 样本', { size: 14, bold: true }), P(BODY, z),
      P('参考文献', { size: 15, bold: true }), P('[1] 合成作者. 合成题名[J]. 合成期刊, 2026, 1(2): 3-4.', { size: 10.5 }),
      P('作者简历及在学期间所取得的科研成果', { size: 15, bold: true }), P(BODY, z),
    ]
    expect(label(bs)).toEqual([
      ...Array(14).fill('cover'),
      'declaration-title', 'body', 'signature',
      'declaration-title', 'body', 'body', 'signature', 'signature',
      'abstract-title', 'body', 'keywords',
      'heading1', 'body', 'heading2', 'body', '?heading3|body|list-item', 'body',
      'heading1', 'heading2', 'body',
      'references-title', 'ref-entry',
      'achievements-title', 'body',
    ])
  })

  it('章节编号的各种写法按层级认：第 1 章 / 第一节 / 一、 / （一）', () => {
    const bs = [
      P('第 1 章 绪论', { style: 'heading 1', size: 16 }), P(BODY, z), P('第一节 背景', { bold: true, size: 14 }), P(BODY, z),
      P('一、甲', { bold: true, ...z }), P(BODY, z), P('（一）乙', { bold: true, ...z }), P(BODY, z), P('（二）丙', { bold: true, ...z }), P(BODY, z),
    ]
    const got = label(bs)
    expect(got.slice(0, 4)).toEqual(['heading1', 'body', 'heading2', 'body'])
    // 一、跟在二级（第一节）下面：三级在前；（一）跟在一、下面：四级在前
    expect(got[4]).toMatch(/^\?heading3\|/)
    expect(got[6]).toMatch(/^\?heading4\|/)
    expect(got[8]).toMatch(/^\?heading4\|/)
  })

  it('候选排序：“3.1.2”下面、和三级标题一样大的“（一）”，第一个候选是四级标题', () => {
    const bs = [P('第三章 案例', { style: 'heading 1', size: 16 }), P('3.1 样本', { style: 'heading 2', size: 14 }), P('3.1.2 指标', { style: 'heading 3', ...z }), P('（一）投入指标', { bold: true, ...z }), P(BODY, z), P('（二）产出指标', { bold: true, ...z }), P(BODY, z), P('3.2 结果', { style: 'heading 2', size: 14 }), P('（一）效率', { bold: true, ...z })]
    const r = labelBlocks(bs)
    const first = (i: number) => r.pending.find((p) => p.id === bs[i]!.id)!
    expect(first(3).candidates[0]).toBe('heading4')
    expect(first(3).why).toMatch(/前一个标题是3级/)
    expect(first(5).candidates[0]).toBe('heading4')
    // 换到“3.2”（二级）下面，同样的“（一）”就是三级
    expect(first(8).candidates[0]).toBe('heading3')
  })
})

describe('贴标签：真实 Word 模板里贴错过的几类（qa/realdocx/REPORT.md，文字自己编）', () => {
  it('插图目录、附表目录、符号和缩略语说明：第一个候选是不编号的一级标题，下面末尾是页码的条目是清单条目', () => {
    const bs = [
      P('目录', { size: 16, align: 'center' }), P('第一章 绪论 1', { style: 'toc 1' }),
      P('插图目录', { size: 16, align: 'center' }), P('图 1.1 合成的图 3', z), P('附表目录', { size: 16, align: 'center' }), P('表 1.1 合成的表 5', z),
      P('符号和缩略语说明', { size: 16, align: 'center' }), P('DEA　数据包络分析', z),
      P('第一章 绪论', { style: 'heading 1', size: 16 }), P(BODY, z),
    ]
    const got = label(bs)
    expect(got[2]).toMatch(/^\?heading1\|body$/)
    expect(got[3]).toBe('?toc-entry|body')
    expect(got[4]).toMatch(/^\?heading1\|body$/)
    expect(got[6]).toMatch(/^\?heading1\|body$/)
    expect(got.slice(8)).toEqual(['heading1', 'body'])
  })

  it('目录里的“参考文献”“致谢”“附录 A”“在读期间取得的科研成果”条目（末尾是页码），夹着“……”也还在目录里', () => {
    const bs = [
      P('目录', { size: 16, align: 'center' }), P('第1章 引言 1', { style: '目录 11' }), P('……', { size: 11 }), P('第2章 内容 3', { style: '目录 11' }),
      P('参考文献 13', { style: '目录 11' }), P('附录A 对照表 14', { style: '目录 11' }), P('致谢 15', { style: '目录 11' }), P('在读期间取得的科研成果 16', { style: '目录 11' }),
      P('第1章 引言', { style: 'heading 1', size: 16 }), P(BODY, z),
    ]
    expect(label(bs)).toEqual(['toc-title', 'toc-entry', '?toc-entry|body', 'toc-entry', 'toc-entry', 'toc-entry', 'toc-entry', 'toc-entry', 'heading1', 'body'])
  })

  it('封面上的“年 月”紧挨在声明标题前：是封面的日期，不是声明标题的第一行', () => {
    const bs = [P('某某大学', { size: 22, align: 'center' }), P('合成的题目', { size: 18, align: 'center' }), P('年　月', { size: 14, align: 'center' }), P('学位论文原创性声明', { bold: true, align: 'center' }), P(BODY, z), P('作者签名：', z)]
    expect(label(bs)).toEqual(['cover', 'cover', 'cover', 'declaration-title', 'body', 'signature'])
  })

  it('一份规范文档（不是论文）：开头没有封面，不往封面、声明里套；声明签名之后的几十段不整片归进声明', () => {
    const rule = (n: number) => `${n}、合成的规范条文：论文应当如何如何编写，这一条是编的，用来占位，读起来像规范的一段话。`
    const bs = [
      P('某某大学研究生学位论文基本格式', { size: 14, bold: true, align: 'center' }),
      P('学位论文是表明作者具有研究成果的文字记录，这一句是编的，用来占位，成句而且比较长，读起来像规范的说明。', { size: 10.5 }),
      P('一、学位论文的一般格式及顺序', z),
      P('学位论文应层次分明、数据可靠、文字简炼，一般格式及顺序如下：', { size: 10.5 }),
      P('某某大学学位论文独创性声明及使用授权声明', { size: 14, align: 'center' }),
      P(BODY, { size: 10.5 }),
      P('论文作者签名：　　日　期：', z),
      ...Array.from({ length: 6 }, (_, i) => P(rule(i + 3), z)),
      P('二、学位论文的书写与排版要求', z),
      ...Array.from({ length: 6 }, (_, i) => P(rule(i + 1), z)),
    ]
    const got = label(bs)
    // 第一页上没有封面栏目、日期、表格、图片，就来了成句的长段落：没有封面，按标题和正文认（任务 E2 改，原来标题贴封面、条文待定 cover|body）
    expect(got.some((x) => /^\??cover/.test(x)), got.join(' ')).toBe(false)
    expect(got[0]).toMatch(/^\?heading1/)
    expect(got[1]).toBe('body')
    expect(got[2]).toMatch(/^\?heading/)
    // 夹在规范中间的声明样张：不在论文开头，声明标题拿不准；签名行待定
    expect(got[4]).toMatch(/^\?declaration-title/)
    expect(got[6]).toBe('?signature|body')
    // 签名之后：一块都没有有把握地归进声明
    expect(got.slice(7).every((x) => x.startsWith('?')), got.slice(7).join(' ')).toBe(true)
    expect(got[13]).toMatch(/^\?heading/)
  })

  it('声明里带编号的小标题（“2. 使用边界与责任说明”）不是新的声明标题；声明里的段数有上界', () => {
    const bs = [P('使用人工智能工具声明', { size: 16, align: 'center' }), P(BODY, z), P('1. 使用人工智能工具的部分和用途', { bold: true, ...z }), P(BODY, z), P('2. 使用边界与责任说明', { bold: true, ...z }), P(BODY, z), P('作者签名：', z)]
    expect(label(bs)).toEqual(['declaration-title', 'body', 'body', 'body', 'body', 'body', 'signature'])
    const many = [P('学位论文原创性声明', { bold: true, align: 'center' }), ...Array.from({ length: 9 }, () => P(BODY, z))]
    const got = label(many)
    expect(got.slice(1, 7)).toEqual(Array(6).fill('body'))
    expect(got.slice(7).every((x) => x === '?body')).toBe(true)
  })

  it('图名后面紧挨着的是一张表（放子图的无框表）：不崩，照常给候选和理由', () => {
    const bs = [P('第一章 绪论', { style: 'heading 1' }), P(BODY, z), P('图 1.1 子图', { align: 'center' }), T(), P(BODY, z)]
    const r = labelBlocks(bs)
    expect(Object.keys(r.sure).length + r.pending.length).toBe(bs.length)
    for (const p of r.pending) expect(p.why).toBeTruthy()
  })
})
