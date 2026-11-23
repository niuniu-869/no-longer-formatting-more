// 正文块不开浏览器的部分：分隔线的校验、公式编号的拆分和 MathML 的过滤、脚注序号、段落拆开、脚注流项。

import { describe, expect, it } from 'vitest'
import { type Doc, parseDoc, type Table } from '../src/model.ts'

import { mathGlyphs, sanitizeMathml, splitEquationLabel, texToMathml } from '../src/render/blocks/equation.ts'
import { RENDERERS } from '../src/render/blocks/index.ts'
import { buildFlow } from '../src/render/flow.ts'
import { splitInner } from '../src/render/footnote.ts'
import { footLabel } from '../src/render/footnote-spec.ts'
import { alignBody } from '../src/render/footnote.ts'
import { partsUsed, sameText } from '../src/render/index.ts'
import { inlineHtml } from '../src/render/inline.ts'
import { resolveLayout } from '../src/render/layout.ts'
import type { Line, PageLines, Run } from '../src/measure/index.ts'

import { BASE } from './helpers/base-profile.ts'
const txt = (text: string) => [{ t: 'text' as const, text }]
const table = (dividers: number[], rowspan = 1): Table => ({
  kind: 'table',
  id: 't',
  rows: [[{ content: txt('头') }], [{ content: txt('a'), rowspan }], [{ content: txt('b') }], [{ content: txt('c') }]],
  headerRows: 1,
  dividers,
  notes: [],
})
const doc = (t: Table): unknown => ({ version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'x', blocks: [t], footnotes: [] }] })

describe('表体分隔线的校验', () => {
  it('在表体中间、从小到大、不穿过跨行的格子才收', () => {
    expect(() => parseDoc(doc(table([1, 2])))).not.toThrow()
    expect(() => parseDoc(doc(table([0])))).toThrow(/表头/)
    expect(() => parseDoc(doc(table([3])))).toThrow(/不在表体中间/)
    expect(() => parseDoc(doc(table([2, 1])))).toThrow(/从小到大/)
    expect(() => parseDoc(doc(table([1], 2)))).toThrow(/穿过/)
  })
})

describe('正文段落的手打缩进', () => {
  it('档案有首行缩进时去掉开头空白，但不改 Doc 文字', () => {
    const d: Doc = {
      version: 1,
      meta: {},
      parts: [{ kind: 'chapter', id: 'p', blocks: [{ kind: 'paragraph', id: 'p', role: 'body', content: txt('\u3000\u3000\t\u00a0正文') }], footnotes: [] }],
    }
    const spec = resolveLayout(BASE, partsUsed(d))
    const items = buildFlow(d, spec, RENDERERS, inlineHtml)
    expect(items[0]!.inner).toBe('正文')
    expect(items[0]!.texts[0]!.text).toBe('\u3000\u3000\t\u00a0正文')
    expect(items[0]!.leadingWhitespaceStripped).toBe(true)
  })
})

describe('公式', () => {
  it('末尾的编号只拆不改；公式自己的括号不当编号', () => {
    expect(splitEquationLabel(txt('y = a + b\t（3.1）'))).toEqual({ label: '（3.1）', rest: txt('y = a + b') })
    expect(splitEquationLabel(txt('（2）'))).toEqual({ label: '（2）', rest: [] })
    expect(splitEquationLabel(txt('f(1)')).label).toBeUndefined()
    expect(splitEquationLabel(txt('y = g(x)')).label).toBeUndefined()
  })
  it('MathML 只留 MathML 的元素；TeX 转 MathML；比对用字母和数字', () => {
    expect(sanitizeMathml('<math><mi onclick="x()">a</mi></math>')).toBe('<math><mi>a</mi></math>')
    expect(sanitizeMathml('<math><script>x</script></math>')).toBeUndefined()
    const m = texToMathml('\\frac{a+b}{2c}')
    expect(m).toMatch(/^<math/)
    expect([...mathGlyphs(m)].sort().join('')).toBe('2abc')
  })
})

describe('脚注', () => {
  it('序号：带圈数字、阿拉伯数字和前缀/括号写法', () => {
    expect([1, 2, 20, 21].map((n) => footLabel('①', n))).toEqual(['①', '②', '⑳', '㉑'])
    expect(footLabel('[1]', 12)).toBe('[12]')
    expect(footLabel('(1)', 12)).toBe('(12)')
    expect(footLabel('注1', 12)).toBe('注12')
    expect(footLabel('*', 12)).toBe('*12')
  })

  it('脚注生成的圆圈序号不算正文文字，脚注正文少一个字仍报缺字', () => {
    const d: Doc = {
      version: 1,
      meta: {},
      parts: [{ kind: 'chapter', id: 'p', blocks: [{ kind: 'paragraph', id: 'p', role: 'body', content: txt('正文') }], footnotes: [{ id: 'n', content: txt('脚注文字') }] }],
    }
    const spec = resolveLayout(BASE, ['正文', '脚注'])
    const items = [
      { id: 'p', part: '正文' as const, tag: 'p', inner: '正文', texts: [{ id: 'p', text: '正文' }] },
      { id: 'n', part: '脚注' as const, tag: 'p', inner: '脚注文字', texts: [{ id: 'n', text: '脚注文字' }], foot: true as const },
    ]
    const fs = spec.footnote!
    const line = (text: string, runs: Run[], baseline: number): Line => ({
      page: 1,
      baseline,
      x0: Math.min(...runs.filter((r) => !r.space).map((r) => r.x0)),
      x1: Math.max(...runs.filter((r) => !r.space).map((r) => r.x1)),
      size: fs.size,
      font: 'SimSun',
      text,
      runs,
    })
    const pages = (footText: string): PageLines[] => [{
      page: 1,
      width: 595.28,
      height: 841.89,
      rules: [{ x0: spec.left, x1: spec.left + fs.rule.length, top: 700, thickness: fs.rule.thickness, how: 'fill' }],
      lines: [
        line('正文', [{ text: '正文', x0: spec.left, x1: spec.left + 20, baseline: 100, size: spec.styles.get('正文')!.size, font: 'SimSun' }], 100),
        line(`① ${footText}`, [
          { text: '①', x0: spec.left, x1: spec.left + 9, baseline: 740, size: fs.num.size, font: 'SimSun' },
          { text: ' ', x0: spec.left + 9, x1: spec.left + 78, baseline: 740, size: fs.num.size, font: 'SimSun', space: true },
          { text: footText, x0: spec.left + 78, x1: spec.left + 120, baseline: 740, size: fs.size, font: 'SimSun' },
        ], 740),
      ],
    }]
    const good = alignBody(items, pages('脚注文字'), [], spec)
    expect(sameText(d, items, good)).toBe(true)
    expect(good.unmatched).toEqual([])
    expect(good.missing).toEqual([])

    const bad = alignBody(items, pages('脚注文'), [], spec)
    expect(sameText(d, items, bad)).toBe(false)
    expect(bad.missing).toEqual(['n'])
  })
  it('段落按字数拆开：没关的行内标签在拆点关上再打开，标记不算字', () => {
    const html = '甲乙<i>丙丁</i><sup class="fnm" data-fn="n">①</sup>戊'
    expect(splitInner(html, [{ off: 3, refs: 0 }])).toBe('<div class="fn-j">甲乙<i>丙</i></div><div class="fn-c"><i>丁</i><sup class="fnm" data-fn="n">①</sup>戊</div>')
    // 标记在拆点之前：留在前一段
    expect(splitInner(html, [{ off: 4, refs: 1 }])).toBe('<div class="fn-j">甲乙<i>丙丁</i><sup class="fnm" data-fn="n">①</sup></div><div class="fn-c">戊</div>')
  })
  it('脚注排成部分末尾的 foot 项（按标记的先后），正文里只留标记', () => {
    const d: Doc = {
      version: 1,
      meta: {},
      parts: [
        {
          kind: 'chapter',
          id: 'p',
          blocks: [{ kind: 'paragraph', id: 'p', role: 'body', content: [...txt('正文'), { t: 'fnref', note: 'b' }, ...txt('再'), { t: 'fnref', note: 'a' }] }],
          footnotes: [
            { id: 'a', content: txt('脚注甲') },
            { id: 'b', content: txt('脚注乙') },
          ],
        },
      ],
    }
    expect(partsUsed(d)).toContain('脚注')
    const spec = resolveLayout(BASE, partsUsed(d))
    expect(spec.footnote).toMatchObject({ format: '①', restart: 'page' })
    const items = buildFlow(d, spec, RENDERERS, inlineHtml)
    expect(items.map((i) => [i.id, i.part, !!i.foot])).toEqual([
      ['p', '正文', false],
      ['b', '脚注', true],
      ['a', '脚注', true],
    ])
    expect(items[0]!.inner).toBe('正文<sup class="fnm" data-fn="b"></sup>再<sup class="fnm" data-fn="a"></sup>')
  })
})
