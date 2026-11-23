// 各阶段函数：读入、定格式、认结构（返工和分歧）、装配排版检查、交付、只帮我查。
// 读入、装配、排版、检查都是真引擎；子 agent 换成按标准答案交标签的假帮手（不调模型）。排版那几条要 NLFM_FONTS。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type Profile } from '../src/engine.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState, StatePatch } from '../src/shared.ts'
import {
  applyChoices, buildPaper, builtinProfiles, checkOnly, chooseFormat, decide, deliver, discountDrafted, type Fanout, FILES, labelParts, type LabelsRecord, load, mapFromLabeled, pdfParagraphs, readPaper, readSpec, runAuto, schoolProfileIn, setCover, typesetWhatWeCan, type Work,
} from '../src/stages.ts'
import { schoolProfiles } from '../src/engine.ts'
import { applyPatch } from '../src/state.ts'
import { answerFanout } from './fake-fanout.ts'
import { HAS_REF, REF_SPEC, refTitle } from './ref.ts'
import { BASE_ID } from './base.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
const DOCX = path.join(SAMPLE, 'sample.docx')
const FONTS = process.env.NLFM_FONTS
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-stages-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

let e: Engine
let answer: Map<string, string>
beforeAll(async () => {
  e = await engine()
  const raw = e.ingestFile(DOCX, {}).blocks
  const a: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
  answer = new Map(raw.map((b, i) => [b.id, a[i]!.role]))
})

function work(name: string, mode: SessionState['mode'], fanout: Fanout): Work & { patches: StatePatch[] } {
  let state = initialState(name, mode)
  const patches: StatePatch[] = []
  return {
    session: name, mode, dir: path.join(tmp, name), fanout, patches,
    state: { get: () => state, apply: (p) => (patches.push(p), (state = applyPatch(state, p, state.rev + 1))) },
    url: (f) => `api/nlfm/file?session=${name}&name=${f}`,
  }
}

describe('封面栏目', () => {
  it('封面栏目不再从提醒文字里用正则抠：要你定的事里没有封面那一件，封面状态读结构化的数据（排过版才有）', () => {
    const w = work('cover-none', 'auto', answerFanout(answer))
    expect(w.state.get().cover).toBeUndefined()
    expect(w.state.get().asks.some((a) => a.id.startsWith('cover-'))).toBe(false)
  })
  it('用户在对话里给的封面值：只收引擎认的键，存进会话目录，装配时进 Doc.meta', async () => {
    const w = work('cover', 'auto', answerFanout(answer))
    const r = await setCover(w, e, [{ key: 'author', value: '某某' }, { key: 'studentId', value: '123' }, { key: '学号', value: 'x' }])
    expect(r.set).toEqual(['author', 'studentId'])
    expect(r.unknown).toEqual(['学号'])
    expect(await load(w, FILES.cover)).toEqual({ author: '某某', studentId: '123' })
    await setCover(w, e, [{ key: 'author', value: '另一位' }])
    expect(await load(w, FILES.cover)).toEqual({ author: '另一位', studentId: '123' })
  })
})

describe('读入、定格式', () => {
  it('读入：原始块、规则标签、分段都写进会话目录；状态里列出论文的各部分，进到定格式', async () => {
    const w = work('read', 'step', answerFanout(answer))
    const r = await readPaper(w, { path: DOCX, name: '合成样例论文.docx' })
    expect(r.blocks).toBe(answer.size)
    expect(r.sections.map((s) => s.title)).toContain('第二章 文献综述与理论基础')
    for (const f of [FILES.raw, FILES.rules, FILES.sections, FILES.paper]) expect(fs.existsSync(path.join(w.dir, f))).toBe(true)
    const s = w.state.get()
    expect(s.step).toBe('format')
    expect(s.paper.name).toBe('合成样例论文.docx')
    expect(s.rounds.find((x) => x.id === 'content')!.slips).toHaveLength(8)
    // 摘要里没有论文的文字
    expect(JSON.stringify(r)).not.toContain('社区图书馆是城市公共文化服务体系')
    // 样例论文的封面写的是“示例大学”：用户没说学校、论文上也认不出来，报错并列出内置格式，不默认任何学校
    await expect(chooseFormat(w)).rejects.toThrow(/还没定用哪所学校的格式.*浙江大学研究生学位论文（zju-graduate）/)
    expect(fs.existsSync(path.join(w.dir, FILES.profile))).toBe(false)
    const f = await chooseFormat(w, { profile: 'zju-graduate' })
    expect(f).toMatchObject({ profile: 'zju-graduate', from: 'user', round1: 'skipped' })
    expect(w.state.get().rounds[0]!.status).toBe('skipped')
    expect(w.state.get().profile.items.length).toBe(f.items)
  })
})

describe('用哪所学校的格式', () => {
  it('内置格式的清单直接读引擎的 BUILTIN_PROFILES', () => {
    expect(builtinProfiles(e)).toEqual(Object.values(e.BUILTIN_PROFILES).map((p) => ({ id: p.id, name: p.name })))
    expect(builtinProfiles(e).map((p) => p.id)).toContain('zju-graduate')
  })
  it('给用户选的学校：引擎清单里名字以“××大学”开头的，通用默认档案不在里面', () => {
    const ids = schoolProfiles(e).map((p) => p.id)
    expect(ids).toEqual(expect.arrayContaining(['zju-graduate', 'zju-undergraduate']))
    expect(ids).not.toContain('generic-cn')
    expect(ids).toEqual(Object.values(e.BUILTIN_PROFILES).filter((p) => /^\S+?大学/.test(p.name)).map((p) => p.id))
  })
  it('按档案名字里的校名和层次认：同校多份时按本科或研究生区分', () => {
    expect(schoolProfileIn(e, '浙江大学研究生学位论文独创性声明')).toBe('zju-graduate')
    expect(schoolProfileIn(e, '浙江大学本科生毕业论文（设计）')).toBe('zju-undergraduate')
    expect(schoolProfileIn(e, '浙江大学')).toBeUndefined()
    expect(schoolProfileIn(e, '浙 江 大 学\n研究生学位论文')).toBe('zju-graduate')
    expect(schoolProfileIn(e, '示例大学 硕士学位论文')).toBeUndefined()
    // 两所学校都有档案时不猜：另加一份合成的“示例大学”档案
    const demo: Profile = { ...e.BUILTIN_PROFILES['generic-cn']!, id: 'demo-master', name: '示例大学硕士学位论文' }
    const two = { ...e, BUILTIN_PROFILES: { ...e.BUILTIN_PROFILES, [demo.id]: demo } } as Engine
    expect(schoolProfileIn(two, '示 例 大 学\n硕士学位论文')).toBe('demo-master')
    expect(schoolProfileIn(two, '浙江大学 与 示例大学 联合培养')).toBeUndefined()
    expect(schoolProfileIn(two, '浙江大学本科生毕业论文（设计）与示例大学联合培养')).toBeUndefined()
  })
  it('同一学校有两份档案且没写层次：不猜，错误只列同校候选', async () => {
    const block = (id: string, text: string) => ({ id, content: [{ t: 'text', text }], clues: {} })
    const w = work('pick-zju-ambiguous', 'step', answerFanout(new Map()))
    fs.mkdirSync(w.dir, { recursive: true })
    fs.writeFileSync(path.join(w.dir, FILES.raw), JSON.stringify([block('b1', '浙江大学毕业论文')]))
    await expect(chooseFormat(w)).rejects.toThrow(/浙江大学研究生学位论文（zju-graduate）.*浙江大学本科生毕业论文（设计）（zju-undergraduate）/)
    // 别的学校的档案（随包的没有；开发机另登记的有）不列
    for (const p of schoolProfiles(e).filter((x) => !x.name.startsWith('浙江大学'))) await expect(chooseFormat(w)).rejects.not.toThrow(p.name)
  })
  it('用户没说学校时，按论文封面和声明上的校名选；摘要以后的文字不算', async () => {
    const block = (id: string, text: string) => ({ id, content: [{ t: 'text', text }], clues: {} })
    const w = work('pick-zju', 'step', answerFanout(new Map()))
    fs.mkdirSync(w.dir, { recursive: true })
    // 摘要以后写着另一所学校（有档案的另一所；随包的只有浙大，就写一所没有档案的）
    const other = schoolProfiles(e).map((p) => /^(\S+?大学)/.exec(p.name)?.[1]).find((s) => s && s !== '浙江大学') ?? '示例大学'
    fs.writeFileSync(path.join(w.dir, FILES.raw), JSON.stringify([block('b1', '浙江大学研究生学位论文独创性声明'), block('b2', '摘要'), block('b3', other)]))
    expect(await chooseFormat(w)).toMatchObject({ profile: 'zju-graduate', from: 'paper' })
    const x = work('pick-none', 'step', answerFanout(new Map()))
    fs.mkdirSync(x.dir, { recursive: true })
    fs.writeFileSync(path.join(x.dir, FILES.raw), JSON.stringify([block('b1', '示例大学'), block('b2', '中文摘要'), block('b3', '浙江大学研究生学位论文')]))
    await expect(chooseFormat(x)).rejects.toThrow(/问用户一次/)
  })
})

describe('认结构（第二轮）', () => {
  it('合格的一次过；缺块的返工一次；和规则唱反调的再看一次，改回来的按改的，坚持的按规则并记成要你定的事', async () => {
    // b114/b116 是规则拿不准的，不算分歧；挑两个规则有把握的二级标题唱反调
    const fanout = answerFanout(answer, { dropOnce: ['s4'], argue: { b46: 'body', b75: 'heading3' }, keep: ['b75'], title: 'b4' })
    const w = work('label', 'auto', fanout)
    await readPaper(w, { path: DOCX, name: '合成样例论文.docx' })
    const rules = (await load<{ sure: Record<string, string> }>(w, FILES.rules))!
    expect(rules.sure.b46).toBe('heading2')
    expect(rules.sure.b75).toBe('heading2')
    const r = await labelParts(w)
    expect(r.sections).toBe(8)
    expect(r.reworked.map((x) => x.section)).toEqual(['第一章 绪论', '第二章 文献综述与理论基础'])
    expect(r.disputes).toBe(1)
    expect(r.title).toBe('从封面认出了论文题目')
    // 第一轮全部 8 段一起派，第二轮只派两段（一段补块、一段再看）
    expect(fanout.calls.map((c) => c.tasks.length)).toEqual([8, 2])
    expect(fanout.calls[1]!.tasks.map((t) => t.label)).toEqual(['第一章 绪论·第 2 次', '第二章 文献综述与理论基础·第 2 次'])
    expect(fanout.calls[1]!.tasks[0]!.prompt).toMatch(/这些块没有角色/)
    expect(fanout.calls[1]!.tasks[0]!.prompt).toMatch(/b46：规则 heading2/)
    expect(fanout.calls[1]!.tasks[1]!.prompt).toMatch(/b75：规则 heading2/)
    const rec = (await load<LabelsRecord>(w, FILES.labels))!
    expect(rec.title).toBe('城市社区图书馆借阅服务效率研究')
    expect(rec.final.b46).toBe('heading2') // 再看一次改回来了
    expect(rec.final.b75).toBe('heading2') // 坚持了，按规则
    expect(rec.agent.b75).toBe('heading3')
    // 其余每块都和标准答案一致
    const wrong = [...answer].filter(([id, role]) => rec.final[id] !== role).map(([id]) => id)
    expect(wrong).toEqual([])
    const s = w.state.get()
    expect(s.step).toBe('content')
    const slips = s.rounds.find((x) => x.id === 'content')!.slips
    expect(slips.every((x) => x.status === 'done')).toBe(true)
    expect(slips.find((x) => x.id === 's4')!.tries).toBe(2)
    expect(s.asks.map((a) => a.id)).toEqual([`label-${slips.find((x) => x.label.startsWith('第二章'))!.id}`])
    // 进度：条子先在做、交了、返工、再做、做完
    const s4 = w.patches.flatMap((p) => (p.op === 'slip' && p.slip.id === 's4' ? [p.slip.status] : []))
    expect(s4).toEqual(['running', 'done', 'rework', 'running', 'done', 'done'])
    // 用户选“按帮手”以后，装配用帮手的标签
    decide(w, [{ ask: s.asks[0]!.id, option: 'agent' }])
    expect(applyChoices(rec, w.state.get().asks).b75).toBe('heading3')
  })

  it('一直交不齐：交满三次，缺的块按规则，条子标没做成', async () => {
    const stubborn: Fanout = {
      async run(_round, tasks) {
        return { results: tasks.map(() => ({ labels: [] })), stopReason: 'completed', runs: [], ms: 0 }
      },
    }
    const w = work('stubborn', 'auto', stubborn)
    await readPaper(w, { path: DOCX, name: 'x.docx' })
    const r = await labelParts(w)
    expect(r.tries).toBe(8 * 3)
    expect(r.fallback).toHaveLength(8)
    const rec = (await load<LabelsRecord>(w, FILES.labels))!
    expect(Object.keys(rec.final)).toHaveLength(answer.size)
    expect(w.state.get().rounds.find((x) => x.id === 'content')!.slips.every((x) => x.status === 'failed')).toBe(true)
  })

  it('整轮没派出去（引擎报错）：抛错，条子标没做成，这一轮失败', async () => {
    const broken: Fanout = { async run() { return { results: [], stopReason: 'error', error: 'subagent limit reached', runs: [], ms: 0 } } }
    const w = work('broken', 'auto', broken)
    await readPaper(w, { path: DOCX, name: 'x.docx' })
    await expect(labelParts(w)).rejects.toThrow(/subagent limit reached/)
    expect(w.state.get().rounds.find((x) => x.id === 'content')!.status).toBe('failed')
  })
})

describe.skipIf(!FONTS)('装配、排版、检查、交付（要 NLFM_FONTS）', () => {
  let w: ReturnType<typeof work>
  let offPdf: string
  it('一键排完：装配、排整本、逐项量；排不了的列出来；PDF 交付', async () => {
    w = work('auto', 'auto', answerFanout(answer, { title: 'b4' }))
    const r = await runAuto(w, { path: DOCX, name: '合成样例论文.docx' }, { profile: BASE_ID })
    expect(r.build.pages).toBeGreaterThan(15)
    expect(r.build.text.same).toBe(true)
    const report = (await load<{ items: { id: string }[]; summary: { pass: number } }>(w, FILES.check))!
    expect(report.items.map((x) => x.id)).toEqual(w.state.get().profile.items.map((x) => x.id))
    expect(r.build.check.pass).toBeGreaterThan(50)
    // 签名和日期已有正文专用样式，整本可以完整排出，不再有排不了的块；这份档案的封面照原稿排，原稿的封面块不算没照排
    expect(r.build.notTypeset).toEqual({ blocks: 0, lostFromPdf: 0, reasons: [] })
    expect(w.state.get().output?.leftOut).toBeUndefined()
    expect(w.state.get().cover).toEqual({ how: 'asIs', fields: [] })
    expect(r.build.cover).toEqual({ how: '照原稿的封面排，不按栏目生成' })
    // 提醒带到面板上，程序里的词换掉了；给模型的那份不带引号里的论文文字
    const notes = w.state.get().output?.warnings ?? []
    expect(notes.length).toBeGreaterThan(0)
    expect(notes.join('\n')).not.toMatch(/leftOut|Doc\.meta|meta\.\w|（[a-z]+\.[\w-]+）/)
    expect(r.build.warnings.join('\n')).not.toMatch(/「[^」]+」/)
    expect(w.state.get().asks.some((a) => a.id === 'left-out')).toBe(false)
    expect(r.files.map((f) => path.basename(f.path))).toContain('合成样例论文（排好的）.pdf')
    const s = w.state.get()
    expect(s.step).toBe('deliver')
    expect(s.output?.pdf).toMatch(/^api\/nlfm\/file\?session=auto&name=out\.pdf&v=\d+$/)
    expect(s.output?.map.length).toBeGreaterThan(50)
    expect(s.rounds.map((x) => x.status)).toEqual(['skipped', 'done', 'done'])
    expect(fs.readFileSync(path.join(w.dir, FILES.pdf)).subarray(0, 5).toString()).toBe('%PDF-')
  }, 180_000)

  it('只帮我查：故意改错三个值排一份，按正确的档案查，比正确的那份多出来的不通过项正好是这三项', async () => {
    const doc = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.doc), 'utf8'))
    const good = e.BUILTIN_PROFILES[BASE_ID]! as Profile
    const OFF: Record<string, number> = { 'gap.h1-h2': 42, 'gap.h2-body': 26, 'gap.body-h3': 30 }
    const off = structuredClone(good)
    for (const it of off.items) {
      const v = OFF[it.id]
      if (v === undefined) continue
      it.value = v
      if (it.check && 'target' in it.check && typeof it.check.target === 'number') it.check.target = v
    }
    const fonts = e.fontTableFromDir(FONTS!)
    offPdf = path.join(tmp, 'off.pdf')
    fs.writeFileSync(offPdf, (await typesetWhatWeCan(e, doc, off, { fonts })).result.pdf)
    const c1 = work('check-good', 'check', answerFanout(answer))
    const c2 = work('check-off', 'check', answerFanout(answer))
    const okR = await checkOnly(c1, { path: path.join(w.dir, FILES.pdf), name: 'good.pdf' }, { profile: BASE_ID })
    const offR = await checkOnly(c2, { path: offPdf, name: 'off.pdf' }, { profile: BASE_ID })
    const before = new Set(okR.fails.map((f) => f.id))
    expect(offR.fails.map((f) => f.id).filter((id) => !before.has(id)).sort()).toEqual(Object.keys(OFF).sort())
    expect(okR.labeling).toBe('features')
    const s = c2.state.get()
    expect(s.output?.pdf).toMatch(/name=input\.pdf/)
    expect(s.output?.map.length).toBeGreaterThan(50)
    expect(s.rounds).toHaveLength(1)
  }, 180_000)

  it.skipIf(!HAS_REF)(refTitle('只帮我查（交了规范和范文）：先拆格式再查；范文自己都不符的项不算，查出来的不符正好是改错的三项；重查用同一份 PDF'), async () => {
    // 帮手什么都不交（不调模型）：格式全靠范文实测和通行做法；拆格式一轮照样做完
    const lazy: Fanout = { async run(_r, tasks) { return { results: tasks.map(() => ({ items: [] })), stopReason: 'completed', runs: [], ms: 0 } } }
    const c = work('check-drafted', 'check', lazy)
    const spec = REF_SPEC
    const r = await checkOnly(c, { path: offPdf, name: 'off.pdf' }, { spec, sample: path.join(w.dir, FILES.pdf) })
    expect(r.profileName).toBe('你交的规范和范文拆出的格式')
    expect(r.format?.sources.sample).toBeGreaterThan(50)
    expect(r.fails.map((f) => f.id).sort()).toEqual(['sample.gap.body-h3', 'sample.gap.h1-h2', 'sample.gap.h2-body'])
    expect(r.notCounted?.sampleAlsoFails).toBeGreaterThan(0)
    const s = c.state.get()
    expect(s.rounds.map((x) => `${x.id}:${x.status}`)).toEqual(['format:done', 'verify:done'])
    expect(s.profile.items.every((it) => ['spec', 'sample', 'default'].includes(it.source.kind))).toBe(true)
    expect(fs.existsSync(path.join(c.dir, FILES.sample))).toBe(true)
    // 重查：不再拆格式（帮手不会再被叫），结果一样
    const calls: number[] = []
    c.fanout = { async run(_r, tasks) { calls.push(tasks.length); return { results: [], stopReason: 'completed', runs: [], ms: 0 } } }
    const again = await checkOnly(c, undefined, { recheck: true })
    expect(calls).toEqual([])
    expect(again.fails.map((f) => f.id).sort()).toEqual(r.fails.map((f) => f.id).sort())
    expect(c.state.get().rounds.map((x) => x.id)).toEqual(['format', 'verify'])
    // 只交范文
    const o = work('check-sample-only', 'check', lazy)
    const so = await checkOnly(o, { path: offPdf, name: 'off.pdf' }, { sample: path.join(w.dir, FILES.pdf) })
    expect(so.profileName).toBe('你交的范文拆出的格式')
    expect(so.fails.map((f) => f.id).sort()).toEqual(['sample.gap.body-h3', 'sample.gap.h1-h2', 'sample.gap.h2-body'])
  }, 180_000)

  it('浙大研究生（封面是填写式的）：栏目值从原稿封面认；原稿封面、声明列进没照排的；要你看的事带页码；改一栏重排后是“你填的”', async () => {
    const z = work('auto-zju', 'auto', answerFanout(answer, { title: 'b4' }))
    const r = await runAuto(z, { path: DOCX, name: '合成样例论文.docx' }, { profile: 'zju-graduate' })
    expect(r.build.text.same).toBe(true)
    const s = z.state.get()
    const cover = s.cover!
    expect(cover.how).toBe('form')
    const f = (key: string) => cover.fields.find((x) => x.key === key)!
    // 认出来的：值、来处、原稿上那一处的字
    expect(f('author')).toMatchObject({ label: '申请人姓名', value: '示例作者', from: 'paper', seen: '作者姓名：示例作者' })
    expect(f('title')).toMatchObject({ label: '中文论文题目', from: 'paper', pages: ['封面', '题名页'] })
    // 空着的：学号；有模板默认字的：单位代码
    expect(f('studentId')).toMatchObject({ value: '', from: 'empty' })
    expect(f('schoolCode')).toMatchObject({ value: '', from: 'empty', fallback: '10335' })
    expect(f('reviewers')).toMatchObject({ lines: true, pages: ['题名页', '英文题名页'] })
    // 给模型的封面摘要不带值
    expect(JSON.stringify(r.build.cover)).not.toContain('示例作者')
    // 原稿的封面 11 块、两份声明 8 块没照排，原因换成给人看的话
    const left = s.output!.leftOut!
    expect(left.filter((x) => x.section === '封面')).toHaveLength(11)
    expect(left.filter((x) => x.section === '声明')).toHaveLength(8)
    expect(left.every((x) => !x.lost && /重新生成/.test(x.why) && !/meta/i.test(x.why))).toBe(true)
    expect(r.build.notTypeset).toMatchObject({ blocks: 19, lostFromPdf: 0 })
    expect(JSON.stringify(r.build.notTypeset)).not.toContain('示例大学')
    // 要你看的事：中英文题目含副标题后在封面上均折成三行（多出一行），推开下栏后封面末行超下边距，共 3 件
    expect(s.output!.review).toEqual([
      expect.objectContaining({ page: 1, where: '封面「中文论文题目」一栏', over: expect.any(Number) }),
      expect.objectContaining({ page: 1, where: '封面「英文论文题目」一栏', over: expect.any(Number) }),
      expect.objectContaining({ page: 1, where: '封面', over: expect.any(Number) }),
    ])
    expect(r.build.review).toEqual([
      expect.objectContaining({ page: 1, where: '封面「中文论文题目」一栏' }),
      expect.objectContaining({ page: 1, where: '封面「英文论文题目」一栏' }),
      expect.objectContaining({ page: 1, where: '封面' }),
    ])
    expect(r.build.summary).toContain('要你看的事 3 件')
    expect(s.asks.some((a) => a.id.startsWith('cover-') || a.id === 'left-out')).toBe(false)
    // 填学号、改作者，重排：这两栏是你填的，其余认出来的不变
    const set = await setCover(z, e, [{ key: 'studentId', value: '22000000' }, { key: 'author', value: '改过的作者' }])
    expect(set.set).toEqual(['studentId', 'author'])
    expect(z.state.get().cover!.fields.find((x) => x.key === 'studentId')).toMatchObject({ value: '22000000', from: 'user' })
    const again = await runAuto(z, undefined, { redo: 'build' })
    expect(again.build.text.same).toBe(true)
    const c2 = z.state.get().cover!
    expect(c2.fields.find((x) => x.key === 'studentId')).toMatchObject({ value: '22000000', from: 'user' })
    expect(c2.fields.find((x) => x.key === 'author')).toMatchObject({ value: '改过的作者', from: 'user' })
    expect(c2.fields.find((x) => x.key === 'advisor')).toMatchObject({ from: 'paper' })
    const firstPage = e.pagesText((await e.extractLines(new Uint8Array(fs.readFileSync(path.join(z.dir, FILES.pdf))))).slice(0, 1))
    expect(firstPage.replace(/\s+/g, '')).toContain('22000000')
    expect(firstPage.replace(/\s+/g, '')).toContain('改过的作者')
  }, 240_000)

  it('交付：没排版就交不了', async () => {
    const x = work('nodeliver', 'step', answerFanout(answer))
    await readPaper(x, { path: DOCX, name: 'x.docx' })
    await expect(deliver(x)).rejects.toThrow(/还没有排版/)
    await expect(buildPaper(x)).rejects.toThrow(/还没有认结构/)
  })
})

describe('规范文档的文字', () => {
  it('PDF 取出的行并成段：编号开头的另起，句末标点结尾的另起，其余接上', () => {
    expect(pdfParagraphs(['示例大学学位论文格式规范', '一、纸张', '论文一律用 A4 纸，', '上下边距 2.54 厘米。', '页码居中', '（1）正文小四号宋体', ''])).toBe(
      ['示例大学学位论文格式规范', '一、纸张论文一律用 A4 纸，上下边距 2.54 厘米。', '页码居中', '（1）正文小四号宋体'].join('\n\n'),
    )
  })
  it.skipIf(!HAS_REF)(refTitle('txt 原样读；docx、md 用引擎读入'), async () => {
    const txt = REF_SPEC
    expect(await readSpec(e, txt)).toBe(fs.readFileSync(txt, 'utf8'))
  })
})

describe('按交来的规范、范文拆出的格式查：哪些不符不算', () => {
  const profile = { id: 'from-spec', name: 'x', version: '1', basis: 'x', items: [
    { id: 'a', source: { kind: 'sample' } }, { id: 'b', source: { kind: 'sample' } }, { id: 'c', source: { kind: 'default' } }, { id: 'd', source: { kind: 'spec' } }, { id: 'e', source: { kind: 'sample' } },
  ] } as unknown as Profile
  const fail = (id: string) => ({ id, part: '正文', prop: '行距', say: id, status: 'fail' as const, where: [{ page: 3, y: 100 }], failed: 2 })
  const report = { profile: 'from-spec', pages: 3, summary: { pass: 1, fail: 4, unmeasured: 0 }, items: [fail('a'), fail('b'), fail('c'), fail('d'), { id: 'e', part: '正文', prop: '字号', say: 'e', status: 'pass' as const }] }
  it('范文自己也不符的、只是通行做法的改成没量并写明为什么；规范原句来的照旧；重新数', () => {
    const r = discountDrafted(report as never, profile, new Set(['a', 'd']))
    expect(r.report.items.map((x) => x.status)).toEqual(['unmeasured', 'fail', 'unmeasured', 'fail', 'pass'])
    expect(r.report.items[0]!.why).toMatch(/范文自己/)
    expect(r.report.items[0]!.where).toBeUndefined()
    expect(r.report.items[2]!.why).toMatch(/通行做法/)
    expect(r.report.summary).toEqual({ pass: 1, fail: 2, unmeasured: 2 })
    expect(r.discounted).toEqual({ sample: ['a'], default: ['c'] })
  })
})

describe('别人交来的 PDF 的对照表', () => {
  it('同一页上连着的同一部位并成一块，认不出的行断开', () => {
    const m = mapFromLabeled([{ page: 1, lines: [
      { baseline: 100, x0: 90, x1: 500, part: '正文' }, { baseline: 123.4, x0: 114, x1: 505, part: '正文' },
      { baseline: 150, x0: 200, x1: 400 }, { baseline: 170, x0: 90, x1: 300, part: '正文' }, { baseline: 200, x0: 90, x1: 300, part: '二级标题' },
    ] }])
    expect(m.map((x) => [x.part, x.segments[0]!.baselines])).toEqual([['正文', [100, 123.4]], ['正文', [170]], ['二级标题', [200]]])
    expect(m[0]!.segments[0]).toMatchObject({ x0: 90, x1: 505 })
  })
})
