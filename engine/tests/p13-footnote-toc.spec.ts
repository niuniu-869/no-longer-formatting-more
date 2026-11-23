// P13 回归（只用合成文字；浏览器和字体目录由 NLFM_FONTS 提供）：
// 第 3 类：脚注序号和文字之间的距离取 0（档案里分隔符的单位排版器认不出来时就是 0），序号按自己的字号紧贴着文字排，
//   文字核对要认得出序号到哪为止（字号不同），整本文字对得上；以前整行没剥序号，脚注对不上，正文核对报不一致。
// 第 5 类：档案里目录第一条的位置在目录标题上面时，引擎按真实原因报“目录的几何数值不成立”，不再一律说“多半是字体问题”。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { fontTableFromDir } from '../src/fonts.ts'
import type { Block, Doc, Inline } from '../src/model.ts'
import type { Profile } from '../src/profile.ts'
import { genericCn } from '../src/profiles/index.ts'
import { typeset } from '../src/render/index.ts'

const FONTS = process.env.NLFM_FONTS
const text = (s: string): Inline => ({ t: 'text', text: s })
const foot = (note: string): Inline => ({ t: 'fnref', note })
const body = (n: number) => '合成正文用于脚注序号核对，序号和脚注文字之间不留距离。'.repeat(n)

function doc(): Doc {
  const blocks: Block[] = [
    { kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [text('合成章')] },
    { kind: 'paragraph', id: 'p1', role: 'body', content: [text(body(6)), foot('n1'), text(body(2))] },
    { kind: 'paragraph', id: 'p2', role: 'body', content: [text(body(3)), foot('n2')] },
  ]
  return {
    version: 1,
    meta: { title: '合成测试' },
    parts: [
      { kind: 'toc', id: 'toc', blocks: [{ kind: 'heading', id: 'toc-h', level: 1, content: [text('目录')] }], footnotes: [] },
      { kind: 'chapter', id: 'ch1', blocks, footnotes: [{ id: 'n1', content: [text('本文所称合成脚注一，用来核对序号。')] }, { id: 'n2', content: [text('合成脚注二。')] }] },
    ],
  }
}

const dirs: string[] = []
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p13-')); dirs.push(d); return d }

describe.skipIf(!FONTS)('P13：脚注序号紧贴文字、目录几何不成立', () => {
  it('第 3 类：序号和文字之间的距离是 0（分隔符单位认不出来），序号字号和脚注字号不同，文字核对照样对得上', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const p: Profile = structuredClone(genericCn)
    const sep = p.items.find((it) => it.part === '脚注' && it.prop === '分隔符')!
    // 开发集一所学校的写法：“序号与脚注内容之间空1个半角字符”被拆成 1 个（单位“个”排版器不认，距离按 0 排）
    Object.assign(sep, { value: 1, unit: '个' })
    const r = await typeset(doc(), p, { fonts, workDir: tmp() })
    expect(r.text.unmatched).toEqual([])
    expect(r.text.missing).toEqual([])
    expect(r.text.same).toBe(true)
  }, 180_000)

  it('第 5 类：目录第一条的位置在目录标题上面，报“目录的几何数值不成立”和两项的距离，不说字体问题', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const p: Profile = structuredClone(genericCn)
    const h1 = p.items.find((it) => it.part === '一级标题' && it.prop === '位置' && !it.slot && !it.pair)!
    const toc = p.items.find((it) => it.part === '目录' && it.prop === '位置' && !it.slot && !it.pair)!
    toc.value = (h1.value as number) - 10
    let msg = ''
    try {
      await typeset(doc(), p, { fonts, workDir: tmp() })
    } catch (err) {
      msg = err instanceof Error ? err.message : String(err)
    }
    expect(msg).toMatch(/目录的几何数值不成立/)
    expect(msg).toMatch(/-10 磅/)
    expect(msg).not.toMatch(/字体问题/)
  }, 180_000)
})
