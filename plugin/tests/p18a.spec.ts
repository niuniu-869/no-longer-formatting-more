import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { resolveSessionDownload } from '../src/download.ts'
import { type Engine, engine, type FormatItem, type Profile } from '../src/engine.ts'
import { cleanOptionSay, conflictAsk, dedupeAsks, measureSample, mergeAndCheckWithDefaults, specSampleDiffer, toItem, unsureAsk } from '../src/formatting.ts'
import { normalizeWording } from '../src/normalize.ts'
import { preflight } from '../src/preflight.ts'
import { initialState } from '../src/rounds.ts'
import { checkOnly, checkWord, decide, FILES, labelParts, loopStopReason, prepare, readPaper, typesetLoop, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import { applyUserEditsToProfile, type SavedUserEdit } from '../src/useredit.ts'
import { judgeParagraphStyles } from '../src/wordcheck.ts'
import { MAX_LOOP_ROUNDS, MAX_TOOL_CALL_MS, STEP_BUDGET_MS } from '../src/workflow.ts'

const FONTS = process.env.NLFM_FONTS
const SAMPLE_DOCX = path.resolve(import.meta.dirname, '../../engine/fixtures/sample/sample.docx')

let e: Engine
beforeAll(async () => {
  e = await engine()
})

const tmpDirs: string[] = []
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})
function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `nlfm-p18a-plg-${prefix}-`))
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
    ...(FONTS ? { fonts: FONTS } : {}),
    state: { get: () => state, apply: (patch) => (state = applyPatch(state, patch, state.rev + 1)) },
    fanout: fanout ?? { async run() { return { results: [], stopReason: 'completed', runs: [], ms: 0 } } },
    url: (file) => `api/nlfm/file?session=${name}&name=${file}`,
  }
}

/** 构造最小无压缩ZIP（用于合成测试用.docx）。 */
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
  const cdSize = centrals.reduce((s, b) => s + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, ...centrals, eocd]))
}

function buildTestDocx(opts: { stylesXml: string; bodyXml: string }): Uint8Array {
  return makeZip([
    {
      name: '[Content_Types].xml',
      content:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '</Types>',
    },
    {
      name: '_rels/.rels',
      content:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
        '</Relationships>',
    },
    {
      name: 'word/_rels/document.xml.rels',
      content:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>',
    },
    { name: 'word/styles.xml', content: opts.stylesXml },
    {
      name: 'word/document.xml',
      content:
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        opts.bodyXml +
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>' +
        '</w:body></w:document>',
    },
  ])
}

describe('P18a [1C] preflight 前6页固定页叠字硬护栏', () => {
  it.skipIf(!FONTS)('第1页固定页存在2对以上横向与纵向严重重叠文字行时立即报 typeset overlap 错误，正常左右分栏不误报', async () => {
    const profile = structuredClone(e.BUILTIN_PROFILES['generic-cn']!)
    const fonts = e.fontTableFromDir(FONTS!)

    // 构造自定义封面页（引擎固定页按10倍像素排版后缩回A4，10px=1pt），让两组文字叠在同一位置（模拟封面与声明叠印在第1页）
    const badProfile: Profile = {
      ...profile,
      pages: {
        cover:
          '<div style="position:relative;width:5000px;height:7000px">' +
          '<div style="position:absolute;top:1400px;left:900px;font-size:160px">硕士学位论文封面主标题文字内容</div>' +
          '<div style="position:absolute;top:1440px;left:920px;font-size:160px">学位论文独创性声明重叠标题文字</div>' +
          '<div style="position:absolute;top:2200px;left:900px;font-size:120px">申请人姓名：张小明　指导教师：李四教授</div>' +
          '<div style="position:absolute;top:2230px;left:920px;font-size:120px">本人郑重声明所呈交的学位论文是独立完成的成果</div>' +
          '</div>',
      },
    }
    const doc = {
      version: 1 as const,
      meta: { title: '测试叠字检测' },
      parts: [
        {
          id: 'cov',
          kind: 'cover' as const,
          blocks: [{ id: 'cb1', kind: 'paragraph' as const, role: 'cover' as const, content: [{ t: 'text' as const, text: '封面' }] }],
          footnotes: [],
        },
        {
          id: 'ch1',
          kind: 'chapter' as const,
          blocks: [
            { id: 'h1', kind: 'heading' as const, level: 1 as const, label: '第一章', content: [{ t: 'text' as const, text: '绪论' }] },
            { id: 'p1', kind: 'paragraph' as const, role: 'body' as const, content: [{ t: 'text' as const, text: '正文内容。' }] },
          ],
          footnotes: [],
        },
      ],
    }
    const dir = mkTmp('overlap')
    const badRes = await e.typeset(doc, badProfile, { fonts, workDir: dir })
    const badPf = await preflight(e, {
      pdf: badRes.pdf,
      map: badRes.map,
      doc,
      profile: badProfile,
      pageTable: badRes.pageTable,
    })
    expect(badPf.ok).toBe(false)
    expect(badPf.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          check: 'overlap',
          where: 'pdf',
          page: 1,
          owner: 'typeset',
          what: '第1页文字发生严重重叠，请检查封面与声明分页',
        }),
      ]),
    )

    // 正常同一基线左右两栏（横向不重叠）不报重叠
    const okProfile: Profile = {
      ...profile,
      pages: {
        cover:
          '<div style="position:relative;width:5500px;height:7000px">' +
          '<div style="position:absolute;top:1000px;left:750px;font-size:120px">分类号：TP391</div>' +
          '<div style="position:absolute;top:1000px;left:3800px;font-size:120px">单位代码：10999</div>' +
          '<div style="position:absolute;top:2400px;left:1200px;font-size:180px">正常分页封面题目文字内容</div>' +
          '</div>',
      },
    }
    const okRes = await e.typeset(doc, okProfile, { fonts, workDir: dir })
    const okPf = await preflight(e, {
      pdf: okRes.pdf,
      map: okRes.map,
      doc,
      profile: okProfile,
      pageTable: okRes.pageTable,
    })
    expect(okPf.issues.filter((x) => x.check === 'overlap')).toEqual([])
  })
})

describe('P18a [2] labelParts 题目兜底提取与 coverTitle 返回（C-02 / G-17）', () => {
  it('认结构子agent未返回title时，labelParts从原稿封面块兜底提取完整主副标题且绝不用文件名代替', async () => {
    const raw = e.ingestFile(SAMPLE_DOCX, {}).blocks
    const rules = e.labelBlocks(raw)
    const provisionalLabels = Object.fromEntries(
      raw.map((b) => [b.id, rules.sure[b.id] ?? rules.pending.find((p) => p.id === b.id)?.candidates[0] ?? 'body']),
    )
    const w = makeWork('label-fallback-title', 'auto', {
      async run(_round, tasks) {
        return {
          results: tasks.map((t) => {
            // 从prompt里找出本段包含的块id，全部返回角色但故意不填 title（模拟子agent漏填title）
            const ids = [...t.prompt.matchAll(/\b(b\d+)\b/g)].map((m) => m[1]!)
            const uniq = [...new Set(ids)].filter((id) => id in provisionalLabels)
            return {
              labels: uniq.map((id) => ({ id, role: provisionalLabels[id] })),
              title: '',
            }
          }),
          stopReason: 'completed',
          runs: [],
          ms: 1,
        }
      },
    })
    await readPaper(w, { path: SAMPLE_DOCX, name: 'upload_9981.docx' })
    const res = await labelParts(w)
    expect(res.title).toBe('从封面认出了论文题目')
    const saved = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.labels), 'utf8')) as { title: string; titleFrom: string }
    expect(saved.title).toBe('城市社区图书馆借阅服务效率研究——基于多分馆运营数据的案例分析')
    expect(saved.title).not.toContain('upload_9981')
    expect(saved.titleFrom).toBe('agent')
  })
})

describe('P18a [3.1] measureSample 过滤高于页眉基线与贯通纸边的装饰框线', () => {
  it('排除x0<25或top<=baseline的页框/水印线，只保留页眉字下方的真实页眉横线', () => {
    const makePage = (rules: { top: number; x0: number; x1: number; thickness: number }[]) => ({
      page: 1,
      width: 595.28,
      height: 841.89,
      images: [],
      rules: rules.map((r) => ({ ...r, how: 'stroke' as const })),
      lines: [
        {
          page: 1,
          baseline: 67.3,
          x0: 220,
          x1: 375,
          size: 10.5,
          font: 'SimSun',
          bold: false,
          text: '示例理工大学硕士学位论文',
          runs: [{ text: '示例理工大学硕士学位论文', baseline: 67.3, x0: 220, x1: 375, size: 10.5, font: 'SimSun', bold: false, italic: false }],
        },
        {
          page: 1,
          baseline: 100,
          x0: 90,
          x1: 505,
          size: 12,
          font: 'SimSun',
          bold: false,
          text: '这是一行用于确定版心左右边界的正文内容文字，长度足够。',
          runs: [{ text: '这是一行用于确定版心左右边界的正文内容文字，长度足够。', baseline: 100, x0: 90, x1: 505, size: 12, font: 'SimSun', bold: false, italic: false }],
        },
        {
          page: 1,
          baseline: 123.4,
          x0: 90,
          x1: 480,
          size: 12,
          font: 'SimSun',
          bold: false,
          text: '这是同一段正文的续行文字。',
          runs: [{ text: '这是同一段正文的续行文字。', baseline: 123.4, x0: 90, x1: 480, size: 12, font: 'SimSun', bold: false, italic: false }],
        },
      ],
    })
    const labeled = (p: ReturnType<typeof makePage>) => [
      {
        page: 1,
        lines: [
          { ...p.lines[0]!, line: p.lines[0]!, part: '页眉' as const, furniture: true },
          { ...p.lines[1]!, line: p.lines[1]!, part: '正文' as const, furniture: false },
          { ...p.lines[2]!, line: p.lines[2]!, part: '正文' as const, furniture: false },
        ],
      },
    ]
    const flow = [
      { id: 'h', part: '页眉', segments: [{ page: 1, baselines: [67.3], x0: 220, x1: 375 }] },
      { id: 'b', part: '正文', segments: [{ page: 1, baselines: [100, 123.4], x0: 90, x1: 505 }] },
    ]

    // 只有贯通纸边、高于页眉基线的去水印线（top=55.5, x0=5, x1=590）→ 不采纳为页眉线
    const pBad = makePage([{ top: 55.5, x0: 5, x1: 590, thickness: 0.8 }])
    const sBad = measureSample(e, [pBad], labeled(pBad) as never, flow)
    expect(sBad.rules?.header).toBeUndefined()

    // 同时存在顶部框线与页眉字下方的真实页眉线（top=71.2, x0=90, x1=505）→ 准确取真实页眉线
    const pMixed = makePage([
      { top: 55.5, x0: 5, x1: 590, thickness: 0.8 },
      { top: 71.2, x0: 90, x1: 505, thickness: 0.6 },
    ])
    const sMixed = measureSample(e, [pMixed], labeled(pMixed) as never, flow)
    expect(sMixed.rules?.header).toMatchObject({ top: 71.2, thickness: 0.6, overhang: 0 })
  })
})

describe('P18a [4] 单次工具调用墙钟硬上限 MAX_TOOL_CALL_MS 与收敛轮数控制（G-03）', () => {
  it('MAX_TOOL_CALL_MS=16.5分钟、selftest=4分钟、MAX_LOOP_ROUNDS=2，且loop截止时间绝不越过16.5分钟', async () => {
    expect(MAX_TOOL_CALL_MS).toBe(16.5 * 60_000)
    expect(STEP_BUDGET_MS.selftest).toBe(4 * 60_000)
    expect(MAX_LOOP_ROUNDS).toBe(2)
    expect(loopStopReason({ changed: true, unresolved: 3, elapsedMs: 1000, round: 2 })).toBe('rounds')

    const seenUntil: number[] = []
    const w = makeWork('cap-check', 'check', {
      async run(_round, tasks, _hooks, opts) {
        const u = typeof opts?.until === 'function' ? opts.until() : opts?.until
        if (typeof u === 'number') seenUntil.push(u)
        return {
          results: tasks.map(() => ({ items: [], summary: 'ok' })),
          stopReason: 'completed',
          runs: [],
          ms: 1,
        }
      },
    })
    await prepare(w, { path: SAMPLE_DOCX, name: 'sample.docx' }, { profile: 'generic-cn' })
    const beforeLoop = Date.now()
    await typesetLoop(w)
    expect(seenUntil.length).toBeGreaterThan(0)
    for (const u of seenUntil) {
      expect(u - beforeLoop).toBeLessThanOrEqual(MAX_TOOL_CALL_MS + 2000)
    }
  })
})

describe('P18a [5] 只帮我查 Word 实际段落确定性核对与 PDF 可选加粗/字体规整（G-04 / G-05）', () => {
  it('judgeParagraphStyles与checkWord：子agent超时仍100%检出正文5项错误，抓出用Normal排的“（一）”四级标题，不把0段空置heading 4判pass，且段前0行=0pt判pass', async () => {
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
      '<w:pPr><w:jc w:val="left"/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>' +
      '<w:rPr><w:rFonts w:eastAsia="楷体" w:ascii="Arial" w:hAnsi="Arial"/><w:b/><w:sz w:val="21"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
      '<w:pPr><w:jc w:val="center"/><w:outlineLvl w:val="0"/></w:pPr>' +
      '<w:rPr><w:rFonts w:eastAsia="黑体" w:ascii="Times New Roman"/><w:b/><w:sz w:val="32"/></w:rPr></w:style>' +
      // 空置的 heading 4 样式：字面完全合规（黑体小四加粗），但正文里0段使用它！
      '<w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/>' +
      '<w:pPr><w:jc w:val="left"/><w:outlineLvl w:val="3"/></w:pPr>' +
      '<w:rPr><w:rFonts w:eastAsia="黑体" w:ascii="Times New Roman"/><w:b/><w:sz w:val="24"/></w:rPr></w:style>' +
      '</w:styles>'

    // 实际四级标题“（一）核心概念界定”用了Normal加直接10pt不加粗Arial
    const bodyWithBadH4 =
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 绪论</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>1.1 研究背景</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>1.1.1 现实需求</w:t></w:r></w:p>' +
      '<w:p><w:r><w:rPr><w:rFonts w:eastAsia="宋体" w:ascii="Arial"/><w:b w:val="0"/><w:sz w:val="20"/></w:rPr><w:t>（一）核心概念界定与Model说明</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>这是正文的实际段落文字，包含English与2026数字，故意设成楷体、Arial、10.5磅、加粗、左对齐、单倍行距，但段前为0磅。</w:t></w:r></w:p>'

    const dir = mkTmp('wordcheck')
    const docxPath = path.join(dir, 'bad.docx')
    fs.writeFileSync(docxPath, buildTestDocx({ stylesXml, bodyXml: bodyWithBadH4 }))

    const profile: Profile = {
      id: 'word-spec-test',
      name: '测试规范',
      version: '1',
      basis: '测试',
      items: [
        { id: 'body.font', part: '正文', prop: '字体', say: '宋体', value: '宋体', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '正文宋体' } } },
        { id: 'body.latin', part: '正文', prop: '西文字体', say: 'Times New Roman', value: 'Times New Roman', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: 'Times New Roman' } } },
        { id: 'body.size', part: '正文', prop: '字号', say: '小四号', value: '小四', unit: '字号名', source: { kind: 'spec', ref: { clause: '1', quote: '小四号' } } },
        { id: 'body.bold', part: '正文', prop: '加粗', say: '不加粗', value: false, unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '不加粗' } } },
        { id: 'body.align', part: '正文', prop: '对齐', say: '两端对齐', value: 'justify', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '两端对齐' } } },
        { id: 'body.pitch', part: '正文', prop: '行距', say: '1.5倍行距', value: 23.4, unit: '磅', source: { kind: 'spec', ref: { clause: '1', quote: '1.5倍行距' } } },
        // 档案里 value 存的是 PDF 基线距 23.4pt，而 say 写的是“段前0行” → 必须按 0pt 判 pass！
        { id: 'body.before', part: '正文', prop: '段前', pair: { from: '正文', to: '正文' }, say: '段前0行', value: 23.4, unit: '磅', source: { kind: 'spec', ref: { clause: '1', quote: '段前0行' } } },
        { id: 'h4.font', part: '四级标题', prop: '字体', say: '黑体', value: '黑体', unit: '无', source: { kind: 'spec', ref: { clause: '2', quote: '四级标题黑体' } } },
        { id: 'h4.latin', part: '四级标题', prop: '西文字体', say: 'Times New Roman', value: 'Times New Roman', unit: '无', source: { kind: 'spec', ref: { clause: '2', quote: 'Times New Roman' } } },
        { id: 'h4.size', part: '四级标题', prop: '字号', say: '小四号', value: '小四', unit: '字号名', source: { kind: 'spec', ref: { clause: '2', quote: '小四号' } } },
        { id: 'h4.bold', part: '四级标题', prop: '加粗', say: '加粗', value: true, unit: '无', source: { kind: 'spec', ref: { clause: '2', quote: '加粗' } } },
      ],
    }

    const fmt = e.docxFormat(docxPath)
    const direct = judgeParagraphStyles(e, profile.items, fmt)
    for (const id of ['body.font', 'body.latin', 'body.size', 'body.bold', 'body.align', 'body.pitch', 'h4.font', 'h4.latin', 'h4.size', 'h4.bold']) {
      expect(direct.verdicts.get(id)?.status, id).toBe('fail')
    }
    expect(direct.verdicts.get('body.before')?.status).toBe('pass')

    // 端到端 checkWord：模拟子agent全部超时未返回（同时另一个子agent谎报空置样式pass）
    const w = makeWork('cw-timeout', 'check', {
      async run(_round, tasks) {
        return {
          results: tasks.map(() => null),
          stopReason: 'timeout',
          timedOut: tasks.map((_, i) => i),
          runs: [],
          ms: 1,
        }
      },
    })
    fs.mkdirSync(w.dir, { recursive: true })
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(profile))
    const res = await checkWord(w, { path: docxPath, name: 'bad.docx' }, { prepared: true })
    const failIds = res.fails.map((f) => f.id)
    expect(failIds).toEqual(
      expect.arrayContaining(['body.font', 'body.latin', 'body.size', 'body.bold', 'body.align', 'body.pitch', 'h4.font', 'h4.size', 'h4.bold']),
    )
    const report = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.check), 'utf8')) as { items: { id: string; status: string }[] }
    expect(report.items.find((x) => x.id === 'body.before')?.status).toBe('pass')

    // 当文档正文完全没有四级标题段落、仅有空置 heading 4 样式时，绝不允许子 agent 把空置样式判成 pass
    const noH4Path = path.join(dir, 'noh4.docx')
    const bodyWithoutH4 =
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 绪论</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>正文段落内容。</w:t></w:r></w:p>'
    fs.writeFileSync(noH4Path, buildTestDocx({ stylesXml, bodyXml: bodyWithoutH4 }))
    const wEmpty = makeWork('cw-empty-h4', 'check', {
      async run(_round, tasks) {
        return {
          results: tasks.map(() => ({
            items: [{ id: 'h4.font', status: 'pass', measured: '黑体', why: '看styles里的heading 4样式' }],
            summary: 'ok',
          })),
          stopReason: 'completed',
          runs: [],
          ms: 1,
        }
      },
    })
    fs.mkdirSync(wEmpty.dir, { recursive: true })
    fs.writeFileSync(path.join(wEmpty.dir, FILES.profile), JSON.stringify(profile))
    await checkWord(wEmpty, { path: noH4Path, name: 'noh4.docx' }, { prepared: true })
    const repEmpty = JSON.parse(fs.readFileSync(path.join(wEmpty.dir, FILES.check), 'utf8')) as { items: { id: string; status: string; why?: string }[] }
    expect(repEmpty.items.find((x) => x.id === 'h4.font')?.status).toBe('unmeasured')
    expect(repEmpty.items.find((x) => x.id === 'h4.font')?.why).toContain('空置样式不算通过')
  })

  it('normalizeWording：规范明确写“可选择加粗或不加粗 / 加粗或不加粗均可”时转为“其他”，不死判其中一种为fail', () => {
    for (const say of ['可选择加粗或不加粗', '加粗或不加粗均可', '可加粗，也可不加粗']) {
      const it: FormatItem = {
        id: 'h3.bold',
        part: '三级标题',
        prop: '加粗',
        say,
        value: true,
        unit: '无',
        source: { kind: 'spec', ref: { clause: '[8]', quote: say } },
      }
      const notes = normalizeWording(e, it)
      expect(it.prop).toBe('其他')
      expect(it.check).toBeUndefined()
      expect(notes.join('')).toContain('规范允许两种做法')
    }
  })

  it.skipIf(!FONTS)('checkOnly：对含楷体_GB2312的档案同样执行tidyFontNames，自排PDF再查不报字体不符', async () => {
    const dir = mkTmp('checkonly-font')
    const base = structuredClone(e.BUILTIN_PROFILES['generic-cn']!)
    const profileWithGb: Profile = {
      ...base,
      id: 'kaiti-gb-test',
      items: base.items.map((it) =>
        it.part === '正文' && it.prop === '字体'
          ? {
              ...it,
              say: '楷体_GB2312',
              value: '楷体_GB2312',
              source: { kind: 'spec', ref: { clause: '[1]', quote: '楷体_GB2312' } },
              check: { metric: 'font', of: '正文', script: 'cjk', target: '楷体_GB2312' },
            }
          : it,
      ),
    }
    const renderProfile: Profile = {
      ...profileWithGb,
      items: profileWithGb.items.map((it) =>
        it.part === '正文' && it.prop === '字体' ? { ...it, value: '楷体', check: { metric: 'font', of: '正文', script: 'cjk', target: '楷体' } } : it,
      ),
    }
    const doc = {
      version: 1 as const,
      meta: { title: '字体规整一致性测试' },
      parts: [
        {
          id: 'ch1',
          kind: 'chapter' as const,
          blocks: [
            { id: 'h1', kind: 'heading' as const, level: 1 as const, label: '第一章', content: [{ t: 'text' as const, text: '绪论' }] },
            {
              id: 'p1',
              kind: 'paragraph' as const,
              role: 'body' as const,
              content: [{ t: 'text' as const, text: '这是一段用本机楷体排出来的正文段落，再交回只帮我查按楷体_GB2312档案核对。'.repeat(4) }],
            },
          ],
          footnotes: [],
        },
      ],
    }
    const rendered = await e.typeset(doc, renderProfile, { fonts: e.fontTableFromDir(FONTS!), workDir: dir })
    const pdfPath = path.join(dir, 'rendered.pdf')
    fs.writeFileSync(pdfPath, rendered.pdf)

    const w = makeWork('co-kaiti', 'check')
    fs.mkdirSync(w.dir, { recursive: true })
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(profileWithGb))
    fs.writeFileSync(path.join(w.dir, FILES.input), rendered.pdf)
    const res = await checkOnly(w, { path: pdfPath, name: 'rendered.pdf' }, { prepared: true })
    expect(res.fails.some((f) => f.part === '正文' && f.say.includes('楷体'))).toBe(false)
    const checkJson = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.check), 'utf8')) as { items: { part: string; prop: string; status: string }[] }
    expect(checkJson.items.find((x) => x.part === '正文' && x.prop === '字体')?.status).toBe('pass')
  })
})

describe('P18a [6] useredit 修改正文字号保留上下边距 spec 出处（G-10.3）', () => {
  it('修改正文/字号重算关联基线时，原本source.kind=spec的上下边距保留spec出处与原始说法', () => {
    const base = structuredClone(e.BUILTIN_PROFILES['generic-cn']!)
    const profile: Profile = {
      ...base,
      items: base.items.map((it) => {
        if (it.part === '页边距' && it.prop === '上边距') {
          return {
            ...it,
            say: '上边距3厘米',
            value: 99.06,
            unit: '磅',
            source: { kind: 'spec', ref: { clause: '[2]', quote: '上边距3厘米，下边距2.8厘米' } },
          }
        }
        if (it.part === '页边距' && it.prop === '下边距') {
          return {
            ...it,
            say: '下边距2.8厘米',
            value: 735.1,
            unit: '磅',
            source: { kind: 'spec', ref: { clause: '[2]', quote: '上边距3厘米，下边距2.8厘米' } },
          }
        }
        return it
      }),
    }
    const edits: SavedUserEdit[] = [
      {
        id: 'body.size',
        part: '正文',
        prop: '字号',
        raw: '五号',
        say: '五号',
        value: '五号',
        unit: '字号名',
        updatedAt: Date.now(),
      },
    ]
    const updated = applyUserEditsToProfile(e, profile, edits)
    const top = updated.items.find((x) => x.part === '页边距' && x.prop === '上边距')!
    const bottom = updated.items.find((x) => x.part === '页边距' && x.prop === '下边距')!
    const bodySize = updated.items.find((x) => x.part === '正文' && x.prop === '字号')!
    expect(bodySize.source.kind).toBe('user')
    expect(top.source).toEqual({ kind: 'spec', ref: { clause: '[2]', quote: '上边距3厘米，下边距2.8厘米' } })
    expect(bottom.source).toEqual({ kind: 'spec', ref: { clause: '[2]', quote: '上边距3厘米，下边距2.8厘米' } })
    expect(top.say).toBe('上边距3厘米')
    expect(bottom.say).toBe('下边距2.8厘米')
    // 3cm = 85.04pt，加上五号字1.5倍行距首行基线偏移后应明显大于2.5cm默认（80pt左右）
    expect(Number(top.value)).toBeGreaterThan(92)
  })
})

describe('P18a [7] 分歧卡字体别名去重、重复体制二选一合并与残缺引号清理（G-12）', () => {
  it('楷体_GB2312 vs 楷体、仿宋_GB2312 vs 仿宋直接归一不产生conflict或unsure提问', () => {
    const { conflict } = toItem({
      id: 'quote.font',
      part: '正文',
      prop: '字体',
      level: 0,
      pairFrom: '',
      pairTo: '',
      say: '楷体_GB2312',
      value: '楷体_GB2312',
      valueType: 'string',
      unit: '无',
      source: 'spec',
      clause: '[3]',
      quote: '采用楷体_GB2312或楷体',
      measured: '',
      why: '',
      sampleValue: '楷体',
      unsure: '规范写了楷体_GB2312',
      altSay: '楷体',
      altValue: '楷体',
      altUnit: '无',
      altQuote: '采用楷体_GB2312或楷体',
    })
    expect(conflict).toBeUndefined()

    const specIt: FormatItem = {
      id: 'body.font',
      part: '正文',
      prop: '字体',
      say: '仿宋_GB2312',
      value: '仿宋_GB2312',
      unit: '无',
      source: { kind: 'spec', ref: { clause: '[1]', quote: '仿宋_GB2312' } },
    }
    const sampleIt: FormatItem = {
      id: 'body.font',
      part: '正文',
      prop: '字体',
      say: '仿宋',
      value: '仿宋',
      unit: '无',
      source: { kind: 'sample', measured: '范文仿宋' },
    }
    expect(specSampleDiffer(e, specIt, sampleIt)).toBe(false)

    const merged = mergeAndCheckWithDefaults(
      e,
      new Map([
        [
          'page',
          [
            {
              id: 'page.font',
              part: '正文',
              prop: '字体',
              level: 0,
              pairFrom: '',
              pairTo: '',
              say: '楷体_GB2312',
              value: '楷体_GB2312',
              valueType: 'string',
              unit: '无',
              source: 'spec',
              clause: '[3]',
              quote: '正文采用楷体_GB2312或楷体排印',
              measured: '',
              why: '',
              sampleValue: '楷体',
              unsure: '写了两名',
              altSay: '楷体',
              altValue: '楷体',
              altUnit: '无',
              altQuote: '正文采用楷体_GB2312或楷体排印',
            },
          ],
        ],
      ]),
      '正文采用楷体_GB2312或楷体排印',
    )
    expect(merged.conflicts).toHaveLength(0)
    expect(merged.unsure.filter((u) => u.alt)).toHaveLength(0)
  })

  it('cleanOptionSay保留成对内引号、清除截断残留的半边未闭合引号，dedupeAsks将多张重复体制卡合并为1张并关联items', () => {
    expect(cleanOptionSay('采用“顺序编码”制')).toBe('“顺序编码”制')
    expect(cleanOptionSay('采用“顺序编码制')).toBe('顺序编码制')
    expect(cleanOptionSay('著者-出版年制”')).toBe('著者-出版年制')
    expect(cleanOptionSay('"顺序编码制')).toBe('顺序编码制')
    expect(cleanOptionSay('「模式一')).toBe('模式一')

    const rawAsks = Array.from({ length: 12 }, (_, idx) =>
      unsureAsk({
        id: `refs.cite-${idx + 1}`,
        part: idx % 2 === 0 ? '参考文献' : '引用标注',
        prop: '其他',
        value: '顺序编码制',
        unit: '无',
        say: '采用“顺序编码制',
        why: '规范同时给出了两种参考文献著录体制',
        clause: `[${20 + idx}]`,
        quote: '参考文献可采用顺序编码制或著者-出版年制',
        alt: { say: '著者-出版年制”', value: '著者-出版年制', unit: '无', quote: '参考文献可采用顺序编码制或著者-出版年制' },
      }),
    )
    const deduped = dedupeAsks(rawAsks)
    expect(deduped).toHaveLength(1)
    expect(deduped[0]!.items).toHaveLength(12)
    expect(deduped[0]!.options[0]!.label).toBe('按「顺序编码制」')
    expect(deduped[0]!.options[1]!.label).toBe('按「著者-出版年制」')
    expect(deduped[0]!.detail).toContain('共12项关联格式设置')

    // 模式一 vs 模式二同样合并，且与顺序编码制互不误合
    const modeAsks = [1, 2, 3].map((n) =>
      unsureAsk({
        id: `heading.mode-${n}`,
        part: '一级标题',
        prop: '编号格式',
        value: '第一章',
        unit: '无',
        say: '模式一',
        why: '规范提供两种章节编号模式',
        clause: '[5]',
        quote: '章节编号可选模式一或模式二',
        alt: { say: '模式二', value: '1', unit: '无', quote: '章节编号可选模式一或模式二' },
      }),
    )
    const combined = dedupeAsks([...rawAsks, ...modeAsks, conflictAsk({ id: 'body.size', part: '正文', say: '小四号', spec: '小四', sample: '五号', clause: '[1]', quote: '小四号' })])
    expect(combined).toHaveLength(3)
  })
})

describe('P18a [8] 下载复核清单与检查报告输出清晰中文 Markdown 并保留磁盘 JSON（G-13.3）', () => {
  it('file=honest与file=check返回易读中文Markdown（无中英数空格、无底层术语），磁盘honest.json/check.json原样保留且兼容format=json', async () => {
    const sDir = mkTmp('dl-md')
    const honestRaw = JSON.stringify(
      {
        pass: 42,
        default: 8,
        line: '按规范或模板核对通过 42 项；规范没写、按通行做法排 8 项；需要你复核 2 项',
        review: [
          {
            id: 'abs.words',
            part: '中文摘要',
            prop: '字数',
            say: '中文摘要：字数 500 字左右',
            why: '没有对照表时按字数规则提示人工核对',
            pages: [3, 4],
            from: 'spec',
            clause: '第 6 条',
            quote: '中文摘要字数一般为 500 字左右',
          },
        ],
      },
      null,
      2,
    )
    const checkRaw = JSON.stringify(
      {
        profile: 'from-spec',
        pages: 26,
        summary: { pass: 50, fail: 1, unmeasured: 2 },
        items: [
          {
            id: 'body.pitch',
            part: '正文',
            prop: '行距',
            say: '1.5 倍行距',
            status: 'fail',
            target: 23.4,
            measured: 18,
            why: '12 处里有 4 处不符，偏差最大的一处在第 7 页',
            where: [{ page: 7, y: 220 }],
          },
          {
            id: 'toc.leader',
            part: '目录',
            prop: '其他',
            say: '标题与页码之间用引导点连接',
            status: 'unmeasured',
            why: '内容性的规则，检查器量不出来，要人看',
          },
          {
            id: 'body.font',
            part: '正文',
            prop: '字体',
            say: '宋体',
            status: 'pass',
          },
        ],
      },
      null,
      2,
    )
    fs.writeFileSync(path.join(sDir, 'honest.json'), honestRaw)
    fs.writeFileSync(path.join(sDir, 'check.json'), checkRaw)

    const dlHonest = await resolveSessionDownload({
      sessionDir: sDir,
      sessionId: 'sess_p18a_1',
      file: 'honest',
      paperName: '毕业论文定稿.docx',
    })
    expect(dlHonest.ok).toBe(true)
    if (dlHonest.ok) {
      expect(dlHonest.downloadName).toBe('毕业论文定稿（需要你复核）.md')
      expect(dlHonest.contentType).toBe('text/markdown; charset=utf-8')
      expect(dlHonest.body).toContain('# 毕业论文定稿·需要你复核的事项')
      expect(dlHonest.body).toContain('按规范或模板核对通过：42项')
      expect(dlHonest.body).toContain('第3、4页')
      expect(dlHonest.body).not.toContain('对照表')
      expect(dlHonest.body).not.toMatch(/[\u4e00-\u9fff] [A-Za-z0-9]|[A-Za-z0-9] [\u4e00-\u9fff]/)
    }

    const dlCheck = await resolveSessionDownload({
      sessionDir: sDir,
      sessionId: 'sess_p18a_1',
      file: 'check',
      paperName: '毕业论文定稿.docx',
    })
    expect(dlCheck.ok).toBe(true)
    if (dlCheck.ok) {
      expect(dlCheck.downloadName).toBe('毕业论文定稿（检查报告）.md')
      expect(dlCheck.contentType).toBe('text/markdown; charset=utf-8')
      expect(dlCheck.body).toContain('# 毕业论文定稿·格式检查报告')
      expect(dlCheck.body).toContain('共26页')
      expect(dlCheck.body).toContain('发现不符：1项')
      expect(dlCheck.body).toContain('第7页')
      expect(dlCheck.body).not.toMatch(/[\u4e00-\u9fff] [A-Za-z0-9]|[A-Za-z0-9] [\u4e00-\u9fff]/)
    }

    // 兼容 ?format=json 且磁盘原 JSON 字节未变
    const dlJson = await resolveSessionDownload({
      sessionDir: sDir,
      sessionId: 'sess_p18a_1',
      file: 'honest',
      paperName: '毕业论文定稿.docx',
      format: 'json',
    })
    expect(dlJson.ok).toBe(true)
    if (dlJson.ok) {
      expect(dlJson.downloadName).toBe('毕业论文定稿（需要你复核）.json')
      expect(dlJson.contentType).toBe('application/json; charset=utf-8')
      expect(dlJson.body).toBeUndefined()
    }
    expect(fs.readFileSync(path.join(sDir, 'honest.json'), 'utf8')).toBe(honestRaw)
    expect(fs.readFileSync(path.join(sDir, 'check.json'), 'utf8')).toBe(checkRaw)
  })
})
