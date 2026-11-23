import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sanitizeCustomCssUnits } from '../src/cssfonts.ts'
import { renderCheckMarkdown, renderHonestMarkdown, resolveSessionDownload } from '../src/download.ts'
import { type CheckReport, type Doc, type Engine, engine, type FormatItem, type Profile } from '../src/engine.ts'
import { type Flat, mergeAndCheckWithDefaults } from '../src/formatting.ts'
import { toHonestSummary } from '../src/index.ts'
import { canonicalPlace } from '../src/normalize.ts'
import { captionNumber, preflight } from '../src/preflight.ts'
import { initialState } from '../src/rounds.ts'
import { formatCheckSummaryLine, summarizeCheckCounts } from '../src/shared.ts'
import { checkOnly, deliver, FILES, honestOf, prepare, summaryLine, typesetLoop, withCustom, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import { applyUserEditsToProfile, recordUserEdits, resolveTargetItem, type SavedUserEdit } from '../src/useredit.ts'
import { judgeParagraphStyles } from '../src/wordcheck.ts'
import { wordToBaselines } from '../src/wordspec.ts'
import { answerFanout } from './fake-fanout.ts'

const FONTS = process.env.NLFM_FONTS
const SAMPLE_DIR = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
const SAMPLE_DOCX = path.join(SAMPLE_DIR, 'sample.docx')

let e: Engine
let genericItems: FormatItem[]
beforeAll(async () => {
  e = await engine()
  genericItems = e.BUILTIN_PROFILES['generic-cn']!.items as FormatItem[]
})

const tmpDirs: string[] = []
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})
function mkTmp(prefix: string): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `nlfm-p19a-plg-${prefix}-`))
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

function handPdf(contentStream: string): Uint8Array {
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(contentStream)} >>\nstream\n${contentStream}\nendstream`,
  ]
  let s = '%PDF-1.4\n'
  const offsets: number[] = []
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(s))
    s += `${i + 1} 0 obj\n${o}\nendobj\n`
  })
  const xref = Buffer.byteLength(s)
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new Uint8Array(Buffer.from(s, 'latin1'))
}

const makeFlat = (o: Partial<Flat>): Flat => ({
  id: 'tbl.x',
  part: '表格',
  prop: '字号',
  level: 0,
  pairFrom: '',
  pairTo: '',
  say: '小五号',
  value: '小五',
  valueType: 'string',
  unit: '字号名',
  source: 'spec',
  clause: '[4]',
  quote: '表格文字采用小五号宋体',
  measured: '',
  why: '',
  sampleValue: '',
  ...o,
})

describe('P19a [1] G-03 表格 vs 表内文字归一与用户编辑命中修复', () => {
  it('canonicalPlace 将 表格 的字体/西文字体/字号/行距（非单位行说明）归一到 表内文字，合并后覆盖通用默认五号', () => {
    expect(canonicalPlace({ part: '表格', prop: '字号', say: '表格采用小五号字' })).toMatchObject({
      part: '表内文字',
      prop: '字号',
    })
    expect(canonicalPlace({ part: '表格', prop: '字体', slot: 'cells', say: '表格宋体' })).toMatchObject({
      part: '表内文字',
      prop: '字体',
    })
    expect(canonicalPlace({ part: '表格', prop: '西文字体', slot: 'td', say: 'Times New Roman' })).toMatchObject({
      part: '表内文字',
      prop: '西文字体',
    })
    expect(canonicalPlace({ part: '表格', prop: '行距', say: '单倍行距' })).toMatchObject({
      part: '表内文字',
      prop: '行距',
    })
    // 明确写“单位”的不挪动，留在 表格（表上方单位行）
    expect(canonicalPlace({ part: '表格', prop: '字号', say: '表上方计量单位用小五号' })).toBeUndefined()

    const specText = '[4] 表格文字采用小五号宋体，单倍行距。'
    const merged = mergeAndCheckWithDefaults(
      e,
      new Map([
        [
          'figure',
          [
            makeFlat({ id: 'table.size', part: '表格', prop: '字号', say: '小五号', value: '小五', unit: '字号名', quote: '表格文字采用小五号宋体' }),
            makeFlat({ id: 'table.font', part: '表格', prop: '字体', say: '宋体', value: '宋体', unit: '无', quote: '表格文字采用小五号宋体' }),
          ],
        ],
      ]),
      specText,
      { defaults: genericItems },
    )
    const cellSize = merged.profile.items.find((x) => x.part === '表内文字' && x.prop === '字号' && !x.slot)!
    expect(cellSize.value).toBe('小五')
    expect(cellSize.source.kind).toBe('spec')
  })

  it('useredit.ts 将 表内文字 与 表格+字号/字体/西文字体/行距 均优先定位到 表内文字 主项', async () => {
    const generic = e.BUILTIN_PROFILES['generic-cn']!
    expect(resolveTargetItem(generic.items, { part: '表内文字', prop: '字号', value: '小五' })?.part).toBe('表内文字')
    expect(resolveTargetItem(generic.items, { part: '表格', prop: '字号', value: '小五' })?.part).toBe('表内文字')
    expect(resolveTargetItem(generic.items, { part: '表格', prop: '字体', value: '楷体' })?.part).toBe('表内文字')
    expect(resolveTargetItem(generic.items, { part: '表格', prop: '西文字体', value: 'Arial' })?.part).toBe('表内文字')

    const dir = mkTmp('useredit-table')
    const res = await recordUserEdits(e, dir, generic, [{ part: '表格', prop: '字号', value: '小五' }])
    expect(res.ok).toBe(true)
    if (res.ok) {
      const cellSize = res.profile.items.find((x) => x.part === '表内文字' && x.prop === '字号' && !x.slot)!
      expect(cellSize.value).toBe('小五')
      expect(cellSize.source.kind).toBe('user')
    }
  })
})

describe('P19a [2] G-04 自定义 CSS 10x 缩放换算、微缩字号拦截与 preflight <4.5pt 检出', () => {
  it('sanitizeCustomCssUnits 精确换算 pt/mm/cm 为 10x px，修 [5,48]px 为 *10 px，移除 <5pt 异常微缩 font-size，不动选择器与字符串', async () => {
    const css = [
      '/* comment 18pt */',
      '.p-h1:has(+ .p-ref) { font-size: 18pt !important; margin-top: 2mm; padding-bottom: 0.5cm; content: "18pt"; }',
      '.p-body { font-size: 16px; line-height: 220px; }',
      '.p-micro-px { font-size: 2px; color: #000; }',
      '.p-micro-pt { font-size: 2.4pt; color: #111; }',
    ].join('\n')
    const r = sanitizeCustomCssUnits(css)
    expect(r.text).toContain('.p-h1:has(+ .p-ref)')
    expect(r.text).toContain('font-size: 180px !important')
    expect(r.text).toContain('margin-top: 56.693px')
    expect(r.text).toContain('padding-bottom: 141.732px')
    expect(r.text).toContain('content: "18pt"')
    expect(r.text).toContain('font-size: 160px')
    expect(r.text).toContain('line-height: 220px')
    expect(r.text).not.toMatch(/font-size:\s*2px/)
    expect(r.text).not.toMatch(/font-size:\s*24px/)
    expect(r.text).toContain('color: #000')
    expect(r.fixes.length).toBeGreaterThanOrEqual(5)

    // withCustom 落盘记录到 fallbacks.json
    const w = makeWork('with-custom-units', 'auto')
    fs.mkdirSync(path.join(w.dir, 'format'), { recursive: true })
    fs.writeFileSync(path.join(w.dir, 'format', 'selftest-refs.css'), '.p-h1:has(+ .p-ref) { font-size: 18pt !important; }\n')
    const customProf = (await withCustom(w, e.BUILTIN_PROFILES['generic-cn']!)) as Profile & { css?: string }
    expect(customProf.css).toContain('font-size: 180px !important')
    const fallbacks = JSON.parse(fs.readFileSync(path.join(w.dir, FILES.fallbacks), 'utf8')) as string[]
    expect(fallbacks.some((s) => s.includes('selftest-refs.css') && s.includes('180px'))).toBe(true)
  })

  it('preflight 对普通文字行实测字号 > 0 && < 4.5 磅报 invisible（owner=typeset），正常 12 磅文字不误报', async () => {
    const emptyDoc: Doc = { version: 1, meta: {}, parts: [] }
    const microPdf = handPdf([
      'BT /F1 12 Tf 72 760 Td (NormalHeading) Tj ET',
      'BT /F1 2.4 Tf 72 720 Td (MicroHeading) Tj ET',
    ].join('\n'))
    const bad = await preflight(e, { pdf: microPdf, map: [], doc: emptyDoc })
    expect(bad.ok).toBe(false)
    const inv = bad.issues.filter((i) => i.check === 'invisible' && i.owner === 'typeset')
    expect(inv).toHaveLength(1)
    expect(inv[0]!.what).toContain('字号仅2.4磅，缩小成难以辨认的细点')
    expect(inv[0]!.what).toContain('MicroHeading')
    expect(inv[0]!.what).not.toMatch(/[\u4e00-\u9fff] [A-Za-z0-9]|[A-Za-z0-9] [\u4e00-\u9fff]/)

    const normalPdf = handPdf('BT /F1 12 Tf 72 760 Td (NormalBodyText) Tj ET')
    const ok = await preflight(e, { pdf: normalPdf, map: [], doc: emptyDoc })
    expect(ok.issues.filter((i) => i.check === 'invisible')).toEqual([])
  })
})

describe('P19a [3] G-07 修改正文字号/行距后联动重算版心且绝不越过纸高', () => {
  it('派生“每页N行（按规范的页边距和行距算）”在用户调大正文字号后随新行距重算，末行与脚注下沿不越界', () => {
    const specText = '[1] 上边距2.5厘米，下边距2.5厘米，正文小四号，固定值20磅。'
    const merged = mergeAndCheckWithDefaults(
      e,
      new Map([
        [
          'page',
          [
            makeFlat({ id: 'page.top', part: '页边距', prop: '上边距', say: '上边距2.5厘米', value: '2.5', valueType: 'number', unit: '厘米', clause: '[1]', quote: '上边距2.5厘米' }),
            makeFlat({ id: 'page.bottom', part: '页边距', prop: '下边距', say: '下边距2.5厘米', value: '2.5', valueType: 'number', unit: '厘米', clause: '[1]', quote: '下边距2.5厘米' }),
            makeFlat({ id: 'body.size', part: '正文', prop: '字号', say: '小四号', value: '小四', unit: '字号名', clause: '[1]', quote: '正文小四号' }),
            makeFlat({ id: 'body.pitch', part: '正文', prop: '行距', say: '1.5倍行距', value: '1.5', valueType: 'number', unit: '倍', clause: '[1]', quote: '固定值20磅' }),
          ],
        ],
      ]),
      specText,
      { defaults: genericItems },
    )
    const beforeLines = merged.profile.items.find((x) => x.part === '正文' && x.prop === '数量')!
    expect(beforeLines.source.kind).toBe('spec')
    expect(beforeLines.say).toContain('按规范的页边距和行距算')

    // 用户把正文字号改成三号（16pt，1.5倍行距=31.2pt）：若沿用旧行数必溢出 841.89pt！
    const edits: SavedUserEdit[] = [
      {
        id: 'body.size',
        part: '正文',
        prop: '字号',
        raw: '三号',
        say: '三号',
        value: '三号',
        unit: '字号名',
        updatedAt: Date.now(),
      },
    ]
    const after = applyUserEditsToProfile(e, merged.profile, edits)
    const afterLines = after.items.find((x) => x.part === '正文' && x.prop === '数量')!
    const afterBottom = after.items.find((x) => x.part === '页边距' && x.prop === '下边距')!
    const fnBottom = after.items.find((x) => x.part === '脚注' && x.prop === '下边距')
    expect(Number(afterLines.value)).toBeLessThan(Number(beforeLines.value))
    expect(afterLines.say).toContain(`每页 ${afterLines.value} 行`)
    expect(Number(afterBottom.value)).toBeLessThanOrEqual(841.89 - 36)
    if (fnBottom && typeof fnBottom.value === 'number') {
      expect(fnBottom.value).toBeLessThanOrEqual(Number(afterBottom.value))
    }

    // 即使正文行距是固定磅值、上下边距无 cm 字样（纯基线磅值），只改字号也触发重算且不越界
    const fixedProf = structuredClone(merged.profile)
    for (const it of fixedProf.items) {
      if (it.part === '正文' && it.prop === '行距') {
        it.say = '固定值28磅'
        it.value = 28
        it.unit = '磅'
      }
      if (it.part === '页边距' && (it.prop === '上边距' || it.prop === '下边距')) {
        it.say = it.prop
        it.source = { kind: 'spec', ref: { clause: '[1]', quote: '无物理单位原话' } }
      }
    }
    const fixedAfter = applyUserEditsToProfile(e, fixedProf, [
      { id: 'body.size', part: '正文', prop: '字号', raw: '四号', say: '四号', value: '四号', unit: '字号名', updatedAt: Date.now() },
    ])
    const fixedBottom = fixedAfter.items.find((x) => x.part === '页边距' && x.prop === '下边距')!
    expect(Number(fixedBottom.value)).toBeLessThanOrEqual(841.89 - 36)
  })

  it('规范原文硬写超多行数（如每页 40 行）导致超出 A4 安全区时，wordToBaselines 强制钳制到纸高以内', () => {
    const items: FormatItem[] = [
      { id: 'page.paper', part: '纸张', prop: '纸张大小', say: 'A4', value: 'A4', unit: '无', source: { kind: 'spec', ref: { clause: '[1]', quote: 'A4' } } },
      { id: 'body.size', part: '正文', prop: '字号', say: '四号', value: '四号', unit: '字号名', source: { kind: 'spec', ref: { clause: '[1]', quote: '四号' } } },
      { id: 'body.pitch', part: '正文', prop: '行距', say: '24.66磅', value: 24.66, unit: '磅', source: { kind: 'spec', ref: { clause: '[1]', quote: '24.66' } } },
      { id: 'body.lines', part: '正文', prop: '数量', say: '每页40行', value: 40, unit: '行', source: { kind: 'spec', ref: { clause: '[1]', quote: '每页40行' } } },
      { id: 'fn.bottom', part: '脚注', prop: '下边距', say: '脚注下沿', value: 820, unit: '磅', source: { kind: 'spec', ref: { clause: '[1]', quote: '脚注' } } },
    ]
    const out = wordToBaselines(e, items, new Map(), { defaults: genericItems })
    const last = Number(out.find((x) => x.part === '页边距' && x.prop === '下边距')!.value)
    const n = Number(out.find((x) => x.part === '正文' && x.prop === '数量')!.value)
    const fnB = Number(out.find((x) => x.part === '脚注' && x.prop === '下边距')!.value)
    expect(n).toBeLessThan(40)
    expect(last).toBeLessThanOrEqual(841.89 - 36)
    expect(fnB).toBe(last)
  })
})

describe('P19a [5] C-05 & G-09 & G-10.3 & G-17 只帮我查口径统一、Word 目录条目检查与 honest.md 中文化', () => {
  it('summarizeCheckCounts 恒满足四数守恒，checkOnly / deliver / check.md / toHonestSummary 数字与措辞100%对齐且无中英数空格', async () => {
    const mkItems = (n: number, status: 'pass' | 'fail' | 'unmeasured', prefix: string): CheckReport['items'] =>
      Array.from({ length: n }, (_, i) => ({
        id: `${prefix}.${i + 1}`,
        part: '正文',
        prop: '字号',
        say: '小四号',
        status,
      }))
    const report: CheckReport = {
      profile: 'from-spec',
      pages: 18,
      summary: { pass: 87, fail: 50, unmeasured: 206 },
      items: [...mkItems(87, 'pass', 'p'), ...mkItems(50, 'fail', 'f'), ...mkItems(206, 'unmeasured', 'u')],
      labeling: 'agent',
      parts: {},
      unlabeled: 0,
      ms: 10,
    }
    const profileItems: FormatItem[] = [
      ...Array.from({ length: 26 }, (_, i) => ({
        id: `p.${i + 1}`,
        part: '正文' as const,
        prop: '字号' as const,
        say: '小四号',
        value: '小四',
        unit: '字号名' as const,
        source: { kind: 'spec' as const, ref: { clause: '[1]', quote: '小四' } },
      })),
      ...Array.from({ length: 61 }, (_, i) => ({
        id: `p.${27 + i}`,
        part: '正文' as const,
        prop: '字号' as const,
        say: '小四号',
        value: '小四',
        unit: '字号名' as const,
        source: { kind: 'default' as const, why: '通用' },
      })),
      ...Array.from({ length: 256 }, (_, i) => ({
        id: `${i < 50 ? `f.${i + 1}` : `u.${i - 49}`}`,
        part: '正文' as const,
        prop: '其他' as const,
        say: '规则',
        value: '规则',
        unit: '无' as const,
        source: { kind: 'spec' as const, ref: { clause: '[2]', quote: '规则' } },
      })),
    ]
    const honestMock = { pass: 26, default: 61, review: [], line: '按规范或模板核对通过 26 项；规范没写、按通行做法排 61 项；需要你复核 256 项' }
    const counts = summarizeCheckCounts(profileItems, report, honestMock)
    expect(counts).toEqual({ total: 343, fail: 50, unmeasured: 206, passTotal: 87, specPass: 26, stdPass: 61 })
    expect(counts.specPass + counts.stdPass).toBe(counts.passTotal)
    expect(counts.specPass + counts.stdPass + counts.fail + counts.unmeasured).toBe(counts.total)

    const expectedLine = '共核对343项：发现不符50项，按规范核对通过26项，规范未单独规定、按通用标准核对61项，待人工核对206项'
    expect(formatCheckSummaryLine(counts)).toBe(expectedLine)

    // toHonestSummary 在 check 模式下输出完全一致的四数文案，绝不含“按通行做法排”
    const hs = toHonestSummary(honestMock as never, 'check', profileItems, report)
    expect(hs.line).toBe(expectedLine)
    expect(hs.line).not.toContain('按通行做法排')
    expect(hs.line).not.toMatch(/[\u4e00-\u9fff] [A-Za-z0-9]|[A-Za-z0-9] [\u4e00-\u9fff]/)

    // summaryLine & honestOf & deliver(mode='check') & resolveSessionDownload(file='check') 全链路一致
    const w = makeWork('check-unify', 'check')
    w.state.apply({ op: 'set', fields: { paper: { name: '盲审论文.pdf', parts: [] }, profile: { id: 'from-spec', name: '测试规范', items: profileItems } } })
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify({ id: 'from-spec', name: '测试规范', version: '1', basis: '测试', items: profileItems }))
    fs.writeFileSync(path.join(w.dir, FILES.check), JSON.stringify(report))
    w.state.apply({ op: 'output', output: { pdf: 'api/nlfm/file?session=check-unify&name=input.pdf', pages: 18, map: [], report } })

    const hDisk = await honestOf(w, { checkOnly: true })
    expect(hDisk?.line).toBe(expectedLine)
    expect(summaryLine(18, report, w.state.get(), hDisk)).toBe(`共18页；${expectedLine}。`)

    const deliv = await deliver(w)
    expect(deliv.files[0]!.description).toBe(`检查报告：${expectedLine}`)
    expect(deliv.formatNotes?.[0]).toBe(expectedLine)

    const dlCheck = await resolveSessionDownload({
      sessionDir: w.dir,
      sessionId: 'check-unify',
      file: 'check',
      paperName: '盲审论文.pdf',
    })
    expect(dlCheck.ok).toBe(true)
    if (dlCheck.ok) {
      expect(dlCheck.body).toContain('- 核对通过：87项（按规范通过26项，按通用标准核对61项）')
      expect(dlCheck.body).toContain('- 发现不符：50项')
      expect(dlCheck.body).toContain('- 待人工核对（未自动判定）：206项')
      expect(dlCheck.body).not.toMatch(/[\u4e00-\u9fff] [A-Za-z0-9]|[A-Za-z0-9] [\u4e00-\u9fff]/)
    }

    // 真实跑一次 checkOnly（内置档案 + 合成 PDF）验证返回 summary 口径
    const wPdf = makeWork('check-only-real', 'check')
    const pdfBytes = handPdf('BT /F1 12 Tf 90 740 Td (Test Thesis Body Content) Tj ET')
    const pdfPath = path.join(wPdf.dir, 'foreign.pdf')
    fs.writeFileSync(pdfPath, pdfBytes)
    const co = await checkOnly(wPdf, { path: pdfPath, name: 'foreign.pdf' }, { profile: 'zju-graduate' })
    expect(co.summary).toMatch(/^共1页；共核对\d+项：发现不符\d+项，按规范核对通过\d+项，规范未单独规定、按通用标准核对\d+项，待人工核对\d+项。$/)
    expect(co.summary).not.toContain('按通行做法排')
  })

  it('renderHonestMarkdown（G-17）将内部英文组名转为中文标题并清洗英文 slot 括号', () => {
    const raw = JSON.stringify({
      pass: 18,
      default: 4,
      review: [
        { part: 'header', prop: '内容', say: '页眉内容（odd）写章名，页眉内容（even）写校名', why: '需核对（left）与（right）栏位', pages: [3], from: 'spec' },
        { part: 'page', prop: '其他', say: '页面设置（center）', why: '人工看', pages: [], from: 'area' },
        { part: 'headings', prop: '其他', say: '标题（title）样式', why: '人工看', pages: [1], from: 'spec' },
        { part: 'tables', prop: '其他', say: '表格（rows）对齐', why: '人工看', pages: [5], from: 'spec' },
        { part: 'refs', prop: '顺序', say: '按引用顺序编号', why: '人工看', pages: [12], from: 'spec' },
        { part: 'cover', prop: '内容', say: '封面各栏', why: '人工看', pages: [1], from: 'template' },
        { part: 'abstract', prop: '字数', say: '摘要500字', why: '人工看', pages: [2], from: 'spec' },
        { part: 'toc', prop: '其他', say: '目录引导点', why: '人工看', pages: [3], from: 'spec' },
      ],
    })
    const md = renderHonestMarkdown(raw, '学位论文')!
    expect(md).toContain('## 页眉和页码（1项）')
    expect(md).toContain('## 页面和正文（1项）')
    expect(md).toContain('## 各级标题（1项）')
    expect(md).toContain('## 表和图（1项）')
    expect(md).toContain('## 参考文献（1项）')
    expect(md).toContain('## 封面和声明（1项）')
    expect(md).toContain('## 摘要和关键词（1项）')
    expect(md).toContain('## 目录（1项）')
    expect(md).toContain('（奇数页）')
    expect(md).toContain('（偶数页）')
    expect(md).toContain('（左侧）')
    expect(md).toContain('（右侧）')
    expect(md).toContain('（居中）')
    expect(md).toContain('（标题）')
    expect(md).toContain('（各栏）')
    expect(md).not.toMatch(/（(?:left|right|center|odd|even|rows|title)）/i)
    expect(renderCheckMarkdown(JSON.stringify({ items: [] }), '论文', JSON.stringify({ pass: 0, default: 0 }))).toContain('待人工核对（未自动判定）：0项')
  })

  it('wordcheck.ts judgeParagraphStyles（G-10.3）对 Word 目录条目（按级别与整体）确定性核对字体/西文字体/字号/加粗/行距', () => {
    const items: FormatItem[] = [
      { id: 'toc.l1.bold', part: '目录', prop: '加粗', level: 1, say: '一级目录加粗', value: true, unit: '无', source: { kind: 'spec', ref: { clause: '[3]', quote: '加粗' } } },
      { id: 'toc.l2.size', part: '目录', prop: '字号', level: 2, say: '二级目录五号', value: '五号', unit: '字号名', source: { kind: 'spec', ref: { clause: '[3]', quote: '五号' } } },
      { id: 'toc.l3.size', part: '目录', prop: '字号', level: 3, say: '三级目录五号', value: '五号', unit: '字号名', source: { kind: 'spec', ref: { clause: '[3]', quote: '五号' } } },
      { id: 'toc.font', part: '目录', prop: '字体', say: '目录宋体', value: '宋体', unit: '无', source: { kind: 'spec', ref: { clause: '[3]', quote: '宋体' } } },
      { id: 'toc.latin', part: '目录', prop: '西文字体', say: 'Times New Roman', value: 'Times New Roman', unit: '无', source: { kind: 'spec', ref: { clause: '[3]', quote: 'TNR' } } },
      { id: 'toc.pitch', part: '目录', prop: '行距', say: '1.5倍行距', value: 1.5, unit: '倍', source: { kind: 'spec', ref: { clause: '[3]', quote: '1.5倍行距' } } },
    ]
    const docxFmt = {
      paragraphs: [
        // 目录大标题（TOCHeading）：不应混入目录条目核对
        {
          index: 10,
          text: '目 录',
          style: { id: 'TOCHeading', name: 'TOC Heading', displayName: 'TOC Heading' },
          resolved: { font: { value: { cjk: '黑体', latin: 'Arial' } }, sizePt: { value: 16 }, bold: { value: true } },
        },
        // 一级目录条目（10.5pt 宋体 TNR 加粗 1.5倍）
        {
          index: 11,
          text: '第一章 绪论\t1',
          style: { id: 'TOC1', name: 'toc 1', displayName: 'toc 1' },
          resolved: {
            font: { value: { cjk: '宋体', latin: 'Times New Roman' } },
            sizePt: { value: 10.5 },
            bold: { value: true },
            spacing: { value: { lineRule: 'auto', multiple: 1.5 } },
          },
        },
        // 二级目录条目误继承正文 12pt（小四）而非五号 10.5pt！
        {
          index: 12,
          text: '1.1 研究背景\t2',
          style: { id: 'TOC2', name: 'toc 2', displayName: 'toc 2' },
          resolved: {
            font: { value: { cjk: '宋体', latin: 'Times New Roman' } },
            sizePt: { value: 12 },
            bold: { value: false },
            spacing: { value: { lineRule: 'auto', multiple: 1.5 } },
          },
        },
        // 三级目录条目（样式名中文“目录 3”）误继承 12pt！
        {
          index: 13,
          text: '1.1.1 制度演进\t3',
          style: { id: 'a33', name: '目录 3', displayName: '目录 3' },
          resolved: {
            font: { value: { cjk: '宋体', latin: 'Times New Roman' } },
            sizePt: { value: 12 },
            bold: { value: false },
            spacing: { value: { lineRule: 'auto', multiple: 1.5 } },
          },
        },
      ],
    }
    const { verdicts, emptyParts } = judgeParagraphStyles(e, items, docxFmt)
    expect(emptyParts.has('目录')).toBe(false)
    expect(verdicts.get('toc.l1.bold')?.status).toBe('pass')
    expect(verdicts.get('toc.l2.size')?.status).toBe('fail')
    expect(verdicts.get('toc.l2.size')?.measured).toContain('12磅')
    expect(verdicts.get('toc.l3.size')?.status).toBe('fail')
    expect(verdicts.get('toc.font')?.status).toBe('pass')
    expect(verdicts.get('toc.latin')?.status).toBe('pass')
    expect(verdicts.get('toc.pitch')?.status).toBe('pass')
  })
})

describe('P19a [6] 红线守护：applyProfileNumbering 保持图表题原文一字不改，preflight 兼容不同分隔符', () => {
  it('applyProfileNumbering 对“表1-1 样本分布”保持原文一字不改（docText 完全一致），captionNumber 识别各分隔符数值路径', async () => {
    const origDoc: Doc = {
      version: 1,
      meta: {},
      parts: [
        {
          id: 'ch1',
          kind: 'chapter',
          blocks: [
            { id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '绪论' }] },
            {
              id: 't1',
              kind: 'table',
              caption: { id: 't1-cap', content: [{ t: 'text', text: '表1-1 样本分布' }] },
              headerRows: 1,
              rows: [[{ content: [{ t: 'text', text: '100' }] }]],
              notes: [],
            },
          ],
          footnotes: [],
        },
      ],
    }
    const profile: Profile = {
      ...e.BUILTIN_PROFILES['generic-cn']!,
      items: [
        ...e.BUILTIN_PROFILES['generic-cn']!.items,
        {
          id: 'tcap.label',
          part: '表题',
          prop: '编号格式',
          say: '表 1.1',
          value: '表 1.1',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '[4]', quote: '表 1.1' } },
        },
      ],
    }
    const numbered = e.applyProfileNumbering(origDoc, profile)
    const capText =
      numbered.doc.parts[0]!.blocks[1]!.kind === 'table'
        ? e.inlineText(numbered.doc.parts[0]!.blocks[1]!.caption!.content)
        : ''
    expect(capText).toBe('表1-1 样本分布')
    expect(e.docText(numbered.doc)).toBe(e.docText(origDoc))
    expect(captionNumber('表1-1 样本分布')?.path).toEqual([1, 1])
    expect(captionNumber('表 1.1 样本分布')?.path).toEqual([1, 1])

    // 内置 zju-graduate（一级标题编号格式为“1”，tcap.label="表 3.2"）：仅改标题 label，表题保持“表1-1 样本分布”一字不改
    const zjuNumbered = e.applyProfileNumbering(origDoc, e.BUILTIN_PROFILES['zju-graduate']!)
    const zjuCap =
      zjuNumbered.doc.parts[0]!.blocks[1]!.kind === 'table'
        ? e.inlineText(zjuNumbered.doc.parts[0]!.blocks[1]!.caption!.content)
        : ''
    expect(zjuCap).toBe('表1-1 样本分布')
    expect(zjuNumbered.changes.map((c) => c.kind)).toEqual(['heading-number'])
    expect(e.docText(zjuNumbered.doc)).toBe('1绪论\n表1-1 样本分布\n100')
  })
})

describe('P19a [7] G-13 SessionState.loopPaused 服务端状态标志', () => {
  it('applyPatch set 透传 loopPaused，step 模式从第一遍暂停恢复并完成循环及交付后 loopPaused 置为 false、verify 置为 done', async () => {
    let s = initialState('s-loop', 'step')
    expect(s.loopPaused).toBeUndefined()
    s = applyPatch(s, { op: 'set', fields: { loopPaused: true } }, s.rev + 1)
    expect(s.loopPaused).toBe(true)
    s = applyPatch(s, { op: 'set', fields: { loopPaused: false } }, s.rev + 1)
    expect(s.loopPaused).toBe(false)

    // 构造 step 模式第一遍暂停后的会话目录，验证恢复进入 loopBody → 完成 → deliver 全链路状态变迁
    const w = makeWork('step-resume', 'step')
    const generic = e.BUILTIN_PROFILES['generic-cn']!
    const pdfBytes = handPdf('BT /F1 12 Tf 90 740 Td (Step Mode Body) Tj ET')
    const emptyCheck: CheckReport = {
      profile: generic.id,
      pages: 1,
      summary: { pass: 1, fail: 0, unmeasured: 0 },
      items: [{ id: 'body.size', part: '正文', prop: '字号', say: '小四号', status: 'pass' }],
      labeling: 'map',
      parts: {},
      unlabeled: 0,
      ms: 5,
    }
    // 先算空 asks + 空 cover + 空 user-edits 的 choicesSignature（sha256("\n{}\n").slice(0,16)）
    const { createHash } = await import('node:crypto')
    const sig = createHash('sha256').update('\n{}\n').digest('hex').slice(0, 16)

    fs.writeFileSync(path.join(w.dir, FILES.paper), JSON.stringify({ name: '测试论文.docx', parts: [] }))
    fs.writeFileSync(path.join(w.dir, FILES.profile), JSON.stringify(generic))
    fs.writeFileSync(path.join(w.dir, FILES.doc), JSON.stringify({ version: 1, meta: { title: '测试题目' }, parts: [] }))
    fs.writeFileSync(path.join(w.dir, FILES.docTypeset), JSON.stringify({ version: 1, meta: { title: '测试题目' }, parts: [] }))
    fs.writeFileSync(path.join(w.dir, FILES.pdf), pdfBytes)
    fs.writeFileSync(path.join(w.dir, FILES.check), JSON.stringify(emptyCheck))
    fs.writeFileSync(path.join(w.dir, FILES.map), JSON.stringify({ profile: generic.id, entries: [], pages: [] }))
    fs.writeFileSync(
      path.join(w.dir, FILES.build),
      JSON.stringify({ pausedAfterFirst: sig, pages: 1, textSame: true, check: emptyCheck.summary, typesetRound: 1, ms: 100 }),
    )

    // 模拟第一遍暂停时的状态：loopPaused=true，verify=waiting
    w.state.apply({ op: 'round', round: 'verify', status: 'waiting' })
    w.state.apply({ op: 'set', fields: { loopPaused: true, step: 'verify', paper: { name: '测试论文.docx', parts: [] } } })
    expect(w.state.get().loopPaused).toBe(true)

    const resumed = await typesetLoop(w)
    expect('paused' in resumed && resumed.paused).toBeFalsy()
    expect(w.state.get().loopPaused).toBe(false)
    expect(w.state.get().rounds.find((r) => r.id === 'verify')?.status).toBe('done')

    // 补上 selftest.json 后调用 deliver，确保 loopPaused 保持 false 且 step='deliver'
    fs.writeFileSync(path.join(w.dir, FILES.selftest), JSON.stringify([]))
    await deliver(w)
    expect(w.state.get().loopPaused).toBe(false)
    expect(w.state.get().step).toBe('deliver')
  })

  it.skipIf(!FONTS)('有字体时真实跑 step 模式第一遍 typesetLoop：触发暂停时 loopPaused=true 且 verify 轮不为 done', async () => {
    const raw = e.ingestFile(SAMPLE_DOCX, {}).blocks
    const ansList: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE_DIR, 'answer-docx.json'), 'utf8'))
    const ans = new Map(raw.map((b, i) => [b.id, ansList[i]!.role]))
    const w = makeWork('step-full', 'step', answerFanout(ans))
    await prepare(w, { path: SAMPLE_DOCX, name: '样例.docx' }, { profile: 'zju-graduate' })
    const first = await typesetLoop(w)
    expect(first).toMatchObject({ paused: true })
    expect(w.state.get().loopPaused).toBe(true)
    expect(w.state.get().rounds.find((r) => r.id === 'verify')?.status).not.toBe('done')

    const second = await typesetLoop(w)
    expect('paused' in second && second.paused).toBeFalsy()
    expect(w.state.get().loopPaused).toBe(false)
    expect(w.state.get().rounds.find((r) => r.id === 'verify')?.status).toBe('done')
  }, 240_000)
})
