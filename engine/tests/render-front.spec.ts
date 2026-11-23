// 前置部分验收：封面、三份声明、中英文摘要排出来，用独立量具 mutool（draw -F stext 逐字、trace 取线和图）逐项量，
// 和档案里的目标比（偏差不超过 0.05）；设了 NLFM_SAMPLE_PDF 时再和范文同一页的数值并排比（Word 自己有约 0.12 的取整，差 0.13 以内算一致）。
// 目标值一律从档案读（findItem），不在测试里另写一份学校的数。
// 要设 NLFM_THESIS_DIR 和 NLFM_FONTS，否则跳过。用户论文的封面栏目从 cover.tex 现读、只在内存里；PDF 放系统临时目录，测完删掉。
// 范文是别人的论文：这里只读它的版式数值，不读、不打印它的文字。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fontTableFromDir } from '../src/fonts.ts'
import { type Block, type Doc, docText, normText, type Part } from '../src/model.ts'
import { findItem, type FormatItem, itemIndentPt, itemPt, itemSizePt, type PartName, type Profile, type PropName, validateProfile } from '../src/profile.ts'

import { typeset, type TypesetResult } from '../src/render/index.ts'
import { type MuBox, type MuLine, muLines, muShapes } from './helpers/blocks-mu.ts'
import { mutoolChars } from './helpers/mutool.ts'
import { skipTitle } from './helpers/skip.ts'
import { thesisDoc } from './helpers/thesis-doc.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const THESIS = process.env.NLFM_THESIS_DIR
const FONTS = process.env.NLFM_FONTS
const SAMPLE = process.env.NLFM_SAMPLE_PDF
const TOL = 0.05
const WORD = 0.13
const PAPER_W = 595.2756
// mutool 的坐标带 1e-5 量级的浮点误差，差值取到 0.001 再比
const near = (a: number, b: number, tol = TOL) => Math.round(Math.abs(a - b) * 1000) / 1000 <= tol

// 前置部分的页眉页码位置（SPEC 3.12：档案由子任务 C 写；这里按范文实测加进测试用的档案）
const SAMPLE_SRC = { kind: 'sample', measured: '范文摘要页实测' } as const
const FRONT_FURNITURE: FormatItem[] = [
  { id: 'header.position.front', part: '页眉', prop: '位置', say: '前置部分的页眉位置同范文', value: 66.1, unit: '磅', source: SAMPLE_SRC },
  {
    id: 'header.rule.front',
    part: '页眉',
    prop: '线型',
    say: '前置部分的页眉线同范文',
    value: 0.72,
    unit: '磅',
    source: SAMPLE_SRC,
    check: { metric: 'rule', of: '页眉', target: { top: 69.72, thickness: 0.72, even: 0.48, overhang: 1.4 }, tol: 0.05 },
  },
  { id: 'pagenum.position.front', part: '页码', prop: '位置', say: '前置部分的页码位置同范文', value: 777.1, unit: '磅', source: SAMPLE_SRC },
]
const profile: Profile = { ...BASE, items: [...BASE.items.filter((x) => !x.id.endsWith('.front')), ...FRONT_FURNITURE] }

// ---- 用户论文的封面栏目、声明（cover.tex 现读，认不出的栏用占位字） ----

const texCmd = (tex: string, name: string) => new RegExp(`\\\\newcommand\\{\\\\${name}\\}\\{([^}]*)\\}`).exec(tex)?.[1]
const texPlain = (s: string) =>
  s
    .replace(/\\ /g, ' ')
    .replace(/\\hspace\*?\{[^}]*\}/g, ' ')
    .replace(/\\[a-zA-Z]+(\{[^}]*\})?/g, '')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

function coverMeta(dir: string): Doc['meta'] {
  const tex = fs.readFileSync(path.join(dir, 'cover.tex'), 'utf8')
  const en = /Times New Roman 三号加粗[^\n]*\n\{[^\n]*\n([^\n]*)\\par\n([^\n]*)\\par\}/.exec(tex)
  const author = /\\kaishu\\bfseries\\fontsize\{18bp\}\{23\.4bp\}\\selectfont ([^\\]*)\\par/.exec(tex)?.[1]?.trim()
  const date = /\\fontsize\{14bp\}\{17bp\}\\selectfont ([^\n]*)\\par\}/.exec(tex)?.[1]
  return {
    titleEn: en ? `${texPlain(en[1]!)}\n${texPlain(en[2]!)}` : 'English Title of the Thesis\nSecond Line',
    studentId: texCmd(tex, 'coverStudentId') ?? '00000000000000',
    degreeType: texPlain(texCmd(tex, 'coverDegreeType') ?? '学术学位').replace(/\s/g, ''),
    author: author || '作者',
    advisor: texCmd(tex, 'coverAdvisor') ?? '导师',
    major: texCmd(tex, 'coverMajor') ?? '专业',
    coverDate: date ? texPlain(date) : '2026 年 5 月',
  }
}

/** cover.tex 的两份声明 → Doc 的声明部分。标题两行各拆成一个部分（装配时每个“声明的标题”开一个新部分），测排版器把它们并起来。 */
function coverDeclarations(dir: string): Part[] {
  const tex = fs.readFileSync(path.join(dir, 'cover.tex'), 'utf8')
  const out: Part[] = []
  const chunks = tex.split(/% =+ (原创性声明|著作权使用声明) =+/).slice(1)
  for (let i = 0; i < chunks.length; i += 2) {
    const key = i === 0 ? 'orig' : 'copy'
    const body = chunks[i + 1]!
    const title = /\\selectfont\n([^\n]*)\\par\n([^\n]*)\\par\}/.exec(body)
    if (!title) throw new Error('cover.tex 的声明标题认不出来（论文项目改了写法）')
    const paras = body
      .slice(body.indexOf('\\setlength{\\parindent}{2em}') + 27)
      .split('\\par')
      .map((s) => s.trim())
      .filter(Boolean)
    const blocks: Block[] = [
      { kind: 'heading', id: `${key}-t1`, level: 1, content: [{ t: 'text', text: texPlain(title[1]!) }] },
      { kind: 'heading', id: `${key}-t2`, level: 1, content: [{ t: 'text', text: texPlain(title[2]!) }] },
    ]
    let k = 0
    for (const p of paras) {
      if (p.startsWith('\\endgroup') || p.startsWith('}')) continue
      const text = texPlain(p.replace(/\\vspace\{[^}]*\}/g, ''))
      if (text) blocks.push({ kind: 'paragraph', id: `${key}-p${k++}`, role: /\\noindent/.test(p) ? 'signature' : 'body', content: [{ t: 'text', text }] })
    }
    out.push({ kind: 'declaration', id: `${key}-t1`, blocks: blocks.slice(0, 1), footnotes: [] })
    out.push({ kind: 'declaration', id: `${key}-t2`, blocks: blocks.slice(1), footnotes: [] })
  }
  return out
}

// ---- 从档案读目标 ----

const pair = (part: PartName) => ({ from: part, to: part })
function pt(part: PartName, prop: PropName, slot?: string): number | undefined {
  const it = findItem(profile, part, prop, { ...(slot ? { slot } : {}), ...(prop === '段前' ? { pair: pair(part) } : {}) })
  return it ? itemPt(it) : undefined
}
const val = (part: PartName, prop: PropName, slot?: string) => findItem(profile, part, prop, slot ? { slot } : {})?.value
const sizeOf = (part: PartName, slot?: string) => itemSizePt(findItem(profile, part, '字号', slot ? { slot } : {})!)!

/** 档案的字体名 → PDF 里的字体名（字库文件决定）。 */
const FAMILY: Record<string, RegExp> = { 宋体: /SimSun/, 黑体: /SimHei/, 楷体: /KaiTi/, 仿宋: /FangSong/, 'Times New Roman': /TimesNewRoman/, Arial: /Arial/ }
const isLatin = (c: string) => /[\x21-\x7e]/.test(c)
/**
 * 一行里的字体：加粗的中文字是浏览器合成的粗体（PDF 里是 Type3，看不出字族），只认粗细；其余认字族。
 * bold 为 'mixed' 时（段里有一部分加粗）不认粗细，不加粗的字照样认字族。
 */
function checkFonts(row: MuLine, cjk: string | undefined, latin: string | undefined, bold: boolean | 'mixed', at: string) {
  for (const ch of row.chars) {
    if (!ch.c.trim()) continue
    const f = ch.font.replace(/^[A-Z]{6}\+/, '')
    const fam = isLatin(ch.c) ? (latin ?? cjk) : cjk
    if (bold === true) expect(/Bold|T3/.test(f), `${at}「${ch.c}」应加粗：${f}`).toBe(true)
    else if (bold === 'mixed' && /Bold|T3/.test(f)) continue
    else {
      expect(/Bold|T3/.test(f), `${at}「${ch.c}」不应加粗：${f}`).toBe(false)
      if (fam && FAMILY[fam] && !(isLatin(ch.c) && !latin)) expect(f, `${at}「${ch.c}」`).toMatch(FAMILY[fam]!)
    }
  }
}

/** 声明页一种元素的属性，查找顺序同档案的约定：<声明>-<元素> → <元素> → <声明> → 通用。 */
function declProp(key: string, el: string, prop: PropName) {
  for (const slot of [`${key}-${el}`, el, key, undefined]) {
    const it = findItem(profile, '声明页', prop, slot ? { slot } : {})
    if (it) return it
  }
  return undefined
}
const ELEMENT: Record<string, string> = { T: 'title', P: 'body', H: 'heading', K: 'label', S: 'sign', D: 'date' }

interface Run {
  r: TypesetResult
  file: string
  lines: MuLine[][]
  shapes: { rules: MuBox[]; images: MuBox[] }
}

describe.skipIf(!HAS_BASE || (!THESIS || !FONTS))(baseTitle(skipTitle('前置部分：封面、声明、摘要逐项量（mutool）', { NLFM_THESIS_DIR: THESIS, NLFM_FONTS: FONTS })), () => {
  let dir: string
  /** A：封面由 meta 生成（本年度模板，有学位类别），声明全用模板文字。 */
  let a: Run
  /** B：封面照范文那一版的栏（没有学位类别、有论文提交日期），声明用论文自己的两份，人工智能声明用模板补。 */
  let b: Run
  let docB: Doc
  const sample = SAMPLE && fs.existsSync(SAMPLE) ? SAMPLE : undefined
  let sm: { lines: MuLine[][]; shapes: { rules: MuBox[]; images: MuBox[] } } | undefined
  /** 并排比的数（只有数值）。 */
  const table: string[] = []
  const side = (what: string, ours: number, theirs: number) => {
    table.push(`${what.padEnd(16, '　')} 我们 ${ours.toFixed(2).padStart(7)}  范文 ${theirs.toFixed(2).padStart(7)}  差 ${(ours - theirs).toFixed(2)}`)
    expect(near(ours, theirs, WORD), `${what}：我们 ${ours}，范文 ${theirs}`).toBe(true)
  }

  const run = async (doc: Doc, name: string): Promise<Run> => {
    const r = await typeset(doc, profile, { fonts: fontTableFromDir(FONTS!) })
    const file = path.join(dir, `${name}.pdf`)
    fs.writeFileSync(file, r.pdf)
    return { r, file, lines: muLines(mutoolChars(file)), shapes: muShapes(file, r.pageTable.length) }
  }

  beforeAll(async () => {
    expect(validateProfile(profile)).toEqual([])
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-test-front-'))
    // 论文目录里的校徽图按基线档案 id 的前缀起名（<前缀>-title.png）
    const emblem = path.join(THESIS!, `${BASE.id.split('-')[0]}-title.png`)
    const base = thesisDoc(THESIS!)
    const meta: Doc['meta'] = { ...base.meta, ...coverMeta(THESIS!), ...(fs.existsSync(emblem) ? { coverEmblem: emblem } : {}) }
    a = await run({ ...base, meta }, 'a')
    const { degreeType: _, ...old } = meta
    docB = { ...base, meta: { ...old, submitDate: '' }, parts: [...coverDeclarations(THESIS!), ...base.parts] }
    b = await run(docB, 'b')
    if (sample) {
      const pages = 9
      const lines = muLines(mutoolChars(sample)).slice(0, pages)
      sm = { lines, shapes: muShapes(sample, pages) }
    }
  }, 300_000)
  afterAll(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true })
  })

  const body = (ls: MuLine[]) => ls.filter((l) => l.size > 9.5)

  it('页序：封面、三份声明各占一张（背面空白），不编页码、没有页眉和线；之后是摘要', () => {
    for (const x of [a, b]) {
      const cover = x.r.pageTable.filter((p) => p.group === 'cover')
      expect(cover.map((p) => `${p.kind}${p.blank ? '-' : ''}`)).toEqual(['cover', 'cover-', 'declaration', 'declaration-', 'declaration', 'declaration-', 'declaration', 'declaration-'])
      for (const p of cover) {
        expect(p.number).toBeUndefined()
        expect(p.header).toBeUndefined()
        expect(x.lines[p.page - 1]!.filter((l) => Math.abs(l.size - 9) < 0.3), `第 ${p.page} 页`).toEqual([])
        expect(x.lines[p.page - 1]!.length > 0, `第 ${p.page} 页`).toBe(!p.blank)
        expect(x.shapes.rules.filter((r) => r.page === p.page)).toEqual([])
      }
      expect(x.r.pageTable[8]).toMatchObject({ group: 'front', kind: 'abstract-zh', number: 'I' })
      expect(x.r.cover?.converged).toBe(true)
      for (const res of x.r.cover!.residuals) expect(Math.abs(res.error), res.what).toBeLessThanOrEqual(TOL)
    }
  })

  it('全文核对照样通过；B 里论文自己的声明一字不改排进去，拆开的标题并成一页', () => {
    for (const x of [a, b]) expect(x.r.text).toEqual({ same: true, unmatched: [], missing: [], replacements: [] })
    const ids = docB.parts.filter((p) => p.kind === 'declaration').flatMap((p) => p.blocks.map((bl) => bl.id))
    for (const id of ids) {
      const e = b.r.map.find((m) => m.id === id)
      expect(e?.segments.length, id).toBe(1)
    }
    // 原创性声明的两行标题和正文在第 3 页，著作权声明在第 5 页
    expect(b.r.map.find((m) => m.id === 'orig-t1')!.segments[0]!.page).toBe(3)
    expect(b.r.map.find((m) => m.id === 'orig-p0')!.segments[0]!.page).toBe(3)
    expect(b.r.map.find((m) => m.id === 'copy-t2')!.segments[0]!.page).toBe(5)
    // 第 3、5 页 mutool 读到的字 = 文档里两份声明的字
    const declText = normText(docText({ ...docB, parts: docB.parts.filter((p) => p.kind === 'declaration') }))
    const got = [3, 5].flatMap((p) => b.lines[p - 1]!.map((l) => l.text)).join('')
    expect([...normText(got)].sort().join('')).toBe([...declText].sort().join(''))
    expect(a.r.warnings).toContain('原稿里没有声明页，用了学校模板的文字（原创性声明、著作权使用声明、人工智能工具声明）')
    expect(b.r.warnings).toContain('原稿里没有人工智能工具声明，用了学校模板的文字')
  })

  it('封面：每一栏的位置、行距、段前、字号、字体粗细、左边或居中、字距，校名题字的框（A，本年度模板）', () => {
    const rows = body(a.lines[0]!)
    // 期望的栏：学校编码 2 行、学位论文、学位类别、题目 1 行、英文题目 2 行、作者、指导教师等 4 栏、日期
    const slots = ['code', 'code', 'degree', 'degree-type', 'title', 'title-en', 'title-en', 'author', 'field', 'field', 'field', 'field', 'date']
    expect(rows.length).toBe(slots.length)
    let y = 0
    slots.forEach((slot, i) => {
      const row = rows[i]!
      const at = `封面第 ${i + 1} 行（${slot}）`
      const want = i === 0 ? pt('封面', '位置', slot)! : slots[i - 1] === slot ? y + pt('封面', '行距', slot)! : y + pt('封面', '段前', slot)!
      expect(near(row.y, want), `${at} 基线 ${row.y}，目标 ${want}`).toBe(true)
      y = want
      expect(near(row.size, sizeOf('封面', slot)), `${at} 字号 ${row.size}`).toBe(true)
      checkFonts(row, val('封面', '字体', slot) as string, val('封面', '西文字体', slot) as string | undefined, val('封面', '加粗', slot) === true, at)
      const left = pt('封面', '左边距', slot)
      if (val('封面', '对齐', slot) === 'left') expect(near(row.x0, left!), `${at} 左边 ${row.x0}`).toBe(true)
      else expect(near((row.x0 + row.x1) / 2, PAPER_W / 2), `${at} 没居中：${(row.x0 + row.x1) / 2}`).toBe(true)
    })
    // 学位论文：字与字之间另加 22.2 磅；学位类别：括号里的字之间加半个字
    const gaps = (row: MuLine) => row.chars.slice(1).map((c, k) => c.x0 - row.chars[k]!.x1)
    for (const g of gaps(rows[2]!)) expect(near(g, itemIndentPt(findItem(profile, '封面', '分隔符', { slot: 'degree' })!, sizeOf('封面', 'degree'))!), `学位论文的字距 ${g}`).toBe(true)
    for (const g of gaps(rows[3]!).slice(1, -1)) expect(near(g, sizeOf('封面', 'degree-type') / 2), `学位类别的字距 ${g}`).toBe(true)
    // 校名题字：档案给的框
    const img = a.shapes.images.filter((x) => x.page === 1)
    if (a.r.warnings.some((w) => w.includes('校名题字没有图片'))) expect(img).toEqual([])
    else {
      expect(img.length).toBe(1)
      const want = { top: pt('封面', '上边距', 'emblem')!, bottom: pt('封面', '下边距', 'emblem')!, x0: pt('封面', '左边距', 'emblem')!, x1: PAPER_W - pt('封面', '右边距', 'emblem')! }
      for (const k of ['top', 'bottom', 'x0', 'x1'] as const) expect(near(img[0]![k], want[k]), `题字 ${k} ${img[0]![k]}，目标 ${want[k]}`).toBe(true)
    }
  })

  it('封面（B，范文那一版的栏）：每一行的位置、字号、左边和范文同一页一致', () => {
    const rows = body(b.lines[0]!)
    expect(rows.length).toBe(13)
    if (!sm) return
    const theirs = body(sm.lines[0]!)
    expect(theirs.length).toBe(rows.length)
    const leftRows = new Set([0, 1, 7, 8, 9, 10, 11])
    rows.forEach((row, i) => {
      side(`封面第 ${i + 1} 行基线`, row.y, theirs[i]!.y)
      expect(near(row.size, theirs[i]!.size, WORD), `封面第 ${i + 1} 行字号 ${row.size} / ${theirs[i]!.size}`).toBe(true)
      if (leftRows.has(i)) side(`封面第 ${i + 1} 行左边`, row.x0, theirs[i]!.x0)
    })
    // 第 3 行“硕士学位论文”两边的字都一样，左右端都能比
    side('学位论文左端', rows[2]!.x0, theirs[2]!.x0)
    side('学位论文右端', rows[2]!.x1, theirs[2]!.x1)
    const [mine, their] = [b.shapes.images.filter((x) => x.page === 1)[0], sm.shapes.images.filter((x) => x.page === 1)[0]]
    if (mine && their) for (const k of ['top', 'bottom', 'x0', 'x1'] as const) side(`题字 ${k}`, mine[k], their[k])
  })

  it('声明页（A，模板文字）：标题位置、各元素的段前和行距、字号字体粗细、缩进、两端对齐、签名栏日期栏的位置', () => {
    const keys = ['original', 'copyright', 'ai'] as const
    keys.forEach((key, n) => {
      const page = 3 + 2 * n
      const rows = body(a.lines[page - 1]!)
      const paras = String(findItem(profile, '声明页', '内容', { slot: key })!.value)
        .split('\n')
        .map((l) => ({ kind: l[0]!, text: l.slice(2).replace(/\*\*/g, ''), mixed: l.includes('**') }))
      let k = 0
      let prev: { kind: string; y: number } | undefined
      for (const para of paras) {
        const el = ELEMENT[para.kind]!
        const size = itemSizePt(declProp(key, el, '字号')!)!
        const pitch = itemPt(declProp(key, el, '行距')!)!
        const before = findItem(profile, '声明页', '段前', { slot: `${key}-${el}`, pair: pair('声明页') }) ?? findItem(profile, '声明页', '段前', { slot: el, pair: pair('声明页') })
        const indent = para.kind === 'T' ? 0 : (itemIndentPt(declProp(key, el, '首行缩进')!, size) ?? 0)
        const align = declProp(key, el, '对齐')?.value
        const bold = declProp(key, el, '加粗')?.value === true
        const font = declProp(key, el, '字体')?.value as string
        // 这一段占的行：按字数往下取（模板文字是档案里的，不是论文内容）
        const want = normText(para.text)
        const mine: MuLine[] = []
        let got = ''
        while (got.length < want.length && k < rows.length) {
          mine.push(rows[k]!)
          got += normText(rows[k++]!.text)
        }
        const at = `${key} 第 ${page} 页「${para.text.slice(0, 8)}」`
        expect(got, at).toBe(want)
        const first = prev ? prev.y + (prev.kind === para.kind ? pitch : before ? itemPt(before)! : pitch) : itemPt(declProp(key, 'title', '位置')!)!
        expect(near(mine[0]!.y, first), `${at} 首行基线 ${mine[0]!.y}，目标 ${first}`).toBe(true)
        mine.forEach((row, j) => {
          if (j) expect(near(row.y - mine[j - 1]!.y, pitch), `${at} 行距 ${row.y - mine[j - 1]!.y}`).toBe(true)
          expect(near(row.size, size), `${at} 字号 ${row.size}`).toBe(true)
          checkFonts(row, font, undefined, para.mixed ? 'mixed' : bold, at)
          expect(row.x1 <= PAPER_W - 90 + TOL, `${at} 超出右边 ${row.x1}`).toBe(true)
          // 两端对齐：除末行外每行都顶到右边
          if (align === 'justify' && j < mine.length - 1) expect(near(row.x1, PAPER_W - 90), `${at} 第 ${j + 1} 行右端 ${row.x1}`).toBe(true)
        })
        // 左边：居中的看中线（行首行尾的半角空格占半个字宽），其余看首行缩进（行首的半角空格同样算）
        const lead = /^ */.exec(para.text)![0].length * (size / 2)
        const tail = / *$/.exec(para.text)![0].length * (size / 2)
        if (align === 'center') expect(near((mine[0]!.x0 - lead + mine[0]!.x1 + tail) / 2, PAPER_W / 2), `${at} 没居中`).toBe(true)
        else expect(near(mine[0]!.x0, 90 + indent + lead), `${at} 首行左边 ${mine[0]!.x0}，目标 ${90 + indent + lead}`).toBe(true)
        for (const row of mine.slice(1)) expect(near(row.x0, 90), `${at} 续行左边 ${row.x0}`).toBe(true)
        prev = { kind: para.kind, y: mine.at(-1)!.y }
      }
      expect(k, `${key}：页上多出了行`).toBe(rows.length)
    })
  })

  it('声明页和范文：原创性声明标题的位置同范文（范文的声明是旧模板，正文版式不比）', () => {
    if (!sm) return
    side('原创性声明标题基线', body(a.lines[2]!)[0]!.y, body(sm.lines[2]!)[0]!.y)
    side('原创性声明标题基线（B）', body(b.lines[2]!)[0]!.y, body(sm.lines[2]!)[0]!.y)
  })

  it('摘要：标题位置、标题到正文、正文行距和段距 24.45、缩进、两端对齐、关键词的位置；字号字体', () => {
    for (const [kind, part, title] of [
      ['abstract-zh', '中文摘要', 117.7],
      ['abstract-en', '英文摘要', 117.9],
    ] as const) {
      const pages = a.r.pageTable.filter((p) => p.kind === kind && !p.blank).map((p) => p.page)
      const rows = pages.flatMap((p) => body(a.lines[p - 1]!).map((l) => ({ ...l, page: p })))
      const head = rows[0]!
      const titleAt = itemPt(findItem(profile, part, '位置', { slot: 'title' })!)!
      expect(titleAt).toBe(title)
      expect(near(head.y, titleAt), `${part}标题基线 ${head.y}`).toBe(true)
      const gap = itemPt(findItem(profile, part, '段前', { pair: { from: '一级标题', to: part } })!)!
      const pitch = itemPt(findItem(profile, part, '行距')!)!
      const size = sizeOf(part)
      const kw = rows.findIndex((l) => /^(关键词|KEYWORDS|KEY WORDS)/i.test(normText(l.text)))
      expect(kw, `${part}没有关键词行`).toBeGreaterThan(1)
      const text = rows.slice(1, kw)
      expect(near(text[0]!.y, head.y + gap), `${part}正文首行 ${text[0]!.y}，目标 ${head.y + gap}`).toBe(true)
      // 行距、段距（段与段之间不另加）都是 24.45：逐行 24.4、24.5 交替
      text.forEach((row, j) => {
        const at = `${part}第 ${j + 1} 行`
        if (j && row.page === text[j - 1]!.page) expect(near(row.y - text[j - 1]!.y, pitch), `${at} 行距 ${row.y - text[j - 1]!.y}`).toBe(true)
        expect(near(row.size, size), `${at} 字号`).toBe(true)
        // 英文摘要不带 slot 的“西文字体”是标题用的（Arial），正文的西文同正文
        checkFonts(row, val(part, '字体') as string, (part === '英文摘要' ? val('正文', '西文字体') : val(part, '西文字体')) as string, false, at)
        // 每段首行缩进两个字，续行顶左边；两端对齐，段末行以外都顶到右边
        const isFirst = near(row.x0, 90 + 2 * size)
        expect(isFirst || near(row.x0, 90), `${at} 左边 ${row.x0}`).toBe(true)
        const next = text[j + 1]
        if (next && !near(next.x0, 90 + 2 * size)) expect(near(row.x1, PAPER_W - 90), `${at} 右端 ${row.x1}`).toBe(true)
      })
      // 每页第一行之后的跨页：下一页首行接正文位置，不另比
      const k = rows[kw]!
      const last = rows[kw - 1]!
      const kwGap = itemPt(findItem(profile, '关键词', '段前', { pair: { from: part, to: '关键词' } })!)!
      if (k.page === last.page) expect(near(k.y - last.y, kwGap), `${part}关键词前 ${k.y - last.y}，目标 ${kwGap}`).toBe(true)
      expect(near(k.x0, 90 + itemIndentPt(findItem(profile, '关键词', '首行缩进')!, sizeOf('关键词'))!), `${part}关键词左边 ${k.x0}`).toBe(true)
      expect(near(k.size, sizeOf('关键词')), `${part}关键词字号`).toBe(true)
    }
    // 英文摘要的标题用 Arial 加粗，正文的西文同正文（Times New Roman）
    const en = a.r.pageTable.find((p) => p.kind === 'abstract-en')!.page
    const [head, first] = body(a.lines[en - 1]!)
    expect(head!.fonts.join()).toMatch(/Arial-Bold/)
    expect(first!.fonts.join()).toMatch(/TimesNewRoman/)
    expect(a.r.calibration.converged).toBe(true)
  })

  it('前置部分的页眉、页码、页眉线按档案的 .front 项；正文部分不受影响', () => {
    const header = (x: Run, page: number) => x.lines[page - 1]!.filter((l) => Math.abs(l.size - 9) < 0.3 && l.y < 100)
    const footer = (x: Run, page: number) => x.lines[page - 1]!.filter((l) => Math.abs(l.size - 9) < 0.3 && l.y > 700)
    const frontItem = (id: string) => profile.items.find((x) => x.id === id)!
    // 正文的值：同一部位同一属性、id 不以 .front 结尾的那条
    const mainPt = (part: PartName, prop: PropName) => itemPt(profile.items.find((x) => x.part === part && x.prop === prop && !x.slot && !x.pair && !x.id.endsWith('.front'))!)!
    const front = { header: mainPt('页眉', '位置'), number: mainPt('页码', '位置') }
    const fr = { header: itemPt(frontItem('header.position.front'))!, number: itemPt(frontItem('pagenum.position.front'))!, rule: (frontItem('header.rule.front').check as { target: { top: number; thickness: number; even: number } }).target }
    for (const p of a.r.pageTable.filter((x) => x.group !== 'cover')) {
      const isFront = p.group === 'front'
      const at = `第 ${p.page} 页（${p.group}）`
      const [h] = header(a, p.page)
      const [n] = footer(a, p.page)
      expect(near(h!.y, isFront ? fr.header : front.header), `${at} 页眉 ${h!.y}`).toBe(true)
      expect(near(n!.y, isFront ? fr.number : front.number), `${at} 页码 ${n!.y}`).toBe(true)
      const rule = a.shapes.rules.filter((r) => r.page === p.page)
      expect(rule.length, at).toBe(1)
      if (isFront) {
        expect(near(rule[0]!.top, fr.rule.top, 0.01), `${at} 线 ${rule[0]!.top}`).toBe(true)
        expect(near(rule[0]!.bottom - rule[0]!.top, p.page % 2 ? fr.rule.thickness : fr.rule.even, 0.01), `${at} 线粗 ${rule[0]!.bottom - rule[0]!.top}`).toBe(true)
      }
    }
    expect(a.r.furniture.converged).toBe(true)
    if (!sm) return
    // 范文第 7 页是中文摘要的第一页
    const zh = a.r.pageTable.find((p) => p.kind === 'abstract-zh')!.page
    const their = sm.lines[6]!
    side('摘要页眉基线', header(a, zh)[0]!.y, their.find((l) => Math.abs(l.size - 9) < 0.3 && l.y < 100)!.y)
    side('摘要页码基线', footer(a, zh)[0]!.y, their.find((l) => Math.abs(l.size - 9) < 0.3 && l.y > 700)!.y)
    const [mr, tr] = [a.shapes.rules.find((r) => r.page === zh)!, sm.shapes.rules.find((r) => r.page === 7)!]
    side('摘要页眉线上沿', mr.top, tr.top)
    side('摘要页眉线粗', mr.bottom - mr.top, tr.bottom - tr.top)
    // 偶数页（摘要第二页、英文摘要第二页）的线
    const [me, te] = [a.shapes.rules.find((r) => r.page === zh + 3)!, sm.shapes.rules.find((r) => r.page === 8)!]
    side('前置偶数页线上沿', me.top, te.top)
    side('前置偶数页线粗', me.bottom - me.top, te.bottom - te.top)
  })

  it('摘要和范文同一页：标题、正文前几行、首行缩进', () => {
    if (!sm) return
    for (const [kind, sp] of [
      ['abstract-zh', 7],
      ['abstract-en', 9],
    ] as const) {
      const page = a.r.pageTable.find((p) => p.kind === kind)!.page
      const mine = body(a.lines[page - 1]!)
      const theirs = body(sm.lines[sp - 1]!)
      expect(near(theirs[0]!.size, 15, WORD), `范文第 ${sp} 页不是摘要页`).toBe(true)
      const name = kind === 'abstract-zh' ? '中文摘要' : '英文摘要'
      side(`${name}标题基线`, mine[0]!.y, theirs[0]!.y)
      for (let i = 1; i <= 6; i++) side(`${name}第 ${i} 行基线`, mine[i]!.y, theirs[i]!.y)
      side(`${name}首行左边`, mine[1]!.x0, theirs[1]!.x0)
    }
  })

  it('并排表（只有数值）', () => {
    if (sm) console.log(`和范文同一页并排（pt）：\n${table.join('\n')}`)
    expect(sm ? table.length : 0).toBe(sm ? 50 : 0)
  })
})
