// 测试用：拼一个最小的 docx（不压缩的 zip），用来造各种“乱”的写法，单测读入器。

import zlib from 'node:zlib'

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'

export interface DocxParts {
  /** w:body 里面的 XML（不含 sectPr）。前缀用 w:、m:、mc:。 */
  body: string
  /** w:styles 里面的 XML。 */
  styles?: string
  /** w:numbering 里面的 XML。 */
  numbering?: string
  /** w:footnotes 里面的 XML。 */
  footnotes?: string
  /** 换掉 w 前缀（测命名空间按 URI 认）。 */
  prefix?: string
  /** 另加的关系（图片等），Id 自己起（不要用 rId 加数字，免得和自动编的撞）。 */
  rels?: { id: string; type: string; target: string }[]
  /** 另加的包内文件（图片等），名字是包内路径，如 word/media/image1.png。 */
  files?: [string, Uint8Array][]
}

export function buildDocx(p: DocxParts): Uint8Array {
  const files: [string, string][] = []
  const rels: string[] = []
  const types: string[] = []
  const add = (name: string, xml: string, type: string, rel?: string) => {
    files.push([name, xml])
    types.push(`<Override PartName="/${name}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`)
    if (rel) rels.push(`<Relationship Id="rId${rels.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${rel}" Target="${name.slice(5)}"/>`)
  }
  let doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W}><w:body>${p.body}<w:sectPr/></w:body></w:document>`
  if (p.prefix) doc = doc.replace(/(<\/?)w:/g, `$1${p.prefix}:`).replace(/ w:/g, ` ${p.prefix}:`).replace('xmlns:w=', `xmlns:${p.prefix}=`)
  add('word/document.xml', doc, 'document.main')
  if (p.styles !== undefined) add('word/styles.xml', `<w:styles ${W}>${p.styles}</w:styles>`, 'styles', 'styles')
  if (p.numbering !== undefined) add('word/numbering.xml', `<w:numbering ${W}>${p.numbering}</w:numbering>`, 'numbering', 'numbering')
  if (p.footnotes !== undefined) add('word/footnotes.xml', `<w:footnotes ${W}>${p.footnotes}</w:footnotes>`, 'footnotes', 'footnotes')
  for (const r of p.rels ?? []) rels.push(`<Relationship Id="${r.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${r.type}" Target="${r.target}"/>`)
  files.push(['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`])
  files.push(['_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'])
  files.push(['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${types.join('')}</Types>`])
  return zip([...files.map(([n, s]): [string, Buffer] => [n, Buffer.from(s, 'utf8')]), ...(p.files ?? []).map(([n, d]): [string, Buffer] => [n, Buffer.from(d)])])
}

function zip(entries: [string, Buffer][]): Uint8Array {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let off = 0
  for (const [name, data] of entries) {
    const n = Buffer.from(name, 'utf8')
    const crc = zlib.crc32(data)
    const h = Buffer.alloc(30)
    h.writeUInt32LE(0x04034b50, 0)
    h.writeUInt16LE(20, 4)
    h.writeUInt16LE(0x800, 6)
    h.writeUInt32LE(crc, 14)
    h.writeUInt32LE(data.length, 18)
    h.writeUInt32LE(data.length, 22)
    h.writeUInt16LE(n.length, 26)
    locals.push(h, n, data)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(20, 4)
    c.writeUInt16LE(20, 6)
    c.writeUInt16LE(0x800, 8)
    c.writeUInt32LE(crc, 16)
    c.writeUInt32LE(data.length, 20)
    c.writeUInt32LE(data.length, 24)
    c.writeUInt16LE(n.length, 28)
    c.writeUInt32LE(off, 42)
    central.push(c, n)
    off += 30 + n.length + data.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(off, 16)
  return new Uint8Array(Buffer.concat([...locals, cd, end]))
}
