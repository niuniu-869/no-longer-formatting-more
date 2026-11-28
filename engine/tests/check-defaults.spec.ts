// 默认量法（check/defaults.ts）：没写 check 的格式项按“部位 + 属性”推量法。
//   1. 推法本身：各属性推成什么量法；认不出的（封面声明各栏、带 slot 的项、量法对不上的）不推，写原因。
//   2. 四份内置档案：推出来的量法和本条的值一致（写回档案能过校验）；档案里写了的原样用。
//   3. 量得对：一份合成版面（合成文字，按一份完全不写 check 的档案摆，像用户规范拆出来的档案），
//      带和不带对照表各查一次，推出来的量法都通过；把档案的值改错，对应的项不通过。
// 合成文字全是占位符，不是任何论文的内容。

import { describe, expect, it } from 'vitest'
import { checkPages, DEFAULT_TOL, resolveCheck } from '../src/check/index.ts'
import { labelPages } from '../src/check/classify.ts'
import { groupLines, type PageLines, type Rule, type Run } from '../src/measure/index.ts'
import type { FlowEntry } from '../src/measure/stats.ts'
import { type Check, type FormatItem, type Profile, validateProfile } from '../src/profile.ts'
import { BUILTIN_PROFILES } from '../src/profiles/index.ts'

const dft = { kind: 'default', why: '测试' } as const
const it0 = (x: Omit<FormatItem, 'say' | 'source'> & { say?: string }): FormatItem => ({ say: x.id, source: dft, ...x })

/** 一份完全不写 check 的档案（像用户规范拆出来的那种），数值和下面的合成版面一致。 */
function plainProfile(): Profile {
  const items: FormatItem[] = [
    it0({ id: 'page.paper', part: '纸张', prop: '纸张大小', value: 'A4', unit: '无' }),
    it0({ id: 'page.top', part: '页边距', prop: '上边距', value: 88.1, unit: '磅' }),
    it0({ id: 'page.bottom', part: '页边距', prop: '下边距', value: 743.3, unit: '磅' }),
    it0({ id: 'body.font', part: '正文', prop: '字体', value: '宋体', unit: '无' }),
    it0({ id: 'body.latin', part: '正文', prop: '西文字体', value: 'Times New Roman', unit: '无' }),
    it0({ id: 'body.size', part: '正文', prop: '字号', value: '小四', unit: '字号名' }),
    it0({ id: 'body.pitch', part: '正文', prop: '行距', value: 23.4, unit: '磅' }),
    it0({ id: 'body.indent', part: '正文', prop: '首行缩进', value: 2, unit: '字符' }),
    it0({ id: 'body.align', part: '正文', prop: '对齐', value: 'justify', unit: '无' }),
    it0({ id: 'h1.font', part: '一级标题', prop: '字体', value: '黑体', unit: '无' }),
    it0({ id: 'h1.size', part: '一级标题', prop: '字号', value: '小三', unit: '字号名' }),
    it0({ id: 'h1.bold', part: '一级标题', prop: '加粗', value: true, unit: '无' }),
    it0({ id: 'h1.align', part: '一级标题', prop: '对齐', value: 'center', unit: '无' }),
    it0({ id: 'h1.position', part: '一级标题', prop: '位置', value: 117, unit: '磅' }),
    it0({ id: 'gap.h1-body', part: '一级标题', prop: '段后', pair: { from: '一级标题', to: '正文' }, value: 44.3, unit: '磅' }),
    it0({ id: 'abs.title.font', part: '中文摘要', prop: '字体', slot: 'title', value: '黑体', unit: '无' }),
    it0({ id: 'abs.title.position', part: '中文摘要', prop: '位置', slot: 'title', value: 117.7, unit: '磅' }),
    it0({ id: 'abs.title.align', part: '中文摘要', prop: '对齐', slot: 'title', value: 'center', unit: '无' }),
    it0({ id: 'abs.font', part: '中文摘要', prop: '字体', value: '宋体', unit: '无' }),
    it0({ id: 'abs.pitch', part: '中文摘要', prop: '行距', value: 24.45, unit: '磅' }),
    it0({ id: 'gap.abs-abs', part: '中文摘要', prop: '段前', pair: { from: '中文摘要', to: '中文摘要' }, value: 24.45, unit: '磅' }),
    it0({ id: 'abs.indent', part: '中文摘要', prop: '首行缩进', value: 2, unit: '字符' }),
    it0({ id: 'abs.size', part: '中文摘要', prop: '字号', value: '小四', unit: '字号名' }),
    it0({ id: 'tcap.align', part: '表题', prop: '对齐', value: 'center', unit: '无' }),
    it0({ id: 'tcap.size', part: '表题', prop: '字号', value: '小四', unit: '字号名' }),
    it0({ id: 'table.size', part: '表内文字', prop: '字号', value: '五号', unit: '字号名' }),
    it0({ id: 'table.align', part: '表内文字', prop: '对齐', value: 'center', unit: '无' }),
    it0({ id: 'table.header-bold', part: '表格', prop: '加粗', value: true, unit: '无' }),
    it0({ id: 'table.rule-top', part: '表格', prop: '线型', level: 1, value: 1.5, unit: '磅' }),
    it0({ id: 'table.rule-mid', part: '表格', prop: '线型', level: 2, value: 0.75, unit: '磅' }),
    it0({ id: 'table.rule-bottom', part: '表格', prop: '线型', level: 3, value: 1.5, unit: '磅' }),
    it0({ id: 'table.rule-divider', part: '表格', prop: '线型', slot: 'divider', value: 0.5, unit: '磅' }),
    it0({ id: 'tsrc.size', part: '表注', prop: '字号', value: '小五', unit: '字号名' }),
    it0({ id: 'header.size', part: '页眉', prop: '字号', value: '小五', unit: '字号名' }),
    it0({ id: 'pagenum.align', part: '页码', prop: '对齐', value: 'center', unit: '无' }),
    it0({ id: 'cover.title.font', part: '封面', prop: '字体', slot: 'title', value: '黑体', unit: '无' }),
    it0({ id: 'decl.font', part: '声明页', prop: '字体', value: '仿宋', unit: '无' }),
    it0({ id: 'fn.mark-size', part: '脚注', prop: '字号', slot: 'mark', value: 6, unit: '磅' }),
    it0({ id: 'ref.order', part: '参考文献', prop: '顺序', value: '引用先后', unit: '无' }),
  ]
  return { id: 'plain-test', name: '不写量法的测试档案', version: 'test', basis: '测试', items }
}

const get = (p: Profile, id: string) => p.items.find((x) => x.id === id)!

describe('推法', () => {
  const p = plainProfile()
  const r = (id: string) => resolveCheck(get(p, id), p)

  it('字体、字号、加粗、对齐、行距、缩进、段前段后、位置按部位推', () => {
    expect(r('body.font').check).toEqual({ metric: 'font', of: '正文', script: 'cjk', target: '宋体' })
    expect(r('body.latin').check).toEqual({ metric: 'font', of: '正文', script: 'latin', target: 'Times New Roman' })
    expect(r('body.size').check).toEqual({ metric: 'font-size', of: '正文', target: 12, tol: DEFAULT_TOL })
    expect(r('h1.bold').check).toEqual({ metric: 'bold', of: '一级标题', target: true })
    expect(r('body.align').check).toEqual({ metric: 'align', of: '正文', target: 'justify' })
    // 段落的行距只量同一段里折行的；首行缩进按本部位字号换成磅
    expect(r('body.pitch').check).toEqual({ metric: 'pitch', of: '正文', target: 23.4, tol: DEFAULT_TOL, within: true })
    expect(r('body.indent').check).toMatchObject({ metric: 'indent', of: '正文', target: 24 })
    expect(r('gap.h1-body').check).toEqual({ metric: 'gap', from: '一级标题', to: '正文', target: 44.3, tol: DEFAULT_TOL })
    expect(r('h1.position').check).toEqual({ metric: 'position', of: '一级标题', target: 117, tol: DEFAULT_TOL })
    const paper = r('page.paper').check
    expect(paper?.metric).toBe('paper')
    if (paper?.metric === 'paper') expect([paper.target.width, paper.target.height].map((v) => Math.round(v * 100) / 100)).toEqual([595.28, 841.89])
    for (const id of ['body.font', 'body.pitch', 'gap.h1-body', 'page.paper']) expect(r(id).from, id).toBe('default')
  })

  it('slot 为 title 的量这一部分的标题；表格的线按 level 分顶线、栏目线、底线', () => {
    expect(r('abs.title.position').check).toEqual({ metric: 'position', of: '中文摘要', target: 117.7, tol: DEFAULT_TOL, title: true })
    expect(r('abs.title.align').check).toEqual({ metric: 'align', of: '中文摘要', target: 'center', title: true })
    expect(r('table.rule-top').check).toEqual({ metric: 'rule-thickness', of: '表格', target: 1.5, tol: DEFAULT_TOL })
  })

  it('认不出说的是哪一处、或量法和它说的对不上的，不推，写原因', () => {
    const why = (id: string) => {
      const x = r(id)
      expect(x.from, id).toBe('none')
      expect(x.check, id).toBeUndefined()
      return x.why ?? ''
    }
    expect(why('cover.title.font')).toContain('认不出是哪一栏')
    expect(why('decl.font')).toContain('认不出是哪一栏')
    expect(why('fn.mark-size')).toContain('mark')
    expect(why('table.rule-divider')).toContain('divider')
    expect(why('table.header-bold')).toContain('表头')
    expect(why('table.align')).toContain('格子')
    expect(why('ref.order')).toContain('内容性')
    expect(why('page.top')).toContain('没有自己的行')
  })

  it('左对齐又有缩进的、正文到脚注、写成倍数的行距、非图表文字说明的位置，不推；图表相对位置推为 order', () => {
    const q: Profile = {
      ...p,
      items: [
        it0({ id: 'ref.align', part: '参考文献', prop: '对齐', value: 'left', unit: '无' }),
        it0({ id: 'ref.hang', part: '参考文献', prop: '悬挂缩进', value: 21, unit: '磅' }),
        it0({ id: 'gap.body-fn', part: '脚注', prop: '段前', pair: { from: '正文', to: '脚注' }, value: 31.4, unit: '磅' }),
        it0({ id: 'h2.pitch', part: '二级标题', prop: '行距', value: 1.5, unit: '倍' }),
        it0({ id: 'ref.position', part: '参考文献', prop: '位置', value: '正文后另起页', unit: '无' }),
        it0({ id: 'tcap.position', part: '表题', prop: '位置', value: '表上方', unit: '无' }),
        it0({ id: 'eq.align', part: '公式', prop: '对齐', value: 'left', unit: '无' }),
      ],
    }
    for (const x of q.items) {
      if (x.id !== 'ref.hang' && x.id !== 'tcap.position') expect(resolveCheck(x, q).from, x.id).toBe('none')
    }
    expect(resolveCheck(get(q, 'tcap.position'), q)).toEqual({
      from: 'default',
      check: { metric: 'order', of: '表题', relation: 'above', anchor: '表内文字' },
    })
    // 悬挂缩进本身照量：首行比续行靠左
    expect(resolveCheck(get(q, 'ref.hang'), q).check).toEqual({ metric: 'indent', of: '参考文献', target: -21, tol: 0.1 })
  })

  it('档案里写了的原样用；写了 none 的不量', () => {
    const c: Check = { metric: 'font-size', of: '正文', target: 12, tol: 0.05 }
    const a = it0({ id: 'x', part: '正文', prop: '字号', value: '小四', unit: '字号名', check: c })
    expect(resolveCheck(a, p)).toEqual({ from: 'explicit', check: c })
    const b = it0({ id: 'y', part: '正文', prop: '字号', value: '小四', unit: '字号名', check: { metric: 'none', why: '不查的原因' } })
    expect(resolveCheck(b, p)).toEqual({ from: 'explicit', why: '不查的原因' })
  })
})

describe('四份内置档案', () => {
  for (const [id, profile] of Object.entries(BUILTIN_PROFILES)) {
    it(`${id}：推出来的量法和本条的值一致，写回档案能过校验；不推到封面声明各栏和别的 slot 上`, () => {
      const filled = structuredClone(profile)
      let n = 0
      for (const it of filled.items) {
        const r = resolveCheck(it, profile)
        if (r.from === 'explicit') {
          expect(it.check, it.id).toEqual(profile.items.find((x) => x.id === it.id)!.check)
          continue
        }
        if (r.from === 'none') {
          expect(r.why, it.id).toBeTruthy()
          continue
        }
        n++
        expect(['封面', '题名页', '声明页', '书脊'], it.id).not.toContain(it.part)
        if (it.slot) expect(it.slot, it.id).toBe('title')
        it.check = r.check
      }
      expect(n).toBeGreaterThan(20)
      expect(validateProfile(filled)).toEqual([])
    })
  }
})

// ---------------------------------------------------------------- 合成版面

const W = 595.276
const H = 841.89
const LEFT = 90
const RIGHT = W - 90
const CENTER = (LEFT + RIGHT) / 2
const TEXT = '合成正文占位文字合成正文占位文字合成正文占位文字'

interface L {
  y: number
  x0: number
  x1: number
  size: number
  font: string
  text: string
  bold?: boolean
  /** 行尾的西文片段（Times New Roman），占 30 磅。 */
  latin?: string
}
function runs(l: L): Run[] {
  const split = l.latin ? l.x1 - 30 : l.x1
  const out: Run[] = [{ text: l.text, x0: l.x0, x1: split, baseline: l.y, size: l.size, font: l.font, ...(l.bold ? { bold: true } : {}) }]
  if (l.latin) out.push({ text: l.latin, x0: split, x1: l.x1, baseline: l.y, size: l.size, font: 'TimesNewRomanPSMT' })
  return out
}
const centered = (y: number, size: number, text: string, font = 'SimHei', bold = true): L => {
  const w = text.length * size
  return { y, x0: CENTER - w / 2, x1: CENTER + w / 2, size, font, text, bold }
}
/** 一段：首行缩进 24，末行短；pitches 给了按它逐行排（行距交替）。 */
function para(y0: number, n: number, pitch: number | number[] = 23.4): L[] {
  const ps = Array.isArray(pitch) ? pitch : [pitch]
  let y = y0
  return Array.from({ length: n }, (_, i) => {
    if (i > 0) y += ps[(i - 1) % ps.length]!
    return { y, x0: i === 0 ? LEFT + 24 : LEFT, x1: i === n - 1 ? LEFT + 200 : RIGHT, size: 12, font: 'SimSun', text: TEXT, ...(i === 1 ? { latin: 'ABC 2026' } : {}) }
  })
}
const header = (): L => centered(52.1, 9, '合成页眉占位', 'SimSun', false)
const pageNum = (n: number | string): L => ({ y: 778.5, x0: CENTER - 2.25, x1: CENTER + 2.25, size: 9, font: 'TimesNewRomanPSMT', text: String(n) })
const rule = (top: number, thickness: number, x0 = LEFT, x1 = RIGHT): Rule => ({ x0, x1, top, thickness, how: 'stroke' })
const headerRule = () => rule(55.56, 0.75, LEFT - 1.44, RIGHT + 1.44)

/**
 * 一张三线表：表题、表头一行、表体 rows 行；顶线 1.5、栏目线 0.75、底线 1.5，表体中间一条 0.5 的分隔线。
 * noBottom：跨页的表排在页底的那一段，没有底线。
 */
function table(capY: number | undefined, top: number, rows: number, opts: { divider?: boolean; noBottom?: boolean } = {}): { lines: L[]; rules: Rule[]; bottom: number } {
  const lines: L[] = []
  if (capY !== undefined) lines.push(centered(capY, 12, '表 1.1 合成表格', 'SimSun', true))
  const rowY = (i: number) => top + 11.3 + i * 15.6 + (i > 0 ? 3 : 0)
  // 每行两格，格间空得开
  for (let i = 0; i <= rows; i++)
    for (const [x0, x1] of [[96, 200], [380, 499]] as const) lines.push({ y: rowY(i), x0, x1, size: 10.5, font: 'SimSun', text: '合成单元格', ...(i === 0 ? { bold: true } : {}) })
  const rules = [rule(top, 1.5), rule(rowY(0) + 4, 0.75)]
  if (opts.divider) rules.push(rule(rowY(2) + 4, 0.5))
  const bottom = rowY(rows) + 3.8
  if (!opts.noBottom) rules.push(rule(bottom, 1.5))
  return { lines, rules, bottom }
}

function synthetic(): PageLines[] {
  // 第 1 页：中文摘要（罗马页码），行距 24.4、24.5 交替（目标 24.45，自己排的 PDF 落在 0.1 磅的格上就是这样）
  const p1: L[] = [header(), centered(117.7, 15, '摘要')]
  const a1 = para(163.2, 4, [24.4, 24.5])
  const a2 = para(a1.at(-1)!.y + 24.5, 4, [24.4, 24.5])
  p1.push(...a1, ...a2, pageNum('I'))
  // 第 2 页：章标题、正文、表 A（带分隔线）、资料来源、正文；页底是表 B 的前一段（没有底线）
  const src = (y: number): L => ({ y, x0: LEFT, x1: LEFT + 120, size: 9, font: 'SimSun', text: '资料来源：合成数据' })
  const p2: L[] = [header(), centered(117, 15, '第一章 合成标题')]
  const b1 = para(117 + 44.3, 5)
  const t = table(b1.at(-1)!.y + 46.8, b1.at(-1)!.y + 46.8 + 8.1, 4, { divider: true })
  const srcY = t.bottom + 15.7
  const b2 = para(srcY + 47.8, 4)
  const capB = b2.at(-1)!.y + 46.8
  const tb1 = table(capB, capB + 8.1, 2, { noBottom: true })
  p2.push(...b1, ...t.lines, src(srcY), ...b2, ...tb1.lines, pageNum(1))
  // 第 3 页：表 B 接着排在页首（重复表头），顶线离页眉线不到 9 磅（页眉下面 15 磅以内的头一条长线是页眉线）；然后资料来源、正文
  const tb2 = table(undefined, 64.5, 2)
  const src3 = tb2.bottom + 15.7
  const b3 = para(src3 + 47.8, 6)
  const p3: L[] = [header(), ...tb2.lines, src(src3), ...b3, pageNum(2)]
  const all: { lines: L[]; rules: Rule[] }[] = [
    { lines: p1, rules: [headerRule()] },
    { lines: p2, rules: [headerRule(), ...t.rules, ...tb1.rules] },
    { lines: p3, rules: [headerRule(), ...tb2.rules] },
  ]
  return all.map(({ lines, rules }, i) => ({ page: i + 1, width: W, height: H, lines: groupLines(i + 1, lines.flatMap(runs)), rules, images: [] }))
}

/** 按认块结果做一份对照表（同自己排的 PDF 附带的）。 */
function mapOf(pages: PageLines[], profile: Profile): FlowEntry[] {
  const by = new Map<string, FlowEntry>()
  for (const p of labelPages(pages, profile).pages)
    for (const l of p.lines) {
      const id = l.block ?? `${p.page}:${l.baseline}`
      const e = by.get(id) ?? by.set(id, { id, part: l.part!, segments: [] }).get(id)!
      const seg = e.segments.find((x) => x.page === p.page) ?? (e.segments.push({ page: p.page, baselines: [], x0: l.x0, x1: l.x1 }), e.segments.at(-1)!)
      seg.baselines.push(l.baseline)
    }
  return [...by.values()]
}

describe('量得对（合成版面，档案一项量法都没写）', () => {
  const pages = synthetic()
  const profile = plainProfile()
  const map = mapOf(pages, profile)
  const runs = { 不带对照表: checkPages(pages, profile), 带对照表: checkPages(pages, profile, { map }) }

  for (const [name, rep] of Object.entries(runs)) {
    const r = (id: string) => rep.items.find((x) => x.id === id)!
    it(`${name}：推出来的量法都通过，量到的处数对`, () => {
      expect(rep.items.filter((x) => x.status === 'fail').map((x) => `${x.id} ${x.measured}`)).toEqual([])
      const pass = ['page.paper', 'body.font', 'body.latin', 'body.size', 'body.pitch', 'body.indent', 'body.align', 'h1.font', 'h1.size', 'h1.bold', 'h1.align', 'h1.position', 'gap.h1-body', 'abs.title.font', 'abs.title.position', 'abs.title.align', 'abs.font', 'abs.pitch', 'gap.abs-abs', 'abs.indent', 'tcap.align', 'table.size', 'tsrc.size', 'header.size', 'pagenum.align', 'table.rule-top', 'table.rule-mid', 'table.rule-bottom']
      for (const id of pass) {
        expect(r(id).status, `${id}：${r(id).why ?? ''}`).toBe('pass')
        expect(r(id).checkFrom, id).toBe('default')
      }
      // 三段表（表 A；表 B 在第 2 页页底一段、第 3 页页首一段）各有顶线、栏目线；底线只有表 A 和表 B 的后一段。
      // 第 3 页的顶线紧贴页眉线，不把页眉线当顶线；表 A 的分隔线不当栏目线、底线
      expect([r('table.rule-top').samples, r('table.rule-mid').samples, r('table.rule-bottom').samples]).toEqual([3, 3, 2])
      expect(r('table.rule-top').measured).toBe(1.5)
      expect(r('table.rule-mid').measured).toBe(0.75)
      // 摘要标题按“中文摘要”的标题项查，章标题的字体不算它
      expect(r('abs.title.position').samples).toBe(1)
      expect(r('h1.font').samples).toBe(1)
      expect(r('h1.font').why).toContain('标题项')
    })

    it(`${name}：认不出说的是哪一处的不量，写原因`, () => {
      for (const id of ['cover.title.font', 'decl.font', 'fn.mark-size', 'table.rule-divider', 'table.header-bold', 'table.align', 'page.top']) {
        expect(r(id).status, id).toBe('unmeasured')
        expect(r(id).why, id).toBeTruthy()
        expect(r(id).checkFrom, id).toBeUndefined()
      }
    })
  }

  it('带对照表时容差是 0.06：24.4、24.5 交替的行距对 24.45 通过，对 24.6 不通过', () => {
    const r = runs.带对照表.items.find((x) => x.id === 'abs.pitch')!
    expect(r).toMatchObject({ status: 'pass', tol: DEFAULT_TOL, samples: 6 })
    const bad = structuredClone(profile)
    get(bad, 'abs.pitch').value = 24.6
    expect(checkPages(pages, bad, { map }).items.find((x) => x.id === 'abs.pitch')!.status).toBe('fail')
  })

  it('把档案的值改错，对应的项不通过、位置对，别的项不受影响', () => {
    const bad = structuredClone(profile)
    get(bad, 'tcap.size').value = '五号'
    get(bad, 'table.rule-top').value = 0.5
    get(bad, 'abs.title.position').value = 120
    get(bad, 'h1.font').value = '宋体'
    for (const rep of [checkPages(pages, bad), checkPages(pages, bad, { map })]) {
      const fails = rep.items.filter((x) => x.status === 'fail')
      expect(fails.map((x) => x.id).sort()).toEqual(['abs.title.position', 'h1.font', 'table.rule-top', 'tcap.size'])
      const top = fails.find((x) => x.id === 'table.rule-top')!
      expect(top.where!.map((w) => w.page)).toEqual([2, 2, 3])
      expect(fails.find((x) => x.id === 'abs.title.position')!.where).toEqual([{ page: 1, y: 117.7 }])
    }
  })
})
