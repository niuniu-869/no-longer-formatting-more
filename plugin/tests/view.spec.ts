import { describe, expect, it } from 'vitest'
import { groupItems, groupOf, partName } from '../src/groups.ts'
import {
  badDimKeys, fmtValue, headline, locateItem, numbersLine, pageDims, pageMarks, partLabel, partSay, resultIndex, sourceLegend, sourceTag, spread, whereText,
} from '../src/client/view.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState } from '../src/shared.ts'
import { autoDone, checkDone, item, stepAt } from './fixtures.ts'

const s = autoDone()
const items = s.profile.items

describe('出处标记', () => {
  it('规范第几条、照范文、规范和范文不一致已按范文、规范没写按通行做法、你定的', () => {
    const first = (f: (x: (typeof items)[number]) => boolean) => items.find(f)!
    expect(sourceTag(first((x) => x.source.kind === 'spec'))).toMatchObject({ text: expect.stringMatching(/^规范第\d+条/), tone: 'ok' })
    expect(sourceTag(first((x) => x.source.kind === 'sample' && !x.source.overrides))).toMatchObject({ text: '照范文', tone: 'blue' })
    const over = first((x) => x.source.kind === 'sample' && !!x.source.overrides)
    expect(sourceTag(over)).toMatchObject({ text: '规范和范文不一致，已按范文', tone: 'wait' })
    expect(sourceTag(over).note).toContain('照范文')
    const dflt = first((x) => x.source.kind === 'default')
    expect(sourceTag(dflt)).toMatchObject({ text: '规范没写·按通行做法', tone: 'plain' })
    expect(sourceTag(dflt).title).not.toMatch(/generic-cn/)
    expect(sourceTag({ ...item(s, 'body.indent'), source: { kind: 'user' } })).toMatchObject({ text: '你定的' })
    expect(sourceTag({ ...item(s, 'body.indent'), source: { kind: 'spec', ref: { clause: '[12]', quote: '字号小四宋体' } } })).toMatchObject({ text: '规范第12段', tone: 'ok' })
    const legend = sourceLegend([
      { ...item(s, 'body.indent'), source: { kind: 'spec', ref: { clause: '[12]', quote: 'q' } } },
      { ...item(s, 'body.indent'), source: { kind: 'default', why: 'x' } },
      { ...item(s, 'body.indent'), source: { kind: 'default', why: 'x' } },
    ])
    expect(legend).toBe('规范写了的1项 · 规范没写、按通行做法补的2项')
  })
})

describe('规范说法', () => {
  it('部位的版式拼成学校规范的写法，不报数值', () => {
    expect(partSay(items, '一级标题')).toBe('三号黑体加粗，居中')
    expect(partSay(items, '二级标题')).toBe('四号黑体加粗')
    expect(partSay(items, '正文')).toBe('小四号宋体，1.5 倍行距')
    expect(partLabel(items, '一级标题')).toBe('三号黑体加粗，居中')
    expect(partLabel(items, '纸张')).toBe('')
  })
  it('部位的叫法和分组：八组就是第一轮的八个部位，每项都归了组', () => {
    expect(partName('一级标题')).toBe('章标题')
    expect(partName('表题')).toBe('表名')
    expect(groupOf('页码')).toBe('header')
    expect(groupOf('没见过的部位')).toBe('page')
    const groups = groupItems(items)
    expect(groups.map((g) => g.label)).toEqual(['页面和正文', '各级标题', '表和图', '页眉和页码', '目录', '参考文献', '摘要和关键词', '封面和声明'])
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBe(items.length)
  })
})

describe('数值', () => {
  it('长度写磅，行数写行，对齐写规范的说法（中英数字间不加多余空格）', () => {
    expect(fmtValue(54.9, 'gap')).toBe('54.9磅')
    expect(fmtValue(32, 'lines-per-page')).toBe('32行')
    expect(fmtValue('center')).toBe('居中')
    expect(fmtValue(true)).toBe('是')
  })
  it('“看数值”那一行：量得、要求、量了几处；没量写原因', () => {
    const r = resultIndex(s.output!.report).get('gap.h1-h2')!
    expect(numbersLine(item(s, 'gap.h1-h2'), r)).toBe(`量得${fmtValue(r.measured!, 'gap')}，要求${fmtValue(r.target!, 'gap')}，量了${r.samples}处`)
    expect(numbersLine(item(s, 'gap.h1-h2'), r)).toMatch(/^量得\d+\.\d磅，要求\d+\.\d磅，量了\d+处$/)
    expect(numbersLine(item(s, 'toc.langs'), { id: 'toc.langs', part: '', prop: '', say: '', status: 'unmeasured', why: '要人看' })).toBe('没量：要人看')
  })
  it('页码写法', () => {
    expect(whereText([{ page: 4, y: 1 }])).toBe('第4页')
    expect(whereText([{ page: 5, y: 1 }, { page: 3, y: 1 }, { page: 3, y: 9 }])).toBe('第3、5页')
    expect(whereText([3, 4, 5, 6].map((page) => ({ page, y: 0 })))).toBe('第3到6页')
    expect(whereText(undefined)).toBe('')
  })
})

describe('页面上的标签、量线和定位（成品PDF的真对照表）', () => {
  const map = s.output!.map
  const results = resultIndex(s.output!.report)
  const chapter = map.find((e, i) => e.part === '一级标题' && map[i + 1]?.part === '二级标题')!.segments[0]!.page
  const val = (id: string) => item(s, id).value as number
  it('标签：每个部位在这一页第一次出现处一句；不通过的位置换成红字', () => {
    const marks = pageMarks(items, map, results, chapter)
    expect(marks[0]).toMatchObject({ text: '三号黑体加粗，居中', short: '三号', tone: 'blue' })
    expect(marks[0]!.y).toBeCloseTo(val('h1.position'), 0)
    expect(marks.map((m) => m.text)).toContain('四号黑体加粗')
    const fail = s.output!.report!.items.find((r) => r.status === 'fail' && r.where?.length)!
    const onPage = pageMarks(items, map, results, fail.where![0]!.page)
    expect(onPage.some((m) => m.tone === 'fail')).toBe(true)
  })
  it('标签挤在一起时往下推开', () => {
    expect(spread([{ y: 10 }, { y: 12 }, { y: 50 }], 20).map((m) => m.at)).toEqual([10, 30, 50])
  })
  it('量线：章标题位置、章到节、正文行距、左边距，和档案的值一样', () => {
    const d = pageDims(map, chapter, 595.276).map((x) => x.text)
    expect(d).toEqual(expect.arrayContaining([val('h1.position'), val('gap.h1-h2'), val('body.pitch'), (25 * 72) / 25.4].map((v) => v.toFixed(1))))
    expect(d).not.toContain('0.0')
  })
  it('只帮我查：改错的章到节42在量线上标红', () => {
    const c = checkDone()
    const bad = badDimKeys(c.profile.items, resultIndex(c.output!.report))
    expect(bad.has('一级标题>二级标题')).toBe(true)
    const page = c.output!.report!.items.find((r) => r.id === 'gap.h1-h2')!.where![0]!.page
    expect(pageDims(c.output!.map, page, 595.276, bad).find((x) => x.text === '42.0')?.bad).toBe(true)
  })
  it('定位：不通过的到出问题的那一处；段前段后到两块之间；别的到部位第一次出现处', () => {
    const fail = s.output!.report!.items.find((r) => r.status === 'fail' && r.where?.length)!
    expect(locateItem(item(s, fail.id), fail, map)).toMatchObject({ page: fail.where![0]!.page })
    expect(locateItem(item(s, 'gap.h1-h2'), results.get('gap.h1-h2'), map)).toMatchObject({ page: chapter, gap: true })
    const h2 = map.find((e) => e.part === '二级标题')!.segments[0]!
    expect(locateItem(item(s, 'h2.size'), results.get('h2.size'), map)).toMatchObject({ page: h2.page })
    expect(locateItem(item(s, 'h2.size'), results.get('h2.size'), map)?.y).toBeCloseTo(h2.baselines[0]!, 1)
    expect(locateItem(item(s, 'page.margin-left'), undefined, map)?.page).toBeGreaterThan(0)
  })
})

describe('顶上的一句话', () => {
  it('三个功能各说各的，不提前报“排好了”，准确支持查PDF和Word', () => {
    const s: SessionState = { ...autoDone(), output: { ...autoDone().output!, review: [{ page: 5, where: '声明页', what: '照模板的版式排不进版心' }] } }
    const fail = s.output!.report!.summary.fail
    const waiting = s.asks.filter((a) => !a.chosen).length
    const review = s.output!.review?.length ?? 0
    expect(waiting).toBeGreaterThan(0)
    expect(review).toBeGreaterThan(0)
    expect(headline(s).title).toBe(`排好了，还有${fail}项没通过，${waiting}件事等你定，${review}处要你看`)
    expect(headline({ ...s, output: { ...s.output!, review: [] } }).title).toBe(`排好了，还有${fail}项没通过，${waiting}件事等你定`)
    expect(headline({ ...s, output: undefined, step: 'content' }).title).toBe('正在排')
    // 一键排完仍在运行复核轮次时，即使已有初稿检查结果也不提前报“排好了”
    expect(headline({ ...s, step: 'verify' }, { sessionRunning: true }).title).toContain('初稿已排出，正在逐部位复核微调')
    expect(headline(checkDone()).title).toMatch(/^\d+项里有\d+项不符$/)
    expect(headline(stepAt('format')).title).toBe('准备好了，先看格式')
    expect(headline(initialState('x', 'auto')).title).toBe('把论文发过来')
    expect(headline(initialState('x', 'check')).title).toBe('把要查的PDF或Word发过来')
    for (const m of ['auto', 'step', 'check'] as const) expect(JSON.stringify(headline(initialState('x', m)))).not.toMatch(/[一-龥]{2}大学/)
    const c = checkDone()
    expect(headline(c).sub).toContain(`「${c.profile.name}」`)
    expect(headline({ ...c, profile: { ...c.profile, name: '浙江大学研究生学位论文' } }).sub).toContain('浙江大学研究生学位论文')
    for (const x of [s, checkDone()]) expect(`${headline(x).title}${headline(x).sub}`).not.toMatch(/磅/)
  })
})
