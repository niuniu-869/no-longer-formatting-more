// 装配的两件新事（任务 E2，SPEC 3.14 第 2、4 条）。文字都是自己编的。
//   1. 从原稿的封面块里认出栏目值，填进 Doc.meta 里调用方没给的键，来源记在 Doc.metaFrom。
//   2. 表题、图题旁边没有表或图时不报错：单独成段（保留角色），提醒；中英文两行表名只有紧挨着表的那行归表，另一行不丢。

import { describe, expect, it } from 'vitest'
import { readDocx } from '../src/ingest/docx.ts'
import { labelBlocks } from '../src/ingest/label.ts'
import { recognizeCover } from '../src/ingest/cover.ts'
import { assemble, docText, type Inline, normText, parseDoc, type RawBlock } from '../src/model.ts'
import { buildDocx } from './helpers/docx-build.ts'

let seq = 0
const P = (text: string, clues: RawBlock['clues'] = {}): RawBlock => ({ id: `c${++seq}`, content: [{ t: 'text', text }], clues: { shape: 'paragraph', ...clues } })
const cell = (text: string) => ({ content: text.split('\n').flatMap((s, k): Inline[] => (k ? [{ t: 'br' }, { t: 'text', text: s }] : [{ t: 'text', text: s }])) })
const T = (rows: string[][], clues: RawBlock['clues'] = {}): RawBlock => ({ id: `c${++seq}`, content: [], clues: { shape: 'table', ...clues }, table: { rows: rows.map((r) => r.map(cell)) } })
const IMG = (): RawBlock => ({ id: `c${++seq}`, content: [], clues: { shape: 'image' }, image: { src: 'x.png', width: 100, height: 60 } })
const all = (blocks: RawBlock[], role: string, extra: Record<string, string> = {}) => Object.fromEntries(blocks.map((b) => [b.id, extra[b.id] ?? (b.table ? 'table' : b.image ? 'figure' : role)]))
const meta = (hits: ReturnType<typeof recognizeCover>) => Object.fromEntries(hits.map((h) => [h.key, h.value]))

describe('从原稿封面认出栏目值', () => {
  it('一行一栏、一行几栏、值写在下划线上（前后是空格、下划线、撑下划线的点）', () => {
    const blocks = [
      P('分类号：G250   密级：公开   学校代码：10999'),
      P('作者姓名：张小明'),
      P('指导教师：    王大海  教授    '),
      P('专    业：____图书馆学____'),
      P('研 究 方 向：信息服务'),
      P('学    号：                .'),
      P('所在学院：管理学院'),
      P('论文提交日期：2026 年 4 月'),
      P('答辩日期：二〇二六年五月'),
    ]
    const m = meta(recognizeCover(blocks))
    expect(m).toEqual({
      classNumber: 'G250', secretLevel: '公开', schoolCode: '10999', author: '张小明', advisor: '王大海  教授', major: '图书馆学',
      researchField: '信息服务', college: '管理学院', submitDate: '2026 年 4 月', defenseDate: '二〇二六年五月',
    })
  })

  it('表格：栏目名和值分在两格（中间可以隔一格冒号），一行两对；一栏两值；题目折成两行', () => {
    const t = T([
      ['论文题目', '：', '城市小型图书馆的'],
      ['', '', '借阅服务研究'],
      ['姓名与学号', '', '张小明 3260100123'],
      ['指导教师', '：', '王大海 教授'],
      ['专业学位类别', '：', '图书情报'],
      ['分类号', 'G250', '密级', '公开'],
      ['英文题目', '', 'A Study of Lending Services\nin Small Libraries'],
    ])
    const hits = recognizeCover([t])
    expect(meta(hits)).toEqual({
      title: '城市小型图书馆的借阅服务研究', author: '张小明', studentId: '3260100123', advisor: '王大海 教授', degreeCategory: '图书情报', classNumber: 'G250', secretLevel: '公开',
      titleEn: 'A Study of Lending Services\nin Small Libraries',
    })
    expect(hits.find((h) => h.key === 'title')!.from).toBe(`${t.id}#r0c2`)
    expect(hits.find((h) => h.key === 'studentId')!.from).toBe(`${t.id}#r2c2`)
  })

  it('没写“题目：”的题目：字号最大、又不是校名和学位论文字样的那一行；两行同字号的并成一个；英文题目；学位层次、类别、封面日期', () => {
    const blocks = [
      P('某某理工大学', { size: 26, bold: true, align: 'center' }),
      P('硕士学位论文', { size: 22, bold: true, align: 'center' }),
      P('（专业学位）', { size: 16, align: 'center' }),
      P('城市小型图书馆的', { size: 18, bold: true, align: 'center' }),
      P('借阅服务研究', { size: 18, bold: true, align: 'center' }),
      P('——以三家社区馆为例', { size: 16, align: 'center' }),
      P('A Study of Lending Services in Small Libraries', { size: 14, align: 'center' }),
      P('作者姓名：张小明', { size: 14 }),
      P('二〇二六年四月', { size: 14, align: 'center' }),
    ]
    expect(meta(recognizeCover(blocks))).toEqual({
      degreeLevel: '硕士', degreeType: '专业学位', author: '张小明', coverDate: '二〇二六年四月',
      title: '城市小型图书馆的借阅服务研究——以三家社区馆为例', titleEn: 'A Study of Lending Services in Small Libraries',
    })
  })

  it('认不准的不填：模板占位、填写说明、空着的栏、学位写了两种、不像论文封面的文档', () => {
    const blocks = [
      P('博士（硕士）学位论文', { size: 22, align: 'center' }),
      P('（学术/专业学位）', { size: 16, align: 'center' }),
      P('作    者：XXX'),
      P('学    号：××××××××'),
      P('指导教师：（填写导师姓名）'),
      P('论文题目：（三号黑体加粗）'),
      P('专    业：'),
      P('20XX年XX月', { size: 14, align: 'center' }),
    ]
    expect(recognizeCover(blocks)).toEqual([])
    // 表头行（值的位置上是另一个栏目名）、以占位符开头的值
    expect(recognizeCover([T([['姓名', '职称', '工作单位'], ['', '', '']]), P('学　　院：XX学院'), P('导师姓名：某某')])).toEqual([])
    // 一份规范文档：第一行的大字是文档名，不是论文题目；“学校代码：……；”这种说明句里的值不像
    const spec = [P('某某大学研究生学位论文写作规范', { size: 18, bold: true, align: 'center' }), P('引言', { size: 15, bold: true }), P('学位论文是研究生在学期间独立完成的成果，这是一句编的说明。', { size: 15 })]
    expect(recognizeCover(spec)).toEqual([])
  })

  it('装配：只填调用方没给的键，来源记在 metaFrom；认出来的不进取全文；parseDoc 往返不变', () => {
    seq = 0
    const blocks = [P('某某理工大学'), P('作者姓名：张小明'), T([['指导教师', '王大海 教授']]), P('摘要'), P('这是摘要的正文，编的。')]
    const labels = all(blocks, 'cover', { c4: 'abstract-title', c5: 'body' })
    const doc = assemble(blocks, labels, { author: '调用方给的名字', title: undefined })
    expect(doc.meta.author).toBe('调用方给的名字')
    expect(doc.meta.advisor).toBe('王大海 教授')
    expect(doc.metaFrom).toEqual({ advisor: 'c3#r0c1' })
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc)
    expect(normText(docText(doc))).not.toContain('调用方给的名字')
  })

  it('读 docx 一路走下来：表格封面、文本框里的栏目都认得出', () => {
    const p = (t: string, extra = '') => `<w:p>${extra}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`
    const tc = (t: string) => `<w:tc>${p(t)}</w:tc>`
    const box = (inner: string) => `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData><wps:wsp xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:txbx><w:txbxContent>${inner}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`
    const docx = buildDocx({
      body: [
        p('某某理工大学', '<w:pPr><w:jc w:val="center"/></w:pPr>'),
        `<w:tbl><w:tr>${tc('作者姓名')}${tc('张小明')}</w:tr><w:tr>${tc('学号')}${tc('3260100123')}</w:tr></w:tbl>`,
        box(p('密级：公开')),
        p('摘要'),
        p('这是摘要的正文，编的一段话，足够长，读起来像摘要。'),
      ].join(''),
    })
    const r = readDocx(docx)
    const lr = labelBlocks(r.blocks)
    const labels: Record<string, string> = { ...lr.sure }
    for (const x of lr.pending) labels[x.id] = x.candidates[0]!
    const doc = assemble(r.blocks, labels)
    expect(doc.meta).toMatchObject({ author: '张小明', studentId: '3260100123', secretLevel: '公开' })
    const boxBlock = r.blocks.find((b) => b.clues.textbox)!
    expect(doc.metaFrom?.secretLevel).toBe(boxBlock.id)
  })
})

describe('表题、图题旁边没有表或图', () => {
  it('图名后面是一张放子图的表：图名单独成段（保留角色），提醒里说图可能在表格里；整篇照常装', () => {
    seq = 0
    const body = P('正文的一段，编的。')
    const tab = T([['(a) 甲', '(b) 乙']])
    const cap = P('图 2.1 两张子图')
    const doc = assemble([body, tab, cap], { [body.id]: 'body', [tab.id]: 'table', [cap.id]: 'figure-caption' })
    const blk = doc.parts[0]!.blocks
    expect(blk.map((b) => (b.kind === 'paragraph' ? b.role : b.kind))).toEqual(['body', 'table', 'figure-caption'])
    expect(doc.warnings).toEqual([`块 ${cap.id}（图名“图 2.1 两张子图”）旁边没有读到图（后面没有别的块了），单独成段，按图名的格式排`])
    const tcap = P('表 3.1 没有表的表名')
    const d2 = assemble([tcap, tab, body], { [tcap.id]: 'figure-caption', [tab.id]: 'table', [body.id]: 'body' })
    expect(d2.warnings![0]).toContain('后面紧挨着的是表格；图可能放在表格里')
  })

  it('中英文两行表名：紧挨着表的那行归表，前一行单独成段排在表前；两行图名（图在上）：第一行归图，第二行单独成段；文字一个不少', () => {
    seq = 0
    const zh = P('表 1.1 样本分布')
    const en = P('Table 1.1 Sample distribution')
    const tab = T([['项目', '数量'], ['甲', '3']])
    const fig = IMG()
    const fzh = P('图 1.1 技术路线')
    const fen = P('Fig. 1.1 Technical route')
    const blocks = [zh, en, tab, fig, fzh, fen]
    const labels = { [zh.id]: 'table-caption', [en.id]: 'table-caption', [tab.id]: 'table', [fig.id]: 'figure', [fzh.id]: 'figure-caption', [fen.id]: 'figure-caption' }
    const doc = assemble(blocks, labels)
    const blk = doc.parts[0]!.blocks
    expect(blk.map((b) => (b.kind === 'paragraph' ? `${b.role}:${b.id}` : `${b.kind}:${b.id}`))).toEqual([`table-caption:${zh.id}`, `table:${tab.id}`, `figure:${fig.id}`, `figure-caption:${fen.id}`])
    expect(blk[1]!.kind === 'table' && blk[1]!.caption?.id).toBe(en.id)
    expect(blk[2]!.kind === 'figure' && blk[2]!.caption?.id).toBe(fzh.id)
    expect(doc.warnings).toHaveLength(2)
    const want = normText([zh, en, tab, fzh, fen].map((b) => (b.table ? '项目数量甲3' : (b.content[0] as { text: string }).text)).join(''))
    expect(normText(docText(doc))).toBe(want)
  })

  it('读 docx：图和图名之间隔着空段落、分页段落，仍然配得上', () => {
    const p = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`
    // 没有图片关系时读入器会提醒并跳过图片；这里用表代替图，验证“隔着空段落、分页段落仍然紧挨着”
    const tbl = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    const docx = buildDocx({
      body: [p('第一章 绪论'), p('表 1.1 编的表名'), '<w:p/>', '<w:p><w:r><w:br w:type="page"/></w:r></w:p>', tbl, p('正文接着说下去，这是一段编的正文，足够长。')].join(''),
    })
    const r = readDocx(docx)
    const lr = labelBlocks(r.blocks)
    const labels: Record<string, string> = { ...lr.sure }
    for (const x of lr.pending) labels[x.id] = x.candidates[0]!
    const doc = assemble(r.blocks, labels)
    const t = doc.parts.flatMap((x) => x.blocks).find((b) => b.kind === 'table')!
    expect(t.kind === 'table' && t.caption && normText(t.caption.content.map((x) => (x.t === 'text' ? x.text : '')).join(''))).toBe('表1.1编的表名')
    expect(doc.warnings).toBeUndefined()
  })
})
