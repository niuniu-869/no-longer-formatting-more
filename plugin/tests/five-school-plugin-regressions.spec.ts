import { describe, expect, it } from 'vitest'
import { engine, type FormatItem, type Profile } from '../src/engine.ts'
import { cleanOptionSay, dedupeAsks, isActionableUnsure, mergeAndCheckWithDefaults, numberSpec, sampleItems, type SampleStats } from '../src/formatting.ts'
import { classify } from '../src/honest.ts'
import { htmlText } from '../src/inputs.ts'
import { canonicalPlace } from '../src/normalize.ts'
import { coverState } from '../src/cover.ts'
import { CHILD_PROMPT } from '../src/agent.ts'
import { isReusableCoverTemplate } from '../src/stages.ts'

describe('五校实测与架构审查根因回归测试（插件层）', () => {
  it('HTML 规范提取保留双换行段落边界，numberSpec 切出多段而不是 1 个巨段', () => {
    const html = '<html><body><h1>格式要求</h1><p>上边距3厘米，下边距2.5厘米。</p><table><tr><td>正文</td><td>小四号宋体</td></tr><tr><td>一级标题</td><td>三号黑体</td></tr></table></body></html>'
    const text = htmlText(html)
    const numbered = numberSpec(text).split('\n').filter(Boolean)
    expect(numbered.length).toBeGreaterThanOrEqual(4)
    expect(numbered[0]).toContain('[1]')
    expect(numbered[1]).toContain('[2]')
  })

  it('PKU 厘米 vs 磅误判根治：Word 模板上边距 3 厘米与规范 3 厘米一致时不产生 99.36 vs 3 假分歧', async () => {
    const e = await engine()
    const specText = '[1] 页边距上边距3厘米，下边距2.5厘米，页眉距边界2厘米，页脚距边界1.75厘米。正文小四号宋体。'
    const byArea = new Map([
      [
        'page' as const,
        [
          { id: 'spec.top', part: '页边距', prop: '上边距', level: 0, slot: '', pairFrom: '', pairTo: '', say: '上边距3厘米', value: '3', valueType: 'number' as const, unit: '厘米', source: 'spec' as const, clause: '[1]', quote: '上边距3厘米', why: '', sampleValue: '', refPage: 0, refLine: 0, measured: '', unsure: '', altSay: '', altValue: '', altUnit: '', altQuote: '' },
          { id: 'spec.bottom', part: '页边距', prop: '下边距', level: 0, slot: '', pairFrom: '', pairTo: '', say: '下边距2.5厘米', value: '2.5', valueType: 'number' as const, unit: '厘米', source: 'spec' as const, clause: '[1]', quote: '下边距2.5厘米', why: '', sampleValue: '', refPage: 0, refLine: 0, measured: '', unsure: '', altSay: '', altValue: '', altUnit: '', altQuote: '' },
          { id: 'spec.body-size', part: '正文', prop: '字号', level: 0, slot: '', pairFrom: '', pairTo: '', say: '小四号', value: '小四', valueType: 'string' as const, unit: '字号名', source: 'spec' as const, clause: '[1]', quote: '正文小四号宋体', why: '', sampleValue: '', refPage: 0, refLine: 0, measured: '', unsure: '', altSay: '', altValue: '', altUnit: '', altQuote: '' },
        ],
      ],
    ])
    const template = [
      { id: 'tpl.top', part: '页边距', prop: '上边距', level: 0, slot: '', pairFrom: '', pairTo: '', say: '上边距 3 厘米', value: '3', valueType: 'number' as const, unit: '厘米', source: 'sample' as const, clause: '', quote: '', why: '', sampleValue: '', refFile: 'pku.doc', refPage: 1, refLine: 0, measured: 'Word模板节设置', unsure: '', altSay: '', altValue: '', altUnit: '', altQuote: '' },
      { id: 'tpl.bottom', part: '页边距', prop: '下边距', level: 0, slot: '', pairFrom: '', pairTo: '', say: '下边距 2.5 厘米', value: '2.5', valueType: 'number' as const, unit: '厘米', source: 'sample' as const, clause: '', quote: '', why: '', sampleValue: '', refFile: 'pku.doc', refPage: 1, refLine: 0, measured: 'Word模板节设置', unsure: '', altSay: '', altValue: '', altUnit: '', altQuote: '' },
    ]
    const merged = mergeAndCheckWithDefaults(e, byArea, specText, { template, defaults: e.BUILTIN_PROFILES['generic-cn']!.items })
    expect(merged.conflicts).toEqual([])
  })

  it('范文期望侧 Noto/Tinos 映射到标准字体，纯西文字体绝不污染中文部位字体，且不生成 body.position / body.bold / kw.bold / toc.bold / h2.position 噪点项', () => {
    const stats: SampleStats = {
      paper: { width: 595.3, height: 841.9 },
      pages: 10,
      parts: {
        正文: { lines: 200, size: 12, bold: false, font: 'NotoSerifCJKsc-Regular', pitch: 20, firstBaseline: 90, left: 85, right: 85 },
        一级标题: { lines: 8, size: 16, bold: true, font: 'NotoSansCJKsc-Bold', firstBaseline: 100 },
        二级标题: { lines: 16, size: 14, bold: true, font: 'ArialMT', firstBaseline: 120 },
        关键词: { lines: 4, size: 12, bold: false, font: 'Tinos', firstBaseline: 300 },
        英文摘要: { lines: 12, size: 12, bold: false, font: 'Tinos', pitch: 20 },
        目录: { lines: 20, size: 12, bold: false, font: 'TimesNewRomanPSMT', pitch: 18 },
      },
      gaps: {},
    }
    const items = sampleItems(stats)
    expect(items.find((i) => i.id === 'body.font')?.value).toBe('宋体')
    expect(items.find((i) => i.id === 'h1.font')?.value).toBe('黑体')
    expect(items.find((i) => i.id === 'h2.font')).toBeUndefined()
    expect(items.find((i) => i.id === 'toc.font')).toBeUndefined()
    expect(items.find((i) => i.id === 'kw.font')).toBeUndefined()
    expect(items.find((i) => i.id === 'abs-en.font')?.value).toBe('Times New Roman')
    expect(items.find((i) => i.id === 'body.position')).toBeUndefined()
    expect(items.find((i) => i.id === 'page.top')?.value).toBe(90)
    expect(items.find((i) => i.id === 'body.bold')).toBeUndefined()
    expect(items.find((i) => i.id === 'kw.bold')).toBeUndefined()
    expect(items.find((i) => i.id === 'toc.bold')).toBeUndefined()
    expect(items.find((i) => i.id === 'h2.position')).toBeUndefined()
    expect(items.find((i) => i.id === 'h1.position')).toBeDefined()
  })

  it('Wave-2：同构编号示例不构成 unsure；同条款 4 条页边距 unsure 合并为 1 张套组卡', () => {
    expect(
      isActionableUnsure({
        id: 'heading.h4.number',
        part: '四级标题',
        prop: '编号格式',
        say: '1.1.1.1',
        value: '1.1.1.1',
        unit: '无',
        why: '两处示例不同',
        clause: '[913]',
        quote: '如1.1.1.1',
        alt: { say: '2.1.2.1', value: '2.1.2.1', unit: '无', quote: '2.1.2.1' },
      }),
    ).toBe(false)

    const quote = '页边距：上—3.0 厘米，下—3.0 厘米，左—3.0 厘米，右—3.0 厘米'
    const marginAsks = ['top', 'bottom', 'left', 'right'].map((side) => ({
      id: `unsure-page.margin-${side}`,
      title: `页边距「${side} 3.0 厘米」：规范这里拿不准`,
      detail: `规范 [244] 写“${quote}”。`,
      options: [
        { id: 'spec', label: '按「3.0 厘米」' },
        { id: 'alt', label: '按「5.5 厘米」' },
      ],
    }))
    const merged = dedupeAsks(marginAsks)
    expect(merged).toHaveLength(1)
    expect(merged[0]!.items).toHaveLength(4)
  })

  it('honest.ts：14 处同源本机缺字替代聚合为 1 条诚实复核，零样本空集进 notApplicable，A3 封面用纸进 referenceNotes', () => {
    const origItems: FormatItem[] = Array.from({ length: 14 }, (_, i) => ({
      id: `f${i + 1}.font`,
      part: i === 0 ? '正文' : '中文摘要',
      prop: '字体',
      say: 'NotoSerifCJKsc-Regular',
      value: 'NotoSerifCJKsc-Regular',
      unit: '无',
      source: { kind: 'spec', ref: { clause: '[1]', quote: '正文用宋体' } },
    }))
    const subItems: FormatItem[] = origItems.map((it) => ({
      ...it,
      id: `${it.id}.local-font`,
      value: '宋体',
      say: '宋体（本机没有“NotoSerifCJKsc-Regular”）',
      source: { kind: 'default', why: '规范要“NotoSerifCJKsc-Regular”，本机字体表里没有，按“宋体”排' },
    }))
    const extraSpec: FormatItem[] = [
      { id: 'h2.pitch', part: '二级标题', prop: '行距', say: '20磅', value: 20, unit: '磅', source: { kind: 'spec', ref: { clause: '[2]', quote: '二级标题20磅' } } },
      { id: 'paper.cover', part: '纸张', prop: '纸张大小', slot: 'cover', say: '封面A3', value: 'A3', unit: '无', source: { kind: 'spec', ref: { clause: '[3]', quote: '封面A3' } } },
      { id: 'body.size.real-fail', part: '正文', prop: '字号', say: '小四号', value: '小四', unit: '字号名', source: { kind: 'spec', ref: { clause: '[1]', quote: '小四号' } } },
    ]
    const profile: Profile = { id: 'test', name: 'test', version: '1', basis: '', items: [...subItems, ...extraSpec] }
    const report = {
      items: [
        { id: 'h2.pitch', part: '二级标题', prop: '行距', say: '20磅', status: 'unmeasured' as const, samples: 0, why: '没有两行以上的“二级标题”，量不到行距' },
        { id: 'paper.cover', part: '纸张', prop: '纸张大小', say: '封面A3', status: 'unmeasured' as const, samples: 0, why: '这一项只管封面或印制用纸（cover），不拿它校验正文内页纸张' },
        { id: 'body.size.real-fail', part: '正文', prop: '字号', say: '小四号', status: 'fail' as const, target: 12, measured: 10.5, failed: 3 },
      ],
      summary: { pass: 0, fail: 1, unmeasured: 2 },
    }
    const h = classify({
      profile,
      report: report as never,
      formatProfile: [...origItems, ...extraSpec],
      docPresence: { coverHow: 'form', hasDeclarationBody: true, presentElements: new Set(['正文', '二级标题', '中文摘要']) },
    })
    // 14 条同源字体替换聚成 1 条，加上 1 条真实字号 fail = 总共仅 2 条复核！
    expect(h.review).toHaveLength(2)
    expect(h.review.some((x) => x.why.includes('NotoSerifCJKsc-Regular') && x.why.includes('共 14 处'))).toBe(true)
    expect(h.review.some((x) => x.id === 'body.size.real-fail')).toBe(true)
    expect(h.defaultIds.some((id) => id.endsWith('.local-font'))).toBe(false)
    expect(h.notApplicable?.some((x) => x.id === 'h2.pitch')).toBe(true)
    expect(h.referenceNotes?.some((x) => x.id === 'paper.cover')).toBe(true)
  })

  it('全文/行距 归一到 正文/行距，五号号 清洗为 五号，自定义 cover.html 识别为可编辑表单封面', () => {
    expect(canonicalPlace({ part: '全文', prop: '行距' })).toMatchObject({ part: '正文', prop: '行距' })
    expect(cleanOptionSay('五号号')).toBe('五号')
    const cs = coverState({
      items: [],
      doc: { meta: { title: '测试题目', author: '张三' }, metaFrom: { title: 'b1', author: 'b2' }, parts: [{ kind: 'cover', blocks: [] }] },
      keys: { title: '论文题目', author: '作者姓名', studentId: '学号' },
      user: {},
      raw: new Map(),
      customPages: { cover: '<div><h1>{{title}}</h1><p>{{author}}</p><p>{{studentId}}</p></div>' },
    })
    expect(cs?.how).toBe('form')
    expect(cs?.fields.map((f) => f.key)).toEqual(['title', 'author', 'studentId'])
  })

  it('Wave-2.5：字数类 unsure 与展开说明同构编号不打扰用户；有 一级标题>目录 gap 时不发假多页 toc.position', () => {
    expect(
      isActionableUnsure({
        id: 'abstract.cn.words',
        part: '中文摘要',
        prop: '字数',
        say: '硕士论文摘要一般600汉字左右',
        value: '600',
        unit: '字',
        why: '硕博字数不同',
        clause: '[70]',
        quote: '硕士600汉字',
        alt: { say: '博士800-1000汉字', value: '900', unit: '字', quote: '博士800-1000汉字' },
      }),
    ).toBe(false)
    expect(
      isActionableUnsure({
        id: 'heading.1.number',
        part: '一级标题',
        prop: '编号格式',
        say: '第1章',
        value: '第1章',
        unit: '无',
        why: '仅举例',
        clause: '[91]',
        quote: '大标题(第1章)',
        alt: { say: '阿拉伯数字加“第”“章”二字：第1章、第2章……', value: '第1章', unit: '无', quote: '大标题(第1章)' },
      }),
    ).toBe(false)

    const multiPageTocStats: SampleStats = {
      paper: { width: 595.3, height: 841.9 },
      pages: 20,
      parts: {
        一级标题: { lines: 6, size: 16, bold: true, font: 'SimHei', firstBaseline: 125.2 },
        目录: { lines: 45, size: 12, bold: false, font: 'SimSun', pitch: 20, firstBaseline: 101.1 },
      },
      gaps: { '一级标题>目录': { mode: 38.6, n: 1 } },
    }
    const items = sampleItems(multiPageTocStats)
    expect(items.find((i) => i.id === 'toc.position')).toBeUndefined()
    expect(items.find((i) => i.id === 'sample.gap.h1-toc')?.value).toBe(38.6)
  })

  it('Opus Council P1/P2：failing pair 绝不隐藏进 notApplicable；封面缓存拦截 2 字姓名与 declaration PII；CHILD_PROMPT 保留防递归禁令；1.1 vs 1.1.1 不被误删；重复 {{title}} 去重', () => {
    // P1-4：真实不通过（status: fail）的 pair 项绝不可被 isPairMissingElement 藏进 notApplicable
    const pairFailItem: FormatItem = {
      id: 'sample.gap.h1-body',
      part: '正文',
      prop: '段前',
      pair: { from: '一级标题', to: '正文' },
      say: '一级标题与正文间距 28 磅',
      value: 28,
      unit: '磅',
      source: { kind: 'spec', ref: { clause: '[1]', quote: '28磅' } },
    }
    const h = classify({
      profile: { id: 'p', name: 'p', version: '1', basis: '', items: [pairFailItem] },
      report: {
        items: [{ id: 'sample.gap.h1-body', part: '正文', prop: '段前', say: '28磅', status: 'fail', target: 28, measured: 12, failed: 2 }],
        summary: { pass: 0, fail: 1, unmeasured: 0 },
      } as never,
      formatProfile: [pairFailItem],
      docPresence: { coverHow: 'form', hasDeclarationBody: true, presentElements: new Set(['正文']) },
    })
    expect(h.review.some((x) => x.id === 'sample.gap.h1-body')).toBe(true)
    expect(h.notApplicable?.some((x) => x.id === 'sample.gap.h1-body')).toBeFalsy()

    // P1-6：2 字作者姓名、拆分多作者姓名、专业、学号均拦截缓存；declaration 同样拦截学生 PII
    const fakeDoc = {
      meta: { title: '测试题目', author: '张三 秘圣淼', studentId: '202501', major: '会计学', college: '经济管理学院' },
      parts: [],
    } as never
    expect(isReusableCoverTemplate('<h1>{{title}}</h1><p>{{author}}</p>', fakeDoc)).toBe(true)
    expect(isReusableCoverTemplate('<h1>{{title}}</h1><p>张三</p>', fakeDoc)).toBe(false)
    expect(isReusableCoverTemplate('<h1>{{title}}</h1><p>秘圣淼</p>', fakeDoc)).toBe(false)
    expect(isReusableCoverTemplate('<h1>{{title}}</h1><p>会计学</p>', fakeDoc)).toBe(false)
    expect(isReusableCoverTemplate('<p>本人郑重声明：论文系独立完成。</p>', fakeDoc, { requireTitle: false })).toBe(true)
    expect(isReusableCoverTemplate('<p>作者签名：张三</p>', fakeDoc, { requireTitle: false })).toBe(false)

    // P1-7：CHILD_PROMPT 保留防递归委派与工作目录边界护栏
    expect(CHILD_PROMPT).toContain('不要启动 workflow、agent 或其他委派工具')
    expect(CHILD_PROMPT).toContain('只读写当前工作目录下的文件')

    // P2-4：1.1 vs 1.1.1 是真实层级分歧，不被子串包含规则误杀
    expect(
      isActionableUnsure({
        id: 'heading.h2.num',
        part: '二级标题',
        prop: '编号格式',
        say: '1.1',
        value: '1.1',
        unit: '无',
        why: '两处写法不同',
        clause: '[10]',
        quote: '1.1',
        alt: { say: '1.1.1', value: '1.1.1', unit: '无', quote: '1.1.1' },
      }),
    ).toBe(true)

    // P2-5：cover.html 中多次出现 {{title}} 只生成 1 个表单字段
    const dupCover = coverState({
      items: [],
      doc: { meta: { title: '题目' }, parts: [{ kind: 'cover', blocks: [] }] },
      keys: { title: '论文题目', author: '作者姓名' },
      user: {},
      raw: new Map(),
      customPages: { cover: '<h1>{{title}}</h1><p>{{title}}</p><p>{{author}}</p>' },
    })
    expect(dupCover?.fields.map((f) => f.key)).toEqual(['title', 'author'])
  })
})
