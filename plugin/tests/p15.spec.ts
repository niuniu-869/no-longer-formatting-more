// P15 回归：第五次全跑（v3-final-ds-20261120-1532）的几类失败，各一条（不调模型；子 agent 换成假的）。
// 1. 模型服务拒收（内容审核 400 “Content Exists Risk”）：分清确定的拒收和临时的错误；拒收的不重发同一个请求，
//    拆格式换成只给相关段、再分段，拒收的段拿掉，最后仍拿不到的位置列进“需要你复核”，交付说明写明。
// 2. 一个部位交的项和别的部位同一位置同一值（页眉那份交的“页眉距边界 2 厘米”和页边距那份的重了）：算这一份交了。
// 续：后交的格式并进去重排时排版器缺必需的项（另起页的部位没写页首位置），代码补、退回那一条，其余照常并进去；整批没收时按部位分开试。
// 详见 qa/_runs/q1-20261115/p15-compare.md。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type FormatItem, type Profile } from '../src/engine.ts'
import { failureOfEvents } from '../src/agent.ts'
import { relevantParagraphs } from '../src/evidence.ts'
import { failureKind, type OneRun, pooledFanout, type RunOne } from '../src/fanout.ts'
import { mergeAndCheckWithDefaults, type Flat } from '../src/formatting.ts'
import { classify } from '../src/honest.ts'
import { SlotPool } from '../src/pool.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState } from '../src/shared.ts'
import { draftFormat, type Fanout, type FanoutOutcome, FILES, type FormatRecord, formatNotes, load, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import type { FanoutTask } from '../src/workflow.ts'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p15-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

let e: Engine
let generic: FormatItem[]
beforeAll(async () => {
  e = await engine()
  generic = e.BUILTIN_PROFILES['generic-cn']!.items as FormatItem[]
})

const flat = (x: Partial<Flat>): Flat => ({
  id: 'x', part: '目录', prop: '字号', level: 0, pairFrom: '', pairTo: '', say: '', value: '', valueType: 'string', unit: '无',
  source: 'spec', clause: '', quote: '', measured: '', why: '', sampleValue: '', refPage: 0, ...x,
})

function work(name: string, mode: SessionState['mode'], fanout: Fanout): Work {
  let state = initialState(name, mode)
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir, { recursive: true })
  return {
    session: name, mode, dir, fanout, agentic: true, cacheDir: path.join(tmp, `${name}-cache`),
    state: { get: () => state, apply: (p) => (state = applyPatch(state, p, state.rev + 1)) },
    url: (f) => `api/nlfm/file?session=${name}&name=${f}`,
  }
}

// 第五次全跑一篇的子会话里真实的那一条（request_id 换掉了）
const REJECTED_EVENT = { type: 'turn/end', seq: 16, time: 1795165625183, data: { turn: 1, reason: { kind: 'error', error: { message: 'Content Exists Risk (request_id: 00000000-0000-0000-0000-000000000000)', code: 'INVALID_REQUEST', status: 400 } } } }

describe('第 1 类：模型服务拒收', () => {
  it('子会话最后一轮以错误结束的，读出报错原文；确定的拒收、余额不足、临时错误分得开', () => {
    const f = failureOfEvents([{ type: 'turn/start', data: { turn: 1 } }, REJECTED_EVENT])!
    expect(f).toEqual({ message: expect.stringContaining('Content Exists Risk'), code: 'INVALID_REQUEST', status: 400 })
    expect(failureKind(f)).toBe('rejected')
    expect(failureKind({ message: 'Authentication Fails (invalid api key)', status: 401 })).toBe('auth')
    expect(failureKind({ message: 'Forbidden', status: 403 })).toBe('auth')
    expect(failureKind({ message: 'Insufficient Balance', status: 402 })).toBe('quota')
    expect(failureKind({ message: 'upstream_error: 502 Bad Gateway', status: 502 })).toBe('transient')
    expect(failureKind({ message: 'stream ended', code: 'NETWORK' })).toBe('transient')
    expect(failureKind(undefined)).toBe('transient')
    // 最后一轮好好结束的（中间哪一轮报过错）不算失败
    expect(failureOfEvents([REJECTED_EVENT, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } }])).toBeUndefined()
  })

  it('派子 agent：拒收的不按网关抖动重起（以前同一个请求重起 252 次），记进 rejected；临时错误照旧重起', async () => {
    const tries = new Map<string, number>()
    const run: RunOne = async (_round, t, _budget, hooks) => {
      const n = (tries.get(t.id) ?? 0) + 1
      tries.set(t.id, n)
      const at = Date.now()
      hooks?.start?.(t, { childId: `c-${t.id}-${n}`, at })
      const failed = (failure: OneRun['failure']): OneRun => ({ result: null, started: true, startedAt: at, endedAt: Date.now(), outcome: 'failed', timedOut: false, error: failure!.message, ...(failure ? { failure } : {}) })
      if (t.id === 'risky') return failed({ message: 'Content Exists Risk', code: 'INVALID_REQUEST', status: 400 })
      if (t.id === 'flaky' && n === 1) return failed({ message: 'upstream_error 502', status: 502 })
      return { result: { id: t.id }, started: true, startedAt: at, endedAt: Date.now(), outcome: 'completed', timedOut: false }
    }
    const fan = pooledFanout(new SlotPool(() => 4), run, { retryMs: [1, 1] })
    const task = (id: string): FanoutTask => ({ id, label: id, prompt: id, schema: { type: 'object' } })
    const out = await fan.run('format', [task('risky'), task('flaky'), task('ok')])
    expect(tries.get('risky')).toBe(1)
    expect(out.results).toEqual([null, { id: 'flaky' }, { id: 'ok' }])
    expect(out.rejected).toEqual([0])
    expect(out.rejections).toEqual([expect.objectContaining({ index: 0, kind: 'rejected', status: 400, code: 'INVALID_REQUEST' })])
    expect(tries.get('flaky')).toBe(2)
  })

  it('认证失败不按网关抖动重起，直接记录 auth', async () => {
    let tries = 0
    const run: RunOne = async (_round, t, _budget, hooks) => {
      tries += 1
      const at = Date.now()
      hooks?.start?.(t, { childId: `auth-${tries}`, at })
      return {
        result: null,
        started: true,
        startedAt: at,
        endedAt: Date.now(),
        outcome: 'failed',
        timedOut: false,
        error: 'Authentication Fails (invalid api key)',
        failure: { message: 'Authentication Fails (invalid api key)', code: 'AUTH', status: 401 },
      }
    }
    const fan = pooledFanout(new SlotPool(() => 1), run, { retryMs: [1, 1] })
    const out = await fan.run('format', [{ id: 'auth', label: 'auth', prompt: 'auth', schema: { type: 'object' } }])
    expect(tries).toBe(1)
    expect(out.rejections).toEqual([expect.objectContaining({ kind: 'auth', status: 401 })])
    expect(out.errorRetries).toBeUndefined()
  })

  it('只给相关段：留提到这几个部位的段（段号照原样），别的段不给', () => {
    const numbered = ['[1] 本规定适用于全校研究生学位论文。', '[2] 页眉用小五号宋体，居中。', '[3] 参考文献著录示例：某条目。', '[4] 五号宋体，悬挂缩进。', '[5] 各培养单位可以另行补充。'].join('\n')
    // 提到参考文献的段，加上紧跟着、没提别的部位的格式段；提了页眉的相邻段不收
    expect(relevantParagraphs(numbered, ['参考文献'])).toEqual(['[3] 参考文献著录示例：某条目。', '[4] 五号宋体，悬挂缩进。'])
    // 一段都没提的部位：交带格式用语的段
    expect(relevantParagraphs(numbered, ['图题'])).toEqual(['[2] 页眉用小五号宋体，居中。', '[4] 五号宋体，悬挂缩进。'])
  })

  // 规范里有一段一交给模型就被拒收（参考文献的示例）；其余照常
  const QUOTE = '本规定适用于全校研究生学位论文的撰写。'
  const HEADER = '页眉用小五号宋体，居中。'
  const RISKY = '参考文献著录示例：某条会被内容审核拒收的示例条目。'
  const REFS = '参考文献用五号宋体，悬挂缩进。'
  /** 假的模型服务：提示里有 risky 的请求一律拒收；alwaysReject 这一份的拆格式请求怎么喂都拒收（拒收的不是单独哪一段）。 */
  const rejectFanout = (risky: string, alwaysReject?: string) => {
    const calls: { id: string; probe: boolean; rejected: boolean; prompt: string }[] = []
    const fanout: Fanout = {
      async run(round, tasks, hooks): Promise<FanoutOutcome> {
        if (round !== 'format') return { results: tasks.map(() => null), stopReason: 'completed', runs: [], ms: 0 }
        const results: unknown[] = []
        const rejected: number[] = []
        tasks.forEach((t, k) => {
          hooks?.start?.(t, { childId: `c-${t.id}-${calls.length}`, at: Date.now() })
          const probe = t.id.startsWith('risk-')
          const bad = t.prompt.includes(risky) || (!probe && t.id === alwaysReject)
          calls.push({ id: t.id, probe, rejected: bad, prompt: t.prompt })
          hooks?.end?.(t, { outcome: bad ? 'failed' : 'completed', at: Date.now() })
          if (bad) { results.push(null); rejected.push(k); return }
          if (probe) results.push({ ok: true })
          else if (t.id === 'header' && t.prompt.includes(HEADER)) results.push({ items: [flat({ id: 'header.size', part: '页眉', prop: '字号', say: '小五号', value: '小五', unit: '字号名', quote: HEADER })] })
          else if (t.id === 'refs' && t.prompt.includes(REFS)) results.push({ items: [flat({ id: 'refs.size', part: '参考文献', prop: '字号', say: '五号', value: '五号', unit: '字号名', quote: REFS })] })
          else results.push({ items: [], notSpecified: { reason: '这几段没写这几个部位的格式', quote: QUOTE } })
        })
        return {
          results, stopReason: 'completed', runs: [], ms: 1,
          ...(rejected.length ? { rejected, rejections: rejected.map((index) => ({ index, label: tasks[index]!.label, kind: 'rejected' as const, message: 'Content Exists Risk', code: 'INVALID_REQUEST', status: 400 })) } : {}),
        }
      },
    }
    return { fanout, calls }
  }

  it('拆格式：整份规范被拒收的不重发；排查一次（各份共用）找出被拒的那一段，拿掉再交，其余照常拆；交付写明拒收', async () => {
    const spec = path.join(tmp, 'spec-risky.txt')
    fs.writeFileSync(spec, [QUOTE, HEADER, RISKY, REFS, '各培养单位可以另行补充。'].join('\n\n'))
    const f = rejectFanout(RISKY)
    const w = work('rejected', 'auto', f.fanout)
    await draftFormat(w, { spec })
    const rec = (await load<FormatRecord>(w, FILES.format))!
    // 每一份第一次交整份规范，被拒收；第二次拿掉了第 3 段，收下了。没有一份把同一个请求再发一次
    const units = f.calls.filter((c) => !c.probe)
    for (const id of new Set(units.map((c) => c.id))) {
      const mine = units.filter((c) => c.id === id)
      expect(mine.filter((c) => c.rejected)).toHaveLength(1)
      expect(new Set(mine.map((c) => c.prompt)).size).toBe(mine.length)
    }
    // 排查只做了一次：5 段分 5 块，第 3 段那一块被拒
    const probes = f.calls.filter((c) => c.probe)
    expect(probes).toHaveLength(5)
    expect(probes.filter((c) => c.rejected)).toHaveLength(1)
    const refs = rec.areas.find((a) => a.id === 'refs')!
    expect(refs.delivered).toBe(true)
    expect(refs.rejected).toMatchObject({ count: 1, dropped: ['3'] })
    const toc = rec.areas.find((a) => a.id === 'toc')!
    expect(toc.delivered).toBe(true)
    expect(toc.rejected).toMatchObject({ dropped: [], droppedOther: ['3'] })
    const profile = (await load<Profile>(w, FILES.formatProfile))!
    expect(profile.items.find((x) => x.part === '参考文献' && x.prop === '字号' && !x.slot)?.source.kind).toBe('spec')
    expect(profile.items.find((x) => x.part === '页眉' && x.prop === '字号' && !x.slot)?.source.kind).toBe('spec')
    // 拒收不算“没拆完”：ok；照样进缓存（P15 续），复用时拒收的段照样写明，不再派子 agent
    expect(rec.ok).toBe(true)
    expect(rec.unprovidedAreas).toBeUndefined()
    expect(rec.rejected).toMatchObject({ clauses: ['3'], areas: ['refs'], onlyRejected: [], probes: 5 })
    const again = rejectFanout(RISKY)
    const w2 = { ...work('rejected-reuse', 'auto', again.fanout), cacheDir: w.cacheDir! }
    await draftFormat(w2, { spec })
    expect(again.calls).toEqual([])
    const rec2 = (await load<FormatRecord>(w2, FILES.format))!
    expect(rec2.reused).toBe(true)
    expect(rec2.rejected).toMatchObject({ clauses: ['3'], areas: ['refs'] })
    expect(((await formatNotes(w2)).formatNotes ?? []).join('\n')).toMatch(/模型服务拒收了规范里的某段文字（第 3 段）/)
    // 交付说明写明；记账里拆格式这一步记了拒收
    expect(((await formatNotes(w)).formatNotes ?? []).join('\n')).toMatch(/模型服务拒收了规范里的某段文字（第 3 段）/)
    const agents = await load<{ format?: { rejected?: string[] } }>(w, FILES.agents)
    expect(agents?.format?.rejected?.length).toBeGreaterThan(0)
    // 自查：参考文献部位按通行做法排的位置列进复核（拿掉的那段是参考文献的），别的部位不列
    const honest = classify({ profile, record: rec })
    const flagged = honest.review.filter((r) => r.why.includes('模型服务拒收'))
    expect(flagged.length).toBeGreaterThan(0)
    expect(flagged.every((r) => ['参考文献', '引用标注'].includes(r.part))).toBe(true)
  })

  it('拒收的那一段没提哪个部位、也没有格式用语（示例里的一串人名）：拿掉了照写，但不把哪个部位列进复核', async () => {
    const spec = path.join(tmp, 'spec-risky-names.txt')
    const names = '张某某，李某某（原题：张某某 李某某）。'
    fs.writeFileSync(spec, [QUOTE, HEADER, names, REFS].join('\n\n'))
    const f = rejectFanout(names)
    const w = work('rejected-names', 'auto', f.fanout)
    await draftFormat(w, { spec })
    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.ok).toBe(true)
    expect(rec.rejected).toMatchObject({ clauses: ['3'], areas: [], onlyRejected: [] })
    expect(((await formatNotes(w)).formatNotes ?? []).join('\n')).toMatch(/第 3 段.*不是格式要求.*别的照常拆了/)
    const profile = (await load<Profile>(w, FILES.formatProfile))!
    expect(classify({ profile, record: rec }).review.some((r) => r.why.includes('模型服务拒收'))).toBe(false)
  })

  it('一份怎么喂都拒收：记“只因拒收没拆”，不算没拆完，照样交付；这个部位列进“需要你复核”，交付说明写明', async () => {
    const spec = path.join(tmp, 'spec-risky-header.txt')
    fs.writeFileSync(spec, [QUOTE, HEADER, REFS, '各培养单位可以另行补充。'].join('\n\n'))
    const f = rejectFanout('（不会出现的文字）', 'header')
    const w = work('rejected-header', 'auto', f.fanout)
    await draftFormat(w, { spec })
    const rec = (await load<FormatRecord>(w, FILES.format))!
    const header = rec.areas.find((a) => a.id === 'header')!
    expect(header.delivered).toBe(false)
    expect(header.rejected).toMatchObject({ count: 3, onlyRejected: true })
    expect(header.why).toMatch(/模型服务拒收了规范里的文字.*这几项没有拆/)
    // 第三次只给了跟页眉有关的段
    const third = f.calls.filter((c) => c.id === 'header')[2]!
    expect(third.prompt).toContain(HEADER)
    expect(third.prompt).not.toContain(REFS)
    expect(rec.ok).toBe(true)
    expect(rec.unprovidedAreas ?? []).not.toContain('header')
    expect(rec.rejected).toMatchObject({ onlyRejected: ['header'], areas: ['header'] })
    const profile = (await load<Profile>(w, FILES.formatProfile))!
    const honest = classify({ profile, record: rec })
    const why = honest.review.filter((r) => r.why.includes('模型服务拒收')).map((r) => `${r.part}|${r.prop}`)
    expect(why).toEqual(expect.arrayContaining(['header|全部', '页眉|字号']))
    expect(honest.review.some((r) => r.part === '目录' && r.why.includes('模型服务拒收'))).toBe(false)
    expect(((await formatNotes(w)).formatNotes ?? []).join('\n')).toMatch(/模型服务拒收了规范里的某段文字.*「页眉和页码」有几项没有拆/)
  })
})

describe('第 2 类：和别的部位同一位置同一值的项算这一份交了', () => {
  const Q = '页眉距边界：2 厘米，页脚距边界：1.5 厘米。'
  it('合并时同一位置同一值的重复记下并进了哪一条', () => {
    const m = mergeAndCheckWithDefaults(e, new Map([
      ['page', [flat({ id: 'page.header-distance', part: '页眉', prop: '页眉距', say: '页眉距边界 2 厘米', value: '2', valueType: 'number', unit: '厘米', quote: Q })]],
      ['header', [flat({ id: 'header.distance', part: '页眉', prop: '页眉距', say: '页眉距边界 2 厘米', value: '2', valueType: 'number', unit: '厘米', quote: Q })]],
    ]), Q, { defaults: generic })
    expect(m.duplicates.get('header.distance')).toBe('page.header-distance')
    expect(m.origin.get('header.distance')).toEqual({ area: 'header', id: 'header.distance' })
  })

  it('拆格式：页眉那份交的两项都和页边距那份的重了，页眉和页码算交了，不再重派', async () => {
    const spec = path.join(tmp, 'spec-dup.txt')
    const QUOTE = '本规定适用于全校研究生学位论文的撰写。'
    fs.writeFileSync(spec, [QUOTE, Q].join('\n'))
    const dup = [
      flat({ id: 'header.distance', part: '页眉', prop: '页眉距', say: '页眉距边界 2 厘米', value: '2', valueType: 'number', unit: '厘米', quote: '页眉距边界：2 厘米' }),
      flat({ id: 'footer.distance', part: '页脚', prop: '页脚距', say: '页脚距边界 1.5 厘米', value: '1.5', valueType: 'number', unit: '厘米', quote: '页脚距边界：1.5 厘米' }),
    ]
    const tries = new Map<string, number>()
    const fanout: Fanout = {
      async run(round, tasks, hooks): Promise<FanoutOutcome> {
        if (round !== 'format') return { results: tasks.map(() => null), stopReason: 'completed', runs: [], ms: 0 }
        const t = tasks[0]!
        tries.set(t.id, (tries.get(t.id) ?? 0) + 1)
        hooks?.start?.(t, { childId: `c-${t.id}`, at: Date.now() })
        hooks?.end?.(t, { outcome: 'completed', at: Date.now() })
        // 页边距那份先交（合并时排在前面），页眉那份交的同一句
        // 第五次全跑的原样：页边距那份交的是 页边距/页眉距（代码归一到 页眉/位置），页眉那份交的是 页眉/页眉距
        const v = t.id === 'page-1' ? { items: dup.map((x) => ({ ...x, id: `page.${x.id}`, part: '页边距' as const })) } : t.id === 'header' ? { items: dup } : { items: [], notSpecified: { reason: '规范没写', quote: QUOTE } }
        return { results: [v], stopReason: 'completed', runs: [], ms: 1 }
      },
    }
    const w = work('dup', 'auto', fanout)
    await draftFormat(w, { spec })
    const rec = (await load<FormatRecord>(w, FILES.format))!
    const header = rec.areas.find((a) => a.id === 'header')!
    expect(header.delivered).toBe(true)
    expect(tries.get('header')).toBe(1)
    expect(rec.ok).toBe(true)
  })
})

describe('第 3 类：上标的引用标注字号写得和正文一样大', () => {
  const base = (cite: Partial<FormatItem>): Profile => ({
    id: 'p', name: 'p', version: '1', basis: 't',
    items: [
      { id: 'body.size', part: '正文', prop: '字号', say: '小四号', value: '小四', unit: '字号名', source: { kind: 'spec', ref: { clause: '', quote: '正文小四号' } } },
      { id: 'cite.position', part: '引用标注', prop: '位置', say: '上标', value: 'super', unit: '无', source: { kind: 'spec', ref: { clause: '', quote: '上角标' } } },
      { id: 'cite.size', part: '引用标注', prop: '字号', say: '小四号', value: '小四', unit: '字号名', source: { kind: 'spec', ref: { clause: '', quote: '序号用小四号字、上角标' } }, check: { metric: 'font-size', of: '引用标注', target: 12, tol: 0.3 }, ...cite } as FormatItem,
    ],
  })
  it('按 Word 印出来的上标排（三分之二，取到 0.5 磅），量法跟着值；原来的说法留着；比正文小的不动', async () => {
    const { wordScriptSize } = await import('../src/buildfix.ts')
    const r = wordScriptSize(e, base({}))
    const it = r.profile.items.find((x) => x.id === 'cite.size')!
    expect(it).toMatchObject({ value: 8, unit: '磅', check: { target: 8 } })
    expect(it.say).toContain('小四号')
    expect(r.notes[0]).toMatch(/引用标注\/字号.*12 磅.*8 磅/)
    expect(wordScriptSize(e, base({ value: '小五', say: '小五号' })).notes).toEqual([])
    // 不是上标（排在正文里）的不动
    const inline = base({})
    inline.items[1] = { ...inline.items[1]!, value: 'inline' }
    expect(wordScriptSize(e, inline).notes).toEqual([])
  })
})

describe('第 4 类：交付前核对查出标题丢了编号，代码按规范或原稿的写法补', () => {
  const doc = {
    parts: [{
      kind: 'chapter',
      blocks: [
        { kind: 'heading', level: 1, label: '第一章', content: [] },
        { kind: 'heading', level: 2, label: '1.1', content: [] },
        { kind: 'heading', level: 2, label: '1.2', content: [] },
      ],
    }],
  }
  // 假的编号器：编号格式写成“坏”的那一级排不出编号（成品里没有编号），别的照引擎
  const fake = { applyProfileNumbering: (d: never, p: Profile) => {
    const r = e.applyProfileNumbering(d, p)
    const bad = new Set(p.items.filter((x) => x.prop === '编号格式' && x.value === '坏').map((x) => ({ 一级标题: 1, 二级标题: 2, 三级标题: 3, 四级标题: 4 } as Record<string, number>)[x.part]))
    return { ...r, doc: { ...r.doc, parts: r.doc.parts.map((pt) => ({ ...pt, blocks: pt.blocks.map((b) => (b.kind === 'heading' && bad.has(b.level) ? { ...b, label: '' } : b)) })) } }
  } }
  const issue = { check: 'numbering', owner: 'typeset', what: '二级标题“研究背景”在 PDF 第 3 页没有编号（原稿是“1.1”）' }
  const profile = (v: string): Profile => ({ id: 'p', name: 'p', version: '1', basis: 't', items: [{ id: 'h2.label', part: '二级标题', prop: '编号格式', say: v, value: v, unit: '无', source: { kind: 'spec', ref: { clause: '', quote: v } } }] })
  it('规范的写法排得出来就用规范的；排不出来用原稿的写法；数值保留原稿', async () => {
    const { numberingRepair } = await import('../src/buildfix.ts')
    const spec = { id: 'h2.spec', part: '二级标题', prop: '编号格式', say: '1.1', value: '1.1', unit: '无', source: { kind: 'spec', ref: { clause: '[5]', quote: '节：1.1' } } } as FormatItem
    const r1 = numberingRepair(fake, profile('坏'), doc, [issue], [spec])!
    expect(r1.profile.items.find((x) => x.part === '二级标题' && x.prop === '编号格式')).toMatchObject({ value: '1.1', source: { kind: 'spec' } })
    expect(r1.changed[0]).toMatch(/按规范的写法“1\.1”补回/)
    const r2 = numberingRepair(fake, profile('坏'), doc, [issue], [])!
    expect(r2.profile.items.find((x) => x.part === '二级标题' && x.prop === '编号格式')).toMatchObject({ value: '1.1', source: { kind: 'default' } })
    expect(r2.changed[0]).toMatch(/按原稿的写法“1\.1”补回/)
  })
  it('按现在的档案排得出编号（编号丢在别处）、问题是原稿带来的、不是编号问题：不改，交给子 agent', async () => {
    const { numberingRepair } = await import('../src/buildfix.ts')
    expect(numberingRepair(fake, profile('1.1'), doc, [issue], [])).toBeUndefined()
    expect(numberingRepair(fake, profile('坏'), doc, [{ ...issue, owner: 'source' }], [])).toBeUndefined()
    expect(numberingRepair(fake, profile('坏'), doc, [{ ...issue, check: 'kangxi' }], [])).toBeUndefined()
  })
})

describe('P15 续：后交的格式并进去重排，排版器缺必需的项', () => {
  const item = (x: Partial<FormatItem> & Pick<FormatItem, 'id' | 'part' | 'prop'>): FormatItem => ({ say: '', value: '', unit: '无', source: { kind: 'spec', ref: { clause: '', quote: 'q' } }, ...x } as FormatItem)
  const missing = ['中文摘要/位置（另起页的部位要写排在页首时的基线位置）']
  it('另起页带出来的“位置”规范没写、通用档案也没有：另起页那一条退回（上一版没有就拿掉），列为没并进去；别的不动', async () => {
    const { repairLayout } = await import('../src/buildfix.ts')
    const start = item({ id: 'abstract.cn.start-rule', part: '中文摘要', prop: '起始规则', value: 'page', say: '每部分从新的一页开始' })
    const size = item({ id: 'abs.size', part: '中文摘要', prop: '字号', value: '小四', unit: '字号名' })
    const titlePos = item({ id: 'abs.title-position', part: '中文摘要', prop: '位置', slot: 'title', value: 120, unit: '磅', source: { kind: 'default' } as never })
    const r = repairLayout(missing, { id: 'p', name: 'p', version: '1', basis: 'b', items: [start, size, titlePos] }, { id: 'p', name: 'p', version: '1', basis: 'b', items: [size, titlePos] }, generic)
    expect(r.profile.items.map((x) => x.id)).toEqual(['abs.size', 'abs.title-position'])
    expect(r.reverted).toEqual([expect.objectContaining({ item: start, why: expect.stringMatching(/另起页.*中文摘要\/位置.*没并进去/) })])
    expect(r.left).toEqual([])
  })
  it('上一版有这一位置的那一条：放回去；通用档案有的：照搬', async () => {
    const { repairLayout } = await import('../src/buildfix.ts')
    const pos = item({ id: 'abs.pos', part: '中文摘要', prop: '位置', value: 100, unit: '磅' })
    const start = item({ id: 'abs.start', part: '中文摘要', prop: '起始规则', value: 'page' })
    const r = repairLayout(missing, { id: 'p', name: 'p', version: '1', basis: 'b', items: [start] }, { id: 'p', name: 'p', version: '1', basis: 'b', items: [start, pos] }, generic)
    expect(r.profile.items).toContainEqual(pos)
    expect(r.reverted).toEqual([])
    const r2 = repairLayout(['正文/行距'], { id: 'p', name: 'p', version: '1', basis: 'b', items: [] }, undefined, generic)
    expect(r2.profile.items.some((x) => x.part === '正文' && x.prop === '行距' && x.source.kind === 'default')).toBe(true)
  })
  it('按部位并进：这几个部位用整批并进后的，并进时拿掉的位置拿掉，别的部位照现在的', async () => {
    const { blendProfile } = await import('../src/stages.ts')
    const p = (items: FormatItem[]) => ({ id: 'p', name: 'p', version: '1', basis: 'b', items })
    const a0 = item({ id: 'abs.size', part: '中文摘要', prop: '字号', value: '五号', source: { kind: 'default' } as never })
    const a1 = item({ id: 'abs.size2', part: '中文摘要', prop: '字号', value: '小四' })
    const aStart = item({ id: 'abs.start', part: '中文摘要', prop: '起始规则', value: 'page' })
    const r0 = item({ id: 'ref.size', part: '参考文献', prop: '字号', value: '五号', source: { kind: 'default' } as never })
    const r1 = item({ id: 'ref.size2', part: '参考文献', prop: '字号', value: '小五' })
    const gone = item({ id: 'abs.font', part: '中文摘要', prop: '字体', value: '宋体', source: { kind: 'default' } as never })
    const base = p([a0, r0, gone])
    const full = p([a1, aStart, r1])
    const out = blendProfile(base, full, base, new Set(['abstract' as never]))
    expect(out.items.map((x) => x.id).sort()).toEqual(['abs.size2', 'abs.start', 'ref.size'].sort())
  })
})

describe('P15 续：真引擎重排（要 NLFM_FONTS）', () => {
  it.skipIf(!process.env.NLFM_FONTS)('后交的格式里有“中文摘要另起页”、没写页首位置：重排收下，只退回那一条，记进 fallbacks.json，退回的列为没并进去', async () => {
    const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
    const { retypesetRound } = await import('../src/stages.ts')
    const w = work('late-merge', 'auto', { run: async (_r, tasks) => ({ results: tasks.map(() => null), stopReason: 'completed', runs: [], ms: 0 }) })
    // 准备一份排过第一遍的工作目录：装好的文档、档案、检查结果（直接用引擎排第一遍）
    const raw = e.ingestFile(path.join(SAMPLE, 'sample.docx'), {}).blocks
    const a: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
    const doc = e.assemble(raw, Object.fromEntries(raw.map((b, i) => [b.id, a[i]!.role])) as never, {})
    const profile = structuredClone(e.BUILTIN_PROFILES['generic-cn']!) as Profile
    const fonts = e.fontTableFromDir(process.env.NLFM_FONTS!)
    const first = await e.typeset(doc, profile, { fonts })
    const report = await e.checkPdf(first.pdf, profile, { map: first.map })
    const put = (f: string, v: unknown) => fs.writeFileSync(path.join(w.dir, f), typeof v === 'string' || v instanceof Uint8Array ? v as never : JSON.stringify(v))
    put(FILES.doc, doc); put(FILES.check, report); put(FILES.build, { textSame: true, leftOutChars: 0, typesetRound: 1 }); put(FILES.profileTypeset, profile)
    // 后交的格式并进来：中文摘要另起页（规范原话），没有页首位置
    const start: FormatItem = { id: 'abstract.cn.start-rule', part: '中文摘要', prop: '起始规则', say: '每部分从新的一页开始', value: 'page', unit: '无', source: { kind: 'spec', ref: { clause: '[3]', quote: '每部分从新的一页开始。' } } }
    const size = profile.items.find((x) => x.part === '正文' && x.prop === '字号' && !x.slot)!
    put(FILES.profile, { ...profile, items: [...profile.items.filter((x) => x !== size), { ...size, value: '五号', say: '五号（规范）' }, start] })
    const r = await retypesetRound({ ...w, fonts: process.env.NLFM_FONTS }, e, { typesetRound: 2, labelsChanged: false, formatChanged: true })
    expect(r.accepted).toBe(true)
    expect(r.reverted).toEqual([expect.objectContaining({ id: 'abstract.cn.start-rule', why: expect.stringMatching(/没并进去/) })])
    const saved = (await load<Profile>(w, FILES.profile))!
    expect(saved.items.some((x) => x.id === 'abstract.cn.start-rule')).toBe(false)
    expect(saved.items.find((x) => x.part === '正文' && x.prop === '字号' && !x.slot)?.value).toBe('五号')
    const fb = JSON.parse(fs.readFileSync(path.join(w.dir, 'fallbacks.json'), 'utf8')) as unknown
    expect(JSON.stringify(fb)).toMatch(/中文摘要\/位置/)
  }, 180_000)
})

describe('P15 续：样式和固定页里字体表没有的字体', () => {
  const TABLE = ['宋体', '黑体', '楷体', '仿宋', 'Times New Roman', 'Arial']
  it('认不出的换成同一类的已有字体，认得出的（字体表的名字和常见写法）不动，!important 留着', async () => {
    const { fixFontFamilies } = await import('../src/cssfonts.ts')
    const css = '.fx, .fx * { font-family: "Times New Roman", "方正小标宋简体", serif !important; }\n.p-h1{font-family:FangSong}\n.a{font-family:"Microsoft YaHei"}\n.b{font-family:inherit}'
    const r = fixFontFamilies(css, 'css', TABLE, e.FONT_ALIASES)
    expect(r.text).toContain('font-family: "Times New Roman", "宋体" !important;')
    expect(r.text).toContain('font-family:FangSong}')
    expect(r.text).toContain('font-family:"黑体"}')
    expect(r.text).toContain('font-family:inherit}')
    expect(r.fixes).toEqual([{ from: '方正小标宋简体', to: '宋体' }, { from: 'serif', to: '宋体' }, { from: 'Microsoft YaHei', to: '黑体' }])
  })
  it('固定页：<style> 里的和 style 属性里的都查；认不出类的换成这一处的字体；字体表是空的，名字拿掉', async () => {
    const { fixFontFamilies } = await import('../src/cssfonts.ts')
    const html = '<style>.t{font-family:"STZhongsong"}</style><p style="font-family:\'Foo Bar\';font-size:16pt">示例大学</p><p style=\'font-family:"STFangsong"\'>x</p>'
    const r = fixFontFamilies(html, 'html', TABLE, e.FONT_ALIASES, '楷体')
    expect(r.text).toContain('.t{font-family:"宋体"}')
    expect(r.text).toContain('style="font-family:\'楷体\';font-size:16pt"')
    expect(r.text).toContain('style=\'font-family:"仿宋"\'')
    const none = fixFontFamilies(html, 'html', [], e.FONT_ALIASES)
    expect(none.fixes.every((f) => !f.to)).toBe(true)
  })
  it.skipIf(!process.env.NLFM_FONTS)('排版用的这一份（withCustom）换掉了，子 agent 的文件不动，fallbacks.json 写明', async () => {
    const { withCustom } = await import('../src/stages.ts')
    const w = { ...work('css-fonts', 'auto', { run: async () => ({ results: [], stopReason: 'completed', runs: [], ms: 0 }) } as never), fonts: process.env.NLFM_FONTS }
    fs.mkdirSync(path.join(w.dir, 'format', 'pages'), { recursive: true })
    const css = '.fx, .fx * { font-family: "Times New Roman", "方正小标宋" !important; }'
    fs.writeFileSync(path.join(w.dir, 'format', 'selftest-cover.css'), css)
    fs.writeFileSync(path.join(w.dir, 'format', 'pages', 'cover.html'), '<div style="font-family:\'华文中宋\'">{{title}}</div>')
    const p = (await withCustom(w, structuredClone(e.BUILTIN_PROFILES['generic-cn']!) as Profile)) as Profile & { css?: string; pages?: Record<string, string> }
    expect(p.css).toContain('"宋体" !important')
    expect(p.css).not.toContain('方正小标宋')
    expect(p.pages?.cover).toContain("font-family:'宋体'")
    expect(fs.readFileSync(path.join(w.dir, 'format', 'selftest-cover.css'), 'utf8')).toBe(css)
    expect(fs.readFileSync(path.join(w.dir, 'fallbacks.json'), 'utf8')).toMatch(/方正小标宋.*宋体/)
  })
  it('交付前核对查出封面页上的康熙部首：撤下子 agent 的固定页和管固定页的样式，别的样式不动；康熙部首在正文页上的不撤', async () => {
    const { shelveFixedCustom } = await import('../src/stages.ts')
    const w = work('kangxi-cover', 'auto', { run: async () => ({ results: [], stopReason: 'completed', runs: [], ms: 0 }) } as never)
    const f = (n: string, t: string) => { fs.mkdirSync(path.dirname(path.join(w.dir, n)), { recursive: true }); fs.writeFileSync(path.join(w.dir, n), t) }
    f(FILES.map, JSON.stringify({ entries: [], pages: [{ page: 1, group: 'cover', kind: 'cover' }, { page: 2, group: 'cover', kind: 'declaration' }, { page: 3, group: 'front' }] }))
    f('format/selftest-cover.css', '.fx{font-family:"X"}')
    f('format/selftest-figure.css', '.p-fig{margin:0}')
    f('format/selftest-page.css', 'section .fx3{color:black}')
    f('format/pages/cover.html', '<div>x</div>')
    const issue = (page: number) => ({ check: 'kangxi', where: 'pdf', what: '13 个字在文字层里是康熙部首（⽰⼤）', page, owner: 'typeset' })
    expect(await shelveFixedCustom(w, { ok: false, issues: [issue(3)] } as never)).toBeUndefined()
    expect(fs.existsSync(path.join(w.dir, 'format/pages/cover.html'))).toBe(true)
    const r = (await shelveFixedCustom(w, { ok: false, issues: [issue(1)] } as never))!
    expect(r.what.sort()).toEqual(['format/pages/cover.html', 'format/selftest-cover.css', 'format/selftest-page.css'])
    expect(fs.existsSync(path.join(w.dir, 'format/pages/cover.html'))).toBe(false)
    expect(fs.existsSync(path.join(w.dir, 'format/selftest-figure.css'))).toBe(true)
    expect(fs.readdirSync(path.join(w.dir, 'format/css-rejected')).length).toBe(2)
  })
})
