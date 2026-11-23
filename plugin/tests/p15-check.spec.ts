// P15 第 5 类回归：只帮我查交 Word，多节的文档有一节页面设置不合，不能判通过。
// 开发集最后一次全跑（v3-final-ds-20261120-1532）六个查埋错 Word 的组合里，埋在第 1 节（封面、声明那一节）的上、下、左边距
// 有 4 处被子 agent 说成 pass（measured 里自己写着“封面节 54 磅，与正文节不一致”）。现在这类按节的设置由代码逐节判。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type FormatItem, type Profile } from '../src/engine.ts'
import { classify } from '../src/honest.ts'
import { initialState } from '../src/rounds.ts'
import { checkWord, type Fanout, type FanoutOutcome, FILES, load, type Work, wordSectionVerdicts } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import { wordSectionSpans } from '../src/template.ts'
import { judgeSections, lengthFor, wordTarget } from '../src/wordcheck.ts'
import type { CheckReport } from '../src/engine.ts'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p15-check-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
let e: Engine
beforeAll(async () => { e = await engine() })

/** 不压缩的 zip（docx 就是 zip）。 */
function zip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text, 'utf8')
    const n = Buffer.from(name, 'utf8')
    const crc = zlib.crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x800, 6); local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(n.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x800, 8); central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(n.length, 28); central.writeUInt32LE(offset, 42)
    locals.push(local, n, data)
    centrals.push(central, n)
    offset += 30 + n.length + data.length
  }
  const cd = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, end])
}

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const para = (t: string, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`
const sect = (m: { top: number; bottom: number; left: number; right: number }) => `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="${m.top}" w:bottom="${m.bottom}" w:left="${m.left}" w:right="${m.right}" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>`

/** 两节：第 1 节封面和声明（页边距 cover），第 2 节从第一章起（页边距 main）。单位缇。 */
function twoSections(cover: { top: number; bottom: number; left: number; right: number }, main: { top: number; bottom: number; left: number; right: number }): string {
  const file = path.join(fs.mkdtempSync(path.join(tmp, 'docx-')), 'paper.docx')
  const body = [
    para('示例大学'), para('硕士学位论文'), para('论文题目'), para('学位论文原创性声明'), para('本人郑重声明……'),
    para('', sect(cover)),
    para('第一章 绪论'), para('这里是正文内容的占位文字，长度足够认出来是正文。'), para('1.1 研究背景'),
  ].join('') + sect(main)
  fs.writeFileSync(file, zip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/styles.xml': `<?xml version="1.0" encoding="UTF-8"?><w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults></w:styles>`,
    'word/_rels/document.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${NS}><w:body>${body}</w:body></w:document>`,
    'word/settings.xml': `<?xml version="1.0" encoding="UTF-8"?><w:settings ${NS}/>`,
  }))
  return file
}

const spec = (x: Partial<FormatItem> & Pick<FormatItem, 'id' | 'part' | 'prop' | 'value'>, quote = '页边距：上 2.54 厘米，下 2.54 厘米，左 3.17 厘米，右 3.17 厘米。'): FormatItem =>
  ({ say: '', unit: '无', source: { kind: 'spec', ref: { clause: '[3]', quote } }, ...x }) as FormatItem

// 正文那一节：上下 1440 缇（72 磅＝2.54 厘米）、左右 1797 缇（89.85 磅≈3.17 厘米）；封面那一节埋错：上 1080（54 磅）、下 1800（90 磅）、左 1080
const MAIN = { top: 1440, bottom: 1440, left: 1797, right: 1797 }
const WRONG_COVER = { top: 1080, bottom: 1800, left: 1080, right: 1797 }
const ITEMS: FormatItem[] = [
  // 排版器的约定：上下边距存的是首行、末行基线（磅），Word 里的页边距从规范的说法里取
  spec({ id: 'page.top', part: '页边距', prop: '上边距', value: 80.9, unit: '磅', say: '上边距 2.54 厘米' }),
  spec({ id: 'page.bottom', part: '页边距', prop: '下边距', value: 760, unit: '磅', say: '下边距 2.54 厘米' }),
  spec({ id: 'page.left', part: '页边距', prop: '左边距', value: 31.7, unit: '毫米', say: '左边距 3.17 厘米' }),
  spec({ id: 'page.right', part: '页边距', prop: '右边距', value: 31.7, unit: '毫米', say: '右边距 3.17 厘米' }),
  spec({ id: 'page.paper', part: '纸张', prop: '纸张大小', value: 'A4', say: 'A4' }),
  // 说不出一个长度的（范文量的“同范文”）：代码判不了，照旧用子 agent 的
  { id: 'sample.top', part: '页边距', prop: '上边距', say: '上边距同范文', value: 80.9, unit: '磅', source: { kind: 'sample', why: '范文' } } as unknown as FormatItem,
]

describe('第 5 类：多节 Word 的页面设置由代码逐节核对', () => {
  it('读出每一节管哪几段，和 docx-format 的节一一对上', () => {
    const file = twoSections(WRONG_COVER, MAIN)
    const spans = wordSectionSpans(file)
    const fmt = e.docxFormat(file) as { sections: { index: number }[]; paragraphs: { index: number }[] }
    expect(spans.map((s) => s.index)).toEqual(fmt.sections.map((s) => s.index))
    expect(spans[0]).toMatchObject({ index: 1, first: 1, last: 6 })
    expect(spans[1]).toMatchObject({ index: 2, first: 7, last: 9 })
    expect(spans[1]!.texts).toContain('第一章 绪论')
  })

  it('有一节不合就判不合，measured 写明是第几节、管哪几段、各是多少；都对上的判通过', () => {
    const file = twoSections(WRONG_COVER, MAIN)
    const v = wordSectionVerdicts(e, { id: 'p', name: 'p', version: '1', basis: '', items: ITEMS } as Profile, e.docxFormat(file), file)
    const top = v.get('page.top')!
    expect(top.status).toBe('fail')
    expect(top.sections).toEqual([1])
    expect(top.measured).toContain('第 1 节（第 1–6 段')
    expect(top.measured).toContain('54 磅')
    expect(top.measured).toMatch(/第 2 节[^；]*72 磅/)
    expect(v.get('page.bottom')).toMatchObject({ status: 'fail', sections: [1] })
    expect(v.get('page.left')).toMatchObject({ status: 'fail', sections: [1] })
    expect(v.get('page.right')!.status).toBe('pass')
    expect(v.get('page.paper')!.status).toBe('pass')
    // 目标说不出一个长度：不判（交给子 agent）
    expect(v.has('sample.top')).toBe(false)
    // 两节都对上
    const ok = twoSections(MAIN, MAIN)
    const v2 = wordSectionVerdicts(e, { id: 'p', name: 'p', version: '1', basis: '', items: ITEMS } as Profile, e.docxFormat(ok), ok)
    for (const id of ['page.top', 'page.bottom', 'page.left', 'page.right', 'page.paper']) expect(v2.get(id)!.status).toBe('pass')
  })

  it('规范给封面另写了边距：封面那一节（不含正文章节）对上了封面那一条，不算全文边距的不合；通行做法的封面边距不算另写', () => {
    const sections = [
      { index: 1, margins: { topPt: 54, bottomPt: 72, leftPt: 89.85, rightPt: 89.85 } },
      { index: 2, margins: { topPt: 72, bottomPt: 72, leftPt: 89.85, rightPt: 89.85 } },
    ]
    const spans = [{ index: 1, first: 1, last: 5, texts: ['示例大学', '学位论文原创性声明'] }, { index: 2, first: 6, last: 9, texts: ['第一章 绪论'] }]
    const cover = spec({ id: 'cover.top', part: '封面', prop: '上边距', value: 19.05, unit: '毫米', say: '封面上边距 1.905 厘米' }, '封面上边距 1.905 厘米')
    const v = judgeSections([ITEMS[0]!, cover], sections, spans, e.PAPER)
    expect(v.get('page.top')!.status).toBe('pass')
    expect(v.get('page.top')!.measured).toContain('按封面另写的上边距')
    expect(v.get('cover.top')!.status).toBe('pass')
    // 同样的值，但封面那条是通行做法：不能拿来豁免
    const def = { ...cover, source: { kind: 'default', why: '通行做法' } } as unknown as FormatItem
    expect(judgeSections([ITEMS[0]!, def], sections, spans, e.PAPER).get('page.top')!.status).toBe('fail')
    // 那一节里也有正文章节：不豁免
    const mixed = [{ ...spans[0]!, texts: ['示例大学', '第一章 绪论'] }, spans[1]!]
    expect(judgeSections([ITEMS[0]!, cover], sections, mixed, e.PAPER).get('page.top')!.status).toBe('fail')
  })

  it('长度从说法里取：紧挨着属性名的那个；整段只有一个长度就用它；Word 里 2.54 厘米对规范 25 毫米算不合', () => {
    expect(lengthFor('学位论文的上边距：25mm；下边距：20mm；左边距：30mm', '下边距')).toBeCloseTo((20 * 72) / 25.4, 3)
    expect(lengthFor('25mm', '上边距')).toBeCloseTo((25 * 72) / 25.4, 3)
    expect(lengthFor('上 2.5 厘米，下 2 厘米', '左边距')).toBeUndefined()
    expect(wordTarget(spec({ id: 'x', part: '页边距', prop: '左边距', value: 85, unit: '磅' }))).toBe(85)
    const sections = [{ index: 1, margins: { topPt: 72 } }]
    const v = judgeSections([spec({ id: 't', part: '页边距', prop: '上边距', value: 86.89, unit: '磅', say: '25mm' })], sections, [], e.PAPER)
    expect(v.get('t')!.status).toBe('fail')
  })

  it('checkWord：子 agent 说 pass，代码逐节判出第 1 节不合，check.json 记不合、写明第几节，自查不算通过', async () => {
    const dir = path.join(tmp, 'w')
    fs.mkdirSync(dir, { recursive: true })
    let state = initialState('w', 'check')
    const profile = { id: 'from-spec', name: '按规范', version: '1', basis: '', items: ITEMS } as Profile
    // 子 agent：每一项都说 pass，measured 照它看到的写（和真跑里一样：写着“封面节 54 磅”，status 还是 pass）
    const fanout: Fanout = {
      async run(_round, tasks): Promise<FanoutOutcome> {
        const results = tasks.map((t) => {
          const ids = new Set(t.prompt.split('\n').map((l) => l.split('｜')[0]!))
          return { items: ITEMS.filter((it) => ids.has(it.id)).map((it) => ({ id: it.id, status: 'pass', measured: '正文节 72 磅；封面节 54 磅（与正文节不一致）', why: '正文节合' })), summary: '都合' }
        })
        return { results, stopReason: 'completed', runs: [], ms: 0 }
      },
    }
    const w: Work = {
      session: 'w', mode: 'check', dir, fanout, agentic: true, cacheDir: path.join(tmp, 'cache'),
      state: { get: () => state, apply: (p) => (state = applyPatch(state, p, state.rev + 1)) },
      url: (f) => f,
    }
    fs.writeFileSync(path.join(dir, FILES.profile), JSON.stringify(profile))
    const file = twoSections(WRONG_COVER, MAIN)
    await checkWord(w, { path: file, name: 'paper.docx' }, { prepared: true })
    const report = (await load<CheckReport>(w, FILES.check))!
    const top = report.items.find((x) => x.id === 'page.top')!
    expect(top.status).toBe('fail')
    expect(String(top.measured)).toContain('第 1 节')
    expect(top.why).toContain('子 agent 判 pass，以代码为准')
    expect(report.items.find((x) => x.id === 'page.right')!.status).toBe('pass')
    // 代码判不了的（目标“同范文”）照旧用子 agent 的
    expect(report.items.find((x) => x.id === 'sample.top')!.status).toBe('pass')
    const h = classify({ profile, report, checkOnly: true })
    expect(h.passIds).not.toContain('page.top')
    expect(h.passIds).not.toContain('page.bottom')
    expect(h.passIds).not.toContain('page.left')
    expect(h.review.some((r) => r.id === 'page.top' && /量了，没对上/.test(r.why))).toBe(true)
  })
})
