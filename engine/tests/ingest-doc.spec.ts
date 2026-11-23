import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  detectDocKind,
  docxFormat,
  extractDocxComments,
  ingestDoc,
  ingestFile,
  inlineText,
} from '../src/index.ts'

const tmpDirs: string[] = []
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})

function mkTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

/**
 * 构造符合 [MS-CFB] 与 [MS-DOC]（Word 97–2003 二进制规范）的真实 OLE2 复合文档：
 * 含 FIB（FibBase + FibRgW97 + FibRgLw97 + FibRgFcLcb97）与 1Table CLX PlcPcd UTF-16LE PieceTable，
 * 支持正文段落、域代码、\x07 二进制表格以及 ccpAtn 批注流。
 */
function buildSyntheticOle2WordDoc(mainStream: string, commentStream = ''): Buffer {
  const fullChars = mainStream + commentStream
  const textBytes = Buffer.from(fullChars, 'utf16le')

  // WordDocument 流：前 0x200 字节放 FIB，0x200 起放 UTF-16LE 文本流
  const textOffset = 0x200
  const wordDocLen = Math.ceil((textOffset + textBytes.length) / 512) * 512
  const wordDoc = Buffer.alloc(wordDocLen, 0)
  wordDoc.writeUInt16LE(0xa5ec, 0x00) // wIdent
  wordDoc.writeUInt16LE(0x00c1, 0x02) // nFib (Word 97+)
  wordDoc.writeUInt16LE(0x0200, 0x0a) // flags: fWhichTblStm = 1 (使用 1Table)，未加密
  wordDoc.writeUInt32LE(textOffset, 0x18) // fcMin
  wordDoc.writeUInt32LE(textOffset + textBytes.length, 0x1c) // fcMac

  // FibRgW97: csw = 14 (28 bytes -> 0x22..0x3d)
  wordDoc.writeUInt16LE(14, 0x20)
  // FibRgLw97: cslw = 22 at 0x3e, lwStart = 0x40
  wordDoc.writeUInt16LE(22, 0x3e)
  wordDoc.writeInt32LE([...mainStream].length, 0x40 + 12) // ccpText
  wordDoc.writeInt32LE([...commentStream].length, 0x40 + 28) // ccpAtn (批注字符数)

  // 1Table 流：构造 CLX（clxt=0x02 Pcdt + lcb + PlcPcd）
  // PlcPcd（1 个未压缩 UTF-16LE piece）：aCP[0]=0, aCP[1]=totalChars (8B) + Pcd(8B) = 16B
  const totalCp = Buffer.byteLength(fullChars, 'utf16le') / 2
  const clx = Buffer.alloc(1 + 4 + 16, 0)
  clx[0] = 0x02 // Pcdt
  clx.writeUInt32LE(16, 1) // lcb
  clx.writeUInt32LE(0, 5) // aCP[0]
  clx.writeUInt32LE(totalCp, 9) // aCP[1]
  // Pcd[0]: 2B flags + 4B fcCompressed (bit 30 = 0 表示 UTF-16LE，值为字节偏移 textOffset) + 2B prm
  clx.writeUInt32LE(textOffset, 13 + 2)

  // FibRgFcLcb97: at 0x98, cbRgFcLcb = 93, fcLcbStart = 0x9a; pair #33 = fcClx / lcbClx
  wordDoc.writeUInt16LE(93, 0x98)
  const fcClxPos = 0x9a + 33 * 8
  wordDoc.writeUInt32LE(0, fcClxPos) // fcClx = 0 in 1Table
  wordDoc.writeUInt32LE(clx.length, fcClxPos + 4) // lcbClx

  textBytes.copy(wordDoc, textOffset)

  // 确保两个流都 >= 4096 字节，直接走标准扇区链（跳过 MiniFAT 复杂度，使容器结构一目了然）
  const padTo4096 = (b: Buffer) => (b.length >= 4096 ? b : Buffer.concat([b, Buffer.alloc(4096 - b.length, 0)]))
  const wordStream = padTo4096(wordDoc)
  const tableStream = padTo4096(clx)

  const sectorSize = 512
  const wordSectors = wordStream.length / sectorSize
  const tableSectors = tableStream.length / sectorSize
  // 扇区布局：0 = FAT，1 = Directory，2..(2+wordSectors-1) = WordDocument，接着 = 1Table
  const wordStartSec = 2
  const tableStartSec = wordStartSec + wordSectors
  const totalSectors = tableStartSec + tableSectors

  const header = Buffer.alloc(sectorSize, 0)
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0)
  header.writeUInt16LE(0x003e, 0x18) // minor version
  header.writeUInt16LE(0x0003, 0x1a) // major version 3 (512B sector)
  header.writeUInt16LE(0xfffe, 0x1c) // byte order LE
  header.writeUInt16LE(9, 0x1e) // sectorShift = 9 (512)
  header.writeUInt16LE(6, 0x20) // miniSectorShift = 6 (64)
  header.writeUInt32LE(1, 0x2c) // numFatSectors = 1
  header.writeUInt32LE(1, 0x30) // firstDirSector = 1
  header.writeUInt32LE(4096, 0x38) // miniStreamCutoff = 4096
  header.writeUInt32LE(0xfffffffe, 0x3c) // firstMiniFatSector = ENDOFCHAIN
  header.writeUInt32LE(0xfffffffe, 0x44) // firstDifatSector = ENDOFCHAIN
  header.fill(0xff, 0x4c, 0x200)
  header.writeUInt32LE(0, 0x4c) // DIFAT[0] = sector 0

  const fat = Buffer.alloc(sectorSize, 0xff)
  fat.writeUInt32LE(0xfffffffd, 0 * 4) // FAT sector itself
  fat.writeUInt32LE(0xfffffffe, 1 * 4) // Directory end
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
    dir[off + 67] = 1 // black
    dir.writeInt32LE(-1, off + 68)
    dir.writeInt32LE(-1, off + 72)
    dir.writeInt32LE(idx === 0 ? 1 : -1, off + 76)
    dir.writeUInt32LE(startSec, off + 116)
    dir.writeUInt32LE(size, off + 120)
  }
  writeDirEntry(0, 'Root Entry', 5, 0xfffffffe, 0)
  writeDirEntry(1, 'WordDocument', 2, wordStartSec, wordDoc.length)
  writeDirEntry(2, '1Table', 2, tableStartSec, clx.length)
  // 串联目录红黑树兄弟节点：1 的右孩子设为 2
  dir.writeInt32LE(2, 128 + 72)

  expect(totalSectors).toBeLessThan(128)
  return Buffer.concat([header, fat, dir, wordStream, tableStream])
}

describe('.doc 多容器读入器与批注/格式提取（OLE2 二进制、Word 2003 XML、HTML/MHTML、RTF）', () => {
  it('纯 TypeScript 解析真实 OLE2 二进制 .doc：准确还原中文段落、域显示结果、\\x07 表格与批注', () => {
    const dir = mkTmpDir('nlfm-doc-ole2-')
    const docPath = path.join(dir, 'paper-legacy.doc')
    const main = [
      '第一章 绪论\r',
      '本研究参考了 \x13 HYPERLINK "https://example.edu.cn" \x14公开统计年鉴\x15 的样本数据。\r',
      '指标名称\x07均值\x07\x07资产收益率\x070.125\x07\x07',
      '结论段落保持一字不改。\r',
    ].join('')
    const comments = '英文参考文献中的期刊名和书名用斜体\r表题采用五号黑体居中\r'
    const buf = buildSyntheticOle2WordDoc(main, comments)
    fs.writeFileSync(docPath, buf)

    expect(detectDocKind(buf)).toBe('ole2')
    const res = ingestDoc(docPath, { pureParser: true })
    expect(res.blocks).toHaveLength(4)
    expect(inlineText(res.blocks[0]!.content!)).toBe('第一章 绪论')
    expect(inlineText(res.blocks[1]!.content!)).toBe('本研究参考了 公开统计年鉴 的样本数据。')
    expect(res.blocks[2]!.table?.rows[0]).toHaveLength(2)
    expect(res.blocks[2]!.table?.rows.map((r) => r.map((c) => inlineText(c.content)))).toEqual([
      ['指标名称', '均值'],
      ['资产收益率', '0.125'],
    ])
    expect(inlineText(res.blocks[3]!.content!)).toBe('结论段落保持一字不改。')

    const prevEnv = process.env.NLFM_DOC_CONVERTER
    process.env.NLFM_DOC_CONVERTER = 'none'
    try {
      const viaIngestFile = ingestFile(docPath)
      expect(viaIngestFile.blocks).toHaveLength(4)
      const extractedComments = extractDocxComments(docPath)
      expect(extractedComments.map((c) => c.text)).toEqual([
        '英文参考文献中的期刊名和书名用斜体',
        '表题采用五号黑体居中',
      ])
      const fmt = docxFormat(docPath) as { paragraphs: { text: string }[]; tables: unknown[]; comments: { text: string }[] }
      expect(fmt.tables).toHaveLength(1)
      expect(fmt.comments).toHaveLength(2)
      expect(fmt.paragraphs.some((p) => p.text.includes('公开统计年鉴'))).toBe(true)
    } finally {
      if (prevEnv === undefined) delete process.env.NLFM_DOC_CONVERTER
      else process.env.NLFM_DOC_CONVERTER = prevEnv
    }
  })

  it('支持 Word 2003 XML (.doc)、教务网 HTML 伪 .doc 与中文 RTF 伪 .doc', () => {
    const dir = mkTmpDir('nlfm-doc-variants-')

    // 1. Word 2003 XML
    const xmlDoc = path.join(dir, 'spec-2003.doc')
    fs.writeFileSync(
      xmlDoc,
      `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Word.Document"?>
<w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml" xmlns:aml="http://schemas.microsoft.com/aml/2001/core">
  <w:body>
    <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>一、页面与正文要求</w:t></w:r></w:p>
    <w:p><w:r><w:t>正文采用小四号宋体，1.5倍行距。</w:t></w:r></w:p>
    <aml:annotation aml:id="1" w:type="Word.Comment" aml:author="教务处"><aml:content><w:p><w:r><w:t>参考文献悬挂缩进2字符</w:t></w:r></w:p></aml:content></aml:annotation>
  </w:body>
</w:wordDocument>`,
      'utf8',
    )
    const rXml = ingestFile(xmlDoc)
    expect(rXml.blocks.map((b) => inlineText(b.content!))).toEqual(['一、页面与正文要求', '正文采用小四号宋体，1.5倍行距。'])
    expect(extractDocxComments(xmlDoc)[0]?.text).toBe('参考文献悬挂缩进2字符')

    // 2. HTML 伪 .doc
    const htmlDoc = path.join(dir, 'cms-export.doc')
    fs.writeFileSync(
      htmlDoc,
      `<!DOCTYPE html><html><head><meta charset="utf-8"><style>body{font-size:12pt}</style></head>
      <body><h1>学位论文排版细则</h1><p>页边距：上下 <b>2.54厘米</b>，左右 <i>3.17厘米</i>。</p>
      <table><tr><th>部位</th><th>字号</th></tr><tr><td>一级标题</td><td>三号黑体</td></tr></table></body></html>`,
      'utf8',
    )
    const rHtml = ingestFile(htmlDoc)
    expect(rHtml.blocks).toHaveLength(3)
    expect(inlineText(rHtml.blocks[0]!.content!)).toBe('学位论文排版细则')
    expect(rHtml.blocks[2]!.table?.rows).toHaveLength(2)

    // 3. RTF 伪 .doc（含 Unicode \uN 转义）
    const rtfDoc = path.join(dir, 'legacy-rtf.doc')
    const toRtfUnicode = (s: string) =>
      [...s].map((ch) => {
        const cp = ch.codePointAt(0)!
        if (cp < 128) return ch
        const signed = cp > 32767 ? cp - 65536 : cp
        return `\\u${signed}?`
      }).join('')
    fs.writeFileSync(
      rtfDoc,
      `{\\rtf1\\ansi\\ansicpg936\\uc1{\\fonttbl{\\f0 SimSun;}}\\pard ${toRtfUnicode('摘要：本文检验数字化转型的治理效应。')}\\par\\b ${toRtfUnicode('关键词：公司治理')}\\b0\\par}`,
      'latin1',
    )
    const rRtf = ingestFile(rtfDoc)
    expect(rRtf.blocks.map((b) => inlineText(b.content!))).toEqual([
      '摘要：本文检验数字化转型的治理效应。',
      '关键词：公司治理',
    ])
  })
})
