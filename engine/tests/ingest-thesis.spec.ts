// 真实文档：用户论文的 LaTeX 临时转成 docx（系统临时目录，测完删掉），读入、贴标签、装配都能跑通，文字一致。
// 没有标准答案：只输出角色分布、待定比例和待定的原因（不输出论文文字）。要设 NLFM_THESIS_DIR，并且本机有 pandoc。
// 论文文字只在本机处理，不发给任何外部服务。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ingestDocx } from '../src/ingest/docx.ts'
import { labelBlocks } from '../src/ingest/label.ts'
import { checkAssembled, assembleLoose, complete } from './helpers/ingest-check.ts'
import { comparePlain, fldSimpleResults, hasPandoc, imageAlts, pandocPlain } from './helpers/pandoc-text.ts'
import { thesisToDocx } from './helpers/thesis-docx.ts'
import { skipTitle } from './helpers/skip.ts'
import { inlineText, normText, type RawBlock } from '../src/model.ts'

const THESIS = process.env.NLFM_THESIS_DIR

describe.skipIf(!THESIS || !hasPandoc)(skipTitle('用户论文（LaTeX 临时转成 docx）', { NLFM_THESIS_DIR: THESIS, pandoc: hasPandoc }), () => {
  let tmp: string
  let docx: string
  let r: ReturnType<typeof ingestDocx>
  beforeAll(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-thesis-'))
    docx = thesisToDocx(THESIS!, tmp)
    r = ingestDocx(docx, { imageDir: path.join(tmp, 'img') })
  })
  afterAll(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true })
  })
  const blockText = (b: RawBlock) => (b.table ? b.table.rows.flatMap((x) => x.map((c) => inlineText(c.content))).join('') : inlineText(b.content))

  it('读入：全部文字和 pandoc -t plain 一致', () => {
    expect(r.blocks.length).toBeGreaterThan(100)
    const notes = r.blocks.filter((b) => b.id.startsWith('fn'))
    const mine = [...r.blocks.filter((b) => !b.id.startsWith('fn')), ...notes].map(blockText).join('\n')
    const res = comparePlain(mine, pandocPlain(docx), notes.length, fldSimpleResults(docx), imageAlts(docx))
    console.log(`[论文] ${r.blocks.length} 块，${res.minLen} 字；跳过 pandoc 记号 ${JSON.stringify(res.skipped)}；警告：${r.warnings.join('；') || '无'}`)
    // 对不上时只报位置，不把论文文字打到测试输出里
    expect(res.ok, res.mismatch ? `第 ${res.minePos} 字处对不上（共 ${res.minLen} 字）` : '').toBe(true)
  })

  it('样例论文里没有和用户论文相同的片段（去空白后 20 字以上）', () => {
    const K = 20
    const thesis = normText(fs.readdirSync(THESIS!).filter((f) => f.endsWith('.tex')).map((f) => fs.readFileSync(path.join(THESIS!, f), 'utf8')).join(''))
    const grams = new Set<string>()
    for (let i = 0; i + K <= thesis.length; i++) grams.add(thesis.slice(i, i + K))
    const sample = fs.readFileSync(path.resolve(import.meta.dirname, '../fixtures/sample/sample.md'), 'utf8').split(/\n\s*\n/).map(normText)
    const shared = sample.filter((s) => [...Array(Math.max(0, s.length - K + 1)).keys()].some((i) => grams.has(s.slice(i, i + K))))
    expect(shared.length, '样例论文和用户论文有相同的片段').toBe(0)
  })

  it('贴标签、装配都能跑通，Doc 的文字和读入的一致', () => {
    const L = labelBlocks(r.blocks)
    const dist: Record<string, number> = {}
    for (const v of Object.values(L.sure)) dist[v] = (dist[v] ?? 0) + 1
    const reasons: Record<string, number> = {}
    for (const p of L.pending) {
      const k = p.why.replace(/“[^”]*”/g, '“…”').replace(/\d+级/g, 'N级')
      reasons[k] = (reasons[k] ?? 0) + 1
    }
    console.log(
      `[论文] 有把握 ${Object.keys(L.sure).length}，待定 ${L.pending.length}（${((L.pending.length / r.blocks.length) * 100).toFixed(1)}%）\n` +
        `  角色分布：${Object.entries(dist).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join('，')}\n` +
        `  待定的原因：\n${Object.entries(reasons).map(([k, v]) => `    ${v} × ${k}`).join('\n')}`,
    )
    // 没有标准答案：待定的先取第一个候选；装不上的（附属块没挨着表或图）改成正文
    const labels = complete(L, (id) => L.pending.find((p) => p.id === id)!.candidates[0]!)
    const { doc, changed } = assembleLoose(r.blocks, labels)
    console.log(`[论文] 装配：${doc.parts.length} 个部分（${doc.parts.map((p) => p.kind).join('、')}）；为了装上改成正文的 ${changed.length} 块`)
    expect(checkAssembled(r.blocks, labels, doc)).toEqual([])
  })
})
