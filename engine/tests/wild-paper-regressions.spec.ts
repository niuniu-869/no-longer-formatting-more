import { describe, expect, it } from 'vitest'
import { readDocx } from '../src/ingest/docx.ts'
import { labelBlocks } from '../src/ingest/label.ts'
import { assemble, inlineText, splitHeadingLabel } from '../src/model.ts'
import { genericCn } from '../src/profiles/index.ts'
import { resolveCheck } from '../src/check/defaults.ts'
import { sanitizeMathml } from '../src/render/blocks/equation.ts'
import { applyProfileNumbering, labelValues } from '../src/render/numbering.ts'
import { isTitleOnlyCover, planCover, splitCustomDeclarationPages } from '../src/render/parts/cover-group.ts'
import { promoteRunInHeadings } from '../src/runhead.ts'
import { buildDocx } from './helpers/docx-build.ts'

describe('真实 Markdown/Pandoc 论文初稿排版回归测试（纯合成数据）', () => {
  it('全文唯一 H1 为论文主标题、H2 起排摘要与各章（含 1. 引言、5.A、5.B.1）时，不将各章吞进摘要', () => {
    const raw = [
      { id: 'b1', content: [{ t: 'text' as const, text: '智能体宏观政策仿真中的结构边界研究' }], clues: { shape: 'paragraph' as const, style: 'Heading 1', outline: 1, size: 16, bold: true } },
      { id: 'b2', content: [{ t: 'text' as const, text: '基于双侧复式账本与对照实验的分析' }], clues: { shape: 'paragraph' as const, size: 12, bold: true } },
      { id: 'b3', content: [{ t: 'text' as const, text: '摘要' }], clues: { shape: 'paragraph' as const, style: 'Heading 2', outline: 2, size: 14, bold: true } },
      { id: 'b4', content: [{ t: 'text' as const, text: '本文构建可审计的四层宏观仿真框架，检验政策结构与提示语义的交互效应。实验表明门槛约束决定乘数符号。' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'b5', content: [{ t: 'text' as const, text: '关键词：智能体仿真；复式账本；财政乘数' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'b6', content: [{ t: 'text' as const, text: '1. 引言' }], clues: { shape: 'paragraph' as const, style: 'Heading 2', outline: 2, size: 14, bold: true } },
      { id: 'b7', content: [{ t: 'text' as const, text: '1.1 典型事实' }], clues: { shape: 'paragraph' as const, style: 'Heading 3', outline: 3, size: 12, bold: true } },
      { id: 'b8', content: [{ t: 'text' as const, text: '第一段正文叙述背景与研究动机，字数超过六十个汉字以稳定投票出正文字号，确保标题层级识别不受字号统计干扰并准确切分章节。' }], clues: { shape: 'paragraph' as const, size: 12 } },
      { id: 'b9', content: [{ t: 'text' as const, text: '5. 实验结果' }], clues: { shape: 'paragraph' as const, style: 'Heading 2', outline: 2, size: 14, bold: true } },
      { id: 'b10', content: [{ t: 'text' as const, text: '5.A 政策结构轴结果' }], clues: { shape: 'paragraph' as const, style: 'Heading 3', outline: 3, size: 12, bold: true } },
      { id: 'b11', content: [{ t: 'text' as const, text: '5.B 提示语义轴结果' }], clues: { shape: 'paragraph' as const, style: 'Heading 3', outline: 3, size: 12, bold: true } },
      { id: 'b12', content: [{ t: 'text' as const, text: '5.B.1 语气切换对比' }], clues: { shape: 'paragraph' as const, style: 'Heading 4', outline: 4, size: 12 } },
      { id: 'b13', content: [{ t: 'text' as const, text: '参考文献' }], clues: { shape: 'paragraph' as const, style: 'Heading 2', outline: 2, size: 14, bold: true } },
      { id: 'b14', content: [{ t: 'text' as const, text: 'Doe, J., & Roe, R. (2024). Synthetic Macroeconomics. Journal of Example Economics, 12(1), 1-20.' }], clues: { shape: 'paragraph' as const, numbering: '•', size: 12 } },
      { id: 'b15', content: [{ t: 'text' as const, text: 'Smith, A. (2025). Agent Ledger Models. Working Paper.' }], clues: { shape: 'paragraph' as const, numbering: '•', size: 12 } },
    ]
    const lr = labelBlocks(raw)
    expect(lr.sure.b1).toBe('cover')
    expect(lr.sure.b2).toBe('cover')
    expect(lr.sure.b3).toBe('abstract-title')
    expect(lr.sure.b6).toBe('heading1')
    expect(lr.sure.b7).toBe('heading2')
    expect(lr.sure.b9).toBe('heading1')
    expect(lr.sure.b10).toBe('heading2')
    expect(lr.sure.b11).toBe('heading2')
    expect(lr.sure.b12).toBe('heading3')
    expect(lr.sure.b13).toBe('references-title')
    expect(lr.sure.b14).toBe('ref-entry')

    // 装配与编号：剥离 1. / 5.A / 5.B.1 前缀与参考文献圆点，按档案补齐 [1] [2]
    const labels: Record<string, string> = { ...lr.sure }
    for (const p of lr.pending) labels[p.id] = p.candidates[0]!
    const doc = assemble(raw, labels)
    expect(doc.parts.map((p) => p.kind)).toEqual(['cover', 'abstract-zh', 'chapter', 'chapter', 'references'])

    expect(splitHeadingLabel([{ t: 'text', text: '1. 引言' }])).toEqual({ label: '1.', content: [{ t: 'text', text: '引言' }] })
    expect(splitHeadingLabel([{ t: 'text', text: '5.A 政策结构轴结果' }])).toEqual({ label: '5.A', content: [{ t: 'text', text: '政策结构轴结果' }] })
    expect(splitHeadingLabel([{ t: 'text', text: '5.B.1 语气切换对比' }])).toEqual({ label: '5.B.1', content: [{ t: 'text', text: '语气切换对比' }] })
    expect(labelValues('5.A')).toEqual([5, 1])
    expect(labelValues('5.B.1')).toEqual([5, 2, 1])

    const numbered = applyProfileNumbering(doc, genericCn)
    const refsPart = numbered.doc.parts.find((p) => p.kind === 'references')!
    const refs = refsPart.blocks.filter((b) => b.kind === 'ref')
    expect(refs.map((r) => r.label)).toEqual(['[1]', '[2]'])
  })

  it('5.A 小节下的段首加粗引题簇在无覆写编号格式时升格为 5.A.1、5.A.2', () => {
    const doc = {
      version: 1 as const,
      meta: {},
      parts: [
        {
          id: 'c5',
          kind: 'chapter' as const,
          footnotes: [],
          blocks: [
            { id: 'h5', kind: 'heading' as const, level: 1 as const, label: '5.', content: [{ t: 'text' as const, text: '实验结果' }] },
            { id: 'h5a', kind: 'heading' as const, level: 2 as const, label: '5.A', content: [{ t: 'text' as const, text: '政策结构轴' }] },
            { id: 'p1', kind: 'paragraph' as const, role: 'body' as const, content: [{ t: 'text' as const, text: '满减券落入预期区间', b: true }, { t: 'text' as const, text: '。在基准实验设定下，满减定向券的财政乘数显著为正且稳定收敛。' }] },
            { id: 'p2', kind: 'paragraph' as const, role: 'body' as const, content: [{ t: 'text' as const, text: '普惠补贴整体偏低', b: true }, { t: 'text' as const, text: '。无门槛现金转移支付在多轮仿真中主要转化为预防性储蓄。' }] },
          ],
        },
      ],
    }
    const promoted = promoteRunInHeadings(doc, genericCn)
    const heads = promoted.doc.parts[0]!.blocks.filter((b) => b.kind === 'heading')
    expect(heads.map((h) => h.label)).toEqual(['5.', '5.A', '5.A.1', '5.A.2'])
  })

  it('Word OMML 公式保留定界符括号、分式斜杠与上下标，纯符号独立公式产出合法 MathML', () => {
    const ommlDisplay =
      '<w:p><m:oMathPara><m:oMath>' +
      '<m:sSub><m:e><m:r><m:t>S</m:t></m:r></m:e><m:sub><m:r><m:t>t+1</m:t></m:r></m:sub></m:sSub>' +
      '<m:r><m:t>=</m:t></m:r>' +
      '<m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/></m:dPr><m:e><m:r><m:t>1</m:t></m:r><m:r><m:t>−</m:t></m:r><m:r><m:t>α</m:t></m:r></m:e></m:d>' +
      '<m:r><m:t>⋅</m:t></m:r>' +
      '<m:f><m:num><m:r><m:t>D</m:t></m:r></m:num><m:den><m:r><m:t>S</m:t></m:r></m:den></m:f>' +
      '</m:oMath></m:oMathPara></w:p>'
    const ommlCjk =
      '<w:p><m:oMathPara><m:oMath>' +
      '<m:r><m:rPr><m:nor/></m:rPr><m:t>挂牌价</m:t></m:r><m:r><m:t>=</m:t></m:r>' +
      '<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr><m:e><m:sSub><m:e><m:r><m:t>P</m:t></m:r></m:e><m:sub><m:r><m:rPr><m:nor/></m:rPr><m:t>基</m:t></m:r></m:sub></m:sSub></m:e></m:d>' +
      '</m:oMath></m:oMathPara></w:p>'
    const res = readDocx(buildDocx({ body: ommlDisplay + ommlCjk }))
    expect(res.blocks).toHaveLength(2)
    const [b1, b2] = res.blocks
    expect(b1!.clues.shape).toBe('equation')
    expect(inlineText(b1!.content)).toBe('St+1=(1−α)⋅D/S')
    expect(b1!.math?.mathml).toBeDefined()
    expect(sanitizeMathml(b1!.math!.mathml!)).toContain('<mfrac>')
    expect(sanitizeMathml(b1!.math!.mathml!)).toContain('<msub>')

    // 含汉字的公式不生成 MathML（交由行内上下标与正文混排字体渲染），且保留方括号与下标标记
    expect(b2!.clues.shape).toBe('equation')
    expect(b2!.math?.mathml).toBeUndefined()
    expect(inlineText(b2!.content)).toBe('挂牌价=[P基]')
    expect(b2!.content.some((x) => x.t === 'text' && x.text === '基' && x.sub === true)).toBe(true)
  })

  it('裸标题 cover 部分自动走 coverFromMeta 补全学位/导师/专业等封面栏，且多份自定义声明自动按页切分', () => {
    const titleOnlyDoc = {
      version: 1 as const,
      meta: { title: '智能体宏观政策仿真中的结构边界研究\n基于双侧复式账本与对照实验的分析' },
      parts: [
        {
          id: 'b1',
          kind: 'cover' as const,
          footnotes: [],
          blocks: [
            { id: 'b1', kind: 'heading' as const, level: 1 as const, content: [{ t: 'text' as const, text: '智能体宏观政策仿真中的结构边界研究' }] },
            { id: 'b2', kind: 'paragraph' as const, role: 'cover' as const, content: [{ t: 'text' as const, text: '基于双侧复式账本与对照实验的分析' }] },
          ],
        },
      ],
    }
    expect(isTitleOnlyCover(titleOnlyDoc.parts, titleOnlyDoc.meta)).toBe(true)
    const cp = planCover(titleOnlyDoc, genericCn, { width: 595.28, height: 841.89 })!
    // 生成的封面应包含学位论文类别、双行主副标题、指导教师栏与日期栏，原稿两行裸标题记入 leftOut
    expect(cp.leftOut.map((x) => x.id)).toEqual(['b1', 'b2'])
    expect(cp.boxes.some((x) => x.text.includes('学位论文'))).toBe(true)
    expect(cp.boxes.filter((x) => x.item === '封面/title').map((x) => x.text)).toEqual([
      '智能体宏观政策仿真中的结构边界研究',
      '基于双侧复式账本与对照实验的分析',
    ])
    expect(cp.boxes.some((x) => x.text.includes('指导教师'))).toBe(true)

    const multiDecl = `<style>.d{font-family:宋体;page-break-after:always}</style><div class="d"><h1>原创性声明</h1><p>内容一</p></div><!-- nlfm-page-break --><div class="d"><h1>著作权使用声明</h1><p>内容二</p></div><!-- nlfm-page-break --><div class="d"><h1>人工智能工具声明</h1><p>内容三</p></div>`
    const chunks = splitCustomDeclarationPages(multiDecl)
    expect(chunks).toHaveLength(3)
    expect(chunks[0]).toContain('原创性声明')
    expect(chunks[1]).toContain('著作权使用声明')
    expect(chunks[2]).toContain('人工智能工具声明')
    expect(chunks[0]).toContain('<style>')

    // 带悬挂缩进的参考文献即便显式附了 align=left 的 check，也不按版心左沿误判续行
    const rc = resolveCheck(
      {
        id: 'refs.entry.align',
        part: '参考文献',
        prop: '对齐',
        value: 'left',
        unit: '无',
        say: '左顶格',
        source: { kind: 'spec', ref: { clause: '11', quote: '序号左顶格' } },
        check: { metric: 'align', of: '参考文献', target: 'left' },
      },
      genericCn,
    )
    expect(rc.check).toBeUndefined()
  })
})
