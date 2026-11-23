// 最小的 zip 读取：只读中央目录，按需解压（stored / deflate）。docx 就是一个 zip。
// 不支持 zip64 和加密（docx 用不到）；遇到就报错，不猜。

import zlib from 'node:zlib'

export interface ZipEntry {
  name: string
  /** 解压后的内容。 */
  read(): Buffer
}

export function readZip(data: Uint8Array): Map<string, ZipEntry> {
  const buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  // 中央目录结束记录：从文件尾往前找签名（后面最多跟 65535 字节注释）
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('不是 zip 文件（找不到中央目录）')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  if (p === 0xffffffff) throw new Error('zip64 格式不支持')
  const out = new Map<string, ZipEntry>()
  for (let k = 0; k < count; k++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 中央目录损坏')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const nlen = buf.readUInt16LE(p + 28)
    const xlen = buf.readUInt16LE(p + 30)
    const clen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.subarray(p + 46, p + 46 + nlen).toString(flags & 0x800 ? 'utf8' : 'latin1')
    p += 46 + nlen + xlen + clen
    if (flags & 1) throw new Error(`zip 里的 ${name} 加密了`)
    out.set(name, {
      name,
      read() {
        if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`zip 里的 ${name} 本地头损坏`)
        const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
        const raw = buf.subarray(start, start + csize)
        if (method === 0) return Buffer.from(raw)
        if (method === 8) return zlib.inflateRawSync(raw)
        throw new Error(`zip 里的 ${name} 用了不支持的压缩方式 ${method}`)
      },
    })
  }
  return out
}
