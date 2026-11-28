import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { docFormatFallback, docxFormat, ingestDoc, inlineText } from '../src/index.ts'

const tmpDirs: string[] = []
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})

function mkTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

function withNoConverter<T>(fn: () => T): T {
  const prev = process.env.NLFM_DOC_CONVERTER
  process.env.NLFM_DOC_CONVERTER = 'none'
  try {
    return fn()
  } finally {
    if (prev === undefined) delete process.env.NLFM_DOC_CONVERTER
    else process.env.NLFM_DOC_CONVERTER = prev
  }
}

interface SyntheticSectionSpec {
  /** 该节结束处的字符位置 CP（最后一节一般等于 ccpText + 1） */
  endCp: number
  /** 若为 null，写 fcSepx = -1（走 MS-DOC 标准默认 SEP）；若给定 Buffer，写入 WordDocument 并在 Sed 中指向它（自动前置 2B cb，除非 rawSepx=true） */
  grpprl?: Buffer | null
  /** 测试越界用：显式指定 Sed 里的 fcSepx 值 */
  overrideFcSepx?: number
  /** 测试截断用：直接把原始字节（含自定义 cb）写入 sepx 位置 */
  rawSepxBytes?: Buffer
}

/**
 * 构造符合 [MS-CFB] 与 [MS-DOC] 的合成 OLE2 二进制 .doc：
 * 支持可选的 PlcfSed（FIB RgFcLcb97 第 6 项）及多节 Sepx grpprl。
 */
function buildOle2DocWithSections(
  mainStream: string,
  opts: {
    sections?: SyntheticSectionSpec[]
    overrideFcPlcfsed?: number
    overrideLcbPlcfsed?: number
  } = {},
): Buffer {
  const textBytes = Buffer.from(mainStream, 'utf16le')
  const textOffset = 0x200

  // 计算各节 Sepx 在 WordDocument 流中紧随文本之后的偏移
  const sepxChunks: Buffer[] = []
  const sepxOffsets: number[] = []
  let curWordOff = textOffset + textBytes.length
  if (curWordOff % 2 !== 0) {
    sepxChunks.push(Buffer.alloc(1, 0))
    curWordOff += 1
  }

  for (const sec of opts.sections ?? []) {
    if (sec.overrideFcSepx !== undefined) {
      sepxOffsets.push(sec.overrideFcSepx)
    } else if (sec.rawSepxBytes) {
      sepxOffsets.push(curWordOff)
      sepxChunks.push(sec.rawSepxBytes)
      curWordOff += sec.rawSepxBytes.length
    } else if (sec.grpprl) {
      sepxOffsets.push(curWordOff)
      const cbBuf = Buffer.alloc(2)
      cbBuf.writeUInt16LE(sec.grpprl.length, 0)
      sepxChunks.push(cbBuf, sec.grpprl)
      curWordOff += 2 + sec.grpprl.length
    } else {
      sepxOffsets.push(-1)
    }
  }

  const sepxTotal = Buffer.concat(sepxChunks)
  const rawWordLen = textOffset + textBytes.length + sepxTotal.length
  const wordDocLen = Math.max(4096, Math.ceil(rawWordLen / 512) * 512)
  const wordDoc = Buffer.alloc(wordDocLen, 0)

  wordDoc.writeUInt16LE(0xa5ec, 0x00) // wIdent
  wordDoc.writeUInt16LE(0x00c1, 0x02) // nFib
  wordDoc.writeUInt16LE(0x0200, 0x0a) // fWhichTblStm = 1 (1Table)
  wordDoc.writeUInt32LE(textOffset, 0x18)
  wordDoc.writeUInt32LE(textOffset + textBytes.length, 0x1c)

  const totalCp = textBytes.length / 2
  wordDoc.writeUInt16LE(14, 0x20) // csw
  wordDoc.writeUInt16LE(22, 0x3e) // cslw
  wordDoc.writeInt32LE(totalCp, 0x40 + 12) // ccpText

  textBytes.copy(wordDoc, textOffset)
  if (sepxTotal.length > 0) {
    sepxTotal.copy(wordDoc, textOffset + textBytes.length)
  }

  // 构造 1Table：先放 CLX，再放可选的 PlcfSed
  const clx = Buffer.alloc(1 + 4 + 16, 0)
  clx[0] = 0x02
  clx.writeUInt32LE(16, 1)
  clx.writeUInt32LE(0, 5)
  clx.writeUInt32LE(totalCp, 9)
  clx.writeUInt32LE(textOffset, 15)

  let plcSedBuf: Buffer = Buffer.alloc(0)
  if (opts.sections && opts.sections.length > 0) {
    const n = opts.sections.length
    plcSedBuf = Buffer.alloc((n + 1) * 4 + n * 12, 0)
    plcSedBuf.writeUInt32LE(0, 0)
    for (let i = 0; i < n; i += 1) {
      plcSedBuf.writeUInt32LE(opts.sections[i]!.endCp, (i + 1) * 4)
      const sedOff = (n + 1) * 4 + i * 12
      plcSedBuf.writeInt16LE(0, sedOff) // fn
      plcSedBuf.writeInt32LE(sepxOffsets[i]!, sedOff + 2) // fcSepx
      plcSedBuf.writeInt16LE(0, sedOff + 6) // fnMpr
      plcSedBuf.writeInt32LE(-1, sedOff + 8) // fcMpr
    }
  }

  // FibRgFcLcb97: at 0x98, cbRgFcLcb = 93, fcLcbStart = 0x9a
  wordDoc.writeUInt16LE(93, 0x98)
  const fcLcbStart = 0x9a
  // Pair #6: fcPlcfsed / lcbPlcfsed
  const fcPlcfsed = opts.overrideFcPlcfsed ?? (plcSedBuf.length > 0 ? clx.length : 0)
  const lcbPlcfsed = opts.overrideLcbPlcfsed ?? plcSedBuf.length
  wordDoc.writeUInt32LE(fcPlcfsed, fcLcbStart + 6 * 8)
  wordDoc.writeUInt32LE(lcbPlcfsed, fcLcbStart + 6 * 8 + 4)

  // Pair #33: fcClx / lcbClx
  wordDoc.writeUInt32LE(0, fcLcbStart + 33 * 8)
  wordDoc.writeUInt32LE(clx.length, fcLcbStart + 33 * 8 + 4)

  const rawTable = Buffer.concat([clx, plcSedBuf])
  const tableStreamLen = Math.max(4096, Math.ceil(rawTable.length / 512) * 512)
  const tableStream = Buffer.alloc(tableStreamLen, 0)
  rawTable.copy(tableStream, 0)

  const sectorSize = 512
  const wordSectors = wordDoc.length / sectorSize
  const tableSectors = tableStream.length / sectorSize
  const wordStartSec = 2
  const tableStartSec = wordStartSec + wordSectors

  const header = Buffer.alloc(sectorSize, 0)
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0)
  header.writeUInt16LE(0x003e, 0x18)
  header.writeUInt16LE(0x0003, 0x1a)
  header.writeUInt16LE(0xfffe, 0x1c)
  header.writeUInt16LE(9, 0x1e)
  header.writeUInt16LE(6, 0x20)
  header.writeUInt32LE(1, 0x2c)
  header.writeUInt32LE(1, 0x30)
  header.writeUInt32LE(4096, 0x38)
  header.writeUInt32LE(0xfffffffe, 0x3c)
  header.writeUInt32LE(0xfffffffe, 0x44)
  header.fill(0xff, 0x4c, 0x200)
  header.writeUInt32LE(0, 0x4c)

  const fat = Buffer.alloc(sectorSize, 0xff)
  fat.writeUInt32LE(0xfffffffd, 0 * 4)
  fat.writeUInt32LE(0xfffffffe, 1 * 4)
  for (let i = 0; i < wordSectors; i += 1) {
    const sec = wordStartSec + i
    fat.writeUInt32LE(i + 1 < wordSectors ? sec + 1 : 0xfffffffe, sec * 4)
  }
  for (let i = 0; i < tableSectors; i += 1) {
    const sec = tableStartSec + i
    fat.writeUInt32LE(i + 1 < tableSectors ? sec + 1 : 0xfffffffe, sec * 4)
  }

  const dir = Buffer.alloc(sectorSize, 0)
  const writeDirEntry = (idx: number, name: string, objType: number, startSec: number, size: number) => {
    const off = idx * 128
    const nameUtf16 = Buffer.from(`${name}\0`, 'utf16le')
    nameUtf16.copy(dir, off)
    dir.writeUInt16LE(nameUtf16.length, off + 64)
    dir[off + 66] = objType
    dir[off + 67] = 1
    dir.writeInt32LE(-1, off + 68)
    dir.writeInt32LE(-1, off + 72)
    dir.writeInt32LE(idx === 0 ? 1 : -1, off + 76)
    dir.writeUInt32LE(startSec, off + 116)
    dir.writeUInt32LE(size, off + 120)
  }
  writeDirEntry(0, 'Root Entry', 5, 0xfffffffe, 0)
  writeDirEntry(1, 'WordDocument', 2, wordStartSec, rawWordLen)
  writeDirEntry(2, '1Table', 2, tableStartSec, rawTable.length)
  dir.writeInt32LE(2, 128 + 72)

  return Buffer.concat([header, fat, dir, wordDoc, tableStream])
}

function sprmU8(code: number, val: number): Buffer {
  const b = Buffer.alloc(3)
  b.writeUInt16LE(code, 0)
  b[2] = val & 0xff
  return b
}

function sprmU16(code: number, val: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt16LE(code, 0)
  b.writeUInt16LE(val, 2)
  return b
}

function sprmI16(code: number, val: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt16LE(code, 0)
  b.writeInt16LE(val, 2)
  return b
}

function toRtfUnicode(s: string): string {
  return [...s]
    .map((ch) => {
      const cp = ch.codePointAt(0)!
      if (cp < 128) return ch
      const signed = cp > 32767 ? cp - 65536 : cp
      return `\\u${signed}?`
    })
    .join('')
}

describe('P22 异构 .doc 格式回退提取器（docFormatFallback & 无转换器 docxFormat）', () => {
  it('1. Word 2003 XML（<w:wordDocument> 与 Flat OPC <pkg:package>）：多节页边距/纸型/页眉、样式继承链与段落 resolved', () => {
    const dir = mkTmpDir('nlfm-p22-wml-')
    const wmlPath = path.join(dir, 'cover-and-body.doc')
    fs.writeFileSync(
      wmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Word.Document"?>
<w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml" xmlns:wx="http://schemas.microsoft.com/office/word/2003/auxHint">
  <w:styles>
    <w:docDefaults>
      <w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:h-ansi="Times New Roman" w:fareast="宋体"/><w:sz w:val="24"/></w:rPr></w:rPrDefault>
      <w:pPrDefault><w:pPr><w:spacing w:line="360" w:line-rule="auto"/></w:pPr></w:pPrDefault>
    </w:docDefaults>
    <w:style w:type="paragraph" w:default="on" w:styleId="Normal">
      <w:name w:val="Normal"/>
      <w:pPr><w:jc w:val="both"/></w:pPr>
    </w:style>
    <w:style w:type="paragraph" w:styleId="HeadingBase">
      <w:name w:val="Heading Base"/>
      <w:basedOn w:val="Normal"/>
      <w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="120"/></w:pPr>
      <w:rPr><w:rFonts w:fareast="黑体"/><w:b/></w:rPr>
    </w:style>
    <w:style w:type="paragraph" w:styleId="Heading1">
      <w:name w:val="heading 1"/>
      <w:basedOn w:val="HeadingBase"/>
      <w:pPr><w:outlineLvl w:val="0"/></w:pPr>
      <w:rPr><w:sz w:val="32"/></w:rPr>
    </w:style>
  </w:styles>
  <w:body>
    <w:p>
      <w:pPr>
        <w:jc w:val="center"/>
        <w:sectPr>
          <w:titlePg/>
          <w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/>
          <w:pgMar w:top="1701" w:bottom="1701" w:left="1701" w:right="1701" w:gutter="0" w:header="850" w:footer="850"/>
        </w:sectPr>
      </w:pPr>
      <w:r><w:rPr><w:rFonts w:eastAsia="黑体"/><w:sz w:val="44"/><w:b/></w:rPr><w:t>示例理工大学硕士学位论文</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>第一章 绪论</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:ind w:first-line-chars="200" w:first-line="480"/><w:spacing w:line="400" w:line-rule="exact"/></w:pPr>
      <w:r><w:rPr><w:i/></w:rPr><w:t>本文构建研究假设并进行实证检验。</w:t></w:r>
    </w:p>
    <w:sectPr>
      <w:hdr w:type="odd"><w:p><w:r><w:t>示例理工大学硕士学位论文</w:t></w:r></w:p></w:hdr>
      <w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/>
      <w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800" w:gutter="284" w:header="851" w:footer="992"/>
    </w:sectPr>
  </w:body>
</w:wordDocument>`,
      'utf8',
    )

    // ingestDoc 保持 100% 兼容
    const ing = ingestDoc(wmlPath, { pureParser: true })
    expect(ing.blocks.map((b) => inlineText(b.content!))).toEqual([
      '示例理工大学硕士学位论文',
      '第一章 绪论',
      '本文构建研究假设并进行实证检验。',
    ])

    const checkFmt = (fmt: any) => {
      expect(fmt.sections).toHaveLength(2)
      expect(fmt.sections[0]).toMatchObject({
        index: 1,
        differentFirstPage: true,
        page: { widthPt: 595.3, heightPt: 841.9, orientation: 'portrait' },
        margins: { topPt: 85.05, bottomPt: 85.05, leftPt: 85.05, rightPt: 85.05, gutterPt: 0, headerPt: 42.5, footerPt: 42.5 },
      })
      expect(fmt.sections[1]).toMatchObject({
        index: 2,
        page: { widthPt: 595.3, heightPt: 841.9, paper: '595.3 × 841.9 pt', orientation: 'portrait' },
        margins: { topPt: 72, bottomPt: 72, leftPt: 90, rightPt: 90, gutterPt: 14.2, headerPt: 42.55, footerPt: 49.6 },
        headers: { default: { text: '示例理工大学硕士学位论文' } },
      })

      expect(fmt.paragraphs).toHaveLength(3)
      // 第 1 段：封面，归属第 1 节，直接格式覆盖
      expect(fmt.paragraphs[0]).toMatchObject({
        index: 1,
        section: 1,
        text: '示例理工大学硕士学位论文',
        resolved: {
          font: { value: { cjk: '黑体', latin: 'Times New Roman' }, from: 'direct' },
          sizePt: { value: 22, from: 'direct' },
          sizeName: { value: '二号', from: 'direct' },
          bold: { value: true, from: 'direct' },
          align: { value: 'center', from: 'direct' },
          spacing: { value: { line: 360, lineRule: 'auto', multiple: 1.5 }, from: 'document-default' },
        },
      })
      // 第 2 段：一级标题，归属第 2 节，通过 Heading1 -> HeadingBase -> Normal 继承
      expect(fmt.paragraphs[1]).toMatchObject({
        index: 2,
        section: 2,
        text: '第一章 绪论',
        outlineLevel: 1,
        resolved: {
          font: { value: { cjk: '黑体', latin: 'Times New Roman' }, from: 'style' },
          sizePt: { value: 16, from: 'style' },
          sizeName: { value: '三号', from: 'style' },
          bold: { value: true, from: 'style' },
          align: { value: 'center', from: 'style' },
          spacing: { value: { beforePt: 12, afterPt: 6, line: 360, lineRule: 'auto', multiple: 1.5 }, from: 'style' },
        },
      })
      // 第 3 段：正文，归属第 2 节，继承默认字体字号 + Normal 对齐 + 直接缩进/固定行距/斜体
      expect(fmt.paragraphs[2]).toMatchObject({
        index: 3,
        section: 2,
        text: '本文构建研究假设并进行实证检验。',
        resolved: {
          font: { value: { cjk: '宋体', latin: 'Times New Roman' }, from: 'document-default' },
          sizePt: { value: 12, from: 'document-default' },
          sizeName: { value: '小四', from: 'document-default' },
          italic: { value: true, from: 'direct' },
          align: { value: 'both', from: 'style' },
          indent: { value: { firstChars: 2, firstPt: 24 }, from: 'direct' },
          spacing: { value: { line: 400, lineRule: 'exact', fixedPt: 20 }, from: 'direct' },
        },
      })
    }

    checkFmt(docFormatFallback(wmlPath, { pureParser: true }))
    checkFmt(withNoConverter(() => docxFormat(wmlPath)))

    // Flat OPC (<pkg:package>) 容器支持测试
    const flatOpcPath = path.join(dir, 'flat-opc-template.doc')
    fs.writeFileSync(
      flatOpcPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Word.Document"?>
<pkg:package xmlns:pkg="http://schemas.microsoft.com/office/2006/xmlPackage">
  <pkg:part pkg:name="/word/_rels/document.xml.rels" pkg:contentType="application/vnd.openxmlformats-package.relationships+xml">
    <pkg:xmlData>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rIdHdr1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
      </Relationships>
    </pkg:xmlData>
  </pkg:part>
  <pkg:part pkg:name="/word/header1.xml" pkg:contentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml">
    <pkg:xmlData>
      <w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:p><w:r><w:t>示例综合大学博士学位论文</w:t></w:r></w:p>
      </w:hdr>
    </pkg:xmlData>
  </pkg:part>
  <pkg:part pkg:name="/word/styles.xml" pkg:contentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml">
    <pkg:xmlData>
      <w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:style w:type="paragraph" w:default="1" w:styleId="a">
          <w:name w:val="Normal"/>
          <w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr>
        </w:style>
      </w:styles>
    </pkg:xmlData>
  </pkg:part>
  <pkg:part pkg:name="/word/document.xml" pkg:contentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml">
    <pkg:xmlData>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <w:body>
          <w:p><w:r><w:t>独创性声明正文段落</w:t></w:r></w:p>
          <w:sectPr>
            <w:headerReference w:type="default" r:id="rIdHdr1"/>
            <w:pgSz w:w="11906" w:h="16838"/>
            <w:pgMar w:top="1985" w:bottom="1985" w:left="1814" w:right="1814"/>
          </w:sectPr>
        </w:body>
      </w:document>
    </pkg:xmlData>
  </pkg:part>
</pkg:package>`,
      'utf8',
    )
    const flatFmt = withNoConverter(() => docxFormat(flatOpcPath)) as any
    expect(flatFmt.sections[0]).toMatchObject({
      page: { widthPt: 595.3, heightPt: 841.9 },
      margins: { topPt: 99.25, bottomPt: 99.25, leftPt: 90.7, rightPt: 90.7 },
      headers: { default: { text: '示例综合大学博士学位论文' } },
    })
    expect(flatFmt.paragraphs[0]?.resolved.font).toEqual({
      value: { cjk: '宋体', latin: 'Times New Roman' },
      from: 'style',
    })
  })

  it('2. OLE2 二进制 Word 97–2003：FIB PlcfSed 多节页面与边距 SPRM 解码、横版及无 PlcfSed 空回退', () => {
    const dir = mkTmpDir('nlfm-p22-ole2-')
    const sec1Text = '示例理工大学学位论文封面\r\x0c'
    const sec2Text = '宽表附录章节\r\x0c'
    const sec3Text = '默认节属性说明段落\r'
    const main = sec1Text + sec2Text + sec3Text

    // 构造含各类 spra 长度（spra=3 4B、spra=6 变长、spra=7 3B）穿插的真实感 Sepx grpprl
    const dummySpra3 = Buffer.from([0x00, 0x70, 1, 2, 3, 4]) // spra = 3 -> 4B operand
    const dummySpra7 = Buffer.from([0x00, 0xf0, 9, 8, 7]) // spra = 7 -> 3B operand
    const dummySpra6 = Buffer.from([0x00, 0xd0, 3, 0xaa, 0xbb, 0xcc]) // spra = 6 -> 1B len (3) + 3B

    const grpSec1 = Buffer.concat([
      sprmU16(0xb01f, 11906), // sprmSXaPage = 595.3pt
      sprmU16(0xb020, 16838), // sprmSYaPage = 841.9pt
      dummySpra3,
      sprmI16(0x9023, -1700), // sprmSDyaTop (负值表示固定边距 1700 twips = 85pt)
      sprmI16(0x9024, 1700), // sprmSDyaBottom = 85pt
      dummySpra6,
      sprmU16(0xb021, 1800), // sprmSDxaLeft = 90pt
      sprmU16(0xb022, 1500), // sprmSDxaRight = 75pt
      sprmU16(0xb025, 280), // sprmSDzaGutter = 14pt
      dummySpra7,
      sprmU16(0xb017, 850), // sprmSDyaHdrTop = 42.5pt
      sprmU16(0xb018, 992), // sprmSDyaHdrBottom = 49.6pt
      sprmU8(0x300a, 1), // sprmSFTitlePage = true
    ])

    const grpSec2 = Buffer.concat([
      sprmU16(0xb01f, 11906),
      sprmU16(0xb020, 16838),
      sprmU8(0x301d, 1), // sprmSBOrientation = 1 (landscape)
      sprmI16(0x9023, 1440),
      sprmI16(0x9024, 1440),
      sprmU16(0xb021, 1440),
      sprmU16(0xb022, 1440),
    ])

    const cp1 = Buffer.byteLength(sec1Text, 'utf16le') / 2
    const cp2 = cp1 + Buffer.byteLength(sec2Text, 'utf16le') / 2
    const cp3 = cp2 + Buffer.byteLength(sec3Text, 'utf16le') / 2 + 1

    const olePath = path.join(dir, 'multi-sec.doc')
    fs.writeFileSync(
      olePath,
      buildOle2DocWithSections(main, {
        sections: [
          { endCp: cp1, grpprl: grpSec1 },
          { endCp: cp2, grpprl: grpSec2 },
          { endCp: cp3, grpprl: null }, // fcSepx = -1，验证默认 SEP 起步值
        ],
      }),
    )

    const verifyOle = (fmt: any) => {
      expect(fmt.sections).toHaveLength(3)
      expect(fmt.sections[0]).toMatchObject({
        index: 1,
        differentFirstPage: true,
        page: { widthPt: 595.3, heightPt: 841.9, paper: '595.3 × 841.9 pt', orientation: 'portrait' },
        margins: { topPt: 85, bottomPt: 85, leftPt: 90, rightPt: 75, gutterPt: 14, headerPt: 42.5, footerPt: 49.6 },
      })
      expect(fmt.sections[1]).toMatchObject({
        index: 2,
        differentFirstPage: false,
        page: { widthPt: 841.9, heightPt: 595.3, paper: '595.3 × 841.9 pt', orientation: 'landscape' },
        margins: { topPt: 72, bottomPt: 72, leftPt: 72, rightPt: 72, gutterPt: 0, headerPt: 36, footerPt: 36 },
      })
      // 第 3 节 fcSepx = -1 -> 标准 MS-DOC 默认 SEP (12240x15840 -> 612x792pt, 1440/1800 -> 72/90pt)
      expect(fmt.sections[2]).toMatchObject({
        index: 3,
        page: { widthPt: 612, heightPt: 792, orientation: 'portrait' },
        margins: { topPt: 72, bottomPt: 72, leftPt: 90, rightPt: 90, gutterPt: 0, headerPt: 36, footerPt: 36 },
      })
      expect(fmt.paragraphs.map((p: any) => ({ text: p.text, section: p.section }))).toEqual([
        { text: '示例理工大学学位论文封面', section: 1 },
        { text: '宽表附录章节', section: 2 },
        { text: '默认节属性说明段落', section: 3 },
      ])
    }

    verifyOle(docFormatFallback(olePath, { pureParser: true }))
    verifyOle(withNoConverter(() => docxFormat(olePath)))

    // 无 PlcfSed 时不臆造默认边距，保持空 page: {}, margins: {}
    const noSedPath = path.join(dir, 'no-plcfsed.doc')
    fs.writeFileSync(noSedPath, buildOle2DocWithSections('仅含正文无节表\r'))
    const noSedFmt = docFormatFallback(noSedPath, { pureParser: true }) as any
    expect(noSedFmt.sections).toHaveLength(1)
    expect(noSedFmt.sections[0].page).toEqual({})
    expect(noSedFmt.sections[0].margins).toEqual({})
  })

  it('3. HTML 与 MHTML 伪 .doc：解析 @page 纸型/多格式页边距及段落 CSS/内联样式 resolved', () => {
    const dir = mkTmpDir('nlfm-p22-html-')
    const htmlPath = path.join(dir, 'portal-template.doc')
    fs.writeFileSync(
      htmlPath,
      `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
<!--
  @page {
    size: A4;
    margin: 2.54cm 3.17cm;
    margin-bottom: 25mm;
  }
  body {
    font-family: "宋体", "Times New Roman", serif;
    font-size: 小四;
    line-height: 1.5;
  }
  h1 {
    font-family: 黑体;
    font-size: 三号;
    font-weight: bold;
    text-align: center;
  }
  p.body-para {
    text-align: justify;
    text-indent: 2em;
  }
-->
</style>
</head>
<body>
  <h1>第一章 绪论</h1>
  <p class="body-para">示例理工大学研究生学位论文排版研究正文示例段落。</p>
  <p style="font-family: '楷体', Arial; font-size: 14pt; font-weight: 700; line-height: 22pt; text-indent: 28pt; text-align: right;">签名栏：导师签字</p>
</body>
</html>`,
      'utf8',
    )

    const fmtHtml = withNoConverter(() => docxFormat(htmlPath)) as any
    expect(fmtHtml.sections[0].page.widthPt).toBeCloseTo((210 * 72) / 25.4, 2)
    expect(fmtHtml.sections[0].page.heightPt).toBeCloseTo((297 * 72) / 25.4, 2)
    expect(fmtHtml.sections[0].page.orientation).toBe('portrait')
    expect(fmtHtml.sections[0].margins.topPt).toBeCloseTo(72, 2)
    expect(fmtHtml.sections[0].margins.leftPt).toBeCloseTo((3.17 * 72) / 2.54, 2)
    expect(fmtHtml.sections[0].margins.rightPt).toBeCloseTo((3.17 * 72) / 2.54, 2)
    expect(fmtHtml.sections[0].margins.bottomPt).toBeCloseTo((25 * 72) / 25.4, 2)

    expect(fmtHtml.paragraphs[0]).toMatchObject({
      text: '第一章 绪论',
      outlineLevel: 1,
      resolved: {
        font: { value: { cjk: '黑体', latin: 'Times New Roman' }, from: 'style' },
        sizePt: { value: 16, from: 'style' },
        sizeName: { value: '三号', from: 'style' },
        bold: { value: true, from: 'style' },
        align: { value: 'center', from: 'style' },
      },
    })
    expect(fmtHtml.paragraphs[1]).toMatchObject({
      text: '示例理工大学研究生学位论文排版研究正文示例段落。',
      resolved: {
        font: { value: { cjk: '宋体', latin: 'Times New Roman' }, from: 'document-default' },
        sizePt: { value: 12, from: 'document-default' },
        sizeName: { value: '小四', from: 'document-default' },
        align: { value: 'justify', from: 'style' },
        indent: { value: { firstChars: 2, firstPt: 24 }, from: 'style' },
        spacing: { value: { line: 360, lineRule: 'auto', multiple: 1.5 }, from: 'document-default' },
      },
    })
    expect(fmtHtml.paragraphs[2]).toMatchObject({
      text: '签名栏：导师签字',
      resolved: {
        font: { value: { cjk: '楷体', latin: 'Arial' }, from: 'direct' },
        sizePt: { value: 14, from: 'direct' },
        sizeName: { value: '四号', from: 'direct' },
        bold: { value: true, from: 'direct' },
        align: { value: 'right', from: 'direct' },
        indent: { value: { firstPt: 28 }, from: 'direct' },
        spacing: { value: { line: 440, lineRule: 'exact', fixedPt: 22 }, from: 'direct' },
      },
    })

    // MHTML 伪 .doc（含 @page 4值简写与 in/pt 单位）
    const mhtmlPath = path.join(dir, 'oa-declare.doc')
    const mhtmlBody = [
      'Mime-Version: 1.0',
      'Content-Type: multipart/related; boundary="BOUNDARY_P22"',
      '',
      '--BOUNDARY_P22',
      'Content-Type: text/html; charset="utf-8"',
      'Content-Transfer-Encoding: 8bit',
      '',
      '<html><head><style>@page WordSection1 { size: 8.5in 11in; margin: 1in 1.25in 1in 1.5in; }</style></head>',
      '<body><p style="text-align:center;font-size:小二;font-family:黑体;font-weight:bold">学位论文使用授权声明</p></body></html>',
      '--BOUNDARY_P22--',
    ].join('\r\n')
    fs.writeFileSync(mhtmlPath, mhtmlBody, 'utf8')

    const fmtMhtml = docFormatFallback(mhtmlPath, { pureParser: true }) as any
    expect(fmtMhtml.sections[0]).toMatchObject({
      page: { widthPt: 612, heightPt: 792, orientation: 'portrait' },
      margins: { topPt: 72, rightPt: 90, bottomPt: 72, leftPt: 108 },
    })
    expect(fmtMhtml.paragraphs[0]).toMatchObject({
      text: '学位论文使用授权声明',
      resolved: {
        font: { value: { cjk: '黑体' }, from: 'direct' },
        sizePt: { value: 18, from: 'direct' },
        sizeName: { value: '小二', from: 'direct' },
        bold: { value: true, from: 'direct' },
        align: { value: 'center', from: 'direct' },
      },
    })
  })

  it('4. RTF 伪 .doc：解析文档头纸张/四周边距 twips 与段落对齐、缩进、字号、加粗', () => {
    const dir = mkTmpDir('nlfm-p22-rtf-')
    const rtfPath = path.join(dir, 'rtf-cover.doc')
    const rtfContent = [
      '{\\rtf1\\ansi\\ansicpg936\\uc1\\deff0',
      '{\\fonttbl{\\f0 SimSun;}{\\f1 SimHei;}}',
      '\\paperw11906\\paperh16838\\margl1800\\margr1800\\margt1440\\margb1440\\gutter240\\headery720\\footery720',
      `\\pard\\qc\\f1\\b\\fs32 ${toRtfUnicode('第一章 文献综述')}\\b0\\par`,
      `\\pard\\qj\\fi480\\f0\\fs24 ${toRtfUnicode('示例理工大学毕业论文正文内容采用小四号字首行缩进两字符。')}\\par`,
      `\\pard\\qr\\fs21 ${toRtfUnicode('日期：二〇二六年六月')}\\par}`,
    ].join('\n')
    fs.writeFileSync(rtfPath, rtfContent, 'latin1')

    const verifyRtf = (fmt: any) => {
      expect(fmt.sections[0]).toMatchObject({
        index: 1,
        page: { widthPt: 595.3, heightPt: 841.9, paper: '595.3 × 841.9 pt', orientation: 'portrait' },
        margins: { leftPt: 90, rightPt: 90, topPt: 72, bottomPt: 72, gutterPt: 12, headerPt: 36, footerPt: 36 },
      })
      expect(fmt.paragraphs).toHaveLength(3)
      expect(fmt.paragraphs[0]).toMatchObject({
        text: '第一章 文献综述',
        resolved: {
          sizePt: { value: 16, from: 'direct' },
          sizeName: { value: '三号', from: 'direct' },
          bold: { value: true, from: 'direct' },
          align: { value: 'center', from: 'direct' },
        },
      })
      expect(fmt.paragraphs[1]).toMatchObject({
        text: '示例理工大学毕业论文正文内容采用小四号字首行缩进两字符。',
        resolved: {
          sizePt: { value: 12, from: 'direct' },
          sizeName: { value: '小四', from: 'direct' },
          align: { value: 'justify', from: 'direct' },
          indent: { value: { firstPt: 24 }, from: 'direct' },
        },
      })
      expect(fmt.paragraphs[2]).toMatchObject({
        text: '日期：二〇二六年六月',
        resolved: {
          sizePt: { value: 10.5, from: 'direct' },
          sizeName: { value: '五号', from: 'direct' },
          align: { value: 'right', from: 'direct' },
        },
      })
    }

    verifyRtf(docFormatFallback(rtfPath, { pureParser: true }))
    verifyRtf(withNoConverter(() => docxFormat(rtfPath)))
  })

  it('5. 异常与截断字节安全回退：OLE2 截断头/越界 PlcfSed/截断 Sepx、截断 XML、畸形 HTML/RTF 均不崩溃', () => {
    const dir = mkTmpDir('nlfm-p22-corrupt-')

    // 5a. 仅有 32 字节魔数头的截断 OLE2 文件
    const truncCfb = path.join(dir, 'truncated-header.doc')
    const tinyHeader = Buffer.alloc(32, 0)
    Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(tinyHeader, 0)
    fs.writeFileSync(truncCfb, tinyHeader)
    const rTruncCfb = withNoConverter(() => docxFormat(truncCfb)) as any
    expect(rTruncCfb.sections).toHaveLength(1)
    expect(rTruncCfb.sections[0].page).toEqual({})
    expect(rTruncCfb.paragraphs).toEqual([])

    // 5b. OLE2 PlcfSed 偏移越界：正文仍正常提取，节安全回退为空 page/margins
    const oobPlcPath = path.join(dir, 'oob-plcfsed.doc')
    fs.writeFileSync(
      oobPlcPath,
      buildOle2DocWithSections('越界节表下正文依然可读\r', {
        overrideFcPlcfsed: 999_999,
        overrideLcbPlcfsed: 36,
      }),
    )
    const rOobPlc = docFormatFallback(oobPlcPath, { pureParser: true }) as any
    expect(rOobPlc.paragraphs[0]?.text).toBe('越界节表下正文依然可读')
    expect(rOobPlc.sections[0].page).toEqual({})
    expect(rOobPlc.sections[0].margins).toEqual({})

    // 5c. OLE2 Sepx fcSepx 越界 & grpprl 半途截断（cb 声明超出实际长度 + 末尾截断变长 SPRM）
    const truncSepxPath = path.join(dir, 'trunc-sepx.doc')
    const rawBrokenSepx = Buffer.alloc(2 + 4 + 3)
    rawBrokenSepx.writeUInt16LE(500, 0) // 故意写远超流末尾的 cb=500
    sprmU16(0xb01f, 11906).copy(rawBrokenSepx, 2) // 合法的 sprmSXaPage = 595.3pt
    rawBrokenSepx.writeUInt16LE(0xd000, 6) // spra=6 变长指令
    rawBrokenSepx[8] = 200 // 声明 200B 操作数（越界）
    fs.writeFileSync(
      truncSepxPath,
      buildOle2DocWithSections('第一节\r\x0c第二节\r', {
        sections: [
          { endCp: 5, rawSepxBytes: rawBrokenSepx },
          { endCp: 10, overrideFcSepx: 888_888 }, // 越界 fcSepx -> 退回默认 SEP 不抛错
        ],
      }),
    )
    const rTruncSepx = docFormatFallback(truncSepxPath, { pureParser: true }) as any
    expect(rTruncSepx.sections).toHaveLength(2)
    expect(rTruncSepx.sections[0].page.widthPt).toBe(595.3)
    expect(rTruncSepx.sections[1].page.widthPt).toBe(612)

    // 5d. Word 2003 XML 在闭合标签或注释处被截断（防死循环与抛错）
    const truncXmlPath = path.join(dir, 'truncated-2003.doc')
    fs.writeFileSync(
      truncXmlPath,
      `<?xml version="1.0" encoding="UTF-8"?>
<w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml">
  <w:body>
    <w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:sz w:val="32"/></w:rPr><w:t>示例理工大学声明</w:t></w:r></w:p`,
      'utf8',
    )
    const rTruncXml = withNoConverter(() => docxFormat(truncXmlPath)) as any
    expect(rTruncXml.paragraphs[0]?.text).toBe('示例理工大学声明')
    expect(rTruncXml.paragraphs[0]?.resolved.sizePt?.value).toBe(16)

    // 5e. 畸形 HTML 与截断 RTF（未闭合花括号与非法数值）
    const badHtmlPath = path.join(dir, 'bad-html.doc')
    fs.writeFileSync(
      badHtmlPath,
      `<html><head><style>@page { size: unknown; margin: abc; } p { font-size: NaNpt; line-height: ; }</style><body><p>未闭合段落`,
      'utf8',
    )
    const rBadHtml = withNoConverter(() => docxFormat(badHtmlPath)) as any
    expect(rBadHtml.sections).toHaveLength(1)
    expect(rBadHtml.sections[0].page).toEqual({})

    const truncRtfPath = path.join(dir, 'trunc-rtf.doc')
    fs.writeFileSync(truncRtfPath, `{\\rtf1\\ansi\\paperw0\\margt1440{\\pard\\qc\\fs28 ${toRtfUnicode('未闭合RTF标题')}\\'e`, 'latin1')
    const rTruncRtf = withNoConverter(() => docxFormat(truncRtfPath)) as any
    expect(rTruncRtf.sections[0].margins.topPt).toBe(72)
    expect(rTruncRtf.sections[0].page).toEqual({})
    expect(rTruncRtf.paragraphs[0]?.resolved.sizePt?.value).toBe(14)
  })
})
