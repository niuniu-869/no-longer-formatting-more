// 读入：放在无框表格里的公式（任务 E2b 第 4 条）。一行两三格、看不见框线、一格是公式（OMML）、别的格是编号或空着：
// 读成带编号的公式块；别的照旧按表格。

import { describe, expect, it } from 'vitest'
import { readDocx } from '../src/ingest/docx.ts'
import { labelBlocks } from '../src/ingest/label.ts'
import { assemble, inlineText } from '../src/model.ts'
import { splitEquationLabel } from '../src/render/blocks/equation.ts'
import { buildDocx } from './helpers/docx-build.ts'

const omml = (t: string) => `<w:p><m:oMath><m:r><m:t>${t}</m:t></m:r></m:oMath></w:p>`
const p = (t: string) => `<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`
const NONE = '<w:tblBorders><w:top w:val="none"/><w:left w:val="none"/><w:bottom w:val="none"/><w:right w:val="none"/><w:insideH w:val="none"/><w:insideV w:val="none"/></w:tblBorders>'
const SINGLE = '<w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/></w:tblBorders>'
const tbl = (pr: string, rows: string[][]) => `<w:tbl><w:tblPr>${pr}</w:tblPr>${rows.map((r) => `<w:tr>${r.map((c) => `<w:tc>${c}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`
const shapes = (body: string, styles?: string) => readDocx(buildDocx({ body, ...(styles ? { styles } : {}) })).blocks.map((b) => b.clues.shape)

describe('无框表格里的公式', () => {
  it('一行两格，公式加编号：读成公式块，编号在末尾（排版时拆得出来），整篇贴标签、装配照常', () => {
    const r = readDocx(buildDocx({ body: p('由此得到') + tbl(NONE, [[omml('y=ax+b'), p('（3.1）')]]) + p('式中各量的意义见上文。') }))
    expect(r.blocks.map((b) => b.clues.shape)).toEqual(['paragraph', 'equation', 'paragraph'])
    const eq = r.blocks[1]!
    expect(inlineText(eq.content)).toBe('y=ax+b\t（3.1）')
    expect(splitEquationLabel(eq.content).label).toBe('（3.1）')
    const lr = labelBlocks(r.blocks)
    expect(lr.sure[eq.id]).toBe('equation')
    const labels: Record<string, string> = { ...lr.sure }
    for (const x of lr.pending) labels[x.id] = x.candidates[0]!
    const doc = assemble(r.blocks, labels)
    expect(doc.parts.flatMap((x) => x.blocks).find((b) => b.id === eq.id)?.kind).toBe('equation')
  })

  it('一行三格（空格、公式、编号），没有写框线也没有表格样式：也是公式；编号格空着的公式也认', () => {
    expect(shapes(tbl('', [['<w:p/>', omml('E=mc^2'), p('(2-4)')]]))).toEqual(['equation'])
    expect(shapes(tbl(NONE, [[omml('a+b=c'), '<w:p/>']]))).toEqual(['equation'])
  })

  it('别的照旧是表格：有框线的、表格样式带框线的、两行的、两格都是公式的、编号格里是别的字的', () => {
    expect(shapes(tbl(SINGLE, [[omml('y=ax'), p('（3.2）')]]))).toEqual(['table'])
    const grid = '<w:style w:type="table" w:styleId="Grid"><w:name w:val="Table Grid"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/></w:tblBorders></w:tblPr></w:style>'
    expect(shapes(tbl('<w:tblStyle w:val="Grid"/>', [[omml('y=ax'), p('（3.2）')]]), grid)).toEqual(['table'])
    expect(shapes(tbl(NONE, [[omml('y=ax'), p('（3.2）')], [omml('z=1'), p('（3.3）')]]))).toEqual(['table'])
    expect(shapes(tbl(NONE, [[omml('y=ax'), omml('z=1')]]))).toEqual(['table'])
    expect(shapes(tbl(NONE, [[omml('y=ax'), p('其中 a 是斜率')]]))).toEqual(['table'])
    expect(shapes(tbl(NONE, [[p('甲'), p('（3.2）')]]))).toEqual(['table'])
  })
})
