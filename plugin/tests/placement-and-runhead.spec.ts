import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type CheckReport,
  type Doc,
  type Engine,
  engine,
  fontsDir,
  type FormatItem,
  type NumberingChange,
  type Profile,
  type RelativePlacement,
  type RunInCluster,
  type RunInDetection,
  type RunInHit,
} from '../src/engine.ts'
import {
  type Flat,
  measureSample,
  mergeAndCheckWithDefaults,
  sampleItems,
  type SampleStats,
} from '../src/formatting.ts'
import { classify } from '../src/honest.ts'
import { provisional } from '../src/labeling.ts'
import { normalizeWording } from '../src/normalize.ts'
import { initialState } from '../src/rounds.ts'
import {
  applyRunheadHandling,
  buildPaper,
  checkWord,
  chooseFormat,
  decide,
  draftFormat,
  FILES,
  honestOf,
  labelParts,
  load,
  mapFromLabeled,
  openAsks,
  readPaper,
  retypesetRound,
  RUNHEAD_ASK_ID,
  runPreflight,
  type Work,
} from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import { parseUserFormatValue, recordUserEdits, resolveTargetItem } from '../src/useredit.ts'
import { auditWordRunInHeadings, judgeParagraphStyles } from '../src/wordcheck.ts'
import { answerFanout } from './fake-fanout.ts'

const FONTS = process.env.NLFM_FONTS

let e: Engine
let genericItems: FormatItem[]
let resolvedFonts: string | undefined

beforeAll(async () => {
  e = await engine()
  genericItems = e.BUILTIN_PROFILES['generic-cn']!.items as FormatItem[]
  try {
    resolvedFonts = fontsDir(FONTS)
  } catch {
    resolvedFonts = FONTS
  }
})

const tmpDirs: string[] = []
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})

function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `nlfm-plrun-${prefix}-`))
  tmpDirs.push(d)
  return d
}

function makeWork(name: string, mode: 'auto' | 'step' | 'check', fanout?: Work['fanout']): Work {
  let state = initialState(name, mode)
  const dir = mkTmp(name)
  return {
    session: name,
    mode,
    dir,
    ...(resolvedFonts ? { fonts: resolvedFonts } : {}),
    state: { get: () => state, apply: (patch) => (state = applyPatch(state, patch, state.rev + 1)) },
    fanout: fanout ?? { async run() { return { results: [], stopReason: 'completed', runs: [], ms: 0 } } },
    url: (file) => `api/nlfm/file?session=${name}&name=${file}`,
  }
}

function makeZip(entries: { name: string; content: string }[]): Uint8Array {
  const crcTable = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crcTable[n] = c >>> 0
  }
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const rawBuf = Buffer.from(entry.content, 'utf8')
    const compBuf = zlib.deflateRawSync(rawBuf)
    const crc = crc32(rawBuf)
    const local = Buffer.alloc(30 + nameBuf.length + compBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compBuf.length, 18)
    local.writeUInt32LE(rawBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    nameBuf.copy(local, 30)
    compBuf.copy(local, 30 + nameBuf.length)
    locals.push(local)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compBuf.length, 20)
    central.writeUInt32LE(rawBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centrals.push(central)
    offset += local.length
  }
  const centralSize = centrals.reduce((acc, b) => acc + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]))
}

function buildSyntheticDocx(bodyXml: string, customStylesXml?: string): Uint8Array {
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '</Types>'
  const rels =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>'
  const wordRels =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>'
  const stylesXml =
    customStylesXml ??
    '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
      '<w:pPr><w:jc w:val="both"/><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="auto"/></w:pPr>' +
      '<w:rPr><w:rFonts w:eastAsia="宋体" w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
      '<w:pPr><w:jc w:val="center"/><w:outlineLvl w:val="0"/></w:pPr>' +
      '<w:rPr><w:rFonts w:eastAsia="黑体" w:ascii="Times New Roman"/><w:b/><w:sz w:val="32"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/>' +
      '<w:pPr><w:jc w:val="left"/><w:outlineLvl w:val="1"/></w:pPr>' +
      '<w:rPr><w:rFonts w:eastAsia="黑体" w:ascii="Times New Roman"/><w:b/><w:sz w:val="28"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/>' +
      '<w:pPr><w:jc w:val="left"/><w:outlineLvl w:val="2"/></w:pPr>' +
      '<w:rPr><w:rFonts w:eastAsia="黑体" w:ascii="Times New Roman"/><w:b/><w:sz w:val="24"/></w:rPr></w:style>' +
      '</w:styles>'
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${bodyXml}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body>` +
    '</w:document>'
  return makeZip([
    { name: '[Content_Types].xml', content: contentTypes },
    { name: '_rels/.rels', content: rels },
    { name: 'word/_rels/document.xml.rels', content: wordRels },
    { name: 'word/styles.xml', content: stylesXml },
    { name: 'word/document.xml', content: documentXml },
  ])
}

const makeFlat = (o: Partial<Flat> = {}): Flat => ({
  id: 'figure.note-align',
  part: '图注',
  prop: '对齐',
  level: 0,
  pairFrom: '',
  pairTo: '',
  say: '居左',
  value: 'left',
  valueType: 'string',
  unit: '无',
  source: 'spec',
  clause: '[6]',
  quote: '图的资料来源置图左下方，五号宋体。',
  measured: '',
  why: '',
  sampleValue: '',
  ...o,
})

describe('[1 & 2] engine.ts 类型导出 + mapFromLabeled 图片框/页眉页脚过滤 + sampleItems 表内文字加粗去假阳性', () => {
  it('engine.ts 完整导出新增类型且运行时接口可用', () => {
    const placement: RelativePlacement | undefined = e.parseRelativePlacement('图注', '置图左下方')
    expect(placement).toEqual({ relation: 'below', anchor: '图题', ambiguousBelowFigure: true })
    const emptyDoc: Doc = { version: 1, meta: {}, parts: [] }
    const det: RunInDetection = e.detectRunInHeadings(emptyDoc)
    const clusters: RunInCluster[] = det.clusters
    const hits: RunInHit[] = det.hits
    const promoted = e.promoteRunInHeadings(emptyDoc)
    const changes: NumberingChange[] = promoted.changes
    expect(clusters).toEqual([])
    expect(hits).toEqual([])
    expect(changes).toEqual([])
  })

  it('mapFromLabeled 过滤页眉/页码/页脚与图内字并插入图片流项，消除跨图 265pt 假间距；sampleItems 过滤页眉页脚负间距且不挂 table.bold', () => {
    const labeledPages = [
      {
        page: 1,
        width: 595.3,
        height: 841.9,
        lines: [
          { baseline: 50, x0: 220, x1: 375, size: 9, bold: false, part: '页眉', furniture: true, line: { font: 'SimSun' } },
          { baseline: 120, x0: 90, x1: 505, size: 12, bold: false, part: '正文', line: { font: 'SimSun' } },
          { baseline: 240, x0: 180, x1: 320, size: 10, bold: false, part: '正文', inside: 'fig-1', line: { font: 'SimSun' } },
          { baseline: 396, x0: 90, x1: 260, size: 9, bold: false, part: '图注', line: { font: 'SimSun' } },
          { baseline: 415, x0: 210, x1: 385, size: 10.5, bold: true, part: '图题', line: { font: 'SimHei' } },
          { baseline: 445, x0: 90, x1: 505, size: 12, bold: false, part: '正文', line: { font: 'SimSun' } },
          { baseline: 500, x0: 100, x1: 495, size: 10.5, bold: false, part: '表内文字', line: { font: 'SimSun' } },
          { baseline: 790, x0: 292, x1: 302, size: 9, bold: false, part: '页码', furniture: true, line: { font: 'TimesNewRomanPSMT' } },
          { baseline: 805, x0: 90, x1: 200, size: 9, bold: false, part: '页脚', furniture: true, line: { font: 'SimSun' } },
        ],
        images: [{ top: 142, bottom: 380, x0: 110, x1: 485, part: '图' as const }],
      },
    ]

    const map = mapFromLabeled(labeledPages)
    expect(map.map((m) => m.part)).toEqual(['正文', '图', '图注', '图题', '正文', '表内文字'])
    const imgEntry = map.find((m) => m.part === '图')!
    expect(imgEntry.id).toMatch(/^im\d+$/)
    expect(imgEntry.segments[0]?.baselines).toEqual([142, 380])

    const stats = measureSample(e, [{ page: 1, width: 595.3, height: 841.9, lines: [] }], labeledPages, map)
    expect(stats.gaps['正文>图']?.mode).toBe(22)
    expect(stats.gaps['图>图注']?.mode).toBe(16)
    expect(stats.gaps['图注>图题']?.mode).toBe(19)
    expect(stats.gaps['正文>图注']).toBeUndefined()
    expect(stats.gaps['正文>图题']).toBeUndefined()
    expect(stats.gaps['页眉>图题']).toBeUndefined()
    expect(stats.figureNoteOrder).toEqual({ value: '图名之上', above: 1, below: 0 })

    // 即使外部传入了残留的页眉/页脚间距或异常负间距，sampleItems 也全部过滤，且不生成 table.bold
    const noisyStats: SampleStats = {
      ...stats,
      gaps: {
        ...stats.gaps,
        '页眉>图题': { mode: 270.1, n: 2 },
        '表内文字>页脚': { mode: -102.6, n: 2 },
        '正文>正文': { mode: -5, n: 1 },
      },
    }
    const items = sampleItems(noisyStats)
    expect(items.find((x) => x.part === '表内文字' && x.prop === '加粗')).toBeUndefined()
    expect(items.find((x) => x.id === 'table.bold')).toBeUndefined()
    expect(items.find((x) => x.part === '图题' && x.prop === '加粗')?.value).toBe(true)
    expect(items.some((x) => x.pair?.from === '页眉' || x.pair?.to === '页脚')).toBe(false)
    expect(items.some((x) => x.pair && typeof x.value === 'number' && x.value < 0)).toBe(false)
    expect(items.find((x) => x.id === 'figure-note.position')).toMatchObject({
      part: '图注',
      prop: '位置',
      value: '图名之上',
      unit: '无',
    })
  })
})

describe('[3] 图表位置归一与“规范含糊 vs 范文特例”冲突防带偏逻辑', () => {
  it('normalizeWording 将“置图左下方”归一为 图名之下 并标记 ambiguousFigureNotePos，其余图表相对位置准确归一', () => {
    const ambig: FormatItem = {
      id: 'fig.note.pos',
      part: '图注',
      prop: '位置',
      say: '资料来源置图左下方',
      value: '置图左下方',
      unit: '其他',
      source: { kind: 'spec', ref: { clause: '[6]', quote: '资料来源置图左下方' } },
    }
    const notes = normalizeWording(e, ambig)
    expect(ambig.value).toBe('图名之下')
    expect(ambig.unit).toBe('无')
    expect((ambig as FormatItem & { ambiguousFigureNotePos?: boolean }).ambiguousFigureNotePos).toBe(true)
    expect(notes.some((n) => n.includes('按通行出版规范归一为图名之下'))).toBe(true)

    const cases: [FormatItem['part'], string, string][] = [
      ['表题', '置于表格正上方', '表上方'],
      ['表题', '表下方居中', '表下方'],
      ['表注', '置于表底左下方', '表下方'],
      ['图题', '居图正下方', '图下方'],
      ['图题', '图上方居中', '图上方'],
      ['图注', '置于图名之上', '图名之上'],
    ]
    for (const [part, rawVal, expected] of cases) {
      const it: FormatItem = {
        id: 'x',
        part,
        prop: '位置',
        say: rawVal,
        value: rawVal,
        unit: '无',
        source: { kind: 'spec', ref: { clause: '[1]', quote: rawVal } },
      }
      normalizeWording(e, it)
      expect(it.value).toBe(expected)
      expect(it.unit).toBe('无')
    }
  })

  it('只给规范归一为 图名之下；规范+范文（含子agent未交图注/位置场景）保持 图名之下 并产出 Conflict/Ask，选 sample 切换为 图名之上；仅给范文直接采用 图名之上', async () => {
    const specText = '[6] 图的资料来源置图左下方，五号宋体。'
    const sampleAbove: FormatItem[] = [
      {
        id: 'figure-note.position',
        part: '图注',
        prop: '位置',
        say: '图的资料来源在图名之上（同范文）',
        value: '图名之上',
        unit: '无',
        source: { kind: 'sample', measured: '范文中图注与图题的上下顺序', stats: { n: 2, mode: '图名之上' } },
      },
    ]

    // 1. 只给规范“置图左下方”（无论显式交 图注/位置 还是只交了 图注/对齐=left），均生成 source=spec 且挂有 order 量法的 图注/位置
    const onlySpec = mergeAndCheckWithDefaults(
      e,
      new Map([
        [
          'figure',
          [
            makeFlat({
              id: 'figure.note-pos',
              part: '图注',
              prop: '位置',
              say: '置图左下方',
              value: '置图左下方',
              quote: '图的资料来源置图左下方，五号宋体。',
            }),
          ],
        ],
      ]),
      specText,
      { defaults: genericItems },
    )
    expect(onlySpec.profile.items.find((x) => x.part === '图注' && x.prop === '位置')?.value).toBe('图名之下')
    expect(onlySpec.profile.items.find((x) => x.part === '图注' && x.prop === '位置')?.check).toEqual({
      metric: 'order',
      of: '图注',
      relation: 'below',
      anchor: '图题',
    })
    expect(onlySpec.conflicts).toHaveLength(0)

    const onlySpecImplicit = mergeAndCheckWithDefaults(
      e,
      new Map([['figure', [makeFlat()]]]),
      specText,
      { defaults: genericItems },
    )
    const inferredOnlySpec = onlySpecImplicit.profile.items.find((x) => x.part === '图注' && x.prop === '位置')!
    expect(inferredOnlySpec.value).toBe('图名之下')
    expect(inferredOnlySpec.source.kind).toBe('spec')
    expect(inferredOnlySpec.check).toEqual({ metric: 'order', of: '图注', relation: 'below', anchor: '图题' })

    // 2A. 同时给规范（交了图注/位置）+ 范文（图名之上）
    const bothExplicit = mergeAndCheckWithDefaults(
      e,
      new Map([
        [
          'figure',
          [
            makeFlat({
              id: 'figure.note-pos',
              part: '图注',
              prop: '位置',
              say: '置图左下方',
              value: '置图左下方',
              quote: '图的资料来源置图左下方，五号宋体。',
            }),
          ],
        ],
      ]),
      specText,
      { sample: sampleAbove, defaults: genericItems },
    )
    expect(bothExplicit.profile.items.find((x) => x.part === '图注' && x.prop === '位置')?.value).toBe('图名之下')
    expect(bothExplicit.conflicts.some((c) => c.part === '图注' && c.spec === '图名之下' && c.sample === '图名之上')).toBe(true)

    // 2B. 同时给规范 + 范文，但子 agent 只拆了 图注/对齐=left（没交 图注/位置）：绝不静默变成 图名之上！
    const bothImplicit = mergeAndCheckWithDefaults(
      e,
      new Map([['figure', [makeFlat()]]]),
      specText,
      { sample: sampleAbove, defaults: genericItems },
    )
    const notePosB = bothImplicit.profile.items.find((x) => x.part === '图注' && x.prop === '位置')!
    expect(notePosB.value).toBe('图名之下')
    const conflictB = bothImplicit.conflicts.find((c) => c.id === notePosB.id)!
    expect(conflictB).toMatchObject({
      part: '图注',
      spec: '图名之下',
      sample: '图名之上',
      clause: '[6]',
      quote: '图的资料来源置图左下方，五号宋体。',
    })

    // 3. 只给范文（无规范文本）：直接用范文的 图名之上，不报分歧
    const onlySample = mergeAndCheckWithDefaults(e, new Map(), '', { sample: sampleAbove, defaults: genericItems })
    expect(onlySample.profile.items.find((x) => x.part === '图注' && x.prop === '位置')?.value).toBe('图名之上')
    expect(onlySample.conflicts).toHaveLength(0)

    // 4. 通过 draftFormat + decide 走完整会话切换：选 sample 后 profileOf 切到 图名之上
    if (resolvedFonts) {
      const fonts = e.fontTableFromDir(resolvedFonts)
      // 先排一份图注在图名之上的合成范文 PDF
      const sampleProfile: Profile = {
        ...structuredClone(e.BUILTIN_PROFILES['generic-cn']!),
        items: structuredClone(genericItems).map((it) =>
          it.id === 'figure-note.position' ? { ...it, value: '图名之上', say: '图名之上' } : it,
        ),
      }
      const tinyPng = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAAhKDveksOjmAAAAAElFTkSuQmCC',
        'base64',
      )
      const tmpAssetDir = mkTmp('sample-fig-asset')
      const imgPath = path.join(tmpAssetDir, 'fig.png')
      fs.writeFileSync(imgPath, tinyPng)
      const sampleDoc: Doc = {
        version: 1,
        meta: { title: '示例大学合成范文' },
        parts: [
          {
            id: 'ch1',
            kind: 'chapter',
            blocks: [
              { kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] },
              {
                kind: 'paragraph',
                id: 'p1',
                role: 'body',
                content: [
                  {
                    t: 'text',
                    text: '这是一段用于合成范文测试的多行正文段落，旨在提供充足的满行折行样本以便版心几何统计算法准确测定左右页边距与版心中轴线位置，从而完整验证插图、资料来源以及图名在真实多行版面中的上下排列顺序与间距测量表现。',
                  },
                ],
              },
              {
                kind: 'figure',
                id: 'fig1',
                image: { src: imgPath, width: 200, height: 120 },
                caption: { id: 'fig1-cap', content: [{ t: 'text', text: '图 1.1 示例概念架构图' }] },
                notes: [{ id: 'fig1-note', role: 'source', content: [{ t: 'text', text: '资料来源：课题组合成绘制。' }] }],
              },
            ],
            footnotes: [],
          },
        ],
      }
      const renderedSample = await e.typeset(sampleDoc, sampleProfile, { fonts })
      const samplePdfPath = path.join(tmpAssetDir, 'sample.pdf')
      const specTxtPath = path.join(tmpAssetDir, 'spec.txt')
      fs.writeFileSync(samplePdfPath, renderedSample.pdf)
      fs.writeFileSync(specTxtPath, '图的资料来源置图左下方，五号宋体。\n', 'utf8')

      // 子 agent 只交 图注/对齐=left（模拟场景 B）
      const w = makeWork('fmt-choice', 'step', {
        async run(_round, tasks) {
          return {
            results: tasks.map((t) => {
              if (t.id === 'figure') {
                return {
                  items: [
                    makeFlat({
                      id: 'figure.note-align',
                      part: '图注',
                      prop: '对齐',
                      say: '置图左下方',
                      value: 'left',
                      clause: '[1]',
                      quote: '图的资料来源置图左下方，五号宋体。',
                    }),
                  ],
                }
              }
              return { notSpecified: { reason: '未提及该部位', quote: '图的资料来源置图左下方' }, items: [] }
            }),
            stopReason: 'completed',
            runs: [],
            ms: 1,
          }
        },
      })
      await draftFormat(w, { spec: specTxtPath, sample: samplePdfPath })
      const askId = 'fmt-figure-note.position'
      const ask = w.state.get().asks.find((a) => a.id === askId)
      expect(ask).toBeDefined()
      expect(w.state.get().profile.items.find((x) => x.id === 'figure-note.position')?.value).toBe('图名之下')

      // 准备一篇含图的简单原稿并测试选 sample 切换
      const paperDocxPath = path.join(tmpAssetDir, 'paper.docx')
      const exportedPaper = e.exportDocx!(sampleDoc, e.BUILTIN_PROFILES['generic-cn']!, { baseDir: tmpAssetDir })
      fs.writeFileSync(paperDocxPath, exportedPaper.docx)
      // 保留刚才 draftFormat 生成的档案与 asks
      const savedProfile = (await load<Profile>(w, FILES.profile))!
      const savedFormat = await load(w, FILES.format)
      const savedAsks = w.state.get().asks
      await readPaper(w, { path: paperDocxPath, name: '合成论文.docx' })
      fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(savedProfile))
      fs.writeFileSync(path.join(w.dir, FILES.format), JSON.stringify(savedFormat))
      w.state.apply({ op: 'set', fields: { profile: { id: savedProfile.id, name: savedProfile.name, items: savedProfile.items }, asks: savedAsks } })

      const raw = (await load< ReturnType<Engine['ingestFile']>['blocks'] >(w, FILES.raw))!
      const rules = e.labelBlocks(raw)
      const prov = provisional(rules)
      w.fanout = answerFanout(prov)
      await labelParts(w)

      const dRes = decide(w, [{ ask: askId, option: 'sample' }])
      expect(dRes.rebuild).toBe(true)
      await buildPaper(w)
      const profTypeset = (await load<Profile>(w, FILES.profileTypeset))!
      expect(profTypeset.items.find((x) => x.id === 'figure-note.position')?.value).toBe('图名之上')
    }
  }, 180_000)
})

describe('[4] buildPaper + decide 对段首加粗短词接排起段的默认升格与无损回退', () => {
  it('默认 promote 自动升格为连续编号四级标题（3.2.2.1..3.2.2.3）且 preflight 通过；切 keep 后无损恢复段首加粗接排并给出复核提醒', async () => {
    if (!resolvedFonts) return
    const runheadBodyXml = [
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第三章 企业内部控制优化方案设计</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>3.1 总体设计原则</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>围绕示例大学合成案例的管理场景，内部控制体系设计需要兼顾合规性与运行效率。</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>3.2 核心业务控制机制</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr><w:r><w:t>3.2.1 预算编制控制</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>预算编制环节通过滚动测算提升资源配置精度，确保各项支出均有明确业务依据。</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr><w:r><w:t>3.2.2 资金审批与执行保障</w:t></w:r></w:p>',
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>职责分离：</w:t></w:r><w:r><w:t>在资金支付流程中严格区分申请、审核与出纳岗位权限，避免单一岗位包办全流程业务。</w:t></w:r></w:p>',
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>分级授权　</w:t></w:r><w:r><w:t>依据金额区间设定差异化审批层级，大额资金调拨须经集体决策并留存完整电子轨迹。</w:t></w:r></w:p>',
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>动态对账：</w:t></w:r><w:r><w:t>按月开展银企直连自动核对与异常预警排查，及时消除未达账项带来的潜在运行风险。</w:t></w:r></w:p>',
    ].join('')

    const dir = mkTmp('runhead-doc')
    const docxPath = path.join(dir, '示例大学合成论文.docx')
    fs.writeFileSync(docxPath, buildSyntheticDocx(runheadBodyXml))

    const rawPreview = e.ingestFile(docxPath, {}).blocks
    const prov = provisional(e.labelBlocks(rawPreview))
    const w = makeWork('runhead-e2e', 'step', answerFanout(prov))

    await readPaper(w, { path: docxPath, name: '示例大学合成论文.docx' })
    await chooseFormat(w, { profile: 'generic-cn' })
    await labelParts(w)
    const builtPromote = await buildPaper(w)

    // 1. 产出 struct-runhead Ask，且出现在 openAsks 中
    const ask = w.state.get().asks.find((a) => a.id === RUNHEAD_ASK_ID)
    expect(ask).toBeDefined()
    expect(ask?.options.map((o) => o.id)).toEqual(['promote', 'keep'])
    expect(openAsks(w.state.get()).some((a) => a.id === RUNHEAD_ASK_ID)).toBe(true)

    // 2. 默认升格为连续四级标题 3.2.2.1、3.2.2.2、3.2.2.3，PDF 与 Word 一致，text.same === true，runPreflight ok === true
    expect(builtPromote.text.same).toBe(true)
    const promotedDoc = (await load<Doc>(w, FILES.doc))!
    const h4s = promotedDoc.parts.flatMap((p) => p.blocks).filter((b) => b.kind === 'heading' && b.level === 4)
    expect(h4s.map((h) => (h.kind === 'heading' ? h.label : ''))).toEqual(['3.2.2.1', '3.2.2.2', '3.2.2.3'])

    const pdfPages = await e.extractLines(new Uint8Array(fs.readFileSync(path.join(w.dir, FILES.pdf))))
    const pdfText = e.pagesText(pdfPages)
    expect(pdfText).toContain('3.2.2.1')
    expect(pdfText).toContain('3.2.2.2')
    expect(pdfText).toContain('3.2.2.3')

    const outDocxFmt = e.docxFormat(path.join(w.dir, FILES.word)) as { paragraphs: { text: string }[] }
    const docxTexts = outDocxFmt.paragraphs.map((p) => p.text).join('\n')
    expect(docxTexts).toContain('3.2.2.1')
    expect(docxTexts).toContain('3.2.2.2')
    expect(docxTexts).toContain('3.2.2.3')

    const pf = await runPreflight(w, e)
    expect(pf).toBeDefined()
    expect(pf!.ok).toBe(true)

    // 3. 用户调用 decide 切换为 keep 后重排：无损恢复为段首加粗接排，且 output.review 含复核提醒
    const decKeep = decide(w, [{ ask: RUNHEAD_ASK_ID, option: 'keep' }])
    expect(decKeep.rebuild).toBe(true)
    const builtKeep = await buildPaper(w)
    expect(builtKeep.text.same).toBe(true)

    const keptDoc = (await load<Doc>(w, FILES.doc))!
    const keptH4s = keptDoc.parts.flatMap((p) => p.blocks).filter((b) => b.kind === 'heading' && b.level === 4)
    expect(keptH4s).toHaveLength(0)

    const keptPdfText = e.pagesText(await e.extractLines(new Uint8Array(fs.readFileSync(path.join(w.dir, FILES.pdf)))))
    expect(keptPdfText).not.toContain('3.2.2.1')
    expect(keptPdfText).toContain('职责分离')

    const stateReview = w.state.get().output?.review ?? []
    expect(stateReview.some((r) => r.what.includes('同行接排起段'))).toBe(true)

    // 4. 再通过 decide + retypesetRound 切回 promote：同样可逆恢复为四级标题
    decide(w, [{ ask: RUNHEAD_ASK_ID, option: 'promote' }])
    const retypeRes = await retypesetRound(w, e, { typesetRound: 3, labelsChanged: false, formatChanged: true })
    expect(retypeRes.accepted).toBe(true)
    const rePromotedDoc = (await load<Doc>(w, FILES.doc))!
    expect(
      rePromotedDoc.parts
        .flatMap((p) => p.blocks)
        .filter((b) => b.kind === 'heading' && b.level === 4)
        .map((h) => (h.kind === 'heading' ? h.label : '')),
    ).toEqual(['3.2.2.1', '3.2.2.2', '3.2.2.3'])
  }, 180_000)

  it('无段首加粗接排簇时 applyRunheadHandling 清理残留 struct- Ask 并原样返回文档', () => {
    const w = makeWork('runhead-clean', 'auto')
    w.state.apply({
      op: 'set',
      fields: {
        asks: [{ id: RUNHEAD_ASK_ID, title: '旧询问', detail: '', options: [{ id: 'promote', label: '升格' }] }],
      },
    })
    const plainDoc: Doc = {
      version: 1,
      meta: {},
      parts: [
        {
          id: 'ch1',
          kind: 'chapter',
          blocks: [
            { kind: 'heading', id: 'h1', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] },
            { kind: 'paragraph', id: 'p1', role: 'body', content: [{ t: 'text', text: '普通正文段落，没有段首加粗短词。' }] },
          ],
          footnotes: [],
        },
      ],
    }
    const res = applyRunheadHandling(w, e, plainDoc, e.BUILTIN_PROFILES['generic-cn']!)
    expect(res.promotedCount).toBe(0)
    expect(res.doc).toBe(plainDoc)
    expect(w.state.get().asks.filter((a) => a.id.startsWith('struct-'))).toEqual([])
  })
})

describe('[5] wordcheck.ts 图表顺序核对 + 段首加粗接排审计 + honest.ts 对接', () => {
  it('judgeParagraphStyles 准确判定 Word 中图注在图题上方（fail）与表题/表注相对表格顺序', () => {
    const bodyXml = [
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第三章 实证分析</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>表 3.1 样本行业分布情况</w:t></w:r></w:p>',
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>行业</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>样本数</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
      '<w:p><w:r><w:t>资料来源：公开数据库手工整理。</w:t></w:r></w:p>',
      '<w:p><w:r><w:t></w:t></w:r></w:p>',
      // 故意把图的资料来源排在 图 3.1 上方
      '<w:p><w:r><w:t>资料来源：课题组绘制。</w:t></w:r></w:p>',
      '<w:p><w:r><w:t>图 3.1 数字化治理机制示意图</w:t></w:r></w:p>',
    ].join('')

    const dir = mkTmp('wordcheck-order')
    const docxPath = path.join(dir, 'order.docx')
    fs.writeFileSync(docxPath, buildSyntheticDocx(bodyXml))
    const fmt = e.docxFormat(docxPath)

    const items: FormatItem[] = [
      { id: 'figure-note.position', part: '图注', prop: '位置', say: '资料来源置于图名下方', value: '图名之下', unit: '无', source: { kind: 'spec', ref: { clause: '[6]', quote: '置于图名下方' } } },
      { id: 'table-caption.position', part: '表题', prop: '位置', say: '表名置于表上方', value: '表上方', unit: '无', source: { kind: 'spec', ref: { clause: '[5]', quote: '表名置于表上方' } } },
      { id: 'table-note.position', part: '表注', prop: '位置', say: '表注置于表下方', value: '表下方', unit: '无', source: { kind: 'spec', ref: { clause: '[5]', quote: '表注置于表下方' } } },
    ]

    const { verdicts } = judgeParagraphStyles(e, items, fmt)
    const figNoteV = verdicts.get('figure-note.position')!
    expect(figNoteV.status).toBe('fail')
    expect(figNoteV.why).toMatch(/第\d+段图注位于第\d+段图题上方，不合「资料来源置于图名下方」/)
    expect(verdicts.get('table-caption.position')?.status).toBe('pass')
    expect(verdicts.get('table-note.position')?.status).toBe('pass')

    // 若规范要求图注在图名之上，则同一份文档判 pass
    const aboveItems: FormatItem[] = [
      { id: 'figure-note.position', part: '图注', prop: '位置', say: '资料来源置于图名之上', value: '图名之上', unit: '无', source: { kind: 'sample', measured: '范文' } },
    ]
    expect(judgeParagraphStyles(e, aboveItems, fmt).verdicts.get('figure-note.position')?.status).toBe('pass')
  })

  it('checkWord 对含连续段首加粗接排的 .docx 产出 run-in-heading pageIssue 并进入 honest.review', async () => {
    const bodyXml = [
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第四章 机制检验</w:t></w:r></w:p>',
      '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>4.1 渠道分析</w:t></w:r></w:p>',
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>信息透明：</w:t></w:r><w:r><w:t>数字化工具能够显著降低组织层级间的信息不对称程度，提升监督效率。</w:t></w:r></w:p>',
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>流程协同：</w:t></w:r><w:r><w:t>跨部门业务线上留痕有助于压缩审批周期并强化事前预警能力。</w:t></w:r></w:p>',
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>激励约束：</w:t></w:r><w:r><w:t>量化考核指标与过程控制挂钩后可有效抑制执行偏差。</w:t></w:r></w:p>',
    ].join('')

    const dir = mkTmp('wordcheck-runhead')
    const docxPath = path.join(dir, 'runhead-check.docx')
    fs.writeFileSync(docxPath, buildSyntheticDocx(bodyXml))

    const directIssue = auditWordRunInHeadings(e, docxPath)
    expect(directIssue).toMatchObject({
      kind: 'run-in-heading',
      part: '四级标题',
      prop: '编号格式',
    })
    expect(directIssue?.message).toContain('3处以加粗短词同行接排起段')

    const w = makeWork('cw-runhead', 'check', {
      async run(_round, tasks) {
        return {
          results: tasks.map(() => ({ items: [], summary: 'ok' })),
          stopReason: 'completed',
          runs: [],
          ms: 1,
        }
      },
    })
    const profile: Profile = {
      ...structuredClone(e.BUILTIN_PROFILES['generic-cn']!),
      items: [
        ...structuredClone(genericItems),
        {
          id: 'h4.numbering',
          part: '四级标题',
          prop: '编号格式',
          say: '四级标题用1.1.1.1编号',
          value: '1.1.1.1',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '[3]', quote: '1.1.1.1' } },
        },
      ],
    }
    fs.mkdirSync(w.dir, { recursive: true })
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(profile))

    await checkWord(w, { path: docxPath, name: '合成检查稿.docx' }, { prepared: true })
    const report = (await load<CheckReport>(w, FILES.check))!
    expect(report.pageIssues?.some((pi) => pi.kind === 'run-in-heading')).toBe(true)

    const honest = (await honestOf(w, { checkOnly: true }))!
    expect(honest.review.some((r) => r.why.includes('以加粗短词同行接排起段'))).toBe(true)

    // 验证 pageIssueGate：即使某条 四级标题/编号格式 报了 pass，也会被 run-in-heading 拦截进 honest.review
    const gatedHonest = classify({
      profile,
      checkOnly: true,
      report: {
        ...report,
        items: report.items.map((it) => (it.id === 'h4.numbering' ? { ...it, status: 'pass' as const } : it)),
      },
    })
    expect(gatedHonest.passIds).not.toContain('h4.numbering')
    expect(gatedHonest.review.some((r) => r.id === 'h4.numbering' && r.why.includes('以加粗短词同行接排起段'))).toBe(true)
  })
})

describe('[6] useredit.ts 支持图表相对位置与口语别名修改', () => {
  it('支持用“图的资料来源”+“位置”+“图名之上”/“图名之下”修改并同步推导最新 order 量法，还支持表注与引用标注别名', async () => {
    const base = structuredClone(e.BUILTIN_PROFILES['generic-cn']!)
    expect(resolveTargetItem(base.items, { part: '图的资料来源', prop: '位置', value: '图名之上' })?.id).toBe('figure-note.position')
    expect(resolveTargetItem(base.items, { part: '图片资料来源', prop: '位置', value: '图名之下' })?.id).toBe('figure-note.position')
    expect(resolveTargetItem(base.items, { part: '表的资料来源', prop: '位置', value: '表下方' })?.part).toBe('表注')
    expect(resolveTargetItem(base.items, { part: '引用标注', prop: '位置', value: '上标' })?.id).toBe('cite.position')

    // 预设一个旧的 check，确认修改后旧 check 被清除以便引擎 resolveCheck 推导最新 order 量法
    const withStaleCheck: Profile = {
      ...base,
      items: base.items.map((it) =>
        it.id === 'figure-note.position'
          ? { ...it, check: { metric: 'order', of: '图注', relation: 'below', anchor: '图题' } as never }
          : it,
      ),
    }

    const dir = mkTmp('useredit-pos')
    const r1 = await recordUserEdits(e, dir, withStaleCheck, [{ part: '图的资料来源', prop: '位置', value: '图名之上' }])
    expect(r1.ok).toBe(true)
    if (r1.ok) {
      const item1 = r1.profile.items.find((x) => x.id === 'figure-note.position')!
      expect(item1.value).toBe('图名之上')
      expect(item1.unit).toBe('无')
      expect(item1.source.kind).toBe('user')
      expect(item1.check).toBeUndefined()
      expect(e.resolveFigurePlacement(r1.profile)).toEqual({ captionAbove: false, notesBeforeCaption: true })
      expect(e.resolveCheck(item1, r1.profile).check).toEqual({ metric: 'order', of: '图注', relation: 'above', anchor: '图题' })
    }

    const r2 = await recordUserEdits(e, dir, withStaleCheck, [
      { part: '图的资料来源', prop: '位置', value: '图名之下' },
      { part: '表的资料来源', prop: '位置', value: '表下方' },
      { part: '引用标注', prop: '位置', value: '上标' },
    ])
    expect(r2.ok).toBe(true)
    if (r2.ok) {
      const item2 = r2.profile.items.find((x) => x.id === 'figure-note.position')!
      expect(item2.value).toBe('图名之下')
      expect(e.resolveFigurePlacement(r2.profile)).toEqual({ captionAbove: false, notesBeforeCaption: false })
      expect(e.resolveCheck(item2, r2.profile).check).toEqual({ metric: 'order', of: '图注', relation: 'below', anchor: '图题' })
      expect(r2.profile.items.find((x) => x.part === '表注' && x.prop === '位置')?.value).toBe('表下方')
      expect(r2.profile.items.find((x) => x.id === 'cite.position')?.value).toBe('super')
    }

    // 非法输入给出清晰中文提示
    const figNoteTarget = base.items.find((x) => x.id === 'figure-note.position')!
    const bad = parseUserFormatValue(e, figNoteTarget, '随便放哪儿')
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('图注位置请填：图名之下 或 图名之上')
  })
})
