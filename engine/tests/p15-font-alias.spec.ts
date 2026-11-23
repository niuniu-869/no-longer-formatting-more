// P15 续回归：自定义样式、固定页（封面、声明页）的版面用真实字体名（FangSong、宋体、Times New Roman……）时，指向字体表里的本地字体。
// 以前只有排版器自己用到的字体有别名，固定页一个都没有：子 agent 写的封面样式“font-family: "Times New Roman", "FangSong"”让浏览器拿了
// 系统字体，整份嵌成 Type3，文字层取出来是康熙部首（“⽰例⼤学”），交付前核对没过、整篇失败。
// 第二个用例要设 NLFM_FONTS，否则跳过。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { FONT_ALIASES, type FontTable, fontTableFromDir } from '../src/fonts.ts'
import { assemble } from '../src/model.ts'
import { ingestFile } from '../src/ingest/index.ts'
import { BUILTIN_PROFILES } from '../src/profiles/index.ts'
import { typeset } from '../src/render/index.ts'
import { aliasFaces } from '../src/render/glyphs.ts'

const FONTS = process.env.NLFM_FONTS
const SAMPLE = path.resolve(import.meta.dirname, '../fixtures/sample')

describe('字体表里每个字体的真实名字都有 @font-face', () => {
  it('中文字体全范围、西文字体只管西文字符；已有别名的不重复', () => {
    const table = { 仿宋: { regular: '/x/FangSong.ttf' }, 'Times New Roman': { regular: '/x/TNR.ttf', bold: '/x/TNRB.ttf' } } as unknown as FontTable
    // 读不出字体文件时当“什么字都有”：两个都按中文字体算，全范围
    const css = aliasFaces(table, FONT_ALIASES, 'U+0020-007E')
    expect(css).toContain('font-family:"FangSong"')
    expect(css).toContain('font-family:"仿宋"')
    expect(css).toContain('font-family:"Times New Roman"')
    expect(css.match(/TNRB\.ttf/g)?.length).toBe(FONT_ALIASES['Times New Roman']!.length)
    const skipped = aliasFaces(table, FONT_ALIASES, 'U+0020-007E', new Set(['FangSong']))
    expect(skipped).not.toContain('font-family:"FangSong"')
    expect(skipped).toContain('font-family:"仿宋"')
  })
  it.skipIf(!FONTS)('西文字体（没有汉字）带 unicode-range', () => {
    const table = fontTableFromDir(FONTS!)
    const css = aliasFaces(table, FONT_ALIASES, 'U+0020-007E')
    const tnr = css.split('\n').find((l) => l.includes('font-family:"Times New Roman"'))!
    expect(tnr).toContain('unicode-range:U+0020-007E')
    const song = css.split('\n').find((l) => l.includes('font-family:"SimSun"'))!
    expect(song).not.toContain('unicode-range')
  })
})

describe.skipIf(!FONTS)('封面样式用真实字体名：文字层是普通汉字，字体嵌的是字体表里的', () => {
  it('“.fx, .fx * { font-family: "Times New Roman", "FangSong" }”：封面页没有 Type3、没有康熙部首，用的是仿宋', async () => {
    const raw = ingestFile(path.join(SAMPLE, 'sample.docx'), {}).blocks
    const a: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
    const doc = assemble(raw, Object.fromEntries(raw.map((b, i) => [b.id, a[i]!.role])) as never, {})
    const profile = { ...structuredClone(BUILTIN_PROFILES['generic-cn']!), css: '.fx,\n.fx * {\n  font-family: "Times New Roman", "FangSong", "仿宋" !important;\n}' }
    const r = await typeset(doc, profile as never, { fonts: fontTableFromDir(FONTS!) })
    const cover = (r.pageTable as { page: number; group?: string; blank?: boolean }[]).filter((p) => p.group === 'cover' && !p.blank).map((p) => p.page)
    expect(cover.length).toBeGreaterThan(0)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-alias-'))
    try {
      const file = path.join(dir, 'a.pdf')
      fs.writeFileSync(file, r.pdf)
      const range = `${cover[0]}-${cover.at(-1)}`
      const st = execFileSync('mutool', ['draw', '-F', 'stext', '-o', '-', file, range], { encoding: 'utf8', maxBuffer: 1 << 28 })
      const fonts = new Set([...st.matchAll(/<font name="([^"]+)"/g)].map((m) => m[1]!))
      // 系统字体不出现（加粗的中文字体没有粗体字库时浏览器合成粗体，嵌成 Type3，取出来的字照样是普通汉字，下面查）
      expect([...fonts].filter((f) => /Liberation|Noto|DejaVu|WenQuanYi|Droid/i.test(f))).toEqual([])
      expect([...fonts].some((f) => /FangSong/i.test(f))).toBe(true)
      const txt = execFileSync('mutool', ['draw', '-F', 'txt', '-o', '-', file, range], { encoding: 'utf8' })
      expect([...txt].filter((c) => /[⺀-⿟]/.test(c))).toEqual([])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }, 180_000)
})
