/**
 * P12 的七类失败各一条回归（不调模型，子 agent 换成假的；排版那几条用真引擎，要 NLFM_FONTS）：
 * 1. 拆格式被砍短：拆格式的预算从它第一个子 agent 真正开始算，排队不算；八个部位各自交、各自返工。
 * 2. 拆格式子 agent 没起来却记 ok：八个部位都交了（合格的项，或带原话说明规范没写）才算 ok；没交的再派，还不齐就 ok=false 照样往下排。
 * 3. 只帮我查（交了规范）却用了内置档案：循环里用准备段定的格式，不从 PDF 上猜学校。
 * 4. 查 Word 一分钟就失败：循环里查 Word 用准备段定的格式。
 * 5. 记账不对：每一步、每一轮的子 agent 起了、交了、超时、没起、失败都如实记；各段起止时间。
 * 6. “声明模板的一行写法不对”：拆格式时就按引擎的写法校验，不合的返工、拿掉，不带到排版。
 * 7. 超 30 分钟：循环的时间 = 30 分钟 − 准备段 − 留给模型的时间；拆格式的预算有上限。
 * 另：循环里子 agent 的修正统一重排进成品（排坏了整轮撤回）；一步步来排完第一遍停下。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type Profile } from '../src/engine.ts'
import { mergeAndCheck, wordingProblem, type Flat } from '../src/formatting.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState } from '../src/shared.ts'
import {
  type AgentsFile, adoptStrayFormat, applyRoundEdits, noEffectFeedback, areasToReview, deliver, draftFormat, FORMAT_SPLIT_OVER, FORMAT_TASK_PARTS, formatUnits, type Fanout, type FanoutOutcome, FILES, type FormatRecord, formatJobOf, load, loopBudget, loopBudgetMs, loopStopReason, prepare, PRIORITY, runAuto, STAGE_TIMING_FILE, type StageTimings, typesetLoop, type Work,
} from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import { MODEL_RESERVE_MS, MIN_LOOP_MS, STEP_BUDGET_MS, TOTAL_BUDGET_MS, type FanoutTask } from '../src/workflow.ts'
import { answerFanout } from './fake-fanout.ts'

import { BASE_ID, baseTitle, HAS_BASE } from './base.ts'
const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
const DOCX = path.join(SAMPLE, 'sample.docx')
const FONTS = process.env.NLFM_FONTS
/** 规范里逐字有的一句（说“规范没写这个部位”时抄的依据）。P13 起“规范没写”要过证据检查，这份规范除了目录那一条没有别的格式用语。 */
const QUOTE = '本规定适用于全校研究生学位论文的撰写。'
const SPEC = `${QUOTE}\n章的标题的字号：四号黑体加重\n各培养单位可以另行补充。\n`
const TOC_ITEM: Flat = {
  id: 'toc.h1-size', part: '目录', prop: '字号', level: 0, pairFrom: '', pairTo: '', say: '四号', value: '四号', valueType: 'string', unit: '字号名',
  source: 'spec', clause: '', quote: '章的标题的字号：四号黑体加重', measured: '', why: '', sampleValue: '',
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p12-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
const SPEC_FILE = path.join(tmp, 'spec.txt')
fs.writeFileSync(SPEC_FILE, SPEC)

let e: Engine
let answer: Map<string, string>
beforeAll(async () => {
  e = await engine()
  const raw = e.ingestFile(DOCX, {}).blocks
  const a: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
  answer = new Map(raw.map((b, i) => [b.id, a[i]!.role]))
})

function work(name: string, mode: SessionState['mode'], fanout: Fanout, agentic = true): Work {
  let state = initialState(name, mode)
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir, { recursive: true })
  return {
    session: name, mode, dir, fanout, agentic, cacheDir: path.join(tmp, `${name}-cache`),
    state: { get: () => state, apply: (p) => (state = applyPatch(state, p, state.rev + 1)) },
    url: (f) => `api/nlfm/file?session=${name}&name=${f}`,
  }
}

const empty = (tasks: readonly FanoutTask[]): FanoutOutcome => ({ results: tasks.map(() => null), stopReason: 'completed', runs: [], ms: 0 })

/**
 * 拆格式的假帮手：目录交一条合格的规范项，别的部位说明规范没写（抄原话）。
 * never：一直起不来（名额被占、预算不够起）；silentOnce：第一次起了但没交结构化结果；badDeclOnce：第一次交一条不合写法的声明模板。
 */
function formatFanout(opts: { never?: string[]; silentOnce?: string[]; badDeclOnce?: boolean; queueMs?: number; onFirst?: (info: { untilBefore?: number; startAt: number; untilAfter?: number }) => void } = {}) {
  const tries = new Map<string, number>()
  const seen: { round: string; ids: string[]; priority?: number; keepLane?: boolean; until?: number; budgetMs?: number }[] = []
  let first = true
  const fanout: Fanout = {
    async run(round, tasks, hooks, o = {}) {
      seen.push({ round, ids: tasks.map((t) => t.id), ...(o.priority !== undefined ? { priority: o.priority } : {}), ...(o.keepLane !== undefined ? { keepLane: o.keepLane } : {}), ...(typeof o.until === 'number' ? { until: o.until } : {}), ...(o.budgetMs !== undefined ? { budgetMs: o.budgetMs } : {}) })
      if (round !== 'format') return empty(tasks)
      const t = tasks[0]!
      const n = (tries.get(t.id) ?? 0) + 1
      tries.set(t.id, n)
      if (opts.never?.includes(t.id)) return { results: [null], stopReason: 'timeout', runs: [], ms: 1, notStarted: [0] }
      const until = () => (typeof o.until === 'function' ? o.until() : o.until)
      const untilBefore = until()
      if (opts.queueMs) await new Promise((r) => setTimeout(r, opts.queueMs))
      const at = Date.now()
      hooks?.start?.(t, { childId: `c-${t.id}-${n}`, at })
      if (first) { first = false; opts.onFirst?.({ ...(untilBefore !== undefined ? { untilBefore } : {}), startAt: at, ...(until() !== undefined ? { untilAfter: until()! } : {}) }) }
      hooks?.end?.(t, { outcome: 'completed', at: Date.now() })
      const run = { task: t.id, label: t.label, startedAt: at, endedAt: Date.now(), outcome: 'completed' }
      if (n === 1 && opts.silentOnce?.includes(t.id)) return { results: [null], stopReason: 'completed', runs: [run], ms: 1, failed: [0] }
      if (t.id === 'toc') return { results: [{ items: [TOC_ITEM] }], stopReason: 'completed', runs: [run], ms: 1 }
      if (t.id === 'cover' && opts.badDeclOnce && n === 1) {
        const decl: Flat = { ...TOC_ITEM, id: 'decl.original', part: '声明页', prop: '内容', slot: 'original', say: '原创性声明', value: '本人呈交的学位论文是本人在导师指导下独立完成的研究成果。', unit: '无', quote: QUOTE }
        return { results: [{ items: [decl] }], stopReason: 'completed', runs: [run], ms: 1 }
      }
      return { results: [{ items: [], notSpecified: { reason: '规范没有写这个部位的格式', quote: QUOTE } }], stopReason: 'completed', runs: [run], ms: 1 }
    },
  }
  return { fanout, tries, seen }
}

describe('1、2：拆格式交齐了才算拆完', () => {
  it('截止只有整篇那一条，每一份的预算从它自己起来算（P14 第 1 项）；八个部位都交了：ok，进缓存，再拆直接复用', async () => {
    const f = formatFanout({ queueMs: 30 })
    const w = work('fmt-ok', 'auto', f.fanout)
    const t0 = Date.now()
    const r = await draftFormat(w, { spec: SPEC_FILE, startedAt: t0 })
    expect(r.ok).toBe(true)
    expect(r.unprovidedAreas).toEqual([])
    // 每一份各领一次名额（只有「页面和正文」拆成三份，共 10 份），按 formatUnits 的先后排队；
    // 读入先领（0），拆格式在后（1）；截止都是“准备段开始 + 总预算 − 留给模型的 − 最短循环”，每一份自己的上限是 budgetMs（从它起来算），不留名额
    const fmt = f.seen.filter((s) => s.round === 'format')
    expect(fmt.map((s) => s.ids[0])).toEqual(formatUnits().map((u) => u.key))
    expect(fmt.every((s) => s.priority === PRIORITY.format && s.priority > PRIORITY.read && s.keepLane === undefined)).toBe(true)
    expect(new Set(fmt.map((s) => s.until)).size).toBe(1)
    expect(fmt[0]!.until).toBe(t0 + TOTAL_BUDGET_MS - MODEL_RESERVE_MS - MIN_LOOP_MS)
    expect(fmt.every((s) => s.budgetMs === STEP_BUDGET_MS.format)).toBe(true)
    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.ok).toBe(true)
    expect(rec.areas.every((a) => a.delivered)).toBe(true)
    expect(rec.areas.find((a) => a.id === 'toc')!.notSpecified).toBeUndefined()
    expect(rec.areas.find((a) => a.id === 'refs')!.notSpecified?.quote).toBe(QUOTE)
    expect(rec.specByArea?.toc).toBe(1)
    const again = formatFanout()
    const w2 = { ...work('fmt-ok-again', 'auto', again.fanout), cacheDir: w.cacheDir! }
    const r2 = await draftFormat(w2, { spec: SPEC_FILE })
    expect(r2.reusedCache).toBe(true)
    expect(again.seen).toEqual([])
  })

  it('一个部位的子 agent 一直起不来：再派到三次，还没交就 ok=false、列出是哪个部位，档案照样合并往下排，不进缓存；记账记“没起”，不记“交了”', async () => {
    const f = formatFanout({ never: ['refs'] })
    const w = work('fmt-missing', 'auto', f.fanout)
    const r = await draftFormat(w, { spec: SPEC_FILE })
    expect(r.ok).toBe(false)
    expect(r.unprovidedAreas).toEqual(['refs'])
    expect(f.tries.get('refs')).toBe(3)
    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.ok).toBe(false)
    expect(rec.areas.find((a) => a.id === 'refs')).toMatchObject({ delivered: false, tries: 3 })
    expect(rec.areas.find((a) => a.id === 'refs')!.why).toMatch(/预算内没交/)
    expect(fs.existsSync(path.join(w.dir, FILES.profile))).toBe(true)
    expect(fs.existsSync(path.join(w.cacheDir!, rec.cacheKey!, 'result.json'))).toBe(false)
    const agents = (await load<AgentsFile>(w, FILES.agents))!
    expect(agents.format!.notStarted).toHaveLength(3)
    expect(agents.format!.delivered).toBe(9)
    expect(agents.format!.started).toBe(9)
    expect(agents.format!.timedOut).toEqual([])
    // 下次同一份规范：上次没拆完，不复用，重拆
    const again = formatFanout()
    const r2 = await draftFormat({ ...work('fmt-missing-again', 'auto', again.fanout), cacheDir: w.cacheDir! }, { spec: SPEC_FILE })
    expect(r2.reusedCache).toBe(false)
    expect(r2.ok).toBe(true)
  })

  it('子 agent 起了但没交结构化结果：带说明再派一次，交了就算这个部位拆完', async () => {
    const f = formatFanout({ silentOnce: ['page-1'] })
    const w = work('fmt-silent', 'auto', f.fanout)
    const r = await draftFormat(w, { spec: SPEC_FILE })
    expect(r.ok).toBe(true)
    expect(f.tries.get('page-1')).toBe(2)
    const agents = (await load<AgentsFile>(w, FILES.agents))!
    expect(agents.format!.failed).toEqual(['页面和正文·纸张、页边距、装订、全文'])
    expect(agents.format!.rework).toBe(1)
  })

  it('说“规范没写这个部位”要有理由、逐字抄规范原话；抄不对不算交了', async () => {
    const f: Fanout = {
      async run(round, tasks, hooks) {
        if (round !== 'format') return empty(tasks)
        hooks?.start?.(tasks[0]!, { childId: 'c', at: Date.now() })
        return { results: [{ items: [], notSpecified: { reason: '没写', quote: '规范里没有这句话' } }], stopReason: 'completed', runs: [], ms: 1 }
      },
    }
    const w = work('fmt-badquote', 'auto', f)
    const r = await draftFormat(w, { spec: SPEC_FILE })
    expect(r.ok).toBe(false)
    expect(r.unprovidedAreas).toHaveLength(8)
    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.areas[0]!.problems.at(-1)!.join('\n')).toMatch(/找不到/)
    expect(rec.areas.every((a) => a.delivered === false)).toBe(true)
    // 拆成几份的部位组：每一份都要交
    expect(rec.areas.find((a) => a.id === 'page')!.chunks!.map((c) => c.delivered)).toEqual([false, false, false])
  })
})

// 加派（hedgedFormat）P13 删了：预算到点还一项没交的份改成再派一次，回归见 p13.spec.ts

describe('1：拆格式只把部位特别多的组拆开', () => {
  it('只有「页面和正文」（12 个部位）拆成 4 个部位一份；按第三次全跑的用时从长到短派；一份没交，整组就不算交了', async () => {
    const units = formatUnits()
    expect(units.map((u) => u.key)).toEqual(['cover', 'toc', 'figure', 'abstract', 'page-1', 'page-2', 'page-3', 'refs', 'header', 'heading'])
    expect(units.filter((u) => u.of > 1).every((u) => u.area.id === 'page' && u.parts.length <= FORMAT_TASK_PARTS)).toBe(true)
    expect(units.filter((u) => u.of === 1).every((u) => u.parts.length <= FORMAT_SPLIT_OVER)).toBe(true)
    const page = units.filter((u) => u.area.id === 'page')
    expect(page.flatMap((u) => u.parts)).toEqual([...page[0]!.area.parts])
    const f = formatFanout({ never: ['page-3'] })
    const w = work('fmt-chunk-missing', 'auto', f.fanout)
    const r = await draftFormat(w, { spec: SPEC_FILE })
    expect(r.ok).toBe(false)
    expect(r.unprovidedAreas).toEqual(['page'])
    const rec = (await load<FormatRecord>(w, FILES.format))!
    const log = rec.areas.find((a) => a.id === 'page')!
    expect(log.chunks!.map((c) => [c.key, c.delivered])).toEqual([['page-1', true], ['page-2', true], ['page-3', false]])
    expect(log.why).toMatch(/致谢/)
  })
})

describe('循环：子 agent 把会话目录名打错了', () => {
  it('写进了只差一两个字、没有 state.json 的目录：样式和固定页收回本会话；真的别的会话、差得多的目录不动', async () => {
    const root = path.join(tmp, 'stray', '.nlfm')
    const me = path.join(root, 'session-7d3ce7ab-e41e-47b6-b61f-f796743026d9')
    const typo = path.join(root, 'session-7d3ce7ab-e41e-47b6-b61f-f796743026d')
    const other = path.join(root, 'session-7d3ce7ab-e41e-47b6-b61f-f796743026e0')
    const far = path.join(root, 'session-00000000-0000-0000-0000-000000000000')
    for (const d of [me, typo, other, far]) fs.mkdirSync(path.join(d, 'format', 'pages'), { recursive: true })
    fs.writeFileSync(path.join(me, 'state.json'), '{}')
    fs.writeFileSync(path.join(other, 'state.json'), '{}')
    fs.writeFileSync(path.join(typo, 'format', 'selftest-refs.css'), '.p-ref { line-height: 20.8pt !important; }')
    fs.writeFileSync(path.join(typo, 'format', 'pages', 'cover.html'), '<p>封面</p>')
    fs.writeFileSync(path.join(typo, 'format', 'note.txt'), 'x')
    fs.writeFileSync(path.join(other, 'format', 'selftest-toc.css'), '.p-toc {}')
    fs.writeFileSync(path.join(far, 'format', 'selftest-toc.css'), '.p-toc {}')
    expect((await adoptStrayFormat({ dir: me })).sort()).toEqual(['format/pages/cover.html', 'format/selftest-refs.css'])
    expect(fs.readFileSync(path.join(me, 'format', 'selftest-refs.css'), 'utf8')).toMatch(/20\.8pt/)
    expect(fs.existsSync(path.join(me, 'format', 'selftest-toc.css'))).toBe(false)
    expect(fs.existsSync(path.join(typo, 'format', 'note.txt'))).toBe(true)
    // 再收一次没有东西了；本会话已有同名文件时不覆盖
    expect(await adoptStrayFormat({ dir: me })).toEqual([])
    fs.writeFileSync(path.join(typo, 'format', 'selftest-refs.css'), '.p-ref { color: red; }')
    expect(await adoptStrayFormat({ dir: me })).toEqual([])
    expect(fs.readFileSync(path.join(me, 'format', 'selftest-refs.css'), 'utf8')).toMatch(/20\.8pt/)
  })
})

describe('循环：写了样式却一点没起作用', () => {
  it('用上了的样式改动，这个部位重排前后量到的一个没变：下一轮告诉它多半是选择器没选中；变了的、没写样式的、分开试时撤回的不提', () => {
    const item = (id: string, part: string, measured: number, status = 'fail') => ({ id, part, prop: '行距', status, target: 23.4, measured }) as never
    const before = { summary: {}, items: [item('abs.pitch', '中文摘要', 20.8), item('toc.pitch', '目录', 18), item('ref.pitch', '参考文献', 15)] } as never
    const after = { summary: {}, items: [item('abs.pitch', '中文摘要', 20.8), item('toc.pitch', '目录', 20), item('ref.pitch', '参考文献', 15)] } as never
    const custom = ['format/selftest-abstract.css', 'format/selftest-toc.css', 'format/selftest-refs.css']
    const fb = noEffectFeedback(before, after, custom)
    expect([...fb.keys()].sort()).toEqual(['abstract', 'refs'])
    expect(fb.get('abstract')).toMatch(/一个没变.*选择器/)
    // 分开试时只留下了 toc 和 refs：abstract 已经撤回，不提
    expect([...noEffectFeedback(before, after, custom, ['toc', 'refs']).keys()]).toEqual(['refs'])
    expect(noEffectFeedback(before, after, []).size).toBe(0)
  })
})

describe('6：声明模板的写法', () => {
  it('声明页的内容（原创性、版权、AI 使用声明）是整页模板，每行要写成“种类|文字”；只是要求的话不是模板', () => {
    const item = (value: string, slot = 'original') => ({ id: 'd', part: '声明页', prop: '内容', slot, say: '', value, unit: '无', source: { kind: 'spec' } }) as unknown as Parameters<typeof wordingProblem>[0]
    expect(wordingProblem(item('T|原创性声明\nP|本人郑重声明……\nS|作者签名：\nD|日期：　年　月　日'))).toBeUndefined()
    expect(wordingProblem(item('本人呈交的学位论文是本人独立完成的研究成果。'))).toMatch(/种类\|文字/)
    expect(wordingProblem(item('T|版权声明\n本论文版权归学校所有', 'copyright'))).toMatch(/本论文版权归学校所有/)
    // 别的 slot（标题、签名栏这些）不按模板查
    expect(wordingProblem(item('原创性声明', 'title'))).toBeUndefined()
  })

  it('拆格式时交了不合写法的模板：只拿掉这一条、记“没拆出来”，不退回（P14 第 2 项），最后档案里没有这一条，排版不会因它报错', async () => {
    const f = formatFanout({ badDeclOnce: true })
    const w = work('fmt-decl', 'auto', f.fanout)
    const r = await draftFormat(w, { spec: SPEC_FILE })
    // 这一份只交了这一条：拿掉以后一项合格的都没有，按“没交合格的”再派一次（不是因为写法退回）
    expect(f.tries.get('cover')).toBe(2)
    expect(r.ok).toBe(true)
    const profile = (await load<Profile>(w, FILES.profile))!
    for (const it of profile.items.filter((x) => x.part === '声明页' && x.prop === '内容' && ['original', 'copyright', 'ai'].includes(x.slot ?? ''))) {
      expect(String(it.value).split('\n').every((l) => /^[TPHKSD]\|/.test(l))).toBe(true)
    }
    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.droppedItems!.find((d) => d.id === 'decl.original')!.why).toMatch(/种类\|文字/)
    // 合并时拿掉（不进档案）
    const bad: Flat = { ...TOC_ITEM, id: 'decl.x', part: '声明页', prop: '内容', slot: 'original', value: '本人郑重声明', unit: '无', quote: QUOTE }
    const m = mergeAndCheck(e, new Map([['cover', [bad]]]), SPEC)
    expect(m.bad.has('decl.x')).toBe(true)
  })

  it('模板第一行写成小标题（H|）的，按这一份声明的标题（T|）排：排版器只按标题的位置排这一页', () => {
    const decl: Flat = { ...TOC_ITEM, id: 'decl.copyright', part: '声明页', prop: '内容', slot: 'copyright', say: '版权使用授权说明', value: 'H|学位论文版权使用授权说明\nP|本人完全了解学校有关保留、使用学位论文的规定。\nS|作者签名：', unit: '无', quote: QUOTE }
    const m = mergeAndCheck(e, new Map([['cover', [decl]]]), SPEC)
    expect(m.bad.has('decl.copyright')).toBe(false)
    const it = m.profile.items.find((x) => x.part === '声明页' && x.prop === '内容' && x.slot === 'copyright')!
    expect(String(it.value).split('\n')[0]).toBe('T|学位论文版权使用授权说明')
    expect(String(it.value).split('\n').slice(1)).toEqual(['P|本人完全了解学校有关保留、使用学位论文的规定。', 'S|作者签名：'])
  })
})

describe('5、7：时间和记账', () => {
  it('循环的时间 = 30 分钟 − 准备段 − 之前循环用掉的 − 留给模型的；至少 6 分钟', () => {
    expect(loopBudgetMs(9 * 60_000)).toBe(TOTAL_BUDGET_MS - MODEL_RESERVE_MS - 9 * 60_000)
    expect(loopBudgetMs(9 * 60_000, 3 * 60_000)).toBe(TOTAL_BUDGET_MS - MODEL_RESERVE_MS - 12 * 60_000)
    expect(loopBudgetMs(40 * 60_000)).toBe(MIN_LOOP_MS)
    // 一键排完按墙钟：准备段之后排版员模型想了 3 分钟，也从循环里扣掉
    const t0 = 1_000_000
    const timings = { prepare: { startedAt: t0, endedAt: t0 + 8 * 60_000, ms: 8 * 60_000, calls: 1, totalMs: 8 * 60_000 } }
    expect(loopBudget('auto', timings, t0 + 11 * 60_000)).toBe(TOTAL_BUDGET_MS - MODEL_RESERVE_MS - 11 * 60_000)
    expect(loopBudget('step', timings, t0 + 11 * 60_000)).toBe(TOTAL_BUDGET_MS - MODEL_RESERVE_MS - 8 * 60_000)
    expect(loopBudget('auto', timings, t0 + 40 * 60_000)).toBe(MIN_LOOP_MS)
    // 拆格式这一段的预算 + 循环的最短时间 + 留给模型的，不超过 30 分钟
    expect(STEP_BUDGET_MS.format + MIN_LOOP_MS + MODEL_RESERVE_MS + 3 * 60_000).toBeLessThanOrEqual(TOTAL_BUDGET_MS)
  })

  it('循环停在哪：没改动、问题都有归属、连着两轮排坏、轮数、时间', () => {
    expect(loopStopReason({ changed: false, unresolved: 3, elapsedMs: 0, round: 1 })).toBe('no-change')
    expect(loopStopReason({ changed: true, unresolved: 0, elapsedMs: 0, round: 1 })).toBe('assigned')
    expect(loopStopReason({ changed: true, unresolved: 3, elapsedMs: 0, round: 1, rejectedInARow: 2 })).toBe('rejected')
    expect(loopStopReason({ changed: true, unresolved: 3, elapsedMs: 0, round: 3 })).toBe('rounds')
    expect(loopStopReason({ changed: true, unresolved: 3, elapsedMs: 0, round: 1, leftMs: 60_000 })).toBe('budget')
    expect(loopStopReason({ changed: true, unresolved: 3, elapsedMs: 0, round: 1, leftMs: 10 * 60_000 })).toBe('continue')
  })

  it('派哪些部位：第一轮有没过、没量的部位；之后只派还有没归属的不过项的部位；文字对不上加查页面和正文', () => {
    const report = { items: [
      { id: 'a', part: '一级标题', status: 'fail' }, { id: 'b', part: '参考文献', status: 'unmeasured' }, { id: 'c', part: '目录', status: 'fail' },
    ] } as never
    expect(areasToReview(report, { textSame: true }, { first: true })).toEqual(['headings', 'toc', 'references'])
    expect(areasToReview(report, { textSame: true }, { first: false, settled: new Map([['c', 'source']]) })).toEqual(['headings'])
    expect(areasToReview(report, { textSame: false }, { first: false, settled: new Map([['a', 'engine'], ['c', 'user']]) })).toEqual(['page-body'])
  })

  it('准备段：读入先排进名额池，拆格式等它排上再派（P14 改：冒烟真跑拆格式先占满名额，读入在名额外等了 5 分钟）；各段的起止记进 stage-timing.json，三段首尾相接', async () => {
    const order: string[] = []
    const f = formatFanout()
    const fanout: Fanout = {
      async run(round, tasks, hooks, o) {
        order.push(round)
        if (round === 'format') return f.fanout.run(round, tasks, hooks, o)
        return empty(tasks)
      },
    }
    const w = work('prepare-gate', 'auto', fanout)
    const r = await prepare(w, { path: DOCX, name: 'sample.docx' }, { spec: SPEC_FILE })
    expect(r.parallel).toBe(true)
    // 结果里告诉排版员下一步：缺的必需项、没拆完的部位不挡路（第一次真跑有一例一步步来把“缺脚注线长度”当成卡住，停在准备段）
    expect((r as { next?: string }).next).toMatch(/nlfm_loop/)
    expect((r as { next?: string }).next).toMatch(/missingForTypeset.*不挡路/)
    // 读入阶段改为纯确定性引擎执行（不再派无效 read 子 agent），拆格式直接启动；各段起止正常记入 stage-timing.json
    await formatJobOf(w)?.done
    expect(order.includes('read')).toBe(false)
    expect(order.indexOf('format')).toBeGreaterThanOrEqual(0)
    const t = (await load<StageTimings>(w, STAGE_TIMING_FILE))!
    expect(t.prepare!.ms).toBe(t.prepare!.endedAt - t.prepare!.startedAt)
    expect(t.prepare!.calls).toBe(1)
  }, 60_000)

  it('格式有缓存时准备段不卡住：读入照常派，拆格式不派', async () => {
    const f1 = formatFanout()
    const w1 = work('prepare-cache-1', 'auto', f1.fanout)
    await prepare(w1, { path: DOCX, name: 'sample.docx' }, { spec: SPEC_FILE })
    // 一键排完的拆格式在后台跑（P14），交齐了才写缓存
    await formatJobOf(w1)?.done
    const rounds: string[] = []
    const w2 = { ...work('prepare-cache-2', 'auto', { async run(round, tasks) { rounds.push(round); return empty(tasks) } }), cacheDir: w1.cacheDir! }
    const r = await Promise.race([
      prepare(w2, { path: DOCX, name: 'sample.docx' }, { spec: SPEC_FILE }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('准备段卡住了')), 30_000)),
    ]) as Awaited<ReturnType<typeof prepare>>
    expect((r.format as { reusedCache?: boolean }).reusedCache).toBe(true)
    expect(rounds).not.toContain('format')
  }, 60_000)
})

describe.skipIf(!FONTS)('3、4 和循环（要 NLFM_FONTS）', () => {
  let pdf: string
  beforeAll(async () => {
    const w = work('base', 'auto', answerFanout(answer, { title: 'b4' }), false)
    await runAuto(w, { path: DOCX, name: '合成样例论文.docx' }, { profile: BASE_ID })
    pdf = path.join(w.dir, FILES.pdf)
  }, 180_000)

  // 不交规范时从 PDF 上认学校：要 PDF 上的校名有内置档案。sample.docx 自带“示例大学”封面和两份声明（修掉重复声明 bug 后不再混入模板校名），
  // 因此用不带原稿封面声明的最小正文按基线档案排出一份带学校模板声明的 PDF 来测认学校
  it.skipIf(!HAS_BASE)(baseTitle('只帮我查（没交规范）：同一份 PDF 会被认成内置的学校档案'), async () => {
    const bareMd = path.join(tmp, 'bare-for-school-guess.md')
    fs.writeFileSync(bareMd, '# 第一章 绪论\n\n正文第一段内容。\n')
    const wSchool = work('base-school', 'auto', answerFanout(new Map([['b1', 'heading1'], ['b2', 'body']]), {}), false)
    await runAuto(wSchool, { path: bareMd, name: '合成正文.md' }, { profile: BASE_ID })
    const schoolPdf = path.join(wSchool.dir, FILES.pdf)
    const guess = work('check-guess', 'check', formatFanout().fanout, false)
    await prepare(guess, { path: schoolPdf, name: 'paper.pdf' })
    const g = await typesetLoop(guess) as { result: { profile: string } }
    expect(g.result.profile).toBe(BASE_ID)
  }, 180_000)

  it('只帮我查（交了规范和范文）：循环按准备段拆出的格式查，不从 PDF 上猜学校', async () => {
    const w = work('check-spec', 'check', formatFanout().fanout, false)
    const p = await prepare(w, { path: pdf, name: 'paper.pdf' }, { spec: SPEC_FILE, sample: pdf })
    expect((p.format as { profile: string }).profile).toBe('from-spec')
    expect(fs.existsSync(path.join(w.dir, FILES.sample))).toBe(true)
    const r = await typesetLoop(w) as { result: { profile: string; profileName: string } }
    expect(r.result.profile).toBe('from-spec')
    expect(r.result.profileName).toBe('你交的规范和范文拆出的格式')
    const d = await deliver(w)
    expect(path.basename(d.files[0]!.path)).toMatch(/检查报告/)
  }, 180_000)

  it('查 Word：循环用准备段定的格式（拆的或选的内置档案），不报“要先定格式”', async () => {
    const lazy: Fanout = { async run(round, tasks, hooks, o) { return round === 'format' ? formatFanout().fanout.run(round, tasks, hooks, o) : { results: tasks.map(() => ({ items: [], summary: '没看出问题' })), stopReason: 'completed', runs: [], ms: 0 } } }
    const w = work('check-word-spec', 'check', lazy)
    await prepare(w, { path: DOCX, name: 'wrong.docx' }, { spec: SPEC_FILE, sample: DOCX })
    expect(fs.existsSync(path.join(w.dir, FILES.sample))).toBe(false)
    const t0 = Date.now()
    const r = await typesetLoop(w) as { result: { profile: string; check: { pass: number; fail: number; unmeasured: number } } }
    expect(r.result.profile).toBe('from-spec')
    expect(r.result.check.unmeasured).toBeGreaterThan(0)
    expect(Date.now() - t0).toBeLessThan(60_000)
    const w2 = work('check-word-builtin', 'check', lazy)
    await prepare(w2, { path: DOCX, name: 'wrong.docx' }, { profile: BASE_ID })
    const r2 = await typesetLoop(w2) as { result: { profile: string } }
    expect(r2.result.profile).toBe(BASE_ID)
  }, 180_000)

  /** 循环里的假帮手：认结构按标准答案；查证并改时，第一个被派的部位写一份样式（排坏或不排坏；给了 css2 时第二个部位再写一份），别的部位说没过的是原稿的问题。 */
  function loopFanout(css: string, css2?: string) {
    const label = answerFanout(answer, { title: 'b4' })
    let wrote = 0
    let w: Work | undefined
    const fanout: Fanout = {
      async run(round, tasks, hooks, o) {
        if (round === 'label') return label.run(round, tasks, hooks, o)
        if (round !== 'selftest') return empty(tasks)
        const report = JSON.parse(fs.readFileSync(path.join(w!.dir, FILES.check), 'utf8')) as { items: { id: string; part: string; status: string }[] }
        const results = tasks.map((t, i) => {
          hooks?.start?.(t, { childId: `c-${t.id}`, at: Date.now() })
          const text = wrote === 0 ? (i === 0 ? css : i === 1 ? css2 : undefined) : undefined
          const write = text !== undefined
          if (write) {
            fs.mkdirSync(path.join(w!.dir, 'format'), { recursive: true })
            fs.writeFileSync(path.join(w!.dir, 'format', `selftest-${t.id}.css`), text)
          }
          return {
            checked: 3, issues: 1, fixed: write ? 1 : 0,
            remaining: write ? [] : report.items.filter((x) => x.status === 'fail').map((x) => ({ id: x.id, reason: '原稿就是这样', owner: 'source' })),
            mentions: ['正文字号'], report: '看过了', edits: [], labels: [],
          }
        })
        wrote += 1
        return { results, stopReason: 'completed', runs: tasks.map((t) => ({ task: t.id, label: t.label, startedAt: Date.now() })), ms: 1 }
      },
    }
    return { fanout, bind: (x: Work) => { w = x } }
  }
  const sha = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex')
  /** 独立量具（mutool 的 stext）看 PDF 里有没有这个颜色的字。 */
  const pdfHasColor = (f: string, color: string) => execFileSync('mutool', ['draw', '-q', '-F', 'stext', '-o', '-', f], { maxBuffer: 256 << 20 }).toString().includes(`color="${color}"`)

  it('封面和声明页的版面（P14 第 5 项）：交了规范的，排完第一遍在后台派一个子 agent 写草稿，交了由循环统一重排一次；NLFM_COVER_AGENT=0 不派', async () => {
    for (const on of [true, false]) {
      const f = loopFanout('.p-body { color: #0000ff !important; }\n')
      const sent: string[] = []
      const detached: Fanout = {
        async run(round, tasks) {
          sent.push(...tasks.map((t) => t.id))
          fs.mkdirSync(path.join(w.dir, 'format', 'cover-draft'), { recursive: true })
          fs.writeFileSync(path.join(w.dir, 'format', 'cover-draft', 'cover.html'), '<style>.t{font-size:22pt;text-align:center}</style><div class="t">{{题目}}</div>')
          return { results: tasks.map(() => ({ pages: ['cover'], report: '写了封面' })), stopReason: 'completed', runs: [], ms: 1 }
        },
      }
      const w = { ...work(`cover-agent-${on}`, 'auto', f.fanout), detachedFanout: detached }
      f.bind(w)
      await prepare(w, { path: DOCX, name: '合成样例论文.docx' }, { profile: BASE_ID })
      fs.writeFileSync(path.join(w.dir, FILES.formatInput), JSON.stringify({ specText: '', got: [], sample: [], specFile: DOCX }))
      const prev = process.env.NLFM_COVER_AGENT
      if (!on) process.env.NLFM_COVER_AGENT = '0'
      try {
        await typesetLoop(w)
      } finally {
        if (prev === undefined) delete process.env.NLFM_COVER_AGENT
        else process.env.NLFM_COVER_AGENT = prev
      }
      const build = (await load<{ loop: { formatMerges?: { areas: string[]; accepted: boolean }[] } }>(w, FILES.build))!
      const merged = (build.loop.formatMerges ?? []).filter((x) => x.areas.includes('cover'))
      if (on) {
        expect(sent).toEqual(['cover-design'])
        // 交了的草稿统一重排过一次：收了，或者核对、重排没过照内置的排法排、交付说明写明
        expect(merged).toHaveLength(1)
        const notes = (await load<string[]>(w, FILES.fallbacks)) ?? []
        if (merged[0]!.accepted) expect(fs.existsSync(path.join(w.dir, 'format', 'pages', 'cover.html')) || notes.some((x) => /封面/.test(x))).toBe(true)
        else expect(notes.some((x) => /封面/.test(x))).toBe(true)
      } else {
        expect(sent).toEqual([])
        expect(merged).toHaveLength(0)
      }
    }
  }, 600_000)

  it('循环：子 agent 写的样式在这一轮所有子 agent 交了以后统一重排，比上一版不差就成了交付的那一版（成品里有这处修正）；每一轮的账都记下', async () => {
    const f = loopFanout('.p-body { color: #0000ff !important; }\n')
    const w = work('loop-accept', 'auto', f.fanout)
    f.bind(w)
    await prepare(w, { path: DOCX, name: '合成样例论文.docx' }, { profile: BASE_ID })
    const r = await typesetLoop(w) as { finalRound: number; rounds: { round: number; typeset: { how: string; accepted: boolean } }[] }
    expect(r.finalRound).toBe(2)
    expect(r.rounds[1]).toMatchObject({ round: 2, typeset: { how: 'retypeset', accepted: true } })
    const build = (await load<{ typesetRound: number; finalRound: number; wordRound?: number }>(w, FILES.build))!
    expect(build.typesetRound).toBe(2)
    expect(build.finalRound).toBe(2)
    // 成品里有这处修正：独立量具看到正文是样式里写的颜色
    const d = await deliver(w)
    const delivered = d.files.find((x) => x.path.endsWith('.pdf'))!.path
    expect(sha(delivered)).toBe(sha(path.join(w.dir, FILES.pdf)))
    expect(pdfHasColor(delivered, '#0000ff')).toBe(true)
    const agents = (await load<AgentsFile>(w, FILES.agents))!
    expect(agents.rounds!.find((x) => x.round === 1)!.steps.label!.delivered).toBeGreaterThan(0)
    expect(agents.rounds!.find((x) => x.round === 1)!.steps.selftest!.started).toBeGreaterThan(0)
    const t = (await load<StageTimings>(w, STAGE_TIMING_FILE))!
    expect(t.loop!.rounds!.map((x) => x.round)).toEqual([1, 2])
    expect(t.loop!.rounds![0]!.parts).toHaveProperty('review')
    expect(t.loop!.rounds![1]!.parts).toHaveProperty('retypeset')
    expect(t.deliver!.endedAt).toBeGreaterThanOrEqual(t.loop!.endedAt)
  }, 240_000)

  it('循环：统一重排后不过的项变多，这一轮的改动整轮撤回，交付的还是上一版', async () => {
    const f = loopFanout('.p-body { font-size: 30pt !important; line-height: 40pt !important; }\n')
    const w = work('loop-reject', 'auto', f.fanout)
    f.bind(w)
    await prepare(w, { path: DOCX, name: '合成样例论文.docx' }, { profile: BASE_ID })
    let firstPdf = ''
    const orig = w.fanout.run.bind(w.fanout)
    w.fanout = { run: async (round, tasks, hooks, o) => { if (round === 'selftest' && !firstPdf) firstPdf = sha(path.join(w.dir, FILES.pdf)); return orig(round, tasks, hooks, o) } }
    const r = await typesetLoop(w) as { finalRound: number; rounds: { typeset: { accepted: boolean; why?: string } }[] }
    expect(r.finalRound).toBe(1)
    expect(r.rounds[1]!.typeset.accepted).toBe(false)
    expect(sha(path.join(w.dir, FILES.pdf))).toBe(firstPdf)
    expect(fs.readdirSync(path.join(w.dir, 'format')).filter((x) => x.endsWith('.css'))).toEqual([])
    const build = (await load<{ typesetRound: number; finalRound: number }>(w, FILES.build))!
    expect(build.typesetRound).toBe(build.finalRound)
  }, 240_000)

  it('循环：整轮一起排排坏了，按部位一份一份加上去重排；好的那份留下进成品，坏的那份撤回', async () => {
    const f = loopFanout('.p-body { color: #0000ff !important; }\n', '.p-body { font-size: 30pt !important; line-height: 40pt !important; }\n')
    const w = work('loop-isolate', 'auto', f.fanout)
    f.bind(w)
    // 该用例要求第 1 轮至少派发 2 个部位分别写入好/坏两份样式：无本机基线档案时选用随包的非通用规范档案（generic-cn 全为 default 项且双面空白页修复后仅剩单部位不符）
    const isolateProfileId = HAS_BASE ? BASE_ID : (Object.keys(e.BUILTIN_PROFILES).find((k) => k !== 'generic-cn') ?? BASE_ID)
    await prepare(w, { path: DOCX, name: '合成样例论文.docx' }, { profile: isolateProfileId })
    const r = await typesetLoop(w) as { finalRound: number; rounds: { round: number; typeset: { accepted: boolean; why?: string } }[] }
    expect(r.finalRound).toBe(2)
    expect(r.rounds[1]!.typeset.accepted).toBe(true)
    expect(r.rounds[1]!.typeset.why).toMatch(/按部位分开试/)
    const build = (await load<{ loop: { rounds: { changes?: { kept?: string[]; dropped?: string[] } }[] } }>(w, FILES.build))!
    const ch = build.loop.rounds[0]!.changes!
    expect(ch.kept).toHaveLength(1)
    expect(ch.dropped).toHaveLength(1)
    const css = fs.readdirSync(path.join(w.dir, 'format')).filter((x) => x.endsWith('.css'))
    expect(css).toHaveLength(1)
    expect(fs.readFileSync(path.join(w.dir, 'format', css[0]!), 'utf8')).toContain('#0000ff')
    const d = await deliver(w)
    expect(pdfHasColor(d.files.find((x) => x.path.endsWith('.pdf'))!.path, '#0000ff')).toBe(true)
  }, 300_000)

  it('循环：子 agent 交的格式项改动由代码核对后改进档案；规范来的项要逐字抄规范原话', async () => {
    const w = work('round-edits', 'auto', formatFanout().fanout, false)
    await prepare(w, { path: DOCX, name: 'sample.docx' }, { spec: SPEC_FILE })
    const profile = (await load<Profile>(w, FILES.profile))!
    const spec = profile.items.find((x) => x.source.kind === 'spec' && typeof x.value === 'string')!
    const other = profile.items.find((x) => x.source.kind === 'default' && typeof x.value === 'number')!
    const r = await applyRoundEdits(w, e, [
      { area: 'toc', profile: [{ id: spec.id, value: '小三', unit: spec.unit, why: '规范写的是小三', quote: '不是规范里的话' }], labels: [] },
      { area: 'page', profile: [{ id: other.id, value: String(Number(other.value) + 1), unit: other.unit, why: '量出来差一点', quote: '' }], labels: [{ block: 'nope', role: 'body', why: 'x' }] },
    ], 1)
    expect(r.rejected.join('\n')).toMatch(/逐字抄/)
    expect(r.rejected.join('\n')).toMatch(/改不了 nope 的标签/)
    expect(r.applied).toHaveLength(1)
    const after = (await load<Profile>(w, FILES.profile))!
    expect(after.items.find((x) => x.id === other.id)!.value).toBe(Number(other.value) + 1)
    expect(after.items.find((x) => x.id === other.id)!.note).toMatch(/排版循环第 1 轮/)
    expect(after.items.find((x) => x.id === spec.id)!.value).toBe(spec.value)
  }, 60_000)

  it('一步步来：排完第一遍停下（交付不了）；再调一次接着查证并改，交的是最后一轮', async () => {
    const f = loopFanout('.p-body { color: #0000ff !important; }\n')
    const w = work('step-pause', 'step', f.fanout)
    f.bind(w)
    await prepare(w, { path: DOCX, name: '合成样例论文.docx' }, { profile: BASE_ID })
    const first = await typesetLoop(w) as { paused?: boolean; finalRound: number }
    expect(first.paused).toBe(true)
    await expect(deliver(w)).rejects.toThrow(/停在第一遍/)
    const second = await typesetLoop(w) as { paused?: boolean; finalRound: number }
    expect(second.paused).toBeUndefined()
    expect(second.finalRound).toBe(2)
    const t = (await load<StageTimings>(w, STAGE_TIMING_FILE))!
    expect(t.loop!.calls).toBe(2)
    const d = await deliver(w)
    expect((d as { finalRound?: number }).finalRound).toBe(2)
  }, 300_000)
})
