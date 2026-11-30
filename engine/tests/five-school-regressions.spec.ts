import { describe, expect, it } from 'vitest'
import { labelBlocks } from '../src/ingest/label.ts'
import { recognizeCover } from '../src/ingest/cover.ts'
import { assemble, inlineText } from '../src/model.ts'
import { genericCn } from '../src/profiles/index.ts'
import { resolveCheck } from '../src/check/defaults.ts'
import { checkPages } from '../src/check/index.ts'
import { resolveFurniture } from '../src/render/page/style.ts'
import { resolveLayout } from '../src/render/layout.ts'
import { resolveToc } from '../src/render/parts/toc.ts'
import { components } from '../src/components.ts'
import type { FormatItem, Profile } from '../src/profile.ts'
import type { PageLines } from '../src/measure/index.ts'

describe('五校实测与架构审查根因回归测试（引擎层）', () => {
  it('P0-1：连续多图带图题不发生顺延错位（[图1, 图题1, 图2, 图题2] 及 [图题1, 图1, 图题2, 图2]）', () => {
    const belowRaw = [
      { id: 'b1', content: [{ t: 'text' as const, text: '第一章 架构设计' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 16, bold: true } },
      { id: 'b2', content: [{ t: 'text' as const, text: '本节介绍固定资产审计多智能体架构中的核心协同机制与状态流转设计方案，确保每一步操作均有可审计记录。' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'img1', content: [], image: { src: 'i1.png', width: 400, height: 260 }, clues: { shape: 'image' as const } },
      { id: 'cap1', content: [{ t: 'text' as const, text: '图1 多智能体协同审计架构图' }], clues: { shape: 'paragraph' as const, size: 10.5 } },
      { id: 'img2', content: [], image: { src: 'i2.png', width: 400, height: 260 }, clues: { shape: 'image' as const } },
      { id: 'cap2', content: [{ t: 'text' as const, text: '图2 业务数据采集流程' }], clues: { shape: 'paragraph' as const, size: 10.5 } },
      { id: 'img3', content: [], image: { src: 'i3.png', width: 400, height: 260 }, clues: { shape: 'image' as const } },
      { id: 'cap3', content: [{ t: 'text' as const, text: '图3 审计结果汇总视图' }], clues: { shape: 'paragraph' as const, size: 10.5 } },
    ]
    const lr = labelBlocks(belowRaw)
    expect(lr.sure.cap1).toBe('figure-caption')
    expect(lr.sure.cap2).toBe('figure-caption')
    expect(lr.sure.cap3).toBe('figure-caption')

    const doc = assemble(belowRaw, lr.sure)
    const figs = doc.parts.flatMap((p) => p.blocks).filter((b) => b.kind === 'figure')
    expect(figs).toHaveLength(3)
    expect(figs.map((f) => f.image.src)).toEqual(['i1.png', 'i2.png', 'i3.png'])
    expect(figs.map((f) => inlineText(f.caption!.content))).toEqual([
      '图1 多智能体协同审计架构图',
      '图2 业务数据采集流程',
      '图3 审计结果汇总视图',
    ])

    // 图题在图上方：[图题1, 图1, 图题2, 图2] 也必须精确配对不顺延
    const aboveRaw = [
      { id: 'b1', content: [{ t: 'text' as const, text: '第一章 架构设计' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 16, bold: true } },
      { id: 'b2', content: [{ t: 'text' as const, text: '本节介绍固定资产审计多智能体架构中的核心协同机制与状态流转设计方案，确保每一步操作均有可审计记录。' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'cap1', content: [{ t: 'text' as const, text: '图1 上方图题一' }], clues: { shape: 'paragraph' as const, size: 10.5 } },
      { id: 'img1', content: [], image: { src: 'i1.png', width: 400, height: 260 }, clues: { shape: 'image' as const } },
      { id: 'cap2', content: [{ t: 'text' as const, text: '图2 上方图题二' }], clues: { shape: 'paragraph' as const, size: 10.5 } },
      { id: 'img2', content: [], image: { src: 'i2.png', width: 400, height: 260 }, clues: { shape: 'image' as const } },
    ]
    const lr2 = labelBlocks(aboveRaw)
    expect(lr2.sure.cap1).toBe('figure-caption')
    expect(lr2.sure.cap2).toBe('figure-caption')
    const doc2 = assemble(aboveRaw, lr2.sure)
    const figs2 = doc2.parts.flatMap((p) => p.blocks).filter((b) => b.kind === 'figure')
    expect(figs2).toHaveLength(2)
    expect(figs2.map((f) => inlineText(f.caption!.content))).toEqual(['图1 上方图题一', '图2 上方图题二'])

    // 紧邻双图共享下方同一图题：[图1, 图2, 图题1] 时两图都保留，且图2绑定图题1
    const pairRaw = [
      { id: 'b1', content: [{ t: 'text' as const, text: '第一章 测试' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 16, bold: true } },
      { id: 'b2', content: [{ t: 'text' as const, text: '正文段落内容足够长以确立正文字号并避免标题误判，确保连续图片块稳定装配。' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'img1', content: [], image: { src: 'a.png', width: 300, height: 200 }, clues: { shape: 'image' as const } },
      { id: 'img2', content: [], image: { src: 'b.png', width: 300, height: 200 }, clues: { shape: 'image' as const } },
      { id: 'cap', content: [{ t: 'text' as const, text: '图1 对比结果' }], clues: { shape: 'paragraph' as const, size: 10.5 } },
    ]
    const lr3 = labelBlocks(pairRaw)
    expect(lr3.sure.cap).toBe('figure-caption')
    const doc3 = assemble(pairRaw, lr3.sure)
    const figs3 = doc3.parts.flatMap((p) => p.blocks).filter((b) => b.kind === 'figure')
    expect(figs3).toHaveLength(2)
    expect(figs3[0]!.caption).toBeUndefined()
    expect(inlineText(figs3[1]!.caption!.content)).toBe('图1 对比结果')
  })

  it('P0-2：独立成行的「关键词 / 关 键 词 / Keywords」及其后词条归属摘要，不变成一级标题和章节', () => {
    const raw = [
      { id: 'b1', content: [{ t: 'text' as const, text: '基于多智能体系统的固定资产审计框架设计' }], clues: { shape: 'paragraph' as const, size: 18, bold: true } },
      { id: 'b2', content: [{ t: 'text' as const, text: '张三' }], clues: { shape: 'paragraph' as const, size: 14 } },
      { id: 'b3', content: [{ t: 'text' as const, text: '摘 要' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 16, bold: true } },
      { id: 'b4', content: [{ t: 'text' as const, text: '本文提出基于多智能体系统的固定资产审计框架，通过角色分工与证据交叉核验显著提升盘点覆盖率与审计可追溯性。' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'b5', content: [{ t: 'text' as const, text: '关键词' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 14, bold: true } },
      { id: 'b6', content: [{ t: 'text' as const, text: '多智能体系统；固定资产审计；大语言模型' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'b7', content: [{ t: 'text' as const, text: 'Abstract' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 16, bold: true } },
      { id: 'b8', content: [{ t: 'text' as const, text: 'This thesis proposes a multi-agent fixed asset audit framework.' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'b9', content: [{ t: 'text' as const, text: 'Keywords' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 14, bold: true } },
      { id: 'b10', content: [{ t: 'text' as const, text: 'Multi-agent System; Fixed Asset Audit' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'b11', content: [{ t: 'text' as const, text: '1 引言' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 16, bold: true } },
      { id: 'b12', content: [{ t: 'text' as const, text: '固定资产是企事业单位的重要经济资源，其审计工作长期面临资产分散、账实核对成本高和异常线索隐蔽等难题。' }], clues: { shape: 'paragraph' as const, size: 12 } },
    ]
    const lr = labelBlocks(raw)
    expect(lr.sure.b5).toBe('keywords')
    expect(lr.sure.b6).toBe('keywords')
    expect(lr.sure.b9).toBe('keywords-en')
    expect(lr.sure.b10).toBe('keywords-en')
    expect(lr.sure.b11).toBe('heading1')

    const labels = { ...lr.sure }
    for (const p of lr.pending) labels[p.id] = p.candidates[0]!
    const doc = assemble(raw, labels)
    expect(doc.parts.map((p) => p.kind)).toEqual(['cover', 'abstract-zh', 'abstract-en', 'chapter'])
    expect(doc.parts.filter((p) => p.kind === 'chapter')).toHaveLength(1)
  })

  it('P0-3：裸两行封面正确提取题目与作者，且绝不把「清华大学」「硕士学位论文」误认成题目', () => {
    const bare = recognizeCover([
      { id: 'b1', content: [{ t: 'text', text: '基于多智能体系统的固定资产审计框架设计' }], clues: { shape: 'paragraph', size: 18, bold: true } },
      { id: 'b2', content: [{ t: 'text', text: '刘一鸣、王小明' }], clues: { shape: 'paragraph', size: 14 } },
    ])
    expect(bare.find((h) => h.key === 'title')).toEqual({ key: 'title', value: '基于多智能体系统的固定资产审计框架设计', from: 'b1' })
    expect(bare.find((h) => h.key === 'author')).toEqual({ key: 'author', value: '刘一鸣、王小明', from: 'b2' })

    const orgOnly = recognizeCover([
      { id: 'b1', content: [{ t: 'text', text: '清华大学' }], clues: { shape: 'paragraph', size: 22, bold: true } },
      { id: 'b2', content: [{ t: 'text', text: '硕士学位论文' }], clues: { shape: 'paragraph', size: 20, bold: true } },
    ])
    expect(orgOnly.find((h) => h.key === 'title')).toBeUndefined()
    expect(orgOnly.find((h) => h.key === 'author')).toBeUndefined()
  })

  it('P0-4：清华大学密级/封面首行说明（header.classified）不清空正文页眉', () => {
    const items: FormatItem[] = [
      ...genericCn.items,
      {
        id: 'header.classified',
        part: '页眉',
        prop: '内容',
        slot: 'classified',
        value: '公开论文封面首行右上角不标注密级，涉密论文按规定标注',
        unit: '无',
        say: '涉密论文在封面首行右上角标注密级，公开论文不标注',
        source: { kind: 'spec', ref: { clause: '第3条', quote: '封面首行右上角不标注密级' } },
      },
    ]
    const profile: Profile = { ...genericCn, items }
    const { furniture } = resolveFurniture(profile)
    expect(furniture.header?.on.groups.includes('main')).toBe(true)
  })

  it('P0-5：目录按级行距生效、参考文献同部位行距不压扁、A3 封面用纸不误判正文 A4', () => {
    const customItems: FormatItem[] = [
      ...genericCn.items.filter((i) => !(i.part === '目录' && i.prop === '行距') && !(i.part === '参考文献' && i.prop === '行距')),
      {
        id: 'toc.l1.pitch',
        part: '目录',
        prop: '行距',
        level: 1,
        value: 20,
        unit: '磅',
        say: '一级目录行距20磅',
        source: { kind: 'spec', ref: { clause: '第8条', quote: '一级目录20磅' } },
      },
      {
        id: 'toc.l2.pitch',
        part: '目录',
        prop: '行距',
        level: 2,
        value: 18,
        unit: '磅',
        say: '二级目录行距18磅',
        source: { kind: 'spec', ref: { clause: '第8条', quote: '二级目录18磅' } },
      },
      {
        id: 'ref.pitch.spec',
        part: '参考文献',
        prop: '行距',
        value: 16,
        unit: '磅',
        say: '参考文献行距16磅',
        source: { kind: 'spec', ref: { clause: '第12条', quote: '参考文献16磅' } },
      },
      {
        id: 'paper.cover.a3',
        part: '纸张',
        prop: '纸张大小',
        slot: 'cover',
        value: 'A3',
        unit: '无',
        say: '封面采用A3纸',
        source: { kind: 'spec', ref: { clause: '第2条', quote: '封面采用A3纸' } },
      },
    ]
    const profile: Profile = { ...genericCn, items: customItems }
    const spec = resolveLayout(profile, ['正文', '一级标题', '二级标题', '三级标题', '参考文献'])
    const toc = resolveToc(profile, spec)
    expect(toc.pitch).toBe(20)
    expect(toc.levels[1]?.pitch).toBeUndefined()
    expect(toc.levels[2]?.pitch).toBe(18)

    const refSelfGap = spec.gaps.find((g) => g.from === '参考文献' && g.to === '参考文献')
    expect(refSelfGap?.value).toBe(16)

    // A3 封面纸张规格不绑定 paper 量法（避免对全部 A4 正文页报 fail）
    const a3Check = resolveCheck(customItems.find((i) => i.id === 'paper.cover.a3')!, profile)
    expect(a3Check.from).toBe('none')

    // 标题分隔符量法（metric: 'separator'）与默认绑定
    const sepItem: FormatItem = {
      id: 'h1.sep',
      part: '一级标题',
      prop: '分隔符',
      value: 1,
      unit: '字符',
      say: '空1格',
      source: { kind: 'spec', ref: { clause: '第5条', quote: '编号后空1格' } },
    }
    const sepCheck = resolveCheck(sepItem, profile)
    expect(sepCheck.check?.metric).toBe('separator')
  })

  it('checkPages 信任权威 pageTable、separator 量法通过，且 components() 默认过滤空 ids', () => {
    const sepProfile: Profile = {
      ...genericCn,
      items: [
        ...genericCn.items.filter((i) => !(i.part === '一级标题' && i.prop === '分隔符')),
        {
          id: 'h1.sep',
          part: '一级标题',
          prop: '分隔符',
          value: 1,
          unit: '字符',
          say: '空1格',
          source: { kind: 'spec', ref: { clause: '第5条', quote: '空1格' } },
        },
      ],
    }
    const h1Page: PageLines = {
      page: 1,
      width: 595.28,
      height: 841.89,
      lines: [
        {
          page: 1,
          baseline: 120,
          x0: 100,
          x1: 300,
          size: 16,
          font: 'SimHei',
          bold: true,
          text: '1 引言',
          runs: [
            { baseline: 120, x0: 100, x1: 110, size: 16, font: 'SimHei', bold: true, text: '1' },
            { baseline: 120, x0: 110, x1: 126, size: 16, font: 'SimHei', bold: true, space: true, text: ' ' },
            { baseline: 120, x0: 126, x1: 160, size: 16, font: 'SimHei', bold: true, text: '引言' },
          ],
        },
      ],
    }
    const flowMap = [
      { id: 'h1', role: 'heading1', part: '一级标题', kind: 'heading', segments: [{ page: 1, baselines: [120] }] },
    ] as const
    const pageTable = [{ page: 1, group: 'main' as const, part: 'c1', kind: 'chapter' as const, blank: false }]
    const checkRes = checkPages([h1Page], sepProfile, { map: flowMap as never, pageTable })
    expect(checkRes.items.find((x) => x.id === 'h1.sep')?.status).toBe('pass')

    // pageTable 标记声明页时，checkPages 不因正文中存在相同文字报误判，且将页 2 识别为声明页而非重复页码页
    const declPages: PageLines[] = [
      { page: 1, width: 595.28, height: 841.89, lines: [{ page: 1, baseline: 200, x0: 100, x1: 400, size: 22, font: 'SimHei', bold: true, text: '测试论文题目', runs: [] }] },
      { page: 2, width: 595.28, height: 841.89, lines: [{ page: 2, baseline: 120, x0: 100, x1: 400, size: 16, font: 'SimHei', bold: true, text: '学位论文原创性声明', runs: [] }] },
      { page: 3, width: 595.28, height: 841.89, lines: [{ page: 3, baseline: 120, x0: 100, x1: 400, size: 16, font: 'SimHei', bold: true, text: '第一章 绪论', runs: [] }] },
    ]
    const declRes = checkPages(declPages, sepProfile, {
      pageTable: [
        { page: 1, group: 'cover' as const, part: '~cover', kind: 'cover' as const, blank: false },
        { page: 2, group: 'cover' as const, part: '~decl-0', kind: 'declaration' as const, blank: false },
        { page: 3, group: 'main' as const, part: 'p1', kind: 'chapter' as const, blank: false },
      ],
    })
    expect(declRes.pageIssues?.some((pi) => pi.kind === 'duplicate-declaration')).toBeFalsy()

    // components() 默认不返回 ids 为空的无效属性条目
    const comps = components(genericCn)
    expect(comps.every((c) => c.controlledBy.every((x) => x.ids.length > 0))).toBe(true)
    const totalFiltered = comps.reduce((n, c) => n + c.controlledBy.length, 0)
    const totalAll = components(genericCn, { all: true }).reduce((n, c) => n + c.controlledBy.length, 0)
    expect(totalAll).toBeGreaterThan(totalFiltered)
  })

  it('Wave-2：期刊稿末尾「Title」+英文题目并入英文摘要并提取 meta.titleEn，绝不成假章；TOC 优先采用非默认 sample.gap.h1-toc；TOC 不分级西文字体排除显式分级覆盖', () => {
    const raw = [
      { id: 'b1', content: [{ t: 'text' as const, text: '第一章 绪论' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 16, bold: true } },
      { id: 'b2', content: [{ t: 'text' as const, text: '正文段落内容用于建立基准正文字号并模拟真实论文内容流。' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'b3', content: [{ t: 'text' as const, text: '参考文献' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 16, bold: true } },
      { id: 'b4', content: [{ t: 'text' as const, text: '[1] Smith J. Audit Framework. 2024.' }], clues: { shape: 'paragraph' as const, size: 10.5 } },
      { id: 'b5', content: [{ t: 'text' as const, text: 'Title' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 10.5, bold: true, pageBreak: true } },
      { id: 'b6', content: [{ t: 'text' as const, text: 'Design of Fixed Asset Audit Framework Based on Multi-Agent System' }], clues: { shape: 'paragraph' as const, size: 10.5 } },
      { id: 'b7', content: [{ t: 'text' as const, text: 'Abstract' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 10.5, bold: true } },
      { id: 'b8', content: [{ t: 'text' as const, text: 'This paper presents an audit framework.' }], clues: { shape: 'paragraph' as const, size: 10.5 } },
    ]
    const lr = labelBlocks(raw)
    expect(lr.sure.b5).toBe('body')
    expect(lr.sure.b6).toBe('body')
    expect(lr.sure.b7).toBe('abstract-en-title')
    const labels = { ...lr.sure }
    for (const p of lr.pending) labels[p.id] = p.candidates[0]!
    const doc = assemble(raw, labels)
    expect(doc.parts.map((p) => p.kind)).toEqual(['chapter', 'references', 'abstract-en'])
    expect(doc.meta.titleEn).toBe('Design of Fixed Asset Audit Framework Based on Multi-Agent System')

    // TOC firstGap：当 目录/位置 只是 default 而 sample.gap.h1-toc 存在非默认实测时，采用 38.6pt
    const tocItems: FormatItem[] = [
      ...genericCn.items,
      {
        id: 'sample.gap.h1-toc',
        part: '目录',
        prop: '段前',
        pair: { from: '一级标题', to: '目录' },
        say: '一级标题和目录的距离同范文',
        value: 38.6,
        unit: '磅',
        source: { kind: 'sample', measured: '范文实测' },
      },
    ]
    const tocProfile: Profile = { ...genericCn, items: tocItems }
    const spec = resolveLayout(tocProfile, ['正文', '一级标题', '二级标题', '三级标题'])
    expect(resolveToc(tocProfile, spec).firstGap).toBe(38.6)

    // TOC 分级西文字体覆盖：L1=Arial，通则=Times New Roman，checkPages 不拿通则去否决 L1
    const tocWesternProfile: Profile = {
      ...genericCn,
      items: [
        ...genericCn.items.filter((i) => !(i.part === '目录' && i.prop === '西文字体')),
        { id: 'toc.l1.western', part: '目录', prop: '西文字体', level: 1, say: 'L1西文Arial', value: 'Arial', unit: '无', source: { kind: 'spec', ref: { clause: '[1]', quote: 'Arial' } } },
        { id: 'toc.western', part: '目录', prop: '西文字体', say: '目录西文TNR', value: 'Times New Roman', unit: '无', source: { kind: 'spec', ref: { clause: '[1]', quote: 'Times New Roman' } } },
      ],
    }
    const tocPage: PageLines = {
      page: 1,
      width: 595.28,
      height: 841.89,
      lines: [
        {
          page: 1, baseline: 140, x0: 85, x1: 500, size: 12, font: 'SimHei', bold: true, text: '第1章 引言 …… 1',
          runs: [
            { baseline: 140, x0: 85, x1: 120, size: 12, font: 'Arial-BoldMT', bold: true, text: '1' },
            { baseline: 140, x0: 120, x1: 200, size: 12, font: 'SimHei', bold: true, text: '引言' },
          ],
        },
        {
          page: 1, baseline: 160, x0: 97, x1: 500, size: 12, font: 'SimSun', bold: false, text: '1.1 背景 …… 1',
          runs: [
            { baseline: 160, x0: 97, x1: 120, size: 12, font: 'TimesNewRomanPSMT', bold: false, text: '1.1' },
            { baseline: 160, x0: 120, x1: 200, size: 12, font: 'SimSun', bold: false, text: '背景' },
          ],
        },
      ],
    }
    const tocMap = [
      { id: 'toc:h1', part: '目录', level: 1, segments: [{ page: 1, baselines: [140] }] },
      { id: 'toc:h2', part: '目录', level: 2, segments: [{ page: 1, baselines: [160] }] },
    ]
    const tocCheck = checkPages([tocPage], tocWesternProfile, { map: tocMap as never })
    expect(tocCheck.items.find((x) => x.id === 'toc.l1.western')?.status).toBe('pass')
    expect(tocCheck.items.find((x) => x.id === 'toc.western')?.status).toBe('pass')
  })

  it('Wave-2.5：SJTU「声明页无页脚」正确排除声明页并保留前置/正文页码；多页目录 sample toc.position 不压扁 sample.gap.h1-toc', () => {
    const sjtuProfile: Profile = {
      ...genericCn,
      items: [
        ...genericCn.items.filter((i) => !(i.part === '页码' && i.prop === '起始规则')),
        {
          id: 'footer.suppress-titlepage',
          part: '页码',
          prop: '起始规则',
          say: '中文标题页，无页眉页脚',
          value: '中文标题页、英文标题页、声明页无页脚',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '[1]', quote: '声明页无页脚' } },
        },
      ],
    }
    const { furniture } = resolveFurniture(sjtuProfile)
    expect(furniture.pagenum?.on.except).toContain('declaration')
    expect(furniture.pagenum?.on.groups).toContain('front')
    expect(furniture.pagenum?.on.groups).toContain('main')

    // sample 来源的 toc.position（可能由多页目录第2页或 repairGeometry 生成）不覆盖 sample.gap.h1-toc
    const tocItems: FormatItem[] = [
      ...genericCn.items.filter((i) => !(i.part === '目录' && i.prop === '位置')),
      {
        id: 'toc.position',
        part: '目录',
        prop: '位置',
        say: '目录位置同范文',
        value: 111.7,
        unit: '磅',
        source: { kind: 'sample', measured: '范文中目录页首基线' },
      },
      {
        id: 'sample.gap.h1-toc',
        part: '目录',
        prop: '段前',
        pair: { from: '一级标题', to: '目录' },
        say: '一级标题和目录的距离同范文',
        value: 46.7,
        unit: '磅',
        source: { kind: 'sample', measured: '范文一级标题到目录的基线距离' },
      },
    ]
    const fudanTocProfile: Profile = { ...genericCn, items: tocItems }
    const spec = resolveLayout(fudanTocProfile, ['正文', '一级标题', '二级标题', '三级标题'])
    expect(resolveToc(fudanTocProfile, spec).firstGap).toBe(46.7)
  })

  it('Opus Council P1/P2：起始规则不虚报 pass、关键词分隔严检混用与单行折行、不盲信 pageTable.blank、年份标题不误报分隔符、整段错加粗不被单处细体豁免', () => {
    // P1-1：未自动解析的起始规则条款必须保持 unmeasured，绝不因为页码存在就虚报 pass
    const customStartProfile: Profile = {
      ...genericCn,
      items: [
        ...genericCn.items.filter((i) => !(i.part === '页码' && i.prop === '起始规则')),
        {
          id: 'pn.start.custom',
          part: '页码',
          prop: '起始规则',
          say: '前置与正文统一连续编号',
          value: '前置与正文统一连续编号',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '[1]', quote: '统一连续编号' } },
        },
      ],
    }
    const twoPages: PageLines[] = [
      {
        page: 1, width: 595.28, height: 841.89,
        lines: [
          { page: 1, baseline: 220, x0: 150, x1: 440, size: 22, font: 'SimHei', bold: true, text: '测试论文封面标题', runs: [{ baseline: 220, x0: 150, x1: 440, size: 22, font: 'SimHei', bold: true, text: '测试论文封面标题' }] },
        ],
      },
      {
        page: 2, width: 595.28, height: 841.89,
        lines: [
          { page: 2, baseline: 120, x0: 100, x1: 300, size: 16, font: 'SimHei', bold: true, text: '第一章 绪论', runs: [{ baseline: 120, x0: 100, x1: 300, size: 16, font: 'SimHei', bold: true, text: '第一章 绪论' }] },
          { page: 2, baseline: 800, x0: 290, x1: 305, size: 10.5, font: 'TimesNewRomanPSMT', bold: false, text: '1', runs: [{ baseline: 800, x0: 290, x1: 305, size: 10.5, font: 'TimesNewRomanPSMT', bold: false, text: '1' }] },
        ],
      },
      {
        page: 3, width: 595.28, height: 841.89,
        lines: [
          { page: 3, baseline: 120, x0: 100, x1: 450, size: 12, font: 'SimSun', bold: false, text: '正文第二页内容。', runs: [{ baseline: 120, x0: 100, x1: 450, size: 12, font: 'SimSun', bold: false, text: '正文第二页内容。' }] },
          { page: 3, baseline: 800, x0: 290, x1: 305, size: 10.5, font: 'TimesNewRomanPSMT', bold: false, text: '2', runs: [{ baseline: 800, x0: 290, x1: 305, size: 10.5, font: 'TimesNewRomanPSMT', bold: false, text: '2' }] },
        ],
      },
    ]
    const p11 = checkPages(twoPages, customStartProfile, {
      pageTable: [
        { page: 1, group: 'cover', part: '~cover', kind: 'cover', blank: false },
        { page: 2, group: 'main', part: 'c1', kind: 'chapter', blank: false },
        { page: 3, group: 'main', part: 'c1', kind: 'chapter', blank: false },
      ],
    })
    expect(p11.items.find((x) => x.id === 'pn.start.custom')?.status).toBe('unmeasured')
    expect(p11.items.find((x) => x.id === 'pn.start.custom')?.why).toContain('未自动解析')

    // P1-2：关键词分隔符（多行折行不伪造空格、混用分号逗号判 fail、单关键词不误判 fail）
    const kwSepProfile = (sep: string): Profile => ({
      ...genericCn,
      items: [
        ...genericCn.items.filter((i) => !(i.part === '关键词' && i.prop === '分隔符')),
        { id: 'kw.sep', part: '关键词', prop: '分隔符', say: `用${sep}分隔`, value: sep, unit: '无', source: { kind: 'spec', ref: { clause: '[1]', quote: sep } } },
      ],
    })
    const makeKwPage = (lines: string[]): PageLines => ({
      page: 1, width: 595.28, height: 841.89,
      lines: lines.map((text, idx) => ({
        page: 1, baseline: 200 + idx * 20, x0: 85, x1: 400, size: 12, font: 'SimSun', bold: false, text,
        runs: [{ baseline: 200 + idx * 20, x0: 85, x1: 400, size: 12, font: 'SimSun', bold: false, text }],
      })),
    })
    const kwMap = (n: number) => [{ id: 'kw1', part: '关键词', segments: [{ page: 1, baselines: Array.from({ length: n }, (_, i) => 200 + i * 20) }] }]
    // 混用“；”和“，”要求分号时必须判 fail
    const mixedRes = checkPages([makeKwPage(['关键词：审计；框架，设计'])], kwSepProfile('分号'), { map: kwMap(1) as never })
    expect(mixedRes.items.find((x) => x.id === 'kw.sep')?.status).toBe('fail')
    // 多行折行无空格，要求空格时不得因 join(' ') 伪造空格而判 pass
    const wrapRes = checkPages([makeKwPage(['关键词：审计', '框架'])], kwSepProfile('空格'), { map: kwMap(2) as never })
    expect(wrapRes.items.find((x) => x.id === 'kw.sep')?.status).not.toBe('pass')
    // 单个关键词不误报 fail，应为 unmeasured
    const singleRes = checkPages([makeKwPage(['关键词：固定资产审计'])], kwSepProfile('分号'), { map: kwMap(1) as never })
    expect(singleRes.items.find((x) => x.id === 'kw.sep')?.status).toBe('unmeasured')

    // P1-3：pageTable 声称 blank:true 但页面实际有内容时，检查器仍实测并检出缺页码
    const overflowBlankPages: PageLines[] = [
      twoPages[0]!,
      twoPages[1]!,
      { page: 3, width: 595.28, height: 841.89, lines: [{ page: 3, baseline: 120, x0: 100, x1: 450, size: 12, font: 'SimSun', bold: false, text: '溢出到空白页的正文内容。', runs: [{ baseline: 120, x0: 100, x1: 450, size: 12, font: 'SimSun', bold: false, text: '溢出到空白页的正文内容。' }] }] },
    ]
    const p13 = checkPages(overflowBlankPages, genericCn, {
      pageTable: [
        { page: 1, group: 'cover', part: '~cover', kind: 'cover', blank: false },
        { page: 2, group: 'main', part: 'c1', kind: 'chapter', blank: false },
        { page: 3, group: 'main', part: 'c1', kind: 'chapter', blank: true },
      ],
    })
    expect(p13.pageIssues?.some((pi) => pi.kind === 'missing-pagenum' && pi.pages.includes(3))).toBe(true)

    // P2-6：年份开头的无编号标题“2020年研究进展”不按“编号 2020 粘连”误判分隔符 fail
    const yearProfile: Profile = {
      ...genericCn,
      items: [
        ...genericCn.items,
        { id: 'h2.sep', part: '二级标题', prop: '分隔符', say: '空1格', value: 1, unit: '字符', source: { kind: 'spec', ref: { clause: '[1]', quote: '空1格' } } },
      ],
    }
    const yearPage: PageLines = {
      page: 1, width: 595.28, height: 841.89,
      lines: [{ page: 1, baseline: 140, x0: 85, x1: 300, size: 14, font: 'SimHei', bold: true, text: '2020年研究进展', runs: [{ baseline: 140, x0: 85, x1: 300, size: 14, font: 'SimHei', bold: true, text: '2020年研究进展' }] }],
    }
    const yearRes = checkPages([yearPage], yearProfile, { map: [{ id: 'h2y', part: '二级标题', segments: [{ page: 1, baselines: [140] }] }] as never })
    expect(yearRes.items.find((x) => x.id === 'h2.sep')?.status).toBe('unmeasured')

    // P2-7：正文整段错加粗只剩末尾 1 个细体句号时，非加粗字数不足 50%，不得豁免，必须判 fail
    const bodyBoldProfile: Profile = {
      ...genericCn,
      items: [
        ...genericCn.items.filter((i) => !(i.part === '正文' && i.prop === '加粗')),
        { id: 'body.bold', part: '正文', prop: '加粗', say: '正文不加粗', value: false, unit: '无', source: { kind: 'spec', ref: { clause: '[1]', quote: '正文不加粗' } } },
      ],
    }
    const boldBodyPage: PageLines = {
      page: 1, width: 595.28, height: 841.89,
      lines: [
        {
          page: 1, baseline: 140, x0: 85, x1: 450, size: 12, font: 'SimSun', bold: true, text: '整段错误加粗的正文文字第一行内容很长很长。',
          runs: [
            { baseline: 140, x0: 85, x1: 440, size: 12, font: 'SimSun', bold: true, text: '整段错误加粗的正文文字第一行内容很长很长' },
            { baseline: 140, x0: 440, x1: 450, size: 12, font: 'SimSun', bold: false, text: '。' },
          ],
        },
      ],
    }
    const boldRes = checkPages([boldBodyPage], bodyBoldProfile, { map: [{ id: 'p1', part: '正文', segments: [{ page: 1, baselines: [140] }] }] as never })
    expect(boldRes.items.find((x) => x.id === 'body.bold')?.status).toBe('fail')
  })
})
