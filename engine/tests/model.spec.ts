import { describe, expect, it } from 'vitest'
import {
  AssembleError,
  assemble,
  type Doc,
  docText,
  type Inline,
  inlineText,
  isRole,
  normText,
  parseDoc,
  type RawBlock,
  ROLES,
  splitHeadingLabel,
  textUnits,
} from '../src/model.ts'

const t = (text: string): Inline[] => [{ t: 'text', text }]
let seq = 0
const p = (text: string, clues: RawBlock['clues'] = {}): RawBlock => ({ id: `r${seq++}`, content: t(text), clues })

/** 一篇合成的小论文：覆盖每一种角色。 */
function sample(): { raw: RawBlock[]; labels: Record<string, string> } {
  seq = 0
  const rows: [RawBlock, string][] = [
    [p('示例大学硕士学位论文'), 'cover'],
    [p('论文题目'), 'cover'],
    [p('示例大学学位论文原创性声明'), 'declaration-title'],
    [p('本人呈交的学位论文是本人在导师指导下独立完成的研究成果。'), 'body'],
    [p('声明人（签名）：　　年　月　日'), 'signature'],
    [p('摘要'), 'abstract-title'],
    [p('本文研究一个问题。'), 'body'],
    [p('关键词：资产重组；市场反应；实证研究'), 'keywords'],
    [p('Abstract'), 'abstract-en-title'],
    [p('This thesis studies a question.'), 'body'],
    [p('Key Words: Capital Reorganization; Market Reaction.'), 'keywords-en'],
    [p('目　录'), 'toc-title'],
    [p('第一章 绪论 ........ 1'), 'toc-entry'],
    [p('第一章 绪论'), 'heading1'],
    [p('1.1 研究背景'), 'heading2'],
    [{ id: 'r-cite', content: [...t('平衡计分卡由 Kaplan 和 Norton 提出'), { t: 'cite', text: '[1]' }, ...t('。'), { t: 'fnref', note: 'r15' }], clues: {} }, 'body'],
    [p('脚注的内容。'), 'footnote'],
    [p('理论意义', { numbering: '1.1.1' }), 'heading3'],
    [p('表 1.1：样本情况'), 'table-caption'],
    [p('单位：家'), 'table-unit'],
    [
      {
        id: 'r-tab',
        content: [],
        clues: { shape: 'table' },
        table: { rows: [[{ content: t('项目') }, { content: t('数量') }], [{ content: t('分馆') }, { content: t('12') }]], headerRows: 1 },
      },
      'table',
    ],
    [p('资料来源：作者整理。'), 'table-source'],
    [p('注：数据截至 2024 年。'), 'table-note'],
    [{ id: 'r-fig', content: [], clues: { shape: 'image' }, image: { src: '/tmp/x.png', width: 300, height: 200 } }, 'figure'],
    [p('资料来源：作者绘制。'), 'figure-source'],
    [p('图 1.1：技术路线'), 'figure-caption'],
    [p('第一项', { numbering: '（1）' }), 'list-item'],
    [p('第二项', { numbering: '（2）' }), 'list-item'],
    [{ id: 'r-eq', content: t('E = mc^2'), clues: { shape: 'equation' }, math: { tex: 'E = mc^2' } }, 'equation'],
    [p('第二章 文献综述'), 'heading1'],
    [p('正文。'), 'body'],
    [p('参考文献'), 'references-title'],
    [p('[1] Kaplan R S, Norton D P. The balanced scorecard[J]. 1992.'), 'ref-entry'],
    [p('王化成. 业绩评价模式[J]. 2004.', { numbering: '[2]' }), 'ref-entry'],
    [p('附录'), 'appendix-title'],
    [p('附录 A 调查问卷'), 'heading1'],
    [p('问卷内容。'), 'body'],
    [p('致谢'), 'acknowledgements-title'],
    [p('感谢导师。'), 'body'],
    [p('在学期间完成的相关学术成果'), 'achievements-title'],
    [p('论文一篇。'), 'body'],
  ]
  return { raw: rows.map((r) => r[0]), labels: Object.fromEntries(rows.map(([b, r]) => [b.id, r])) }
}

describe('角色标签', () => {
  it('取值表的键都能认', () => {
    for (const k of Object.keys(ROLES)) expect(isRole(k)).toBe(true)
    expect(isRole('正文')).toBe(false)
    expect(isRole('toString')).toBe(false)
  })
})

describe('装配', () => {
  it('按标签把原始块装成 Doc，部分的边界对', () => {
    const { raw, labels } = sample()
    const doc = assemble(raw, labels, { title: '论文题目' })
    expect(doc.parts.map((x) => x.kind)).toEqual([
      'cover', 'declaration', 'abstract-zh', 'abstract-en', 'toc', 'chapter', 'chapter', 'references', 'appendix', 'acknowledgements', 'achievements',
    ])
    expect(doc.meta.title).toBe('论文题目')
    // 附录里的一级标题不另开一章
    const app = doc.parts.find((x) => x.kind === 'appendix')!
    expect(app.blocks.map((b) => b.kind)).toEqual(['heading', 'heading', 'paragraph'])
  })

  it('组合块：表名、单位、表、资料来源、表注归一张表；图的资料来源和图名归图', () => {
    const { raw, labels } = sample()
    const ch = assemble(raw, labels).parts.find((x) => x.kind === 'chapter')!
    const tab = ch.blocks.find((b) => b.kind === 'table')!
    expect(tab.kind === 'table' && tab.caption?.id).toBe('r17')
    expect(tab.kind === 'table' && tab.unit?.id).toBe('r18')
    expect(tab.kind === 'table' && tab.notes.map((n) => n.role)).toEqual(['source', 'note'])
    expect(tab.kind === 'table' && tab.headerRows).toBe(1)
    const fig = ch.blocks.find((b) => b.kind === 'figure')!
    expect(fig.kind === 'figure' && inlineText(fig.caption!.content)).toBe('图 1.1：技术路线')
    expect(fig.kind === 'figure' && fig.notes.map((n) => n.role)).toEqual(['source'])
    const list = ch.blocks.find((b) => b.kind === 'list')!
    expect(list.kind === 'list' && list.items.map((i) => i.label)).toEqual(['（1）', '（2）'])
    expect(ch.footnotes.map((f) => f.id)).toEqual(['r15'])
  })

  it('标题和参考文献的编号拆出来，文字一个不少', () => {
    const { raw, labels } = sample()
    const doc = assemble(raw, labels)
    const heads = doc.parts.flatMap((x) => x.blocks).filter((b) => b.kind === 'heading')
    expect(heads.map((h) => [h.kind === 'heading' && h.level, h.kind === 'heading' && h.label])).toContainEqual([2, '1.1'])
    expect(heads.map((h) => h.kind === 'heading' && h.label)).toContain('1.1.1')
    expect(heads.map((h) => h.kind === 'heading' && h.label)).toContain('附录 A')
    const refs = doc.parts.find((x) => x.kind === 'references')!.blocks
    expect(refs[0]!.kind).toBe('heading')
    expect(refs.slice(1).map((r) => r.kind === 'ref' && r.label)).toEqual(['[1]', '[2]'])
  })

  it('每个原始块的文字原样进了 Doc（按 id 对，空白不计）', () => {
    const { raw, labels } = sample()
    const doc = assemble(raw, labels)
    const units = new Map(textUnits(doc).map((u) => [u.id, u.text]))
    for (const b of raw) {
      if (labels[b.id] === 'toc-entry') {
        expect(units.has(b.id)).toBe(false) // 目录由引擎重新生成
        continue
      }
      if (b.table) {
        b.table.rows.forEach((row, r) => row.forEach((c, k) => expect(normText(units.get(`${b.id}#r${r}c${k}`)!)).toBe(normText(inlineText(c.content)))))
        continue
      }
      const want = (b.clues.numbering ?? '') + inlineText(b.content)
      if (!want) continue
      expect(normText(units.get(b.id) ?? ''), b.id).toBe(normText(want))
    }
    // 引用标注算文字，脚注标记不算
    expect(units.get('r-cite')).toBe('平衡计分卡由 Kaplan 和 Norton 提出[1]。')
  })

  it('漏标、错标、多标都报出来', () => {
    const { raw, labels } = sample()
    const bad = { ...labels, r0: '封面', ghost: 'body' } as Record<string, string>
    delete bad.r1
    try {
      assemble(raw, bad)
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(AssembleError)
      const ps = (e as AssembleError).problems.join('\n')
      expect(ps).toContain('块 r1 没有标签')
      expect(ps).toContain('块 r0 的标签“封面”不在取值表里')
      expect(ps).toContain('标签指向不存在的块：ghost')
    }
  })

  it('附属块旁边没有表或图：不报错，表题、图题保留角色单独成段，资料来源按正文段落，都有提醒（SPEC 3.14 第 4 条）', () => {
    seq = 0
    const a = p('正文')
    const src = p('资料来源：作者整理。')
    const cap = p('表 1.1：样本')
    const b = p('又一段正文')
    const d1 = assemble([a, src], { [a.id]: 'body', [src.id]: 'table-source' })
    expect(d1.parts[0]!.blocks.map((x) => x.kind === 'paragraph' && x.role)).toEqual(['body', 'body'])
    expect(d1.warnings?.join('\n')).toMatch(new RegExp(`块 ${src.id}（表的资料来源.*旁边没有读到表.*按正文段落装`))
    const d2 = assemble([cap, b], { [cap.id]: 'table-caption', [b.id]: 'body' })
    expect(d2.parts[0]!.blocks.map((x) => x.kind === 'paragraph' && x.role)).toEqual(['table-caption', 'body'])
    expect(d2.warnings?.join('\n')).toMatch(new RegExp(`块 ${cap.id}（表名“表 1.1：样本”）旁边没有读到表（后面紧挨着的是正文段落）`))
    // 文字一个不少
    expect(normText(docText(d2))).toBe(normText('表 1.1：样本又一段正文'))
    // 读入时就不是表格、图片的块标成表格、图，仍然是错
    expect(() => assemble([b], { [b.id]: 'table' })).toThrow(/读入时不是表格/)
    const dup = p('x')
    expect(() => assemble([dup, { ...dup }], { [dup.id]: 'body' })).toThrow(/id 重复/)
  })

  it('表名在表下方的写法也认（后面没有紧跟另一张表时）', () => {
    seq = 0
    const tab: RawBlock = { id: 'tb', content: [], clues: { shape: 'table' }, table: { rows: [[{ content: t('a') }]] } }
    const cap = p('表 1：下方的表名')
    const body = p('正文')
    const doc = assemble([tab, cap, body], { tb: 'table', [cap.id]: 'table-caption', [body.id]: 'body' })
    const blk = doc.parts[0]!.blocks[0]!
    expect(blk.kind === 'table' && blk.caption?.id).toBe(cap.id)
  })
})

describe('标题编号', () => {
  it.each([
    ['第一章 绪论', '第一章', '绪论'],
    ['第一章绪论', '第一章', '绪论'],
    ['1.1 研究背景', '1.1', '研究背景'],
    ['1.1.1　理论意义', '1.1.1', '理论意义'],
    ['3 研究设计', '3', '研究设计'],
    ['附录 A 调查问卷', '附录 A', '调查问卷'],
    ['A.1 访谈提纲', 'A.1', '访谈提纲'],
    ['1992 年以来的研究', undefined, '1992 年以来的研究'],
    ['1.1研究背景', undefined, '1.1研究背景'],
  ])('%s', (text, label, rest) => {
    const s = splitHeadingLabel(t(text))
    expect(s.label).toBe(label)
    expect(inlineText(s.content)).toBe(rest)
    expect(normText((s.label ?? '') + inlineText(s.content))).toBe(normText(text))
  })
})

describe('取全文', () => {
  it('normText 只去空白', () => {
    expect(normText(' 第一章　绪论\n 1.1 A​B ')).toBe('第一章绪论1.1AB')
  })

  it('docText 按规范顺序，parseDoc 往返不变、id 重复报错', () => {
    const { raw, labels } = sample()
    const doc = assemble(raw, labels)
    const again = parseDoc(JSON.parse(JSON.stringify(doc)))
    expect(docText(again)).toBe(docText(doc))
    expect(docText(doc).startsWith('示例大学硕士学位论文\n论文题目\n示例大学学位论文原创性声明')).toBe(true)
    const broken: Doc = structuredClone(doc)
    broken.parts[0]!.blocks[1]!.id = broken.parts[0]!.blocks[0]!.id
    expect(() => parseDoc(broken)).toThrow(/id 重复/)
    expect(() => parseDoc({ version: 2, meta: {}, parts: [] })).toThrow()
  })
})
