// P17a 引擎层回归测试：覆盖 H1 模拟真人测试暴露的 1–12 项与第 13 项页级审计。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, describe, expect, it } from 'vitest'
import {
  applyProfileNumbering,
  assemble,
  BUILTIN_PROFILES,
  checkPages,
  checkPdf,
  exportDocx,
  FONT_ALIASES,
  fontTableFromDir,
  ingestFile,
  inlineText,
  labelBlocks,
  presentOn,
  readPresenceText,
  resolveFurniture,
  resolveLayout,
  resolvePlaceholders,
  splitHeadingLabel,
  typeset,
  type Doc,
  type FontTable,
  type FormatItem,
  type PageLines,
} from '../src/index.ts'
import { CONT_START_CLASS, buildFlow, markContinuedStarts } from '../src/render/flow.ts'
import { RENDERERS } from '../src/render/blocks/index.ts'
import { buildCss, initialParams } from '../src/render/css.ts'
import { restyleOf } from '../src/render/parts/abstract.ts'
import { planCover } from '../src/render/parts/cover-group.ts'
import { declKeyOf, declKeysInText, declPerPage } from '../src/render/parts/declaration.ts'
import { orderParts, resolveOrder } from '../src/render/parts/plan.ts'

const FONTS = process.env.NLFM_FONTS
const MESSY_DOCX = path.resolve(import.meta.dirname, '../../qa/_runs/q1-20261115/h1-inputs/messy.docx')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-engine-p17a-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

function unzipDocx(data: Uint8Array): Map<string, string> {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = new Map<string, string>()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10)
    const size = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28)
    const extra = buf.readUInt16LE(p + 30)
    const comment = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8')
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const raw = buf.subarray(start, start + size)
    const content = method === 0 ? raw : zlib.inflateRawSync(raw)
    out.set(name, content.toString('utf8'))
    p += 46 + nameLen + extra + comment
  }
  return out
}

describe('第 1 项：页眉页码起始规则与“除…外 / 不编页码”排除条款', () => {
  it('解析自然语言分句、“除…外”排除条款，以及写在 目录/其他 或 页码/其他 里的不编页码要求', () => {
    const base = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    const p1 = readPresenceText(base, '论文页码从正文部分开始至全文结束，位于页面底端居中')
    expect(p1.understood).toBe(true)
    expect(presentOn(p1, 'front', 'toc')).toBe(false)
    expect(presentOn(p1, 'front', 'abstract-zh')).toBe(false)
    expect(presentOn(p1, 'main', 'chapter')).toBe(true)
    expect(presentOn(p1, 'main', 'references')).toBe(true)

    const p2 = readPresenceText(base, '除封面、独创性声明、目录外均编页码')
    expect(p2.understood).toBe(true)
    expect(p2.groups).toEqual(['front', 'main'])
    expect(p2.except).toEqual(expect.arrayContaining(['cover', 'declaration', 'toc']))

    const p3 = readPresenceText(base, '前置部分单独编排，从论文主体部分开始连续编排')
    expect(p3.understood).toBe(true)
    expect(presentOn(p3, 'front', 'abstract-zh')).toBe(true)
    expect(presentOn(p3, 'front', 'toc')).toBe(true)
    expect(presentOn(p3, 'main', 'chapter')).toBe(true)
    expect(presentOn(p3, 'cover', 'cover')).toBe(false)
    expect(presentOn(p3, 'cover', 'declaration')).toBe(false)

    base.items.push({
      id: 'toc.no-num',
      part: '目录',
      prop: '其他',
      say: '目录部分不编页码',
      value: '目录部分不编页码',
      unit: '无',
      source: { kind: 'spec', ref: { clause: '[9]', quote: '目录部分不编页码' } },
    } as FormatItem)
    const { furniture } = resolveFurniture(base)
    expect(presentOn(furniture.pagenum!.on, 'front', 'abstract-zh')).toBe(true)
    expect(presentOn(furniture.pagenum!.on, 'front', 'toc')).toBe(false)
    expect(presentOn(furniture.pagenum!.on, 'main', 'chapter')).toBe(true)

    // 拆格式把页码起始规则拆成无 slot + excluded + main 三条时，必须全部合并生效（不能漏掉目录排除或正文页码）
    const multi = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    multi.items.push(
      { id: 'pn.front', part: '页码', prop: '起始规则', say: '从摘要开始到目录之前编页码', value: '从摘要开始到目录之前', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'pn.excl', part: '页码', prop: '起始规则', slot: 'excluded', say: '封面、声明及目录不编页码', value: '封面、扉页、学位论文独创性声明及使用授权声明及目录部分不编页码', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'pn.main', part: '页码', prop: '起始规则', slot: 'main', say: '从正文开始至全文结束', value: '从正文“绪论”（引言）开始，直至全文结束', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
    )
    const { furniture: mf } = resolveFurniture(multi)
    expect(presentOn(mf.pagenum!.on, 'cover', 'cover')).toBe(false)
    expect(presentOn(mf.pagenum!.on, 'cover', 'declaration')).toBe(false)
    expect(presentOn(mf.pagenum!.on, 'front', 'abstract-zh')).toBe(true)
    expect(presentOn(mf.pagenum!.on, 'front', 'abstract-en')).toBe(true)
    expect(presentOn(mf.pagenum!.on, 'front', 'toc')).toBe(false)
    expect(presentOn(mf.pagenum!.on, 'main', 'chapter')).toBe(true)
    expect(presentOn(mf.pagenum!.on, 'main', 'references')).toBe(true)
    expect(presentOn(mf.pagenum!.on, 'main', 'acknowledgements')).toBe(true)

    // 逗号拆开的区间“从摘要开始，至目录之前”，且页码格式写明 main:arabic 时，目录不编、正文照编
    const commaRange = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    commaRange.items.find((x) => x.id === 'pagenum.format')!.source = { kind: 'spec', ref: { clause: '1', quote: '1' } }
    commaRange.items.push(
      { id: 'pn.r', part: '页码', prop: '起始规则', say: '从摘要开始，至目录之前', value: '从摘要开始，至目录之前', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
    )
    const { furniture: cf } = resolveFurniture(commaRange)
    expect(presentOn(cf.pagenum!.on, 'front', 'abstract-zh')).toBe(true)
    expect(presentOn(cf.pagenum!.on, 'front', 'toc')).toBe(false)
    expect(presentOn(cf.pagenum!.on, 'main', 'chapter')).toBe(true)

    // “至参考文献、附录、成果、致谢结束”有顿号并列终点时，取最后一个终点，不能停在第一个“参考文献”而漏掉致谢页码
    const pMultiEnd = readPresenceText(base, '中文摘要、ABSTRACT、目录等页面单独编排；从论文主体部分开始连续编排至参考文献、附录、攻读学位期间取得的研究成果、致谢结束')
    expect(presentOn(pMultiEnd, 'main', 'references')).toBe(true)
    expect(presentOn(pMultiEnd, 'main', 'appendix')).toBe(true)
    expect(presentOn(pMultiEnd, 'main', 'achievements')).toBe(true)
    expect(presentOn(pMultiEnd, 'main', 'acknowledgements')).toBe(true)
  })
})

describe('第 2、5、7 项：封面题目提取、合并声明去重、占位词擦除与通用默认字库', () => {
  it('未加粗未居中的封面段落仍可按位置唯一性提取主副标题、英文题目和培养单位', () => {
    const blocks = [
      { id: 'b1', content: [{ t: 'text', text: '南州理工大学硕士学位论文' }], clues: { shape: 'paragraph' } },
      { id: 'b2', content: [{ t: 'text', text: '数字经济背景下制造业企业绿色创新效率评价研究' }], clues: { shape: 'paragraph' } },
      { id: 'b3', content: [{ t: 'text', text: '——基于长三角上市公司的实证分析' }], clues: { shape: 'paragraph' } },
      { id: 'b4', content: [{ t: 'text', text: 'Evaluation of Green Innovation Efficiency in Manufacturing Enterprises under the Digital Economy' }], clues: { shape: 'paragraph' } },
      { id: 'b5', content: [{ t: 'text', text: '姓名：王小明' }], clues: { shape: 'paragraph' } },
      { id: 'b6', content: [{ t: 'text', text: '指导教师：李华教授' }], clues: { shape: 'paragraph' } },
      { id: 'b7', content: [{ t: 'text', text: '专业名称：应用经济学' }], clues: { shape: 'paragraph' } },
      { id: 'b8', content: [{ t: 'text', text: '第一章 绪论' }], clues: { shape: 'paragraph' } },
      { id: 'b9', content: [{ t: 'text', text: '正文第一段。' }], clues: { shape: 'paragraph' } },
    ] as never
    const labels = {
      b1: 'cover', b2: 'cover', b3: 'cover', b4: 'cover',
      b5: 'cover', b6: 'cover', b7: 'cover',
      b8: 'heading1', b9: 'body',
    } as never
    const doc = assemble(blocks, labels, {})
    expect(doc.meta.title).toBe('数字经济背景下制造业企业绿色创新效率评价研究——基于长三角上市公司的实证分析')
    expect(doc.meta.titleEn).toContain('Evaluation of Green Innovation Efficiency')
    expect(doc.meta.degreeGrantor).toBe('南州理工大学')
  })

  it.skipIf(!fs.existsSync(MESSY_DOCX))('真实 messy.docx 可直接认出完整中英文论文题目与培养单位', () => {
    const raw = ingestFile(MESSY_DOCX, {}).blocks
    const rules = labelBlocks(raw)
    const labels = Object.fromEntries(raw.map((b) => [b.id, rules.sure[b.id] ?? rules.pending.find((p) => p.id === b.id)?.candidates[0] ?? 'body']))
    const doc = assemble(raw, labels as never, {})
    expect(doc.meta.title).toBe('城市社区图书馆借阅服务效率研究——基于多分馆运营数据的案例分析')
    expect(doc.meta.titleEn?.length ?? 0).toBeGreaterThan(20)
  })

  it('原稿单页合并了原创性声明与版权使用授权书时，同时认出 original 和 copyright 两个键；共用总标题模板合排一页不吞掉版权声明', () => {
    expect(declKeyOf('学位论文版权使用授权书')).toBe('copyright')
    const keys = declKeysInText('学位论文原创性声明\n本人郑重声明所呈交的论文是独立进行研究取得的结果。\n学位论文版权使用授权书\n本学位论文作者完全了解学校有关保留、使用学位论文的规定。')
    expect([...keys].sort()).toEqual(['copyright', 'original'])

    const p = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    p.items.push(
      { id: 'decl.orig', part: '声明页', prop: '内容', slot: 'original', say: '原创性声明', value: 'T|学位论文原创性声明和使用授权说明\nH|原创性声明\nP|本人郑重声明所呈交的论文是独立研究取得的结果。\nS|作者签名：', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'decl.copy', part: '声明页', prop: '内容', slot: 'copyright', say: '版权使用授权说明', value: 'H|学位论文版权使用授权说明\nP|本人完全了解学校有关保留使用学位论文的规定。\nS|作者签名：', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
    )
    expect(declPerPage(p)).toBe(2)
    const doc: Doc = {
      version: 1,
      meta: { title: '测试题目' },
      parts: [{ id: 'ch1', kind: 'chapter', blocks: [{ id: 'c1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '正文。' }] }], footnotes: [] }],
    }
    const plan = planCover(doc, p, { width: 595.28, height: 841.89 })!
    expect(plan.pageNames.filter((n) => n !== '封面')).toEqual(['原创性声明、著作权使用声明'])
    expect(plan.boxes.some((b) => b.text.includes('原创性声明'))).toBe(true)
    expect(plan.boxes.some((b) => b.text.includes('学位论文版权使用授权说明'))).toBe(true)
  })

  it('通用档案默认单面起页（不插空白偶数页），西文字体齐全，脚注线距 12pt，占位词可按元数据消解或擦除', () => {
    const g = BUILTIN_PROFILES['generic-cn']!
    expect(g.items.find((x) => x.id === 'cover.start')?.value).toBe('page')
    expect(g.items.find((x) => x.id === 'decl.start')?.value).toBe('page')
    expect(g.items.find((x) => x.id === 'fn.rule-above')?.value).toBe(12)
    expect(g.items.find((x) => x.id === 'toc.first-gap')?.say).toContain('不另空行')
    for (const part of ['封面', '声明页', '中文摘要', '关键词', '表格', '表注', '图注', '公式']) {
      expect(g.items.some((x) => x.part === part && x.prop === '西文字体' && x.value === 'Times New Roman'), part).toBe(true)
    }

    const r1 = resolvePlaceholders('××大学博士/硕士学位论文', { degreeGrantor: '示例大学', degreeLevel: '硕士' })
    expect(r1.text).toBe('示例大学硕士学位论文')
    expect(r1.unresolved).toEqual([])

    const r2 = resolvePlaceholders('XX大学博士/硕士学位论文', {})
    expect(r2.text).not.toMatch(/XX|博士\/硕士/)
    expect(r2.unresolved.length).toBeGreaterThan(0)
  })
})

describe('第 3、4、6 项：非标题部位多段连续排版、装订顺序解析、表头防孤行', () => {
  it('中文摘要多段只有部分首块另起页，后续摘要段挂 nlfm-cont-part 且保留段间距；表头带防孤行 CSS', () => {
    const doc: Doc = {
      version: 1,
      meta: { title: '测试题目' },
      parts: [
        {
          id: 'abs',
          kind: 'abstract-zh',
          blocks: [
            { id: 'a1', kind: 'heading', level: 1, content: [{ t: 'text', text: '摘 要' }] },
            { id: 'a2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '第一段摘要。' }] },
            { id: 'a3', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '第二段摘要。' }] },
            { id: 'a4', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '第三段摘要。' }] },
          ],
          footnotes: [],
        },
      ],
    }
    const g = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    g.items.push(
      { id: 'abs.start', part: '中文摘要', prop: '起始规则', say: '另起页', value: 'page', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'abs.pos', part: '中文摘要', prop: '位置', say: '90磅', value: 90, unit: '磅', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
    )
    const spec = resolveLayout(g, ['正文', '一级标题', '中文摘要', '关键词', '表格', '表题', '表内文字', '参考文献', '脚注'])
    const restyle = restyleOf(doc.parts[0]!, g) ?? {}
    const flow = buildFlow(doc, spec, RENDERERS, (inl) => inlineText(inl)).map((it) => (restyle[it.id] ? { ...it, part: restyle[it.id]! } : it))
    markContinuedStarts(flow, spec)
    const absItems = flow.filter((x) => x.part === '中文摘要')
    expect(absItems).toHaveLength(3)
    // 该 Part 的首块是 a1（一级标题），所以紧随其后的三段摘要正文全部挂 CONT_START_CLASS，绝不另起新页
    expect(absItems.map((x) => Boolean(x.cls?.includes(CONT_START_CLASS)))).toEqual([true, true, true])
    expect(spec.gaps.some((x) => x.from === '中文摘要' && x.to === '中文摘要')).toBe(true)

    const fakeFonts = {
      宋体: { regular: '/x/simsun.ttc' },
      黑体: { regular: '/x/simhei.ttf' },
      楷体: { regular: '/x/kaiti.ttf' },
      仿宋: { regular: '/x/fangsong.ttf' },
      'Times New Roman': { regular: '/x/tnr.ttf' },
    } as unknown as FontTable
    const css = buildCss(spec, initialParams(spec), fakeFonts)
    expect(css).toContain(`.${CONT_START_CLASS}{break-before:auto;padding-top:0}`)
    expect(css).toContain('thead tr{break-after:avoid}')
    expect(css).toContain('tbody tr:first-child{break-before:avoid}')
  })

  it('全文装订顺序支持编号前缀、箭头分隔符、扉页/ABSTRACT/CONTENTS/论文正文/后记，可把目录排在摘要前', () => {
    const p = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    p.items = p.items.filter((x) => !(x.part === '全文' && x.prop === '顺序'))
    p.items.push({
      id: 'doc.order', part: '全文', prop: '顺序', say: '装订顺序',
      value: '1.封面→2.扉页→3.独创性声明→4.目录→5.中文摘要→6.ABSTRACT→7.论文正文→8.参考文献→9.后记',
      unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } },
    } as FormatItem)
    const order = resolveOrder(p)
    expect(order.rank.get('toc')!).toBeLessThan(order.rank.get('abstract-zh')!)
    expect(order.rank.get('abstract-zh')!).toBeLessThan(order.rank.get('abstract-en')!)

    const parts: Doc['parts'] = [
      { id: 'p1', kind: 'cover', blocks: [], footnotes: [] },
      { id: 'p2', kind: 'abstract-zh', blocks: [], footnotes: [] },
      { id: 'p3', kind: 'abstract-en', blocks: [], footnotes: [] },
      { id: 'p4', kind: 'toc', blocks: [], footnotes: [] },
      { id: 'p5', kind: 'chapter', blocks: [], footnotes: [] },
    ]
    const ordered = orderParts(parts, order)
    expect(ordered.front.map((x) => x.kind)).toEqual(['toc', 'abstract-zh', 'abstract-en'])
    expect(ordered.main.map((x) => x.kind)).toEqual(['chapter'])
  })
})

describe('第 8、10、11 项：Word 分节页码/装订顺序、GB2312 字体别名、标题编号去重', () => {
  it('FONT_ALIASES 含楷体_GB2312、仿宋_GB2312 等常见中文字体名', () => {
    expect(FONT_ALIASES['楷体']).toEqual(expect.arrayContaining(['楷体_GB2312', 'KaiTi_GB2312', 'SimKai']))
    expect(FONT_ALIASES['仿宋']).toEqual(expect.arrayContaining(['仿宋_GB2312', 'FangSong_GB2312', 'SimFang']))
  })

  it('splitHeadingLabel 剥离“（一）”“一、”“第1节”，重编号不再产生“3.1.2.1 （一）投入指标”；多示例编号只取首个模板', () => {
    const s1 = splitHeadingLabel([{ t: 'text', text: '（一）投入指标' }])
    expect(s1.label).toBe('（一）')
    expect(inlineText(s1.content)).toBe('投入指标')

    const s2 = splitHeadingLabel([{ t: 'text', text: '一、研究背景' }])
    expect(s2.label).toBe('一、')
    expect(inlineText(s2.content)).toBe('研究背景')

    const p = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    p.items.push(
      { id: 'h1.fmt', part: '一级标题', prop: '编号格式', say: '1、2、3……', value: '1、2、3……', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'h2.fmt', part: '二级标题', prop: '编号格式', say: '1.1、1.2……', value: '1.1、1.2……', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'h3.fmt', part: '三级标题', prop: '编号格式', say: '1.1.1', value: '1.1.1', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'h4.fmt', part: '四级标题', prop: '编号格式', say: '1.1.1.1', value: '1.1.1.1', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
    )
    const rawBlocks = [
      { id: 'c1', content: [{ t: 'text', text: '第三章 研究设计' }], clues: { shape: 'paragraph' } },
      { id: 'c2', content: [{ t: 'text', text: '3.1 指标体系' }], clues: { shape: 'paragraph' } },
      { id: 'c3', content: [{ t: 'text', text: '3.1.2 变量选择' }], clues: { shape: 'paragraph' } },
      { id: 'c4', content: [{ t: 'text', text: '（一）投入指标' }], clues: { shape: 'paragraph' } },
    ] as never
    const assembled = assemble(rawBlocks, { c1: 'heading1', c2: 'heading2', c3: 'heading3', c4: 'heading4' } as never, {})
    const numbered = applyProfileNumbering(assembled, p).doc
    const h = numbered.parts[0]!.blocks as { label?: string; content: { text?: string }[] }[]
    expect(h.map((x) => `${x.label} ${x.content.map((c) => c.text ?? '').join('')}`)).toEqual([
      '3 研究设计',
      '3.1 指标体系',
      '3.1.2 变量选择',
      '3.1.2.1 投入指标',
    ])
  })

  it('exportDocx 同步执行装订顺序、标题重编号、多栏页眉与目录不编页码的空页脚阻断继承', () => {
    const p = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    p.items = p.items.filter((x) => !(x.part === '页眉' && x.prop === '内容') && !(x.part === '全文' && x.prop === '顺序'))
    p.items.push(
      { id: 'doc.order', part: '全文', prop: '顺序', say: '顺序', value: '封面、目录、中文摘要、正文', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'hdr.l', part: '页眉', prop: '内容', slot: 'left', say: '左校名', value: 'text:××大学博士/硕士学位论文', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'hdr.r', part: '页眉', prop: '内容', slot: 'right', say: '右章名', value: 'part', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'pg.scope', part: '页码', prop: '起始规则', say: '从正文开始', value: '论文页码从正文部分开始至全文结束', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
    )
    const doc: Doc = {
      version: 1,
      meta: { title: '测试题目', degreeGrantor: '示例大学', degreeLevel: '硕士' },
      parts: [
        { id: 'p-abs', kind: 'abstract-zh', blocks: [{ id: 'a1', kind: 'heading', level: 1, content: [{ t: 'text', text: '摘 要' }] }, { id: 'a2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '摘要正文。' }] }], footnotes: [] },
        { id: 'p-toc', kind: 'toc', blocks: [{ id: 't1', kind: 'heading', level: 1, content: [{ t: 'text', text: '目 录' }] }], footnotes: [] },
        { id: 'p-ch1', kind: 'chapter', blocks: [{ id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] }, { id: 'b1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '正文。' }] }], footnotes: [] },
      ],
    }
    const { docx } = exportDocx(doc, p, {})
    const xmls = unzipDocx(docx)
    const docXml = xmls.get('word/document.xml')!
    expect(docXml.indexOf('目 录')).toBeLessThan(docXml.indexOf('摘 要'))
    const hdrXml = [...xmls.entries()].filter(([k]) => k.startsWith('word/header')).map(([, v]) => v).join('\n')
    const stylesXml = xmls.get('word/styles.xml')!
    expect(hdrXml).toContain('示例大学硕士学位论文')
    expect(hdrXml).not.toContain('××大学')
    expect(hdrXml).toContain('<w:tab/>')
    expect(stylesXml).toContain('w:val="right"')
  })
})

describe('第 12、13 项：检查器对齐实测、居中标题零缩进、页级缺陷审计', () => {
  it('左右分栏页眉量居中必判 fail 且写实测 left-right；居中一级标题的首行缩进 0 判 pass；页级审计抓出空白页、缺页码、占位符与重复声明', () => {
    const p = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    p.items.push(
      { id: 'h1.indent', part: '一级标题', prop: '首行缩进', say: '无缩进', value: 0, unit: '字符', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      { id: 'pg.scope', part: '页码', prop: '起始规则', say: '除封面声明外均编页码', value: '除封面、声明外均编页码', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
    )
    const mkLine = (page: number, baseline: number, x0: number, x1: number, size: number, text: string, bold = false, split = false): PageLines['lines'][number] => ({
      page, baseline, x0, x1, size, font: bold ? 'SimHei' : 'SimSun', text, bold,
      runs: split
        ? [
            { text: '××大学博士/硕士学位论文', x0, x1: x0 + 110, baseline, size, font: 'SimSun' },
            { text: '第一章 绪论', x0: x1 - 60, x1, baseline, size, font: 'SimSun' },
          ]
        : [{ text, x0, x1, baseline, size, font: bold ? 'SimHei' : 'SimSun' }],
    })
    const pages: PageLines[] = [
      { page: 1, width: 595.28, height: 841.89, lines: [mkLine(1, 200, 180, 415, 22, '论文题目', true)], rules: [], images: [] },
      { page: 2, width: 595.28, height: 841.89, lines: [], rules: [], images: [] },
      { page: 3, width: 595.28, height: 841.89, lines: [mkLine(3, 100, 220, 375, 16, '学位论文原创性声明', true), mkLine(3, 300, 300, 450, 12, '作者签名：')], rules: [], images: [] },
      { page: 4, width: 595.28, height: 841.89, lines: [mkLine(4, 100, 220, 375, 16, '学位论文原创性声明', true), mkLine(4, 300, 300, 450, 12, '作者签名：')], rules: [], images: [] },
      {
        page: 5, width: 595.28, height: 841.89,
        lines: [
          mkLine(5, 52, 90, 505, 9, '××大学博士/硕士学位论文 第一章 绪论', false, true),
          mkLine(5, 110, 250, 345, 16, '第一章 绪论', true),
          mkLine(5, 150, 114, 505, 12, '正文第一段第一行内容充足用于估算版心左右边界。'),
          mkLine(5, 173.4, 90, 505, 12, '正文第一段第二行内容充足用于估算版心左右边界。'),
          mkLine(5, 196.8, 90, 505, 12, '正文第一段第三行内容充足用于估算版心左右边界。'),
        ],
        rules: [], images: [],
      },
    ]
    const report = checkPages(pages, p, { foreign: true })
    const hdrAlign = report.items.find((x) => x.id === 'header.align')!
    expect(hdrAlign.status).toBe('fail')
    expect(hdrAlign.measured).toBe('left-right')

    const h1Indent = report.items.find((x) => x.id === 'h1.indent')!
    expect(h1Indent.status).toBe('pass')

    const kinds = (report.pageIssues ?? []).map((x) => x.kind)
    expect(kinds).toEqual(expect.arrayContaining(['blank-page', 'duplicate-declaration', 'header-placeholder', 'missing-pagenum']))
    expect(report.items.some((x) => x.part === '页码' && x.status === 'fail')).toBe(true)
  })

  it.skipIf(!FONTS)('真引擎排版：没有论文题目时页眉留空并产生提醒，多段摘要排在同一页，不冒出空白页', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const p = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    p.items.find((x) => x.id === 'header.content')!.value = 'title'
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [
        {
          id: 'decl',
          kind: 'declaration',
          blocks: [
            { id: 'd1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '学位论文原创性声明' }] },
            { id: 'd2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '本人郑重声明所呈交的学位论文是独立完成的研究成果。' }] },
            { id: 'd3', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '学位论文版权使用授权书' }] },
            { id: 'd4', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '本学位论文作者完全了解学校有关保留使用学位论文的规定。作者签名：' }] },
          ],
          footnotes: [],
        },
        {
          id: 'abs',
          kind: 'abstract-zh',
          blocks: [
            { id: 'a0', kind: 'heading', level: 1, content: [{ t: 'text', text: '摘 要' }] },
            { id: 'a1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '第一段摘要文字。' }] },
            { id: 'a2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '第二段摘要文字。' }] },
            { id: 'a3', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '第三段摘要文字。' }] },
          ],
          footnotes: [],
        },
        {
          id: 'ch1',
          kind: 'chapter',
          blocks: [
            { id: 'c1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] },
            { id: 'c2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '正文第一段。' }] },
          ],
          footnotes: [],
        },
      ],
    }
    const r = await typeset(doc, p, { fonts })
    const absPages = new Set(r.map.filter((m) => m.part === '中文摘要').flatMap((m) => m.segments.map((s) => s.page)))
    expect(absPages.size).toBe(1)
    const declPages = r.pageTable.filter((pt) => pt.kind === 'declaration' && !pt.blank)
    expect(declPages).toHaveLength(1)
    expect(r.pageTable.filter((pt) => pt.group === 'cover' && pt.blank)).toHaveLength(0)
    expect(r.review.some((rv) => rv.where === '页眉' && rv.what.includes('未认出题目'))).toBe(true)
    const rep = await checkPdf(r.pdf, p, { map: r.map })
    // 缺论文题目时页眉留空：不冒出空白页/重复声明/缺页码，但审计必须标出 missing-header 防止页眉被判“通过”
    expect((rep.pageIssues ?? []).map((x) => x.kind)).toEqual(['missing-header'])
    expect(rep.items.filter((x) => x.part === '页眉').every((x) => x.status !== 'pass')).toBe(true)
  }, 120_000)
})
