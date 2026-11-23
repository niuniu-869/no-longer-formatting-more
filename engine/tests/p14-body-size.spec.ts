// P14（A1 盲审）：自查把平排的引用标注当成正文字号。档案写引用标注平排、小五号（generic-cn 的 cite.position inline、cite.size 9 磅）时，
// “[1]”“[3,4]”按 9 磅排在正文行里、不是上标，检查器以前把这几段算进正文字号，8 所学校的 正文/字号 都报“没过”（量到 9）。
// 现在正文、摘要、附录里带方括号的引用编号不算这一部位的字号（字号由 引用标注/字号 管）；正文里真有 9 磅的字照样报不符。
// 排一份合成小文档（自己的文字），要 NLFM_FONTS，没有就跳过。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { checkPdf } from '../src/check/index.ts'
import { fontTableFromDir } from '../src/fonts.ts'
import type { Doc, Inline } from '../src/model.ts'
import type { Profile } from '../src/profile.ts'
import { genericCn } from '../src/profiles/index.ts'
import { typeset } from '../src/render/index.ts'
import { skipTitle } from './helpers/skip.ts'

const FONTS = process.env.NLFM_FONTS
const text = (s: string): Inline => ({ t: 'text', text: s })
const cite = (s: string): Inline => ({ t: 'cite', text: s })
const sentence = '这是合成的正文，用来核对正文字号和引用标注'

function doc(): Doc {
  const para = (id: string, n: number): Doc['parts'][number]['blocks'][number] => ({
    kind: 'paragraph', id, role: 'body',
    content: [text(sentence.repeat(3)), cite(`[${n}]`), text(`。${sentence.repeat(4)}`), cite(`[${n},${n + 1}]`), text(`。${sentence.repeat(2)}`), cite(`[${n}-${n + 2}]`), text('。')],
  })
  return {
    version: 1, meta: { title: '合成论文' },
    parts: [{ kind: 'chapter', id: 'ch1', footnotes: [], blocks: [{ kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [text('合成章')] }, para('p1', 1), para('p2', 4), para('p3', 7)] }],
  }
}

const dirs: string[] = []
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p14-size-')); dirs.push(d); return d }
const bodySize = (r: Awaited<ReturnType<typeof checkPdf>>) => r.items.find((x) => x.id === 'body.size')!

describe.skipIf(!FONTS)(skipTitle('正文字号不算平排的引用标注', { NLFM_FONTS: FONTS }), () => {
  it('引用标注平排、9 磅：正文字号照样通过，引用的那几段不算样本', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const p: Profile = structuredClone(genericCn)
    expect(p.items.find((it) => it.id === 'cite.position')?.value).toBe('inline')
    const r = await typeset(doc(), p, { fonts, workDir: tmp() })
    // 排出来的引用确实是 9 磅、平排的（这正是以前误报的情形）
    const { extractLines } = await import('../src/measure/index.ts')
    const runs = (await extractLines(r.pdf)).flatMap((pg) => pg.lines.flatMap((l) => l.runs))
    const cites = runs.filter((x) => /^\[[\d,-]+\]$/.test(x.text.trim()))
    expect(cites.length).toBeGreaterThan(0)
    expect(cites.every((x) => Math.abs(x.size - 9) < 0.1 && !x.script)).toBe(true)
    const rep = await checkPdf(r.pdf, p, { map: r.map })
    expect(bodySize(rep).status).toBe('pass')
  }, 240_000)

  it('反例：正文里真有一段 9 磅的字，正文字号报不符', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const p: Profile = { ...structuredClone(genericCn), css: '.p-body[data-id="p2"]{font-size:90px}' }
    const r = await typeset(doc(), p, { fonts, workDir: tmp() })
    const rep = await checkPdf(r.pdf, p, { map: r.map })
    const s = bodySize(rep)
    expect(s.status).toBe('fail')
    expect(s.measured).toBeCloseTo(9, 1)
    expect(s.failed ?? 0).toBeGreaterThanOrEqual(2)
  }, 240_000)
})
