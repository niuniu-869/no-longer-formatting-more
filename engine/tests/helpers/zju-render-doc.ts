// 浙大档案排版测试（render-zju.spec.ts）用的合成整本：自己编的文字，和任何论文、范文无关。
// 部分按原稿常见的顺序给（摘要、目次、各章、参考文献、致谢、作者简历），排版器要按档案的“全文/顺序”重排（致谢挪到摘要之前）。
// 有封面、题名页的栏目值（Doc.meta），三章（节、三级标题、一段跨页的长段落），一张跨好几页的表，带“•”的列表（仿宋没有这个字），参考文献。

import type { Block, Doc, Inline, Part } from '../../src/model.ts'

/** 只有汉字、没有标点的占位文字。 */
const HAN = '合成测试用的正文文字只用来占位排出若干行和任何论文都没有关系也不引用真实的数据浙江大学格式'
export const han = (n: number, seed = 0) => Array.from({ length: n }, (_, i) => HAN[(i + seed) % HAN.length]).join('')
const t = (text: string): Inline => ({ t: 'text', text })
const cite = (text: string): Inline => ({ t: 'cite', text })
const para = (id: string, content: Inline[]): Block => ({ kind: 'paragraph', id, role: 'body', content })
const row = (...c: string[]) => c.map((x) => ({ content: [t(x)] }))
const h = (id: string, level: 1 | 2 | 3, label: string | undefined, text: string): Block => ({ kind: 'heading', id, level, ...(label ? { label } : {}), content: [t(text)] })

/** 封面、题名页的栏目值（合成的）。 */
export const ZJU_META: Doc['meta'] = {
  title: '合成测试用的论文题目',
  titleEn: 'A Synthetic Thesis Title For Layout Tests',
  classNumber: 'TP391',
  studentId: '22000000',
  author: '某某某',
  advisor: '某某某 教授',
  major: '合成专业',
  researchField: '排版测试',
  college: '合成学院',
  submitDate: '2026年5月',
  defenseDate: '2026年6月',
  reviewers: '甲某某 教授 合成大学\n乙某某 研究员 合成研究所',
  committeeChair: '丙某某 教授 合成大学',
  committee: '丁某某 教授 合成大学\n戊某某 副教授 合成大学\n己某某 教授 合成研究所',
}

export function zjuRenderDoc(): Doc {
  const part = (kind: Part['kind'], blocks: Block[]): Part => ({ kind, id: blocks[0]!.id, blocks, footnotes: [] })
  const chapter = (n: number, extra: Block[] = []): Part =>
    part('chapter', [
      h(`c${n}`, 1, String(n), `第${n}章的标题`),
      para(`c${n}-p1`, [t(han(150, n)), cite(`[${n}]`), t(`${han(80, n + 2)}。`)]),
      h(`c${n}-s1`, 2, `${n}.1`, '第一节'),
      para(`c${n}-p2`, [t(`${han(120, n + 4)}。`)]),
      h(`c${n}-s1-1`, 3, `${n}.1.1`, '三级标题'),
      para(`c${n}-p3`, [t(`${han(200, n + 6)}。`)]),
      ...extra,
      h(`c${n}-s2`, 2, `${n}.2`, '第二节'),
      para(`c${n}-p4`, [t(`${han(260, n + 8)}。`)]),
    ])
  const table: Block = {
    kind: 'table',
    id: 't21',
    caption: { id: 't21c', content: [t('表 2.1 跨页的合成表')] },
    rows: [row('项目', '甲', '乙'), ...Array.from({ length: 60 }, (_, i) => row(`第 ${i + 1} 行`, String(100 + i), String(300 + i)))],
    headerRows: 1,
    widths: [2, 1, 1],
    notes: [{ id: 't21s', role: 'source', content: [t('资料来源：合成数据。')] }],
  }
  const list: Block = {
    kind: 'list',
    id: 'l11',
    items: [
      { id: 'l11a', label: '•', content: [t(`${han(40, 1)}；`)] },
      { id: 'l11b', label: '•', content: [t(`${han(50, 3)}；`)] },
      { id: 'l11c', label: '•', content: [t(`${han(30, 5)}。`)] },
    ],
  }
  return {
    version: 1,
    meta: { ...ZJU_META },
    parts: [
      part('abstract-zh', [h('az', 1, undefined, '摘　要'), para('az-p1', [t(`${han(200, 2)}。`)]), { kind: 'keywords', id: 'az-k', lang: 'zh', content: [t('关键词：合成；排版；测试；浙江大学')] }]),
      part('abstract-en', [
        h('ae', 1, undefined, 'Abstract'),
        para('ae-p1', [t('This synthetic abstract only fills a few lines of the page so that the layout of the English abstract can be measured by the tests. '.repeat(3).trim())]),
        { kind: 'keywords', id: 'ae-k', lang: 'en', content: [t('Keywords: synthetic; layout; test')] },
      ]),
      part('toc', [h('toc-t', 1, undefined, '目　次')]),
      chapter(1, [list]),
      chapter(2, [para('c2-pt', [t(`${han(60, 3)}。`)]), table, para('c2-pa', [t(`${han(90, 5)}。`)])]),
      // 第 3 章有一段跨页的长段落：排出整页都是正文的页（末行正好在版心下边界上）
      chapter(3, [para('c3-long', [t(`${han(1500, 7)}。`)])]),
      part('references', [
        h('r0', 1, undefined, '参考文献'),
        ...Array.from({ length: 5 }, (_, i): Block => ({ kind: 'ref', id: `r${i + 1}`, label: `[${i + 1}]`, content: [t(`合成作者${i + 1}. ${han(30 + i * 12, i)}[J]. 合成期刊, 2026, ${i + 1}(2): ${10 + i}-${20 + i}.`)] })),
      ]),
      part('acknowledgements', [h('ack', 1, undefined, '致　谢'), para('ack-p1', [t(`${han(120, 9)}。`)])]),
      part('achievements', [h('cv', 1, undefined, '作者简历'), para('cv-p1', [t(`${han(60, 4)}。`)])]),
    ],
  }
}
