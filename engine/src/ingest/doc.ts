// 老式与异构 .doc 读入器：兼容真实世界里常见的 5 种 .doc 文件容器：
// 1. 改了后缀的 OOXML ZIP（PK\x03\x04）→ 直接走 ingestDocx；
// 2. OLE2 二进制 Word 97–2003（D0 CF 11 E0）：本机存在无损转换引擎（LibreOffice Kit / soffice / macOS textutil）时先转缓存 .docx 走完整 OOXML 读入与批注提取；
//    无外部转换器或显式纯解析模式时，使用内置纯 TypeScript 的 MS-CFB + MS-DOC FIB/CLX PieceTable 解析器提取正文段落、\x07 表格、文本框与批注；
// 3. Word 2003 WordprocessingML XML（<w:wordDocument> / Flat OPC <pkg:package>）；
// 4. 教务系统/OA 导出的 HTML 或 MHTML 伪 .doc（自动识别 UTF-8 / GB18030 编码与 quoted-printable / base64 分段）；
// 5. RTF 伪 .doc（{\rtf1，支持 \ansicpg936 GB18030 十六进制转义与 \uN Unicode 转义）。

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import nodePath from 'node:path'
import type { DocxComment } from '../docx-format.ts'
import type { Clues, Inline, RawBlock, RawCell } from '../model.ts'
import { ingestDocx, type IngestOptions, type IngestResult } from './docx.ts'
import { finishInlines } from './inline.ts'
import { ingestMarkdown } from './markdown.ts'
import { allText, descendants, kid, kids, onOff, parseXml, type XEl } from './xml.ts'

export interface DocIngestOptions extends IngestOptions {
  /** 测试用：跳过外部无损转换器，直接测试内置纯 TypeScript 解析器。 */
  pureParser?: boolean
}

export type DocContainerKind = 'docx' | 'ole2' | 'word2003xml' | 'mhtml' | 'html' | 'rtf' | 'text'

const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04])

/** Windows-1252 0x80..0x9F 扩展字符映射（MS-DOC 压缩块 fCompressed=1 使用）。 */
const CP1252_EXT: Readonly<Record<number, number>> = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021,
  0x88: 0x02c6, 0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152, 0x8e: 0x017d,
  0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a, 0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
}

const HTML_ENTITIES: Readonly<Record<string, string>> = {
  nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009',
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  mdash: '—', ndash: '–', hellip: '…', middot: '·',
  times: '×', divide: '÷', deg: '°', plusmn: '±', copy: '©', reg: '®',
}

/** 自动识别字节缓冲是 UTF-8 还是中文 GB18030/GBK，解码成字符串。 */
function decodeSmartText(buf: Buffer, charsetHint?: string): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.allocUnsafe(buf.length - 2)
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1]!
      swapped[i - 1] = buf[i]!
    }
    return swapped.toString('utf16le')
  }
  const start = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf ? 3 : 0
  const body = start ? buf.subarray(start) : buf
  const hint = charsetHint?.toLowerCase().trim()
  if (hint && (hint.includes('gb') || hint === 'cp936' || hint === 'ms936')) {
    try {
      return new TextDecoder('gb18030').decode(body)
    } catch { /* 回退 UTF-8 */ }
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    try {
      return new TextDecoder('gb18030').decode(body)
    } catch {
      return body.toString('utf8')
    }
  }
}

/** 识别 .doc 文件的实际底层容器类型。 */
export function detectDocKind(buf: Buffer): DocContainerKind {
  if (buf.length >= 4 && buf.subarray(0, 4).equals(ZIP_MAGIC)) return 'docx'
  if (buf.length >= 8 && buf.subarray(0, 8).equals(OLE2_MAGIC)) return 'ole2'
  const headAscii = buf.subarray(0, Math.min(buf.length, 4096)).toString('latin1')
  const trimmed = headAscii.replace(/^[\x00-\x20\xef\xbb\xbf]+/, '')
  if (/^\{\\rtf/i.test(trimmed)) return 'rtf'
  if (/<w:wordDocument\b|progid=["']Word\.Document["']|<pkg:package\b/i.test(headAscii)) return 'word2003xml'
  if (/^Mime-Version:/im.test(headAscii) || /Content-Type:\s*multipart\//i.test(headAscii)) return 'mhtml'
  if (/<!doctype\s+html|<html\b|<head\b|<body\b|<table\b|<p\b|<div\b/i.test(headAscii)) return 'html'
  return 'text'
}

// ---------------------------------------------------------------- 外部无损 .doc → .docx 转换缓存（可选）

let cachedLokCli: string | null | undefined

function findLibreOfficeKitCli(): string | undefined {
  if (cachedLokCli !== undefined) return cachedLokCli ?? undefined
  const candidates: string[] = []
  if (process.env.NLFM_LOK_CLI) candidates.push(process.env.NLFM_LOK_CLI)
  try {
    const req = createRequire(import.meta.url)
    const entry = req.resolve('@deepseek-ai/libreoffice-kit')
    candidates.push(nodePath.join(nodePath.dirname(entry), 'cli.js'))
  } catch { /* 独立引擎环境未装 libreoffice-kit */ }
  const nodePrefixLib = nodePath.resolve(nodePath.dirname(process.execPath), '..', 'lib', 'node_modules')
  candidates.push(
    nodePath.join(nodePrefixLib, '@deepseek-ai', 'dsh', 'node_modules', '@deepseek-ai', 'libreoffice-kit', 'lib', 'cli.js'),
  )
  for (const c of candidates) {
    try {
      if (c && fs.statSync(c).isFile()) {
        cachedLokCli = c
        return c
      }
    } catch { /* 忽略不存在路径 */ }
  }
  cachedLokCli = null
  return undefined
}

/**
 * 若文件本身是 ZIP (.docx)，直接返回原路径；
 * 若文件是 OLE2 二进制 .doc 且本机有可用无损转换器（LibreOffice Kit / soffice / macOS textutil），
 * 按文件 SHA-256 转换并缓存成临时 .docx 返回路径；否则返回 undefined（由纯 TypeScript 解析器接管）。
 */
export function ensureDocAsDocx(file: string, opts: { pureParser?: boolean } = {}): string | undefined {
  if (opts.pureParser || process.env.NLFM_DOC_CONVERTER === 'none') return undefined
  let buf: Buffer
  try {
    buf = fs.readFileSync(file)
  } catch {
    return undefined
  }
  const kind = detectDocKind(buf)
  if (kind === 'docx') return file
  if (kind !== 'ole2') return undefined

  const sha = createHash('sha256').update(buf).digest('hex')
  const cacheDir = nodePath.join(os.tmpdir(), 'nlfm-doc-cache')
  const targetDocx = nodePath.join(cacheDir, `${sha}.docx`)
  try {
    const st = fs.statSync(targetDocx)
    if (st.isFile() && st.size > 64) return targetDocx
  } catch { /* 尚未缓存 */ }

  fs.mkdirSync(cacheDir, { recursive: true })
  const absIn = nodePath.resolve(file)
  const tmpStem = `${sha}-${process.pid}-${Date.now()}`
  const tmpInput = nodePath.join(cacheDir, `${tmpStem}.doc`)
  const tmpDocx = nodePath.join(cacheDir, `${tmpStem}.docx`)

  const finalizeIfValid = (candidatePath: string): string | undefined => {
    try {
      const outBuf = fs.readFileSync(candidatePath)
      if (outBuf.length >= 4 && outBuf.subarray(0, 4).equals(ZIP_MAGIC)) {
        fs.renameSync(candidatePath, targetDocx)
        return targetDocx
      }
    } catch { /* 忽略失败 */ }
    return undefined
  }

  try {
    // 确保输入路径后缀严格为 .doc（部分用户附件副本可能无扩展名或大写扩展名）
    const inputForConv = absIn.toLowerCase().endsWith('.doc') ? absIn : (fs.copyFileSync(absIn, tmpInput), tmpInput)

    // 1. 优先用预编译 LibreOffice Kit（跨平台一致，含 WASM 与原生后端）
    const lokCli = findLibreOfficeKitCli()
    if (lokCli) {
      const r = spawnSync(process.execPath, [lokCli, 'convert', '--input', inputForConv, '--output', tmpDocx], {
        timeout: 45_000,
        stdio: 'ignore',
      })
      if (r.status === 0) {
        const ok = finalizeIfValid(tmpDocx)
        if (ok) return ok
      }
    }

    // 2. 系统 LibreOffice / soffice
    for (const bin of ['soffice', 'libreoffice']) {
      const subDir = nodePath.join(cacheDir, `lo-${tmpStem}`)
      try {
        fs.mkdirSync(subDir, { recursive: true })
        const r = spawnSync(bin, ['--headless', '--convert-to', 'docx', '--outdir', subDir, inputForConv], {
          timeout: 30_000,
          stdio: 'ignore',
        })
        if (r.status === 0) {
          const produced = fs.readdirSync(subDir).find((n) => n.toLowerCase().endsWith('.docx'))
          if (produced) {
            const ok = finalizeIfValid(nodePath.join(subDir, produced))
            if (ok) return ok
          }
        }
      } catch { /* 未安装 */ } finally {
        fs.rmSync(subDir, { recursive: true, force: true })
      }
    }

    // 3. macOS 自带 textutil
    if (process.platform === 'darwin') {
      const r = spawnSync('textutil', ['-convert', 'docx', '-output', tmpDocx, inputForConv], {
        timeout: 20_000,
        stdio: 'ignore',
      })
      if (r.status === 0) {
        const ok = finalizeIfValid(tmpDocx)
        if (ok) return ok
      }
    }
  } finally {
    fs.rmSync(tmpInput, { force: true })
    fs.rmSync(tmpDocx, { force: true })
  }
  return undefined
}

// ---------------------------------------------------------------- 纯 TypeScript OLE2 CFB + MS-DOC FIB & PieceTable 解析器

interface CfbEntry {
  name: string
  objType: number
  startSec: number
  size: number
}

function readCfbStreams(buf: Buffer): Map<string, Buffer> {
  if (buf.length < 512 || !buf.subarray(0, 8).equals(OLE2_MAGIC)) {
    throw new Error('不是有效的 OLE2 复合文档')
  }
  const sectorShift = buf.readUInt16LE(0x1e)
  const miniSectorShift = buf.readUInt16LE(0x20)
  if (sectorShift < 7 || sectorShift > 16 || miniSectorShift < 4 || miniSectorShift > sectorShift) {
    throw new Error('OLE2 扇区参数损坏')
  }
  const sectorSize = 1 << sectorShift
  const miniSectorSize = 1 << miniSectorShift
  const firstDirSector = buf.readUInt32LE(0x30)
  const miniStreamCutoff = buf.readUInt32LE(0x38) || 4096
  const firstMiniFatSector = buf.readUInt32LE(0x3c)
  const firstDifatSector = buf.readUInt32LE(0x44)
  const numDifatSectors = buf.readUInt32LE(0x48)

  const END_CHAIN = 0xfffffffc
  const sectorSlice = (secId: number): Buffer | undefined => {
    const off = (secId + 1) * sectorSize
    if (off < 0 || off + sectorSize > buf.length) return undefined
    return buf.subarray(off, off + sectorSize)
  }

  const fatSectorIds: number[] = []
  for (let i = 0; i < 109; i += 1) {
    const id = buf.readUInt32LE(0x4c + i * 4)
    if (id < END_CHAIN) fatSectorIds.push(id)
  }
  let difatSec = firstDifatSector
  const perDifat = sectorSize / 4 - 1
  for (let n = 0; n < numDifatSectors && difatSec < END_CHAIN; n += 1) {
    const s = sectorSlice(difatSec)
    if (!s) break
    for (let i = 0; i < perDifat; i += 1) {
      const id = s.readUInt32LE(i * 4)
      if (id < END_CHAIN) fatSectorIds.push(id)
    }
    difatSec = s.readUInt32LE(perDifat * 4)
  }

  const entriesPerFat = sectorSize / 4
  const fat = new Uint32Array(fatSectorIds.length * entriesPerFat)
  fat.fill(0xffffffff)
  fatSectorIds.forEach((secId, idx) => {
    const s = sectorSlice(secId)
    if (!s) return
    for (let i = 0; i < entriesPerFat; i += 1) {
      fat[idx * entriesPerFat + i] = s.readUInt32LE(i * 4)
    }
  })

  const readSectorChain = (startSec: number, expectedBytes?: number): Buffer => {
    const chunks: Buffer[] = []
    let total = 0
    let cur = startSec
    const seen = new Set<number>()
    while (cur < END_CHAIN && !seen.has(cur)) {
      seen.add(cur)
      const s = sectorSlice(cur)
      if (!s) break
      chunks.push(s)
      total += s.length
      if (expectedBytes !== undefined && total >= expectedBytes) break
      cur = cur < fat.length ? fat[cur]! : 0xffffffff
    }
    const merged = Buffer.concat(chunks)
    return expectedBytes !== undefined && merged.length > expectedBytes ? merged.subarray(0, expectedBytes) : merged
  }

  const dirBuf = readSectorChain(firstDirSector)
  const entries: CfbEntry[] = []
  for (let off = 0; off + 128 <= dirBuf.length; off += 128) {
    const objType = dirBuf[off + 66]!
    if (objType === 0) continue
    const nameBytes = Math.min(64, dirBuf.readUInt16LE(off + 64))
    const name = nameBytes >= 2 ? dirBuf.subarray(off, off + nameBytes - 2).toString('utf16le') : ''
    const startSec = dirBuf.readUInt32LE(off + 116)
    const size = sectorShift >= 12 ? Number(dirBuf.readBigUInt64LE(off + 120)) : dirBuf.readUInt32LE(off + 120)
    entries.push({ name, objType, startSec, size })
  }

  const root = entries.find((e) => e.objType === 5) ?? entries[0]
  const miniContainer = root && root.startSec < END_CHAIN ? readSectorChain(root.startSec, root.size || undefined) : Buffer.alloc(0)
  const miniFatBuf = firstMiniFatSector < END_CHAIN ? readSectorChain(firstMiniFatSector) : Buffer.alloc(0)
  const miniFat = new Uint32Array(Math.floor(miniFatBuf.length / 4))
  for (let i = 0; i < miniFat.length; i += 1) miniFat[i] = miniFatBuf.readUInt32LE(i * 4)

  const readMiniChain = (startMini: number, size: number): Buffer => {
    const chunks: Buffer[] = []
    let total = 0
    let cur = startMini
    const seen = new Set<number>()
    while (cur < END_CHAIN && !seen.has(cur) && total < size) {
      seen.add(cur)
      const off = cur * miniSectorSize
      if (off < 0 || off + miniSectorSize > miniContainer.length) break
      chunks.push(miniContainer.subarray(off, off + miniSectorSize))
      total += miniSectorSize
      cur = cur < miniFat.length ? miniFat[cur]! : 0xffffffff
    }
    const merged = Buffer.concat(chunks)
    return merged.length > size ? merged.subarray(0, size) : merged
  }

  const streams = new Map<string, Buffer>()
  for (const e of entries) {
    if (e.objType !== 2) continue
    const data = e.size < miniStreamCutoff && miniContainer.length > 0
      ? readMiniChain(e.startSec, e.size)
      : readSectorChain(e.startSec, e.size)
    streams.set(e.name, data)
  }
  return streams
}

function decodeCp1252(slice: Buffer): string {
  let out = ''
  for (let i = 0; i < slice.length; i += 1) {
    const b = slice[i]!
    const mapped = b >= 0x80 && b <= 0x9f ? CP1252_EXT[b] : undefined
    out += String.fromCharCode(mapped ?? b)
  }
  return out
}

interface ParsedOle2Doc {
  mainText: string
  footnoteText: string
  commentText: string
  textboxText: string
}

function extractOle2WordStreams(buf: Buffer): ParsedOle2Doc {
  const streams = readCfbStreams(buf)
  const wordDoc = streams.get('WordDocument')
  if (!wordDoc || wordDoc.length < 0x9a) {
    throw new Error('不是有效的 Word .doc 文档（缺少 WordDocument 流）')
  }
  const flags = wordDoc.readUInt16LE(0x0a)
  if ((flags & 0x0100) !== 0) {
    throw new Error('这份 .doc 文档设了密码加密，请先在 Word 里取消密码或另存为未加密的文档')
  }
  const whichTable = (flags & 0x0200) !== 0 ? '1Table' : '0Table'
  const tableStream = streams.get(whichTable) ?? streams.get(whichTable === '1Table' ? '0Table' : '1Table')

  const csw = wordDoc.readUInt16LE(0x20)
  const pos1 = 0x22 + csw * 2
  const cslw = pos1 + 2 <= wordDoc.length ? wordDoc.readUInt16LE(pos1) : 0
  const lwStart = pos1 + 2
  const i32 = (off: number) => (off + 4 <= wordDoc.length ? Math.max(0, wordDoc.readInt32LE(off)) : 0)
  const ccpText = i32(lwStart + 12)
  const ccpFtn = i32(lwStart + 16)
  const ccpHdd = i32(lwStart + 20)
  const ccpMcr = i32(lwStart + 24)
  const ccpAtn = i32(lwStart + 28)
  const ccpEdn = i32(lwStart + 32)
  const ccpTxbx = i32(lwStart + 36)

  const pos2 = lwStart + cslw * 4
  const cbRgFcLcb = pos2 + 2 <= wordDoc.length ? wordDoc.readUInt16LE(pos2) : 0
  const fcLcbStart = pos2 + 2
  const fcClx = cbRgFcLcb > 33 && fcLcbStart + 34 * 8 <= wordDoc.length ? wordDoc.readUInt32LE(fcLcbStart + 33 * 8) : 0
  const lcbClx = cbRgFcLcb > 33 && fcLcbStart + 34 * 8 <= wordDoc.length ? wordDoc.readUInt32LE(fcLcbStart + 33 * 8 + 4) : 0

  let fullText = ''
  if (tableStream && lcbClx > 0 && fcClx + lcbClx <= tableStream.length) {
    const clx = tableStream.subarray(fcClx, fcClx + lcbClx)
    let off = 0
    while (off < clx.length && clx[off] === 0x01) {
      if (off + 3 > clx.length) break
      const cbGrpprl = clx.readUInt16LE(off + 1)
      off += 3 + cbGrpprl
    }
    if (off + 5 <= clx.length && clx[off] === 0x02) {
      const lcb = clx.readUInt32LE(off + 1)
      const plcPcd = clx.subarray(off + 5, Math.min(clx.length, off + 5 + lcb))
      const n = Math.floor((plcPcd.length - 4) / 12)
      const pieces: string[] = []
      for (let i = 0; i < n; i += 1) {
        const cp0 = plcPcd.readUInt32LE(i * 4)
        const cp1 = plcPcd.readUInt32LE((i + 1) * 4)
        const chars = cp1 > cp0 ? cp1 - cp0 : 0
        if (!chars) continue
        const pcdOff = (n + 1) * 4 + i * 8
        const fcComp = plcPcd.readUInt32LE(pcdOff + 2)
        const compressed = (fcComp & 0x40000000) !== 0
        if (compressed) {
          const byteStart = (fcComp & 0x3fffffff) >>> 1
          const slice = wordDoc.subarray(byteStart, Math.min(wordDoc.length, byteStart + chars))
          pieces.push(decodeCp1252(slice))
        } else {
          const byteStart = fcComp & 0x3fffffff
          const slice = wordDoc.subarray(byteStart, Math.min(wordDoc.length, byteStart + chars * 2))
          pieces.push(slice.toString('utf16le'))
        }
      }
      fullText = pieces.join('')
    }
  }

  // 老旧 Word 6/95 非 CLX 回退：直接读 FibBase 的 fcMin..fcMac
  if (!fullText) {
    const fcMin = wordDoc.readUInt32LE(0x18)
    const fcMac = wordDoc.readUInt32LE(0x1c)
    if (fcMac > fcMin && fcMin < wordDoc.length) {
      const rawSlice = wordDoc.subarray(fcMin, Math.min(wordDoc.length, fcMac))
      const fExtChar = (flags & 0x1000) !== 0
      fullText = fExtChar ? rawSlice.toString('utf16le') : decodeSmartText(rawSlice, 'gb18030')
    }
  }

  const totalMain = ccpText || fullText.length
  const pFtn = totalMain
  const pHdd = pFtn + ccpFtn
  const pMcr = pHdd + ccpHdd
  const pAtn = pMcr + ccpMcr
  const pEdn = pAtn + ccpAtn
  const pTxbx = pEdn + ccpEdn
  return {
    mainText: fullText.slice(0, totalMain),
    footnoteText: ccpFtn > 0 ? fullText.slice(pFtn, pHdd) : '',
    commentText: ccpAtn > 0 ? fullText.slice(pAtn, pEdn) : '',
    textboxText: ccpTxbx > 0 ? fullText.slice(pTxbx, pTxbx + ccpTxbx) : '',
  }
}

/** 剥离 MS-DOC 域指令（\x13 指令 \x14 显示结果 \x15），只保留显示结果文字。 */
function stripWordBinaryFields(raw: string): string {
  let out = ''
  const stack: { inResult: boolean }[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    if (code === 0x13) {
      stack.push({ inResult: false })
      continue
    }
    if (code === 0x14) {
      if (stack.length) stack[stack.length - 1]!.inResult = true
      continue
    }
    if (code === 0x15) {
      stack.pop()
      continue
    }
    if (stack.some((s) => !s.inResult)) continue
    if (code === 0x0b) {
      out += '\n'
      continue
    }
    if (code === 0x1e) {
      out += '-'
      continue
    }
    // 跳过图片/OLE锚点、批注锚点、尾注/脚注内联标记与软连字符控制码
    if (code === 0x01 || code === 0x02 || code === 0x05 || code === 0x08 || code === 0x1f) continue
    out += raw[i]
  }
  return out
}

function toTextInlines(s: string, fmt: { b?: boolean; i?: boolean; sup?: boolean; sub?: boolean } = {}): Inline[] {
  const parts = s.split('\n')
  const raw: Inline[] = []
  parts.forEach((seg, idx) => {
    if (idx > 0) raw.push({ t: 'br' })
    if (seg) raw.push({ t: 'text', text: seg, ...fmt })
  })
  return finishInlines(raw)
}

function parseOle2TextToBlocks(parsed: ParsedOle2Doc): RawBlock[] {
  const cleaned = stripWordBinaryFields(parsed.mainText)
  const blocks: RawBlock[] = []
  let seq = 0
  let pIdx = 0
  let tIdx = 0
  let pendingBreak = false

  let tableRows: string[][] = []
  const flushTable = () => {
    if (!tableRows.length) return
    tIdx += 1
    const cols = Math.max(1, ...tableRows.map((r) => r.length))
    const rows: RawCell[][] = tableRows.map((r) => {
      const padded = [...r]
      while (padded.length < cols) padded.push('')
      return padded.map((cellTxt) => ({ content: toTextInlines(cellTxt.trim()) }))
    })
    const clues: Clues = {
      shape: 'table',
      at: `doc#t${tIdx}`,
      ...(pendingBreak ? { pageBreak: true } : {}),
    }
    pendingBreak = false
    seq += 1
    blocks.push({ id: `b${seq}`, content: [], clues, table: { rows } })
    tableRows = []
  }

  const pushPara = (txt: string, extraClues: Partial<Clues> = {}) => {
    const trimmed = txt.replace(/\r/g, '')
    if (!trimmed.trim()) return
    pIdx += 1
    const content = toTextInlines(trimmed)
    if (!content.length) return
    const clues: Clues = {
      shape: 'paragraph',
      at: `doc#p${pIdx}`,
      ...(pendingBreak ? { pageBreak: true } : {}),
      ...extraClues,
    }
    pendingBreak = false
    seq += 1
    blocks.push({ id: `b${seq}`, clues, content })
  }

  // 按 \x07（表格单元格/行结束符）、\r（段落结束）和 \x0c（分页符）扫描
  let i = 0
  let curCells: string[] = []
  while (i < cleaned.length) {
    const ch = cleaned[i]!
    if (ch === '\x0c') {
      flushTable()
      pendingBreak = true
      i += 1
      continue
    }
    // 查找下一个段落边界或单元格边界
    let j = i
    while (j < cleaned.length && cleaned[j] !== '\r' && cleaned[j] !== '\x07' && cleaned[j] !== '\x0c') {
      j += 1
    }
    const seg = cleaned.slice(i, j)
    const term = j < cleaned.length ? cleaned[j]! : ''

    if (term === '\x07') {
      if (seg === '' && curCells.length > 0) {
        // 连续两个 \x07（或单元格后的行尾 \x07）标志着表格一行结束
        tableRows.push(curCells)
        curCells = []
      } else {
        curCells.push(seg)
      }
      i = j + 1
      // Word 常见 \r\x07 作为行结束符
      if (curCells.length > 0 && i < cleaned.length && cleaned[i] === '\r' && cleaned[i + 1] === '\x07') {
        tableRows.push(curCells)
        curCells = []
        i += 2
      }
      continue
    }

    if (term === '\r' && j + 1 < cleaned.length && cleaned[j + 1] === '\x07') {
      // 段落回车紧跟 \x07：属于表格单元格或行尾标记
      if (seg === '' && curCells.length > 0) {
        tableRows.push(curCells)
        curCells = []
      } else {
        curCells.push(seg)
      }
      i = j + 2
      continue
    }

    if (curCells.length > 0) {
      tableRows.push(curCells)
      curCells = []
    }
    flushTable()
    pushPara(seg)
    i = term ? j + 1 : j
  }
  if (curCells.length > 0) tableRows.push(curCells)
  flushTable()

  if (parsed.textboxText.trim()) {
    for (const line of stripWordBinaryFields(parsed.textboxText).split(/\r+/)) {
      pushPara(line, { textbox: true })
    }
  }
  if (parsed.footnoteText.trim()) {
    for (const line of stripWordBinaryFields(parsed.footnoteText).split(/\r+/)) {
      const t = line.trim()
      if (!t) continue
      seq += 1
      blocks.push({ id: `b${seq}`, clues: { shape: 'paragraph', style: 'footnote text', at: `doc#fn${seq}` }, content: toTextInlines(t) })
    }
  }
  return blocks
}

function tryAntiwordFallback(file: string): RawBlock[] | undefined {
  try {
    const r = spawnSync('antiword', ['-w', '0', file], { timeout: 10_000, encoding: 'utf8' })
    if (r.status !== 0 || !r.stdout?.trim()) return undefined
    const blocks: RawBlock[] = []
    let seq = 0
    for (const para of r.stdout.split(/\n{2,}/)) {
      const t = para.trim()
      if (!t) continue
      seq += 1
      blocks.push({ id: `b${seq}`, clues: { shape: 'paragraph', at: `doc#p${seq}` }, content: toTextInlines(t) })
    }
    return blocks.length ? blocks : undefined
  } catch {
    return undefined
  }
}

// ---------------------------------------------------------------- Word 2003 XML（<w:wordDocument> / Flat OPC）

function ingestWord2003Xml(xmlText: string): { blocks: RawBlock[]; comments: DocxComment[] } {
  const root = parseXml(xmlText)
  if (!root) return { blocks: [], comments: [] }
  const blocks: RawBlock[] = []
  const comments: DocxComment[] = []
  let seq = 0
  let pIdx = 0
  let tIdx = 0

  for (const ann of descendants(root, 'aml:annotation')) {
    const wType = ann.attrs['w:type'] ?? ann.attrs.type ?? ''
    if (/comment/i.test(wType)) {
      const id = ann.attrs['aml:id'] ?? ann.attrs['w:id'] ?? String(comments.length + 1)
      const author = ann.attrs['aml:author'] ?? ann.attrs['w:author']
      const txt = descendants(ann, 'w:t').map((t) => allText(t)).join('').replace(/\s+/g, ' ').trim()
      if (txt) comments.push({ id, ...(author ? { author } : {}), anchorText: '', text: txt })
    }
  }
  for (const wc of descendants(root, 'w:comment')) {
    const id = wc.attrs['w:id'] ?? wc.attrs.id ?? String(comments.length + 1)
    const author = wc.attrs['w:author'] ?? wc.attrs.author
    const txt = descendants(wc, 'w:t').map((t) => allText(t)).join('').replace(/\s+/g, ' ').trim()
    if (txt && !comments.some((c) => c.id === id)) {
      comments.push({ id, ...(author ? { author } : {}), anchorText: '', text: txt })
    }
  }

  const readRuns = (container: XEl): Inline[] => {
    const out: Inline[] = []
    for (const r of descendants(container, 'w:r')) {
      const rPr = kid(r, 'w:rPr')
      const b = onOff(kid(rPr, 'w:b'))
      const i = onOff(kid(rPr, 'w:i'))
      const va = kid(rPr, 'w:vertAlign')?.attrs['w:val']
      for (const ch of kids(r)) {
        if (ch.name === 'w:t') {
          const s = allText(ch)
          if (s) {
            out.push({
              t: 'text',
              text: s,
              ...(b ? { b: true } : {}),
              ...(i ? { i: true } : {}),
              ...(va === 'superscript' ? { sup: true } : va === 'subscript' ? { sub: true } : {}),
            })
          }
        } else if (ch.name === 'w:tab') {
          out.push({ t: 'text', text: '\t' })
        } else if (ch.name === 'w:br') {
          out.push({ t: 'br' })
        }
      }
    }
    return finishInlines(out)
  }

  const walkBodyNodes = (el: XEl) => {
    for (const ch of kids(el)) {
      if (ch.name === 'w:p') {
        const content = readRuns(ch)
        if (!content.length) continue
        const pPr = kid(ch, 'w:pPr')
        const style = kid(pPr, 'w:pStyle')?.attrs['w:val']
        const jc = kid(pPr, 'w:jc')?.attrs['w:val']
        const outLvl = kid(pPr, 'w:outlineLvl')?.attrs['w:val']
        pIdx += 1
        seq += 1
        blocks.push({
          id: `b${seq}`,
          clues: {
            shape: 'paragraph',
            at: `doc#p${pIdx}`,
            ...(style ? { style } : {}),
            ...(jc === 'center' || jc === 'right' || jc === 'both' ? { align: jc === 'both' ? 'justify' : jc } : {}),
            ...(outLvl !== undefined && Number.isFinite(Number(outLvl)) ? { outline: Number(outLvl) + 1 } : {}),
          },
          content,
        })
      } else if (ch.name === 'w:tbl') {
        const trs = kids(ch, 'w:tr')
        const rawRows = trs.map((tr) =>
          kids(tr, 'w:tc').map((tc): RawCell => {
            const cellParas = kids(tc, 'w:p').map((p) => readRuns(p)).filter((x) => x.length > 0)
            const merged: Inline[] = []
            cellParas.forEach((cp, idx) => {
              if (idx > 0) merged.push({ t: 'br' })
              merged.push(...cp)
            })
            const gridSpan = Number(kid(kid(tc, 'w:tcPr'), 'w:gridSpan')?.attrs['w:val'] ?? 1)
            return {
              content: finishInlines(merged),
              ...(gridSpan > 1 ? { colspan: gridSpan } : {}),
            }
          }),
        ).filter((r) => r.length > 0)
        if (rawRows.length) {
          tIdx += 1
          seq += 1
          blocks.push({ id: `b${seq}`, content: [], clues: { shape: 'table', at: `doc#t${tIdx}` }, table: { rows: rawRows } })
        }
      } else if (ch.name !== 'aml:annotation' && ch.name !== 'w:sectPr') {
        walkBodyNodes(ch)
      }
    }
  }

  const body = descendants(root, 'w:body')[0] ?? root
  walkBodyNodes(body)
  return { blocks, comments }
}

// ---------------------------------------------------------------- HTML / MHTML 伪 .doc 解析器

function decodeQuotedPrintable(input: string, charset?: string): string {
  const softJoined = input.replace(/=\r?\n/g, '')
  const bytes: number[] = []
  for (let i = 0; i < softJoined.length; i += 1) {
    if (softJoined[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(softJoined.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(softJoined.slice(i + 1, i + 3), 16))
      i += 2
    } else {
      bytes.push(softJoined.charCodeAt(i) & 0xff)
    }
  }
  return decodeSmartText(Buffer.from(bytes), charset)
}

function extractHtmlFromMhtml(buf: Buffer): string {
  const rawAscii = buf.toString('latin1')
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(rawAscii)
  if (!boundaryMatch) return decodeSmartText(buf)
  const boundary = `--${boundaryMatch[1] ?? boundaryMatch[2]}`
  const parts = rawAscii.split(boundary)
  for (const part of parts) {
    const splitIdx = part.search(/\r?\n\r?\n/)
    if (splitIdx < 0) continue
    const headers = part.slice(0, splitIdx)
    if (!/Content-Type:\s*text\/html/i.test(headers)) continue
    const bodyRaw = part.slice(splitIdx).replace(/^\r?\n\r?\n/, '')
    const charset = /charset=(?:"([^"]+)"|([^\s;]+))/i.exec(headers)?.[1] ?? /charset=(?:"([^"]+)"|([^\s;]+))/i.exec(headers)?.[2]
    const enc = /Content-Transfer-Encoding:\s*([^\s\r\n]+)/i.exec(headers)?.[1]?.toLowerCase()
    if (enc === 'base64') {
      return decodeSmartText(Buffer.from(bodyRaw.replace(/\s+/g, ''), 'base64'), charset)
    }
    if (enc === 'quoted-printable') {
      return decodeQuotedPrintable(bodyRaw, charset)
    }
    return decodeSmartText(Buffer.from(bodyRaw, 'latin1'), charset)
  }
  return decodeSmartText(buf)
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z0-9]+);/gi, (m, name: string) => HTML_ENTITIES[name.toLowerCase()] ?? m)
}

function parseHtmlFragmentToInlines(html: string): Inline[] {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<![^>]*>/g, '')
    .replace(/<(script|style|head|xml)\b[\s\S]*?<\/\1\s*>/gi, '')
  const out: Inline[] = []
  const stack: { b?: boolean; i?: boolean; sup?: boolean; sub?: boolean } = {}
  let bDepth = 0
  let iDepth = 0
  let supDepth = 0
  let subDepth = 0
  const tokenRe = /<(\/?)([a-zA-Z0-9:_-]+)([^>]*)>|([^<]+)/g
  for (const m of cleaned.matchAll(tokenRe)) {
    if (m[4] !== undefined) {
      const txt = decodeHtmlEntities(m[4].replace(/\s+/g, ' '))
      if (txt) {
        out.push({
          t: 'text',
          text: txt,
          ...(bDepth > 0 ? { b: true } : {}),
          ...(iDepth > 0 ? { i: true } : {}),
          ...(supDepth > 0 ? { sup: true } : subDepth > 0 ? { sub: true } : {}),
        })
      }
      continue
    }
    const closing = m[1] === '/'
    const tag = m[2]!.toLowerCase()
    const attrs = m[3] ?? ''
    if (tag === 'br' && !closing) {
      out.push({ t: 'br' })
    } else if (tag === 'b' || tag === 'strong') {
      bDepth = Math.max(0, bDepth + (closing ? -1 : 1))
    } else if (tag === 'i' || tag === 'em') {
      iDepth = Math.max(0, iDepth + (closing ? -1 : 1))
    } else if (tag === 'sup') {
      supDepth = Math.max(0, supDepth + (closing ? -1 : 1))
    } else if (tag === 'sub') {
      subDepth = Math.max(0, subDepth + (closing ? -1 : 1))
    } else if (tag === 'span' && !closing && /font-style\s*:\s*italic/i.test(attrs)) {
      stack.i = true
      iDepth += 1
    } else if (tag === 'span' && closing && stack.i) {
      stack.i = false
      iDepth = Math.max(0, iDepth - 1)
    }
  }
  const finished = finishInlines(out)
  // 去掉段首段尾纯空白
  if (finished.length && finished[0]!.t === 'text') {
    finished[0] = { ...finished[0]!, text: finished[0]!.text.replace(/^\s+/, '') }
  }
  if (finished.length && finished.at(-1)!.t === 'text') {
    const last = finished.at(-1)!
    if (last.t === 'text') finished[finished.length - 1] = { ...last, text: last.text.replace(/\s+$/, '') }
  }
  return finishInlines(finished)
}

function ingestHtmlAsDoc(htmlRaw: string): RawBlock[] {
  const body = htmlRaw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<![^>]*>/g, '')
    .replace(/<(script|style|head|noscript|xml)\b[\s\S]*?<\/\1\s*>/gi, '')
  const blocks: RawBlock[] = []
  let seq = 0
  let pIdx = 0
  let tIdx = 0

  const flushRichSegment = (seg: string) => {
    const blockRe = /<(h[1-6]|p|li|div|blockquote)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi
    let lastEnd = 0
    let matchedAny = false
    for (const m of seg.matchAll(blockRe)) {
      matchedAny = true
      const gap = seg.slice(lastEnd, m.index).trim()
      if (gap) {
        const gInl = parseHtmlFragmentToInlines(gap)
        if (gInl.length) {
          pIdx += 1
          seq += 1
          blocks.push({ id: `b${seq}`, clues: { shape: 'paragraph', at: `doc#p${pIdx}` }, content: gInl })
        }
      }
      const tag = m[1]!.toLowerCase()
      const attrs = m[2] ?? ''
      const inner = m[3] ?? ''
      // 若外层 div 里嵌套了子块标签，递归拆解避免整页压成一段
      if (tag === 'div' && /<(h[1-6]|p|li|div|table)\b/i.test(inner)) {
        flushRichSegment(inner)
      } else {
        const inl = parseHtmlFragmentToInlines(inner)
        if (inl.length) {
          const hLevel = /^h([1-6])$/.exec(tag) ? Number(tag[1]) : undefined
          const center = /text-align\s*:\s*center|align=["']?center/i.test(attrs)
          pIdx += 1
          seq += 1
          blocks.push({
            id: `b${seq}`,
            clues: {
              shape: 'paragraph',
              at: `doc#p${pIdx}`,
              ...(hLevel ? { style: `Heading ${hLevel}`, outline: hLevel } : {}),
              ...(center ? { align: 'center' } : {}),
            },
            content: inl,
          })
        }
      }
      lastEnd = m.index! + m[0].length
    }
    const tail = matchedAny ? seg.slice(lastEnd).trim() : seg.trim()
    if (tail) {
      for (const line of tail.split(/<br\b[^>]*>/i)) {
        const inl = parseHtmlFragmentToInlines(line)
        if (inl.length) {
          pIdx += 1
          seq += 1
          blocks.push({ id: `b${seq}`, clues: { shape: 'paragraph', at: `doc#p${pIdx}` }, content: inl })
        }
      }
    }
  }

  const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi
  let cursor = 0
  for (const tm of body.matchAll(tableRe)) {
    const before = body.slice(cursor, tm.index)
    if (before.trim()) flushRichSegment(before)
    const tblInner = tm[1] ?? ''
    const rows: RawCell[][] = []
    for (const tr of tblInner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
      const cells: RawCell[] = []
      for (const td of (tr[1] ?? '').matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
        const colspan = Number(/colspan=["']?(\d+)/i.exec(td[2] ?? '')?.[1] ?? 1)
        const rowspan = Number(/rowspan=["']?(\d+)/i.exec(td[2] ?? '')?.[1] ?? 1)
        cells.push({
          content: parseHtmlFragmentToInlines(td[3] ?? ''),
          ...(colspan > 1 ? { colspan } : {}),
          ...(rowspan > 1 ? { rowspan } : {}),
        })
      }
      if (cells.length) rows.push(cells)
    }
    if (rows.length) {
      tIdx += 1
      seq += 1
      blocks.push({ id: `b${seq}`, content: [], clues: { shape: 'table', at: `doc#t${tIdx}` }, table: { rows } })
    }
    cursor = tm.index! + tm[0].length
  }
  const rest = body.slice(cursor)
  if (rest.trim()) flushRichSegment(rest)
  return blocks
}

// ---------------------------------------------------------------- RTF 伪 .doc 解析器

function ingestRtfAsDoc(buf: Buffer): RawBlock[] {
  const src = buf.toString('latin1')
  const cpg = Number(/\\ansicpg(\d+)/.exec(src)?.[1] ?? 936)
  const encoding = cpg === 65001 ? 'utf-8' : cpg === 1252 ? 'windows-1252' : 'gb18030'
  const dec = (() => {
    try {
      return new TextDecoder(encoding)
    } catch {
      return new TextDecoder('gb18030')
    }
  })()

  const SKIP_DEST = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer', 'headerl', 'headerr', 'footerl', 'footerr'])
  interface RtfState { uc: number; skip: boolean; b: boolean; i: boolean }
  const stateStack: RtfState[] = []
  let cur: RtfState = { uc: 1, skip: false, b: false, i: false }
  const hexBytes: number[] = []
  let curRuns: Inline[] = []
  const paras: Inline[][] = []
  let curRow: Inline[][] = []
  let tableRows: Inline[][][] = []
  const blocks: RawBlock[] = []
  let seq = 0

  const flushHex = () => {
    if (!hexBytes.length) return
    const txt = dec.decode(Uint8Array.from(hexBytes))
    hexBytes.length = 0
    if (!cur.skip && txt) curRuns.push({ t: 'text', text: txt, ...(cur.b ? { b: true } : {}), ...(cur.i ? { i: true } : {}) })
  }
  const flushTable = () => {
    if (!tableRows.length) return
    const cols = Math.max(1, ...tableRows.map((r) => r.length))
    const rows: RawCell[][] = tableRows.map((r) => {
      const padded = [...r]
      while (padded.length < cols) padded.push([])
      return padded.map((c) => ({ content: finishInlines(c) }))
    })
    seq += 1
    blocks.push({ id: `b${seq}`, content: [], clues: { shape: 'table', at: `doc#t${seq}` }, table: { rows } })
    tableRows = []
  }
  const flushPara = () => {
    flushHex()
    flushTable()
    const fin = finishInlines(curRuns)
    curRuns = []
    if (fin.length && fin.some((x) => x.t !== 'text' || x.text.trim())) {
      seq += 1
      blocks.push({ id: `b${seq}`, clues: { shape: 'paragraph', at: `doc#p${seq}` }, content: fin })
      paras.push(fin)
    }
  }

  let i = 0
  while (i < src.length) {
    const ch = src[i]!
    if (ch === '{') {
      flushHex()
      stateStack.push({ ...cur })
      // {\*\dest ...} 扩展组默认跳过，除非是批注等可见正文
      if (src.slice(i + 1, i + 4) === '\\*\\') cur.skip = true
      i += 1
      continue
    }
    if (ch === '}') {
      flushHex()
      cur = stateStack.pop() ?? { uc: 1, skip: false, b: false, i: false }
      i += 1
      continue
    }
    if (ch === '\\') {
      const next = src[i + 1]
      if (next === "'" && /^[0-9a-fA-F]{2}$/.test(src.slice(i + 2, i + 4))) {
        hexBytes.push(Number.parseInt(src.slice(i + 2, i + 4), 16))
        i += 4
        continue
      }
      flushHex()
      if (next === '\\' || next === '{' || next === '}') {
        if (!cur.skip) curRuns.push({ t: 'text', text: next, ...(cur.b ? { b: true } : {}), ...(cur.i ? { i: true } : {}) })
        i += 2
        continue
      }
      if (next === '~') {
        if (!cur.skip) curRuns.push({ t: 'text', text: '\u00a0' })
        i += 2
        continue
      }
      const ctrl = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(src.slice(i))
      if (ctrl) {
        const word = ctrl[1]!.toLowerCase()
        const param = ctrl[2] !== undefined ? Number(ctrl[2]) : undefined
        i += ctrl[0].length
        if (SKIP_DEST.has(word)) {
          cur.skip = true
        } else if (word === 'uc' && param !== undefined) {
          cur.uc = Math.max(0, param)
        } else if (word === 'u' && param !== undefined) {
          const cp = param < 0 ? param + 65536 : param
          if (!cur.skip) curRuns.push({ t: 'text', text: String.fromCodePoint(cp), ...(cur.b ? { b: true } : {}), ...(cur.i ? { i: true } : {}) })
          // 跳过紧随 \uN 的 ANSI 替代字符（如 \'3f 或 ?）
          let skipped = 0
          while (skipped < cur.uc && i < src.length) {
            if (src[i] === '\\' && src[i + 1] === "'" && /^[0-9a-fA-F]{2}$/.test(src.slice(i + 2, i + 4))) i += 4
            else i += 1
            skipped += 1
          }
        } else if (!cur.skip) {
          if (word === 'par' || word === 'sect') flushPara()
          else if (word === 'line') curRuns.push({ t: 'br' })
          else if (word === 'tab') curRuns.push({ t: 'text', text: '\t' })
          else if (word === 'cell') {
            curRow.push(finishInlines(curRuns))
            curRuns = []
          } else if (word === 'row') {
            if (curRow.length) tableRows.push(curRow)
            curRow = []
          } else if (word === 'b') cur.b = param !== 0
          else if (word === 'i') cur.i = param !== 0
          else if (word === 'pard' || word === 'plain') {
            cur.b = false
            cur.i = false
          }
        }
        continue
      }
      i += 1
      continue
    }
    if (ch === '\r' || ch === '\n') {
      flushHex()
      i += 1
      continue
    }
    flushHex()
    if (!cur.skip) curRuns.push({ t: 'text', text: ch, ...(cur.b ? { b: true } : {}), ...(cur.i ? { i: true } : {}) })
    i += 1
  }
  if (curRow.length) tableRows.push(curRow)
  flushTable()
  flushPara()
  return blocks
}

// ---------------------------------------------------------------- 对外导出接口

/** 提取 .doc 文档里的批注（支持转换后的 .docx、Word 2003 XML 以及 OLE2 二进制批注流）。 */
export function extractDocComments(file: string, opts: { pureParser?: boolean } = {}): DocxComment[] {
  let buf: Buffer
  try {
    buf = fs.readFileSync(file)
  } catch {
    return []
  }
  const kind = detectDocKind(buf)
  if (kind === 'word2003xml') return ingestWord2003Xml(decodeSmartText(buf)).comments
  if (kind === 'ole2') {
    try {
      const parsed = extractOle2WordStreams(buf)
      if (!parsed.commentText.trim()) return []
      return stripWordBinaryFields(parsed.commentText)
        .split(/\r+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((text, idx) => ({ id: String(idx + 1), anchorText: '', text }))
    } catch {
      return []
    }
  }
  return []
}

/** 读入 .doc 文档，返回与 ingestDocx 完全同构的 IngestResult。 */
export function ingestDoc(file: string, opts: DocIngestOptions = {}): IngestResult {
  const buf = fs.readFileSync(file)
  const kind = detectDocKind(buf)
  if (kind === 'docx') return ingestDocx(file, opts)

  if (kind === 'ole2') {
    const converted = ensureDocAsDocx(file, opts)
    if (converted) return ingestDocx(converted, opts)
    let blocks: RawBlock[] = []
    const warnings: string[] = []
    try {
      const parsed = extractOle2WordStreams(buf)
      blocks = parseOle2TextToBlocks(parsed)
    } catch (err) {
      if (err instanceof Error && /密码加密/.test(err.message)) throw err
      const fallback = tryAntiwordFallback(file)
      if (!fallback) throw err
      blocks = fallback
    }
    return { blocks, warnings, missed: [] }
  }

  if (kind === 'word2003xml') {
    const { blocks } = ingestWord2003Xml(decodeSmartText(buf))
    return { blocks, warnings: [], missed: [] }
  }

  if (kind === 'mhtml') {
    const html = extractHtmlFromMhtml(buf)
    return { blocks: ingestHtmlAsDoc(html), warnings: [], missed: [] }
  }

  if (kind === 'html') {
    const charsetHint = /charset=["']?([a-zA-Z0-9_-]+)/i.exec(buf.subarray(0, 2048).toString('latin1'))?.[1]
    const html = decodeSmartText(buf, charsetHint)
    return { blocks: ingestHtmlAsDoc(html), warnings: [], missed: [] }
  }

  if (kind === 'rtf') {
    return { blocks: ingestRtfAsDoc(buf), warnings: [], missed: [] }
  }

  // 纯文本伪 .doc
  const tmpMd = nodePath.join(os.tmpdir(), `nlfm-doc-txt-${process.pid}-${Date.now()}.md`)
  try {
    fs.writeFileSync(tmpMd, decodeSmartText(buf), 'utf8')
    return ingestMarkdown(tmpMd, opts)
  } finally {
    fs.rmSync(tmpMd, { force: true })
  }
}

/** 为无法转成 OOXML ZIP 的异构 .doc 生成兼容 docxFormat 的结构化摘要，供子 agent 与 checkWord 统一读取。 */
export function docFormatFallback(file: string, opts: { paras?: { start: number; end: number }; pureParser?: boolean } = {}): Record<string, unknown> {
  const ing = ingestDoc(file, { pureParser: opts.pureParser })
  const comments = extractDocComments(file, { pureParser: opts.pureParser })
  const allParas: Record<string, unknown>[] = []
  const tables: Record<string, unknown>[] = []
  const textboxes: Record<string, unknown>[] = []

  ing.blocks.forEach((b) => {
    if (b.table) {
      const columns = Math.max(0, ...b.table.rows.map((r) => r.reduce((s, c) => s + (c.colspan ?? 1), 0)))
      tables.push({ index: tables.length + 1, rows: b.table.rows.length, columns, borders: true })
      for (const row of b.table.rows) {
        for (const cell of row) {
          const t = cell.content.map((x) => (x.t === 'text' ? x.text : x.t === 'br' ? '\n' : '')).join('')
          if (t.trim()) {
            allParas.push({
              index: allParas.length + 1,
              text: t,
              style: undefined,
              direct: {},
              resolved: {},
              inTable: true,
            })
          }
        }
      }
      return
    }
    const txt = (b.content ?? []).map((x) => (x.t === 'text' ? x.text : x.t === 'br' ? '\n' : '')).join('')
    if (b.clues.textbox) {
      textboxes.push({ index: textboxes.length + 1, text: txt })
    }
    allParas.push({
      index: allParas.length + 1,
      text: txt,
      style: b.clues.style ? { id: b.clues.style, name: b.clues.style, displayName: b.clues.style } : undefined,
      direct: {},
      resolved: {},
      ...(b.clues.outline !== undefined ? { outlineLevel: b.clues.outline } : {}),
      inTable: false,
    })
  })

  const paragraphs = allParas.filter(
    (p) => !opts.paras || (Number(p.index) >= opts.paras.start && Number(p.index) <= opts.paras.end),
  )
  return {
    file,
    documentDefaults: { resolved: {} },
    sections: [{ index: 1, page: {}, margins: {}, differentFirstPage: false, differentOddEven: false, headers: {}, footers: {} }],
    styles: [],
    paragraphs,
    comments,
    textboxes,
    shapes: [],
    tables,
    settings: { differentOddEven: false },
  }
}
