// 内置档案：浙江大学研究生学位论文（先按硕士；博士和硕士不同的地方写在 note 里）。
//
// 依据和出处（三种，按这个顺序取）：
//   - spec：《浙江大学研究生学位论文编写规则》（浙大研院〔2008〕17 号）。2026-11 查到的现行版本仍是这一份：研究生院官网
//     2008-09-22 的通知页挂的就是它，软件学院 2025-04-10 转发的 Word 也是同一份。规则全文（含附件 1–5 的封面、题名页、
//     声明、目次页、正文编排格式）存在 reference/zju-format-spec.txt；quote 都能在里面逐字找到（空白不计）。
//   - sample：规则没写、但能从社区模板 zjuthesis（TheNetAdmin/zjuthesis v10.0.1，LaTeX）的示例成品 PDF 上量的
//     （qa/zju/raw/zjuthesis-graduate-master-general-thesis-final.pdf，mutool 量，坐标 pt，y 指基线）。它不是学校官方范文，
//     note 里都写明，并写量了几处。zjuthesis 是 LaTeX 排的，页面上下撑开（flushbottom）时段落、标题之间的距离会被拉长，
//     所以距离取没被拉长的那一处（几处里最小的），范围写在 note 里。
//   - default：两边都没有的，取通用档案 generic-cn 的值，或由别的项换算（写明怎么换算的）。
// 规则和 zjuthesis 对不上的地方照规则，note 里写明 zjuthesis 的做法和数值。
//
// 规则里写了、引擎还排不出来的，格式项照规则写，note 里写明引擎现在排成什么样。

import type { FormatItem, Profile } from '../profile.ts'
import { dflt, gen, off, ref, spec, T, TNR, zj } from './zju-graduate.shared.ts'

const CM25 = 70.866 // 2.5 厘米，pt

// 常用的规则原句
const R_BODY = ref('附件 5 学位论文正文编排格式', '(仿宋小四号或12磅,1.5倍行距)')
const R_H1 = ref('附件 5 学位论文正文编排格式', '1 (章的标题----小三号仿宋加黑)')
const R_H2 = ref('附件 5 学位论文正文编排格式', '1.1 （节的标题----四号仿宋加黑）')
const R_LEFT = ref('2.2.2.1 章节标号', '章、节编号全部顶格排，编号与标题之间空 1 个字的间隙')
const R_NUM = ref('2.2.2.1 章节标号', '如“1”，“1.1”，“1.1.1”等')
const R_HEADER = ref('2.2.2.3 页码、页眉编写规则', '页眉、页脚文字均采用小五号宋体，左侧页眉为“浙江大学博（硕）士学位论文”，右侧为一级标题名称')
const R_PAGENUM = ref('2.2.2.3 页码、页眉编写规则', '单面复印时页码排在页脚居中位置，双面复印时页码分别按左右侧排列')
const R_FIGNUM = ref('2.2.2.2 图、表等标号', '论文中的图、表、附注、公式、算式等，一律用阿拉伯数字分章依序连续编码')
const R_REF = ref('2.3.1 参考文献', '其著录项目和著录格式遵照 GB/T 7714 －2005 的规定执行')

const items: FormatItem[] = [
  // ------------------------------------------------------------ 纸张、版心
  {
    id: 'page.paper', part: '纸张', prop: '纸张大小', say: 'A4 纸', value: 'A4', unit: '无',
    ...zj('页面 595.28 × 841.89（39 页都一样）', 39, { note: '规则没写纸张大小；学校发的规则 PDF 本身也是 A4。' }),
    check: { metric: 'paper', target: { width: 595.276, height: 841.89 }, tol: 0.1 },
  },
  {
    id: 'page.duplex', part: '全文', prop: '单双面', say: '单面印刷，页码在页脚居中（规则也允许双面，双面时页码分列左右）', value: '单面', unit: '无',
    source: spec(R_PAGENUM.clause, R_PAGENUM.quote),
    note: '规则两种都允许，这一版取单面。值给引擎读：改成“双面”时，页码按 pagenum.align.odd、pagenum.align.even 奇数页靠右、偶数页靠左，主体部分从奇数页（右页）起（背面补空白页）。zjuthesis 默认双面（TwoSide=true），页码奇数页靠右、偶数页靠左，空出的背面页另插空白页。',
  },
  {
    id: 'page.margin-left', part: '页边距', prop: '左边距', say: '左边距 2.5 厘米', value: 2.5, unit: '厘米',
    ...zj('每页正文行最靠左的左端 70.87，即 2.5 厘米（模板 geometry 的 hmargin 2.5cm）', 13),
    check: { metric: 'margin-left', of: '正文', target: CM25, tol: T },
  },
  {
    id: 'page.margin-right', part: '页边距', prop: '右边距', say: '右边距 2.5 厘米', value: 2.5, unit: '厘米',
    ...zj('两端对齐的整行右端 524.41–524.42，到纸张右边 70.86–70.87，即 2.5 厘米', 13),
    check: { metric: 'margin-right', of: '正文', target: CM25, tol: T },
  },
  {
    id: 'page.top', part: '页边距', prop: '上边距', say: '上边距同 zjuthesis（每页第一行的位置）', value: 91.94, unit: '磅',
    ...zj('满页正文（第 31 页，29 行）首行基线到纸张上沿 91.94', 1, { note: '值是满页正文首行基线距纸张上沿，不是 Word 的页边距。规则没写页边距；zjuthesis 的设置是上下 2.0 厘米（含页眉页脚）、左右 2.5 厘米。' }),
    check: { metric: 'position', of: '正文', target: 91.94, tol: T },
  },
  {
    id: 'page.bottom', part: '页边距', prop: '下边距', say: '下边距同 zjuthesis（每页最后一行的位置）', value: 747.14, unit: '磅',
    ...zj('满页正文末行基线到纸张上沿 747.14：首行 91.94 加 28 个行距 23.4', 1),
    check: { metric: 'last-baseline', of: '正文', target: 747.14, tol: T },
  },
  {
    id: 'page.bottom.limit', part: '页边距', prop: '下边距', slot: 'limit', say: '每页正文最低排到满页正文末行的位置', value: 747.14, unit: '磅',
    source: dflt('版心下边界取满页正文末行基线 747.14（page.bottom）：被标题、表格打乱行格的页上，正文末行也不低于它。zjuthesis 被公式、标题打乱的页上正文末行到过 755.31（第 28–30 页，LaTeX 把页面撑满），这里不照它。'),
    note: '值给引擎读：正文行的基线最低到这里，再低的挪到下一页。不写这一项时引擎给半行余量（满页排 29 行，打乱的页上末行可能比 747.14 低不到半行）。',
  },
  {
    id: 'body.lines', part: '正文', prop: '数量', say: '每页 29 行', value: 29, unit: '行',
    ...zj('满页正文 29 行（第 31 页）', 1),
    check: { metric: 'lines-per-page', of: '正文', target: 29, tol: 0 },
  },

  // ------------------------------------------------------------ 正文
  {
    id: 'body.font', part: '正文', prop: '字体', say: '仿宋', value: '仿宋', unit: '无',
    source: spec(R_BODY.clause, R_BODY.quote, 'zjuthesis 正文也是仿宋（FangSong）'),
    check: { metric: 'font', of: '正文', script: 'cjk', target: '仿宋' },
  },
  {
    id: 'body.latin', part: '正文', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无',
    ...zj('正文里的西文和数字是 Times New Roman', 13),
    check: { metric: 'font', of: '正文', script: 'latin', target: TNR },
  },
  {
    id: 'body.size', part: '正文', prop: '字号', say: '小四号（12 磅）', value: '小四', unit: '字号名',
    source: spec(R_BODY.clause, R_BODY.quote, 'zjuthesis 正文 12 磅'),
    check: { metric: 'font-size', of: '正文', target: 12, tol: T },
  },
  {
    id: 'body.pitch', part: '正文', prop: '行距', say: '1.5 倍行距', value: 23.4, unit: '磅',
    source: spec(R_BODY.clause, R_BODY.quote, 'zjuthesis 正文同一段相邻两行的基线距离 23.4（76 处里 68 处正好 23.4，其余是 23.39、23.41）'),
    note: '换算：规则写“1.5 倍行距”。Word 里小四号中文字体的单倍行距按 15.6 磅算（字号的 1.3 倍，也是 Word 默认文档网格的行高），1.5 倍是 23.4 磅；zjuthesis 用 \\linespread{1.625}（12 × 1.2 × 1.625 = 23.4）模仿 Word 的 1.5 倍，量得也是 23.4。本机没有 Word，Word 那一半没有实测。',
    check: { metric: 'pitch', of: '正文', target: 23.4, tol: T },
  },
  {
    id: 'gap.body-body', part: '正文', prop: '段前', pair: { from: '正文', to: '正文' }, say: '段前段后不空行', value: 23.4, unit: '磅',
    ...zj('上一段末行到下一段首行的基线距离，没被拉长的页上是 23.4', 18, { note: 'zjuthesis 是 LaTeX 排的，页面上下撑开时段与段之间被拉长（23.56、24.07、30.05），取没被拉长的值。' }),
    check: { metric: 'gap', from: '正文', to: '正文', target: 23.4, tol: T },
  },
  {
    id: 'body.indent', part: '正文', prop: '首行缩进', say: '段首空 2 个字，回行顶格', value: 2, unit: '字符',
    source: spec('2.2.2.1 章节标号', '正文另起行，前空 2 个字起排，回行时顶格排', 'zjuthesis 段首比续行右移 24 磅'),
    check: { metric: 'indent', of: '正文', target: 24, tol: 0.1 },
  },
  {
    id: 'body.align', part: '正文', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无',
    ...zj('除段末行外，行的右端都顶到版心右边界', 13),
    check: { metric: 'align', of: '正文', target: 'justify' },
  },

  // ------------------------------------------------------------ 章标题
  {
    id: 'h1.font', part: '一级标题', prop: '字体', say: '仿宋', value: '仿宋', unit: '无',
    source: spec(R_H1.clause, R_H1.quote, 'zjuthesis 章标题是仿宋加粗、编号 Times New Roman 粗体'),
    check: { metric: 'font', of: '一级标题', script: 'cjk', target: '仿宋' },
    note: '加粗用浏览器的合成粗体，PDF 里的字体名可能认不出（已知偏差，各档案都一样）。',
  },
  {
    id: 'h1.latin', part: '一级标题', prop: '西文字体', say: '编号和西文用 Times New Roman', value: TNR, unit: '无',
    ...zj('章标题的编号“1”“2”是 Times New Roman 粗体', 4),
  },
  {
    id: 'h1.size', part: '一级标题', prop: '字号', say: '小三号', value: '小三', unit: '字号名',
    source: spec(R_H1.clause, R_H1.quote, 'zjuthesis 章标题 15 磅'),
    check: { metric: 'font-size', of: '一级标题', target: 15, tol: T },
  },
  {
    id: 'h1.bold', part: '一级标题', prop: '加粗', say: '加黑', value: true, unit: '无',
    source: spec(R_H1.clause, R_H1.quote),
    check: { metric: 'bold', of: '一级标题', target: true },
  },
  {
    id: 'h1.align', part: '一级标题', prop: '对齐', say: '顶格', value: 'left', unit: '无',
    source: spec(R_LEFT.clause, R_LEFT.quote, 'zjuthesis 章标题顶格（左端 70.87）'),
    check: { metric: 'align', of: '一级标题', target: 'left' },
    note: '摘要、参考文献、致谢等不编号的标题也按章标题排（顶格），目次的标题居中（toc.title.align）。zjuthesis 的摘要、参考文献标题也顶格，目录标题居中、三号。',
  },
  {
    id: 'h1.position', part: '一级标题', prop: '位置', say: '章标题在页面上的位置同 zjuthesis', value: 133.15, unit: '磅',
    ...zj('另起页的标题（各章、摘要、Abstract、致谢、附录、作者简历）基线到纸张上沿 133.15（9 处里 8 处，第 1 章 133.30）', 9, { note: '参考文献标题在 121.90（biblatex 的标题另有间距），不计。' }),
    check: { metric: 'position', of: '一级标题', target: 133.15, tol: T },
  },
  {
    id: 'h1.start', part: '一级标题', prop: '起始规则', say: '每一章另起页', value: 'page', unit: '无',
    source: spec('2.2 主体部份', '主体部分应从另页右页开始，每一章应另起页'),
    check: { metric: 'starts-page', of: '一级标题', target: 'any' },
    note: '单面印刷时每页都是右页，主体部分另起一页即可。双面印刷时主体部分从奇数页起（page.duplex 写“双面”时引擎这样排；这一版按单面排）。zjuthesis 双面，每章从奇数页起。',
  },
  {
    id: 'h1.label', part: '一级标题', prop: '编号格式', say: '用阿拉伯数字：1、2、3……', value: '1', unit: '无',
    source: spec(R_NUM.clause, R_NUM.quote),
    check: { metric: 'text', of: '一级标题', pattern: '^\\d+(?![.．\\d])' },
  },
  {
    id: 'h1.sep', part: '一级标题', prop: '分隔符', say: '编号与标题之间空 1 个字', value: 1, unit: '字',
    source: spec(R_LEFT.clause, R_LEFT.quote, 'zjuthesis 章编号和标题之间 15 磅，一个小三号字宽'),
  },
  {
    id: 'h1.lines', part: '一级标题', prop: '其他', say: '章的标题占 2 行', value: '占 2 行', unit: '无',
    source: spec('2.2.2.1 章节标号', '章的标题占 2 行'),
    note: '规则没说“占 2 行”怎么量。这里章标题的位置和前后距离取 zjuthesis 实测（标题基线 133.15，到下面正文 29.53），没有按“2 行”另行换算；学院另有解释时改 h1.position 和 gap.h1-*。',
  },
  {
    id: 'h1.pitch', part: '一级标题', prop: '行距', say: '标题换行时行距同正文', value: 23.4, unit: '磅',
    source: dflt('zjuthesis 的章标题都是一行，量不到换行的行距；取正文行距。'),
  },
  {
    id: 'gap.h1-body', part: '一级标题', prop: '段后', pair: { from: '一级标题', to: '正文' }, say: '章标题与下面正文的距离同 zjuthesis', value: 29.53, unit: '磅',
    ...zj('章标题基线到下面正文首行基线 29.53（第 1 章）', 1),
    check: { metric: 'gap', from: '一级标题', to: '正文', target: 29.53, tol: T },
  },
  {
    id: 'gap.h1-h2', part: '二级标题', prop: '段前', pair: { from: '一级标题', to: '二级标题' }, say: '章标题与紧跟的节标题的距离同 zjuthesis', value: 33.28, unit: '磅',
    ...zj('章标题基线到紧跟的节标题基线 33.28（两处一样）', 2),
    check: { metric: 'gap', from: '一级标题', to: '二级标题', target: 33.28, tol: T },
  },

  // ------------------------------------------------------------ 节标题（1.1）
  {
    id: 'h2.font', part: '二级标题', prop: '字体', say: '仿宋', value: '仿宋', unit: '无',
    source: spec(R_H2.clause, R_H2.quote, 'zjuthesis 节标题是仿宋加粗'),
    check: { metric: 'font', of: '二级标题', script: 'cjk', target: '仿宋' },
  },
  {
    id: 'h2.latin', part: '二级标题', prop: '西文字体', say: '编号和西文用 Times New Roman', value: TNR, unit: '无',
    ...zj('节标题的编号是 Times New Roman 粗体', 6),
    check: { metric: 'font', of: '二级标题', script: 'latin', target: TNR },
  },
  {
    id: 'h2.size', part: '二级标题', prop: '字号', say: '四号', value: '四号', unit: '字号名',
    source: spec(R_H2.clause, R_H2.quote, 'zjuthesis 节标题 14 磅'),
    check: { metric: 'font-size', of: '二级标题', target: 14, tol: T },
  },
  {
    id: 'h2.bold', part: '二级标题', prop: '加粗', say: '加黑', value: true, unit: '无',
    source: spec(R_H2.clause, R_H2.quote),
    check: { metric: 'bold', of: '二级标题', target: true },
  },
  {
    id: 'h2.align', part: '二级标题', prop: '对齐', say: '顶格', value: 'left', unit: '无',
    source: spec(R_LEFT.clause, R_LEFT.quote),
    check: { metric: 'align', of: '二级标题', target: 'left' },
  },
  {
    id: 'h2.indent', part: '二级标题', prop: '首行缩进', say: '顶格', value: 0, unit: '字符',
    source: spec(R_LEFT.clause, R_LEFT.quote, 'zjuthesis 节标题左端 70.87'),
    check: { metric: 'inset', of: '二级标题', target: 0, tol: T },
  },
  {
    id: 'h2.label', part: '二级标题', prop: '编号格式', say: '1.1、1.2……（数字之间用小圆点，末位不加点）', value: '1.1', unit: '无',
    source: spec(R_NUM.clause, R_NUM.quote),
    check: { metric: 'text', of: '二级标题', pattern: '^\\d+[.．]\\d+(?![.．\\d])' },
  },
  {
    id: 'h2.sep', part: '二级标题', prop: '分隔符', say: '编号与标题之间空 1 个字', value: 1, unit: '字',
    source: spec(R_LEFT.clause, R_LEFT.quote, 'zjuthesis 节编号和标题之间 14 磅，一个四号字宽'),
  },
  {
    id: 'h2.pitch', part: '二级标题', prop: '行距', say: '标题换行时行距同正文', value: 23.4, unit: '磅',
    source: dflt('zjuthesis 的节标题都是一行，量不到换行的行距；取正文行距。'),
  },
  {
    id: 'gap.body-h2', part: '二级标题', prop: '段前', pair: { from: '正文', to: '二级标题' }, say: '节标题与上面正文的距离同 zjuthesis', value: 46.37, unit: '磅',
    ...zj('正文末行基线到下面节标题基线 46.37、49.55，取小的一处', 2, { note: '49.55 那一页被拉长了（同页段距 24.07）。' }),
    check: { metric: 'gap', from: '正文', to: '二级标题', target: 46.37, tol: T },
  },
  {
    id: 'gap.h2-body', part: '二级标题', prop: '段后', pair: { from: '二级标题', to: '正文' }, say: '节标题与下面正文的距离同 zjuthesis', value: 35.29, unit: '磅',
    ...zj('节标题基线到下面正文首行基线 35.29、35.61、36.66、48.84，取没被拉长的一处（第 7 页，不满页）', 4),
    check: { metric: 'gap', from: '二级标题', to: '正文', target: 35.29, tol: T },
  },

  // ------------------------------------------------------------ 三级标题（1.1.1）
  {
    id: 'h3.font', part: '三级标题', prop: '字体', say: '仿宋（同正文）', value: '仿宋', unit: '无',
    source: spec('附件 5 学位论文正文编排格式（“1.2.1”一段）', '(仿宋小四号或12磅,1.5倍行距)'),
    check: { metric: 'font', of: '三级标题', script: 'cjk', target: '仿宋' },
    note: '附件 5 里“1.2.1”“1.2.2”后面直接接正文，整段注“仿宋小四号或12磅,1.5倍行距”，只有章、节标题注“加黑”。',
  },
  {
    id: 'h3.latin', part: '三级标题', prop: '西文字体', say: '编号和西文用 Times New Roman', value: TNR, unit: '无',
    ...zj('“1.1.1”这一级的编号是 Times New Roman', 2),
  },
  {
    id: 'h3.size', part: '三级标题', prop: '字号', say: '小四号（同正文）', value: '小四', unit: '字号名',
    source: spec('附件 5 学位论文正文编排格式（“1.2.1”一段）', '(仿宋小四号或12磅,1.5倍行距)', 'zjuthesis 这一级也是 12 磅'),
    check: { metric: 'font-size', of: '三级标题', target: 12, tol: T },
  },
  {
    id: 'h3.bold', part: '三级标题', prop: '加粗', say: '不加黑（同正文）', value: false, unit: '无',
    source: spec('附件 5 学位论文正文编排格式（“1.2.1”一段）', '(仿宋小四号或12磅,1.5倍行距)'),
    check: { metric: 'bold', of: '三级标题', target: false },
    note: '规则和 zjuthesis 对不上，照规则：附件 5 的“1.2.1”一级按正文写（仿宋小四号，不注“加黑”）。zjuthesis 把这一级排成加粗、单独一行（Times New Roman 粗体编号加仿宋粗体）。',
  },
  {
    id: 'h3.align', part: '三级标题', prop: '对齐', say: '顶格', value: 'left', unit: '无',
    source: spec(R_LEFT.clause, R_LEFT.quote, '附件 5 的“1.2.1”顶格'),
    check: { metric: 'align', of: '三级标题', target: 'left' },
  },
  {
    id: 'h3.indent', part: '三级标题', prop: '首行缩进', say: '顶格', value: 0, unit: '字符',
    source: spec(R_LEFT.clause, R_LEFT.quote),
    check: { metric: 'inset', of: '三级标题', target: 0, tol: T },
  },
  {
    id: 'h3.label', part: '三级标题', prop: '编号格式', say: '1.1.1、1.1.2……', value: '1.1.1', unit: '无',
    source: spec(R_NUM.clause, R_NUM.quote),
    check: { metric: 'text', of: '三级标题', pattern: '^\\d+[.．]\\d+[.．]\\d+(?![.．\\d])' },
  },
  {
    id: 'h3.sep', part: '三级标题', prop: '分隔符', say: '编号与标题之间空 1 个字', value: 1, unit: '字',
    source: spec(R_LEFT.clause, R_LEFT.quote, 'zjuthesis 这一级编号和标题之间 12 磅'),
  },
  {
    id: 'h3.pitch', part: '三级标题', prop: '行距', say: '标题换行时行距同正文', value: 23.4, unit: '磅',
    source: spec(R_BODY.clause, R_BODY.quote),
  },
  {
    id: 'gap.body-h3', part: '三级标题', prop: '段前', pair: { from: '正文', to: '三级标题' }, say: '与上面正文的距离同 zjuthesis（推算）', value: 44.76, unit: '磅',
    source: dflt(
      'zjuthesis 示例成品里正文接“1.1.1”标题的两处都在被拉长的页上（56.31、81.36），量不准。模板源码里节和这一级的 beforeskip、afterskip 相同（都是 13pt），所以按节推：正文到节 46.37，减去节到正文、这一级到正文之差（35.29 − 33.68 = 1.61），得 44.76。',
    ),
    check: { metric: 'gap', from: '正文', to: '三级标题', target: 44.76, tol: T },
  },
  {
    id: 'gap.h3-body', part: '三级标题', prop: '段后', pair: { from: '三级标题', to: '正文' }, say: '与下面正文的距离同 zjuthesis', value: 33.68, unit: '磅',
    ...zj('“1.1.1”标题基线到下面正文首行基线 33.68、44.71，取小的一处', 2),
    check: { metric: 'gap', from: '三级标题', to: '正文', target: 33.68, tol: T },
  },

  // ------------------------------------------------------------ 四级标题（1.1.1.1）
  {
    id: 'h4.font', part: '四级标题', prop: '字体', say: '仿宋', value: '仿宋', unit: '无',
    ...zj('“1.2.1.1”这一级是仿宋 12 磅、不加粗，编号 Times New Roman', 1, { note: '规则只给了编号示例“1.1.1.1 ××××（根据需要，也可设三级节标题）”，没写字体字号。' }),
    check: { metric: 'font', of: '四级标题', script: 'cjk', target: '仿宋' },
  },
  { id: 'h4.latin', part: '四级标题', prop: '西文字体', say: '编号和西文用 Times New Roman', value: TNR, unit: '无', ...zj('“1.2.1.1”的编号是 Times New Roman', 1) },
  { id: 'h4.size', part: '四级标题', prop: '字号', say: '小四号', value: '小四', unit: '字号名', ...zj('“1.2.1.1”这一级 12 磅', 1), check: { metric: 'font-size', of: '四级标题', target: 12, tol: T } },
  { id: 'h4.bold', part: '四级标题', prop: '加粗', say: '不加黑', value: false, unit: '无', ...zj('“1.2.1.1”这一级不加粗', 1), check: { metric: 'bold', of: '四级标题', target: false } },
  { id: 'h4.align', part: '四级标题', prop: '对齐', say: '顶格', value: 'left', unit: '无', source: spec(R_LEFT.clause, R_LEFT.quote, 'zjuthesis 这一级顶格') },
  { id: 'h4.indent', part: '四级标题', prop: '首行缩进', say: '顶格', value: 0, unit: '字符', source: spec(R_LEFT.clause, R_LEFT.quote) },
  {
    id: 'h4.label', part: '四级标题', prop: '编号格式', say: '1.1.1.1（根据需要设）', value: '1.1.1.1', unit: '无',
    source: spec('2.2.2.1 章节标号（例）', '1.1.1.1 ××××（根据需要，也可设三级节标题）'),
  },
  {
    id: 'h4.sep', part: '四级标题', prop: '分隔符', say: '编号与标题之间空 1 个字', value: 1, unit: '字',
    source: spec(R_LEFT.clause, R_LEFT.quote),
    note: 'zjuthesis 这一级编号后只空一个西文空格，照规则空 1 个字。',
  },
  { id: 'h4.pitch', part: '四级标题', prop: '行距', say: '标题换行时行距同正文', value: 23.4, unit: '磅', source: dflt('zjuthesis 的这一级标题都是一行；取正文行距。') },
  {
    id: 'gap.h4-body', part: '四级标题', prop: '段后', pair: { from: '四级标题', to: '正文' }, say: '与下面正文的距离同 zjuthesis', value: 32.52, unit: '磅',
    ...zj('“1.2.1.1”标题基线到下面正文首行基线 32.52', 1, { note: '那一页被拉长了（同页段距 24.07），量得的值偏大，没有别的地方可量。' }),
  },
  {
    id: 'gap.body-h4', part: '四级标题', prop: '段前', pair: { from: '正文', to: '四级标题' }, say: '与上面正文的距离（推算）', value: 32.52, unit: '磅',
    source: dflt('zjuthesis 示例成品里没有正文接“1.1.1.1”标题的地方；模板源码里这一级的 beforeskip、afterskip 都是 0，上下对称，取它到下面正文的实测值 32.52。'),
  },

  // ------------------------------------------------------------ 标题的通用要求
  {
    id: 'heading.numbering', part: '全文', prop: '编号格式', say: '各层次标题一律用阿拉伯数字连续标号，层次之间用小圆点，末位数字后不加点', value: '1 / 1.1 / 1.1.1', unit: '无',
    source: spec('2.2.2.1 章节标号', '律用阿拉伯数字连续标号；不同层次的数字之间用小圆点“．”相隔，末位数字后面不加点号'),
    note: '引擎不改正文的编号文字；原稿写成“第一章”“一、”的，检查时各级标题的编号格式项会报不通过。',
  },
  {
    id: 'all.order', part: '全文', prop: '顺序', say: '封面、题名页、英文题名页（硕士可省）、独创性声明、致谢、摘要、目次、正文、参考文献、附录、作者简历',
    value: '封面,题名页,英文题名页,独创性声明,勘误页,致谢,序言,摘要,目次,插图和附表清单,缩写符号清单,引言,正文,结论,参考文献,附录,索引,作者简历', unit: '无',
    source: spec('1 学位论文基本结构', '学位论文基本结构包括前置部份、主体部份和结尾部份'),
    note: '规则 1.1–1.3 依次列出各部分：致谢在前置部分（独创性声明之后、摘要之前），作者简历在结尾。值给引擎读：引擎按这个顺序排，第一个“引言”“正文”“结论”之前的是前置部分（罗马数字页码），之后的是主体和结尾部分（阿拉伯数字页码）；封面、题名页、声明不编页码。文档模型里没有的部分（勘误页、序言、插图和附表清单、缩写符号清单、索引）跳过。规则 1.3 结尾部份还列了封底，封底不是版式数值，引擎不排、不查（书脊同）。',
  },

  // ------------------------------------------------------------ 引用标注
  {
    id: 'cite.standard', part: '引用标注', prop: '著录标准', say: '按 GB/T 7714—2005，顺序编码制或著者－出版年制，全文统一', value: 'GB/T 7714-2005', unit: '无',
    source: spec('2.2.1.2 正文（引文标注）', '论文中引用的文献的标注方法遵照 GB/T 7714 －2005 ，可采用顺序编码制，也可采用著者－出版年制，但全文必须统一'),
  },
  {
    id: 'cite.format', part: '引用标注', prop: '编号格式', say: '顺序编码制：序号放在方括号里，如 [25]', value: '[1]', unit: '无',
    source: spec('2.2.1.2 正文（引文标注，顺序编码制示例）', '[25]；之后，他又描述了西里西亚第 3 条大型的近南北向构造'),
    check: { metric: 'text', of: '引用标注', pattern: '^\\[\\d+([,，\\-–]\\d+)*\\]$' },
    note: '用著者－出版年制的论文，这一项会报不通过（引擎只认方括号的上标序号）。',
  },
  {
    id: 'cite.position', part: '引用标注', prop: '位置', say: '照原稿（规则没有规定必须上标；原稿是上标的排上标，平排的排平排）', value: 'asis', unit: '无',
    source: spec('2.2.1.2 正文（引文标注，顺序编码制示例）', '[25]；之后，他又描述了西里西亚第 3 条大型的近南北向构造', '规则 PDF 里示例的 [25]、[26] 是 6.96 磅的上标；zjuthesis 也是上标'),
    note: '值给引擎读：asis 是照原稿，每一处引用标注按原稿里是不是上标排（Doc 的引用标注 sup；读入没记下的按上标排）；检查不判这一项的对错。规则只要求遵照 GB/T 7714，没有规定位置；规则示例和 zjuthesis 是上标，所以原稿上标的照排上标、字号按 cite.size。',
  },
  {
    id: 'cite.size', part: '引用标注', prop: '字号', say: '上标，约 8 磅', value: 8, unit: '磅',
    ...zj('正文里的上标引用序号 7.97 磅（比正文基线高 4.35）', 1),
    check: { metric: 'font-size', of: '引用标注', target: 8, tol: T },
  },

  // ------------------------------------------------------------ 页眉、页码
  {
    id: 'header.content.left', part: '页眉', prop: '内容', slot: 'left', say: '左侧写“浙江大学博（硕）士学位论文”（按学位层次）', value: 'text:浙江大学{degreeLevel|硕士}学位论文', unit: '无',
    source: spec(R_HEADER.clause, R_HEADER.quote, 'zjuthesis 页眉左“浙江大学硕士学位论文”，左端 70.87'),
    note: '值给引擎读：text: 后面是固定文字，{degreeLevel|硕士} 取 Doc.meta.degreeLevel（博士写“博士”、硕士写“硕士”）；没给时按“硕士”写并提醒。',
  },
  {
    id: 'header.content.right', part: '页眉', prop: '内容', slot: 'right', say: '右侧写一级标题名称', value: 'part', unit: '无',
    source: spec(R_HEADER.clause, R_HEADER.quote, 'zjuthesis 页眉右“1 一个 Chapter”，右端 524.41'),
    note: '值给引擎读：part 是这一页所在部分的标题（章的编号和题名，摘要、参考文献等写它们的标题）。左右两端对齐版心（版心左右边界）。',
  },
  {
    id: 'header.font', part: '页眉', prop: '字体', say: '小五号宋体', value: '宋体', unit: '无',
    source: spec(R_HEADER.clause, R_HEADER.quote, 'zjuthesis 页眉 SimSun 9 磅'),
    check: { metric: 'font', of: '页眉', script: 'cjk', target: '宋体' },
  },
  {
    id: 'header.latin', part: '页眉', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无',
    ...zj('页眉里章编号和西文是 Times New Roman', 13),
  },
  {
    id: 'header.size', part: '页眉', prop: '字号', say: '小五号', value: '小五', unit: '字号名',
    source: spec(R_HEADER.clause, R_HEADER.quote),
    check: { metric: 'font-size', of: '页眉', target: 9, tol: T },
  },
  {
    id: 'header.position', part: '页眉', prop: '位置', say: '页眉位置同 zjuthesis', value: 65.41, unit: '磅',
    ...zj('正文部分页眉文字的基线到纸张上沿 65.41（13 页都一样）', 13),
    check: { metric: 'position', of: '页眉', target: 65.41, tol: T },
  },
  {
    id: 'header.rule', part: '页眉', prop: '线型', say: '页眉下一条单横线（规则也允许上粗下细的文武线）', value: 0.6, unit: '磅',
    ...zj('页眉下的横线：线宽 0.6（mutool trace 量得 0.5978），中线在 68.95、上沿 68.65，左右和版心一样宽（70.87 到 524.41）', 13, {
      agrees: ref('2.2.2.3 页码、页眉编写规则', '页眉下横线可为单横线也可用上粗下细文武线'),
    }),
    check: { metric: 'rule', of: '页眉', target: { top: 68.65, thickness: 0.6, overhang: 0 }, tol: T },
  },
  {
    id: 'header.every', part: '页眉', prop: '起始规则', say: '前置部分、正文和后置部分各页有页眉；封面、题名页、声明不排', value: '前置部分,正文和后置部分', unit: '无',
    source: dflt('规则没写前置部分（致谢、摘要、目次）要不要页眉，照引擎原来的做法：前置部分也排页眉（右侧写所在部分的标题）。封面、题名页、声明不排页眉。'),
    note: '值给引擎读：每页、前置部分、正文和后置部分（同“正文部分”：正文到作者简历，含参考文献、附录），或部分名（摘要、目次……），逗号分隔。zjuthesis 的前置部分只有页码、没有页眉，第 1 章起每页有页眉（量了 39 页）；要照它就把值改成“正文部分”。',
  },
  {
    id: 'pagenum.position', part: '页码', prop: '位置', say: '页码在页脚，位置同 zjuthesis', value: 785.2, unit: '磅',
    ...zj('页码基线到纸张上沿 785.20（前置部分和正文部分一样）', 31),
    check: { metric: 'position', of: '页码', target: 785.2, tol: T },
  },
  {
    id: 'pagenum.font', part: '页码', prop: '字体', say: '小五号宋体', value: '宋体', unit: '无',
    source: spec(R_HEADER.clause, R_HEADER.quote),
  },
  {
    id: 'pagenum.latin', part: '页码', prop: '西文字体', say: '数字用 Times New Roman', value: TNR, unit: '无',
    ...zj('页码数字是 Times New Roman', 31),
    check: { metric: 'font', of: '页码', script: 'latin', target: TNR },
  },
  {
    id: 'pagenum.size', part: '页码', prop: '字号', say: '小五号', value: '小五', unit: '字号名',
    source: spec(R_HEADER.clause, R_HEADER.quote, 'zjuthesis 页码 9 磅'),
    check: { metric: 'font-size', of: '页码', target: 9, tol: T },
  },
  {
    id: 'pagenum.align', part: '页码', prop: '对齐', say: '单面印刷时居中', value: 'center', unit: '无',
    source: spec(R_PAGENUM.clause, R_PAGENUM.quote),
    check: { metric: 'align', of: '页码', target: 'center' },
    note: 'zjuthesis 双面，页码奇数页靠右（右端 524.41）、偶数页靠左（左端 70.87），和这一项不同。双面印刷时用 pagenum.align.odd、pagenum.align.even。',
  },
  {
    id: 'pagenum.align.odd', part: '页码', prop: '对齐', slot: 'odd', say: '双面印刷时奇数页的页码靠右', value: 'right', unit: '无',
    source: spec(R_PAGENUM.clause, R_PAGENUM.quote, 'zjuthesis 双面，奇数页页码右端 524.41'),
    note: '值给引擎读：只在 page.duplex 写“双面”时用（按成品的页序分奇偶）。“按左右侧排列”照 zjuthesis 理解为奇数页（右页）靠右、偶数页（左页）靠左。',
  },
  {
    id: 'pagenum.align.even', part: '页码', prop: '对齐', slot: 'even', say: '双面印刷时偶数页的页码靠左', value: 'left', unit: '无',
    source: spec(R_PAGENUM.clause, R_PAGENUM.quote, 'zjuthesis 双面，偶数页页码左端 70.87'),
    note: '写法同 pagenum.align.odd。',
  },
  {
    id: 'pagenum.every', part: '页码', prop: '起始规则', say: '前置部分、正文和后置部分编页码；封面、题名页、声明不编', value: '前置部分,正文和后置部分', unit: '无',
    source: spec('2.2.2.3 页码、页眉编写规则', '学位论文的页码，前置部分用罗马数字单独编连续码，正文和后置部分用阿拉伯数字编连续码', '附件 4 目次页示例的页码从勘误表（I）起，封面、题名页、声明不编页码'),
    note: '值给引擎读，写法同 header.every：“正文和后置部分”是正文起到作者简历（参考文献、附录、作者简历接着正文编阿拉伯数字）。',
  },
  {
    id: 'pagenum.format', part: '页码', prop: '页码格式', say: '前置部分用罗马数字单独编码，正文和后置部分用阿拉伯数字连续编码', value: 'front:upper-roman,main:arabic', unit: '无',
    source: spec('2.2.2.3 页码、页眉编写规则', '学位论文的页码，前置部分用罗马数字单独编连续码，正文和后置部分用阿拉伯数字编连续码', '附件 4 目次页示例里前置部分的页码是 I、II、Ⅲ、IV（大写）；zjuthesis 同'),
    note: '值给引擎读：front 是摘要、目次，main 是正文到作者简历。封面、声明不编页码。',
  },

  // ------------------------------------------------------------ 目次（目录）
  {
    id: 'toc.title', part: '目录', prop: '内容', say: '标题“目次”', value: '目　次', unit: '无',
    source: spec('2.1.8 目次页', '目次页：论文中内容标题的集合', '附件 4 目次页示例的标题是“目 次”，居中'),
    note: '原稿的目录有自己的标题时用原稿的。目录标题的字体字号按章标题排（小三号仿宋加黑），居中（toc.title.align）。zjuthesis 写“目录”，三号仿宋加粗、居中。',
  },
  {
    id: 'toc.title.align', part: '目录', prop: '对齐', slot: 'title', say: '标题“目次”居中', value: 'center', unit: '无',
    source: spec('2.1.8 目次页', '目次页：论文中内容标题的集合', '附件 4 目次页示例的标题“目 次”居中；zjuthesis 目录标题也居中'),
    note: '值给引擎读：不编号的标题（目次、摘要、参考文献……）的对齐可以和章标题不同，写在各自部位的“对齐”上，slot 为 title。',
  },
  {
    id: 'toc.items', part: '目录', prop: '其他', say: '包括引言（前言）、章节或大标题的序号和名称、小结、参考文献、注释、索引等，另起页', value: '引言（前言）、章节或大标题的序号和名称、小结、参考文献、注释、索引', unit: '无',
    source: spec('2.1.8 目次页', '包括引言（前言）、章节或大标题的序号和名称、小结、参考文献、注释、索引等，排在序言和前言之后另起页'),
    note: '附件 4 的目次还列了勘误表、致谢、序言、摘要、插图和附表清单等前置部分（罗马数字页码）。引擎的目录只列正文部分的标题（文档里有的引言、各章节、参考文献、附录、作者简历）；小结、注释、索引在文档里是章节标题的才列出。',
  },
  {
    id: 'toc.depth', part: '目录', prop: '数量', say: '列到章、节两级', value: 2, unit: '个',
    source: spec('附件 4 目次页示例', '1.1（第 1 章第 1 节）题名'),
    note: '附件 4 的示例只列到节（1.1）。zjuthesis 列到三级（1.1.1）。',
  },
  {
    id: 'toc.pitch', part: '目录', prop: '行距', say: '目录行距同正文', value: 23.4, unit: '磅',
    ...off('附件 4 目次页示例相邻两条的基线距离都是 23.4', 18, { note: 'zjuthesis 示例成品也是 23.4（21 处）。' }),
    check: { metric: 'pitch', of: '目录', target: 23.4, tol: T },
  },
  {
    id: 'toc.first', part: '目录', prop: '位置', say: '第一条目录在标题下一行', value: 156.55, unit: '磅',
    source: dflt('zjuthesis 目录标题基线 115.34、第一条 138.74，相距一个行距 23.4；引擎把目录标题按章标题排在 133.15，所以第一条取 133.15 + 23.4 = 156.55。'),
    check: { metric: 'position', of: '目录', target: 156.55, tol: T },
    note: '值是目录页上第一个条目的基线，不是目录标题。',
  },
  {
    id: 'toc.l1.gap', part: '目录', prop: '段前', level: 1, pair: { from: '目录', to: '目录' }, say: '章的条目前不另空', value: 23.4, unit: '磅',
    ...off('附件 4 上一条到章条目的基线距离也是 23.4', 3, { note: 'zjuthesis 同。' }),
    check: { metric: 'gap', from: '目录', to: '目录', target: 23.4, tol: T },
  },
  { id: 'toc.l1.font', part: '目录', prop: '字体', level: 1, say: '章：仿宋', value: '仿宋', unit: '无', ...off('附件 4 章条目（“1 （第 1 章）引言（绪论）”等）是仿宋（FangSong_GB2312）12 磅、不加粗', 3, { note: 'zjuthesis 同。' }), check: { metric: 'font', of: '目录', script: 'cjk', target: '仿宋' } },
  { id: 'toc.l1.size', part: '目录', prop: '字号', level: 1, say: '章：小四号', value: '小四', unit: '字号名', ...off('附件 4 章条目 12 磅', 3), check: { metric: 'font-size', of: '目录', target: 12, tol: T } },
  { id: 'toc.l1.bold', part: '目录', prop: '加粗', level: 1, say: '章：不加黑', value: false, unit: '无', ...off('附件 4 章条目不加粗', 3), check: { metric: 'bold', of: '目录', target: false } },
  { id: 'toc.l1.indent', part: '目录', prop: '首行缩进', level: 1, say: '章：顶格', value: 0, unit: '字符', ...off('附件 4 章条目左端 81.00，同那一页正文的左边界', 3), check: { metric: 'inset', of: '目录', target: 0, tol: T } },
  { id: 'toc.l1.sep', part: '目录', prop: '分隔符', level: 1, say: '章编号和标题之间空 1 个字', value: 12, unit: '磅', ...zj('章编号“1”右端 76.87，标题从 88.87 起，空 12 磅', 2) },
  { id: 'toc.l2.font', part: '目录', prop: '字体', level: 2, say: '节：仿宋', value: '仿宋', unit: '无', ...off('附件 4 节条目（“1.1（第 1 章第 1 节）题名”等）仿宋 12 磅、不加粗', 3) },
  { id: 'toc.l2.size', part: '目录', prop: '字号', level: 2, say: '节：小四号', value: '小四', unit: '字号名', ...off('附件 4 节条目 12 磅', 3) },
  { id: 'toc.l2.bold', part: '目录', prop: '加粗', level: 2, say: '节：不加黑', value: false, unit: '无', ...off('附件 4 节条目不加粗', 3) },
  { id: 'toc.l2.indent', part: '目录', prop: '首行缩进', level: 2, say: '节：顶格（同章条目）', value: 0, unit: '字', ...off('附件 4 节条目左端 81.00，和章条目一样，不缩进', 3, { note: 'zjuthesis 的节条目缩进 24 磅（左端 94.87），和官方对不上，照官方改成 0。' }) },
  { id: 'toc.l2.sep', part: '目录', prop: '分隔符', level: 2, say: '节编号和标题之间空半个字', value: 6, unit: '磅', ...zj('节编号“1.1”右端 109.87，标题从 115.87 起，空 6 磅', 5) },
  { id: 'toc.l3.font', part: '目录', prop: '字体', level: 3, say: '三级：仿宋', value: '仿宋', unit: '无', ...zj('“1.1.1”条目仿宋 12 磅，不加粗', 2, { note: '目录只列两级（toc.depth）时这一级不用。' }) },
  { id: 'toc.l3.size', part: '目录', prop: '字号', level: 3, say: '三级：小四号', value: '小四', unit: '字号名', ...zj('“1.1.1”条目 12 磅', 2) },
  { id: 'toc.l3.bold', part: '目录', prop: '加粗', level: 3, say: '三级：不加黑', value: false, unit: '无', ...zj('“1.1.1”条目不加粗', 2) },
  { id: 'toc.l3.indent', part: '目录', prop: '首行缩进', level: 3, say: '三级：缩进 4 个字', value: 4, unit: '字', ...zj('“1.1.1”条目左端 118.87，比版心左边靠右 48 磅', 2) },
  { id: 'toc.l3.sep', part: '目录', prop: '分隔符', level: 3, say: '三级编号和标题之间空半个字', value: 6, unit: '磅', ...zj('“1.1.1”右端 142.87，标题从 148.87 起，空 6 磅', 2) },
  {
    id: 'toc.latin', part: '目录', prop: '西文字体', say: '编号、西文、引导点和页码用 Times New Roman', value: TNR, unit: '无',
    ...zj('目录里的编号、西文、引导点和页码是 Times New Roman', 25),
    check: { metric: 'font', of: '目录', script: 'latin', target: TNR },
  },
  {
    id: 'toc.leader', part: '目录', prop: '其他', say: '标题和页码之间用点连接，页码右对齐', value: '引导点，页码右对齐', unit: '无',
    ...off('附件 4 标题和页码之间是引导点，页码靠右', 17, { note: 'zjuthesis 同（页码右端 524.4）。' }),
  },
  {
    id: 'toc.langs', part: '目录', prop: '语言', say: '只有中文目次', value: '中文', unit: '无',
    source: dflt('规则只有目次页（附件 4 是中文），没有英文目录；zjuthesis 也没有。'),
  },
  {
    id: 'toc-en.title', part: '英文目录', prop: '内容', say: '原稿有英文目录时，标题写“CONTENTS”', value: 'CONTENTS', unit: '无',
    source: dflt('规则没有英文目录；只在原稿里有英文目录、又没有标题时用。'),
  },

  // ------------------------------------------------------------ 表
  {
    id: 'tcap.position', part: '表题', prop: '位置', say: '表的编号和表题置于表上方', value: '表上方', unit: '无',
    source: spec('2.2.1.2 正文（表）', '表的编号和表题规范，并置于表上方'),
  },
  {
    id: 'tcap.label', part: '表题', prop: '编号格式', say: '按章编号，如“表 3.2”（第三章第二个表）', value: '表 3.2', unit: '无',
    source: spec(R_FIGNUM.clause, R_FIGNUM.quote, '规则举例“表 3.2(第三章第二个表)”；zjuthesis 写作“表 1.1 表题”，编号和表题之间空一格'),
    check: { metric: 'text', of: '表题', pattern: '^(续)?表\\s?[\\dA-Z]+[.．]\\d+' },
  },
  {
    id: 'table.continued', part: '表格', prop: '其他', say: '表转页接排时，随后各页重复表的编号，后跟表题（可省略）和“（续）”，并重复表头', value: '续表：编号 + 表题 +（续），重复表头', unit: '无',
    source: spec('2.2.1.2 正文（表）', '如某个表需要转页接排，在随后的各页上应重复表的编号。编号后跟表题（可省略）和“（续）”，置于表上方。续表均应重复表头'),
    note: '续页上表的上方写什么见 tcap.continued；表头由排版器随表重复。',
  },
  {
    id: 'tcap.continued', part: '表题', prop: '内容', slot: 'continued', say: '续页的表上方写表的编号、表题和“（续）”', value: '{caption}（续）', unit: '无',
    source: spec('2.2.1.2 正文（表）', '如某个表需要转页接排，在随后的各页上应重复表的编号。编号后跟表题（可省略）和“（续）”，置于表上方'),
    note: '值给引擎读：{caption} 是表题全文（编号加表题），{label} 是只有编号（规则说表题可省略，要省略就写成“{label}（续）”）。续页的表题排在续页第一行，字体字号同表题，到表头的距离同第一页。',
  },
  { id: 'tcap.font', part: '表题', prop: '字体', say: '宋体', value: '宋体', unit: '无', ...zj('表题是宋体 10.5 磅加粗，编号 Times New Roman 粗体，居中', 2), check: { metric: 'font', of: '表题', script: 'cjk', target: '宋体' } },
  { id: 'tcap.latin', part: '表题', prop: '西文字体', say: '编号用 Times New Roman', value: TNR, unit: '无', ...zj('表题的编号是 Times New Roman 粗体', 2) },
  { id: 'tcap.size', part: '表题', prop: '字号', say: '五号', value: '五号', unit: '字号名', ...zj('表题 10.5 磅', 2), check: { metric: 'font-size', of: '表题', target: 10.5, tol: T } },
  { id: 'tcap.bold', part: '表题', prop: '加粗', say: '加黑', value: true, unit: '无', ...zj('表题加粗', 2), check: { metric: 'bold', of: '表题', target: true } },
  { id: 'tcap.align', part: '表题', prop: '对齐', say: '居中', value: 'center', unit: '无', ...zj('表题居中', 2), check: { metric: 'align', of: '表题', target: 'center' } },
  { id: 'table.font', part: '表内文字', prop: '字体', say: '宋体', value: '宋体', unit: '无', ...zj('表内中文是宋体 12 磅', 2), check: { metric: 'font', of: '表内文字', script: 'cjk', target: '宋体' } },
  { id: 'table.latin', part: '表内文字', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无', ...zj('表内西文是 Times New Roman', 2) },
  { id: 'table.size', part: '表内文字', prop: '字号', say: '小四号', value: '小四', unit: '字号名', ...zj('表内文字 12 磅', 2), check: { metric: 'font-size', of: '表内文字', target: 12, tol: T } },
  {
    id: 'table.pitch', part: '表内文字', prop: '行距', say: '表内行距同 zjuthesis', value: 23.8, unit: '磅',
    ...zj('表内相邻两行的基线距离 23.8（8 处都一样）', 8),
    check: { metric: 'pitch', of: '表内文字', target: 23.8, tol: T },
  },
  { id: 'table.align', part: '表内文字', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', source: gen('表内两端对齐') },
  { id: 'table.header-bold', part: '表格', prop: '加粗', say: '表头不加黑', value: false, unit: '无', ...zj('两张表的表头都不加粗', 2) },
  ...(
    [
      [1, 'table.rule-top', '顶线'],
      [2, 'table.rule-mid', '表头下的线'],
      [3, 'table.rule-bottom', '底线'],
    ] as const
  ).map(([level, id, what]): FormatItem => ({
    id, part: '表格', prop: '线型', level, say: `${what} 0.4 磅`, value: 0.4, unit: '磅',
    ...zj('表上的横线（mutool trace 量线宽）都是 0.3985 磅，即 LaTeX 的 0.4pt', 2, { note: '规则没写表的线型。zjuthesis 示例表是全框线表；引擎排三线表，三条线都取 0.4。表格的线型用 level 区分：1 顶线、2 栏目线（表头下）、3 底线。' }),
  })),
  {
    id: 'gap.body-tcap', part: '表题', prop: '段前', pair: { from: '正文', to: '表题' }, say: '表与上面正文的距离同 zjuthesis', value: 41.62, unit: '磅',
    ...zj('正文末行基线到表题基线 41.62', 1, { note: '那一页有浮动体和代码，可能被拉长。' }),
    check: { metric: 'gap', from: '正文', to: '表题', target: 41.62, tol: T },
  },
  {
    id: 'gap.tcap-table', part: '表题', prop: '段后', pair: { from: '表题', to: '表内文字' }, say: '表题紧挨着表', value: 21.55, unit: '磅',
    ...zj('表题基线到表内首行基线 21.55、21.56', 2),
    check: { metric: 'gap', from: '表题', to: '表内文字', target: 21.55, tol: T },
  },
  {
    id: 'gap.table-body', part: '正文', prop: '段前', pair: { from: '表内文字', to: '正文' }, say: '表与下面正文的距离同 zjuthesis', value: 41.77, unit: '磅',
    ...zj('表内末行基线到下面正文首行基线 41.77', 1),
    check: { metric: 'gap', from: '表内文字', to: '正文', target: 41.77, tol: T },
  },
  { id: 'tsrc.font', part: '表注', prop: '字体', say: '表注用宋体', value: '宋体', unit: '无', source: gen('表注宋体') },
  { id: 'tsrc.size', part: '表注', prop: '字号', say: '表注用小五号', value: '小五', unit: '字号名', source: gen('表注小五号') },
  { id: 'tsrc.latin', part: '表注', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无', source: gen('西文 Times New Roman') },
  { id: 'tsrc.pitch', part: '表注', prop: '行距', say: '表注单倍行距', value: 13.5, unit: '磅', source: gen('表注行距 13.5 磅') },
  { id: 'tsrc.align', part: '表注', prop: '对齐', say: '表注左对齐', value: 'left', unit: '无', source: gen('表注左对齐') },

  // ------------------------------------------------------------ 图
  {
    id: 'fcap.position', part: '图题', prop: '位置', say: '图的编号和图题置于图下方', value: '图下方', unit: '无',
    source: spec('2.2.1.2 正文（图）', '图的编号和图题规范，并应置于图下方'),
  },
  {
    id: 'fcap.label', part: '图题', prop: '编号格式', say: '按章编号，如“图 2.2”（第二章第二个图）', value: '图 2.2', unit: '无',
    source: spec(R_FIGNUM.clause, R_FIGNUM.quote, '规则举例“图 2.2(第二章第二个图)”；zjuthesis 写作“图 1.1 图题”'),
    check: { metric: 'text', of: '图题', pattern: '^(续)?图\\s?[\\dA-Z]+[.．]\\d+' },
  },
  { id: 'fcap.font', part: '图题', prop: '字体', say: '宋体', value: '宋体', unit: '无', ...zj('图题是宋体 10.5 磅加粗，编号 Times New Roman 粗体，居中', 2), check: { metric: 'font', of: '图题', script: 'cjk', target: '宋体' } },
  { id: 'fcap.latin', part: '图题', prop: '西文字体', say: '编号用 Times New Roman', value: TNR, unit: '无', ...zj('图题的编号是 Times New Roman 粗体', 2) },
  { id: 'fcap.size', part: '图题', prop: '字号', say: '五号', value: '五号', unit: '字号名', ...zj('图题 10.5 磅', 2), check: { metric: 'font-size', of: '图题', target: 10.5, tol: T } },
  { id: 'fcap.bold', part: '图题', prop: '加粗', say: '加黑', value: true, unit: '无', ...zj('图题加粗', 2), check: { metric: 'bold', of: '图题', target: true } },
  { id: 'fcap.align', part: '图题', prop: '对齐', say: '居中', value: 'center', unit: '无', ...zj('图题居中', 2), check: { metric: 'align', of: '图题', target: 'center' } },
  {
    id: 'gap.body-fig', part: '图', prop: '段前', pair: { from: '正文', to: '图' }, say: '图与上面正文的距离同 zjuthesis', value: 17.16, unit: '磅',
    ...zj('正文末行基线 408.61 到图的上沿 425.77', 1, { note: '图没有基线：作为后一块时量它的上沿。示例的图是矢量画的校徽，量的是图形的外框。' }),
  },
  {
    id: 'gap.fig-fcap', part: '图题', prop: '段前', pair: { from: '图', to: '图题' }, say: '图题紧挨在图下', value: 18.78, unit: '磅',
    ...zj('图的下沿 607.19 到图题基线 625.97', 1, { note: '图没有基线：作为前一块时量它的下沿。' }),
  },
  {
    id: 'gap.fcap-body', part: '图题', prop: '段后', pair: { from: '图题', to: '正文' }, say: '图与下面正文的距离同 zjuthesis', value: 39.16, unit: '磅',
    ...zj('图题基线到下面正文首行基线 39.16', 1),
    check: { metric: 'gap', from: '图题', to: '正文', target: 39.16, tol: T },
  },
  { id: 'fsrc.font', part: '图注', prop: '字体', say: '图注用宋体', value: '宋体', unit: '无', source: gen('图注宋体') },
  { id: 'fsrc.size', part: '图注', prop: '字号', say: '图注用小五号', value: '小五', unit: '字号名', source: gen('图注小五号') },
  { id: 'fsrc.align', part: '图注', prop: '对齐', say: '图注左对齐', value: 'left', unit: '无', source: gen('图注左对齐') },
  { id: 'fsrc.position', part: '图注', prop: '位置', say: '资料来源放在图题下方', value: '图名之下', unit: '无', source: gen('资料来源置于图名下方') },

  // ------------------------------------------------------------ 参考文献
  {
    id: 'ref.title', part: '参考文献', prop: '内容', say: '标题“参考文献”', value: '参考文献', unit: '无',
    source: spec('1.3 结尾部分', '(1) 参考文献', 'zjuthesis 标题“参考文献”，格式同章标题'),
  },
  {
    id: 'ref.position', part: '参考文献', prop: '位置', say: '置于正文后，另起页', value: '正文后另起页', unit: '无',
    source: spec('2.3.1 参考文献', '参考文献表应置于正文后，并另起页'),
  },
  {
    id: 'ref.standard', part: '参考文献', prop: '著录标准', say: '著录项目和格式按 GB/T 7714—2005', value: 'GB/T 7714-2005', unit: '无',
    source: spec(R_REF.clause, R_REF.quote),
  },
  {
    id: 'ref.order', part: '参考文献', prop: '顺序', say: '顺序编码制时按编码顺序排列（著者－出版年制按著者字顺和出版年）', value: '编码顺序', unit: '无',
    source: spec('2.3.1 参考文献', '引文采用顺序编码标注时，参考文献表按编码顺序排列'),
  },
  {
    id: 'ref.entry', part: '参考文献', prop: '其他', say: '各类文献按规则的格式著录（期刊：序号 作者 文题 刊名 年 卷号（期号） 起止页码……）', value: '按文献类型著录', unit: '无',
    source: spec('2.3.1 参考文献', '学术期刊：序号 作者 文题 刊名 年 卷号（期号） 起止页码'),
    note: '规则还列了专著、学位论文、专利、技术标准、电子文献的格式。著录内容引擎不改。',
  },
  { id: 'ref.font', part: '参考文献', prop: '字体', say: '宋体', value: '宋体', unit: '无', ...zj('参考文献条目是宋体 10.5 磅，西文 Times New Roman', 1), check: { metric: 'font', of: '参考文献', script: 'cjk', target: '宋体' } },
  { id: 'ref.latin', part: '参考文献', prop: '西文字体', say: '西文和数字用 Times New Roman', value: TNR, unit: '无', ...zj('参考文献里的西文和数字是 Times New Roman', 1), check: { metric: 'font', of: '参考文献', script: 'latin', target: TNR } },
  { id: 'ref.size', part: '参考文献', prop: '字号', say: '五号', value: '五号', unit: '字号名', ...zj('参考文献条目 10.5 磅', 1), check: { metric: 'font-size', of: '参考文献', target: 10.5, tol: T } },
  { id: 'ref.align', part: '参考文献', prop: '对齐', say: '左对齐', value: 'left', unit: '无', source: gen('参考文献左对齐') },
  {
    id: 'ref.label', part: '参考文献', prop: '编号格式', say: '序号用方括号，如 [1]', value: '[1]', unit: '无',
    ...zj('条目序号写作“[1]”，顶格', 1),
    check: { metric: 'text', of: '参考文献', pattern: '^\\[\\d+\\]' },
  },
  {
    id: 'ref.label-sep', part: '参考文献', prop: '分隔符', say: '序号后空约 1 个字', value: 11.95, unit: '磅',
    ...zj('序号“[1]”右端 83.11，正文从 95.06 起', 1),
  },
  {
    id: 'ref.hang', part: '参考文献', prop: '悬挂缩进', say: '回行与首行正文对齐', value: 24.19, unit: '磅',
    source: dflt('zjuthesis 示例只有一条一行的参考文献，续行没量到；它的参考文献是悬挂排的（续行和首行正文对齐），首行正文从 95.06 起，比序号左端 70.87 靠右 24.19。'),
  },
  {
    id: 'ref.pitch', part: '参考文献', prop: '行距', say: '条目内行距（按 zjuthesis 的设置换算）', value: 20.48, unit: '磅',
    source: dflt('zjuthesis 示例只有一条一行的参考文献，量不到。按模板的设置换算：参考文献五号字（10.5 磅），全文 \\linespread{1.625}，10.5 × 1.2 × 1.625 = 20.48。'),
    check: { metric: 'pitch', of: '参考文献', target: 20.48, tol: T },
  },
  {
    id: 'gap.ref-ref', part: '参考文献', prop: '段前', pair: { from: '参考文献', to: '参考文献' }, say: '条目之间不另空', value: 20.48, unit: '磅',
    source: dflt('zjuthesis 的条目间距设为 0（\\bibitemsep 0ex），上一条末行到下一条首行同条目内行距 20.48。'),
    check: { metric: 'gap', from: '参考文献', to: '参考文献', target: 20.48, tol: T },
  },
  {
    id: 'gap.h1-ref', part: '参考文献', prop: '段前', pair: { from: '一级标题', to: '参考文献' }, say: '标题与第一条之间的距离同 zjuthesis', value: 18.57, unit: '磅',
    ...zj('标题“参考文献”基线 121.90 到第一条基线 140.47', 1),
    check: { metric: 'gap', from: '一级标题', to: '参考文献', target: 18.57, tol: T },
  },

  // ------------------------------------------------------------ 附录、作者简历、书脊
  {
    id: 'appendix.need', part: '附录', prop: '其他', say: '附录不是必须的', value: '可选', unit: '无',
    source: spec('2.3.2 附录', '附录作为主体部分的补充，并不是必须的'),
  },
  {
    id: 'cv.content', part: '作者信息', prop: '内容', say: '作者简历：教育经历、工作经历、攻读学位期间发表的论文和完成的工作', value: '教育经历,工作经历,发表论文,完成的工作', unit: '无',
    source: spec('2.3.4 作者简历', '作者简历：包括教育经历、工作经历、攻读学位期间发表的论文和完成的工作等'),
    note: '规则的通知：隐名送审阶段暂略，答辩通过后定稿时必须补上。',
  },
  {
    id: 'spine.content', part: '书脊', prop: '内容', say: '书脊印题目、作者姓名、浙江大学', value: '题目,作者姓名,浙江大学', unit: '无',
    source: spec('附件 1.4 学位论文书脊示例', '题目作者姓名浙江大学'),
    note: '附件 1.4 的书脊示例上下各留“3cm 左右”。引擎不排书脊。',
  },
]

export const zjuGraduate: Profile = {
  id: 'zju-graduate',
  name: '浙江大学研究生学位论文',
  version: '2026-11-17',
  basis:
    '规则：《浙江大学研究生学位论文编写规则》（浙大研院〔2008〕17 号，现行；reference/zju-format-spec.txt，已和研究生院的官方 PDF 原件逐字核对）。' +
    '规则没写的版式数值：社区模板 zjuthesis v10.0.1 硕士通用模板的示例成品 PDF 实测（不是学校官方范文）；封面的字体字号和目次的几项改量官方原件（规则 PDF 的附件样式页、研究生院的封面 docx）。两边都没有的取通用档案 generic-cn 或由别的项换算。' +
    '规则和 zjuthesis 对不上的地方照规则。先按硕士，博士的不同写在 note 里。',
  items,
}

// 前置部分（封面、题名页、声明、摘要、关键词）的格式项，见 zju-graduate.front.ts
import { zjuGraduateFront } from './zju-graduate.front.ts'
zjuGraduate.items.push(...zjuGraduateFront)

// 正文块（公式、脚注）的格式项，见 zju-graduate.body.ts
import { zjuGraduateBody } from './zju-graduate.body.ts'
zjuGraduate.items.push(...zjuGraduateBody)
