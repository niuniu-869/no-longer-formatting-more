import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { checkQuotes, findItem, validateProfile } from '../src/profile.ts'
import { loadProfile, zjuGraduate, zjuUndergraduate } from '../src/profiles/index.ts'
import { declLook, declOrder, declTemplate, hasDeclLayout } from '../src/render/parts/declaration.ts'
import { hasCoverLayout, resolveCover } from '../src/render/parts/cover.ts'
import { type FormCell, formPage, formRows } from '../src/render/parts/form.ts'
import { resolveLayout } from '../src/render/layout.ts'
import { resolveToc } from '../src/render/parts/toc.ts'
import { MAT, MAT_NOTE } from '../src/profiles/zju-undergraduate.shared.ts'
import { skipTitle } from './helpers/skip.ts'

const SPEC_TXT = path.resolve(import.meta.dirname, '../../reference/zju-format-spec.txt')
const UG_TXT = path.resolve(import.meta.dirname, '../../reference/zju-undergraduate-spec.txt')
/** 学校规范的文字版不随发布包走：没有时逐字核对原句的用例跳过。 */
const HAS_SPEC = fs.existsSync(SPEC_TXT)
const HAS_UG = fs.existsSync(UG_TXT)
const squash = (s: string) => s.replace(/\s+/g, '')
const ZJ_NOTE = '量自社区模板 zjuthesis 的示例成品，不是学校官方范文；量了 '
const OFF_NOTE = '量自研究生院发的规则 PDF 原件的附件样式页（官方，Word 排的），量了 '

describe('zju-graduate', () => {
  it('通过档案校验，能按名字取', () => {
    expect(validateProfile(zjuGraduate)).toEqual([])
    expect(loadProfile('zju-graduate')).toBe(zjuGraduate)
    expect(zjuGraduate.name).toBe('浙江大学研究生学位论文')
    expect(new Set(zjuGraduate.items.map((x) => x.id)).size).toBe(zjuGraduate.items.length)
  })

  it('每条都有说法和出处；量自 zjuthesis 的注明不是官方范文、量自官方原件的注明是哪份，都写量了几处', () => {
    for (const it of zjuGraduate.items) {
      expect(it.say.trim(), it.id).not.toBe('')
      const s = it.source
      if (s.kind === 'spec') expect(s.ref.quote, it.id).toBeTruthy()
      else if (s.kind === 'sample') {
        if (s.measured.startsWith('研究生院')) expect(it.note, it.id).toMatch(new RegExp(`^${OFF_NOTE}\\d+ 处`))
        else {
          expect(s.measured, it.id).toMatch(/^zjuthesis/)
          expect(it.note, it.id).toMatch(new RegExp(`^${ZJ_NOTE}\\d+ 处`))
        }
      } else if (s.kind === 'default') expect(s.why, it.id).toBeTruthy()
      else expect.unreachable(`${it.id} 的出处不该是 ${s.kind}`)
    }
  })

  it.skipIf(!HAS_SPEC)(skipTitle('引的规则原句都能在规则全文里逐字找到', { 'reference/zju-format-spec.txt': HAS_SPEC }), () => {
    expect(checkQuotes(zjuGraduate, fs.readFileSync(SPEC_TXT, 'utf8'))).toEqual([])
    expect(checkQuotes(zjuGraduate, '无关的文字').length).toBeGreaterThan(80)
  })

  it.skipIf(!HAS_SPEC)(skipTitle('声明的标准文字逐字取自规则附件 3', { 'reference/zju-format-spec.txt': HAS_SPEC }), () => {
    const hay = squash(fs.readFileSync(SPEC_TXT, 'utf8'))
    for (const key of ['original', 'copyright'] as const) {
      const paras = declTemplate(zjuGraduate, key)!
      expect(paras.length, key).toBeGreaterThan(2)
      for (const p of paras) {
        const text = p.content.map((x) => (x.t === 'text' ? x.text : '')).join('')
        expect(hay.includes(squash(text)), `${key} ${p.kind}|${text}`).toBe(true)
      }
    }
    expect(declOrder(zjuGraduate)).toEqual(['original', 'copyright'])
  })

  it('排版器能从它解出版心、样式、目录、封面和声明', () => {
    const spec = resolveLayout(zjuGraduate, ['正文', '一级标题', '二级标题', '三级标题', '四级标题', '参考文献', '表题', '表内文字', '图题', '公式', '脚注', '中文摘要', '英文摘要', '关键词'])
    expect(spec.linesPerPage).toBe(29)
    expect(spec.styles.get('正文')).toMatchObject({ cjk: '仿宋', latin: 'Times New Roman', size: 12, pitch: 23.4, indent: 24, align: 'justify' })
    expect(spec.styles.get('一级标题')).toMatchObject({ cjk: '仿宋', size: 15, bold: true, align: 'left', start: 'page', position: 133.15, labelGap: 15 })
    expect(spec.styles.get('二级标题')).toMatchObject({ size: 14, bold: true, labelGap: 14 })
    expect(spec.styles.get('三级标题')).toMatchObject({ size: 12, bold: false })
    // 参考文献、正文都不能带“另起页”（带了每一块都会另起一页）
    for (const p of ['正文', '参考文献', '公式'] as const) expect(spec.styles.get(p)!.start, p).toBeUndefined()
    // 引用标注的位置照原稿（规则没有规定必须上标）
    expect(spec.cite).toEqual({ size: 8, position: 'asis' })
    expect(spec.footnote).toMatchObject({ size: 10.5, bottom: 747.14, clear: 31.4 })
    expect(spec.equation).toEqual({ numberOut: 0 })
    expect(spec.gaps.find((g) => g.from === '一级标题' && g.to === '正文')).toMatchObject({ value: 29.53, item: 'gap.h1-body' })

    const toc = resolveToc(zjuGraduate, spec)
    expect(toc).toMatchObject({ depth: 2, pitch: 23.4 })

    expect(hasCoverLayout(zjuGraduate)).toBe(true)
    // 封面是填写式的（栏目表加下划线，render/parts/form.ts）：左右两栏，栏目值写在下划线上
    const rows = formRows(zjuGraduate, '封面', 'rows')!
    const lines = rows.filter((r): r is FormCell[] => Array.isArray(r))
    expect(lines[0]!.map((c) => c.text)).toEqual(['分类号：', '单位代码：'])
    expect(lines[0]![1]!.value).toBe('{schoolCode|10335}')
    expect(lines.filter((r) => r[0]!.slot === 'field').map((r) => r[0]!.text)).toEqual(['申请人姓名：', '指导教师：', '合作导师：', '专业名称：', '研究方向：', '所在学院：'])
    const page = formPage(zjuGraduate, '封面', rows, { title: '题', titleEn: 'T' }, 0, { width: 595.276 }, '封面')
    const box = (text: string) => page.boxes.find((b) => b.text.startsWith(text))!
    expect(box('中文论文题目：').style).toMatchObject({ cjk: '仿宋', size: 18, bold: true })
    expect([...page.valueLooks.values()]).toEqual([{ cjk: '仿宋', latin: 'Times New Roman', size: 16, bold: true }])
    expect(page.lines.get(box('中文论文题目：').id)).toMatchObject({ x0: 251.41, count: 2, align: 'center', offset: 4.08 })
    expect(page.images.map((x) => [x.top, x.bottom, x.left, x.right])).toEqual([
      [132.95, 214.46, 148.82, 148.81],
      [260.09, 349.38, 252.99, 253],
    ])

    expect(hasDeclLayout(zjuGraduate)).toBe(true)
    expect(declLook(zjuGraduate, 'original', 'T')).toMatchObject({ cjk: '宋体', size: 18, bold: false, align: 'center', position: 94.75 })
    expect(declLook(zjuGraduate, 'original', 'P')).toMatchObject({ cjk: '宋体', size: 12, pitch: 23.4, indent: 24, before: 56.28 })
    expect(declLook(zjuGraduate, 'copyright', 'S')).toMatchObject({ before: 68.46 })
  })

  it('满页正文的首末行和行数对得上（版心一致）', () => {
    const top = findItem(zjuGraduate, '页边距', '上边距')!.value as number
    const bottom = findItem(zjuGraduate, '页边距', '下边距')!.value as number
    const lines = findItem(zjuGraduate, '正文', '数量')!.value as number
    const pitch = findItem(zjuGraduate, '正文', '行距')!.value as number
    expect(top + (lines - 1) * pitch).toBeCloseTo(bottom, 2)
  })
})

describe('zju-undergraduate', () => {
  const p = zjuUndergraduate
  const TPL_NOTE = '读自官方 Word 模板的样式设置，没有在 Word 里量过排出来的结果。'

  it('通过档案校验，能按名字取', () => {
    expect(validateProfile(p)).toEqual([])
    expect(loadProfile('zju-undergraduate')).toBe(p)
    expect(p.name).toBe('浙江大学本科生毕业论文（设计）')
    expect(new Set(p.items.map((x) => x.id)).size).toBe(p.items.length)
  })

  it('每条都有说法和出处；读自官方模板和由模板换算的都注明没有在 Word 里量过', () => {
    for (const it of p.items) {
      expect(it.say.trim(), it.id).not.toBe('')
      const s = it.source
      if (s.kind === 'spec') expect(s.ref.quote, it.id).toBeTruthy()
      else if (s.kind === 'sample') {
        // 读自官方参考格式，或量自材料学院 2025 年模板的 PDF（只在样式设置和参考格式相同的部位）
        if (s.measured.startsWith(MAT)) expect(it.note?.startsWith(MAT_NOTE), it.id).toBe(true)
        else {
          expect(s.measured, it.id).toMatch(/^官方参考格式/)
          expect(it.note, it.id).toMatch(new RegExp(`^${TPL_NOTE}`))
        }
      } else if (s.kind === 'default') {
        expect(s.why, it.id).toBeTruthy()
        if (s.why.startsWith('由官方 Word 模板的设置换算')) expect(it.note, it.id).toMatch(new RegExp(`^${TPL_NOTE}`))
      } else expect.unreachable(`${it.id} 的出处不该是 ${s.kind}`)
    }
  })

  it.skipIf(!HAS_UG)(skipTitle('引的规则和参考格式原句都能在全文里逐字找到', { 'reference/zju-undergraduate-spec.txt': HAS_UG }), () => {
    expect(checkQuotes(p, fs.readFileSync(UG_TXT, 'utf8'))).toEqual([])
    expect(checkQuotes(p, '无关的文字').length).toBeGreaterThan(100)
  })

  it.skipIf(!HAS_UG)(skipTitle('承诺书的标准文字逐字取自参考格式', { 'reference/zju-undergraduate-spec.txt': HAS_UG }), () => {
    const hay = squash(fs.readFileSync(UG_TXT, 'utf8'))
    const paras = declTemplate(p, 'original')!
    expect(paras.map((x) => x.kind).join('')).toBe('TPPPPPPSD')
    for (const x of paras) {
      const text = x.content.map((c) => (c.t === 'text' ? c.text : '')).join('')
      expect(hay.includes(squash(text)), `${x.kind}|${text}`).toBe(true)
    }
    expect(declOrder(p)).toEqual(['original'])
  })

  it('排版器能从它解出版心、样式、目录、封面和承诺书', () => {
    const spec = resolveLayout(p, ['正文', '一级标题', '二级标题', '三级标题', '四级标题', '参考文献', '表题', '表内文字', '图题', '公式', '脚注', '中文摘要', '英文摘要', '关键词'])
    expect(spec.linesPerPage).toBe(29)
    expect(spec.styles.get('正文')).toMatchObject({ cjk: '仿宋', latin: 'Times New Roman', size: 12, pitch: 23.4, indent: 24, align: 'justify' })
    expect(spec.styles.get('一级标题')).toMatchObject({ cjk: '仿宋', size: 16, bold: true, align: 'left', start: 'page', position: 102.61, pitch: 31.2 })
    expect(spec.styles.get('二级标题')).toMatchObject({ size: 15, bold: true })
    expect(spec.styles.get('三级标题')).toMatchObject({ size: 14, bold: true })
    expect(spec.styles.get('表题')).toMatchObject({ cjk: '宋体', size: 10.5, bold: true, align: 'center' })
    expect(spec.styles.get('表内文字')).toMatchObject({ cjk: '宋体', size: 10.5, pitch: 15.6 })
    expect(spec.styles.get('参考文献')).toMatchObject({ cjk: '宋体', size: 10.5, pitch: 15.6 })
    for (const x of ['正文', '参考文献', '公式'] as const) expect(spec.styles.get(x)!.start, x).toBeUndefined()
    expect(spec.footnote).toMatchObject({ size: 10.5, bottom: 744.17, clear: 31.4 })
    expect(spec.gaps.find((g) => g.from === '一级标题' && g.to === '正文')).toMatchObject({ value: 33.63, item: 'gap.h1-body' })
    expect(spec.gaps.find((g) => g.from === '表内文字' && g.to === '正文')).toMatchObject({ value: 43.45 })

    expect(resolveToc(p, spec)).toMatchObject({ depth: 3, pitch: 23.4, levels: { 1: { cjk: '黑体' }, 2: { cjk: '仿宋', indent: 10.5 } } })

    expect(hasCoverLayout(p)).toBe(true)
    const cover = resolveCover(p, { width: 595.276 })
    expect(cover.fieldRows.map((r) => r[1].trim())).toEqual(['姓名与学号', '指导教师', '年级与专业', '所在学院'])
    expect(cover.slots.title).toMatchObject({ cjk: '仿宋', size: 16, bold: true, align: 'left' })
    expect(cover.slots.degree).toMatchObject({ cjk: '黑体', size: 26, bold: true })
    expect(cover.slots['title-en']).toBeUndefined()

    expect(hasDeclLayout(p)).toBe(true)
    expect(declLook(p, 'original', 'T')).toMatchObject({ cjk: '仿宋', size: 16, bold: true, align: 'center', position: 102.61 })
    expect(declLook(p, 'original', 'P')).toMatchObject({ cjk: '仿宋', size: 14, pitch: 31.2, indent: 28, before: 38.28 })
    expect(declLook(p, 'original', 'D')).toMatchObject({ align: 'center', indent: 0 })
  })

  it('本科封面使用填写式栏目表，姓名和学号都在固定下划线上', () => {
    const rows = formRows(p, '封面', 'rows')!
    expect(rows.filter((r): r is FormCell[] => Array.isArray(r)).map((r) => r[0]!.text)).toEqual(['涉密论文 □   公开论文 □', undefined, '题目', '姓名与学号', '指导教师', '年级与专业', '所在学院', '提交日期'])
    const page = formPage(p, '封面', rows, { title: '题', author: '张三', studentId: '3200100000', advisor: '李老师', major: '2022 级 法学', college: '法学院', submitDate: '2026 年 5 月' }, 0, { width: 595.276 }, '封面')
    expect(page.lines.size).toBeGreaterThanOrEqual(5)
    expect(page.boxes.some((b) => b.text.includes('张三') && b.text.includes('3200100000'))).toBe(true)
  })

  it('满页正文的首末行和行数对得上（版心一致）', () => {
    const top = findItem(p, '页边距', '上边距')!.value as number
    const bottom = findItem(p, '页边距', '下边距')!.value as number
    const lines = findItem(p, '正文', '数量')!.value as number
    const pitch = findItem(p, '正文', '行距')!.value as number
    expect(top + (lines - 1) * pitch).toBeCloseTo(bottom, 2)
  })
})
