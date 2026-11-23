// 回归：占位内容多的文档（官方模板这类，单行的短段比折行的段落还多）上，查版心不报假的不过。
// 版心左边按段落的续行定，不按所有行；整页都是单行短段的页定不了版心，这一页不量。
// 合成文字全是占位符，不是任何论文的内容。

import { describe, expect, it } from 'vitest'
import { checkPages } from '../src/check/index.ts'
import { groupLines, type PageLines, type Run } from '../src/measure/index.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const W = 595.276
const H = 841.89
const LEFT = 90
const RIGHT = W - 90
const PITCH = 23.4
const TEXT = '合成正文占位文字合成正文占位文字合成正文占位文字'

const run = (y: number, x0: number, x1: number): Run => ({ text: TEXT, x0, x1, baseline: y, size: 12, font: 'SimSun' })
const target = (id: string) => (BASE.items.find((x) => x.id === id)!.check as { target: number }).target
/** 页眉、页码（居中），第 1 页另有一章的标题：认块要靠它们认出正文。 */
function furniture(n: number, title: boolean): Run[] {
  const c = W / 2
  const out: Run[] = [
    { text: '合成页眉占位', x0: c - 36, x1: c + 36, baseline: target('header.position'), size: 9, font: 'SimSun' },
    { text: String(n), x0: c - 2.25, x1: c + 2.25, baseline: target('pagenum.position'), size: 9, font: 'TimesNewRomanPSMT' },
  ]
  if (title) out.push({ text: '第一章 合成标题', x0: c - 45, x1: c + 45, baseline: target('h1.position'), size: 15, font: 'SimHei', bold: true })
  return out
}

function page(page: number, runs: Run[], title = false): PageLines {
  return { page, width: W, height: H, lines: groupLines(page, [...furniture(page, title), ...runs]), rules: [], images: [] }
}

/** 第 1 页：三段折行的正文（首行缩进 24，末行短）；第 2 页：十二行单行的短段（只有缩进的首行，右端参差）。 */
function pages(): PageLines[] {
  const p1: Run[] = []
  let y = target('h1.position') + 2 * PITCH
  for (let k = 0; k < 3; k++)
    for (let i = 0; i < 4; i++, y += PITCH) p1.push(run(y, i === 0 ? LEFT + 24 : LEFT, i === 3 ? LEFT + 200 : RIGHT))
  const p2 = Array.from({ length: 12 }, (_, i) => run(88.1 + i * PITCH, LEFT + 24, LEFT + 150 + 12 * i))
  return [page(1, p1, true), page(2, p2)]
}

describe('回归：单行短段多的文档，版心不报假的不过', () => {
  it.skipIf(!HAS_BASE)(baseTitle('左右边距只量有折行段落的页，全是短段的页不量也不判不过；正文对齐按续行定的版心认'), () => {
    const r = checkPages(pages(), BASE)
    const get = (id: string) => r.items.find((x) => x.id === id)!
    for (const id of ['page.margin-left', 'page.margin-right']) {
      expect(get(id), id).toMatchObject({ status: 'pass', samples: 1 })
      expect(get(id).why, id).toContain('1 页上的“正文”都是单行的短段')
    }
    expect(get('body.align').status).not.toBe('fail')
  })

  it.skipIf(!HAS_BASE)(baseTitle('整页版心往左挪了 10 磅的页：照样认得出折行，左右边距都是这一页不过（不当成定不了版心跳过）'), () => {
    const ps = pages()
    const body = ps[0]!.lines.filter((l) => l.size === 12).flatMap((l) => l.runs)
    const moved = (n: number, dx: number) => page(n, body.map((r) => ({ ...r, baseline: r.baseline - target('h1.position') + 88.1, x0: r.x0 + dx, x1: r.x1 + dx })))
    const r = checkPages([...ps, moved(3, 0), moved(4, -10)], BASE)
    for (const id of ['page.margin-left', 'page.margin-right'])
      expect(r.items.find((x) => x.id === id), id).toMatchObject({ status: 'fail', samples: 3, failed: 1, where: [{ page: 4 }] })
  })
})
