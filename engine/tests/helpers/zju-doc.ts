// 浙大格式检查用的合成整本（check-zju.spec.ts）：自己编的文字，和任何论文、范文无关。
// 编号按浙大的写法（章“1”、节“1.1”、“1.1.1”、四级“（1）”），表、图按章编号（表 1.1、图 1.1）。
// 有中英文摘要和关键词、目录（排版器生成）、两章（第 1 章标题下面直接是正文，第 2 章标题下面直接是节）、
// 一到四级标题、三线表（一张跨页、一张表后直接接正文）、图（图名后直接接正文）、上标引用、两条同页的脚注、
// 两个独立公式、参考文献（几条换行的）、致谢。档案里每一种有量法的块都排得出来。

import fs from 'node:fs'
import path from 'node:path'
import type { Block, Doc, Inline, Part } from '../../src/model.ts'
import { png } from './tex2doc.ts'

const HAN = '合成的浙江大学格式检查用正文只用来占位排出若干行和任何论文都没有关系也不引用真实的数据'
const han = (n: number, seed = 0) => Array.from({ length: n }, (_, i) => HAN[(i + seed) % HAN.length]).join('')
const t = (text: string): Inline => ({ t: 'text', text })
const cite = (text: string): Inline => ({ t: 'cite', text })
const fn = (note: string): Inline => ({ t: 'fnref', note })
const para = (id: string, content: Inline[]): Block => ({ kind: 'paragraph', id, role: 'body', content })
const body = (id: string, n: number, seed = 0) => para(id, [t(`${han(n, seed)}。`)])
const row = (...c: string[]) => c.map((x) => ({ content: [t(x)] }))

export function zjuDoc(imageDir: string): Doc {
  const fig = path.join(imageDir, 'zju-fig.png')
  fs.writeFileSync(fig, png(120, 60, (x, y) => (x * 5 + y * 3) & 0xff))
  const part = (kind: Part['kind'], blocks: Block[], footnotes: Part['footnotes'] = []): Part => ({ kind, id: blocks[0]!.id, blocks, footnotes })
  const absZh = part('abstract-zh', [
    { kind: 'heading', id: 'az', level: 1, content: [t('摘要')] },
    body('az1', 150, 1),
    body('az2', 120, 4),
    { kind: 'keywords', id: 'azk', lang: 'zh', content: [t('关键词：合成；占位；格式检查；浙江大学')] },
  ])
  const absEn = part('abstract-en', [
    { kind: 'heading', id: 'ae', level: 1, content: [t('Abstract')] },
    para('ae1', [t('This synthetic abstract is written only to fill several lines of text. It has nothing to do with any real thesis, and it cites no real data. '.repeat(4).trim())]),
    { kind: 'keywords', id: 'aek', lang: 'en', content: [t('Key words: synthetic; placeholder; format check')] },
  ])
  const ch1 = part(
    'chapter',
    [
      { kind: 'heading', id: 'c1', level: 1, label: '1', content: [t('绪论')] },
      // 章标题下面直接是正文
      para('c1p1', [t(han(80, 2)), cite('[1]'), t(`${han(60, 5)}。`)]),
      para('c1p2', [t(han(40, 3)), fn('n1'), t(han(30, 6)), fn('n2'), t(`${han(50, 1)}。`)]),
      { kind: 'heading', id: 'c1s1', level: 2, label: '1.1', content: [t('研究背景')] },
      para('c1p3', [cite('[2-4]'), t(`${han(90, 7)}，其中 ESG 2026 和 R2 用 Times New Roman 排。`)]),
      { kind: 'heading', id: 'c1s1a', level: 3, label: '1.1.1', content: [t('第一个小节')] },
      body('c1p4', 100, 3),
      { kind: 'heading', id: 'c1s1a1', level: 4, label: '（1）', content: [t('四级标题')] },
      body('c1p5', 70, 2),
      // 跨好几页的长段落：满页正文
      body('c1long', 37 * 64, 4),
      { kind: 'heading', id: 'c1s2', level: 2, label: '1.2', content: [t('表和图')] },
      body('c1p6', 60, 1),
      {
        kind: 'table', id: 'tb1', caption: { id: 'tb1c', content: [t('表 1.1 跨页的三线表')] },
        rows: [row('项目', '甲', '乙'), ...Array.from({ length: 40 }, (_, i) => row(`第 ${i + 1} 行`, String(100 + i), String(300 + i)))],
        headerRows: 1, widths: [2, 1, 1], notes: [{ id: 'tb1s', role: 'source', content: [t('资料来源：合成数据。')] }],
      },
      body('c1p7', 60, 4),
      // 表后直接接正文（没有资料来源）
      {
        kind: 'table', id: 'tb2', caption: { id: 'tb2c', content: [t('表 1.2 表后直接是正文')] },
        rows: [row('类别', '数量'), row('甲类', '12'), row('乙类', '34'), row('丙类', '56')], headerRows: 1, widths: [1, 1], notes: [],
      },
      body('c1p8', 60, 5),
      // 图名后直接接正文
      { kind: 'figure', id: 'fg1', image: { src: fig, width: 300, height: 150 }, caption: { id: 'fg1c', content: [t('图 1.1 合成的图')] }, notes: [] },
      body('c1p9', 60, 6),
      { kind: 'heading', id: 'c1s3', level: 2, label: '1.3', content: [t('小结')] },
      body('c1p10', 60, 7),
      body('c1p11', 60, 3),
    ],
    [
      { id: 'n1', content: [t('第一条合成脚注。')] },
      { id: 'n2', content: [t(`第二条合成脚注，${han(40, 2)}。`)] },
    ],
  )
  const ch2 = part('chapter', [
    { kind: 'heading', id: 'c2', level: 1, label: '2', content: [t('研究设计')] },
    // 章标题下面直接是节
    { kind: 'heading', id: 'c2s1', level: 2, label: '2.1', content: [t('样本')] },
    body('c2p1', 120, 2),
    // 公式放在新起一章的第一页上，不会落到页首（落到页首就没有“公式与上面的文字”可量）
    { kind: 'equation', id: 'eq1', math: {}, content: [t('y = a + b\t(2.1)')] },
    { kind: 'equation', id: 'eq2', math: {}, content: [t('z = 2a\t(2.2)')] },
    body('c2p1b', 60, 4),
    { kind: 'heading', id: 'c2s1a', level: 3, label: '2.1.1', content: [t('又一个小节')] },
    body('c2p2', 80, 5),
  ])
  const refs = part('references', [
    { kind: 'heading', id: 'rf', level: 1, content: [t('参考文献')] },
    ...Array.from({ length: 6 }, (_, i): Block => ({ kind: 'ref', id: `rf${i + 1}`, label: `[${i + 1}]`, content: [t(`合成作者${i + 1}. ${han(30 + i * 18, i)}[J]. 合成期刊, 2026, ${i + 1}(2): ${10 + i}-${20 + i}.`)] })),
  ])
  const ack = part('acknowledgements', [{ kind: 'heading', id: 'ak', level: 1, content: [t('致谢')] }, body('ak1', 90, 3)])
  return { version: 1, meta: { title: '合成的浙江大学格式检查', titleEn: 'A Synthetic Thesis for Format Checking' }, parts: [absZh, absEn, part('toc', [{ kind: 'heading', id: 'toc-t', level: 1, content: [t('目　次')] }]), ch1, ch2, refs, ack] }
}
