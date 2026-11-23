import { describe, expect, it } from 'vitest'
import { normText, type Doc } from '../src/model.ts'
import { type Profile } from '../src/profile.ts'
import { alignFlow } from '../src/render/align.ts'
import { applyProfileNumbering } from '../src/render/numbering.ts'
import { sameText } from '../src/render/index.ts'
import { staticTocEntries } from '../src/render/typeset.ts'

const user = { kind: 'user' as const, note: 'test' }
const profile = (items: Profile['items']): Profile => ({ id: 'text-test', name: 'test', version: 'test', basis: 'test', items })
const heading = (id: string, label: string | undefined, text: string, level: 1 | 2 | 3 | 4) => ({ kind: 'heading' as const, id, level, ...(label ? { label } : {}), content: [{ t: 'text' as const, text }] })

describe('文字核对归一化', () => {
  it('只折回数学字母数字的同字形', () => {
    expect(normText('𝑐 𝟙 𝑥')).toBe('c1x')
    expect(normText('𝑐 ≠ c')).toBe('c≠c')
  })

  it('真正少一个字仍然不一致', () => {
    const items = [{ id: 'p', part: '正文' as const, tag: 'p', inner: 'abc', texts: [{ id: 'p', text: 'abc' }] }]
    const pages = [{ page: 1, width: 595, height: 842, lines: [{ page: 1, baseline: 100, x0: 90, x1: 120, size: 10, font: 'SimSun', text: 'ab', runs: [{ text: 'ab', x0: 90, x1: 110, baseline: 100, size: 10, font: 'SimSun' }] }] }]
    const al = alignFlow(items, pages)
    expect(al.missing).toEqual(['p'])
    expect(al.ok).toBe(false)
  })
})

describe('规范决定标题编号', () => {
  const doc: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'c', footnotes: [], blocks: [heading('h1', '第一章', '绪论', 1), heading('h2', '一、', '背景', 2), heading('h1b', '第二章', '方法', 1)] }] }

  it('有规范编号样式时生成编号，标题文字保持不变', () => {
    const p = profile([
      { id: 'h1', part: '一级标题', prop: '编号格式', say: '阿拉伯数字', value: '1', unit: '无', source: user },
      { id: 'h2', part: '二级标题', prop: '编号格式', say: '阿拉伯数字', value: '1.1', unit: '无', source: user },
    ])
    const r = applyProfileNumbering(doc, p)
    const hs = r.doc.parts[0]!.blocks.filter((b) => b.kind === 'heading')
    expect(hs.map((h) => h.kind === 'heading' ? h.label : '')).toEqual(['1', '1.1', '2'])
    expect(hs.map((h) => h.kind === 'heading' ? (h.content[0]!.t === 'text' ? h.content[0]!.text : '') : '')).toEqual(['绪论', '背景', '方法'])
    expect(r.changes.map((x) => [x.id, x.from, x.to])).toEqual([['h1', '第一章', '1'], ['h2', '一、', '1.1'], ['h1b', '第二章', '2']])
  })

  it('规范没规定时保留原稿编号样式', () => {
    const r = applyProfileNumbering(doc, profile([]))
    const hs = r.doc.parts[0]!.blocks.filter((b) => b.kind === 'heading')
    expect(hs.map((h) => h.kind === 'heading' ? h.label : '')).toEqual(['第一章', '一、', '第二章'])
    expect(r.changes).toEqual([])
  })

  it('只排中间几章时保留原稿的章号和节号', () => {
    const d: Doc = {
      version: 1,
      meta: {},
      parts: [
        { kind: 'chapter', id: 'c3', footnotes: [], blocks: [heading('h3', '第三章', '第三章', 1), heading('s31', '3.1', '小节', 2)] },
        { kind: 'chapter', id: 'c4', footnotes: [], blocks: [heading('h4', '第四章', '第四章', 1), heading('s41', '4.1', '小节', 2)] },
      ],
    }
    const r = applyProfileNumbering(d, profile([
      { id: 'h1', part: '一级标题', prop: '编号格式', say: '阿拉伯数字', value: '1', unit: '无', source: user },
      { id: 'h2', part: '二级标题', prop: '编号格式', say: '阿拉伯数字', value: '1.1', unit: '无', source: user },
    ]))
    const hs = r.doc.parts.flatMap((p) => p.blocks).filter((b) => b.kind === 'heading')
    expect(hs.map((h) => h.kind === 'heading' ? h.label : '')).toEqual(['3', '3.1', '4', '4.1'])
    expect(r.warnings).toEqual([])
  })

  it('原稿跳号或重复时保留编号并提示', () => {
    const d: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'c', footnotes: [], blocks: [heading('a', '1', '一', 1), heading('b', '3', '三', 1), heading('c', '3', '又三', 1)] }] }
    const r = applyProfileNumbering(d, profile([{ id: 'h1', part: '一级标题', prop: '编号格式', say: '阿拉伯数字', value: '1', unit: '无', source: user }]))
    const hs = r.doc.parts[0]!.blocks.filter((b) => b.kind === 'heading')
    expect(hs.map((h) => h.kind === 'heading' ? h.label : '')).toEqual(['1', '3', '3'])
    expect(r.warnings).toHaveLength(1)
    expect(r.warnings[0]).toContain('1→3、3→3')
  })

  it('原稿没有编号的标题才按顺序生成', () => {
    const d: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'c', footnotes: [], blocks: [heading('a', undefined, '一', 1), heading('b', undefined, '一节', 2), heading('c', undefined, '二', 1)] }] }
    const r = applyProfileNumbering(d, profile([
      { id: 'h1', part: '一级标题', prop: '编号格式', say: '阿拉伯数字', value: '1', unit: '无', source: user },
      { id: 'h2', part: '二级标题', prop: '编号格式', say: '阿拉伯数字', value: '1.1', unit: '无', source: user },
    ]))
    const hs = r.doc.parts[0]!.blocks.filter((b) => b.kind === 'heading')
    expect(hs.map((h) => h.kind === 'heading' ? h.label : '')).toEqual(['1', '1.1', '2'])
    expect(r.changes.map((x) => [x.from, x.to])).toEqual([['', '1'], ['', '1.1'], ['', '2']])
  })
})

describe('目录替换与标题核对', () => {
  it('静态目录条目全部列为替换对象，所在部分不影响识别', () => {
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [
        { kind: 'toc', id: 'toc', footnotes: [], blocks: [{ kind: 'paragraph', id: 't1', role: 'toc-entry', content: [{ t: 'text', text: '第一章 绪论 ........ 1' }] }] },
        { kind: 'chapter', id: 'c', footnotes: [], blocks: [{ kind: 'paragraph', id: 't2', role: 'toc-entry', content: [{ t: 'text', text: '1 绪论 1' }] }] },
      ],
    }
    expect(staticTocEntries(doc).map((x) => [x.part.id, x.block.id])).toEqual([['toc', 't1'], ['c', 't2']])
  })

  it('标题编号作为独立前缀，题名改一个字仍不一致', () => {
    const d: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'c', footnotes: [], blocks: [{ kind: 'heading', id: 'h', level: 1, label: '1', content: [{ t: 'text', text: '题名' }] }] }] }
    const item = { id: 'h', part: '一级标题' as const, tag: 'h1', inner: '1 题名', prefix: '1', texts: [{ id: 'h', text: '题名' }] }
    const line = (text: string) => ({ page: 1, baseline: 100, x0: 90, x1: 150, size: 12, font: 'SimHei', text, runs: [{ text, x0: 90, x1: 150, baseline: 100, size: 12, font: 'SimHei' }] })
    expect(sameText(d, [item], alignFlow([item], [{ page: 1, width: 595, height: 842, lines: [line('1题名')] }] as any))).toBe(true)
    expect(sameText(d, [item], alignFlow([item], [{ page: 1, width: 595, height: 842, lines: [line('1改名')] }] as any))).toBe(false)
  })
})

describe('全文编号格式的一句话（P15）', () => {
  const doc: Doc = { version: 1, meta: {}, parts: [{ kind: 'chapter', id: 'c', footnotes: [], blocks: [heading('h1', '第一章', '绪论', 1), heading('h2', '1.1', '背景', 2), heading('h3', '1.1.1', '意义', 3)] }] }
  const whole = (value: string) => profile([{ id: 'w', part: '全文', prop: '编号格式', say: value, value, unit: '无', source: user }])
  const labels = (r: ReturnType<typeof applyProfileNumbering>) => r.doc.parts[0]!.blocks.map((h) => (h.kind === 'heading' ? h.label : ''))

  it('“章：第一章；节：1.1；条：1.1.1”按层级名分到各级，不把整句排进标题', () => {
    expect(labels(applyProfileNumbering(doc, whole('章：第一章；节：1.1；条：1.1.1')))).toEqual(['第一章', '1.1', '1.1.1'])
  })

  it('认不出的说明文字不当成编号，保留原稿', () => {
    expect(labels(applyProfileNumbering(doc, whole('各级标题编号按国家标准，例如：第一章')))).toEqual(['第一章', '1.1', '1.1.1'])
  })

  it('一级标题上的编号格式夹着说明文字时也保留原稿', () => {
    const p = profile([{ id: 'h1', part: '一级标题', prop: '编号格式', say: 'x', value: '章：第一章；节：1.1', unit: '无', source: user }])
    expect(labels(applyProfileNumbering(doc, p))[0]).toBe('第一章')
  })
})
