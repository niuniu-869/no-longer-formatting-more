// 回归测试用的合成整本（regress-*.spec.ts）：自己编的文字，和任何论文、范文无关。
// 目录；一章里有一到四级标题、三线表（一张跨页、两张同页，同页的第一张带一条分隔线）、图、两条同页的脚注、两个独立公式；参考文献。
// 上标引用放在行首（段首缩进之后、版心左边）、行尾、单独成行；给了 longSplit 时再在长段落的这个字前插一个，
// 用来放到某一页的第一行（调用方排两遍：第一遍找出那一页第一行从第几个字起）。

import fs from 'node:fs'
import path from 'node:path'
import type { Block, Doc, Inline, Part } from '../../src/model.ts'
import { png } from './tex2doc.ts'

/** 只有汉字、没有标点的占位文字：每行能排几个字是定的（正文 12 磅，版心 415.3 磅：首行 32 字，续行 34 字）。 */
const HAN = '合成回归测试用的正文文字只用来占位排出若干行和任何论文都没有关系也不引用真实的数据'
const han = (n: number, seed = 0) => Array.from({ length: n }, (_, i) => HAN[(i + seed) % HAN.length]).join('')
const t = (text: string): Inline => ({ t: 'text', text })
const cite = (text: string): Inline => ({ t: 'cite', text })
const fn = (note: string): Inline => ({ t: 'fnref', note })
const para = (id: string, content: Inline[]): Block => ({ kind: 'paragraph', id, role: 'body', content })
const row = (...c: string[]) => c.map((x) => ({ content: [t(x)] }))
/** 首行 32 字、续行 34 字。 */
const FIRST = 32
const NEXT = 34
/** 宽的引用（8 磅的上标约 35 磅宽，比两个正文字宽）：行首是它时最容易被量成单独一行。 */
export const WIDE = '[10-12,15]'

export function synthDoc(imageDir: string, longSplit?: number): Doc {
  const fig = path.join(imageDir, 'fig.png')
  fs.writeFileSync(fig, png(120, 60, (x, y) => (x * 3 + y * 5) & 0xff))
  const long = han(NEXT * 60, 7)
  const longContent: Inline[] = longSplit === undefined ? [t(long)] : [t(long.slice(0, longSplit)), cite('[20-22,25]'), t(long.slice(longSplit))]
  const chapter: Block[] = [
    { kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [t('合成回归测试')] },
    { kind: 'heading', id: 'h2a', level: 2, label: '1.1', content: [t('上标引用的位置')] },
    // 行尾：第 2 行排 33 个字再接一个窄的引用，引用落在这一行的末尾
    para('p-end', [t(han(FIRST + NEXT - 1, 1)), cite('[2]'), t(`${han(50, 3)}。`)]),
    // 行首（段首，在首行缩进之后）和行首（续行，在版心左边）
    para('p-start', [cite(WIDE), t(`${han(70, 5)}。`)]),
    para('p-cont', [t(han(FIRST + NEXT, 9)), cite('[13-15,18]'), t(`${han(60, 2)}。`)]),
    // 单独成行：只有一个引用和一个句号
    para('p-alone', [cite('[9]'), t('。')]),
    // 两条脚注在同一页
    para('p-fn', [t(han(40, 4)), fn('n1'), t(han(30, 6)), fn('n2'), t(`${han(40, 8)}。`)]),
    { kind: 'heading', id: 'h3a', level: 3, label: '1.1.1', content: [t('三级标题')] },
    // 正文里的西文和数字（Times New Roman）
    para('p-h3', [t(`${han(40, 3)}，按 Times New Roman 排的 ESG 2026 和 R2 两处，${han(40, 5)}。`)]),
    { kind: 'heading', id: 'h4a', level: 4, label: '（1）', content: [t('四级标题')] },
    para('p-h4', [t(`${han(80, 2)}。`)]),
    { kind: 'heading', id: 'h4b', level: 4, label: '（2）', content: [t('又一个四级标题')] },
    para('p-h4b', [t(`${han(60, 6)}。`)]),
    // 一页的第一行：长段落跨好几页，第二遍在某页第一行的开头插一个引用
    para('p-long', longContent),
    { kind: 'heading', id: 'h2b', level: 2, label: '1.2', content: [t('表和图')] },
    para('p-t1', [t(`${han(70, 1)}。`)]),
    {
      kind: 'table', id: 't1', caption: { id: 't1c', content: [t('表 1.1：跨页的三线表')] },
      rows: [row('项目', '甲', '乙'), ...Array.from({ length: 46 }, (_, i) => row(`第 ${i + 1} 行`, String(100 + i), String(300 + i)))],
      headerRows: 1, widths: [2, 1, 1], notes: [{ id: 't1s', role: 'source', content: [t('资料来源：合成数据。')] }],
    },
    para('p-t2', [t(`${han(60, 4)}。`)]),
    {
      kind: 'table', id: 't2', caption: { id: 't2c', content: [t('表 1.2：同页的第一张表')] },
      rows: [row('类别', '数量'), row('甲类', '12'), row('乙类', '34'), row('丙类', '56')], headerRows: 1, dividers: [1], widths: [1, 1],
      notes: [{ id: 't2s', role: 'source', content: [t('资料来源：合成数据。')] }],
    },
    {
      kind: 'table', id: 't3', caption: { id: 't3c', content: [t('表 1.3：同页的第二张表')] },
      rows: [row('类别', '数量'), row('丁类', '78'), row('戊类', '90')], headerRows: 1, widths: [1, 1],
      notes: [{ id: 't3s', role: 'source', content: [t('资料来源：合成数据。')] }],
    },
    para('p-f1', [t(`${han(60, 5)}。`)]),
    { kind: 'figure', id: 'f1', image: { src: fig, width: 300, height: 150 }, caption: { id: 'f1c', content: [t('图 1.1：合成的图')] }, notes: [{ id: 'f1s', role: 'source', content: [t('资料来源：合成数据。')] }] },
    para('p-f2', [t(`${han(60, 7)}。`)]),
    { kind: 'heading', id: 'h2c', level: 2, label: '1.3', content: [t('公式')] },
    para('p-e1', [t(`${han(60, 8)}。`)]),
    { kind: 'equation', id: 'e1', math: {}, content: [t('y = a + b\t（1.1）')] },
    { kind: 'equation', id: 'e2', math: {}, content: [t('z = 2a\t（1.2）')] },
    para('p-e2', [t(`${han(60, 3)}。`)]),
  ]
  const refs: Block[] = [
    { kind: 'heading', id: 'r0', level: 1, content: [t('参考文献')] },
    ...Array.from({ length: 6 }, (_, i): Block => ({ kind: 'ref', id: `r${i + 1}`, label: `[${i + 1}]`, content: [t(`合成作者${i + 1}. ${han(20 + i * 15, i)}[J]. 合成期刊, 2026, ${i + 1}(2): ${10 + i}-${20 + i}.`)] })),
  ]
  const part = (kind: Part['kind'], blocks: Block[], footnotes: Part['footnotes'] = []): Part => ({ kind, id: blocks[0]!.id, blocks, footnotes })
  return {
    version: 1,
    meta: { title: '合成回归测试' },
    parts: [
      part('toc', [{ kind: 'heading', id: 'toc-t', level: 1, content: [t('目　录')] }]),
      part('chapter', chapter, [
        { id: 'n1', content: [t('第一条合成脚注。')] },
        { id: 'n2', content: [t(`第二条合成脚注，${han(50, 2)}。`)] },
      ]),
      part('references', refs),
    ],
  }
}

