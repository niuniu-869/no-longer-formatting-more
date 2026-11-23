// 回归：每一份内置档案都能把合成样例整本排出来（SPEC 3.14 第 6 条），只用合成数据，只依赖 NLFM_FONTS。
// 档案按 BUILTIN_PROFILES 逐份跑，新登记的档案自动覆盖到。每份两种文档：带“别的学校写法”的原稿封面和声明、不带。
// 断言：typeset 不报错（命令行退出码不是 1）、正文流文字一致（退出码不是 3）；填写式封面的档案把原稿的封面、声明块逐块列进 leftOut，
// 照排原稿封面的档案（generic-cn 这类）不列；旁边没有图的图题按图题的格式排成一段，列成要人看的事；落在章里的原目录条目
// 逐条记进 text.replacements（kind 是 static-toc）；“××××……”占位的段落两端齐；起始规则点名了声明的档案，声明页编前置部分的第一个页码。
// 另外几条只跑浙大的档案：题目太长折行、栏目值长到排出纸外，照样出 PDF，列成要人看的事；研究生封面英文题目折成三行，下面各栏往下移。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fontTableFromDir, type FontTable } from '../src/fonts.ts'
import { normText } from '../src/model.ts'
import { findItem, itemPt, itemSizePt } from '../src/profile.ts'
import { BUILTIN_PROFILES, zjuGraduate, zjuUndergraduate } from '../src/profiles/index.ts'
import { typeset } from '../src/render/index.ts'
import { formRows } from '../src/render/parts/form.ts'
import { formatPageNumber, presence, resolveFurniture } from '../src/render/page/style.ts'
import { mutoolChars } from './helpers/mutool.ts'
import { COVER_BLOCK_IDS, COVER_META, coverDoc, STRAY_TOC_IDS } from './helpers/regress-cover-doc.ts'

const FONTS = process.env.NLFM_FONTS

describe('档案：脚注区在页码上面，不压页码', () => {
  for (const [id, profile] of Object.entries(BUILTIN_PROFILES))
    it(id, () => {
      const pt = (x: string) => itemPt(profile.items.find((it) => it.id === x)!)!
      const size = itemSizePt(profile.items.find((it) => it.id === 'pagenum.size')!)!
      // 最后一行脚注的基线要比页码的字顶还高
      expect(pt('fn.bottom')).toBeLessThan(pt('pagenum.position') - size)
    })
})

describe.skipIf(!FONTS)('回归：每一份内置档案都能整本排出合成样例（带和不带原稿的封面、声明）', () => {
  let dir: string
  let fonts: FontTable
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-regress-profiles-'))
    fonts = fontTableFromDir(FONTS!)
  })
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  for (const [id, profile] of Object.entries(BUILTIN_PROFILES)) {
    for (const withCover of [true, false]) {
      it(`${id}：${withCover ? '带' : '不带'}原稿的封面和声明`, async () => {
        const doc = coverDoc(dir, { withCover, orphan: withCover })
        const r = await typeset(doc, profile, { fonts, workDir: dir })
        expect(r.text, r.warnings.join('\n')).toMatchObject({ same: true, unmatched: [], missing: [] })
        expect(r.pages.length).toBeGreaterThan(5)
        const form = !!formRows(profile, '封面', 'rows')
        // 落在章里的原目录条目：逐条记进 replacements，不能同时塞进 leftOut
        const stray = withCover ? STRAY_TOC_IDS : []
        expect(r.text.replacements.filter((x) => x.kind === 'static-toc').map((x) => x.id)).toEqual(stray)
        expect(r.leftOut.filter((x) => x.kind === 'toc-entry')).toEqual([])
        if (withCover)
          expect(r.warnings.some((w) => w.includes(`有 ${stray.length} 条原稿静态目录条目`) && w.includes('text.replacements'))).toBe(true)
        const own = r.leftOut.filter((x) => x.kind !== 'toc-entry')
        if (withCover && form) {
          // 填写式封面：原稿的封面、声明块一块不落地列进 leftOut，成品上没有它们的字
          expect(own.map((x) => x.id).sort()).toEqual([...COVER_BLOCK_IDS].sort())
          const file = path.join(dir, `${id}.pdf`)
          fs.writeFileSync(file, r.pdf)
          const all = normText(mutoolChars(file).flat().map((c) => c.c).join(''))
          expect(all).not.toContain('合成大学')
          expect(all).toContain(normText(COVER_META.title!))
        } else expect(own).toEqual([])
        // 声明页：起始规则点名了“声明”的档案，声明页有页码（前置部分的第一个），前置部分接着编；没点名的不编
        const pn = resolveFurniture(profile).furniture.pagenum
        const decl = r.pageTable.find((x) => x.kind === 'declaration')
        const front = r.pageTable.find((x) => x.group === 'front' && !x.blank)
        if (decl && pn) {
          if (presence(profile, '页码').kinds.includes('declaration')) {
            expect(decl.number).toBe(formatPageNumber(1, pn.formats.front))
            expect(front?.number).toBe(formatPageNumber(2, pn.formats.front))
          } else expect(decl.number).toBeUndefined()
        }
        // 正文流里的块都在对照表里，有位置
        for (const bid of ['c1p1', 'tb1', 'fg1', 'r3', 'akp']) expect(r.map.find((e) => e.id === bid)?.segments.length, bid).toBeGreaterThan(0)
        // 引用标注：原稿上标的 [1] 是上标；原稿平排的 [2] 在“照原稿”的档案里平排，其他档案按档案排成上标或平排
        const runs = r.pages.flatMap((pg) => pg.lines.flatMap((l) => l.runs))
        const sup = (cite: string) => runs.find((x) => x.text.includes(cite))?.script === 'super'
        const pos = profile.items.find((x) => x.part === '引用标注' && x.prop === '位置')?.value
        expect(sup('[1]')).toBe(pos !== 'inline')
        expect(sup('[2]')).toBe(pos === 'asis' ? false : pos !== 'inline')
        if (withCover) {
          // 旁边没有图的图题：按图题的格式排了一段，要人看
          const orph = r.map.find((e) => e.id === 'orph')!
          const cap = r.map.find((e) => e.id === 'fg1c')!
          expect(orph.part).toBe('图题')
          expect(orph.segments[0]!.x0 + orph.segments[0]!.x1).toBeCloseTo(cap.segments[0]!.x0 + cap.segments[0]!.x1, 0)
          expect(r.review.some((x) => x.where.includes('orph') && x.what.includes('旁边没有读到图') && x.page === orph.segments[0]!.page)).toBe(true)
          // “××××……”占位的段落：除末行外各行顶到版心右边（和正文的满行一样）
          const fill = r.map.find((e) => e.id === 'fill')!
          const body = r.map.find((e) => e.id === 'c1p2')!
          const rightOf = (id: string, page: number, y: number) => r.pages[page - 1]!.lines.find((l) => Math.abs(l.baseline - y) < 0.05)!.x1
          const full = rightOf('c1p2', body.segments[0]!.page, body.segments[0]!.baselines[0]!)
          const fs = fill.segments.flatMap((sg) => sg.baselines.map((y) => ({ page: sg.page, y }))).slice(0, -1)
          expect(fs.length).toBeGreaterThan(1)
          for (const x of fs) expect(Math.abs(rightOf('fill', x.page, x.y) - full), `${x.page}@${x.y}`).toBeLessThan(0.6)
        }
      })
    }
  }

  it('浙大本科：题目折成两行、只有一条下划线，照样排出来，下面的栏整体下移，列成要人看的事', async () => {
    const meta = { ...COVER_META, title: '合成回归测试用的一个非常非常长的论文题目需要折成两行才能放得下' }
    const short = await typeset(coverDoc(dir, { withCover: false }), zjuUndergraduate, { fonts, workDir: dir })
    const r = await typeset(coverDoc(dir, { withCover: false, meta }), zjuUndergraduate, { fonts, workDir: dir })
    expect(r.text.same).toBe(true)
    const w = r.review.find((x) => x.page === 1 && x.what.includes('折成 2 行'))
    expect(w, JSON.stringify(r.review)).toBeDefined()
    expect(w!.over).toBeGreaterThan(0)
    // 下面各栏往下推了题目的一行（cover.title.pitch）
    const baseOf = (res: typeof r, text: string) => res.pages[0]!.lines.find((l) => normText(l.text).startsWith(text))!.baseline
    const pitch = zjuUndergraduate.items.find((x) => x.id === 'cover.title.pitch')!.value as number
    expect(baseOf(r, '姓名与学号') - baseOf(short, '姓名与学号')).toBeCloseTo(pitch, 1)
  })

  it('浙大研究生：英文题目折成三行，下面各栏、日期跟着往下移一行，列成要人看的事', async () => {
    const meta = { ...COVER_META, titleEn: 'A Synthetic Title For Regression Tests Long Enough To Need Three Lines' }
    const short = await typeset(coverDoc(dir, { withCover: false }), zjuGraduate, { fonts, workDir: dir })
    const r = await typeset(coverDoc(dir, { withCover: false, meta }), zjuGraduate, { fonts, workDir: dir })
    expect(r.text.same).toBe(true)
    expect(r.review.some((x) => x.page === 1 && x.what.includes('折成 3 行') && x.what.includes('往下移'))).toBe(true)
    const pitch = findItem(zjuGraduate, '封面', '行距', { slot: 'title-en' })!.value as number
    const baseOf = (res: typeof r, text: string) => res.pages[0]!.lines.find((l) => normText(l.text).startsWith(text))!.baseline
    for (const t of ['申请人姓名', '所在学院', '论文提交日期']) expect(baseOf(r, t) - baseOf(short, t), t).toBeCloseTo(pitch, 1)
  })

  it('浙大本科：栏目值长到排出纸外，照样出 PDF，不报错，列出哪一页哪一栏', async () => {
    const meta = { ...COVER_META, title: '合成回归测试用的题目'.repeat(14) }
    const r = await typeset(coverDoc(dir, { withCover: false, meta }), zjuUndergraduate, { fonts, workDir: dir })
    expect(r.text.same).toBe(true)
    expect(r.pdf.length).toBeGreaterThan(0)
    expect(r.review.filter((x) => x.page === 1).length, JSON.stringify(r.review)).toBeGreaterThan(0)
    expect(r.review.some((x) => x.page === 1 && x.over !== undefined && x.over > 0)).toBe(true)
  })
})
