// 规则贴标签：样例论文上对标准答案（有把握的部分正确率 ≥ 98%），列出混淆表和待定比例；
// 规则标签 + 标准答案补齐待定后装配成功，Doc 的文字和读入的一致。另有各条规则的小例子。

import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { ingestDocx } from '../src/ingest/docx.ts'
import { labelBlocks } from '../src/ingest/label.ts'
import { ingestMarkdown } from '../src/ingest/markdown.ts'
import { assemble, type Inline, isRole, type RawBlock, ROLES } from '../src/model.ts'
import { type Answer, checkAssembled, complete, confusionText, score } from './helpers/ingest-check.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../fixtures/sample')
const load = (f: string): Answer[] => JSON.parse(fs.readFileSync(path.join(SAMPLE, f), 'utf8'))

for (const [kind, read] of [
  ['docx', () => ingestDocx(path.join(SAMPLE, 'sample.docx'))],
  ['md', () => ingestMarkdown(path.join(SAMPLE, 'sample.md'))],
] as const) {
  describe(`样例论文（${kind}）`, () => {
    const raw = read().blocks
    const answer = load(`answer-${kind}.json`)
    const r = labelBlocks(raw)

    it('标准答案的角色都在取值表里，和原始块一一对应', () => {
      expect(answer.length).toBe(raw.length)
      for (const a of answer) expect(isRole(a.role), a.role).toBe(true)
    })

    it('有把握的和待定的恰好覆盖每个块一次；待定的有候选和原因', () => {
      const ids = [...Object.keys(r.sure), ...r.pending.map((p) => p.id)]
      expect(ids.sort()).toEqual(raw.map((b) => b.id).sort())
      for (const p of r.pending) {
        expect(p.candidates.length).toBeGreaterThan(0)
        for (const c of p.candidates) expect(isRole(c)).toBe(true)
        expect(p.why).toBeTruthy()
      }
      for (const id of Object.keys(r.sure)) expect(r.why[id]).toBeTruthy()
    })

    it('有把握的部分正确率不低于 98%', () => {
      const s = score(raw, answer, r)
      console.log(
        `[${kind}] 共 ${s.total} 块：有把握 ${s.sure}（对 ${s.right}，错 ${s.wrong.length}，正确率 ${(s.accuracy * 100).toFixed(1)}%），待定 ${s.pending}（${((s.pending / s.total) * 100).toFixed(1)}%）\n` +
          `混淆表（标准答案 → 规则给的）：\n${confusionText(s.confusion)}` +
          (s.wrong.length ? `\n贴错的：\n${s.wrong.map((w) => `  ${w.id} ${w.want} → ${w.got}（${w.why}）${w.text}`).join('\n')}` : ''),
      )
      expect(s.accuracy).toBeGreaterThanOrEqual(0.98)
      expect(s.pending / s.total).toBeLessThan(0.1)
    })

    it('规则标签加上标准答案补齐待定之后装配成功，Doc 的文字和读入的一致', () => {
      const answerOf = new Map(raw.map((b, i) => [b.id, answer[i]!.role]))
      const labels = complete(r, (id) => answerOf.get(id)!)
      const doc = assemble(raw, labels)
      expect(checkAssembled(raw, labels, doc)).toEqual([])
      expect(doc.parts.map((p) => p.kind)).toEqual(['cover', 'declaration', 'declaration', 'abstract-zh', 'abstract-en', 'toc', 'chapter', 'chapter', 'chapter', 'references', 'acknowledgements'])
      // 只用标准答案装配，结果一样（规则有把握的部分没有错）
      const all = Object.fromEntries(raw.map((b, i) => [b.id, answer[i]!.role]))
      expect(assemble(raw, all)).toEqual(doc)
    })
  })
}

// ---------------------------------------------------------------- 各条规则

let seq = 0
const P = (text: string, clues: RawBlock['clues'] = {}, content?: Inline[]): RawBlock => ({ id: `x${++seq}`, content: content ?? [{ t: 'text', text }], clues: { shape: 'paragraph', ...clues } })
const T = (): RawBlock => ({ id: `x${++seq}`, content: [], clues: { shape: 'table' }, table: { rows: [[{ content: [{ t: 'text', text: 'a' }] }]] } })
const I = (): RawBlock => ({ id: `x${++seq}`, content: [], clues: { shape: 'image' }, image: { src: 'a.png' } })
const BODY = '这是一段足够长的正文，用来让规则知道正文用的是几号字，里面没有任何标题的特征，读起来像论文的正文。'
const label = (blocks: RawBlock[]) => {
  const r = labelBlocks(blocks)
  return blocks.map((b) => r.sure[b.id] ?? `?${r.pending.find((p) => p.id === b.id)!.candidates.join('|')}`)
}

describe('规则', () => {
  it('部分的标题：中间有空格也认；“附录”之后的“附录 A”是一级标题；成句的不算', () => {
    const bs = [P('摘　要', { align: 'center', bold: true }), P(BODY), P('目 录'), P('致　谢'), P(BODY), P('附录'), P('附录 A 调查问卷', { bold: true }), P('附录A列出了问卷全文。')]
    expect(label(bs)).toEqual(['abstract-title', 'body', 'toc-title', 'acknowledgements-title', 'body', 'appendix-title', 'heading1', 'body'])
  })

  it('标题：编号和样式一致才有把握；不一致、或者只有编号没有任何强调的，待定', () => {
    const z = { size: 12 }
    const bs = [
      P('第一章 绪论', { style: 'heading 1', outline: 1, size: 16 }),
      P(BODY, z),
      P('1.1 背景', { style: 'heading 2', outline: 2 }),
      P('1.1.1 甲', { style: 'heading 2', outline: 2 }),
      P('1.2 乙', { bold: true, size: 14 }),
      P('1.2.1 丙', { ...z }),
      P('研究框架', { style: 'heading 3', outline: 3 }),
      P('（一）投入', { bold: true, ...z }),
      P('小结', { bold: true, size: 16, align: 'center' }),
      P(`1.3 ${BODY}`, z),
    ]
    expect(label(bs)).toEqual([
      'heading1',
      'body',
      'heading2',
      '?heading3|heading2',
      'heading2',
      '?heading3|body|list-item',
      'heading3',
      expect.stringMatching(/^\?heading.*list-item\|body$/),
      expect.stringMatching(/^\?heading1/),
      'body',
    ])
  })

  it('表名、单位、资料来源、表注：紧挨着表格才算；两表之间的表名归后一张；表名在表下方也认', () => {
    const bs = [P('第一章 绪论', { style: 'heading 1' }), P(BODY), P('表 1.1 甲'), P('单位：元'), T(), P('资料来源：编的。'), P('注：编的。'), P('表 1.2 乙'), T(), P('表 1.3 丙'), T(), P('表 1.4 已有表名的表下面又一个表名'), P(BODY), T(), P('表 1.5 下方的表名'), P('表 1.5 的结果显示，规则不应该把这句当成表名，因为它是一句完整的话。')]
    expect(label(bs)).toEqual(['heading1', 'body', 'table-caption', 'table-unit', 'table', 'table-source', 'table-note', 'table-caption', 'table', 'table-caption', 'table', '?table-caption|body', 'body', 'table', 'table-caption', 'body'])
  })

  it('图名在图前或图后都认；资料来源跟在图名后面也算图的；不挨着图的图名待定', () => {
    const bs = [P('第一章 绪论', { style: 'heading 1' }), P(BODY), I(), P('图 2.1 技术路线'), P('资料来源：作者绘制。'), P('图 2.2 甲'), I(), P(BODY), P('图 2.3 孤零零的图名', { align: 'center' })]
    expect(label(bs)).toEqual(['heading1', 'body', 'figure', 'figure-caption', 'figure-source', 'figure-caption', 'figure', 'body', '?figure-caption|body'])
  })

  it('脚注按脚注标记认；关键词；目录条目（域或页码结尾）；参考文献；致谢的署名', () => {
    const fn = P('脚注的内容。')
    const bs = [
      P('摘要'),
      P('正文', {}, [{ t: 'text', text: BODY }, { t: 'fnref', note: fn.id }]),
      fn,
      P('关键词：甲；乙'),
      P('Abstract'),
      P('Key words: a; b'),
      P('目录'),
      P('第一章 绪论 ………… 1'),
      P('1.1 背景\t3'),
      P('第一章 绪论', { style: 'heading 1' }),
      P(BODY),
      P('参考文献'),
      P('[1] 某某. 题名[J]. 刊名, 2020.'),
      P('题名不规范的一条文献', { numbering: '[2]' }),
      P('致谢'),
      P(BODY),
      P('某某', { align: 'right' }),
      P('二〇二六年五月'),
    ]
    expect(label(bs)).toEqual([
      'abstract-title', 'body', 'footnote', 'keywords', 'abstract-en-title', 'keywords-en', 'toc-title', 'toc-entry', 'toc-entry',
      'heading1', 'body', 'references-title', 'ref-entry', 'ref-entry', 'acknowledgements-title', 'body', 'signature', 'signature',
    ])
  })

  it('封面和声明：第一个部分标题之前是封面；声明里的签名行；自动编号的段落是列表项', () => {
    const bs = [P('某某大学'), P('硕士学位论文'), P('学位论文原创性声明', { bold: true, align: 'center' }), P(BODY), P('声明人（签名）：'), P('年　月　日'), P('第一章 绪论', { style: 'heading 1' }), P('第一项；', { numbering: '（1）' }), P('第二项。', { numbering: '（2）' })]
    expect(label(bs)).toEqual(['cover', 'cover', 'declaration-title', 'body', 'signature', 'signature', 'heading1', 'list-item', 'list-item'])
  })

  it('没有封面和摘要、直接从“1 引言”（标题 1 样式）开始的文档：不会整篇当成封面', () => {
    const bs = [P('1 引言', { style: 'heading 1', outline: 1 }), P(BODY), P('1.1 背景', { style: 'heading 2', outline: 2 }), P(BODY)]
    expect(label(bs)).toEqual(['heading1', 'body', 'heading2', 'body'])
    // 开头就是成句的长段落（前面没有封面栏目、日期、表格、图片）：没有封面，按正文认（任务 E2：不是论文的文档不往封面里套）
    expect(label([P(BODY.repeat(2)), P('第一章 绪论', { style: 'heading 1' })])).toEqual(['body', 'heading1'])
  })

  it('结构决定的不看文字：表格、图片、公式', () => {
    const eq: RawBlock = { id: 'eq', content: [{ t: 'text', text: 'E=mc2' }], clues: { shape: 'equation' }, math: {} }
    const r = labelBlocks([T(), I(), eq])
    expect(Object.values(r.sure)).toEqual(['table', 'figure', 'equation'])
  })

  it('角色都在取值表里', () => {
    const r = labelBlocks([P('标题', { bold: true, size: 20, align: 'center' }), P(BODY)])
    for (const v of [...Object.values(r.sure), ...r.pending.flatMap((p) => p.candidates)]) expect(Object.hasOwn(ROLES, v)).toBe(true)
  })
})
