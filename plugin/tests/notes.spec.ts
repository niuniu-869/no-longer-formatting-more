// 引擎的结构化提醒换成给人看的说法（src/notes.ts）：没照排的块、要人看的事、没读进来的、其余提醒；给模型的版本不带论文的文字。
// 输入照冻结引擎（qa/frozen/engine-20261117-2209）对合成样例、浙大官方本科模板真跑出来的写法。
import { describe, expect, it } from 'vitest'
import { leftOutBlocks, leftOutForModel, leftOutTally, missedNotes, noQuotes, panelWarnings, reviewForModel, reviewNote, scrub } from '../src/notes.ts'
import { plainWords } from '../src/client/view.ts'

const FORM_WHY = '档案的封面是填写式的，封面按 Doc.meta 生成，原稿的封面块不照排'
const DECL_WHY = '档案的声明按模板的文字排，原稿的声明块不照排'

describe('没照排的原稿块', () => {
  const engineList = [
    { id: 'b1', part: 'b1', kind: 'cover', text: '示例大学', why: FORM_WHY },
    { id: 'b2', part: 'b1', kind: 'cover', text: '硕士学位论文', why: FORM_WHY },
    { id: 'b12', part: 'b12', kind: 'declaration', text: '学位论文原创性声明', why: DECL_WHY },
  ]
  const dropped = [{ id: 'b80', part: 'b70', kind: 'chapter', text: '某个四级标题', why: '这一级标题这一版还排不了，成品 PDF 里没有（Word 里有）' }]
  const list = leftOutBlocks(engineList, dropped, (id) => (id === 'b80' ? '第三章 案例分析' : undefined))
  it('引擎的和插件拿掉的并成一张单子；原因换成给人看的话，不出现 Doc.meta；拿掉的标“成品里没有”', () => {
    expect(list.map((x) => [x.section, x.text, !!x.lost])).toEqual([['封面', '示例大学', false], ['封面', '硕士学位论文', false], ['声明', '学位论文原创性声明', false], ['第三章 案例分析', '某个四级标题', true]])
    expect(list[0]!.why).toBe('学校的封面按栏目重新生成，原稿的封面不照排')
    expect(list[2]!.why).toBe('声明用学校模板的文字重新生成，原稿的声明不照排')
    expect(JSON.stringify(list)).not.toMatch(/meta|leftOut/)
    expect(leftOutTally(list)).toBe('封面 2 块、声明 1 块、第三章 案例分析 1 块')
  })
  it('给模型的：按原因数块数，不带块的文字', () => {
    const m = leftOutForModel(list)
    expect(m).toMatchObject({ blocks: 4, lostFromPdf: 1 })
    expect(m.reasons).toHaveLength(3)
    expect(JSON.stringify(m)).not.toMatch(/示例大学|四级标题/)
  })
})

describe('要人看的事', () => {
  it('封面上的栏：“封面/title-en「英文论文题目：A Stu…」”→“封面「英文论文题目」一栏”；数值留在 over', () => {
    const n = reviewNote({ page: 1, where: '封面/title-en「英文论文题目：A Stu…」', what: '值折成 3 行，模板只有 2 条下划线，多出 1 行', over: 35.1 })
    expect(n).toEqual({ page: 1, where: '封面「英文论文题目」一栏', what: '值折成 3 行，模板只有 2 条下划线，多出 1 行', over: 35.1 })
  })
  it('没有栏目名的栏写开头的字；单独成段的图题记下块 id（点了能框出来）；“基线多少磅的一行”不报数', () => {
    expect(reviewNote({ page: 3, where: '题名页/zh-title「城市社区图书馆借阅服务效率…」', what: 'x' }).where).toBe('题名页「城市社区图书馆借阅服务效…」')
    expect(reviewNote({ page: 9, where: '图题 b77「图 2 借阅量」', what: '这个图题旁边没有读到图' })).toMatchObject({ where: '图名「图 2 借阅量」', block: 'b77' })
    expect(reviewNote({ page: 1, where: '基线 412.3 磅的一行', what: '多出「张三」' }).where).toBe('有一行')
    expect(reviewNote({ page: 5, where: '著作权使用声明', what: '照模板的版式排不进版心' }).where).toBe('著作权使用声明')
  })
  it('给模型的：栏目名留着（模板上的字），引号里的论文文字去掉', () => {
    const m = reviewForModel([
      { page: 1, where: '封面/title-en「英文论文题目：A Stu…」', what: '值折成 3 行' },
      { page: 3, where: '题名页/zh-title「城市社区图书馆」', what: 'x' },
      { page: 9, where: '图题 b77「图 2 借阅量」', what: '这个图题旁边没有读到图' },
      { page: 1, where: '基线 412.3 磅的一行', what: '多出「张三」，认不回哪一栏' },
    ])
    expect(m.map((x) => x.where)).toEqual(['封面「英文论文题目」一栏', '题名页', '一处图名', '有一行'])
    expect(JSON.stringify(m)).not.toMatch(/城市社区|借阅量|张三/)
    expect(noQuotes('多出「张三」，认不回哪一栏')).toBe('多出，认不回哪一栏')
  })
  it('数值收起：带磅值的分句去掉，看数值时才显示', () => {
    expect(plainWords('照模板的版式排不进版心：最后一行基线 817.8 磅，下边距的位置 769.9 磅（排在同一页，没有压字号行距）')).toBe('照模板的版式排不进版心（排在同一页，没有压字号行距）')
    expect(plainWords('这一栏的字在 PDF 里没有全部找到，要人看一下；应排在 900.1 磅，纸高只有 841.9 磅')).toBe('这一栏的字在 PDF 里没有全部找到，要人看一下')
    expect(plainWords('值折成 3 行，模板只有 2 条下划线')).toBe('值折成 3 行，模板只有 2 条下划线')
  })
})

describe('其余的提醒', () => {
  const review = [
    { page: 1, where: '封面/title-en「英文论文题目：A Stu…」', what: '值折成 3 行，模板只有 2 条下划线' },
    { page: 5, where: '著作权使用声明', what: '照模板的版式排不进版心：最后一行基线 817.8 磅，下边距的位置 769.9 磅（排在同一页，没有压字号行距）', over: 47.9 },
  ]
  const warnings = [
    '原稿里的封面（b1）没有照排：档案的封面是填写式的（封面/内容 rows），栏目值取 Doc.meta；原稿的封面块列在 leftOut 里',
    '封面上这些栏没有给值（Doc.meta），留空：分类号（classNumber）、学号（studentId）',
    '封面的校徽没有图片（meta.coverBadge），留出了位置没有印',
    '第 1 页（封面）封面/title-en「英文论文题目：A Stu…」：值折成 3 行，模板只有 2 条下划线',
    '著作权使用声明照模板的版式排不进版心：最后一行基线 817.8 磅，超过下边距的位置 769.9 磅（排在同一页，没有压字号行距）',
    '文档里各部分的顺序和成品不同；成品按档案的顺序（全文/顺序）排',
    '文档没有论文题目（meta.title），页眉上该写题目的页空着',
    'Word：表内文字行距写成固定值 15.6 磅（table.pitch）',
    'Word：二级标题→三级标题 的距离：档案 38.64（gap.h2-h3；样式的段前段后只能照顾一种前后搭配）',
    '原稿有 2 段用空格缩进，已改成首行缩进 2 字符',
    '原稿有 2 段用空格缩进，已改成首行缩进 2 字符',
  ]
  it('已经在要人看的事、封面栏目、没照排的单子里列过的不重复；程序里的词去掉；同样的只留一条', () => {
    expect(panelWarnings(warnings, review)).toEqual([
      '封面的校徽没有图片，留出了位置没有印',
      '文档里各部分的顺序和成品不同；成品按档案的顺序排',
      '文档没有论文题目，页眉上该写题目的页空着',
      'Word：表内文字行距写成固定值 15.6 磅',
      'Word：二级标题→三级标题 的距离：档案 38.64（样式的段前段后只能照顾一种前后搭配）',
      '原稿有 2 段用空格缩进，已改成首行缩进 2 字符',
    ])
  })
  it('scrub 不碰正常的英文和括号里的中文', () => {
    expect(scrub('改用Times New Roman排（姓名、职称、单位；一人一行）')).toBe('改用Times New Roman排（姓名、职称、单位；一人一行）')
  })
})

describe('原稿里没读进来的', () => {
  const raw = [
    { id: 'b1', content: [{ t: 'text', text: '第一章 绪论' }], clues: { at: 'word/document.xml#p10' } },
    { id: 'b2', content: [{ t: 'text', text: '如图 2 所示，借阅量逐年上升，这是一段很长的正文' }], clues: { at: 'word/document.xml#p12' } },
    { id: 'b3', content: [], clues: { at: 'word/document.xml#tbl1' } },
  ]
  const section = (id: string) => (id === 'b1' || id === 'b2' || id === 'b3' ? '第一章 绪论' : undefined)
  it('写成论文的哪一部分、哪一段附近；表格里的写第几行第几格；“有”字去掉', () => {
    const m = missedNotes([
      { at: 'word/document.xml#p12', what: '有 Word 画的图形（形状、组合图或画布），没有图片也没有文字' },
      { at: 'word/document.xml#p14', what: '有 Word 图表（chart），没有图片可导出' },
      { at: 'word/document.xml#p20，word/document.xml#tbl1 第 2 行第 1 格', what: '表格单元格里有图片（image3.png，200×100 磅）' },
      { at: 'word/footnotes.xml#3', what: '脚注 3 里有图片' },
      { at: 'word/document.xml#p2', what: '有 Word 图表（chart），没有图片可导出' },
    ], raw, section)
    expect(m).toEqual([
      { where: '第一章 绪论，「如图 2 所示，借阅量逐年上升…」这一段里', what: 'Word 画的图形（形状、组合图或画布），没有图片也没有文字' },
      { where: '第一章 绪论，「如图 2 所示，借阅量逐年上升…」这一段后面', what: 'Word 图表（chart），没有图片可导出' },
      { where: '第一章 绪论的一张表格 第 2 行第 1 格', what: '表格单元格里有图片（image3.png，200×100 磅）' },
      { where: '脚注里', what: '脚注 3 里有图片' },
      { where: '论文开头', what: 'Word 图表（chart），没有图片可导出' },
    ])
  })
})
