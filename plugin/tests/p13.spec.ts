/**
 * P13 的七类失败各补回归（不调模型，子 agent 换成假的；排版那几条用真引擎，要 NLFM_FONTS）：
 * 1. 规范文件绑错：网页规范认得出、去掉标签；规范不能是论文、不能和范文是同一个文件（调用方明说的除外）；format.json 记原名和哈希；调用方绑定的输入模型换不掉。
 * 2. “规范没写”成了出口：代码在规范里找部位证据，找到了不接受、把原话退回；找不到才接受；规范是模板示例时可以量规范文件本身（sample + ref）。
 * 3. 正文对不上也记成功：分隔符单位认不出来的退回；交付说明写明哪几处对不上。（引擎的脚注序号核对见 engine/tests/p13-footnote-toc.spec.ts）
 * 4. 交付缺自测：循环在查证前停了也有自测报告（代码写的 fallback）；缺了交付就报错，不悄悄跳过。
 * 5. 目录校准失败：排版前核对几何数值，不是规范定的由代码改，规范定的交子 agent 并说明冲突在哪；循环里的改动造成冲突的不收。
 * 6. 加派删了：预算到点还一项没交的份，总预算够就再派一次；不够就如实写进交付说明。
 * 7. 用时：第一遍排版给查证和交付留时间。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type FormatItem, type Profile } from '../src/engine.ts'
import { evidenceProblem, partEvidence, sentences } from '../src/evidence.ts'
import { mergeAndCheckWithDefaults, wordingProblem, type Flat } from '../src/formatting.ts'
import { boundFromEnv, formatFilesProblem, htmlText } from '../src/inputs.ts'
import { formatProblem } from '../src/intake.ts'
import { geometryProblems, repairGeometry } from '../src/buildfix.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState } from '../src/shared.ts'
import {
  type AgentsFile, applyRoundEdits, deliver, draftFormat, ensureSelftest, type Fanout, type FanoutOutcome, FILES, type FormatRecord, formatUnits,
  load, prepare, readSpec, SELFTEST_RESERVE_MS, textDiffOf, typesetOrRework, type Work,
} from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import { MIN_FIX_MS, MIN_LOOP_MS, MODEL_RESERVE_MS, STEP_BUDGET_MS, TOTAL_BUDGET_MS, type FanoutTask } from '../src/workflow.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
const DOCX = path.join(SAMPLE, 'sample.docx')
/** 一份没写格式用语的“规范”：子 agent 说“规范没写”时代码找不到证据，接受。 */
const QUOTE = '本规定适用于全校研究生学位论文的撰写。'
const SPEC = `${QUOTE}\n各培养单位可以根据本规定另行补充。\n`
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p13-'))
const SPEC_FILE = path.join(tmp, 'neutral-spec.txt')
fs.writeFileSync(SPEC_FILE, SPEC)
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

let e: Engine
beforeAll(async () => { e = await engine() })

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
const flat = (x: Partial<Flat>): Flat => ({
  id: 'x', part: '目录', prop: '字号', level: 0, pairFrom: '', pairTo: '', say: '', value: '', valueType: 'string', unit: '无',
  source: 'spec', clause: '', quote: '', measured: '', why: '', sampleValue: '', refPage: 0, ...x,
})
const write = (name: string, text: string | Buffer) => { const f = path.join(tmp, name); fs.writeFileSync(f, text); return f }

/** 拆格式的假帮手：answers[部位份] 是一串回答（第几次派就用第几个）；没写的份说规范没写（抄 QUOTE）。 */
type Until = { until?: number | (() => number | undefined) }
function scripted(answers: Record<string, ((t: FanoutTask, o: Until) => Promise<unknown> | unknown)[]>) {
  const tries = new Map<string, number>()
  const prompts = new Map<string, string[]>()
  const fanout: Fanout = {
    async run(round, tasks, hooks, o = {}) {
      if (round !== 'format') return empty(tasks)
      const t = tasks[0]!
      const n = (tries.get(t.id) ?? 0) + 1
      tries.set(t.id, n)
      prompts.set(t.id, [...(prompts.get(t.id) ?? []), t.prompt])
      hooks?.start?.(t, { childId: `c-${t.id}-${n}`, at: Date.now() })
      const f = answers[t.id]?.[n - 1]
      const v = f ? await f(t, o) : { items: [], notSpecified: { reason: '规范没写这几个部位', quote: QUOTE } }
      hooks?.end?.(t, { outcome: v === 'timeout' ? 'timeout' : 'completed', at: Date.now() })
      const run = { task: t.id, label: t.label, startedAt: Date.now() }
      if (v === 'timeout') return { results: [null], stopReason: 'timeout', runs: [run], ms: 1, timedOut: [0] }
      return { results: [v], stopReason: 'completed', runs: [run], ms: 1 }
    },
  }
  return { fanout, tries, prompts }
}

describe('1：规范文件由调用方交的决定', () => {
  it('网页规范：格式要求收 .html、.htm；读的时候去掉脚本、样式、注释和标签，表格一行一段、格子用“ | ”隔开，字符实体解开', async () => {
    expect(formatProblem('规范.html')).toBe('')
    expect(formatProblem('规范.htm')).toBe('')
    const html = '<html><head><title>x</title><style>p{font-size:12pt}</style><script>var a="宋体"</script></head><body><!-- 注释 --><h1>格式要求</h1><p>正文用小四号宋体&nbsp;，行距&#32;1.5&#x500D;。</p><table><tr><td>部位</td><td>字号</td></tr><tr><td>章标题</td><td>三号黑体</td></tr></table></body></html>'
    const t = htmlText(html)
    expect(t).not.toMatch(/font-size|var a|注释|<|>/)
    expect(t).toContain('正文用小四号宋体 ，行距 1.5倍。')
    expect(t.split('\n')).toEqual(expect.arrayContaining(['格式要求', '部位 | 字号', '章标题 | 三号黑体']))
    const f = write('spec.html', html)
    expect(await readSpec(e, f)).toBe(t)
  })

  it('规范不能是论文本身；规范和范文是同一个文件不行，调用方明说同时交的除外；扩展名不对的报错', async () => {
    const paper = write('paper.docx', 'PAPER')
    const same = write('same-as-paper.docx', 'PAPER')
    const spec = write('spec.pdf', 'SPEC')
    const sample = write('sample.pdf', 'SPEC')
    expect(await formatFilesProblem(paper, { spec: same.replace(/\.docx$/, '.docx') })).toMatch(/论文本身/)
    expect(await formatFilesProblem(paper, { spec, sample })).toMatch(/同一个文件/)
    expect(await formatFilesProblem(paper, { spec, sample }, { sameAllowed: true })).toBe('')
    expect(await formatFilesProblem(paper, { spec: write('spec.png', 'x') })).toMatch(/规范文档要是/)
    expect(await formatFilesProblem(paper, { spec })).toBe('')
  })

  it('无界面入口用 NLFM_BOUND_INPUTS 绑定论文、规范、范文（原名）；写坏了不算', () => {
    expect(boundFromEnv(JSON.stringify({ paper: { path: '/w/messy.docx', name: 'messy.docx' }, spec: { path: '/w/spec.html', name: '规范.html' }, profile: '' }))).toEqual({ paper: { path: '/w/messy.docx', name: 'messy.docx' }, spec: { path: '/w/spec.html', name: '规范.html' } })
    expect(boundFromEnv('{oops')).toBeUndefined()
    expect(boundFromEnv(undefined)).toBeUndefined()
  })

  it('拆格式记下规范的原名和内容哈希；复用缓存时记的是这一次交的', async () => {
    const f = scripted({})
    const w = work('bind-record', 'auto', f.fanout)
    await draftFormat(w, { spec: SPEC_FILE, specName: '某校格式规范.txt' })
    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.spec).toBe('某校格式规范.txt')
    expect(rec.specSha256).toMatch(/^[0-9a-f]{64}$/)
    const again = { ...work('bind-record-2', 'auto', scripted({}).fanout), cacheDir: w.cacheDir! }
    await draftFormat(again, { spec: SPEC_FILE, specName: '另一个名字.txt' })
    const rec2 = (await load<FormatRecord>(again, FILES.format))!
    expect(rec2.reused).toBe(true)
    expect(rec2.spec).toBe('另一个名字.txt')
    expect(rec2.specSha256).toBe(rec.specSha256)
  })
})

describe('2：“规范没写”要过证据检查', () => {
  it('部位名和格式用语在同一句或相邻句：中英文都认；只列了部位名、没有格式用语的不算；“其他”不设关键词', () => {
    const zh = '论文由封面、摘要、目录、正文、致谢组成。\n致谢标题用三号黑体居中。'
    // 相邻句：列部位的那一句挨着写格式的那一句，两句一起退回
    expect(partEvidence(zh, ['致谢']).map((x) => x.sentence)).toEqual(['论文由封面、摘要、目录、正文、致谢组成。 致谢标题用三号黑体居中。', '致谢标题用三号黑体居中。'])
    expect(partEvidence('论文由封面、摘要、目录、正文、致谢组成。', ['致谢'])).toEqual([])
    const en = 'Footnotes may be placed at the bottom of the page. They must use a font size of 10-point or larger.'
    expect(partEvidence(en, ['脚注'])).toHaveLength(1)
    expect(partEvidence('The standard for a document’s page size is 8.5 x 11 inches.', ['纸张'])).toHaveLength(1)
    expect(partEvidence('任何内容', ['其他'])).toEqual([])
    // 目录：“图表目录”“参考文献目录”不算目录
    expect(partEvidence('图表目录用小四号宋体。', ['目录'])).toEqual([])
    // PDF 里几行并成的长“句”：只认部位名前后几十个字里的格式用语
    const long = `致谢${'论文的完成首先要归功于老师和同学'.repeat(12)}参考文献著录示例 2mm`
    expect(sentences(long)).toHaveLength(1)
    expect(partEvidence(long, ['致谢'])).toEqual([])
    expect(evidenceProblem(partEvidence(zh, ['致谢']))).toMatch(/不能报“规范没写”[\s\S]*致谢标题用三号黑体居中/)
  })

  it('拆格式：说“规范没写”、规范里却有这个部位的格式用语，不接受，把那几句退给它重拆；重交了格式项才算交了。找不到证据的“规范没写”记 evidenceChecked', async () => {
    const spec = write('spec-ack.txt', `${SPEC}致谢标题用三号黑体居中。\n`)
    const ack = flat({ id: 'page.ack-size', part: '致谢', prop: '字号', say: '三号', value: '三号', unit: '字号名', quote: '致谢标题用三号黑体居中。' })
    const f = scripted({ 'page-3': [
      () => ({ items: [], notSpecified: { reason: '规范没写致谢', quote: QUOTE } }),
      () => ({ items: [ack] }),
    ] })
    const w = work('evidence', 'auto', f.fanout)
    const r = await draftFormat(w, { spec })
    expect(f.tries.get('page-3')).toBe(2)
    expect(f.prompts.get('page-3')![1]).toContain('致谢标题用三号黑体居中。')
    expect(r.ok).toBe(true)
    const rec = (await load<FormatRecord>(w, FILES.format))!
    const chunk = rec.areas.find((a) => a.id === 'page')!.chunks!.find((c) => c.key === 'page-3')!
    expect(chunk.notSpecified).toBeUndefined()
    expect(chunk.evidence).toEqual(['致谢标题用三号黑体居中。'])
    // 别的部位（规范里确实没有它们的格式用语）：接受，记 evidenceChecked
    const refs = rec.areas.find((a) => a.id === 'abstract')!
    expect(refs.notSpecified).toMatchObject({ quote: QUOTE, evidenceChecked: true })
    // 交付说明写明规范没写、按通行做法排的部位
    const notes = (await deliverNotes(w))
    expect(notes.join('\n')).toMatch(/规范没写「摘要和关键词」的格式/)
  })

  it('规范是排好的模板示例：子 agent 量规范文件本身交的项记 sample、ref 写规范文件和页码，算这个部位交了；页码不对的拿掉、记“没拆出来”（P14 第 2 项不再退回）', async () => {
    const spec = write('template-spec.docx', fs.readFileSync(DOCX))
    const measured = flat({ id: 'heading.h1-size', part: '一级标题', prop: '字号', say: '三号', value: '三号', unit: '字号名', source: 'sample', measured: '规范第 3 页“第一章”一行量到 16 磅', refPage: 3 })
    const noPage = { ...measured, id: 'heading.h2-size', part: '二级标题', refPage: 0 }
    const f = scripted({ heading: [() => ({ items: [measured, noPage] }), () => ({ items: [measured] })] })
    const w = work('template', 'auto', f.fanout)
    await draftFormat(w, { spec, specName: '模板示例.docx' })
    expect(f.tries.get('heading')).toBe(1)
    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.droppedItems!.find((d) => d.id === 'heading.h2-size')!.why).toMatch(/refPage/)
    // 子 agent 量的 1 项，加上代码从 Word 模板读的各级标题格式（template.ts）
    expect(rec.templateByArea?.heading).toBeGreaterThanOrEqual(1)
    expect(rec.areas.find((a) => a.id === 'heading')!.delivered).toBe(true)
    const profile = (await load<Profile>(w, FILES.profile))!
    expect(profile.items.find((x) => x.id === 'heading.h1-size')!.source).toMatchObject({ kind: 'sample', ref: { file: '模板示例.docx', page: 3 } })
    expect(f.prompts.get('heading')![0]).toMatch(/模板示例[\s\S]*refPage/)
  })
})

/** 交付说明（只看 formatNotes，用一份假的检查结果、自测、PDF）。 */
async function deliverNotes(w: Work): Promise<string[]> {
  fs.writeFileSync(path.join(w.dir, FILES.paper), JSON.stringify({ name: 'x.docx', parts: [] }))
  fs.writeFileSync(path.join(w.dir, FILES.check), JSON.stringify({ items: [], summary: { pass: 0, fail: 0, unmeasured: 0 } }))
  fs.writeFileSync(path.join(w.dir, FILES.pdf), '%PDF')
  fs.writeFileSync(path.join(w.dir, FILES.selftest), '[]')
  const d = await deliver(w) as { formatNotes?: string[] }
  return d.formatNotes ?? []
}

describe('3：正文对不上', () => {
  it('分隔符写成距离时单位要是字符、字或长度；“个”认不出来（排版时按 0 排），退回', () => {
    const it = (unit: string, value: unknown = 1) => ({ id: 'fn.sep', part: '脚注', prop: '分隔符', say: '序号与内容之间空1个半角字符', value, unit, source: { kind: 'spec' } }) as unknown as FormatItem
    expect(wordingProblem(it('个'))).toMatch(/半角字符写 0\.5/)
    expect(wordingProblem(it('字符', 0.5))).toBeUndefined()
    expect(wordingProblem(it('磅', 3))).toBeUndefined()
    // 文字写法的分隔符（关键词之间用分号）不管
    expect(wordingProblem(it('无', '；'))).toBeUndefined()
  })

  it('对不上的地方写成给人看的几处，交付说明里写明', async () => {
    const d = textDiffOf({ same: false, unmatched: [{ page: 12, baseline: 700.4, text: '1本文所称社区图书馆是指……' }], missing: ['fn2'] })!
    expect(d.where[0]).toMatch(/第 12 页.*本文所称社区图书馆/)
    expect(d.where[1]).toMatch(/fn2/)
    expect(textDiffOf({ same: true })).toBeUndefined()
    const w = work('text-note', 'auto', scripted({}).fanout)
    fs.writeFileSync(path.join(w.dir, FILES.build), JSON.stringify({ textSame: false, textDiff: d }))
    expect((await deliverNotes(w)).join('\n')).toMatch(/没有完全对上[\s\S]*第 12 页/)
  })
})

describe('4：自测是必有的产物', () => {
  it('交付时没有自测报告：报错（不悄悄跳过）；循环结束时没有的，代码按检查结果逐部位写一份 fallback', async () => {
    const w = work('selftest-missing', 'auto', scripted({}).fanout)
    fs.writeFileSync(path.join(w.dir, FILES.paper), JSON.stringify({ name: 'x.docx', parts: [] }))
    fs.writeFileSync(path.join(w.dir, FILES.check), JSON.stringify({ items: [{ id: 'a', part: '目录', prop: '字号', status: 'fail', say: '四号' }], summary: { pass: 0, fail: 1, unmeasured: 0 } }))
    fs.writeFileSync(path.join(w.dir, FILES.pdf), '%PDF')
    await expect(deliver(w)).rejects.toThrow(/缺按部位自测报告/)
    expect(await ensureSelftest(w, '时间到了')).toBe(true)
    const st = (await load<{ part: string; fallback?: boolean; found: number; report?: string }[]>(w, FILES.selftest))!
    expect(st).toHaveLength(8)
    expect(st.every((x) => x.fallback)).toBe(true)
    expect(st.find((x) => x.found === 1)!.report).toMatch(/时间到了/)
    expect(await ensureSelftest(w, '再来')).toBe(false)
    const d = await deliver(w)
    expect(d.files.some((x) => x.path.includes('自测'))).toBe(true)
  })

  it('第一遍排版的截止比循环早：留一轮查证和重排、交付的时间', () => {
    expect(SELFTEST_RESERVE_MS).toBeGreaterThanOrEqual(MIN_FIX_MS + 60_000)
    expect(STEP_BUDGET_MS.format + MIN_LOOP_MS + MODEL_RESERVE_MS).toBeLessThanOrEqual(TOTAL_BUDGET_MS)
  })
})

describe('5：排版前核对几何数值', () => {
  const pos = (id: string, part: string, value: number, kind: 'spec' | 'default' = 'default') =>
    ({ id, part, prop: '位置', say: '', value, unit: '磅', source: kind === 'spec' ? { kind: 'spec', ref: { clause: '', quote: 'q' } } : { kind: 'default', why: '通行' } }) as FormatItem
  const generic = () => e.BUILTIN_PROFILES['generic-cn']!.items

  it('目录第一条在目录标题上面：不是规范定的由代码改到标题下面（按通用档案的间距）；规范定的留给子 agent，说明冲突在哪', () => {
    const p = { id: 'p', name: 'p', items: [pos('h1.pos', '一级标题', 126.05, 'spec'), pos('toc.pos', '目录', 115.11)] } as Profile
    const c = geometryProblems(e, p, generic())
    expect(c).toHaveLength(1)
    expect(c[0]!.message).toMatch(/toc\.pos：目录第一条的位置 115\.11 磅在目录标题.*上面/)
    const r = repairGeometry(e, p, generic())
    expect(r.left).toEqual([])
    const toc = r.profile.items.find((x) => x.id === 'toc.pos')!
    expect(toc.value as number).toBeGreaterThan(126.05 + 10)
    const spec = { ...p, items: [pos('h1.pos', '一级标题', 126.05, 'spec'), pos('toc.pos', '目录', 115.11, 'spec')] }
    const r2 = repairGeometry(e, spec, generic())
    expect(r2.left).toHaveLength(1)
    expect(r2.left[0]!.spec).toBe(true)
  })

  it('换算时通用档案补的目录位置跟着规范定的一级标题位置走，不再跑到标题上面', () => {
    const h1 = flat({ id: 'heading.h1-pos', part: '一级标题', prop: '位置', say: '距页面上边 4.45 厘米', value: '126.05', valueType: 'number', unit: '磅', quote: QUOTE })
    const m = mergeAndCheckWithDefaults(e, new Map([['heading', [h1]]]), SPEC, { defaults: generic() })
    expect(m.bad.has('heading.h1-pos')).toBe(false)
    const items = m.profile.items
    const toc = items.find((x) => x.part === '目录' && x.prop === '位置' && !x.slot && !x.pair)!
    const h = items.find((x) => x.part === '一级标题' && x.prop === '位置' && !x.slot && !x.pair)!
    expect(toc.source.kind).toBe('default')
    expect((toc.value as number) - (h.value as number)).toBeGreaterThan(10)
    expect(geometryProblems(e, m.profile, generic())).toEqual([])
  })

  it('排版前就发现规范定的冲突：先交子 agent 改（告诉它是哪两项、差多少），不先排一遍等引擎报错', async () => {
    const prompts: string[] = []
    let w: Work
    let typesetCalls = 0
    const fanout: Fanout = {
      async run(_round, tasks) {
        prompts.push(tasks[0]!.prompt)
        const p = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.profile), 'utf8')) as Profile
        p.items.find((x) => x.id === 'toc.pos')!.value = 160
        fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(p))
        return { results: [{ fixed: true, summary: '目录第一条挪到标题下面' }], stopReason: 'completed', runs: [], ms: 1 }
      },
    }
    w = work('geo-agent', 'auto', fanout)
    const profile = { id: 'from-spec', name: 'x', items: [pos('h1.pos', '一级标题', 126.05, 'spec'), pos('toc.pos', '目录', 115.11, 'spec')] } as Profile
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(profile))
    const OK = { result: { text: { same: true, unmatched: [], missing: [] } } }
    const typeset = (async (_e: Engine, _d: unknown, p: Profile) => {
      typesetCalls += 1
      if (p.items.find((x) => x.id === 'toc.pos')!.value !== 160) throw new Error('不该在冲突没改时排')
      return OK
    }) as never
    const r = await typesetOrRework(w, e, { version: 1, meta: {}, parts: [] } as never, profile, { fonts: {} as never, until: Date.now() + 600_000, typeset })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toMatch(/排版前核对[\s\S]*toc\.pos：目录第一条的位置 115\.11 磅/)
    expect(typesetCalls).toBe(1)
    expect(r.profile.items.find((x) => x.id === 'toc.pos')!.value).toBe(160)
  })

  it('循环里子 agent 的改动造成几何冲突的不收', async () => {
    const w = work('geo-edit', 'auto', scripted({}).fanout, false)
    await prepare(w, { path: DOCX, name: 'sample.docx' }, { spec: SPEC_FILE })
    const profile = (await load<Profile>(w, FILES.profile))!
    const toc = profile.items.find((x) => x.part === '目录' && x.prop === '位置' && !x.slot && !x.pair)!
    const h1 = profile.items.find((x) => x.part === '一级标题' && x.prop === '位置' && !x.slot && !x.pair)!
    const r = await applyRoundEdits(w, e, [{ area: 'toc', profile: [{ id: toc.id, value: String((h1.value as number) - 5), unit: '磅', why: '想往上挪', quote: '' }], labels: [] }], 1)
    expect(r.applied).toEqual([])
    expect(r.rejected.join('\n')).toMatch(/目录第一条/)
  }, 60_000)
})

describe('6：拆格式不加派；没交的按这一份花了多少、离整篇截止还剩多少决定再不再派（P14 第 1 项改）', () => {
  const stuck = (_t: FanoutTask, o: Until) => new Promise<'timeout'>((r) => {
    const until = (typeof o.until === 'function' ? o.until() : o.until) ?? Date.now()
    setTimeout(() => r('timeout'), Math.max(0, until - Date.now()) + 5)
  })
  const gone = () => 'timeout' as const

  it('一份这一次在自己的预算里没交、离整篇截止还够：再派，截止还是整篇那一条（不再固定给 6 分钟），交了就算拆完；记账记“再派”', async () => {
    let second: number | undefined
    const f = scripted({ 'page-3': [gone, (_t: FanoutTask, o: { until?: number | (() => number | undefined) }) => { second = typeof o.until === 'number' ? o.until : undefined; return { items: [], notSpecified: { reason: '规范没写', quote: QUOTE } } }] })
    const w = work('redispatch', 'auto', f.fanout)
    const t0 = Date.now()
    const deadline = t0 + 20 * 60_000
    const r = await draftFormat(w, { spec: SPEC_FILE, startedAt: t0, deadline })
    expect(r.ok).toBe(true)
    expect(f.tries.get('page-3')).toBe(2)
    expect(second).toBe(deadline)
    const rec = (await load<FormatRecord>(w, FILES.format))!
    const chunk = rec.areas.find((a) => a.id === 'page')!.chunks!.find((c) => c.key === 'page-3')!
    expect(chunk.attempts.map((a) => !!a.redispatch)).toEqual([false, true])
    expect(rec.deadline).toBe(deadline)
    const agents = (await load<AgentsFile>(w, FILES.agents))!
    expect(agents.format!.redispatched).toBe(1)
    // 别的份交了不再派
    expect(f.tries.get('toc')).toBe(1)
  })

  it('离整篇截止不够再派一次：不派，ok=false，交付说明写明哪几个部位按通行做法排', async () => {
    const f = scripted({ 'page-3': [gone] })
    const w = work('redispatch-late', 'auto', f.fanout)
    // 够起第一次（30 秒），不够再派（90 秒）
    const r = await draftFormat(w, { spec: SPEC_FILE, startedAt: Date.now(), deadline: Date.now() + 60_000 })
    expect(r.ok).toBe(false)
    expect(f.tries.get('page-3')).toBe(1)
    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.areas.find((a) => a.id === 'page')!.chunks!.find((c) => c.key === 'page-3')!.why).toMatch(/不够再派一次/)
    expect((await deliverNotes(w)).join('\n')).toMatch(/「页面和正文」里的致谢、成果清单、符号说明、其他规范没拆完[\s\S]*通行做法/)
  })

  it('一份卡到整篇截止：到点撤下，不再派', async () => {
    const f = scripted({ 'page-3': [stuck] })
    const w = work('redispatch-stuck', 'auto', f.fanout)
    const r = await draftFormat(w, { spec: SPEC_FILE, startedAt: Date.now(), deadline: Date.now() + 40_000 })
    expect(r.ok).toBe(false)
    expect(f.tries.get('page-3')).toBe(1)
  }, 60_000)

  it('别的份交的项合并后落在这一份的部位上（页边距里写的页眉距成了页眉的位置）：不算这一份交了，照样再派；派满还没交的记没拆完', async () => {
    const margin = '页边距：上 3.5cm，下 2.5cm，左 2.7cm，右 2.7cm，页眉 2.5cm，页脚 2.0cm。'
    const spec = write('margin-spec.txt', `${SPEC}${margin}\n`)
    const m = (id: string, prop: string, value: string) => flat({ id, part: '页边距', prop, say: `${prop} ${value}cm`, value, valueType: 'number', unit: '厘米', quote: margin })
    const page1 = { items: [m('margin.top', '上边距', '3.5'), m('margin.bottom', '下边距', '2.5'), m('margin.left', '左边距', '2.7'), m('margin.right', '右边距', '2.7'), m('margin.header-distance', '页眉距', '2.5'), m('margin.footer-distance', '页脚距', '2.0')] }
    const f = scripted({ 'page-1': [() => page1], header: [gone, gone, gone] })
    const w = work('own-items', 'auto', f.fanout)
    const r = await draftFormat(w, { spec, startedAt: Date.now(), deadline: Date.now() + 20 * 60_000 })
    const profile = (await load<Profile>(w, FILES.profile))!
    // 合并后页眉、页码上确有规范来的项（page-1 交的），但页眉和页码那一份自己一项没交
    expect(profile.items.filter((it) => (it.part === '页眉' || it.part === '页码') && it.source.kind === 'spec').map((it) => it.id).sort()).toEqual(['margin.footer-distance', 'margin.header-distance'])
    expect(f.tries.get('header')).toBe(3)
    const rec = (await load<FormatRecord>(w, FILES.format))!
    const header = rec.areas.find((a) => a.id === 'header')!
    expect(header.delivered).toBe(false)
    expect(header.attempts.map((a) => !!a.redispatch)).toEqual([false, true, true])
    expect(r.ok).toBe(false)
    expect(r.unprovidedAreas).toContain('header')
    expect(rec.areas.find((a) => a.id === 'page')!.chunks!.find((c) => c.key === 'page-1')!.delivered).toBe(true)
  })

  it('拆格式的份数没变（加派删了，不多占名额）；顺序按第三次全跑各份的用时从长到短（P14 第 1 项）', () => {
    expect(formatUnits().map((u) => u.key)).toEqual(['cover', 'toc', 'figure', 'abstract', 'page-1', 'page-2', 'page-3', 'refs', 'header', 'heading'])
  })
})
