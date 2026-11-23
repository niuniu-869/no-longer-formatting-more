// 测试用的第二份档案：数值和基线档案（engine/local-profiles）完全不同（行距 20、五号楷体正文、不同的边距和标题间距），
// 正文还不设西文字体（行框的主字体从 Times New Roman 换成楷体），用来验证排版器没有为某一所学校手调常数。

import type { FormatItem, Profile } from '../../src/profile.ts'

const U = { kind: 'user', note: '测试档案' } as const
const T = 0.05

/** 目标值：首行 100、末行 720、每页 32 行、行距 20；左 80 右 100；章 130。 */
export const TEST_TARGETS = {
  first: 100.0,
  last: 720.0,
  lines: 32,
  pitch: 20,
  left: 80,
  right: 100,
  h1: 130.0,
  gaps: {
    '一级标题>正文': 41.3,
    '一级标题>二级标题': 47.7,
    '二级标题>正文': 27.9,
    '正文>二级标题': 44.6,
    '正文>三级标题': 31.2,
    '三级标题>正文': 25.5,
    '二级标题>三级标题': 33.8,
    '正文>正文': 20,
  } as Record<string, number>,
  sizes: { body: 10.5, h1: 16, h2: 14, h3: 12 },
}

/**
 * 表、图、参考文献的目标值（和基线档案都不同）。字体和字号也换了（独立量具按字号、编号和上下文认部位）：
 * 表名仿宋小四、表内宋体 9 磅、资料来源宋体 8 磅、图名黑体五号、图的资料来源仿宋 7.5 磅、参考文献宋体 9 磅。
 * 图的先后也换了：图名在图下方，资料来源在图名之下。
 */
export const TEST_BLOCK_TARGETS = {
  gaps: {
    '正文>表题': 38.0,
    '表题>表内文字': 17.2,
    '表内文字>表注': 15.3,
    '表注>正文': 36.9,
    '表注>表注': 10.0,
    '正文>图': 20.0,
    '图>图题': 14.5,
    '图题>图注': 12.2,
    '图注>正文': 33.3,
    '图注>图注': 9.0,
    '一级标题>参考文献': 35.0,
    '参考文献>参考文献': 15.5,
  } as Record<string, number>,
  pitch: { 表内文字: 14.0, 表注: 10.0, 图注: 9.0, 参考文献: 13.0 } as Record<string, number>,
  rules: { top: 1.2, mid: 0.4, bottom: 0.8 },
  hang: 18,
  refSep: 3,
  fonts: { 表题: ['仿宋', 12], 表内文字: ['宋体', 9], 表注: ['宋体', 8], 图题: ['黑体', 10.5], 图注: ['仿宋', 7.5], 参考文献: ['宋体', 9] } as Record<string, [string, number]>,
}

const gap = (id: string, from: FormatItem['part'], to: FormatItem['part'], prop: '段前' | '段后'): FormatItem => {
  const v = TEST_TARGETS.gaps[`${from}>${to}`]!
  return { id, part: prop === '段前' ? to : from, prop, pair: { from, to }, say: '测试间距', value: v, unit: '磅', source: U, check: { metric: 'gap', from, to, target: v, tol: T } }
}

const heading = (k: string, part: FormatItem['part'], size: string, align: 'left' | 'center'): FormatItem[] => [
  { id: `${k}.font`, part, prop: '字体', say: '黑体', value: '黑体', unit: '无', source: U },
  { id: `${k}.latin`, part, prop: '西文字体', say: 'Times New Roman', value: 'Times New Roman', unit: '无', source: U },
  { id: `${k}.size`, part, prop: '字号', say: size, value: size, unit: '字号名', source: U },
  { id: `${k}.bold`, part, prop: '加粗', say: '加粗', value: true, unit: '无', source: U },
  { id: `${k}.align`, part, prop: '对齐', say: align === 'center' ? '居中' : '顶格', value: align, unit: '无', source: U },
]

export const testProfile: Profile = {
  id: 'test-other',
  name: '测试用的另一套格式',
  version: 'test',
  basis: '测试用，数值随意取',
  items: [
    { id: 'page.paper', part: '纸张', prop: '纸张大小', say: 'A4', value: 'A4', unit: '无', source: U },
    { id: 'page.left', part: '页边距', prop: '左边距', say: '左', value: TEST_TARGETS.left, unit: '磅', source: U, check: { metric: 'margin-left', of: '正文', target: TEST_TARGETS.left, tol: T } },
    { id: 'page.right', part: '页边距', prop: '右边距', say: '右', value: TEST_TARGETS.right, unit: '磅', source: U, check: { metric: 'margin-right', of: '正文', target: TEST_TARGETS.right, tol: T } },
    { id: 'page.top', part: '页边距', prop: '上边距', say: '上', value: TEST_TARGETS.first, unit: '磅', source: U, check: { metric: 'position', of: '正文', target: TEST_TARGETS.first, tol: T } },
    { id: 'page.bottom', part: '页边距', prop: '下边距', say: '下', value: TEST_TARGETS.last, unit: '磅', source: U, check: { metric: 'last-baseline', of: '正文', target: TEST_TARGETS.last, tol: T } },
    { id: 'body.lines', part: '正文', prop: '数量', say: '32 行', value: TEST_TARGETS.lines, unit: '行', source: U, check: { metric: 'lines-per-page', of: '正文', target: TEST_TARGETS.lines, tol: 0 } },
    { id: 'body.font', part: '正文', prop: '字体', say: '楷体', value: '楷体', unit: '无', source: U },
    { id: 'body.size', part: '正文', prop: '字号', say: '五号', value: '五号', unit: '字号名', source: U },
    { id: 'body.pitch', part: '正文', prop: '行距', say: '行距 20 磅', value: TEST_TARGETS.pitch, unit: '磅', source: U, check: { metric: 'pitch', of: '正文', target: TEST_TARGETS.pitch, tol: T } },
    { id: 'body.indent', part: '正文', prop: '首行缩进', say: '2 字符', value: 2, unit: '字符', source: U },
    { id: 'body.align', part: '正文', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', source: U },
    ...heading('h1', '一级标题', '三号', 'center'),
    { id: 'h1.position', part: '一级标题', prop: '位置', say: '章标题位置', value: TEST_TARGETS.h1, unit: '磅', source: U, check: { metric: 'position', of: '一级标题', target: TEST_TARGETS.h1, tol: T } },
    { id: 'h1.start', part: '一级标题', prop: '起始规则', say: '另起一页', value: 'page', unit: '无', source: U },
    ...heading('h2', '二级标题', '四号', 'left'),
    ...heading('h3', '三级标题', '小四', 'left'),
    gap('gap.h1-body', '一级标题', '正文', '段后'),
    gap('gap.h1-h2', '一级标题', '二级标题', '段前'),
    gap('gap.h2-body', '二级标题', '正文', '段后'),
    gap('gap.body-h2', '正文', '二级标题', '段前'),
    gap('gap.body-h3', '正文', '三级标题', '段前'),
    gap('gap.h3-body', '三级标题', '正文', '段后'),
    gap('gap.h2-h3', '二级标题', '三级标题', '段前'),
    gap('gap.body-body', '正文', '正文', '段前'),
    { id: 'cite.size', part: '引用标注', prop: '字号', say: '六号', value: '六号', unit: '字号名', source: U },
    ...blockItems(),
  ],
}

function blockItems(): FormatItem[] {
  const B = TEST_BLOCK_TARGETS
  const g = (id: string, from: FormatItem['part'], to: FormatItem['part']): FormatItem => {
    const v = B.gaps[`${from}>${to}`]!
    return { id, part: to, prop: '段前', pair: { from, to }, say: '测试间距', value: v, unit: '磅', source: U, check: { metric: 'gap', from, to, target: v, tol: T } }
  }
  const text = (k: string, part: FormatItem['part']): FormatItem[] => {
    const [font, size] = B.fonts[part]!
    const out: FormatItem[] = [
      { id: `${k}.font`, part, prop: '字体', say: font, value: font, unit: '无', source: U },
      { id: `${k}.latin`, part, prop: '西文字体', say: 'Times New Roman', value: 'Times New Roman', unit: '无', source: U },
      { id: `${k}.size`, part, prop: '字号', say: `${size} 磅`, value: size, unit: '磅', source: U },
    ]
    const p = B.pitch[part]
    if (p) out.push({ id: `${k}.pitch`, part, prop: '行距', say: `行距 ${p} 磅`, value: p, unit: '磅', source: U, check: { metric: 'pitch', of: part, target: p, tol: T } })
    return out
  }
  const rule = (level: 1 | 2 | 3, v: number): FormatItem => ({ id: `table.rule${level}`, part: '表格', prop: '线型', level, say: `${v} 磅`, value: v, unit: '磅', source: U })
  return [
    ...text('tcap', '表题'),
    { id: 'tcap.align', part: '表题', prop: '对齐', say: '居中', value: 'center', unit: '无', source: U },
    ...text('table', '表内文字'),
    rule(1, B.rules.top),
    rule(2, B.rules.mid),
    rule(3, B.rules.bottom),
    ...text('tsrc', '表注'),
    ...text('fcap', '图题'),
    { id: 'fcap.align', part: '图题', prop: '对齐', say: '居中', value: 'center', unit: '无', source: U },
    { id: 'fcap.position', part: '图题', prop: '位置', say: '图名在图下方', value: '图下方', unit: '无', source: U },
    ...text('fsrc', '图注'),
    { id: 'fsrc.position', part: '图注', prop: '位置', say: '资料来源在图名之下', value: '图名之下', unit: '无', source: U },
    ...text('ref', '参考文献'),
    { id: 'ref.hang', part: '参考文献', prop: '悬挂缩进', say: `悬挂 ${B.hang} 磅`, value: B.hang, unit: '磅', source: U },
    { id: 'ref.sep', part: '参考文献', prop: '分隔符', say: `序号后空 ${B.refSep} 磅`, value: B.refSep, unit: '磅', source: U },
    g('gap.body-tcap', '正文', '表题'),
    g('gap.tcap-table', '表题', '表内文字'),
    g('gap.table-tsrc', '表内文字', '表注'),
    g('gap.tsrc-body', '表注', '正文'),
    g('gap.tsrc-tsrc', '表注', '表注'),
    g('gap.body-fig', '正文', '图'),
    g('gap.fig-fcap', '图', '图题'),
    g('gap.fcap-fsrc', '图题', '图注'),
    g('gap.fsrc-body', '图注', '正文'),
    g('gap.fsrc-fsrc', '图注', '图注'),
    g('gap.h1-ref', '一级标题', '参考文献'),
    g('gap.ref-ref', '参考文献', '参考文献'),
  ]
}
