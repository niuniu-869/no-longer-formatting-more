// 通用中文学位论文档案。
//
// 这份档案不是某一所学校的翻版：能从 145 所学校、5905 条规范条目归一化统计
// 的值写成 corpusDefault；语料没有给出基线位置、页眉线等量时，按公开论文中
// 最常见的 Word 设置换算，并在 defaultSource 里把换算写明。它的首要用途是让
// “按规范和范文拆格式”永远有一条可排版的退路。

import type { FormatItem, Profile, Source } from '../profile.ts'

const SCHOOLS = 145
const T = 0.13
const corpusDefault = (say: string, detail: string): Source => ({ kind: 'default', why: `${say}：${detail}（语料库 ${SCHOOLS} 所高校的归一化众数）。` })
const converted = (say: string, detail: string): Source => ({ kind: 'default', why: `${say}：${detail}。语料库没有可直接统计的基线/位置，按通行 Word 设置换算。` })
const i = (x: Omit<FormatItem, 'source'> & { source?: Source }): FormatItem => ({ ...x, source: x.source ?? corpusDefault(x.say, '取多数高校的常见说法') })
const len = (id: string, part: FormatItem['part'], prop: FormatItem['prop'], say: string, value: number, unit: FormatItem['unit'] = '磅', extra: Partial<FormatItem> = {}): FormatItem => i({ id, part, prop, say, value, unit, ...extra })
const size = (id: string, part: FormatItem['part'], say: string, value: string, extra: Partial<FormatItem> = {}): FormatItem => i({ id, part, prop: '字号', say, value, unit: '字号名', ...extra })
const font = (id: string, part: FormatItem['part'], value: string, extra: Partial<FormatItem> = {}): FormatItem => i({ id, part, prop: '字体', say: value, value, unit: '无', ...extra })
const latin = (id: string, part: FormatItem['part'], extra: Partial<FormatItem> = {}): FormatItem => i({ id, part, prop: '西文字体', say: '西文和数字用 Times New Roman', value: 'Times New Roman', unit: '无', ...extra })
const bool = (id: string, part: FormatItem['part'], prop: '加粗' | '斜体', value: boolean, say: string, extra: Partial<FormatItem> = {}): FormatItem => i({ id, part, prop, say, value, unit: '无', ...extra })
const align = (id: string, part: FormatItem['part'], value: 'left' | 'center' | 'right' | 'justify', say: string, extra: Partial<FormatItem> = {}): FormatItem => i({ id, part, prop: '对齐', say, value, unit: '无', ...extra })
const gap = (id: string, from: FormatItem['part'], to: FormatItem['part'], value: number, say: string, prop: '段前' | '段后' = '段前'): FormatItem => i({ id, part: prop === '段前' ? to : from, prop, pair: { from, to }, say, value, unit: '磅', check: { metric: 'gap', from, to, target: value, tol: T } })

const items: FormatItem[] = [
  // 页面：25 mm 上下，左 25 mm、右 20 mm 是语料中最常见的明确值。
  i({ id: 'page.paper', part: '纸张', prop: '纸张大小', say: 'A4 纸', value: 'A4', unit: '无', source: corpusDefault('A4 纸', '纸张大小的绝对多数规范写 A4'), check: { metric: 'paper', target: { width: 595.276, height: 841.89 }, tol: 0.1 } }),
  len('page.margin-left', '页边距', '左边距', '左边距 2.5 厘米', 25, '毫米', { check: { metric: 'margin-left', of: '正文', target: 70.866, tol: T } }),
  len('page.margin-right', '页边距', '右边距', '右边距 2 厘米', 20, '毫米', { check: { metric: 'margin-right', of: '正文', target: 56.693, tol: T } }),
  len('page.top', '页边距', '上边距', '上边距 2.5 厘米', 80.9, '磅', { source: converted('上边距', '25 毫米页边距加小四号字约 0.8 个字身的首行基线偏移'), check: { metric: 'position', of: '正文', target: 80.9, tol: T } }),
  len('page.bottom', '页边距', '下边距', '下边距按版心行数推算', 638.9, '磅', { source: converted('下边距', '首行基线 80.9 磅加 31 个 18 磅行距，得到 32 行版心'), check: { metric: 'last-baseline', of: '正文', target: 638.9, tol: T } }),
  i({ id: 'page.duplex', part: '全文', prop: '单双面', say: '双面印刷', value: '双面', unit: '无' }),
  i({ id: 'body.lines', part: '正文', prop: '数量', say: '每页约 32 行', value: 32, unit: '行', source: converted('每页行数', '按 A4、上下 25 毫米、18 磅行距的可用版心取整'), check: { metric: 'lines-per-page', of: '正文', target: 32, tol: 0 } }),

  // 正文和标题。字号采用语料中的常见字号名，行距由“1.5 倍”按小四号 12 磅换算。
  font('body.font', '正文', '宋体'), latin('body.latin', '正文'), size('body.size', '正文', '小四号', '小四', { check: { metric: 'font-size', of: '正文', target: 12, tol: T } }),
  len('body.pitch', '正文', '行距', '1.5 倍行距', 18, '磅', { source: converted('正文行距', '小四号 12 磅 × 1.5'), check: { metric: 'pitch', of: '正文', target: 18, tol: T } }),
  len('body.indent', '正文', '首行缩进', '首行缩进 2 字符', 2, '字符', { check: { metric: 'indent', of: '正文', target: 24, tol: T } }),
  align('body.align', '正文', 'justify', '两端对齐', { check: { metric: 'align', of: '正文', target: 'justify' } }),
  gap('gap.body-body', '正文', '正文', 18, '段前段后不空行', '段前'),
  font('h1.font', '一级标题', '黑体'), latin('h1.latin', '一级标题'), size('h1.size', '一级标题', '三号', '三号'), bool('h1.bold', '一级标题', '加粗', true, '加粗'), align('h1.align', '一级标题', 'center', '居中'), len('h1.position', '一级标题', '位置', '章标题另起页时置于页首', 108, '磅', { source: converted('章标题位置', '正文首行基线加约 1.5 个正文行距'), check: { metric: 'position', of: '一级标题', target: 108, tol: T } }), i({ id: 'h1.start', part: '一级标题', prop: '起始规则', say: '章标题另起一页', value: 'page', unit: '无' }), len('h1.sep', '一级标题', '分隔符', '编号和标题之间空一个字', 1, '字'), len('h1.pitch', '一级标题', '行距', '标题按正文行距', 18, '磅'),
  font('h2.font', '二级标题', '黑体'), latin('h2.latin', '二级标题'), size('h2.size', '二级标题', '四号', '四号'), bool('h2.bold', '二级标题', '加粗', true, '加粗'), align('h2.align', '二级标题', 'left', '顶格'), len('h2.indent', '二级标题', '首行缩进', '不缩进', 0, '字符'), len('h2.sep', '二级标题', '分隔符', '编号和标题之间空一个字', 1, '字'), len('h2.pitch', '二级标题', '行距', '标题按正文行距', 18, '磅'),
  font('h3.font', '三级标题', '黑体'), latin('h3.latin', '三级标题'), size('h3.size', '三级标题', '小四号', '小四'), bool('h3.bold', '三级标题', '加粗', true, '加粗'), align('h3.align', '三级标题', 'left', '顶格'), len('h3.indent', '三级标题', '首行缩进', '不缩进', 0, '字符'), len('h3.sep', '三级标题', '分隔符', '编号和标题之间空一个字', 1, '字'), len('h3.pitch', '三级标题', '行距', '标题按正文行距', 18, '磅'),
  font('h4.font', '四级标题', '黑体'), latin('h4.latin', '四级标题'), size('h4.size', '四级标题', '小四号', '小四'), bool('h4.bold', '四级标题', '加粗', true, '加粗'), align('h4.align', '四级标题', 'left', '顶格'), len('h4.indent', '四级标题', '首行缩进', '不缩进', 0, '字符'), len('h4.sep', '四级标题', '分隔符', '编号和标题之间空一个字', 1, '字'), len('h4.pitch', '四级标题', '行距', '标题按正文行距', 18, '磅'),
  gap('gap.h1-body', '一级标题', '正文', 36, '章标题和正文之间空一行', '段后'), gap('gap.h1-h2', '一级标题', '二级标题', 36, '章标题和节标题之间空一行'), gap('gap.body-h2', '正文', '二级标题', 30, '正文和节标题之间空一行'), gap('gap.h2-body', '二级标题', '正文', 24, '节标题和正文之间空半行', '段后'), gap('gap.body-h3', '正文', '三级标题', 24, '正文和目标题之间空半行'), gap('gap.h3-body', '三级标题', '正文', 18, '目标题和正文之间空一行', '段后'), gap('gap.body-h4', '正文', '四级标题', 24, '正文和子目标题之间空半行'), gap('gap.h4-body', '四级标题', '正文', 18, '子目标题和正文之间空一行', '段后'),

  // 页眉页码：基线位置按页眉距 15 mm、页脚距 15 mm 和字号基线偏移换算。
  font('header.font', '页眉', '宋体'), latin('header.latin', '页眉'), size('header.size', '页眉', '小五号', '小五'), align('header.align', '页眉', 'center', '居中'), len('header.position', '页眉', '位置', '页眉距上沿约 1.5 厘米', 51.5, '磅', { source: converted('页眉位置', '15 毫米页眉距加小五号字约 9 磅基线偏移'), check: { metric: 'position', of: '页眉', target: 51.5, tol: T } }), i({ id: 'header.content', part: '页眉', prop: '内容', say: '奇数页写部分标题，偶数页写论文题目', value: 'odd:part,even:title', unit: '无' }), i({ id: 'header.rule', part: '页眉', prop: '线型', say: '页眉下有一条横线', value: 0.75, unit: '磅', source: converted('页眉线', '页眉基线下约 4 磅，线宽取常见 0.75 磅'), check: { metric: 'rule', of: '页眉', target: { top: 55.5, thickness: 0.75, overhang: 0, even: 0.75 }, tol: T } }),
  font('pagenum.font', '页码', 'Times New Roman'), size('pagenum.size', '页码', '小五号', '小五'), latin('pagenum.latin', '页码'), align('pagenum.align', '页码', 'center', '居中'), len('pagenum.position', '页码', '位置', '页码距下沿约 1.5 厘米', 790.5, '磅', { source: converted('页码位置', 'A4 高度减 15 毫米页脚距和小五号字基线偏移'), check: { metric: 'position', of: '页码', target: 790.5, tol: T } }), i({ id: 'pagenum.format', part: '页码', prop: '页码格式', say: '前置部分用大写罗马数字，正文用阿拉伯数字', value: 'front:upper-roman,main:arabic', unit: '无' }),

  // 表、图、公式。三线表线宽和脚注线宽是跨学校都能直接落地的默认值。
  font('table-caption.font', '表题', '宋体'), latin('table-caption.latin', '表题'), size('table-caption.size', '表题', '小四号', '小四'), bool('table-caption.bold', '表题', '加粗', true, '加粗'), align('table-caption.align', '表题', 'center', '居中'), len('table-caption.pitch', '表题', '行距', '表名按正文行距', 18, '磅'),
  font('table.base-font', '表格', '宋体'), latin('table.base-latin', '表格'), size('table.base-size', '表格', '表格用五号字', '五号'), font('table.font', '表内文字', '宋体'), latin('table.latin', '表内文字'), size('table.size', '表内文字', '五号', '五号'), len('table.pitch', '表内文字', '行距', '表内 1.5 倍行距', 15.75, '磅', { source: converted('表内行距', '五号字 10.5 磅 × 1.5，按常见表格网格取 15.75 磅') }), align('table.align', '表内文字', 'justify', '两端对齐'), bool('table.header-bold', '表格', '加粗', true, '表头加粗'),
  len('table.rule-top', '表格', '线型', '顶线较粗', 1.5, '磅', { level: 1 }), len('table.rule-mid', '表格', '线型', '栏目线较细', 0.75, '磅', { level: 2 }), len('table.rule-bottom', '表格', '线型', '底线较粗', 1.5, '磅', { level: 3 }), len('table.rule-divider', '表格', '线型', '表体分隔线', 0.5, '磅', { slot: 'divider' }), len('table.divider-position', '表格', '位置', '表体分隔线贴近上一行', 13.25, '磅', { slot: 'divider', source: converted('表体分隔线位置', '表内行距减去线宽后贴在上一行框下沿') }),
  font('table-note.font', '表注', '宋体'), latin('table-note.latin', '表注'), size('table-note.size', '表注', '小五号', '小五'), len('table-note.pitch', '表注', '行距', '表注按单倍行距', 13.5, '磅'), align('table-note.align', '表注', 'left', '左对齐'),
  font('figure-caption.font', '图题', '宋体'), latin('figure-caption.latin', '图题'), size('figure-caption.size', '图题', '小四号', '小四'), bool('figure-caption.bold', '图题', '加粗', true, '加粗'), align('figure-caption.align', '图题', 'center', '居中'), i({ id: 'figure-caption.position', part: '图题', prop: '位置', say: '图名置于图下方', value: '图下方', unit: '无' }),
  font('figure-note.font', '图注', '宋体'), latin('figure-note.latin', '图注'), size('figure-note.size', '图注', '小五号', '小五'), align('figure-note.align', '图注', 'left', '左对齐'), i({ id: 'figure-note.position', part: '图注', prop: '位置', say: '资料来源置于图名下方', value: '图名之下', unit: '无' }),
  font('equation.font', '公式', '宋体'), latin('equation.latin', '公式'), size('equation.size', '公式', '小四号', '小四'), len('equation.right', '公式', '右边距', '公式编号贴近右边界', 0, '磅'),

  // 脚注：默认按页重编号、带圈数字；位置和线宽均是由常见脚注设置换算。
  font('fn.font', '脚注', '宋体'), latin('fn.latin', '脚注'), size('fn.size', '脚注', '五号', '五号'), len('fn.pitch', '脚注', '行距', '单倍行距', 13.5, '磅'), align('fn.align', '脚注', 'left', '左对齐'), len('fn.indent', '脚注', '首行缩进', '不缩进', 0, '字符'), len('fn.bottom', '脚注', '下边距', '脚注排在版心底部', 638.9, '磅', { source: converted('脚注下边距', '取正文满页末行的位置 638.9（page.bottom）：最后一行脚注落在版心最后一行上，同 Word 的脚注从版心下沿往上排。原先按页脚距 15 毫米换算成 790.5，和页码同一条基线，脚注压在页码上') }), len('fn.sep', '脚注', '分隔符', '序号和文字之间空半个字', 0.5, '字'), i({ id: 'fn.label', part: '脚注', prop: '编号格式', say: '序号用带圈数字', value: '①', unit: '无' }), i({ id: 'fn.restart', part: '脚注', prop: '起始规则', say: '每页重新编号', value: '每页', unit: '无' }), len('fn.mark-size', '脚注', '字号', '正文里的脚注标记用小六号', 6.5, '磅', { slot: 'mark' }), len('fn.mark-raise', '脚注', '位置', '正文里的脚注标记上移', 4, '磅', { slot: 'mark' }), len('fn.num-size', '脚注', '字号', '脚注前序号用小六号', 6.5, '磅', { slot: 'num' }), len('fn.num-raise', '脚注', '位置', '脚注前序号上移', 4, '磅', { slot: 'num' }), len('fn.rule-main', '脚注', '线型', '脚注线半磅', 0.5, '磅'), len('fn.rule', '脚注', '线型', '脚注线半磅', 0.5, '磅', { slot: 'rule' }), len('fn.rule-length', '脚注', '其他', '脚注线约四分之一版心宽', 110, '磅', { slot: 'rule' }), len('fn.rule-above', '脚注', '位置', '脚注线在首条脚注上方', 12, '磅', { slot: 'rule', source: converted('脚注线位置', '高于上移的小六号序号上沿，避免压住脚注文字和序号') }), gap('fn.clear', '正文', '脚注', 18, '正文和脚注之间留出半行', '段前'),

  // 参考文献和引用。
  font('ref.font', '参考文献', '宋体'), latin('ref.latin', '参考文献'), size('ref.size', '参考文献', '五号', '五号'), len('ref.pitch', '参考文献', '行距', '条目内 1.5 倍行距', 15.75, '磅'), align('ref.align', '参考文献', 'left', '左对齐'), len('ref.hang', '参考文献', '悬挂缩进', '续行缩进一个半角字符', 5.25, '磅'), i({ id: 'ref.label', part: '参考文献', prop: '编号格式', say: '序号用方括号', value: '[1]', unit: '无' }), i({ id: 'ref.standard', part: '参考文献', prop: '著录标准', say: '按 GB/T 7714 著录', value: 'GB/T 7714', unit: '无' }), i({ id: 'ref.order', part: '参考文献', prop: '顺序', say: '按正文引用先后排列', value: '引用先后', unit: '无' }), len('cite.size', '引用标注', '字号', '引用标注用小五号', 9, '磅'), i({ id: 'cite.position', part: '引用标注', prop: '位置', say: '引用标注置于正文中', value: 'inline', unit: '无' }),

  // 目录、摘要、关键词。
  font('toc.font.1', '目录', '宋体', { level: 1 }), size('toc.size.1', '目录', '目录章标题用小四号', '小四', { level: 1 }), bool('toc.bold.1', '目录', '加粗', true, '章标题加粗', { level: 1 }), len('toc.indent.1', '目录', '首行缩进', '章标题不缩进', 0, '字符', { level: 1 }), len('toc.sep.1', '目录', '分隔符', '编号和标题之间空一个字', 1, '字', { level: 1 }),
  font('toc.font.2', '目录', '宋体', { level: 2 }), size('toc.size.2', '目录', '目录节标题用小四号', '小四', { level: 2 }), len('toc.indent.2', '目录', '首行缩进', '节标题缩进 2 字符', 2, '字符', { level: 2 }), len('toc.sep.2', '目录', '分隔符', '编号和标题之间空一个字', 1, '字', { level: 2 }),
  font('toc.font.3', '目录', '宋体', { level: 3 }), size('toc.size.3', '目录', '目录目标题用小四号', '小四', { level: 3 }), len('toc.indent.3', '目录', '首行缩进', '目标题缩进 4 字符', 4, '字符', { level: 3 }), len('toc.sep.3', '目录', '分隔符', '编号和标题之间空一个字', 1, '字', { level: 3 }),
  latin('toc.latin', '目录'), latin('toc-en.latin', '英文目录'), len('toc.pitch', '目录', '行距', '目录单倍行距', 18, '磅'), len('toc.position', '目录', '位置', '目录标题后第一条的位置按章标题换算', 126, '磅', { source: converted('目录首条位置', '章标题基线加一行目录行距') }), len('toc.first-gap', '目录', '段前', '章条目前不另空行', 18, '磅', { level: 1, pair: { from: '目录', to: '目录' } }),
  font('abs.font', '中文摘要', '宋体'), latin('abs.latin', '中文摘要'), size('abs.size', '中文摘要', '小四号', '小四'), len('abs.pitch', '中文摘要', '行距', '1.5 倍行距', 18, '磅'), align('abs.align', '中文摘要', 'justify', '两端对齐'), len('abs.indent', '中文摘要', '首行缩进', '首行缩进 2 字符', 2, '字符'), len('abs.title-position', '中文摘要', '位置', '摘要标题置于页首', 108, '磅', { slot: 'title', source: converted('摘要标题位置', '章标题页首位置') }),
  font('abs-en.font', '英文摘要', '宋体'), latin('abs-en.latin', '英文摘要'), size('abs-en.size', '英文摘要', '小四号', '小四'), len('abs-en.pitch', '英文摘要', '行距', '1.5 倍行距', 18, '磅'), align('abs-en.align', '英文摘要', 'justify', '两端对齐'), len('abs-en.indent', '英文摘要', '首行缩进', '首行缩进 2 字符', 2, '字符'), len('abs-en.title-position', '英文摘要', '位置', '英文摘要标题置于页首', 108, '磅', { slot: 'title', source: converted('英文摘要标题位置', '章标题页首位置') }),
  font('kw.font', '关键词', '宋体'), latin('kw.latin', '关键词'), size('kw.size', '关键词', '小四号', '小四'), len('kw.pitch', '关键词', '行距', '按摘要行距', 18, '磅'), align('kw.align', '关键词', 'left', '左对齐'), i({ id: 'kw.sep', part: '关键词', prop: '分隔符', say: '关键词之间用分号隔开', value: '；', unit: '无' }),

  // 封面与声明的最小可用版式，保证通用档案也能走整本排版。
  i({ id: 'cover.start', part: '封面', prop: '起始规则', say: '封面单独一页', value: 'page', unit: '无' }), latin('cover.latin', '封面'), len('cover.bottom', '封面', '下边距', '封面下边距按 2.5 厘米', 70.866, '磅'),
  ...(['code', 'degree', 'degree-type', 'title', 'title-en', 'author', 'field', 'date'] as const).flatMap((slot, n) => [
    font(`cover.${slot}.font`, '封面', slot === 'author' ? '楷体' : '宋体', { slot }), latin(`cover.${slot}.latin`, '封面', { slot }), size(`cover.${slot}.size`, '封面', slot === 'title' ? '中文题目用小二号' : '封面栏目按常见字号', slot === 'title' ? '小二' : slot === 'title-en' ? '三号' : slot === 'author' ? '小二' : '四号', { slot }), align(`cover.${slot}.align`, '封面', 'center', '居中', { slot }), bool(`cover.${slot}.bold`, '封面', '加粗', true, '加粗', { slot }), len(`cover.${slot}.${n === 0 ? 'position' : 'before'}`, '封面', n === 0 ? '位置' : '段前', '封面栏目位置按模板换算', n === 0 ? 150 : 30, '磅', { slot, ...(n === 0 ? {} : { pair: { from: '封面', to: '封面' } }) }),
  ]),
  i({ id: 'cover.code.content', part: '封面', prop: '内容', slot: 'code', say: '封面编码和学号栏按元数据填写', value: '[]', unit: '无' }), i({ id: 'cover.field.content', part: '封面', prop: '内容', slot: 'field', say: '封面指导教师等栏按元数据填写', value: '[["advisor","指导教师："],["major","专业名称："],["submitDate?","论文提交日期："]]', unit: '无' }), i({ id: 'cover.degree.content', part: '封面', prop: '内容', slot: 'degree', say: '写作“学位论文”', value: '学位论文', unit: '无' }), i({ id: 'cover.degree-level.content', part: '封面', prop: '内容', slot: 'degree-level', say: '默认写“硕士”', value: '硕士', unit: '无' }), i({ id: 'cover.degree-type.content', part: '封面', prop: '内容', slot: 'degree-type', say: '学位类别写在括号里', value: '（）', unit: '无' }), i({ id: 'cover.blank-date.content', part: '封面', prop: '内容', slot: 'blank-date', say: '日期缺失时留空', value: '   年   月', unit: '无' }), i({ id: 'cover.date.content', part: '封面', prop: '内容', slot: 'date', say: '日期缺失时留空', value: '20   年   月', unit: '无' }),
  i({ id: 'decl.start', part: '声明页', prop: '起始规则', say: '每份声明单独一页', value: 'page', unit: '无' }), font('decl.font', '声明页', '宋体'), latin('decl.latin', '声明页'), size('decl.size', '声明页', '正文小四号', '小四'), len('decl.pitch', '声明页', '行距', '1.5 倍行距', 18, '磅'), align('decl.align', '声明页', 'justify', '两端对齐'), len('decl.indent', '声明页', '首行缩进', '首行缩进 2 字符', 2, '字符'), len('decl.left', '声明页', '左边距', '左边距 2.5 厘米', 25, '毫米'), len('decl.right', '声明页', '右边距', '右边距 2 厘米', 20, '毫米'),
  ...(['title', 'body', 'heading', 'label', 'sign', 'date'] as const).flatMap((slot) => [font(`decl.${slot}.font`, '声明页', slot === 'label' ? '楷体' : '宋体', { slot }), latin(`decl.${slot}.latin`, '声明页', { slot }), size(`decl.${slot}.size`, '声明页', slot === 'title' ? '标题用小二号' : '正文用小四号', slot === 'title' ? '小二' : '小四', { slot }), len(`decl.${slot}.pitch`, '声明页', '行距', '声明页按 1.5 倍行距', 18, '磅', { slot }), align(`decl.${slot}.align`, '声明页', slot === 'title' ? 'center' : 'left', slot === 'title' ? '居中' : '左对齐', { slot }), len(`decl.${slot}.before`, '声明页', '段前', '声明页元素之间按一个行距', 18, '磅', { slot, pair: { from: '声明页', to: '声明页' } })]),
  len('decl.title.position', '声明页', '位置', '声明标题置于页首', 108, '磅', { slot: 'title', source: converted('声明标题位置', '标题字号和页边距换算出的首行基线') }),
  i({ id: 'decl.order', part: '声明页', prop: '顺序', say: '封面后依次是原创性、著作权和人工智能工具声明', value: '原创性声明,著作权使用声明,人工智能工具声明', unit: '无' }),
]

export const genericCn: Profile = {
  id: 'generic-cn',
  name: '中国高校学位论文通用格式',
  version: '2026-11-16',
  basis: `研究/format-corpus/cn 下 ${SCHOOLS} 所高校 ${5905} 条格式条目的归一化统计；语料未覆盖的基线、页眉页码和脚注位置按通行 Word 设置换算。`,
  items,
}

