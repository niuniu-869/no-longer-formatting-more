// 表、图、列表、参考文献：不开浏览器的部分。对照表的拆格和重复表头、列宽估算、图片尺寸、档案解析。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Doc, Table } from '../src/model.ts'
import type { Line, PageLines, Run } from '../src/measure/index.ts'
import { findItem, validateProfile } from '../src/profile.ts'
import { zjuGraduate } from '../src/profiles/index.ts'
import { alignFlow, splitRow } from '../src/render/align.ts'
import { fitImage, intrinsicSize } from '../src/render/blocks/figure.ts'
import { RENDERERS, sampleBlock } from '../src/render/blocks/index.ts'
import { autoWidths } from '../src/render/blocks/table.ts'
import { buildFlow } from '../src/render/flow.ts'
import { partsUsed } from '../src/render/index.ts'
import { inlineHtml } from '../src/render/inline.ts'
import { resolveLayout } from '../src/render/layout.ts'
import { png } from './helpers/tex2doc.ts'
import { testProfile } from './helpers/test-profile.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const run = (text: string, x0: number): Run => ({ text, x0, x1: x0 + text.length * 10, baseline: 0, size: 10, font: 'SimSun' })
/** 一行：几个片段（每格一段），按 x 排开。 */
const line = (page: number, baseline: number, ...parts: string[]): Line => {
  const runs = parts.map((t, i) => ({ ...run(t, 100 + i * 120), baseline }))
  return { page, baseline, x0: 100, x1: runs.at(-1)!.x1, size: 10, font: 'SimSun', text: parts.join(' '), runs }
}
const pages = (...ls: Line[]): PageLines[] => {
  const n = Math.max(...ls.map((l) => l.page))
  return Array.from({ length: n }, (_, i) => ({ page: i + 1, width: 595, height: 842, lines: ls.filter((l) => l.page === i + 1) }))
}

describe('splitRow：一行文字按格拆开', () => {
  it('每格扣掉剩下文字的开头，可以为空', () => {
    expect(splitRow('分馆12000馆藏较多2022年', ['分馆1', '2000', '馆藏较多，开放', '2022年3月'])).toEqual([3, 4, 4, 5])
    expect(splitRow('开放', ['', '', '开放', ''])).toEqual([0, 0, 2, 0])
    expect(splitRow('abc', ['ab', 'x'])).toBeUndefined()
  })

  it('有歧义时按片段边界拆', () => {
    // “abc|空|d” 和 “ab|c|d” 文字上都行，按片段边界选
    expect(splitRow('abcd', ['abc', 'c', 'd'], new Set([2, 4]))).toEqual([2, 1, 1])
    expect(splitRow('abcd', ['abc', 'c', 'd'], new Set([3, 4]))).toEqual([3, 0, 1])
    // 片段之间有空当（两个格子的分界）：先不让一格的字跨过它。“10”“11”两格的首字“1”“1”分在两个片段里，
    // 不能让“11”一格把两个“1”都拿走
    expect(splitRow('1111', ['10', '11', '12', '13'], new Set([1, 2, 3, 4]))).toEqual([1, 2, 1, 0])
    expect(splitRow('1111', ['10', '11', '12', '13'], new Set([1, 2, 3, 4]), new Set([1, 2, 3]))).toEqual([1, 1, 1, 1])
    // 跨不过空当就拆不开时，照常拆（格子里字距拉得很大）
    expect(splitRow('ab', ['ab'], new Set([1, 2]), new Set([1]))).toEqual([2])
  })
})

describe('alignFlow：表格', () => {
  const doc: Doc = {
    version: 1,
    meta: {},
    parts: [
      {
        kind: 'chapter',
        id: 'p',
        footnotes: [],
        blocks: [
          { kind: 'paragraph', id: 'p', role: 'body', content: [{ t: 'text', text: '正文一段。' }] },
          {
            kind: 'table',
            id: 't',
            caption: { id: 'tc', content: [{ t: 'text', text: '表 1.1：名字' }] },
            rows: [
              [{ content: [{ t: 'text', text: '项目' }] }, { content: [{ t: 'text', text: '说明' }] }],
              [{ content: [{ t: 'text', text: '甲' }] }, { content: [{ t: 'text', text: '第一行很长折成两行' }] }],
              [{ content: [{ t: 'text', text: '乙乙乙乙' }] }, { content: [] }],
              [{ content: [{ t: 'text', text: '丙' }] }, { content: [{ t: 'text', text: '三' }] }],
            ],
            headerRows: 1,
            notes: [{ id: 'ts', role: 'source', content: [{ t: 'text', text: '资料来源：作者。' }] }],
          },
        ],
      },
    ],
  }
  const spec = resolveLayout(BASE, partsUsed(doc))
  const items = buildFlow(doc, spec, RENDERERS, inlineHtml)

  it('一行横跨几格、格子各自折行、空格子、跨页重复表头', () => {
    const al = alignFlow(
      items,
      pages(
        line(1, 100, '正文一段。'),
        line(1, 140, '表 1.1：名字'),
        line(1, 160, '项目', '说明'),
        line(1, 176, '甲', '第一行很长'),
        line(1, 192, '折成两行'),
        line(2, 90, '项目', '说明'), // 重复的表头
        line(2, 106, '乙乙', ''),
        line(2, 122, '乙乙'),
        line(2, 138, '丙', '三'),
        line(2, 160, '资料来源：作者。'),
      ),
    )
    expect(al.unmatched).toEqual([])
    expect(al.missing).toEqual([])
    expect(al.ok).toBe(true)
    expect(al.repeats).toEqual([{ page: 2, baseline: 90, text: '项目 说明' }])
    const t = al.entries.find((e) => e.id === 't')!
    expect(t.part).toBe('表内文字')
    expect(t.segments.map((s) => [s.page, s.baselines])).toEqual([
      [1, [160, 176, 192]],
      [2, [90, 106, 122, 138]],
    ])
  })

  it('没有重复表头也能对上；文字变了就对不上', () => {
    const ok = alignFlow(items, pages(line(1, 100, '正文一段。'), line(1, 140, '表 1.1：名字'), line(1, 160, '项目', '说明'), line(1, 176, '甲', '第一行很长'), line(2, 90, '折成两行'), line(2, 106, '乙乙乙乙'), line(2, 122, '丙', '三'), line(2, 160, '资料来源：作者。')))
    expect(ok.ok).toBe(true)
    expect(ok.repeats).toEqual([])
    const bad = alignFlow(items, pages(line(1, 100, '正文一段。'), line(1, 140, '表 1.1：名字'), line(1, 160, '项目', '说明'), line(1, 176, '甲', '第一行改了')))
    expect(bad.ok).toBe(false)
    expect(bad.unmatched.map((u) => u.text)).toEqual(['甲 第一行改了'])
  })

  it('跨行的格子：PDF 的一行里有上面跨下来的格子的字，也有下一行格子的字', () => {
    // 进度表那样：首格、末格各跨 3 行，中间一格跨 4 列；第二行是 4 个学期，第三行是周次
    const tx = (text: string, more: object = {}) => ({ content: [{ t: 'text' as const, text }], ...more })
    const d: Doc = {
      version: 1,
      meta: {},
      parts: [{ kind: 'chapter', id: 'p', footnotes: [], blocks: [{
        kind: 'table', id: 't', headerRows: 0, notes: [],
        rows: [
          [tx('工作内容各阶段', { rowspan: 3 }), tx('进度', { colspan: 4 }), tx('完成情况', { rowspan: 3 })],
          [tx('秋'), tx('冬'), tx('春'), tx('夏')],
          [tx('1'), tx('2'), tx('3'), tx('4')],
          [tx('选题'), tx(''), tx(''), tx(''), tx(''), tx('')],
        ],
      }] }],
    }
    const its = buildFlow(d, resolveLayout(BASE, partsUsed(d)), RENDERERS, inlineHtml)
    const al = alignFlow(its, pages(line(1, 100, '工作内容', '进度', '完成'), line(1, 116, '各阶段', '秋', '冬', '春', '夏', '情况'), line(1, 132, '1', '2', '3', '4'), line(1, 148, '选题')))
    expect(al.unmatched).toEqual([])
    expect(al.missing).toEqual([])
    expect(al.entries.find((e) => e.id === 't')!.segments[0]!.baselines).toEqual([100, 116, 132, 148])
  })

  it('跨行的格子字排在第一行（顶端对齐）：先按这一行的格子拆，下面几行的格子不顶这一行的字', () => {
    const tx = (text: string, more: object = {}) => ({ content: [{ t: 'text' as const, text }], ...more })
    const d: Doc = {
      version: 1,
      meta: {},
      parts: [{ kind: 'chapter', id: 'p', footnotes: [], blocks: [{
        kind: 'table', id: 't', headerRows: 0, notes: [],
        rows: [
          [tx('100'), tx('100'), tx('-'), tx('4'), tx('±0.1', { rowspan: 3 }), tx('10')],
          [tx('200'), tx('150'), tx('20'), tx('6'), tx('50')],
          [tx('400'), tx('-'), tx('40'), tx('15'), tx('100')],
        ],
      }] }],
    }
    const its = buildFlow(d, resolveLayout(BASE, partsUsed(d)), RENDERERS, inlineHtml)
    const al = alignFlow(its, pages(line(1, 100, '100', '100', '-', '4', '±0.1', '10'), line(1, 116, '200', '150', '20', '6', '50'), line(1, 132, '400', '-', '40', '15', '100')))
    expect(al.unmatched).toEqual([])
    expect(al.missing).toEqual([])
  })
})

describe('alignFlow：排不出来的字', () => {
  it('PDF 里取出来是 U+0000 的字顶原文的一个字，记进 notdef，后面照常对上', () => {
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [{ kind: 'chapter', id: 'c', footnotes: [], blocks: [
        { kind: 'paragraph', id: 'p1', role: 'body', content: [{ t: 'text', text: '行距 1\uf0ce1.5，即×.×.×' }] },
        { kind: 'paragraph', id: 'p2', role: 'body', content: [{ t: 'text', text: '后面的正文。' }] },
      ] }],
    }
    const items = buildFlow(doc, resolveLayout(BASE, partsUsed(doc)), RENDERERS, inlineHtml)
    const al = alignFlow(items, pages(line(1, 100, '行距 1\u00001.5，即'), line(1, 116, '×.×.×'), line(1, 132, '后面的正文。')))
    expect(al.unmatched).toEqual([])
    expect(al.missing).toEqual([])
    expect(al.notdef).toEqual([{ id: 'p1', char: '\uf0ce', page: 1, baseline: 100 }])
    expect(al.ok).toBe(false)
    expect(al.entries.find((e) => e.id === 'p2')!.segments[0]!.baselines).toEqual([132])
  })
})

describe('alignFlow：图片按顺序对应', () => {
  it('图的“基线”是上沿和下沿；PDF 里少了图就记下来', () => {
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [{ kind: 'chapter', id: 'f', footnotes: [], blocks: [{ kind: 'figure', id: 'f', image: { src: 'data:x', width: 100, height: 50 }, caption: { id: 'fc', content: [{ t: 'text', text: '图 1.1：图' }] }, notes: [] }] }],
    }
    const items = buildFlow(doc, resolveLayout(BASE, partsUsed(doc)), RENDERERS, inlineHtml)
    expect(items.map((i) => [i.id, i.part, !!i.box])).toEqual([
      ['f', '图', true],
      ['fc', '图题', false],
    ])
    const ps = pages(line(1, 300, '图 1.1：图'))
    const al = alignFlow(items, ps, [{ page: 1, top: 150, bottom: 200, x0: 250, x1: 350 }])
    expect(al.ok).toBe(true)
    expect(al.entries[0]!.segments).toEqual([{ page: 1, baselines: [150, 200], x0: 250, x1: 350 }])
    expect(alignFlow(items, ps, []).missingBoxes).toEqual(['f'])
  })
})

describe('列宽', () => {
  const t = (rows: string[][]): Table => ({ kind: 'table', id: 't', rows: rows.map((r) => r.map((x) => ({ content: [{ t: 'text', text: x }] }))), headerRows: 1, notes: [] })
  it('放得下就按各列不折行的宽度', () => {
    const w = autoWidths(t([['项目', '年份'], ['分馆一', '2000']]), 10, 400)!
    expect(w[0]!).toBeGreaterThan(w[1]!)
    expect(w.reduce((a, x) => a + x, 0)).toBeLessThan(400)
  })
  it('放不下时短列不折行，长列分剩下的', () => {
    const long = '很长的说明文字'.repeat(20)
    const w = autoWidths(t([['环节', '说明', '功能'], ['战略分析', long, long]]), 10, 400)!
    expect(w.reduce((a, x) => a + x, 0)).toBeCloseTo(400, 6)
    expect(w[0]!).toBeGreaterThanOrEqual(40) // “战略分析”四个字不折行
    expect(w[1]!).toBeCloseTo(w[2]!, 6)
  })
})

describe('图片尺寸', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-unit-'))
  it.skipIf(!HAS_BASE)(baseTitle('从 PNG 文件头读像素尺寸；按原比例缩进版心'), () => {
    const f = path.join(dir, 'a.png')
    fs.writeFileSync(f, png(1200, 300, () => 128))
    expect(intrinsicSize(f)).toEqual({ width: 1200, height: 300, dpi: 96 })
    const spec = resolveLayout(BASE, ['正文', '图'])
    const s = fitImage({ kind: 'figure', id: 'f', image: { src: f }, notes: [] }, spec)
    // 1200 像素 96 dpi = 900 磅，缩到版心宽（A4 宽 595.28 减左右各 90），比例不变
    expect(s.width).toBeCloseTo(spec.paper.width - 180, 6)
    expect(s.width / s.height).toBeCloseTo(4, 9)
    const small = fitImage({ kind: 'figure', id: 'f', image: { src: f, width: 200, height: 100 }, notes: [] }, spec)
    expect(small).toEqual({ width: 200, height: 100 })
    fs.rmSync(dir, { recursive: true, force: true })
  })
})

describe('档案：表、图、参考文献', () => {
  it.skipIf(!HAS_BASE)(baseTitle('两份档案都过校验，排版器解得出线、悬挂缩进、图的先后'), () => {
    expect(validateProfile(BASE)).toEqual([])
    expect(validateProfile(testProfile)).toEqual([])
    const parts = ['表题', '表内文字', '表注', '图', '图注', '图题', '参考文献'] as const
    const x = resolveLayout(BASE, [...parts])
    // 线的粗细从档案读（档案的值由 C 从范文重量）；表体分隔线是 slot divider 的两项
    const w = (level: number) => findItem(BASE, '表格', '线型', { level })!.value
    const div = { thickness: findItem(BASE, '表格', '线型', { slot: 'divider' })!.value, top: findItem(BASE, '表格', '位置', { slot: 'divider' })!.value }
    expect(x.table).toEqual({ rules: { top: w(1), mid: w(2), bottom: w(3) }, headerBold: true, divider: div })
    expect(x.figure).toEqual({ captionAbove: false, notesBeforeCaption: true })
    expect(x.styles.get('参考文献')).toMatchObject({ size: 10.5, pitch: findItem(BASE, '参考文献', '行距')!.value, hang: 22, labelGap: findItem(BASE, '参考文献', '分隔符')!.value, latin: 'Times New Roman' })
    expect(x.styles.get('图')).toMatchObject({ box: true })
    const t = resolveLayout(testProfile, [...parts])
    // 档案没写分隔线：粗细同栏目线，贴着行框下沿
    expect(t.table).toEqual({ rules: { top: 1.2, mid: 0.4, bottom: 0.8 }, headerBold: false, divider: { thickness: 0.4 } })
    expect(t.figure).toEqual({ captionAbove: false, notesBeforeCaption: false })
  })

  it('每个部位都有校准样本，样本只排出这一个部位', () => {
    const parts = ['正文', '表题', '表内文字', '表注', '图', '图注', '图题', '参考文献'] as const
    const spec = resolveLayout(BASE, [...parts])
    for (const p of parts) {
      const b = sampleBlock(p, 'x', false)
      const doc: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'x', blocks: [b], footnotes: [] }] }
      const items = buildFlow(doc, spec, RENDERERS, inlineHtml)
      expect(items.map((i) => [i.id, i.part])).toEqual([['x', p]])
    }
  })

  it('表的单位排成表名和表之间单独的一项（部位“表格”），续表不重复', () => {
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [{ kind: 'chapter', id: 't', footnotes: [], blocks: [{ kind: 'table', id: 't', caption: { id: 'c', content: [{ t: 'text', text: '表 1.1：表' }] }, unit: { id: 'u', content: [{ t: 'text', text: '单位：元' }] }, rows: [[{ content: [{ t: 'text', text: '甲' }] }]], headerRows: 0, notes: [] }] }],
    }
    expect(partsUsed(doc)).toContain('表格')
    const items = buildFlow(doc, resolveLayout(BASE, partsUsed(doc)), RENDERERS, inlineHtml)
    expect(items.map((i) => [i.id, i.part])).toEqual([['c', '表题'], ['u', '表格'], ['t', '表内文字']])
    expect(items[1]!.texts).toEqual([{ id: 'u', text: '单位：元' }])
  })

  it('带单位行的跨页表仍标记为续表', () => {
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [{ kind: 'chapter', id: 'p-unit-cont', footnotes: [], blocks: [{ kind: 'table', id: 't-unit-cont', caption: { id: 'c', content: [{ t: 'text', text: '表 1.1：带单位的表' }] }, unit: { id: 'u', content: [{ t: 'text', text: '单位：元' }] }, rows: [[{ content: [{ t: 'text', text: '项目' }] }], [{ content: [{ t: 'text', text: '甲' }] }]], headerRows: 1, notes: [] }] }],
    }
    const items = buildFlow(doc, resolveLayout(zjuGraduate, partsUsed(doc)), RENDERERS, inlineHtml)
    expect(items.find((x) => x.id === 't-unit-cont')?.cls).toContain('nlfm-cont')
  })
})
