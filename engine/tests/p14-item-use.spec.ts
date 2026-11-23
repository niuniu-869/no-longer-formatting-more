// P14 记账钩子：trackItemUse 记下 findItem、findGap、ProfileReader.byId 用到的格式项和查过的键；只记账，不改结果。
// 前半不开浏览器；后半排一份合成小文档（自己的文字），要 NLFM_FONTS，没有就跳过。

import { describe, expect, it } from 'vitest'
import { checkPdf } from '../src/check/index.ts'
import { exportDocx } from '../src/export/index.ts'
import { ProfileReader } from '../src/export/styles.ts'
import { fontTableFromDir } from '../src/fonts.ts'
import type { Doc } from '../src/model.ts'
import { findGap, findItem, type FormatItem, itemKeyOf, itemQueryKey, noteItemUse, type Profile, trackItemUse } from '../src/profile.ts'
import { genericCn } from '../src/profiles/index.ts'
import { sampleBlock } from '../src/render/blocks/index.ts'
import { render, typeset } from '../src/render/index.ts'
import { skipTitle } from './helpers/skip.ts'

const FONTS = process.env.NLFM_FONTS
const tick = () => new Promise((r) => setTimeout(r, 5))

/** 规范项带了排版器不认的 slot：同属性的通行做法 body.font 在生效。 */
const slotted: FormatItem = { id: 'body.text-font', part: '正文', prop: '字体', slot: 'body', value: '仿宋', unit: '无', say: '仿宋', source: { kind: 'user' } }
const profile: Profile = { ...genericCn, items: [...genericCn.items, slotted] }

describe('记账钩子（不开浏览器）', () => {
  it('键的写法：itemQueryKey 和 itemKeyOf 一致', () => {
    expect(itemQueryKey('正文', '字体')).toBe('正文|字体|0||')
    expect(itemQueryKey('目录', '字号', { level: 2 })).toBe('目录|字号|2||')
    expect(itemQueryKey('二级标题', '段前', { pair: { from: '一级标题', to: '二级标题' } })).toBe('二级标题|段前|0||一级标题>二级标题')
    expect(itemKeyOf(slotted)).toBe('正文|字体|0|body|')
    for (const it of genericCn.items)
      expect(itemKeyOf(it)).toBe(itemQueryKey(it.part, it.prop, { ...(it.level ? { level: it.level } : {}), ...(it.slot ? { slot: it.slot } : {}), ...(it.pair ? { pair: it.pair } : {}) }))
  })

  it('findItem、findGap、byId 记账；按每一项自己的写法去查，查的键就是它的 itemKeyOf', async () => {
    const { result, use } = await trackItemUse(() => {
      findItem(profile, '正文', '字体')
      findItem(profile, '正文', '字号', { slot: 'nope' })
      findGap(profile, '一级标题', '二级标题')
      new ProfileReader(profile).byId('h1.font')
      return 7
    })
    expect(result).toBe(7)
    expect([...use.ids].sort()).toEqual(['body.font', 'gap.h1-h2', 'h1.font'])
    expect(use.ids.has('body.text-font')).toBe(false)
    expect(use.keys.has('正文|字体|0||')).toBe(true)
    expect(use.keys.has('正文|字号|0|nope|')).toBe(true)
    // 段前写在后一块、段后写在前一块：两个写法都记
    expect(use.keys.has('二级标题|段前|0||一级标题>二级标题')).toBe(true)
    expect(use.keys.has('一级标题|段后|0||一级标题>二级标题')).toBe(true)
    expect(use.keys.has(itemKeyOf(slotted))).toBe(false)

    const all = await trackItemUse(() => {
      for (const it of profile.items) findItem(profile, it.part, it.prop, { ...(it.level ? { level: it.level } : {}), ...(it.slot ? { slot: it.slot } : {}), ...(it.pair ? { pair: it.pair } : {}) })
    })
    for (const it of profile.items) expect(all.use.keys.has(itemKeyOf(it)), it.id).toBe(true)
  })

  it('不在记账里时什么也不记、结果不变；noteItemUse 在外面是空操作', async () => {
    const a = findItem(profile, '正文', '字体')
    noteItemUse(a, 'x')
    const { result: b } = await trackItemUse(() => findItem(profile, '正文', '字体'))
    expect(b).toBe(a)
    const { use } = await trackItemUse(() => noteItemUse(a, '正文|字体|0||'))
    expect([...use.ids]).toEqual(['body.font'])
    expect([...use.keys]).toEqual(['正文|字体|0||'])
  })

  it('嵌套：只记进最里层；并发：各记各的', async () => {
    const outer = await trackItemUse(async () => {
      findItem(profile, '正文', '字体')
      const inner = await trackItemUse(async () => {
        await tick()
        findItem(profile, '一级标题', '字号')
      })
      await tick()
      findItem(profile, '二级标题', '字号')
      return inner.use
    })
    expect([...outer.use.ids].sort()).toEqual(['body.font', 'h2.size'])
    expect([...outer.result.ids]).toEqual(['h1.size'])

    const run = (part: '三级标题' | '四级标题') =>
      trackItemUse(async () => {
        for (let i = 0; i < 5; i++) {
          await tick()
          findItem(profile, part, '字号')
        }
      })
    const [a, b] = await Promise.all([run('三级标题'), run('四级标题')])
    expect([...a.use.ids]).toEqual(['h3.size'])
    expect([...b.use.ids]).toEqual(['h4.size'])
  })

  it('导出 Word 在记账里结果不变；记下的 id 都是导出报告里读过的项', async () => {
    const doc: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'ch', blocks: [sampleBlock('一级标题', 'a', false), sampleBlock('正文', 'b', true)], footnotes: [] }] }
    const plain = exportDocx(doc, profile)
    const { result: tracked, use } = await trackItemUse(() => exportDocx(doc, profile))
    const strip = (r: typeof plain.report) => ({ ...r, ms: 0 })
    expect(strip(tracked.report)).toEqual(strip(plain.report))
    expect(use.ids.has('body.font')).toBe(true)
    expect(use.ids.has('body.text-font')).toBe(false)
    expect(plain.report.unusedItems.some((x) => x.id === 'body.text-font')).toBe(true)
    const unused = new Set(plain.report.unusedItems.map((x) => x.id))
    for (const id of use.ids) expect(unused.has(id), id).toBe(false)
  })
})

describe.skipIf(!FONTS)(skipTitle('记账钩子：排一份合成小文档（generic-cn + 带 slot 的正文字体）', { NLFM_FONTS: FONTS }), () => {
  it('排版、检查在记账里结果一样；正文/字体用的是 body.font，带 slot 的那条不在 ids 里', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const blocks = [sampleBlock('一级标题', 'a', false), sampleBlock('正文', 'b', true), sampleBlock('二级标题', 'c', false), sampleBlock('正文', 'd', true)]
    const doc: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'ch', blocks, footnotes: [] }] }
    const plain = await render(doc, profile, { fonts })
    const { result: tracked, use } = await trackItemUse(() => render(doc, profile, { fonts }))
    // PDF 每次排的字节本来就不同（压缩流），比对照表、量出来的每一行、校准和文字核对
    expect(tracked.map).toEqual(plain.map)
    expect(tracked.pages).toEqual(plain.pages)
    expect(tracked.calibration.params).toEqual(plain.calibration.params)
    expect(tracked.text).toEqual(plain.text)
    expect(tracked.html).toBe(plain.html)
    for (const id of ['body.font', 'body.size', 'body.pitch', 'h1.font', 'h1.size', 'h2.font', 'gap.h1-h2']) expect(use.ids.has(id), id).toBe(true)
    expect(use.ids.has('body.text-font')).toBe(false)
    expect(use.keys.has(itemKeyOf(slotted))).toBe(false)
    expect(use.keys.has('正文|字体|0||')).toBe(true)

    const strip = (r: Awaited<ReturnType<typeof checkPdf>>) => ({ ...r, ms: 0 })
    const map = plain.map
    const c1 = await checkPdf(plain.pdf, profile, { map })
    const c2 = await trackItemUse(() => checkPdf(plain.pdf, profile, { map }))
    expect(strip(c2.result)).toEqual(strip(c1))
    expect(c2.use.ids.size).toBeGreaterThan(0)
  })
})

describe.skipIf(!FONTS)(skipTitle('记账钩子：排整本时页眉、页码（不经过 findItem 的 pick）也记上', { NLFM_FONTS: FONTS }), () => {
  it('页眉/字号、页码/字号、页眉/位置、页码/位置的 id 在 use.ids 里', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const blocks = [sampleBlock('一级标题', 'a', false), sampleBlock('正文', 'b', true), sampleBlock('正文', 'c', true)]
    const doc: Doc = { version: 1, meta: { title: '合成题目' }, parts: [{ kind: 'chapter', id: 'ch', blocks, footnotes: [] }] }
    const { use } = await trackItemUse(() => typeset(doc, genericCn, { fonts }))
    for (const id of ['header.size', 'pagenum.size', 'header.position', 'pagenum.position', 'header.content']) expect(use.ids.has(id), id).toBe(true)
    expect(use.keys.has(itemQueryKey('页眉', '位置'))).toBe(true)
  }, 240_000)
})
