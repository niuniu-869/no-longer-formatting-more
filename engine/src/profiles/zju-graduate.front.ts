// 内置档案 zju-graduate 的前置部分：封面、题名页、独创性声明与版权使用授权书、中英文摘要和关键词
// （排版器 render/parts/ 读这些项）。由 zju-graduate.ts 末尾拼进档案。出处写法见 zju-graduate.ts 开头。
//
// 封面、声明的字体字号：规则附件 1.1、附件 3 上注明的照规则（中文题目“小二号仿宋体加黑”，英文题目“16pt Time New Roman，Bold”，
// 姓名等各栏“四号仿宋”），没注明的和各栏的位置量 zjuthesis 示例成品的封面（第 1 页）和声明页（第 7 页）。
// 纵向位置的写法同 SPEC 3.4：一页上第一个元素写“位置”，之后每个元素写“段前”（上一个元素末行基线到它首行基线）。
//
// 封面、题名页是填写式的（render/parts/form.ts）：栏目表（封面/内容 slot rows，题名页/内容 slot zh、en）列出每一行的格子，
// 格子的格式、下划线的位置是同一部位按 slot 写的格式项：code 分类号、密级（左栏），code-r 单位代码、学号（右栏），
// emblem 校名题字（图），badge 校徽（图），degree“硕士学位论文”，title、title-en 中英文题目，field 申请人姓名等各栏，
// date 论文提交日期；下划线的 slot 以 -line（或 code-a、code-b）结尾。

import type { FormatItem, Source } from '../profile.ts'
import { dflt, off, ref, spec, T, TNR, zj } from './zju-graduate.shared.ts'

type Part = FormatItem['part']
type Origin = Pick<FormatItem, 'source' | 'note'>
const o = (source: Source, note?: string): Origin => ({ source, ...(note ? { note } : {}) })

/** 一个元素的一组文字格式：字体、西文字体、字号、加粗、对齐。 */
function look(
  key: string,
  part: Part,
  slot: string,
  x: { font: string; latin?: string; size: string | number; bold: boolean; align: 'left' | 'center' | 'right' | 'justify'; say: string; src: Origin },
): FormatItem[] {
  const id = `${key}.${slot}`
  const sayAlign = x.align === 'center' ? '居中' : x.align === 'justify' ? '两端对齐' : x.align === 'right' ? '右对齐' : '左对齐'
  const sizeSay = typeof x.size === 'number' ? `${x.size} 磅` : `${x.size}号`
  return [
    { id: `${id}.font`, part, prop: '字体', slot, say: `${x.say}：${x.font}`, value: x.font, unit: '无', ...x.src },
    ...(x.latin ? [{ id: `${id}.latin`, part, prop: '西文字体', slot, say: `${x.say}：西文用 ${x.latin}`, value: x.latin, unit: '无', ...x.src } as FormatItem] : []),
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

const P1 = '封面（第 1 页）'
const R_COVER = ref('附件 1.1 学位论文封面格式（适用全日制研究生）', '中文论文题目 ：（小二号仿宋体加黑）')
const R_COVER_EN = ref('附件 1.1 学位论文封面格式（适用全日制研究生）', '英文论文题目：（16pt Time New Roman，Bold）')
const R_COVER_FIELD = ref('附件 1.1 学位论文封面格式（适用全日制研究生）', '双向隐名时，作者与导师姓名不填写（四号仿宋）')
const PAPER_W = 595.276

/**
 * 填写栏的下划线（slot 是线的名字）：两端到纸左边的距离 x0、x1（档案里写成左边距、右边距），值在线上的对齐，
 * 线的中线在基线下 offset，至少 count 条（值折行时每行一条），线粗 thick（不写用 slot 为 line 的）。
 */
function uline(part: Part, slot: string, x: { x0: number; x1: number; offset: number; align?: 'left' | 'center'; count?: number; thick?: number; say: string; src: Origin }): FormatItem[] {
  const id = `${part === '封面' ? 'cover' : 'titlepage'}.${slot}`
  const r2 = (v: number) => Math.round(v * 100) / 100
  return [
    len(`${id}.left`, part, '左边距', slot, x.x0, `${x.say}：下划线左端`, x.src),
    len(`${id}.right`, part, '右边距', slot, r2(PAPER_W - x.x1), `${x.say}：下划线右端（到纸右边）`, x.src),
    { id: `${id}.align`, part, prop: '对齐', slot, say: `${x.say}：值在线上${x.align === 'left' ? '靠左' : '居中'}`, value: x.align ?? 'center', unit: '无', ...x.src },
    len(`${id}.offset`, part, '位置', slot, x.offset, `${x.say}：线在文字基线下 ${x.offset} 磅`, x.src),
    ...(x.count ? [{ id: `${id}.count`, part, prop: '数量', slot, say: `${x.say}：至少 ${x.count} 条线`, value: x.count, unit: '行', ...x.src } as FormatItem] : []),
    ...(x.thick ? [len(`${id}.thick`, part, '线型', slot, x.thick, `${x.say}：线粗 ${x.thick} 磅`, x.src)] : []),
  ]
}

// ------------------------------------------------------------ 封面
// 栏目表（cover.rows）给引擎读：每一行是格子的数组，格子 { slot, text 栏目名, value 值（{meta 的键|没给时的字}）, line 下划线 }；
// 图 { image, src（meta 的键）, name }。写法见 render/parts/form.ts 开头。一行的位置写在第一格的 slot 上（位置 = 基线），
// 同一个 slot 的下一行再加一个行距；题目折行不推动下面的栏（位置都是定死的，同规则附件 1.1 的样式）。
const COVER_ROWS = [
  [
    { slot: 'code', text: '分类号：', value: '{classNumber}', line: 'code-a' },
    { slot: 'code-r', text: '单位代码：', value: '{schoolCode|10335}', line: 'code-r-line' },
  ],
  [
    { slot: 'code', text: '密　级：', value: '{secretLevel}', line: 'code-b' },
    { slot: 'code-r', text: '学　　号：', value: '{studentId}', line: 'code-r-line' },
  ],
  { image: 'emblem', src: 'coverEmblem', name: '校名题字' },
  { image: 'badge', src: 'coverBadge', name: '校徽' },
  [{ slot: 'degree', value: '{degreeLevel|硕士}学位论文' }],
  [{ slot: 'title', text: '中文论文题目：', value: '{title}', line: 'title-line' }],
  [{ slot: 'title-en', text: '英文论文题目：', value: '{titleEn}', line: 'title-en-line', valueSlot: 'title-en-value' }],
  [{ slot: 'field', text: '申请人姓名：', value: '{author}', line: 'field-line' }],
  [{ slot: 'field', text: '指导教师：', value: '{advisor}', line: 'field-line' }],
  [{ slot: 'field', text: '合作导师：', value: '{coAdvisor}', line: 'field-line' }],
  [{ slot: 'field', text: '专业名称：', value: '{major}', line: 'field-line' }],
  [{ slot: 'field', text: '研究方向：', value: '{researchField}', line: 'field-line' }],
  [{ slot: 'field', text: '所在学院：', value: '{college}', line: 'field-line' }],
  [{ slot: 'date', text: '论文提交日期', value: '{submitDate}', line: 'date-line' }],
]

const cover: FormatItem[] = [
  {
    id: 'cover.content', part: '封面', prop: '内容', say: '封面写分类号、密级、单位代码、学号、校名、校徽、中英文题目、作者、导师、学科专业、提交日期',
    value: '分类号,密级,单位代码,学号,校名,校徽,中文题目,英文题目,作者姓名,导师姓名,学科和专业名称,提交时间', unit: '无',
    source: spec('2.1.1 封面', '封面包括分类号、密级、单位代码、作者学号、校名、学校徽标、学位论文中文题目、英文题目、作者姓名、导师姓名、学科和专业名称、提交时间等内容'),
    note: '专业学位用附件 1.2（“博士/硕士专业学位论文”，栏目是专业学位类别、专业学位领域），同等学力用附件 1.3（申请号、申请人单位）。这一份按附件 1.1（全日制）写。',
  },
  {
    id: 'cover.rows', part: '封面', prop: '内容', slot: 'rows', say: '分类号｜单位代码、密级｜学号左右两栏，校名题字、校徽，“硕士学位论文”，中英文题目，申请人姓名等六栏，论文提交日期；栏目值写在下划线上',
    value: JSON.stringify(COVER_ROWS), unit: '无',
    source: spec('附件 1.1 学位论文封面格式（适用全日制研究生）', '申请人姓名：指导教师：合作导师：专业名称：研究方向：所在学院：', '栏目名和左右两栏、下划线取自附件 1.1 的封面样式；位置量 zjuthesis'),
    note: '值给引擎读（写法见文件开头）。栏目值取 Doc.meta：classNumber 分类号、schoolCode 单位代码（没给写 10335，规则 2.1.1“单位代码：10335”）、secretLevel 密级、studentId 学号、degreeLevel（没给写“硕士”）、title、titleEn、author、advisor、coAdvisor、major、researchField、college、submitDate；校名题字、校徽的图 coverEmblem、coverBadge（本机路径，不给就留出位置不印）。双向隐名送审时作者与导师姓名不填写（附件 1.1 的说明）。zjuthesis 把“专业名称”写作“学科(专业)”、“论文提交日期”写作“论文递交日期”，照规则。中英文题目各留两条下划线；题目折成三行以上时，多出的行照样画线，下面各栏、日期跟着往下移多出的行（研究生院的专业学位论文封面 docx 里题目、各栏、日期都是普通段落，没有表格、文本框或固定位置的框，Word 里多一行下面就往下推；学术学位的附件 1.1 只有 PDF，看不出是不是同样的排法，按同一份研究生院模板的做法），并列成要人看的事。',
  },
  {
    id: 'cover.secret', part: '封面', prop: '其他', say: '密级只有涉密论文填写，非涉密论文不填', value: '非涉密不填', unit: '无',
    source: spec('2.1.1 封面', '非涉密学位论文不得填写密级'),
  },
  {
    id: 'cover.title-length', part: '封面', prop: '字数', say: '中文题目一般不超过 25 个汉字，英文题目一般不超过 150 个字母', value: 25, unit: '字',
    source: spec('2.1.1 封面', '一般不能超过 25 个汉字，英文题目翻译应简短准确，一般不应超过 150 个字母'),
  },
  // 下划线的线粗：都是 0.4 磅（zjuthesis 0.3985，即 LaTeX 的 0.4pt），分类号、密级、学号三栏另写
  len('cover.line.thick', '封面', '线型', 'line', 0.4, '下划线粗 0.4 磅', zj(`${P1}：各栏下划线线宽 0.3985（mutool trace）`, 20)),
  // 分类号、单位代码、密级、学号：宋体小四号，左右两栏
  ...look('cover', '封面', 'code', { font: '宋体', latin: TNR, size: '小四', bold: false, align: 'left', say: '分类号、单位代码、密级、学号', src: off('附件 1.1 封面样式上“分类号：”“10335”“密 级：”“学 号：”都是宋体（SimSun）12 磅、不加粗', 4, { docx: '这几栏 12 磅、不加粗，中文字体没设（取主题字体宋体），西文 Times New Roman', note: 'zjuthesis 示例成品也是宋体 12 磅。' }) }),
  len('cover.code.position', '封面', '位置', 'code', 96.37, '第一行的位置同 zjuthesis', zj(`${P1}：“分类号”“单位代码”一行基线 96.37`, 2)),
  len('cover.code.left', '封面', '左边距', 'code', 76.84, '左栏左端同 zjuthesis', zj(`${P1}：“分类号”“密级”左端 76.84`, 2)),
  len('cover.code.pitch', '封面', '行距', 'code', 23.4, '两行相距 23.4 磅', zj(`${P1}：两行基线 96.37、119.77`, 1)),
  len('cover.code-r.left', '封面', '左边距', 'code-r', 407.24, '右栏（单位代码、学号）左端同 zjuthesis', zj(`${P1}：“单位代码”“学”左端 407.24`, 2)),
  ...uline('封面', 'code-a', { x0: 128.03, x1: 320.03, offset: 2.94, thick: 0.48, say: '分类号的下划线', src: zj(`${P1}：分类号的下划线 128.03–320.03，中线 99.312（基线下 2.94），线宽 0.48`, 1) }),
  ...uline('封面', 'code-b', { x0: 128.03, x1: 236.03, offset: 2.94, thick: 0.48, say: '密级的下划线', src: zj(`${P1}：密级的下划线 128.03–236.03，中线 122.665（基线下 2.90），线宽 0.48`, 1, { note: '位置取分类号那条（基线下 2.94）。' }) }),
  ...uline('封面', 'code-r-line', { x0: 470.43, x1: 524.41, offset: 2.94, thick: 0.48, say: '单位代码、学号的下划线', src: zj(`${P1}：学号的下划线左端 470.43，线宽 0.48`, 1, { note: 'zjuthesis 学号的下划线 470.43–518.43（48 磅，8 位数字的学号正好排不下一行），单位代码的只在“10335”底下（477.69–508.17，线宽 0.3985，基线下 2.79），学号的在基线下 1.68。两栏统一取学号那条的左端，右端放到版心右边 524.41（规则附件 1.1 的样式上单位代码的线右端约 530.2），位置取分类号那条的。' }) }),
  // 校名题字（图）
  len('cover.emblem.top', '封面', '上边距', 'emblem', 132.95, '校名题字的上沿位置同 zjuthesis', zj(`${P1}：“浙江大学”校名题字图片上沿 132.95、下沿 214.46、左 148.82、右 446.47（宽 297.65，即半张纸宽）`, 1, { note: '图片要另给（meta.coverEmblem），引擎不带校名题字的图。' })),
  len('cover.emblem.bottom', '封面', '下边距', 'emblem', 214.46, '校名题字的下沿位置同 zjuthesis', zj(`${P1}：图片下沿 214.46`, 1)),
  len('cover.emblem.left', '封面', '左边距', 'emblem', 148.82, '校名题字的左端同 zjuthesis（居中）', zj(`${P1}：图片左端 148.82`, 1)),
  len('cover.emblem.right', '封面', '右边距', 'emblem', 148.81, '校名题字的右端同 zjuthesis（居中）', zj(`${P1}：图片右端 446.47，距纸右边 148.81`, 1)),
  // 校徽（图）
  len('cover.badge.top', '封面', '上边距', 'badge', 260.09, '校徽的上沿位置同 zjuthesis', zj(`${P1}：校徽（矢量图）外框上沿 260.09、下沿 349.38、左 252.99、右 342.28（宽 89.29，即纸宽的 0.15）`, 1, { note: '图片要另给（meta.coverBadge），引擎不带校徽的图。' })),
  len('cover.badge.bottom', '封面', '下边距', 'badge', 349.38, '校徽的下沿位置同 zjuthesis', zj(`${P1}：校徽外框下沿 349.38`, 1)),
  len('cover.badge.left', '封面', '左边距', 'badge', 252.99, '校徽的左端同 zjuthesis（居中）', zj(`${P1}：校徽外框左端 252.99`, 1)),
  len('cover.badge.right', '封面', '右边距', 'badge', 253, '校徽的右端同 zjuthesis（居中）', zj(`${P1}：校徽外框右端 342.28，距纸右边 253.0`, 1)),
  // 硕士学位论文
  ...look('cover', '封面', 'degree', { font: '宋体', size: '小一', bold: false, align: 'center', say: '“硕士学位论文”', src: off('附件 1.1 封面样式上“博士/硕士学位论文”宋体（SimSun）24 磅，左右端 201.12、399.84，大致居中', 1, { docx: '“博士/硕士学位论文”24 磅、不加粗、居中，中文字体没设（取主题字体宋体）', note: '规则没注明字号；zjuthesis 示例成品也是宋体 24 磅、居中。专业学位写“硕士专业学位论文”（附件 1.2）：meta.degreeLevel 给“硕士专业”。' }) }),
  len('cover.degree.position', '封面', '位置', 'degree', 231.75, '“硕士学位论文”的位置同 zjuthesis', zj(`${P1}：“硕士学位论文”基线 231.75`, 1)),
  // 中文题目：栏目名和题目都是小二号仿宋体加黑，题目写在下划线上（居中），下面再空一条线
  ...look('cover', '封面', 'title', { font: '仿宋', size: '小二', bold: true, align: 'left', say: '“中文论文题目：”和中文题目', src: o(spec(R_COVER.clause, R_COVER.quote, 'zjuthesis 栏目名和题目仿宋 18 磅')) }),
  len('cover.title.position', '封面', '位置', 'title', 400.04, '中文题目一栏的位置同 zjuthesis', zj(`${P1}：“中文论文题目：”基线 400.04`, 1)),
  len('cover.title.left', '封面', '左边距', 'title', 126.7, '栏目名左端同 zjuthesis', zj(`${P1}：“中文论文题目：”“英文论文题目：”左端 126.70`, 2)),
  len('cover.title.pitch', '封面', '行距', 'title', 35.1, '题目换行时两行相距 35.1 磅', zj(`${P1}：题目栏的两条下划线相距 35.1（404.123、439.223）`, 1)),
  ...uline('封面', 'title-line', { x0: 251.41, x1: 473.08, offset: 4.08, count: 2, say: '中文题目的下划线', src: zj(`${P1}：中文题目的下划线 251.41–473.08，中线 404.123（基线下 4.08），下面一条空线 439.223；题目在线上居中`, 2) }),
  // 英文题目：栏目名同中文的，题目 16pt Times New Roman Bold
  ...look('cover', '封面', 'title-en', { font: '仿宋', size: '小二', bold: true, align: 'left', say: '“英文论文题目：”', src: zj(`${P1}：“英文论文题目：”仿宋 18 磅`, 1, { note: '规则没注明栏目名的字体字号，同“中文论文题目：”。' }) }),
  len('cover.title-en.position', '封面', '位置', 'title-en', 470.24, '英文题目一栏的位置同 zjuthesis', zj(`${P1}：“英文论文题目：”基线 470.24`, 1)),
  len('cover.title-en.left', '封面', '左边距', 'title-en', 126.7, '栏目名左端同 zjuthesis', zj(`${P1}：“英文论文题目：”左端 126.70`, 1)),
  len('cover.title-en.pitch', '封面', '行距', 'title-en', 35.1, '英文题目换行时两行相距 35.1 磅', zj(`${P1}：英文题目栏的两条下划线 473.892、509.423（相距 35.53）`, 1, { note: '取中文题目栏的 35.1。' })),
  { id: 'cover.title-en-value.latin', part: '封面', prop: '西文字体', slot: 'title-en-value', say: '英文题目用 Times New Roman', value: TNR, unit: '无', source: spec(R_COVER_EN.clause, R_COVER_EN.quote, 'zjuthesis 英文题目 Times New Roman 粗体 16 磅') },
  { id: 'cover.title-en-value.size', part: '封面', prop: '字号', slot: 'title-en-value', say: '英文题目 16 磅', value: 16, unit: '磅', source: spec(R_COVER_EN.clause, R_COVER_EN.quote) },
  { id: 'cover.title-en-value.bold', part: '封面', prop: '加粗', slot: 'title-en-value', say: '英文题目加粗', value: true, unit: '无', source: spec(R_COVER_EN.clause, R_COVER_EN.quote) },
  ...uline('封面', 'title-en-line', { x0: 251.41, x1: 473.08, offset: 3.65, count: 2, say: '英文题目的下划线', src: zj(`${P1}：英文题目的下划线 251.41–473.08，中线 473.892（基线下 3.65），下面一条空线 509.423；题目在线上居中`, 2) }),
  // 申请人姓名等各栏：四号仿宋
  ...look('cover', '封面', 'field', { font: '仿宋', size: '四号', bold: false, align: 'left', say: '申请人姓名、指导教师等各栏', src: o(spec(R_COVER_FIELD.clause, R_COVER_FIELD.quote, 'zjuthesis 各栏仿宋 14 磅')) }),
  len('cover.field.position', '封面', '位置', 'field', 561.07, '“申请人姓名”一栏的位置同 zjuthesis', zj(`${P1}：第一栏基线 561.07`, 1)),
  len('cover.field.pitch', '封面', '行距', 'field', 27.3, '各栏之间相距 27.3 磅', zj(`${P1}：六栏基线 561.07、588.37、615.67、642.97、670.27、697.57`, 6)),
  len('cover.field.left', '封面', '左边距', 'field', 167.55, '各栏左端同 zjuthesis', zj(`${P1}：各栏左端 167.55`, 6, { note: '学校规则附件 1.1 的封面样式上各栏左端 167.04。' })),
  ...uline('封面', 'field-line', { x0: 253.15, x1: 427.73, offset: 3.22, say: '各栏的下划线', src: zj(`${P1}：六栏的下划线 253.15–427.73，中线在基线下 3.22；值在线上居中`, 6) }),
  // 论文提交日期
  ...look('cover', '封面', 'date', { font: '宋体', latin: TNR, size: '小三', bold: true, align: 'left', say: '论文提交日期', src: off('附件 1.1 封面样式上“论文提交日期”是宋体（SimSun）15 磅，从左边起（左端 187.56），后面留空填日期', 1, { docx: '“论文提交日期”15 磅加粗、首行缩进 2397 缇，中文字体没设（取主题字体宋体），西文 Times New Roman', note: '规则没注明字号。zjuthesis 示例成品是仿宋 15 磅加粗，和官方对不上，照官方改成宋体。' }) }),
  len('cover.date.position', '封面', '位置', 'date', 747.34, '论文提交日期的位置同 zjuthesis', zj(`${P1}：日期一栏基线 747.34`, 1)),
  len('cover.date.left', '封面', '左边距', 'date', 190.23, '“论文提交日期”左端同 zjuthesis', zj(`${P1}：“论文递交日期”左端 190.23`, 1)),
  ...uline('封面', 'date-line', { x0: 318.38, x1: 427.73, offset: 3.44, say: '日期的下划线', src: zj(`${P1}：日期的下划线左端 318.38，中线 750.779（基线下 3.44）`, 1, { note: 'zjuthesis 的线只在日期底下（到 378.86，60 磅宽，“2026年5月”这样的日期排不下）；右端取各栏下划线的右端 427.73（规则附件 1.1 的样式上这条线右端约 427.8）。' }) }),
  { id: 'cover.page', part: '封面', prop: '起始规则', say: '封面单独一页，不编页码、没有页眉', value: 'page', unit: '无', ...zj('封面单独一页，没有页眉页码（双面时背面空白）', 1) },
  len('cover.bottom', '封面', '下边距', undefined, 2, '封面下边距 2.0 厘米', o(dflt('zjuthesis 版面设置的下边距 2.0 厘米（geometry vmargin，含页脚）；只用来提醒内容排出了版心。')), '厘米'),
]

// ------------------------------------------------------------ 题名页、英文题名页
// 版式照规则附件 2.1、2.2（栏目名逐字取自附件，英文题名页两处笔误见 titlepage.rows.en 的 note），位置量 zjuthesis 的题名页
// （第 3、5 页）。zjuthesis 英文题名页的栏目名和规则不同（External reviewers、Examining Committee Chairperson……），
// 英文页的评阅人、答辩委员会各栏位置照中文题名页的间距排（基线相距 27.3）。
const P3 = '中文题名页（第 3 页）'
const P5 = '英文题名页（第 5 页）'
const TP = '题名页' as const
const R_TP = ref('2.1.2 题名页', '题名页应包括：学位论文中英文题目，学位论文导师及作者本人签名，学位论文评阅人姓名、职称和单位等信息（隐名评阅除外），学位论文答辩委员会主席及成员姓名、职称和单位，学位论文答辩日期等')
const nums = [1, 2, 3, 4, 5]
const TITLE_ZH = [
  [{ slot: 'zh-title', value: '{title}', line: 'zh-title-line' }],
  { image: 'zh-badge', src: 'coverBadge', name: '校徽' },
  [{ slot: 'zh-sign', text: '论文作者签名:', line: 'zh-sign-line' }],
  [{ slot: 'zh-sign', text: '指导教师签名:', line: 'zh-sign-line' }],
  ...nums.map((n) => [{ slot: 'zh-reviewer', text: n === 1 ? '论文评阅人 1：' : `评阅人 ${n}：`, value: `{reviewers.${n}}`, line: 'zh-reviewer-line' }]),
  [{ slot: 'zh-committee', text: '答辩委员会主席：', value: '{committeeChair}', line: 'zh-committee-line' }],
  ...nums.map((n) => [{ slot: 'zh-committee', text: `委员 ${n}：`, value: `{committee.${n}}`, line: 'zh-committee-line' }]),
  [{ slot: 'zh-date', text: '答辩日期：', value: '{defenseDate}', line: 'zh-date-line' }],
]
const TITLE_EN = [
  [{ slot: 'en-title', value: '{titleEn}', line: 'en-title-line' }],
  { image: 'en-badge', src: 'coverBadge', name: '校徽' },
  [{ slot: 'en-sign', text: 'Author’s signature:', line: 'en-sign-line' }],
  [{ slot: 'en-sign', text: 'Supervisor’s signature:', line: 'en-sign-line' }],
  ...nums.map((n) => [{ slot: 'en-reviewer', text: `Thesis reviewer ${n}：`, value: `{reviewers.${n}}`, line: 'en-reviewer-line' }]),
  [{ slot: 'en-chair', text: 'Chairman：', value: '{committeeChair}', line: 'en-committee-line' }],
  [{ slot: 'en-chair-note', text: '(Committee of oral defence)' }],
  ...nums.map((n) => [{ slot: 'en-member', text: `Committeeman ${n}：`, value: `{committee.${n}}`, line: 'en-committee-line' }]),
  [{ slot: 'en-date', text: 'Date of oral defence：', value: '{defenseDate}', line: 'en-date-line' }],
]
const at = (slot: string, position: number, pitch: number | undefined, x: { left?: number; rightEnd?: number }, src: Origin): FormatItem[] => [
  len(`titlepage.${slot}.position`, TP, '位置', slot, position, `${slot} 第一行的位置同 zjuthesis`, src),
  ...(pitch ? [len(`titlepage.${slot}.pitch`, TP, '行距', slot, pitch, `${slot} 各行相距 ${pitch} 磅`, src)] : []),
  ...(x.left !== undefined ? [len(`titlepage.${slot}.left`, TP, '左边距', slot, x.left, `${slot} 左端同 zjuthesis`, src)] : []),
  ...(x.rightEnd !== undefined ? [len(`titlepage.${slot}.right`, TP, '右边距', slot, Math.round((PAPER_W - x.rightEnd) * 100) / 100, `${slot} 栏目名右端对齐在 ${x.rightEnd}`, src)] : []),
]
const titlePages: FormatItem[] = [
  {
    id: 'titlepage.content', part: TP, prop: '内容', say: '题名页写中英文题目、导师和作者签名、评阅人、答辩委员会、答辩日期',
    value: '中英文题目,作者签名,导师签名,评阅人,答辩委员会主席及委员,答辩日期', unit: '无',
    source: spec('2.1.2 题名页', R_TP.quote),
  },
  {
    id: 'titlepage.en', part: TP, prop: '语言', say: '英文题名页（硕士可省略，博士要有）', value: '中文,英文', unit: '无',
    source: spec('1.1 前置部份', '英文题名页（硕士可省略）'),
    note: '引擎在文档有英文题目（meta.titleEn）时排英文题名页，没有就不排并提醒。',
  },
  {
    id: 'titlepage.rows.zh', part: TP, prop: '内容', slot: 'zh', say: '中文题名页：题目（下面空一条线）、校徽、作者和导师签名、评阅人 1–5、答辩委员会主席和委员 1–5、答辩日期',
    value: JSON.stringify(TITLE_ZH), unit: '无',
    source: spec('附件 2.1 中文题名页', '答辩委员会主席：', '栏目名逐字取自附件 2.1（“论文作者签名:”“指导教师签名:”是半角冒号，照抄）；位置量 zjuthesis'),
    note: '值给引擎读，写法同 cover.rows。栏目值取 Doc.meta：title、reviewers（评阅人，一人一行，{reviewers.1} 是第一行）、committeeChair、committee（委员，一人一行）、defenseDate；校徽 coverBadge。签名栏留空给本人签字。隐名评阅的学位论文评阅人留空（附件 2.1 的说明）。',
  },
  {
    id: 'titlepage.rows.en', part: TP, prop: '内容', slot: 'en', say: '英文题名页：栏目同中文题名页，英文',
    value: JSON.stringify(TITLE_EN), unit: '无',
    source: spec('附件 2.2 英文题名页', '(Committee of oral defence)', '栏目名取自附件 2.2；位置量 zjuthesis'),
    note: '附件 2.2 写作“Supervisor’ signature:”“Chairm：”，是笔误，这里排“Supervisor’s signature:”“Chairman：”。评阅人、委员的值和中文题名页用同样的 meta 键。',
  },
  // 题目：中文小二号仿宋体加黑，英文 16pt Times New Roman Bold（同封面），写在下划线上居中，下面再空一条线
  ...look('titlepage', TP, 'zh-title', { font: '仿宋', size: '小二', bold: true, align: 'center', say: '中文题名页的题目', src: o(spec('附件 2.1 中文题名页', '（小二号仿宋体加黑）', 'zjuthesis 题名页题目仿宋 18 磅')) }),
  ...at('zh-title', 104.56, 35.1, {}, zj(`${P3}：题目基线 104.56，两条下划线相距 35.1（108.641、143.740）`, 1)),
  ...uline(TP, 'zh-title-line', { x0: 121.96, x1: 473.08, offset: 4.08, count: 2, say: '中文题名页题目的下划线', src: zj(`${P3}：题目的下划线 121.96–473.08，中线在基线下 4.08，下面一条空线`, 2) }),
  len('titlepage.zh-badge.top', TP, '上边距', 'zh-badge', 177.59, '校徽上沿同 zjuthesis', zj(`${P3}：校徽外框上沿约 177.59、下沿约 266.88（栅格化后量，±0.25），左右同封面的校徽`, 1, { note: '图片要另给（meta.coverBadge）。' })),
  len('titlepage.zh-badge.bottom', TP, '下边距', 'zh-badge', 266.88, '校徽下沿同 zjuthesis', zj(`${P3}：校徽外框下沿约 266.88`, 1)),
  len('titlepage.zh-badge.left', TP, '左边距', 'zh-badge', 252.99, '校徽左端同封面', zj(`${P3}：校徽左端约 253`, 1)),
  len('titlepage.zh-badge.right', TP, '右边距', 'zh-badge', 253, '校徽右端同封面', zj(`${P3}：校徽右端约 342`, 1)),
  ...look('titlepage', TP, 'zh-sign', { font: '仿宋', size: '小三', bold: true, align: 'left', say: '作者、导师签名栏', src: zj(`${P3}：“论文作者签名：”“指导教师签名：”仿宋 15 磅`, 2, { note: '附件 2.1 上这两栏是粗体。' }) }),
  ...at('zh-sign', 314.83, 29.25, { left: 167.55 }, zj(`${P3}：签名栏基线 314.83、344.08，左端 167.55`, 2)),
  ...uline(TP, 'zh-sign-line', { x0: 273.43, x1: 427.73, offset: 3.44, align: 'left', say: '签名栏的下划线', src: zj(`${P3}：签名栏的下划线 273.43–427.73，中线在基线下 3.44`, 2) }),
  ...look('titlepage', TP, 'zh-reviewer', { font: '仿宋', latin: TNR, size: '四号', bold: false, align: 'right', say: '评阅人各栏', src: zj(`${P3}：评阅人各栏仿宋 14 磅，栏目名右端对齐在 262.05`, 5) }),
  ...at('zh-reviewer', 399.41, 27.3, { rightEnd: 262.05 }, zj(`${P3}：评阅人五栏基线 399.41 起，相距 27.3`, 5)),
  ...uline(TP, 'zh-reviewer-line', { x0: 263.65, x1: 427.73, offset: 3.22, say: '评阅人各栏的下划线', src: zj(`${P3}：评阅人各栏的下划线 263.65–427.73，中线在基线下 3.22；值在线上居中`, 5) }),
  ...look('titlepage', TP, 'zh-committee', { font: '仿宋', latin: TNR, size: '四号', bold: false, align: 'right', say: '答辩委员会各栏', src: zj(`${P3}：答辩委员会各栏仿宋 14 磅，栏目名右端对齐在 256.88`, 6) }),
  ...at('zh-committee', 558.37, 27.3, { rightEnd: 256.88 }, zj(`${P3}：答辩委员会主席基线 558.37，委员 1–5 依次相距 27.3`, 6)),
  ...uline(TP, 'zh-committee-line', { x0: 258.47, x1: 450.4, offset: 3.22, say: '答辩委员会各栏的下划线', src: zj(`${P3}：答辩委员会各栏的下划线 258.47–450.40，中线在基线下 3.22`, 6) }),
  ...look('titlepage', TP, 'zh-date', { font: '仿宋', latin: TNR, size: '小三', bold: false, align: 'right', say: '答辩日期', src: zj(`${P3}：“答辩日期”仿宋 15 磅`, 1) }),
  ...at('zh-date', 745.99, undefined, { rightEnd: 272.4 }, zj(`${P3}：“答辩日期”基线 745.99，左端 201.57`, 1, { note: 'zjuthesis 写“答辩日期”没有冒号（右端 261.57）；照附件 2.1 加了“：”，栏目名改成右端对齐在下划线左端前 0.9 磅（272.4），同签名栏。' })),
  ...uline(TP, 'zh-date-line', { x0: 273.28, x1: 393.71, offset: 3.44, say: '答辩日期的下划线', src: zj(`${P3}：答辩日期的下划线 273.28–393.71，中线在基线下 3.44`, 1) }),
  // 英文题名页
  ...look('titlepage', TP, 'en-title', { font: '仿宋', latin: TNR, size: 16, bold: true, align: 'center', say: '英文题名页的题目', src: o(spec('附件 2.2 英文题名页', '（16pt Time New Roman，Bold）', 'zjuthesis 英文题名页题目 Times New Roman 粗体 16 磅')) }),
  ...at('en-title', 101.83, 31.2, {}, zj(`${P5}：题目基线 101.83，两条下划线相距 31.2（105.479、136.679）`, 1)),
  ...uline(TP, 'en-title-line', { x0: 121.96, x1: 473.08, offset: 3.65, count: 2, say: '英文题名页题目的下划线', src: zj(`${P5}：题目的下划线 121.96–473.08，中线在基线下 3.65，下面一条空线`, 2) }),
  len('titlepage.en-badge.top', TP, '上边距', 'en-badge', 153.34, '校徽上沿同 zjuthesis', zj(`${P5}：校徽外框上沿约 153.34、下沿约 242.63（栅格化后量，±0.25）`, 1)),
  len('titlepage.en-badge.bottom', TP, '下边距', 'en-badge', 242.63, '校徽下沿同 zjuthesis', zj(`${P5}：校徽外框下沿约 242.63`, 1)),
  len('titlepage.en-badge.left', TP, '左边距', 'en-badge', 252.99, '校徽左端同封面', zj(`${P5}：校徽左端约 253`, 1)),
  len('titlepage.en-badge.right', TP, '右边距', 'en-badge', 253, '校徽右端同封面', zj(`${P5}：校徽右端约 342`, 1)),
  ...look('titlepage', TP, 'en-sign', { font: TNR, size: '小三', bold: true, align: 'right', say: '英文签名栏', src: zj(`${P5}：“Author’s signature：”“Supervisor’s signature：”Times New Roman 粗体 15 磅，右端对齐在 326.58`, 2, { note: '中文字体也写 Times New Roman：撇号“’”要用西文字体排（中文字体里它是全角的）。' }) }),
  ...at('en-sign', 283.14, 29.25, { rightEnd: 326.58 }, zj(`${P5}：签名栏基线 283.14、312.39`, 2)),
  ...uline(TP, 'en-sign-line', { x0: 327.46, x1: 427.73, offset: 3.44, align: 'left', say: '英文签名栏的下划线', src: zj(`${P5}：签名栏的下划线 327.46–427.73，中线在基线下 3.44`, 2) }),
  ...look('titlepage', TP, 'en-reviewer', { font: '仿宋', latin: TNR, size: '四号', bold: false, align: 'right', say: '英文评阅人各栏', src: zj(`${P5}：评阅人各栏 Times New Roman 14 磅`, 5) }),
  ...at('en-reviewer', 351.31, 27.3, { rightEnd: 252.88 }, zj(`${P5}：评阅人五行基线 351.31 起，相距 27.3`, 5, { note: '栏目名右端对齐在下划线左端前 1.6 磅（同中文题名页）。' })),
  ...uline(TP, 'en-reviewer-line', { x0: 254.48, x1: 461.74, offset: 3.22, say: '英文评阅人各栏的下划线', src: zj(`${P5}：评阅人各行的下划线 254.48–461.74，中线在基线下 3.22`, 5) }),
  ...look('titlepage', TP, 'en-chair', { font: '仿宋', latin: TNR, size: '四号', bold: false, align: 'right', say: '答辩委员会主席', src: zj(`${P5}：答辩委员会各栏 Times New Roman 14 磅`, 6) }),
  ...at('en-chair', 535.07, undefined, { rightEnd: 252.88 }, zj(`${P5}：答辩委员会主席一栏的下划线中线 538.289（基线 535.07）`, 1)),
  ...look('titlepage', TP, 'en-chair-note', { font: '仿宋', latin: TNR, size: '小五', bold: false, align: 'right', say: '“(Committee of oral defence)”', src: o(dflt('附件 2.2 上“(Committee of oral defence)”是小字，排在“Chairm：”下面；字号、位置规则没写，取小五号，右端同栏目名，基线在主席一栏下 14 磅。')) }),
  before('titlepage.en-chair-note.before', TP, 'en-chair-note', 14, '“(Committee of oral defence)”在主席一栏下面', o(dflt('规则没写；基线在主席一栏下 14 磅（一个四号字高）。'))),
  len('titlepage.en-chair-note.right', TP, '右边距', 'en-chair-note', Math.round((PAPER_W - 252.88) * 100) / 100, '右端同栏目名', o(dflt('规则没写；右端同“Chairman：”。'))),
  ...look('titlepage', TP, 'en-member', { font: '仿宋', latin: TNR, size: '四号', bold: false, align: 'right', say: '答辩委员会委员', src: zj(`${P5}：委员各行 Times New Roman 14 磅`, 5) }),
  ...at('en-member', 589.67, 27.3, { rightEnd: 252.88 }, zj(`${P5}：委员各行的下划线中线 592.889 起（基线 589.67），相距 27.3`, 5)),
  ...uline(TP, 'en-committee-line', { x0: 254.48, x1: 461.74, offset: 3.22, say: '答辩委员会各栏的下划线', src: zj(`${P5}：答辩委员会各栏的下划线 254.48–461.74，中线在基线下 3.22`, 6) }),
  ...look('titlepage', TP, 'en-date', { font: '仿宋', latin: TNR, size: '小三', bold: false, align: 'left', say: '英文答辩日期', src: zj(`${P5}：“Date of oral defence:”Times New Roman 15 磅，左端 167.55`, 1) }),
  ...at('en-date', 747.49, undefined, { left: 167.55 }, zj(`${P5}：答辩日期基线 747.49`, 1)),
  ...uline(TP, 'en-date-line', { x0: 305.44, x1: 427.73, offset: 3.44, say: '英文答辩日期的下划线', src: zj(`${P5}：答辩日期的下划线 305.44–427.73，中线在基线下 3.44`, 1) }),
  len('titlepage.line.thick', TP, '线型', 'line', 0.4, '下划线粗 0.4 磅', zj('题名页各栏下划线线宽 0.3985（mutool trace）', 30)),
  { id: 'titlepage.start', part: TP, prop: '起始规则', say: '题名页各单独一页，不编页码、没有页眉', value: 'page', unit: '无', ...zj('题名页、英文题名页各一页，没有页眉页码', 2) },
]

// ------------------------------------------------------------ 独创性声明、版权使用授权书
const DECL = '声明页' as const
const P7 = '声明页（第 7 页）'
const R_DECL = ref('附件 3 独创性声明与版权使用授权书', '附件 3：独创性声明与版权使用授权书')
const declarations: FormatItem[] = [
  {
    id: 'decl.order', part: DECL, prop: '顺序', say: '封面、题名页之后是独创性声明和版权使用授权书', value: '独创性声明（原创性声明）,版权使用授权书（著作权使用声明）', unit: '无',
    source: spec('2.1.4 独创性声明', '独创性声明：（见附件 3 浙江大学研究生学位论文独创性声明）'),
    note: '值给引擎读：引擎按“原创性”“独创性”“著作权”“版权使用”认声明的种类，原稿里的这两份声明照这个顺序排。',
  },
  {
    id: 'decl.start', part: DECL, prop: '起始规则', say: '声明页另起一页', value: 'page', unit: '无',
    source: spec(R_DECL.clause, R_DECL.quote),
    note: '值给引擎读：声明页另起一页（单面印刷，不必从奇数页起）。两份同在一页见 decl.count。',
  },
  {
    id: 'decl.count', part: DECL, prop: '数量', say: '独创性声明和版权使用授权书同在一页', value: 2, unit: '个',
    source: spec(R_DECL.clause, R_DECL.quote, '附件 3 上两份同在一页；zjuthesis 两份同在第 7 页'),
    note: '值给引擎读：每页排几份声明。同一页上的第二份接在第一份后面，距离见 decl.copyright-title.before。',
  },
  { id: 'decl.font', part: DECL, prop: '字体', say: '正文宋体', value: '宋体', unit: '无', ...zj(`${P7}：正文宋体 12 磅`, 10, { note: '学校规则附件 3 的样式上也是宋体 12 磅（“浙江大学”是楷体）。' }) },
  { id: 'decl.size', part: DECL, prop: '字号', say: '正文小四号', value: '小四', unit: '字号名', ...zj(`${P7}：正文 12 磅`, 10) },
  len('decl.pitch', DECL, '行距', undefined, 23.4, '行距同正文（1.5 倍）', zj(`${P7}：正文相邻两行基线相距 23.4`, 7)),
  len('decl.indent', DECL, '首行缩进', undefined, 2, '段首空 2 个字', zj(`${P7}：段首左端 94.87，续行 70.87`, 2), '字符'),
  { id: 'decl.align', part: DECL, prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', ...zj(`${P7}：整行右端在 524.4 左右`, 5) },
  len('decl.left', DECL, '左边距', undefined, 2.5, '左边距 2.5 厘米（同正文）', zj(`${P7}：正文左端 70.87`, 5), '厘米'),
  len('decl.right', DECL, '右边距', undefined, 2.5, '右边距 2.5 厘米（同正文）', zj(`${P7}：整行右端 524.41`, 5), '厘米'),
  // 标题：宋体小二号，居中
  ...look('decl', DECL, 'title', { font: '宋体', size: '小二', bold: false, align: 'center', say: '声明的标题', src: zj(`${P7}：两份声明的标题宋体 18 磅、不加粗、居中`, 2, { note: '学校规则附件 3 的样式上也是宋体 18 磅。' }) }),
  len('decl.title.position', DECL, '位置', 'title', 94.75, '标题在页面上的位置同 zjuthesis', zj(`${P7}：独创性声明标题基线 94.75`, 1)),
  before('decl.copyright-title.before', DECL, 'copyright-title', 107.99, '版权使用授权书的标题接在独创性声明后面，距离同 zjuthesis', zj(`${P7}：独创性声明签名栏基线 319.52，版权使用授权书标题基线 427.51`, 1)),
  before('decl.body.before', DECL, 'body', 56.28, '标题和正文之间的距离同 zjuthesis', zj(`${P7}：标题基线 94.75，正文首行基线 151.03（版权使用授权书 427.51 到 483.79，也是 56.28）`, 2)),
  before('decl.sign.before', DECL, 'sign', 74.89, '正文和签名栏之间的距离同 zjuthesis', zj(`${P7}：独创性声明正文末行基线 244.63，签名栏基线 319.52`, 1)),
  len('decl.sign.indent', DECL, '首行缩进', 'sign', 5.97, '签名栏左端同 zjuthesis', zj(`${P7}：签名栏左端 76.84，比版心左边靠右 5.97`, 2)),
  before('decl.copyright-sign.before', DECL, 'copyright-sign', 68.46, '版权使用授权书正文和签名栏之间的距离同 zjuthesis', zj(`${P7}：“（保密的学位论文在解密后适用本授权书）”基线 577.39，签名栏基线 645.85`, 1)),
  before('decl.date.before', DECL, 'date', 46.8, '签名栏和下一行日期之间的距离同 zjuthesis', zj(`${P7}：版权使用授权书签名栏基线 645.85，日期栏基线 692.65`, 1)),
  len('decl.date.indent', DECL, '首行缩进', 'date', 5.97, '日期栏左端同签名栏', zj(`${P7}：日期栏左端 76.84`, 1)),
  // 两份声明的标准文字（原稿里没有时用），逐字取自规则附件 3
  {
    id: 'decl.text.original', part: DECL, prop: '内容', slot: 'original', say: '原稿没有独创性声明时，用规则附件 3 的文字', unit: '无',
    value: [
      'T|浙江大学研究生学位论文独创性声明',
      'P|本人声明所呈交的学位论文是本人在导师指导下进行的研究工作及取得的研究成果。除了文中特别加以标注和致谢的地方外，论文中不包含其他人已经发表或撰写过的研究成果，也不包含为获得**浙江大学**或其他教育机构的学位或证书而使用过的材料。与我一同工作的同志对本研究所做的任何贡献均已在论文中作了明确的说明并表示谢意。',
      'S|学位论文作者签名：　　　　　　　　签字日期：　　　　年　　月　　日',
    ].join('\n'),
    source: spec(R_DECL.clause, '本人声明所呈交的学位论文是本人在导师指导下进行的研究工作及取得的研究成果。除了文中特别加以标注和致谢的地方外，论文中不包含其他人已经发表或撰写过的研究成果，也不包含为获得'),
    note: '值给引擎读：每行一段，T 标题、P 正文、S 签名栏、D 日期栏；**…**加粗。文字逐字取自附件 3（测试逐字核对），附件里“浙江大学”是楷体加下划线，这里只加粗；签名栏里的空白是排版用的全角空格。',
  },
  {
    id: 'decl.text.copyright', part: DECL, prop: '内容', slot: 'copyright', say: '原稿没有版权使用授权书时，用规则附件 3 的文字', unit: '无',
    value: [
      'T|学位论文版权使用授权书',
      'P|本学位论文作者完全了解**浙江大学**有权保留并向国家有关部门或机构送交本论文的复印件和磁盘，允许论文被查阅和借阅。本人授权**浙江大学**可以将学位论文的全部或部分内容编入有关数据库进行检索和传播，可以采用影印、缩印或扫描等复制手段保存、汇编学位论文。',
      'P|（保密的学位论文在解密后适用本授权书）',
      'S|学位论文作者签名：　　　　　　　　　　　导师签名：',
      'D|签字日期：　　　年　　月　　日　　　　签字日期：　　　年　　月　　日',
    ].join('\n'),
    source: spec(R_DECL.clause, '（保密的学位论文在解密后适用本授权书）'),
    note: '写法同 decl.text.original。',
  },
]

// ------------------------------------------------------------ 摘要、关键词
const ABS_DEFAULT = '规则没写摘要正文的字体字号行距；zjuthesis 的摘要按正文排（示例成品的摘要页是空的，量不到），取正文的设置。'
const abstracts: FormatItem[] = [
  {
    id: 'abs.langs', part: '中文摘要', prop: '语言', say: '中文摘要和英文摘要两部分，英文摘要与中文摘要内容相对应', value: '中文,英文', unit: '无',
    source: spec('2.1.7 摘要', '包括中文摘要和英文摘要两部份'),
  },
  {
    id: 'abs.words', part: '中文摘要', prop: '字数', say: '硕士论文摘要 300—500 字左右', value: '300-500', unit: '字',
    source: spec('2.1.7 摘要', '硕士论文摘要的字数一般为300--500个左右，博士论文摘要的字数为500-1000个'),
    note: '博士论文摘要 500—1000 字。',
  },
  {
    id: 'abs.content', part: '中文摘要', prop: '其他', say: '摘要不宜用公式、图表，不标注引用文献', value: '不用公式图表，不标引用', unit: '无',
    source: spec('2.1.7 摘要', '不宜使用公式、图表，不标注引用文献'),
  },
  len('abs.title.position', '中文摘要', '位置', 'title', 133.15, '标题“摘要”在页面上的位置同章标题', zj('摘要页（第 15 页）：标题基线 133.15，顶格', 1)),
  { id: 'abs.font', part: '中文摘要', prop: '字体', say: '仿宋（同正文）', value: '仿宋', unit: '无', source: dflt(ABS_DEFAULT), check: { metric: 'font', of: '中文摘要', script: 'cjk', target: '仿宋' } },
  { id: 'abs.latin', part: '中文摘要', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无', source: dflt(ABS_DEFAULT) },
  { id: 'abs.size', part: '中文摘要', prop: '字号', say: '小四号（同正文）', value: '小四', unit: '字号名', source: dflt(ABS_DEFAULT), check: { metric: 'font-size', of: '中文摘要', target: 12, tol: T } },
  len('abs.pitch', '中文摘要', '行距', undefined, 23.4, '1.5 倍行距（同正文）', o(dflt(ABS_DEFAULT))),
  len('abs.indent', '中文摘要', '首行缩进', undefined, 2, '段首空 2 个字', o(dflt(ABS_DEFAULT)), '字符'),
  { id: 'abs.align', part: '中文摘要', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', source: dflt(ABS_DEFAULT) },
  {
    id: 'gap.h1-abs', part: '中文摘要', prop: '段前', pair: { from: '一级标题', to: '中文摘要' }, say: '标题到正文第一行的距离同章标题到正文', value: 29.53, unit: '磅',
    source: dflt('zjuthesis 示例的摘要是空的，量不到；取章标题到正文的实测值 29.53。'),
    check: { metric: 'gap', from: '一级标题', to: '中文摘要', target: 29.53, tol: T },
  },
  {
    id: 'gap.abs-abs', part: '中文摘要', prop: '段前', pair: { from: '中文摘要', to: '中文摘要' }, say: '段与段之间不空行', value: 23.4, unit: '磅',
    source: dflt(ABS_DEFAULT),
  },
  {
    id: 'gap.abs-kw', part: '关键词', prop: '段前', pair: { from: '中文摘要', to: '关键词' }, say: '摘要最后另起一行列出关键词', value: 23.4, unit: '磅',
    source: spec('2.1.7 摘要', '摘要最后另起一行,列出4—8个关键词'),
    note: '换算：另起一行即紧接在摘要末行的下一行，基线距离等于摘要的行距 23.4。',
  },
  len('abs-en.title.position', '英文摘要', '位置', 'title', 133.15, '标题“Abstract”在页面上的位置同章标题', zj('Abstract 页（第 17 页）：标题基线 133.15，顶格', 1)),
  {
    id: 'abs-en.title-font', part: '英文摘要', prop: '西文字体', slot: 'title', say: '标题“Abstract”用 Times New Roman 粗体', value: TNR, unit: '无',
    ...zj('Abstract 页（第 17 页）：标题 Times New Roman 粗体 15 磅', 1),
  },
  { id: 'abs-en.content', part: '英文摘要', prop: '内容', say: '英文摘要与中文摘要内容相对应', value: '与中文摘要对应', unit: '无', source: spec('2.1.7 摘要', '英文摘要应与中文摘要内容相对应') },
  { id: 'abs-en.font', part: '英文摘要', prop: '字体', say: '仿宋（西文用 Times New Roman）', value: '仿宋', unit: '无', source: dflt(ABS_DEFAULT) },
  { id: 'abs-en.latin', part: '英文摘要', prop: '西文字体', say: '西文用 Times New Roman', value: TNR, unit: '无', source: dflt(ABS_DEFAULT) },
  { id: 'abs-en.size', part: '英文摘要', prop: '字号', say: '小四号（同正文）', value: '小四', unit: '字号名', source: dflt(ABS_DEFAULT), check: { metric: 'font-size', of: '英文摘要', target: 12, tol: T } },
  len('abs-en.pitch', '英文摘要', '行距', undefined, 23.4, '1.5 倍行距（同正文）', o(dflt(ABS_DEFAULT))),
  len('abs-en.indent', '英文摘要', '首行缩进', undefined, 2, '段首空 2 个字', o(dflt(ABS_DEFAULT)), '字符'),
  { id: 'abs-en.align', part: '英文摘要', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', source: dflt(ABS_DEFAULT) },
  {
    id: 'gap.h1-absen', part: '英文摘要', prop: '段前', pair: { from: '一级标题', to: '英文摘要' }, say: '标题到正文第一行的距离同章标题到正文', value: 29.53, unit: '磅',
    source: dflt('zjuthesis 示例的英文摘要是空的，量不到；取章标题到正文的实测值 29.53。'),
    check: { metric: 'gap', from: '一级标题', to: '英文摘要', target: 29.53, tol: T },
  },
  {
    id: 'gap.absen-absen', part: '英文摘要', prop: '段前', pair: { from: '英文摘要', to: '英文摘要' }, say: '段与段之间不空行', value: 23.4, unit: '磅',
    source: dflt(ABS_DEFAULT),
  },
  {
    id: 'gap.absen-kw', part: '关键词', prop: '段前', pair: { from: '英文摘要', to: '关键词' }, say: '摘要最后另起一行列出关键词', value: 23.4, unit: '磅',
    source: spec('2.1.7 摘要', '摘要最后另起一行,列出4—8个关键词'),
    note: '换算同 gap.abs-kw。',
  },
  { id: 'kw.count', part: '关键词', prop: '数量', say: '4—8 个', value: '4-8', unit: '个', source: spec('2.1.7 摘要', '摘要最后另起一行,列出4—8个关键词') },
  {
    id: 'kw.words', part: '关键词', prop: '其他', say: '关键词尽量用《汉语主题词表》或专业主题词表的规范词', value: '规范词', unit: '无',
    source: spec('2.1.7 摘要', '并应尽量采用《汉语主题词表》或各专业主题词表提供的规范词'),
  },
  { id: 'kw.font', part: '关键词', prop: '字体', say: '仿宋（同摘要）', value: '仿宋', unit: '无', source: dflt('规则没写关键词的字体字号；取摘要的设置。') },
  { id: 'kw.latin', part: '关键词', prop: '西文字体', say: '西文用 Times New Roman', value: TNR, unit: '无', source: dflt('规则没写；取摘要的设置。') },
  { id: 'kw.size', part: '关键词', prop: '字号', say: '小四号（同摘要）', value: '小四', unit: '字号名', source: dflt('规则没写关键词的字体字号；取摘要的设置。') },
  len('kw.pitch', '关键词', '行距', undefined, 23.4, '关键词换行时行距同摘要', o(dflt('规则没写；取摘要的行距。'))),
  len('kw.indent', '关键词', '首行缩进', undefined, 2, '段首空 2 个字', o(dflt('规则没写；同摘要正文的段首缩进。')), '字符'),
  { id: 'kw.align', part: '关键词', prop: '对齐', say: '左对齐', value: 'left', unit: '无', source: dflt('规则没写；取通用档案 generic-cn 的值（关键词左对齐）。') },
  { id: 'kw.sep', part: '关键词', prop: '分隔符', say: '关键词之间用分号隔开', value: '；', unit: '无', source: dflt('规则没写；取通用档案 generic-cn 的值（关键词之间用分号）。') },
]

export const zjuGraduateFront: FormatItem[] = [...cover, ...titlePages, ...declarations, ...abstracts]
