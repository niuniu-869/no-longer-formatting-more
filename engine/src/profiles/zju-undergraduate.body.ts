// 内置档案 zju-undergraduate 的正文块：表的单位行、独立成行的公式、脚注（排版器 render/blocks/、render/footnote*.ts 读这些项）。
// 由 zju-undergraduate.ts 末尾拼进档案。出处写法和换算办法见 zju-undergraduate.ts 开头。
//
// 官方参考格式第 2 章有三个公式（“EQI = …（2-1）”等）：首行缩进 9 个字、编号用空格推到右边，公式前后各有一个空段。
// 规则对公式、脚注只有文字要求；参考格式里没有脚注，脚注的数值取通用档案 generic-cn。

import type { FormatItem } from '../profile.ts'
import { calc, dflt, gen, ref, spec, T, TNR, tpl } from './zju-undergraduate.shared.ts'

const R_EQ = ref('2.3.1.2 正文（公式）', '论文中的公式应另行起，并缩格书写，与周围文字留足够的空间区分开')
const R_FN = ref('2.3.1.2 正文（注释）', '注释采用文中编号加“脚注”的方式，置于当页的页脚')
const UNIT = '规则和参考格式都没写表的单位行'

export const zjuUndergraduateBody: FormatItem[] = [
  // ------------------------------------------------------------ 表的单位行（原稿的表有“单位：……”一行时用）
  { id: 'table.unit-font', part: '表格', prop: '字体', say: '单位行用宋体', value: '宋体', unit: '无', source: dflt(`${UNIT}；取表内文字的宋体。`) },
  { id: 'table.unit-latin', part: '表格', prop: '西文字体', say: '单位行的西文和数字用 Times New Roman', value: TNR, unit: '无', source: gen(`${UNIT}；西文 Times New Roman`) },
  { id: 'table.unit-size', part: '表格', prop: '字号', say: '单位行用五号字', value: '五号', unit: '字号名', source: dflt(`${UNIT}；取表内文字的五号。`) },
  { id: 'table.unit-align', part: '表格', prop: '对齐', say: '单位写在表的右上方', value: 'right', unit: '无', source: dflt(`${UNIT}；按常见写法靠右，排在表题和表之间。`) },
  { id: 'table.unit-pitch', part: '表格', prop: '行距', say: '单位行折行时单倍行距', value: 15.6, unit: '磅', source: dflt(`${UNIT}；取表内文字的单倍行距 15.6。`) },
  {
    id: 'gap.tcap-tunit', part: '表格', prop: '段前', pair: { from: '表题', to: '表格' }, say: '单位行紧挨在表题下面', value: 19.5, unit: '磅',
    source: dflt(`${UNIT}。单位行按表内文字排（五号单倍一行 15.6），表题基线到单位行基线取表题到表内首行的 19.5。`),
  },
  {
    id: 'gap.tunit-table', part: '表格', prop: '段后', pair: { from: '表格', to: '表内文字' }, say: '单位行下面紧接着表', value: 15.6, unit: '磅',
    source: dflt(`${UNIT}。单位行和表内首行都是五号单倍一行，相距一个行距 15.6。`),
  },

  // ------------------------------------------------------------ 独立成行的公式
  {
    id: 'eq.number-format', part: '公式', prop: '编号格式', say: '编号用阿拉伯数字，放在括号里；公式多时分章编号，如（2-1）', value: '（2-1）', unit: '无',
    source: spec('2.3.1.2 正文（公式）', '应用从“1”开始的阿拉伯数字进行编号，并将编号置于括号内'),
    note: '规则还说“公式较多时，应分章编号”；参考格式的写法是“（2-1）”（全角括号、短横）。引擎不改原稿的编号文字。',
  },
  { id: 'eq.font', part: '公式', prop: '字体', say: '公式里的中文用仿宋', value: '仿宋', unit: '无', ...tpl('公式段落仿宋 12 磅') },
  { id: 'eq.latin', part: '公式', prop: '西文字体', say: '公式编号用 Times New Roman', value: TNR, unit: '无', ...tpl('公式段落的西文用文档默认的 Times New Roman', { note: '公式本身由引擎用和 Times New Roman 相近的数学字体排（STIX Two Math）。' }) },
  { id: 'eq.size', part: '公式', prop: '字号', say: '公式用小四号字（同正文）', value: '小四', unit: '字号名', ...tpl('公式段落 12 磅') },
  { id: 'eq.align', part: '公式', prop: '对齐', say: '公式另起一行，缩格书写', value: 'left', unit: '无', source: spec(R_EQ.clause, R_EQ.quote, '模板的公式段落左对齐、首行缩进 9 个字') },
  {
    id: 'eq.indent', part: '公式', prop: '首行缩进', say: '公式前空 9 个字', value: 9, unit: '字符',
    ...tpl('公式段落首行缩进 900（9 个字，2160 缇）', { agrees: R_EQ, note: '规则只写“缩格书写”，没说缩几格；取模板的 9 个字。' }),
  },
  { id: 'eq.pitch', part: '公式', prop: '行距', say: '公式转行时 1.5 倍行距（同正文）', value: 23.4, unit: '磅', ...calc('公式段落是正文样式（1.5 倍、对齐网格）：23.4。', '公式里有分式等较高的内容时，Word 会多占网格，这里不算。') },
  {
    id: 'eq.number', part: '公式', prop: '右边距', say: '公式的编号右端对齐（对齐版心右边）', value: 90, unit: '磅',
    source: spec('2.3.1.2 正文（公式）', '公式的编号右端对齐'),
    note: '值是编号右端到纸张右边的距离，同右边距 90 磅（3.17 厘米）。模板用空格把编号推到右边，没有对齐到版心右边。',
    check: { metric: 'formula-right', of: '公式', target: 90, tol: T },
  },
  {
    id: 'gap.body-eq', part: '公式', prop: '段前', pair: { from: '正文', to: '公式' }, say: '公式和上面的文字之间空一行', value: 46.8, unit: '磅',
    ...calc('模板公式前有一个空段：正文行底到基线 7.3 + 空段 23.4 + 公式一行基线在行顶下 16.1 = 46.8。', '规则：与周围文字留足够的空间区分开。'),
    check: { metric: 'gap', from: '正文', to: '公式', target: 46.8, tol: T },
  },
  { id: 'gap.eq-eq', part: '公式', prop: '段前', pair: { from: '公式', to: '公式' }, say: '相邻两个公式之间不另空', value: 23.4, unit: '磅', ...calc('模板相邻的公式之间没有空段：同行距 23.4。') },
  {
    id: 'gap.eq-body', part: '公式', prop: '段后', pair: { from: '公式', to: '正文' }, say: '公式和下面的文字之间空一行', value: 46.8, unit: '磅',
    ...calc('模板公式后有一个空段：7.3 + 23.4 + 16.1 = 46.8。'),
    check: { metric: 'gap', from: '公式', to: '正文', target: 46.8, tol: T },
  },

  // ------------------------------------------------------------ 脚注
  {
    id: 'fn.position', part: '脚注', prop: '其他', say: '注释用脚注，置于当页的页脚', value: '当页页脚', unit: '无',
    source: spec(R_FN.clause, R_FN.quote),
    note: '规则还说注释“不宜过多”。“页眉、页脚文字均采用小五号宋体”说的是页眉页脚（页码），没有说脚注；参考格式里没有脚注，下面脚注的字体字号取通用档案。',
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
    id: 'fn.bottom', part: '脚注', prop: '下边距', say: '脚注排在版心底部', value: 744.17, unit: '磅',
    source: dflt('规则只写“置于当页的页脚”。按页脚距换算的 790.5（通用档案原先的值）会压到这份档案的页码（794.15）附近，所以取正文满页末行的位置 744.17（page.bottom）：最后一行脚注落在版心最后一行上（同 Word 的脚注从版心下沿往上排）。'),
    check: { metric: 'last-baseline', of: '脚注', target: 744.17, tol: T },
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
