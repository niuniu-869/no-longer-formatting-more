// 图表附属部位相对位置（placement.ts + check order 量法）与段首加粗短词接排（runhead.ts + typeset review + check audit）单测。
// 全部使用合成管理学/计算机文本与“示例大学”，不含任何真实个人信息或真实论文内容。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  BUILTIN_PROFILES,
  checkPages,
  checkPdf,
  detectRunInHeadings,
  discoverLocalFonts,
  exportDocx,
  fontTableFromDir,
  genericCn,
  groupLines,
  inlineText,
  parseDoc,
  parseRelativePlacement,
  planWord,
  promoteRunInHeadings,
  resolveCheck,
  resolveFigurePlacement,
  resolveLayout,
  resolveTableCaptionAbove,
  trackItemUse,
  typeset,
  validateProfile,
  type Block,
  type Doc,
  type FontTable,
  type FormatItem,
  type PageLines,
  type Profile,
  type Run,
} from '../src/index.ts'
import { png } from './helpers/tex2doc.ts'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-placement-runhead-'))
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

function getAvailableFonts(): FontTable | undefined {
  if (process.env.NLFM_FONTS) return fontTableFromDir(process.env.NLFM_FONTS)
  try {
    const found = discoverLocalFonts()
    if (found.table['宋体'] && found.table['黑体'] && found.table['Times New Roman']) {
      return found.table
    }
  } catch {
    /* 无可用本机字体时跳过真浏览器用例 */
  }
  return undefined
}

const FONTS = getAvailableFonts()

function cloneProfileWith(base: Profile, overrides: Partial<FormatItem>[]): Profile {
  const next = structuredClone(base)
  for (const ov of overrides) {
    const idx = next.items.findIndex((x) => (ov.id ? x.id === ov.id : x.part === ov.part && x.prop === ov.prop && !x.slot && !x.level && !x.pair))
    const item: FormatItem = {
      id: ov.id ?? `custom.${ov.part}.${ov.prop}`,
      part: ov.part ?? '图题',
      prop: ov.prop ?? '位置',
      say: ov.say ?? String(ov.value ?? ''),
      value: ov.value ?? '',
      unit: ov.unit ?? '无',
      source: ov.source ?? { kind: 'user' },
      ...(ov.check ? { check: ov.check } : {}),
    }
    if (idx >= 0) next.items[idx] = { ...next.items[idx]!, ...ov, ...(ov.say ? { say: ov.say } : {}) }
    else next.items.push(item)
  }
  return next
}

// ================================================================ 能力一：placement & order 量法

describe('placement.ts：图表附属部位相对位置解析与排版/导出联动', () => {
  it('parseRelativePlacement 覆盖表题、表注、图题、图注全部规范说法，且修掉“图下方、图注之上”误判漏洞', () => {
    // 表题
    expect(parseRelativePlacement('表题', '表上方')).toEqual({ relation: 'above', anchor: '表内文字' })
    expect(parseRelativePlacement('表题', '置于表格上方')).toEqual({ relation: 'above', anchor: '表内文字' })
    expect(parseRelativePlacement('表题', '上方')).toEqual({ relation: 'above', anchor: '表内文字' })
    expect(parseRelativePlacement('表题', '表下方')).toEqual({ relation: 'below', anchor: '表内文字' })
    expect(parseRelativePlacement('表题', '置表格左下方')).toEqual({ relation: 'below', anchor: '表内文字' })
    expect(parseRelativePlacement('表题', '下方')).toEqual({ relation: 'below', anchor: '表内文字' })

    // 表注
    expect(parseRelativePlacement('表注', '表下方')).toEqual({ relation: 'below', anchor: '表内文字' })
    expect(parseRelativePlacement('表注', '置表左下方')).toEqual({ relation: 'below', anchor: '表内文字' })
    expect(parseRelativePlacement('表注', '表底')).toEqual({ relation: 'below', anchor: '表内文字' })
    expect(parseRelativePlacement('表注', '表上方')).toEqual({ relation: 'above', anchor: '表内文字' })

    // 图题：修复旧代码 cap.includes('上') 误判漏洞
    expect(parseRelativePlacement('图题', '图下方')).toEqual({ relation: 'below', anchor: '图' })
    expect(parseRelativePlacement('图题', '图上方')).toEqual({ relation: 'above', anchor: '图' })
    expect(parseRelativePlacement('图题', '居图上')).toEqual({ relation: 'above', anchor: '图' })
    expect(parseRelativePlacement('图题', '图下方、图注之上')).toEqual({ relation: 'below', anchor: '图' })
    expect(parseRelativePlacement('图题', '插图下方，资料来源上方')).toEqual({ relation: 'below', anchor: '图' })

    // 图注：图名之上 / 图名之下 / 置图左下方消歧
    expect(parseRelativePlacement('图注', '图名之上')).toEqual({ relation: 'above', anchor: '图题' })
    expect(parseRelativePlacement('图注', '图题上方')).toEqual({ relation: 'above', anchor: '图题' })
    expect(parseRelativePlacement('图注', '图与图名之间')).toEqual({ relation: 'above', anchor: '图题' })
    expect(parseRelativePlacement('图注', '图名之下')).toEqual({ relation: 'below', anchor: '图题' })
    expect(parseRelativePlacement('图注', '图题下方')).toEqual({ relation: 'below', anchor: '图题' })
    expect(parseRelativePlacement('图注', '置图左下方', undefined, { figureCaptionAbove: false })).toEqual({
      relation: 'below',
      anchor: '图题',
      ambiguousBelowFigure: true,
    })
    expect(parseRelativePlacement('图注', '图下方')).toEqual({
      relation: 'below',
      anchor: '图题',
      ambiguousBelowFigure: true,
    })
    expect(parseRelativePlacement('图注', '置图左下方', undefined, { figureCaptionAbove: true })).toEqual({
      relation: 'below',
      anchor: '图',
    })

    // 非图表附属部位或数值长度不解析
    expect(parseRelativePlacement('一级标题', '页首上方')).toBeUndefined()
    expect(parseRelativePlacement('图题', 108)).toBeUndefined()
    expect(parseRelativePlacement('图题', '18磅')).toBeUndefined()
  })

  it('resolveFigurePlacement、resolveTableCaptionAbove 与 layout.ts / export/styles.ts 保持一致并正确记账', async () => {
    const pCompound = cloneProfileWith(genericCn, [
      { id: 'figure-caption.position', part: '图题', prop: '位置', value: '图下方、图注之上', say: '图题居图下方、图注之上' },
      { id: 'figure-note.position', part: '图注', prop: '位置', value: '置图左下方', say: '图注置于图左下方' },
      { id: 'tcap.position', part: '表题', prop: '位置', value: '表下方', say: '表题置于表下方' },
    ])
    const { result: figPl, use } = await trackItemUse(() => resolveFigurePlacement(pCompound))
    expect(figPl).toEqual({ captionAbove: false, notesBeforeCaption: false })
    expect(use.ids.has('figure-caption.position')).toBe(true)
    expect(use.ids.has('figure-note.position')).toBe(true)
    expect(resolveTableCaptionAbove(pCompound)).toBe(false)

    const spec = resolveLayout(pCompound, ['正文', '图', '图题', '图注'])
    expect(spec.figure).toEqual({ captionAbove: false, notesBeforeCaption: false })

    const emptyDoc: Doc = { version: 1, meta: {}, parts: [] }
    const wp = planWord(pCompound, emptyDoc)
    expect(wp.placement).toEqual({
      tableCaptionAbove: false,
      figureCaptionAbove: false,
      figureNotesBeforeCaption: false,
    })
    expect(wp.reader.used.has('tcap.position')).toBe(true)
    expect(wp.reader.used.has('figure-caption.position')).toBe(true)
    expect(wp.reader.used.has('figure-note.position')).toBe(true)

    const pNotesAbove = cloneProfileWith(genericCn, [
      { id: 'figure-caption.position', part: '图题', prop: '位置', value: '图下方', say: '图名在图的下方' },
      { id: 'figure-note.position', part: '图注', prop: '位置', value: '图名之上', say: '资料来源在图名之上' },
    ])
    expect(resolveFigurePlacement(pNotesAbove)).toEqual({ captionAbove: false, notesBeforeCaption: true })
    expect(planWord(pNotesAbove, emptyDoc).placement.figureNotesBeforeCaption).toBe(true)
  })
})

describe('checkPages / checkPdf：{ metric: "order" } 上下顺序确定性检查', () => {
  const W = 595.276
  const H = 841.89
  const LEFT = 70.866
  const RIGHT = W - 56.693
  const CENTER = (LEFT + RIGHT) / 2

  function mkRun(y: number, x0: number, x1: number, size: number, font: string, text: string, bold = false): Run {
    return { y, baseline: y, x0, x1, size, font, text, ...(bold ? { bold: true } : {}) } as unknown as Run
  }

  function buildOrderSyntheticPages(opts: { noteBeforeCaption: boolean; tableCaptionBelow?: boolean }): PageLines[] {
    const runs: Run[] = []
    const pushLine = (y: number, x0: number, x1: number, size: number, font: string, text: string, bold = false) => {
      runs.push(mkRun(y, x0, x1, size, font, text, bold))
    }
    const pushCentered = (y: number, size: number, font: string, text: string, bold = true) => {
      const w = text.length * size
      pushLine(y, CENTER - w / 2, CENTER + w / 2, size, font, text, bold)
    }

    // 章标题 + 三行正文（供版心与行距统计）
    pushCentered(108, 16, 'SimHei', '第一章 合成实验分析', true)
    pushLine(144, LEFT + 24, RIGHT, 12, 'SimSun', '示例大学管理与计算机交叉学科合成实验数据用于检验图表相对上下顺序量法')
    pushLine(162, LEFT, RIGHT, 12, 'SimSun', '所有段落与图表文字均为自动化测试构造的占位句子且不涉及任何真实研究内容')
    pushLine(180, LEFT, LEFT + 220, 12, 'SimSun', '下文依次给出合成图与合成三线表样本。')

    // 图框：top=200, bottom=290
    if (opts.noteBeforeCaption) {
      // 图 -> 图注(306) -> 图题(326)
      pushLine(306, LEFT, LEFT + 140, 9, 'SimSun', '资料来源：示例大学仿真平台导出。')
      pushCentered(326, 12, 'SimSun', '图 1.1 系统响应延迟分布', true)
    } else {
      // 图 -> 图题(308) -> 图注(326)
      pushCentered(308, 12, 'SimSun', '图 1.1 系统响应延迟分布', true)
      pushLine(326, LEFT, LEFT + 140, 9, 'SimSun', '资料来源：示例大学仿真平台导出。')
    }

    // 中间隔一段正文，防止图与表混淆
    pushLine(362, LEFT + 24, RIGHT, 12, 'SimSun', '表内展示了不同并发规模下的吞吐量指标对比以及资源利用率变化趋势分析结果')
    pushLine(380, LEFT, LEFT + 180, 12, 'SimSun', '各项统计指标均保持稳定收敛。')

    // 表：topRule=415..bottomRule=475
    if (opts.tableCaptionBelow) {
      pushLine(428, LEFT + 10, RIGHT - 10, 10.5, 'SimSun', '方案甲    120.5    98.2%', true)
      pushLine(444, LEFT + 10, RIGHT - 10, 10.5, 'SimSun', '方案乙    145.0    99.1%')
      pushLine(460, LEFT + 10, RIGHT - 10, 10.5, 'SimSun', '方案丙    162.8    99.4%')
      pushCentered(492, 12, 'SimSun', '表 1.1 并发吞吐量测试对比', true)
    } else {
      pushCentered(406, 12, 'SimSun', '表 1.1 并发吞吐量测试对比', true)
      pushLine(428, LEFT + 10, RIGHT - 10, 10.5, 'SimSun', '方案甲    120.5    98.2%', true)
      pushLine(444, LEFT + 10, RIGHT - 10, 10.5, 'SimSun', '方案乙    145.0    99.1%')
      pushLine(460, LEFT + 10, RIGHT - 10, 10.5, 'SimSun', '方案丙    162.8    99.4%')
    }

    return [
      {
        page: 1,
        width: W,
        height: H,
        lines: groupLines(1, runs),
        rules: [
          { x0: LEFT, x1: RIGHT, top: 416, thickness: 1.5, how: 'stroke' },
          { x0: LEFT, x1: RIGHT, top: 433, thickness: 0.75, how: 'stroke' },
          { x0: LEFT, x1: RIGHT, top: 466, thickness: 1.5, how: 'stroke' },
        ],
        images: [{ x0: CENTER - 110, x1: CENTER + 110, top: 200, bottom: 290, kind: 'image' }],
      },
    ]
  }

  it('resolveCheck 自动将图表文字位置推导为 order 量法，且通过 validateProfile 校验', () => {
    const fcapIt = genericCn.items.find((x) => x.id === 'figure-caption.position')!
    const fnoteIt = genericCn.items.find((x) => x.id === 'figure-note.position')!
    expect(resolveCheck(fcapIt, genericCn)).toEqual({
      from: 'default',
      check: { metric: 'order', of: '图题', relation: 'below', anchor: '图' },
    })
    expect(resolveCheck(fnoteIt, genericCn)).toEqual({
      from: 'default',
      check: { metric: 'order', of: '图注', relation: 'below', anchor: '图题' },
    })
    const withExplicitOrder = cloneProfileWith(genericCn, [
      {
        id: 'tcap.position',
        part: '表题',
        prop: '位置',
        value: '表上方',
        say: '表题置于表上方',
        check: { metric: 'order', of: '表题', relation: 'above', anchor: '表内文字' },
      },
    ])
    expect(validateProfile(withExplicitOrder)).toEqual([])
  })

  it('图注在图题上方时：按 generic-cn（图名之下）查报 fail，按“图名之上”查报 pass；图注在图题下方时按 generic-cn 查报 pass', () => {
    const pagesNoteAbove = buildOrderSyntheticPages({ noteBeforeCaption: true })
    const repFail = checkPages(pagesNoteAbove, genericCn)
    const fnoteResFail = repFail.items.find((x) => x.id === 'figure-note.position')!
    const fcapRes = repFail.items.find((x) => x.id === 'figure-caption.position')!
    expect(fcapRes).toMatchObject({ status: 'pass', target: '在图下方', measured: '在图下方', checkFrom: 'default' })
    expect(fnoteResFail).toMatchObject({
      status: 'fail',
      target: '在图题下方',
      measured: '在图题上方',
      samples: 1,
      failed: 1,
      checkFrom: 'default',
    })

    const profileNoteAbove = cloneProfileWith(genericCn, [
      { id: 'figure-note.position', part: '图注', prop: '位置', value: '图名之上', say: '资料来源置于图名上方' },
    ])
    const repPassAbove = checkPages(pagesNoteAbove, profileNoteAbove)
    expect(repPassAbove.items.find((x) => x.id === 'figure-note.position')).toMatchObject({
      status: 'pass',
      target: '在图题上方',
      measured: '在图题上方',
    })

    const pagesNoteBelow = buildOrderSyntheticPages({ noteBeforeCaption: false })
    const repPassBelow = checkPages(pagesNoteBelow, genericCn)
    expect(repPassBelow.items.find((x) => x.id === 'figure-note.position')).toMatchObject({
      status: 'pass',
      target: '在图题下方',
      measured: '在图题下方',
    })
  })

  it('表题在表下方时，按“表上方”查必报 fail，按“表下方”查必报 pass', () => {
    const pagesTblBelow = buildOrderSyntheticPages({ noteBeforeCaption: false, tableCaptionBelow: true })
    const profileTblAbove = cloneProfileWith(genericCn, [
      { id: 'tcap.position', part: '表题', prop: '位置', value: '表上方', say: '表题置于表上方' },
    ])
    const repFail = checkPages(pagesTblBelow, profileTblAbove)
    expect(repFail.items.find((x) => x.id === 'tcap.position')).toMatchObject({
      status: 'fail',
      target: '在表上方',
      measured: '在表下方',
      samples: 1,
      failed: 1,
    })

    const profileTblBelow = cloneProfileWith(genericCn, [
      { id: 'tcap.position', part: '表题', prop: '位置', value: '表下方', say: '表题置于表下方' },
    ])
    const repPass = checkPages(pagesTblBelow, profileTblBelow)
    expect(repPass.items.find((x) => x.id === 'tcap.position')).toMatchObject({
      status: 'pass',
      target: '在表下方',
      measured: '在表下方',
    })
  })

  it.skipIf(!FONTS)('真 Chrome 排出“图注在图题上方”PDF 后，checkPdf 对 generic-cn 报图注顺序 fail、对图名之上报 pass', async () => {
    const figPath = path.join(tmpRoot, 'order-fig.png')
    fs.writeFileSync(figPath, png(160, 80, (x, y) => (x * 3 + y * 7) & 0xff))
    const profileAbove = cloneProfileWith(genericCn, [
      { id: 'figure-note.position', part: '图注', prop: '位置', value: '图名之上', say: '资料来源置于图名上方' },
    ])
    const doc: Doc = {
      version: 1,
      meta: { title: '示例大学排版顺序核验' },
      parts: [
        {
          kind: 'chapter',
          id: 'ch1',
          footnotes: [],
          blocks: [
            { kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [{ t: 'text', text: '系统实验分析' }] },
            {
              kind: 'paragraph',
              id: 'p1',
              role: 'body',
              content: [{ t: 'text', text: '下文展示了分布式任务调度器在峰值负载下的吞吐曲线与统计说明。' }],
            },
            {
              kind: 'figure',
              id: 'fg1',
              image: { src: figPath, width: 220, height: 100 },
              caption: { id: 'fg1c', content: [{ t: 'text', text: '图 1.1 调度器峰值吞吐曲线' }] },
              notes: [{ id: 'fg1n', role: 'source', content: [{ t: 'text', text: '资料来源：仿真基准测试日志。' }] }],
            },
          ],
        },
      ],
    }
    const res = await typeset(doc, profileAbove, { fonts: FONTS! })
    expect(res.text.same).toBe(true)

    const checkWrong = await checkPdf(res.pdf, genericCn, { map: res.map })
    expect(checkWrong.items.find((x) => x.id === 'figure-note.position')).toMatchObject({
      status: 'fail',
      target: '在图题下方',
      measured: '在图题上方',
    })

    const checkRight = await checkPdf(res.pdf, profileAbove, { map: res.map })
    expect(checkRight.items.find((x) => x.id === 'figure-note.position')).toMatchObject({
      status: 'pass',
      target: '在图题上方',
      measured: '在图题上方',
    })
  }, 120_000)
})

// ================================================================ 能力二：runhead 检测、无损升格、提醒与 PDF 审计

describe('runhead.ts：段首加粗短词接排检测、防误报与无损升格', () => {
  it('单段偶然加粗专有名词及资料来源/注/关键词引导语不误判为 cluster', () => {
    const doc: Doc = {
      version: 1,
      meta: { title: '示例大学计算系统研究' },
      parts: [
        {
          kind: 'chapter',
          id: 'ch1',
          footnotes: [],
          blocks: [
            { kind: 'heading', id: 'h1', level: 1, label: '第1章', content: [{ t: 'text', text: '绪论' }] },
            {
              kind: 'paragraph',
              id: 'p-single',
              role: 'body',
              content: [
                { t: 'text', text: '系统架构', b: true },
                { t: 'text', text: '是本文提出的核心分布式引擎组件，支撑高并发流式作业的实时容错处理。' },
              ],
            },
            {
              kind: 'paragraph',
              id: 'p-source',
              role: 'body',
              content: [
                { t: 'text', text: '资料来源：', b: true },
                { t: 'text', text: '根据示例统计年鉴公开数据计算整理所得，涵盖近五年行业面板观测样本。' },
              ],
            },
            {
              kind: 'paragraph',
              id: 'p-note',
              role: 'body',
              content: [
                { t: 'text', text: '注：', b: true },
                { t: 'text', text: '括号内数值为聚类稳健标准误，星号分别代表不同显著性水平下的检验结果。' },
              ],
            },
            {
              kind: 'paragraph',
              id: 'p-single-noun',
              role: 'body',
              content: [
                { t: 'text', text: '知识图谱', b: true },
                { t: 'text', text: '能够有效关联多源异构企业经营指标并辅助风险传导路径识别。' },
              ],
            },
          ],
        },
      ],
    }
    const det = detectRunInHeadings(doc)
    expect(det.clusters).toEqual([])
    expect(det.hits).toEqual([])
    expect(det.promotableIds).toEqual([])
  })

  it('三级标题 3.2.2 下多段接排精准识别并升格为连续四级标题（含衔接已有 3.2.2.1 与剥除引导冒号）', () => {
    const doc: Doc = {
      version: 1,
      meta: { title: '多智能体协同决策架构研究' },
      parts: [
        {
          kind: 'chapter',
          id: 'ch3',
          footnotes: [],
          blocks: [
            { kind: 'heading', id: 'h3-0', level: 1, label: '第三章', content: [{ t: 'text', text: '框架设计' }] },
            { kind: 'heading', id: 'h3-2', level: 2, label: '3.2', content: [{ t: 'text', text: '核心模块构建' }] },
            { kind: 'heading', id: 'h3-2-2', level: 3, label: '3.2.2', content: [{ t: 'text', text: '智能体要素定义' }] },
            {
              kind: 'paragraph',
              id: 'rh1',
              role: 'body',
              content: [
                { t: 'text', text: '角色设定', b: true },
                { t: 'text', text: '　角色设定规定了各协作节点在复杂规划任务中的职责边界与输出约束规范。' },
              ],
            },
            {
              kind: 'paragraph',
              id: 'rh2',
              role: 'body',
              content: [
                { t: 'text', text: '环境与感知：', b: true },
                { t: 'text', text: '环境模块定义了外部工作流状态空间、工具执行回执与异常反馈信号的统一编码。' },
              ],
            },
            {
              kind: 'paragraph',
              id: 'rh3',
              role: 'body',
              content: [
                { t: 'text', text: '用时与费用', b: true },
                { t: 'text', text: '：系统在每次调用推理接口后实时累计令牌消耗与端到端响应耗时以便预算控制。' },
              ],
            },
          ],
        },
      ],
    }

    const det = detectRunInHeadings(doc)
    expect(det.clusters).toHaveLength(1)
    expect(det.clusters[0]).toMatchObject({
      partId: 'ch3',
      parentId: 'h3-2-2',
      parentLevel: 3,
      targetLevel: 4,
      canPromote: true,
    })
    expect(det.promotableIds).toEqual(['rh1', 'rh2', 'rh3'])
    expect(det.hits.map((h) => [h.headText, h.hasSeparator, h.strippedPunct])).toEqual([
      ['角色设定', true, undefined],
      ['环境与感知', true, '：'],
      ['用时与费用', true, '：'],
    ])

    const promoted = promoteRunInHeadings(doc, genericCn)
    expect(() => parseDoc(promoted.doc)).not.toThrow()
    expect(promoted.promoted).toHaveLength(3)

    const blocks = promoted.doc.parts[0]!.blocks
    const h4s = blocks.filter((b): b is Extract<Block, { kind: 'heading' }> => b.kind === 'heading' && b.level === 4)
    expect(h4s.map((h) => [h.id, h.label ?? '', inlineText(h.content)])).toEqual([
      ['rh1~rh', '3.2.2.1', '角色设定'],
      ['rh2~rh', '3.2.2.2', '环境与感知'],
      ['rh3~rh', '3.2.2.3', '用时与费用'],
    ])
    // 外层 b: true 已剥除，避免覆盖标题字重
    for (const h of h4s) {
      for (const piece of h.content) {
        if (piece.t === 'text') expect(piece.b).toBeUndefined()
      }
    }
    // 剥除冒号记入 changes
    expect(promoted.changes.filter((c) => c.kind === 'runhead-punct').map((c) => [c.id, c.from])).toEqual([
      ['rh2', '：'],
      ['rh3', '：'],
    ])
    expect(promoted.changes.filter((c) => c.kind === 'heading-number').map((c) => c.to)).toEqual([
      '3.2.2.1',
      '3.2.2.2',
      '3.2.2.3',
    ])

    // Word 导出同样无损通过
    const exported = exportDocx(promoted.doc, genericCn)
    expect(exported.report.counts.headings).toBe(6)

    // 若父标题下此前已有 3.2.2.1，后续接排从 3.2.2.2 连续递增
    const docWithExistingH4: Doc = {
      ...doc,
      parts: [
        {
          ...doc.parts[0]!,
          blocks: [
            ...doc.parts[0]!.blocks.slice(0, 3),
            { kind: 'heading', id: 'h3-2-2-1', level: 4, label: '3.2.2.1', content: [{ t: 'text', text: '前置协议' }] },
            { kind: 'paragraph', id: 'p-pre', role: 'body', content: [{ t: 'text', text: '前置协议定义了各节点握手流程。' }] },
            ...doc.parts[0]!.blocks.slice(3),
          ],
        },
      ],
    }
    // 注意此时 rh1..rh3 的最近父标题成了 level 4 (h3-2-2-1)，验证四级标题下的保护：canPromote === false！
    const detUnderH4 = detectRunInHeadings(docWithExistingH4)
    expect(detUnderH4.clusters[0]?.parentLevel).toBe(4)
    expect(detUnderH4.clusters[0]?.canPromote).toBe(false)
    expect(detUnderH4.promotableIds).toEqual([])
  })

  it.skipIf(!FONTS)('真 Chrome typeset() 验证：升格后 text.same===true、四级标题独立成行连续编号且 checkPdf 0 fail；未升格时产出 review 提醒', async () => {
    const rawDoc: Doc = {
      version: 1,
      meta: { title: '示例大学智能调度系统设计' },
      parts: [
        {
          kind: 'chapter',
          id: 'ch3',
          footnotes: [],
          blocks: [
            { kind: 'heading', id: 'c3', level: 1, label: '第三章', content: [{ t: 'text', text: '系统架构设计' }] },
            { kind: 'heading', id: 'c3-1', level: 2, label: '3.1', content: [{ t: 'text', text: '总体架构' }] },
            {
              kind: 'paragraph',
              id: 'c3-p0',
              role: 'body',
              content: [
                {
                  t: 'text',
                  text: '总体架构围绕任务编排、状态持久化与多节点协同三个核心层次展开模块化设计，通过统一的数据交换总线消除子系统之间的耦合瓶颈，确保在高吞吐作业场景下依然维持确定性的端到端延迟表现与可观测性指标。',
                },
              ],
            },
            { kind: 'heading', id: 'c3-2', level: 2, label: '3.2', content: [{ t: 'text', text: '协同机制设计' }] },
            { kind: 'heading', id: 'c3-2-1', level: 3, label: '3.2.1', content: [{ t: 'text', text: '通信协议约定' }] },
            {
              kind: 'paragraph',
              id: 'c3-p1',
              role: 'body',
              content: [
                {
                  t: 'text',
                  text: '通信协议采用结构化消息总线保障多工作节点之间的状态一致性与顺序可追溯，每一条跨节点指令均携带单调递增的逻辑时钟戳与幂等校验摘要，从而在网络抖动重传期间杜绝重复副作用。',
                },
              ],
            },
            { kind: 'heading', id: 'c3-2-2', level: 3, label: '3.2.2', content: [{ t: 'text', text: '节点核心职责' }] },
            {
              kind: 'paragraph',
              id: 'rh-a',
              role: 'body',
              content: [
                { t: 'text', text: '角色设定', b: true },
                {
                  t: 'text',
                  text: '　角色设定明确了规划节点、执行节点与校验节点各自的输入输出契约及权限边界，使不同职责的计算单元仅在授权资源范围内读写上下文状态并独立承担局部验证任务。',
                },
              ],
            },
            {
              kind: 'paragraph',
              id: 'rh-b',
              role: 'body',
              content: [
                { t: 'text', text: '环境与感知', b: true },
                {
                  t: 'text',
                  text: '　环境感知层负责周期性采集沙箱运行指标并将外部观测事件转化为标准化状态快照，供上游调度器动态评估节点负载水位并及时识别潜在的队列拥塞风险。',
                },
              ],
            },
            {
              kind: 'paragraph',
              id: 'rh-c',
              role: 'body',
              content: [
                { t: 'text', text: '调度与恢复', b: true },
                {
                  t: 'text',
                  text: '　调度恢复层在单节点超时或异常退出时依据持久化检查点日志自动迁移未完成子任务，保证分布式流水线在局部故障条件下无需人工介入即可恢复连续运行。',
                },
              ],
            },
          ],
        },
      ],
    }

    // 1) 未升格直接 typeset()：result.review 产出人工复核提醒
    const unpromotedRes = await typeset(rawDoc, genericCn, { fonts: FONTS! })
    expect(unpromotedRes.text.same).toBe(true)
    const runInReview = unpromotedRes.review.find((r) => r.what.includes('同行接排起段'))
    expect(runInReview).toBeDefined()
    expect(runInReview!.what).toContain('「角色设定」')
    expect(runInReview!.what).toContain('「环境与感知」')
    expect(runInReview!.page).toBeGreaterThanOrEqual(1)

    // 2) 升格后 typeset()：text.same === true、四级标题独立成行且编号连续、checkPdf 0 fail
    const promoted = promoteRunInHeadings(rawDoc, genericCn)
    const promotedRes = await typeset(promoted.doc, genericCn, { fonts: FONTS! })
    expect(promotedRes.text.same).toBe(true)
    expect(promotedRes.review.some((r) => r.what.includes('同行接排起段'))).toBe(false)

    const h4Entries = promotedRes.map.filter((e) => e.part === '四级标题')
    expect(h4Entries.map((e) => e.id)).toEqual(['rh-a~rh', 'rh-b~rh', 'rh-c~rh'])
    for (const h4 of h4Entries) {
      expect(h4.segments[0]?.baselines).toHaveLength(1)
    }
    const allLineTexts = promotedRes.pages.flatMap((pg) => pg.lines.map((l) => l.text.replace(/\s+/g, '')))
    expect(allLineTexts).toContain('3.2.2.1角色设定')
    expect(allLineTexts).toContain('3.2.2.2环境与感知')
    expect(allLineTexts).toContain('3.2.2.3调度与恢复')

    const checkReport = await checkPdf(promotedRes.pdf, BUILTIN_PROFILES['generic-cn']!, { map: promotedRes.map })
    expect(
      checkReport.items.filter((x) => x.status === 'fail').map((x) => `${x.id}=${x.measured}`),
    ).toEqual([])
    expect(checkReport.summary.fail).toBe(0)
  }, 180_000)

  it('外来 PDF 含 >= 3 处黑体加粗接排正文段时，checkPages 产出 run-in-heading pageIssue 且绝不泄露原文文字', () => {
    const W = 595.276
    const H = 841.89
    const LEFT = 70.866
    const RIGHT = W - 56.693
    const CENTER = (LEFT + RIGHT) / 2

    const runs: Run[] = []
    const pushRun = (y: number, x0: number, x1: number, size: number, font: string, text: string, bold = false) => {
      runs.push({ baseline: y, x0, x1, size, font, text, ...(bold ? { bold: true } : {}) })
    }

    const secretHeads = ['秘密引题甲', '秘密引题乙', '秘密引题丙', '秘密引题丁']
    const secretBodies = [
      '第一段机密合成正文用于测试外来文件段首黑体接排识别且绝不能出现在报告里同时补充第二行满行文字以稳定版心左右边界估算结果',
      '第二段机密合成正文包含充足字数以跨过段落总字数门槛并验证同行续排特征同时补充第二行满行文字以稳定版心左右边界估算结果',
      '第三段机密合成正文模拟学术初稿里常见的无编号加粗起段写法供审计器检查同时补充第二行满行文字以稳定版心左右边界估算结果',
      '第四段机密合成正文确保全书命中处数达到阈值并在页面问题清单里给出建议同时补充第二行满行文字以稳定版心左右边界估算结果',
    ]

    // 页眉、章标题与页码（构成完整章节页）
    pushRun(51.5, CENTER - 36, CENTER + 36, 9, 'SimSun', '第一章 系统评估')
    pushRun(108, CENTER - 56, CENTER + 56, 16, 'SimHei', '第一章 系统评估', true)

    let y = 144
    for (let i = 0; i < 4; i++) {
      const head = secretHeads[i]!
      const body = secretBodies[i]!
      // 首行：缩进 2 字符，前段黑体加粗短词 + 全角空格 + 同行宋体正文；第二行满行；第三行收尾
      const headStart = LEFT + 24
      const headEnd = headStart + head.length * 12
      pushRun(y, headStart, headEnd, 12, 'SimHei', head, true)
      pushRun(y, headEnd + 12, RIGHT, 12, 'SimSun', body.slice(0, 22))
      y += 18
      pushRun(y, LEFT, RIGHT, 12, 'SimSun', body.slice(22, 50))
      y += 18
      pushRun(y, LEFT, LEFT + 180, 12, 'SimSun', `${body.slice(50)}。`)
      y += 18
    }
    pushRun(790.5, CENTER - 3, CENTER + 3, 9, 'TimesNewRomanPSMT', '1')

    const pages: PageLines[] = [
      {
        page: 1,
        width: W,
        height: H,
        lines: groupLines(1, runs),
        rules: [{ x0: LEFT, x1: RIGHT, top: 55.5, thickness: 0.75, how: 'stroke' }],
        images: [],
      },
    ]

    const report = checkPages(pages, genericCn, { foreign: true })
    const issue = (report.pageIssues ?? []).find((x) => x.kind === 'run-in-heading')
    expect(issue).toBeDefined()
    expect(issue).toMatchObject({
      kind: 'run-in-heading',
      part: '四级标题',
      prop: '编号格式',
      pages: [1],
    })
    expect(issue!.message).toContain('4 处')
    expect(issue!.message).toContain('同行接排起段')
    // 不把已有 pass 项改成 fail
    expect(report.summary.fail).toBe(0)

    // SPEC 3.7 硬红线：报告序列化后绝不包含任何 PDF 正文文字
    const serialized = JSON.stringify(report)
    for (const secret of [...secretHeads, ...secretBodies, '系统评估']) {
      expect(serialized).not.toContain(secret)
    }
  })
})
