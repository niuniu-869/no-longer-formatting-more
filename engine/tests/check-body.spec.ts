import { describe, expect, it } from 'vitest'
import { checkPages } from '../src/check/index.ts'
import { groupLines, type PageLines } from '../src/measure/index.ts'
import type { FlowEntry } from '../src/measure/stats.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const W = 595.276
const H = 841.89
const LEFT = 90
const RIGHT = 505.276

function bodyPages(): { pages: PageLines[]; map: FlowEntry[] } {
  const lines: PageLines['lines'] = []
  const map: FlowEntry[] = []
  const add = (id: string, part: string, text: string, x0: number, x1: number, baseline: number, size: number, font = 'SimSun') => {
    const line = groupLines(1, [{ text, x0, x1, baseline, size, font }])[0]!
    lines.push(line)
    const e = map.find((x) => x.id === id) ?? (map.push({ id, part, segments: [{ page: 1, baselines: [], x0, x1 }] }), map.at(-1)!)
    e.segments[0]!.baselines.push(baseline)
  }
  add('body-1', '正文', '正文一行', LEFT, RIGHT, 88.1, 12)
  add('caption', '表题', '表 1.1：测试', 180, 415, 120, 12)
  add('unit', '表格', '单位：万元 RMB', 350, RIGHT, 131.04, 10.5)
  // 一张表在对照表里是一项（和排版器给的一样）：表头一行、表体两行；线是顶线、栏目线、一条分隔线、底线
  add('table', '表内文字', '项目', 100, 480, 151.02, 10.5)
  add('table', '表内文字', '第1行', 100, 480, 166.62, 10.5)
  add('table', '表内文字', '第2行', 100, 480, 182.22, 10.5)
  add('body-2', '正文', '正文第二行', LEFT, RIGHT, 200, 12)
  add('eq-1', '公式', '（1）', 495, 517.376, 231.56, 12)
  add('eq-2', '公式', '（2）', 495, 517.376, 262.76, 12)
  add('body-3', '正文', '正文第三行', LEFT, RIGHT, 294.07, 12)
  add('body-4', '正文', '正文第四行', LEFT, RIGHT, 700, 12)
  add('fn', '脚注', '①脚注文字', LEFT, 250, 744.46, 9)
  add('fn', '脚注', '脚注第二行', LEFT, 250, 761.26, 9)
  return {
    pages: [{
      page: 1,
      width: W,
      height: H,
      lines,
      rules: [
        { x0: LEFT, x1: RIGHT, top: 140, thickness: 0.5, how: 'fill' },
        { x0: LEFT, x1: RIGHT, top: 155.5, thickness: 0.5, how: 'fill' },
        { x0: LEFT, x1: 300, top: 171, thickness: 0.5, how: 'fill' },
        { x0: 300, x1: RIGHT, top: 171, thickness: 0.5, how: 'fill' },
        { x0: LEFT, x1: RIGHT, top: 186, thickness: 0.5, how: 'fill' },
        { x0: LEFT, x1: LEFT + 144, top: 729.58, thickness: 0.6, how: 'fill' },
      ],
      images: [
        { x0: 110, x1: 517.376, top: 215, bottom: 245, kind: 'form' },
        { x0: 110, x1: 517.376, top: 246, bottom: 276, kind: 'form' },
      ],
    }],
    map,
  }
}

const NEW_IDS = [
  'table.unit-size', 'table.unit-align', 'gap.tcap-tunit', 'gap.tunit-table', 'table.rule-divider',
  'eq.number', 'gap.body-eq', 'gap.eq-eq', 'gap.eq-body', 'fn.size', 'fn.pitch', 'fn.bottom', 'fn.rule', 'fn.rule-length',
]

describe('正文新增格式项的量法', () => {
  it.skipIf(!HAS_BASE)(baseTitle('带对照表的合成单位行、分隔线、公式和脚注全部通过'), () => {
    const { pages, map } = bodyPages()
    const report = checkPages(pages, BASE, { map })
    for (const id of NEW_IDS) expect(report.items.find((x) => x.id === id), id).toMatchObject({ status: 'pass' })
    // 分隔线只量表体中间那一条（两个格子各画一段，算一处）；顶线、栏目线、底线不算
    expect(report.items.find((x) => x.id === 'table.rule-divider')).toMatchObject({ samples: 1 })
  })

  it.skipIf(!HAS_BASE)(baseTitle('只改单位行字号目标时，只有这一项不通过'), () => {
    const { pages, map } = bodyPages()
    const profile = structuredClone(BASE)
    const item = profile.items.find((x) => x.id === 'table.unit-size')!
    if (!item.check || item.check.metric !== 'font-size') throw new Error('测试档案缺少单位行字号量法')
    item.check.target = 11
    const report = checkPages(pages, profile, { map })
    expect(report.items.find((x) => x.id === 'table.unit-size')).toMatchObject({ status: 'fail', samples: 1, failed: 1 })
    for (const id of NEW_IDS.filter((x) => x !== 'table.unit-size')) expect(report.items.find((x) => x.id === id), id).toMatchObject({ status: 'pass' })
  })
})
