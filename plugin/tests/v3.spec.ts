import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { engine } from '../src/engine.ts'
import { prepare, deliver, FILES, formatJobOf, loopStopReason, type Work } from '../src/stages.ts'
import { initialState } from '../src/rounds.ts'
import { applyPatch } from '../src/state.ts'
import { MODE_TOOLS, TOOL } from '../src/shared.ts'
import { HAS_REF, REF_SPEC, refTitle } from './ref.ts'

import { BASE_ID } from './base.ts'
const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')

/** 本文件建的临时目录，测完删掉（P13：以前每跑一遍在 /tmp 留下 nlfm-v3-* 目录）。只删自己建的。 */
const made: string[] = []
afterAll(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }) })

function work(name: string, mode: 'auto' | 'step' | 'check'): Work {
  let state = initialState(name, mode)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nlfm-v3-${name}-`))
  made.push(dir)
  return {
    session: name, mode, dir,
    state: { get: () => state, apply: (patch) => (state = applyPatch(state, patch, state.rev + 1)) },
    fanout: { async run() { return { results: [], stopReason: 'completed', runs: [], ms: 0 } } },
    url: (file) => `api/nlfm/file?session=${name}&name=${file}`,
  }
}

describe('第三版三段流程', () => {
  it('排版员三个功能都只暴露检索规范、准备、循环、交付和决定', () => {
    for (const tools of Object.values(MODE_TOOLS)) expect(tools).toEqual([TOOL.search, TOOL.prepare, TOOL.loop, TOOL.deliver, TOOL.decide])
  })

  it('循环停止条件覆盖无改动、全部归属、预算和继续', () => {
    expect(loopStopReason({ changed: false, unresolved: 4, elapsedMs: 1, round: 1 })).toBe('no-change')
    expect(loopStopReason({ changed: true, unresolved: 0, elapsedMs: 1, round: 1 })).toBe('assigned')
    expect(loopStopReason({ changed: true, unresolved: 2, elapsedMs: 20 * 60_000, round: 1 })).toBe('budget')
    expect(loopStopReason({ changed: true, unresolved: 2, elapsedMs: 1, round: 1 })).toBe('continue')
  })

  it('准备段确实同时完成读入和定格式，并保留两边的文件', async () => {
    const w = work('prepare', 'step')
    const result = await prepare(w, { path: path.join(SAMPLE, 'sample.docx'), name: 'sample.docx' }, { profile: BASE_ID })
    expect(result.parallel).toBe(true)
    expect(result.read).toBeDefined()
    expect(result.format).toBeDefined()
    expect(fs.existsSync(path.join(w.dir, FILES.raw))).toBe(true)
    expect(fs.existsSync(path.join(w.dir, FILES.profile))).toBe(true)
  })

  it.skipIf(!HAS_REF)(refTitle('准备段：拆格式返工照样能派（每个部位单独领名额），不会卡在首轮之后'), async () => {
    const w = work('prepare-rework', 'auto')
    w.agentic = true
    let calls = 0
    w.fanout = {
      async run(round, tasks) {
        calls += 1
        return {
          results: tasks.map((t) => t.id.startsWith('s') ? { missing: [], notes: [], summary: 'ok' } : { items: [] }),
          stopReason: 'completed', runs: [], ms: 1,
        }
      },
    }
    const spec = REF_SPEC
    const result = await prepare(w, { path: path.join(SAMPLE, 'sample.docx'), name: 'sample.docx' }, { spec })
    expect(result.parallel).toBe(true)
    expect(calls).toBeGreaterThan(1)
    // 一键排完：拆格式在后台接着做（P14 第 1 项），收尾后写 format.json
    await formatJobOf(w)?.done
    expect(fs.existsSync(path.join(w.dir, FILES.format))).toBe(true)
  }, 30_000)

  it('交付复制的是最后一轮当前文件', async () => {
    const w = work('deliver', 'step')
    fs.writeFileSync(path.join(w.dir, FILES.paper), JSON.stringify({ name: 'paper.docx', source: 'x', blocks: 1, readAt: Date.now() }))
    fs.writeFileSync(path.join(w.dir, FILES.pdf), Buffer.from('%PDF-last-round'))
    fs.writeFileSync(path.join(w.dir, FILES.word), Buffer.from('docx-last-round'))
    fs.writeFileSync(path.join(w.dir, FILES.check), JSON.stringify({ summary: { pass: 1, fail: 0, unmeasured: 0 } }))
    // 没有自测报告不交（P13 第 4 类：以前缺了悄悄跳过）
    await expect(deliver(w)).rejects.toThrow(/缺按部位自测报告/)
    fs.writeFileSync(path.join(w.dir, FILES.selftest), '[]')
    const result = await deliver(w)
    expect(fs.readFileSync(result.files[0]!.path).toString()).toBe('%PDF-last-round')
    expect(result.files.map((x) => path.basename(x.path))).toEqual(expect.arrayContaining(['paper（排好的）.pdf', 'paper（排好的）.docx']))
  })
})
