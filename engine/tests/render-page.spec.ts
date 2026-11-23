// 整本排版验收（页面级、部分级）：中英文摘要、中英文目录、第一二章、参考文献、附录、致谢、成果清单 + 基线档案（engine/local-profiles）。
// 文档里没有封面声明，排版器按档案的模板生成在最前面（封面声明这一段不编页码、没有页眉；它们自己的版式见 render-front.spec.ts），
// 这里的页眉、页码、空白页、目录各项只看封面声明之后的页。
// 规则以论文项目 main.tex 的注释为准（页眉页码、目录、章另起奇数页）。
// 每一项都用独立量具 mutool（draw -F stext 逐字、trace 取线）量；引擎自己的量测只作第二套对照。
// 要设 NLFM_THESIS_DIR 和 NLFM_FONTS，否则跳过。论文文字只在内存里转换，PDF 放系统临时目录，测完删掉。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fontTableFromDir } from '../src/fonts.ts'
import { type Doc, docText, type Heading, inlineText, normText } from '../src/model.ts'
import { findGap, findItem, itemPt } from '../src/profile.ts'
import { layoutStats } from '../src/measure/stats.ts'

import { typeset, type TypesetResult } from '../src/render/index.ts'
import { furnitureOf, resolveFurniture } from '../src/render/page/style.ts'
import { enLabel } from '../src/render/parts/plan.ts'
import { muShapes } from './helpers/blocks-mu.ts'
import { type MuChar, type MuRow, mutoolChars, mutoolMetrics, mutoolRows } from './helpers/mutool.ts'
import { tex2doc } from './helpers/tex2doc.ts'
import { skipTitle } from './helpers/skip.ts'
import { testProfile } from './helpers/test-profile.ts'
import { thesisDoc } from './helpers/thesis-doc.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const THESIS = process.env.NLFM_THESIS_DIR
const FONTS = process.env.NLFM_FONTS
const TOL = 0.05
const PAPER_W = 595.2756
const LEFT = 90
const RIGHT_EDGE = PAPER_W - 90

// 范文实测（main.tex 注释）；页码位置、目录首条、章条目编号后的空从档案读（C 从范文重量后改了值）
const HEADER_Y = 52.1
const NUMBER_Y = itemPt(findItem(BASE, '页码', '位置')!)!
const H1_Y = 117.0
const TOC_FIRST = itemPt(findItem(BASE, '目录', '位置')!)!
const TOC_PITCH = 20
const TOC_L1_PITCH = 26
const INDENT: Record<number, number> = { 1: 0, 2: 24, 3: 48 }
const SEP_ZH: Record<number, number> = { 1: itemPt(findItem(BASE, '目录', '分隔符', { level: 1 })!)!, 2: 12, 3: 12 }
const SEP_EN: Record<number, number> = { 1: 14, 2: 12, 3: 12 }
const SIZE: Record<number, number> = { 1: 14, 2: 12, 3: 12 }

const near = (a: number, b: number, tol = TOL) => Math.abs(a - b) <= tol + 1e-9
const isH1 = (r: MuRow) => Math.abs(r.size - 15) < 0.3 && r.y > 100 && r.y < 130
const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII']

/** 一页上 mutool 量到的东西：页眉、页码、正文区的行。 */
interface MuPage {
  header: MuChar[]
  footer: MuChar[]
  body: MuRow[]
  /** 这一页（或之前最近一页）的章级标题。 */
  title?: string
}

/** 期望的目录条目（只看 Doc，不看引擎）：章、附录列到三级，其余部分只列标题。附录下的一级小标题算二级。 */
function expectedToc(doc: Doc): { id: string; level: number; zh: string; label?: string; enLabel?: string; en: string }[] {
  const out: ReturnType<typeof expectedToc> = []
  for (const p of doc.parts) {
    if (!['chapter', 'references', 'appendix', 'acknowledgements', 'achievements'].includes(p.kind)) continue
    const hs = p.blocks.filter((b): b is Heading => b.kind === 'heading')
    const list = p.kind === 'chapter' || p.kind === 'appendix' ? hs : hs.slice(0, 1)
    list.forEach((h, i) => {
      const level = p.kind === 'appendix' && i > 0 ? 2 : h.level
      if (level > 3) return
      const el = enLabel(h.label)
      out.push({ id: h.id, level, zh: normText(`${h.label ?? ''}${inlineText(h.content)}`), ...(h.label ? { label: h.label } : {}), ...(el ? { enLabel: el } : {}), en: h.en ?? '' })
    })
  }
  return out
}

/** 目录的一行：拆成编号、题名、点、页码（按字）。 */
function splitTocRow(r: MuRow, label: string | undefined) {
  const cs = r.chars
  let k = cs.length
  while (k > 0 && /[0-9IVX]/.test(cs[k - 1]!.c)) k--
  const page = cs.slice(k)
  let d = k
  while (d > 0 && cs[d - 1]!.c === '.') d--
  const dots = cs.slice(d, k)
  const n = label ? normText(label).length : 0
  return { label: cs.slice(0, n), title: cs.slice(n, d), dots, page, pageText: page.map((c) => c.c).join('') }
}

describe.skipIf(!HAS_BASE || (!THESIS || !FONTS))(baseTitle(skipTitle('整本排版：摘要、目录、两章、后置部分 + 基线档案', { NLFM_THESIS_DIR: THESIS, NLFM_FONTS: FONTS })), () => {
  let dir: string
  let doc: Doc
  let r: TypesetResult
  let file: string
  let chars: MuChar[][]
  let pages: MuPage[]
  let thesisTitle: string
  /** 中文目录、英文目录所在的页（成品页码，1 起）。 */
  let tocPages: { zh: number[]; en: number[] }
  /** 最前面封面声明这一段的页数。 */
  let skip: number

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-test-page-'))
    doc = thesisDoc(THESIS!)
    thesisTitle = doc.meta.title!
    r = await typeset(doc, BASE, { fonts: fontTableFromDir(FONTS!) })
    file = path.join(dir, 'thesis.pdf')
    fs.writeFileSync(file, r.pdf)
    chars = mutoolChars(file)
    let title: string | undefined
    pages = chars.map((cs) => {
      const ink = cs.filter((c) => c.c.trim())
      // 最小字号放到 7.5：上标引用按档案是 8 磅（mutool 量得 7.9999），不能被筛掉
      const body = mutoolRows([ink.filter((c) => c.y > 70 && c.y < 760)], 7.5)[0]!
      const h = body.find(isH1)
      if (h) title = normText(h.text)
      return { header: ink.filter((c) => c.y < 70), footer: ink.filter((c) => c.y > 760), body, ...(title ? { title } : {}) }
    })
    const starts = pages.map((p, i) => (p.body.find(isH1) ? i + 1 : 0)).filter(Boolean)
    const pagesOf = (t: string) => {
      const s = pages.findIndex((p) => p.body.find(isH1) && normText(p.body.find(isH1)!.text) === normText(t)) + 1
      const next = starts.find((x) => x > s) ?? pages.length + 1
      return Array.from({ length: next - s }, (_, i) => s + i).filter((p) => pages[p - 1]!.body.length)
    }
    tocPages = { zh: pagesOf('目录'), en: pagesOf('CONTENTS') }
    skip = r.pageTable.filter((x) => x.group === 'cover').length
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('封面声明在最前面：封面一页、三份声明各一页，各从奇数页开始，背面空白；这一段没有页眉、页码、页眉线', () => {
    expect(r.pageTable.slice(0, skip).every((x) => x.group === 'cover')).toBe(true)
    expect(r.pageTable.slice(skip).every((x) => x.group !== 'cover')).toBe(true)
    expect(skip).toBe(8)
    // 页眉页码是小五号（9 磅）的字；声明页的签名栏可以排到页面下部，不按位置认
    chars.slice(0, skip).forEach((cs, i) => {
      const ink = cs.filter((c) => c.c.trim())
      expect(ink.filter((c) => Math.abs(c.size - 9) < 0.3).length, `第 ${i + 1} 页有页眉页码`).toBe(0)
      expect(ink.length > 0, `第 ${i + 1} 页`).toBe(i % 2 === 0)
      expect(r.pageTable[i]!.number).toBeUndefined()
      expect(r.pageTable[i]!.header).toBeUndefined()
    })
    const { rules } = muShapes(file, skip)
    expect(rules).toEqual([])
  })

  it('每一页都有页眉、页码：基线 52.1、778.5（前置部分按档案的 .front 项，没有时同正文），小五号，居中（mutool 和引擎量测各一遍）', () => {
    expect(chars.length).toBe(r.pageTable.length)
    const { furniture } = resolveFurniture(BASE)
    expect(furnitureOf(furniture, 'main')).toMatchObject({ header: HEADER_Y, number: NUMBER_Y })
    const center = (LEFT + RIGHT_EDGE) / 2
    pages.forEach((p, i) => {
      if (i < skip) return
      const at = `第 ${i + 1} 页`
      const f = furnitureOf(furniture, r.pageTable[i]!.group)
      expect(p.header.length, `${at}没有页眉`).toBeGreaterThan(0)
      expect(p.footer.length, `${at}没有页码`).toBeGreaterThan(0)
      for (const c of p.header) {
        expect(near(c.y, f.header!), `${at}页眉「${c.c}」基线 ${c.y}`).toBe(true)
        expect(c.size, at).toBeCloseTo(9, 2)
        expect(c.font, at).toMatch(/SimSun|TimesNewRoman/)
      }
      for (const c of p.footer) {
        expect(near(c.y, f.number!), `${at}页码基线 ${c.y}`).toBe(true)
        expect(c.size, at).toBeCloseTo(9, 2)
        expect(c.font, at).toMatch(/^TimesNewRoman/)
      }
      for (const z of [p.header, p.footer]) {
        const mid = (Math.min(...z.map((c) => c.x0)) + Math.max(...z.map((c) => c.x1))) / 2
        expect(near(mid, center, 0.1), `${at}没有居中：${mid}`).toBe(true)
      }
      // 引擎量测
      const lines = r.pages[i]!.lines
      const hd = lines.filter((l) => l.baseline < 70)
      const no = lines.filter((l) => l.baseline > 760)
      expect(hd.length, at).toBe(1)
      expect(no.length, at).toBe(1)
      expect(near(hd[0]!.baseline, f.header!), `${at}引擎量的页眉基线 ${hd[0]!.baseline}`).toBe(true)
      expect(near(no[0]!.baseline, f.number!), `${at}引擎量的页码基线 ${no[0]!.baseline}`).toBe(true)
    })
    expect(r.furniture.converged).toBe(true)
  })

  it('页眉文字：奇数页是所在部分的标题，偶数页是论文题目（空白页也一样）', () => {
    pages.forEach((p, i) => {
      if (i < skip) return
      const text = p.header.map((c) => c.c).join('')
      const want = (i + 1) % 2 === 1 ? p.title : normText(thesisTitle)
      expect(text, `第 ${i + 1} 页`).toBe(want)
    })
  })

  it('页眉线：位置、粗细、左右伸出合档案，也合范文（mutool trace）', () => {
    const { furniture } = resolveFurniture(BASE)
    // 档案里写的就是范文量得的：正文的线上沿 55.56（粗细、左右伸出以档案为准，偶数页可以另有粗细）
    expect(furnitureOf(furniture, 'main').rule!.top).toBe(55.56)
    const { rules } = muShapes(file, chars.length)
    for (let p = skip + 1; p <= chars.length; p++) {
      const rule = furnitureOf(furniture, r.pageTable[p - 1]!.group).rule!
      const mine = rules.filter((x) => x.page === p)
      expect(mine.length, `第 ${p} 页的线`).toBe(1)
      const x = mine[0]!
      expect(near(x.top, rule.top, 0.01), `第 ${p} 页线的上沿 ${x.top}`).toBe(true)
      const thick = p % 2 === 0 && rule.even !== undefined ? rule.even : rule.thickness
      expect(near(x.bottom - x.top, thick, 0.01), `第 ${p} 页线粗 ${x.bottom - x.top}`).toBe(true)
      expect(near(x.x0, LEFT - rule.overhang, 0.01), `左端 ${x.x0}`).toBe(true)
      expect(near(x.x1, RIGHT_EDGE + rule.overhang, 0.01), `右端 ${x.x1}`).toBe(true)
    }
  })

  it('页码：前置部分大写罗马数字从 I 起，正文第一页是 1，之后连续', () => {
    const nums = pages.slice(skip).map((p) => p.footer.map((c) => c.c).join(''))
    const ch1 = pages.slice(skip).findIndex((p) => p.title === '第一章绪论')
    expect(ch1).toBeGreaterThan(0)
    expect(nums.slice(0, ch1)).toEqual(ROMAN.slice(0, ch1))
    expect(nums.slice(ch1)).toEqual(nums.slice(ch1).map((_, i) => String(i + 1)))
    expect(nums).toEqual(r.pageTable.slice(skip).map((x) => x.number))
  })

  it('摘要、目录、每一章和后置部分都从奇数页开始；插进去的空白页只有页眉页码，且都在这种部分前面', () => {
    const starts = pages.map((p, i) => (i >= skip && p.body.find(isH1) ? i + 1 : 0)).filter(Boolean)
    expect(starts.length).toBe(doc.parts.length)
    for (const s of starts) expect(s % 2, `第 ${s} 页开始的部分`).toBe(1)
    const blanks = pages.map((p, i) => (i >= skip && !p.body.length ? i + 1 : 0)).filter(Boolean)
    // 空白页只在“上一部分结束在奇数页”时插一张：它是偶数页，后一页是新部分，前一页是上一部分的末页（有字）。
    // 部分都从奇数页开始，所以新部分前一页有字时上一部分必然结束在偶数页，不用插。
    for (const b of blanks) {
      expect(b % 2, `空白页 ${b}`).toBe(0)
      expect(starts, `空白页 ${b} 后面不是新部分`).toContain(b + 1)
      expect(pages[b - 2]!.body.length, `空白页 ${b} 前面也是空白页`).toBeGreaterThan(0)
    }
    expect(blanks).toEqual(r.pageTable.filter((x) => x.blank && x.page > skip).map((x) => x.page))
    expect(blanks.length).toBeGreaterThan(0)
  })

  it('中文目录：逐条核对，题名和顺序对，页码等于标题在正文里实际所在页的页码（mutool 独立核对）', () => {
    const want = expectedToc(doc)
    const rows = tocPages.zh.flatMap((p) => pages[p - 1]!.body.filter((x) => !isH1(x)))
    expect(rows.map((x) => normText(x.text).replace(/\.+[0-9]+$/, ''))).toEqual(want.map((w) => w.zh))
    const mainStart = pages.findIndex((p) => p.title === '第一章绪论')
    rows.forEach((row, k) => {
      const w = want[k]!
      const pageText = splitTocRow(row, w.label).pageText
      // 标题在正文里出现的那一页
      const at = pages.findIndex((p, i) => i >= mainStart && p.body.some((b) => normText(b.text) === w.zh))
      expect(at, `正文里没找到「${w.zh}」`).toBeGreaterThanOrEqual(0)
      expect(pageText, `「${w.zh}」`).toBe(pages[at]!.footer.map((c) => c.c).join(''))
    })
    // 引擎给的目录表也一致：页码 = 标题所在页印出的页码
    const zh = r.toc.filter((t) => t.lang === 'zh')
    expect(zh.map((t) => t.id)).toEqual(want.map((w) => w.id))
    for (const t of zh) expect(t.page, t.id).toBe(r.pageTable[t.target! - 1]!.number)
  })

  it('英文目录：编号机械换算、题名取英文名，页码和中文目录一样；没有英文名的条目题名留空并给警告', () => {
    const want = expectedToc(doc)
    const zhRows = tocPages.zh.flatMap((p) => pages[p - 1]!.body.filter((x) => !isH1(x)))
    const rows = tocPages.en.flatMap((p) => pages[p - 1]!.body.filter((x) => !isH1(x)))
    expect(rows.length).toBe(want.length)
    rows.forEach((row, k) => {
      const w = want[k]!
      const s = splitTocRow(row, w.enLabel)
      expect(s.label.map((c) => c.c).join(''), `第 ${k} 条的编号`).toBe(normText(w.enLabel ?? ''))
      expect(s.title.map((c) => c.c).join(''), `第 ${k} 条的题名`).toBe(normText(w.en))
      expect(s.pageText).toBe(splitTocRow(zhRows[k]!, w.label).pageText)
    })
    const noEn = want.filter((w) => !w.en)
    expect(noEn.map((w) => w.zh)).toEqual(['在学期间完成的相关学术成果'])
    expect(r.warnings.join('\n')).toContain('没有英文名，英文目录里题名留空：在学期间完成的相关学术成果')
  })

  it('目录的版式：第一条位置、行距、章条目前的距离、缩进、编号后的空、字号粗细、点紧接页码、页码右对齐', () => {
    const want = expectedToc(doc)
    expect(itemPt(findItem(BASE, '目录', '位置')!)).toBe(TOC_FIRST)
    for (const lang of ['zh', 'en'] as const) {
      const sep = lang === 'zh' ? SEP_ZH : SEP_EN
      let k = 0
      for (const p of tocPages[lang]) {
        const rows = pages[p - 1]!.body
        const title = rows.find(isH1)
        if (title) expect(near(title.y, H1_Y), `${lang} 目录标题 ${title.y}`).toBe(true)
        const entries = rows.filter((x) => !isH1(x))
        entries.forEach((row, j) => {
          const w = want[k++]!
          const at = `${lang} 第 ${k} 条「${w.zh}」`
          const s = splitTocRow(row, lang === 'zh' ? w.label : w.enLabel)
          // 第一条的位置；之后的行距（章条目前多 6bp）
          if (j === 0 && title) expect(near(row.y, TOC_FIRST), `${at} 基线 ${row.y}`).toBe(true)
          if (j > 0) expect(near(row.y - entries[j - 1]!.y, w.level === 1 ? TOC_L1_PITCH : TOC_PITCH), `${at} 行距 ${row.y - entries[j - 1]!.y}`).toBe(true)
          // 缩进：第一个字的左边
          if (s.label.length || s.title.length) expect(near(row.chars[0]!.x0, LEFT + INDENT[w.level]!), `${at} 缩进 ${row.chars[0]!.x0}`).toBe(true)
          // 编号和题名之间的空
          if (s.label.length && s.title.length) expect(near(s.title[0]!.x0 - s.label.at(-1)!.x1, sep[w.level]!), `${at} 编号后的空 ${s.title[0]!.x0 - s.label.at(-1)!.x1}`).toBe(true)
          // 页码右对齐到版心右边
          expect(near(s.page.at(-1)!.x1, RIGHT_EDGE), `${at} 页码右端 ${s.page.at(-1)!.x1}`).toBe(true)
          // 字号；章、节加粗（点和页码也是粗体），目不加粗
          for (const c of row.chars) expect(c.size, at).toBeCloseTo(SIZE[w.level]!, 2)
          const bold = w.level <= 2
          for (const c of [...s.dots, ...s.page]) expect(/Bold/.test(c.font), `${at} 点和页码的粗细 ${c.font}`).toBe(bold)
          // 黑体加粗是浏览器合成的粗体，PDF 里是 Type3 字体（同 helpers/mutool.ts 的认法）
          for (const c of [...s.label, ...s.title]) expect(/Bold|Hei|T3/.test(c.font), `${at} 题名的粗细 ${c.font}`).toBe(bold)
          // 引导点：紧接页码，不压题名，把空填满（剩下的空不到一个点宽）
          if (!s.title.length && !s.label.length) {
            expect(s.dots.length, `${at} 没有题名就不排点`).toBe(0)
            return
          }
          expect(s.dots.length, `${at} 没有点`).toBeGreaterThan(5)
          const dw = s.dots[0]!.x1 - s.dots[0]!.x0
          const end = [...s.label, ...s.title].at(-1)!.x1
          expect(near(s.dots.at(-1)!.x1, s.page[0]!.x0), `${at} 点和页码之间 ${s.page[0]!.x0 - s.dots.at(-1)!.x1}`).toBe(true)
          expect(s.dots[0]!.x0 >= end - TOL, `${at} 点压到题名`).toBe(true)
          expect(s.dots[0]!.x0 - end < dw + TOL, `${at} 点没填满：空 ${s.dots[0]!.x0 - end}，点宽 ${dw}`).toBe(true)
          for (let i = 1; i < s.dots.length; i++) expect(near(s.dots[i]!.x0, s.dots[i - 1]!.x1, 0.01), `${at} 点不是紧密排列`).toBe(true)
        })
      }
      expect(k, lang).toBe(want.length)
    }
    expect(r.tocCalibration?.converged).toBe(true)
    for (const x of r.tocCalibration!.residuals) expect(Math.abs(x.error), x.what).toBeLessThanOrEqual(TOL)
  })

  it('叠了页眉页码以后，正文的各项指标照样命中（两套量具，只看各章）', () => {
    const chapterIds = new Set(doc.parts.filter((p) => p.kind === 'chapter').flatMap((p) => p.blocks.map((b) => b.id)))
    const stats = layoutStats(r.map.filter((e) => chapterIds.has(e.id)), PAPER_W)
    const chapterPages = new Set(r.pageTable.filter((x) => x.kind === 'chapter' && !x.blank).map((x) => x.page))
    // mutool：去掉页眉页码区，只留各章的页（其余页留空，保持页序）
    const rows = mutoolRows(
      chars.map((cs, i) => (chapterPages.has(i + 1) ? cs.filter((c) => c.y > 70 && c.y < 760) : [])),
      10,
    )
    const kind = (x: MuRow) => (Math.abs(x.size - 15) < 0.3 ? '章' : Math.abs(x.size - 14) < 0.3 ? '节' : x.bold ? '目' : '文')
    const mu = mutoolMetrics(rows, kind, PAPER_W)
    const list: [string, number, number[] | undefined, number[] | undefined, number?][] = [
      ['正文首行基线', 88.1, stats.position['正文'], mu.position['文']],
      ['正文末行基线', 743.3, stats.lastBaseline, mu.last],
      ['行距', 23.4, [...(stats.pitch['正文'] ?? []), ...(stats.gaps['正文>正文'] ?? [])], mu.gaps['文>文']],
      ['整页行数', 29, stats.linesPerPage, mu.lines, 0],
      ['左边界', 90, [stats.marginLeft['正文']!], [mu.left]],
      ['右边界', 90, [stats.marginRight['正文']!], [mu.right]],
      ['章标题基线', H1_Y, stats.position['一级标题'], mu.position['章']],
      ['章到节', itemPt(findGap(BASE, '一级标题', '二级标题')!)!, stats.gaps['一级标题>二级标题'], mu.gaps['章>节']],
      ['节到正文', 32.6, stats.gaps['二级标题>正文'], mu.gaps['节>文']],
      ['正文到节', 52.0, stats.gaps['正文>二级标题'], mu.gaps['文>节']],
      ['正文到目', 35.4, stats.gaps['正文>三级标题'], mu.gaps['文>目']],
      ['目到正文', 29.4, stats.gaps['三级标题>正文'], mu.gaps['目>文']],
      ['节到目', 38.6, stats.gaps['二级标题>三级标题'], mu.gaps['节>目']],
    ]
    for (const [name, target, ours = [], theirs = [], tol = TOL] of list) {
      expect(ours.length, `${name}：引擎没量到`).toBeGreaterThan(0)
      expect(theirs.length, `${name}：两套量具的样本数`).toBe(ours.length)
      for (const v of ours) expect(near(v, target, tol), `${name} 引擎 ${v}`).toBe(true)
      for (const v of theirs) expect(near(v, target, tol), `${name} mutool ${v}`).toBe(true)
    }
    expect(r.calibration.converged).toBe(true)
  })

  it('排版前后全文一致；目录条目、页眉、页码是生成的，不算正文文字', () => {
    expect(r.text).toEqual({ same: true, unmatched: [], missing: [], replacements: [] })
    // mutool：去掉页眉页码区和目录条目（目录页只留标题），剩下的字和 Doc 全文一模一样
    const toc = new Set([...tocPages.zh, ...tocPages.en])
    // 封面声明是按模板生成的（文档里没有），也不算
    const bag = pages
      .flatMap((p, i) => (i < skip ? [] : toc.has(i + 1) ? p.body.filter(isH1) : p.body).flatMap((x) => x.chars.map((c) => c.c)))
      .join('')
    expect([...bag].sort().join('')).toBe([...normText(docText(doc))].sort().join(''))
    // 对照表：Doc 的每个块都有位置，另外是生成的目录条目
    const ids = doc.parts.flatMap((p) => p.blocks.map((b) => b.id))
    const blockIds = r.map.map((e) => e.id).filter((id) => !id.startsWith('toc:') && !id.startsWith('toc-en:'))
    expect(blockIds).toEqual(ids)
    for (const e of r.map) expect(e.segments.length, e.id).toBeGreaterThan(0)
    expect(r.map.filter((e) => e.id.startsWith('toc:')).length).toBe(expectedToc(doc).length)
  })

  it('只有预期的警告', () => {
    // 封面声明：Doc.meta 只给了题目，其余栏留空；声明用模板文字；著作权、人工智能两份声明照模板的版式排不进版心
    const cover = r.warnings.filter((w) => /^(封面|原稿里没有声明页|著作权使用声明照模板|人工智能工具声明照模板)/.test(w))
    expect(cover.length).toBe(6)
    expect(r.warnings.filter((w) => !cover.includes(w))).toEqual(['这些标题没有英文名，英文目录里题名留空：在学期间完成的相关学术成果'])
  })
})

describe.skipIf(!THESIS || !FONTS)(skipTitle('档案没有页眉页码、章只要求另起一页（另一份档案，只有两章）', { NLFM_THESIS_DIR: THESIS, NLFM_FONTS: FONTS }), () => {
  it('不插空白页、不叠页眉页码；全文一致', async () => {
    const a = tex2doc(path.join(THESIS!, 'ch1.tex'), 1)
    const b = tex2doc(path.join(THESIS!, 'ch2.tex'), 2)
    const doc: Doc = { version: 1, meta: {}, parts: [...a.parts, ...b.parts] }
    const r = await typeset(doc, testProfile, { fonts: fontTableFromDir(FONTS!) })
    expect(r.text.same).toBe(true)
    expect(r.pageTable.some((x) => x.blank)).toBe(false)
    expect(r.pageTable.every((x) => x.number === undefined && x.header === undefined)).toBe(true)
    expect(r.toc).toEqual([])
    // 第二章紧接第一章末页的下一页，不管奇偶
    const ch2 = r.map.find((e) => e.id === b.parts[0]!.blocks[0]!.id)!.segments[0]!.page
    const ch1Last = r.map.filter((e) => a.parts[0]!.blocks.some((x) => x.id === e.id)).flatMap((e) => e.segments.map((sg) => sg.page))
    expect(ch2).toBe(Math.max(...ch1Last) + 1)
  })
})
