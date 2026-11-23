// 内置档案：浙江大学本科生毕业论文（设计）。
//
// 依据和出处（四种，按这个顺序取）：
//   - spec：《浙江大学本科生毕业论文（设计）编写规则》（本科生院；PDF 2018-01-16 生成，艺术与考古学院 2024-06-12、建筑工程学院、
//     光华法学院都挂的这一份，三份逐字相同，只差一个“一”字），以及官方参考格式（Word 模板）上写明格式的括注，
//     如“（章的标题----三号仿宋加黑）”。两样的文字都在 reference/zju-undergraduate-spec.txt，quote 都能在里面逐字找到（空白不计）；
//     clause 以“参考格式”开头的引的是模板上的括注。
//   - sample：规则和括注都没写、官方参考格式（Word 模板，艺术与考古学院 2024-06-12 挂出）的样式设置里有的，原样取
//     （只解包读 XML：styles.xml、document.xml、页眉页脚；没有在 Word 里打开过）。
//   - default（换算）：引擎要的是基线距离，模板只给 Word 的设置，按下面的规律换算，写明怎么算的。
//   - default（通用）：都没有的，取通用档案 generic-cn 的值。
// 学院自己的要求（光华法学院法学专业的字数和封面颜色、艺术与考古学院的日期填写要求和授权委托书等）不写进这份档案。
//
// 换算（模板的文档网格每行 15.6 磅，段落对齐网格）：
//   (1) 单倍行距的一行占网格的整数格：五号、小四占 1 格（15.6），四号、小三、三号占 2 格（31.2）；规则说“章的标题占 2 行”，正对得上。
//   (2) 倍数行距 = 倍数 × 15.6（小四、四号 1.5 倍都是 23.4），字放不下时再加格。
//   (3) 字在行里上下居中：基线距行顶 = (行高 − 字号)/2 + 0.8667 × 字号（小四 1.5 倍一行是 16.1）。
//   (4) 段前段后照设置加（0.5 行 = 7.8 磅），另起页的页首也加。
//   (5) 页眉页脚不对齐网格：页眉基线在页眉距下 9.58 磅，页眉线上沿在页眉基线下 3.46 磅；页码基线在页脚距之上 13.74 磅（页脚是页码一段加一个空段）。
//       页眉连线条到 73.34 磅，超过上边距 72 磅，Word 把正文往下推，版心从 73.34 起。
//   这几条规律取自开发时量过的另一份 Word 范文的 PDF（同样的网格；宋体和仿宋的字体度量相同）：小四 1.5 倍 23.4、五号单倍 15.6、
//   首行基线、页眉页码的位置都在那份范文上量过；(1) 里“四号以上占 2 格”和 (5) 的“往下推”是按 Word 的排法推的，没有量过。
//   本机没有 Word，换算出来的数都没有在 Word 里验证，估计误差在 1 磅以内；封面有浮动的图，误差可能有几磅。
//   2026-11-17 用材料学院 2025 年模板的 PDF（WPS 排的，见 shared.ts 的 mat）核对过样式和参考格式相同的部位：页眉基线、页眉线、
//   满页首行、封面的“涉密论文”一行和各栏之间的距离、下划线、承诺书的行距改成了量出的值（出处写“量自材料学院 2025 年模板的 PDF”）；
//   WPS 上页眉线的下沿在 72.9 左右（上面 (5) 推的是 73.34），由它推出的章标题、摘要标题等的位置没有改（那几处两份模板的样式不同，量不了）。
//
// 规则里写了、引擎现在排不出来的（不编号的标题居中、单面打印页后面的空白页、
// 第二部分开题材料等），格式项照规则写，note 里写明引擎现在排成什么样。

import type { FormatItem, Profile } from '../profile.ts'
import { calc, dflt, gen, mat, ref, spec, T, TNR, tpl } from './zju-undergraduate.shared.ts'

// 常用的规则原句
const R_TPL_H1 = ref('参考格式（正文第 1 章）', '绪论（章的标题----三号仿宋加黑）')
const R_TPL_H2 = ref('参考格式（正文第 1 章）', '(节的标题----小三号仿宋加黑)')
const R_TPL_H3 = ref('参考格式（正文第 1 章）', '1.1.1 （节的标题----四号仿宋加黑）')
const R_TPL_BODY = ref('参考格式（正文第 1 章）', '(小四号或12磅仿宋，1.5倍行距)')
const R_LEFT = ref('2.3.2.1 章节标号', '章、节编号全部顶格排，按序分层，层次以少为宜，编号与标题之间空 1 个字的间隙')
const R_NUM = ref('2.3.2.1 章节标号', '数字后面不加点号，如“1”，“1.1”，“1.1.1”等')
const R_HEADER = ref('2.3.2.3 页码、页眉编写规则', '页眉、页脚文字均采用小五号宋体，左侧页眉为“浙江大学本科生毕业论文（设计）”，右侧为论文（设计）题目；页眉下横线为单横线')
const R_PAGENUM = ref('2.3.2.3 页码、页眉编写规则', '页码排在页脚居中位置')
const R_MARGIN = ref('2.3.2.4 版面', '每一面的上方和左侧分别留25mm以上间隙，下方和右侧留20mm以上间隙')
const R_FIGNUM = ref('2.3.2.2 图、表等标号', '论文中的图、表、附注、公式、算式等，一律用阿拉伯数字分章依序连续编码')
const R_CAP = ref('2.3.2.2 图、表等标号', '图、表标题均采用五号宋体加粗')
const R_TABLE = ref('2.3.2.2 图、表等标号', '表格中文字采用 5 号宋体，行距为单倍行间距')
const R_AFTER = ref('2.3.2.2 图、表等标号', '图、表与下文空一行')
const R_REF = ref('2.4.1 参考文献', '参考文献表应置于正文后，用5号宋体，行间距为单倍行距，并另起页')
const R_DUPLEX = ref('1 本科生毕业论文（设计）工作文档', '应单面打印，其它部分内容应双面打印；主体部分各章之间应分页')

const items: FormatItem[] = [
  // ------------------------------------------------------------ 纸张、版心
  {
    id: 'page.paper', part: '纸张', prop: '纸张大小', say: 'A4 纸', value: 'A4', unit: '无',
    ...tpl('页面 11906 × 16838 缇（210 × 297 毫米）'),
    check: { metric: 'paper', target: { width: 595.276, height: 841.89 }, tol: 0.1 },
  },
  {
    id: 'page.duplex', part: '全文', prop: '单双面', say: '封面、承诺书、致谢、摘要单面打印，其余双面打印；各章之间分页', value: '双面', unit: '无',
    source: spec(R_DUPLEX.clause, R_DUPLEX.quote),
    note: '规则：封面、题名页、承诺书、致谢、摘要、任务书、考核表等单面打印，其它双面。值给引擎读：引擎一份 PDF 只能整本单面或双面，取双面（主体部分）；单面的那几页打印时另选单面。页码居中，单双面一样。单面打印的几部分各有一条“单面”的格式项（cover.single、abs.single、abs-en.single 等），只给人看，引擎不按它插背面的空白页。',
  },
  {
    id: 'page.margin-left', part: '页边距', prop: '左边距', say: '左边距 3.17 厘米（规则：25 毫米以上）', value: 90, unit: '磅',
    ...tpl('正文各节左右页边距 1800 缇（90 磅，3.17 厘米）；封面后的承诺书、致谢、摘要、目录几节是 1797 缇（89.85 磅）', { agrees: R_MARGIN, note: '规则只给下限（上、左 25 毫米以上，下、右 20 毫米以上），模板的设置满足。正文一节是 1800 缇（材料学院两份模板也是 1800），1797 缇只在前置部分各节；引擎前置部分和正文用同一个版心，按 90 排。' }),
    check: { metric: 'margin-left', of: '正文', target: 90, tol: T },
  },
  {
    id: 'page.margin-right', part: '页边距', prop: '右边距', say: '右边距 3.17 厘米（规则：20 毫米以上）', value: 90, unit: '磅',
    ...tpl('正文各节左右页边距 1800 缇（90 磅）；承诺书、致谢、摘要、目录几节是 1797 缇（89.85 磅）', { agrees: R_MARGIN, note: '引擎前置部分和正文用同一个版心，前置部分按 90 排，比模板宽 0.15 磅（承诺书按 decl.left、decl.right 排 89.85）。' }),
    check: { metric: 'margin-right', of: '正文', target: 90, tol: T },
  },
  {
    id: 'page.margin-top', part: '页边距', prop: '其他', say: '上下页边距 2.54 厘米（规则：上 25 毫米、下 20 毫米以上）', value: '上 2.54 厘米，下 2.54 厘米', unit: '无',
    ...tpl('上下页边距 1440 缇（72 磅，2.54 厘米）', { agrees: R_MARGIN, note: '引擎用的是首末行基线的位置（page.top、page.bottom），这一项只记模板的设置。' }),
  },
  { id: 'page.header-distance', part: '页边距', prop: '页眉距', say: '页眉距边界 2.1 厘米', value: 2.1, unit: '厘米', ...tpl('正文各节页眉距 1191 缇（2.1 厘米）；封面一节 1134 缇（2.0 厘米）') },
  { id: 'page.footer-distance', part: '页边距', prop: '页脚距', say: '页脚距边界 1.2 厘米', value: 1.2, unit: '厘米', ...tpl('页脚距 680 缇（1.2 厘米）') },
  {
    id: 'page.top', part: '页边距', prop: '上边距', say: '上边距 2.54 厘米（每页第一行的位置）', value: 88.97, unit: '磅',
    ...mat('满页正文首行基线 88.97（第 14、15、16、31 页）', '值是满页正文首行基线距纸张上沿。原来按开头 (5) 推的是 89.44（版心从 73.34 起）；WPS 上页眉线的下沿在 72.92，版心从那里起。'),
    check: { metric: 'position', of: '正文', target: 88.97, tol: T },
  },
  {
    id: 'page.bottom', part: '页边距', prop: '下边距', say: '下边距 2.54 厘米（每页最后一行的位置）', value: 744.17, unit: '磅',
    ...calc('版心下沿 769.89（纸高 841.89 减下边距 72），放得下 29 行 23.4 磅：首行 88.97（page.top，量自材料学院 2025 年模板的 PDF）加 28 个行距，744.17。', '满页末行在材料学院的 PDF 上没量到。'),
    check: { metric: 'last-baseline', of: '正文', target: 744.17, tol: T },
  },
  {
    id: 'body.lines', part: '正文', prop: '数量', say: '每页 29 行', value: 29, unit: '行',
    ...calc('版心高 696.55 磅，每行 23.4，取整 29 行。'),
    check: { metric: 'lines-per-page', of: '正文', target: 29, tol: 0 },
  },

  // ------------------------------------------------------------ 正文
  {
    id: 'body.font', part: '正文', prop: '字体', say: '仿宋', value: '仿宋', unit: '无',
    source: spec(R_TPL_BODY.clause, R_TPL_BODY.quote, '模板正文样式“段”的中文字体是仿宋'),
    check: { metric: 'font', of: '正文', script: 'cjk', target: '仿宋' },
  },
  {
    id: 'body.latin', part: '正文', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无',
    ...tpl('正文段落的西文字体 Times New Roman（文档默认字体也是）'),
    check: { metric: 'font', of: '正文', script: 'latin', target: TNR },
  },
  {
    id: 'body.size', part: '正文', prop: '字号', say: '小四号（12 磅）', value: '小四', unit: '字号名',
    source: spec(R_TPL_BODY.clause, R_TPL_BODY.quote),
    check: { metric: 'font-size', of: '正文', target: 12, tol: T },
  },
  {
    id: 'body.pitch', part: '正文', prop: '行距', say: '1.5 倍行距', value: 23.4, unit: '磅',
    source: spec(R_TPL_BODY.clause, R_TPL_BODY.quote, '模板正文段落 1.5 倍行距（line 360）、对齐网格；材料学院 2025 年模板的 PDF 上正文相邻两行 23.4'),
    note: '换算：1.5 × 15.6（文档网格的行高）= 23.4。',
    check: { metric: 'pitch', of: '正文', target: 23.4, tol: T },
  },
  {
    id: 'gap.body-body', part: '正文', prop: '段前', pair: { from: '正文', to: '正文' }, say: '段前段后不空行', value: 23.4, unit: '磅',
    ...calc('模板正文段落段前段后都是 0，上一段末行到下一段首行同行距 23.4。'),
    check: { metric: 'gap', from: '正文', to: '正文', target: 23.4, tol: T },
  },
  {
    id: 'body.indent', part: '正文', prop: '首行缩进', say: '段首空 2 个字，回行顶格', value: 2, unit: '字符',
    source: spec('2.3.2.1 章节标号', '正文另起行，前空 2 个字起排，回行时顶格排', '模板正文首行缩进 2 字符（480 缇）'),
    check: { metric: 'indent', of: '正文', target: 24, tol: 0.1 },
  },
  {
    id: 'body.align', part: '正文', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无',
    ...tpl('正文样式“段”两端对齐（jc both）'),
    check: { metric: 'align', of: '正文', target: 'justify' },
  },

  // ------------------------------------------------------------ 章标题
  {
    id: 'h1.font', part: '一级标题', prop: '字体', say: '仿宋', value: '仿宋', unit: '无',
    source: spec(R_TPL_H1.clause, R_TPL_H1.quote, '模板“标题 1”样式仿宋三号加粗'),
    check: { metric: 'font', of: '一级标题', script: 'cjk', target: '仿宋' },
    note: '加粗用浏览器的合成粗体，PDF 里的字体名可能认不出（已知偏差，各档案都一样）。',
  },
  { id: 'h1.latin', part: '一级标题', prop: '西文字体', say: '编号和西文用 Times New Roman', value: TNR, unit: '无', ...tpl('“标题 1”样式没设西文字体，用文档默认的 Times New Roman') },
  {
    id: 'h1.size', part: '一级标题', prop: '字号', say: '三号', value: '三号', unit: '字号名',
    source: spec(R_TPL_H1.clause, R_TPL_H1.quote),
    check: { metric: 'font-size', of: '一级标题', target: 16, tol: T },
  },
  {
    id: 'h1.bold', part: '一级标题', prop: '加粗', say: '加黑', value: true, unit: '无',
    source: spec(R_TPL_H1.clause, R_TPL_H1.quote),
    check: { metric: 'bold', of: '一级标题', target: true },
  },
  {
    id: 'h1.align', part: '一级标题', prop: '对齐', say: '章标题顶格；致谢、摘要、目录、参考文献、附录等不编号的标题居中', value: 'left', unit: '无',
    source: spec(R_LEFT.clause, R_LEFT.quote, '模板“标题 1”左对齐；致谢、摘要、Abstract、目录、参考文献、附录、作者简历的标题段落居中'),
    check: { metric: 'align', of: '一级标题', target: 'left' },
    note: '值是章标题的对齐。不编号的标题（目录、摘要、Abstract、参考文献、致谢、附录、作者简历）居中，写在各自部位的“对齐”上（slot 为 title）。',
  },
  {
    id: 'h1.position', part: '一级标题', prop: '位置', say: '章标题在每页第一行（段前半行）', value: 102.61, unit: '磅',
    ...calc('“标题 1”三号单倍行距占 2 格（31.2），段前 0.5 行（7.8）：版心顶 73.34 + 7.8 + (31.2 − 16)/2 + 0.8667 × 16 = 102.61。'),
    check: { metric: 'position', of: '一级标题', target: 102.61, tol: T },
  },
  {
    id: 'h1.start', part: '一级标题', prop: '起始规则', say: '各章之间分页', value: 'page', unit: '无',
    source: spec(R_DUPLEX.clause, R_DUPLEX.quote),
    check: { metric: 'starts-page', of: '一级标题', target: 'any' },
    note: '规则只说分页，不要求从奇数页起。模板里致谢、摘要、目录几节用“奇数页”分节符（目录写“右页起页打印”）。',
  },
  {
    id: 'h1.label', part: '一级标题', prop: '编号格式', say: '用阿拉伯数字：1、2、3……', value: '1', unit: '无',
    source: spec(R_NUM.clause, R_NUM.quote, '模板“标题 1”的自动编号是“%1”'),
    check: { metric: 'text', of: '一级标题', pattern: '^\\d+(?![.．\\d])' },
  },
  {
    id: 'h1.sep', part: '一级标题', prop: '分隔符', say: '编号与标题之间空 1 个字', value: 1, unit: '字',
    source: spec(R_LEFT.clause, R_LEFT.quote),
    note: '模板的自动编号后跟制表符，标题从 21.6 磅（432 缇）处起。',
  },
  {
    id: 'h1.lines', part: '一级标题', prop: '其他', say: '章的标题占 2 行', value: '占 2 行', unit: '无',
    source: spec('2.3.2.1 章节标号', '章的标题占 2 行'),
    note: '模板的章标题三号单倍行距、对齐网格，正好占 2 格（31.2 磅），段前段后各 0.5 行；h1.position 和 gap.h1-* 按这个换算。',
  },
  { id: 'h1.pitch', part: '一级标题', prop: '行距', say: '标题换行时单倍行距（每行占 2 格）', value: 31.2, unit: '磅', ...calc('“标题 1”单倍行距，三号字一行占 2 格：31.2。') },
  {
    id: 'gap.h1-body', part: '一级标题', prop: '段后', pair: { from: '一级标题', to: '正文' }, say: '章标题段后半行', value: 33.63, unit: '磅',
    ...calc('章标题行底到基线 31.2 − 21.47 = 9.73，段后 7.8，正文一行基线在行顶下 16.1：9.73 + 7.8 + 16.1 = 33.63。'),
    check: { metric: 'gap', from: '一级标题', to: '正文', target: 33.63, tol: T },
  },
  {
    id: 'gap.h1-h2', part: '二级标题', prop: '段前', pair: { from: '一级标题', to: '二级标题' }, say: '章标题与紧跟的节标题之间：章段后半行、节段前 6 磅', value: 44.63, unit: '磅',
    ...calc('9.73 + 章段后 7.8 + 节段前 6 + 节标题基线在行顶下 21.1（小三占 2 格：(31.2 − 15)/2 + 0.8667 × 15）= 44.63。'),
    check: { metric: 'gap', from: '一级标题', to: '二级标题', target: 44.63, tol: T },
  },

  // ------------------------------------------------------------ 节标题（1.1）
  {
    id: 'h2.font', part: '二级标题', prop: '字体', say: '仿宋', value: '仿宋', unit: '无',
    source: spec(R_TPL_H2.clause, R_TPL_H2.quote, '模板“标题 2”样式仿宋 15 磅加粗'),
    check: { metric: 'font', of: '二级标题', script: 'cjk', target: '仿宋' },
  },
  { id: 'h2.latin', part: '二级标题', prop: '西文字体', say: '编号和西文用 Times New Roman', value: TNR, unit: '无', ...tpl('“标题 2”没设西文字体，用文档默认的 Times New Roman'), check: { metric: 'font', of: '二级标题', script: 'latin', target: TNR } },
  {
    id: 'h2.size', part: '二级标题', prop: '字号', say: '小三号', value: '小三', unit: '字号名',
    source: spec(R_TPL_H2.clause, R_TPL_H2.quote),
    check: { metric: 'font-size', of: '二级标题', target: 15, tol: T },
  },
  { id: 'h2.bold', part: '二级标题', prop: '加粗', say: '加黑', value: true, unit: '无', source: spec(R_TPL_H2.clause, R_TPL_H2.quote), check: { metric: 'bold', of: '二级标题', target: true } },
  { id: 'h2.align', part: '二级标题', prop: '对齐', say: '顶格', value: 'left', unit: '无', source: spec(R_LEFT.clause, R_LEFT.quote), check: { metric: 'align', of: '二级标题', target: 'left' } },
  { id: 'h2.indent', part: '二级标题', prop: '首行缩进', say: '顶格', value: 0, unit: '字符', source: spec(R_LEFT.clause, R_LEFT.quote), check: { metric: 'inset', of: '二级标题', target: 0, tol: T } },
  {
    id: 'h2.label', part: '二级标题', prop: '编号格式', say: '1.1、1.2……（数字之间用小圆点，末位不加点）', value: '1.1', unit: '无',
    source: spec(R_NUM.clause, R_NUM.quote, '模板“标题 2”的自动编号是“%1.%2”'),
    check: { metric: 'text', of: '二级标题', pattern: '^\\d+[.．]\\d+(?![.．\\d])' },
  },
  { id: 'h2.sep', part: '二级标题', prop: '分隔符', say: '编号与标题之间空 1 个字', value: 1, unit: '字', source: spec(R_LEFT.clause, R_LEFT.quote) },
  { id: 'h2.pitch', part: '二级标题', prop: '行距', say: '标题换行时单倍行距（每行占 2 格）', value: 31.2, unit: '磅', ...calc('“标题 2”单倍行距，小三号一行占 2 格：31.2。') },
  {
    id: 'gap.body-h2', part: '二级标题', prop: '段前', pair: { from: '正文', to: '二级标题' }, say: '节标题段前 6 磅', value: 34.4, unit: '磅',
    ...calc('正文行底到基线 23.4 − 16.1 = 7.3，节段前 6（120 缇），节标题基线在行顶下 21.1：7.3 + 6 + 21.1 = 34.4。'),
    check: { metric: 'gap', from: '正文', to: '二级标题', target: 34.4, tol: T },
  },
  {
    id: 'gap.h2-body', part: '二级标题', prop: '段后', pair: { from: '二级标题', to: '正文' }, say: '节标题段后 6 磅', value: 32.2, unit: '磅',
    ...calc('节标题行底到基线 31.2 − 21.1 = 10.1，段后 6，正文基线在行顶下 16.1：10.1 + 6 + 16.1 = 32.2。'),
    check: { metric: 'gap', from: '二级标题', to: '正文', target: 32.2, tol: T },
  },
  {
    id: 'gap.h2-h3', part: '三级标题', prop: '段前', pair: { from: '二级标题', to: '三级标题' }, say: '节标题与紧跟的下一级标题之间各空 6 磅', value: 42.83, unit: '磅',
    ...calc('10.1 + 节段后 6 + 下一级段前 6 + 四号占 2 格的基线 20.73（(31.2 − 14)/2 + 0.8667 × 14）= 42.83。'),
  },

  // ------------------------------------------------------------ 三级标题（1.1.1）
  {
    id: 'h3.font', part: '三级标题', prop: '字体', say: '仿宋', value: '仿宋', unit: '无',
    source: spec(R_TPL_H3.clause, R_TPL_H3.quote, '模板“标题 3”样式仿宋 14 磅加粗'),
    check: { metric: 'font', of: '三级标题', script: 'cjk', target: '仿宋' },
  },
  { id: 'h3.latin', part: '三级标题', prop: '西文字体', say: '编号和西文用 Times New Roman', value: TNR, unit: '无', ...tpl('“标题 3”没设西文字体，用文档默认的 Times New Roman') },
  {
    id: 'h3.size', part: '三级标题', prop: '字号', say: '四号', value: '四号', unit: '字号名',
    source: spec(R_TPL_H3.clause, R_TPL_H3.quote),
    check: { metric: 'font-size', of: '三级标题', target: 14, tol: T },
  },
  { id: 'h3.bold', part: '三级标题', prop: '加粗', say: '加黑', value: true, unit: '无', source: spec(R_TPL_H3.clause, R_TPL_H3.quote), check: { metric: 'bold', of: '三级标题', target: true } },
  { id: 'h3.align', part: '三级标题', prop: '对齐', say: '顶格', value: 'left', unit: '无', source: spec(R_LEFT.clause, R_LEFT.quote), check: { metric: 'align', of: '三级标题', target: 'left' } },
  { id: 'h3.indent', part: '三级标题', prop: '首行缩进', say: '顶格', value: 0, unit: '字符', source: spec(R_LEFT.clause, R_LEFT.quote), check: { metric: 'inset', of: '三级标题', target: 0, tol: T } },
  {
    id: 'h3.label', part: '三级标题', prop: '编号格式', say: '1.1.1、1.1.2……', value: '1.1.1', unit: '无',
    source: spec(R_NUM.clause, R_NUM.quote),
    check: { metric: 'text', of: '三级标题', pattern: '^\\d+[.．]\\d+[.．]\\d+(?![.．\\d])' },
  },
  { id: 'h3.sep', part: '三级标题', prop: '分隔符', say: '编号与标题之间空 1 个字', value: 1, unit: '字', source: spec(R_LEFT.clause, R_LEFT.quote) },
  { id: 'h3.pitch', part: '三级标题', prop: '行距', say: '标题换行时单倍行距（每行占 2 格）', value: 31.2, unit: '磅', ...calc('“标题 3”单倍行距，四号一行占 2 格：31.2。') },
  {
    id: 'gap.body-h3', part: '三级标题', prop: '段前', pair: { from: '正文', to: '三级标题' }, say: '段前 6 磅', value: 34.03, unit: '磅',
    ...calc('7.3 + 段前 6 + 基线在行顶下 20.73 = 34.03。'),
    check: { metric: 'gap', from: '正文', to: '三级标题', target: 34.03, tol: T },
  },
  {
    id: 'gap.h3-body', part: '三级标题', prop: '段后', pair: { from: '三级标题', to: '正文' }, say: '段后 6 磅', value: 32.57, unit: '磅',
    ...calc('行底到基线 31.2 − 20.73 = 10.47，段后 6，正文 16.1：32.57。'),
    check: { metric: 'gap', from: '三级标题', to: '正文', target: 32.57, tol: T },
  },

  // ------------------------------------------------------------ 四级标题（1.1.1.1）：规则和模板都没写
  { id: 'h4.font', part: '四级标题', prop: '字体', say: '仿宋（同正文）', value: '仿宋', unit: '无', source: dflt('规则和参考格式只写到“1.1.1”（四号仿宋加黑）；再下一级取正文的仿宋小四号、加黑。') },
  { id: 'h4.latin', part: '四级标题', prop: '西文字体', say: '编号和西文用 Times New Roman', value: TNR, unit: '无', source: dflt('同正文。') },
  { id: 'h4.size', part: '四级标题', prop: '字号', say: '小四号（同正文）', value: '小四', unit: '字号名', source: dflt('规则和参考格式没写；取正文字号。') },
  { id: 'h4.bold', part: '四级标题', prop: '加粗', say: '加黑', value: true, unit: '无', source: dflt('上面各级标题都加黑；这一级加黑和正文区分。') },
  { id: 'h4.align', part: '四级标题', prop: '对齐', say: '顶格', value: 'left', unit: '无', source: spec(R_LEFT.clause, R_LEFT.quote) },
  { id: 'h4.indent', part: '四级标题', prop: '首行缩进', say: '顶格', value: 0, unit: '字符', source: spec(R_LEFT.clause, R_LEFT.quote) },
  { id: 'h4.label', part: '四级标题', prop: '编号格式', say: '1.1.1.1', value: '1.1.1.1', unit: '无', source: dflt('规则只举到“1.1.1”；模板的多级编号第四级是“%1.%2.%3.%4”。') },
  { id: 'h4.sep', part: '四级标题', prop: '分隔符', say: '编号与标题之间空 1 个字', value: 1, unit: '字', source: spec(R_LEFT.clause, R_LEFT.quote) },
  { id: 'h4.pitch', part: '四级标题', prop: '行距', say: '1.5 倍行距（同正文）', value: 23.4, unit: '磅', source: dflt('同正文。') },
  { id: 'gap.body-h4', part: '四级标题', prop: '段前', pair: { from: '正文', to: '四级标题' }, say: '段前不另空', value: 23.4, unit: '磅', source: dflt('这一级按正文排，段前段后不另空：同正文行距。') },
  { id: 'gap.h4-body', part: '四级标题', prop: '段后', pair: { from: '四级标题', to: '正文' }, say: '段后不另空', value: 23.4, unit: '磅', source: dflt('同上。') },

  // ------------------------------------------------------------ 标题的通用要求、各部分顺序
  {
    id: 'heading.numbering', part: '全文', prop: '编号格式', say: '各层次标题一律用阿拉伯数字连续标号，层次之间用小圆点，末位数字后不加点', value: '1 / 1.1 / 1.1.1', unit: '无',
    source: spec('2.3.2.1 章节标号', '各层次标题一律用阿拉伯数字连续标号；不同层次的数字之间用小圆点“．”相隔'),
    note: '引擎不改正文的编号文字；原稿写成“第一章”“一、”的，检查时各级标题的编号格式项会报不通过。',
  },
  {
    id: 'all.order', part: '全文', prop: '顺序', say: '封面、承诺书、致谢、摘要、目次、正文、参考文献、附录、作者简历（第一部分；第二部分不在排版范围）',
    value: '封面,承诺书（声明）,勘误页,致谢,摘要,序言,目次,插图和附表清单,符号注释表,引言,正文,结论,参考文献,附录,索引,作者简历', unit: '无',
    source: spec('1 本科生毕业论文（设计）工作文档', '第一部分（论文（设计）材料）编排顺序依次是前置部分、主体部分、结尾部分'),
    note: '规则 1.1–1.3 依次列出各部分：致谢在前置部分（承诺书之后、摘要之前）。值给引擎读：“承诺书（声明）”是让引擎按声明排；题名页（规则写“可根据需要”）没写进去，引擎不生成。第一部分后面还要接任务书、考核表（打印装订用，电子版不含），引擎不排。规则的“第二部分”（文献综述、开题报告、外文翻译、外文原文和文献综述开题报告考核表）是另外的文档，不在这份档案的排版范围，引擎不排、不查。',
  },
  {
    id: 'all.parts', part: '全文', prop: '其他', say: '工作文档分两部分：第一部分论文材料，第二部分开题材料（文献综述、开题报告、外文翻译）', value: '第一部分', unit: '无',
    source: spec('1 本科生毕业论文（设计）工作文档', '本科生毕业论文（设计）工作文档分两大部分'),
    note: '引擎只排第一部分的论文本身。第二部分（文献综述和开题报告封面、目录、文献综述、开题报告、外文翻译和外文原文）和两部分前面的“第一部分 毕业论文（设计）”隔页，引擎不排。',
  },

  // ------------------------------------------------------------ 引用标注
  {
    id: 'cite.standard', part: '引用标注', prop: '著录标准', say: '按 GB/T 7714—2015，顺序编码制或著者－出版年制，全文统一', value: 'GB/T 7714-2015', unit: '无',
    source: spec('2.3.1.2 正文（引文标注）', '7714-2015，可采用顺序编码制，也可采用著者－出版年制，但全文必须统一'),
  },
  {
    id: 'cite.format', part: '引用标注', prop: '编号格式', say: '顺序编码制：序号放在方括号里，如 [1、3～5]', value: '[1]', unit: '无',
    source: spec('2.4.1 参考文献（注意）', '（4）参考文献在正文中的表示方法是：序号加方括号，写在有关正文的右上角，如“二次铣削[1、3～5]”'),
    check: { metric: 'text', of: '引用标注', pattern: '^\\[\\d+([,，、\\-–～~]\\d+)*\\]$' },
    note: '用著者－出版年制的论文，这一项会报不通过（引擎只认方括号的上标序号）。',
  },
  {
    id: 'cite.position', part: '引用标注', prop: '位置', say: '照原稿（一般写在有关正文的右上角；作为文中的说明时与正文平排）', value: 'asis', unit: '无',
    source: spec('2.4.1 参考文献（注意）', '序号加方括号，写在有关正文的右上角'),
    note: '值给引擎读：asis 是照原稿，每一处引用标注按原稿里是不是上标排（Doc 的引用标注 sup；读入没记下的按上标排），上标的字号按 cite.size；检查不判这一项的对错。规则还说：提及的参考文献作为文中的说明时（如“由参考文献[4、8、10～14]可知”），序号与正文平排；哪一处是说明性的引擎认不出，所以照原稿。',
  },
  { id: 'cite.size', part: '引用标注', prop: '字号', say: '上标，约 8 磅', value: 8, unit: '磅', ...calc('模板里引用序号是仿宋 12 磅、设成上标，Word 把上标排成约三分之二大小：8 磅。'), check: { metric: 'font-size', of: '引用标注', target: 8, tol: T } },

  // ------------------------------------------------------------ 页眉、页码
  {
    id: 'header.content.left', part: '页眉', prop: '内容', slot: 'left', say: '左侧页眉“浙江大学本科生毕业论文（设计）”（偶数页）', value: 'odd:none,even:text:浙江大学本科生毕业论文（设计）', unit: '无',
    source: spec(R_HEADER.clause, R_HEADER.quote, '模板正文部分偶数页页眉左对齐写“浙江大学本科生毕业论文（设计）”，奇数页页眉右对齐写“毕业论文（设计）题目”'),
    note: '值给引擎读：odd 奇数页、even 偶数页，text: 后面是固定文字。模板把“左侧”“右侧”做成双面印刷的左页（偶数页）和右页（奇数页），照模板。模板的致谢、摘要、目录几节奇偶页都只写题目，引擎前置部分和正文用同一套页眉，排不出这个差别。',
  },
  {
    id: 'header.content.right', part: '页眉', prop: '内容', slot: 'right', say: '右侧页眉写论文题目（奇数页）', value: 'odd:title,even:none', unit: '无',
    source: spec(R_HEADER.clause, R_HEADER.quote, '模板奇数页页眉右对齐写题目'),
    note: '值给引擎读：title 是论文题目（meta.title）。',
  },
  { id: 'header.font', part: '页眉', prop: '字体', say: '小五号宋体', value: '宋体', unit: '无', source: spec(R_HEADER.clause, R_HEADER.quote), check: { metric: 'font', of: '页眉', script: 'cjk', target: '宋体' } },
  { id: 'header.latin', part: '页眉', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无', ...tpl('页眉样式没设字体，用文档默认的宋体和 Times New Roman') },
  { id: 'header.size', part: '页眉', prop: '字号', say: '小五号', value: '小五', unit: '字号名', source: spec(R_HEADER.clause, R_HEADER.quote, '模板页眉样式 9 磅'), check: { metric: 'font-size', of: '页眉', target: 9, tol: T } },
  {
    id: 'header.position', part: '页眉', prop: '位置', say: '页眉距边界 2.1 厘米', value: 68.69, unit: '磅',
    ...mat('正文各页页眉基线 68.69（页眉距 1191 缇，9 磅单倍一行）', '原来按开头 (5) 推的是 69.13（页眉基线在页眉距下 9.58）。'),
    check: { metric: 'position', of: '页眉', target: 68.69, tol: T },
  },
  {
    id: 'header.rule', part: '页眉', prop: '线型', say: '页眉下一条单横线，3/4 磅', value: 0.75, unit: '磅',
    ...mat('页眉线上沿 72.20、粗 0.72、两端 90.00 和 505.30（和版心一样宽）', '规则：页眉下横线为单横线。粗细照模板的设置：页眉样式的段落下框线 6/8 磅（0.75，WPS 画成 0.72）；原来按开头 (5) 推的上沿是 72.59。'),
    check: { metric: 'rule', of: '页眉', target: { top: 72.2, thickness: 0.75, overhang: 0 }, tol: T },
  },
  {
    id: 'header.every', part: '页眉', prop: '起始规则', say: '承诺书起各页有页眉；封面没有', unit: '无',
    value: '前置部分,正文和后置部分,承诺书（声明）',
    ...tpl('封面一节的页眉是空的；承诺书、致谢、摘要、目录、正文各节都有页眉（前置部分各节奇偶页都是右侧写“毕业论文（设计）题目”，带页眉线）', { note: '值给引擎读：每页、前置部分、正文和后置部分（正文到作者简历，含参考文献、附录），或部分名，逗号分隔；点名“承诺书（声明）”，引擎在封面声明这一段里也给承诺书页排页眉。材料学院 2025 年模板的前置部分各节没有页眉（PDF 上声明、摘要、目录页顶上没有字），和参考格式不同，照参考格式。前置部分的偶数页参考格式也写题目，引擎按正文的写法（偶数页左侧写“浙江大学本科生毕业论文（设计）”），没有分开。' }),
  },
  {
    id: 'pagenum.position', part: '页码', prop: '位置', say: '页码在页脚居中，页脚距边界 1.2 厘米', value: 794.15, unit: '磅',
    ...calc('页脚距 680 缇（34），页码基线在页脚距之上 13.74：841.89 − 34 − 13.74 = 794.15。'),
    check: { metric: 'position', of: '页码', target: 794.15, tol: T },
  },
  {
    id: 'pagenum.position.front', part: '页码', prop: '位置', say: '前置部分（承诺书到目录）的页码在页脚居中', value: 805.85, unit: '磅',
    ...calc('前置部分各节的页脚只有页码一段（正文一节是页码一段加一个空段，见开头 (5)），少一个空段（9 磅单倍一行 11.7），基线比正文的 794.15 低 11.7：805.85。', '材料学院 2025 年模板的 PDF 上，页脚距同样 680 缇、页脚只有页码一段的正文页，页码基线量得 805.85，和这个数一致；材料学院前置部分各节的页脚距是 624 缇、页码一段加一个空段，基线 798.29，和参考格式不同，照参考格式。参考格式的页脚样式继承正文的 1.5 倍行距，多出的行距在 Word 里怎么放没有量过。'),
    check: { metric: 'position', of: '页码', target: 805.85, tol: T },
  },
  { id: 'pagenum.font', part: '页码', prop: '字体', say: '小五号宋体', value: '宋体', unit: '无', source: spec(R_HEADER.clause, R_HEADER.quote) },
  { id: 'pagenum.latin', part: '页码', prop: '西文字体', say: '数字用 Times New Roman', value: TNR, unit: '无', ...tpl('页脚样式没设字体，数字用文档默认的 Times New Roman'), check: { metric: 'font', of: '页码', script: 'latin', target: TNR } },
  { id: 'pagenum.size', part: '页码', prop: '字号', say: '小五号', value: '小五', unit: '字号名', source: spec(R_HEADER.clause, R_HEADER.quote, '模板页脚样式 9 磅'), check: { metric: 'font-size', of: '页码', target: 9, tol: T } },
  { id: 'pagenum.align', part: '页码', prop: '对齐', say: '居中', value: 'center', unit: '无', source: spec(R_PAGENUM.clause, R_PAGENUM.quote), check: { metric: 'align', of: '页码', target: 'center' } },
  {
    id: 'pagenum.every', part: '页码', prop: '起始规则', say: '封面不编页码；承诺书起的前置部分、主体和结尾部分编页码', value: '前置部分,正文和后置部分,承诺书（声明）', unit: '无',
    source: spec('2.3.2.3 页码、页眉编写规则', '第一部分中的前置部分用罗马数字单独编连续码（封面不编排页码）', '模板承诺书一节的页脚有页码（大写罗马数字，从 I 起）；材料学院 2025 年模板的 PDF 上声明页的页码是 I'),
    note: '值给引擎读，写法同 header.every：“正文和后置部分”是正文起到作者简历（主体和结尾部分接着编阿拉伯数字）；点名“承诺书（声明）”，承诺书页编 I，致谢接着编 II。规则还说附录、作者简历可不编页码，这里照编。两份官方模板的承诺书、致谢、摘要、Abstract 各节都是“奇数页起”的分节，单面打印的页后面留一张空白页，空白页不印页眉页码、但计页码（参考格式的页码域：承诺书 I、致谢 III、摘要 V、Abstract VII、目录 IX；材料学院的 PDF：声明 I、摘要 III、Abstract V、目录 VII）。引擎不在这些页后面插空白页（排版器插的空白页照印页眉页码，是按开发时量过的一份范文做的，和这两份模板不同），所以页码是连着编的（致谢 II），成品里会列一条要人看的事。',
  },
  {
    id: 'pagenum.format', part: '页码', prop: '页码格式', say: '前置部分用罗马数字单独编连续码（封面不编），主体和结尾部分用阿拉伯数字编连续码', value: 'front:upper-roman,main:arabic', unit: '无',
    source: spec('2.3.2.3 页码、页眉编写规则', '第一部分中的前置部分用罗马数字单独编连续码（封面不编排页码），主体和结尾部分用阿拉伯数字编连续码', '模板前置部分的页码格式是大写罗马数字'),
    note: '值给引擎读：front 是承诺书、致谢、摘要、目次，main 是正文到作者简历。',
  },

  // ------------------------------------------------------------ 目次（目录）
  {
    id: 'toc.title', part: '目录', prop: '内容', say: '标题“目录”，居中', value: '目　录', unit: '无',
    source: spec('参考格式（目录）', '目录（示例）（右页起页打印）', '模板目录标题仿宋三号加粗、居中，单倍行距，段前段后 0.5 行'),
    note: '原稿的目录有自己的标题时用原稿的。目录标题的字体字号同章标题，居中（toc.title.align）；目录要从右页（奇数页）起，引擎不另插空白页。模板目录的第一行是“第一部分 毕业论文（设计）”，末尾还列第二部分的条目，引擎都不排。',
  },
  { id: 'toc.title.align', part: '目录', prop: '对齐', slot: 'title', say: '标题“目录”居中', value: 'center', unit: '无', ...tpl('目录标题段落居中') },
  { id: 'toc.items', part: '目录', prop: '其他', say: '目次：论文中内容标题的集合', value: '各章节、参考文献、附录、作者简历', unit: '无', source: spec('2.2.6 目次页', '论文中内容标题的集合'), note: '参考格式的目录示例还列了第一部分后面的任务书、考核表和第二部分（文献综述、开题报告、外文翻译、外文原文），那些不在这份档案的排版范围，引擎的目录只列论文正文部分的标题。' },
  { id: 'toc.depth', part: '目录', prop: '数量', say: '列到第三级（1.1.1）', value: 3, unit: '个', source: spec('参考格式（目录）', '1.1.1 （节的标题）') },
  { id: 'toc.pitch', part: '目录', prop: '行距', say: '1.5 倍行距', value: 23.4, unit: '磅', ...calc('目录各级样式 1.5 倍行距、小四号，对齐网格：23.4。'), check: { metric: 'pitch', of: '目录', target: 23.4, tol: T } },
  {
    id: 'toc.first', part: '目录', prop: '位置', say: '第一条目录在标题之下（标题段后半行）', value: 136.24, unit: '磅',
    ...calc('目录标题同章标题（基线 102.61，行底到基线 9.73，段后 7.8），第一条基线在行顶下 16.1：102.61 + 9.73 + 7.8 + 16.1 = 136.24。', '值是目录页上第一个条目的基线。模板在标题和第一条之间还有一行“第一部分 毕业论文（设计）”（四号加粗，段前段后 0.5 行），引擎不排，这里也不算它。'),
    check: { metric: 'position', of: '目录', target: 136.24, tol: T },
  },
  { id: 'toc.l1.gap', part: '目录', prop: '段前', level: 1, pair: { from: '目录', to: '目录' }, say: '章的条目前不另空', value: 23.4, unit: '磅', ...calc('目录样式段前段后 0：上一条到下一条同行距 23.4。'), check: { metric: 'gap', from: '目录', to: '目录', target: 23.4, tol: T } },
  { id: 'toc.l1.font', part: '目录', prop: '字体', level: 1, say: '章：黑体', value: '黑体', unit: '无', ...tpl('章一级条目（目录 1）的编号和标题是黑体 12 磅、不加粗，页码是仿宋和 Times New Roman'), check: { metric: 'font', of: '目录', script: 'cjk', target: '黑体' } },
  { id: 'toc.l1.size', part: '目录', prop: '字号', level: 1, say: '章：小四号', value: '小四', unit: '字号名', ...tpl('章一级条目 12 磅'), check: { metric: 'font-size', of: '目录', target: 12, tol: T } },
  { id: 'toc.l1.bold', part: '目录', prop: '加粗', level: 1, say: '章：不加黑', value: false, unit: '无', ...tpl('章一级条目的文字设成不加粗（样式“目录 1”加粗，文字上取消了）'), check: { metric: 'bold', of: '目录', target: false } },
  { id: 'toc.l1.indent', part: '目录', prop: '首行缩进', level: 1, say: '章：顶格', value: 0, unit: '字符', ...tpl('样式“目录 1”没有缩进'), check: { metric: 'inset', of: '目录', target: 0, tol: T } },
  { id: 'toc.l1.sep', part: '目录', prop: '分隔符', level: 1, say: '章编号后用制表位对齐到 21 磅', value: 15, unit: '磅', ...tpl('样式“目录 1”在 420 缇（21 磅）处有左对齐制表位；编号“1”宽 6 磅，到标题空 15 磅') },
  { id: 'toc.l2.font', part: '目录', prop: '字体', level: 2, say: '节：仿宋', value: '仿宋', unit: '无', ...tpl('节一级条目（目录 2）仿宋 12 磅，编号和页码 Times New Roman') },
  { id: 'toc.l2.size', part: '目录', prop: '字号', level: 2, say: '节：小四号', value: '小四', unit: '字号名', ...tpl('节一级条目 12 磅') },
  { id: 'toc.l2.bold', part: '目录', prop: '加粗', level: 2, say: '节：不加黑', value: false, unit: '无', ...tpl('节一级条目不加粗') },
  { id: 'toc.l2.indent', part: '目录', prop: '首行缩进', level: 2, say: '节：缩进半个五号字', value: 10.5, unit: '磅', ...tpl('样式“目录 2”左缩进 210 缇（10.5 磅）') },
  { id: 'toc.l2.sep', part: '目录', prop: '分隔符', level: 2, say: '节编号后用制表位对齐到 42 磅', value: 16.5, unit: '磅', ...tpl('节一级条目在 840 缇（42 磅）处有左对齐制表位；编号“1.1”从 10.5 磅起、宽 15 磅，到标题空 16.5 磅') },
  { id: 'toc.l3.font', part: '目录', prop: '字体', level: 3, say: '三级：仿宋', value: '仿宋', unit: '无', ...tpl('第三级条目（目录 3）仿宋 12 磅') },
  { id: 'toc.l3.size', part: '目录', prop: '字号', level: 3, say: '三级：小四号', value: '小四', unit: '字号名', ...tpl('第三级条目 12 磅') },
  { id: 'toc.l3.bold', part: '目录', prop: '加粗', level: 3, say: '三级：不加黑', value: false, unit: '无', ...tpl('第三级条目不加粗') },
  { id: 'toc.l3.indent', part: '目录', prop: '首行缩进', level: 3, say: '三级：缩进一个五号字', value: 21, unit: '磅', ...tpl('样式“目录 3”左缩进 420 缇（21 磅）') },
  { id: 'toc.l3.sep', part: '目录', prop: '分隔符', level: 3, say: '三级编号后空一个西文空格', value: 3, unit: '磅', ...tpl('第三级条目“1.1.1 （节的标题）”编号后是一个西文空格（Times New Roman 12 磅宽 3 磅）') },
  { id: 'toc.latin', part: '目录', prop: '西文字体', say: '编号、西文和页码用 Times New Roman', value: TNR, unit: '无', ...tpl('目录条目的西文字体 Times New Roman'), check: { metric: 'font', of: '目录', script: 'latin', target: TNR } },
  { id: 'toc.leader', part: '目录', prop: '其他', say: '标题和页码之间用点连接，页码右对齐', value: '引导点，页码右对齐', unit: '无', ...tpl('目录条目在 8296 缇（414.8 磅，版心右边）处有带点的右对齐制表位') },
  { id: 'toc.langs', part: '目录', prop: '语言', say: '只有中文目录', value: '中文', unit: '无', source: dflt('规则只有目次页，参考格式也只有中文目录。') },
  { id: 'toc-en.title', part: '英文目录', prop: '内容', say: '原稿有英文目录时，标题写“CONTENTS”', value: 'CONTENTS', unit: '无', source: dflt('规则没有英文目录；只在原稿里有英文目录、又没有标题时用。') },

  // ------------------------------------------------------------ 表
  { id: 'tcap.position', part: '表题', prop: '位置', say: '表的编号和表题置于表上方', value: '表上方', unit: '无', source: spec('2.3.1.2 正文（表）', '表的编号和表题应置于表上方') },
  {
    id: 'tcap.label', part: '表题', prop: '编号格式', say: '按章编号，如“表 3.2”（第三章第二个表）', value: '表 3.2', unit: '无',
    source: spec(R_FIGNUM.clause, R_FIGNUM.quote, '规则举例“表 3.2(第三章第二个表)”；模板写作“表2.1 ××××”'),
    check: { metric: 'text', of: '表题', pattern: '^(续)?表\\s?[\\dA-Z]+[.．]\\d+' },
  },
  {
    id: 'table.continued', part: '表格', prop: '其他', say: '表转页接排时，随后各页重复表的编号，后跟表题（可省略）和“（续）”，并重复表头', value: '续表：编号 + 表题 +（续），重复表头', unit: '无',
    source: spec('2.3.1.2 正文（表）', '如某个表需要转页接排，在随后的各页上应重复表的编号。编号后跟表题（可省略）和“（续）”，置于表上方。续表均应重复表头'),
    note: '模板的写法是“表2.2（续） ××××”。引擎跨页时只在下一页重复表头，不重复表的编号和“（续）”（这一项待跟进：Z2a 在改续表）。',
  },
  { id: 'tcap.font', part: '表题', prop: '字体', say: '宋体', value: '宋体', unit: '无', source: spec(R_CAP.clause, R_CAP.quote), check: { metric: 'font', of: '表题', script: 'cjk', target: '宋体' } },
  { id: 'tcap.latin', part: '表题', prop: '西文字体', say: '编号用 Times New Roman', value: TNR, unit: '无', ...tpl('表题段落用文档默认的 Times New Roman') },
  { id: 'tcap.size', part: '表题', prop: '字号', say: '五号', value: '五号', unit: '字号名', source: spec(R_CAP.clause, R_CAP.quote), check: { metric: 'font-size', of: '表题', target: 10.5, tol: T } },
  { id: 'tcap.bold', part: '表题', prop: '加粗', say: '加黑', value: true, unit: '无', source: spec(R_CAP.clause, R_CAP.quote), check: { metric: 'bold', of: '表题', target: true } },
  { id: 'tcap.align', part: '表题', prop: '对齐', say: '居中', value: 'center', unit: '无', ...tpl('表题段落居中'), check: { metric: 'align', of: '表题', target: 'center' } },
  {
    id: 'tcap.pitch', part: '表题', prop: '行距', say: '1.5 倍行距', value: 23.4, unit: '磅',
    source: spec('参考格式（第 2 章表 2.1 下）', '（图、表标题均采用五号宋体加黑，1.5倍行距。表格中文字采用5号宋体，行距为单倍行间距）'),
    note: '换算：五号 1.5 倍、对齐网格，1.5 × 15.6 = 23.4（换算办法见档案开头，没有在 Word 上验证）。',
  },
  { id: 'table.font', part: '表内文字', prop: '字体', say: '宋体', value: '宋体', unit: '无', source: spec(R_TABLE.clause, R_TABLE.quote), check: { metric: 'font', of: '表内文字', script: 'cjk', target: '宋体' } },
  { id: 'table.latin', part: '表内文字', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无', ...tpl('表格里用文档默认的 Times New Roman') },
  { id: 'table.size', part: '表内文字', prop: '字号', say: '五号', value: '五号', unit: '字号名', source: spec(R_TABLE.clause, R_TABLE.quote), check: { metric: 'font-size', of: '表内文字', target: 10.5, tol: T } },
  {
    id: 'table.pitch', part: '表内文字', prop: '行距', say: '单倍行距', value: 15.6, unit: '磅',
    ...calc('规则写“行距为单倍行间距”；模板表格里的段落单倍行距、对齐网格，五号一行占 1 格：15.6。'),
    check: { metric: 'pitch', of: '表内文字', target: 15.6, tol: T },
  },
  { id: 'table.align', part: '表内文字', prop: '对齐', say: '居中', value: 'center', unit: '无', ...tpl('表格里的段落居中') },
  ...(
    [
      [1, 'table.rule-top', '顶线', 1.5, '首行上框线 12/8 磅'],
      [2, 'table.rule-mid', '表头下的线', 0.5, '表内横线 4/8 磅'],
      [3, 'table.rule-bottom', '底线', 1.5, '末行下框线 12/8 磅'],
    ] as const
  ).map(([level, id, what, w, how]): FormatItem => ({
    id, part: '表格', prop: '线型', level, say: `${what} ${w} 磅`, value: w, unit: '磅',
    ...tpl(`示例表的${how}`, {
      agrees: ref('2.3.1.2 正文（表）', '表的编排建议采用国际通行的三线表'),
      note: '模板的示例表除了粗的顶线、底线，还有 0.5 磅的内框线和竖线；规则建议三线表，引擎排三线表，三条线取模板的粗细。表格的线型用 level 区分：1 顶线、2 栏目线（表头下）、3 底线。',
    }),
  })),
  {
    id: 'gap.body-tcap', part: '表题', prop: '段前', pair: { from: '正文', to: '表题' }, say: '表题紧接在上面正文之后', value: 22.85, unit: '磅',
    ...calc('模板表题前不空行：正文行底到基线 7.3，表题一行（五号 1.5 倍 23.4）基线在行顶下 15.55：22.85。'),
    check: { metric: 'gap', from: '正文', to: '表题', target: 22.85, tol: T },
  },
  {
    id: 'gap.tcap-table', part: '表题', prop: '段后', pair: { from: '表题', to: '表内文字' }, say: '表题紧挨着表', value: 19.5, unit: '磅',
    ...calc('表题行底到基线 23.4 − 15.55 = 7.85，表内五号单倍一行（15.6）基线在行顶下 11.65：19.5。'),
    check: { metric: 'gap', from: '表题', to: '表内文字', target: 19.5, tol: T },
  },
  {
    id: 'gap.table-body', part: '正文', prop: '段前', pair: { from: '表内文字', to: '正文' }, say: '表与下文空一行', value: 43.45, unit: '磅',
    source: spec(R_AFTER.clause, R_AFTER.quote),
    note: '换算：表内末行行底到基线 3.95，空一行 23.4，正文 16.1：43.45（换算办法见档案开头，没有在 Word 上验证）。模板的示例表后面没有空行，照规则。',
    check: { metric: 'gap', from: '表内文字', to: '正文', target: 43.45, tol: T },
  },
  { id: 'tsrc.font', part: '表注', prop: '字体', say: '表注用宋体', value: '宋体', unit: '无', source: gen('表注宋体') },
  { id: 'tsrc.size', part: '表注', prop: '字号', say: '表注用小五号', value: '小五', unit: '字号名', source: gen('表注小五号') },
  { id: 'tsrc.latin', part: '表注', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无', source: gen('西文 Times New Roman') },
  { id: 'tsrc.pitch', part: '表注', prop: '行距', say: '表注单倍行距', value: 13.5, unit: '磅', source: gen('表注行距 13.5 磅') },
  { id: 'tsrc.align', part: '表注', prop: '对齐', say: '表注左对齐', value: 'left', unit: '无', source: gen('表注左对齐') },

  // ------------------------------------------------------------ 图
  { id: 'fcap.position', part: '图题', prop: '位置', say: '图的编号和图题置于图下方', value: '图下方', unit: '无', source: spec('2.3.1.2 正文（图）', '图的编号和图题置于图下方') },
  {
    id: 'fcap.label', part: '图题', prop: '编号格式', say: '按章编号，如“图 2.2”（第二章第二个图）', value: '图 2.2', unit: '无',
    source: spec(R_FIGNUM.clause, R_FIGNUM.quote, '规则举例“图 2.2(第二章第二个图)”；模板写作“图2.1 ××××”'),
    check: { metric: 'text', of: '图题', pattern: '^(续)?图\\s?[\\dA-Z]+[.．]\\d+' },
  },
  { id: 'fcap.font', part: '图题', prop: '字体', say: '宋体', value: '宋体', unit: '无', source: spec(R_CAP.clause, R_CAP.quote), check: { metric: 'font', of: '图题', script: 'cjk', target: '宋体' } },
  { id: 'fcap.latin', part: '图题', prop: '西文字体', say: '编号用 Times New Roman', value: TNR, unit: '无', ...tpl('图题段落用文档默认的 Times New Roman') },
  { id: 'fcap.size', part: '图题', prop: '字号', say: '五号', value: '五号', unit: '字号名', source: spec(R_CAP.clause, R_CAP.quote), check: { metric: 'font-size', of: '图题', target: 10.5, tol: T } },
  { id: 'fcap.bold', part: '图题', prop: '加粗', say: '加黑', value: true, unit: '无', source: spec(R_CAP.clause, R_CAP.quote), check: { metric: 'bold', of: '图题', target: true } },
  { id: 'fcap.align', part: '图题', prop: '对齐', say: '居中', value: 'center', unit: '无', ...tpl('图题段落居中'), check: { metric: 'align', of: '图题', target: 'center' } },
  { id: 'gap.body-fig', part: '图', prop: '段前', pair: { from: '正文', to: '图' }, say: '图紧接在上面正文之后', value: 7.3, unit: '磅', ...calc('正文末行基线到行底 7.3，图从下一行的行顶起。', '图没有基线：作为后一块时量它的上沿。') },
  { id: 'gap.fig-fcap', part: '图题', prop: '段前', pair: { from: '图', to: '图题' }, say: '图题紧挨在图下', value: 15.55, unit: '磅', ...calc('图的下沿是图题一行的行顶，图题基线在行顶下 15.55。', '图没有基线：作为前一块时量它的下沿。') },
  {
    id: 'gap.fcap-body', part: '图题', prop: '段后', pair: { from: '图题', to: '正文' }, say: '图与下文空一行', value: 47.35, unit: '磅',
    source: spec(R_AFTER.clause, R_AFTER.quote),
    note: '换算：图题行底到基线 7.85，空一行 23.4，正文 16.1：47.35（换算办法见档案开头，没有在 Word 上验证）。模板的示例图题后面没有空行，照规则。',
    check: { metric: 'gap', from: '图题', to: '正文', target: 47.35, tol: T },
  },
  { id: 'fsrc.font', part: '图注', prop: '字体', say: '图注用宋体', value: '宋体', unit: '无', source: gen('图注宋体') },
  { id: 'fsrc.size', part: '图注', prop: '字号', say: '图注用小五号', value: '小五', unit: '字号名', source: gen('图注小五号') },
  { id: 'fsrc.align', part: '图注', prop: '对齐', say: '图注左对齐', value: 'left', unit: '无', source: gen('图注左对齐') },
  { id: 'fsrc.position', part: '图注', prop: '位置', say: '资料来源放在图题下方', value: '图名之下', unit: '无', source: gen('资料来源置于图名下方') },

  // ------------------------------------------------------------ 参考文献
  { id: 'ref.title', part: '参考文献', prop: '内容', say: '标题“参考文献”，居中', value: '参考文献', unit: '无', source: spec('1.3 结尾部分', '(1) 参考文献', '模板的标题“参考文献（顺序编码制示例）”居中，段前段后 0.5 行') },
  { id: 'ref.title.align', part: '参考文献', prop: '对齐', slot: 'title', say: '标题“参考文献”居中', value: 'center', unit: '无', ...tpl('“参考文献”标题段落居中') },
  { id: 'ref.position', part: '参考文献', prop: '位置', say: '置于正文后，另起页', value: '正文后另起页', unit: '无', source: spec(R_REF.clause, R_REF.quote) },
  { id: 'ref.standard', part: '参考文献', prop: '著录标准', say: '著录项目和格式按 GB/T 7714—2015', value: 'GB/T 7714-2015', unit: '无', source: spec('2.4.1 参考文献', '《信息与文献 参考文献著录规则》GB/T 7714-2015的规定执行') },
  { id: 'ref.order', part: '参考文献', prop: '顺序', say: '顺序编码制时按正文标注的序号依次列出（著者－出版年制按文种、著者字顺和出版年）', value: '编码顺序', unit: '无', source: spec('2.4.1 参考文献', '参考文献表采用顺序编码制组织时，各篇文献应按正文部分标注的序号依次列出') },
  {
    id: 'ref.entry', part: '参考文献', prop: '其他', say: '各项之间用小黑点“.”，文献末不加标点；作者超过三位只著录三位，加“等”', value: '按 GB/T 7714—2015 著录', unit: '无',
    source: spec('2.4.1 参考文献（注意）', '（1）各项目之间的标点符号用 Times New Roman 小黑点“.”，文献末不加标点符号'),
    note: '规则的示例文献末不加标点，模板的示例文献末加“.”，照规则。著录内容引擎不改。',
  },
  { id: 'ref.font', part: '参考文献', prop: '字体', say: '宋体', value: '宋体', unit: '无', source: spec(R_REF.clause, R_REF.quote), check: { metric: 'font', of: '参考文献', script: 'cjk', target: '宋体' } },
  { id: 'ref.latin', part: '参考文献', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无', source: spec('2.4.1 参考文献（注意）', '（1）各项目之间的标点符号用 Times New Roman 小黑点“.”', '模板参考文献条目用文档默认的 Times New Roman'), check: { metric: 'font', of: '参考文献', script: 'latin', target: TNR } },
  { id: 'ref.size', part: '参考文献', prop: '字号', say: '五号', value: '五号', unit: '字号名', source: spec(R_REF.clause, R_REF.quote), check: { metric: 'font-size', of: '参考文献', target: 10.5, tol: T } },
  { id: 'ref.align', part: '参考文献', prop: '对齐', say: '左对齐', value: 'left', unit: '无', ...tpl('参考文献条目左对齐') },
  { id: 'ref.label', part: '参考文献', prop: '编号格式', say: '序号用方括号，如 [1]', value: '[1]', unit: '无', ...tpl('参考文献条目的自动编号“[%1]”', { agrees: ref('2.4.1 参考文献（顺序编码制参考文献表示例）', '[1] 刘国钧, 陈绍业, 王凤哲. 图书馆目录[M]') }), check: { metric: 'text', of: '参考文献', pattern: '^\\[\\d+\\]' } },
  { id: 'ref.label-sep', part: '参考文献', prop: '分隔符', say: '序号后用制表位对齐到 21 磅', value: 8.75, unit: '磅', ...tpl('编号后跟制表符，正文从 420 缇（21 磅）处起；“[1]”宽 12.25 磅，到正文空 8.75 磅') },
  { id: 'ref.hang', part: '参考文献', prop: '悬挂缩进', say: '悬挂缩进 21 磅（回行与首行正文对齐）', value: 21, unit: '磅', ...tpl('编号的悬挂缩进 420 缇（21 磅）') },
  { id: 'ref.pitch', part: '参考文献', prop: '行距', say: '单倍行距', value: 15.6, unit: '磅', source: spec(R_REF.clause, R_REF.quote), note: '换算：五号单倍、对齐网格，一行占 1 格 15.6（换算办法见档案开头，没有在 Word 上验证）。', check: { metric: 'pitch', of: '参考文献', target: 15.6, tol: T } },
  { id: 'gap.ref-ref', part: '参考文献', prop: '段前', pair: { from: '参考文献', to: '参考文献' }, say: '条目之间不另空', value: 15.6, unit: '磅', ...calc('条目段前段后 0，同条目内行距 15.6。'), check: { metric: 'gap', from: '参考文献', to: '参考文献', target: 15.6, tol: T } },
  { id: 'gap.h1-ref', part: '参考文献', prop: '段前', pair: { from: '一级标题', to: '参考文献' }, say: '标题段后半行', value: 29.18, unit: '磅', ...calc('标题同章标题（行底到基线 9.73，段后 7.8），第一条五号单倍一行基线在行顶下 11.65：29.18。'), check: { metric: 'gap', from: '一级标题', to: '参考文献', target: 29.18, tol: T } },

  // ------------------------------------------------------------ 致谢、附录、作者简历、书脊
  { id: 'ack.content', part: '致谢', prop: '内容', say: '致谢对象限于对课题工作、论文完成有较重要帮助的人员', value: '致谢', unit: '无', source: spec('2.2.3 致谢', '致谢对象限于对课题工作、毕业论文（设计）完成等方面有较重要帮助的人员') },
  { id: 'ack.title.align', part: '致谢', prop: '对齐', slot: 'title', say: '标题“致谢”居中', value: 'center', unit: '无', ...tpl('“致谢”标题仿宋三号加粗居中，单倍行距，段前段后 0.5 行') },
  { id: 'ack.position', part: '致谢', prop: '其他', say: '致谢在前置部分：承诺书之后、摘要之前', value: '承诺书之后', unit: '无', source: spec('1.1 前置部分', '(5) 致谢'), note: '模板致谢标题仿宋三号加粗居中，正文“小四号或12磅仿宋，1.5倍行距”。引擎按 all.order 的顺序把致谢排在前置部分（罗马数字页码）。' },
  { id: 'appendix.need', part: '附录', prop: '其他', say: '附录不是必需的', value: '可选', unit: '无', source: spec('2.4.2 附录', '附录作为主体部分的补充，并不是必需的') },
  { id: 'appendix.title', part: '附录', prop: '对齐', slot: 'title', say: '附录编号、附录标题各占一行，居中；每个附录通常另起页', value: 'center', unit: '无', source: spec('2.4.2 附录', '附录编号、附录标题各占一行，置于附录条文之上居中位置。每个附录通常应另起页') },
  { id: 'cv.content', part: '作者信息', prop: '内容', say: '作者简历：教育经历、工作经历、攻读学位期间发表的论文和完成的工作', value: '教育经历,工作经历,发表论文,完成的工作', unit: '无', source: spec('2.4.4 作者简历', '包括教育经历、工作经历、攻读学位期间发表的论文和完成的工作等'), note: '模板的作者简历示例：姓名、性别、民族、出生年月、籍贯、学习经历、获奖情况、参加项目、发表的学术论文，“小四号或12磅仿宋，1.5倍行距”。' },
  { id: 'cv.title.align', part: '成果清单', prop: '对齐', slot: 'title', say: '标题“作者简历”居中', value: 'center', unit: '无', ...tpl('“作者简历”标题段落居中，段前段后 0.5 行') },
  { id: 'spine.content', part: '书脊', prop: '内容', say: '书脊印题目、毕业年份（如“二〇一七届”）、浙江大学', value: '题目,届别,浙江大学', unit: '无', source: spec('3 书脊格式示例', '题目二〇一七届浙江大学'), note: '书脊示例上下各留“3cm 左右”，“二〇一七届”指毕业年份。引擎不排书脊。' },
]

export const zjuUndergraduate: Profile = {
  id: 'zju-undergraduate',
  name: '浙江大学本科生毕业论文（设计）',
  version: '2026-11-17',
  basis:
    '规则：《浙江大学本科生毕业论文（设计）编写规则》（本科生院，2018 年版，现行；艺术与考古学院 2024-06-12 等三个学院页面挂的同一份）和官方参考格式（Word 模板）上的括注，' +
    '全文在 reference/zju-undergraduate-spec.txt。规则没写的：读官方参考格式的样式设置；要基线距离的按 Word 文档网格换算（没有在 Word 里验证）。' +
    '都没有的取通用档案 generic-cn。学院自己的要求不写进来。',
  items,
}

// 前置部分（封面、承诺书、摘要、关键词）的格式项，见 zju-undergraduate.front.ts
import { zjuUndergraduateFront } from './zju-undergraduate.front.ts'
zjuUndergraduate.items.push(...zjuUndergraduateFront)

// 正文块（公式、脚注、表的单位行）的格式项，见 zju-undergraduate.body.ts
import { zjuUndergraduateBody } from './zju-undergraduate.body.ts'
zjuUndergraduate.items.push(...zjuUndergraduateBody)
