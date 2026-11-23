import { describe, expect, it } from 'vitest'
import { checkPages, resolveCheck } from '../src/check/index.ts'
import { labelPages, normalizeMapSection } from '../src/check/classify.ts'
import { groupLines, type PageLines, type Run } from '../src/measure/index.ts'
import type { FlowEntry } from '../src/measure/stats.ts'
import type { Doc } from '../src/model.ts'
import { type FormatItem, type Profile, validateProfile } from '../src/profile.ts'
import { BUILTIN_PROFILES, LOCAL_PROFILES } from '../src/profiles/index.ts'
import { bottomMargin, initialParams, U } from '../src/render/css.ts'
import { resolveLayout } from '../src/render/layout.ts'
import { applyProfileNumbering } from '../src/render/numbering.ts'
import { sanitizeExtraCssUnits } from '../src/render/pipeline.ts'

const dft = { kind: 'default', why: '测试' } as const
const specSrc = { kind: 'spec', ref: { clause: '[1]', quote: '测试条款' } } as const

function makeItem(x: Omit<FormatItem, 'say' | 'source'> & { say?: string; source?: FormatItem['source'] }): FormatItem {
  return { say: x.id, source: dft, ...x }
}

function makeRun(text: string, x0: number, x1: number, baseline: number, size = 12, font = 'SimSun', bold = false): Run {
  return {
    text,
    x0,
    x1,
    baseline,
    size,
    font,
    bold,
    italic: false,
    space: /^\s+$/.test(text),
  }
}

function makePage(page: number, lines: { text: string; x0: number; x1: number; baseline: number; size?: number; font?: string; bold?: boolean }[]): PageLines {
  const runs = lines.map((l) => makeRun(l.text, l.x0, l.x1, l.baseline, l.size ?? 12, l.font ?? 'SimSun', l.bold ?? false))
  return {
    page,
    width: 595.28,
    height: 841.89,
    lines: groupLines(page, runs),
    rules: [],
    images: [],
  }
}

describe('P19a [1] G-03 消除“表格/字号拿单位行判 pass”假阳性', () => {
  it('无显式 check 的 表格/字体|西文字体|字号|行距 一律返回 none，不拿表上方单位行顶替整张表', () => {
    const profile: Profile = {
      id: 'p19a-table',
      name: '测试档案',
      version: '1.0',
      basis: '测试',
      items: [
        makeItem({ id: 'tbl.font', part: '表格', prop: '字体', value: '宋体', unit: '无', source: specSrc }),
        makeItem({ id: 'tbl.latin', part: '表格', prop: '西文字体', value: 'Times New Roman', unit: '无', source: specSrc }),
        makeItem({ id: 'tbl.size', part: '表格', prop: '字号', value: '小五', unit: '字号名', source: specSrc }),
        makeItem({ id: 'tbl.pitch', part: '表格', prop: '行距', value: 16, unit: '磅', source: specSrc }),
        makeItem({ id: 'cell.size', part: '表内文字', prop: '字号', value: '小五', unit: '字号名', source: specSrc }),
      ],
    }
    for (const id of ['tbl.font', 'tbl.latin', 'tbl.size', 'tbl.pitch']) {
      const r = resolveCheck(profile.items.find((x) => x.id === id)!, profile)
      expect(r.from, id).toBe('none')
      expect(r.check, id).toBeUndefined()
      expect(r.why).toContain('单位行')
      expect(r.why).toContain('表内文字')
    }
    const cellCheck = resolveCheck(profile.items.find((x) => x.id === 'cell.size')!, profile)
    expect(cellCheck.from).toBe('default')
    expect(cellCheck.check).toMatchObject({ metric: 'font-size', of: '表内文字', target: 9 })

    // 页面上有 9pt 单位行 + 10.5pt（五号）表内单元格文字时：表格/字号 不得被判为 pass，表内文字/字号 必须检出 fail
    const page = makePage(1, [
      { text: '表 3.1 样本分布', x0: 240, x1: 355, baseline: 120, size: 10.5, font: 'SimHei', bold: true },
      { text: '单位：万元', x0: 440, x1: 505, baseline: 140, size: 9, font: 'SimSun' },
      { text: '营业收入与资产总计样本统计值', x0: 100, x1: 320, baseline: 165, size: 10.5, font: 'SimSun' },
    ])
    const map: FlowEntry[] = [
      { id: 'c1', part: '表题', segments: [{ page: 1, baselines: [120], x0: 240, x1: 355 }] },
      { id: 'u1', part: '表格', segments: [{ page: 1, baselines: [140], x0: 440, x1: 505 }] },
      { id: 't1', part: '表内文字', segments: [{ page: 1, baselines: [165], x0: 100, x1: 320 }] },
    ]
    const report = checkPages([page], profile, { map })
    const tblRes = report.items.find((x) => x.id === 'tbl.size')!
    const cellRes = report.items.find((x) => x.id === 'cell.size')!
    expect(tblRes.status).toBe('unmeasured')
    expect(cellRes.status).toBe('fail')
    expect(cellRes.measured).toBe(10.5)
  })

  it('显式写了 check 的 表格 格式项（如 xmu-master 单位行检查）原样生效不受影响', () => {
    const explicitItem = makeItem({
      id: 'table.unit-size',
      part: '表格',
      prop: '字号',
      value: '五号',
      unit: '字号名',
      check: { metric: 'font-size', of: '表格', target: 10.5, tol: 0.1 },
    })
    const profile: Profile = { id: 'exp', name: '显式测试', version: '1', basis: '测试', items: [explicitItem] }
    const res = resolveCheck(explicitItem, profile)
    expect(res.from).toBe('explicit')
    expect(res.check).toEqual({ metric: 'font-size', of: '表格', target: 10.5, tol: 0.1 })

    for (const p of Object.values(BUILTIN_PROFILES)) {
      expect(validateProfile(p), p.id).toEqual([])
    }
    if (LOCAL_PROFILES.ids.includes('xmu-master')) {
      const xmu = BUILTIN_PROFILES['xmu-master']!
      const unitSize = xmu.items.find((x) => x.id === 'table.unit-size')!
      expect(resolveCheck(unitSize, xmu)).toMatchObject({ from: 'explicit', check: { metric: 'font-size', of: '表格' } })
    }
  })
})

describe('P19a [2] G-04 10 倍缩放排版引擎 extraCss 物理单位兜底换算', () => {
  it('将声明值里的 pt / mm / cm 换算为 10x px，不动伪类选择器、字符串常量、url() 和已有 px', () => {
    const raw = [
      '/* comment 18pt */',
      '@font-face { font-family: "Test12pt"; src: url("fonts/song-12pt.ttf"); }',
      '.p-h1:has(+ .p-ref) { font-size: 18pt !important; margin-top: 2mm; padding: 0.5cm -1.5pt 0; content: "18pt"; }',
      'sup.fnm { font-size: 65px; top: -4pt; }',
    ].join('\n')
    const out = sanitizeExtraCssUnits(raw)
    expect(out).toContain('/* comment 18pt */')
    expect(out).toContain('url("fonts/song-12pt.ttf")')
    expect(out).toContain('.p-h1:has(+ .p-ref)')
    expect(out).toContain('font-size: 180px !important')
    expect(out).toContain('margin-top: 56.693px')
    expect(out).toContain('padding: 141.732px -15px 0')
    expect(out).toContain('content: "18pt"')
    expect(out).toContain('font-size: 65px')
    expect(out).toContain('top: -40px')
  })
})

describe('P19a [3] G-07 CSS @page 下边距安全下限防护', () => {
  it('常规 A4/B5 纸型（height >= 700）下边距低于 24pt 时钳制到至少 24pt（240px），不影响内置档案与小纸型探针', () => {
    const generic = BUILTIN_PROFILES['generic-cn']!
    const spec = resolveLayout(generic, ['正文'])
    const normalParams = initialParams(spec)
    expect(normalParams.bottom).toBeGreaterThan(24 * U)

    // 极端行数或越界 bottomLimit 试图把下边距压成负数时，钳制到 240px（24pt）
    const overflowByLines = bottomMargin({ ...spec, bottomLimit: undefined, linesPerPage: 45 }, normalParams)
    expect(overflowByLines).toBe(24 * U)

    const overflowByLimit = bottomMargin({ ...spec, bottomLimit: 853.96 }, normalParams)
    expect(overflowByLimit).toBe(24 * U)

    // 小纸张合成测试（height < 700）保持原算式不强行抬高
    const tinyPaper = bottomMargin({ ...spec, paper: { width: 400, height: 300 }, bottomLimit: undefined, linesPerPage: 12 }, {
      top: 400,
      lineHeight: { 正文: 200 },
    })
    expect(tinyPaper).toBe(100)
    expect(tinyPaper).toBeLessThan(24 * U)
  })
})

describe('P19a [4] G-08 外来 PDF 页眉页码分组归类与两端对齐段末行识别', () => {
  it('recognizePdf 交 section="正文"/"第一章"/"摘要"/"abstract"/"目次" 或缺省 section 时，正文页不误报 extra-pagenum / extra-header', () => {
    expect(normalizeMapSection('正文')).toBe('chapter')
    expect(normalizeMapSection('第一章 绪论')).toBe('chapter')
    expect(normalizeMapSection('Chapter 2')).toBe('chapter')
    expect(normalizeMapSection('摘要')).toBe('中文摘要')
    expect(normalizeMapSection('abstract')).toBe('英文摘要')
    expect(normalizeMapSection('目次')).toBe('目录')

    const zju = BUILTIN_PROFILES['zju-graduate']!
    const pages: PageLines[] = [
      makePage(1, [
        { text: '浙江大学硕士学位论文', x0: 180, x1: 415, baseline: 180, size: 18, bold: true },
        { text: '论文作者：张三  指导教师：李四', x0: 160, x1: 435, baseline: 420, size: 14 },
      ]),
      makePage(2, [
        { text: '独创性声明', x0: 245, x1: 350, baseline: 130, size: 16, bold: true },
        { text: '本人声明所呈交的学位论文是本人在导师指导下独立完成的。', x0: 90, x1: 505, baseline: 190, size: 12 },
      ]),
      makePage(3, [
        { text: '浙江大学硕士学位论文', x0: 230, x1: 365, baseline: 52, size: 9 },
        { text: '摘 要', x0: 270, x1: 325, baseline: 115, size: 16, bold: true },
        { text: '本文研究公共图书馆服务运营效率提升的影响机制。', x0: 114, x1: 505, baseline: 170, size: 12 },
        { text: 'I', x0: 295, x1: 300, baseline: 790, size: 9 },
      ]),
      makePage(4, [
        { text: '浙江大学硕士学位论文', x0: 230, x1: 365, baseline: 52, size: 9 },
        { text: '目 录', x0: 270, x1: 325, baseline: 115, size: 16, bold: true },
        { text: '第一章 绪论........................................1', x0: 90, x1: 505, baseline: 170, size: 12 },
        { text: 'II', x0: 293, x1: 302, baseline: 790, size: 9 },
      ]),
      // 第5页：section 写成“正文”
      makePage(5, [
        { text: '浙江大学硕士学位论文', x0: 230, x1: 365, baseline: 52, size: 9 },
        { text: '第一章 绪论', x0: 250, x1: 345, baseline: 115, size: 16, bold: true },
        { text: '随着我国资本市场制度不断完善，上市公司财务报告信息质量备受关注。', x0: 114, x1: 505, baseline: 170, size: 12 },
        { text: '1', x0: 295, x1: 300, baseline: 790, size: 9 },
      ]),
      // 第6页：section 写成“第一章”
      makePage(6, [
        { text: '浙江大学硕士学位论文', x0: 230, x1: 365, baseline: 52, size: 9 },
        { text: '本研究结合实证数据对制度背景与理论假说展开深入检验与稳健性分析。', x0: 90, x1: 505, baseline: 100, size: 12 },
        { text: '2', x0: 295, x1: 300, baseline: 790, size: 9 },
      ]),
      // 第7页：section 缺失（测试 !kind && !front 正文内容兜底归为 chapter）
      makePage(7, [
        { text: '浙江大学硕士学位论文', x0: 230, x1: 365, baseline: 52, size: 9 },
        { text: '实证结果表明内部控制有效性与审计监督显著提升了盈余持续性与透明度。', x0: 90, x1: 505, baseline: 100, size: 12 },
        { text: '3', x0: 295, x1: 300, baseline: 790, size: 9 },
      ]),
    ]
    const map: FlowEntry[] = [
      { id: 'm1', part: '封面', section: '封面', segments: [{ page: 1, baselines: [180, 420], x0: 160, x1: 435 }] },
      { id: 'm2', part: '声明页', section: '声明页', segments: [{ page: 2, baselines: [130, 190], x0: 90, x1: 505 }] },
      { id: 'm3h', part: '页眉', section: '摘要', segments: [{ page: 3, baselines: [52], x0: 230, x1: 365 }] },
      { id: 'm3', part: '中文摘要', section: '摘要', segments: [{ page: 3, baselines: [115, 170], x0: 114, x1: 505 }] },
      { id: 'm3p', part: '页码', section: '摘要', segments: [{ page: 3, baselines: [790], x0: 295, x1: 300 }] },
      { id: 'm4h', part: '页眉', section: '目次', segments: [{ page: 4, baselines: [52], x0: 230, x1: 365 }] },
      { id: 'm4', part: '目录', section: '目次', segments: [{ page: 4, baselines: [115, 170], x0: 90, x1: 505 }] },
      { id: 'm4p', part: '页码', section: '目次', segments: [{ page: 4, baselines: [790], x0: 293, x1: 302 }] },
      { id: 'm5h', part: '页眉', section: '正文', segments: [{ page: 5, baselines: [52], x0: 230, x1: 365 }] },
      { id: 'm5t', part: '一级标题', section: '正文', segments: [{ page: 5, baselines: [115], x0: 250, x1: 345 }] },
      { id: 'm5b', part: '正文', section: '正文', segments: [{ page: 5, baselines: [170], x0: 114, x1: 505 }] },
      { id: 'm5p', part: '页码', section: '正文', segments: [{ page: 5, baselines: [790], x0: 295, x1: 300 }] },
      { id: 'm6h', part: '页眉', section: '第一章', segments: [{ page: 6, baselines: [52], x0: 230, x1: 365 }] },
      { id: 'm6b', part: '正文', section: '第一章', segments: [{ page: 6, baselines: [100], x0: 90, x1: 505 }] },
      { id: 'm6p', part: '页码', section: '第一章', segments: [{ page: 6, baselines: [790], x0: 295, x1: 300 }] },
      { id: 'm7h', part: '页眉', segments: [{ page: 7, baselines: [52], x0: 230, x1: 365 }] },
      { id: 'm7b', part: '正文', segments: [{ page: 7, baselines: [100], x0: 90, x1: 505 }] },
      { id: 'm7p', part: '页码', segments: [{ page: 7, baselines: [790], x0: 295, x1: 300 }] },
    ]
    const report = checkPages(pages, zju, { map, foreign: true, mapOnly: true, labeling: 'agent' })
    const badFurniture = (report.pageIssues ?? []).filter(
      (i) => (i.kind === 'extra-pagenum' || i.kind === 'extra-header') && i.pages.some((p) => p >= 5),
    )
    expect(badFurniture).toEqual([])
  })

  it('外来 PDF 连续多段合并为一个正文块时，4 类段末短行均跳过不误判 justify 失败，真正左对齐折行仍检出 fail', () => {
    const profile: Profile = {
      id: 'p19a-justify',
      name: '两端对齐测试',
      version: '1',
      basis: '测试',
      items: [makeItem({ id: 'body.align', part: '正文', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', source: specSrc })],
    }
    const pages: PageLines[] = [
      makePage(1, [
        // 第1段满行 + 段末短行（后跟同页首行缩进新段：特征2 & 特征4）
        { text: '第一段第一行铺满版心左右边界用于提供标准版心宽度统计基准文字内容满行', x0: 90, x1: 505, baseline: 100, size: 12 },
        { text: '第一段末短行结束。', x0: 90, x1: 220, baseline: 122, size: 12 },
        // 第2段首行缩进满行 + 段末行（后跟同页大段间距无缩进段：特征3，右侧差 2.5 个字宽 = 30pt < 3*12=36pt）
        { text: '第二段首行缩进两字符并且铺满到版心右沿保持两端对齐特征基准文字', x0: 114, x1: 505, baseline: 144, size: 12 },
        { text: '第二段末行留白二十八磅接段后间距。', x0: 90, x1: 477, baseline: 166, size: 12 },
        // 第3段：段前大间距（baseline 166 -> 206，间距 40pt > 1.35 * 22）+ 页底短行跨到第2页（特征1：右侧差 28pt > 2*12=24pt）
        { text: '第三段第一行铺满版心左右边界用于测试跨页段末行跳过规则的基准行字', x0: 90, x1: 505, baseline: 206, size: 12 },
        { text: '第三段在第一页底结束留白二十八磅。', x0: 90, x1: 477, baseline: 228, size: 12 },
      ]),
      makePage(2, [
        { text: '第四段在第二页顶开启新段并铺满版心右沿保持标准两端对齐排版样式字', x0: 114, x1: 505, baseline: 100, size: 12 },
        { text: '第四段末行。', x0: 90, x1: 180, baseline: 122, size: 12 },
      ]),
    ]
    const mergedMap: FlowEntry[] = [
      {
        id: 'agent-1-2-1',
        part: '正文',
        section: '正文',
        segments: [
          { page: 1, baselines: [100, 122, 144, 166, 206, 228], x0: 90, x1: 505 },
          { page: 2, baselines: [100, 122], x0: 90, x1: 505 },
        ],
      },
    ]
    const okReport = checkPages(pages, profile, { map: mergedMap, foreign: true, mapOnly: true, labeling: 'agent' })
    expect(okReport.items.find((x) => x.id === 'body.align')?.status).toBe('pass')

    // 反例：段中折行左对齐未铺满（右侧差 14pt = 1.17 个字宽，下一行同页无缩进、正常行距 22pt）仍必须检出 fail
    const raggedPages: PageLines[] = [
      makePage(1, [
        { text: '参考满行一铺满版心左右边界用于提供标准版心宽度统计基准文字内容满行', x0: 90, x1: 505, baseline: 100, size: 12 },
        { text: '参考满行二铺满版心左右边界用于提供标准版心宽度统计基准文字内容满行', x0: 90, x1: 505, baseline: 122, size: 12 },
        { text: '这一行是左对齐段中折行右侧差十四磅没对齐', x0: 114, x1: 491, baseline: 144, size: 12 },
        { text: '同一段续行顶左沿且正常行距二十二磅铺满版心右边界文字内容继续延伸', x0: 90, x1: 505, baseline: 166, size: 12 },
        { text: '段末收尾。', x0: 90, x1: 160, baseline: 188, size: 12 },
      ]),
    ]
    const raggedMap: FlowEntry[] = [
      { id: 'agent-ragged', part: '正文', section: '正文', segments: [{ page: 1, baselines: [100, 122, 144, 166, 188], x0: 90, x1: 505 }] },
    ]
    const failReport = checkPages(raggedPages, profile, { map: raggedMap, foreign: true, mapOnly: true, labeling: 'agent' })
    expect(failReport.items.find((x) => x.id === 'body.align')?.status).toBe('fail')

    // 确认 labelPages 在 agentMode 下已把 section="正文" 归一成 'chapter'，且非 agent 模式不跳过块内短行
    const labeled = labelPages(pages, profile, { map: mergedMap, mapOnly: true, labeling: 'agent' })
    expect(labeled.pages[0]!.lines[0]!.section).toBe('chapter')
    const mapModeReport = checkPages(pages, profile, { map: mergedMap, foreign: true, mapOnly: true, labeling: 'map' })
    expect(mapModeReport.items.find((x) => x.id === 'body.align')?.status).toBe('fail')
  })
})

describe('P19a [6] 红线守护：applyProfileNumbering 只改章节标题 label，保持图表题正文一字不改', () => {
  const sampleDoc = (): Doc => ({
    version: 1,
    meta: {},
    parts: [
      {
        id: 'ch3',
        kind: 'chapter',
        blocks: [
          { id: 'h1', kind: 'heading', level: 1, label: '第三章', content: [{ t: 'text', text: '研究设计' }] },
          {
            id: 't1',
            kind: 'table',
            caption: { id: 't1-cap', content: [{ t: 'text', text: '表3-2 样本分布与行业结构' }] },
            headerRows: 1,
            rows: [[{ content: [{ t: 'text', text: 'A' }] }]],
            notes: [],
          },
          {
            id: 'f1',
            kind: 'figure',
            image: { src: 'img/a.png' },
            caption: { id: 'f1-cap', content: [{ t: 'text', text: '图 3.1 检验模型框架' }] },
            notes: [],
          },
          {
            id: 'p-cap',
            kind: 'paragraph',
            role: 'table-caption',
            content: [{ t: 'text', text: '表3-3：稳健性回归结果' }],
          },
        ],
        footnotes: [],
      },
    ],
  })

  it('即使档案指定了 表题/编号格式 与 图题/编号格式，也不擅改图表题 Inline[] 原文，仅按规范改 heading.label', () => {
    const profile: Profile = {
      id: 'p19a-cap',
      name: '图表题原文保持测试',
      version: '1',
      basis: '测试',
      items: [
        makeItem({ id: 'h1.num', part: '一级标题', prop: '编号格式', say: '第1章', value: '第1章', unit: '无', source: specSrc }),
        makeItem({ id: 'tcap.num', part: '表题', prop: '编号格式', say: '表 1.1', value: '表 1.1', unit: '无', source: specSrc }),
        makeItem({ id: 'fcap.num', part: '图题', prop: '编号格式', say: '图1-1', value: '图1-1', unit: '无', source: specSrc }),
      ],
    }
    const res = applyProfileNumbering(sampleDoc(), profile)
    const ch = res.doc.parts[0]!.blocks
    const h1 = ch[0]!
    const tbl = ch[1]!
    const fig = ch[2]!
    const pCap = ch[3]!
    expect(h1.kind === 'heading' && h1.label).toBe('第3章')
    expect(tbl.kind === 'table' && tbl.caption?.content[0]).toEqual({ t: 'text', text: '表3-2 样本分布与行业结构' })
    expect(fig.kind === 'figure' && fig.caption?.content[0]).toEqual({ t: 'text', text: '图 3.1 检验模型框架' })
    expect(pCap.kind === 'paragraph' && pCap.content[0]).toEqual({ t: 'text', text: '表3-3：稳健性回归结果' })
    expect(res.changes.map((c) => [c.kind, c.id, c.from, c.to])).toEqual([['heading-number', 'h1', '第三章', '第3章']])
  })

  it('通用默认档案下图表题与无改动的章节标题均保持原样', () => {
    const generic = BUILTIN_PROFILES['generic-cn']!
    const res = applyProfileNumbering(sampleDoc(), generic)
    const tbl = res.doc.parts[0]!.blocks[1]!
    expect(tbl.kind === 'table' && tbl.caption?.content[0]).toEqual({ t: 'text', text: '表3-2 样本分布与行业结构' })
    expect(res.changes).toEqual([])
  })
})
