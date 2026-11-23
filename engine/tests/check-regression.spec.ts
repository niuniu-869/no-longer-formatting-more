// 回归：量测不拆栏、上下标按字号并回所在行（改动之前的语义）时，整本排版能认回目录和正文，
// 只有上标引用加句号的一行、行首是上标的行都按正文主体量。更全的一组在 regress-synthetic.spec.ts。
// 只用合成文字；浏览器和字体目录由 NLFM_FONTS 提供。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkPdf } from '../src/check/index.ts'
import { fontTableFromDir } from '../src/fonts.ts'
import { extractLines } from '../src/measure/index.ts'
import type { Block, Doc, Inline } from '../src/model.ts'

import { typeset } from '../src/render/index.ts'
import { mutoolChars, mutoolRows } from './helpers/mutool.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const FONTS = process.env.NLFM_FONTS

const text = (s: string): Inline => ({ t: 'text', text: s })
const foot = (note: string): Inline => ({ t: 'fnref', note })
const cite = (s: string): Inline => ({ t: 'cite', text: s })
const repeat = (n: number) => '合成正文用于回归量测，只有上标引用和句号的行也不能改变字号或行距。'.repeat(n)

function regressionDoc(): Doc {
  const blocks: Block[] = [
    { kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [text('合成章')] },
    { kind: 'heading', id: 'h2', level: 2, label: '1.1', content: [text('合成节')] },
    { kind: 'paragraph', id: 'p1', role: 'body', content: [text(repeat(15)), cite('[12]'), text('。'), foot('n1')] },
    // 这一段故意只有一个上标引用和句号。
    { kind: 'paragraph', id: 'p2', role: 'body', content: [foot('n2'), text('。')] },
    { kind: 'paragraph', id: 'p3', role: 'body', content: [text(repeat(20))] },
  ]
  return {
    version: 1,
    meta: { title: '合成测试' },
    parts: [
      { kind: 'toc', id: 'toc', blocks: [{ kind: 'heading', id: 'toc-h', level: 1, content: [text('目录')] }], footnotes: [] },
      {
        kind: 'chapter',
        id: 'ch1',
        blocks,
        footnotes: [{ id: 'n1', content: [text('脚注一')] }, { id: 'n2', content: [text('脚注二')] }],
      },
    ],
  }
}

function leadingScriptDoc(): Doc {
  const blocks: Block[] = [
    { kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [text('行首上标回归')] },
    { kind: 'heading', id: 'h2', level: 2, label: '1.1', content: [text('合成节')] },
    { kind: 'paragraph', id: 'lead-a-p', role: 'body', content: [foot('lead-a'), text(repeat(3))] },
    { kind: 'paragraph', id: 'fill', role: 'body', content: [text(repeat(60))] },
    { kind: 'paragraph', id: 'lead-b-p', role: 'body', content: [foot('lead-b'), text(repeat(3))] },
  ]
  return {
    version: 1,
    meta: { title: '行首上标回归' },
    parts: [
      { kind: 'toc', id: 'toc', blocks: [{ kind: 'heading', id: 'toc-h', level: 1, content: [text('目录')] }], footnotes: [] },
      {
        kind: 'chapter',
        id: 'ch1',
        blocks,
        footnotes: [{ id: 'lead-a', content: [text('脚注一')] }, { id: 'lead-b', content: [text('脚注二')] }],
      },
    ],
  }
}

describe.skipIf(!FONTS)('量测默认路径回归', () => {
  it.skipIf(!HAS_BASE)(baseTitle('目录、上标独行、两条同页脚注的文字和检查结果稳定'), async () => {
    const rendered = await typeset(regressionDoc(), BASE, { fonts: fontTableFromDir(FONTS!) })
    expect(rendered.text).toEqual({ same: true, unmatched: [], missing: [], replacements: [] })

    const report = await checkPdf(rendered.pdf, BASE, { map: rendered.map })
    for (const id of ['toc.pitch', 'toc.first', 'body.size', 'body.pitch', 'gap.body-body', 'cite.format', 'cite.size']) {
      expect(report.items.find((x) => x.id === id), id).toMatchObject({ status: 'pass' })
    }
    // 两条脚注都落在同一页：正文里各有一条脚注文字，页面末行位置量一次。
    expect(report.items.find((x) => x.id === 'fn.size')).toMatchObject({ status: 'pass', samples: 2 })
    expect(report.items.find((x) => x.id === 'fn.bottom')).toMatchObject({ status: 'pass', samples: 1 })

    const foreign = await checkPdf(rendered.pdf, BASE)
    for (const id of ['table.unit-size', 'table.unit-align', 'gap.tcap-tunit', 'gap.tunit-table', 'table.rule-divider', 'eq.number', 'gap.body-eq', 'gap.eq-eq', 'gap.eq-body', 'fn.size', 'fn.pitch', 'fn.bottom', 'fn.rule', 'fn.rule-length']) {
      const item = foreign.items.find((x) => x.id === id)!
      expect(item.status, id).not.toBe('fail')
      if (item.status === 'unmeasured') expect(item.why, id).toBeTruthy()
    }
  }, 300_000)

  it('行首上标和正文归为同一视觉行；首行、行距、段距都不被上标污染', async () => {
    const rendered = await typeset(leadingScriptDoc(), BASE, { fonts: fontTableFromDir(FONTS!) })
    expect(rendered.text).toEqual({ same: true, unmatched: [], missing: [], replacements: [] })
    const pages = await extractLines(rendered.pdf)
    const body = pages.flatMap((p) => p.lines.filter((l) => l.runs.some((r) => r.script === 'super') && l.runs.some((r) => !r.script && r.size >= 11)))
    expect(body.length).toBeGreaterThanOrEqual(2)
    for (const line of body) expect(line).toMatchObject({ baseline: expect.any(Number), size: expect.closeTo(12, 0.05) })
    const firstBody = pages.some((p) => {
      const lines = p.lines.filter((l) => l.size >= 11 && l.size <= 13 && l.runs.some((r) => !r.script))
      return lines.length > 0 && body.some((l) => l.page === p.page && Math.abs(l.baseline - Math.min(...lines.map((x) => x.baseline))) <= 0.2)
    })
    expect(firstBody).toBe(true)

    const report = await checkPdf(rendered.pdf, BASE, { map: rendered.map })
    for (const id of ['page.top', 'body.size', 'body.pitch', 'gap.body-body'])
      expect(report.items.find((x) => x.id === id), id).toMatchObject({ status: 'pass' })

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-leading-script-'))
    try {
      const pdf = path.join(dir, 'leading-script.pdf')
      fs.writeFileSync(pdf, rendered.pdf)
      const rows = mutoolRows(mutoolChars(pdf), 11)
      const mu = rows.flat().filter((r) => r.size >= 11)
      for (const line of body) {
        const same = mu.find((r) => Math.abs(r.y - line.baseline) <= 0.2)
        expect(same, `mutool 基线 ${line.baseline}`).toMatchObject({ size: expect.closeTo(12, 0.05) })
        expect(same!.y).toBeCloseTo(line.baseline, 1)
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 300_000)
})
