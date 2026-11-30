/** P10：每步的预算用完时，交了的照用、没交的退回规则并记下是谁；认 PDF 的块拼成对照表；子 agent 写的样式并进档案。 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type Profile } from '../src/engine.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState, StatePatch } from '../src/shared.ts'
import { type Fanout, type FanoutOutcome, FILES, labelParts, load, mapFromRecognized, readPaper, type StepAgents, withCustom, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import { answerFanout } from './fake-fanout.ts'
import { FANOUT_SCRIPT, remainingBudget, RESULT_MARK, STEP_BUDGET_MS, TOTAL_BUDGET_MS } from '../src/workflow.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
const DOCX = path.join(SAMPLE, 'sample.docx')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-budget-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

let e: Engine
let answer: Map<string, string>
beforeAll(async () => {
  e = await engine()
  const raw = e.ingestFile(DOCX, {}).blocks
  const a: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
  answer = new Map(raw.map((b, i) => [b.id, a[i]!.role]))
})

function work(name: string, fanout: Fanout, agentic = true): Work {
  let state = initialState(name, 'auto')
  const patches: StatePatch[] = []
  return {
    session: name, mode: 'auto', dir: path.join(tmp, name, '.nlfm', name), fanout, agentic,
    state: { get: () => state, apply: (p) => (patches.push(p), (state = applyPatch(state, p, state.rev + 1))) },
    url: (f) => `api/nlfm/file?session=${name}&name=${f}`,
  }
}

describe('预算', () => {
  it('拆格式这一段的预算从它第一个子 agent 真正开始算，留得出循环的时间；脚本每交回一项就发一行结果日志', () => {
    const { read, format, label, build, selftest } = STEP_BUDGET_MS
    // formal-20261118-0630：拆格式第一次 120–460 秒、返工约 120 秒，8 分钟内交齐；再长一篇就超 30 分钟
    expect(format).toBeGreaterThanOrEqual(8 * 60_000)
    expect(format).toBeLessThanOrEqual(10 * 60_000)
    expect(read + label + build + selftest).toBeLessThanOrEqual(30 * 60_000)
    expect(FANOUT_SCRIPT).toContain(RESULT_MARK)
  })

  it('排版、自测的预算 = 30 分钟减去前面各步实际用时，排版至少 5 分钟、自测至少 3 分钟', () => {
    expect(TOTAL_BUDGET_MS).toBe(30 * 60_000)
    expect(remainingBudget('build', 4 * 60_000)).toBe(26 * 60_000)
    expect(remainingBudget('build', 28 * 60_000)).toBe(5 * 60_000)
    expect(remainingBudget('selftest', 20 * 60_000)).toBe(10 * 60_000)
    expect(remainingBudget('selftest', 29 * 60_000)).toBe(3 * 60_000)
  })

  it('认结构超时：交了的段照用子 agent 的标签，没交的段退回规则，agents.json 和状态里记下是哪几段', async () => {
    const real = answerFanout(answer)
    let budget: number | undefined
    const late = new Set(['s4', 's6'])
    const fanout: Fanout = {
      async run(round, tasks, hooks, opts) {
        if (round === 'read') return { results: tasks.map(() => ({ missing: [], notes: [], summary: 'ok' })), stopReason: 'completed', runs: [], ms: 1 }
        budget = opts?.budgetMs
        const out: FanoutOutcome = await real.run(round, tasks, hooks)
        const timedOut = tasks.flatMap((t, i) => (late.has(t.id) ? [i] : []))
        return { ...out, results: out.results.map((r, i) => (timedOut.includes(i) ? null : r)), stopReason: 'timeout', timedOut, budgetMs: opts?.budgetMs }
      },
    }
    const w = work('label-timeout', fanout)
    await readPaper(w, { path: DOCX, name: '合成样例论文.docx' })
    const r = await labelParts(w)
    expect(budget).toBeGreaterThan(0)
    expect(budget).toBeLessThanOrEqual(STEP_BUDGET_MS.label)
    expect(r.fallback.sort()).toEqual(['第一章 绪论', '第三章 案例分析与实证检验'].sort())
    const agents = (await load<Record<string, StepAgents>>(w, FILES.agents))!
    expect(agents.label!.timedOut.sort()).toEqual(['第一章 绪论', '第三章 案例分析与实证检验'].sort())
    expect(agents.label!.delivered).toBe(6)
    expect(agents.label!.rework).toBe(0)
    // readPaper 已去除无下游消费的 LLM 子 agent，不再在 agents.read 上消耗并发名额
    expect(agents.read?.started ?? 0).toBe(0)
    expect(agents.read?.delivered ?? 0).toBe(0)
    expect(w.state.get().timeouts?.[0]).toContain('认结构')
    // 交了的段：标签就是子 agent 交的（标准答案）
    const rec = (await load<{ final: Record<string, string> }>(w, FILES.labels))!
    expect(rec.final.b46).toBe(answer.get('b46'))
  })
})

describe('认 PDF 的块拼成对照表', () => {
  it('按批内序号取行，按页分段；部位不在词表里的块不要，那几行算没认', () => {
    const lines = [
      { page: 1, baseline: 100, x0: 90, x1: 500 },
      { page: 1, baseline: 123.4, x0: 90, x1: 480 },
      { page: 2, baseline: 88, x0: 90, x1: 505 },
      { page: 2, baseline: 111, x0: 120, x1: 470 },
    ]
    const results = [{ blocks: [{ first: 1, last: 3, part: '正文', section: '正文', cont: false }, { first: 4, last: 4, part: '瞎写的部位', section: '', cont: false }] }]
    const { map, covered, total } = mapFromRecognized([{ id: '1-2', lines }], results, new Set(['正文', '一级标题']))
    expect(total).toBe(4)
    expect(covered).toBe(3)
    expect(map).toHaveLength(1)
    expect(map[0]!.section).toBe('正文')
    expect(map[0]!.segments).toEqual([{ page: 1, baselines: [100, 123.4], x0: 90, x1: 500 }, { page: 2, baselines: [88], x0: 90, x1: 505 }])
  })
})

describe('子 agent 写的样式', () => {
  it('format/*.css 和 format/pages/*.html 并进档案；没有这些文件时档案原样', async () => {
    const w = work('custom', answerFanout(answer))
    const p = { id: 'x', name: 'x', items: [] } as unknown as Profile
    expect(await withCustom(w, p)).toBe(p)
    fs.mkdirSync(path.join(w.dir, 'format', 'pages'), { recursive: true })
    fs.writeFileSync(path.join(w.dir, 'format', 'fix-正文.css'), '.p-body { color: black; }')
    fs.writeFileSync(path.join(w.dir, 'format', 'pages', 'cover.html'), '<h1>{{title}}</h1>')
    const q = (await withCustom(w, p)) as Profile & { css?: string; pages?: Record<string, string> }
    expect(q.css).toContain('.p-body')
    expect(q.pages).toEqual({ cover: '<h1>{{title}}</h1>' })
  })
})
