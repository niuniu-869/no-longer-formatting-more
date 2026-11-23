// 回归：不带对照表查时认出表的单位行（表名下面、表的上线之上，靠右、以“单位”开头的短行），
// 不把“表名到单位行”当成“表名到表”。“只帮我查”走的就是不带对照表这条路。合成文字全是占位符。

import { describe, expect, it } from 'vitest'
import { checkPages } from '../src/check/index.ts'
import { groupLines, type PageLines, type Rule, type Run } from '../src/measure/index.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const W = 595.276
const H = 841.89
const LEFT = 90
const RIGHT = W - 90
const CENTER = (LEFT + RIGHT) / 2
const target = (id: string) => (BASE.items.find((x) => x.id === id)!.check as { target: number }).target
const TEXT = '合成正文占位文字合成正文占位文字合成正文占位文字'

const body = (y: number, x0 = LEFT, x1 = RIGHT): Run => ({ text: TEXT, x0, x1, baseline: y, size: 12, font: 'SimSun' })
const caption = (y: number, n: string): Run[] => [
  { text: '表 ', x0: CENTER - 48, x1: CENTER - 36, baseline: y, size: 12, font: 'SimSun' },
  { text: n, x0: CENTER - 36, x1: CENTER - 18, baseline: y, size: 12, font: 'TimesNewRomanPS-BoldMT', bold: true },
  { text: ' 合成的表格', x0: CENTER - 18, x1: CENTER + 48, baseline: y, size: 12, font: 'SimSun' },
]
const cells = (y: number): Run[] => [
  { text: '合成单元格', x0: 96, x1: 148.5, baseline: y, size: 10.5, font: 'SimSun' },
  { text: '合成单元格', x0: 300, x1: 352.5, baseline: y, size: 10.5, font: 'SimSun' },
]
const rule = (top: number): Rule => ({ x0: LEFT, x1: RIGHT, top, thickness: 0.5, how: 'stroke' })

/** 一页：章标题、正文、一张带单位行的表、正文、一张不带单位行的表、正文。数值按基线档案。 */
function page(): PageLines {
  // 一章的开头（认块要靠章标题认出“正文”这一部分）
  const runs: Run[] = [{ text: '第一章 合成标题', x0: CENTER - 45, x1: CENTER + 45, baseline: target('h1.position'), size: 15, font: 'SimHei', bold: true }]
  const rules: Rule[] = []
  let y = target('h1.position') + 2 * 23.4
  const table = (n: string, unit: boolean) => {
    const cap = y + target('gap.body-tcap')
    runs.push(...caption(cap, n))
    let first = cap + target('gap.tcap-table')
    if (unit) {
      const u = cap + target('gap.tcap-tunit')
      runs.push({ text: '单位：万元', x0: RIGHT - 52.5, x1: RIGHT, baseline: u, size: 10.5, font: 'SimSun' })
      first = u + target('gap.tunit-table')
    }
    rules.push(rule(first - 12))
    for (let i = 0; i < 3; i++) runs.push(...cells(first + i * target('table.pitch')))
    const last = first + 2 * target('table.pitch')
    rules.push(rule(first + 4), rule(last + 4))
    y = last + 30
    runs.push(body(y, LEFT + 24), body((y += 23.4)), body((y += 23.4), LEFT, LEFT + 200))
  }
  runs.push(body(y, LEFT + 24), body((y += 23.4)), body((y += 23.4), LEFT, LEFT + 200))
  table('1.1', true)
  table('1.2', false)
  return { page: 1, width: W, height: H, lines: groupLines(1, runs), rules, images: [] }
}

describe('回归：不带对照表时认出表的单位行', () => {
  it.skipIf(!HAS_BASE)(baseTitle('表名到单位行、单位行到表各量一处，表名到表只量不带单位行的那张'), () => {
    const r = checkPages([page()], BASE)
    const get = (id: string) => r.items.find((x) => x.id === id)!
    expect(get('gap.tcap-table')).toMatchObject({ status: 'pass', samples: 1 })
    expect(get('gap.tcap-tunit')).toMatchObject({ status: 'pass', samples: 1 })
    expect(get('gap.tunit-table')).toMatchObject({ status: 'pass', samples: 1 })
    expect(get('table.unit-align')).toMatchObject({ status: 'pass', samples: 1 })
  })
})
