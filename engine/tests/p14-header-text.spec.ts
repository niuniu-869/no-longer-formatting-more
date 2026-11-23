// P14（A1 盲审）：页眉里的固定文字。格式项 页眉/内容 写 `odd:甲,even:乙`，甲乙取 part、title、none、text:固定文字。
// 以前 PDF 排版和 Word 导出都只认 part/title/none：不带 slot 的那条写了 text: 就整条认不出、奇偶页都排部分标题（四所学校的
// “××大学硕士学位论文”没排出来）。现在两边共用 render/page/style.ts 的 parseHeaderContent。
// 前半不开浏览器；后半排一份合成小文档（自己的文字），要 NLFM_FONTS，没有就跳过。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { exportDocx } from '../src/export/index.ts'
import { planWord } from '../src/export/styles.ts'
import { fontTableFromDir } from '../src/fonts.ts'
import { readZip } from '../src/ingest/zip.ts'
import type { Block, Doc, Inline } from '../src/model.ts'
import type { Profile } from '../src/profile.ts'
import { genericCn } from '../src/profiles/index.ts'
import { typeset } from '../src/render/index.ts'
import { parseHeaderContent, resolveFurniture } from '../src/render/page/style.ts'
import { skipTitle } from './helpers/skip.ts'

const FONTS = process.env.NLFM_FONTS
const FIXED = '合成大学硕（博）士学位论文'
const text = (s: string): Inline => ({ t: 'text', text: s })

function withHeader(value: string): Profile {
  const p: Profile = structuredClone(genericCn)
  p.items.find((it) => it.part === '页眉' && it.prop === '内容' && !it.slot)!.value = value
  return p
}

function doc(): Doc {
  const para = (id: string): Block => ({ kind: 'paragraph', id, role: 'body', content: [text('这是一段合成的正文，用来把一章排满几页，核对奇偶页的页眉。'.repeat(12))] })
  const chapter = (n: number, title: string): Doc['parts'][number] => ({
    kind: 'chapter', id: `ch${n}`, footnotes: [],
    blocks: [{ kind: 'heading', id: `h${n}`, level: 1, label: `第${'一二'[n - 1]}章`, content: [text(title)] }, ...Array.from({ length: 8 }, (_, i) => para(`p${n}-${i}`))],
  })
  return { version: 1, meta: { title: '合成论文题目' }, parts: [chapter(1, '合成第一章'), chapter(2, '合成第二章')] }
}

function headerXml(docx: Uint8Array): string[] {
  const zip = readZip(docx)
  return [...zip.entries()].filter(([name]) => /^word\/header\d*\.xml$/.test(name)).map(([, e]) => e.read().toString("utf8"))
}

describe('页眉固定文字：解析（不开浏览器）', () => {
  it('不带 slot 的 页眉/内容 认 text:，奇偶页分开', () => {
    expect(parseHeaderContent(`odd:text:${FIXED},even:part`)).toEqual({ odd: { text: FIXED }, even: 'part' })
    const { furniture, warnings } = resolveFurniture(withHeader(`odd:text:${FIXED},even:part`))
    expect(warnings.filter((w) => /页眉内容/.test(w))).toEqual([])
    expect(furniture.header!.odd).toEqual({ text: FIXED })
    expect(furniture.header!.even).toBe('part')
    expect(furniture.header!.pieces.center).toEqual({ odd: { text: FIXED }, even: 'part' })
  })

  it('认不出的写法照旧按部分标题排，但报出来', () => {
    const { furniture, warnings } = resolveFurniture(withHeader('学校名称加学位论文'))
    expect(furniture.header!.pieces.center).toEqual({ odd: 'part', even: 'part' })
    expect(warnings.some((w) => /页眉内容写法认不出：“学校名称加学位论文”.*按部分标题排/.test(w))).toBe(true)
  })

  it('Word：导出计划和 header*.xml 里是固定文字（奇偶页不同时开奇偶页不同）', () => {
    const p = withHeader(`odd:text:${FIXED},even:part`)
    const plan = planWord(p, doc())
    expect(plan.header).toMatchObject({ odd: { text: FIXED }, even: 'part' })
    expect(plan.warnings.filter((w) => /页眉内容/.test(w))).toEqual([])
    const out = exportDocx(doc(), p)
    const headers = headerXml(out.docx)
    expect(headers.some((x) => x.includes(FIXED))).toBe(true)
    expect(headers.some((x) => x.includes('STYLEREF'))).toBe(true)
    const settings = readZip(out.docx).get("word/settings.xml")!.read().toString("utf8")
    expect(settings).toContain('evenAndOddHeaders')
    // 奇偶页一样的固定文字：每节一份页眉，不开奇偶页不同
    const same = exportDocx(doc(), withHeader(`text:${FIXED}`))
    expect(headerXml(same.docx).every((x) => x.includes(FIXED))).toBe(true)
    expect(readZip(same.docx).get("word/settings.xml")!.read().toString("utf8")).not.toContain('evenAndOddHeaders')
  })
})

const dirs: string[] = []
afterAll(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }) })
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p14-header-')); dirs.push(d); return d }

describe.skipIf(!FONTS)(skipTitle('页眉固定文字：排整本（合成文字）', { NLFM_FONTS: FONTS }), () => {
  it('PDF：奇数页页眉是固定文字（原样、不截断），偶数页是章名', async () => {
    const fonts = fontTableFromDir(FONTS!)
    const r = await typeset(doc(), withHeader(`odd:text:${FIXED},even:part`), { fonts, workDir: tmp() })
    expect(r.warnings.filter((w) => /页眉内容/.test(w))).toEqual([])
    const main = r.pageTable.filter((p) => p.group === 'main' && !p.blank && p.number)
    expect(main.length).toBeGreaterThanOrEqual(4)
    for (const p of main) {
      const odd = Number(p.number) % 2 === 1
      if (odd) expect(p.header, `第 ${p.page} 页`).toBe(FIXED)
      else expect(p.header, `第 ${p.page} 页`).toMatch(/合成第[一二]章/)
    }
    // 量具读回来的页眉那一行也是这几个字（不是只记在页表里）
    const { extractLines } = await import('../src/measure/index.ts')
    const pages = await extractLines(r.pdf)
    const oddPage = main.find((p) => Number(p.number) % 2 === 1)!
    const top = pages[oddPage.page - 1]!.lines.filter((l) => l.baseline < 70).map((l) => l.text.replace(/\s+/g, ''))
    expect(top).toContain(FIXED)
  }, 240_000)
})
