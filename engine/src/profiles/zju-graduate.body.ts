// 内置档案 zju-graduate 的正文块：独立成行的公式、脚注（排版器 render/blocks/equation.ts、render/footnote*.ts 读这些项）。
// 由 zju-graduate.ts 末尾拼进档案。出处写法见 zju-graduate.ts 开头。
//
// zjuthesis 示例成品里只有一个独立公式（第 27 页，上下带括号注释），没有脚注；规则对两者都只有文字要求。
// 量不到的数值取通用档案 generic-cn 或由别的项换算，写明怎么来的。
//
// slot 的用法：脚注的 mark 是正文里的序号，num 是脚注前面的序号，rule 是脚注线。

import type { FormatItem } from '../profile.ts'
import { dflt, gen, ref, spec, T, TNR, zj } from './zju-graduate.shared.ts'

const R_EQ = ref('2.2.1.2 正文（公式）', '论文中的公式应另行起，并缩格书写，与周围文字留足够的空间区分开')
const R_EQ_NUM = ref('2.2.1.2 正文（公式）', '将编号置于括号内。公式的编号右端对齐，公式与编号之间可用“…”连接')
const R_FN = ref('2.2.1.2 正文（注释）', '注释采用文中编号加“脚注”的方式，置于当页的页脚')
const P27 = '第 27 页的公式 (1-1)（全文唯一一个独立公式，上下带括号注释）'
const EQ_GAP =
  '规则只写“与周围文字留足够的空间区分开”，没给数值；zjuthesis 示例唯一的公式上下带括号注释，正文末行基线到公式编号基线 51.63，不代表一般的一行公式。取一个正文行距加半行：23.4 + 11.7 = 35.1。'

const UNIT = '规则没写表的单位行，zjuthesis 示例的表也没有单位行'

export const zjuGraduateBody: FormatItem[] = [
  // ------------------------------------------------------------ 表的单位行（原稿的表有“单位：……”一行时用）
  { id: 'table.unit-font', part: '表格', prop: '字体', say: '单位行用宋体', value: '宋体', unit: '无', source: gen(`${UNIT}；单位行宋体`) },
  { id: 'table.unit-latin', part: '表格', prop: '西文字体', say: '单位行的西文和数字用 Times New Roman', value: TNR, unit: '无', source: gen(`${UNIT}；西文 Times New Roman`) },
  { id: 'table.unit-size', part: '表格', prop: '字号', say: '单位行用五号字', value: '五号', unit: '字号名', source: gen(`${UNIT}；表格五号字`) },
  { id: 'table.unit-align', part: '表格', prop: '对齐', say: '单位写在表的右上方', value: 'right', unit: '无', source: dflt(`${UNIT}；按常见写法靠右，排在表题和表之间。`) },
  { id: 'table.unit-pitch', part: '表格', prop: '行距', say: '单位行折行时单倍行距', value: 15.75, unit: '磅', source: gen(`${UNIT}；表格行距 15.75 磅`) },
  {
    id: 'gap.tcap-tunit', part: '表格', prop: '段前', pair: { from: '表题', to: '表格' }, say: '单位行紧挨在表题下面', value: 15.75, unit: '磅',
    source: dflt(`${UNIT}。取一个五号字单倍行距 15.75：表题基线到单位行基线。`),
  },
  {
    id: 'gap.tunit-table', part: '表格', prop: '段后', pair: { from: '表格', to: '表内文字' }, say: '单位行下面紧接着表', value: 21.55, unit: '磅',
    source: dflt(`${UNIT}。取 zjuthesis 示例表题基线到表内首行基线的 21.55，让单位行和表的距离同表题和表的距离。`),
  },

  // ------------------------------------------------------------ 独立成行的公式
  {
    id: 'eq.number-format', part: '公式', prop: '编号格式', say: '编号用阿拉伯数字，放在括号里；公式多时分章编号', value: '(1.1)', unit: '无',
    source: spec('2.2.1.2 正文（公式）', '应用从“1”开始的阿拉伯数字进行编号，并将编号置于括号内'),
    note: '规则 2.2.2.2 说图、表、公式一律分章编号，图表的例子是“图 l.1”“表 3.2”，没给公式的例子。zjuthesis 写作“(1-1)”。引擎不改原稿的编号文字。',
  },
  { id: 'eq.font', part: '公式', prop: '字体', say: '公式里的中文用仿宋（同正文）', value: '仿宋', unit: '无', source: dflt('规则没写；公式里偶尔有中文，取正文的字体。') },
  {
    id: 'eq.latin', part: '公式', prop: '西文字体', say: '公式编号用 Times New Roman', value: TNR, unit: '无',
    ...zj(`${P27}：编号“(1-1)”是 Times New Roman 12 磅；公式本身是 Computer Modern`, 1, { note: '公式本身由引擎用和 Times New Roman 相近的数学字体排（STIX Two Math）。' }),
  },
  { id: 'eq.size', part: '公式', prop: '字号', say: '公式用小四号字（同正文）', value: '小四', unit: '字号名', ...zj(`${P27}：公式和编号 12 磅`, 1) },
  {
    id: 'eq.align', part: '公式', prop: '对齐', say: '公式另起一行，缩格书写', value: 'left', unit: '无',
    source: spec(R_EQ.clause, R_EQ.quote),
    note: '规则和 zjuthesis 对不上，照规则：规则写“缩格书写”，这里排成靠左、前空 2 个字（同正文段首）。zjuthesis 的公式居中（公式中心 297.6，即版心中线）。',
  },
  {
    id: 'eq.indent', part: '公式', prop: '首行缩进', say: '公式前空 2 个字', value: 2, unit: '字符',
    source: spec(R_EQ.clause, R_EQ.quote),
    note: '规则没说缩几格；取正文段首的 2 个字。',
  },
  { id: 'eq.pitch', part: '公式', prop: '行距', say: '公式转行时行距同正文', value: 23.4, unit: '磅', source: dflt('规则只写较长的公式在“＝”等处回行，没给行距；取正文行距。') },
  {
    id: 'eq.number', part: '公式', prop: '右边距', say: '公式的编号右端对齐（对齐版心右边，离纸边 2.5 厘米）', value: 2.5, unit: '厘米',
    ...zj(`${P27}：编号“(1-1)”右端 524.41，离纸张右边 70.87，和版心右边一样`, 1, { agrees: R_EQ_NUM }),
    check: { metric: 'formula-right', of: '公式', target: (2.5 / 2.54) * 72, tol: T },
  },
  {
    id: 'gap.body-eq', part: '公式', prop: '段前', pair: { from: '正文', to: '公式' }, say: '公式与上面的文字留出空间', value: 35.1, unit: '磅',
    source: dflt(EQ_GAP),
    check: { metric: 'gap', from: '正文', to: '公式', target: 35.1, tol: T },
  },
  {
    id: 'gap.eq-eq', part: '公式', prop: '段前', pair: { from: '公式', to: '公式' }, say: '相邻两个公式之间的距离', value: 35.1, unit: '磅',
    source: dflt('规则没写；zjuthesis 示例没有相邻的两个公式。取和正文到公式一样的 35.1。'),
  },
  {
    id: 'gap.eq-body', part: '公式', prop: '段后', pair: { from: '公式', to: '正文' }, say: '公式与下面的文字留出空间', value: 35.1, unit: '磅',
    source: dflt(`${EQ_GAP}zjuthesis 示例的公式排在页末，量不到它到下面正文的距离；上下取一样。`),
    check: { metric: 'gap', from: '公式', to: '正文', target: 35.1, tol: T },
  },

  // ------------------------------------------------------------ 脚注
  {
    id: 'fn.position', part: '脚注', prop: '其他', say: '注释用脚注，置于当页的页脚', value: '当页页脚', unit: '无',
    source: spec(R_FN.clause, R_FN.quote),
    note: '规则还说注释“不宜过多”，一般在社会科学中用得较多。规则 2.2.2.3 的“页眉、页脚文字均采用小五号宋体”说的是页眉页脚（页码），没有说脚注的字号；下面脚注的字体字号取通用档案。',
  },
  { id: 'fn.font', part: '脚注', prop: '字体', say: '脚注用宋体', value: '宋体', unit: '无', source: gen('脚注宋体') },
  { id: 'fn.latin', part: '脚注', prop: '西文字体', say: '脚注的西文和数字用 Times New Roman', value: TNR, unit: '无', source: gen('西文 Times New Roman') },
  { id: 'fn.size', part: '脚注', prop: '字号', say: '脚注用五号字', value: '五号', unit: '字号名', source: gen('脚注五号'), check: { metric: 'font-size', of: '脚注', target: 10.5, tol: T } },
  { id: 'fn.pitch', part: '脚注', prop: '行距', say: '脚注单倍行距', value: 13.5, unit: '磅', source: gen('脚注行距 13.5 磅') },
  { id: 'fn.align', part: '脚注', prop: '对齐', say: '脚注左对齐', value: 'left', unit: '无', source: gen('脚注左对齐') },
  { id: 'fn.indent', part: '脚注', prop: '首行缩进', say: '脚注顶格', value: 0, unit: '字符', source: gen('脚注不缩进') },
  { id: 'fn.label', part: '脚注', prop: '编号格式', say: '序号用带圈数字', value: '①', unit: '无', source: gen('带圈数字序号') },
  { id: 'fn.restart', part: '脚注', prop: '起始规则', say: '每页重新编号', value: '每页', unit: '无', source: gen('每页重新编号') },
  { id: 'fn.sep', part: '脚注', prop: '分隔符', say: '序号和文字之间空半个字', value: 0.5, unit: '字', source: gen('序号后空半个字') },
  {
    id: 'fn.bottom', part: '脚注', prop: '下边距', say: '脚注排在版心底部', value: 747.14, unit: '磅',
    source: dflt('规则只写“置于当页的页脚”。按页脚距换算的 790.5（通用档案原先的值）会压到这份档案的页码（785.20）上，所以取正文满页末行的位置 747.14：最后一行脚注落在版心最后一行上（同 Word 的脚注从版心下沿往上排）。'),
    check: { metric: 'last-baseline', of: '脚注', target: 747.14, tol: T },
    note: '量法同页边距/下边距：基线离纸张上边多远。',
  },
  { id: 'fn.mark-size', part: '脚注', prop: '字号', slot: 'mark', say: '正文里的脚注序号是上标', value: 6.5, unit: '磅', source: gen('上标序号 6.5 磅') },
  { id: 'fn.mark-raise', part: '脚注', prop: '位置', slot: 'mark', say: '正文里的脚注序号上移', value: 4, unit: '磅', source: gen('上移 4 磅') },
  { id: 'fn.num-size', part: '脚注', prop: '字号', slot: 'num', say: '脚注前的序号是上标', value: 6.5, unit: '磅', source: gen('上标序号 6.5 磅') },
  { id: 'fn.num-raise', part: '脚注', prop: '位置', slot: 'num', say: '脚注前的序号上移', value: 4, unit: '磅', source: gen('上移 4 磅') },
  { id: 'fn.rule', part: '脚注', prop: '线型', say: '脚注上面有一条半磅的短线', value: 0.5, unit: '磅', source: gen('脚注线 0.5 磅') },
  { id: 'fn.rule-length', part: '脚注', prop: '其他', slot: 'rule', say: '脚注线约四分之一版心宽', value: 110, unit: '磅', source: gen('脚注线长 110 磅') },
  { id: 'fn.rule-above', part: '脚注', prop: '位置', slot: 'rule', say: '脚注线在第一条脚注上方', value: 8, unit: '磅', source: gen('脚注线在首条脚注基线上方 8 磅') },
  {
    id: 'gap.body-fn', part: '脚注', prop: '段前', pair: { from: '正文', to: '脚注' }, say: '正文和脚注之间至少空一行', value: 31.4, unit: '磅',
    source: dflt('规则没写；取一个正文行距加脚注线到首条脚注基线的距离：23.4 + 8 = 31.4（通用档案的 18 磅比这份档案的正文行距还小，脚注线会挤到正文末行上）。'),
    note: '这是下限：正文排到放不下为止，正文末行到脚注的实际距离随行数变。',
  },
]
