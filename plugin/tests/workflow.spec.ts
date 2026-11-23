import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { FANOUT_SCRIPT, type FanoutTask, MAX_PARALLEL, ROUND_META } from '../src/workflow.ts'

/** 用和 dsh-workflow-ptc 一样的包法（async IIFE + vm 上下文）跑脚本，钩子换成假的。 */
async function runScript(args: unknown, agent: (prompt: string, opts: Record<string, unknown>) => Promise<unknown>) {
  const calls: { phase: string[]; log: string[]; agent: { prompt: string; opts: Record<string, unknown> }[]; maxActive: number } = { phase: [], log: [], agent: [], maxActive: 0 }
  let active = 0
  const context = vm.createContext({
    args,
    phase: (t: string) => calls.phase.push(t),
    log: (m: string) => calls.log.push(m),
    agent: async (prompt: string, opts: Record<string, unknown>) => {
      calls.agent.push({ prompt, opts })
      active += 1
      calls.maxActive = Math.max(calls.maxActive, active)
      try {
        await new Promise((r) => setTimeout(r, 2))
        return await agent(prompt, opts)
      } finally {
        active -= 1
      }
    },
    parallel: (thunks: (() => Promise<unknown>)[]) => Promise.all(thunks.map(async (t) => {
      try {
        return await t()
      } catch {
        return null
      }
    })),
  })
  const value = await new vm.Script(`(async () => {\n${FANOUT_SCRIPT}\n})()`).runInContext(context)
  return { value: value as { results: unknown[] }, calls }
}

const tasks = (n: number): FanoutTask[] => Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, label: `第 ${i + 1} 段`, prompt: `任务 ${i + 1}`, schema: { type: 'object', additionalProperties: false, properties: {} } }))

describe('固定工作流脚本', () => {
  it('meta 的阶段名和脚本里 phase() 用的一致', () => {
    for (const meta of Object.values(ROUND_META)) for (const p of meta.phases!) expect(FANOUT_SCRIPT).toContain(`phase('${p.title}')`)
  })

  it('每项起一个子 agent，只传引擎支持的选项，各用自己的 schema，结果按顺序收回', async () => {
    const t = tasks(3)
    const { value, calls } = await runScript({ tasks: t, limit: MAX_PARALLEL, phase: '派活' }, async (prompt) => ({ n: Number(/任务 (\d+)/.exec(prompt)![1]) }))
    expect(calls.agent).toHaveLength(3)
    for (const c of calls.agent) expect(Object.keys(c.opts).every((k) => ['label', 'phase', 'schema', 'provider', 'model'].includes(k))).toBe(true)
    expect(calls.agent.map((c) => c.opts.label)).toEqual(['第 1 段', '第 2 段', '第 3 段'])
    expect(calls.phase).toEqual(['派活', '收齐'])
    expect(value.results).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }])
  })

  it('同时最多 limit 个，多的排队（11 段、上限 8）', async () => {
    const { value, calls } = await runScript({ tasks: tasks(11), limit: 8, phase: '派活' }, async () => ({}))
    expect(calls.agent).toHaveLength(11)
    expect(calls.maxActive).toBe(8)
    expect(value.results).toHaveLength(11)
  })

  it('传了 model 就带给每个 agent()', async () => {
    const { calls } = await runScript({ tasks: tasks(2), limit: 8, phase: '派活', model: 'deepseek-flash' }, async () => null)
    expect(calls.agent.every((c) => c.opts.model === 'deepseek-flash')).toBe(true)
  })

  it('一个子 agent 出错（抛错或 null）不连累排在它后面的', async () => {
    const { value, calls } = await runScript({ tasks: tasks(3), limit: 1, phase: '派活' }, async (prompt) => {
      if (prompt === '任务 1') throw new Error('普通失败')
      return prompt === '任务 2' ? null : { ok: true }
    })
    expect(value.results).toEqual([null, null, { ok: true }])
    expect(calls.log.some((m) => m.includes('出错'))).toBe(true)
  })
})
