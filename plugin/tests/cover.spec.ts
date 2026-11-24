// 封面栏目（src/cover.ts）：目标格式要哪些栏、每栏的值和来处；面板改的值怎么存、怎么换进状态；给模型的摘要不带值。
// 栏目表读真引擎的内置档案（浙大研究生、浙大本科、通用档案），文档是手写的小样。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { applyCoverValues, COVER_FILE, coverForModel, coverState, dropTitleLabel, isFormCover, mergeCoverFile, type RawLike, readCoverFile, seenText, titleCandidate, titleFromFirstChapterHeading } from '../src/cover.ts'
import { type Engine, engine } from '../src/engine.ts'
import { parseCoverValues } from '../src/index.ts'

let e: Engine
beforeAll(async () => {
  e = await engine()
})
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-cover-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

const para = (id: string, text: string) => ({ id, content: [{ t: 'text', text }] })
const raw = new Map<string, RawLike>([
  ['b2', para('b2', '作者姓名：  张三')],
  ['b9', { id: 'b9', content: [], table: { rows: [[{ content: [{ t: 'text', text: '指导教师' }] }, { content: [{ t: 'text', text: '李四 教授' }] }]] } }],
])
const docOf = (meta: Record<string, string>, metaFrom: Record<string, string> = {}, kinds: string[] = ['cover', 'chapter']) => ({ meta, metaFrom, parts: kinds.map((kind) => ({ kind })) })

describe('目标格式要哪些栏', () => {
  it('浙大研究生：封面、题名页、英文题名页的栏都从档案的栏目表来，名字用模板上的字，同一个键只列一次、记下在哪几页', () => {
    const p = e.BUILTIN_PROFILES['zju-graduate']!
    expect(isFormCover(p.items)).toBe(true)
    const c = coverState({ items: p.items, doc: docOf({}), keys: e.COVER_META_KEYS, user: {}, raw })!
    expect(c.how).toBe('form')
    const keys = c.fields.map((f) => f.key)
    expect(new Set(keys).size).toBe(keys.length)
    expect(keys).toEqual(expect.arrayContaining(['classNumber', 'schoolCode', 'studentId', 'title', 'titleEn', 'author', 'advisor', 'major', 'submitDate', 'reviewers', 'committeeChair', 'committee', 'defenseDate']))
    // 图（校徽、校名题字）不是栏
    expect(keys).not.toContain('coverBadge')
    expect(keys).not.toContain('coverEmblem')
    const f = (k: string) => c.fields.find((x) => x.key === k)!
    expect(f('author').label).toBe('申请人姓名')
    expect(f('studentId').label).toBe('学号')
    expect(f('secretLevel').label).toBe('密级')
    expect(f('title')).toMatchObject({ label: '中文论文题目', pages: ['封面', '题名页'] })
    expect(f('reviewers')).toMatchObject({ label: '论文评阅人', lines: true, pages: ['题名页', '英文题名页'] })
    expect(f('schoolCode').fallback).toBe('10335')
    expect(c.fields.every((x) => x.from === 'empty')).toBe(true)
  })
  it('浙大本科：“姓名与学号”一格引了两个键，分成作者姓名、学号两栏', () => {
    const p = e.BUILTIN_PROFILES['zju-undergraduate']!
    const c = coverState({ items: p.items, doc: docOf({}), keys: e.COVER_META_KEYS, user: {}, raw })!
    expect(c.fields.map((f) => f.label)).toEqual(expect.arrayContaining(['题目', '作者姓名', '学号', '指导教师', '年级与专业', '所在学院', '提交日期']))
  })
  it('通用档案（照原稿排封面）：原稿有封面就照排，没有栏要填；原稿没有封面才按栏目和模板排', () => {
    const p = e.BUILTIN_PROFILES['generic-cn']!
    expect(isFormCover(p.items)).toBe(false)
    expect(coverState({ items: p.items, doc: docOf({}), keys: e.COVER_META_KEYS, user: {}, raw })).toEqual({ how: 'asIs', fields: [] })
    const c = coverState({ items: p.items, doc: docOf({}, {}, ['chapter']), keys: e.COVER_META_KEYS, user: {}, raw })!
    expect(c.how).toBe('meta')
    expect(c.fields.map((f) => f.label)).toEqual(expect.arrayContaining(['论文题目', '作者姓名', '指导教师', '专业名称']))
  })
})

describe('每栏的值和来处', () => {
  const p = () => e.BUILTIN_PROFILES['zju-graduate']!
  it('用户给的 > 从原稿封面认的（写原稿上那一处的字，表格写左边一格）> 帮手认的题目 > 文件名 > 空着', () => {
    const doc = docOf({ author: '张三', advisor: '李四 教授', title: '某题目', major: '园林', studentId: '' }, { author: 'b2', advisor: 'b9#r0c1' })
    const c = coverState({ items: p().items, doc, keys: e.COVER_META_KEYS, user: { major: '园林', studentId: '' }, raw, title: { from: 'agent', block: 'b2' } })!
    const f = (k: string) => c.fields.find((x) => x.key === k)!
    expect(f('author')).toMatchObject({ value: '张三', from: 'paper', seen: '作者姓名： 张三' })
    expect(f('advisor')).toMatchObject({ from: 'paper', seen: '指导教师：李四 教授' })
    expect(f('title')).toMatchObject({ value: '某题目', from: 'paper' })
    expect(f('major')).toMatchObject({ value: '园林', from: 'user' })
    // 用户清空的栏：是“你填的”空值，不再用原稿上认出来的
    expect(f('studentId')).toMatchObject({ value: '', from: 'user' })
    expect(f('college')).toMatchObject({ value: '', from: 'empty' })
    const byFile = coverState({ items: p().items, doc: docOf({ title: 'sample' }), keys: e.COVER_META_KEYS, user: {}, raw, title: { from: 'file' } })!
    expect(byFile.fields.find((x) => x.key === 'title')!.from).toBe('file')
  })
  it('帮手认的题目那一块去掉栏目名；没有栏目名时原样保留，栏目名本身变为空', () => {
    expect(dropTitleLabel('论文题目：城市社区图书馆研究')).toBe('城市社区图书馆研究')
    expect(dropTitleLabel('题　目    （三号仿宋加黑）（此页单面打印）')).toBe('（三号仿宋加黑）（此页单面打印）')
    expect(dropTitleLabel('中文题目: 某研究')).toBe('某研究')
    expect(dropTitleLabel('城市社区图书馆借阅服务效率研究')).toBe('城市社区图书馆借阅服务效率研究')
    expect(dropTitleLabel('题目')).toBe('')
    expect(dropTitleLabel('题  目')).toBe('')
    expect(dropTitleLabel('题　目')).toBe('')
    expect(dropTitleLabel('论 文 题 目')).toBe('')
    expect(dropTitleLabel('题    目：')).toBe('')
    expect(dropTitleLabel('中文题目')).toBe('')
    expect(dropTitleLabel('英文题目')).toBe('')
    expect(dropTitleLabel('论文题名')).toBe('')
    expect(dropTitleLabel('Thesis Title')).toBe('')
    expect(dropTitleLabel('TITLE:')).toBe('')
    expect(dropTitleLabel('题  目：城市社区图书馆借阅服务效率研究')).toBe('城市社区图书馆借阅服务效率研究')
    expect(dropTitleLabel('题　目　城市社区图书馆借阅服务效率研究')).toBe('城市社区图书馆借阅服务效率研究')
    expect(dropTitleLabel('Title IX and Campus Policy: A Review')).toBe('Title IX and Campus Policy: A Review')
    expect(dropTitleLabel('Title: A Study on Lending')).toBe('A Study on Lending')
    expect(dropTitleLabel('Thesis Title：A Study on Lending')).toBe('A Study on Lending')
    expect(dropTitleLabel('Title of the Thesis')).toBe('Title of the Thesis')
    // 栏目名后面要有冒号或空白才算栏目名：题目本身以“题目”开头的不截
    expect(dropTitleLabel('题目驱动的教学研究')).toBe('题目驱动的教学研究')
  })
  it('把填写说明、占位符和栏目名本身挡在题目退路之外', () => {
    expect(titleCandidate('题　目    （三号仿宋加黑）（此页单面打印）')).toBe('')
    expect(titleCandidate('×××')).toBe('')
    expect(titleCandidate('□_…')).toBe('')
    expect(titleCandidate('X、X、X')).toBe('')
    expect(titleCandidate('三号仿宋加黑，居中，1.5 倍行距，单面打印')).toBe('')
    expect(titleCandidate('论文题目')).toBe('')
    expect(titleCandidate('题  目')).toBe('')
    expect(titleCandidate('题　目')).toBe('')
    expect(titleCandidate('论 文 题 目')).toBe('')
    expect(titleCandidate('题    目：')).toBe('')
    expect(titleCandidate('中文题目')).toBe('')
    expect(titleCandidate('英文题目')).toBe('')
    expect(titleCandidate('论文题名')).toBe('')
    expect(titleCandidate('Thesis Title')).toBe('')
    expect(titleCandidate('TITLE:')).toBe('')
    expect(titleCandidate('Title')).toBe('')
    expect(titleCandidate('Title IX and Campus Policy: A Review')).toBe('Title IX and Campus Policy: A Review')
    expect(titleCandidate('Title: A Study on Lending')).toBe('A Study on Lending')
    expect(titleCandidate('Thesis Title：A Study on Lending')).toBe('A Study on Lending')
    expect(titleCandidate('Title of the Thesis')).toBe('Title of the Thesis')
    expect(titleCandidate('题目反应理论在自适应测验中的应用')).toBe('题目反应理论在自适应测验中的应用')
  })
  it('真正的题目即使带括号、英文或数字也保留', () => {
    expect(titleCandidate('论文题目：城市社区研究（以某市为例）')).toBe('城市社区研究（以某市为例）')
    expect(titleCandidate('A Study of ESG and Firm Value')).toBe('A Study of ESG and Firm Value')
    expect(titleCandidate('2026 年高校财务共享研究')).toBe('2026 年高校财务共享研究')
  })
  it('封面元数据为空时，从正文首个明确一级标题补齐题目，但不把章节标题当论文题目', () => {
    const text = (content: readonly { text?: string }[]) => content.map((x) => x.text ?? '').join('')
    expect(titleFromFirstChapterHeading({ parts: [{ kind: 'chapter', blocks: [{ kind: 'heading', id: 'h1', level: 1, content: [{ t: 'text', text: '大语言模型用于经管实证研究中的文本标注：方法、案例与规范' }] }] }] }, text)).toEqual({
      title: '大语言模型用于经管实证研究中的文本标注：方法、案例与规范',
      block: 'h1',
    })
    expect(titleFromFirstChapterHeading({ parts: [{ kind: 'chapter', blocks: [{ kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] }] }] }, text)).toEqual({ title: '' })
  })
  it('原稿那一处的字：块或表格的格子，空白压成一个，太长截到 40 字', () => {
    expect(seenText(raw, 'b2')).toBe('作者姓名： 张三')
    expect(seenText(raw, 'b9#r0c1')).toBe('指导教师：李四 教授')
    expect(seenText(raw, 'b9#r0c0')).toBe('指导教师')
    expect(seenText(raw, 'nope')).toBeUndefined()
    const long = new Map<string, RawLike>([['x', para('x', '字'.repeat(60))]])
    expect(seenText(long, 'x')).toBe(`${'字'.repeat(40)}…`)
  })
  it('面板上改的值换进状态：来处变成“你填的”，原稿上的字不再显示', () => {
    const doc = docOf({ author: '张三' }, { author: 'b2' })
    const c = coverState({ items: p().items, doc, keys: e.COVER_META_KEYS, user: {}, raw })!
    const next = applyCoverValues(c, { author: '王五', studentId: '123' })!
    expect(next.fields.find((x) => x.key === 'author')).toMatchObject({ value: '王五', from: 'user' })
    expect(next.fields.find((x) => x.key === 'author')!.seen).toBeUndefined()
    expect(next.fields.find((x) => x.key === 'studentId')).toMatchObject({ value: '123', from: 'user' })
    expect(next.fields.find((x) => x.key === 'advisor')).toEqual(c.fields.find((x) => x.key === 'advisor'))
  })
  it('给模型的摘要：栏目名和来处，不带值', () => {
    const doc = docOf({ author: '张三', advisor: '李四' }, { author: 'b2' })
    const c = coverState({ items: p().items, doc, keys: e.COVER_META_KEYS, user: { advisor: '李四' }, raw })!
    const m = coverForModel(c)!
    expect(JSON.stringify(m)).not.toMatch(/张三|李四/)
    expect(m.fromPaper).toEqual(['申请人姓名'])
    expect(m.filledByUser).toEqual(['指导教师'])
    expect(m.empty).toContain('学号')
    expect(m.empty).not.toContain('单位代码')
  })
})

describe('存栏目值', () => {
  it('并进会话目录的 cover.json；读不到时是空的', async () => {
    const dir = path.join(tmp, 's1')
    expect(await readCoverFile(dir)).toEqual({})
    await mergeCoverFile(dir, { author: '张三' })
    expect(await mergeCoverFile(dir, { studentId: '1', author: '' })).toEqual({ author: '', studentId: '1' })
    expect(JSON.parse(fs.readFileSync(path.join(dir, COVER_FILE), 'utf8'))).toEqual({ author: '', studentId: '1' })
  })
  it('面板交来的值：只收这份格式封面上有的栏，值是字符串、不太长；换行统一成 \\n', () => {
    const known = new Set(['author', 'reviewers'])
    expect(parseCoverValues({ author: '张三', reviewers: '甲\r\n乙' }, known)).toEqual({ ok: { author: '张三', reviewers: '甲\n乙' } })
    expect(parseCoverValues({ studentId: '1' }, known)).toHaveProperty('error')
    expect(parseCoverValues({ author: 3 }, known)).toHaveProperty('error')
    expect(parseCoverValues({ author: 'x'.repeat(501) }, known)).toHaveProperty('error')
    expect(parseCoverValues({}, known)).toHaveProperty('error')
    expect(parseCoverValues(['author'], known)).toHaveProperty('error')
  })
})
