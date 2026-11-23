// P15 第 6 类回归：交了范文（或规范本身是排好的模板），范文实测本该量得出的位置却落到通行做法、还说“规范没写”。
// 开发集最后一次全跑（v3-final-ds-20261120-1532）一所学校的范文是 LaTeX 模板排的（章标题“1 一个 Chapter”、正文仿宋），
// 内置参照档案认不出它的章标题，整本正文都没认成正文，左右边距一项没量出来；成品右边距落到通行做法的 20 毫米（范文 25 毫米），
// 自查把它记成“规范没写、按通行做法排”。现在：
// 1. 认不出正文时按版面量版心左右边界（字数最多的字号的满行左右端），左右对调（对称页边距）的不量；量出来的数列进复核，不算通过；
// 2. 交了范文或规范是模板时，范文实测本该量得出的位置上的通行做法列进“需要你复核”，不叫“规范没写”。
// 不调模型，不用真实学校的文件。

import { beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type FormatItem, type PageLines, type Profile } from '../src/engine.ts'
import { FRAME_MEASURED, measureFrame, measureSample, sampleItems } from '../src/formatting.ts'
import { classify } from '../src/honest.ts'

let e: Engine
beforeAll(async () => {
  e = await engine()
})

const W = 595.28
/** 一页正文：n 行 12 磅字，左端 left（每段首行缩进两字），右端 right（有一行悬挂的标点多出 7.6 磅，段末行短）。 */
function page(n: number, no: number, left: number, right: number): PageLines {
  const lines = Array.from({ length: n }, (_, i) => {
    const first = i % 5 === 0
    const last = i % 5 === 4
    const x0 = first ? left + 24 : left
    const x1 = last ? left + 200 : i === 2 ? right + 7.6 : right
    return { page: no, baseline: 100 + i * 23.4, x0, x1, size: 12, font: 'FangSong', text: '这是范文的一行正文文字用来量版心'.repeat(2), runs: [] }
  })
  // 页眉、页码（小字，不算正文）
  lines.push({ page: no, baseline: 60, x0: left, x1: right, size: 9, font: 'SimSun', text: '某某大学硕士学位论文', runs: [] })
  lines.push({ page: no, baseline: 790, x0: 290, x1: 300, size: 9, font: 'Times', text: String(no), runs: [] })
  return { page: no, width: W, height: 841.89, lines } as unknown as PageLines
}

describe('第 6 类：认不出范文正文时按版面量版心左右边界', () => {
  it('满行左右端：首行缩进、段末短行、零星悬挂的标点都不算', () => {
    const pages = Array.from({ length: 6 }, (_, k) => page(20, k + 1, 70.87, 524.41))
    const f = measureFrame(pages, W)!
    expect(f).toBeDefined()
    expect(f.left).toBeCloseTo(70.9, 1)
    expect(f.right).toBeCloseTo(W - 524.41, 1)
    expect(f.size).toBe(12)
  })
  it('奇偶页左右对调（对称页边距）：合在一起量出来的是两边外沿，不量（交给复核）', () => {
    const pages = Array.from({ length: 8 }, (_, k) => (k % 2 ? page(20, k + 1, 56.7, 510.2) : page(20, k + 1, 85.04, 538.58)))
    expect(measureFrame(pages, W)).toBeUndefined()
  })
  it('只有几页、几行：不量', () => {
    expect(measureFrame([page(20, 1, 70.87, 524.41), page(20, 2, 70.87, 524.41)], W)).toBeUndefined()
  })
  it('参照档案认不出正文：sampleItems 用版面量的左右边距，出处写明是估的；认得出正文时照旧用正文量的', () => {
    const pages = Array.from({ length: 6 }, (_, k) => page(20, k + 1, 70.87, 524.41))
    // 认行的结果里一行正文都没有（参照档案认不出）
    const none = pages.map((p) => ({ page: p.page, width: p.width, height: p.height, lines: p.lines.map((l) => ({ baseline: l.baseline, size: l.size, bold: false, line: { font: l.font }, x0: l.x0, x1: l.x1 })) }))
    const s = measureSample(e, pages, none as never, [])
    expect(s.frame).toBeDefined()
    const items = sampleItems(s)
    const right = items.find((x) => x.id === 'page.margin-right')!
    expect(right.value).toBeCloseTo(W - 524.41, 1)
    expect(right.source.kind).toBe('sample')
    expect(right.source.kind === 'sample' && right.source.measured.startsWith(FRAME_MEASURED)).toBe(true)
    // 认得出正文：不另量版面
    const s2 = { ...s, parts: { ...s.parts, 正文: { lines: 100, size: 12, left: 80, right: 60 } }, frame: undefined }
    const items2 = sampleItems(s2)
    expect(items2.find((x) => x.id === 'page.margin-right')!.value).toBe(60)
    expect(items2.find((x) => x.id === 'page.margin-right')!.source.kind === 'sample' && !(items2.find((x) => x.id === 'page.margin-right')!.source as { measured: string }).measured.startsWith(FRAME_MEASURED)).toBe(true)
  })
})

describe('第 6 类：交了范文、规范是模板时，范文实测量得出的位置上的通行做法不叫“规范没写”', () => {
  const item = (id: string, kind: 'spec' | 'default' | 'sample' | 'template', extra: Partial<FormatItem> = {}): FormatItem => ({
    id, part: '页边距', prop: '右边距', value: 20, unit: '毫米', say: '右边距 2 厘米',
    source: kind === 'spec' ? { kind: 'spec', ref: { file: 'spec.pdf', clause: '[1]', quote: 'q' } }
      : kind === 'template' ? { kind: 'sample', ref: { file: 'spec.pdf', page: 3 }, measured: '规范第 3 页第 2 行' }
      : kind === 'sample' ? { kind: 'sample', measured: '范文正文右边界' }
      : { kind: 'default', why: '通行做法' },
    ...extra,
  }) as FormatItem
  const res = (id: string) => ({ id, part: '页边距', prop: '右边距', say: '', status: 'pass' })
  const report = (ids: string[]) => ({ items: ids.map(res), summary: { pass: ids.length, fail: 0, unmeasured: 0 } }) as never

  it('交了范文：右边距、正文字号这类落到通行做法的列进复核；范文量不出的（正文段前）照旧是“规范没写”', () => {
    const profile = { id: 'p', name: 'p', items: [item('mr', 'default'), item('bs', 'default', { part: '正文', prop: '字号', value: '小四', unit: '字号名' }), item('sb', 'default', { part: '正文', prop: '段前', value: 0, unit: '磅' })] } as unknown as Profile
    const h = classify({ profile, report: report(['mr', 'bs', 'sb']), use: { typeset: { ids: ['mr', 'bs', 'sb'] } }, record: { sample: 'sample.pdf' } })
    expect(h.defaultIds).toEqual(['sb'])
    expect(h.review.map((x) => x.id).sort()).toEqual(['bs', 'mr'])
    expect(h.review.find((x) => x.id === 'mr')!.why).toMatch(/交了范文.*没从上面量出/)
    expect(h.passIds).toEqual([])
  })
  it('没交范文、规范也不是模板：照旧是“规范没写”', () => {
    const profile = { id: 'p', name: 'p', items: [item('mr', 'default')] } as unknown as Profile
    const h = classify({ profile, report: report(['mr']), use: { typeset: { ids: ['mr'] } } })
    expect(h.defaultIds).toEqual(['mr'])
    expect(h.review).toEqual([])
  })
  it('规范是模板（子 agent 量过规范文件本身，交了带 ref 的 sample 项）：同样列进复核', () => {
    const profile = { id: 'p', name: 'p', items: [item('mr', 'default'), item('tf', 'template', { part: '目录', prop: '字号', value: 16, unit: '磅' })] } as unknown as Profile
    const h = classify({ profile, report: report(['mr', 'tf']), use: { typeset: { ids: ['mr', 'tf'] } } })
    expect(h.defaultIds).toEqual([])
    expect(h.review.find((x) => x.id === 'mr')!.why).toMatch(/交了规范模板/)
  })
  it('同一位置有规范项、范文项的：通行做法那条不出现（它让位了），范文量的照旧能通过', () => {
    const profile = { id: 'p', name: 'p', items: [item('ms', 'sample', { value: 70.9, unit: '磅' })] } as unknown as Profile
    const h = classify({ profile, report: report(['ms']), use: { typeset: { ids: ['ms'] } }, record: { sample: 'sample.pdf' } })
    expect(h.passIds).toEqual(['ms'])
  })
  it('认不出正文时按版面量的版心边界：排了、量了、对上了也不算通过，列进复核', () => {
    const profile = { id: 'p', name: 'p', items: [item('mf', 'sample', { value: 70.9, unit: '磅', source: { kind: 'sample', measured: `${FRAME_MEASURED}右边界（没认出正文，按 12 磅字的满行右端量，12 页）` } } as never)] } as unknown as Profile
    const h = classify({ profile, report: report(['mf']), use: { typeset: { ids: ['mf'] } }, record: { sample: 'sample.pdf' } })
    expect(h.passIds).toEqual([])
    expect(h.review.find((x) => x.id === 'mf')!.why).toMatch(/正文没认出来/)
  })
})
