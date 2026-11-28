import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkPdf } from '../src/check/index.ts'
import { exportDocx } from '../src/export/docx.ts'
import { fontTableFromDir, type FontTable } from '../src/fonts.ts'
import { readZip } from '../src/ingest/zip.ts'
import { type Doc, inlineText } from '../src/model.ts'
import type { FormatItem, Profile } from '../src/profile.ts'
import { genericCn } from '../src/profiles/index.ts'
import { RENDERERS } from '../src/render/blocks/index.ts'
import { buildFlow, stripWholeHeadingItalic } from '../src/render/flow.ts'
import { typeset } from '../src/render/index.ts'
import { inlineHtml } from '../src/render/inline.ts'
import { resolveLayout } from '../src/render/layout.ts'
import { wantsAbstractSinglePage } from '../src/render/typeset.ts'
import { muShapes } from './helpers/blocks-mu.ts'
import { mutoolChars } from './helpers/mutool.ts'

const FONTS = process.env.NLFM_FONTS

const HAN = '本文围绕双侧账本与对照实验框架检验政策工具的结构边界并评估多轮动态演化的收敛特征与稳健性机制'
const fillHan = (n: number, seed = 0) => Array.from({ length: n }, (_, i) => HAN[(i + seed) % HAN.length]).join('')

describe('P21 引擎修复单元测试', () => {
  it('问题 1：整条斜体标题剥除斜体标记，局部外文/变量斜体与显式要求斜体的档案原样保留', () => {
    const whole = [{ t: 'text' as const, text: '负担型 → 福利型：满减券被提示杀死', i: true }]
    expect(stripWholeHeadingItalic(whole, false)).toEqual([{ t: 'text', text: '负担型 → 福利型：满减券被提示杀死' }])
    // 原数组与片段未被原地篡改
    expect(whole[0]?.i).toBe(true)

    const splitWhole = [
      { t: 'text' as const, text: '负担型', i: true },
      { t: 'text' as const, text: ' → ' }, // 仅空白或夹杂无斜体纯空白
    ]
    expect(stripWholeHeadingItalic(splitWhole, false)).toEqual(splitWhole) // '→' 是非空白正体，属于局部斜体，必须保留！

    const spacedWhole = [
      { t: 'text' as const, text: '负担型', i: true },
      { t: 'text' as const, text: '   ' },
      { t: 'text' as const, text: '福利型', i: true },
    ]
    expect(stripWholeHeadingItalic(spacedWhole, false)).toEqual([
      { t: 'text', text: '负担型' },
      { t: 'text', text: '   ' },
      { t: 'text', text: '福利型' },
    ])

    const partialLatin = [
      { t: 'text' as const, text: '模式生物 ' },
      { t: 'text' as const, text: 'Escherichia coli', i: true },
      { t: 'text' as const, text: ' 的对照特征' },
    ]
    expect(stripWholeHeadingItalic(partialLatin, false)).toEqual(partialLatin)

    const partialVar = [
      { t: 'text' as const, text: '门槛参数 ' },
      { t: 'text' as const, text: 'x', i: true },
      { t: 'text' as const, text: ' 的边际效应' },
    ]
    expect(stripWholeHeadingItalic(partialVar, false)).toEqual(partialVar)

    // 档案显式要求该级标题斜体时保留整条斜体
    expect(stripWholeHeadingItalic(whole, true)).toEqual(whole)
  })

  it('问题 1：HTML 流与 DOCX 导出同步剥除整行斜体标题、保留局部斜体，且不改动原文字符', () => {
    const doc: Doc = {
      version: 1,
      meta: { title: '合成测试论文题目' },
      parts: [
        {
          id: 'ch5',
          kind: 'chapter',
          footnotes: [],
          blocks: [
            { id: 'h1', kind: 'heading', level: 1, label: '第五章', content: [{ t: 'text', text: '实验结果', i: true }] },
            { id: 'h2', kind: 'heading', level: 2, label: '5.2', content: [{ t: 'text', text: '提示语义轴结果', i: true }] },
            {
              id: 'h3-whole',
              kind: 'heading',
              level: 3,
              label: '5.2.1',
              content: [{ t: 'text', text: '负担型 → 福利型：满减券被提示杀死', i: true }],
            },
            {
              id: 'h3-partial',
              kind: 'heading',
              level: 3,
              label: '5.2.2',
              content: [
                { t: 'text', text: '实验菌株 ' },
                { t: 'text', text: 'Escherichia coli', i: true },
                { t: 'text', text: ' 与参数 ' },
                { t: 'text', text: 'x', i: true },
                { t: 'text', text: ' 的响应' },
              ],
            },
            { id: 'p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '正文段落内容。' }] },
          ],
        },
      ],
    }

    const spec = resolveLayout(genericCn, ['正文', '一级标题', '二级标题', '三级标题'])
    const items = buildFlow(doc, spec, RENDERERS, inlineHtml)
    const h1Item = items.find((x) => x.id === 'h1')!
    const h3Whole = items.find((x) => x.id === 'h3-whole')!
    const h3Partial = items.find((x) => x.id === 'h3-partial')!
    expect(h1Item.inner).not.toContain('<i>')
    expect(h3Whole.inner).not.toContain('<i>')
    expect(h3Whole.texts[0]?.text).toBe('负担型 → 福利型：满减券被提示杀死')
    expect(h3Partial.inner).toContain('<i>Escherichia coli</i>')
    expect(h3Partial.inner).toContain('<i>x</i>')
    expect(h3Partial.inner).not.toContain('<i>实验菌株')

    // DOCX 导出同样在标题处剥除整行 <w:i/> 并保留局部 <w:i/>
    const exported = exportDocx(doc, genericCn)
    const zip = readZip(exported.docx)
    const docXml = zip.get('word/document.xml')!.read().toString('utf8')
    expect(docXml).toContain('<w:r><w:t xml:space="preserve">负担型 → 福利型：满减券被提示杀死</w:t></w:r>')
    expect(docXml).toContain('<w:r><w:rPr><w:i/><w:iCs/></w:rPr><w:t xml:space="preserve">Escherichia coli</w:t></w:r>')
    expect(docXml).toContain('<w:r><w:rPr><w:i/><w:iCs/></w:rPr><w:t xml:space="preserve">x</w:t></w:r>')
    expect(docXml).toContain('<w:r><w:t xml:space="preserve">实验菌株 </w:t></w:r>')

    // 档案显式要求三级标题斜体时，HTML 与 DOCX 均保留整行斜体
    const italicH3Profile: Profile = {
      ...structuredClone(genericCn),
      items: [
        ...structuredClone(genericCn.items),
        {
          id: 'h3.italic',
          part: '三级标题',
          prop: '斜体',
          say: '斜体',
          value: true,
          unit: '无',
          source: { kind: 'spec', ref: { clause: '9', quote: '三级标题用斜体' } },
        },
      ],
    }
    const italicSpec = resolveLayout(italicH3Profile, ['正文', '一级标题', '二级标题', '三级标题'])
    const italicItems = buildFlow(doc, italicSpec, RENDERERS, inlineHtml)
    expect(italicItems.find((x) => x.id === 'h3-whole')!.inner).toContain('<i>负担型 → 福利型：满减券被提示杀死</i>')
    const italicDocx = readZip(exportDocx(doc, italicH3Profile).docx).get('word/document.xml')!.read().toString('utf8')
    expect(italicDocx).toContain('<w:r><w:rPr><w:i/><w:iCs/></w:rPr><w:t xml:space="preserve">负担型 → 福利型：满减券被提示杀死</w:t></w:r>')
  })

  it('问题 3：wantsAbstractSinglePage 准确识别摘要与关键词“一页内 / 一页之内 / 同页”条款', () => {
    expect(wantsAbstractSinglePage(genericCn, 'abstract-zh')).toBe(false)
    expect(wantsAbstractSinglePage(genericCn, 'abstract-en')).toBe(false)

    const withBoth: Profile = {
      ...structuredClone(genericCn),
      items: [
        ...structuredClone(genericCn.items),
        {
          id: 'abs.single-page',
          part: '中文摘要',
          prop: '其他',
          say: '中、英文摘要及其关键词分别各置一页内',
          value: '一页内',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '6(1)', quote: '中、英文摘要及其关键词分别各置一页内' } },
        } as FormatItem,
      ],
    }
    expect(wantsAbstractSinglePage(withBoth, 'abstract-zh')).toBe(true)
    expect(wantsAbstractSinglePage(withBoth, 'abstract-en')).toBe(true)

    const withKwSamePage: Profile = {
      ...structuredClone(genericCn),
      items: [
        ...structuredClone(genericCn.items),
        {
          id: 'kw.same-page',
          part: '关键词',
          prop: '位置',
          say: '置于摘要下方同页',
          value: '同页',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '7', quote: '关键词置于摘要下方一页之内' } },
        } as FormatItem,
      ],
    }
    expect(wantsAbstractSinglePage(withKwSamePage, 'abstract-zh')).toBe(true)
  })
})

describe.skipIf(!FONTS)('P21 真引擎排版与 mutool 实测验证', () => {
  let dir: string
  let fonts: FontTable

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p21-engine-'))
    fonts = fontTableFromDir(FONTS!)
  })

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('真引擎验证：整行斜体标题转正体而局部斜体保留；双面段间过渡空白页真正留白（无页眉、无横线、无页码）；关键词孤立溢出产生 review 提醒', async () => {
    // 构造精确命中实测现象的合成文档：
    // - 1 页原稿封面（封面/起始规则 = 'page'，不走 3 页声明模板：清空声明顺序以模拟单页封面）
    // - 中文摘要占满第 2 页，仅“关键词：……”孤立落到第 3 页（共 2 页：I, II）
    // - 英文摘要 1 页（第 4 页：III）
    // - 目录 1 页（第 5 页：IV）
    // - 双面印刷使正文从第 7 页（奇数页，页码 1）起，第 6 页为自动插入的前置段间过渡空白页
    const profile = structuredClone(genericCn)
    profile.items = profile.items.filter((it) => it.part !== '声明页')

    // 小四号 12pt，版心宽约 468pt（每行 38 个汉字），32 行版心中摘要标题与间距占 3 行、余 29 行摘要正文容量：
    // 两段共 29 行（550 字 + 540 字 = 1090 字）使摘要正文刚好填满第 2 页底部，仅“关键词：……”单独落到第 3 页顶部！
    const doc: Doc = {
      version: 1,
      meta: { title: '合成双面排版与标题斜体核验论文' },
      parts: [
        {
          id: 'cov',
          kind: 'cover',
          footnotes: [],
          blocks: [
            { id: 'cv1', kind: 'paragraph', role: 'cover', content: [{ t: 'text', text: '合成双面排版与标题斜体核验论文' }] },
            { id: 'cv2', kind: 'paragraph', role: 'cover', content: [{ t: 'text', text: '作者：合成测试' }] },
          ],
        },
        {
          id: 'abs-zh',
          kind: 'abstract-zh',
          footnotes: [],
          blocks: [
            { id: 'az-h', kind: 'heading', level: 1, content: [{ t: 'text', text: '摘要' }] },
            { id: 'az-p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: `${fillHan(550, 1)}。` }] },
            { id: 'az-p2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: `${fillHan(540, 5)}。` }] },
            { id: 'az-kw', kind: 'keywords', lang: 'zh', content: [{ t: 'text', text: '关键词：双侧账本；结构边界；政策仿真；对照实验' }] },
          ],
        },
        {
          id: 'abs-en',
          kind: 'abstract-en',
          footnotes: [],
          blocks: [
            { id: 'ae-h', kind: 'heading', level: 1, content: [{ t: 'text', text: 'Abstract' }] },
            {
              id: 'ae-p1',
              kind: 'paragraph',
              role: 'body',
              content: [{ t: 'text', text: 'This synthetic English abstract stays well within a single page for verification.' }],
            },
            { id: 'ae-kw', kind: 'keywords', lang: 'en', content: [{ t: 'text', text: 'Key Words: ledger; boundary; simulation' }] },
          ],
        },
        {
          id: 'toc',
          kind: 'toc',
          footnotes: [],
          blocks: [{ id: 'tc-h', kind: 'heading', level: 1, content: [{ t: 'text', text: '目录' }] }],
        },
        {
          id: 'ch1',
          kind: 'chapter',
          footnotes: [],
          blocks: [
            { id: 'c1-h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '实验设计与结果', i: true }] },
            { id: 'c1-h2', kind: 'heading', level: 2, label: '1.1', content: [{ t: 'text', text: '提示语义对照实验' }] },
            {
              id: 'c1-h3-whole',
              kind: 'heading',
              level: 3,
              label: '1.1.1',
              content: [{ t: 'text', text: '负担型到福利型的门槛切换效应', i: true }],
            },
            { id: 'c1-p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: `${fillHan(80, 2)}。` }] },
            {
              id: 'c1-h3-partial',
              kind: 'heading',
              level: 3,
              label: '1.1.2',
              content: [
                { t: 'text', text: '模式生物 ' },
                { t: 'text', text: 'Escherichia coli', i: true },
                { t: 'text', text: ' 的代谢特征' },
              ],
            },
            { id: 'c1-p2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: `${fillHan(80, 3)}。` }] },
          ],
        },
      ],
    }

    const r = await typeset(doc, profile, { fonts, workDir: dir })
    expect(r.text.same).toBe(true)
    // 原稿 Doc 的斜体标记未被原地修改
    const origH3 = doc.parts.find((p) => p.id === 'ch1')!.blocks.find((b) => b.id === 'c1-h3-whole')!
    expect(origH3.kind === 'heading' && origH3.content[0]?.t === 'text' && origH3.content[0].i).toBe(true)
    expect(inlineText(origH3.kind === 'heading' ? origH3.content : [])).toBe('负担型到福利型的门槛切换效应')

    const pdfPath = path.join(dir, 'p21-run1.pdf')
    fs.writeFileSync(pdfPath, r.pdf)
    const chars = mutoolChars(pdfPath)
    const { rules } = muShapes(pdfPath, chars.length)

    // 确认中文摘要正文全在第 2 页，仅关键词孤立落到第 3 页
    expect(r.map.find((e) => e.id === 'az-p1')!.segments.map((s) => s.page)).toEqual([2])
    expect(r.map.find((e) => e.id === 'az-p2')!.segments.map((s) => s.page)).toEqual([2])
    expect(r.map.find((e) => e.id === 'az-kw')!.segments.map((s) => s.page)).toEqual([3])

    // 核实页表结构：第 1 页封面，第 2-5 页前置部分（I-IV），第 6 页过渡空白页，第 7 页正文第 1 页（1）
    expect(r.pageTable.map((p) => ({ page: p.page, group: p.group, blank: p.blank, number: p.number }))).toEqual([
      { page: 1, group: 'cover', blank: false, number: undefined },
      { page: 2, group: 'front', blank: false, number: 'I' },
      { page: 3, group: 'front', blank: false, number: 'II' },
      { page: 4, group: 'front', blank: false, number: 'III' },
      { page: 5, group: 'front', blank: false, number: 'IV' },
      { page: 6, group: 'front', blank: true, number: undefined },
      { page: 7, group: 'main', blank: false, number: '1' },
    ])
    expect(r.pageTable[5]!.header).toBeUndefined()

    // 问题 2 mutool 实测：第 6 页（过渡空白页）没有任何字符、没有任何页眉横线！
    const blankPageInk = chars[5]!.filter((c) => c.c.trim())
    expect(blankPageInk).toEqual([])
    expect(rules.filter((x) => x.page === 6)).toEqual([])
    // 而第 2-5 页和第 7 页均有正常页眉横线
    for (const p of [2, 3, 4, 5, 7]) {
      expect(rules.filter((x) => x.page === p).length, `第 ${p} 页页眉线`).toBe(1)
    }

    // 问题 1 mutool + pdfjs 双量具实测：第 7 页上整行斜体的 c1-h3-whole 排成正体，而局部斜体 Escherichia coli 保持斜体
    const ch1Chars = chars[6]!.filter((c) => c.c.trim())
    const wholeTitleChars = ch1Chars.filter((c) => '负担型到福利型的门槛切换效应'.includes(c.c))
    expect(wholeTitleChars.length).toBeGreaterThanOrEqual(14)
    for (const c of wholeTitleChars) {
      expect(c.font, `${c.c}:${c.font}`).not.toMatch(/Ital|Oblique/i)
    }
    const latinPartialChars = ch1Chars.filter((c) => 'Escherichiacoli'.includes(c.c) && c.y > 70 && c.y < 760)
    expect(latinPartialChars.length).toBeGreaterThanOrEqual(15)
    // 核实引擎量测层（pdfjs 矩阵 + 字体名）：整条斜体标题无任何斜体 run，局部斜体标题仅外文词 run 为 italic=true、中文前缀正体
    const h3WholeLine = r.pages[6]!.lines.find((l) => l.text.includes('负担型到福利型'))!
    expect(h3WholeLine.runs.some((run) => run.italic), JSON.stringify(h3WholeLine.runs)).toBe(false)
    const h3PartialLine = r.pages[6]!.lines.find((l) => l.text.includes('Escherichia'))!
    expect(
      h3PartialLine.runs.some((run) => run.text.includes('Escherichia') && run.italic === true),
      JSON.stringify({ mutool: latinPartialChars.slice(0, 4), runs: h3PartialLine.runs }),
    ).toBe(true)
    expect(
      h3PartialLine.runs.filter((run) => run.text.includes('模式生物') || run.text.includes('的代谢特征')).every((run) => !run.italic),
      JSON.stringify(h3PartialLine.runs),
    ).toBe(true)
    // mutool 将子集字体名截断到 24 字符（TimesNewRomanPS-BoldItal）
    expect(
      latinPartialChars.every((c) => /Ital|Oblique/i.test(c.font)),
      JSON.stringify(latinPartialChars.slice(0, 5)),
    ).toBe(true)

    // 问题 3 实测（条件 2：关键词单独落到第 3 页）：产生中文摘要 review 提醒，英文摘要只有 1 页不误报
    const zhReview = r.review.find((rv) => rv.where === '中文摘要')
    expect(zhReview).toBeDefined()
    expect(zhReview!.page).toBe(3)
    expect(zhReview!.what).toContain('关键词')
    expect(zhReview!.what).toContain('一页内')
    expect(r.review.some((rv) => rv.where === '英文摘要')).toBe(false)

    // 成品通过 checkPdf 页面级检查（无多余空白页、无多余页码、无缺页码）
    const checkRep = await checkPdf(r.pdf, profile, { map: r.map })
    expect(checkRep.pageIssues ?? []).toEqual([])
  }, 120_000)

  it('真引擎验证：档案明确要求摘要置于“一页内”时，摘要正文跨 2 页（末页含摘要正文+关键词）同样产生 review 提醒；档案未要求时不误报', async () => {
    const baseProfile = structuredClone(genericCn)
    baseProfile.items = baseProfile.items.filter((it) => it.part !== '声明页')

    const singlePageProfile: Profile = {
      ...structuredClone(baseProfile),
      items: [
        ...structuredClone(baseProfile.items),
        {
          id: 'abs.one-page',
          part: '中文摘要',
          prop: '其他',
          say: '中、英文摘要及其关键词分别各置一页内',
          value: '一页内',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '6(1)', quote: '中、英文摘要及其关键词分别各置一页内' } },
        } as FormatItem,
      ],
    }

    const longEnSentence = 'This synthetic macroeconomic simulation evaluates structural fiscal multipliers and behavioral framing boundaries across heterogeneous household balance sheets. '
    const doc: Doc = {
      version: 1,
      meta: { title: '合成摘要跨页核验论文' },
      parts: [
        {
          id: 'abs-en',
          kind: 'abstract-en',
          footnotes: [],
          blocks: [
            { id: 'ae-h', kind: 'heading', level: 1, content: [{ t: 'text', text: 'Abstract' }] },
            { id: 'ae-p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: longEnSentence.repeat(24).trim() }] },
            { id: 'ae-kw', kind: 'keywords', lang: 'en', content: [{ t: 'text', text: 'Key Words: simulation; fiscal multiplier; framing' }] },
          ],
        },
        {
          id: 'ch1',
          kind: 'chapter',
          footnotes: [],
          blocks: [
            { id: 'c1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] },
            { id: 'c1p', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '正文内容。' }] },
          ],
        },
      ],
    }

    const rWithRule = await typeset(doc, singlePageProfile, { fonts, workDir: dir })
    const enBodyPages = new Set(rWithRule.map.find((e) => e.id === 'ae-p1')!.segments.map((s) => s.page))
    expect(enBodyPages.size).toBeGreaterThanOrEqual(2)
    const enReview = rWithRule.review.find((rv) => rv.where === '英文摘要')
    expect(enReview).toBeDefined()
    expect(enReview!.page).toBe([...enBodyPages].sort((a, b) => a - b)[1])
    expect(enReview!.what).toContain('一页内')

    // 对照：档案未要求“一页内”且末页既有摘要正文又有关键词时，不误报提醒
    const rWithoutRule = await typeset(doc, baseProfile, { fonts, workDir: dir })
    expect(rWithoutRule.review.some((rv) => rv.where === '英文摘要')).toBe(false)
  }, 120_000)
})
