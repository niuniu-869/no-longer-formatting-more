// 导出 Word（src/export/）。本机没有 Word，渲染结果量不了；这里查的是：
//   1. 用我们自己的读入把导出的 docx 读回来、贴标签、装配：全文逐字一致，规则贴的角色和原来一致（列出不一致的块）；
//   2. pandoc -t plain 独立取文字，和 docText 一致（空白不计）；
//   3. python-docx 打开不报错，读出的页面、样式、分节、页码、页眉、表线和档案对得上；
//   4. zip 里每个 XML 良构（Python 的 XML 解析器，和引擎无关），[Content_Types].xml 和各 rels 引用的部件都在。
// 合成样例论文全是合成文字。用户论文那一组要 NLFM_THESIS_DIR，导出的 docx 只放系统临时目录。

import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { exportDocx, type ExportReport, lineFromSay, lineHeight, lineMetrics, planWord, solvePage, solveSpacing, writeZip } from '../src/export/index.ts'
import { readDocx } from '../src/ingest/docx.ts'
import { ingestFile } from '../src/ingest/index.ts'
import { labelBlocks } from '../src/ingest/label.ts'
import { readZip } from '../src/ingest/zip.ts'
import { assemble, type Doc, docText, type Inline, normText, type Role, textUnits } from '../src/model.ts'
import { findItem, itemPt, itemSizePt, paperSize, type PartName, type Profile } from '../src/profile.ts'

import { shiftAppendix, tocHeadings } from '../src/render/parts/plan.ts'
import { type Answer, complete } from './helpers/ingest-check.ts'
import { comparePlain, hasPandoc, pandocPlain } from './helpers/pandoc-text.ts'
import { skipTitle } from './helpers/skip.ts'
import { thesisDoc } from './helpers/thesis-doc.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const SAMPLE = path.resolve(import.meta.dirname, '../fixtures/sample')
const THESIS = process.env.NLFM_THESIS_DIR
const BIN = path.resolve(import.meta.dirname, '../bin/nlfm')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-export-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

const hasPythonDocx = (() => {
  try {
    execFileSync('python3', ['-I', '-c', 'import docx'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

describe('导出 Word：正文开头的手打缩进', () => {
  it('去掉会和样式首行缩进叠加的空白并给提醒', () => {
    const doc: Doc = {
      version: 1,
      meta: {},
      parts: [
        {
          kind: 'chapter',
          id: 'p',
          blocks: [
            { kind: 'paragraph', id: 'p1', role: 'body', content: [{ t: 'text', text: '\u3000\u3000甲' }] },
            { kind: 'paragraph', id: 'p2', role: 'body', content: [{ t: 'text', text: '\t\u00a0乙' }] },
          ],
          footnotes: [],
        },
      ],
    }
    const { docx, report } = exportDocx(doc, BASE)
    const xml = readZip(docx).get('word/document.xml')!.read().toString('utf8')
    expect(xml).toContain('>甲<')
    expect(xml).toContain('>乙<')
    expect(xml).not.toContain('　　甲')
    expect(xml).not.toContain('\t\u00a0乙')
    expect(report.warnings).toContain('原稿有 2 段用空格缩进，已改成首行缩进 2 字符')
  })
})

// ---------------------------------------------------------------- 独立核对用的工具

/** 用 Python 读 docx：XML 良构、部件齐全（标准库），页面、样式、分节、页眉、表格（python-docx）。输出 JSON。 */
const PY = String.raw`
import json, sys, zipfile, posixpath
import xml.dom.minidom
from docx import Document
from docx.oxml.ns import qn
path = sys.argv[1]
out = {'xml_errors': [], 'missing_parts': [], 'untyped_parts': []}
z = zipfile.ZipFile(path)
names = set(z.namelist())
for n in names:
    if n.endswith('.xml') or n.endswith('.rels'):
        try: xml.dom.minidom.parseString(z.read(n))
        except Exception as e: out['xml_errors'].append(n + ': ' + str(e))
ct = xml.dom.minidom.parseString(z.read('[Content_Types].xml'))
defaults = {d.getAttribute('Extension').lower() for d in ct.getElementsByTagName('Default')}
overrides = {o.getAttribute('PartName').lstrip('/') for o in ct.getElementsByTagName('Override')}
for o in overrides:
    if o not in names: out['missing_parts'].append('[Content_Types] ' + o)
for n in names:
    if n == '[Content_Types].xml': continue
    if n not in overrides and n.rsplit('.', 1)[-1].lower() not in defaults: out['untyped_parts'].append(n)
for n in names:
    if not n.endswith('.rels'): continue
    base = posixpath.dirname(posixpath.dirname(n))
    for r in xml.dom.minidom.parseString(z.read(n)).getElementsByTagName('Relationship'):
        if r.getAttribute('TargetMode') == 'External': continue
        t = r.getAttribute('Target')
        full = t.lstrip('/') if t.startswith('/') else posixpath.normpath(posixpath.join(base, t))
        if full not in names: out['missing_parts'].append(n + ' -> ' + t)
d = Document(path)
pt = lambda v: None if v is None else round(v.pt, 3)
attrs = lambda el: None if el is None else {k.split('}')[1]: v for k, v in el.attrib.items()}
secs = []
for s in d.sections:
    sp = s._sectPr
    def text(h): return None if h.is_linked_to_previous else '|'.join(p.text for p in h.paragraphs)
    def instr(h): return None if h.is_linked_to_previous else ' '.join(x.text for x in h._element.iter(qn('w:instrText')))
    secs.append({'type': (attrs(sp.find(qn('w:type'))) or {}).get('val'), 'width': pt(s.page_width), 'height': pt(s.page_height),
        'top': pt(s.top_margin), 'bottom': pt(s.bottom_margin), 'left': pt(s.left_margin), 'right': pt(s.right_margin),
        'header': pt(s.header_distance), 'footer': pt(s.footer_distance), 'pgNum': attrs(sp.find(qn('w:pgNumType'))),
        'oddHeader': text(s.header), 'evenHeader': text(s.even_page_header), 'oddHeaderFields': instr(s.header),
        'footerFields': instr(s.footer), 'evenFooterFields': instr(s.even_page_footer), 'docGrid': attrs(sp.find(qn('w:docGrid')))})
out['sections'] = secs
out['evenAndOdd'] = d.settings.odd_and_even_pages_header_footer
fp = d.settings.element.find(qn('w:footnotePr'))
out['footnotePr'] = None if fp is None else {'numFmt': (attrs(fp.find(qn('w:numFmt'))) or {}).get('val'), 'numRestart': (attrs(fp.find(qn('w:numRestart'))) or {}).get('val')}
out['updateFields'] = (attrs(d.settings.element.find(qn('w:updateFields'))) or {}).get('val')
styles = {}
for st in d.styles:
    e = {'name': st.name, 'type': str(st.type)}
    if hasattr(st, 'font'):
        rpr = st.element.rPr
        rf = rpr.find(qn('w:rFonts')) if rpr is not None else None
        e.update({'ascii': st.font.name, 'eastAsia': rf.get(qn('w:eastAsia')) if rf is not None else None, 'size': pt(st.font.size), 'bold': st.font.bold, 'superscript': st.font.superscript})
    if hasattr(st, 'paragraph_format'):
        pf = st.paragraph_format
        ls = pf.line_spacing
        e.update({'align': None if pf.alignment is None else str(pf.alignment).split(' ')[0], 'firstLine': pt(pf.first_line_indent), 'left': pt(pf.left_indent),
            'line': ls if (ls is None or isinstance(ls, float)) else round(ls.pt, 3), 'lineRule': None if pf.line_spacing_rule is None else str(pf.line_spacing_rule).split(' ')[0],
            'before': pt(pf.space_before), 'after': pt(pf.space_after)})
        ppr = st.element.pPr
        if ppr is not None:
            e['outline'] = (attrs(ppr.find(qn('w:outlineLvl'))) or {}).get('val')
            b = ppr.find(qn('w:pBdr'))
            e['bottomBorder'] = attrs(b.find(qn('w:bottom'))) if b is not None else None
            tabs = ppr.find(qn('w:tabs'))
            e['tabs'] = [attrs(t) for t in tabs] if tabs is not None else None
    tp = st.element.find(qn('w:tblPr'))
    if tp is not None and tp.find(qn('w:tblBorders')) is not None:
        e['tblBorders'] = {c.tag.split('}')[1]: attrs(c) for c in tp.find(qn('w:tblBorders'))}
    styles[st.style_id] = e
out['styles'] = styles
used = {}
direct = 0
for p in d.paragraphs:
    sid = p.style.style_id if p.style is not None else None
    used[sid] = used.get(sid, 0) + 1
    ppr = p._p.pPr
    if ppr is not None and any(c.tag not in (qn('w:pStyle'), qn('w:sectPr')) for c in ppr): direct += 1
out['paragraphStyles'] = used
out['parasWithDirectPPr'] = direct
out['paragraphs'] = len(d.paragraphs)
tbls = []
for t in d.tables:
    stl = t._tbl.tblPr.find(qn('w:tblStyle'))
    hdr = [i for i, r in enumerate(t.rows) if r._tr.trPr is not None and r._tr.trPr.find(qn('w:tblHeader')) is not None]
    mids = set()
    for i, r in enumerate(t.rows):
        for tc in r._tr.tc_lst:
            b = tc.tcPr.find(qn('w:tcBorders')) if tc.tcPr is not None else None
            if b is not None and b.find(qn('w:bottom')) is not None: mids.add((i, b.find(qn('w:bottom')).get(qn('w:sz'))))
    tbls.append({'style': None if stl is None else stl.get(qn('w:val')), 'rows': len(t.rows), 'headerRows': hdr, 'midRule': sorted(mids)})
out['tables'] = tbls
fn = z.read('word/footnotes.xml').decode() if 'word/footnotes.xml' in names else ''
out['footnotes'] = max(0, fn.count('<w:footnote ') - 2)
out['inlineImages'] = len(d.inline_shapes)
out['tocField'] = ' TOC ' in z.read('word/document.xml').decode()
print(json.dumps(out, ensure_ascii=False))
`

interface PyReport {
  xml_errors: string[]
  missing_parts: string[]
  untyped_parts: string[]
  sections: {
    type?: string
    width: number
    height: number
    top: number
    bottom: number
    left: number
    right: number
    header: number
    footer: number
    pgNum: { fmt?: string; start?: string } | null
    oddHeader: string | null
    evenHeader: string | null
    oddHeaderFields: string | null
    footerFields: string | null
    evenFooterFields: string | null
    docGrid: Record<string, string> | null
  }[]
  evenAndOdd: boolean
  footnotePr: { numFmt?: string; numRestart?: string } | null
  updateFields?: string
  styles: Record<string, Record<string, unknown>>
  paragraphStyles: Record<string, number>
  parasWithDirectPPr: number
  paragraphs: number
  tables: { style: string | null; rows: number; headerRows: number[]; midRule: [number, string][] }[]
  footnotes: number
  inlineImages: number
  tocField: boolean
}

const pyInspect = (file: string): PyReport => JSON.parse(execFileSync('python3', ['-I', '-c', PY, file], { encoding: 'utf8', maxBuffer: 1 << 28 }))

const TITLE_ROLE: Partial<Record<string, Role>> = {
  chapter: 'heading1',
  references: 'references-title',
  appendix: 'appendix-title',
  acknowledgements: 'acknowledgements-title',
  achievements: 'achievements-title',
  'abstract-zh': 'abstract-title',
  'abstract-en': 'abstract-en-title',
  toc: 'toc-title',
  'toc-en': 'toc-en-title',
  declaration: 'declaration-title',
}

/**
 * 导出的 docx 读回来以后，每个原始块应当是什么角色（按导出时的先后）：部分的标题、生成的目录条目、各块，
 * 表名表注、图名资料来源按档案的上下位置，脚注紧跟在引用它的块后面（读入器的规矩）。
 */
function expectedRoles(doc: Doc, profile: Profile, report: ExportReport): Role[] {
  const plan = planWord(profile, doc)
  const out: Role[] = []
  const seen = new Set<string>()
  const allNotes = new Set(doc.parts.flatMap((p) => p.footnotes.map((f) => f.id)))
  const notes = (...contents: (readonly Inline[] | undefined)[]) => {
    for (const c of contents) for (const x of c ?? []) if (x.t === 'fnref' && allNotes.has(x.note) && !seen.has(x.note)) (seen.add(x.note), out.push('footnote'))
  }
  const toc = { zh: report.generated.filter((g) => g.where === '目录').length, en: report.generated.filter((g) => g.where === '英文目录').length }
  for (const part of doc.parts) {
    part.blocks.forEach((b, i) => {
      if (i === 0 && b.kind === 'heading' && b.level === 1 && TITLE_ROLE[part.kind]) {
        out.push(TITLE_ROLE[part.kind]!)
        notes(b.content)
        if (part.kind === 'toc') for (let k = 0; k < toc.zh; k++) out.push('toc-entry')
        if (part.kind === 'toc-en') for (let k = 0; k < toc.en; k++) out.push('toc-entry')
        return
      }
      switch (b.kind) {
        case 'heading':
          out.push(`heading${b.level}` as Role)
          notes(b.content)
          break
        case 'paragraph':
          if (b.role === 'toc-entry') break
          out.push(b.role)
          notes(b.content)
          break
        case 'list':
          for (const it of b.items) (out.push('list-item'), notes(it.content))
          break
        case 'keywords':
          out.push(b.lang === 'zh' ? 'keywords' : 'keywords-en')
          notes(b.content)
          break
        case 'ref':
          out.push('ref-entry')
          notes(b.content)
          break
        case 'equation':
          out.push('equation')
          notes(b.content)
          break
        case 'table': {
          const above = plan.placement.tableCaptionAbove
          if (b.caption && above) (out.push('table-caption'), notes(b.caption.content))
          if (b.unit) (out.push('table-unit'), notes(b.unit.content))
          out.push('table')
          notes(...b.rows.flat().map((c) => c.content))
          if (b.caption && !above) (out.push('table-caption'), notes(b.caption.content))
          for (const n of b.notes) (out.push(n.role === 'source' ? 'table-source' : 'table-note'), notes(n.content))
          break
        }
        case 'figure': {
          const cap = () => b.caption && (out.push('figure-caption'), notes(b.caption.content))
          const ns = () => b.notes.forEach((n) => (out.push(n.role === 'source' ? 'figure-source' : 'figure-note'), notes(n.content)))
          if (plan.placement.figureCaptionAbove) (cap(), out.push('figure'), ns())
          else if (plan.placement.figureNotesBeforeCaption) (out.push('figure'), ns(), cap())
          else (out.push('figure'), cap(), ns())
          break
        }
      }
    })
    const left = part.footnotes.filter((f) => !seen.has(f.id))
    if (left.length) {
      out.push('body')
      for (const f of left) (seen.add(f.id), out.push('footnote'))
    }
  }
  return out
}

interface RoundTrip {
  blocks: number
  sure: number
  pending: number
  /** 规则有把握、却和原来不一样的块。 */
  mismatches: { id: string; want: Role; got: Role; text: string }[]
  /** 待定、候选里却没有原来角色的块。 */
  pendingMiss: { id: string; want: Role; candidates: Role[] }[]
  doc: Doc
}

/** 导出的 docx → 读入 → 规则贴标签（待定的按原来的角色补齐）→ 装配。 */
function roundTrip(docx: Uint8Array, doc: Doc, profile: Profile, report: ExportReport): RoundTrip {
  const raw = readDocx(docx, { imageDir: fs.mkdtempSync(path.join(tmp, 'rt-')) }).blocks
  const want = expectedRoles(doc, profile, report)
  expect(raw.length, '读回来的块数和导出时写的块数一致').toBe(want.length)
  const lab = labelBlocks(raw)
  const mismatches: RoundTrip['mismatches'] = []
  const pendingMiss: RoundTrip['pendingMiss'] = []
  raw.forEach((b, i) => {
    const got = lab.sure[b.id]
    if (got && got !== want[i]) mismatches.push({ id: b.id, want: want[i]!, got, text: b.content.map((x) => ('text' in x ? x.text : '')).join('').slice(0, 20) })
    const p = lab.pending.find((x) => x.id === b.id)
    if (p && !p.candidates.includes(want[i]!)) pendingMiss.push({ id: b.id, want: want[i]!, candidates: p.candidates })
  })
  const labels = complete(lab, (id) => want[raw.findIndex((b) => b.id === id)]!)
  return { blocks: raw.length, sure: Object.keys(lab.sure).length, pending: lab.pending.length, mismatches, pendingMiss, doc: assemble(raw, labels, doc.meta) }
}

/** 文字单元逐个比（去空白）：第一个不一样的位置。 */
function firstDiff(a: Doc, b: Doc): string | undefined {
  const x = textUnits(a).map((u) => normText(u.text))
  const y = textUnits(b).map((u) => normText(u.text))
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return `第 ${i} 个文字单元：原来“${x[i]?.slice(0, 30)}”，读回来“${y[i]?.slice(0, 30)}”`
  return undefined
}

/** pandoc 的顺序：各部分依次（目录生成的条目在目录标题后面），脚注全部在文末。 */
function pandocOrder(doc: Doc, report: ExportReport): string {
  const notes = new Set(doc.parts.flatMap((p) => p.footnotes.map((f) => f.id)))
  const units = textUnits(doc)
  const out: string[] = []
  const zh = report.generated.filter((g) => g.where === '目录').map((g) => g.text)
  const en = report.generated.filter((g) => g.where === '英文目录').map((g) => g.text)
  const { placement } = planWord(BASE, doc)
  for (const part of doc.parts) {
    const first = part.blocks[0]
    for (const b of part.blocks) {
      let us = units.filter((u) => u.block === b.id && !notes.has(u.id))
      // 图名在图下、资料来源在图名之上时，导出的顺序是 图、资料来源、图名（textUnits 是图名在前）
      if (b.kind === 'figure' && b.caption && !placement.figureCaptionAbove && placement.figureNotesBeforeCaption) us = [...us.filter((u) => u.id !== b.caption!.id), ...us.filter((u) => u.id === b.caption!.id)]
      out.push(...us.map((u) => u.text))
      if (first && b.id === first.id && part.kind === 'toc') out.push(...zh)
      if (first && b.id === first.id && part.kind === 'toc-en') out.push(...en)
    }
  }
  for (const u of units) if (notes.has(u.id)) out.push(u.text)
  return out.join('\n')
}

// ---------------------------------------------------------------- 换算和 zip 的单元测试

describe('基线距离 → Word 设置（spacing.ts 的模型，没在 Word 里验证）', () => {
  it('行距按 say 的说法：几倍、单倍、固定值；没有说法用固定值', () => {
    expect(lineFromSay('1.5 倍行距', 23.4)).toEqual({ rule: 'auto', value: 1.5 })
    expect(lineFromSay('资料来源换行时单倍行距', 11.7)).toEqual({ rule: 'auto', value: 1 })
    expect(lineFromSay('固定值 20 磅', undefined)).toEqual({ rule: 'exact', value: 20 })
    expect(lineFromSay('目录行距同范文', 20)).toEqual({ rule: 'exact', value: 20 })
    expect(lineFromSay('同范文', undefined)).toBeUndefined()
  })

  it('小四号宋体 1.5 倍行距按模型是 23.4，首行基线在行顶以下 16.02（范文 88.1 − 2.54 厘米）', () => {
    const body = { size: 12, cjk: true, line: { rule: 'auto' as const, value: 1.5 } }
    expect(lineHeight(body)).toBeCloseTo(23.4, 6)
    expect(lineMetrics(body).above).toBeCloseTo(16.02, 6)
  })

  it('段前段后：先照顾出现多的一对，照顾不到的偏差落在出现少的那一对上；同种块相邻、距离就是行本身时勾“相同样式不加空格”', () => {
    const m = new Map([
      ['正文', { above: 16, below: 7 }],
      ['A', { above: 15, below: 8 }],
      ['B', { above: 10, below: 2 }],
    ])
    const needs = [
      { id: 'x', from: '正文', to: 'A', target: 40, side: 'before' as const },
      { id: 'y', from: 'A', to: '正文', target: 30, side: 'after' as const },
      { id: 'z', from: 'B', to: '正文', target: 30, side: 'after' as const },
      { id: 'w', from: 'B', to: 'B', target: 12, side: 'before' as const },
      { id: 'v', from: 'A', to: 'B', target: 50, side: 'before' as const },
    ]
    const preset = new Map([['正文', { before: 0, after: 0 }]])
    const s = solveSpacing(m, needs, preset, (a, b) => (a === 'A' && b === 'B' ? 9 : 1))
    // A→B 出现得最多：B 的段前 = 50 − 8 − 10 = 32，A 的段后定成 0；正文→A 定 A 的段前 = 40 − 7 − 15 = 18
    expect(s.before.get('B')).toBeCloseTo(32)
    expect(s.after.get('A')).toBe(0)
    expect(s.before.get('A')).toBeCloseTo(18)
    expect(s.after.get('B')).toBeCloseTo(30 - 2 - 16)
    expect(s.contextual.has('B')).toBe(true)
    const res = Object.fromEntries(s.pairs.map((p) => [p.id, p.residual]))
    // A→正文 只出现一次，两边都已定：差 (8 + 0 + 16) − 30 = −6；其余都对上
    expect(res).toEqual({ x: 0, y: -6, z: 0, w: 0, v: 0 })
  })

  it('页边距：上边距 = 首行基线 − 行顶到基线；版心按 (行数 + 0.5) 个行距留，估计的每页行数等于档案', () => {
    const body = { size: 12, cjk: true, line: { rule: 'auto' as const, value: 1.5 } }
    const p = solvePage({ pageHeight: 841.89, firstBaseline: 88.1, linesPerPage: 29, body })
    expect(p.top).toBeCloseTo(72.08, 6)
    expect(p.predicted.linesPerPage).toBe(29)
    expect(p.predicted.lastBaseline).toBeCloseTo(743.3, 2)
  })

  it('zip：写进去的文件读得回来（存储、压缩两种）', () => {
    const files = [
      { name: 'a.xml', data: '<a>中文</a>'.repeat(50) },
      { name: 'dir/b.bin', data: new Uint8Array([1, 2, 3]) },
    ]
    const z = readZip(writeZip(files))
    expect(z.get('a.xml')!.read().toString('utf8')).toBe(files[0]!.data)
    expect([...z.get('dir/b.bin')!.read()]).toEqual([1, 2, 3])
  })
})

// ---------------------------------------------------------------- 合成样例论文

describe('导出 Word：合成样例论文', () => {
  const answer: Answer[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
  const raw = ingestFile(path.join(SAMPLE, 'sample.docx'), { imageDir: path.join(tmp, 'img') }).blocks
  const r0 = labelBlocks(raw)
  const answerOf = new Map(raw.map((b, i) => [b.id, answer[i]!.role]))
  const doc = assemble(raw, complete(r0, (id) => answerOf.get(id)!), { title: '城市社区图书馆借阅服务效率研究' })
  const profile = BASE
  const { docx, report } = exportDocx(doc, profile)
  const file = path.join(tmp, 'sample.export.docx')
  fs.writeFileSync(file, docx)

  it('读回来：全文逐字一致，规则贴的角色和原来一致', () => {
    const rt = roundTrip(docx, doc, profile, report)
    console.log(
      `读回来 ${rt.blocks} 块：规则有把握 ${rt.sure}（和原来不一致 ${rt.mismatches.length}），待定 ${rt.pending}（候选里没有原来角色的 ${rt.pendingMiss.length}）` +
        (rt.mismatches.length ? `\n${rt.mismatches.map((m) => `  ${m.id} 原来 ${m.want}，规则贴成 ${m.got}：${m.text}`).join('\n')}` : ''),
    )
    expect(rt.mismatches).toEqual([])
    expect(rt.pendingMiss).toEqual([])
    expect(firstDiff(doc, rt.doc)).toBeUndefined()
    expect(normText(docText(rt.doc))).toBe(normText(docText(doc)))
  })

  it.skipIf(!hasPandoc)('pandoc -t plain 独立取的文字和 docText 一致（空白不计；目录条目是生成的字，按报告扣掉）', () => {
    const footnotes = doc.parts.reduce((a, p) => a + p.footnotes.length, 0)
    const res = comparePlain(pandocOrder(doc, report), pandocPlain(file), footnotes)
    expect(res.ok, JSON.stringify(res.mismatch)).toBe(true)
    expect(res.minePos).toBe(res.minLen)
  })

  it.skipIf(!HAS_BASE || !hasPythonDocx)(baseTitle('python-docx：打开不报错，页面、样式、分节、页码、页眉、表线和档案对得上'), () => {
    const py = pyInspect(file)
    expect(py.xml_errors).toEqual([])
    expect(py.missing_parts).toEqual([])
    expect(py.untyped_parts).toEqual([])
    const item = (part: PartName, prop: Parameters<typeof findItem>[2], opts: Parameters<typeof findItem>[3] = {}) => findItem(profile, part, prop, opts)
    const pt = (part: PartName, prop: Parameters<typeof findItem>[2]) => itemPt(item(part, prop)!)!

    // 分节：封面一节、两份声明各一节、摘要到目录三节、三章、参考文献、致谢
    expect(py.sections.length).toBe(report.counts.sections)
    expect(py.sections.length).toBe(doc.parts.length)
    const paper = paperSize(profile)
    for (const s of py.sections) {
      expect(s.width).toBeCloseTo(paper.width, 0)
      expect(s.height).toBeCloseTo(paper.height, 0)
    }
    const kinds = doc.parts.map((p) => p.kind)
    const firstFront = kinds.indexOf('abstract-zh')
    const firstMain = kinds.indexOf('chapter')
    py.sections.forEach((s, i) => {
      const k = kinds[i]!
      if (k === 'cover' || k === 'declaration') {
        expect(s.pgNum, `${k} 不编页码`).toBeNull()
        expect(s.oddHeader).toBeNull()
      } else {
        const front = i < firstMain
        expect(s.pgNum?.fmt).toBe(front ? 'upperRoman' : 'decimal')
        expect(s.pgNum?.start).toBe(i === firstFront || i === firstMain ? '1' : undefined)
        expect(s.footerFields?.trim()).toBe('PAGE')
        expect(s.evenFooterFields?.trim()).toBe('PAGE')
        expect(s.evenHeader).toBe(doc.meta.title)
      }
      if (i > 0 && k !== 'cover') expect(s.type, `${k} 从奇数页开始`).toBe('oddPage')
      if (k === 'chapter') {
        const h = doc.parts[i]!.blocks[0]!
        expect(s.oddHeader).toBe(`${h.kind === 'heading' ? `${h.label}　` : ''}${h.kind === 'heading' ? h.content.map((x) => ('text' in x ? x.text : '')).join('') : ''}`)
        expect(s.oddHeaderFields).toContain('STYLEREF 1')
      }
    })
    expect(py.sections[firstFront]!.oddHeader).toBe('摘　要')
    expect(py.evenAndOdd).toBe(true)

    // 页面：左右边距照档案；上边距和页眉距按模型换算（首行、页眉基线），版心留 29.5 行
    const main = py.sections[firstMain]!
    expect(main.left).toBeCloseTo(pt('页边距', '左边距'), 2)
    expect(main.right).toBeCloseTo(pt('页边距', '右边距'), 2)
    const bodyBox = { size: 12, cjk: true, line: { rule: 'auto' as const, value: 1.5 } }
    expect(main.top + lineMetrics(bodyBox).above).toBeCloseTo(pt('页边距', '上边距'), 1)
    const lines = item('正文', '数量')!.value as number
    expect(Math.floor((paper.height - main.top - main.bottom) / lineHeight(bodyBox))).toBe(lines)
    const hdrBox = { size: itemSizePt(item('页眉', '字号')!)!, cjk: true, line: { rule: 'auto' as const, value: 1 } }
    expect(main.header + lineMetrics(hdrBox).above).toBeCloseTo(pt('页眉', '位置'), 1)
    expect(py.sections[0]!.top).toBeCloseTo(pt('封面', '上边距'), 1)
    expect(main.docGrid?.type, '档案没有文档网格，不开网格').toBeUndefined()

    // 样式：字体（中文、西文分开）、字号、加粗、对齐、首行缩进、行距
    const S = py.styles
    const check = (id: string, part: PartName, o: { line?: number | [number, string]; level?: number } = {}) => {
      const s = S[id]!
      expect(s, id).toBeDefined()
      const lv = o.level ? { level: o.level } : {}
      const font = item(part, '字体', lv)
      const latin = item(part, '西文字体') ?? item(part, '西文字体', lv)
      const size = item(part, '字号', lv)
      const bold = item(part, '加粗', lv)
      const align = item(part, '对齐', lv)
      if (font) expect(s.eastAsia, `${id} 中文字体`).toBe(font.value)
      if (latin) expect(s.ascii, `${id} 西文字体`).toBe(latin.value)
      if (size) expect(s.size, `${id} 字号`).toBe(itemSizePt(size))
      if (bold) expect(!!s.bold, `${id} 加粗`).toBe(bold.value)
      if (align) expect(s.align, `${id} 对齐`).toBe({ left: 'LEFT', center: 'CENTER', right: 'RIGHT', justify: 'JUSTIFY' }[align.value as string])
      if (o.line !== undefined) {
        const [v, rule] = Array.isArray(o.line) ? o.line : [o.line, 'EXACTLY']
        // Word 里磅值以 1/20 磅（缇）存，差半缇以内算一致
        expect(Math.abs((s.line as number) - v), `${id} 行距 ${s.line} 对 ${v}`).toBeLessThanOrEqual(0.0251)
        expect(s.lineRule, `${id} 行距类型`).toBe(rule)
      }
    }
    expect(item('正文', '行距')!.say).toContain('1.5 倍行距')
    check('Normal', '正文', { line: [1.5, 'ONE_POINT_FIVE'] })
    expect(S.Normal!.firstLine).toBeCloseTo(24, 2)
    check('Heading1', '一级标题', { line: pt('一级标题', '行距') })
    check('Heading2', '二级标题', { line: pt('二级标题', '行距') })
    check('Heading3', '三级标题', { line: pt('三级标题', '行距') })
    check('Heading4', '四级标题')
    for (const lvl of [0, 1, 2, 3]) {
      expect(S[`Heading${lvl + 1}`]!.name).toBe(`Heading ${lvl + 1}`)
      expect(S[`Heading${lvl + 1}`]!.outline).toBe(String(lvl))
    }
    expect(S.Heading1!.firstLine ?? 0).toBe(0)
    check('TOC1', '目录', { level: 1, line: pt('目录', '行距') })
    check('TOC2', '目录', { level: 2, line: pt('目录', '行距') })
    check('TOC3', '目录', { level: 3, line: pt('目录', '行距') })
    expect(S.TOC2!.left).toBeCloseTo(24, 2)
    expect((S.TOC1!.tabs as Record<string, string>[] | null)?.[0]).toMatchObject({ val: 'right', leader: 'dot' })
    check('TableCaption', '表题')
    check('TableText', '表内文字', { line: pt('表内文字', '行距') })
    check('TableNote', '表注', { line: [1, 'SINGLE'] })
    check('FigureCaption', '图题')
    check('FigureNote', '图注', { line: [1, 'SINGLE'] })
    check('Bibliography', '参考文献', { line: pt('参考文献', '行距') })
    expect(S.Bibliography!.firstLine).toBeCloseTo(-pt('参考文献', '悬挂缩进'), 2)
    check('Keywords', '关键词')
    check('AbstractText', '中文摘要', { line: pt('中文摘要', '行距') })
    check('DeclarationText', '声明页', { line: pt('声明页', '行距') })
    check('Header', '页眉', { line: [1, 'SINGLE'] })
    expect(S.Header!.bottomBorder).toMatchObject({ val: 'single', sz: String(Math.round(pt('页眉', '线型') * 8)) })
    check('Footer', '页码')
    expect(S.Citation!.superscript).toBe(true)
    // 正文段落不带直接格式：所有段落的段落属性只有样式（和分节符）
    expect(py.parasWithDirectPPr).toBe(0)
    expect(py.paragraphStyles.Normal).toBeGreaterThan(30)

    // 表：三线表样式的顶线、底线，表头末行的栏目线，表头行重复
    const rule = (level: number) => String(Math.round((item('表格', '线型', { level })!.value as number) * 8))
    expect(S.ThreeLineTable!.tblBorders).toMatchObject({ top: { val: 'single', sz: rule(1) }, bottom: { val: 'single', sz: rule(3) }, insideH: { val: 'nil' }, insideV: { val: 'nil' } })
    const tables = doc.parts.flatMap((p) => p.blocks).filter((b) => b.kind === 'table')
    expect(py.tables.length).toBe(tables.length)
    py.tables.forEach((t, i) => {
      const hr = tables[i]!.kind === 'table' ? tables[i]!.headerRows : 0
      expect(t.style).toBe('ThreeLineTable')
      expect(t.headerRows).toEqual([...Array(hr).keys()])
      expect(new Set(t.midRule.map(([r]) => r))).toEqual(new Set(hr ? [hr - 1] : []))
      for (const [, sz] of t.midRule) expect(sz).toBe(rule(2))
    })

    // 图、脚注、目录域
    expect(py.inlineImages).toBe(doc.parts.flatMap((p) => p.blocks).filter((b) => b.kind === 'figure').length)
    expect(py.footnotes).toBe(doc.parts.reduce((a, p) => a + p.footnotes.length, 0))
    expect(py.footnotePr).toEqual({ numFmt: 'decimalEnclosedCircleChinese', numRestart: 'eachPage' })
    expect(py.tocField).toBe(true)
    expect(py.updateFields).toBe('true')
    console.log(
      `python-docx：${py.sections.length} 节，${py.paragraphs} 段，${py.tables.length} 张表，${py.inlineImages} 张图，${py.footnotes} 个脚注；` +
        `正文页边距 上 ${main.top} 下 ${main.bottom} 左 ${main.left} 右 ${main.right}，页眉距 ${main.header}，页脚距 ${main.footer}（pt）`,
    )
  })

  it.skipIf(!HAS_BASE)(baseTitle('报告：没写进 Word 的格式项、默认值、换算偏差都列出来，生成的字单列'), () => {
    const unused = new Set(report.unusedItems.map((x) => x.id))
    // 内容性规则不是排版设置
    expect(unused.has('kw.count')).toBe(true)
    // 引用标注的小五号没有写进样式（Word 的上标会自动缩小）
    expect(unused.has('cite.size')).toBe(true)
    // 写进 Word 的不在里面
    for (const id of ['body.size', 'body.pitch', 'h1.font', 'gap.h2-body', 'table.rule-mid', 'header.content', 'pagenum.format', 'fn.label']) expect(unused.has(id), id).toBe(false)
    expect(report.warnings.some((w) => w.includes('目录条目'))).toBe(true)
    expect(report.generated.filter((g) => g.where === '目录').length).toBe(report.counts.tocEntries)
    // 换算：和正文相邻的那几对是照顾到的
    for (const id of ['gap.body-h2', 'gap.h2-body', 'gap.body-tcap', 'gap.tsrc-body', 'gap.ref-ref']) {
      const p = report.spacing.pairs.find((x) => x.id === id && x.count > 0)
      expect(p, id).toBeDefined()
      expect(Math.abs(p!.residual), id).toBeLessThan(0.05)
    }
    for (const x of report.predicted) expect(Math.abs(x.predicted - x.target), x.id).toBeLessThan(0.06)
  })

  it('命令行 nlfm export：写出 docx，--json 给报告；同样的输入同样的字节', () => {
    const docFile = path.join(tmp, 'doc.json')
    fs.writeFileSync(docFile, JSON.stringify(doc))
    const out = path.join(tmp, 'cli.docx')
    const r = spawnSync(process.execPath, [BIN, 'export', docFile, '--profile', BASE.id, '--out', out, '--json'], { encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    const j = JSON.parse(r.stdout)
    expect(j.docx).toBe(out)
    expect(j.counts).toEqual(report.counts)
    expect(Buffer.compare(fs.readFileSync(out), Buffer.from(docx))).toBe(0)
    const bad = spawnSync(process.execPath, [BIN, 'export', docFile], { encoding: 'utf8' })
    expect(bad.status).toBe(2)
  })
})

// ---------------------------------------------------------------- 用户论文（只在系统临时目录里）

describe.skipIf(!THESIS)(skipTitle('导出 Word：用户论文（整本）', { NLFM_THESIS_DIR: THESIS }), () => {
  it.skipIf(!HAS_BASE)(baseTitle('导出、读回来、pandoc、python-docx'), () => {
    const doc = thesisDoc(THESIS!)
    const t0 = performance.now()
    const { docx, report } = exportDocx(doc, BASE)
    const ms = Math.round(performance.now() - t0)
    const file = path.join(tmp, 'thesis.export.docx')
    fs.writeFileSync(file, docx)

    const rt = roundTrip(docx, doc, BASE, report)
    expect(firstDiff(doc, rt.doc)).toBeUndefined()
    expect(normText(docText(rt.doc))).toBe(normText(docText(doc)))
    if (hasPandoc) {
      const res = comparePlain(pandocOrder(doc, report), pandocPlain(file), doc.parts.reduce((a, p) => a + p.footnotes.length, 0))
      expect(res.ok, JSON.stringify(res.mismatch)).toBe(true)
    }
    let py: PyReport | undefined
    if (hasPythonDocx) {
      py = pyInspect(file)
      expect(py.xml_errors).toEqual([])
      expect(py.missing_parts).toEqual([])
      expect(py.parasWithDirectPPr).toBe(0)
      expect(py.sections.length).toBe(report.counts.sections)
    }
    const c = report.counts
    const tocWant = doc.parts.filter((p) => p.kind === 'chapter' || p.kind === 'references' || p.kind === 'appendix' || p.kind === 'acknowledgements' || p.kind === 'achievements').flatMap((p) => tocHeadings(shiftAppendix(p), 3)).length
    expect(report.generated.filter((g) => g.where === '目录').length).toBe(tocWant)
    console.log(
      `用户论文：${doc.parts.length} 个部分，导出 ${c.sections} 节、${c.paragraphs} 段（python-docx 读到 ${py?.paragraphs ?? '没测'}）、${c.headings} 个标题、${c.tables} 张表、${c.figures} 张图、` +
        `${c.footnotes} 个脚注、${c.equations} 个公式、目录条目 ${c.tocEntries}；${(report.bytes / 1024).toFixed(1)} KB，${ms}ms\n` +
        `读回来 ${rt.blocks} 块：规则有把握 ${rt.sure}（和原来不一致 ${rt.mismatches.length}），待定 ${rt.pending}` +
        (rt.mismatches.length ? `\n${rt.mismatches.map((m) => `  ${m.id} 原来 ${m.want}，规则贴成 ${m.got}：${m.text}`).join('\n')}` : '') +
        `\n警告：\n${report.warnings.map((w) => `  ${w}`).join('\n')}`,
    )
  })
})
