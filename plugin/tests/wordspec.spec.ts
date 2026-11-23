// 规范的 Word 说法换成排版器的基线距离（wordspec.ts），以及合并时的几条规矩（真引擎；不调模型）。
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type FormatItem } from '../src/engine.ts'
import { type Flat, mergeAndCheckWithDefaults, unsureAsk, wordingProblem } from '../src/formatting.ts'
import { readSpec } from '../src/stages.ts'
import { parseAmount, tidySpecItem } from '../src/wordspec.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
let e: Engine
let generic: FormatItem[]
beforeAll(async () => {
  e = await engine()
  generic = e.BUILTIN_PROFILES['generic-cn']!.items as FormatItem[]
})

/** 一份合成的规范（不是哪所学校的原文）。 */
const SPEC = [
  '[1] 页面设置：A4 纸，上边距 2.5 厘米，下边距 2.5 厘米，左边距 3 厘米，右边距 2.5 厘米，页眉距边界 1.5 厘米，页脚距边界 1.75 厘米。',
  '[2] 正文用小四号宋体，1.5 倍行距，首行缩进 2 字符。',
  '[3] 一级标题用三号黑体居中，段前 0.5 行、段后 0.5 行，每章另起一页。',
  '[4] 表格内文字五号或小五号。',
  '[5] 参考文献著录用五号字，固定值 16～20 磅。',
].join('\n')

const flat = (o: Partial<Flat>): Flat => ({
  id: 'page.x', part: '正文', prop: '字号', level: 0, pairFrom: '', pairTo: '', say: '', value: '', valueType: 'string', unit: '无',
  source: 'spec', clause: '[2]', quote: '正文用小四号宋体', measured: '', why: '', sampleValue: '', ...o,
})
const spec = (o: Partial<FormatItem>): FormatItem => ({ id: 'x', part: '正文', prop: '字号', say: '', value: '', unit: '无', source: { kind: 'spec', ref: { clause: '[1]', quote: 'q' } }, ...o }) as FormatItem

const page = [
  flat({ id: 'page.top', part: '页边距', prop: '上边距', say: '上边距 2.5 厘米', value: '2.5', valueType: 'number', unit: '厘米', clause: '[1]', quote: '上边距 2.5 厘米' }),
  flat({ id: 'page.bottom', part: '页边距', prop: '下边距', say: '下边距 2.5 厘米', value: '2.5', valueType: 'number', unit: '厘米', clause: '[1]', quote: '下边距 2.5 厘米' }),
  flat({ id: 'page.left', part: '页边距', prop: '左边距', say: '左边距 3 厘米', value: '3', valueType: 'number', unit: '厘米', clause: '[1]', quote: '左边距 3 厘米' }),
  flat({ id: 'page.header', part: '页边距', prop: '页眉距', say: '页眉距边界 1.5 厘米', value: '1.5', valueType: 'number', unit: '厘米', clause: '[1]', quote: '页眉距边界 1.5 厘米' }),
  flat({ id: 'page.footer', part: '页边距', prop: '页脚距', say: '页脚距边界 1.75 厘米', value: '1.75', valueType: 'number', unit: '厘米', clause: '[1]', quote: '页脚距边界 1.75 厘米' }),
  flat({ id: 'page.size', say: '小四号', value: '小四', unit: '字号名' }),
  flat({ id: 'page.pitch', prop: '行距', say: '1.5 倍行距', value: '1.5', valueType: 'number', unit: '倍', quote: '1.5 倍行距' }),
]

describe('规范里的数', () => {
  it('阿拉伯数字（全角也认）、中文数字、单倍双倍、范围取中间', () => {
    expect(parseAmount('1.5 倍')).toEqual({ value: 1.5 })
    expect(parseAmount('２．５厘米')).toEqual({ value: 2.5 })
    expect(parseAmount('两行')).toEqual({ value: 2 })
    expect(parseAmount('一行半')).toEqual({ value: 1.5 })
    expect(parseAmount('单倍行距')).toEqual({ value: 1 })
    expect(parseAmount('16～20 磅')).toEqual({ value: 18, range: [16, 20] })
    expect(parseAmount('居中')).toBeUndefined()
  })
  it('整理写法：页眉距边界换成页眉的位置；只写了段前段后的，是这一块和上一块（下一块是正文）之间；中文的小名换成稳定的英文名', () => {
    const h = tidySpecItem(e, spec({ part: '页边距', prop: '页眉距', value: 1.5, unit: '厘米' }))
    expect(h.item).toMatchObject({ part: '页眉', prop: '位置' })
    expect(h.word).toMatchObject({ kind: 'header' })
    const b = tidySpecItem(e, spec({ part: '一级标题', prop: '段前', value: 0.5, unit: '行' }))
    expect(b.item.pair).toEqual({ from: '正文', to: '一级标题' })
    expect(b.word).toEqual({ kind: 'space', side: 'before', lines: 0.5 })
    const a = tidySpecItem(e, spec({ part: '一级标题', prop: '段后', value: 0.5, unit: '行' }))
    expect(a.item.pair).toEqual({ from: '一级标题', to: '正文' })
    const s1 = tidySpecItem(e, spec({ slot: '标题' })).item.slot
    expect(s1).toMatch(/^[a-z0-9][a-z0-9-]*$/)
    expect(tidySpecItem(e, spec({ slot: '标题' })).item.slot).toBe(s1)
    // 范围：取中间，写明
    const r = tidySpecItem(e, spec({ part: '参考文献', prop: '行距', value: '16～20', unit: '磅' })).item
    expect(r.value).toBe(18)
    expect(r.note).toMatch(/16～20/)
  })
})

describe('换成基线距离', () => {
  it('厘米的页边距、几倍的行距：满页首行基线、每页行数、末行基线由代码算，校验过得去；页眉页码的基线按页眉距、页脚距算', () => {
    const before = JSON.stringify(generic)
    const m = mergeAndCheckWithDefaults(e, new Map([['page', page]]), SPEC, { defaults: generic })
    expect(JSON.stringify(generic)).toBe(before) // 不改引擎内置档案的对象
    expect(m.missing).toEqual([])
    expect([...m.bad]).toEqual([])
    const it = (part: string, prop: string) => m.profile.items.find((x) => x.part === part && x.prop === prop && !x.pair && !x.slot && x.level === undefined && !x.id.endsWith('.front'))!
    // 小四 12 磅：单倍 15.6，1.5 倍 23.4；基线在行框正中往下 0.36 个字号
    expect(it('正文', '行距').value).toBe(23.4)
    const T = (2.5 * 72) / 2.54
    const first = Math.round((T + 23.4 / 2 + 0.36 * 12) * 100) / 100
    expect(it('页边距', '上边距').value).toBe(first)
    const n = Math.floor((841.89 - 2 * T) / 23.4 + 0.01)
    expect(it('正文', '数量').value).toBe(n)
    expect(it('页边距', '下边距').value).toBeCloseTo(first + (n - 1) * 23.4, 1)
    expect(it('正文', '数量').source.kind).toBe('spec') // 按规范的页边距和行距算出来的
    expect(it('页眉', '位置').source.kind).toBe('spec')
    expect(it('页眉', '位置').value).toBeGreaterThan((1.5 * 72) / 2.54)
    expect(it('页码', '位置').value).toBeLessThan(841.89 - (1.75 * 72) / 2.54)
    expect(e.validateProfile(m.profile)).toEqual([])
    // 量法跟着值走
    expect(it('页边距', '上边距').check).toMatchObject({ metric: 'position', target: first })
  })
  it('一级标题段前 0.5 行、每章另起一页：段前换成页首到章标题基线的位置（另起一页时上面没有正文）', () => {
    const h = [
      flat({ id: 'heading.before', part: '一级标题', prop: '段前', say: '段前 0.5 行', value: '0.5', valueType: 'number', unit: '行', clause: '[3]', quote: '段前 0.5 行' }),
      flat({ id: 'heading.size', part: '一级标题', prop: '字号', say: '三号', value: '三号', unit: '字号名', clause: '[3]', quote: '一级标题用三号黑体居中' }),
    ]
    const m = mergeAndCheckWithDefaults(e, new Map([['page', page], ['heading', h]]), SPEC, { defaults: generic })
    expect([...m.bad]).toEqual([])
    const gap = m.profile.items.find((x) => x.id === 'heading.before')!
    expect(gap.unit).toBe('磅')
    expect(typeof gap.value).toBe('number')
    expect(gap.prop).toBe('位置')
    expect(gap.check).toMatchObject({ metric: 'position', of: '一级标题', target: gap.value })
    // 上边距 + 段前 0.5 行（0.5 × 23.4）+ 三号字行框里基线以上的部分
    expect(gap.value as number).toBeGreaterThan((2.5 * 72) / 2.54 + 11.7)
  })
  it('通用默认项不加代码推出来的量法（排版器没照这些排的部位不冒假的不通过）', () => {
    const m = mergeAndCheckWithDefaults(e, new Map([['page', page]]), SPEC, { defaults: generic })
    for (const x of m.profile.items.filter((y) => y.source.kind === 'default')) {
      const orig = generic.find((g) => g.id === x.id)
      if (orig) expect(Boolean(x.check)).toBe(Boolean(orig.check))
    }
  })
})

describe('写法的校验和拿不准的地方', () => {
  it('起始规则、页眉内容、页码格式写得不对：说清该怎么写，交回去返工', () => {
    expect(wordingProblem(spec({ part: '一级标题', prop: '起始规则', value: '另起一页' }))).toMatch(/page/)
    expect(wordingProblem(spec({ part: '一级标题', prop: '起始规则', value: 'odd-page' }))).toBeUndefined()
    // 南科大那趟：“正文从奇数页开始”写在了正文（每一段）上，93 页
    expect(wordingProblem(spec({ part: '正文', prop: '起始规则', value: 'odd-page' }))).toMatch(/一级标题/)
    expect(wordingProblem(spec({ part: '页眉', prop: '内容', value: 'odd:part,even:text:某某大学硕士学位论文' }))).toBeUndefined()
    expect(wordingProblem(spec({ part: '页眉', prop: '内容', value: '奇数页写章名' }))).toMatch(/odd:/)
    expect(wordingProblem(spec({ part: '页码', prop: '页码格式', value: 'front:upper-roman,main:arabic' }))).toBeUndefined()
    // 脚注的编号格式是序号的样子（排版器照它替换）：“按页编号”是起始规则，不是编号格式
    expect(wordingProblem(spec({ part: '脚注', prop: '编号格式', value: '按页编号' }))).toMatch(/起始规则/)
    expect(wordingProblem(spec({ part: '脚注', prop: '编号格式', value: '①' }))).toBeUndefined()
    expect(wordingProblem(spec({ part: '脚注', prop: '编号格式', value: '[1]' }))).toBeUndefined()
    expect(wordingProblem(spec({ part: '脚注', prop: '编号格式', value: '注1' }))).toMatch(/序号的样子/)
    // P14 第 2 项：认得出的写法（“每章另起一页”）由代码归一成 page，记依据，不退回；认不出的变成“其他”（交付时列给用户复核）
    const m = mergeAndCheckWithDefaults(e, new Map([['heading', [
      flat({ id: 'heading.start', part: '一级标题', prop: '起始规则', say: '另起一页', value: '每章另起一页', clause: '[3]', quote: '每章另起一页' }),
      flat({ id: 'heading.start2', part: '二级标题', prop: '起始规则', say: '紧接上文', value: '紧接上文', clause: '[3]', quote: '每章另起一页' }),
    ]]]), SPEC, { defaults: generic })
    expect(m.bad.has('heading.start')).toBe(false)
    expect(m.problems.get('heading') ?? []).toEqual([])
    expect(m.profile.items.find((x) => x.id === 'heading.start')!.value).toBe('page')
    expect(m.normalized.some((x) => x.id === 'heading.start')).toBe(true)
    expect(m.profile.items.find((x) => x.id === 'heading.start2')?.prop ?? '其他').toBe('其他')
  })
  it('子 agent 说拿不准、给了另一种取法和原话：变成一件要用户定的事；原话在规范里找不到的不给另一种', () => {
    const t = flat({ id: 'table.size', part: '表内文字', prop: '字号', say: '五号', value: '五号', unit: '字号名', clause: '[4]', quote: '表格内文字五号或小五号', unsure: '规范给了五号、小五号两种', altSay: '小五号', altValue: '小五', altUnit: '字号名', altQuote: '表格内文字五号或小五号' })
    const m = mergeAndCheckWithDefaults(e, new Map([['figure', [t]]]), SPEC, { defaults: generic })
    expect(m.unsure).toHaveLength(1)
    expect(m.unsure[0]!.alt).toMatchObject({ say: '小五号', value: '小五' })
    const ask = unsureAsk(m.unsure[0]!)
    expect(ask.options.map((o) => o.id)).toEqual(['spec', 'alt'])
    expect(ask.detail).toContain('表格内文字五号或小五号')
    const m2 = mergeAndCheckWithDefaults(e, new Map([['figure', [{ ...t, altQuote: '规范里没有这句' }]]]), SPEC, { defaults: generic })
    expect(m2.unsure[0]!.alt).toBeUndefined()
    // 另一种取法的值和现在一样（“五号”和“五号字”都是五号）：不算另一种，只说一声
    const m3 = mergeAndCheckWithDefaults(e, new Map([['figure', [{ ...t, altSay: '五号字', altValue: '五号字' }]]]), SPEC, { defaults: generic })
    expect(m3.unsure[0]!.alt).toBeUndefined()
  })
})

describe('规范是 docx 时', () => {
  it('表格里的字也读进来：一行一段，格子之间用“ | ”隔开', async () => {
    const docx = path.join(SAMPLE, 'sample.docx')
    const raw = e.ingestFile(docx, {}).blocks
    const table = raw.find((b) => b.table)
    expect(table).toBeDefined()
    const text = await readSpec(e, docx)
    const firstRow = table!.table!.rows[0]!.map((c) => e.inlineText(c.content).trim()).filter(Boolean)
    expect(text).toContain(firstRow.join(' | '))
    expect(fs.existsSync(docx)).toBe(true)
  })
})
