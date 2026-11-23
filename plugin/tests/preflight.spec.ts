/**
 * 交付前核对（P14 第 6 项，src/preflight.ts）的回归：
 * - 照常排出来的 PDF 和 Word（真引擎排合成样例论文，要 NLFM_FONTS；两种标题编号写法的档案）：ok、一个问题都没有；
 * - 反例：参考文献、标题丢了编号，PDF 和 Word 里有康熙部首，Word 里有隐藏、白色的字 → 不 ok，各自报出来；
 *   原稿自己跳号、缺号、本来就有康熙部首 → 记成原稿的问题，ok 仍为 true；排版时拿掉了块造成的跳号 → 算排版的；
 * - 手写的 PDF：白字、被后画的色块盖住、页面外、文字模式 3、康熙部首（ToUnicode 指到 U+2F42）都认得出；黑底白字、下划线不误报；
 * - Word 的自动编号（w:numPr）：编号对就过，起始号错了报出来；
 * - 没有 mutool：PDF 文字层写进 notChecked，不当成查过。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Doc, type Engine, engine, type FlowEntry, type Profile } from '../src/engine.ts'
import { captionNumber, headingNumber, type Preflight, preflight, refNumber, unzip } from '../src/preflight.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
const FONTS = process.env.NLFM_FONTS
const HAS_MUTOOL = (() => {
  try {
    execFileSync('mutool', ['-v'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()

let e: Engine
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-preflight-test-'))
beforeAll(async () => { e = await engine() })
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

type Block = Doc['parts'][number]['blocks'][number]
const blocks = (d: Doc) => d.parts.flatMap((p) => p.blocks as Block[])
const typesetIssues = (r: Preflight) => r.issues.filter((i) => i.owner === 'typeset')

/** 合成样例论文：读 docx、按标准答案贴角色、装配。 */
function sampleDoc(): Doc {
  const answer: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
  const raw = e.ingestFile(path.join(SAMPLE, 'sample.docx'), { imageDir: path.join(tmp, 'img') }).blocks
  const r0 = e.labelBlocks(raw)
  const role = new Map(raw.map((b, i) => [b.id, answer[i]!.role]))
  const labels = { ...r0.sure, ...Object.fromEntries(r0.pending.map((p) => [p.id, role.get(p.id)!])) }
  return e.assemble(raw, labels, { title: '城市社区图书馆借阅服务效率研究' })
}

/** 只存不压的 zip（改过的 Word 重新打包用）。 */
function zipStore(files: Map<string, Buffer>): Buffer {
  const out: Buffer[] = []
  const central: Buffer[] = []
  let off = 0
  for (const [name, data] of files) {
    const n = Buffer.from(name)
    const crc = zlib.crc32(data)
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(data.length, 18)
    lh.writeUInt32LE(data.length, 22)
    lh.writeUInt16LE(n.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(data.length, 20)
    ch.writeUInt32LE(data.length, 24)
    ch.writeUInt16LE(n.length, 28)
    ch.writeUInt32LE(off, 42)
    out.push(lh, n, data)
    central.push(ch, n)
    off += 30 + n.length + data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.size, 8)
  end.writeUInt16LE(files.size, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(off, 16)
  return Buffer.concat([...out, cd, end])
}

/** 改 Word 的 document.xml（可另加文件），重新打包。 */
function patchDocx(docx: Uint8Array, edit: (xml: string) => string, extra: Record<string, string> = {}): Uint8Array {
  const files = unzip(docx)
  files.set('word/document.xml', Buffer.from(edit(files.get('word/document.xml')!.toString('utf8'))))
  for (const [k, v] of Object.entries(extra)) files.set(k, Buffer.from(v))
  return zipStore(files)
}

/** 手写一页 PDF：F1 是 Helvetica；F2 也是 Helvetica，但 ToUnicode 把“A”指到康熙部首 U+2F42（⽂）。 */
function handPdf(content: string): Uint8Array {
  const cmap = [
    '/CIDInit /ProcSet findresource begin 12 dict begin begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def /CMapName /Adobe-Identity-UCS def /CMapType 2 def',
    '1 begincodespacerange <00> <FF> endcodespacerange',
    '1 beginbfchar <41> <2F42> endbfchar',
    'endcmap CMapName currentdict /CMap defineresource pop end end',
  ].join('\n')
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 7 0 R >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
    `<< /Length ${Buffer.byteLength(cmap)} >>\nstream\n${cmap}\nendstream`,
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

const EMPTY: Doc = { version: 1, meta: {}, parts: [] }

describe('编号的读法', () => {
  it('标题、图表题、参考文献开头的编号读成数值；年份、续表不当编号', () => {
    expect(headingNumber('第十二章结论')?.path).toEqual([12])
    expect(headingNumber('Chapter3Method')?.path).toEqual([3])
    expect(headingNumber('2.3.1样本')?.path).toEqual([2, 3, 1])
    expect(headingNumber('（三）对策')?.own).toBe(3)
    expect(headingNumber('附录A问卷')).toMatchObject({ path: [1], appendix: true })
    expect(headingNumber('2020年以来的变化')).toBeUndefined()
    expect(captionNumber('表 3-2 样本分馆效率均值')).toMatchObject({ word: '表', path: [3, 2] })
    expect(captionNumber('Figure 1.1 Route')).toMatchObject({ word: 'Figure', path: [1, 1] })
    expect(captionNumber('图A1 问卷结构')).toMatchObject({ letter: 'A', path: [1] })
    expect(captionNumber('续表3-2 样本')).toBeUndefined()
    expect(refNumber('［12］')?.own).toBe(12)
    expect(refNumber('3.')?.own).toBe(3)
    expect(refNumber('7')?.own).toBe(7)
    expect(refNumber('2020年统计公报')).toBeUndefined()
  })
})

describe.skipIf(!HAS_MUTOOL)('PDF 文字层（手写的 PDF，要 mutool）', () => {
  const content = [
    'BT /F1 12 Tf 72 760 Td (Visible) Tj ET',
    '0 g 72 755 40 0.6 re f', // 下划线：后画的细条，不算盖住
    '1 1 1 rg BT /F1 12 Tf 72 730 Td (WhiteText) Tj ET',
    '0 0 0 rg 72 690 200 30 re f 1 1 1 rg BT /F1 12 Tf 80 700 Td (OnDark) Tj ET', // 黑底白字看得见
    '0 0 0 rg BT /F1 12 Tf 72 650 Td (Covered) Tj ET 1 1 1 rg 70 645 80 20 re f',
    '0 0 0 rg BT /F1 12 Tf 650 600 Td (Offpage) Tj ET',
    'BT 3 Tr /F1 12 Tf 72 560 Td (Mode3) Tj ET',
    'BT 0 Tr /F2 12 Tf 72 520 Td (A) Tj ET',
  ].join('\n')

  it('白字、被盖住、页面外、文字模式 3 各报一条；康熙部首报出来；黑底白字、下划线不报', async () => {
    const r = await preflight(e, { pdf: handPdf(content), map: [], doc: EMPTY })
    const inv = r.issues.filter((i) => i.check === 'invisible')
    const one = (re: RegExp) => inv.filter((i) => re.test(i.what))
    expect(one(/白色/)).toHaveLength(1)
    expect(one(/白色/)[0]!.what).toContain('WhiteText')
    expect(one(/盖住/)[0]!.what).toContain('Covered')
    expect(one(/页面外/)[0]!.what).toContain('Offpage')
    expect(one(/文字模式 3/)[0]!.what).toContain('Mode3')
    expect(inv).toHaveLength(4)
    expect(inv.every((i) => i.where === 'pdf' && i.page === 1 && i.owner === 'typeset')).toBe(true)
    expect(inv.map((i) => i.what).join('\n')).not.toMatch(/OnDark|Visible/)
    const kx = r.issues.filter((i) => i.check === 'kangxi')
    expect(kx).toHaveLength(1)
    expect(kx[0]!.what).toContain('⽂')
    expect(r.ok).toBe(false)
    expect(r.notChecked).toBeUndefined()
    expect(r.counted.pdfChars).toBe('VisibleWhiteTextOnDarkCoveredOffpageMode3A'.length)
  })

  it('原稿里本来就有的康熙部首算原稿的', async () => {
    const doc: Doc = { version: 1, meta: { title: '⽂' }, parts: [] }
    const r = await preflight(e, { pdf: handPdf('BT /F2 12 Tf 72 520 Td (A) Tj ET'), map: [], doc })
    expect(r.issues).toEqual([expect.objectContaining({ check: 'kangxi', owner: 'source' })])
    expect(r.ok).toBe(true)
  })
})

it('没有 mutool：PDF 文字层写进 notChecked，不当成查过', async () => {
  const r = await preflight(e, { pdf: handPdf('1 1 1 rg BT /F1 12 Tf 72 730 Td (WhiteText) Tj ET'), map: [], doc: EMPTY, mutool: path.join(tmp, 'no-such-mutool') })
  expect(r.notChecked?.join('')).toMatch(/文字层.*没查/)
  expect(r.issues).toEqual([])
  expect(r.counted.pdfChars).toBe(0)
})

describe.skipIf(!FONTS)('真引擎排出来的 PDF 和 Word（要 NLFM_FONTS）', () => {
  let doc: Doc
  let fonts: ReturnType<Engine['fontTableFromDir']>
  let generic: Profile
  const out = new Map<string, { pdf: Uint8Array; map: FlowEntry[]; docx: Uint8Array }>()
  const build = async (d: Doc, p: Profile) => {
    const r = await e.typeset(d, p, { fonts })
    return { pdf: r.pdf, map: r.map, docx: e.exportDocx(d, p, {}).docx }
  }
  beforeAll(async () => {
    doc = sampleDoc()
    fonts = e.fontTableFromDir(FONTS!)
    generic = e.BUILTIN_PROFILES['generic-cn']!
    out.set('generic', await build(doc, generic))
  }, 120_000)

  it('照常排的：标题、图表题、参考文献的编号齐全连续，文字层干净，Word 也是；一个问题都没有', async () => {
    const g = out.get('generic')!
    const r = await preflight(e, { pdf: g.pdf, map: g.map, doc, docx: g.docx })
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
    expect(r.notChecked).toBeUndefined()
    // 样例论文：27 个带编号的标题（含 Word 自动编号来的及两处“（一）”“（二）”四级标题）、6 个图表题、14 条参考文献（[7] 起是 Word 自动编号）
    expect(r.counted).toMatchObject({ headings: 27, captions: 6, refs: 14 })
    expect(r.counted.pdfChars).toBeGreaterThan(10_000)
    expect(r.counted.wordChars).toBeGreaterThan(8_000)
  }, 60_000)

  it('档案改了标题编号的写法（“第一章”印成“1”）：数值没变就过', async () => {
    // 内置档案里一级标题编号写成阿拉伯数字的那一份（样例论文原稿写的是“第一章”）
    const p = Object.values(e.BUILTIN_PROFILES).find((x) => e.findItem(x, '一级标题', '编号格式')?.value === '1')!
    expect(p).toBeDefined()
    const b = await build(doc, p)
    const r = await preflight(e, { pdf: b.pdf, map: b.map, doc, docx: b.docx })
    expect(r.issues).toEqual([])
    expect(r.ok).toBe(true)
  }, 120_000)

  // 每条都对整本成品跑 mutool（trace 和取字）并解析、拆装 docx，单独跑一条一秒上下；机器吃紧时（P15：发布树的测试和真跑同时开、
  // 换页 4.6G）一条拖了 489 秒。照这一组别的重测试给 120 秒
  const HEAVY_MS = 120_000
  describe('反例', () => {
    // 原稿：表 3.3 改成表 3.5（原稿自己跳号）
    // 成品：第 3 条参考文献、“研究内容与方法”这一节丢了编号，正文里混进一个康熙部首 ⽂
    let src: Doc
    let bad: Doc
    let pdfBad: Awaited<ReturnType<typeof build>>
    beforeAll(async () => {
      src = structuredClone(doc)
      for (const b of blocks(src)) {
        if (b.kind === 'table' && b.caption?.content[0]?.t === 'text' && /^表\s*3\.3/.test(b.caption.content[0].text)) b.caption.content[0].text = b.caption.content[0].text.replace('3.3', '3.5')
      }
      bad = structuredClone(src)
      const bb = blocks(bad)
      delete (bb.filter((b) => b.kind === 'ref')[2] as { label?: string }).label
      delete (bb.find((b) => b.kind === 'heading' && e.inlineText(b.content).includes('研究内容与方法')) as { label?: string }).label
      const para = bb.find((b) => b.kind === 'paragraph' && b.role === 'body' && b.content[0]?.t === 'text' && b.content[0].text.length > 20)!
      if (para.kind === 'paragraph' && para.content[0]?.t === 'text') para.content[0].text = `⽂${para.content[0].text}`
      pdfBad = await build(bad, generic)
    }, 120_000)

    it('成品丢了编号、有康熙部首：PDF 和 Word 各报出来，原稿的跳号记成原稿的；ok 为 false', async () => {
      const r = await preflight(e, { pdf: pdfBad.pdf, map: pdfBad.map, doc: src, docx: pdfBad.docx })
      expect(r.ok).toBe(false)
      const ts = typesetIssues(r)
      const num = (where: 'pdf' | 'word') => ts.filter((i) => i.check === 'numbering' && i.where === where).map((i) => i.what)
      for (const where of ['pdf', 'word'] as const) {
        expect(num(where)).toHaveLength(2)
        expect(num(where).find((x) => x.startsWith('参考文献'))).toMatch(/没有编号（原稿是“\[3\]”）/)
        expect(num(where).find((x) => x.startsWith('二级标题'))).toMatch(/研究内容与方法.*没有编号（原稿是“1\.2”）/)
      }
      expect(ts.filter((i) => i.check === 'numbering' && i.where === 'pdf').every((i) => typeof i.page === 'number')).toBe(true)
      expect(ts.filter((i) => i.check === 'kangxi').map((i) => i.where).sort()).toEqual(['pdf', 'word'])
      const source = r.issues.filter((i) => i.owner === 'source')
      expect(source).toEqual([expect.objectContaining({ check: 'numbering', what: '原稿表题编号从“表3-2”跳到“表3.5”' })])
      expect(r.issues.every((i) => [...i.what.matchAll(/“([^”]*)”/g)].every((m) => [...m[1]!].length <= 21))).toBe(true)
    }, HEAVY_MS)

    it('同一份成品按它自己的原稿查：缺号、跳号、康熙部首都是原稿带来的，ok 为 true', async () => {
      const r = await preflight(e, { pdf: pdfBad.pdf, map: pdfBad.map, doc: bad, docx: pdfBad.docx })
      expect(typesetIssues(r)).toEqual([])
      expect(r.ok).toBe(true)
      const what = r.issues.map((i) => i.what).join('\n')
      expect(what).toContain('原稿这条参考文献没有编号')
      expect(what).toContain('原稿二级标题编号从“1.1”跳到“1.3”')
      expect(what).toContain('原稿表题编号从“表3-2”跳到“表3.5”')
      expect(r.issues.filter((i) => i.check === 'kangxi').map((i) => i.where).sort()).toEqual(['pdf', 'word'])
    }, HEAVY_MS)

    it('排版时拿掉了一节标题（给了拿掉以前的原稿）：跳号算排版的', async () => {
      const g = out.get('generic')!
      const dropped = structuredClone(doc)
      for (const p of dropped.parts) p.blocks = p.blocks.filter((b) => !(b.kind === 'heading' && e.inlineText(b.content).includes('研究内容与方法')))
      const r = await preflight(e, { pdf: g.pdf, map: g.map, doc: dropped, original: doc })
      expect(typesetIssues(r).map((i) => i.what)).toEqual(['二级标题编号从“1.1”跳到“1.3”（原稿这里是连续的，排版时拿掉了中间的块）'])
      expect(r.ok).toBe(false)
    }, HEAVY_MS)

    it('Word 里隐藏的字、白字报出来；黑底白字不报', async () => {
      const g = out.get('generic')!
      const docx = patchDocx(g.docx, (xml) => {
        const at = xml.lastIndexOf('<w:sectPr') // 正文最后的分节属性（前面段落里的分节符也叫 w:sectPr）
        return xml.slice(0, at) +
          '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>隐藏起来的字</w:t></w:r><w:r><w:rPr><w:color w:val="FFFFFF"/></w:rPr><w:t>白色的字</w:t></w:r>' +
            '<w:r><w:rPr><w:color w:val="FFFFFF"/><w:shd w:val="clear" w:color="auto" w:fill="000000"/></w:rPr><w:t>黑底白字</w:t></w:r></w:p>' + xml.slice(at)
      })
      const r = await preflight(e, { pdf: g.pdf, map: g.map, doc, docx })
      expect(r.issues.map((i) => `${i.check}|${i.where}|${i.what}`)).toEqual([
        'invisible|word|Word 正文里 6 个字设成了隐藏文字（w:vanish）（“隐藏起来的字”）',
        'invisible|word|Word 正文里 4 个字和底色一样（看不见）（“白色的字”）',
      ])
      expect(r.ok).toBe(false)
    }, HEAVY_MS)

    it('Word 的参考文献改用自动编号（w:numPr）：编号对就过，起始号错了报出来', async () => {
      const g = out.get('generic')!
      const numbering = (start: string) =>
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:abstractNum w:abstractNumId="9"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="[%1]"/></w:lvl></w:abstractNum>' +
        `<w:num w:numId="9"><w:abstractNumId w:val="9"/>${start}</w:num></w:numbering>`
      // 拿掉手打的“[n] ”，段落属性里加自动编号（最后一条的段落属性里还有分节符）
      const auto = (xml: string) =>
        xml.replace(
          /<w:pPr><w:pStyle w:val="Bibliography"\/>((?:<w:sectPr>[\s\S]*?<\/w:sectPr>)?)<\/w:pPr><w:r><w:t xml:space="preserve">\[\d+\] <\/w:t><\/w:r>/g,
          '<w:pPr><w:pStyle w:val="Bibliography"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="9"/></w:numPr>$1</w:pPr>',
        )
      expect(auto(Buffer.from(unzip(g.docx).get('word/document.xml')!).toString('utf8')).match(/w:numId w:val="9"/g)).toHaveLength(14)
      const okR = await preflight(e, { pdf: g.pdf, map: g.map, doc, docx: patchDocx(g.docx, auto, { 'word/numbering.xml': numbering('') }) })
      expect(okR.issues).toEqual([])
      const off = await preflight(e, { pdf: g.pdf, map: g.map, doc, docx: patchDocx(g.docx, auto, { 'word/numbering.xml': numbering('<w:lvlOverride w:ilvl="0"><w:startOverride w:val="2"/></w:lvlOverride>') }) })
      const word = off.issues.filter((i) => i.where === 'word')
      expect(word).toHaveLength(14)
      expect(word[0]!.what).toMatch(/在 Word 里编号印成“\[2\]”，原稿是“\[1\]”/)
      expect(off.ok).toBe(false)
    }, HEAVY_MS)
  })
})
