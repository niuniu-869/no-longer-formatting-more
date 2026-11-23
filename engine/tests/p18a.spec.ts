import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { checkPages, checkPdf, resolveCheck } from '../src/check/index.ts'
import { docxFormat } from '../src/docx-format.ts'
import { exportDocx } from '../src/export/index.ts'
import { fontTableFromDir } from '../src/fonts.ts'
import { ingestFile, labelBlocks } from '../src/ingest/index.ts'
import { readDocx } from '../src/ingest/docx.ts'
import { extractLines } from '../src/measure/index.ts'
import { assemble, type Doc, inlineText, normText, type RawBlock } from '../src/model.ts'
import { type FormatItem, type Profile } from '../src/profile.ts'
import { BUILTIN_PROFILES } from '../src/profiles/index.ts'
import { typeset } from '../src/render/index.ts'
import { numberAlign, resolveFurniture } from '../src/render/page/style.ts'
import { planCover } from '../src/render/parts/cover-group.ts'
import { resolveOrder } from '../src/render/parts/plan.ts'

const FONTS = process.env.NLFM_FONTS
const SAMPLE_DOCX = path.resolve(import.meta.dirname, '../fixtures/sample/sample.docx')
const tmpDirs: string[] = []
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})
function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `nlfm-p18a-eng-${prefix}-`))
  tmpDirs.push(d)
  return d
}

describe('P18a [1] 封面与声明顺序切分、legacyCover页号与Word声明导出一致性', () => {
  it('粘连无空格序号准确切开，cover始终排在declaration前（除非独立声明显式排在独立封面之前）', () => {
    const base = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    const withOrder = (val: string): Profile => ({
      ...base,
      items: [
        ...base.items.filter((it) => !(it.part === '全文' && it.prop === '顺序')),
        {
          id: 'all.order',
          part: '全文',
          prop: '顺序',
          say: val,
          value: val,
          unit: '无',
          source: { kind: 'spec', ref: { clause: '[1]', quote: val } },
        },
      ],
    })

    const oSticky = resolveOrder(
      withOrder('1.封面2.扉页3.学位论文独创性声明及使用授权声明4.中英文摘要和关键词5.目录6.正文（1.5倍行距）7.参考文献8.致谢'),
    )
    expect(oSticky.cover).toEqual(['cover', 'title-zh', 'declaration'])
    expect(oSticky.group.get('abstract-zh')).toBe('front')
    expect(oSticky.group.get('toc')).toBe('front')
    expect(oSticky.group.get('chapter')).toBe('main')

    const oParen = resolveOrder(withOrder('（1）封面（2）独创性声明（3）摘要（4）目录（5）正文'))
    expect(oParen.cover).toEqual(['cover', 'declaration'])

    const oCircled = resolveOrder(withOrder('①封面②扉页③学位论文声明④中文摘要⑤正文'))
    expect(oCircled.cover).toEqual(['cover', 'title-zh', 'declaration'])

    // 漏写“封面”只写了“声明”时，cover自动补在declaration前面
    const oMissingCover = resolveOrder(withOrder('独创性声明,中文摘要,目录,正文,参考文献'))
    expect(oMissingCover.cover).toEqual(['cover', 'declaration'])

    // 独立声明显式排在独立封面之前时，保留该顺序且legacyCover按plan.pages分配页号，绝不叠在第0页
    const oExplicit = withOrder('1.独创性声明,2.封面,3.摘要,4.正文')
    expect(resolveOrder(oExplicit).cover).toEqual(['declaration', 'cover'])

    const doc: Doc = {
      version: 1,
      meta: { title: '测试论文题目', author: '张小明' },
      parts: [
        {
          id: 'cov1',
          kind: 'cover',
          blocks: [{ id: 'cb1', kind: 'paragraph', role: 'cover', content: [{ t: 'text', text: '测试论文封面标题' }] }],
          footnotes: [],
        },
        {
          id: 'dec1',
          kind: 'declaration',
          blocks: [
            { id: 'db1', kind: 'heading', level: 1, content: [{ t: 'text', text: '学位论文原创性声明' }] },
            { id: 'db2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '本人郑重声明所呈交的学位论文是独立完成的研究成果。' }] },
            { id: 'db3', kind: 'paragraph', role: 'signature', content: [{ t: 'text', text: '作者签名：　　日期：　年　月　日' }] },
          ],
          footnotes: [],
        },
        {
          id: 'ch1',
          kind: 'chapter',
          blocks: [
            { id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] },
            { id: 'p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '正文内容。' }] },
          ],
          footnotes: [],
        },
      ],
    }
    const plan = planCover(doc, oExplicit, { width: 595.28, height: 841.89 })!
    expect(plan.pages).toBe(2)
    expect(plan.pageNames).toEqual(['原创性声明', '封面'])
    const declPages = new Set(plan.boxes.filter((b) => b.text.includes('原创性声明')).map((b) => b.page))
    const coverPages = new Set(plan.boxes.filter((b) => b.text.includes('测试论文封面标题')).map((b) => b.page))
    expect([...declPages]).toEqual([0])
    expect([...coverPages]).toEqual([1])
  })

  it('exportDocx在粘连序号与学校规范声明模板（preferTemplate）下保持封面在前、声明在后且含规范声明文字', () => {
    const profile = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    profile.items = [
      ...profile.items.filter(
        (it) => !(it.part === '全文' && it.prop === '顺序') && !(it.part === '声明页' && it.prop === '内容' && it.slot === 'original'),
      ),
      {
        id: 'all.order',
        part: '全文',
        prop: '顺序',
        say: '封面、扉页、声明、摘要、目录、正文、参考文献',
        value: '1.封面2.扉页3.学位论文独创性声明及使用授权声明4.中文摘要5.目录6.正文7.参考文献',
        unit: '无',
        source: { kind: 'spec', ref: { clause: '[1]', quote: '1.封面2.扉页3.学位论文独创性声明及使用授权声明' } },
      },
      {
        id: 'decl.content.original',
        part: '声明页',
        prop: '内容',
        slot: 'original',
        say: '独创性声明模板',
        value: 'T|学位论文独创性声明\nP|本人郑重声明：所呈交的论文是本人在导师指导下独立进行研究取得的结果。\nS|作者签名：\nD|日期：　年　月　日',
        unit: '无',
        source: { kind: 'spec', ref: { clause: '[3]', quote: '学位论文独创性声明' } },
      },
    ]
    const doc: Doc = {
      version: 1,
      meta: { title: '样本研究题目' },
      parts: [
        // 即使输入部件里声明排在封面前面，导出也按order把封面排在声明之前，并用规范模板文字
        {
          id: 'd0',
          kind: 'declaration',
          blocks: [
            { id: 'db1', kind: 'heading', level: 1, content: [{ t: 'text', text: '旧版原创性声明' }] },
            { id: 'db2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '旧版声明正文独立完成。' }] },
          ],
          footnotes: [],
        },
        {
          id: 'c0',
          kind: 'cover',
          blocks: [{ id: 'cb1', kind: 'paragraph', role: 'cover', content: [{ t: 'text', text: '样本研究题目封面' }] }],
          footnotes: [],
        },
        {
          id: 'ch1',
          kind: 'chapter',
          blocks: [
            { id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] },
            { id: 'p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '正文段落文字。' }] },
          ],
          footnotes: [],
        },
      ],
    }
    const { docx } = exportDocx(doc, profile)
    const back = readDocx(docx)
    const texts = back.blocks.map((b) => normText(inlineText(b.content)))
    const coverIdx = texts.findIndex((t) => t.includes('样本研究题目封面'))
    const declIdx = texts.findIndex((t) => t.includes('学位论文独创性声明'))
    const chapIdx = texts.findIndex((t) => t.includes('绪论'))
    expect(coverIdx).toBeGreaterThanOrEqual(0)
    expect(declIdx).toBeGreaterThan(coverIdx)
    expect(chapIdx).toBeGreaterThan(declIdx)
    expect(texts.some((t) => t.includes('本人在导师指导下独立进行研究取得的结果'))).toBe(true)
  })
})

describe('P18a [2] sample.docx 破折号副标题完整拼入 doc.meta.title', () => {
  it('sample.docx 主标题（18pt加粗）后紧接破折号副标题（16pt常规）时完整提取主副标题', () => {
    const raw = ingestFile(SAMPLE_DOCX, {}).blocks
    const lr = labelBlocks(raw)
    const labels = Object.fromEntries(
      raw.map((b) => [b.id, lr.sure[b.id] ?? lr.pending.find((p) => p.id === b.id)?.candidates[0] ?? 'body']),
    )
    const doc = assemble(raw, labels as never, {})
    expect(doc.meta.title).toBe('城市社区图书馆借阅服务效率研究——基于多分馆运营数据的案例分析')
  })

  it('显式带“论文题目：”标签的主标题段后紧跟破折号副标题段时也一并拼入', () => {
    const blocks: RawBlock[] = [
      { id: 'b1', content: [{ t: 'text', text: '示例理工大学硕士学位论文' }], clues: { shape: 'paragraph', size: 22, bold: true, align: 'center' } },
      { id: 'b2', content: [{ t: 'text', text: '论文题目：数字治理效率评估研究' }], clues: { shape: 'paragraph', size: 16, bold: true } },
      { id: 'b3', content: [{ t: 'text', text: '——基于面板数据的实证检验' }], clues: { shape: 'paragraph', size: 14, align: 'center' } },
      { id: 'b4', content: [{ t: 'text', text: '作者姓名：王五' }], clues: { shape: 'paragraph', size: 14 } },
      { id: 'b5', content: [{ t: 'text', text: '第一章 绪论' }], clues: { shape: 'paragraph', size: 16, bold: true } },
      { id: 'b6', content: [{ t: 'text', text: '正文第一段。' }], clues: { shape: 'paragraph', size: 12 } },
    ]
    const doc = assemble(blocks, { b1: 'cover', b2: 'cover', b3: 'cover', b4: 'cover', b5: 'heading1', b6: 'body' }, {})
    expect(doc.meta.title).toBe('数字治理效率评估研究——基于面板数据的实证检验')
  })
})

describe('P18a [3 & 5] 页眉横线钳制、前置页码居中与逻辑奇偶、Word上下边距、标题行距检查', () => {
  it('高于页眉基线且贯通纸边的装饰框线自动钳回基线下方与版心附近，前置页码居中而正文按逻辑页序奇偶排列', async () => {
    const base = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    const items: FormatItem[] = base.items
      .filter((it) => !(it.part === '页眉' && it.prop === '线型') && !(it.part === '页码' && it.prop === '对齐'))
      .map((it) => {
        if (it.part === '页眉' && it.prop === '位置') {
          return { ...it, say: '页眉距顶端2.0厘米', value: 67.3, unit: '磅', check: { metric: 'position', of: '页眉', target: 67.3, tol: 0.6 } }
        }
        return it
      })
    items.push(
      {
        id: 'header.rule',
        part: '页眉',
        prop: '线型',
        say: '页眉下横线',
        value: 0.8,
        unit: '磅',
        source: { kind: 'sample', measured: '范文页眉线' },
        check: { metric: 'rule', of: '页眉', target: { top: 55.5, thickness: 0.8, overhang: 85 }, tol: 0.6 },
      },
      {
        id: 'header.pagenum.align',
        part: '页码',
        prop: '对齐',
        say: '前置部分页码均居中排列',
        value: 'center',
        unit: '无',
        source: { kind: 'spec', ref: { clause: '[10]', quote: '均居中排列' } },
        check: { metric: 'align', of: '页码', target: 'center' },
      },
      {
        id: 'pagenum.align.odd',
        part: '页码',
        prop: '对齐',
        slot: 'odd',
        say: '奇数页页码居右',
        value: 'right',
        unit: '无',
        source: { kind: 'spec', ref: { clause: '[11]', quote: '奇数页页码居右' } },
      },
      {
        id: 'pagenum.align.even',
        part: '页码',
        prop: '对齐',
        slot: 'even',
        say: '偶数页页码居左',
        value: 'left',
        unit: '无',
        source: { kind: 'spec', ref: { clause: '[11]', quote: '偶数页页码居左' } },
      },
    )
    const profile: Profile = { ...base, id: 'test-furniture', items }
    const { furniture } = resolveFurniture(profile)
    expect(furniture.header?.rule).toEqual({ top: 71.3, thickness: 0.8, overhang: 12 })
    expect(furniture.pagenum?.frontAlign).toBe('center')
    expect(furniture.pagenum?.alignOdd).toBe('right')
    expect(furniture.pagenum?.alignEven).toBe('left')
    expect(numberAlign(furniture.pagenum!, 1, 'front')).toBe('center')
    expect(numberAlign(furniture.pagenum!, 2, 'front')).toBe('center')
    expect(numberAlign(furniture.pagenum!, 1, 'main')).toBe('right')
    expect(numberAlign(furniture.pagenum!, 2, 'main')).toBe('left')

    if (FONTS) {
      const dir = mkTmp('furn')
      // 1页封面（奇数页数=1），使前置第I页落在物理第2页（偶数物理页！）
      const longBody = '这是一段用于分页验证的正文内容，包含足够的字数让正文章节跨越到第二页以检验奇偶页码对齐。'.repeat(28)
      const doc: Doc = {
        version: 1,
        meta: { title: '版式几何验证论文' },
        parts: [
          {
            id: 'cov',
            kind: 'cover',
            blocks: [{ id: 'c1', kind: 'paragraph', role: 'cover', content: [{ t: 'text', text: '版式几何验证论文' }] }],
            footnotes: [],
          },
          {
            id: 'abs',
            kind: 'abstract-zh',
            blocks: [
              { id: 'ah', kind: 'heading', level: 1, content: [{ t: 'text', text: '摘要' }] },
              { id: 'ap', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '这是中文摘要正文内容。' }] },
            ],
            footnotes: [],
          },
          {
            id: 'ch1',
            kind: 'chapter',
            blocks: [
              { id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] },
              { id: 'p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: longBody }] },
              { id: 'p2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: longBody }] },
            ],
            footnotes: [],
          },
        ],
      }
      // 去掉声明模板避免自动补声明页，确保封面组恰好1页、前置第I页落在物理第2页
      const noDeclProfile: Profile = {
        ...profile,
        items: profile.items.filter((it) => it.part !== '声明页'),
      }
      const res = await typeset(doc, noDeclProfile, { fonts: fontTableFromDir(FONTS), workDir: dir })
      const pages = await extractLines(res.pdf)
      const frontEntry = res.pageTable.find((p) => p.group === 'front' && p.number === 'I')!
      expect(frontEntry.page % 2).toBe(0) // 物理页为偶数页（第2页）
      const frontPl = pages.find((p) => p.page === frontEntry.page)!
      const frontPnLine = frontPl.lines.find((l) => l.text.trim() === 'I')!
      const frameCenter = (70.866 + (frontPl.width - 56.693)) / 2
      expect(Math.abs((frontPnLine.x0 + frontPnLine.x1) / 2 - frameCenter)).toBeLessThan(1)

      const main1Entry = res.pageTable.find((p) => p.group === 'main' && p.number === '1')!
      const main2Entry = res.pageTable.find((p) => p.group === 'main' && p.number === '2')!
      const main1Pl = pages.find((p) => p.page === main1Entry.page)!
      const main2Pl = pages.find((p) => p.page === main2Entry.page)!
      const main1Pn = main1Pl.lines.find((l) => l.text.trim() === '1')!
      const main2Pn = main2Pl.lines.find((l) => l.text.trim() === '2')!
      expect(main1Pn.x1).toBeGreaterThan(480) // 逻辑第1页靠右
      expect(main2Pn.x0).toBeLessThan(115) // 逻辑第2页靠左

      // 页眉横线在页眉文字下方且不贴近纸边
      const mainRule = (main1Pl.rules ?? []).find((r) => r.top < 100)!
      expect(mainRule.top).toBeGreaterThan(67.3)
      expect(mainRule.x0).toBeGreaterThan(50)

      const report = await checkPdf(res.pdf, noDeclProfile, { map: res.map })
      expect(report.items.find((x) => x.id === 'header.rule')?.status).toBe('pass')
      expect(report.items.find((x) => x.id === 'header.pagenum.align')?.status).toBe('pass')
    }
  })

  it('Word导出从say/quote读取真实页边距，绝不把通用末行基线658.33pt减成58.9mm超大下边距', () => {
    const dir = mkTmp('wordmar')
    const base = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    const profile: Profile = {
      ...base,
      items: base.items
        .filter((it) => !(it.part === '正文' && it.prop === '数量'))
        .map((it) => {
          if (it.part === '页边距' && it.prop === '上边距') {
            return {
              ...it,
              say: '上边距2.5厘米',
              value: 84.89,
              unit: '磅',
              source: { kind: 'spec', ref: { clause: '[2]', quote: '上边距2.5厘米' } },
            }
          }
          if (it.part === '页边距' && it.prop === '下边距') {
            return {
              ...it,
              say: '下边距2.5厘米',
              value: 658.33,
              unit: '磅',
              source: { kind: 'default', why: '通行做法' },
            }
          }
          return it
        }),
    }
    const doc: Doc = {
      version: 1,
      meta: { title: '边距测试' },
      parts: [
        {
          id: 'ch1',
          kind: 'chapter',
          blocks: [
            { id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] },
            { id: 'p1', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '正文内容。' }] },
          ],
          footnotes: [],
        },
      ],
    }
    const { docx } = exportDocx(doc, profile)
    const outPath = path.join(dir, 'out.docx')
    fs.writeFileSync(outPath, docx)
    const fmt = docxFormat(outPath) as { sections: { margins: { topPt: number; bottomPt: number } }[] }
    for (const s of fmt.sections) {
      expect(s.margins.topPt).toBeCloseTo(70.87, 0)
      expect(s.margins.bottomPt).toBeCloseTo(70.87, 0)
    }
  })

  it('slot=title 的行距（abstract.cn.title.line）只量多行标题本身，单行标题标unmeasured，绝不误量摘要正文行', () => {
    const base = structuredClone(BUILTIN_PROFILES['generic-cn']!)
    const titlePitchItem: FormatItem = {
      id: 'abstract.cn.title.line',
      part: '中文摘要',
      prop: '行距',
      slot: 'title',
      say: '单倍行距',
      value: 18,
      unit: '磅',
      source: { kind: 'spec', ref: { clause: '[6]', quote: '中文摘要标题单倍行距' } },
    }
    const profile: Profile = { ...base, items: [...base.items, titlePitchItem] }
    const rc = resolveCheck(titlePitchItem, profile)
    expect(rc.check).toMatchObject({ metric: 'pitch', of: '中文摘要', target: 18, title: true })

    // 合成1页摘要：标题“摘要”只有1行（y=110），摘要正文两行基线距23.4pt（不等于18pt）
    const report = checkPages(
      [
        {
          page: 1,
          width: 595.28,
          height: 841.89,
          rules: [],
          images: [],
          lines: [
            {
              page: 1,
              baseline: 110,
              x0: 270,
              x1: 325,
              size: 16,
              font: 'SimHei',
              bold: true,
              text: '摘　要',
              runs: [{ text: '摘　要', baseline: 110, x0: 270, x1: 325, size: 16, font: 'SimHei', bold: true, italic: false }],
            },
            {
              page: 1,
              baseline: 150,
              x0: 114,
              x1: 505,
              size: 12,
              font: 'SimSun',
              bold: false,
              text: '这是中文摘要正文第一行内容，用于检验标题行距不会误量到正文。',
              runs: [{ text: '这是中文摘要正文第一行内容，用于检验标题行距不会误量到正文。', baseline: 150, x0: 114, x1: 505, size: 12, font: 'SimSun', bold: false, italic: false }],
            },
            {
              page: 1,
              baseline: 173.4,
              x0: 90,
              x1: 420,
              size: 12,
              font: 'SimSun',
              bold: false,
              text: '这是中文摘要正文第二行内容。',
              runs: [{ text: '这是中文摘要正文第二行内容。', baseline: 173.4, x0: 90, x1: 420, size: 12, font: 'SimSun', bold: false, italic: false }],
            },
          ],
        },
      ],
      profile,
      {
        map: [
          { id: 't1', part: '一级标题', segments: [{ page: 1, baselines: [110], x0: 270, x1: 325 }] },
          { id: 'b1', part: '中文摘要', segments: [{ page: 1, baselines: [150, 173.4], x0: 90, x1: 505 }] },
        ],
      },
    )
    const itemRes = report.items.find((x) => x.id === 'abstract.cn.title.line')!
    expect(itemRes.status).toBe('unmeasured')
    expect(itemRes.why).toContain('只有一行')
  })
})
