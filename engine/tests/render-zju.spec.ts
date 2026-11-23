// 浙大研究生档案（zju-graduate）整本排版验收：合成的整本（helpers/zju-render-doc.ts，文字都是编的），只依赖 NLFM_FONTS。
// 每一项都用独立量具 mutool（draw -F stext 逐字、trace 取线）量排出来的 PDF，和档案里的值比（偏差不超过 0.05）。
// 目标值一律从档案读（按格式项 id 取），不在测试里另写一份学校的数。PDF 放系统临时目录，测完删掉。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fontTableFromDir } from '../src/fonts.ts'
import { type Doc, normText } from '../src/model.ts'
import { findItem, type FormatItem, itemPt, type PartName, type Profile, type PropName } from '../src/profile.ts'
import { zjuGraduate } from '../src/profiles/index.ts'
import { typeset, type TypesetResult } from '../src/render/index.ts'
import { planCover } from '../src/render/parts/cover-group.ts'
import { fillTemplate, formRows, type FormRow } from '../src/render/parts/form.ts'
import { type MuBox, type MuLine, muLines, muShapes } from './helpers/blocks-mu.ts'
import { type MuChar, mutoolChars } from './helpers/mutool.ts'
import { png } from './helpers/tex2doc.ts'
import { ZJU_META, zjuRenderDoc } from './helpers/zju-render-doc.ts'

const FONTS = process.env.NLFM_FONTS
const TOL = 0.05
const PAPER_W = 595.2756
const near = (a: number, b: number, tol = TOL) => Math.round(Math.abs(a - b) * 1000) / 1000 <= tol

const item = (p: Profile, id: string): FormatItem => {
  const it = p.items.find((x) => x.id === id)
  if (!it) throw new Error(`档案里没有 ${id}`)
  return it
}
const len = (id: string, p: Profile = zjuGraduate) => itemPt(item(p, id))!
const val = (id: string, p: Profile = zjuGraduate) => item(p, id).value

interface Got {
  r: TypesetResult
  lines: MuLine[][]
  chars: MuChar[][]
  rules: MuBox[]
  images: MuBox[]
}

/** 合成整本，封面、题名页的图（校名题字、校徽）用自己生成的 PNG。 */
function docWithImages(dir: string): Doc {
  const doc = zjuRenderDoc()
  const emblem = path.join(dir, 'emblem.png')
  const badge = path.join(dir, 'badge.png')
  fs.writeFileSync(emblem, png(200, 55, (x, y) => (x * 3 + y * 7) & 0xff))
  fs.writeFileSync(badge, png(60, 60, (x, y) => (x * y) & 0xff))
  return { ...doc, meta: { ...doc.meta, coverEmblem: emblem, coverBadge: badge } }
}

async function run(profile: Profile, dir: string, name: string): Promise<Got> {
  const r = await typeset(docWithImages(dir), profile, { fonts: fontTableFromDir(FONTS!), workDir: dir })
  const pdf = path.join(dir, `${name}.pdf`)
  fs.writeFileSync(pdf, r.pdf)
  const chars = mutoolChars(pdf)
  const { rules, images } = muShapes(pdf, r.pages.length)
  return { r, chars, lines: muLines(chars), rules, images }
}

/** 一页上文字（去空白）以 text 开头的行。 */
const lineOf = (g: Got, page: number, text: string) => g.lines[page - 1]!.find((l) => normText(l.text).startsWith(normText(text)))
/** 页眉、页码之间的行（正文区）。 */
const bodyLines = (g: Got, page: number) => g.lines[page - 1]!.filter((l) => l.y > len('header.position') + 5 && l.y < len('pagenum.position') - 5)

/** 档案里这一部位、这个 slot 的长度（pt）。 */
const slotPt = (part: PartName, prop: PropName, slot: string) => {
  const it = findItem(zjuGraduate, part, prop, { slot, ...(prop === '段前' ? { pair: { from: part, to: part } } : {}) })
  return it ? itemPt(it) : undefined
}

/**
 * 按档案的栏目表逐行量一页填写式的页（封面、题名页）：每一行的基线、栏目名的左端（或右端）、值在下划线上的位置、
 * 下划线的两端、位置（中线在基线下多远）、粗细、条数，都和档案比。返回量过的格子数。
 */
function checkForm(g: Got, page: number, part: PartName, rows: readonly FormRow[], meta: Doc['meta']): number {
  const pageLeft = len('page.margin-left')
  const pageRight = len('page.margin-right')
  let prevSlot: string | undefined
  let run = 0
  let y = 0
  let n = 0
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    const first = row[0]!
    run = prevSlot === first.slot ? run + 1 : 0
    prevSlot = first.slot
    const pos = slotPt(part, '位置', first.slot)
    if (pos !== undefined) y = pos + run * (slotPt(part, '行距', first.slot) ?? 0)
    else y += (run ? slotPt(part, '行距', first.slot) : slotPt(part, '段前', first.slot))!
    const line = g.lines[page - 1]!.find((l) => near(l.y, y))
    expect(line, `${part} 第 ${page} 页没有基线在 ${y} 的行（${first.slot}）`).toBeDefined()
    const s = line!.chars.map((c) => c.c).join('')
    let from = 0
    for (const cell of row) {
      const label = normText(cell.text ?? '')
      const value = normText(fillTemplate(cell.value ?? '', meta).text)
      const at = s.indexOf(label + value.slice(0, 1), from)
      expect(at, `${s} 里找不到「${label}${value}」`).toBeGreaterThanOrEqual(0)
      const what = `${part}/${cell.slot}「${label || value}」`
      const align = findItem(zjuGraduate, part, '对齐', { slot: cell.slot })?.value ?? findItem(zjuGraduate, part, '对齐', { slot: first.slot })?.value
      // 栏目名：左对齐的左端在这一格的左边距，右对齐的右端在纸宽减右边距
      if (label) {
        if (align === 'right') expect(near(line!.chars[at + label.length - 1]!.x1, PAPER_W - slotPt(part, '右边距', cell.slot)!), `${what} 右端 ${line!.chars[at + label.length - 1]!.x1}`).toBe(true)
        else expect(near(line!.chars[at]!.x0, slotPt(part, '左边距', cell.slot) ?? pageLeft), `${what} 左端 ${line!.chars[at]!.x0}`).toBe(true)
      }
      from = at + label.length
      if (!cell.line) {
        if (!label && value && align === 'center') {
          const cs = line!.chars.slice(at, at + value.length)
          expect(Math.abs((cs[0]!.x0 + cs.at(-1)!.x1) / 2 - (pageLeft + PAPER_W - pageRight) / 2), `${what} 居中`).toBeLessThan(TOL)
        }
        from += value.length
        n++
        continue
      }
      const x0 = slotPt(part, '左边距', cell.line)!
      const x1 = PAPER_W - slotPt(part, '右边距', cell.line)!
      const off = slotPt(part, '位置', cell.line) ?? slotPt(part, '位置', 'line')!
      const thick = slotPt(part, '线型', cell.line) ?? slotPt(part, '线型', 'line')!
      const count = (findItem(zjuGraduate, part, '数量', { slot: cell.line })?.value as number | undefined) ?? 1
      const pitch = slotPt(part, '行距', cell.slot) ?? slotPt(part, '行距', first.slot) ?? 0
      // 值：在这一行的部分在下划线的范围里，按档案的对齐（居中、靠左）
      const onLine = [...value].findIndex((_, k) => s[from + k] !== value[k])
      const here = onLine < 0 ? value.length : onLine
      if (here) {
        const cs = line!.chars.slice(from, from + here)
        const lineAlign = findItem(zjuGraduate, part, '对齐', { slot: cell.line })?.value
        if (lineAlign === 'left') expect(near(cs[0]!.x0, x0), `${what} 值靠左 ${cs[0]!.x0}`).toBe(true)
        else expect(Math.abs((cs[0]!.x0 + cs.at(-1)!.x1) / 2 - (x0 + x1) / 2), `${what} 值居中 ${cs[0]!.x0}–${cs.at(-1)!.x1}`).toBeLessThan(TOL)
      }
      from += here
      // 下划线：至少 count 条（值折行时每行一条），相距一个行距
      const wraps = here < value.length ? 2 : 1
      for (let k = 0; k < Math.max(count, wraps); k++) {
        const r = g.rules.find((b) => b.page === page && near(b.x0, x0) && near(b.x1, x1) && near((b.top + b.bottom) / 2, y + k * pitch + off))
        expect(r, `${what} 第 ${k + 1} 条下划线（${x0}–${x1}，中线 ${y + k * pitch + off}）`).toBeDefined()
        expect(near(r!.bottom - r!.top, thick), `${what} 线粗 ${r!.bottom - r!.top}`).toBe(true)
      }
      n++
    }
  }
  return n
}

describe.skipIf(!FONTS)('浙大研究生档案：合成整本', () => {
  let dir: string
  let g: Got
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-zju-'))
    g = await run(zjuGraduate, dir, 'zju')
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('全文一致；各部分按档案的顺序（致谢在摘要之前，归前置部分）', () => {
    const { r } = g
    expect(r.text.same).toBe(true)
    const kinds = r.pageTable.map((p) => p.kind).filter((k, i, a) => k !== a[i - 1])
    expect(kinds).toEqual(['cover', 'declaration', 'acknowledgements', 'abstract-zh', 'abstract-en', 'toc', 'chapter', 'references', 'achievements'])
    const ack = r.pageTable.find((p) => p.kind === 'acknowledgements')!
    expect(ack.group).toBe('front')
    expect(ack.number).toBe('I')
    expect(r.pageTable.find((p) => p.kind === 'chapter')!.number).toBe('1')
    // 封面、声明不编页码、没有页眉
    for (const p of r.pageTable.filter((x) => x.group === 'cover')) expect(p.number ?? p.header).toBeUndefined()
  })

  it('封面：左右两栏、栏目名、值、下划线、校名题字和校徽都在档案的位置', () => {
    const rows = formRows(zjuGraduate, '封面', 'rows')!
    expect(g.r.pageTable[0]).toMatchObject({ part: '~cover', group: 'cover' })
    expect(checkForm(g, 1, '封面', rows, docWithImages(dir).meta)).toBe(14)
    // 左右两栏：单位代码和分类号在同一条基线上
    expect(normText(lineOf(g, 1, '分类号')!.text)).toBe(normText('分类号：TP391单位代码：10335'))
    // 图：校名题字、校徽按档案的四边排
    const imgs = g.images.filter((b) => b.page === 1)
    for (const slot of ['emblem', 'badge']) {
      const [top, bottom, left, right] = (['上边距', '下边距', '左边距', '右边距'] as const).map((p) => slotPt('封面', p, slot)!)
      const im = imgs.find((b) => near(b.top, top!, 0.1))
      expect(im, slot).toBeDefined()
      expect(near(im!.bottom, bottom!, 0.1) && near(im!.x0, left!, 0.1) && near(im!.x1, PAPER_W - right!, 0.1), `${slot} ${JSON.stringify(im)}`).toBe(true)
    }
  })

  it('题名页、英文题名页跟在封面后面，栏目和下划线按档案', () => {
    const meta = docWithImages(dir).meta
    expect(g.r.pageTable.slice(0, 4).map((p) => p.part)).toEqual(['~cover', '~title-zh', '~title-en', '~decl-original'])
    expect(checkForm(g, 2, '题名页', formRows(zjuGraduate, '题名页', 'zh')!, meta)).toBe(15)
    expect(checkForm(g, 3, '题名页', formRows(zjuGraduate, '题名页', 'en')!, meta)).toBe(16)
    for (const [page, slot] of [[2, 'zh-badge'], [3, 'en-badge']] as const) {
      const top = slotPt('题名页', '上边距', slot)!
      expect(g.images.some((b) => b.page === page && near(b.top, top, 0.1)), slot).toBe(true)
    }
  })

  it('没给图片、没给英文题目时：留出位置，不排英文题名页，并提醒', () => {
    const doc = zjuRenderDoc()
    const plan = planCover({ ...doc, meta: { ...doc.meta, titleEn: undefined } }, zjuGraduate, { width: PAPER_W, height: 841.8898 })!
    expect(plan.pageNames).toEqual(['封面', '题名页', '原创性声明、著作权使用声明'])
    const w = plan.warnings.join('\n')
    expect(w).toContain('封面的校名题字没有图片（meta.coverEmblem），留出了位置没有印')
    expect(w).toContain('封面的校徽没有图片（meta.coverBadge），留出了位置没有印')
    expect(w).toContain('英文题名页没排')
    expect(plan.images.filter((x) => x.page === 0).map((x) => x.src)).toEqual([undefined, undefined])
  })

  it('两份声明同在一页：第二份的标题接在第一份签名栏后面', () => {
    const decl = g.r.pageTable.filter((p) => p.kind === 'declaration')
    expect(decl).toHaveLength(1)
    const pg = decl[0]!.page
    const t1 = lineOf(g, pg, '浙江大学研究生学位论文独创性声明')!
    const sign = lineOf(g, pg, '学位论文作者签名')!
    const t2 = lineOf(g, pg, '学位论文版权使用授权书')!
    expect(near(t1.y, len('decl.title.position')), `${t1.y}`).toBe(true)
    expect(near(t2.y - sign.y, len('decl.copyright-title.before')), `${t2.y} - ${sign.y}`).toBe(true)
    // 第二份的末行（日期栏）也在这一页、在版心里
    expect(g.lines[pg - 1]!.at(-1)!.y).toBeLessThan(len('page.bottom.limit'))
  })

  it('页眉：左侧固定文字顶版心左边，右侧是所在部分的标题、顶版心右边', () => {
    // 左侧按学位层次填（“浙江大学博（硕）士学位论文”）；合成样例没给 meta.degreeLevel，按档案的默认写，并提醒
    const left = fillTemplate(String(val('header.content.left')).replace(/^text:/, ''), ZJU_META).text
    expect(left).not.toContain('{')
    expect(g.r.warnings.some((w) => w.includes('meta.degreeLevel'))).toBe(true)
    const pages = g.r.pageTable.filter((p) => p.group !== 'cover')
    expect(pages.length).toBeGreaterThan(10)
    for (const p of pages) {
      const l = g.lines[p.page - 1]!.find((x) => near(x.y, len('header.position')))
      expect(l, `第 ${p.page} 页没有页眉`).toBeDefined()
      expect(normText(l!.text).startsWith(normText(left))).toBe(true)
      expect(normText(l!.text)).toBe(normText(p.header!))
      expect(near(l!.chars[0]!.x0, len('page.margin-left')), `${l!.chars[0]!.x0}`).toBe(true)
      expect(near(l!.x1, PAPER_W - len('page.margin-right')), `${l!.x1}`).toBe(true)
      // 两段之间是空开的（不是一段文字挤在一起）
      const k = [...normText(left)].length
      expect(l!.chars[k]!.x0 - l!.chars[k - 1]!.x1).toBeGreaterThan(50)
    }
    // 右侧：章的页写章的编号和题名，致谢页写“致谢”
    expect(normText(g.r.pageTable.find((p) => p.kind === 'chapter')!.header!)).toBe(normText(`${left}1第1章的标题`))
  })

  it('页码：单面印刷时在页脚居中', () => {
    const pages = g.r.pageTable.filter((p) => p.number)
    for (const p of pages) {
      const l = g.lines[p.page - 1]!.find((x) => near(x.y, len('pagenum.position')))!
      expect(normText(l.text)).toBe(p.number)
      expect(Math.abs((l.x0 + l.x1) / 2 - PAPER_W / 2), `第 ${p.page} 页`).toBeLessThan(0.05)
    }
  })

  it('目次的标题居中，章标题顶格', () => {
    const toc = g.r.pageTable.find((p) => p.kind === 'toc')!.page
    const t = lineOf(g, toc, '目次')!
    const mid = (len('page.margin-left') + PAPER_W - len('page.margin-right')) / 2
    expect(Math.abs((t.x0 + t.x1) / 2 - mid), `${t.x0}–${t.x1}`).toBeLessThan(0.05)
    const ch = g.r.pageTable.find((p) => p.kind === 'chapter')!.page
    expect(near(lineOf(g, ch, '1第1章的标题')!.x0, len('page.margin-left'))).toBe(true)
  })

  it('跨页的表：续页的表头前写“表题（续）”，到表头的距离、字号、居中都同第一页的表题', () => {
    const tpl = String(val('tcap.continued'))
    const pages = [...new Set(g.r.map.find((e) => e.id === 't21')!.segments.map((s) => s.page))]
    expect(pages.length).toBeGreaterThan(1)
    const cap = lineOf(g, pages[0]!, '表 2.1 跨页的合成表')!
    const head = lineOf(g, pages[0]!, '项目甲乙')!
    for (const p of pages.slice(1)) {
      const c = lineOf(g, p, tpl.replace('{caption}', '表 2.1 跨页的合成表'))
      expect(c, `第 ${p} 页没有续表的表题`).toBeDefined()
      expect(normText(c!.text)).toBe(normText('表 2.1 跨页的合成表（续）'))
      const h = g.lines[p - 1]!.find((l) => l.y > c!.y)!
      expect(normText(h.text)).toBe('项目甲乙')
      expect(near(h.y - c!.y, head.y - cap.y), `${h.y} - ${c!.y}`).toBe(true)
      // 续页的表题在这一页正文的第一行（这一份文档里第一页的表题也在页首）
      expect(near(c!.y, cap.y), `${c!.y}`).toBe(true)
      expect(c!.size).toBeCloseTo(cap.size, 2)
      expect(Math.abs((c!.x0 + c!.x1) / 2 - (cap.x0 + cap.x1) / 2)).toBeLessThan(TOL)
    }
  })

  it('每页正文的末行都不越过版心下边界', () => {
    const limit = len('page.bottom.limit')
    const lows: number[] = []
    for (const p of g.r.pageTable.filter((x) => x.group !== 'cover')) {
      const ls = bodyLines(g, p.page)
      if (!ls.length) continue
      lows.push(ls.at(-1)!.y)
      expect(ls.at(-1)!.y, `第 ${p.page} 页`).toBeLessThanOrEqual(limit + TOL)
    }
    // 满页正文的末行正好在下边界上（没有为了不越界少排一行）
    expect(lows.some((y) => near(y, limit))).toBe(true)
  })

  it('仿宋缺的“•”用档案的西文字体排，取出的文字不变，并提醒', () => {
    const dots = g.chars.flat().filter((c) => c.c === '•')
    expect(dots).toHaveLength(3)
    for (const c of dots) expect(c.font).toMatch(/TimesNewRoman/)
    expect(g.r.warnings.join('\n')).toContain('「•」仿宋里没有，改用Times New Roman排')
    expect(g.r.warnings.join('\n')).not.toContain('字体表以外的字体')
  })

  it('档案定字重的标题不继承原稿行内加粗（正文强调仍保留）', () => {
    expect(g.r.html).toContain('.p-h3 b{font-weight:inherit}')
    expect(g.r.html).toContain('.p-tcap b{font-weight:inherit}')
    expect(g.r.html).toContain('.p-body{')
  })
})

describe.skipIf(!FONTS)('浙大研究生档案改成双面印刷', () => {
  let dir: string
  let g: Got
  const duplex: Profile = { ...zjuGraduate, items: zjuGraduate.items.map((x) => (x.id === 'page.duplex' ? { ...x, value: '双面' } : x)) }
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-zju2-'))
    g = await run(duplex, dir, 'zju-duplex')
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('页码奇数页靠右、偶数页靠左；主体部分从奇数页起', () => {
    expect(val('pagenum.align.odd')).toBe('right')
    expect(val('pagenum.align.even')).toBe('left')
    const pages = g.r.pageTable.filter((p) => p.number)
    for (const p of pages) {
      const l = g.lines[p.page - 1]!.find((x) => near(x.y, len('pagenum.position')))!
      if (p.page % 2 === 1) expect(near(l.x1, PAPER_W - len('page.margin-right')), `第 ${p.page} 页 ${l.x1}`).toBe(true)
      else expect(near(l.x0, len('page.margin-left')), `第 ${p.page} 页 ${l.x0}`).toBe(true)
    }
    expect(g.r.pageTable.find((p) => p.group === 'main')!.page % 2).toBe(1)
    expect(g.r.text.same).toBe(true)
  })
})

