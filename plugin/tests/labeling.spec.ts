// 第二轮“认结构”的拆法、输入、校验：用引擎真实读入的合成样例论文（不调模型）。
import { assertObjectJsonSchema } from '@deepseek-ai/dsh-tools'
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type LabelResult, type RawBlock } from '../src/engine.ts'
import { checkSection, clueLine, disagreements, excerpt, idsInProblems, reworkPrompt, type Section, sectionPrompt, sectionSchema, splitSections } from '../src/labeling.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
let e: Engine
let raw: RawBlock[]
let rules: LabelResult
let sections: Section[]
let answer: Map<string, string>

beforeAll(async () => {
  e = await engine()
  raw = e.ingestFile(path.join(SAMPLE, 'sample.docx'), {}).blocks
  rules = e.labelBlocks(raw)
  sections = splitSections(raw, rules)
  const a: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
  answer = new Map(raw.map((b, i) => [b.id, a[i]!.role]))
})

describe('拆成几段（写死在代码里）', () => {
  it('合成样例论文分成 8 段：封面和声明、摘要、目录、三章、参考文献、致谢；每块恰好在一段里，顺序不变', () => {
    expect(sections.map((s) => s.title)).toEqual(['封面和声明', '摘要', '目录', '第一章 绪论', '第二章 文献综述与理论基础', '第三章 案例分析与实证检验', '参考文献', '致谢'])
    expect(sections.flatMap((s) => s.blocks)).toEqual(raw.map((b) => b.id))
  })
  it('段的边界和标准答案里开启部分的角色一致（每章一段，两份声明并进封面那段，中英文摘要并成一段）', () => {
    const starts = sections.map((s) => answer.get(s.blocks[0]!))
    expect(starts).toEqual(['cover', 'abstract-title', 'toc-title', 'heading1', 'heading1', 'heading1', 'references-title', 'acknowledgements-title'])
  })
})

describe('给子 agent 的输入', () => {
  it('每块一行：id、线索、文字开头（截断，不给全文）；规则有把握的写建议，拿不准的写候选和原因', () => {
    const s = sections.find((x) => x.title.startsWith('第三章'))!
    const p = sectionPrompt({ section: s, blocks: new Map(raw.map((b) => [b.id, b])), rules, roles: e.ROLES, of: { index: 6, total: sections.length, titles: sections.map((x) => x.title) } })
    for (const id of s.blocks) expect(p).toContain(`\n${id}｜`)
    expect(p).toContain('规则拿不准：可能是 heading4、heading3、heading2')
    expect(p).toContain('规则：heading2（有把握')
    expect(p).toContain('structured_output')
    expect(p).not.toContain('填进 title') // 只有封面那段要交题目
    // 长段落只给开头
    const long = raw.find((b) => s.blocks.includes(b.id) && excerpt(b, 10_000).length > 100)!
    expect(p).not.toContain(excerpt(long, 10_000))
    expect(excerpt(long)).toMatch(/…（共 \d+ 字）$/)
  })
  it('表格、图片的线索写形状和大小', () => {
    const t = raw.find((b) => b.table)!
    expect(clueLine(t)).toMatch(/^表格 \d+ 行×\d+ 列/)
    expect(clueLine(raw.find((b) => b.image)!)).toMatch(/^图片 \d+×\d+ 磅/)
  })
  it('schema 在 dsh-tools 的子集里；id 只能是这一段的块，角色只能是角色表里的键；封面那段多一个 title', () => {
    for (const s of sections) {
      const schema = sectionSchema(s, e.ROLE_KEYS)
      expect(() => assertObjectJsonSchema(schema)).not.toThrow()
      const item = (schema.properties as { labels: { items: { properties: { id: { enum: string[] }; role: { enum: string[] } } } } }).labels.items.properties
      expect(item.id.enum).toEqual(s.blocks)
      expect(item.role.enum).toEqual(e.ROLE_KEYS)
      expect('title' in (schema.properties as object)).toBe(s.kind === 'cover')
    }
  })
})

describe('代码校验', () => {
  const s = (): Section => sections[3]!
  const full = () => s().blocks.map((id) => ({ id, role: answer.get(id)! }))
  it('交齐了就合格', () => {
    const c = checkSection(s(), { labels: full() }, e.isRole)
    expect(c.problems).toEqual([])
    expect(Object.keys(c.labels)).toEqual(s().blocks)
  })
  it('缺块、多出别段的块、重复、角色不在表里，各说一句', () => {
    const list = full()
    const c = checkSection(s(), { labels: [...list.slice(1), list[2]!, { id: 'b1', role: 'cover' }, { id: list[0]!.id, role: '大标题' }] }, e.isRole)
    expect(c.problems).toHaveLength(3)
    expect(c.problems.join('\n')).toMatch(/不是这一段的块：b1/)
    expect(c.problems.join('\n')).toMatch(/给了不止一次/)
    expect(c.problems.join('\n')).toMatch(/不在角色表里：.*大标题/)
    expect(checkSection(s(), { labels: list.slice(0, -1) }, e.isRole).problems[0]).toMatch(/没有角色/)
    expect(checkSection(s(), null, e.isRole).problems).toEqual(['没有交结果（labels 不是数组）'])
  })
  it('分歧：规则有把握、子 agent 给的不一样的块', () => {
    const id = s().blocks.find((x) => rules.sure[x] === 'heading2')!
    const labels = Object.fromEntries(full().map((l) => [l.id, l.id === id ? 'body' : l.role])) as Record<string, never>
    expect(disagreements(labels, rules)).toEqual([{ id, rule: 'heading2', agent: 'body' }])
  })
  it('返工说明带上上次交的、哪里不对、要再看一次的块', () => {
    const p = reworkPrompt('原任务', { b45: 'heading1' }, ['这些块没有角色：b46'], [{ id: 'b50', rule: 'heading2', agent: 'body' }], e.ROLES, ['块 b47（表名）后面紧挨着的不是表格'])
    expect(p).toMatch(/^原任务\n/)
    expect(p).toContain('你上次交的：b45=heading1')
    expect(p).toContain('- 这些块没有角色：b46')
    expect(p).toContain('b50：规则 heading2（二级标题（节）），你 body（正文段落）')
    expect(p).toContain('块 b47（表名）')
  })
  it('装配报错里认出块 id', () => {
    expect(idsInProblems(['块 b23（表名）后面紧挨着的不是表格', '块 b99 没有标签'], new Set(['b23', 'b24']))).toEqual(['b23'])
  })
})
