// 查真实的 PDF：引擎自己排的（论文第一章）、论文的 LaTeX 成品、范文。路径从环境变量读，没设就跳过。
//   NLFM_THESIS_DIR、NLFM_FONTS：排第一章、查 main.pdf；NLFM_SAMPLE_PDF：范文。
// 结果和中间文件只放系统临时目录。范文、论文的文字不写进任何文件，也不出现在断言信息里。
// 量出的数值抽样用 mutool（stext 取字的基线、位置、字号，trace 取横线）独立核对，差不超过 0.02。

import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkPdf, type CheckReport, type CheckWhere } from '../src/check/index.ts'
import { fontTableFromDir } from '../src/fonts.ts'
import { extractLines } from '../src/measure/index.ts'
import type { FlowEntry } from '../src/measure/stats.ts'
import type { Profile } from '../src/profile.ts'

import { render } from '../src/render/index.ts'
import { type MuChar, mutoolChars } from './helpers/mutool.ts'
import { skipTitle } from './helpers/skip.ts'
import { tex2doc } from './helpers/tex2doc.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const THESIS = process.env.NLFM_THESIS_DIR
const FONTS = process.env.NLFM_FONTS
const SAMPLE = process.env.NLFM_SAMPLE_PDF
const BIN = path.resolve(import.meta.dirname, '../bin/nlfm')

type Trace = Map<string, { value: number | string | boolean; ok: boolean; where: CheckWhere }[]>

async function run(file: string, profile: Profile = BASE, map?: readonly FlowEntry[]) {
  const trace: Trace = new Map()
  const report = await checkPdf(new Uint8Array(fs.readFileSync(file)), profile, { ...(map ? { map } : {}), trace: (id, s) => trace.set(id, s) })
  return { report, trace }
}

const item = (r: CheckReport, id: string) => r.items.find((x) => x.id === id)!

function mutate(base: Profile, changes: Record<string, number>): Profile {
  const p = structuredClone(base)
  for (const it of p.items) {
    const v = changes[it.id]
    if (v !== undefined && it.check && 'target' in it.check && typeof it.check.target === 'number') it.check.target = v
  }
  return p
}

/**
 * 结果里不能有 PDF 的文字：PDF 里每一行（去空白 6 个字以上）都不能在结果的 JSON 里出现。
 * 档案自己的说法里本来就有的词（“ABSTRACT”“CONTENTS”这类标题）不算。
 */
async function expectNoText(file: string, report: CheckReport) {
  const json = JSON.stringify(report)
  const own = JSON.stringify(BASE)
  const pages = await extractLines(new Uint8Array(fs.readFileSync(file)))
  let leaked = 0
  for (const p of pages)
    for (const l of p.lines) {
      const t = l.text.trim()
      if (t.replace(/\s+/g, '').length >= 6 && json.includes(t) && !own.includes(t)) leaked++
    }
  expect(leaked, '结果里出现了 PDF 的文字').toBe(0)
}

// ---------------------------------------------------------------- 独立量具

/** mutool 的一行：某页上基线在 y 附近（0.3 以内）的字，取最大字号的那些（上标不算）。 */
function muRow(chars: MuChar[][], page: number, y: number): MuChar[] {
  const near = (chars[page - 1] ?? []).filter((c) => c.c.trim() && Math.abs(c.y - y) <= 0.3)
  const max = Math.max(...near.map((c) => c.size))
  return near.filter((c) => c.size > max - 0.5)
}

/** mutool trace 里一页的横线：上沿、粗细（填充的扁矩形、描边的水平线段）。 */
function muRules(file: string, page: number): { top: number; thickness: number; x0: number; x1: number }[] {
  const xml = execFileSync('mutool', ['trace', file, String(page)], { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] })
  const out: { top: number; thickness: number; x0: number; x1: number }[] = []
  for (const m of xml.matchAll(/<(fill|stroke)_path\b([^>]*)>([\s\S]*?)<\/\1_path>/g)) {
    const [, kind, attrs, body] = m as unknown as [string, string, string, string]
    const t = (/transform="([^"]+)"/.exec(attrs)?.[1] ?? '1 0 0 1 0 0').split(' ').map(Number) as [number, number, number, number, number, number]
    const pts = [...body.matchAll(/<(?:moveto|lineto) x="([^"]+)" y="([^"]+)"/g)].map((p) => {
      const x = Number(p[1])
      const y = Number(p[2])
      return [t[0] * x + t[2] * y + t[4], t[1] * x + t[3] * y + t[5]] as [number, number]
    })
    if (pts.length < 2) continue
    const ys = pts.map((p) => p[1])
    const xs = pts.map((p) => p[0])
    if (kind === 'stroke') {
      const lw = Number(/linewidth="([^"]+)"/.exec(attrs)?.[1] ?? 1) * Math.hypot(t[2], t[3])
      if (Math.max(...ys) - Math.min(...ys) < 0.01) out.push({ top: ys[0]! - lw / 2, thickness: lw, x0: Math.min(...xs), x1: Math.max(...xs) })
    } else {
      const h = Math.max(...ys) - Math.min(...ys)
      if (h > 0 && h <= 3) out.push({ top: Math.min(...ys), thickness: h, x0: Math.min(...xs), x1: Math.max(...xs) })
    }
  }
  return out
}

interface Probe {
  what: string
  ours: number
  theirs: number
}

/**
 * 抽样核对：每条取第一处量到的值，用 mutool 独立量同一处。
 *   位置类（position）：mutool 那一行的基线；距离类（gap、pitch）：两行基线之差；
 *   左边距：那一行最左的字的左端；字号：那一行最靠近 x 的字的字号；页眉线：trace 里的上沿和粗细。
 */
function probes(file: string, trace: Trace, ids: string[]): Probe[] {
  const chars = mutoolChars(file)
  const out: Probe[] = []
  for (const id of ids) {
    const s = trace.get(id)?.find((x) => typeof x.value === 'number' || id === 'header.rule')
    if (!s) continue
    const { page, y, x } = s.where
    const metric = BASE.items.find((it) => it.id === id)!.check!.metric
    if (metric === 'position') out.push({ what: `${id} 第${page}页`, ours: s.value as number, theirs: muRow(chars, page, y)[0]!.y })
    else if (metric === 'gap' || metric === 'pitch') {
      const v = s.value as number
      out.push({ what: `${id} 第${page}页`, ours: v, theirs: muRow(chars, page, y)[0]!.y - muRow(chars, page, y - v)[0]!.y })
    } else if (metric === 'margin-left') out.push({ what: `${id} 第${page}页`, ours: s.value as number, theirs: Math.min(...muRow(chars, page, y).map((c) => c.x0)) })
    else if (metric === 'font-size') {
      const row = muRow(chars, page, y)
      const c = row.reduce((a, b) => (Math.abs(b.x0 - x!) < Math.abs(a.x0 - x!) ? b : a))
      out.push({ what: `${id} 第${page}页`, ours: s.value as number, theirs: c.size })
    } else if (metric === 'rule') {
      const r = muRules(file, page).filter((q) => q.top < 100 && q.x1 - q.x0 > 300)[0]!
      const m = /上沿 ([\d.]+)，粗 ([\d.]+)/.exec(String(s.value))!
      out.push({ what: `${id} 上沿 第${page}页`, ours: Number(m[1]), theirs: r.top })
      out.push({ what: `${id} 粗细 第${page}页`, ours: Number(m[2]), theirs: r.thickness })
    }
  }
  return out
}

function expectProbes(ps: Probe[], atLeast: number) {
  expect(ps.length, '抽样核对的数值个数').toBeGreaterThanOrEqual(atLeast)
  for (const p of ps) expect(Math.abs(p.ours - p.theirs), `${p.what}：引擎 ${p.ours}，mutool ${p.theirs}`).toBeLessThanOrEqual(0.02)
}

const PROBE_IDS = [
  'page.top', 'body.pitch', 'gap.body-body', 'h1.position', 'gap.h1-h2', 'gap.h2-body', 'gap.body-h2', 'gap.h2-h3', 'gap.body-h3', 'gap.h3-body', 'header.position', 'pagenum.position',
  'page.margin-left', 'body.size', 'h1.size', 'h2.size', 'h3.size',
  'table.size', 'table.pitch', 'gap.tcap-table', 'header.rule', 'toc.first', 'toc.l1.size', 'ref.pitch', 'gap.ref-ref', 'ref.size',
  'header.position.front', 'pagenum.position.front', 'header.rule.front',
]

/**
 * 范文上剩下的不通过项：都是范文自己前后不一致的地方（哪几处、为什么，写在档案这一项的 note 里）。
 * 档案的值改了、量法改了，这张表跟着变；多出来的不通过要先查是不是档案的值不对。
 */
const SAMPLE_FAILS = [
  'page.top', 'body.pitch', 'gap.body-body', 'body.indent', 'h1.position', 'gap.h3-body', 'header.position.front', 'header.rule.front', 'pagenum.position.front', 'pagenum.align',
  'gap.tcap-table', 'table.pitch', 'ref.align',
]

// ---------------------------------------------------------------- 引擎自己排的

describe.skipIf(!HAS_BASE || (!THESIS || !FONTS))(baseTitle(skipTitle('引擎排的论文第一章', { NLFM_THESIS_DIR: THESIS, NLFM_FONTS: FONTS })), () => {
  let dir: string
  let pdf: string
  let map: FlowEntry[]
  let withMap: Awaited<ReturnType<typeof run>>
  let without: Awaited<ReturnType<typeof run>>
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-check-'))
    const r = await render(tex2doc(path.join(THESIS!, 'ch1.tex'), 1), BASE, { fonts: fontTableFromDir(FONTS!) })
    pdf = path.join(dir, 'ch1.pdf')
    fs.writeFileSync(pdf, r.pdf)
    map = r.map
    fs.writeFileSync(path.join(dir, 'ch1.map.json'), JSON.stringify({ profile: BASE.id, entries: map }))
    withMap = await run(pdf, BASE, map)
    without = await run(pdf)
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('带对照表：量到的项全部通过，正文、各级标题、版心的项都量到了', () => {
    const r = withMap.report
    expect(r.labeling).toBe('map')
    expect(r.items.filter((x) => x.status === 'fail').map((x) => `${x.id}=${x.measured}`)).toEqual([])
    for (const id of ['page.margin-left', 'page.margin-right', 'page.top', 'body.pitch', 'body.indent', 'body.font', 'body.size', 'h1.position', 'h1.size', 'h1.bold', 'h1.label', 'gap.h1-h2', 'gap.h2-body', 'gap.body-h2', 'gap.body-h3', 'gap.h3-body', 'h2.font', 'h3.bold', 'cite.format'])
      expect(item(r, id).status, id).toBe('pass')
    expect(r.unlabeled).toBe(0)
  })

  it('不带对照表再查一遍：每一项的结论和量值都一样', () => {
    expect(without.report.labeling).toBe('features')
    for (const a of withMap.report.items) {
      const b = item(without.report, a.id)
      expect({ status: b.status, measured: b.measured, samples: b.samples }, a.id).toEqual({ status: a.status, measured: a.measured, samples: a.samples })
    }
  })

  it('改掉档案的三个值：只有这三项不通过，位置对，其余不变（带不带对照表都一样）', async () => {
    const bad = mutate(BASE, { 'body.pitch': 23.0, 'h1.size': 16, 'page.margin-left': 85 })
    for (const m of [map, undefined]) {
      const { report } = await run(pdf, bad, m)
      const fails = report.items.filter((x) => x.status === 'fail').map((x) => x.id)
      expect(fails.sort()).toEqual(['body.pitch', 'h1.size', 'page.margin-left'])
      expect(item(report, 'h1.size')).toMatchObject({ measured: 15, where: [{ page: 1, y: 117 }] })
      expect(item(report, 'body.pitch').failed).toBe(item(report, 'body.pitch').samples)
      expect(item(report, 'page.margin-left').where!.map((w) => w.page)).toEqual([...new Set(withMap.trace.get('page.margin-left')!.map((s) => s.where.page))])
      for (const a of withMap.report.items) {
        if (fails.includes(a.id)) continue
        const b = item(report, a.id)
        expect({ status: b.status, measured: b.measured }, a.id).toEqual({ status: a.status, measured: a.measured })
      }
    }
  })

  it('抽 10 个以上量出的数值，mutool 独立核对，差不超过 0.02', () => {
    expectProbes(probes(pdf, withMap.trace, PROBE_IDS), 10)
  })

  it('命令行 check：带不带对照表，--json 出检查结果；没有不通过的项退出码 0', () => {
    const a = spawnSync(process.execPath, [BIN, 'check', pdf, '--profile', BASE.id, '--map', path.join(dir, 'ch1.map.json'), '--json'], { encoding: 'utf8' })
    expect(a.status, a.stderr).toBe(0)
    const ra = JSON.parse(a.stdout) as CheckReport
    expect(ra.labeling).toBe('map')
    expect(ra.summary).toEqual(withMap.report.summary)
    const b = spawnSync(process.execPath, [BIN, 'check', pdf, '--profile', BASE.id], { encoding: 'utf8' })
    expect(b.status, b.stderr).toBe(0)
    expect(b.stdout).toContain('按档案特征认块')
  })
})

// ---------------------------------------------------------------- 论文的 LaTeX 成品、范文

describe.skipIf(!HAS_BASE || (!THESIS))(baseTitle(skipTitle('论文的 LaTeX 成品（main.pdf，没有对照表）', { NLFM_THESIS_DIR: THESIS })), () => {
  let got: Awaited<ReturnType<typeof run>>
  const file = () => path.join(THESIS!, 'main.pdf')
  beforeAll(async () => {
    got = await run(file())
  })

  it('一百页左右，30 秒内查完；每条不通过的都有位置', () => {
    const r = got.report
    expect(r.pages).toBeGreaterThan(50)
    expect(r.ms!).toBeLessThan(30_000)
    for (const x of r.items) if (x.status === 'fail') expect(x.where?.length, x.id).toBeGreaterThan(0)
  })

  it('照范文调过的版心、正文、标题、页眉页码通过', () => {
    for (const id of ['page.paper', 'page.margin-left', 'page.margin-right', 'page.top', 'body.latin', 'body.size', 'body.pitch', 'h1.size', 'h1.position', 'h1.align', 'h1.label', 'h2.size', 'h2.font', 'gap.body-h2', 'gap.h2-body', 'gap.h3-body', 'h3.bold', 'header.position', 'pagenum.position', 'tcap.label', 'ref.label'])
      expect(item(got.report, id).status, id).toBe('pass')
  })

  it('正文字体：宋体；不符的只有论文自己用楷体排的整行（引文段），没有零散认错的字', () => {
    // 论文里用 \kaishu 排的段落（quote 环境）没有对照表时认成正文，按规范它确实不是宋体，报不符是对的；有没有、在哪一页随论文的内容变。
    const s = got.trace.get('body.font')!
    const ok = s.filter((x) => x.ok)
    expect(new Set(ok.map((x) => x.value)), '通过的处都是宋体').toEqual(new Set(['SimSun']))
    expect(ok.length * 10, '宋体占绝大多数').toBeGreaterThan(s.length * 9)
    const bad = s.filter((x) => !x.ok)
    expect(new Set(bad.map((x) => x.value)), '不符的只有楷体').toEqual(bad.length ? new Set(['KaiTi']) : new Set())
    // 整行都是楷体：同一条基线上没有宋体的处
    for (const x of bad) expect(ok.some((y) => y.where.page === x.where.page && Math.abs(y.where.y! - x.where.y!) < 0.1), `第 ${x.where.page} 页 ${x.where.y} 那一行`).toBe(false)
  })

  it('满页的末行位置和行数：多数页命中；不命中的页只是在同一行距网格上少排了整行', () => {
    // LaTeX 分页时会让个别满页少排一两行（孤行控制、标题不落页底），哪一页少排随论文的内容变。
    // 这不是版心不对，所以不要求每一页都命中，只要求：命中的是多数，不命中的页末行仍落在行距网格上、只是早结束了整数行。
    const bottom = BASE.items.find((x) => x.id === 'page.bottom')!.check as { target: number }
    const pitch = BASE.items.find((x) => x.id === 'body.pitch')!.check as { target: number }
    const lines = BASE.items.find((x) => x.id === 'body.lines')!.check as { target: number }
    const b = got.trace.get('page.bottom')!
    const n = got.trace.get('body.lines')!
    expect(b.length).toBeGreaterThan(0)
    expect(b.filter((x) => x.ok).length * 2, '命中的页过半').toBeGreaterThan(b.length)
    for (const x of b) {
      const short = (bottom.target - (x.value as number)) / pitch.target
      expect(Math.abs(short - Math.round(short)) * pitch.target, `第 ${x.where.page} 页末行 ${x.value} 在行距网格上`).toBeLessThanOrEqual(item(got.report, 'page.bottom').tol!)
      expect(Math.round(short), `第 ${x.where.page} 页末行不超出版心`).toBeGreaterThanOrEqual(0)
    }
    expect(n.map((x) => x.where.page)).toEqual(b.map((x) => x.where.page))
    n.forEach((x, i) => {
      const short = Math.round((bottom.target - (b[i]!.value as number)) / pitch.target)
      expect(x.value, `第 ${x.where.page} 页行数`).toBe(lines.target - short)
    })
  })

  it('结果里没有论文的文字', async () => {
    await expectNoText(file(), got.report)
  })

  it('抽 10 个以上量出的数值，mutool 独立核对，差不超过 0.02', () => {
    expectProbes(probes(file(), got.trace, PROBE_IDS), 10)
  })
})

describe.skipIf(!HAS_BASE || (!SAMPLE))(baseTitle(skipTitle('范文（没有对照表）', { NLFM_SAMPLE_PDF: SAMPLE })), () => {
  let got: Awaited<ReturnType<typeof run>>
  beforeAll(async () => {
    got = await run(SAMPLE!)
  })

  it('30 秒内查完；每条不通过的都有位置', () => {
    expect(got.report.pages).toBeGreaterThan(50)
    expect(got.report.ms!).toBeLessThan(30_000)
    for (const x of got.report.items) if (x.status === 'fail') expect(x.where?.length, x.id).toBeGreaterThan(0)
  })

  it('档案取自范文的字体、字号、位置通过；量容差不小于 0.13', () => {
    for (const id of ['page.paper', 'page.margin-left', 'page.margin-right', 'body.lines', 'body.font', 'body.latin', 'body.size', 'body.align', 'gap.h1-h2', 'gap.body-h2', 'gap.h2-body', 'gap.body-h3', 'gap.body-tcap', 'h1.size', 'h1.font', 'h1.label', 'h2.size', 'h3.label', 'h4.size', 'header.size', 'header.position', 'header.rule', 'pagenum.position', 'pagenum.size', 'toc.first', 'toc.pitch', 'toc.l1.gap', 'toc.l2.indent', 'toc.l3.font', 'tcap.label', 'table.size', 'fcap.label', 'cite.format', 'cite.size', 'ref.size', 'ref.pitch', 'gap.ref-ref', 'ref.hang'])
      expect(item(got.report, id).status, id).toBe('pass')
    expect(item(got.report, 'body.pitch').tol).toBe(0.13)
  })

  it('剩下的不通过都是范文自己不一致的地方：哪几项是固定的，档案的说明里写着多少处里有几处', () => {
    const fails = got.report.items.filter((x) => x.status === 'fail')
    expect(fails.map((x) => x.id).sort()).toEqual([...SAMPLE_FAILS].sort())
    for (const f of fails) {
      const it = BASE.items.find((x) => x.id === f.id)!
      expect(it.note, f.id).toMatch(/\d+ 处里/)
      // 不合主流的只是少数（表内行距两种做法并存，不超过四成）
      expect(f.failed! / f.samples!, f.id).toBeLessThan(f.id === 'table.pitch' ? 0.4 : 0.5)
    }
  })

  it('结果里没有范文的文字', async () => {
    await expectNoText(SAMPLE!, got.report)
  })

  it('抽 10 个以上量出的数值，mutool 独立核对，差不超过 0.02', () => {
    expectProbes(probes(SAMPLE!, got.trace, PROBE_IDS), 10)
  })
})
