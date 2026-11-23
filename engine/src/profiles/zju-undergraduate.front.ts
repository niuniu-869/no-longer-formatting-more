// 内置档案 zju-undergraduate 的前置部分：封面、承诺书、中英文摘要和关键词（排版器 render/parts/ 读这些项）。
// 由 zju-undergraduate.ts 末尾拼进档案。出处写法和换算办法见 zju-undergraduate.ts 开头。
//
// 封面照官方参考格式：顶上“涉密论文 □ 公开论文 □”，校名题字（图）、“本科生毕业论文（设计）”、校徽（图）、题目，
// 再是姓名与学号、指导教师、年级与专业、所在学院、提交日期五栏。字体字号是参考格式上的括注或样式设置；
// 纵向位置由样式设置换算，封面上的两张图是浮动的（上下型环绕），推算的误差可能有几磅。
// 封面上的元素用 slot 区分（同 zju-graduate.front.ts）：code 涉密/公开一栏，emblem 校名题字（图），badge 校徽（图），
// degree“本科生毕业论文（设计）”，title 题目，field 各栏，date 提交日期。参考格式的封面没有英文题目。
// 封面是填写式的（cover.rows，排法见 render/parts/form.ts）：栏目名照参考格式，值取 Doc.meta，写在下划线上。
// 参考格式里题目和各栏都是普通段落，栏目名后面接带下划线的空格（题目一段是“题目”加带下划线的题名），题目折行时后面各栏往下推；
// 所以这里题目、各栏、日期都按“段前”接着上一栏排（不写固定位置），题目折成两行时下面整体下移一行。

import type { FormatItem, Source } from '../profile.ts'
import { calc, mat, ref, spec, tpl } from './zju-undergraduate.shared.ts'

type Part = FormatItem['part']
type Origin = Pick<FormatItem, 'source' | 'note'>
const o = (source: Source, note?: string): Origin => ({ source, ...(note ? { note } : {}) })
const PAPER_W = 595.276

/** 一个元素的一组文字格式：字体、字号、加粗、对齐。 */
function look(
  key: string,
  part: Part,
  slot: string,
  x: { font: string; size: string | number; bold: boolean; align: 'left' | 'center' | 'right' | 'justify'; say: string; src: Origin },
): FormatItem[] {
  const id = `${key}.${slot}`
  const sayAlign = { center: '居中', justify: '两端对齐', left: '左对齐', right: '靠右' }[x.align]
  const sizeSay = typeof x.size === 'number' ? `${x.size} 磅` : `${x.size}号`
  return [
    { id: `${id}.font`, part, prop: '字体', slot, say: `${x.say}：${x.font}`, value: x.font, unit: '无', ...x.src },
    { id: `${id}.size`, part, prop: '字号', slot, say: `${x.say}：${sizeSay}`, value: x.size, unit: typeof x.size === 'number' ? '磅' : '字号名', ...x.src },
    { id: `${id}.bold`, part, prop: '加粗', slot, say: `${x.say}：${x.bold ? '加黑' : '不加黑'}`, value: x.bold, unit: '无', ...x.src },
    { id: `${id}.align`, part, prop: '对齐', slot, say: `${x.say}：${sayAlign}`, value: x.align, unit: '无', ...x.src },
  ]
}
const len = (id: string, part: Part, prop: FormatItem['prop'], slot: string | undefined, value: number, say: string, src: Origin, unit: FormatItem['unit'] = '磅'): FormatItem => ({
  id,
  part,
  prop,
  ...(slot ? { slot } : {}),
  say,
  value,
  unit,
  ...src,
})

function uline(part: Part, slot: string, x: { x0: number; x1: number; offset: number; count?: number; say: string; src: Origin }): FormatItem[] {
  const id = `${part === '封面' ? 'cover' : 'titlepage'}.${slot}`
  const r2 = (v: number) => Math.round(v * 100) / 100
  return [
    len(`${id}.left`, part, '左边距', slot, x.x0, `${x.say}：下划线左端`, x.src),
    len(`${id}.right`, part, '右边距', slot, r2(PAPER_W - x.x1), `${x.say}：下划线右端（到纸右边）`, x.src),
    { id: `${id}.align`, part, prop: '对齐', slot, say: `${x.say}：值在线上居中`, value: 'center', unit: '无', ...x.src },
    len(`${id}.offset`, part, '位置', slot, x.offset, `${x.say}：线在文字基线下 ${x.offset} 磅`, x.src),
    ...(x.count ? [{ id: `${id}.count`, part, prop: '数量', slot, say: `${x.say}：至少 ${x.count} 条线`, value: x.count, unit: '行', ...x.src } as FormatItem] : []),
  ]
}
/** “段前”：上一个元素末行到这个元素首行的基线距离。 */
const before = (id: string, part: Part, slot: string, value: number, say: string, src: Origin): FormatItem => ({
  id,
  part,
  prop: '段前',
  slot,
  pair: { from: part, to: part },
  say,
  value,
  unit: '磅',
  ...src,
})

const R_TITLE = ref('参考格式（封面）', '题目    （三号仿宋加黑）（此页单面打印）')
const R_FIELDS = ref('参考格式（封面）', '姓名与学号指导教师年级与专业所在学院提交日期')
const COVER_GRID = '封面一节上边距 72（页眉是空的，不往下推）'

// 填写式封面：值写在档案给出的下划线上。文字和栏名逐字取自官方参考格式；“姓名与学号”一栏姓名和学号都写
// （材料学院模板的示例是“张三 3180100000”）。
const COVER_ROWS = [
  [{ slot: 'code', text: '涉密论文 □   公开论文 □' }],
  { image: 'emblem', src: 'coverEmblem', name: '校名题字' },
  [{ slot: 'degree', value: '本科生毕业论文（设计）' }],
  { image: 'badge', src: 'coverBadge', name: '校徽' },
  [{ slot: 'title', text: '题目', value: '{title}', line: 'title-line' }],
  [{ slot: 'field', text: '姓名与学号', value: '{author} {studentId}', line: 'field-line' }],
  [{ slot: 'field', text: '指导教师', value: '{advisor}', line: 'field-line' }],
  [{ slot: 'field', text: '年级与专业', value: '{major}', line: 'field-line' }],
  [{ slot: 'field', text: '所在学院', value: '{college}', line: 'field-line' }],
  [{ slot: 'date', text: '提交日期', value: '{submitDate}', line: 'date-line' }],
]

// ------------------------------------------------------------ 封面
const cover: FormatItem[] = [
  {
    id: 'cover.content', part: '封面', prop: '内容', say: '封面写涉密或公开、校名、校徽、“本科生毕业论文（设计）”、题目、姓名与学号、指导教师、年级与专业、所在学院、提交日期',
    value: '涉密论文或公开论文,校名,校徽,本科生毕业论文（设计）,题目,姓名与学号,指导教师,年级与专业,所在学院,提交日期', unit: '无',
    source: spec(R_FIELDS.clause, R_FIELDS.quote),
    note: '规则 2.2.1 只写了学号和题目的要求，封面的栏目照参考格式。',
  },
  { id: 'cover.student-id', part: '封面', prop: '其他', say: '全日制学生要填学号', value: '填学号', unit: '无', source: spec('2.2.1 封面', '作者学号：全日制学生需要填写学号') },
  {
    id: 'cover.title-length', part: '封面', prop: '字数', say: '题目一般不超过 25 个汉字，英文题目一般不超过 150 个字母，必要时可加副标题', value: 25, unit: '字',
    source: spec('2.2.1 封面', '一般不能超过 25 个汉字，英文题目翻译应简短准确，一般不应超过 150 个字母，必要时可以加副标题'),
  },
  { id: 'cover.single', part: '封面', prop: '其他', say: '封面单面打印', value: '单面', unit: '无', source: spec(R_TITLE.clause, R_TITLE.quote) },
  // 涉密论文 □ 公开论文 □
  ...look('cover', '封面', 'code', { font: '宋体', size: '五号', bold: true, align: 'left', say: '“涉密论文 □ 公开论文 □”', src: tpl('封面第一段“涉密论文 □ 公开论文 □”用“列项——”样式（10.5 磅，中文字体取文档默认的宋体），字的格式没另设字号（16 磅只是段落标记），“涉密论文”“公开论文”加粗；左缩进 0.94 字、首行缩进 24.13 字，排在右上', { note: '材料学院 2025 年模板的 PDF 上这一行 10.45 磅、左端 353.16。引擎整行加粗（“□”在模板里不加粗）。' }) }),
  len('cover.code.left', '封面', '左边距', 'code', 353.24, '“涉密论文”一行的左端', calc('左缩进 0.94 字加首行缩进 24.13 字，五号一字 10.5 磅：90 + 9.87 + 253.37 = 353.24（材料学院 2025 年模板的 PDF 上量得 353.16）。')),
  len('cover.code.position', '封面', '位置', 'code', 87.41, '在封面第一行', mat('封面第一行“涉密论文 □ 公开论文 □”基线 87.41', `原来按 ${COVER_GRID}、三号 1.5 倍推的是 89.57。`)),
  len('cover.code.pitch', '封面', '行距', 'code', 23.4, '1.5 倍行距', calc('封面段落用正文样式的 1.5 倍行距：23.4。')),
  {
    id: 'cover.code.rows', part: '封面', prop: '内容', slot: 'code', say: '“涉密论文 □ 公开论文 □”一行', value: JSON.stringify([['coverSecrecy', '涉密论文 □　　公开论文 □', '']]), unit: '无',
    ...tpl('封面第一段的文字“涉密论文 □   公开论文 □”'),
  },
  // 校名题字（图）
  len('cover.emblem.top', '封面', '上边距', 'emblem', 142.2, '校名题字的上沿', calc('校名题字图 306 × 76.5 磅，浮动在第三段下 23.4（第三段行顶 72 + 23.4 + 23.4 = 118.8）：142.2。', '图片要另给（meta.coverEmblem），引擎不带校名题字的图。')),
  len('cover.emblem.bottom', '封面', '下边距', 'emblem', 218.7, '校名题字的下沿', calc('142.2 + 76.5 = 218.7。')),
  len('cover.emblem.left', '封面', '左边距', 'emblem', 144.95, '校名题字的左端（大致居中）', calc('浮动图距栏左 697865 EMU（54.95 磅），栏左在 90：144.95。')),
  len('cover.emblem.right', '封面', '右边距', 'emblem', 144.33, '校名题字的右端', calc('144.95 + 306 = 450.95，距纸右边 144.33。')),
  len('cover.line.thick', '封面', '线型', 'line', 0.72, '下划线粗 0.72 磅', mat('封面各栏的下划线（字的下划线格式）粗 0.72', '模板的下划线是栏目名后面带下划线格式的空格，线粗随字体；引擎直接画线，粗细取量出的值。')),
  // 本科生毕业论文（设计）
  ...look('cover', '封面', 'degree', { font: '黑体', size: 26, bold: true, align: 'center', say: '“本科生毕业论文（设计）”', src: tpl('“本科生毕业论文（设计）”黑体 26 磅加粗、居中，行距最小值 20 磅') }),
  len('cover.degree.position', '封面', '位置', 'degree', 275.03, '“本科生毕业论文（设计）”在校名题字之下', calc('题字下沿 218.7 之下（上下型环绕把第四段挤到 218.7–242.1），这一段 26 磅占 3 格 46.8，基线在行顶下 10.4 + 22.53：275.03。', '材料学院 2025 年模板的两张图是嵌在行里的（参考格式是浮动的），位置不同，没拿它核对。')),
  { id: 'cover.degree.text', part: '封面', prop: '内容', slot: 'degree', say: '写作“本科生毕业论文（设计）”', value: '本科生毕业论文（设计）', unit: '无', source: spec('参考格式（封面）', '本科生毕业论文（设计）'), note: '值给引擎读：前面不加学位级别（meta.degreeLevel 不要给）。' },
  // 校徽（图）：引擎现在不排
  len('cover.badge.top', '封面', '上边距', 'badge', 302.05, '校徽的上沿', calc('校徽图 85 × 85.3 磅，浮动在“本科生毕业论文（设计）”一段下 59.95：242.1 + 59.95 = 302.05。', '引擎现在只排一张封面图（emblem），校徽排不出来，这里留出位置。图要另给。')),
  len('cover.badge.bottom', '封面', '下边距', 'badge', 387.35, '校徽的下沿', calc('302.05 + 85.3 = 387.35。')),
  len('cover.badge.left', '封面', '左边距', 'badge', 249.3, '校徽的左端（大致居中）', calc('距栏左 2023110 EMU（159.3 磅）：90 + 159.3 = 249.3。')),
  len('cover.badge.right', '封面', '右边距', 'badge', 260.98, '校徽的右端', calc('249.3 + 85 = 334.3，距纸右边 260.98。')),
  // 题目：三号仿宋加黑
  ...look('cover', '封面', 'title', { font: '仿宋', size: '三号', bold: true, align: 'left', say: '“题目”二字和题目', src: o(spec(R_TITLE.clause, R_TITLE.quote, '参考格式题目一段左对齐，“题目”后接带下划线的题名，另注“内容居中”')) }),
  len('cover.title.left', '封面', '左边距', 'title', 130.15, '“题目”二字的左端', tpl('题目一段首行缩进 803 缇（40.15 磅）：90 + 40.15 = 130.15', { note: '材料学院 2025 年模板的 PDF 上量得 129.96（那份首行缩进 800 缇）。' })),
  before('cover.title.before', '封面', 'title', 157.19, '题目在校徽之下', calc('校徽下沿 387.35 之下先是一个空段（23.4），题目一行三号单倍占 2 格：行顶 410.75，基线 432.22；减去 275.03 得 157.19。')),
  len('cover.title.pitch', '封面', '行距', 'title', 31.2, '题目换行时每行占 2 格', calc('题目段落行距最小值 20 磅，三号字占 2 格：31.2。')),
  {
    id: 'cover.title.label', part: '封面', prop: '其他', slot: 'title', say: '题目前写“题目”，题目写在下划线上；盲审时不填', value: '栏目名加下划线', unit: '无',
    source: spec('参考格式（封面）', '内容居中，若需盲审，该处不填写（三号仿宋）'),
    note: '模板的下划线是题名自带的下划线格式（题名前 4 个、后 5 个带下划线的空格），线长跟着题名走，只有一条；题名太长时整段折行，第二行从版心左边起、也带下划线，后面各栏往下推。引擎画定长的线（cover.title-line：左端接“题目”二字，右端取材料学院 PDF 上模板占位文字的线尾），题目在线上居中；折成两行时第二行也在这条线的范围里、另画一条线，下面各栏往下推一行，并列成要人看的事。',
  },
  // 姓名与学号等各栏：三号仿宋加黑
  ...look('cover', '封面', 'field', { font: '仿宋', size: '三号', bold: true, align: 'left', say: '姓名与学号、指导教师等各栏', src: tpl('各栏仿宋 16 磅加粗、左缩进 840 缇（42 磅）、段后 0.5 行，不对齐网格') }),
  before('cover.field.before', '封面', 'field', 88.32, '第一栏在题目之下', mat('题目一行基线 402.05，“姓名与学号”一栏基线 490.37，相距 88.32', '中间是参考格式里“内容居中……”提示和一个空段（两段的段落标记 22 磅）。原来按 Word 的规律推的是 93.6。')),
  len('cover.field.pitch', '封面', '行距', 'field', 39, '各栏之间相距 39 磅', calc('每栏一行 31.2 加段后 0.5 行 7.8：39。', '材料学院 2025 年模板的 PDF 上量得 38.88、39.00、38.88。')),
  len('cover.field.left', '封面', '左边距', 'field', 132, '各栏左端在左边距内 42 磅', tpl('各栏左缩进 840 缇（42 磅）：90 + 42 = 132')),
  {
    id: 'cover.field.rows', part: '封面', prop: '内容', slot: 'field', say: '姓名与学号、指导教师、年级与专业、所在学院四栏',
    value: JSON.stringify([['author', '姓名与学号　　'], ['advisor', '指导教师　　'], ['major', '年级与专业　　'], ['college', '所在学院　　']]), unit: '无',
    source: spec(R_FIELDS.clause, R_FIELDS.quote),
    note: '值给引擎读：JSON 数组，每项 [meta 的键, 栏目名]。“姓名与学号”一栏取 meta.author，学号要写在姓名后面（如“张三 3200100000”）；“年级与专业”取 meta.major（如“2022 级 法学”）；所在学院的 meta 键 college 不在 COVER_META_KEYS 里，没给就留空。参考格式的栏目名后是下划线，引擎排不出。若需盲审，题目以下的栏不填（参考格式的提示）。',
  },
  ...uline('封面', 'title-line', { x0: 162.15, x1: 483.35, offset: 1.75, say: '题目的下划线', src: mat('题目的下划线一条，从“题目”二字后到 483.35（模板占位文字的线尾），中线在基线下 1.75', '左端取“题目”二字的右端：130.15 + 2 × 16 = 162.15（PDF 上 162.10）。') }),
  ...uline('封面', 'field-line', { x0: 216, x1: 464, offset: 1.75, say: '各栏的下划线', src: mat('“姓名与学号、指导教师、年级与专业、所在学院”各栏的下划线 216.00–464.00，中线在基线下 1.72–1.83', '模板每栏栏目名后是 31 个带下划线的半角空格（16 磅下长 248）；WPS 各栏都从 216 画起，Word 应该紧接栏目名，没法在本机核对。') }),
  // 提交日期
  ...look('cover', '封面', 'date', { font: '仿宋', size: '三号', bold: true, align: 'left', say: '提交日期', src: tpl('“提交日期”一栏同上面各栏：仿宋 16 磅加粗、左缩进 42 磅') }),
  before('cover.date.before', '封面', 'date', 68.04, '提交日期和上面各栏之间空一段', mat('“所在学院”基线 607.13，“提交日期”基线 675.17，相距 68.04', '原来按 Word 的规律推的是 68.25（中间一个 15 磅字的空段）。')),
  len('cover.date.left', '封面', '左边距', 'date', 132, '左端同上面各栏', tpl('“提交日期”左缩进 840 缇（42 磅）')),
  {
    id: 'cover.date.blank', part: '封面', prop: '内容', slot: 'date', say: '写“提交日期”和日期', value: '提交日期　　', unit: '无',
    source: spec(R_FIELDS.clause, R_FIELDS.quote),
    note: '值给引擎读：没给 meta.coverDate 时排这几个字。给了 meta.coverDate 时引擎只排它，所以要写成整行，如“提交日期　　2026 年 5 月”。',
  },
  ...uline('封面', 'date-line', { x0: 216, x1: 464, offset: 1.75, say: '日期的下划线', src: mat('“提交日期”的下划线 216.00–464.00，中线在基线下约 1.75', '模板“提交日期”后同样是 31 个带下划线的半角空格。') }),
  {
    id: 'cover.rows', part: '封面', prop: '内容', slot: 'rows', say: '涉密/公开、校名题字、本科生毕业论文（设计）、校徽、题目、姓名与学号、指导教师、年级与专业、所在学院、提交日期；栏目值写在下划线上',
    value: JSON.stringify(COVER_ROWS), unit: '无',
    source: spec(R_FIELDS.clause, R_FIELDS.quote),
    note: '值给引擎读（写法见 render/parts/form.ts）。栏目值取 Doc.meta：title、author、studentId（“姓名与学号”一栏姓名和学号都写，中间空一格）、advisor、major（如“2022 级 法学”）、college、submitDate；校名题字、校徽的图 coverEmblem、coverBadge（不给就留出位置不印）。大标题固定写“本科生毕业论文（设计）”，不拼学位层次。若需盲审，题目以下的栏不填（参考格式的提示）。',
  },
  { id: 'cover.page', part: '封面', prop: '起始规则', say: '封面单独一页，不编页码、没有页眉', value: 'page', unit: '无', source: spec('2.3.2.3 页码、页眉编写规则', '第一部分中的前置部分用罗马数字单独编连续码（封面不编排页码）'), note: '模板封面一节的页眉是空的。' },
  len('cover.bottom', '封面', '下边距', undefined, 2.54, '封面下边距 2.54 厘米', tpl('封面一节下边距 1440 缇（2.54 厘米）'), '厘米'),
]

// ------------------------------------------------------------ 承诺书
const DECL = '声明页' as const
const R_PLEDGE = ref('参考格式（承诺书）', '浙江大学本科生毕业论文（设计）承诺书（单面打印）')
const P_TPL = '承诺书一页'
const declarations: FormatItem[] = [
  {
    id: 'decl.order', part: DECL, prop: '顺序', say: '封面之后是承诺书（一份）', value: '承诺书（原创性声明）', unit: '无',
    source: spec('2.2.2 承诺书', '见浙江大学本科生毕业论文（设计）承诺书'),
    note: '值给引擎读：引擎按“原创性”“著作权”“人工智能”认声明的种类，承诺书按“原创性”这一种排，文字用 decl.text.original。引擎认不出原稿里标题是“承诺书”的部分（见汇报），会把它当成另外的声明排在模板之后（这一项待跟进）。',
  },
  { id: 'decl.start', part: DECL, prop: '起始规则', say: '承诺书单独一页，单面打印', value: 'page', unit: '无', source: spec(R_PLEDGE.clause, R_PLEDGE.quote) },
  { id: 'decl.font', part: DECL, prop: '字体', say: '正文仿宋', value: '仿宋', unit: '无', ...tpl(`${P_TPL}：六条承诺和签名、日期都是仿宋 14 磅`) },
  { id: 'decl.size', part: DECL, prop: '字号', say: '正文四号', value: '四号', unit: '字号名', ...tpl(`${P_TPL}：14 磅`) },
  len('decl.pitch', DECL, '行距', undefined, 31.2, '1.5 倍行距', mat('声明正文（四号，1.5 倍行距，对齐网格）相邻两行 31.2', '原来按“1.5 × 15.6 = 23.4，四号字放得下”推的是 23.4；WPS 把四号 1.5 倍排成两格。材料学院这一页是“原创性声明”和“使用授权书”两份，文字和参考格式的承诺书不同，段落样式相同。第 6 条和日期一行在参考格式里设成不对齐网格，引擎一份声明只用一个行距。')),
  len('decl.indent', DECL, '首行缩进', undefined, 2, '段首空 2 个字', tpl(`${P_TPL}：各条首行缩进 2 字符（560 缇）`), '字符'),
  { id: 'decl.align', part: DECL, prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', ...tpl(`${P_TPL}：各条用正文样式的两端对齐`) },
  len('decl.left', DECL, '左边距', undefined, 89.85, '左边距 3.17 厘米', tpl('承诺书一节左右页边距 1797 缇（89.85 磅）')),
  len('decl.right', DECL, '右边距', undefined, 89.85, '右边距 3.17 厘米', tpl('承诺书一节左右页边距 1797 缇（89.85 磅）')),
  // 标题：三号仿宋加黑，居中
  ...look('decl', DECL, 'title', { font: '仿宋', size: '三号', bold: true, align: 'center', say: '承诺书的标题', src: tpl(`${P_TPL}：标题仿宋 16 磅加粗、居中，单倍行距，段前段后 0.5 行`) }),
  len('decl.title.position', DECL, '位置', 'title', 102.61, '标题在页首（段前半行）', calc('同章标题：73.34 + 7.8 + 21.47 = 102.61（承诺书一节也有页眉，版心同样被推到 73.34）。')),
  before('decl.body.before', DECL, 'body', 38.28, '标题段后半行', mat('声明标题基线 101.21，正文首行基线 139.49，相距 38.28', '原来按正文一行 23.4 推的是 34.36。')),
  before('decl.sign.before', DECL, 'sign', 43.65, '承诺和签名栏之间空一行', calc('第 6 条末行（不对齐网格，27.3）基线到行底 8.52，空一段（固定值 20 磅），签名栏固定值 20 磅、基线在行顶下 15.13：43.65。')),
  { id: 'decl.sign.align', part: DECL, prop: '对齐', slot: 'sign', say: '签名栏左对齐', value: 'left', unit: '无', ...tpl(`${P_TPL}：“作者签名：……导师签名：”一行左对齐、不缩进`) },
  len('decl.sign.indent', DECL, '首行缩进', 'sign', 0, '签名栏顶格', tpl(`${P_TPL}：签名栏不缩进`), '字符'),
  before('decl.date.before', DECL, 'date', 63.65, '签名栏和日期之间空两行', calc('签名栏行底 4.87，两个空段（固定值各 20 磅），日期一行（不对齐网格，27.3）基线在行顶下 18.78：63.65。')),
  { id: 'decl.date.align', part: DECL, prop: '对齐', slot: 'date', say: '日期一行居中', value: 'center', unit: '无', ...tpl(`${P_TPL}：“签字日期：……”一行居中`) },
  len('decl.date.indent', DECL, '首行缩进', 'date', 0, '日期一行不缩进', tpl(`${P_TPL}：日期一行不缩进`), '字符'),
  {
    id: 'decl.text.original', part: DECL, prop: '内容', slot: 'original', say: '原稿没有承诺书时，用参考格式里的承诺书文字', unit: '无',
    value: [
      'T|浙江大学本科生毕业论文（设计）承诺书',
      'P|1. 本人郑重地承诺所呈交的毕业论文（设计），是在指导教师的指导下严格按照学校和学院有关规定完成的。',
      'P|2. 本人在毕业论文（设计）中除了文中特别加以标注和致谢的地方外，论文中不包含其他人已经发表或撰写过的研究成果，也不包含为获得**浙江大学**或其他教育机构的学位或证书而使用过的材料。',
      'P|3. 与我一同工作的同志对本研究所做的任何贡献均已在论文中作了明确的说明并表示谢意。',
      'P|4. 本人承诺在毕业论文（设计）工作过程中没有伪造数据等行为。',
      'P|5. 若在本毕业论文（设计）中有侵犯任何方面知识产权的行为，由本人承担相应的法律责任。',
      'P|6. 本人完全了解**浙江大学**有权保留并向有关部门或机构送交本论文（设计）的复印件和磁盘，允许本论文（设计）被查阅和借阅。本人授权**浙江大学**可以将本论文（设计）的全部或部分内容编入有关数据库进行检索和传播，可以采用影印、缩印或扫描等复制手段保存、汇编本论文（设计）。',
      'S|作者签名：                     导师签名：',
      'D|签字日期：    年   月   日      签字日期：     年   月  日',
    ].join('\n'),
    source: spec(R_PLEDGE.clause, '1. 本人郑重地承诺所呈交的毕业论文（设计），是在指导教师的指导下严格按照学校和学院有关规定完成的。'),
    note: '值给引擎读：每行一段，T 标题、P 正文、S 签名栏、D 日期栏；**…**加粗。文字逐字取自参考格式的承诺书（测试逐字核对；建筑工程学院挂的单独一份承诺书文字相同），标题去掉了“（单面打印）”提示；参考格式里“浙江大学”加粗加下划线，这里只加粗；签名栏、日期栏里的空白照参考格式是半角空格（四号仿宋一个 7 磅），日期栏一行排得下。',
  },
]

// ------------------------------------------------------------ 摘要、关键词
const R_ABS = ref('参考格式（摘要）', '(小四号或12磅仿宋，1.5倍行距)')
const R_ABS_EN = ref('参考格式（Abstract）', '（小四号Times New Roman，1.5倍行距）')
const R_KW = ref('2.2.4 摘要', '摘要最后另起一行，列出3-8个关键词')
const abstracts: FormatItem[] = [
  { id: 'abs.langs', part: '中文摘要', prop: '语言', say: '中文摘要和英文摘要两部分，英文摘要与中文摘要内容相对应', value: '中文,英文', unit: '无', source: spec('2.2.4 摘要', '包括中文摘要和英文摘要两部分') },
  {
    id: 'abs.words', part: '中文摘要', prop: '字数', say: '中文摘要 300—600 字以内，英文摘要实词 300 个左右', value: '300-600', unit: '字',
    source: spec('2.2.4 摘要', '中文摘要的字数一般为300-600字以内，英文摘要实词在300个左右'),
  },
  { id: 'abs.content', part: '中文摘要', prop: '其他', say: '摘要不宜用图、表、化学结构式、非公知公用的符号和术语', value: '不用图表、化学结构式、非公知公用的符号术语', unit: '无', source: spec('2.2.4 摘要', '不宜使用图、表、化学结构式、非公知公用的符号和术语') },
  { id: 'abs.single', part: '中文摘要', prop: '其他', say: '摘要单面打印', value: '单面', unit: '无', source: spec('参考格式（摘要）', '摘要（中文）（单面打印）') },
  len('abs.title.position', '中文摘要', '位置', 'title', 98.71, '标题“摘要”在页首，居中', calc('参考格式“摘要”标题仿宋三号加粗居中，段前段后 0.5 行，行距没改（正文样式 1.5 倍：23.4，三号字放得下）：73.34 + 7.8 + (23.4 − 16)/2 + 0.8667 × 16 = 98.71。', '致谢、Abstract、目录的标题是单倍行距（占 2 格），和章标题一样在 102.61；只有“摘要”这一个是 1.5 倍。')),
  { id: 'abs.title.align', part: '中文摘要', prop: '对齐', slot: 'title', say: '标题“摘要”居中', value: 'center', unit: '无', ...tpl('“摘要”标题段落居中') },
  { id: 'abs.font', part: '中文摘要', prop: '字体', say: '仿宋', value: '仿宋', unit: '无', source: spec(R_ABS.clause, R_ABS.quote), check: { metric: 'font', of: '中文摘要', script: 'cjk', target: '仿宋' } },
  { id: 'abs.latin', part: '中文摘要', prop: '西文字体', say: '西文和数字用 Times New Roman', value: 'Times New Roman', unit: '无', ...tpl('摘要段落的西文用文档默认的 Times New Roman') },
  { id: 'abs.size', part: '中文摘要', prop: '字号', say: '小四号', value: '小四', unit: '字号名', source: spec(R_ABS.clause, R_ABS.quote), check: { metric: 'font-size', of: '中文摘要', target: 12, tol: 0.05 } },
  len('abs.pitch', '中文摘要', '行距', undefined, 23.4, '1.5 倍行距', o(spec(R_ABS.clause, R_ABS.quote), '换算：小四 1.5 倍、对齐网格，23.4（换算办法见档案开头，没有在 Word 上验证）。')),
  len('abs.indent', '中文摘要', '首行缩进', undefined, 2, '段首空 2 个字', tpl('摘要段落首行缩进 2 字符（480 缇）'), '字符'),
  { id: 'abs.align', part: '中文摘要', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', ...tpl('摘要段落用正文样式的两端对齐') },
  {
    id: 'gap.h1-abs', part: '中文摘要', prop: '段前', pair: { from: '一级标题', to: '中文摘要' }, say: '标题段后半行', value: 29.73, unit: '磅',
    ...calc('“摘要”标题行（23.4）底到基线 5.83，段后 7.8，正文 16.1：29.73。'),
    check: { metric: 'gap', from: '一级标题', to: '中文摘要', target: 29.73, tol: 0.05 },
  },
  { id: 'gap.abs-abs', part: '中文摘要', prop: '段前', pair: { from: '中文摘要', to: '中文摘要' }, say: '段与段之间不空行', value: 23.4, unit: '磅', ...calc('摘要段落段前段后 0：同行距 23.4。') },
  { id: 'gap.abs-kw', part: '关键词', prop: '段前', pair: { from: '中文摘要', to: '关键词' }, say: '摘要最后另起一行列出关键词', value: 23.4, unit: '磅', source: spec(R_KW.clause, R_KW.quote), note: '换算：另起一行即紧接在摘要末行的下一行，参考格式里中间不空行，基线距离等于行距 23.4。' },
  len('abs-en.title.position', '英文摘要', '位置', 'title', 102.61, '标题“Abstract”在页首，居中', calc('参考格式“Abstract”标题三号加粗居中，单倍行距（占 2 格），段前段后 0.5 行：同章标题 102.61。')),
  { id: 'abs-en.title-font', part: '英文摘要', prop: '西文字体', slot: 'title', say: '标题“Abstract”用 Times New Roman 加粗', value: 'Times New Roman', unit: '无', ...tpl('“Abstract”标题 16 磅加粗，西文用文档默认的 Times New Roman') },
  { id: 'abs-en.title.align', part: '英文摘要', prop: '对齐', slot: 'title', say: '标题“Abstract”居中', value: 'center', unit: '无', ...tpl('“Abstract”标题段落居中') },
  { id: 'abs-en.content', part: '英文摘要', prop: '内容', say: '英文摘要与中文摘要内容相对应', value: '与中文摘要对应', unit: '无', source: spec('2.2.4 摘要', '英文摘要应与中文摘要内容相对应') },
  { id: 'abs-en.single', part: '英文摘要', prop: '其他', say: '英文摘要单面打印', value: '单面', unit: '无', source: spec('参考格式（Abstract）', 'Abstract（英文）（单面打印）') },
  { id: 'abs-en.font', part: '英文摘要', prop: '字体', say: '仿宋（西文用 Times New Roman）', value: '仿宋', unit: '无', ...tpl('英文摘要段落的中文字体仿宋') },
  { id: 'abs-en.latin', part: '英文摘要', prop: '西文字体', say: 'Times New Roman', value: 'Times New Roman', unit: '无', source: spec(R_ABS_EN.clause, R_ABS_EN.quote) },
  { id: 'abs-en.size', part: '英文摘要', prop: '字号', say: '小四号', value: '小四', unit: '字号名', source: spec(R_ABS_EN.clause, R_ABS_EN.quote), check: { metric: 'font-size', of: '英文摘要', target: 12, tol: 0.05 } },
  len('abs-en.pitch', '英文摘要', '行距', undefined, 23.4, '1.5 倍行距', o(spec(R_ABS_EN.clause, R_ABS_EN.quote), '换算同中文摘要：23.4。')),
  len('abs-en.indent', '英文摘要', '首行缩进', undefined, 2, '段首空 2 个字', tpl('英文摘要段落首行缩进 2 字符（480 缇）'), '字符'),
  { id: 'abs-en.align', part: '英文摘要', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', ...tpl('英文摘要段落两端对齐') },
  {
    id: 'gap.h1-absen', part: '英文摘要', prop: '段前', pair: { from: '一级标题', to: '英文摘要' }, say: '标题段后半行', value: 33.63, unit: '磅',
    ...calc('同章标题到正文：33.63。'),
    check: { metric: 'gap', from: '一级标题', to: '英文摘要', target: 33.63, tol: 0.05 },
  },
  { id: 'gap.absen-absen', part: '英文摘要', prop: '段前', pair: { from: '英文摘要', to: '英文摘要' }, say: '段与段之间不空行', value: 23.4, unit: '磅', ...calc('同中文摘要：23.4。') },
  { id: 'gap.absen-kw', part: '关键词', prop: '段前', pair: { from: '英文摘要', to: '关键词' }, say: '摘要最后另起一行列出关键词', value: 23.4, unit: '磅', source: spec(R_KW.clause, R_KW.quote), note: '换算同 gap.abs-kw。' },
  { id: 'kw.count', part: '关键词', prop: '数量', say: '3—8 个', value: '3-8', unit: '个', source: spec(R_KW.clause, R_KW.quote) },
  { id: 'kw.words', part: '关键词', prop: '其他', say: '关键词体现论文特色，尽量用《汉语主题词表》或专业主题词表的规范词', value: '规范词', unit: '无', source: spec('2.2.4 摘要', '并应尽量采用《汉语主题词表》或各专业主题词表提供的规范词') },
  { id: 'kw.font', part: '关键词', prop: '字体', say: '仿宋（同摘要）', value: '仿宋', unit: '无', ...tpl('“关键词：”一段仿宋 12 磅，“关键词：”几个字加粗') },
  { id: 'kw.latin', part: '关键词', prop: '西文字体', say: '西文用 Times New Roman', value: 'Times New Roman', unit: '无', ...tpl('关键词段落的西文用文档默认的 Times New Roman') },
  { id: 'kw.size', part: '关键词', prop: '字号', say: '小四号（同摘要）', value: '小四', unit: '字号名', ...tpl('关键词段落 12 磅') },
  len('kw.pitch', '关键词', '行距', undefined, 23.4, '关键词换行时 1.5 倍行距', calc('关键词段落用正文样式的 1.5 倍行距：23.4。')),
  len('kw.indent', '关键词', '首行缩进', undefined, 0, '顶格', tpl('关键词段落不缩进'), '字符'),
  { id: 'kw.align', part: '关键词', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', ...tpl('关键词段落用正文样式的两端对齐') },
  {
    id: 'kw.sep', part: '关键词', prop: '分隔符', say: '关键词之间用分号隔开（英文关键词用西文分号）', value: '；', unit: '无',
    source: spec('参考格式（摘要）', '关键词：（3-8个，用‘；’隔开）'),
    note: '英文关键词用“;”隔开（参考格式“Keywords:（3-8个，用‘;’隔开）”）。引擎不改关键词的文字。',
  },
  { id: 'kw.label', part: '关键词', prop: '其他', say: '“关键词：”“Keywords:”几个字加粗', value: '栏目名加粗', unit: '无', ...tpl('“关键词：”“Keywords:”的字加粗', { note: '引擎现在不单独加粗栏目名。' }) },
]

export const zjuUndergraduateFront: FormatItem[] = [...cover, ...declarations, ...abstracts]
