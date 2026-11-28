import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { humanizeHonestWhy } from '../src/client/view.ts'
import { type CheckReport, type Doc, type Engine, engine, type FlowEntry, type FormatItem, type Profile } from '../src/engine.ts'
import { type Flat, levelSizeMismatchInQuote, mergeAndCheckWithDefaults, wordingProblem } from '../src/formatting.ts'
import { classify } from '../src/honest.ts'
import { canonicalPlace, normalizeWording, refHeadingOrLabelKind } from '../src/normalize.ts'
import { captionNumber, preflight } from '../src/preflight.ts'
import { initialState } from '../src/rounds.ts'
import { deliver, draftFormat, FILES, honestOf, runPreflight, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'

let e: Engine
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p21-plugin-'))
beforeAll(async () => {
  e = await engine()
})
afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true })
})

function makeFlat(overrides: Partial<Flat>): Flat {
  return {
    id: 'toc.l1.size',
    part: '目录',
    prop: '字号',
    level: 1,
    slot: '',
    pairFrom: '',
    pairTo: '',
    say: '小三号',
    value: '小三',
    valueType: 'string',
    unit: '字号名',
    source: 'spec',
    clause: '[6]',
    quote: '',
    measured: '',
    why: '',
    sampleValue: '',
    refPage: 0,
    refLine: 0,
    unsure: '',
    altSay: '',
    altValue: '',
    altUnit: '',
    altQuote: '',
    ...overrides,
  }
}

function minimalPdf(content: string): Uint8Array {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ]
  let s = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, idx) => {
    offsets.push(Buffer.byteLength(s))
    s += `${idx + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = Buffer.byteLength(s)
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(s, 'latin1'))
}

function makeWork(name: string, mode: Work['mode'] = 'auto', fanout?: Work['fanout']): Work {
  const dir = path.join(tmp, name)
  fs.mkdirSync(dir, { recursive: true })
  let cur = initialState(name, mode)
  return {
    session: name,
    mode,
    dir,
    url: (f) => `api/nlfm/sessions/${name}/files/${f}`,
    state: {
      get: () => cur,
      apply: (patch) => {
        cur = applyPatch(cur, patch, cur.rev + 1)
        return cur
      },
    },
    fanout:
      fanout ??
      ({
        async run() {
          return { results: [], stopReason: 'completed', runs: [], ms: 1 }
        },
      } as Work['fanout']),
  }
}

describe('P21 问题1（H-1）：多级目录与标题字号引文错位核对', () => {
  const tocQuote = '中文目录的格式如下：第一章……（小3号黑体加重） 第一节……（4号黑体加重） 一、……（小4号黑体加重）'
  const specText = `[6] ${tocQuote}`

  it('目录一级错填四号、二级错填小四时：wordingProblem报错、merge拦截进droppedItems且绝不进入passIds', () => {
    const wrongL1 = makeFlat({ id: 'toc.l1.size', part: '目录', prop: '字号', level: 1, say: '四号', value: '四号', quote: tocQuote })
    const wrongL2 = makeFlat({ id: 'toc.l2.size', part: '目录', prop: '字号', level: 2, say: '小四', value: '小四', quote: tocQuote })
    const rightL3 = makeFlat({ id: 'toc.l3.size', part: '目录', prop: '字号', level: 3, say: '小四号', value: '小四', quote: tocQuote })

    const itemL1: FormatItem = {
      id: 'toc.l1.size',
      part: '目录',
      prop: '字号',
      level: 1,
      say: '四号',
      value: '四号',
      unit: '字号名',
      source: { kind: 'spec', ref: { clause: '[6]', quote: tocQuote } },
    }
    expect(levelSizeMismatchInQuote(e, itemL1, tocQuote)).toMatch(/目录第1级.*小3号（15磅）.*四号/)
    expect(wordingProblem(itemL1, e)).toMatch(/目录第1级/)
    // 不传 e 时（单参数调用）同样能识别错位
    expect(wordingProblem(itemL1)).toMatch(/目录第1级/)

    const defaults = e.BUILTIN_PROFILES['generic-cn']!.items
    const m = mergeAndCheckWithDefaults(e, new Map([['toc', [wrongL1, wrongL2, rightL3]]]), specText, { defaults })

    // 1) problems 中包含明确返工提示，供拆格式子 agent 修正
    const tocProbs = (m.problems.get('toc') ?? []).join('\n')
    expect(tocProbs).toContain('toc.l1.size')
    expect(tocProbs).toContain('toc.l2.size')
    expect(tocProbs).not.toContain('toc.l3.size')

    // 2) 错位的 spec 项绝不原样进入 profile.items，而是记入 droppedItems 交用户复核
    expect(m.profile.items.some((x) => x.id === 'toc.l1.size')).toBe(false)
    expect(m.profile.items.some((x) => x.id === 'toc.l2.size')).toBe(false)
    expect(m.profile.items.some((x) => x.id === 'toc.l3.size' && x.source.kind === 'spec')).toBe(true)
    expect(m.droppedItems.map((d) => d.id)).toEqual(expect.arrayContaining(['toc.l1.size', 'toc.l2.size']))

    // 3) honest.classify 中绝不进入 passIds 或 defaultIds，而是诚实进入 review
    const report: CheckReport = {
      profile: m.profile.id,
      pages: 5,
      summary: { pass: m.profile.items.length, fail: 0, unmeasured: 0 },
      labeling: 'map',
      parts: { 目录: 6, 正文: 30 },
      unlabeled: 0,
      ms: 1,
      items: m.profile.items.map((it) => ({ id: it.id, part: it.part, prop: it.prop, say: it.say, status: 'pass', samples: 3 })),
    }
    const h = classify({
      profile: m.profile,
      report,
      use: { typeset: { ids: m.profile.items.map((x) => x.id) } },
      record: { droppedItems: m.droppedItems },
      map: [{ id: 'toc-1', part: '目录', segments: [{ page: 2, baselines: [150], x0: 70, x1: 520 }] }],
    })
    expect(h.passIds).not.toContain('toc.l1.size')
    expect(h.passIds).not.toContain('toc.l2.size')
    // 存在 droppedAt 时，目录字号位置的通用兜底项也不能伪称“规范没写”
    expect(h.defaultIds).not.toContain('toc.size.1')
    expect(h.defaultIds).not.toContain('toc.size.2')
    expect(h.review.some((r) => r.id === 'toc.l1.size' && r.why.includes('小3号'))).toBe(true)
    expect(h.review.some((r) => r.id === 'toc.l2.size' && r.why.includes('4号'))).toBe(true)
  })

  it('兼容各级标题、人文编号层级、示例括号吸收、并列共享字号及行距段距磅值排除，且返工改对后正常收录', async () => {
    // 显式级别名紧跟示例括号 + 段前段后磅值干扰
    const q1 = '一级标题（如“一、”）采用小三号黑体，段前12磅，行距20磅；二级标题（如“（一）”）采用四号黑体，段前6磅。'
    const okH1: FormatItem = {
      id: 'h1.size',
      part: '一级标题',
      prop: '字号',
      say: '小三号',
      value: '小三',
      unit: '字号名',
      source: { kind: 'spec', ref: { clause: '[3]', quote: q1 } },
    }
    const sneaky12ptH1: FormatItem = { ...okH1, say: '小四号', value: '小四' }
    expect(levelSizeMismatchInQuote(e, okH1, q1)).toBeUndefined()
    // 段前12磅绝不能被当成一级标题字号12磅放行
    expect(levelSizeMismatchInQuote(e, sneaky12ptH1, q1)).toMatch(/一级标题.*小三号（15磅）/)

    // 并列层级共享字号
    const q2 = '一级标题、二级标题采用四号黑体，三级标题采用小四号黑体。'
    const sharedH1: FormatItem = {
      id: 'h1.s',
      part: '一级标题',
      prop: '字号',
      say: '四号',
      value: '四号',
      unit: '字号名',
      source: { kind: 'spec', ref: { clause: '[4]', quote: q2 } },
    }
    expect(levelSizeMismatchInQuote(e, sharedH1, q2)).toBeUndefined()

    // draftFormat 第一次错位退回、第二次修正后正常收录且不留残余 droppedItems
    const specFile = path.join(tmp, 'toc-spec.txt')
    fs.writeFileSync(specFile, `${tocQuote}\n`)
    let tocTries = 0
    const w = makeWork('rework-toc', 'auto', {
      async run(_round, tasks) {
        return {
          results: tasks.map((t) => {
            if (t.id === 'toc') {
              tocTries += 1
              if (tocTries === 1) {
                return {
                  items: [
                    makeFlat({ id: 'toc.l1.size', part: '目录', prop: '字号', level: 1, say: '四号', value: '四号', quote: tocQuote }),
                    makeFlat({ id: 'toc.l2.size', part: '目录', prop: '字号', level: 2, say: '小四', value: '小四', quote: tocQuote }),
                  ],
                }
              }
              return {
                items: [
                  makeFlat({ id: 'toc.l1.size', part: '目录', prop: '字号', level: 1, say: '小3号', value: '小三', quote: tocQuote }),
                  makeFlat({ id: 'toc.l2.size', part: '目录', prop: '字号', level: 2, say: '4号', value: '四号', quote: tocQuote }),
                ],
              }
            }
            return { notSpecified: { reason: '本段未写其他部位', quote: tocQuote }, items: [] }
          }),
          stopReason: 'completed',
          runs: [],
          ms: 2,
        }
      },
    })
    await draftFormat(w, { spec: specFile })
    expect(tocTries).toBe(2)
    const savedProfile = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.profile), 'utf8')) as Profile
    expect(savedProfile.items.find((x) => x.id === 'toc.l1.size')?.value).toBe('小三')
    expect(savedProfile.items.find((x) => x.id === 'toc.l2.size')?.value).toBe('四号')
    const savedRec = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.format), 'utf8')) as { droppedItems?: { id: string }[] }
    expect(savedRec.droppedItems ?? []).toEqual([])
  })
})

describe('P21 问题2（H-2）：“参考文献：”前置标识行与章节标题对齐不混淆文献条目', () => {
  const colonQuote = '在参考文献前，独立一行，以4号黑体加重字左顶格写“参考文献：”作为标识。'
  const specText = `[12] ${colonQuote}\n[13] 参考文献条目用五号宋体。`

  it('带冒号的“参考文献：”标识行（无论有无slot=title）均不覆盖文献条目属性、不拉歪一级标题，诚实进入review', () => {
    const noSlotFlat = makeFlat({
      id: 'refs.list-title-align',
      part: '参考文献',
      prop: '对齐',
      level: 0,
      slot: '',
      say: '左顶格',
      value: 'left',
      unit: '无',
      clause: '[12]',
      quote: colonQuote,
    })
    const withSlotFlat = makeFlat({
      id: 'refs.title-align',
      part: '参考文献',
      prop: '对齐',
      level: 0,
      slot: 'title',
      say: '左顶格',
      value: 'left',
      unit: '无',
      clause: '[12]',
      quote: colonQuote,
    })

    const defaults = e.BUILTIN_PROFILES['generic-cn']!.items
    const m = mergeAndCheckWithDefaults(e, new Map([['refs', [noSlotFlat, withSlotFlat]]]), specText, { defaults })

    const item1 = m.profile.items.find((x) => x.id === 'refs.list-title-align')!
    const item2 = m.profile.items.find((x) => x.id === 'refs.title-align')!
    expect(item1.prop).toBe('其他')
    expect(item1.slot).toBe('title')
    expect(item2.prop).toBe('其他')
    expect(item2.slot).toBe('title')
    // 文献条目原本的默认对齐保持 default，不被冒名顶替成 spec
    expect(m.profile.items.find((x) => x.part === '参考文献' && x.prop === '对齐' && !x.slot)?.source.kind).toBe('default')
    // 不存在 slot='title' 的 对齐='left' 把一级标题“参考文献”拉歪
    expect(m.profile.items.some((x) => x.part === '参考文献' && x.prop === '对齐' && x.slot === 'title')).toBe(false)

    // 即使有人绕过 normalize 直接把未归一的项和 pass 检查结果送进 classify，也绝不进入 passIds
    const unnormalizedProfile: Profile = {
      id: 'p',
      name: 'p',
      version: '1',
      basis: '',
      items: [
        {
          id: 'refs.list-title-align',
          part: '参考文献',
          prop: '对齐',
          say: '左顶格',
          value: 'left',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '[12]', quote: colonQuote } },
        },
      ],
    }
    const fakePassReport: CheckReport = {
      profile: 'p',
      pages: 10,
      summary: { pass: 1, fail: 0, unmeasured: 0 },
      labeling: 'map',
      parts: { 参考文献: 20 },
      unlabeled: 0,
      ms: 1,
      items: [{ id: 'refs.list-title-align', part: '参考文献', prop: '对齐', say: '左顶格', status: 'pass', samples: 20 }],
    }
    const h = classify({
      profile: unnormalizedProfile,
      report: fakePassReport,
      use: { typeset: { ids: ['refs.list-title-align'] } },
      map: [{ id: 'r1', part: '参考文献', segments: [{ page: 9, baselines: [120], x0: 70, x1: 520 }] }],
    })
    expect(h.passIds).toEqual([])
    expect(h.review.map((r) => r.id)).toContain('refs.list-title-align')
  })

  it('普通无冒号“参考文献”章节标题漏写slot时自动补上slot=title；英文刊名斜体不受影响', () => {
    const plainHeadingItem: FormatItem = {
      id: 'refs.title-font',
      part: '参考文献',
      prop: '字体',
      say: '标题黑体',
      value: '黑体',
      unit: '无',
      source: { kind: 'spec', ref: { clause: '[10]', quote: '“参考文献”四字用三号黑体居中' } },
    }
    expect(refHeadingOrLabelKind(plainHeadingItem)).toBe('section-title')
    expect(canonicalPlace(plainHeadingItem)).toMatchObject({ part: '参考文献', prop: '字体', slot: 'title' })

    const containerItalic: FormatItem = {
      id: 'refs.journal-title-italic',
      part: '参考文献',
      prop: '斜体',
      slot: 'title',
      say: '英文文献期刊名用斜体',
      value: true,
      unit: '无',
      source: { kind: 'spec', ref: { clause: '[11]', quote: '英文参考文献中的期刊名用斜体' } },
    }
    expect(refHeadingOrLabelKind(containerItalic)).toBeUndefined()
    normalizeWording(e, containerItalic)
    expect(containerItalic.prop).toBe('斜体')
  })
})

describe('P21 问题3（H-3）：0页/未生成部件严禁说“排了” + 交付末尾自然自查提醒', () => {
  it('成品未生成的声明页、英文摘要、书脊、表注、脚注、上标引用标注绝不出现“排了”二字，内容规则与已排缺量法准确区分', () => {
    const items: FormatItem[] = [
      { id: 'decl.font', part: '声明页', prop: '字体', say: '宋体', value: '宋体', unit: '无', source: { kind: 'spec', ref: { clause: '[1]', quote: '宋体' } } },
      { id: 'abs-en.font', part: '英文摘要', prop: '西文字体', say: 'Times New Roman', value: 'Times New Roman', unit: '无', source: { kind: 'spec', ref: { clause: '[2]', quote: 'Times New Roman' } } },
      { id: 'spine.font', part: '书脊', prop: '字体', say: '黑体', value: '黑体', unit: '无', source: { kind: 'spec', ref: { clause: '[3]', quote: '黑体' } } },
      { id: 'tnote.size', part: '表注', prop: '字号', say: '五号', value: '五号', unit: '字号名', source: { kind: 'spec', ref: { clause: '[4]', quote: '五号' } } },
      { id: 'fn.size', part: '脚注', prop: '字号', say: '小五号', value: '小五', unit: '字号名', source: { kind: 'spec', ref: { clause: '[5]', quote: '小五号' } } },
      { id: 'cite.pos', part: '引用标注', prop: '位置', say: '上标', value: 'super', unit: '无', source: { kind: 'spec', ref: { clause: '[6]', quote: '上标' } } },
      { id: 'kw.count', part: '关键词', prop: '数量', say: '关键词3至5个', value: 5, unit: '个', source: { kind: 'spec', ref: { clause: '[7]', quote: '关键词3至5个' } } },
      { id: 'cover.font', part: '封面', prop: '字体', slot: 'title', say: '二号黑体', value: '黑体', unit: '无', source: { kind: 'spec', ref: { clause: '[8]', quote: '二号黑体' } } },
    ]
    const profile: Profile = { id: 'p', name: 'p', version: '1', basis: '', items }
    const report: CheckReport = {
      profile: 'p',
      pages: 4,
      summary: { pass: 0, fail: 0, unmeasured: items.length },
      labeling: 'map',
      parts: { 封面: 6, 中文摘要: 8, 关键词: 1, 正文: 40 },
      unlabeled: 0,
      ms: 1,
      items: [
        { id: 'decl.font', part: '声明页', prop: '字体', say: '宋体', status: 'unmeasured', why: '声明页上的各栏认不出是哪一栏（按版面特征认不出；对照表也只记到“声明页”，不分栏），不拿别的行顶替，要人看' },
        { id: 'abs-en.font', part: '英文摘要', prop: '西文字体', say: 'Times New Roman', status: 'unmeasured', why: '这份 PDF 里没有认出“英文摘要”' },
        { id: 'spine.font', part: '书脊', prop: '字体', say: '黑体', status: 'unmeasured', why: '书脊上的各栏认不出是哪一栏' },
        { id: 'tnote.size', part: '表注', prop: '字号', say: '五号', status: 'unmeasured', why: '这份 PDF 里没有认出“表注”' },
        { id: 'fn.size', part: '脚注', prop: '字号', say: '小五号', status: 'unmeasured', why: '这份 PDF 里没有认出“脚注”' },
        { id: 'cite.pos', part: '引用标注', prop: '位置', say: '上标', status: 'unmeasured', why: '这份 PDF 里没有认出上标的引用标注' },
        { id: 'kw.count', part: '关键词', prop: '数量', say: '关键词3至5个', status: 'unmeasured', why: '内容性的规则，检查器量不出来，要人看' },
        { id: 'cover.font', part: '封面', prop: '字体', say: '二号黑体', status: 'unmeasured', why: '对照表也只记到“封面”，不分栏' },
      ],
    }
    const map: FlowEntry[] = [
      { id: 'c1', part: '封面', segments: [{ page: 1, baselines: [200], x0: 100, x1: 495 }] },
      { id: 'k1', part: '关键词', segments: [{ page: 2, baselines: [420], x0: 70, x1: 400 }] },
      { id: 'b1', part: '正文', segments: [{ page: 3, baselines: [100], x0: 70, x1: 520 }] },
    ]
    // 模拟真实运行中 resolveLayout / Word 样式表读取过全部 id
    const h = classify({
      profile,
      report,
      use: { typeset: { ids: items.map((x) => x.id) } },
      map,
      pageTable: [
        { page: 1, group: 'cover', kind: 'cover' },
        { page: 2, group: 'front', kind: 'abstract-zh' },
        { page: 3, group: 'main', kind: 'chapter' },
      ],
    })
    expect(h.passIds).toEqual([])
    const whyById = new Map(h.review.map((r) => [r.id!, r.why]))

    for (const id of ['decl.font', 'abs-en.font', 'spine.font', 'tnote.size', 'fn.size', 'cite.pos', 'kw.count', 'cover.font']) {
      const rawWhy = whyById.get(id)!
      expect(rawWhy).not.toContain('排了')
      expect(humanizeHonestWhy(rawWhy)).not.toContain('排了')
    }
    expect(whyById.get('decl.font')).toMatch(/成品未生成/)
    expect(whyById.get('abs-en.font')).toMatch(/成品未生成/)
    expect(whyById.get('spine.font')).toMatch(/成品未生成/)
    expect(whyById.get('tnote.size')).toMatch(/成品中没有检出这一元素/)
    expect(whyById.get('fn.size')).toMatch(/成品中没有检出这一元素/)
    expect(whyById.get('cite.pos')).toMatch(/成品中没有检出这一元素/)
    expect(whyById.get('kw.count')).toBe('属于内容或体例要求，代码无法自动核验，请人工核对')
    expect(whyById.get('cover.font')).toMatch(/^已按该样式排版，检查器暂量不到这一项/)

    // 目录已生成在第4、5页但仅展开到2级时，第3级目录项不得误报“成品未生成”，应诚实说明未包含第3级条目
    const tocProfile: Profile = {
      id: 'p-toc',
      name: 'p-toc',
      version: '1',
      basis: '',
      items: [
        { id: 'toc.l1.size', part: '目录', prop: '字号', level: 1, say: '小三号', value: '小三', unit: '字号名', source: { kind: 'spec', ref: { clause: '[7]', quote: '小三号' } } },
        { id: 'toc.l3.font', part: '目录', prop: '字体', level: 3, say: '宋体', value: '宋体', unit: '无', source: { kind: 'spec', ref: { clause: '[7]', quote: '宋体' } } },
      ],
    }
    const tocReport: CheckReport = {
      profile: 'p-toc',
      pages: 6,
      summary: { pass: 1, fail: 0, unmeasured: 1 },
      labeling: 'map',
      parts: { 目录: 18 },
      unlabeled: 0,
      ms: 1,
      items: [
        { id: 'toc.l1.size', part: '目录', prop: '字号', say: '小三号', status: 'pass', samples: 6 },
        { id: 'toc.l3.font', part: '目录', prop: '字体', say: '宋体', status: 'unmeasured', why: '这份 PDF 里没有认出“目录”' },
      ],
    }
    const tocHonest = classify({
      profile: tocProfile,
      report: tocReport,
      use: { typeset: { ids: ['toc.l1.size', 'toc.l3.font'] } },
      map: [{ id: 't1', part: '目录', segments: [{ page: 4, baselines: [150], x0: 70, x1: 520 }, { page: 5, baselines: [150], x0: 70, x1: 520 }] }],
    })
    expect(tocHonest.passIds).toEqual(['toc.l1.size'])
    const tocL3 = tocHonest.review.find((r) => r.id === 'toc.l3.font')!
    expect(tocL3.pages).toEqual([4, 5])
    expect(tocL3.why).toBe('该部分已生成，但成品中未包含第3级条目，请对照规范核对')
    expect(tocL3.why).not.toContain('成品未生成')
    expect(tocL3.why).not.toContain('排了')
  })

  it('deliver 在交付说明末尾附上平实自然的交前通读自查提醒，无中英数字间空格', async () => {
    const w = makeWork('deliver-reminder', 'auto')
    const generic = e.BUILTIN_PROFILES['generic-cn']!
    const pdfBytes = minimalPdf('BT /F1 12 Tf 90 740 Td (Body) Tj ET')
    const checkReport: CheckReport = {
      profile: generic.id,
      pages: 1,
      summary: { pass: 1, fail: 0, unmeasured: 0 },
      items: [{ id: 'body.size', part: '正文', prop: '字号', say: '小四号', status: 'pass', samples: 5 }],
      labeling: 'map',
      parts: { 正文: 5 },
      unlabeled: 0,
      ms: 1,
    }
    fs.writeFileSync(path.join(w.dir, FILES.paper), JSON.stringify({ name: '合成论文.docx', source: '合成论文.docx', blocks: 2, readAt: 1 }))
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(generic))
    fs.writeFileSync(path.join(w.dir, FILES.doc), JSON.stringify({ version: 1, meta: { title: '合成研究' }, parts: [] }))
    fs.writeFileSync(path.join(w.dir, FILES.docTypeset), JSON.stringify({ version: 1, meta: { title: '合成研究' }, parts: [] }))
    fs.writeFileSync(path.join(w.dir, FILES.pdf), pdfBytes)
    fs.writeFileSync(path.join(w.dir, FILES.check), JSON.stringify(checkReport))
    fs.writeFileSync(path.join(w.dir, FILES.map), JSON.stringify({ profile: generic.id, entries: [], pages: [] }))
    fs.writeFileSync(path.join(w.dir, FILES.selftest), JSON.stringify([]))
    fs.writeFileSync(path.join(w.dir, FILES.build), JSON.stringify({ pages: 1, textSame: true, check: checkReport.summary, typesetRound: 1, finalRound: 1, ms: 10 }))

    const res = await deliver(w)
    const lastNote = res.formatNotes?.at(-1) ?? ''
    expect(lastNote).toBe('提示：自己的文章在正式提交前，建议再通读自查一遍必交部件与内容细节。')
    expect(lastNote).not.toMatch(/[\u4e00-\u9fff]\s+[A-Za-z0-9]|[A-Za-z0-9]\s+[\u4e00-\u9fff]/)
  })
})

describe('P21 问题4（H-4）：多段图表编号解析 + 裸表/Emoji/著者-出版年冲突检出并同步 honest.review', () => {
  it('captionNumber 支持多段数字与字母混合路径（表 3.B.1 / 图 5.A.2），且不吞英文冠词 A', () => {
    expect(captionNumber('表 3.B.1 实验设计')).toMatchObject({ word: '表', path: [3, 2, 1], own: 1, text: '表3.B.1' })
    expect(captionNumber('表 3.B.2 基准结果')).toMatchObject({ word: '表', path: [3, 2, 2], own: 2, text: '表3.B.2' })
    expect(captionNumber('表 3.B.3 异质性检验')).toMatchObject({ word: '表', path: [3, 2, 3], own: 3, text: '表3.B.3' })
    expect(captionNumber('图 5.A.2 动态响应')).toMatchObject({ word: '图', path: [5, 1, 2], own: 2, text: '图5.A.2' })
    expect(captionNumber('Table 3.1. A Comparison of Methods')).toMatchObject({ word: 'Table', path: [3, 1], own: 1, text: 'Table3.1' })
  })

  it('表 3.B.1～3.B.3 连续不误报重号；裸表、emoji 🎯、著者-出版年引文冲突准确检出（owner=source，ok=true）并进入 honest.review', async () => {
    const doc: Doc = {
      version: 1,
      meta: { title: '合成实验论文' },
      parts: [
        {
          id: 'ch3',
          kind: 'chapter',
          footnotes: [],
          blocks: [
            { id: 'h3', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '实验分析' }] },
            {
              id: 'p1',
              kind: 'paragraph',
              role: 'body',
              content: [{ t: 'text', text: '既有研究（Ding 等, 2024）与 Smith et al. (2023) 以及（陈晓等，2022）讨论了常规箭头→与版权符号©。' }],
            },
            {
              id: 't3b1',
              kind: 'table',
              caption: { id: 'c3b1', content: [{ t: 'text', text: '表 3.B.1 基准估计' }] },
              headerRows: 1,
              rows: [[{ content: [{ t: 'text', text: '组别 🎯' }] }, { content: [{ t: 'text', text: '均值' }] }]],
              notes: [],
            },
            {
              id: 't3b2',
              kind: 'table',
              caption: { id: 'c3b2', content: [{ t: 'text', text: '表 3.B.2 机制分析' }] },
              headerRows: 1,
              rows: [[{ content: [{ t: 'text', text: 'A' }] }, { content: [{ t: 'text', text: '0.42' }] }]],
              notes: [],
            },
            {
              id: 't3b3',
              kind: 'table',
              caption: { id: 'c3b3', content: [{ t: 'text', text: '表 3.B.3 稳健性结果' }] },
              headerRows: 1,
              rows: [[{ content: [{ t: 'text', text: 'B' }] }, { content: [{ t: 'text', text: '0.39' }] }]],
              notes: [],
            },
            {
              id: 'tbare1',
              kind: 'table',
              headerRows: 1,
              rows: [[{ content: [{ t: 'text', text: '无标题表一' }] }]],
              notes: [],
            },
            {
              id: 'tbare2',
              kind: 'table',
              headerRows: 1,
              rows: [[{ content: [{ t: 'text', text: '无标题表二' }] }]],
              notes: [],
            },
          ],
        },
      ],
    }

    const map: FlowEntry[] = [
      { id: 'h3', part: '一级标题', segments: [{ page: 7, baselines: [110], x0: 220, x1: 375 }] },
      { id: 'p1', part: '正文', segments: [{ page: 7, baselines: [150], x0: 70, x1: 520 }] },
      { id: 'c3b1', part: '表题', segments: [{ page: 12, baselines: [200], x0: 210, x1: 385 }] },
      { id: 't3b1', part: '表内文字', segments: [{ page: 12, baselines: [230], x0: 70, x1: 520 }] },
      { id: 'c3b2', part: '表题', segments: [{ page: 13, baselines: [200], x0: 210, x1: 385 }] },
      { id: 't3b2', part: '表内文字', segments: [{ page: 13, baselines: [230], x0: 70, x1: 520 }] },
      { id: 'c3b3', part: '表题', segments: [{ page: 14, baselines: [200], x0: 210, x1: 385 }] },
      { id: 't3b3', part: '表内文字', segments: [{ page: 14, baselines: [230], x0: 70, x1: 520 }] },
      { id: 'tbare1', part: '表内文字', segments: [{ page: 16, baselines: [300], x0: 70, x1: 520 }] },
      { id: 'tbare2', part: '表内文字', segments: [{ page: 19, baselines: [300], x0: 70, x1: 520 }] },
    ]

    const fakePages = [
      {
        page: 7, width: 595.28, height: 841.89,
        lines: [{ page: 7, baseline: 110, x0: 220, x1: 375, size: 16, font: 'SimHei', text: '第一章 实验分析', runs: [{ text: '第一章 实验分析', x0: 220, x1: 375, baseline: 110, size: 16, font: 'SimHei' }] }],
      },
      {
        page: 12, width: 595.28, height: 841.89,
        lines: [{ page: 12, baseline: 200, x0: 210, x1: 385, size: 12, font: 'SimSun', text: '表 3.B.1 基准估计', runs: [{ text: '表 3.B.1 基准估计', x0: 210, x1: 385, baseline: 200, size: 12, font: 'SimSun' }] }],
      },
      {
        page: 13, width: 595.28, height: 841.89,
        lines: [{ page: 13, baseline: 200, x0: 210, x1: 385, size: 12, font: 'SimSun', text: '表 3.B.2 机制分析', runs: [{ text: '表 3.B.2 机制分析', x0: 210, x1: 385, baseline: 200, size: 12, font: 'SimSun' }] }],
      },
      {
        page: 14, width: 595.28, height: 841.89,
        lines: [{ page: 14, baseline: 200, x0: 210, x1: 385, size: 12, font: 'SimSun', text: '表 3.B.3 稳健性结果', runs: [{ text: '表 3.B.3 稳健性结果', x0: 210, x1: 385, baseline: 200, size: 12, font: 'SimSun' }] }],
      },
    ]
    const mockEngine = { ...e, extractLines: async () => fakePages as never } as Engine

    const profile: Profile = {
      ...structuredClone(e.BUILTIN_PROFILES['generic-cn']!),
      items: [
        ...structuredClone(e.BUILTIN_PROFILES['generic-cn']!.items.filter((x) => !(x.part === '引用标注' && x.prop === '位置'))),
        {
          id: 'cite.super',
          part: '引用标注',
          prop: '位置',
          say: '右上角方括号上标',
          value: 'super',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '[9]', quote: '正文中引用标注置于右上角上标' } },
        },
      ],
    }

    const pf = await preflight(mockEngine, {
      pdf: minimalPdf('BT /F1 12 Tf 90 740 Td (Ok) Tj ET'),
      map,
      doc,
      profile,
      mutool: path.join(tmp, 'no-such-mutool'),
    })

    // 1) 绝不误报“表3重复”，且 owner 均为 source，preflight.ok 保持 true
    expect(pf.ok).toBe(true)
    expect(pf.issues.some((i) => /重复/.test(i.what))).toBe(false)
    expect(pf.issues.every((i) => i.owner === 'source')).toBe(true)

    const whats = pf.issues.map((i) => i.what)
    expect(whats).toContain('第16、19页有2张表格缺少表题编号')
    expect(whats.some((w) => w.includes('第12页残留非正式表情或图形符号“🎯”'))).toBe(true)
    // 常规箭头 → 与 © 未误入 emoji 列表
    expect(whats.some((w) => w.includes('→') || w.includes('©'))).toBe(false)
    expect(whats).toContain('正文检出多处著者-出版年括号引文，未使用规范要求的方括号顺序编码上标，请核对正文引文与文末文献顺序')

    // 2) honestOf / classify 自动将 preflight.issues 中的 owner='source' 项并入 honest.review
    const w = makeWork('honest-preflight-sync', 'auto')
    const report: CheckReport = {
      profile: profile.id,
      pages: 20,
      summary: { pass: 1, fail: 0, unmeasured: 0 },
      labeling: 'map',
      parts: { 正文: 30, 表题: 3, 表内文字: 10 },
      unlabeled: 0,
      ms: 1,
      items: [{ id: 'body.size', part: '正文', prop: '字号', say: '小四号', status: 'pass', samples: 30 }],
    }
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(profile))
    fs.writeFileSync(path.join(w.dir, FILES.check), JSON.stringify(report))
    fs.writeFileSync(path.join(w.dir, FILES.map), JSON.stringify({ profile: profile.id, entries: map, pages: [] }))
    fs.writeFileSync(path.join(w.dir, FILES.preflight), JSON.stringify(pf))

    const h = (await honestOf(w))!
    const reviewWhys = h.review.map((r) => r.why)
    expect(reviewWhys).toContain('第16、19页有2张表格缺少表题编号')
    expect(reviewWhys.some((x) => x.includes('🎯'))).toBe(true)
    expect(reviewWhys).toContain('正文检出多处著者-出版年括号引文，未使用规范要求的方括号顺序编码上标，请核对正文引文与文末文献顺序')
    expect(h.review.find((r) => r.why === '第16、19页有2张表格缺少表题编号')?.pages).toEqual([16, 19])
    expect(h.review.find((r) => r.why.includes('著者-出版年'))?.pages).toEqual([7])

    // 验证 runPreflight 端到端写入 preflight.json 同样生效
    fs.writeFileSync(path.join(w.dir, FILES.pdf), minimalPdf('BT /F1 12 Tf 90 740 Td (Ok) Tj ET'))
    fs.writeFileSync(path.join(w.dir, FILES.docTypeset), JSON.stringify(doc))
    const savedPf = await runPreflight(w, mockEngine)
    expect(savedPf?.ok).toBe(true)
    expect(savedPf?.issues.some((i) => i.what === '第16、19页有2张表格缺少表题编号')).toBe(true)
  })

  it('engineReview 中的摘要跨页/关键词孤页与孤立图表题提醒自动去重并入 honest.review，不遗漏也不重复页眉项', () => {
    const profile: Profile = {
      id: 'p',
      name: 'p',
      version: '1',
      basis: '',
      items: [
        { id: 'hdr.c', part: '页眉', prop: '内容', say: '论文题目', value: 'title', unit: '无', source: { kind: 'spec', ref: { clause: '[1]', quote: '论文题目' } } },
        { id: 'body.s', part: '正文', prop: '字号', say: '小四号', value: '小四', unit: '字号名', source: { kind: 'spec', ref: { clause: '[2]', quote: '小四号' } } },
      ],
    }
    const report: CheckReport = {
      profile: 'p',
      pages: 8,
      summary: { pass: 2, fail: 0, unmeasured: 0 },
      labeling: 'map',
      parts: { 中文摘要: 28, 英文摘要: 24, 正文: 40 },
      unlabeled: 0,
      ms: 1,
      items: [
        { id: 'hdr.c', part: '页眉', prop: '内容', say: '论文题目', status: 'pass', samples: 4 },
        { id: 'body.s', part: '正文', prop: '字号', say: '小四号', status: 'pass', samples: 40 },
      ],
    }
    const h = classify({
      profile,
      report,
      use: { typeset: { ids: ['hdr.c', 'body.s'] } },
      engineReview: [
        { page: 3, where: '中文摘要', what: '中文摘要与关键词排成了2页，规范要求置于一页内，请精简摘要字数或核对版面' },
        { page: 5, where: '英文摘要', what: '英文摘要末尾关键词单独落到了第5页，建议调整英文摘要字数使其同页' },
        { page: 6, where: '图名「图 2 架构示意」', what: '这个图题旁边没有读到图，按图题的格式单独排了一段' },
        { page: 4, where: '页眉', what: '文档没有论文题目，页眉上该写题目的页空着' },
      ],
    })
    expect(h.passIds).toEqual(['body.s'])
    // 页眉提醒只通过 pageIssueGate 进入一次，不重复追加
    expect(h.review.filter((r) => r.why.includes('页眉上该写题目的页空着'))).toHaveLength(1)
    const absZh = h.review.find((r) => r.part === '中文摘要')!
    expect(absZh).toMatchObject({ part: '中文摘要', pages: [3], from: 'spec' })
    expect(absZh.why).toContain('中文摘要与关键词排成了2页')
    const absEn = h.review.find((r) => r.part === '英文摘要')!
    expect(absEn).toMatchObject({ part: '英文摘要', pages: [5], from: 'spec' })
    const orphanFig = h.review.find((r) => r.part === '图题')!
    expect(orphanFig).toMatchObject({ part: '图题', pages: [6], from: 'spec' })
  })
})
