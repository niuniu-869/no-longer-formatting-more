// 浙大格式的检查：只用合成数据（tests/helpers/zju-doc.ts，自己编的文字），只依赖字体目录 NLFM_FONTS。
//
// 用 zju-graduate 排一本合成的整本（摘要、目次、两章、表、图、公式、脚注、参考文献、致谢，编号按浙大的“1”“1.1”写），
// 断言：
//   - 带对照表：档案里每一条有量法的项都量到了（量不到的逐项写明原因，现在没有）；不通过的只有已知的排版偏差。
//   - 不带对照表（按档案特征认块：章标题顶格、编号“1”“1.1”……）：每一项的结论和量值同带对照表
//     （公式、脚注的项按规定不量；公式行没有对照表时认成正文，只影响正文段距里挨着公式的几处）。
//   - 把档案里三个值改错（正文行距、章标题字号、左边距；值和量法的目标一起改），正好这三项不通过、每一处都不符。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkPdf, type CheckReport } from '../src/check/index.ts'
import { fontTableFromDir } from '../src/fonts.ts'
import { type Profile } from '../src/profile.ts'
import { zjuGraduate } from '../src/profiles/index.ts'
import { typeset, type TypesetResult } from '../src/render/index.ts'
import { zjuDoc } from './helpers/zju-doc.ts'

const FONTS = process.env.NLFM_FONTS
const item = (r: CheckReport, id: string) => r.items.find((x) => x.id === id)!
/** 只要求对照表认块的项（公式、脚注）：没有对照表时按规定标“没量”。 */
const NEEDS_MAP = (id: string) => /^(eq\.|fn\.|gap\.(body-eq|eq-eq|eq-body|body-fn))/.test(id)
/**
 * 带对照表时允许不通过的项：排版器的偏差，不是认块的问题。
 * 公式前后：档案（gap.body-eq、gap.eq-body）是 35.1，排出来是 34.4（mutool 独立量过：正文末行 645.39 → 公式 679.79 → 下一段 747.89）。
 * 相邻两条公式（gap.eq-eq，没写量法，按部位和属性推的默认量法）：档案 35.1，排出来 33.7
 * （2026-11-18 mutool 独立量过：第 16 页编号“(2.1)”“(2.2)”的字框下沿 308.99、342.69，差 33.70）。
 */
const KNOWN_RENDER_FAILS = new Set(['gap.body-eq', 'gap.eq-body', 'gap.eq-eq'])

describe.skipIf(!FONTS)('浙大格式检查：合成整本（zju-graduate）', () => {
  let dir: string
  let r: TypesetResult
  let withMap: CheckReport
  let without: CheckReport

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-check-zju-'))
    r = await typeset(zjuDoc(dir), zjuGraduate, { fonts: fontTableFromDir(FONTS!), workDir: dir })
    expect(r.text, '排版前后文字对不上').toMatchObject({ same: true, unmatched: [], missing: [] })
    expect(r.text.replacements).toEqual([
      expect.objectContaining({ kind: 'heading-number', id: 'c1s1a1', from: '（1）', to: '1.1.1.1' }),
    ])
    withMap = await checkPdf(r.pdf, zjuGraduate, { map: r.map })
    without = await checkPdf(r.pdf, zjuGraduate)
  }, 600_000)
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('带对照表：有量法的项都量到了；不通过的只有已知的排版偏差', () => {
    expect(withMap.labeling).toBe('map')
    const checked = zjuGraduate.items.filter((x) => x.check)
    const measured = withMap.items.filter((x) => x.status !== 'unmeasured')
    const pass = withMap.items.filter((x) => x.status === 'pass').length
    console.log(`[zju 带对照表] 档案 ${zjuGraduate.items.length} 项，有量法 ${checked.length} 项；量到 ${measured.length} 项，通过 ${pass}，不通过 ${measured.length - pass}`)
    // 有量法却没量到的：逐项写原因（确实没有这种块，或量法不适用）。现在一项都没有。
    const missing = checked.filter((x) => item(withMap, x.id).status === 'unmeasured').map((x) => `${x.id}：${item(withMap, x.id).why}`)
    expect(missing).toEqual([])
    const fails = withMap.items.filter((x) => x.status === 'fail').map((x) => `${x.id}=${x.measured}(${x.failed}/${x.samples})`)
    expect(fails.filter((x) => !KNOWN_RENDER_FAILS.has(x.split('=')[0]!))).toEqual([])
    // 认块认出了浙大写法的各部分
    for (const part of ['一级标题', '二级标题', '三级标题', '四级标题', '正文', '中文摘要', '英文摘要', '关键词', '目录', '表题', '表内文字', '图题', '参考文献', '脚注', '公式', '致谢'])
      expect(withMap.parts[part] ?? 0, part).toBeGreaterThan(0)
  })

  it('不带对照表：按档案特征认块（章标题顶格、编号“1”“1.1”），每一项的结论和量值同带对照表', () => {
    expect(without.labeling).toBe('features')
    const measured = without.items.filter((x) => x.status !== 'unmeasured')
    console.log(`[zju 不带对照表] 量到 ${measured.length} 项，通过 ${without.items.filter((x) => x.status === 'pass').length}，不通过 ${without.items.filter((x) => x.status === 'fail').length}`)
    const eqYs = r.map.filter((x) => x.part === '公式').flatMap((x) => x.segments.flatMap((s) => s.baselines.map((y) => ({ page: s.page, y }))))
    expect(eqYs.length).toBe(2)
    const nearEq = (w: { page: number; y: number }) => eqYs.some((e) => e.page === w.page && Math.abs(w.y - e.y) < 40)
    for (const a of withMap.items) {
      const b = item(without, a.id)
      if (NEEDS_MAP(a.id) && a.status !== 'unmeasured') {
        expect(b.status, a.id).toBe('unmeasured')
        expect(b.why, a.id).toMatch(/对照表/)
        continue
      }
      if (a.id === 'gap.body-body') {
        // 公式行没有对照表时认成正文：多出来的、不通过的几处都挨着公式
        expect(a.status).toBe('pass')
        for (const w of b.where ?? []) expect(nearEq(w), `${a.id} 第 ${w.page} 页 ${w.y}`).toBe(true)
        continue
      }
      // 正文的字号、西文字体：公式行认成正文，处数多几处，结论和量值不变
      if (a.id === 'body.size' || a.id === 'body.latin') {
        expect({ status: b.status, measured: b.measured }, a.id).toEqual({ status: a.status, measured: a.measured })
        continue
      }
      expect({ status: b.status, measured: b.measured, samples: b.samples }, a.id).toEqual({ status: a.status, measured: a.measured, samples: a.samples })
    }
  })

  it('改错档案的三个值（正文行距、章标题字号、左边距）：正好这三项不通过，每一处都不符（带不带对照表都一样）', async () => {
    const bad: Profile = structuredClone(zjuGraduate)
    const set = (id: string, value: number | string, target: number) => {
      const it = bad.items.find((x) => x.id === id)!
      it.value = value
      ;(it.check as { target: number }).target = target
    }
    set('body.pitch', 24, 24) // 档案 23.4
    set('h1.size', '三号', 16) // 档案小三 15
    set('page.margin-left', 2.7, 76.535) // 档案 2.5 厘米（70.866）
    const changed = ['body.pitch', 'h1.size', 'page.margin-left']
    for (const [map, base] of [[r.map, withMap], [undefined, without]] as const) {
      const rep = await checkPdf(r.pdf, bad, map ? { map } : {})
      const before = base.items.filter((x) => x.status === 'fail').map((x) => x.id)
      expect(rep.items.filter((x) => x.status === 'fail').map((x) => x.id).sort(), map ? '带对照表' : '不带对照表').toEqual([...new Set([...before, ...changed])].sort())
      for (const id of changed) {
        expect(item(base, id).status, `${id} 改之前`).toBe('pass')
        expect(item(rep, id).failed, id).toBe(item(rep, id).samples)
      }
      for (const a of base.items) {
        if (changed.includes(a.id)) continue
        expect({ status: item(rep, a.id).status, measured: item(rep, a.id).measured }, a.id).toEqual({ status: a.status, measured: a.measured })
      }
    }
  })
})
