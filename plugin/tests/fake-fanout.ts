/**
 * 测试用的“子 agent”：不调模型，按合成样例论文的标准答案（engine/fixtures/sample/answer-*.json，和原始块按下标对应）交标签。
 * 可以指定某几段第一次故意交得不全、或者和规则唱反调，用来走返工和分歧的路径。
 */
import type { FanoutTask } from '../src/workflow.ts'
import type { Fanout, FanoutOutcome } from '../src/stages.ts'

export interface FakeOptions {
  /** 这些段（条子 id）第一次少交最后一块。 */
  dropOnce?: string[]
  /** 这些块第一次交成这个角色（和规则唱反调）；再看一次时 keep 里的坚持，别的改回标准答案。 */
  argue?: Record<string, string>
  keep?: string[]
  /** 封面那一段交的题目块 id。 */
  title?: string
}

export function answerFanout(answer: ReadonlyMap<string, string>, opts: FakeOptions = {}): Fanout & { calls: { round: string; tasks: FanoutTask[] }[] } {
  const seen = new Map<string, number>()
  const calls: { round: string; tasks: FanoutTask[] }[] = []
  return {
    calls,
    async run(round, tasks, hooks): Promise<FanoutOutcome> {
      calls.push({ round, tasks: [...tasks] })
      const t0 = Date.now()
      const results = tasks.map((t, i) => {
        const n = (seen.get(t.id) ?? 0) + 1
        seen.set(t.id, n)
        hooks?.start?.(t, { childId: `child-${t.id}-${n}`, at: Date.now() })
        const ids = ((t.schema.properties as { labels: { items: { properties: { id: { enum: string[] } } } } }).labels.items.properties.id.enum)
        let labels = ids.map((id) => ({ id, role: answer.get(id)! }))
        if (n === 1 && opts.dropOnce?.includes(t.id)) labels = labels.slice(0, -1)
        labels = labels.map((l) => (opts.argue?.[l.id] && (n === 1 || opts.keep?.includes(l.id)) ? { ...l, role: opts.argue[l.id]! } : l))
        hooks?.end?.(t, { outcome: 'completed', at: Date.now() + i })
        const title = opts.title && ids.includes(opts.title) && 'title' in (t.schema.properties as object) ? { title: opts.title } : {}
        return { labels, ...title }
      })
      return { results, stopReason: 'completed', runs: [], ms: Date.now() - t0 }
    },
  }
}
