// 页面级、部分级的纯逻辑：页码写法、插空白页的规则、档案里的“奇偶”写法、英文编号换算、附录降级、认目录行。
// 不起浏览器。

import { describe, expect, it } from 'vitest'
import type { Line } from '../src/measure/index.ts'
import type { Heading, Part } from '../src/model.ts'

import type { Profile } from '../src/profile.ts'
import { ProfileUnusableError } from '../src/render/layout.ts'
import { concatGroups, type GroupLayout, sequenceGroup } from '../src/render/page/plan.ts'
import { formatPageNumber, parsePairs, resolveFurniture, toRoman } from '../src/render/page/style.ts'
import { cnNumber, enLabel, shiftAppendix, tocHeadings } from '../src/render/parts/plan.ts'
import { dotCount, dotsFor, matchGenerated } from '../src/render/parts/toc.ts'
import { shouldFallbackEnglishToc } from '../src/render/typeset.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
describe('页码写法', () => {
  it('罗马数字', () => {
    expect([1, 2, 3, 4, 5, 8, 9, 14, 40, 49, 90, 1994].map(toRoman)).toEqual(['I', 'II', 'III', 'IV', 'V', 'VIII', 'IX', 'XIV', 'XL', 'XLIX', 'XC', 'MCMXCIV'])
    expect(() => toRoman(0)).toThrow()
    expect(formatPageNumber(4, 'upper-roman')).toBe('IV')
    expect(formatPageNumber(4, 'lower-roman')).toBe('iv')
    expect(formatPageNumber(12, 'arabic')).toBe('12')
  })

  it('档案里的“奇偶 / 前置正文”写法', () => {
    expect(parsePairs('odd:part,even:title', ['odd', 'even'], ['part', 'title', 'none'])).toEqual({ odd: 'part', even: 'title' })
    expect(parsePairs('odd:chapter', ['odd', 'even'], ['part', 'title', 'none'])).toBeUndefined()
    expect(parsePairs(3, ['odd'], ['part'])).toBeUndefined()
  })

  it.skipIf(!HAS_BASE)(baseTitle('基线档案：页眉奇数页写部分名、偶数页写论文题目；前置部分大写罗马、正文阿拉伯；页眉线取范文实测'), () => {
    const { furniture, warnings } = resolveFurniture(BASE)
    expect(warnings).toEqual([])
    expect(furniture.header).toMatchObject({ cjk: '宋体', latin: 'Times New Roman', size: 9, align: 'center', baseline: 52.1, odd: 'part', even: 'title', rule: { top: 55.56, thickness: 0.75, even: 0.5, overhang: 1.44 } })
    expect(furniture.pagenum).toMatchObject({ size: 9, align: 'center', baseline: 778.54, formats: { front: 'upper-roman', main: 'arabic' } })
  })

  it('页眉写了一半就报档案不可用，不瞎排', () => {
    const p: Profile = { ...BASE, items: BASE.items.filter((x) => !(x.part === '页眉' && x.prop === '位置')) }
    expect(() => resolveFurniture(p)).toThrow(ProfileUnusableError)
  })
})

describe('插空白页（章另起奇数页）', () => {
  const g = (pages: number, parts: [number, boolean][]): GroupLayout => ({ group: 'main', pages, parts: parts.map(([start, odd]) => ({ start, odd })) })

  it('部分落在偶数页时前面插一张空白页，空白页算前一部分、也编页码', () => {
    // 三章：1–3 页、4–5 页、6 页
    const s = sequenceGroup(g(6, [[1, true], [4, true], [6, true]]))
    expect(s.map((x) => [x.source ?? 0, x.seq, x.part])).toEqual([
      [1, 1, 0], [2, 2, 0], [3, 3, 0], [0, 4, 0],
      [4, 5, 1], [5, 6, 1],
      [6, 7, 2],
    ])
  })

  it('不要求奇数页的部分不插', () => {
    const s = sequenceGroup(g(3, [[1, true], [2, false]]))
    expect(s.map((x) => x.source)).toEqual([1, 2, 3])
  })

  it('两段接起来：后一段要从奇数页起而前一段是奇数页数时，前一段末尾补一张', () => {
    const front = sequenceGroup({ group: 'front', pages: 3, parts: [{ start: 1, odd: true }] })
    const main = sequenceGroup(g(2, [[1, true]]))
    const all = concatGroups([
      { layout: { group: 'front', pages: 3, parts: [{ start: 1, odd: true }] }, slots: front },
      { layout: g(2, [[1, true]]), slots: main },
    ])
    expect(all.map((x) => `${x.page}:${x.group}:${x.seq}:${x.source ?? '-'}`)).toEqual(['1:front:1:1', '2:front:2:2', '3:front:3:3', '4:front:4:-', '5:main:1:1', '6:main:2:2'])
  })
})

describe('部分', () => {
  const h = (id: string, level: Heading['level'], text: string, label?: string): Heading => ({ kind: 'heading', id, level, ...(label ? { label } : {}), content: [{ t: 'text', text }] })

  it('英文目录的编号：机械换算，不翻译', () => {
    expect(['第一章', '第十章', '第十二章', '第二十章', '附录 A', '附录B', '1.2', undefined].map(enLabel)).toEqual(['Chapter 1', 'Chapter 10', 'Chapter 12', 'Chapter 20', 'Appendix A', 'Appendix B', '1.2', undefined])
    expect(cnNumber('九十九')).toBe(99)
    expect(cnNumber('十十')).toBeUndefined()
  })

  it('附录下的小标题降到二级起；目录里附录列标题和小标题，致谢只列标题', () => {
    const app: Part = { kind: 'appendix', id: 'a', footnotes: [], blocks: [h('a', 1, '附录'), h('a1', 1, '甲', '附录 A'), h('a2', 2, '乙')] }
    const s = shiftAppendix(app)
    expect(s.blocks.map((b) => (b as Heading).level)).toEqual([1, 2, 3])
    expect(tocHeadings(s, 2).map((x) => x.id)).toEqual(['a', 'a1'])
    const ack: Part = { kind: 'acknowledgements', id: 'k', footnotes: [], blocks: [h('k', 1, '致谢'), h('k1', 2, '小节')] }
    expect(tocHeadings(ack, 3).map((x) => x.id)).toEqual(['k'])
  })

  it('英文目录没有任何英文题名时按已有中文条目排，避免输出空目录', () => {
    expect(shouldFallbackEnglishToc({
      zh: [{ id: 'h1', level: 1, text: '一、绪论' }],
      en: [{ id: 'h1', level: 1, text: '' }],
    })).toBe(true)
    expect(shouldFallbackEnglishToc({
      zh: [{ id: 'h1', level: 1, text: '一、绪论' }],
      en: [{ id: 'h1', level: 1, text: 'Introduction' }],
    })).toBe(false)
  })
})

describe('在 PDF 的行里认出目录条目', () => {
  const line = (page: number, baseline: number, text: string, runs: [string, number, number][] = []): Line =>
    ({ page, baseline, x0: runs[0]?.[1] ?? 90, x1: runs.at(-1)?.[2] ?? 500, size: 12, font: 'SimSun', text, runs: runs.map(([t, x0, x1]) => ({ text: t, x0, x1, baseline, size: 12, font: 'SimSun' })) }) as Line

  it('一条一行、折行的条目、对不上的行', () => {
    const gen = [
      { id: 'a', text: '第一章 绪论', page: '1' },
      { id: 'b', text: '1.1 一个很长很长的题名', page: '12' },
      { id: 'c', text: '1.2 找不到', page: '3' },
    ]
    const lines = [line(1, 100, '第一章 绪论 ......1'), line(1, 120, '多出来的行'), line(1, 140, '1.1 一个很长'), line(1, 160, '很长的题名 ....12')]
    const m = matchGenerated(gen, lines)
    expect(m.hits.map((x) => [x.id, x.lines.map((l) => l.baseline)])).toEqual([['a', [100]], ['b', [140, 160]]])
    expect(m.missing).toEqual(['c'])
    expect(m.rest.map((l) => l.text)).toEqual(['多出来的行'])
    expect(dotCount(m.hits[0]!, gen[0]!)).toBe(6)
    expect(dotCount(m.hits[1]!, gen[1]!)).toBe(4)
  })

  it('点的个数：按题名右端到页码左端的空，留 0.05 余量', () => {
    expect(dotsFor({ titleEnd: 100, pageX0: 130 }, 3)).toBe(9)
    expect(dotsFor({ titleEnd: 100, pageX0: 130.06 }, 3)).toBe(10)
    expect(dotsFor({ titleEnd: 100, pageX0: 99 }, 3)).toBe(0)
  })
})
