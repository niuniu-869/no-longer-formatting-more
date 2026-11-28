// 查：合成的版面（已知每一行的位置）→ 认块和逐项检查；改掉档案的几个值，对应的项不通过、位置对、其余不受影响。
// 合成文字全是占位符，不是任何论文的内容。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { describe, expect, it } from 'vitest'
import { checkPages, type CheckReport, FOREIGN_TOL } from '../src/check/index.ts'
import { labelPages } from '../src/check/classify.ts'
import { MAX_WHERE } from '../src/check/types.ts'
import { groupLines, type PageLines, type Run } from '../src/measure/index.ts'
import type { FlowEntry } from '../src/measure/stats.ts'
import type { Profile } from '../src/profile.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const W = 595.276
const H = 841.89
const LEFT = 90
const RIGHT = W - 90
const CENTER = (LEFT + RIGHT) / 2

/** 档案里某一项量法的目标值（合成版面按档案的值摆）。 */
function target<T = number>(id: string): T {
  const c = BASE.items.find((x) => x.id === id)?.check
  // 发布树里没有基线档案：占位档案取不到的给 0（用到的用例都跳过）
  if (!c || !('target' in c)) {
    if (!HAS_BASE) return 0 as T
    throw new Error(`${id} 没有目标值`)
  }
  return c.target as T
}
const V = {
  h1: target('h1.position'),
  h1h2: target('gap.h1-h2'),
  h2body: target('gap.h2-body'),
  bodyTcap: target('gap.body-tcap'),
  tcapTable: target('gap.tcap-table'),
  tablePitch: target('table.pitch'),
  tableTsrc: target('gap.table-tsrc'),
  tsrcBody: target('gap.tsrc-body'),
  bodyH3: target('gap.body-h3'),
  h3body: target('gap.h3-body'),
  header: target('header.position'),
  pagenum: target('pagenum.position'),
  rule: target<{ top: number; thickness: number; even?: number; overhang: number }>('header.rule'),
  headerFront: target('header.position.front'),
  pagenumFront: target('pagenum.position.front'),
  ruleFront: target<{ top: number; thickness: number; even?: number; overhang: number }>('header.rule.front'),
}

interface L {
  y: number
  x0: number
  x1: number
  size: number
  font: string
  text: string
  bold?: boolean
  /** 西文片段（Times New Roman），接在行尾。 */
  latin?: string
  /** 行首的西文片段（标题的编号，Times New Roman），宽 lead 个字的一半。 */
  lead?: string
  /** 整行分成几段不同字体（表名“表 1.1：”的编号用 Times New Roman）；按字数平分行宽，text 不用。 */
  segs?: [text: string, font: string][]
}

/** 一行 → 片段：汉字一段，西文一段。 */
function runs(l: L): Run[] {
  const out: Run[] = []
  if (l.segs) {
    const n = l.segs.reduce((a, [t]) => a + t.length, 0)
    let x = l.x0
    for (const [text, font] of l.segs) {
      const w = ((l.x1 - l.x0) * text.length) / n
      out.push({ text, x0: x, x1: x + w, baseline: l.y, size: l.size, font, ...(l.bold ? { bold: true } : {}) })
      x += w
    }
    return out
  }
  const split = l.latin ? l.x1 - 30 : l.x1
  let x0 = l.x0
  if (l.lead) {
    const w = (l.lead.length * l.size) / 2
    out.push({ text: l.lead, x0, x1: x0 + w, baseline: l.y, size: l.size, font: l.bold ? 'TimesNewRomanPS-BoldMT' : 'TimesNewRomanPSMT', ...(l.bold ? { bold: true } : {}) })
    x0 += w
  }
  out.push({ text: l.text, x0, x1: split, baseline: l.y, size: l.size, font: l.font, ...(l.bold ? { bold: true } : {}) })
  if (l.latin) out.push({ text: l.latin, x0: split, x1: l.x1, baseline: l.y, size: l.size, font: 'TimesNewRomanPSMT' })
  return out
}

const centered = (y: number, size: number, n: number, font: string, text: string, bold = true): L => {
  const w = n * size
  return { y, x0: CENTER - w / 2, x1: CENTER + w / 2, size, font, text, bold }
}

/** 一段正文：首行缩进 24，末行短。 */
function para(y0: number, n: number, pitch = 23.4, opts: { left?: number; indent?: number } = {}): L[] {
  const left = opts.left ?? LEFT
  return Array.from({ length: n }, (_, i) => ({
    y: y0 + i * pitch,
    x0: i === 0 ? left + (opts.indent ?? 24) : left,
    x1: i === n - 1 ? left + 200 : RIGHT,
    size: 12,
    font: 'SimSun',
    text: '合成正文占位文字合成正文占位文字合成正文占位文字',
    ...(i === 1 ? { latin: 'ABC 2026' } : {}),
  }))
}

const header = (y = V.header): L => centered(y, 9, 8, 'SimSun', '合成页眉占位', false)
const pageNum = (n: number | string, y = V.pagenum): L => ({ y, x0: CENTER - 2.25, x1: CENTER + 2.25, size: 9, font: 'TimesNewRomanPSMT', text: String(n) })

/** 前置部分的一页（中文摘要，罗马数字页码），页眉、页码、页眉线按档案的 .front 值。 */
function abstractPage(o: { header?: number; pagenum?: number } = {}): { lines: L[]; rule: { top: number } } {
  const ls: L[] = [header(o.header ?? V.headerFront), centered(117.7, 15, 3, 'SimHei', '摘 要')]
  ls.push(...para(163.2, 5, 24.45))
  ls.push(pageNum('I', o.pagenum ?? V.pagenumFront))
  return { lines: ls, rule: { top: V.ruleFront.top } }
}

/** 三页合成版面（前面可以加一页摘要），数值全按基线档案（engine/local-profiles）。 */
function synthetic(opts: { front?: { header?: number; pagenum?: number } } = {}): PageLines[] {
  const p1: L[] = [header()]
  p1.push(centered(V.h1, 15, 6, 'SimHei', '第一章 合成标题'))
  const h2y = V.h1 + V.h1h2
  p1.push({ y: h2y, x0: LEFT, x1: LEFT + 90, size: 14, font: 'SimHei', lead: '1.1 ', text: '合成小节', bold: true })
  const a = para(h2y + V.h2body, 6)
  p1.push(...a)
  const capY = a.at(-1)!.y + V.bodyTcap
  p1.push({ ...centered(capY, 12, 8, 'SimSun', ''), segs: [['表 ', 'SimSun'], ['1.1', 'TimesNewRomanPS-BoldMT'], ['：合成表格', 'SimSun']] })
  const rows = [0, 1, 2, 3].map((i) => ({ y: capY + V.tcapTable + i * V.tablePitch, x0: 96, x1: 499, size: 10.5, font: 'SimSun', text: '合成单元格 合成单元格' }))
  p1.push(...rows)
  const srcY = rows.at(-1)!.y + V.tableTsrc
  p1.push({ y: srcY, x0: LEFT, x1: LEFT + 120, size: 9, font: 'SimSun', text: '资料来源：合成数据' })
  // 表后正文接到页底，下一页接着同一段
  const tail = para(srcY + V.tsrcBody, Math.floor((743.3 - (srcY + V.tsrcBody)) / 23.4) + 1)
  tail.at(-1)!.x1 = RIGHT
  p1.push(...tail, pageNum(1))

  // 第 2 页：满页正文 29 行，分页落在段落中间
  const full = para(88.1, 29)
  full[0]!.x0 = LEFT
  full.at(-1)!.x1 = RIGHT
  const p2: L[] = [header(), ...full, pageNum(2)]

  // 第 3 页：接着的正文、目标题、正文
  const b = para(88.1, 3)
  b[0]!.x0 = LEFT
  const h3y = b.at(-1)!.y + V.bodyH3
  const c = para(h3y + V.h3body, 4)
  const p3: L[] = [header(), ...b, { y: h3y, x0: LEFT, x1: LEFT + 80, size: 12, font: 'SimHei', lead: '1.1.1 ', text: '合成小小节', bold: true }, ...c, pageNum(3)]

  const main = [p1, p2, p3].map((lines) => ({ lines, rule: { top: V.rule.top } }))
  const all = opts.front ? [abstractPage(opts.front), ...main] : main
  return all.map(({ lines, rule }, i) => {
    const page = i + 1
    const thickness = page % 2 === 0 && V.rule.even !== undefined ? V.rule.even : V.rule.thickness
    return {
      page,
      width: W,
      height: H,
      lines: groupLines(page, lines.flatMap(runs)),
      rules: [{ x0: LEFT - V.rule.overhang, x1: RIGHT + V.rule.overhang, top: rule.top, thickness, how: 'stroke' as const }],
      images: [],
    }
  })
}

/** 按认块结果做一份对照表（同自己排的 PDF 附带的）。 */
function mapOf(pages: PageLines[]): FlowEntry[] {
  const by = new Map<string, FlowEntry>()
  for (const p of labelPages(pages, BASE).pages)
    for (const l of p.lines) {
      const id = l.block ?? `${p.page}:${l.baseline}`
      const e = by.get(id) ?? by.set(id, { id, part: l.part!, segments: [] }).get(id)!
      const seg = e.segments.find((x) => x.page === p.page) ?? (e.segments.push({ page: p.page, baselines: [], x0: l.x0, x1: l.x1 }), e.segments.at(-1)!)
      seg.baselines.push(l.baseline)
    }
  return [...by.values()]
}

/** 把一行整个往下挪 dy。 */
function moveDown(l: PageLines['lines'][number], dy: number) {
  l.baseline += dy
  for (const r of l.runs) r.baseline += dy
}

/** 本文件里用到的合成文字（检查结果里一个都不能出现）。 */
const TEXTS = ['合成正文占位', '合成页眉占位', '合成标题', '合成小节', '合成表格', '合成单元格', '合成数据', 'ABC 2026']

/** 合成版面里有的部位的格式项（其余部位没有，结果应是“没量”）。 */
const PRESENT = new Set(['纸张', '页边距', '正文', '一级标题', '二级标题', '三级标题', '页眉', '页码', '表题', '表内文字', '表注', '引用标注'])

function mutate(base: Profile, changes: Record<string, number>): Profile {
  const p = structuredClone(base)
  for (const it of p.items) {
    const v = changes[it.id]
    if (v === undefined || !it.check || !('target' in it.check) || typeof it.check.target !== 'number') continue
    it.check.target = v
  }
  return p
}

describe('认块（合成版面，不给对照表）', () => {
  it.skipIf(!HAS_BASE)(baseTitle('各行认成该是的部位，段落按缩进分开、跨页接上'), () => {
    const lab = labelPages(synthetic(), BASE)
    const parts = lab.pages.map((p) => p.lines.map((l) => l.part))
    expect(parts[0]!.slice(0, 4)).toEqual(['页眉', '一级标题', '二级标题', '正文'])
    expect(parts[0]).toContain('表题')
    expect(parts[0]!.filter((x) => x === '表内文字')).toHaveLength(4)
    expect(parts[0]).toContain('表注')
    expect(parts[0]!.at(-1)).toBe('页码')
    expect(parts[2]).toContain('三级标题')
    expect(lab.pages.flatMap((p) => p.lines).every((l) => l.part)).toBe(true)
    // 第 1 页末段和第 2 页、第 3 页开头是同一段
    const last1 = lab.pages[0]!.lines.filter((l) => l.part === '正文').at(-1)!
    const first2 = lab.pages[1]!.lines.find((l) => l.part === '正文')!
    const first3 = lab.pages[2]!.lines.find((l) => l.part === '正文')!
    expect(first2.block).toBe(last1.block)
    expect(first3.block).toBe(last1.block)
    expect(lab.geom.bodySize).toBeCloseTo(12, 3)
    expect(lab.geom.bodyPitch).toBeCloseTo(23.4, 3)
  })
})

describe('查（合成版面）', () => {
  const report = checkPages(synthetic(), BASE)
  const byId = new Map(report.items.map((r) => [r.id, r]))

  it.skipIf(!HAS_BASE)(baseTitle('结果的形状：每条格式项一条、顺序同档案；汇总数对得上'), () => {
    expect(report.items.map((r) => r.id)).toEqual(BASE.items.map((it) => it.id))
    const n = (s: string) => report.items.filter((r) => r.status === s).length
    expect(report.summary).toEqual({ pass: n('pass'), fail: n('fail'), unmeasured: n('unmeasured') })
    expect(report.pages).toBe(3)
    expect(report.labeling).toBe('features')
  })

  it.skipIf(!HAS_BASE)(baseTitle('合成版面里有的部位：带量法的项全部通过'), () => {
    const fails = report.items.filter((r) => r.status === 'fail')
    expect(fails.map((r) => `${r.id} ${r.measured}`)).toEqual([])
    for (const id of ['page.margin-left', 'page.margin-right', 'page.top', 'page.bottom', 'body.lines', 'body.pitch', 'body.indent', 'body.font', 'body.latin', 'h1.position', 'h1.align', 'h1.start', 'h1.label', 'gap.h1-h2', 'gap.h2-body', 'h2.bold', 'gap.body-h3', 'gap.h3-body', 'header.position', 'header.rule', 'pagenum.position', 'pagenum.align', 'tcap.align', 'tcap.label', 'gap.body-tcap', 'gap.tcap-table', 'table.size', 'table.pitch', 'gap.table-tsrc', 'gap.tsrc-body', 'tsrc.size', 'tsrc.align'])
      expect(byId.get(id)?.status, id).toBe('pass')
    expect(byId.get('page.bottom')!.measured).toBeCloseTo(743.3, 3)
    expect(byId.get('body.lines')!.measured).toBe(29)
  })

  it.skipIf(!HAS_BASE)(baseTitle('没量的项都写了原因：档案没写量法的，和这份版面里没有的部位'), () => {
    for (const r of report.items) if (r.status === 'unmeasured') expect(r.why, r.id).toBeTruthy()
    expect(byId.get('tcap.position')).toMatchObject({ status: 'pass', checkFrom: 'default', measured: '在表上方' })
    for (const it of BASE.items) if (!it.check && byId.get(it.id)!.checkFrom !== 'default') expect(byId.get(it.id)!.status, it.id).toBe('unmeasured')
    // 参考文献、目录、图这些部位合成版面里没有
    for (const it of BASE.items) if (it.check && !PRESENT.has(it.part) && !('of' in it.check && PRESENT.has(it.check.of))) expect(byId.get(it.id)!.status, it.id).toBe('unmeasured')
  })

  it.skipIf(!HAS_BASE)(baseTitle('结果里没有版面上的文字'), () => {
    const json = JSON.stringify(report)
    for (const t of TEXTS) expect(json).not.toContain(t)
  })

  it.skipIf(!HAS_BASE)(baseTitle('没有对照表时，页首上标仍算正文行，满页下边距继续可量'), () => {
    const pages = synthetic()
    const first = pages[1]!.lines.find((l) => Math.abs(l.baseline - 88.1) < 0.01)!
    first.text = `[1]${first.text}`
    first.runs.unshift({ text: '[1]', x0: LEFT, x1: LEFT + 12, baseline: first.baseline - 4, size: 8, font: 'SimSun', script: 'super' })
    const report = checkPages(pages, BASE)
    expect(report.items.find((x) => x.id === 'page.bottom')).toMatchObject({ status: 'pass', measured: 743.3 })
  })
})

describe('改掉档案的值：对应的项不通过、位置对，其余不受影响', () => {
  const pages = synthetic()
  const base = checkPages(pages, BASE)
  const bad = checkPages(pages, mutate(BASE, { 'body.pitch': 23.0, 'h1.size': 16, 'page.margin-left': 85 }))
  const get = (r: typeof base, id: string) => r.items.find((x) => x.id === id)!

  it.skipIf(!HAS_BASE)(baseTitle('行距 23.0、章标题字号 16、左边距 85 三项不通过'), () => {
    const pitch = get(bad, 'body.pitch')
    expect(pitch.status).toBe('fail')
    expect(pitch.measured).toBeCloseTo(23.4, 3)
    expect(pitch.failed).toBe(pitch.samples)
    const h1 = get(bad, 'h1.size')
    expect(h1).toMatchObject({ status: 'fail', measured: 15, target: 16, where: [{ page: 1, y: 117 }] })
    const left = get(bad, 'page.margin-left')
    expect(left).toMatchObject({ status: 'fail', measured: 90, target: 85 })
    expect(left.where!.map((w) => w.page)).toEqual([1, 2, 3])
    for (const w of left.where!) expect(w.x).toBe(90)
  })

  it.skipIf(!HAS_BASE)(baseTitle('其余各项的结论和量值不变'), () => {
    const changed = new Set(['body.pitch', 'h1.size', 'page.margin-left'])
    for (const r of base.items) {
      if (changed.has(r.id)) continue
      const s = get(bad, r.id)
      expect({ status: s.status, measured: s.measured }, r.id).toEqual({ status: r.status, measured: r.measured })
    }
  })

  it.skipIf(!HAS_BASE)(baseTitle('PDF 里的偏差：一行左端超出版心 1pt、节标题用了宋体、页码偏到一边'), () => {
    const ps = synthetic()
    const shift = ps[1]!.lines[5]!
    for (const r of shift.runs) {
      r.x0 -= 1
      r.x1 -= 1
    }
    shift.x0 -= 1
    shift.x1 -= 1
    const h2 = ps[0]!.lines.find((l) => l.size === 14)!
    for (const r of h2.runs) r.font = 'SimSun'
    const pn = ps[2]!.lines.at(-1)!
    pn.x0 += 40
    pn.x1 += 40
    for (const r of pn.runs) {
      r.x0 += 40
      r.x1 += 40
    }
    const r = checkPages(ps, BASE)
    expect(get(r, 'page.margin-left')).toMatchObject({ status: 'fail', measured: 89, failed: 1, where: [{ page: 2, y: shift.baseline, x: 89 }] })
    expect(get(r, 'h2.font')).toMatchObject({ status: 'fail', measured: 'SimSun', where: [{ page: 1, y: V.h1 + V.h1h2 }] })
    expect(get(r, 'pagenum.align')).toMatchObject({ status: 'fail', where: [{ page: 3, y: V.pagenum }] })
    expect(get(r, 'pagenum.align').components!.offset!.measured).toBeCloseTo(40, 3)
  })
})

describe('不通过时说清多少处里有多少处不符', () => {
  const pages = synthetic()
  // 所有数值目标都改大 5：每一处都不符
  const off = structuredClone(BASE)
  for (const it of off.items) if (it.check && 'target' in it.check && typeof it.check.target === 'number') it.check.target += 5
  const base = checkPages(pages, BASE)
  const bad = checkPages(pages, off)

  it.skipIf(!HAS_BASE)(baseTitle('每种量法：量了几处同改之前，不通过的处数、列出的位置、原因里的句子对得上'), () => {
    const metrics = new Set<string>()
    for (const r of bad.items) {
      const it = off.items.find((x) => x.id === r.id)!
      if (!it.check || !('target' in it.check) || typeof it.check.target !== 'number') continue
      const b = base.items.find((x) => x.id === r.id)!
      expect(r.samples, r.id).toBe(b.samples)
      if (r.status === 'unmeasured') continue
      metrics.add(it.check.metric)
      expect(r.status, r.id).toBe('fail')
      expect(r.failed, r.id).toBe(r.samples)
      expect(r.where!.length, r.id).toBe(Math.min(r.failed!, MAX_WHERE))
      expect(r.why, r.id).toMatch(new RegExp(`^${r.samples} 处里有 ${r.failed} 处不符，偏差最大的一处在第 \\d+ 页`))
    }
    expect([...metrics].sort()).toEqual(['font-size', 'gap', 'indent', 'inset', 'last-baseline', 'lines-per-page', 'margin-left', 'margin-right', 'pitch', 'position'])
  })

  it.skipIf(!HAS_BASE)(baseTitle('只有一处不符：句子里是那一页'), () => {
    const ps = synthetic()
    const h3 = ps[2]!.lines.find((l) => l.size === 12 && l.bold)!
    for (const r of h3.runs) r.size = 13
    h3.size = 13
    const r = checkPages(ps, BASE).items.find((x) => x.id === 'h3.size')!
    expect(r).toMatchObject({ status: 'fail', samples: 1, failed: 1, why: '1 处里有 1 处不符，偏差最大的一处在第 3 页' })
  })
})

describe('容差分两档', () => {
  it.skipIf(!HAS_BASE)(baseTitle('不给对照表（别人交来的）长度类容差不小于 FOREIGN_TOL，行数不放宽；给了对照表（自己排的）照档案；结果里是实际用的容差'), () => {
    const pages = synthetic()
    const foreign = checkPages(pages, BASE)
    const own = checkPages(pages, BASE, { map: mapOf(pages) })
    expect(foreign.labeling).toBe('features')
    expect(own.labeling).toBe('map')
    expect(FOREIGN_TOL).toBe(0.13)
    let n = 0
    for (const it of BASE.items) {
      const c = it.check
      if (!c || !('tol' in c)) continue
      n++
      expect(own.items.find((x) => x.id === it.id)!.tol, it.id).toBe(c.tol)
      const f = foreign.items.find((x) => x.id === it.id)!
      if (f.status === 'unmeasured') {
        expect(f.why, it.id).toBeTruthy()
      } else {
        expect(f.tol, it.id).toBe(c.metric === 'lines-per-page' ? c.tol : Math.max(c.tol, FOREIGN_TOL))
      }
    }
    expect(n).toBeGreaterThan(60)
    expect(own.items.filter((x) => x.status === 'fail').map((x) => x.id)).toEqual([])
  })

  it.skipIf(!HAS_BASE)(baseTitle('章标题低 0.1 磅（Word 导出的取整之内）：别人交来的通过，自己排的不通过'), () => {
    const pages = synthetic()
    const map = mapOf(pages)
    moveDown(pages[0]!.lines.find((l) => l.size === 15)!, 0.1)
    for (const e of map) if (e.part === '一级标题') e.segments[0]!.baselines[0]! += 0.1
    const foreign = checkPages(pages, BASE).items.find((x) => x.id === 'h1.position')!
    const own = checkPages(pages, BASE, { map }).items.find((x) => x.id === 'h1.position')!
    expect(foreign).toMatchObject({ status: 'pass', tol: FOREIGN_TOL })
    expect(own).toMatchObject({ status: 'fail', tol: 0.05, failed: 1 })
  })
})

describe('前置部分和正文分开查', () => {
  const get = (r: CheckReport, id: string) => r.items.find((x) => x.id === id)!

  it.skipIf(!HAS_BASE)(baseTitle('摘要页（罗马数字页码）的页眉、页码、页眉线按 .front 查，正文的页按原来那条查'), () => {
    const r = checkPages(synthetic({ front: {} }), BASE)
    const lab = labelPages(synthetic({ front: {} }), BASE)
    expect(lab.pages.map((p) => !!p.front)).toEqual([true, false, false, false])
    expect(get(r, 'header.position.front')).toMatchObject({ status: 'pass', samples: 1 })
    expect(get(r, 'pagenum.position.front')).toMatchObject({ status: 'pass', samples: 1 })
    expect(get(r, 'header.rule.front')).toMatchObject({ status: 'pass', samples: 1 })
    expect(get(r, 'header.position')).toMatchObject({ status: 'pass', samples: 3 })
    expect(get(r, 'header.rule')).toMatchObject({ status: 'pass', samples: 3 })
    // 摘要的标题按“中文摘要/位置”（slot title），章标题那条不查它
    expect(get(r, 'h1.position')).toMatchObject({ status: 'pass', samples: 1 })
  })

  it.skipIf(!HAS_BASE)(baseTitle('摘要页用了正文的页眉位置：只有 .front 那条不通过，位置在第 1 页'), () => {
    const r = checkPages(synthetic({ front: { header: V.header } }), BASE)
    expect(get(r, 'header.position.front')).toMatchObject({ status: 'fail', failed: 1, where: [{ page: 1, y: V.header }] })
    expect(get(r, 'header.position').status).toBe('pass')
  })

  it.skipIf(!HAS_BASE)(baseTitle('档案没写 .front：前置部分沿用正文那条，摘要页的页眉按正文的位置查'), () => {
    const plain: Profile = { ...BASE, items: BASE.items.filter((it) => !it.id.endsWith('.front')) }
    const r = checkPages(synthetic({ front: {} }), plain)
    expect(get(r, 'header.position')).toMatchObject({ status: 'fail', samples: 4, failed: 1, where: [{ page: 1 }] })
  })

  it.skipIf(!HAS_BASE)(baseTitle('没有前置部分的 PDF：.front 项没量，写明原因'), () => {
    const r = checkPages(synthetic(), BASE)
    expect(get(r, 'header.position.front')).toMatchObject({ status: 'unmeasured' })
    expect(get(r, 'header.position.front').why).toContain('前置部分')
  })
})

describe('文档一级的提示', () => {
  it.skipIf(!HAS_BASE)(baseTitle('整份没有文字层（只有图片）：提示是扫描件'), () => {
    const pages: PageLines[] = [1, 2].map((page) => ({ page, width: W, height: H, lines: [], rules: [], images: [{ x0: 0, x1: W, top: 0, bottom: H, kind: 'image' as const }] }))
    const r = checkPages(pages, BASE)
    expect(r.notices).toHaveLength(1)
    expect(r.notices![0]).toMatchObject({ kind: 'no-text', pages: [1, 2] })
    expect(r.notices![0]!.message).toContain('没有文字层')
    expect(r.summary.fail).toBe(0)
  })

  it.skipIf(!HAS_BASE)(baseTitle('整页旋转、文字没读的页：列出页码；正常的 PDF 没有提示'), () => {
    const pages = synthetic()
    pages.push({ page: 4, width: W, height: H, lines: [], rules: [], images: [], rotate: 90, unread: 40 })
    const r = checkPages(pages, BASE)
    expect(r.notices).toEqual([expect.objectContaining({ kind: 'rotated', pages: [4] })])
    expect(r.notices![0]!.message).toContain('旋转')
    expect(checkPages(synthetic(), BASE).notices).toBeUndefined()
  })
})

describe('认块补缺', () => {
  it.skipIf(!HAS_BASE)(baseTitle('续表的表名、没有横线而用正文字号的表、不编号的小标题'), () => {
    const p: L[] = [header(), centered(V.h1, 15, 6, 'SimHei', '第一章 合成标题')]
    const a = para(V.h1 + 44.3, 6)
    p.push(...a)
    // 不编号的小标题：黑体加粗、比正文短、顶格
    const hy = a.at(-1)!.y + V.bodyH3
    p.push({ y: hy, x0: LEFT, x1: LEFT + 72, size: 12, font: 'SimHei', text: '合成小标题', bold: true })
    const b = para(hy + V.h3body, 4)
    p.push(...b)
    // 续表：表名带“续”，表体用正文字号、没有横线，一行里几栏隔得很开
    const capY = b.at(-1)!.y + V.bodyTcap
    p.push({ ...centered(capY, 12, 9, 'SimSun', ''), segs: [['续表 ', 'SimSun'], ['1.1', 'TimesNewRomanPS-BoldMT'], ['：合成表格', 'SimSun']] })
    const row = (y: number): L[] => [0, 1, 2].map((k) => ({ y, x0: 100 + k * 140, x1: 160 + k * 140, size: 12, font: 'SimSun', text: '合成单元格' }))
    for (let i = 0; i < 3; i++) p.push(...row(capY + V.tcapTable + i * 23.4))
    p.push(pageNum(1))
    const pages: PageLines[] = [{ page: 1, width: W, height: H, lines: groupLines(1, p.flatMap(runs)), rules: [], images: [] }]
    const lab = labelPages(pages, BASE)
    const partAt = (y: number) => lab.pages[0]!.lines.find((l) => Math.abs(l.baseline - y) < 0.01)!.part
    expect(partAt(hy)).toBe('三级标题')
    expect(partAt(capY)).toBe('表题')
    expect(partAt(capY + V.tcapTable)).toBe('表内文字')
    expect(partAt(capY + V.tcapTable + 2 * 23.4)).toBe('表内文字')
    const r = checkPages(pages, BASE)
    expect(r.items.find((x) => x.id === 'tcap.label')).toMatchObject({ status: 'pass', samples: 1 })
    // 不编号的小标题不查编号格式
    expect(r.items.find((x) => x.id === 'h3.label')).toMatchObject({ status: 'unmeasured' })
  })

  it.skipIf(!HAS_BASE)(baseTitle('对照表把摘要段落记成正文时，按所在部分归到中文摘要'), () => {
    const pages = synthetic({ front: {} })
    const map = mapOf(pages).map((e) => (e.part === '中文摘要' ? { ...e, part: '正文' } : e))
    const lab = labelPages(pages, BASE, { map })
    const parts = new Set(lab.pages[0]!.lines.map((l) => l.part))
    expect(parts.has('中文摘要')).toBe(true)
    expect(parts.has('正文')).toBe(false)
  })
})

describe('命令行 check', () => {
  const BIN = path.resolve(import.meta.dirname, '../bin/nlfm')
  const nlfm = (...args: string[]) => spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8' })

  it.skipIf(!HAS_BASE)(baseTitle('PDF + 档案 → 检查结果；--json 每条格式项一条；有不通过的退出码 4；少参数退出码 2'), async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-check-cli-'))
    try {
      // 一页 Letter 纸、Times 字：纸张一项必然不通过
      const doc = await PDFDocument.create()
      const page = doc.addPage([612, 792])
      const font = await doc.embedFont(StandardFonts.TimesRoman)
      for (let i = 0; i < 20; i++) page.drawText('Synthetic filler line for the check command.', { x: 90, y: 700 - i * 23.4, size: 12, font })
      const pdf = path.join(dir, 'letter.pdf')
      fs.writeFileSync(pdf, await doc.save())
      const r = nlfm('check', pdf, '--profile', BASE.id, '--json')
      expect(r.status, r.stderr).toBe(4)
      const rep = JSON.parse(r.stdout) as CheckReport
      expect(rep.items).toHaveLength(BASE.items.length)
      expect(rep.items.find((x) => x.id === 'page.paper')).toMatchObject({ status: 'fail', where: [{ page: 1 }] })
      expect(r.stdout).not.toContain('Synthetic filler')
      const human = nlfm('check', pdf, '--profile', BASE.id)
      expect(human.status).toBe(4)
      expect(human.stdout).toContain('不通过')
      expect(nlfm('check', pdf).status).toBe(2)
      fs.writeFileSync(path.join(dir, 'bad.json'), '{"x":1}')
      expect(nlfm('check', pdf, '--profile', BASE.id, '--map', path.join(dir, 'bad.json')).status).toBe(1)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
