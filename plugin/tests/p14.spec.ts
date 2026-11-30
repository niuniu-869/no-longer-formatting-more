// P14 回归：给 agent 放权（时间按整篇算、校验改归一、量具、代码复量、封面交 agent、交付前核对、机械修复、自查诚实）。
// 每一条对应第三次全跑（v3-dev30c-20261119-1245）或 A1 盲审里的一类失败，见 qa/_runs/q1-20261115/p14-compare.md。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type FormatItem, type PageLines, type Profile } from '../src/engine.ts'
import { mergeAndCheckWithDefaults, type Flat } from '../src/formatting.ts'
import { canonicalPlace, quoteFound, typesetKeyTable } from '../src/normalize.ts'
import { dropShadowedDefaults, geometryProblems, substituteMissingFonts } from '../src/buildfix.ts'
import { classify } from '../src/honest.ts'
import { remeasureFlat } from '../src/remeasure.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState } from '../src/shared.ts'
import { draftFormat, type Fanout, type FanoutOutcome, FILES, type FormatRecord, formatJobOf, load, prepare, refreshFormat, settleFormat, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import type { FanoutTask } from '../src/workflow.ts'
// @ts-expect-error 脚本是 .mjs，没有类型
import { inputNames } from '../scripts/input-names.mjs'

const QUOTE = '本规定适用于全校研究生学位论文的撰写。'
const HEADER = '页眉用小五号宋体，居中。'
const SPEC = `${QUOTE}\n${HEADER}\n各培养单位可以根据本规定另行补充。\n`
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p14-'))
const SPEC_FILE = path.join(tmp, 'spec.txt')
fs.writeFileSync(SPEC_FILE, SPEC)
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
const empty = (tasks: readonly FanoutTask[]): FanoutOutcome => ({ results: tasks.map(() => null), stopReason: 'completed', runs: [], ms: 0 })

function work(name: string, mode: SessionState['mode'], fanout: Fanout, detached?: Fanout): Work {
  let state = initialState(name, mode)
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir, { recursive: true })
  return {
    session: name, mode, dir, fanout, agentic: true, cacheDir: path.join(tmp, `${name}-cache`),
    ...(detached ? { detachedFanout: detached } : {}),
    state: { get: () => state, apply: (p) => (state = applyPatch(state, p, state.rev + 1)) },
    url: (f) => `api/nlfm/file?session=${name}&name=${f}`,
  }
}

describe('第 1 项：一键排完时排版不等拆格式，后交的在循环里并进去', () => {
  it('准备段不等还没交的份：先存一份档案返回；后交的由 refreshFormat 并进 profile.json；循环改过的项不动；settleFormat 撤下还没交的', async () => {
    let release!: (v: unknown) => void
    const late = new Promise((r) => { release = r })
    const aborted: string[] = []
    const fanout: Fanout = {
      async run(round, tasks, hooks, o = {}) {
        if (round !== 'format') return empty(tasks)
        const t = tasks[0]!
        hooks?.start?.(t, { childId: `c-${t.id}`, at: Date.now() })
        let v: unknown = { items: [], notSpecified: { reason: '规范没写这几个部位', quote: QUOTE } }
        if (t.id === 'header') v = await late
        if (t.id === 'refs') {
          // 一直不交，直到被撤下
          await new Promise<void>((r) => o.signal?.addEventListener('abort', () => r()))
          aborted.push(t.id)
          hooks?.end?.(t, { outcome: 'cancelled', at: Date.now() })
          return { results: [null], stopReason: 'cancelled', runs: [], ms: 1, cancelled: [0] }
        }
        hooks?.end?.(t, { outcome: 'completed', at: Date.now() })
        return { results: [v], stopReason: 'completed', runs: [{ task: t.id, label: t.label, startedAt: Date.now() }], ms: 1 }
      },
    }
    const never: Fanout = { run: async () => { throw new Error('后台拆格式要走 detachedFanout') } }
    const w = work('bg', 'auto', never, fanout)
    const r = await draftFormat(w, { spec: SPEC_FILE, startedAt: Date.now(), deadline: Date.now() + 10 * 60_000, background: true }) as { background?: boolean; pending?: string[]; ok: boolean }
    expect(r.background).toBe(true)
    expect(r.ok).toBe(false)
    expect(r.pending).toEqual(expect.arrayContaining(['页眉和页码', '参考文献']))
    const job = formatJobOf(w)!
    expect(job.settled).toBe(false)
    const before = (await load<Profile>(w, FILES.profile))!
    expect(before.items.find((x) => x.part === '页眉' && x.prop === '字号' && !x.slot)?.source.kind).toBe('default')
    // 循环里子 agent 改过一项（页眉的对齐，note 里记了“排版循环第 1 轮…改了”）：后交的同一位置不覆盖它；
    // 排版时代码规整过的（页眉字号的值、量法变了，id 和出处没变）照样换成后交的规范项（第一次真跑按整条比，几乎都被当成改过）
    const align = before.items.find((x) => x.part === '页眉' && x.prop === '对齐' && !x.slot)!
    const size = before.items.find((x) => x.part === '页眉' && x.prop === '字号' && !x.slot)!
    const edited = { ...before, items: before.items.map((x) => (x === align ? { ...x, value: 'right', say: '右对齐（循环里改的）', note: '排版循环第 1 轮按「页眉和页码」的查证改了：原来 居中' } : x === size ? { ...x, value: 9.01, unit: '磅', check: { metric: 'font-size', of: '页眉', target: 9.01, tol: 0.3 } } : x)) }
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(edited))
    const v0 = job.version()
    release({ items: [
      flat({ id: 'header.size', part: '页眉', prop: '字号', say: '小五号', value: '小五', unit: '字号名', quote: HEADER }),
      flat({ id: 'header.align', part: '页眉', prop: '对齐', say: '居中', value: 'center', quote: HEADER }),
    ] })
    await job.wait(v0, Date.now() + 5000)
    for (let i = 0; i < 50 && job.snapshot().pending.includes('header'); i += 1) await job.wait(job.version(), Date.now() + 200)
    const got = (await refreshFormat(w))!
    expect(got.areas).toContain('header')
    const after = (await load<Profile>(w, FILES.profile))!
    expect(after.items.find((x) => x.part === '页眉' && x.prop === '字号' && !x.slot)?.source.kind).toBe('spec')
    expect(after.items.find((x) => x.part === '页眉' && x.prop === '对齐' && !x.slot)?.say).toBe('右对齐（循环里改的）')
    expect(got.pending).toContain('refs')
    await settleFormat(w, '循环到点撤下了还没交的')
    expect(aborted).toEqual(['refs'])
    expect(formatJobOf(w)).toBeUndefined()
    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.background).toBe(true)
    expect(rec.areas.find((a) => a.id === 'header')!.delivered).toBe(true)
    expect(rec.areas.find((a) => a.id === 'refs')!.delivered).toBe(false)
    expect(rec.unprovidedAreas).toContain('refs')
  })
})

describe('第 1 项：读入的子 agent 先排上队，拆格式再派（拆格式不先占满名额）', () => {
  it('一键排完的准备段：第一批派出去的是读入；读入派完才派拆格式', async () => {
    const order: string[] = []
    const fanout: Fanout = {
      async run(round, tasks) {
        order.push(round)
        await new Promise((r) => setTimeout(r, 20))
        return { results: tasks.map((t) => (round === 'format' ? { items: [], notSpecified: { reason: '规范没写', quote: QUOTE } } : t.id.startsWith('s') ? { missing: [], notes: [], summary: 'ok' } : null)), stopReason: 'completed', runs: [], ms: 1 }
      },
    }
    const w = work('prepare-order', 'auto', fanout, fanout)
    await prepare(w, { path: path.resolve(import.meta.dirname, '../../engine/fixtures/sample/sample.docx'), name: 'sample.docx' }, { spec: SPEC_FILE })
    await formatJobOf(w)?.done
    const nonFonts = order.filter((r) => r !== 'fonts')
    // 读入阶段改为零 LLM 确定性执行后，不占用并发槽位，format 第一时间直接启动
    expect(nonFonts.includes('read')).toBe(false)
    expect(nonFonts[0]).toBe('format')
  }, 60_000)
})

describe('第 2 项：校验能认的写法由代码归一，归一不了的只拿掉那一项，只有红线退回', () => {
  const run = (items: Flat[], spec = SPEC) => mergeAndCheckWithDefaults(e, new Map([['page', items]]), spec, { defaults: generic })
  it('纸张写尺寸、分隔符单位写“个”、正文上的起始规则：归一并记依据，不退回', () => {
    const q = '纸张 210×297mm；每章另起一页；脚注序号与内容之间空1个半角字符。'
    const m = run([
      flat({ id: 'paper', part: '纸张', prop: '纸张大小', say: '210×297mm', value: '210×297mm', quote: q }),
      flat({ id: 'start', part: '正文', prop: '起始规则', say: '每章另起一页', value: '每章另起一页', quote: q }),
    ], `${SPEC}${q}\n`)
    expect(m.problems.size).toBe(0)
    expect(m.profile.items.find((x) => x.part === '纸张' && x.prop === '纸张大小')?.value).toBe('A4')
    expect(m.profile.items.find((x) => x.part === '一级标题' && x.prop === '起始规则' && x.source.kind === 'spec')).toBeDefined()
    expect(m.normalized.length).toBeGreaterThanOrEqual(2)
  })
  it('归一不了的（长度写成文字）：只拿掉这一项、记进“没拆出来”，不退回；原话找不到的才退回', () => {
    const q = '上边距适中。'
    const m = run([
      flat({ id: 'top', part: '页边距', prop: '上边距', say: '适中', value: '适中', unit: '无', quote: q }),
      flat({ id: 'fake', part: '正文', prop: '字号', say: '小四号', value: '小四', unit: '字号名', quote: '正文用小四号宋体' }),
    ], `${SPEC}${q}\n`)
    const probs = [...m.problems.values()].flat().join('\n')
    expect(probs).toMatch(/fake|正文用小四号宋体/)
    expect(probs).not.toMatch(/适中/)
    // 长度写成文字的这一条成了“其他”（排版器用不上，交付时列进复核）或拿掉
    const top = m.profile.items.find((x) => x.id === 'top')
    expect(top === undefined || top.prop === '其他').toBe(true)
  })
  it('PDF 规范的原话夹着换行、页码：原话按子序列找得到（允许多出几个字）；短原话必须一字不差', () => {
    const spec = '正文用小四号宋体，行距 1.5\n12\n倍，首行缩进两个字符。'
    expect(quoteFound('正文用小四号宋体，行距1.5倍，首行缩进两个字符。', spec)).toBe(true)
    expect(quoteFound('正文用小四号黑体，行距1.5倍，首行缩进两个字符。', spec)).toBe(false)
    expect(quoteFound('小四宋体', spec)).toBe(false)
  })
})

describe('第 8 项：子 agent 的项归一到排版器真用的位置上；同一位置有规范的，通行做法不生效', () => {
  it('正文 slot=body 的字体（规范项带了排版器不认的 slot 那一类）：去掉 slot，落到 正文|字体 上，通行做法的宋体拿掉', () => {
    const q = '正文用仿宋小四号，1.5倍行距。'
    const m = mergeAndCheckWithDefaults(e, new Map([['page', [
      flat({ id: 'body.text-font', part: '正文', prop: '字体', slot: 'body', say: '仿宋', value: '仿宋', quote: q }),
      flat({ id: 'body.text-en', part: '正文', prop: '字体', slot: 'en', say: 'Times New Roman', value: 'Times New Roman', quote: q }),
    ]]]), `${SPEC}${q}\n`, { defaults: generic })
    const fonts = m.profile.items.filter((x) => x.part === '正文' && x.prop === '字体' && !x.slot && x.level === undefined)
    expect(fonts).toHaveLength(1)
    expect(fonts[0]!.value).toBe('仿宋')
    expect(fonts[0]!.source.kind).toBe('spec')
    expect(m.profile.items.find((x) => x.part === '正文' && x.prop === '西文字体' && !x.slot)?.source.kind).toBe('spec')
  })
  it('正文上带章节级别的标题格式挪到对应的级标题；级标题上的 slot=title 去掉；另起页部分的 slot=title 留着', () => {
    expect(canonicalPlace({ part: '正文', prop: '字号', level: 1 })).toMatchObject({ part: '一级标题', prop: '字号' })
    expect(canonicalPlace({ part: '二级标题', prop: '字体', slot: 'title' })).toMatchObject({ part: '二级标题', prop: '字体' })
    expect(canonicalPlace({ part: '中文摘要', prop: '字号', slot: 'title' })).toBeUndefined()
    expect(canonicalPlace({ part: '中文摘要', prop: '字号', slot: 'body' })).toMatchObject({ part: '中文摘要', prop: '字号' })
    // 页边距的小名写“正文部分”（main）：就是全文的页边距；别的小名（详细摘要页）不动
    expect(canonicalPlace({ part: '页边距', prop: '左边距', slot: 'main' })).toMatchObject({ part: '页边距', prop: '左边距' })
    expect(canonicalPlace({ part: '页边距', prop: '左边距', slot: 'detailed-abstract' })).toBeUndefined()
  })
  it('引用标注“上标”交成“其他”的：归一到 引用标注|位置 = super，通行做法的平排不再生效', () => {
    const q = '正文中引用文献的序号用方括号括起，以上标形式标注。'
    const m = mergeAndCheckWithDefaults(e, new Map([['refs', [
      flat({ id: 'cite.sup', part: '引用标注', prop: '其他', say: '序号以上标形式标注', value: '以上标形式标注', quote: q }),
    ]]]), `${SPEC}${q}\n`, { defaults: generic })
    const pos = m.profile.items.filter((x) => x.part === '引用标注' && x.prop === '位置')
    expect(pos).toHaveLength(1)
    expect(pos[0]!.value).toBe('super')
    expect(pos[0]!.source.kind).toBe('spec')
  })
  it('给子 agent 的位置表由代码按排版器读的键生成，带上摘要、目录的标题', () => {
    const t = typesetKeyTable(e, ['中文摘要', '目录'])
    expect(t).toMatch(/中文摘要\/字号/)
    expect(t).toMatch(/slot=title/)
  })
})

describe('第 8 项：自查分三类，“通过”只给目标出自规范或模板、排版器用了、代码量过对上的', () => {
  const item = (id: string, kind: 'spec' | 'default' | 'sample', extra: Partial<FormatItem> = {}): FormatItem => ({
    id, part: '正文', prop: '字号', value: '小四', unit: '字号名', say: '小四号',
    source: kind === 'spec' ? { kind: 'spec', ref: { file: 'spec.pdf', clause: '', quote: 'q' } } : kind === 'sample' ? { kind: 'sample', ref: { file: 'spec.pdf', page: 3 }, measured: '' } : { kind: 'default', why: '通行做法' },
    ...extra,
  }) as FormatItem
  const res = (id: string, status: 'pass' | 'fail' | 'unmeasured', extra = {}) => ({ id, part: '正文', prop: '字号', say: '', status, ...extra })
  it('分得清：规范项用了且过 → 通过；没被排版器用 → 复核；通行做法 → 单列；没量 → 复核；模板量的数没复核 → 复核；没拆出来、没拆完 → 复核', () => {
    const profile = { id: 'p', name: 'p', items: [
      item('a', 'spec'),
      item('b', 'spec', { prop: '字体', value: '仿宋', slot: 'body' }),
      // 段前：范文、模板实测量不出的位置（P15：规范是模板时，范文实测量得出的位置上的通行做法列进复核，见 p15-template.spec.ts）
      item('c', 'default', { prop: '段前' }),
      item('d', 'spec', { prop: '首行缩进' }),
      item('e', 'sample', { prop: '位置' }),
      item('f', 'spec', { prop: '对齐' }),
      item('g', 'default', { part: '参考文献', prop: '字号' }),
      item('h', 'default', { prop: '加粗' }),
    ] } as unknown as Profile
    const report = { profile: 'p', pages: 3, summary: { pass: 0, fail: 0, unmeasured: 0 }, labeling: 'map', parts: {}, unlabeled: 0, items: [
      res('a', 'pass'), res('b', 'pass'), res('c', 'pass'), res('d', 'unmeasured', { why: '量法缺' }), res('e', 'pass'), res('f', 'fail', { target: 'justify', measured: 'left', where: [{ page: 2, y: 100 }] }), res('g', 'pass'), res('h', 'pass'),
    ] } as never
    const h = classify({
      profile, report,
      use: { typeset: { ids: ['a', 'c', 'd', 'e', 'f', 'g', 'h'] } },
      record: { remeasured: [{ id: 'e', status: 'unverified', why: '没写行号' }], unprovidedAreas: ['refs'], droppedItems: [{ id: 'z', part: '正文', prop: '加粗', say: '标题加粗', why: '写法认不出' }], areas: [{ id: 'refs', label: '参考文献', why: '到点没交' }] },
      map: [{ id: 'b1', part: '正文', segments: [{ page: 2, baselines: [100], x0: 90, x1: 500 }] }] as never,
    })
    expect(h.passIds).toEqual(['a'])
    expect(h.defaultIds).toEqual(['c'])
    const why = new Map(h.review.map((x) => [x.id ?? x.part, x.why]))
    expect(why.get('b')).toMatch(/排版器用不上/)
    expect(why.get('d')).toMatch(/量不到/)
    expect(why.get('e')).toMatch(/没法.*复核/)
    expect(why.get('f')).toMatch(/没对上/)
    expect(why.get('z')).toMatch(/没拆出来/)
    expect(why.get('refs')).toMatch(/没拆完/)
    // 参考文献没拆完：它的通行做法项不算“规范没写”；正文“加粗”那一项规范写了没拆出来：同一位置的通行做法也不算
    expect(h.defaultIds).not.toContain('g')
    expect(h.defaultIds).not.toContain('h')
    expect(h.review.find((x) => x.id === 'f')!.pages).toEqual([2])
    expect(h.line).toMatch(/按规范或模板核对通过 1 项；规范没写、按通行做法排 1 项；需要你复核 6 项/)
  })
  it('拆格式拆出来、没并进成品的规范项（兜底）：列进复核，那个位置上的通行做法不算“规范没写”', () => {
    const profile = { id: 'p', name: 'p', items: [item('c', 'default', { prop: '行距' })] } as unknown as Profile
    const report = { items: [res('c', 'pass')], summary: { pass: 1, fail: 0, unmeasured: 0 } } as never
    const h = classify({ profile, report, use: { typeset: { ids: ['c'] } }, formatProfile: [item('s', 'spec', { prop: '行距', value: 20, unit: '磅' })] })
    expect(h.defaultIds).toEqual([])
    expect(h.review.map((x) => x.id)).toEqual(['s'])
    expect(h.review[0]!.why).toMatch(/没并进/)
    // 同一位置成品用的是范文实测的值：也不算通过
    const p2 = { id: 'p', name: 'p', items: [item('m', 'sample', { prop: '行距', source: { kind: 'sample', measured: '范文' } } as never)] } as unknown as Profile
    const h2 = classify({ profile: p2, report: { items: [res('m', 'pass')], summary: { pass: 1, fail: 0, unmeasured: 0 } } as never, use: { typeset: { ids: ['m'] } }, formatProfile: [item('s', 'spec', { prop: '行距', value: 20, unit: '磅' })] })
    expect(h2.passIds).toEqual([])
    expect(h2.review.map((x) => x.id).sort()).toEqual(['m', 's'])
  })
  it('同一部位同一属性规范写了、写在排版器不认的小名上：那一位置的通行做法不算“规范没写”，列进复核', () => {
    const profile = { id: 'p', name: 'p', items: [item('dl', 'default', { part: '页边距', prop: '左边距' }), item('sl', 'spec', { part: '页边距', prop: '左边距', slot: 'detailed-abstract' })] } as unknown as Profile
    const h = classify({ profile, report: { items: [res('dl', 'pass')], summary: { pass: 1, fail: 0, unmeasured: 0 } } as never, use: { typeset: { ids: ['dl'] } } })
    expect(h.defaultIds).toEqual([])
    expect(h.review.find((x) => x.id === 'dl')!.why).toMatch(/规范对这一项有写法/)
  })
  it('只帮我查（没有排版器那一层）：规范项量过对上就是通过', () => {
    const profile = { id: 'p', name: 'p', items: [item('a', 'spec'), item('c', 'default')] } as unknown as Profile
    const report = { items: [res('a', 'pass'), res('c', 'pass')], summary: { pass: 2, fail: 0, unmeasured: 0 } } as never
    const h = classify({ profile, report, checkOnly: true })
    expect(h.passIds).toEqual(['a'])
    expect(h.defaultIds).toEqual(['c'])
    expect(h.review).toEqual([])
  })
})

describe('第 4 项：子 agent 量模板报的数，代码在同一页同一行复量', () => {
  const page: PageLines = {
    page: 3, width: 595.28, height: 841.89,
    lines: [
      { page: 3, baseline: 100, x0: 220, x1: 375, size: 16, font: 'SimHei', text: '第一章 绪论', runs: [], bold: true },
      ...[130, 153.4, 176.8, 200.2].map((b) => ({ page: 3, baseline: b, x0: 90, x1: 505, size: 12, font: 'SimSun', text: '正文正文正文正文正文正文正文正文正文正文', runs: [] })),
    ],
  } as unknown as PageLines
  const sample = (x: Partial<Flat>) => flat({ source: 'sample', refFile: 'spec.pdf', refPage: 3, ...x })
  it('对上了记“对上”；对不上以代码量的为准、改值、记下子 agent 报的；没写行号的记“没复核”', () => {
    const ok = remeasureFlat(e, [page], sample({ id: 'h1.size', part: '一级标题', prop: '字号', value: '三号', unit: '字号名', refLine: 1 }))
    expect(ok.status).toBe('match')
    const wrong = sample({ id: 'body.size', part: '正文', prop: '字号', value: '四号', unit: '字号名', refLine: 2 })
    const r = remeasureFlat(e, [page], wrong)
    expect(r.status).toBe('mismatch')
    expect(wrong.value).toBe('12')
    expect(wrong.unit).toBe('磅')
    expect(wrong.measured).toMatch(/子 agent 报 四号/)
    const pitch = remeasureFlat(e, [page], sample({ id: 'body.pitch', part: '正文', prop: '行距', value: '20', unit: '磅', valueType: 'number', refLine: 2 }))
    expect(pitch.status).toBe('mismatch')
    expect(pitch.code).toMatch(/23\.4/)
    expect(remeasureFlat(e, [page], sample({ id: 'h1.pos', part: '一级标题', prop: '位置', value: '100', unit: '磅', valueType: 'number', refLine: 1 })).status).toBe('match')
    expect(remeasureFlat(e, [page], sample({ id: 'n', prop: '字号', value: '小四', unit: '字号名' })).status).toBe('unverified')
    expect(remeasureFlat(e, [page], sample({ id: 'p9', prop: '字号', value: '小四', unit: '字号名', refPage: 9, refLine: 1 })).status).toBe('unverified')
    expect(remeasureFlat(e, undefined, sample({ id: 'docx', prop: '字号', value: '小四', unit: '字号名', refLine: 1 })).why).toMatch(/不是 PDF/)
    // 固定文字：这一行的字里有它；写的是排法（章名）的量不出来
    expect(remeasureFlat(e, [page], sample({ id: 'hd', part: '页眉', prop: '内容', value: 'text:第一章 绪论', refLine: 1 })).status).toBe('match')
    expect(remeasureFlat(e, [page], sample({ id: 'hd2', part: '页眉', prop: '内容', value: 'text:某某学位论文', refLine: 1 })).status).toBe('unverified')
    expect(remeasureFlat(e, [page], sample({ id: 'hd3', part: '页眉', prop: '内容', value: 'odd:part,even:title', refLine: 1 })).status).toBe('unverified')
  })
})

describe('第 4 项：排版前的几何核对加“另起一页的部分落在版心下半页”', () => {
  it('一级标题位置 746.7 磅（从页底附近的行量来的那一类）：报出来，按通行做法相对版心首行的距离给修法', () => {
    const top = generic.find((x) => x.part === '页边距' && x.prop === '上边距')!
    const items = generic.map((x) => (x.part === '一级标题' && x.prop === '位置' && !x.slot && !x.pair ? { ...x, value: 746.7, unit: '磅', source: { kind: 'sample', measured: '范文' } } : x)) as FormatItem[]
    const g = geometryProblems(e, { id: 'p', name: 'p', items } as Profile, generic)
    const hit = g.find((x) => x.change.part === '一级标题' && x.change.prop === '位置')
    expect(hit?.message).toMatch(/下半页/)
    const h1 = generic.find((x) => x.part === '一级标题' && x.prop === '位置' && !x.slot && !x.pair)!
    expect(hit!.fix).toBeCloseTo(e.itemPt(top)! + (e.itemPt(h1)! - e.itemPt(top)!), 1)
    // 正常的位置不报
    expect(geometryProblems(e, { id: 'p', name: 'p', items: generic } as Profile, generic).some((x) => /下半页/.test(x.message))).toBe(false)
  })
})

describe('新机制出错退回旧做法：字体表里没有的字体', () => {
  it('换成通行做法的字体、换 id、记 default，原来那一条拿掉（交付时由兜底列进复核），不让整次重排报错', () => {
    const items = [
      { id: 'cover.title-font', part: '封面', prop: '字体', slot: 'title', value: '方正小标宋简体', say: '方正小标宋简体', source: { kind: 'spec', ref: { file: 's', clause: '', quote: 'q' } } },
      { id: 'body.font', part: '正文', prop: '字体', value: '宋体', say: '宋体', source: { kind: 'default', why: '' } },
    ] as unknown as FormatItem[]
    const r = substituteMissingFonts({ id: 'p', name: 'p', items } as Profile, ['宋体', '黑体', 'Times New Roman'], generic)
    expect(r.notes).toHaveLength(1)
    expect(r.profile.items.map((x) => x.id)).toEqual(['cover.title-font.local-font', 'body.font'])
    expect(r.profile.items[0]!.source.kind).toBe('default')
    expect(r.profile.items[0]!.value).toBe('宋体')
    // 同一类的字体：楷体_GB2312 → 楷体，Noto Sans → 黑体（P17a 第 11 项：楷体/仿宋别名映射到本机字库，不回退成宋体）
    const k = substituteMissingFonts({ id: 'p', name: 'p', items: [{ ...items[0]!, value: '楷体_GB2312' }, { ...items[0]!, id: 'h', value: 'NotoSansCJKsc-Regular' }] } as Profile, ['宋体', '黑体', '楷体', 'Times New Roman'], generic)
    expect(k.profile.items.map((x) => x.value)).toEqual(['楷体', '黑体'])
    // 兜底：拆格式档案里的那一条在成品档案里没有，列进复核
    const h = classify({ profile: r.profile, report: { items: [], summary: { pass: 0, fail: 0, unmeasured: 0 } } as never, formatProfile: items })
    expect(h.review.map((x) => x.id)).toContain('cover.title-font')
    expect(h.defaultIds).not.toContain('cover.title-font.local-font')
  })
})

describe('页眉按左右写了内容：通行做法那条不带位置的不排', () => {
  it('规范写了带 slot 的页眉内容，拿掉通行做法的不带 slot 那条；规范自己写的不带 slot 那条留着', () => {
    const items = [
      { id: 'h.c', part: '页眉', prop: '内容', value: 'odd:part,even:title', say: '', source: { kind: 'default', why: '' } },
      { id: 'h.l', part: '页眉', prop: '内容', slot: 'left', value: 'text:某大学学位论文', say: '', source: { kind: 'spec', ref: { file: 's', clause: '', quote: 'q' } } },
      { id: 'f.c', part: '页脚', prop: '内容', value: 'none', say: '', source: { kind: 'default', why: '' } },
    ] as unknown as FormatItem[]
    const r = dropShadowedDefaults({ id: 'p', name: 'p', items } as Profile)
    expect(r.dropped).toEqual(['h.c'])
    expect(r.profile.items.map((x) => x.id)).toEqual(['h.l', 'f.c'])
    const keep = dropShadowedDefaults({ id: 'p', name: 'p', items: [{ ...items[0]!, source: { kind: 'spec', ref: { file: 's', clause: '', quote: 'q' } } }, items[1]!] } as unknown as Profile)
    expect(keep.dropped).toEqual([])
  })
})

describe('第 7 项：复制输入时三个文件名互不相同', () => {
  it('论文叫 sample.docx、范文也是 .docx：论文留原名，范文换名，不互相覆盖', () => {
    expect(inputNames({ paper: '/x/sample.docx', sample: '/y/范文.docx' })).toEqual({ paper: 'sample.docx', sample: 'sample-2.docx' })
    expect(inputNames({ paper: '/x/Spec.PDF', spec: '/y/a.pdf', sample: '/z/b.pdf' })).toEqual({ paper: 'Spec.PDF', spec: 'spec-2.pdf', sample: 'sample.pdf' })
    expect(inputNames({ paper: '/x/论文.docx', spec: '/y/规范.pdf' })).toEqual({ paper: '论文.docx', spec: 'spec.pdf' })
  })
})
