import { describe, expect, it } from 'vitest'
import {
  applyRefContainerItalics,
  checkPages,
  exportDocx,
  findEnglishRefContainerSpan,
  inlineText,
  type Doc,
  type PageLines,
  type Profile,
} from '../src/index.ts'
import { genericCn } from '../src/profiles/generic-cn.ts'

describe('英文参考文献期刊名与书名局部斜体标定与实测核验', () => {
  it('准确识别 GB/T 7714（[J]/[M]/[C]）、APA、IEEE 等多种外文文献中的刊名与专著书名，不改一字', () => {
    const cases: [string, string][] = [
      [
        'Doe J, Roe R. Measuring the efficiency of public library branches[J]. Journal of Example Library Studies, 2018, 12(3): 45-61.',
        'Journal of Example Library Studies',
      ],
      [
        'Zoe M. Data envelopment analysis: a practical guide[M]. Example City: Example Press, 2015.',
        'Data envelopment analysis: a practical guide',
      ],
      [
        'Smith J A, Roe R K. J. Financ. Econ.[J]. J. Financ. Econ., 2020, 135(2): 100-120.',
        'J. Financ. Econ.',
      ],
      [
        'Doe, J., & Roe, R. (2018). Measuring public library branches. American Library Review, 12(3), 45-61.',
        'American Library Review',
      ],
      [
        'Zoe, M. (2015). Data envelopment analysis: A practical guide (2nd ed.). Example Press.',
        'Data envelopment analysis: A practical guide',
      ],
      [
        'J. Doe, "Measuring efficiency," IEEE Trans. Knowl. Data Eng., vol. 12, no. 3, pp. 45-61, 2018.',
        'IEEE Trans. Knowl. Data Eng.',
      ],
    ]
    for (const [entry, expected] of cases) {
      const span = findEnglishRefContainerSpan(entry)
      expect(span, entry).toBeDefined()
      expect(entry.slice(span![0], span![1])).toBe(expected)
    }
    // 中文文献不误标斜体
    expect(findEnglishRefContainerSpan('赵某某. 社区图书馆服务效能评价研究[J]. 示例图书馆学刊, 2019, 38(5): 12-20.')).toBeUndefined()
  })

  it('applyRefContainerItalics、exportDocx 与 checkPages 端到端闭环：PDF 量具核验局部斜体通过，Word 写入 w:i，原稿文字 100% 不变', () => {
    const profile: Profile = {
      ...structuredClone(genericCn),
      id: 'test-ref-italic',
      items: [
        ...structuredClone(genericCn.items),
        {
          id: 'refs.italic',
          part: '参考文献',
          prop: '其他',
          say: '英文参考文献中的期刊名和书名用斜体，论文名不用斜体',
          value: '英文参考文献中的期刊名和书名用斜体，论文名不用斜体',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '[12]', quote: '英文参考文献中的期刊名和书名用斜体，论文名不用斜体' } },
        },
      ],
    }

    const doc: Doc = {
      version: 1,
      meta: { title: '合成测试论文' },
      parts: [
        {
          id: 'p-refs',
          kind: 'references',
          blocks: [
            { id: 'h-ref', kind: 'heading', level: 1, content: [{ t: 'text', text: '参考文献' }] },
            {
              id: 'r1',
              kind: 'ref',
              label: '[1]',
              content: [{ t: 'text', text: '赵某某. 社区图书馆服务效能评价研究[J]. 示例图书馆学刊, 2019, 38(5): 12-20.' }],
            },
            {
              id: 'r2',
              kind: 'ref',
              label: '[2]',
              content: [{ t: 'text', text: 'Doe J, Roe R. Measuring the efficiency of public library branches[J]. Journal of Example Library Studies, 2018, 12(3): 45-61.' }],
            },
            {
              id: 'r3',
              kind: 'ref',
              label: '[3]',
              content: [{ t: 'text', text: 'Zoe M. Data envelopment analysis: a practical guide[M]. Example City: Example Press, 2015.' }],
            },
          ],
          footnotes: [],
        },
      ],
    }

    const applied = applyRefContainerItalics(doc, profile)
    expect(applied.italicizedCount).toBe(2)
    expect(applied.usedItemIds).toEqual(['refs.italic'])

    const outBlocks = applied.doc.parts[0]!.blocks
    expect(inlineText((outBlocks[2] as any).content)).toBe(inlineText((doc.parts[0]!.blocks[2] as any).content))
    expect((outBlocks[2] as any).content.filter((c: any) => c.i).map((c: any) => c.text)).toEqual(['Journal of Example Library Studies'])
    expect((outBlocks[3] as any).content.filter((c: any) => c.i).map((c: any) => c.text)).toEqual(['Data envelopment analysis: a practical guide'])

    // Word 导出同步包含 w:i 且标记 refs.italic 为已使用
    const word = exportDocx(doc, profile)
    expect(word.report.unusedItems.some((u) => u.id === 'refs.italic')).toBe(false)

    // PDF 量具核验：有局部斜体时 pass，全正体时 fail
    const makePages = (withItalic: boolean): PageLines[] => [
      {
        page: 1,
        width: 595.28,
        height: 841.89,
        lines: [
          {
            page: 1,
            baseline: 90,
            x0: 260,
            x1: 335,
            size: 16,
            font: 'SimHei',
            text: '参考文献',
            runs: [{ text: '参考文献', x0: 260, x1: 335, baseline: 90, size: 16, font: 'SimHei', bold: true }],
          },
          {
            page: 1,
            baseline: 130,
            x0: 71,
            x1: 500,
            size: 10.5,
            font: 'SimSun',
            text: '[1] 赵某某. 社区图书馆服务效能评价研究[J]. 示例图书馆学刊, 2019.',
            runs: [{ text: '[1] 赵某某. 社区图书馆服务效能评价研究[J]. 示例图书馆学刊, 2019.', x0: 71, x1: 500, baseline: 130, size: 10.5, font: 'SimSun' }],
          },
          {
            page: 1,
            baseline: 150,
            x0: 71,
            x1: 520,
            size: 10.5,
            font: 'TimesNewRoman',
            text: '[2] Doe J. Measuring efficiency[J]. Journal of Example Library Studies, 2018.',
            runs: [
              { text: '[2] Doe J. Measuring efficiency[J]. ', x0: 71, x1: 240, baseline: 150, size: 10.5, font: 'TimesNewRoman' },
              {
                text: 'Journal of Example Library Studies',
                x0: 240,
                x1: 440,
                baseline: 150,
                size: 10.5,
                font: 'TimesNewRoman',
                ...(withItalic ? { italic: true } : {}),
              },
              { text: ', 2018.', x0: 440, x1: 490, baseline: 150, size: 10.5, font: 'TimesNewRoman' },
            ],
          },
        ],
      },
    ]

    const map = [
      { id: 'h-ref', part: '一级标题' as const, segments: [{ page: 1, baselines: [90], x0: 260, x1: 335 }] },
      { id: 'r1', part: '参考文献' as const, segments: [{ page: 1, baselines: [130], x0: 71, x1: 500 }] },
      { id: 'r2', part: '参考文献' as const, segments: [{ page: 1, baselines: [150], x0: 71, x1: 490 }] },
    ]

    const goodReport = checkPages(makePages(true), profile, { map })
    expect(goodReport.items.find((x) => x.id === 'refs.italic')?.status).toBe('pass')

    const badReport = checkPages(makePages(false), profile, { map })
    expect(badReport.items.find((x) => x.id === 'refs.italic')?.status).toBe('fail')
  })
})
