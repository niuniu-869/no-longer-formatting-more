// 前置部分的纯逻辑（不起浏览器）：档案里前置部分的格式项、封面认栏、声明的拆并和模板文字、摘要改样式、前置部分的页眉页码位置。

import { describe, expect, it } from 'vitest'
import { COVER_META_KEYS, type Doc, type Part } from '../src/model.ts'
import { findItem, type FormatItem, type Profile, validateProfile } from '../src/profile.ts'

import { furnitureOf, resolveFurniture } from '../src/render/page/style.ts'
import { restyleOf, titleFontItem, titlePosition } from '../src/render/parts/abstract.ts'
import { coverSlotOf } from '../src/render/parts/cover.ts'
import { planCover } from '../src/render/parts/cover-group.ts'
import { declarationsFromDoc, declBoxes, declLook, declOrder, declTemplate, parseDeclTemplate } from '../src/render/parts/declaration.ts'
import { spacedHtml } from '../src/render/parts/fixed.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const A4 = { width: 595.2756, height: 841.89 }
const U = { kind: 'user', note: '测试' } as const

describe('档案：前置部分的格式项', () => {
  it.skipIf(!HAS_BASE)(baseTitle('slot：同一部位同一属性可以按元素各写一条；findItem 不给 slot 只找没有 slot 的'), () => {
    expect(findItem(BASE, '封面', '字号', { slot: 'title' })?.value).toBe('小二')
    expect(findItem(BASE, '封面', '字号', { slot: 'field' })?.value).toBe('小三')
    expect(findItem(BASE, '封面', '字号')).toBeUndefined()
    expect(findItem(BASE, '声明页', '字体')?.value).toBe('仿宋')
    // 同一 slot 写两条仍算重复
    const dup = { ...BASE, items: [...BASE.items, { ...BASE.items.find((x) => x.id === 'cover.title.size')!, id: 'cover.title.size2' }] }
    expect(validateProfile(dup).map((x) => x.message).join()).toContain('同一部位同一属性写了两条')
  })

  it('封面栏目在 Doc.meta 里的键有一张导出的清单', () => {
    for (const k of ['title', 'titleEn', 'studentId', 'author', 'advisor', 'major', 'defenseDate', 'coverDate', 'coverEmblem']) expect(Object.keys(COVER_META_KEYS)).toContain(k)
  })
})

describe('封面', () => {
  it('按内容认栏，不改字', () => {
    const seen = new Set<Parameters<typeof coverSlotOf>[1] extends ReadonlySet<infer T> ? T : never>()
    const order = ['学校编码：10000', '学  号：123', '硕 士 学 位 论 文', '（学术学位）', '中文题目', 'English Title', '作者', '指导教师姓名：某某', '专 业 名 称：某某', '2026年5月'].map((t) => {
      const s = coverSlotOf(t, seen)
      seen.add(s)
      return s
    })
    expect(order).toEqual(['code', 'code', 'degree', 'degree-type', 'title', 'title-en', 'author', 'field', 'field', 'date'])
  })

  it('中文字之间的半角空格排成半个字宽，挨着西文的照常排；sep 加在字与字之间', () => {
    expect(spacedHtml('学  号', 12)).toBe('学<span class="fx-sp" style="width:60px"></span><span class="fx-sp" style="width:60px"></span>号')
    expect(spacedHtml('A Title', 16)).toBe('A Title')
    expect(spacedHtml('2026 年', 14)).toBe('2026 年')
    expect(spacedHtml('硕士', 22, 22.2)).toBe('硕<span class="fx-sp" style="width:222px"></span>士')
  })
})

describe('声明页', () => {
  const p = (id: string, text: string, role: 'body' | 'signature' = 'body') => ({ kind: 'paragraph' as const, id, role, content: [{ t: 'text' as const, text }] })
  const h = (id: string, text: string) => ({ kind: 'heading' as const, id, level: 1 as const, content: [{ t: 'text' as const, text }] })
  const part = (id: string, blocks: Part['blocks']): Part => ({ kind: 'declaration', id, blocks, footnotes: [] })

  it('标题被拆成两个部分时并成一份；签名栏、日期栏分开认；按标题认出是哪一份', () => {
    const ds = declarationsFromDoc([
      part('a', [h('a', '示例大学学位论文（实践成果总结报告）')]),
      part('b', [h('b', '原创性声明'), p('b1', '正文。'), p('b2', '声明人（签名）：', 'signature'), p('b3', '  年   月   日', 'signature')]),
      part('c', [h('c', '示例大学学位论文著作权使用声明'), p('c1', '正文。')]),
    ])
    expect(ds.map((d) => [d.key, d.paras.map((x) => x.kind).join(''), d.parts.map((x) => x.id).join(',')])).toEqual([
      ['original', 'TTPSD', 'a,b'],
      ['copyright', 'TP', 'c'],
    ])
  })

  it.skipIf(!HAS_BASE)(baseTitle('模板文字：每行一段，**…**加粗；三份都在档案里，顺序照规范第 4 条'), () => {
    expect(declOrder(BASE)).toEqual(['original', 'copyright', 'ai'])
    const t = declTemplate(BASE, 'original')!
    expect(t.map((x) => x.kind).join('')).toBe('TTPPPSSD')
    expect(t[3]!.content.some((x) => x.t === 'text' && x.b && x.text.includes('不得留白'))).toBe(true)
    expect(declTemplate(BASE, 'copyright')!.map((x) => x.kind).join('')).toBe('TTPPPPPSD')
    expect(declTemplate(BASE, 'ai')!.map((x) => x.kind).join('')).toBe('TTPHKPKPHPHPSD')
    expect(() => parseDeclTemplate('X|不认识')).toThrow()
  })

  it.skipIf(!HAS_BASE)(baseTitle('格式的查找顺序：<声明>-<元素> → <元素> → <声明> → 通用'), () => {
    expect(declLook(BASE, 'original', 'T')).toMatchObject({ cjk: '宋体', size: 18, bold: true, align: 'center', pitch: 28, position: 125.3 })
    expect(declLook(BASE, 'copyright', 'T')).toMatchObject({ position: 94.4, bold: true })
    expect(declLook(BASE, 'ai', 'T')).toMatchObject({ position: 94.4, bold: false })
    expect(declLook(BASE, 'original', 'P')).toMatchObject({ cjk: '仿宋', size: 16, pitch: 28, indent: 32, align: 'justify', left: 90, right: 90, before: 56 })
    expect(declLook(BASE, 'ai', 'P')).toMatchObject({ pitch: 26, before: 26 })
    expect(declLook(BASE, 'original', 'S').indent).toBeCloseTo(246.72, 6)
    expect(declLook(BASE, 'copyright', 'S')).toMatchObject({ indent: 272, before: 51.45 })
    expect(declLook(BASE, 'original', 'D')).toMatchObject({ indent: 171, before: 56 })
    expect(declLook(BASE, 'ai', 'S')).toMatchObject({ align: 'center', indent: 0 })
    expect(declLook(BASE, 'ai', 'H')).toMatchObject({ cjk: '黑体', before: 33.85 })
  })

  it.skipIf(!HAS_BASE)(baseTitle('一块的标题“……（……）××声明”在“）”后换行，文字不变'), () => {
    const [d] = declarationsFromDoc([part('x', [h('x', '示例大学学位论文（实践成果总结报告）著作权使用声明'), p('x1', '正文。')])])
    const boxes = declBoxes(BASE, d!, 0)
    expect(boxes[0]!.html).toBe('示例大学学位论文（实践成果总结报告）<br>著作权使用声明')
    expect(boxes[0]!.texts).toEqual([{ id: 'x', text: '示例大学学位论文（实践成果总结报告）著作权使用声明' }])
    expect(boxes.map((b) => b.at)).toEqual([{ position: 94.4 }, { gap: 28 }])
  })
})

describe('封面声明这一段的计划', () => {
  it.skipIf(!HAS_BASE)(baseTitle('原稿没有声明页：三份都用模板文字，给一条提醒；每页从奇数页开始'), () => {
    const plan = planCover({ version: 1, meta: { title: '题目' }, parts: [] }, BASE, A4)!
    expect(plan.pages).toBe(4)
    expect(plan.odd).toEqual([true, true, true, true])
    expect(plan.pageParts.map((p) => p.id)).toEqual(['~cover', '~decl-original', '~decl-copyright', '~decl-ai'])
    expect(plan.warnings).toContain('原稿里没有声明页，用了学校模板的文字（原创性声明、著作权使用声明、人工智能工具声明）')
    expect(plan.boxes.every((b) => b.texts.length === 0)).toBe(true)
  })

  it('档案没有封面声明的版式：不排；文档里有封面却没有版式：不报错，原稿的封面块列进 leftOut（SPEC 3.14）', () => {
    const bare: Profile = { ...BASE, items: BASE.items.filter((x) => !x.slot || !['封面', '声明页'].includes(x.part)) }
    expect(planCover({ version: 1, meta: {}, parts: [] }, bare, A4)).toBeUndefined()
    const cover: Part = { kind: 'cover', id: 'c', blocks: [{ kind: 'paragraph', id: 'c', role: 'cover', content: [{ t: 'text', text: '学校编码：10000' }] }], footnotes: [] }
    const plan = planCover({ version: 1, meta: {}, parts: [cover] }, bare, A4)!
    expect(plan.pages).toBe(0)
    expect(plan.leftOut).toMatchObject([{ id: 'c', part: 'c', kind: 'cover', text: '学校编码：10000' }])
    expect(plan.warnings.some((w) => w.includes('没有封面的版式') && w.includes('leftOut'))).toBe(true)
  })
})

describe('摘要', () => {
  const abs: Part = {
    kind: 'abstract-en',
    id: 't',
    footnotes: [],
    blocks: [
      { kind: 'heading', id: 't', level: 1, content: [{ t: 'text', text: 'ABSTRACT' }] },
      { kind: 'paragraph', id: 'p', role: 'body', content: [{ t: 'text', text: 'Body.' }] },
      { kind: 'keywords', id: 'k', lang: 'en', content: [{ t: 'text', text: 'KEY WORDS: a' }] },
    ],
  }
  it.skipIf(!HAS_BASE)(baseTitle('档案写了摘要的样式：正文段落改用摘要、关键词行改用关键词的样式；标题的位置另取'), () => {
    expect(restyleOf(abs, BASE)).toEqual({ p: '英文摘要', k: '关键词' })
    expect(titlePosition(BASE, 'abstract-zh')).toBe(117.7)
    expect(titlePosition(BASE, 'abstract-en')).toBe(117.9)
    // 不带 slot 的“英文摘要/西文字体”是标题用的 Arial
    expect(titleFontItem(BASE, '英文摘要')).toMatchObject({ item: { value: 'Arial' }, plain: true })
  })
  it('档案没写摘要的行距：照旧按正文排', () => {
    const p: Profile = { ...BASE, items: BASE.items.filter((x) => !(x.part === '英文摘要' && x.prop === '行距')) }
    expect(restyleOf(abs, p)).toBeUndefined()
  })
})

describe('前置部分的页眉页码位置（.front）', () => {
  const extra: FormatItem[] = [
    { id: 'header.position.front', part: '页眉', prop: '位置', say: '前置部分的页眉位置', value: 66.1, unit: '磅', source: U },
    { id: 'header.rule.front', part: '页眉', prop: '线型', say: '前置部分的页眉线', value: 0.72, unit: '磅', source: U, check: { metric: 'rule', of: '页眉', target: { top: 69.72, thickness: 0.72, overhang: 1.4 }, tol: 0.05 } },
    { id: 'pagenum.position.front', part: '页码', prop: '位置', say: '前置部分的页码位置', value: 777.1, unit: '磅', source: U },
  ]
  const strip = (p: Profile) => ({ ...p, items: p.items.filter((x) => !x.id.endsWith('.front')) })

  it('没有 .front 项时前置部分沿用正文的值', () => {
    const { furniture } = resolveFurniture(strip(BASE))
    expect(furniture.front).toBeUndefined()
    expect(furnitureOf(furniture, 'front')).toEqual(furnitureOf(furniture, 'main'))
  })

  it('有 .front 项时前置部分用它们，正文不受影响（.front 项排在前面也一样）', () => {
    for (const items of [[...strip(BASE).items, ...extra], [...extra, ...strip(BASE).items]]) {
      const { furniture } = resolveFurniture({ ...BASE, items })
      expect(furnitureOf(furniture, 'front')).toEqual({ header: 66.1, rule: { top: 69.72, thickness: 0.72, overhang: 1.4 }, number: 777.1 })
      expect(furnitureOf(furniture, 'main')).toEqual(furnitureOf(resolveFurniture(strip(BASE)).furniture, 'main'))
    }
  })
})
