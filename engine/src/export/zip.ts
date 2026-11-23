// 最小的 zip 写入（docx 就是一个 zip）：每个文件用 deflate 压缩，压不小就原样存。
// 不支持 zip64（单个文件和整包都不能超过 4 GB，论文用不到）。时间戳固定，同样的输入得到同样的字节。

import zlib from 'node:zlib'

export interface ZipFile {
  /** 包内路径，如 word/document.xml。 */
  name: string
  data: Uint8Array | string
}

/** DOS 日期时间：1980-01-01 00:00。 */
const DOS_TIME = 0
const DOS_DATE = (0 << 9) | (1 << 5) | 1

export function writeZip(files: readonly ZipFile[]): Uint8Array {
  const locals: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  const names = new Set<string>()
  for (const f of files) {
    if (names.has(f.name)) throw new Error(`zip 里重复的文件名：${f.name}`)
    names.add(f.name)
    const name = Buffer.from(f.name, 'utf8')
    const raw = typeof f.data === 'string' ? Buffer.from(f.data, 'utf8') : Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength)
    const deflated = zlib.deflateRawSync(raw, { level: 9 })
    const stored = deflated.length >= raw.length
    const body = stored ? raw : deflated
    const method = stored ? 0 : 8
    const crc = zlib.crc32(raw) >>> 0
    if (raw.length > 0xfffffffe || offset > 0xfffffffe) throw new Error('docx 太大（超过 4 GB），zip64 不支持')

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4) // 解压需要的版本
    local.writeUInt16LE(0x0800, 6) // 文件名是 UTF-8
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)
    locals.push(local, name, body)

    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0)
    c.writeUInt16LE(20, 4) // 写入的版本
    c.writeUInt16LE(20, 6)
    c.writeUInt16LE(0x0800, 8)
    c.writeUInt16LE(method, 10)
    c.writeUInt16LE(DOS_TIME, 12)
    c.writeUInt16LE(DOS_DATE, 14)
    c.writeUInt32LE(crc, 16)
    c.writeUInt32LE(body.length, 20)
    c.writeUInt32LE(raw.length, 24)
    c.writeUInt16LE(name.length, 28)
    c.writeUInt32LE(offset, 42)
    central.push(c, name)
    offset += 30 + name.length + body.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(cd.length, 12)
  end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, cd, end]))
}
