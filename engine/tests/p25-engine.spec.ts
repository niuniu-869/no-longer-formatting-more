/**
 * P25 引擎专项回归测试：
 * 1. Markdown/原稿封面边界：H1 标题紧跟 blockquote 摘要/导语或长 prose 时，自动闭合 cover 并转入 front，不把导语吞进封面巨字；传统论文多行封面仍保持完整。
 * 2. 只有标题、没有正文的声明页空壳模板（T|...）：hasDeclarationBody 返回 false，PDF (planCover) 与 Word (exportDocx) 均跳过空声明页并给出诚实提醒。
 * 3. 段首加粗短词接排防误报：过滤转折/因果/子句连接语（如“但只看相似度会被骗，因为…”、“但要谨慎…”），禁止无分隔符候选项搭便车混入冒号簇，同时保留合法纯无分隔符并列簇。
 * 4. 不可见变体选择符（U+FE0F / U+200D）与复合 Emoji（⚠️）：不把 U+FE0F 单独计为缺字空洞，复合 Emoji 最多占 1 处占位（绝不产生 〓〓 双孔）。
 */
import { describe, expect, it } from 'vitest'
import {
  assemble,
  BUILTIN_PROFILES,
  detectRunInHeadings,
  exportDocx,
  fontTableFromDir,
  normText,
  type Doc,
  type Profile,
  type RawBlock,
} from '../src/index.ts'
import { readZip } from '../src/ingest/zip.ts'
import { prepareGlyphs } from '../src/render/glyphs.ts'
import { planCover } from '../src/render/parts/cover-group.ts'
import { hasDeclarationBody, parseDeclTemplate } from '../src/render/parts/declaration.ts'

const genericProfile: Profile = BUILTIN_PROFILES['generic-cn']!

describe('P25-1: assemble() 封面与正文/导语边界识别', () => {
  it('H1 标题紧跟 blockquote 导语时，b1 留作 cover、b2 切入 front，不吞进封面', () => {
    const blocks: RawBlock[] = [
      { id: 'b1', content: [{ t: 'text', text: '2000–2026年政府工作报告文本分析汇报' }], clues: { shape: 'paragraph', style: 'h1', outline: 1 } },
      {
        id: 'b2',
        content: [{ t: 'text', text: '本报告基于2000年至2026年共27份国务院政府工作报告全文，结合自然语言处理与文本挖掘方法梳理年度政策焦点。' }],
        clues: { shape: 'paragraph', style: 'blockquote' },
      },
      { id: 'b3', content: [{ t: 'text', text: '第一章 引言' }], clues: { shape: 'paragraph', style: 'h2', outline: 2 } },
      { id: 'b4', content: [{ t: 'text', text: '近年来政策文本量化研究迅速发展。' }], clues: { shape: 'paragraph', style: 'p' } },
    ]
    const doc = assemble(blocks, { b1: 'cover', b2: 'body', b3: 'heading1', b4: 'body' })
    const cover = doc.parts.find((p) => p.kind === 'cover')
    const front = doc.parts.find((p) => p.kind === 'front')
    expect(cover?.blocks.map((b) => b.id)).toEqual(['b1'])
    expect(front?.blocks.map((b) => b.id)).toEqual(['b2'])
  })

  it('H1 标题紧跟两句以上长散文导语时自动切入 front；传统封面元信息行（作者/学院/导师）仍留在 cover', () => {
    const reportBlocks: RawBlock[] = [
      { id: 'r1', content: [{ t: 'text', text: '年度政策文本分析' }], clues: { shape: 'paragraph', style: 'h1', outline: 1 } },
      {
        id: 'r2',
        content: [{ t: 'text', text: '本文系统收集了二十余年的政策语料，并完成了结构化预处理。后续章节依次展开词频演进、主题建模与稳健性讨论。' }],
        clues: { shape: 'paragraph', style: 'p' },
      },
    ]
    const reportDoc = assemble(reportBlocks, { r1: 'cover', r2: 'body' })
    expect(reportDoc.parts.find((p) => p.kind === 'cover')?.blocks.map((b) => b.id)).toEqual(['r1'])
    expect(reportDoc.parts.find((p) => p.kind === 'front')?.blocks.map((b) => b.id)).toEqual(['r2'])

    const thesisBlocks: RawBlock[] = [
      { id: 't1', content: [{ t: 'text', text: '基于大模型的政策文本计量研究' }], clues: { shape: 'paragraph', style: 'h1' } },
      { id: 't2', content: [{ t: 'text', text: '作者：张三' }], clues: { shape: 'paragraph', style: 'p' } },
      { id: 't3', content: [{ t: 'text', text: '指导教师：李四 教授' }], clues: { shape: 'paragraph', style: 'p' } },
    ]
    const thesisDoc = assemble(thesisBlocks, { t1: 'cover', t2: 'body', t3: 'body' })
    expect(thesisDoc.parts.find((p) => p.kind === 'cover')?.blocks.map((b) => b.id)).toEqual(['t1', 't2', 't3'])
    expect(thesisDoc.parts.find((p) => p.kind === 'front')).toBeUndefined()
  })
})

describe('P25-2: 只有标题的声明页空壳模板在 PDF 与 Word 导出中均跳过', () => {
  const stubDeclProfile: Profile = {
    ...genericProfile,
    id: 'xmu-stub-decl',
    name: '含空壳声明模板测试档案',
    items: [
      ...genericProfile.items.filter((it) => !(it.part === '声明页' && it.prop === '内容')),
      {
        id: 'decl-stub-orig',
        part: '声明页',
        slot: 'original',
        prop: '内容',
        say: '厦门大学学位论文原创性声明（仅标题无正文）',
        value: 'T|厦门大学学位论文原创性声明',
        unit: '无',
        source: { kind: 'spec', ref: { clause: '第3条', quote: '原创性声明' } },
      },
      {
        id: 'decl-stub-title-size',
        part: '声明页',
        slot: 'title',
        prop: '字号',
        say: '三号',
        value: 16,
        unit: '磅',
        source: { kind: 'spec', ref: { clause: '第3条', quote: '三号' } },
      },
    ],
  }

  const minimalDoc: Doc = {
    version: 1,
    meta: { title: '空壳声明页跳过测试' },
    parts: [
      {
        kind: 'cover',
        id: 'cov',
        blocks: [{ id: 'c1', kind: 'paragraph', role: 'cover', content: [{ t: 'text', text: '空壳声明页跳过测试' }] }],
        footnotes: [],
      },
      {
        kind: 'chapter',
        id: 'ch1',
        blocks: [
          { id: 'h1', kind: 'heading', level: 1, label: '1', content: [{ t: 'text', text: '引言' }] },
          { id: 'p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '正文内容。' }] },
        ],
        footnotes: [],
      },
    ],
  }

  it('hasDeclarationBody 对仅 T| 标题返回 false，对含正文段落返回 true', () => {
    expect(hasDeclarationBody(parseDeclTemplate('T|厦门大学学位论文原创性声明'))).toBe(false)
    expect(
      hasDeclarationBody(parseDeclTemplate('T|学位论文原创性声明\nP|本人郑重声明：所呈交的学位论文，是本人在导师的指导下独立完成的研究成果。')),
    ).toBe(true)
  })

  it('planCover 与 exportDocx 均跳过空壳声明页，且 planCover 给出诚实警告', async () => {
    const plan = planCover(minimalDoc, stubDeclProfile, { width: 595.276, height: 841.89 })
    expect(plan).toBeDefined()
    expect(plan!.pageNames.some((n) => n.includes('声明'))).toBe(false)
    expect(plan!.warnings.some((w) => w.includes('未随附声明正文模板'))).toBe(true)

    const out = exportDocx(minimalDoc, stubDeclProfile)
    const files = readZip(out.docx)
    const docXml = files.get('word/document.xml')?.read().toString('utf8') ?? ''
    expect(docXml).not.toContain('厦门大学学位论文原创性声明')
  })
})

describe('P25-3: runhead.ts 句中加粗反驳句与混簇搭便车防误报', () => {
  it('过滤转折/因果反驳句，禁止无分隔符候选项混入冒号簇，同时保留合法纯无分隔符并列簇', () => {
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [
        {
          kind: 'chapter',
          id: 'ch5',
          blocks: [
            { id: 'h5', kind: 'heading', level: 1, label: '5', content: [{ t: 'text', text: '相似度分析' }] },
            { id: 'h57', kind: 'heading', level: 2, label: '5.7', content: [{ t: 'text', text: '稳健性讨论' }] },
            // 合法冒号簇（2 条）
            { id: 'p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '文本切分：', b: true }, { t: 'text', text: '按自然段切分并过滤目录与页眉噪声。' }] },
            { id: 'p2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '向量表示：', b: true }, { t: 'text', text: '使用预训练双语编码模型计算语义向量。' }] },
            // 句中加粗转折句 + 逗号接续：绝不能被误升为标题
            { id: 'p3', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '但只看相似度会被骗', b: true }, { t: 'text', text: '，因为高频套话也会抬高余弦分数。' }] },
            { id: 'p4', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '但要谨慎', b: true }, { t: 'text', text: '解读单一年份的局部波动。' }] },
            // 普通无分隔符加粗短语：不能搭冒号簇便车
            { id: 'p5', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '补充说明', b: true }, { t: 'text', text: '此处结果在删去停用词后仍然成立。' }] },
          ],
          footnotes: [],
        },
        {
          kind: 'chapter',
          id: 'ch6',
          blocks: [
            { id: 'h6', kind: 'heading', level: 1, label: '6', content: [{ t: 'text', text: '系统组件' }] },
            // 合法纯无分隔符 3 连并列簇：应继续识别
            { id: 'q1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '角色设定', b: true }, { t: 'text', text: '用于定义每个执行单元的目标与边界约束。' }] },
            { id: 'q2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '环境与感知', b: true }, { t: 'text', text: '负责将外部文件状态转换为结构化观测输入。' }] },
            { id: 'q3', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '调度与恢复', b: true }, { t: 'text', text: '承担并发名额受限时的队列排队与断点续跑。' }] },
          ],
          footnotes: [],
        },
      ],
    }

    const found = detectRunInHeadings(doc)
    const ids = found.hits.map((c) => c.blockId)
    expect(ids).toContain('p1')
    expect(ids).toContain('p2')
    expect(ids).not.toContain('p3')
    expect(ids).not.toContain('p4')
    expect(ids).not.toContain('p5')
    expect(ids).toEqual(expect.arrayContaining(['q1', 'q2', 'q3']))
  })
})

describe('P25-4: glyphs.ts 不可见变体选择符 U+FE0F 与复合 Emoji 占位合并', () => {
  it('normText() 忽略 Unicode 变体选择符 U+FE0F，使 ⚠️ 与 Chromium PDF 提取出的 ⚠ 精确一致，不引发后续全文错位', () => {
    expect(normText('⚠️ 这是最容易被误读的指标')).toBe(normText('⚠ 这是最容易被误读的指标'))
    expect(normText('A\uFE0FB\u200DC')).toBe('ABC')
  })

  const fontsDir = process.env.NLFM_FONTS
  it.skipIf(!fontsDir)('⚠️（U+26A0 + U+FE0F）在禁系统字体兜底时仅占 1 处占位，绝不把 U+FE0F 单独报成第二个 〓', () => {
    const fonts = fontTableFromDir(fontsDir!)
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [
        {
          kind: 'chapter',
          id: 'c1',
          footnotes: [],
          blocks: [
            { id: 'h1', kind: 'heading', level: 1, label: '1', content: [{ t: 'text', text: '提示测试' }] },
            { id: 'p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '注意⚠️不要重复计数，且零宽连接符\u200D与变体选择符\uFE0F不计缺字。' }] },
          ],
        },
      ],
    }
    const g = prepareGlyphs(doc, genericProfile, fonts, { systemFonts: false })
    expect(g.holes.some((h) => h.code === 'U+FE0F' || h.code === 'U+200D')).toBe(false)
    const p1 = g.doc.parts[0]!.blocks[1]!
    const outText = p1.kind === 'paragraph' ? p1.content.map((x) => (x.t === 'text' ? x.text : '')).join('') : ''
    expect(outText).not.toContain('〓〓')
  })
})
