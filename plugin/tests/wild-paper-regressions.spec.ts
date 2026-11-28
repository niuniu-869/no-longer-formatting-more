import { describe, expect, it } from 'vitest'
import { coverGuard } from '../src/coverguard.ts'
import { sanitizeCustomHtmlUnits } from '../src/cssfonts.ts'
import { engine, type Doc, type FormatItem, type PageLines } from '../src/engine.ts'
import { normalizeWording } from '../src/normalize.ts'
import { headingNumber } from '../src/preflight.ts'
import { ensureAutoToc } from '../src/stages.ts'

describe('真实论文初稿插件侧回归测试（纯合成数据）', () => {
  it('preflight headingNumber 支持 5.A / 5.B.1 字母小节路径，不误判成重复章号 5', () => {
    expect(headingNumber('5.A政策结构')).toEqual({ path: [5, 1], own: 1, text: '5.A' })
    expect(headingNumber('5.B提示语义')).toEqual({ path: [5, 2], own: 2, text: '5.B' })
    expect(headingNumber('5.B.1语气切换')).toEqual({ path: [5, 2, 1], own: 1, text: '5.B.1' })
  })

  it('ensureAutoToc 在具备摘要或两章以上且档案规定了目录时自动注入 ~toc，单章小片段不注入', async () => {
    const e = await engine()
    const profile = structuredClone(e.BUILTIN_PROFILES['generic-cn']!)
    const snippet: Doc = {
      version: 1,
      meta: {},
      parts: [
        { id: 'c1', kind: 'chapter', footnotes: [], blocks: [{ id: 'h1', kind: 'heading', level: 1, label: '1', content: [{ t: 'text', text: '引言' }] }] },
      ],
    }
    expect(ensureAutoToc(snippet, profile).parts.some((p) => p.kind === 'toc')).toBe(false)

    const thesis: Doc = {
      version: 1,
      meta: {},
      parts: [
        { id: 'a1', kind: 'abstract-zh', footnotes: [], blocks: [{ id: 'ah', kind: 'heading', level: 1, content: [{ t: 'text', text: '摘要' }] }] },
        { id: 'c1', kind: 'chapter', footnotes: [], blocks: [{ id: 'h1', kind: 'heading', level: 1, label: '1', content: [{ t: 'text', text: '引言' }] }] },
      ],
    }
    const withToc = ensureAutoToc(thesis, profile)
    expect(withToc.parts.some((p) => p.kind === 'toc' && p.id === '~toc')).toBe(true)
    // 已有 toc 时不重复添加
    expect(ensureAutoToc(withToc, profile).parts.filter((p) => p.kind === 'toc')).toHaveLength(1)

    // 全文/顺序只写了封面与声明顺序、而档案已有 spec 来源的目录条款时，仍自动注入 ~toc
    const partialOrderProfile = structuredClone(profile)
    partialOrderProfile.items.push(
      { id: 'all.order.decl', part: '全文', prop: '顺序', value: '封面、原创性声明、著作权使用声明', unit: '无', say: '封面后加声明', source: { kind: 'spec', ref: { clause: '4', quote: '封面后依序加声明' } } },
      { id: 'toc.spec.font', part: '目录', prop: '字体', value: '黑体', unit: '无', say: '黑体', source: { kind: 'spec', ref: { clause: '5', quote: '章的标题黑体' } } },
    )
    expect(ensureAutoToc(thesis, partialOrderProfile).parts.some((p) => p.kind === 'toc')).toBe(true)
  })

  it('coverGuard 识别分散对齐与带全角空格的标准封面栏目名（密　　级：、专 业 名 称、提 交 日 期），且认 extraPool 副标题', async () => {
    const e = await engine()
    const fakeExtractLines = async (): Promise<PageLines[]> => [
      {
        page: 1,
        width: 595.28,
        height: 841.89,
        lines: [
          {
            page: 1,
            baseline: 90,
            x0: 70,
            x1: 520,
            size: 10.5,
            font: 'SimSun',
            text: '分类号： 密　　级：',
            runs: [
              { text: '分类号：', x0: 70, x1: 112, baseline: 90, size: 10.5, font: 'SimSun' },
              { text: '密', x0: 360, x1: 370.5, baseline: 90, size: 10.5, font: 'SimSun' },
              { text: '级：', x0: 391.5, x1: 412.5, baseline: 90, size: 10.5, font: 'SimSun' },
            ],
          },
          {
            page: 1,
            baseline: 260,
            x0: 120,
            x1: 475,
            size: 22,
            font: 'SimHei',
            text: '合成智能体宏观政策研究',
            runs: [{ text: '合成智能体宏观政策研究', x0: 120, x1: 475, baseline: 260, size: 22, font: 'SimHei', bold: true }],
          },
          {
            page: 1,
            baseline: 292,
            x0: 150,
            x1: 445,
            size: 16,
            font: 'KaiTi',
            text: '基于可审计复式账本的合成实验',
            runs: [{ text: '基于可审计复式账本的合成实验', x0: 150, x1: 445, baseline: 292, size: 16, font: 'KaiTi' }],
          },
          {
            page: 1,
            baseline: 420,
            x0: 180,
            x1: 272,
            size: 14,
            font: 'SimSun',
            text: '专 业 名 称',
            runs: [
              { text: '专', x0: 180, x1: 194, baseline: 420, size: 14, font: 'SimSun' },
              { text: '业', x0: 206, x1: 220, baseline: 420, size: 14, font: 'SimSun' },
              { text: '名', x0: 232, x1: 246, baseline: 420, size: 14, font: 'SimSun' },
              { text: '称', x0: 258, x1: 272, baseline: 420, size: 14, font: 'SimSun' },
            ],
          },
          {
            page: 1,
            baseline: 450,
            x0: 180,
            x1: 272,
            size: 14,
            font: 'SimSun',
            text: '完 成 日 期',
            runs: [{ text: '完 成 日 期', x0: 180, x1: 272, baseline: 450, size: 14, font: 'SimSun' }],
          },
        ],
      },
    ]
    const mockEngine = { ...e, extractLines: fakeExtractLines } as typeof e
    const doc: Doc = { version: 1, meta: { title: '合成智能体宏观政策研究' }, parts: [] }
    const g = await coverGuard(mockEngine, {
      pdf: new Uint8Array(),
      pageTable: [],
      doc,
      allowedText: '示例大学学位论文格式规范',
      extraPool: ['基于可审计复式账本的合成实验'],
    })
    // 验证假单页上的 invented = []（借非空 pageTable 跑完整段检查，但跳过真实 PDF 字体工具调用只需替换 pageTable 之前测行切分；这里直接用真实空白 PDF 跑）
    expect(g.invented).toEqual([])
    const minimalPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF')
    const g2 = await coverGuard(mockEngine, {
      pdf: new Uint8Array(minimalPdf),
      pageTable: [{ page: 1, group: 'cover', kind: 'cover', part: '~cover' }],
      doc,
      allowedText: '示例大学学位论文格式规范',
      extraPool: ['基于可审计复式账本的合成实验'],
    })
    expect(g2.invented).toEqual([])
    expect(g2.missing).toEqual([])
  })

  it('normalizeWording 将“各置一页内”及关键词上的起始规则转为“其他”，避免误拆出单独一页关键词', async () => {
    const e = await engine()
    const kwStart: FormatItem = {
      id: 'keywords.start',
      part: '关键词',
      prop: '起始规则',
      value: 'page',
      unit: '无',
      say: '各置一页内',
      source: { kind: 'spec', ref: { clause: '四', quote: '中、英文摘要及其关键词分别各置一页内' } },
    }
    normalizeWording(e, kwStart)
    expect(kwStart.prop).toBe('其他')

    const absStart: FormatItem = {
      id: 'abstract.cn.start',
      part: '中文摘要',
      prop: '起始规则',
      value: 'page',
      unit: '无',
      say: '各置一页内',
      source: { kind: 'spec', ref: { clause: '四', quote: '中、英文摘要及其关键词分别各置一页内' } },
    }
    normalizeWording(e, absStart)
    expect(absStart.prop).toBe('其他')

    // 固定页 HTML 中的 pt/mm/cm 与微缩字号同步按 10 倍画布换算为 px
    const htmlScaled = sanitizeCustomHtmlUnits('<style>.t{font-size:36pt;margin-top:20mm}</style><div class="t" style="border-bottom:0.75pt solid #000;font-size:14px">标题</div>')
    expect(htmlScaled.text).toContain('font-size:360px')
    expect(htmlScaled.text).toContain('border-bottom:7.5px solid #000')
    expect(htmlScaled.text).toContain('font-size:140px')
  })
})
