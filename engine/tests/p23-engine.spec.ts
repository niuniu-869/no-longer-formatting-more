import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyManuscriptQuickFixes,
  BUILTIN_PROFILES,
  convertAuthorYearCitations,
  detectCitationStyleConflict,
  detectManuscriptQuickFixes,
  detectNumberingMix,
  fontTableFromDir,
  inlineText,
  typeset,
  unifyDocumentNumbering,
  type Doc,
  type Profile,
} from '../src/index.ts'

const FONTS_DIR = process.env.NLFM_FONTS
const genericProfile: Profile = BUILTIN_PROFILES['generic-cn']!

function sampleAuthorYearDoc(): Doc {
  return {
    version: 1,
    meta: { title: '大语言模型提示结构实证研究' },
    parts: [
      {
        kind: 'abstract-zh',
        id: 'abs1',
        blocks: [
          { id: 'abs1-h', kind: 'heading', level: 1, content: [{ t: 'text', text: '摘要' }] },
          { id: 'abs1-p', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '本文检验提示结构对输出质量的影响🎯。' }] },
          {
            id: 'abs1-kw',
            kind: 'keywords',
            lang: 'zh',
            content: [{ t: 'text', text: '关键词：', b: true }, { t: 'text', text: '大语言模型；提示工程；结构化；会计信息；稳健性；有效域；实证研究' }],
          },
        ],
        footnotes: [],
      },
      {
        kind: 'chapter',
        id: 'ch1',
        blocks: [
          { id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '引言' }] },
          {
            id: 'p1',
            kind: 'paragraph',
            role: 'body',
            content: [
              {
                t: 'text',
                text: '已有研究表明结构化提示能显著提升推理表现（Smith & Lee, 2023）。进一步地，Ding 等（2024）发现任务复杂度决定提示收益上限，而张三等（2022）在中文财务文本中验证了类似结论。综合文献观点（参见 Ding 等, 2024）及多篇对比（Smith & Lee, 2023; Ding et al., 2024），本文展开系统检验（Unknown, 2019）。',
              },
            ],
          },
        ],
        footnotes: [],
      },
      {
        kind: 'references',
        id: 'refs',
        blocks: [
          { id: 'rh', kind: 'heading', level: 1, content: [{ t: 'text', text: '参考文献' }] },
          {
            id: 'r1',
            kind: 'ref',
            content: [{ t: 'text', text: 'Ding, X., Li, Y., & Wang, Z. (2024). Prompt Structure and Reasoning Boundaries. Journal of AI Research, 12(3), 45-68' }],
          },
          {
            id: 'r2',
            kind: 'ref',
            content: [{ t: 'text', text: 'Smith, J., & Lee, K. (2023). Structured Prompting in Financial Analysis. Accounting Review, 98(2), 101-125.' }],
          },
          {
            id: 'r3',
            kind: 'ref',
            content: [{ t: 'text', text: 'Unused, A. (2020). Uncited Background Paper. Management World, 4(1), 10-20' }],
          },
          {
            id: 'r4',
            kind: 'ref',
            content: [{ t: 'text', text: '张三, 李四, 王五. 中文财务文本的大模型评测[J]. 会计研究, 2022(6): 33-45' }],
          },
        ],
        footnotes: [],
      },
    ],
  }
}

describe('P23-A: 著者-出版年 → 顺序编码制受控转换（叙述体严格保留括号年份）', () => {
  it('检测冲突并转换：叙述体保留括号年份写成 Ding 等（2024）[2]，括号体转上标，按首次出现重排文献并补尾句点', () => {
    const doc = sampleAuthorYearDoc()
    const analysis = detectCitationStyleConflict(doc, genericProfile)
    expect(analysis.wantsSequential).toBe(true)
    expect(analysis.convertible).toBe(true)
    expect(analysis.authorYearCount).toBeGreaterThanOrEqual(5)
    expect(analysis.matchedCount).toBeGreaterThanOrEqual(4)
    expect(analysis.unmatchedCitations.some((u) => u.raw.includes('Unknown'))).toBe(true)
    expect(analysis.uncitedRefs.map((r) => r.id)).toEqual(['r3'])

    const res = convertAuthorYearCitations(doc, genericProfile)
    expect(res.convertedCount).toBe(5)
    expect(res.reorderedRefs).toBe(true)
    expect(res.trailingPeriodsAdded).toBe(3) // r1, r3, r4 均无尾句点，r2 已有

    const p1 = res.doc.parts[1]!.blocks[1]!
    expect(p1.kind).toBe('paragraph')
    if (p1.kind === 'paragraph') {
      const full = inlineText(p1.content)
      // 1) 首次出现的 Smith & Lee (2023) 编号 [1]（括号体转为上标）
      expect(full).toContain('推理表现[1]。')
      expect(full).not.toContain('（Smith & Lee, 2023）')
      // 2) 核心红线：叙述体 Ding 等（2024）必须保留括号年份 → Ding 等（2024）[2]
      expect(full).toContain('Ding 等（2024）[2]')
      expect(full).not.toMatch(/Ding\s*等\[2\]/)
      // 3) 中文叙述体张三等（2022）必须保留括号年份 → 张三等（2022）[3]
      expect(full).toContain('张三等（2022）[3]')
      // 4) 带引导词“参见”的括号引文不删正文，保留原文并追加上标
      expect(full).toContain('（参见 Ding 等, 2024）[2]')
      // 5) 多篇括号合并压缩为 [1,2]
      expect(full).toContain('多篇对比[1,2]')
      // 6) 未匹配引文原样保留
      expect(full).toContain('（Unknown, 2019）')
      // 7) 检查 cite 节点全部带 sup: true
      const cites = p1.content.filter((x) => x.t === 'cite')
      expect(cites.length).toBe(5)
      expect(cites.every((c) => c.t === 'cite' && c.sup === true)).toBe(true)
    }

    // 检查文末参考文献顺序：首次出现 Smith[1] → Ding[2] → 张三[3] → 未引用 Unused[4]（绝不删除）
    const refs = res.doc.parts[2]!.blocks.filter((b) => b.kind === 'ref')
    expect(refs.map((r) => r.id)).toEqual(['r2', 'r1', 'r4', 'r3'])
    expect(refs.map((r) => r.label)).toEqual(['[1]', '[2]', '[3]', '[4]'])
    // 全部补齐末尾句点
    for (const r of refs) {
      expect(inlineText(r.content).trimEnd().endsWith('.')).toBe(true)
    }
  })

  it('检测已有顺序编码中缺失括号年份的裸叙述体引文（如 Ding 等[1]）并支持补全为 Ding 等（2024）[1]', () => {
    const doc: Doc = {
      version: 1,
      meta: { title: '缺年引文测试' },
      parts: [
        {
          kind: 'chapter',
          id: 'ch1',
          blocks: [
            { id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '引言' }] },
            {
              id: 'p1',
              kind: 'paragraph',
              role: 'body',
              content: [
                { t: 'text', text: '如 Ding 等' },
                { t: 'cite', text: '[1]', sup: true },
                { t: 'text', text: '所示，结构边界决定了有效区间；张三等（2022）' },
                { t: 'cite', text: '[2]', sup: true },
                { t: 'text', text: '已有括号年份不应重复补。' },
              ],
            },
          ],
          footnotes: [],
        },
        {
          kind: 'references',
          id: 'refs',
          blocks: [
            { id: 'rh', kind: 'heading', level: 1, content: [{ t: 'text', text: '参考文献' }] },
            { id: 'r1', kind: 'ref', label: '[1]', content: [{ t: 'text', text: 'Ding X, Li Y. Prompt Structure[J]. AI Review, 2024, 12(1): 1-10.' }] },
            { id: 'r2', kind: 'ref', label: '[2]', content: [{ t: 'text', text: '张三, 李四. 实证分析[J]. 经济研究, 2022(3): 12-20.' }] },
          ],
          footnotes: [],
        },
      ],
    }

    const analysis = detectCitationStyleConflict(doc, genericProfile)
    expect(analysis.bareNarrativeCites.length).toBe(1)
    expect(analysis.bareNarrativeCites[0]!.authorText).toBe('Ding 等')
    expect(analysis.bareNarrativeCites[0]!.suggestedYear).toBe('2024')
    expect(analysis.convertible).toBe(true)

    const res = convertAuthorYearCitations(doc, genericProfile)
    expect(res.filledBareYearCount).toBe(1)
    const p1 = res.doc.parts[0]!.blocks[1]!
    if (p1.kind === 'paragraph') {
      const full = inlineText(p1.content)
      expect(full).toContain('Ding 等（2024）[1]')
      expect(full).toContain('张三等（2022）[2]')
      expect(full).not.toContain('（2022）（2022）')
    }
  })

  it('回归（Codex盲审）：四作者列举 Bini, Cong, Huang & Jin (2025) 不误挂 Huang、撇号/变音姓氏与斜体刊名附注精确匹配并按专名消歧', () => {
    const doc: Doc = {
      version: 1,
      meta: { title: '复杂西文引文回归测试' },
      parts: [
        {
          kind: 'chapter',
          id: 'ch1',
          blocks: [
            { id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '引言' }] },
            {
              id: 'p1',
              kind: 'paragraph',
              role: 'body',
              content: [
                { t: 'text', text: '已有研究（Ding 等, 2024, ' },
                { t: 'text', text: 'AER: Insights', i: true },
                { t: 'text', text: '; Chen 等, 2025, ' },
                { t: 'text', text: 'AER', i: true },
                { t: 'text', text: '）表明，Ding 等 (2024, ' },
                { t: 'text', text: 'AER: Insights', i: true },
                { t: 'text', text: ') 与 Böhm 等 (2025) 及 Dell’ Acqua 等 (2023) 的结论一致。' },
              ],
            },
            {
              id: 'p2',
              kind: 'paragraph',
              role: 'body',
              content: [
                { t: 'text', text: 'Bini, Cong, Huang & Jin (2025) 提出了对齐反射机制，SimCity (Chen 等, 2025) 则扩展了劳动市场，详见 Huang 等 (2025)。' },
              ],
            },
          ],
          footnotes: [],
        },
        {
          kind: 'references',
          id: 'refs',
          blocks: [
            { id: 'rh', kind: 'heading', level: 1, content: [{ t: 'text', text: '参考文献' }] },
            { id: 'r-huang', kind: 'ref', content: [{ t: 'text', text: 'Huang, Z., et al. (2025). TaxAgent: Tax Simulation. Working Paper.' }] },
            { id: 'r-bini', kind: 'ref', content: [{ t: 'text', text: 'Bini, P., Cong, L. W., Huang, X., & Jin, L. J. (2025). Behavioral Economics of AI Alignment. Working Paper.' }] },
            { id: 'r-bohm', kind: 'ref', content: [{ t: 'text', text: 'Böhm, J., et al. (2025). Hong Kong Consumption Voucher Scheme. Working Paper.' }] },
            { id: 'r-dell', kind: 'ref', content: [{ t: 'text', text: 'Dell’Acqua, F., et al. (2023). Navigating the Jagged Technological Frontier. HBS Working Paper.' }] },
            { id: 'r-ding', kind: 'ref', content: [{ t: 'text', text: 'Ding, J., Jiang, L., Msall, L., & Notowidigdo, M. J. (2024). Consumer-Financed Fiscal Stimulus. American Economic Review: Insights.' }] },
            { id: 'r-chen-aer', kind: 'ref', content: [{ t: 'text', text: 'Chen, Y., Li, M., Mao, J., & Zhou, J. (2025). Voucher Multipliers. American Economic Review.' }] },
            { id: 'r-chen-sim', kind: 'ref', content: [{ t: 'text', text: 'Chen, Y., et al. (2025). SimCity: Multi-Agent Urban Development Simulation. arXiv:2501.00001.' }] },
          ],
          footnotes: [],
        },
      ],
    }

    const res = convertAuthorYearCitations(doc, genericProfile)
    const refs = res.doc.parts[1]!.blocks.filter((b) => b.kind === 'ref')
    const numOf = (id: string) => refs.findIndex((r) => r.id === id) + 1
    const p1 = res.doc.parts[0]!.blocks[1]!
    const p2 = res.doc.parts[0]!.blocks[2]!
    expect(p1.kind === 'paragraph' && p2.kind === 'paragraph').toBe(true)
    if (p1.kind === 'paragraph' && p2.kind === 'paragraph') {
      const t1 = inlineText(p1.content)
      const t2 = inlineText(p2.content)
      // 1) 括号内斜体刊名完整保留，且追加 [1,2]
      expect(t1).toContain(`（Ding 等, 2024, AER: Insights; Chen 等, 2025, AER）[${numOf('r-ding')},${numOf('r-chen-aer')}]`)
      expect(p1.content.some((x) => x.t === 'text' && x.i === true && x.text.includes('AER: Insights'))).toBe(true)
      // 2) 叙述体带斜体刊名、变音字母 Böhm、撇号+空格 Dell’ Acqua 全部精确挂接
      expect(t1).toContain(`Ding 等 (2024, AER: Insights)[${numOf('r-ding')}]`)
      expect(t1).toContain(`Böhm 等 (2025)[${numOf('r-bohm')}]`)
      expect(t1).toContain(`Dell’ Acqua 等 (2023)[${numOf('r-dell')}]`)
      // 3) 四作者 Bini, Cong, Huang & Jin (2025) 严格挂 Bini 而绝不误挂 Huang
      expect(numOf('r-bini')).not.toBe(numOf('r-huang'))
      expect(t2).toContain(`Bini, Cong, Huang & Jin (2025)[${numOf('r-bini')}]`)
      expect(t2).toContain(`Huang 等 (2025)[${numOf('r-huang')}]`)
      // 4) 同第一作者同年份 Chen (2025) 借上文 SimCity 消歧挂到 SimCity，不与 AER 混淆
      expect(numOf('r-chen-sim')).not.toBe(numOf('r-chen-aer'))
      expect(t2).toContain(`SimCity [${numOf('r-chen-sim')}]`)
    }
  })
})

describe('P23-B: 混合标题与图表编号受控统一及交叉引用联动', () => {
  it('统一 5.A / 5.B.1 标题与 表 3.B.1 / 图 2.A 编号，联动正文交叉引用，且不动附录', () => {
    const doc: Doc = {
      version: 1,
      meta: { title: '混合编号测试' },
      parts: [
        {
          kind: 'chapter',
          id: 'ch1',
          blocks: [
            { id: 'h1', kind: 'heading', level: 1, label: '1.', content: [{ t: 'text', text: '引言' }] },
            { id: 'p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '具体实验见表 3.B.1、图 2.A 与第 5.A 节（详见 5.B.1 节；汇总 5.A – 5.B.1），另见表 2 汇总。' }] },
          ],
          footnotes: [],
        },
        {
          kind: 'chapter',
          id: 'ch2',
          blocks: [
            { id: 'h2', kind: 'heading', level: 1, label: '2.', content: [{ t: 'text', text: '研究设计' }] },
            {
              id: 'f1',
              kind: 'figure',
              image: { src: 'dummy.png', width: 100, height: 60 },
              caption: { id: 'f1c', content: [{ t: 'text', text: '图 2.A 框架示意图' }] },
              notes: [],
            },
          ],
          footnotes: [],
        },
        {
          kind: 'chapter',
          id: 'ch3',
          blocks: [
            { id: 'h3', kind: 'heading', level: 1, label: '3.', content: [{ t: 'text', text: '实证结果' }] },
            {
              id: 't1',
              kind: 'table',
              caption: { id: 't1c', content: [{ t: 'text', text: '表 3.B.1 基准回归结果' }] },
              headerRows: 1,
              rows: [[{ content: [{ t: 'text', text: '变量' }] }], [{ content: [{ t: 'text', text: 'X' }] }]],
              notes: [{ id: 't1n', role: 'note', content: [{ t: 'text', text: '注：本表与表 3.B.1 口径一致。' }] }],
            },
            { id: 'cap2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '表 2 稳健性检验' }] },
            {
              id: 't2',
              kind: 'table',
              headerRows: 1,
              rows: [[{ content: [{ t: 'text', text: '模型' }] }], [{ content: [{ t: 'text', text: 'M1' }] }]],
              notes: [],
            },
          ],
          footnotes: [],
        },
        {
          kind: 'chapter',
          id: 'ch5',
          blocks: [
            { id: 'h5', kind: 'heading', level: 1, label: '5.', content: [{ t: 'text', text: '拓展分析' }] },
            { id: 'h5a', kind: 'heading', level: 2, label: '5.A', content: [{ t: 'text', text: '机制检验' }] },
            { id: 'h5b', kind: 'heading', level: 2, label: '5.B', content: [{ t: 'text', text: '异质性分析' }] },
            { id: 'h5b1', kind: 'heading', level: 3, label: '5.B.1', content: [{ t: 'text', text: '按行业分组' }] },
          ],
          footnotes: [],
        },
        {
          kind: 'appendix',
          id: 'app1',
          blocks: [
            { id: 'ha', kind: 'heading', level: 1, label: '附录 A', content: [{ t: 'text', text: '补充材料' }] },
            {
              id: 'ta',
              kind: 'table',
              caption: { id: 'tac', content: [{ t: 'text', text: '表 A.1 附录指标表' }] },
              headerRows: 1,
              rows: [[{ content: [{ t: 'text', text: '项' }] }], [{ content: [{ t: 'text', text: '值' }] }]],
              notes: [],
            },
          ],
          footnotes: [],
        },
      ],
    }

    const det = detectNumberingMix(doc, genericProfile)
    expect(det.hasMix).toBe(true)
    expect(det.alphaHeadingCount).toBe(3)
    expect(det.promotableCaptions.length).toBe(1)

    const res = unifyDocumentNumbering(doc, genericProfile)
    expect(res.promotedCaptionCount).toBe(1)
    expect(res.crossRefCount).toBeGreaterThanOrEqual(5)

    // 第五章 5.A / 5.B / 5.B.1 统一为 5.1 / 5.2 / 5.2.1
    const ch5 = res.doc.parts[3]!
    expect(ch5.blocks.filter((b) => b.kind === 'heading').map((b) => b.label)).toEqual(['第五章', '5.1', '5.2', '5.2.1'])

    // 第三章表 3.B.1 → 表 3.1；升格后的表 2 → 表 3.2
    const ch3Tables = res.doc.parts[2]!.blocks.filter((b) => b.kind === 'table')
    expect(ch3Tables.length).toBe(2)
    expect(inlineText(ch3Tables[0]!.caption!.content)).toBe('表 3.1 基准回归结果')
    expect(inlineText(ch3Tables[1]!.caption!.content)).toBe('表 3.2 稳健性检验')

    // 正文交叉引用联动同步
    const p1 = res.doc.parts[0]!.blocks[1]!
    if (p1.kind === 'paragraph') {
      const txt = inlineText(p1.content)
      expect(txt).toContain('表 3.1')
      expect(txt).toContain('图 2.1')
      expect(txt).toContain('第 5.1 节')
      expect(txt).toContain('5.2.1 节')
      expect(txt).toContain('汇总 5.1 – 5.2.1')
      expect(txt).not.toMatch(/5\.[AB]/)
      expect(txt).toContain('表 3.2')
    }

    // 附录保持原样不动
    const app = res.doc.parts[4]!
    expect(app.blocks[0]!.kind === 'heading' && app.blocks[0]!.label).toBe('附录 A')
    expect(app.blocks[1]!.kind === 'table' && inlineText(app.blocks[1]!.caption!.content)).toBe('表 A.1 附录指标表')
  })
})

describe('P23-C: 缺失提交项检测、快速补录与非正式 Emoji 清理', () => {
  it('检测缺英文题目/英文摘要、关键词超限、Emoji 残留，并无损补录和清理（不伤数学/箭头符号）', () => {
    const doc = sampleAuthorYearDoc()
    // 加入常规学术符号确保不被误清
    const ch1 = doc.parts[1]!
    ch1.blocks.push({
      id: 'p-sym',
      kind: 'paragraph',
      role: 'body',
      content: [{ t: 'text', text: '注意⚠：当 α ≤ 0.05 → 显著✔，目标达成🎯🚀。' }],
    })

    const det = detectManuscriptQuickFixes(doc, genericProfile)
    expect(det.hasAny).toBe(true)
    expect(det.missingTitleEn).toBe(true)
    expect(det.missingAbstractEn).toBe(true)
    expect(det.keywordsZh?.count).toBe(7)
    expect(det.keywordsZh?.max).toBe(5)
    expect(det.keywordsZh?.suggested).toContain('大语言模型；提示工程；结构化；会计信息；稳健性')
    expect(det.emoji.count).toBe(4) // abs1-p 的 🎯 + p-sym 的 ⚠🎯🚀

    const applied = applyManuscriptQuickFixes(doc, {
      titleEn: 'An Empirical Study on Prompt Structure Effectiveness',
      abstractEn: 'This thesis examines prompt structure boundaries.',
      keywordsEn: 'Large Language Models; Prompt Structure',
      keywordsZh: det.keywordsZh!.suggested!,
      stripEmoji: true,
    })

    expect(applied.emojiRemoved).toBe(4)
    expect(applied.doc.meta.titleEn).toBe('An Empirical Study on Prompt Structure Effectiveness')
    const absEn = applied.doc.parts.find((p) => p.kind === 'abstract-en')
    expect(absEn).toBeTruthy()
    expect(inlineText(absEn!.blocks[1]!.kind === 'paragraph' ? absEn!.blocks[1]!.content : [])).toContain('This thesis examines')
    const symBlock = applied.doc.parts.find((p) => p.kind === 'chapter')!.blocks.find((b) => b.id === 'p-sym')!
    if (symBlock.kind === 'paragraph') {
      const cleaned = inlineText(symBlock.content)
      expect(cleaned).toContain('α ≤ 0.05 → 显著✔')
      expect(cleaned).not.toMatch(/[⚠🎯🚀]/)
    }

    const after = detectManuscriptQuickFixes(applied.doc, genericProfile)
    expect(after.hasAny).toBe(false)
    expect(after.emoji.count).toBe(0)
  })

  it.skipIf(!FONTS_DIR)('真 Chrome typeset() 验证：经 P23 引文转换 + 补录清理后的文稿排版 text.same === true', async () => {
    const fonts = fontTableFromDir(path.resolve(FONTS_DIR!))
    const base = sampleAuthorYearDoc()
    const fixed = applyManuscriptQuickFixes(base, {
      titleEn: 'Prompt Structure Study',
      abstractEn: 'We study prompt structure empirically.',
      keywordsEn: 'LLM; Prompting',
      stripEmoji: true,
    }).doc
    const converted = convertAuthorYearCitations(fixed, genericProfile).doc
    const res = await typeset(converted, genericProfile, { fonts })
    expect(res.text.same).toBe(true)
    const fullPdfText = res.pages.flatMap((p) => p.lines.map((l) => l.text)).join('\n')
    expect(fullPdfText).toContain('Ding 等（2024）[2]')
  }, 45_000)
})
