// P14（编排者统计第三次全跑和 B1 共 22 篇；A1 盲审有两所的“目录”字号、一所的“目录”“摘要”字体）：
// 目录、英文目录、中文摘要、英文摘要、参考文献、致谢、附录这类部分的标题照一级标题排；档案写了 <部位>/字体|西文字体|字号|加粗 slot=title 时，
// Word 导出早就照这几项排（export/styles.ts 的 readLook），PDF 一直照一级标题排。现在 PDF 也用这几项（包一层 line-height 为 0 的 span，
// 基线还是章标题校准好的位置），检查器按同一几项量这几个标题行（check/defaults.ts：slot 为 title 的项量这一部分的标题）。
// 没写这几项时和以前一样。排一份合成小文档（自己的文字），要 NLFM_FONTS，没有就跳过。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { checkPdf } from '../src/check/index.ts'
import { fontTableFromDir, matchesFont } from '../src/fonts.ts'
import { extractLines } from '../src/measure/index.ts'
import type { Doc, Inline } from '../src/model.ts'
import type { FormatItem, Profile } from '../src/profile.ts'
import { genericCn } from '../src/profiles/index.ts'
import { typeset } from '../src/render/index.ts'
import { skipTitle } from './helpers/skip.ts'

const FONTS = process.env.NLFM_FONTS
const text = (s: string): Inline => ({ t: 'text', text: s })

function doc(): Doc {
  const body = (id: string) => ({ kind: 'paragraph' as const, id, role: 'body' as const, content: [text('合成的摘要和正文文字，用来核对部分标题的字体字号。'.repeat(4))] })
  return {
    version: 1, meta: { title: '合成论文' },
    parts: [
      { kind: 'abstract-zh', id: 'abs', footnotes: [], blocks: [{ kind: 'heading', id: 'abs-h', level: 1, content: [text('摘要')] }, body('abs-p')] },
      { kind: 'toc', id: 'toc', footnotes: [], blocks: [{ kind: 'heading', id: 'toc-h', level: 1, content: [text('目录')] }] },
      { kind: 'chapter', id: 'ch1', footnotes: [], blocks: [{ kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [text('合成章')] }, body('p1'), body('p2')] },
    ],
  }
}

const extra: FormatItem[] = [
  { id: 'toc.title-size', part: '目录', prop: '字号', slot: 'title', say: '“目录”二字小二号', value: 18, unit: '磅', source: { kind: 'user' } },
  { id: 'abs.title-font', part: '中文摘要', prop: '字体', slot: 'title', say: '“摘要”二字宋体', value: '宋体', unit: '无', source: { kind: 'user' } },
  { id: 'abs.title-bold', part: '中文摘要', prop: '加粗', slot: 'title', say: '加粗', value: true, unit: '无', source: { kind: 'user' } },
]

const dirs: string[] = []
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p14-title-')); dirs.push(d); return d }

async function titleLines(pdf: Uint8Array) {
  const pages = await extractLines(pdf)
  // 版心里的行（页眉也写部分标题：页眉在 51.5 磅、页码在 790 磅上下，不算）
  const lines = pages.flatMap((p) => p.lines).filter((l) => l.baseline > 80 && l.baseline < 760)
  const find = (t: string) => lines.find((l) => l.text.replace(/\s+/g, '') === t)!
  return { toc: find('目录'), abs: find('摘要'), h1: lines.find((l) => l.text.replace(/\s+/g, '').includes('合成章'))! }
}

describe.skipIf(!FONTS)(skipTitle('部分标题按 slot=title 的项排、按同几项量', { NLFM_FONTS: FONTS }), () => {
  it('写了：目录标题 18 磅，摘要标题宋体加粗；基线不动；检查记通过', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const p: Profile = { ...structuredClone(genericCn), items: [...structuredClone(genericCn.items), ...extra] }
    const r = await typeset(doc(), p, { fonts, workDir: tmp() })
    const plain = await typeset(doc(), structuredClone(genericCn), { fonts, workDir: tmp() })
    const now = await titleLines(r.pdf)
    const before = await titleLines(plain.pdf)
    expect(now.toc.size).toBeCloseTo(18, 1)
    expect(now.toc.baseline).toBeCloseTo(before.toc.baseline, 1)
    expect(matchesFont(now.abs.font, '宋体')).toBe(true)
    expect(now.abs.bold).toBe(true)
    expect(now.abs.baseline).toBeCloseTo(before.abs.baseline, 1)
    // 章标题本身不受影响
    expect(now.h1.size).toBeCloseTo(before.h1.size, 2)
    expect(now.h1.font).toBe(before.h1.font)
    const rep = await checkPdf(r.pdf, p, { map: r.map })
    for (const id of ['toc.title-size', 'abs.title-font', 'abs.title-bold']) expect(rep.items.find((x) => x.id === id)?.status, id).toBe('pass')
  }, 300_000)

  it('没写：目录、摘要标题照一级标题排（和以前一样）', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const r = await typeset(doc(), structuredClone(genericCn), { fonts, workDir: tmp() })
    const t = await titleLines(r.pdf)
    const h1 = genericCn.items.find((it) => it.id === 'h1.size')!
    expect(h1.value).toBe('三号')
    expect(t.toc.size).toBeCloseTo(16, 1)
    expect(t.abs.size).toBeCloseTo(16, 1)
    expect(matchesFont(t.abs.font, '黑体')).toBe(true)
    expect(matchesFont(t.toc.font, '黑体')).toBe(true)
    expect(r.html).not.toContain('nlfm-tf-')
  }, 300_000)
})
