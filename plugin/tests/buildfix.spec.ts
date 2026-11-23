/** P11：排整本报错不整次失败——代码先做无歧义的规整，别的交给子 agent 改格式再排，最多 3 次，每次记下报错和改了什么。 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fillMissing, fontKey, layoutProblem, profileDiff, relatedItems, tidyFontNames } from '../src/buildfix.ts'
import { type Doc, type Engine, engine, type FormatItem, type Profile } from '../src/engine.ts'
import { initialState } from '../src/rounds.ts'
import type { StatePatch } from '../src/shared.ts'
import { type Fanout, FILES, load, MAX_TYPESET_REWORK, type StepAgents, TYPESET_REWORK_FILE, type TypesetRework, typesetOrRework, type typesetWhatWeCan, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-buildfix-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

let e: Engine
beforeAll(async () => {
  e = await engine()
})

const FONTS = { 宋体: { regular: '/x/simsun.ttc' }, 黑体: { regular: '/x/simhei.ttf' }, 'Times New Roman': { regular: '/x/times.ttf' }, Arial: { regular: '/x/arial.ttf' } } as unknown as ReturnType<Engine['fontTableFromDir']>
const item = (x: Partial<FormatItem> & Pick<FormatItem, 'id' | 'part' | 'prop' | 'value' | 'unit'>): FormatItem => ({ say: String(x.value), source: { kind: 'default', why: '测试' }, ...x }) as FormatItem
const DOC = { meta: {}, parts: [] } as unknown as Doc

function work(name: string, fanout: Fanout, profile: Profile, agentic = true): Work {
  let state = initialState(name, 'auto')
  const patches: StatePatch[] = []
  const dir = path.join(tmp, name, '.nlfm', name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, FILES.profile), JSON.stringify(profile))
  return {
    session: name, mode: 'auto', dir, fanout, agentic,
    state: { get: () => state, apply: (p) => (patches.push(p), (state = applyPatch(state, p, state.rev + 1))) },
    url: (f) => `api/nlfm/file?session=${name}&name=${f}`,
  }
}

const OK = { result: { pdf: new Uint8Array(), pages: [], text: { same: true } }, doc: DOC, leftOut: [] } as unknown as Awaited<ReturnType<typeof typesetWhatWeCan>>

describe('字体名按字体表规整', () => {
  it('不区分大小写、忽略空格和连字符；认不出的不动', () => {
    expect(fontKey('Times NewRoman')).toBe(fontKey('Times New Roman'))
    const p = { id: 'p', name: 'p', items: [
      item({ id: 'a', part: '正文', prop: '西文字体', value: 'Times NewRoman', unit: '无', check: { metric: 'font', of: '正文', script: 'latin', target: 'Times NewRoman' } }),
      item({ id: 'b', part: '一级标题', prop: '西文字体', value: 'times new roman', unit: '无' }),
      item({ id: 'c', part: '二级标题', prop: '西文字体', value: 'TimesNewRoman', unit: '无' }),
      item({ id: 'd', part: '表题', prop: '西文字体', value: 'Times-New-Roman', unit: '无' }),
      item({ id: 'e', part: '参考文献', prop: '字体', value: '楷体_GB2312', unit: '无' }),
      item({ id: 'f', part: '正文', prop: '字体', value: '宋体', unit: '无' }),
    ] } as unknown as Profile
    const r = tidyFontNames(p, Object.keys(FONTS))
    expect(r.profile.items.map((x) => x.value)).toEqual(['Times New Roman', 'Times New Roman', 'Times New Roman', 'Times New Roman', '楷体_GB2312', '宋体'])
    expect((r.profile.items[0]!.check as { target: string }).target).toBe('Times New Roman')
    expect(r.changed).toHaveLength(4)
    expect(r.changed[0]).toContain('Times NewRoman')
    // 没有要改的：原样返回
    expect(tidyFontNames(r.profile, Object.keys(FONTS)).profile).toBe(r.profile)
  })
})

describe('排版必需项从通用档案补', () => {
  it('按引擎报的缺项（部位/属性（说明））补同部位同属性的项；通用档案也没有的不补', () => {
    const generic = e.BUILTIN_PROFILES['generic-cn']!.items
    const r = fillMissing([], ['页边距/左边距', '参考文献/位置（另起页的部位要写排在页首时的基线位置）'], generic)
    expect(r.filled).toEqual(['页边距/左边距'])
    expect(r.items.every((it) => it.part === '页边距' && it.prop === '左边距' && it.source.kind === 'default')).toBe(true)
  })

  it('报错里点到的项：部位名、引号里的值；点到目录时连一级标题一起给', () => {
    const p = { id: 'p', name: 'p', items: [
      item({ id: 'a', part: '目录', prop: '位置', value: 129, unit: '磅' }),
      item({ id: 'b', part: '一级标题', prop: '位置', value: 140, unit: '磅' }),
      item({ id: 'c', part: '正文', prop: '西文字体', value: 'Times NewRoman', unit: '无' }),
    ] } as unknown as Profile
    expect(relatedItems(p, '目录校准页的文字和 PDF 对不上').map((x) => x.id)).toEqual(['a', 'b'])
    expect(relatedItems(p, '字体表里没有“Times NewRoman”。').map((x) => x.id)).toEqual(['c'])
  })
})

describe('排版报错进返工环', () => {
  const base = (): Profile => ({ id: 'from-spec', name: 'x', items: [item({ id: 'toc.pos', part: '目录', prop: '位置', value: 129.29, unit: '磅' }), item({ id: 'body.latin', part: '正文', prop: '西文字体', value: 'Times NewRoman', unit: '无' })] }) as unknown as Profile

  it('子 agent 改了档案就重排；排之前字体名已经按字体表规整；每次的报错和改动记进 build/typeset-rework.json', async () => {
    const prompts: string[] = []
    let w: Work
    const fanout: Fanout = {
      async run(round, tasks, _hooks, opts) {
        expect(round).toBe('build')
        expect(opts?.budgetMs).toBeGreaterThan(0)
        prompts.push(tasks[0]!.prompt)
        const p = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.profile), 'utf8')) as Profile
        p.items.find((x) => x.id === 'toc.pos')!.value = 187.39
        fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(p))
        return { results: [{ fixed: true, summary: '目录第一条在标题上面，挪到标题下', files: ['profile.json'] }], stopReason: 'completed', runs: [], ms: 1 }
      },
    }
    w = work('agent-fix', fanout, base())
    const seen: unknown[] = []
    const typeset = (async (_e: Engine, _d: Doc, p: Profile) => {
      seen.push(p.items.find((x) => x.id === 'body.latin')!.value)
      if (p.items.find((x) => x.id === 'toc.pos')!.value !== 187.39) throw new Error('目录校准页的文字和 PDF 对不上（多半是字体问题）')
      return OK
    }) as unknown as typeof typesetWhatWeCan
    const r = await typesetOrRework(w, e, DOC, base(), { fonts: FONTS, until: Date.now() + 600_000, typeset })
    expect(seen).toEqual(['Times New Roman', 'Times New Roman'])
    expect(r.profile.items.find((x) => x.id === 'toc.pos')!.value).toBe(187.39)
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('目录校准页的文字和 PDF 对不上')
    expect(prompts[0]).toContain('toc.pos｜目录/位置')
    const log = (await load<TypesetRework>(w, TYPESET_REWORK_FILE))!
    expect(log.ok).toBe(true)
    expect(log.tidied[0]).toContain('Times NewRoman')
    expect(log.attempts).toHaveLength(1)
    expect(log.attempts[0]).toMatchObject({ round: 1, by: 'agent', summary: '目录第一条在标题上面，挪到标题下', files: ['profile.json'] })
    expect(log.attempts[0]!.changed).toEqual(['目录/位置：129.29 磅 → 187.39 磅'])
    const agents = (await load<Record<string, StepAgents>>(w, FILES.agents))!
    expect(agents.build!.rework).toBe(1)
  })

  it('引擎报缺排版必需项：按它报的清单从通用档案补，补得上就不派子 agent', async () => {
    const fanout: Fanout = { async run() { throw new Error('不该派子 agent') } }
    const w = work('code-fill', fanout, base())
    const typeset = (async (_e: Engine, _d: Doc, p: Profile) => {
      if (!p.items.some((x) => x.part === '页边距' && x.prop === '左边距')) throw new e.ProfileUnusableError('from-spec', ['页边距/左边距'])
      return OK
    }) as unknown as typeof typesetWhatWeCan
    const r = await typesetOrRework(w, e, DOC, base(), { fonts: FONTS, until: Date.now() + 600_000, typeset })
    expect(r.profile.items.some((x) => x.part === '页边距' && x.prop === '左边距' && x.source.kind === 'default')).toBe(true)
    const log = (await load<TypesetRework>(w, TYPESET_REWORK_FILE))!
    expect(log.attempts.map((a) => a.by)).toEqual(['code'])
    expect(log.attempts[0]!.changed[0]).toContain('规范没写·按通行做法')
    // 存回了会话的档案，后面的自测、重排用的是补过的
    expect((await load<Profile>(w, FILES.profile))!.items.some((x) => x.part === '页边距' && x.prop === '左边距')).toBe(true)
  })

  it(`返工 ${MAX_TYPESET_REWORK} 次还排不出来才失败，报错里说经过在哪；子 agent 写坏的档案退回`, async () => {
    let n = 0
    let w: Work
    const fanout: Fanout = {
      async run() {
        n++
        if (n === 1) fs.writeFileSync(path.join(w.dir, FILES.profile), '{坏的')
        return { results: [null], stopReason: 'completed', runs: [], ms: 1 }
      },
    }
    w = work('give-up', fanout, base())
    const typeset = (async () => { throw new Error('排不出来') }) as unknown as typeof typesetWhatWeCan
    await expect(typesetOrRework(w, e, DOC, base(), { fonts: FONTS, until: Date.now() + 600_000, typeset })).rejects.toThrow(/返工 3 次还没解决/)
    expect(n).toBe(MAX_TYPESET_REWORK)
    const log = (await load<TypesetRework>(w, TYPESET_REWORK_FILE))!
    expect(log.ok).toBe(false)
    expect(log.attempts.map((a) => a.by)).toEqual(['agent', 'agent', 'agent', 'none'])
    expect(log.attempts[0]!.changed[0]).toContain('退回改之前的')
    expect(log.attempts[0]!.summary).toBe('没交结果')
    expect((await load<Profile>(w, FILES.profile))!.items).toHaveLength(2)
  })

  it('预算不够不再返工；不是 agent 会话照旧报原来的错', async () => {
    const fanout: Fanout = { async run() { throw new Error('不该派子 agent') } }
    const typeset = (async () => { throw new Error('排不出来') }) as unknown as typeof typesetWhatWeCan
    await expect(typesetOrRework(work('no-budget', fanout, base()), e, DOC, base(), { fonts: FONTS, until: Date.now() + 10_000, typeset })).rejects.toThrow(/^排不出来$/)
    await expect(typesetOrRework(work('plain', fanout, base(), false), e, DOC, base(), { fonts: FONTS, until: Date.now() + 600_000, typeset })).rejects.toThrow(/^排不出来$/)
  })

  it('两版档案的差别：加了、改了值、去掉的项', () => {
    const a = { id: 'p', name: 'p', items: [item({ id: 'x', part: '目录', prop: '位置', value: 1, unit: '磅' }), item({ id: 'y', part: '正文', prop: '字号', value: '小四', unit: '字号名' })] } as unknown as Profile
    const b = { id: 'p', name: 'p', items: [item({ id: 'x', part: '目录', prop: '位置', value: 2, unit: '磅' }), item({ id: 'z', part: '参考文献', prop: '位置', value: 110.5, unit: '磅' })] } as unknown as Profile
    expect(profileDiff(a, b)).toEqual(['目录/位置：1 磅 → 2 磅', '加了 参考文献/位置 = 110.5 磅', '去掉了 正文/字号（"小四" 字号名）'])
  })

  it('排出来文字对不上、页眉压进正文：也交给子 agent，改好了就用新的；只差编号符号的不改格式，如实报', async () => {
    // 页眉位置是规范定的（P13 起不是规范定的冲突在排版前由代码改，见 p13.spec.ts）：排出来发现文字对不上、页眉压正文，交子 agent
    const withHeader = (): Profile => ({ ...base(), items: [...base().items, item({ id: 'hdr.pos', part: '页眉', prop: '位置', value: 82.79, unit: '磅', source: { kind: 'spec', ref: { clause: '', quote: '页眉' } } }), item({ id: 'top', part: '页边距', prop: '上边距', value: 89.6, unit: '磅' }), item({ id: 'size', part: '正文', prop: '字号', value: 12, unit: '磅' })] }) as unknown as Profile
    expect(layoutProblem(e, withHeader(), { same: true })?.message).toContain('页眉基线 82.79 磅')
    expect(layoutProblem(e, base(), { same: true })).toBeUndefined()
    let w: Work
    const prompts: string[] = []
    const fanout: Fanout = {
      async run(_round, tasks) {
        prompts.push(tasks[0]!.prompt)
        const p = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.profile), 'utf8')) as Profile
        p.items.find((x) => x.id === 'hdr.pos')!.value = 62
        fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(p))
        return { results: [{ fixed: true, summary: '页眉往上挪', files: ['profile.json'] }], stopReason: 'completed', runs: [], ms: 1 }
      },
    }
    w = work('text-mismatch', fanout, withHeader())
    const typeset = (async (_e: Engine, _d: Doc, p: Profile) => {
      const same = p.items.find((x) => x.id === 'hdr.pos')!.value === 62
      return { ...OK, result: { ...OK.result, text: same ? { same: true, unmatched: [], missing: [] } : { same: false, unmatched: [{ page: 10, baseline: 89.6, text: '1.2 研究内容城市社区' }], missing: [] } } }
    }) as unknown as typeof typesetWhatWeCan
    const r = await typesetOrRework(w, e, DOC, withHeader(), { fonts: FONTS, until: Date.now() + 600_000, typeset })
    expect(r.result.text.same).toBe(true)
    // 规范定的页眉位置和正文首行冲突：排版前就交子 agent（不先排一遍）
    expect(prompts[0]).toMatch(/排版前核对[\s\S]*页眉基线 82\.79 磅/)
    expect(prompts[0]).toContain('hdr.pos｜页眉/位置')
    const log = (await load<TypesetRework>(w, TYPESET_REWORK_FILE))!
    expect(log.attempts.map((a) => a.by)).toEqual(['agent'])
    expect(log.attempts[0]!.changed).toEqual(['页眉/位置：82.79 磅 → 62 磅'])

    // 只差引擎生成的编号（圆圈编号、方括号序号）：不派子 agent，照原样交，记下原因
    const none: Fanout = { async run() { throw new Error('不该派子 agent') } }
    const w2 = work('numbering-only', none, base())
    const numbering = (async () => ({ ...OK, result: { ...OK.result, text: { same: false, unmatched: [{ page: 3, baseline: 700, text: '①' }, { page: 4, baseline: 720, text: '[12]' }], missing: [] } } })) as unknown as typeof typesetWhatWeCan
    const r2 = await typesetOrRework(w2, e, DOC, base(), { fonts: FONTS, until: Date.now() + 600_000, typeset: numbering })
    expect(r2.result.text.same).toBe(false)
    const log2 = (await load<TypesetRework>(w2, TYPESET_REWORK_FILE))!
    expect(log2.attempts).toHaveLength(1)
    expect(log2.attempts[0]).toMatchObject({ by: 'none' })
    expect(log2.attempts[0]!.summary).toContain('引擎自己的误判')
  })
})
