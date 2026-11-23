// 排版前查缺字（render/glyphs.ts 的 prepareGlyphs）和排不出来的字的文字核对。文字都是自己编的。
// 档案的字体里没有的字：字体表里别的字体、本机已装的字体顶上；哪儿都没有的（符号字体里没转的私用区字）换成占位字，
// 逐字列出（text.unrendered、review），文字核对不一致，但不带出整串“对不上”。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fontTableFromDir, type FontTable } from '../src/fonts.ts'
import type { Doc } from '../src/model.ts'
import { genericCn } from '../src/profiles/index.ts'
import { prepareGlyphs } from '../src/render/glyphs.ts'
import { render, typeset } from '../src/render/index.ts'

import { BASE } from './helpers/base-profile.ts'
const FONTS = process.env.NLFM_FONTS

const doc = (...paras: string[]): Doc => ({
  version: 1,
  meta: {},
  parts: [
    {
      kind: 'chapter',
      id: 'c',
      footnotes: [],
      blocks: [
        { kind: 'heading', id: 'h', level: 1, label: '1', content: [{ t: 'text', text: '合成的标题' }] },
        ...paras.map((text, i) => ({ kind: 'paragraph' as const, id: `p${i + 1}`, role: 'body' as const, content: [{ t: 'text' as const, text }] })),
      ],
    },
  ],
})

describe.skipIf(!FONTS)('排版前查缺字', () => {
  let fonts: FontTable
  let dir: string
  beforeAll(() => {
    fonts = fontTableFromDir(FONTS!)
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-glyphs-'))
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('字体里都有的字：文档和字体表原样不动', () => {
    const d = doc('合成的正文，有 ABC 和 123。')
    const g = prepareGlyphs(d, BASE, fonts, { systemFonts: false })
    expect(g.doc).toBe(d)
    expect(g.fonts).toBe(fonts)
    expect(g.holes).toEqual([])
  })

  it('私用区的字（符号字体里没转的）：不拿别的字体顶，换成占位字，记下块、码位和原稿字体', () => {
    const d = doc('行距 1')
    d.parts[0]!.blocks.push({ kind: 'paragraph', id: 'p2', role: 'body', content: [{ t: 'text', text: '行距 1' }, { t: 'text', text: '', font: 'Wingdings 2' }, { t: 'text', text: '1.5' }] })
    const g = prepareGlyphs(d, BASE, fonts)
    expect(g.holes).toEqual([{ id: 'p2', block: 'p2', char: '', code: 'U+F0CE', font: 'Wingdings 2' }])
    expect(g.placeholder).toBe('〓')
    const p2 = g.doc.parts[0]!.blocks[2]!
    expect('content' in p2 && p2.content).toEqual([{ t: 'text', text: '行距 1' }, { t: 'text', text: '〓', font: 'Wingdings 2' }, { t: 'text', text: '1.5' }])
    // 原文档不改
    expect(JSON.stringify(d)).toContain('')
    expect(g.holeSummary).toContain('U+F0CE（原稿字体 Wingdings 2）')
  })

  it('整本排：排不出来的字逐字列进 text.unrendered 和 review，文字核对不一致，但没有“对不上”的行', async () => {
    const d = doc('前面的正文。', '行距 11.5；后面的字照常。', '再后面的一段正文。')
    const r = await typeset(d, genericCn, { fonts, workDir: dir })
    expect(r.text.same).toBe(false)
    expect(r.text.unmatched).toEqual([])
    expect(r.text.missing).toEqual([])
    expect(r.text.unrendered).toEqual([{ id: 'p2', char: '', code: 'U+F0CE', page: expect.any(Number), how: 'placeholder' }])
    expect(r.review).toContainEqual(expect.objectContaining({ where: '块 p2', what: expect.stringContaining('U+F0CE') }))
    // 成品里是看得见的占位字
    expect(r.pages.flatMap((p) => p.lines.map((l) => l.text)).join('')).toContain('〓')
  })

  it('档案的字体里没有、本机装了的字（✕）：用本机字体顶上，提醒里写字体，文字核对一致', async () => {
    const d = doc('即✕.✕.✕，三级标题。')
    const g = prepareGlyphs(d, genericCn, fonts)
    const sys = Object.entries(g.fonts).filter(([, f]) => f.fallback === 'system')
    if (!sys.length) return // 这台机器上没有带 ✕ 的字体（没有 fc-list 或没装），这一条不测
    expect(g.warnings.join('\n')).toMatch(/用本机已装的 .+顶上：「✕」/)
    const r = await render(d, genericCn, { fonts, workDir: dir })
    expect(r.text).toEqual({ same: true, unmatched: [], missing: [], replacements: [] })
  })
})
