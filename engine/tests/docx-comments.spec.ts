import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { docxFormat, extractDocxComments } from '../src/docx-format.ts'
import { ingestFile } from '../src/ingest/index.ts'

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makeZip(entries: Record<string, string>): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0
  for (const [name, content] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, 'utf8')
    const raw = Buffer.from(content, 'utf8')
    const compressed = zlib.deflateRawSync(raw)
    const crc = crc32(raw)

    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0)
    lh.writeUInt16LE(20, 4)
    lh.writeUInt16LE(0x0800, 6)
    lh.writeUInt16LE(8, 8)
    lh.writeUInt32LE(crc, 14)
    lh.writeUInt32LE(compressed.length, 18)
    lh.writeUInt32LE(raw.length, 22)
    lh.writeUInt16LE(nameBuf.length, 26)
    localParts.push(lh, nameBuf, compressed)

    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0)
    ch.writeUInt16LE(20, 4)
    ch.writeUInt16LE(20, 6)
    ch.writeUInt16LE(0x0800, 8)
    ch.writeUInt16LE(8, 10)
    ch.writeUInt32LE(crc, 16)
    ch.writeUInt32LE(compressed.length, 20)
    ch.writeUInt32LE(raw.length, 24)
    ch.writeUInt16LE(nameBuf.length, 28)
    ch.writeUInt32LE(offset, 42)
    centralParts.push(ch, nameBuf)

    offset += lh.length + nameBuf.length + compressed.length
  }
  const centralSize = centralParts.reduce((s, b) => s + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(entries).length, 8)
  eocd.writeUInt16LE(Object.keys(entries).length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...localParts, ...centralParts, eocd])
}

describe('docx-format Word 批注提取', () => {
  it('准确提取 word/comments.xml 批注及对应的锚点文字，且不影响 ingest 正文块', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-docx-comments-'))
    const docxPath = path.join(tmpDir, 'spec-with-comments.docx')
    try {
      const zip = makeZip({
        'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:commentRangeStart w:id="1"/>
      <w:r><w:t>关键词：</w:t></w:r>
      <w:commentRangeEnd w:id="1"/>
      <w:r><w:commentReference w:id="1"/></w:r>
      <w:r><w:t>算法；模型</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>此处录入正文段落</w:t></w:r>
      <w:commentRangeStart w:id="2"/>
      <w:commentRangeEnd w:id="2"/>
      <w:r><w:commentReference w:id="2"/></w:r>
    </w:p>
  </w:body>
</w:document>`,
        'word/comments.xml': `<?xml version="1.0" encoding="UTF-8"?>
<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:comment w:id="1" w:author="Reviewer" w:date="2026-01-01T00:00:00Z">
    <w:p><w:r><w:t>多个关键词之间以分号分隔</w:t></w:r></w:p>
  </w:comment>
  <w:comment w:id="2" w:author="Reviewer">
    <w:p><w:r><w:t>正文段落采用小四号字与固定值20磅行距。</w:t></w:r></w:p>
  </w:comment>
</w:comments>`,
      })
      fs.writeFileSync(docxPath, zip)

      const comments = extractDocxComments(docxPath)
      expect(comments).toHaveLength(2)
      expect(comments[0]).toMatchObject({
        id: '1',
        author: 'Reviewer',
        paragraphIndex: 1,
        anchorText: '关键词：',
        text: '多个关键词之间以分号分隔',
      })
      expect(comments[1]).toMatchObject({
        id: '2',
        author: 'Reviewer',
        paragraphIndex: 2,
        anchorText: '此处录入正文段落',
        text: '正文段落采用小四号字与固定值20磅行距。',
      })

      const fmt = docxFormat(docxPath) as { comments: unknown[]; paragraphs: { index: number; comments?: { id: string; text: string }[] }[] }
      expect(fmt.comments).toHaveLength(2)
      expect(fmt.paragraphs[0]?.comments?.[0]?.text).toBe('多个关键词之间以分号分隔')
      expect(fmt.paragraphs[1]?.comments?.[0]?.text).toBe('正文段落采用小四号字与固定值20磅行距。')

      // 读入论文正文时绝不把批注混进正文块
      const ingested = ingestFile(docxPath, {})
      const allBodyText = ingested.blocks.map((b) => (b.content ?? []).map((x) => ('text' in x ? x.text : '')).join('')).join('\n')
      expect(allBodyText).not.toContain('多个关键词之间以分号分隔')
      expect(allBodyText).not.toContain('固定值20磅')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
