// 回归测试用的合成整本（regress-profiles.spec.ts）：自己编的文字，和任何论文、范文无关。
// 摘要、目录、两章（表、图、上标和平排的引用、一条脚注）、参考文献、致谢；withCover 时前面再带一份“别的学校写法”的原稿封面和两份声明
// （真实用户的草稿常带着别的版式的封面，SPEC 3.14）。orphan 时第二章里多一段旁边没有图的图题（装配保留成单独的一段，角色还是图题）、
// 两条落在章里的原目录条目（目录标题被标成了章、插图清单这类），第一章多一段模板式的“××××……”占位。

import fs from 'node:fs'
import path from 'node:path'
import type { Block, Doc, Inline, Part } from '../../src/model.ts'
import { png } from './tex2doc.ts'

const HAN = '合成回归测试用的占位文字和任何论文都没有关系也不引用真实的数据只用来排出若干行'
const han = (n: number, seed = 0) => Array.from({ length: n }, (_, i) => HAN[(i + seed) % HAN.length]).join('')
const t = (text: string): Inline => ({ t: 'text', text })
const para = (id: string, content: Inline[], role: 'body' | 'cover' | 'signature' | 'toc-entry' = 'body'): Block => ({ kind: 'paragraph', id, role, content })
const row = (...c: string[]) => c.map((x) => ({ content: [t(x)] }))
const part = (kind: Part['kind'], blocks: Block[]): Part => ({ kind, id: blocks[0]!.id, blocks, footnotes: [] })

/** 封面栏目值（合成的）。 */
export const COVER_META: Doc['meta'] = {
  title: '合成回归测试用的论文题目',
  titleEn: 'A Synthetic Title For Regression Tests',
  author: '合成作者',
  studentId: '00000000',
  advisor: '合成导师 教授',
  major: '2022 级 合成专业',
  college: '合成学院',
  submitDate: '2026 年 5 月',
  coverDate: '2026 年 5 月',
}

export function coverDoc(imageDir: string, opts: { withCover: boolean; orphan?: boolean; meta?: Doc['meta'] }): Doc {
  const fig = path.join(imageDir, 'regress-cover-fig.png')
  fs.writeFileSync(fig, png(120, 60, (x, y) => (x * 7 + y * 3) & 0xff))
  const cover = part('cover', [
    para('cv1', [t('合成大学')], 'cover'),
    para('cv2', [t('硕士学位论文')], 'cover'),
    para('cv3', [t('合成回归测试用的论文题目')], 'cover'),
    para('cv4', [t('作者姓名：合成作者')], 'cover'),
    para('cv5', [t('指导教师：合成导师 教授')], 'cover'),
    para('cv6', [t('论文提交日期：二〇二六年五月')], 'cover'),
  ])
  const decl1 = part('declaration', [
    { kind: 'heading', id: 'dc1', level: 1, content: [t('学位论文原创性声明')] },
    para('dc1p', [t(`${han(70, 1)}。`)]),
    para('dc1s', [t('声明人（签名）：')], 'signature'),
    para('dc1d', [t('年　　月　　日')], 'signature'),
  ])
  const decl2 = part('declaration', [
    { kind: 'heading', id: 'dc2', level: 1, content: [t('学位论文使用授权声明')] },
    para('dc2p', [t(`${han(60, 2)}。`)]),
    para('dc2s', [t('声明人（签名）：　　　导师（签名）：')], 'signature'),
  ])
  const ch1 = part('chapter', [
    { kind: 'heading', id: 'c1', level: 1, label: '1', content: [t('第一章的标题')] },
    // 上标的引用（原稿是上标）和平排的引用（原稿是平排，如“由文献[2]可知”）
    para('c1p1', [t(han(60, 3)), { t: 'cite', text: '[1]', sup: true }, t(`${han(40, 5)}，由文献`), { t: 'cite', text: '[2]', sup: false }, t(`可知${han(30, 1)}。`)]),
    { kind: 'heading', id: 'c1s1', level: 2, label: '1.1', content: [t('第一节')] },
    para('c1p2', [t(`${han(90, 4)}`), { t: 'fnref', note: 'fn1' }, t('。')]),
    {
      kind: 'table', id: 'tb1', caption: { id: 'tb1c', content: [t('表 1.1 合成的表')] },
      rows: [row('项目', '甲', '乙'), ...Array.from({ length: 4 }, (_, i) => row(`第 ${i + 1} 行`, String(100 + i), String(200 + i)))],
      headerRows: 1, widths: [2, 1, 1], notes: [{ id: 'tb1s', role: 'source', content: [t('资料来源：合成数据。')] }],
    },
    para('c1p3', [t(`${han(60, 6)}。`)]),
    ...(opts.orphan ? [para('fill', [t(`${'×'.repeat(150)}（小四号仿宋，1.5 倍行距）`)])] : []),
  ])
  // 第一章的脚注：脚注排在版心底部，不能和页码压在同一条基线上
  ch1.footnotes.push({ id: 'fn1', content: [t(`合成的脚注${han(20, 8)}。`)] })
  const ch2Blocks: Block[] = [
    { kind: 'heading', id: 'c2', level: 1, label: '2', content: [t('第二章的标题')] },
    para('c2p1', [t(`${han(80, 2)}。`)]),
    { kind: 'figure', id: 'fg1', image: { src: fig, width: 240, height: 120 }, caption: { id: 'fg1c', content: [t('图 2.1 合成的图')] }, notes: [] },
    para('c2p2', [t(`${han(70, 7)}。`)]),
  ]
  // 旁边没有图的图题：装配保留成单独的一段，角色还是图题（模型里段落的角色由读入、装配那边增补）
  if (opts.orphan)
    ch2Blocks.push(
      { kind: 'paragraph', id: 'orph', role: 'figure-caption', content: [t('图 2.2 旁边没有图的图题')] } as unknown as Block,
      para('c2p3', [t(`${han(50, 3)}。`)]),
      para('toc1', [t('图 2.1 合成的图……………………3')], 'toc-entry'),
      para('toc2', [t('表 1.1 合成的表……………………2')], 'toc-entry'),
    )
  const refs = part('references', [
    { kind: 'heading', id: 'r0', level: 1, content: [t('参考文献')] },
    ...Array.from({ length: 3 }, (_, i): Block => ({ kind: 'ref', id: `r${i + 1}`, label: `[${i + 1}]`, content: [t(`合成作者${i + 1}. ${han(20 + i * 10, i)}[J]. 合成期刊, 2026, ${i + 1}(2): ${10 + i}-${20 + i}.`)] })),
  ])
  const ack = part('acknowledgements', [{ kind: 'heading', id: 'ak', level: 1, content: [t('致谢')] }, para('akp', [t(`${han(60, 4)}。`)])])
  const absZh = part('abstract-zh', [
    { kind: 'heading', id: 'az', level: 1, content: [t('摘要')] },
    para('azp', [t(`${han(120, 1)}。`)]),
    { kind: 'keywords', id: 'azk', lang: 'zh', content: [t('关键词：合成；回归；排版')] },
  ])
  const absEn = part('abstract-en', [
    { kind: 'heading', id: 'ae', level: 1, content: [t('Abstract')] },
    para('aep', [t('This synthetic abstract only fills a few lines and has nothing to do with any real thesis. '.repeat(3).trim())]),
    { kind: 'keywords', id: 'aek', lang: 'en', content: [t('Keywords: synthetic; regression; layout')] },
  ])
  const toc = part('toc', [{ kind: 'heading', id: 'tc', level: 1, content: [t('目录')] }])
  return {
    version: 1,
    meta: opts.meta ?? COVER_META,
    parts: [...(opts.withCover ? [cover, decl1, decl2] : []), absZh, absEn, toc, ch1, part('chapter', ch2Blocks), refs, ack],
  }
}

/** 落在章里的原目录条目（orphan 时）。 */
export const STRAY_TOC_IDS = ['toc1', 'toc2']

/** 原稿封面、声明里的块 id。 */
export const COVER_BLOCK_IDS = ['cv1', 'cv2', 'cv3', 'cv4', 'cv5', 'cv6', 'dc1', 'dc1p', 'dc1s', 'dc1d', 'dc2', 'dc2p', 'dc2s']
