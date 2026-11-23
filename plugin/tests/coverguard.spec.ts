/**
 * 封面、声明页的代码核对（src/coverguard.ts，P14 第 5 项）。
 * - 不用字体的几条：手写的一页 PDF（Helvetica 不嵌入）核字体嵌入（pdffonts 和 mutool 两条路）、页表认不出、同一部分排成两页。
 * - 要 NLFM_FONTS 的几条：真引擎排一份小样，封面、声明用档案的自定义页面（profile.pages）：
 *   照模板排、模板有原稿没有的栏留空 → ok；写死“学校代码：10589”→ 编；去掉 {{author}} → 缺；作者一栏排到纸外 → 出界（也缺）。
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { coverGuard, unembeddedFonts } from '../src/coverguard.ts'
import { type Doc, type Engine, engine, type Profile } from '../src/engine.ts'

const FONTS = process.env.NLFM_FONTS
const has = (cmd: string) => !spawnSync(cmd, ['-v'], { stdio: 'ignore' }).error
const PDFFONTS = has('pdffonts')
const MUTOOL = has('mutool')

let e: Engine
beforeAll(async () => {
  e = await engine()
})
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-coverguard-test-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** 手写的 PDF：每页一行英文，字体 Helvetica 不嵌入。 */
function handPdf(texts: string[]): Uint8Array {
  const objs = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${texts.map((_, i) => `${4 + 2 * i} 0 R`).join(' ')}]/Count ${texts.length}>>`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>']
  texts.forEach((t, i) => {
    const s = `BT /F1 24 Tf 100 700 Td (${t}) Tj ET`
    objs.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + 2 * i} 0 R>>`, `<</Length ${s.length}>>\nstream\n${s}\nendstream`)
  })
  let out = '%PDF-1.4\n'
  const offs: number[] = []
  objs.forEach((o, i) => {
    offs.push(out.length)
    out += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const x = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF\n`
  return new TextEncoder().encode(out)
}

const para = (id: string, text: string) => ({ kind: 'paragraph' as const, id, role: 'body' as const, content: [{ t: 'text' as const, text }] })

describe.skipIf(!PDFFONTS && !MUTOOL)('不用字体：字体嵌入、页表、一份排成两页', () => {
  const doc = { version: 1, meta: { title: 'Thesis Title' }, parts: [{ kind: 'cover', id: 'b1', blocks: [{ ...para('b1', 'Thesis Title'), role: 'cover' }], footnotes: [] }] } as unknown as Doc
  const cover = (page: number, part = '~cover') => ({ page, group: 'cover', blank: false, part, kind: 'cover' })

  it('封面页用了没嵌入的字体：记进 unembedded；字都在、都有出处', async () => {
    const g = await coverGuard(e, { pdf: handPdf(['Thesis Title']), pageTable: [cover(1)], doc, allowedText: '' })
    expect(g.pages).toEqual([1])
    expect(g.missing).toEqual([])
    expect(g.invented).toEqual([])
    expect(g.overflow).toEqual([])
    expect(g.unembedded).toEqual(['Helvetica（第 1 页）'])
    expect(g.ok).toBe(false)
  })

  it.each([...(PDFFONTS ? ['pdffonts' as const] : []), ...(MUTOOL ? ['mutool' as const] : [])])('%s 认得出没嵌入的字体', (tool) => {
    const file = path.join(tmp, `hand-${tool}.pdf`)
    fs.writeFileSync(file, handPdf(['Thesis Title']))
    expect(unembeddedFonts(file, [1], tool)).toEqual({ tool, fonts: [{ page: 1, name: 'Helvetica' }] })
  })

  it('页表认不出：一页也不认，原稿的封面信息都记作缺', async () => {
    const g = await coverGuard(e, { pdf: handPdf(['Thesis Title']), pageTable: undefined, doc, allowedText: '' })
    expect(g.pages).toEqual([])
    expect(g.missing).toEqual(['原稿 b1「Thesis Title」'])
    expect(g.ok).toBe(false)
    expect(g.notes.join('\n')).toMatch(/页表.*认不出/)
  })

  it('同一部分占了两页（一份封面排成了两页）：记进 overflow；空白页不算', async () => {
    const pageTable = [cover(1), cover(2), { ...cover(3), blank: true }]
    const g = await coverGuard(e, { pdf: handPdf(['Thesis', 'Title', '']), pageTable, doc, allowedText: '' })
    expect(g.pages).toEqual([1, 2])
    expect(g.overflow).toEqual(['封面这一组里同一部分（~cover）排成了 2 页（第 1、2 页），一页没排下'])
  })
})

describe.skipIf(!FONTS)('真引擎排的封面、声明（要 NLFM_FONTS）', () => {
  // 原稿封面：题目、作者、导师三项信息，“学号：”只有栏目名没有值（不算信息）
  const doc = {
    version: 1,
    meta: { title: '城市社区图书馆借阅服务效率研究', author: '示例作者', advisor: '示例导师　教授' },
    metaFrom: { author: 'b2', advisor: 'b3' },
    parts: [
      { kind: 'cover', id: 'b1', blocks: [para('b1', '城市社区图书馆借阅服务效率研究'), para('b2', '作者姓名：示例作者'), para('b3', '指导教师：示例导师　教授'), para('b4', '学号：')].map((b) => ({ ...b, role: 'cover' })), footnotes: [] },
      { kind: 'chapter', id: 'b5', blocks: [{ kind: 'heading', id: 'b5', level: 1, content: [{ t: 'text', text: '绪论' }] }, para('b6', '这是正文的一段文字。'.repeat(12))], footnotes: [] },
    ],
  } as unknown as Doc
  // 规范、模板里的字：模板上“学校代码”有一个示例值，不能照抄
  const ALLOWED = [
    '学校代码：10589（示例）',
    '作者姓名：',
    '指导教师：',
    '学位论文原创性声明',
    '本人郑重声明：所呈交的学位论文是本人在导师指导下独立进行研究工作所取得的成果，论文的写作依据2024年发布的撰写规范，文责自负。',
    '作者签名：　　　　日期：　　年　　月　　日',
  ].join('\n')
  // 1px = 0.1pt（引擎放大 10 倍排）
  const row = (html: string, left = 1500) => `<div style="margin-top:300px;margin-left:${left}px;font-size:160px;white-space:nowrap">${html}</div>`
  const coverHtml = (rows: string) => `<div style="height:1800px"></div><div style="text-align:center;font-size:260px;font-weight:bold">{{title}}</div><div style="height:1500px"></div>${rows}`
  const GOOD_ROWS = row('学校代码：') + row('作者姓名：{{author}}') + row('指导教师：{{advisor}}')
  const DECL =
    '<div style="height:1500px"></div><div style="text-align:center;font-size:180px;font-weight:bold">学位论文原创性声明</div>' +
    '<div style="margin:500px 1200px 0;font-size:120px;line-height:240px;text-indent:240px">本人郑重声明：所呈交的学位论文是本人在导师指导下独立进行研究工作所取得的成果，论文的写作依据2024年发布的撰写规范，文责自负。</div>' +
    '<div style="margin:800px 1200px 0;font-size:120px">作者签名：　　　　日期：　　年　　月　　日</div>'

  const fonts = () => e.fontTableFromDir(FONTS!)
  async function run(rows: string) {
    const profile = structuredClone(e.BUILTIN_PROFILES['generic-cn']!) as Profile
    profile.pages = { cover: coverHtml(rows), declaration: DECL }
    const r = await e.typeset(doc, profile, { fonts: fonts() })
    const g = await coverGuard(e, { pdf: r.pdf, pageTable: r.pageTable, doc, allowedText: ALLOWED, profile })
    return { r, g }
  }

  it('照模板排，模板有、原稿没有的栏（学校代码）留空：四条都过；声明正文里的年份不算编的', async () => {
    const { r, g } = await run(GOOD_ROWS)
    const want = r.pageTable.filter((p) => p.group === 'cover' && !p.blank).map((p) => p.page)
    expect(want.length).toBe(2)
    expect(g.pages).toEqual(want)
    expect(g).toMatchObject({ ok: true, missing: [], invented: [], overflow: [], unembedded: [] })
    expect(g.notes.join('\n')).toMatch(/原稿封面信息 3 项/)
  }, 120_000)

  it('写死“学校代码：10589”：模板上有这个示例值也算编的', async () => {
    const { g } = await run(row('学校代码：10589') + row('作者姓名：{{author}}') + row('指导教师：{{advisor}}'))
    expect(g.ok).toBe(false)
    expect(g.invented).toHaveLength(1)
    expect(g.invented[0]).toMatch(/^第 1 页「10589」.*只能来自原稿/)
    expect(g.missing).toEqual([])
    expect(g.overflow).toEqual([])
  }, 120_000)

  it('去掉 {{author}}：缺作者', async () => {
    const { g } = await run(row('学校代码：') + row('作者姓名：') + row('指导教师：{{advisor}}'))
    expect(g.ok).toBe(false)
    expect(g.missing).toEqual(['author（作者姓名，原稿 b2）「示例作者」'])
    expect(g.invented).toEqual([])
    expect(g.overflow).toEqual([])
  }, 120_000)

  it('作者一栏排到纸外（从 560 磅起排、不折行，纸宽 595 磅）：骑在纸边的字、被裁掉的字都记进出界，作者也记作缺', async () => {
    const { g } = await run(row('学校代码：') + row('作者姓名：{{author}}', 5600) + row('指导教师：{{advisor}}'))
    expect(g.ok).toBe(false)
    expect(g.overflow.some((x) => /^第 1 页「.+」排到了纸外/.test(x))).toBe(true)
    expect(g.overflow.some((x) => /^第 1 页（自定义页面 cover）写了却没印出来.*「示例作者」/.test(x))).toBe(true)
    expect(g.missing).toEqual(['author（作者姓名，原稿 b2）「示例作者」'])
  }, 120_000)
})
