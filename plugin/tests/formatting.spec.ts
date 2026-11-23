// 第一轮“拆格式”：材料怎么给、交回来怎么校验（真引擎的 validateProfile、checkQuotes；不调模型）。
import { assertObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine } from '../src/engine.ts'
import { AREAS, areaPrompt, areaSchema, conflictAsk, type Flat, mergeAndCheck, mergeAndCheckWithDefaults, numberSpec, sampleItems, specSampleDiffer, toItem, type SampleStats } from '../src/formatting.ts'
import { summaryLine, textAsks } from '../src/stages.ts'
import { autoDone } from './fixtures.ts'
import { HAS_REF, REF_SPEC, refTitle } from './ref.ts'

const SPEC = HAS_REF ? fs.readFileSync(REF_SPEC, 'utf8') : ''
let e: Engine
beforeAll(async () => {
  e = await engine()
})

const flat = (o: Partial<Flat>): Flat => ({
  id: 'heading.h1-size', part: '一级标题', prop: '字号', level: 0, pairFrom: '', pairTo: '', say: '小三号', value: '小三', valueType: 'string', unit: '字号名',
  source: 'spec', clause: '[9]', quote: '', measured: '', why: '', sampleValue: '', ...o,
})

describe('给子 agent 的材料', () => {
  it.skipIf(!HAS_REF)(refTitle('规范按段编号；八个部位各一份任务，schema 在 dsh-tools 的子集里，部位只能是这一组的'), () => {
    const n = numberSpec(SPEC)
    expect(n.startsWith(`[1] ${SPEC.split('\n').map((l) => l.trim()).find(Boolean)!.slice(0, 8)}`)).toBe(true)
    expect(AREAS.map((a) => a.label)).toEqual(['页面和正文', '各级标题', '表和图', '页眉和页码', '目录', '参考文献', '摘要和关键词', '封面和声明'])
    const vocab = { parts: e.PARTS, props: e.PROPS, units: e.UNITS }
    for (const a of AREAS) {
      const schema = areaSchema(a, vocab)
      expect(() => assertObjectJsonSchema(schema)).not.toThrow()
      const props = (schema.properties as { items: { items: { properties: { part: { enum: string[] } } } } }).items.items.properties
      expect(props.part.enum).toEqual(a.parts)
    }
    const p = areaPrompt({ area: AREAS[1]!, spec: n, stats: '一级标题：字号 15', vocab })
    expect(p).toContain('一级标题、二级标题、三级标题、四级标题')
    expect(p).toContain('逐字')
    expect(p).toContain('一级标题：字号 15')
  })
})

describe('交回来的校验', () => {
  it('转成格式项：值按类型解析；规范和范文不一样的记一条分歧，变成“要你定的事”', () => {
    const { item, conflict } = toItem(flat({ prop: '行距', value: '23.4', valueType: 'number', unit: '磅', sampleValue: '24' }))
    expect(item.value).toBe(23.4)
    expect(conflict).toMatchObject({ spec: 23.4, sample: 24 })
    const ask = conflictAsk(conflict!)
    expect(ask.options.map((o) => o.id)).toEqual(['spec', 'sample'])
    expect(toItem(flat({ prop: '加粗', value: 'true', valueType: 'boolean', unit: '无' })).item.value).toBe(true)
    expect(toItem(flat({ part: '脚注', prop: '编号格式', value: '带圆圈的阿拉伯数字', valueType: 'string' })).item.value).toBe('①')
    expect(toItem(flat({ sampleValue: '小三' })).conflict).toBeUndefined()
    // 各级标题的级别在部位名里，子 agent 多写的 level 去掉
    expect(toItem(flat({ level: 1 })).item.level).toBeUndefined()
    expect(toItem(flat({ part: '目录', level: 2 })).item.level).toBe(2)
  })
  it.skipIf(!HAS_REF)(refTitle('原句逐字在规范里的过；改了字的拿掉并说明；合格的补上量法'), () => {
    const good = flat({ quote: '章的标题的字号：四号黑体加重', part: '目录', id: 'toc.h1-size', value: '四号', say: '四号' })
    const bad = flat({ id: 'heading.bad', quote: '章标题用小三号黑体', say: '小三号' })
    const size = flat({ id: 'heading.size', part: '二级标题', say: '四号', value: '四号', source: 'sample', measured: '二级标题字号 14' })
    const m = mergeAndCheck(e, new Map([['toc', [good]], ['heading', [bad, size]]]), SPEC)
    expect(m.quotes).toEqual({ spec: 2, ok: 1 })
    expect(m.bad.has('heading.bad')).toBe(true)
    expect(m.problems.get('heading')!.join('\n')).toMatch(/找不到/)
    expect(m.profile.items.map((x) => x.id)).toEqual(['toc.h1-size', 'heading.size'])
    expect(m.profile.items.find((x) => x.id === 'heading.size')!.check).toMatchObject({ metric: 'font-size', of: '二级标题', target: 14 })
  })
  it.skipIf(!HAS_REF)(refTitle('validateProfile 不过的（属性和单位对不上）：只拿掉这一项、记进“没拆出来”，不退回（P14 第 2 项）'), () => {
    const m = mergeAndCheck(e, new Map([['page', [flat({ id: 'page.x', part: '正文', prop: '行距', value: '小三', unit: '字号名', source: 'default', why: 'x' })]]]), SPEC)
    expect(m.problems.get('page') ?? []).toEqual([])
    expect(m.bad.has('page.x')).toBe(true)
    expect(m.droppedItems.map((d) => d.id)).toContain('page.x')
  })
})

describe('结果摘要和动原文的不通过项', () => {
  it('写好的一句结果：页数、通过、不通过、没量、要定的事', () => {
    const s = autoDone()
    const line = summaryLine(s.output!.pages, s.output!.report!, s)
    expect(line).toContain(`共 ${s.output!.pages} 页`)
    expect(line).toContain(`${s.output!.report!.summary.pass} 项通过`)
    expect(line).toMatch(/没量的不算通过/)
  })
  it('表题、图题编号这类要改原文才能合格的不通过项，变成要你定的事（我自己回原稿改 / 知道了先这样）', () => {
    const s = autoDone()
    const asks = textAsks(s.output!.report!, { id: 'x', name: 'x', version: '1', basis: 'x', items: s.profile.items })
    const fails = s.output!.report!.items.filter((r) => r.status === 'fail' && s.profile.items.find((i) => i.id === r.id)?.check?.metric === 'text')
    expect(asks.map((a) => a.id)).toEqual(fails.map((r) => `text-${r.id}`))
    for (const a of asks) expect(a.options.map((o) => o.label)).toEqual(['我自己回原稿改', '知道了，先这样'])
  })
})

describe('范文实测和通用默认合并', () => {
  it.skipIf(!HAS_REF)(refTitle('代码量到的项直接进入档案，默认只补缺项'), () => {
    const stats: SampleStats = {
      paper: { width: 595.3, height: 841.9 }, pages: 2,
      parts: { 正文: { lines: 20, size: 12, bold: false, font: 'SimSun', pitch: 18, firstBaseline: 80.9, left: 70.9, right: 56.7 } },
      gaps: { '正文>正文': { mode: 18, n: 10 } }, linesPerPage: 20, lastBaseline: 423,
    }
    const measured = sampleItems(stats)
    expect(new Set(measured.map((x) => x.id)).size).toBe(measured.length)
    const defaults = e.BUILTIN_PROFILES['generic-cn']!.items
    const specItem = flat({ id: 'body.spec-size', part: '正文', prop: '字号', say: '小四号', value: '小四', unit: '字号名', quote: '字体字号：小4号、宋体' })
    const m = mergeAndCheckWithDefaults(e, new Map([['page', [specItem]]]), SPEC, { sample: measured, defaults })
    const bodySize = m.profile.items.find((x) => x.part === '正文' && x.prop === '字号')!
    expect(bodySize.source.kind).toBe('spec')
    expect(m.profile.items.some((x) => x.id === 'body.font' && x.source.kind === 'sample')).toBe(true)
    expect(m.missing).toEqual([])
    expect(m.profile.items.some((x) => x.source.kind === 'default')).toBe(true)
  })

  it.skipIf(!HAS_REF)(refTitle('规范和范文同一属性值不同时保留分歧，但不要求子 agent 返工补数值'), () => {
    const stats: SampleStats = {
      paper: { width: 595.3, height: 841.9 }, pages: 1,
      parts: { 正文: { lines: 20, size: 10.5, bold: false, font: 'SimSun', pitch: 18 } }, gaps: {},
    }
    const specItem = flat({ id: 'body.spec-size', part: '正文', prop: '字号', say: '小四号', value: '小四', unit: '字号名', quote: '字体字号：小4号、宋体' })
    const m = mergeAndCheckWithDefaults(e, new Map([['page', [specItem]]]), SPEC, { sample: sampleItems(stats), defaults: e.BUILTIN_PROFILES['generic-cn']!.items })
    expect(m.conflicts.some((x) => x.part === '正文' && x.spec === '小四' && x.sample === 10.5)).toBe(true)
    expect(m.missing).toEqual([])
  })

  it('规范和范文只是说法不同（小四和 12 磅、黑体和数字的西文字体、1.5 倍和 23.4 磅）不算不一样；真不一样的才问', () => {
    const sp = (prop: string, value: string | number, unit: string) => ({ id: 'x', part: '正文', prop, say: '', value, unit, source: { kind: 'spec', ref: { clause: '[1]', quote: 'q' } } }) as never
    const sa = (prop: string, value: string | number, unit: string) => ({ id: 'y', part: '正文', prop, say: '', value, unit, source: { kind: 'sample', measured: 'm' } }) as never
    expect(specSampleDiffer(e, sp('字号', '小四', '字号名'), sa('字号', 12, '磅'))).toBe(false)
    expect(specSampleDiffer(e, sp('字号', '小五', '字号名'), sa('字号', 10.5, '磅'))).toBe(true)
    expect(specSampleDiffer(e, sp('字体', '黑体', '无'), sa('字体', 'Times New Roman', '无'))).toBe(false)
    expect(specSampleDiffer(e, sp('字体', '黑体', '无'), sa('字体', '宋体', '无'))).toBe(true)
    expect(specSampleDiffer(e, sp('行距', 1.5, '倍'), sa('行距', 23.4, '磅'))).toBe(false)
  })

  it.skipIf(!HAS_REF)(refTitle('子 agent 误报一个没有原句的必需项时，代码仍用默认项补回'), () => {
    const bogus = flat({ id: 'fn.clear', part: '脚注', prop: '段前', pairFrom: '正文', pairTo: '脚注', say: '脚注前距', value: '99', valueType: 'number', quote: '规范没有这句' })
    const m = mergeAndCheckWithDefaults(e, new Map([['page', [bogus]]]), SPEC, { defaults: e.BUILTIN_PROFILES['generic-cn']!.items })
    expect(m.missing).toEqual([])
    expect(m.profile.items.find((x) => x.part === '脚注' && x.prop === '段前')?.source.kind).toBe('default')
  })
})

describe('排版必需的项由代码保证齐全（P10，西北农林 nwafu-doctor-web 排版时报“没有可用的纸张大小”）', () => {
  const layoutOk = (items: Parameters<Engine['resolveLayout']>[0]['items']) => {
    const p = { id: 'from-spec', name: 'x', version: '1', basis: 'x', items }
    expect(() => e.paperSize(p as never)).not.toThrow()
    expect(() => e.resolveLayout(p as never)).not.toThrow()
  }
  it('规范文字里完全不提纸张和页边距：合并后照样能排，纸张和页边距来自通行做法', () => {
    const spec = '[1] 论文正文用小四号宋体。\n[2] 章标题用小三号黑体。'
    const got = new Map([['heading', [flat({ quote: '章标题用小三号黑体', clause: '[2]' })]]]) as never
    const m = mergeAndCheckWithDefaults(e, got, spec, { defaults: e.BUILTIN_PROFILES['generic-cn']!.items })
    layoutOk(m.profile.items)
    expect(m.missing).toEqual([])
    const paper = m.profile.items.find((x) => x.part === '纸张' && x.prop === '纸张大小')!
    expect(paper.source.kind).toBe('default')
    expect(m.profile.items.filter((x) => x.part === '页边距').every((x) => x.source.kind === 'default')).toBe(true)
  })
  it('纸张大小写成排版器认不出的样子（“A4（21.0cm×29.7cm）”）：取出纸型名照排，并让子 agent 返工', () => {
    const spec = '[1] 纸张：A4（21.0cm×29.7cm）。\n[2] 章标题用小三号黑体。'
    const paperItem = flat({ id: 'page.paper-size', part: '纸张', prop: '纸张大小', say: 'A4（21.0cm×29.7cm）', value: 'A4（21.0cm×29.7cm）', unit: '其他', quote: '纸张：A4（21.0cm×29.7cm）', clause: '[1]' })
    const got = new Map([['page', [paperItem]], ['heading', [flat({ quote: '章标题用小三号黑体', clause: '[2]' })]]]) as never
    const m = mergeAndCheckWithDefaults(e, got, spec, { defaults: e.BUILTIN_PROFILES['generic-cn']!.items })
    layoutOk(m.profile.items)
    expect(m.profile.items.find((x) => x.part === '纸张' && x.prop === '纸张大小')!.value).toBe('A4')
    // 认不出纸型名的：换成通行做法，记在 filled 里
    const odd = flat({ ...paperItem, value: '大十六开', say: '大十六开' })
    const m2 = mergeAndCheckWithDefaults(e, new Map([['page', [odd]], ['heading', [flat({ quote: '章标题用小三号黑体', clause: '[2]' })]]]) as never, spec.replace('A4（21.0cm×29.7cm）', '大十六开'), { defaults: e.BUILTIN_PROFILES['generic-cn']!.items })
    layoutOk(m2.profile.items)
    expect(m2.profile.items.find((x) => x.part === '纸张' && x.prop === '纸张大小')!.source.kind).toBe('default')
  })
})
