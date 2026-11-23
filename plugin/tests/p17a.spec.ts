// P17a 插件服务端流水线回归测试：覆盖 H1 暴露的 2、11、12、13、14、15 项。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dropShadowedDefaults, substituteMissingFonts, tidyFontNames } from '../src/buildfix.ts'
import { type Doc, type Engine, engine, type FormatItem, type Profile } from '../src/engine.ts'
import { conflictAsk, type Flat, mergeAndCheckWithDefaults, unsureAsk } from '../src/formatting.ts'
import { classify } from '../src/honest.ts'
import { preflight } from '../src/preflight.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState } from '../src/shared.ts'
import { buildPaper, deliver, type Fanout, FILES, honestOf, labelParts, type LabelsRecord, load, pruneIrrelevantAsks, readPaper, summaryLine, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'

const FONTS = process.env.NLFM_FONTS
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-plugin-p17a-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

let e: Engine
let generic: FormatItem[]
beforeAll(async () => {
  e = await engine()
  generic = e.BUILTIN_PROFILES['generic-cn']!.items as FormatItem[]
})

function mkWork(name: string, mode: SessionState['mode'] = 'step', fanout?: Fanout): Work {
  let state = initialState(name, mode)
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir, { recursive: true })
  const noop: Fanout = fanout ?? { async run(_r, tasks) { return { results: tasks.map(() => null), stopReason: 'completed', runs: [], ms: 0 } } }
  return {
    session: name,
    mode,
    dir,
    fanout: noop,
    state: { get: () => state, apply: (p) => (state = applyPatch(state, p, state.rev + 1)) },
    url: (f) => `api/nlfm/file?session=${name}&name=${f}`,
  }
}

const flat = (x: Partial<Flat>): Flat => ({
  id: 'x', part: '正文', prop: '字号', level: 0, pairFrom: '', pairTo: '', say: '', value: '', valueType: 'string', unit: '无',
  source: 'spec', clause: '[1]', quote: 'q', measured: '', why: '', sampleValue: '', refPage: 0, ...x,
})

describe('第 2 项：论文题目缺失时绝不拿输入文件名充当题目或页眉', () => {
  it('无封面原稿叫 messy.md：labelParts 不填文件名，titleFrom 为 empty', async () => {
    const md = path.join(tmp, 'messy.md')
    fs.writeFileSync(md, '# 第一章 绪论\n\n这里是正文第一段。\n')
    const fan: Fanout = {
      async run(_r, tasks) {
        return {
          results: tasks.map(() => ({ labels: [{ id: 'b1', role: 'heading1' }, { id: 'b2', role: 'body' }], title: '' })),
          stopReason: 'completed',
          runs: [],
          ms: 1,
        }
      },
    }
    const w = mkWork('no-cover-messy', 'auto', fan)
    await readPaper(w, { path: md, name: 'messy.md' })
    const r = await labelParts(w)
    const rec = (await load<LabelsRecord>(w, FILES.labels))!
    expect(rec.title).toBe('')
    expect(rec.titleFrom).toBe('empty')
    expect(r.title).not.toContain('messy')
  })
})

describe('第 11、12 项：GB2312 字体映射、双栏页眉默认居中剔除、wordspec 防二次换算与字号联动', () => {
  it('tidyFontNames 在本机有楷体/仿宋时把 楷体_GB2312 / 仿宋_GB2312 归一成楷体/仿宋并同步 check.target；substituteMissingFonts 把华文楷体映射到楷体', () => {
    const p: Profile = {
      id: 'p', name: 'p', version: '1', basis: '',
      items: [
        { id: 'ref.font', part: '参考文献', prop: '字体', say: '楷体_GB2312', value: '楷体_GB2312', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } }, check: { metric: 'font', of: '参考文献', script: 'cjk', target: '楷体_GB2312' } },
        { id: 'fn.font', part: '脚注', prop: '字体', say: '仿宋_GB2312', value: '仿宋_GB2312', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } },
      ] as FormatItem[],
    }
    const tidied = tidyFontNames(p, ['宋体', '黑体', '楷体', '仿宋', 'Times New Roman'])
    expect(tidied.profile.items.map((x) => x.value)).toEqual(['楷体', '仿宋'])
    expect((tidied.profile.items[0]!.check as { target: string }).target).toBe('楷体')
    expect(tidied.profile.items[0]!.source.kind).toBe('spec')

    const sub = substituteMissingFonts(
      { id: 'p2', name: 'p2', version: '1', basis: '', items: [{ id: 'c', part: '参考文献', prop: '字体', say: '华文楷体', value: '华文楷体', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem] },
      ['宋体', '黑体', '楷体', 'Times New Roman'],
      generic,
    )
    expect(sub.profile.items[0]!.value).toBe('楷体')
  })

  it('dropShadowedDefaults 在左右双栏页眉时一并去掉通行做法的 header.align（避免误判居中不符），在目录有总段前时去掉 level=1 默认项', () => {
    const p: Profile = {
      id: 'p', name: 'p', version: '1', basis: '',
      items: [
        ...structuredClone(generic),
        { id: 'hdr.l', part: '页眉', prop: '内容', slot: 'left', say: '左', value: 'text:某大学', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
        { id: 'hdr.r', part: '页眉', prop: '内容', slot: 'right', say: '右', value: 'part', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
        { id: 'toc.before', part: '目录', prop: '段前', pair: { from: '目录', to: '目录' }, say: '段前 0 磅', value: 18, unit: '磅', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      ],
    }
    const r = dropShadowedDefaults(p)
    expect(r.dropped).toEqual(expect.arrayContaining(['header.content', 'header.align', 'toc.first-gap']))
    expect(r.profile.items.some((x) => x.id === 'header.align')).toBe(false)
  })

  it('wordspec 在补回默认项二次 convert 时保持幂等（不制造 12.72pt 叠行间距），且参考文献改成小四时默认 1.5 倍行距联动为 23.4 磅', () => {
    const specText = '正文小四号，1.5倍行距。中文摘要字号与正文相同，段前0磅；标题段前1行。参考文献小四号楷体。'
    const m = mergeAndCheckWithDefaults(e, new Map([
      ['page', [
        flat({ id: 'b.size', part: '正文', prop: '字号', say: '小四', value: '小四', unit: '字号名', quote: '正文小四号' }),
        flat({ id: 'b.pitch', part: '正文', prop: '行距', say: '1.5倍行距', value: '1.5', valueType: 'number', unit: '倍', quote: '1.5倍行距' }),
      ]],
      ['abstract', [
        flat({ id: 'abs.size', part: '中文摘要', prop: '字号', say: '与正文相同', value: '与正文相同', quote: '中文摘要字号与正文相同' }),
        // 故意给一条原话不存在的坏行距，触发 bad 剔除 + 默认项补回 + 第二次 convert(good)
        flat({ id: 'abs.bad-pitch', part: '中文摘要', prop: '行距', say: '2.04磅', value: '2.04', valueType: 'number', unit: '磅', quote: '不存在的原话' }),
        flat({ id: 'abs.before', part: '中文摘要', prop: '段前', say: '段前0磅', value: '0', valueType: 'number', unit: '磅', quote: '段前0磅' }),
        flat({ id: 'abs.title-before', part: '中文摘要', prop: '段前', slot: 'title', say: '标题段前1行', value: '1', valueType: 'number', unit: '行', quote: '标题段前1行' }),
      ]],
      ['refs', [
        flat({ id: 'ref.size', part: '参考文献', prop: '字号', say: '小四', value: '小四', unit: '字号名', quote: '参考文献小四号楷体' }),
      ]],
    ]), specText, { defaults: generic })

    const absGap = m.profile.items.find((x) => x.id === 'abs.before')!
    // 正文小四 1.5 倍行距（below=7.38pt）+ 补回的摘要默认 18 磅行距（above=13.32pt）+ 段前 0 = 20.7pt（绝不能是坏行距残留的 12.72pt 或被标题 1 行污染的 36.3pt！）
    expect(absGap.value).toBeCloseTo(20.7, 1)
    const refPitch = m.profile.items.find((x) => x.id === 'ref.pitch')!
    expect(refPitch.value).toBeCloseTo(23.4, 1)
    const refHang = m.profile.items.find((x) => x.id === 'ref.hang')!
    expect(refHang.value).toBeCloseTo(6, 1)
  })
})

describe('第 13 项：自查三口径完全同源，页级问题拦截静默通过，preflight 核对页码与页眉', () => {
  it('report.pageIssues 缺页码或 engineReview 页眉缺题目时，对应规范项从 passIds 挪进 review，绝不标成通过', () => {
    const p: Profile = {
      id: 'p', name: 'p', version: '1', basis: '',
      items: [
        { id: 'pg.fmt', part: '页码', prop: '页码格式', say: '阿拉伯数字', value: 'front:upper-roman,main:arabic', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } },
        { id: 'hdr.c', part: '页眉', prop: '内容', say: '论文题目', value: 'title', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } },
      ] as FormatItem[],
    }
    const report = {
      profile: 'p', pages: 5, summary: { pass: 2, fail: 0, unmeasured: 0 }, labeling: 'map', parts: {}, unlabeled: 0,
      items: [
        { id: 'pg.fmt', part: '页码', prop: '页码格式', say: '阿拉伯数字', status: 'pass' },
        { id: 'hdr.c', part: '页眉', prop: '内容', say: '论文题目', status: 'pass' },
      ],
      pageIssues: [
        { kind: 'missing-pagenum', part: '页码', prop: '起始规则', pages: [3, 4], message: '有 2 页按规范应编页码，但页面上没有页码' },
      ],
    } as never
    const h = classify({
      profile: p,
      report,
      use: { typeset: { ids: ['pg.fmt', 'hdr.c'] } },
      engineReview: [{ page: 3, where: '页眉', what: '原稿上没认出论文题目，页眉里论文题目那一栏暂留空' }],
    })
    expect(h.pass).toBe(0)
    expect(h.passIds).toEqual([])
    expect(h.review.map((x) => x.id)).toEqual(['pg.fmt', 'hdr.c'])
  })

  it.skipIf(!FONTS)('buildPaper、会话 output.honest、summaryLine 与 deliver 的三类数字完全一致；preflight 抓出缺页码和文件名页眉', async () => {
    const md = path.join(tmp, 'messy.md')
    fs.writeFileSync(md, '# 第一章 绪论\n\n这里是正文第一段。\n')
    const fan: Fanout = {
      async run(_r, tasks) {
        return {
          results: tasks.map(() => ({ labels: [{ id: 'b1', role: 'heading1' }, { id: 'b2', role: 'body' }], title: '' })),
          stopReason: 'completed', runs: [], ms: 1,
        }
      },
    }
    const w = mkWork('sync-honest', 'step', fan)
    w.fonts = FONTS
    await readPaper(w, { path: md, name: 'messy.md' })
    const p = structuredClone(e.BUILTIN_PROFILES['generic-cn']!)
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(p))
    await labelParts(w)
    const built = await buildPaper(w)
    fs.writeFileSync(path.join(w.dir, FILES.selftest), JSON.stringify([]))
    const outHonest = w.state.get().output?.honest!
    expect(outHonest).toBeDefined()
    expect(built.summary).toContain(outHonest.line)
    const deliv = await deliver(w)
    expect(deliv.selfCheck).toEqual({ pass: outHonest.pass, default: outHonest.default, review: outHonest.review.length })

    // 构造一个页眉印了文件名 "messy"、且正文页缺页码的假页表测试 preflight 页级检查
    const pdfBytes = new Uint8Array(fs.readFileSync(path.join(w.dir, FILES.pdf)))
    const doc = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.docTypeset), 'utf8')) as Doc
    const badPf = await preflight(e, {
      pdf: pdfBytes,
      map: [],
      doc: { ...doc, meta: {} },
      profile: e.BUILTIN_PROFILES['generic-cn']!,
      pageTable: [{ page: 1, group: 'cover', kind: 'cover', blank: true }, { page: 2, group: 'main', kind: 'chapter' }],
      paperName: 'messy.docx',
    })
    expect(badPf.issues.some((i) => i.check === 'blank')).toBe(true)

    // 带 slot 的“全文/单双面=单面”排在无 slot 的“全文/单双面=双面”前面时，前置转正文的偶数垫页合法，不误报多余空白页
    const duplexWithSlot: Profile = {
      ...structuredClone(e.BUILTIN_PROFILES['generic-cn']!),
      items: [
        { id: 'page.single-front', part: '全文', prop: '单双面', slot: 'before-abstract', say: '摘要前单面', value: '单面', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
        ...structuredClone(e.BUILTIN_PROFILES['generic-cn']!.items),
        { id: 'page.duplex', part: '全文', prop: '单双面', say: '双面', value: '双面', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } } as FormatItem,
      ],
    }
    const okPf = await preflight(e, {
      pdf: pdfBytes,
      map: [],
      doc,
      profile: duplexWithSlot,
      pageTable: [
        { page: 1, group: 'front', kind: 'toc', blank: false },
        { page: 2, group: 'front', kind: 'toc', blank: true },
        { page: 3, group: 'main', kind: 'chapter', blank: false },
      ],
    })
    expect(okPf.issues.filter((i) => i.check === 'blank')).toEqual([])
  }, 120_000)
})

describe('第 15 项：一步步来提问按原稿实际部位精简，选项文案人话化', () => {
  it('unsureAsk 与 conflictAsk 不出现“按「按…」”，把“可选择加粗或不加粗 vs 不加粗”拆成清晰二选一，“模式一”附上具体值', () => {
    const a1 = unsureAsk({
      id: 'h3.bold', part: '三级标题', prop: '加粗', value: true, unit: '无',
      say: '可选择加粗或不加粗', why: '规范允许两种', clause: '[4]', quote: '可选择加粗或不加粗',
      alt: { say: '按不加粗', value: 'false', unit: '无', quote: '可选择加粗或不加粗' },
    })
    expect(a1.options.map((o) => o.label)).toEqual(['按「加粗」', '按「不加粗」'])
    expect(JSON.stringify(a1)).not.toContain('按「按')

    const a2 = unsureAsk({
      id: 'cite.mode', part: '引用标注', prop: '位置', value: 'super', unit: '无',
      say: '按模式一', why: '给了两种模式', clause: '[6]', quote: '模式一或模式二',
      alt: { say: '模式二', value: 'inline', unit: '无', quote: '模式一或模式二' },
    })
    expect(a2.options[0]!.label).toBe('按「模式一（super）」')
    expect(a2.options[1]!.label).toBe('按「模式二（inline）」')

    const c1 = conflictAsk({ id: 'h1.align', part: '一级标题', say: '按居中', spec: 'center', sample: 'left', clause: '[2]', quote: '居中' })
    expect(c1.title).not.toContain('按居中')
    expect(c1.detail).toContain('居中')
    expect(c1.detail).toContain('居左')
  })

  it('pruneIrrelevantAsks 过滤掉原稿不存在的附录、成果清单、英文目录、公式、四级标题分歧，保留正文和一级标题分歧', async () => {
    const w = mkWork('prune-asks', 'step')
    fs.writeFileSync(path.join(w.dir, FILES.raw), JSON.stringify([
      { id: 'b1', content: [{ t: 'text', text: '第一章 绪论' }], clues: { shape: 'paragraph' } },
      { id: 'b2', content: [{ t: 'text', text: '正文内容。' }], clues: { shape: 'paragraph' } },
    ]))
    fs.writeFileSync(path.join(w.dir, FILES.sections), JSON.stringify([{ id: 's1', kind: 'chapter', title: '第一章 绪论', blocks: ['b1', 'b2'] }]))
    fs.writeFileSync(path.join(w.dir, FILES.rules), JSON.stringify({ sure: { b1: 'heading1', b2: 'body' }, pending: [] }))
    fs.writeFileSync(path.join(w.dir, FILES.format), JSON.stringify({
      conflicts: [
        { id: 'app.size', part: '附录', say: '小四', spec: '小四', sample: '五号', clause: '1', quote: 'q' },
        { id: 'ach.size', part: '成果清单', say: '五号', spec: '五号', sample: '小四', clause: '1', quote: 'q' },
        { id: 'body.size', part: '正文', say: '小四', spec: '小四', sample: '五号', clause: '1', quote: 'q' },
      ],
      unsure: [
        { id: 'eq.num', part: '公式', say: '按章编号', why: 'w', clause: '1', quote: 'q', alt: { say: '全文连续', value: '1', unit: '无', quote: 'q' } },
        { id: 'h4.bold', part: '四级标题', say: '加粗', why: 'w', clause: '1', quote: 'q', alt: { say: '不加粗', value: 'false', unit: '无', quote: 'q' } },
        { id: 'h1.bold', part: '一级标题', say: '加粗', why: 'w', clause: '1', quote: 'q', alt: { say: '不加粗', value: 'false', unit: '无', quote: 'q' } },
      ],
    }))
    w.state.apply({
      op: 'set',
      fields: {
        asks: [
          { id: 'fmt-app.size', title: '附录', detail: '', options: [] },
          { id: 'fmt-ach.size', title: '成果清单', detail: '', options: [] },
          { id: 'fmt-body.size', title: '正文', detail: '', options: [] },
          { id: 'unsure-eq.num', title: '公式', detail: '', options: [] },
          { id: 'unsure-h4.bold', title: '四级标题', detail: '', options: [] },
          { id: 'unsure-h1.bold', title: '一级标题', detail: '', options: [] },
        ],
      },
    })
    await pruneIrrelevantAsks(w)
    expect(w.state.get().asks.map((a) => a.id)).toEqual(['fmt-body.size', 'unsure-h1.bold'])
  })
})
