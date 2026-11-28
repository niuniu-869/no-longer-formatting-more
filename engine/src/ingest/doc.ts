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
import { allText, descendants, kid, kids, onOff, parseXml, path as xmlPath, type XEl } from './xml.ts'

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

interface SectionReport {
  index: number
  page: { widthPt?: number; heightPt?: number; paper?: string; orientation?: string }
  margins: {
    topPt?: number
    bottomPt?: number
    leftPt?: number
    rightPt?: number
    gutterPt?: number
    headerPt?: number
    footerPt?: number
  }
  differentFirstPage: boolean
  differentOddEven: boolean
  headers: Record<string, unknown>
  footers: Record<string, unknown>
}

const round2 = (v: number): number => Math.round(v * 100) / 100
const round4 = (v: number): number => Math.round(v * 10000) / 10000

function makeSectionReport(
  index: number,
  pageIn: { widthPt?: number; heightPt?: number; orientation?: string },
  marIn: {
    topPt?: number
    bottomPt?: number
    leftPt?: number
    rightPt?: number
    gutterPt?: number
    headerPt?: number
    footerPt?: number
  },
  extra: {
    differentFirstPage?: boolean
    differentOddEven?: boolean
    headers?: Record<string, unknown>
    footers?: Record<string, unknown>
  } = {},
): SectionReport {
  const hasPage = pageIn.widthPt !== undefined || pageIn.heightPt !== undefined || pageIn.orientation !== undefined
  const orient = pageIn.orientation ?? 'portrait'
  const w = pageIn.widthPt !== undefined ? round4(pageIn.widthPt) : undefined
  const h = pageIn.heightPt !== undefined ? round4(pageIn.heightPt) : undefined
  const paper = w && h ? (orient === 'landscape' ? `${round2(h)} × ${round2(w)} pt` : `${round2(w)} × ${round2(h)} pt`) : undefined
  const page = hasPage
    ? {
        ...(w !== undefined ? { widthPt: w } : {}),
        ...(h !== undefined ? { heightPt: h } : {}),
        ...(paper !== undefined ? { paper } : {}),
        orientation: orient,
      }
    : {}
  const margins: SectionReport['margins'] = {
    ...(marIn.topPt !== undefined ? { topPt: round4(marIn.topPt) } : {}),
    ...(marIn.bottomPt !== undefined ? { bottomPt: round4(marIn.bottomPt) } : {}),
    ...(marIn.leftPt !== undefined ? { leftPt: round4(marIn.leftPt) } : {}),
    ...(marIn.rightPt !== undefined ? { rightPt: round4(marIn.rightPt) } : {}),
    ...(marIn.gutterPt !== undefined ? { gutterPt: round4(marIn.gutterPt) } : {}),
    ...(marIn.headerPt !== undefined ? { headerPt: round4(marIn.headerPt) } : {}),
    ...(marIn.footerPt !== undefined ? { footerPt: round4(marIn.footerPt) } : {}),
  }
  return {
    index,
    page,
    margins,
    differentFirstPage: extra.differentFirstPage ?? false,
    differentOddEven: extra.differentOddEven ?? false,
    headers: extra.headers ?? {},
    footers: extra.footers ?? {},
  }
}

function emptySectionReport(index = 1): SectionReport {
  return makeSectionReport(index, {}, {})
}

/** 按 MS-DOC PlcfSed + Sepx grpprl 解码节页面尺寸与页边距（全部带越界安全防护）。 */
function parseOle2PlcfSed(
  wordDoc: Buffer,
  tableStream: Buffer | undefined,
  fcPlcfsed: number,
  lcbPlcfsed: number,
): { sections: SectionReport[]; endCps: number[] } {
  if (
    !tableStream ||
    lcbPlcfsed < 20 ||
    fcPlcfsed >= tableStream.length ||
    fcPlcfsed + lcbPlcfsed > tableStream.length
  ) {
    return { sections: [], endCps: [] }
  }
  const n = Math.floor((lcbPlcfsed - 4) / 16)
  if (n <= 0 || n > 4096) return { sections: [], endCps: [] }
  const plcSed = tableStream.subarray(fcPlcfsed, fcPlcfsed + lcbPlcfsed)
  const sedBase = (n + 1) * 4
  if (sedBase + n * 12 > plcSed.length) return { sections: [], endCps: [] }

  const endCps: number[] = []
  for (let i = 1; i <= n; i += 1) {
    endCps.push(plcSed.readUInt32LE(i * 4))
  }

  const sections: SectionReport[] = []
  for (let i = 0; i < n; i += 1) {
    // MS-DOC 标准默认 SEP（twips）
    let xaPage = 12240
    let yaPage = 15840
    let dyaTop = 1440
    let dyaBottom = 1440
    let dxaLeft = 1800
    let dxaRight = 1800
    let dzaGutter = 0
    let dyaHdrTop = 720
    let dyaHdrBottom = 720
    let orient: 'portrait' | 'landscape' = 'portrait'
    let titlePage = false

    const sedOff = sedBase + i * 12
    const fcSepx = sedOff + 6 <= plcSed.length ? plcSed.readInt32LE(sedOff + 2) : -1
    if (fcSepx > 0 && fcSepx + 2 <= wordDoc.length) {
      const cb = wordDoc.readUInt16LE(fcSepx)
      const grpStart = fcSepx + 2
      const grpEnd = Math.min(wordDoc.length, grpStart + cb)
      let pos = grpStart
      while (pos + 2 <= grpEnd) {
        const sprm = wordDoc.readUInt16LE(pos)
        const spra = (sprm >>> 13) & 0x7
        let opOff = pos + 2
        let opLen = 0
        if (spra === 0 || spra === 1) opLen = 1
        else if (spra === 2 || spra === 4 || spra === 5) opLen = 2
        else if (spra === 3) opLen = 4
        else if (spra === 7) opLen = 3
        else {
          // spra === 6: 1B 变长操作数
          if (pos + 3 > grpEnd) break
          opLen = wordDoc[pos + 2]!
          opOff = pos + 3
        }
        if (opOff + opLen > grpEnd) break

        switch (sprm) {
          case 0xb01f: {
            if (opLen >= 2) {
              const v = wordDoc.readUInt16LE(opOff)
              if (v >= 144 && v <= 63360) xaPage = v
            }
            break
          }
          case 0xb020: {
            if (opLen >= 2) {
              const v = wordDoc.readUInt16LE(opOff)
              if (v >= 144 && v <= 63360) yaPage = v
            }
            break
          }
          case 0x301d: {
            if (opLen >= 1) orient = wordDoc[opOff] === 1 ? 'landscape' : 'portrait'
            break
          }
          case 0xb021: {
            if (opLen >= 2) {
              const v = wordDoc.readUInt16LE(opOff)
              if (v <= 31680) dxaLeft = v
            }
            break
          }
          case 0xb022: {
            if (opLen >= 2) {
              const v = wordDoc.readUInt16LE(opOff)
              if (v <= 31680) dxaRight = v
            }
            break
          }
          case 0x9023: {
            // sprmSDyaTop 为有符号 Int16，负值表示精确固定上边距
            if (opLen >= 2) {
              const v = Math.abs(wordDoc.readInt16LE(opOff))
              if (v <= 31680) dyaTop = v
            }
            break
          }
          case 0x9024: {
            // sprmSDyaBottom 为有符号 Int16，负值表示精确固定下边距
            if (opLen >= 2) {
              const v = Math.abs(wordDoc.readInt16LE(opOff))
              if (v <= 31680) dyaBottom = v
            }
            break
          }
          case 0xb025: {
            if (opLen >= 2) {
              const v = wordDoc.readUInt16LE(opOff)
              if (v <= 31680) dzaGutter = v
            }
            break
          }
          case 0xb017: {
            if (opLen >= 2) {
              const v = wordDoc.readUInt16LE(opOff)
              if (v <= 31680) dyaHdrTop = v
            }
            break
          }
          case 0xb018: {
            if (opLen >= 2) {
              const v = wordDoc.readUInt16LE(opOff)
              if (v <= 31680) dyaHdrBottom = v
            }
            break
          }
          case 0x300a: {
            if (opLen >= 1) titlePage = wordDoc[opOff]! !== 0
            break
          }
        }
        pos = opOff + opLen
      }
    }

    if (orient === 'landscape' && xaPage < yaPage) {
      const tmp = xaPage
      xaPage = yaPage
      yaPage = tmp
    }

    sections.push(
      makeSectionReport(
        i + 1,
        { widthPt: xaPage / 20, heightPt: yaPage / 20, orientation: orient },
        {
          topPt: dyaTop / 20,
          bottomPt: dyaBottom / 20,
          leftPt: dxaLeft / 20,
          rightPt: dxaRight / 20,
          gutterPt: dzaGutter / 20,
          headerPt: dyaHdrTop / 20,
          footerPt: dyaHdrBottom / 20,
        },
        { differentFirstPage: titlePage },
      ),
    )
  }

  return { sections, endCps }
}

interface ParsedOle2Doc {
  mainText: string
  footnoteText: string
  commentText: string
  textboxText: string
  sections: SectionReport[]
  sectionEndCps: number[]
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
  const fcPlcfsed = cbRgFcLcb > 6 && fcLcbStart + 7 * 8 <= wordDoc.length ? wordDoc.readUInt32LE(fcLcbStart + 6 * 8) : 0
  const lcbPlcfsed = cbRgFcLcb > 6 && fcLcbStart + 7 * 8 <= wordDoc.length ? wordDoc.readUInt32LE(fcLcbStart + 6 * 8 + 4) : 0
  const fcClx = cbRgFcLcb > 33 && fcLcbStart + 34 * 8 <= wordDoc.length ? wordDoc.readUInt32LE(fcLcbStart + 33 * 8) : 0
  const lcbClx = cbRgFcLcb > 33 && fcLcbStart + 34 * 8 <= wordDoc.length ? wordDoc.readUInt32LE(fcLcbStart + 33 * 8 + 4) : 0

  const { sections, endCps: sectionEndCps } = parseOle2PlcfSed(wordDoc, tableStream, fcPlcfsed, lcbPlcfsed)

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
    sections,
    sectionEndCps,
  }
}

/** 剥离 MS-DOC 域指令（\x13 指令 \x14 显示结果 \x15），只保留显示结果文字，并记录每个输出字符对应的原始 CP 位置。 */
function stripWordBinaryFieldsWithMap(raw: string): { text: string; cps: number[] } {
  let out = ''
  const cps: number[] = []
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
      cps.push(i)
      continue
    }
    if (code === 0x1e) {
      out += '-'
      cps.push(i)
      continue
    }
    // 跳过图片/OLE锚点、批注锚点、尾注/脚注内联标记与软连字符控制码
    if (code === 0x01 || code === 0x02 || code === 0x05 || code === 0x08 || code === 0x1f) continue
    out += raw[i]
    cps.push(i)
  }
  return { text: out, cps }
}

/** 剥离 MS-DOC 域指令（\x13 指令 \x14 显示结果 \x15），只保留显示结果文字。 */
function stripWordBinaryFields(raw: string): string {
  return stripWordBinaryFieldsWithMap(raw).text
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

/** 安全清理截断 XML 尾部的未闭合注释/PI/标签，避免 parseXml 在截断字节上死循环或抛错。 */
function safeParseXml(xmlText: string): XEl | undefined {
  let s = xmlText
  const trimUnclosed = (open: string, close: string) => {
    let pos = 0
    while (true) {
      const idx = s.indexOf(open, pos)
      if (idx < 0) break
      const end = s.indexOf(close, idx + open.length)
      if (end < 0) {
        s = s.slice(0, idx)
        break
      }
      pos = end + close.length
    }
  }
  trimUnclosed('<!--', '-->')
  trimUnclosed('<![CDATA[', ']]>')
  trimUnclosed('<?', '?>')
  const lastLt = s.lastIndexOf('<')
  if (lastLt >= 0 && s.indexOf('>', lastLt) < 0) {
    s = s.slice(0, lastLt)
  }
  try {
    return parseXml(s)
  } catch {
    return undefined
  }
}

function ingestWord2003Xml(xmlText: string): { blocks: RawBlock[]; comments: DocxComment[] } {
  const root = safeParseXml(xmlText)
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

// ---------------------------------------------------------------- 异构 .doc 版式提取与 docFormatFallback

interface FmtProps {
  font?: { cjk?: string; latin?: string }
  sizePt?: number
  sizeName?: string
  bold?: boolean
  italic?: boolean
  align?: string
  indent?: { firstChars?: number; hangingChars?: number; firstPt?: number; hangingPt?: number }
  spacing?: { beforePt?: number; afterPt?: number; line?: number; lineRule?: string; multiple?: number; fixedPt?: number }
}

type LayerSource = 'document-default' | 'style' | 'direct' | 'none'

const DOC_FONT_SIZE_NAMES: Readonly<Record<string, number>> = {
  初号: 42,
  小初: 36,
  一号: 26,
  小一: 24,
  二号: 22,
  小二: 18,
  三号: 16,
  小三: 15,
  四号: 14,
  小四: 12,
  五号: 10.5,
  小五: 9,
  六号: 7.5,
  小六: 6.5,
  七号: 5.5,
  八号: 5,
}

const CN_SIZE_DIGITS: Readonly<Record<string, string>> = {
  '1': '一',
  '2': '二',
  '3': '三',
  '4': '四',
  '5': '五',
  '6': '六',
  '7': '七',
  '8': '八',
}

function ptToSizeName(pt: number | undefined): string | undefined {
  if (pt === undefined || !Number.isFinite(pt)) return undefined
  const hit = Object.entries(DOC_FONT_SIZE_NAMES).find(([, v]) => Math.abs(v - pt) < 0.05)
  return hit?.[0]
}

function parseNamedChineseFontSize(raw: string): { sizePt: number; sizeName: string } | undefined {
  let s = raw.replace(/\s+/g, '').replace(/字$/, '')
  s = s.replace(/[1-8]/g, (d) => CN_SIZE_DIGITS[d] ?? d)
  if (s === '初号' || s === '初') return { sizePt: 42, sizeName: '初号' }
  if (s === '小初' || s === '小初号') return { sizePt: 36, sizeName: '小初' }
  const m = /^(小?)([一二三四五六七八])号?$/.exec(s)
  if (!m) return undefined
  const key = `${m[1]}${m[2]}${m[1] ? '' : '号'}`
  const pt = DOC_FONT_SIZE_NAMES[key]
  return pt !== undefined ? { sizePt: pt, sizeName: key } : undefined
}

const CJK_LATIN_ALIAS_RE =
  /^(simsun|nsimsun|simhei|kaiti|kaiti_gb2312|fangsong|fangsong_gb2312|microsoft\s*yahei|yahei|stsong|stzhongsong|stkaiti|stfangsong|stheiti|dengxian|youyuan|lishu|fzxbsjw|fzssjw|fzzhunyuan)/i

function isCjkFontFamily(name: string): boolean {
  return /[\u3400-\u9fff\uf900-\ufaff]/.test(name) || CJK_LATIN_ALIAS_RE.test(name.trim())
}

function mergeFmtProps(...xs: FmtProps[]): FmtProps {
  const out: FmtProps = {}
  for (const x of xs) {
    if (x.font && (x.font.cjk || x.font.latin)) {
      out.font = {
        ...(out.font ?? {}),
        ...(x.font.cjk ? { cjk: x.font.cjk } : {}),
        ...(x.font.latin ? { latin: x.font.latin } : {}),
      }
    }
    if (x.sizePt !== undefined && Number.isFinite(x.sizePt)) {
      out.sizePt = round4(x.sizePt)
      const sn = ptToSizeName(out.sizePt)
      if (sn) out.sizeName = sn
      else delete out.sizeName
    } else if (x.sizeName !== undefined) {
      out.sizeName = x.sizeName
    }
    if (x.bold !== undefined) out.bold = x.bold
    if (x.italic !== undefined) out.italic = x.italic
    if (x.align !== undefined) out.align = x.align
    if (x.indent && Object.keys(x.indent).length > 0) {
      const nextInd = { ...(out.indent ?? {}), ...x.indent }
      if ((x.indent.firstPt !== undefined || x.indent.firstChars !== undefined) && x.indent.hangingPt === undefined && x.indent.hangingChars === undefined) {
        delete nextInd.hangingPt
        delete nextInd.hangingChars
      }
      if ((x.indent.hangingPt !== undefined || x.indent.hangingChars !== undefined) && x.indent.firstPt === undefined && x.indent.firstChars === undefined) {
        delete nextInd.firstPt
        delete nextInd.firstChars
      }
      out.indent = nextInd
    }
    if (x.spacing && Object.keys(x.spacing).length > 0) {
      const nextSp = { ...(out.spacing ?? {}), ...x.spacing }
      if (x.spacing.fixedPt !== undefined && x.spacing.multiple === undefined) delete nextSp.multiple
      if (x.spacing.multiple !== undefined && x.spacing.fixedPt === undefined) delete nextSp.fixedPt
      out.spacing = nextSp
    }
  }
  if (out.sizePt !== undefined) {
    const sn = ptToSizeName(out.sizePt)
    if (sn) out.sizeName = sn
    else delete out.sizeName
  }
  return out
}

function buildResolvedProps(
  defaults: FmtProps,
  style: FmtProps,
  direct: FmtProps,
): Record<string, { value: unknown; from: LayerSource }> {
  const merged = mergeFmtProps(defaults, style, direct)
  const keys = ['font', 'sizePt', 'sizeName', 'bold', 'italic', 'align', 'indent', 'spacing'] as const
  const out: Record<string, { value: unknown; from: LayerSource }> = {}
  for (const k of keys) {
    const v = merged[k]
    if (v === undefined) continue
    const hasD = direct[k] !== undefined || (k === 'sizeName' && direct.sizePt !== undefined)
    const hasS = style[k] !== undefined || (k === 'sizeName' && style.sizePt !== undefined)
    const hasB = defaults[k] !== undefined || (k === 'sizeName' && defaults.sizePt !== undefined)
    const from: LayerSource = hasD ? 'direct' : hasS ? 'style' : hasB ? 'document-default' : 'none'
    out[k] = { value: JSON.parse(JSON.stringify(v)), from }
  }
  return out
}

function buildDirectDiff(style: FmtProps, direct: FmtProps): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const keys = ['font', 'sizePt', 'sizeName', 'bold', 'italic', 'align', 'indent', 'spacing'] as const
  for (const k of keys) {
    const dv = direct[k]
    if (dv !== undefined && JSON.stringify(dv) !== JSON.stringify(style[k])) {
      out[k] = JSON.parse(JSON.stringify(dv))
    }
  }
  return out
}

function filterParasByRange<T extends { index: number }>(
  allParas: T[],
  paras?: { start: number; end: number },
): T[] {
  if (!paras) return allParas
  return allParas.filter((p) => p.index >= paras.start && p.index <= paras.end)
}

function emptyDocFormatResult(file: string): Record<string, unknown> {
  return {
    file,
    documentDefaults: { resolved: {} },
    sections: [emptySectionReport(1)],
    styles: [],
    paragraphs: [],
    comments: [],
    textboxes: [],
    shapes: [],
    tables: [],
    settings: { differentOddEven: false },
  }
}

// ---------------- 1. Word 2003 XML (<w:wordDocument> / Flat OPC <pkg:package>) 版式提取

function wAttr(el: XEl | undefined, ...keys: string[]): string | undefined {
  if (!el) return undefined
  for (const k of keys) {
    if (k === 'id') {
      const v = el.attrs['r:id'] ?? el.attrs['w:id'] ?? el.attrs['aml:id'] ?? el.attrs.id ?? el.attrs.Id
      if (v !== undefined) return v
    } else {
      const v = el.attrs[`w:${k}`] ?? el.attrs[`wx:${k}`] ?? el.attrs[k]
      if (v !== undefined) return v
    }
  }
  return undefined
}

function numVal(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

function twipsVal(raw: string | undefined): number | undefined {
  const n = numVal(raw)
  return n !== undefined ? round4(n / 20) : undefined
}

function xmlRunProps(rPr: XEl | undefined): FmtProps {
  if (!rPr) return {}
  const rf = kid(rPr, 'w:rFonts')
  const wxFont = kid(rPr, 'wx:font')
  let cjk = wAttr(rf, 'eastAsia', 'fareast')
  let latin = wAttr(rf, 'ascii', 'hAnsi', 'h-ansi')
  if (!cjk && !latin && wxFont) {
    const fv = wAttr(wxFont, 'val')
    if (fv) {
      if (isCjkFontFamily(fv)) cjk = fv
      else latin = fv
    }
  }
  const szHalf = numVal(wAttr(kid(rPr, 'w:sz'), 'val') ?? wAttr(kid(rPr, 'w:sz-cs'), 'val'))
  const sizePt = szHalf !== undefined && szHalf > 0 ? round4(szHalf / 2) : undefined
  const b = onOff(kid(rPr, 'w:b'))
  const i = onOff(kid(rPr, 'w:i'))
  return {
    ...(cjk || latin ? { font: { ...(cjk ? { cjk } : {}), ...(latin ? { latin } : {}) } } : {}),
    ...(sizePt !== undefined ? { sizePt, ...(ptToSizeName(sizePt) ? { sizeName: ptToSizeName(sizePt) } : {}) } : {}),
    ...(b !== undefined ? { bold: b } : {}),
    ...(i !== undefined ? { italic: i } : {}),
  }
}

function xmlParaProps(pPr: XEl | undefined): FmtProps {
  if (!pPr) return {}
  const jc = wAttr(kid(pPr, 'w:jc'), 'val')
  const ind = kid(pPr, 'w:ind')
  const sp = kid(pPr, 'w:spacing')
  const firstCharsRaw = numVal(wAttr(ind, 'firstLineChars', 'first-line-chars'))
  const hangingCharsRaw = numVal(wAttr(ind, 'hangingChars', 'hanging-chars'))
  const firstPt = twipsVal(wAttr(ind, 'firstLine', 'first-line'))
  const hangingPt = twipsVal(wAttr(ind, 'hanging'))

  const beforePt = twipsVal(wAttr(sp, 'before'))
  const afterPt = twipsVal(wAttr(sp, 'after'))
  const line = numVal(wAttr(sp, 'line'))
  const rawRule = wAttr(sp, 'lineRule', 'line-rule')
  const lineRule =
    rawRule === 'at-least' ? 'atLeast' : rawRule ?? (line !== undefined ? 'auto' : undefined)

  const indentObj = ind
    ? {
        ...(firstCharsRaw !== undefined ? { firstChars: round4(firstCharsRaw / 100) } : {}),
        ...(hangingCharsRaw !== undefined ? { hangingChars: round4(hangingCharsRaw / 100) } : {}),
        ...(firstPt !== undefined ? { firstPt } : {}),
        ...(hangingPt !== undefined ? { hangingPt } : {}),
      }
    : undefined
  const spacingObj = sp
    ? {
        ...(beforePt !== undefined ? { beforePt } : {}),
        ...(afterPt !== undefined ? { afterPt } : {}),
        ...(line !== undefined && lineRule !== undefined
          ? {
              line,
              lineRule,
              ...(lineRule === 'auto' ? { multiple: round4(line / 240) } : { fixedPt: round4(line / 20) }),
            }
          : {}),
      }
    : undefined

  return {
    ...(jc ? { align: jc } : {}),
    ...(indentObj && Object.keys(indentObj).length > 0 ? { indent: indentObj } : {}),
    ...(spacingObj && Object.keys(spacingObj).length > 0 ? { spacing: spacingObj } : {}),
  }
}

const XML_SKIP_PARA_CONTAINERS = new Set([
  'w:hdr',
  'w:ftr',
  'aml:annotation',
  'w:comment',
  'w:footnote',
  'w:endnote',
  'w:footnotes',
  'w:endnotes',
  'w:comments',
  'w:styles',
  'w:lists',
  'w:fonts',
  'w:docPr',
])

function collectOwnRuns(p: XEl): XEl[] {
  const out: XEl[] = []
  const walk = (el: XEl) => {
    for (const ch of kids(el)) {
      if (
        ch.name === 'w:p' ||
        ch.name === 'w:tbl' ||
        ch.name === 'w:txbxContent' ||
        ch.name === 'v:textbox' ||
        XML_SKIP_PARA_CONTAINERS.has(ch.name)
      ) {
        continue
      }
      if (ch.name === 'w:r') {
        out.push(ch)
      } else {
        walk(ch)
      }
    }
  }
  walk(p)
  return out
}

function xmlOwnParaText(p: XEl): string {
  let out = ''
  for (const r of collectOwnRuns(p)) {
    for (const ch of kids(r)) {
      if (ch.name === 'w:t') out += allText(ch)
      else if (ch.name === 'w:tab') out += '\t'
      else if (ch.name === 'w:br') out += '\n'
    }
  }
  return out
}

function xmlVisibleBorders(el: XEl | undefined): boolean {
  if (!el) return false
  return kids(el).some(
    (x) =>
      x.name.startsWith('w:') &&
      x.name !== 'w:insideH' &&
      x.name !== 'w:insideV' &&
      !['nil', 'none', '0'].includes(wAttr(x, 'val') ?? ''),
  )
}

function formatWord2003Xml(
  xmlText: string,
  file: string,
  opts: { paras?: { start: number; end: number } },
): Record<string, unknown> {
  const root = safeParseXml(xmlText)
  if (!root) return emptyDocFormatResult(file)

  // 兼容 Flat OPC (<pkg:package>) 与 Word 2003 (<w:wordDocument>)
  const pkgParts = new Map<string, XEl>()
  if (root.name === 'pkg:package' || root.name.endsWith(':package') || root.name === 'package') {
    const collectParts = (el: XEl) => {
      for (const ch of kids(el)) {
        if (ch.name === 'pkg:part' || ch.name.endsWith(':part') || ch.name === 'part') {
          const pName = (ch.attrs['pkg:name'] ?? ch.attrs.name ?? '').replace(/^\/+/, '')
          const xmlData = kids(ch).find(
            (x) => x.name === 'pkg:xmlData' || x.name.endsWith(':xmlData') || x.name === 'xmlData',
          )
          const firstChild = xmlData ? kids(xmlData)[0] : undefined
          if (pName && firstChild) pkgParts.set(pName, firstChild)
        } else {
          collectParts(ch)
        }
      }
    }
    collectParts(root)
  }

  const docEl = pkgParts.get('word/document.xml') ?? root
  const stylesEl = pkgParts.get('word/styles.xml') ?? kid(root, 'w:styles') ?? descendants(root, 'w:styles')[0]
  const fontsEl = kid(root, 'w:fonts') ?? descendants(root, 'w:fonts')[0]
  const settingsEl = pkgParts.get('word/settings.xml') ?? kid(root, 'w:docPr') ?? descendants(root, 'w:docPr')[0]
  const relsEl = pkgParts.get('word/_rels/document.xml.rels')
  const relMap = new Map<string, string>()
  if (relsEl) {
    for (const r of [...kids(relsEl, 'pr:Relationship'), ...kids(relsEl, 'Relationship')]) {
      const rid = r.attrs.Id ?? r.attrs['r:Id'] ?? ''
      const target = r.attrs.Target ?? ''
      if (rid && target) relMap.set(rid, target)
    }
  }

  // 文档级默认属性（defaultFonts + docDefaults）
  const defFontsEl = kid(fontsEl, 'w:defaultFonts')
  const defFontProps: FmtProps = defFontsEl
    ? {
        font: {
          ...(wAttr(defFontsEl, 'fareast', 'eastAsia') ? { cjk: wAttr(defFontsEl, 'fareast', 'eastAsia') } : {}),
          ...(wAttr(defFontsEl, 'ascii', 'h-ansi', 'hAnsi') ? { latin: wAttr(defFontsEl, 'ascii', 'h-ansi', 'hAnsi') } : {}),
        },
      }
    : {}
  const docDefP =
    xmlPath(stylesEl, 'w:docDefaults', 'w:pPrDefault', 'w:pPr') ?? xmlPath(stylesEl, 'w:pPrDefault', 'w:pPr')
  const docDefR =
    xmlPath(stylesEl, 'w:docDefaults', 'w:rPrDefault', 'w:rPr') ?? xmlPath(stylesEl, 'w:rPrDefault', 'w:rPr')
  const defaults = mergeFmtProps(
    defFontProps.font && (defFontProps.font.cjk || defFontProps.font.latin) ? defFontProps : {},
    xmlParaProps(docDefP),
    xmlRunProps(docDefR),
  )

  // 样式表与 basedOn 继承链
  interface StyleEntry {
    id: string
    name: string
    displayName: string
    type: string
    basedOn?: string
    outlineLevel?: number
    props: FmtProps
  }
  const defs = new Map<string, StyleEntry>()
  let defaultParaStyleId: string | undefined
  for (const s of kids(stylesEl, 'w:style')) {
    const id = wAttr(s, 'styleId') ?? ''
    if (!id) continue
    const type = wAttr(s, 'type') ?? 'paragraph'
    if (type === 'paragraph' && ['1', 'true', 'on'].includes((wAttr(s, 'default') ?? '').toLowerCase())) {
      defaultParaStyleId = id
    }
    const spPr = kid(s, 'w:pPr')
    const outLvl = numVal(wAttr(kid(spPr, 'w:outlineLvl'), 'val'))
    const name = wAttr(kid(s, 'w:name'), 'val') ?? id
    const displayName = wAttr(kid(s, 'wx:uiName'), 'val') ?? name
    const basedOn = wAttr(kid(s, 'w:basedOn'), 'val')
    const props = mergeFmtProps(xmlParaProps(spPr), xmlRunProps(kid(s, 'w:rPr')))
    defs.set(id, {
      id,
      name,
      displayName,
      type,
      ...(basedOn ? { basedOn } : {}),
      ...(outLvl !== undefined ? { outlineLevel: outLvl + 1 } : {}),
      props,
    })
  }
  if (!defaultParaStyleId && defs.get('Normal')?.type === 'paragraph') {
    defaultParaStyleId = 'Normal'
  }

  const resolveStyle = (id: string | undefined): { props: FmtProps; outlineLevel?: number } => {
    const chain: StyleEntry[] = []
    const seen = new Set<string>()
    for (let cur = id; cur && !seen.has(cur); cur = defs.get(cur)?.basedOn) {
      seen.add(cur)
      const d = defs.get(cur)
      if (d) chain.unshift(d)
    }
    let outlineLevel: number | undefined
    for (const c of chain) {
      if (c.outlineLevel !== undefined) outlineLevel = c.outlineLevel
    }
    return { props: mergeFmtProps(...chain.map((c) => c.props)), outlineLevel }
  }

  // 批注提取（兼容 aml:annotation 与 w:comment）
  const comments = ingestWord2003Xml(xmlText).comments
  const pkgCommentsEl = pkgParts.get('word/comments.xml')
  if (pkgCommentsEl) {
    for (const wc of descendants(pkgCommentsEl, 'w:comment')) {
      const id = wAttr(wc, 'id') ?? String(comments.length + 1)
      const author = wAttr(wc, 'author')
      const txt = descendants(wc, 'w:t').map((t) => allText(t)).join('').replace(/\s+/g, ' ').trim()
      if (txt && !comments.some((c) => c.id === id)) {
        comments.push({ id, ...(author ? { author } : {}), anchorText: '', text: txt })
      }
    }
  }

  // 遍历正文段落、表格、文本框与节分界
  const sectEls: XEl[] = []
  let currentSection = 1
  const allParas: Record<string, unknown>[] = []
  const tables: Record<string, unknown>[] = []
  const textboxes: Record<string, unknown>[] = []

  const recordParagraph = (p: XEl, inTable: boolean) => {
    const ppr = kid(p, 'w:pPr')
    const explicitSid = wAttr(kid(ppr, 'w:pStyle'), 'val')
    const sid = explicitSid ?? defaultParaStyleId
    const { props: stProps, outlineLevel: stOutline } = resolveStyle(sid)
    const directP = xmlParaProps(ppr)

    const runs = collectOwnRuns(p)
    const normalTextRuns = runs.filter((r) => {
      const va = wAttr(kid(kid(r, 'w:rPr'), 'w:vertAlign'), 'val')
      if (va === 'superscript' || va === 'subscript') return false
      return kids(r, 'w:t').some((t) => allText(t).trim().length > 0)
    })
    const anyTextRuns = runs.filter((r) => kids(r, 'w:t').some((t) => allText(t).trim().length > 0))
    const chosenRuns = normalTextRuns.length > 0 ? normalTextRuns : anyTextRuns.length > 0 ? anyTextRuns : runs

    const rStyleProps = mergeFmtProps(
      ...chosenRuns
        .map((r) => wAttr(kid(kid(r, 'w:rPr'), 'w:rStyle'), 'val'))
        .filter((x): x is string => Boolean(x))
        .map((rsId) => resolveStyle(rsId).props),
    )
    const styleCombined = mergeFmtProps(stProps, rStyleProps)
    const directR = mergeFmtProps(...chosenRuns.map((r) => xmlRunProps(kid(r, 'w:rPr'))))
    const directCombined = mergeFmtProps(directP, directR)

    const numPr = kid(ppr, 'w:numPr') ?? kid(ppr, 'w:listPr')
    const numId = wAttr(kid(numPr, 'w:numId'), 'val') ?? wAttr(kid(numPr, 'w:ilfo'), 'val')
    const ilvl = numVal(wAttr(kid(numPr, 'w:ilvl'), 'val'))
    const directOutLvl = numVal(wAttr(kid(ppr, 'w:outlineLvl'), 'val'))
    const outlineLevel = directOutLvl !== undefined ? directOutLvl + 1 : stOutline

    const secForPara = currentSection
    allParas.push({
      index: allParas.length + 1,
      section: secForPara,
      text: xmlOwnParaText(p),
      style: sid
        ? {
            id: sid,
            name: defs.get(sid)?.name ?? sid,
            displayName: defs.get(sid)?.displayName ?? sid,
          }
        : undefined,
      direct: buildDirectDiff(styleCombined, directCombined),
      resolved: buildResolvedProps(defaults, styleCombined, directCombined),
      ...(numPr && (numId !== undefined || ilvl !== undefined)
        ? { numbering: { ...(numId !== undefined ? { numId } : {}), ...(ilvl !== undefined ? { level: ilvl } : {}) } }
        : {}),
      ...(outlineLevel !== undefined ? { outlineLevel } : {}),
      inTable,
    })

    // 段落内嵌文本框（顺序排在该段之后）
    for (const txbx of descendants(p, 'w:txbxContent')) {
      const tbTxt = descendants(txbx, 'w:t').map((t) => allText(t)).join('')
      if (tbTxt) textboxes.push({ index: textboxes.length + 1, text: tbTxt })
      for (const tp of kids(txbx, 'w:p')) recordParagraph(tp, inTable)
    }

    const pSect = kid(ppr, 'w:sectPr')
    if (pSect) {
      sectEls.push(pSect)
      currentSection += 1
    }
  }

  const walkBody = (container: XEl, inTable: boolean) => {
    for (const ch of kids(container)) {
      if (XML_SKIP_PARA_CONTAINERS.has(ch.name)) continue
      if (ch.name === 'w:p') {
        recordParagraph(ch, inTable)
      } else if (ch.name === 'w:tbl') {
        const trs = kids(ch, 'w:tr')
        const cols = Math.max(
          0,
          ...trs.map((tr) =>
            kids(tr, 'w:tc').reduce((sum, tc) => {
              const span = numVal(wAttr(kid(kid(tc, 'w:tcPr'), 'w:gridSpan'), 'val')) ?? 1
              return sum + Math.max(1, span)
            }, 0),
          ),
        )
        const tblPr = kid(ch, 'w:tblPr')
        tables.push({
          index: tables.length + 1,
          rows: trs.length,
          columns: cols,
          borders: xmlVisibleBorders(kid(tblPr, 'w:tblBorders')),
        })
        for (const tr of trs) {
          for (const tc of kids(tr, 'w:tc')) {
            walkBody(tc, true)
          }
        }
      } else if (ch.name === 'w:sectPr') {
        sectEls.push(ch)
        currentSection += 1
      } else if (ch.name !== 'w:txbxContent') {
        walkBody(ch, inTable)
      }
    }
  }

  const bodyEl = descendants(docEl, 'w:body')[0] ?? docEl
  walkBody(bodyEl, false)

  // 若存在段落落在了末尾未闭合节上，补齐空 sectPr
  const maxParaSec = allParas.reduce((m, p) => Math.max(m, Number(p.section ?? 1)), 0)
  while (sectEls.length < Math.max(1, maxParaSec)) {
    sectEls.push({ name: 'w:sectPr', attrs: {}, children: [] })
  }

  const evenOdd = Boolean(onOff(kid(settingsEl, 'w:evenAndOddHeaders')))

  const extractHdrFtrEntry = (hfEl: XEl): { text: string; paragraphs: string[] } | undefined => {
    const pTexts = descendants(hfEl, 'w:p')
      .map((p) => xmlOwnParaText(p).trim())
      .filter(Boolean)
    const joined = pTexts.length > 0 ? pTexts.join('\n') : allText(hfEl).replace(/\s+/g, ' ').trim()
    if (!joined) return undefined
    return { text: joined, paragraphs: pTexts.length > 0 ? pTexts : [joined] }
  }

  const sections: SectionReport[] = sectEls.map((sect, idx) => {
    const sz = kid(sect, 'w:pgSz')
    const mar = kid(sect, 'w:pgMar')
    const rawOrient = wAttr(sz, 'orient')
    const widthPt = twipsVal(wAttr(sz, 'w'))
    const heightPt = twipsVal(wAttr(sz, 'h'))
    const hasPage = widthPt !== undefined || heightPt !== undefined || rawOrient !== undefined

    const headers: Record<string, unknown> = {}
    const footers: Record<string, unknown> = {}

    // Word 2003 XML 内联 <w:hdr> / <w:ftr>（w:type="odd" 或省略时映射到 headers.default）
    for (const hdr of kids(sect, 'w:hdr')) {
      const rawType = (wAttr(hdr, 'type') ?? 'default').toLowerCase()
      const key = rawType === 'odd' || rawType === '' ? 'default' : rawType
      const entry = extractHdrFtrEntry(hdr)
      if (entry) headers[key] = entry
    }
    for (const ftr of kids(sect, 'w:ftr')) {
      const rawType = (wAttr(ftr, 'type') ?? 'default').toLowerCase()
      const key = rawType === 'odd' || rawType === '' ? 'default' : rawType
      const entry = extractHdrFtrEntry(ftr)
      if (entry) footers[key] = entry
    }

    // Flat OPC <w:headerReference> / <w:footerReference>
    for (const ref of kids(sect, 'w:headerReference')) {
      const key = wAttr(ref, 'type') ?? 'default'
      const target = relMap.get(wAttr(ref, 'id') ?? '') ?? ''
      const hPart = target
        ? pkgParts.get(`word/${target.replace(/^\/?(?:word\/)?/, '')}`) ?? pkgParts.get(target.replace(/^\/+/, ''))
        : undefined
      if (hPart) {
        const entry = extractHdrFtrEntry(hPart)
        headers[key] = entry ?? { text: '' }
      }
    }
    for (const ref of kids(sect, 'w:footerReference')) {
      const key = wAttr(ref, 'type') ?? 'default'
      const target = relMap.get(wAttr(ref, 'id') ?? '') ?? ''
      const fPart = target
        ? pkgParts.get(`word/${target.replace(/^\/?(?:word\/)?/, '')}`) ?? pkgParts.get(target.replace(/^\/+/, ''))
        : undefined
      if (fPart) {
        const entry = extractHdrFtrEntry(fPart)
        footers[key] = entry ?? { text: '' }
      }
    }

    return makeSectionReport(
      idx + 1,
      hasPage ? { widthPt, heightPt, orientation: rawOrient ?? 'portrait' } : {},
      {
        topPt: twipsVal(wAttr(mar, 'top')),
        bottomPt: twipsVal(wAttr(mar, 'bottom')),
        leftPt: twipsVal(wAttr(mar, 'left')),
        rightPt: twipsVal(wAttr(mar, 'right')),
        gutterPt: twipsVal(wAttr(mar, 'gutter')),
        headerPt: twipsVal(wAttr(mar, 'header')),
        footerPt: twipsVal(wAttr(mar, 'footer')),
      },
      {
        differentFirstPage: Boolean(onOff(kid(sect, 'w:titlePg'))),
        differentOddEven: evenOdd,
        headers,
        footers,
      },
    )
  })

  const styles = [...defs.values()].map((s) => ({
    id: s.id,
    name: s.name,
    displayName: s.displayName,
    type: s.type,
    ...(s.basedOn ? { basedOn: s.basedOn } : {}),
    resolved: buildResolvedProps(defaults, resolveStyle(s.id).props, {}),
  }))

  return {
    file,
    documentDefaults: { resolved: buildResolvedProps(defaults, {}, {}) },
    sections,
    styles,
    paragraphs: filterParasByRange(allParas as { index: number }[], opts.paras),
    comments,
    textboxes,
    shapes: [],
    tables,
    settings: { differentOddEven: evenOdd },
  }
}

// ---------------- 2. OLE2 二进制 Word 97–2003 版式提取

function formatOle2Doc(
  buf: Buffer,
  file: string,
  opts: { paras?: { start: number; end: number }; pureParser?: boolean },
): Record<string, unknown> {
  let parsed: ParsedOle2Doc | undefined
  try {
    parsed = extractOle2WordStreams(buf)
  } catch {
    const antiBlocks = tryAntiwordFallback(file)
    if (!antiBlocks) return emptyDocFormatResult(file)
    const allParas = antiBlocks.map((b, idx) => ({
      index: idx + 1,
      section: 1,
      text: (b.content ?? []).map((x) => (x.t === 'text' ? x.text : x.t === 'br' ? '\n' : '')).join(''),
      style: undefined,
      direct: {},
      resolved: {},
      inTable: false,
    }))
    return {
      ...emptyDocFormatResult(file),
      paragraphs: filterParasByRange(allParas, opts.paras),
    }
  }

  const { text: cleaned, cps } = stripWordBinaryFieldsWithMap(parsed.mainText)
  const endCps = parsed.sectionEndCps
  const sectionOfCp = (cp: number): number => {
    if (!endCps.length) return 1
    for (let s = 0; s < endCps.length; s += 1) {
      if (cp < endCps[s]!) return s + 1
    }
    return endCps.length
  }

  const allParas: { index: number; [k: string]: unknown }[] = []
  const tables: Record<string, unknown>[] = []
  const textboxes: Record<string, unknown>[] = []
  let tableRows: { text: string; cp: number }[][] = []

  const flushTable = () => {
    if (!tableRows.length) return
    const cols = Math.max(1, ...tableRows.map((r) => r.length))
    tables.push({ index: tables.length + 1, rows: tableRows.length, columns: cols, borders: true })
    for (const row of tableRows) {
      for (const cell of row) {
        const inls = toTextInlines(cell.text.trim())
        const t = inls.map((x) => (x.t === 'text' ? x.text : x.t === 'br' ? '\n' : '')).join('')
        if (t.trim()) {
          allParas.push({
            index: allParas.length + 1,
            section: sectionOfCp(cell.cp),
            text: t,
            style: undefined,
            direct: {},
            resolved: {},
            inTable: true,
          })
        }
      }
    }
    tableRows = []
  }

  const pushPara = (txt: string, cp: number, styleName?: string, isTextbox = false) => {
    const trimmed = txt.replace(/\r/g, '')
    if (!trimmed.trim()) return
    const inls = toTextInlines(trimmed)
    if (!inls.length) return
    const finalTxt = inls.map((x) => (x.t === 'text' ? x.text : x.t === 'br' ? '\n' : '')).join('')
    if (isTextbox) {
      textboxes.push({ index: textboxes.length + 1, text: finalTxt })
    }
    allParas.push({
      index: allParas.length + 1,
      section: sectionOfCp(cp),
      text: finalTxt,
      style: styleName ? { id: styleName, name: styleName, displayName: styleName } : undefined,
      direct: {},
      resolved: {},
      inTable: false,
    })
  }

  let i = 0
  let curCells: { text: string; cp: number }[] = []
  while (i < cleaned.length) {
    const ch = cleaned[i]!
    if (ch === '\x0c') {
      flushTable()
      i += 1
      continue
    }
    let j = i
    while (j < cleaned.length && cleaned[j] !== '\r' && cleaned[j] !== '\x07' && cleaned[j] !== '\x0c') {
      j += 1
    }
    const seg = cleaned.slice(i, j)
    const segCp = cps[i] ?? 0
    const term = j < cleaned.length ? cleaned[j]! : ''

    if (term === '\x07') {
      if (seg === '' && curCells.length > 0) {
        tableRows.push(curCells)
        curCells = []
      } else {
        curCells.push({ text: seg, cp: segCp })
      }
      i = j + 1
      if (curCells.length > 0 && i < cleaned.length && cleaned[i] === '\r' && cleaned[i + 1] === '\x07') {
        tableRows.push(curCells)
        curCells = []
        i += 2
      }
      continue
    }

    if (term === '\r' && j + 1 < cleaned.length && cleaned[j + 1] === '\x07') {
      if (seg === '' && curCells.length > 0) {
        tableRows.push(curCells)
        curCells = []
      } else {
        curCells.push({ text: seg, cp: segCp })
      }
      i = j + 2
      continue
    }

    if (curCells.length > 0) {
      tableRows.push(curCells)
      curCells = []
    }
    flushTable()
    pushPara(seg, segCp)
    i = term ? j + 1 : j
  }
  if (curCells.length > 0) tableRows.push(curCells)
  flushTable()

  if (parsed.textboxText.trim()) {
    for (const line of stripWordBinaryFields(parsed.textboxText).split(/\r+/)) {
      pushPara(line, 0, undefined, true)
    }
  }
  if (parsed.footnoteText.trim()) {
    for (const line of stripWordBinaryFields(parsed.footnoteText).split(/\r+/)) {
      pushPara(line, 0, 'footnote text', false)
    }
  }

  const comments: DocxComment[] = parsed.commentText.trim()
    ? stripWordBinaryFields(parsed.commentText)
        .split(/\r+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((text, idx) => ({ id: String(idx + 1), anchorText: '', text }))
    : []

  const sections = parsed.sections.length > 0 ? parsed.sections : [emptySectionReport(1)]

  return {
    file,
    documentDefaults: { resolved: {} },
    sections,
    styles: [],
    paragraphs: filterParasByRange(allParas, opts.paras),
    comments,
    textboxes,
    shapes: [],
    tables,
    settings: { differentOddEven: false },
  }
}

// ---------------- 3. HTML / MHTML 伪 .doc 版式提取

const CSS_PAPER_SIZES_PT: Readonly<Record<string, { w: number; h: number }>> = {
  a4: { w: (210 * 72) / 25.4, h: (297 * 72) / 25.4 },
  a3: { w: (297 * 72) / 25.4, h: (420 * 72) / 25.4 },
  b5: { w: (176 * 72) / 25.4, h: (250 * 72) / 25.4 },
  letter: { w: 612, h: 792 },
  legal: { w: 612, h: 1008 },
}

const GENERIC_CSS_FAMILIES = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  'inherit',
  'initial',
  'unset',
])

function parseCssLengthToPt(raw: string): number | undefined {
  const cleaned = raw.replace(/!important/gi, '').trim()
  if (!cleaned) return undefined
  if (cleaned === '0') return 0
  const m = /^(-?(?:\d+\.?\d*|\.\d+))\s*(pt|cm|mm|in|px|pc|磅|厘米|毫米|英寸)$/i.exec(cleaned)
  if (!m) return undefined
  const val = Number(m[1])
  if (!Number.isFinite(val)) return undefined
  const unit = m[2]!.toLowerCase()
  switch (unit) {
    case 'pt':
    case '磅':
      return val
    case 'cm':
    case '厘米':
      return val * (72 / 2.54)
    case 'mm':
    case '毫米':
      return val * (72 / 25.4)
    case 'in':
    case '英寸':
      return val * 72
    case 'px':
      return val * 0.75
    case 'pc':
      return val * 12
    default:
      return undefined
  }
}

function parseHtmlAttrValue(attrs: string, attrName: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`, 'i')
  const m = re.exec(attrs)
  return m ? decodeHtmlEntities(m[1] ?? m[2] ?? m[3] ?? '') : undefined
}

function parseCssFontFamilies(raw: string): { cjk?: string; latin?: string } {
  let cjk: string | undefined
  let latin: string | undefined
  for (const part of raw.split(',')) {
    const name = part.replace(/!important/gi, '').trim().replace(/^['"]+|['"]+$/g, '').trim()
    if (!name || GENERIC_CSS_FAMILIES.has(name.toLowerCase())) continue
    if (isCjkFontFamily(name)) {
      if (!cjk) cjk = name
    } else if (!latin) {
      latin = name
    }
  }
  return { ...(cjk ? { cjk } : {}), ...(latin ? { latin } : {}) }
}

function parseCssDeclsToProps(cssText: string): FmtProps {
  const out: FmtProps = {}
  let msoLineRule: string | undefined
  let msoCharIndent: number | undefined

  const decls = cssText.split(';')
  // 预读 mso 辅助属性
  for (const d of decls) {
    const colon = d.indexOf(':')
    if (colon < 0) continue
    const k = d.slice(0, colon).trim().toLowerCase()
    const v = d.slice(colon + 1).replace(/!important/gi, '').trim()
    if (k === 'mso-line-height-rule') msoLineRule = v.toLowerCase()
    if (k === 'mso-char-indent-count') {
      const n = Number(v)
      if (Number.isFinite(n)) msoCharIndent = n
    }
  }

  for (const d of decls) {
    const colon = d.indexOf(':')
    if (colon < 0) continue
    const prop = d.slice(0, colon).trim().toLowerCase()
    const val = d.slice(colon + 1).replace(/!important/gi, '').trim()
    if (!prop || !val) continue

    if (prop === 'text-align') {
      const a = val.toLowerCase()
      if (a === 'left' || a === 'center' || a === 'right' || a === 'justify') {
        out.align = a
      } else if (a === 'start') {
        out.align = 'left'
      } else if (a === 'end') {
        out.align = 'right'
      }
    } else if (prop === 'font-size') {
      const cn = parseNamedChineseFontSize(val)
      if (cn) {
        out.sizePt = cn.sizePt
        out.sizeName = cn.sizeName
      } else {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined && pt > 0) {
          out.sizePt = round4(pt)
          const sn = ptToSizeName(out.sizePt)
          if (sn) out.sizeName = sn
        }
      }
    } else if (prop === 'font-family') {
      const ff = parseCssFontFamilies(val)
      if (ff.cjk || ff.latin) out.font = { ...(out.font ?? {}), ...ff }
    } else if (prop === 'mso-fareast-font-family') {
      const name = val.replace(/^['"]+|['"]+$/g, '').trim()
      if (name && !GENERIC_CSS_FAMILIES.has(name.toLowerCase())) {
        out.font = { ...(out.font ?? {}), cjk: name }
      }
    } else if (prop === 'mso-ascii-font-family' || prop === 'mso-hansi-font-family') {
      const name = val.replace(/^['"]+|['"]+$/g, '').trim()
      if (name && !GENERIC_CSS_FAMILIES.has(name.toLowerCase()) && !out.font?.latin) {
        out.font = { ...(out.font ?? {}), latin: name }
      }
    } else if (prop === 'font-weight') {
      const w = val.toLowerCase()
      if (w === 'bold' || w === 'bolder') out.bold = true
      else if (w === 'normal' || w === 'lighter') out.bold = false
      else {
        const n = Number(w)
        if (Number.isFinite(n)) out.bold = n >= 600
      }
    } else if (prop === 'font-style') {
      const st = val.toLowerCase()
      if (st === 'italic' || st === 'oblique') out.italic = true
      else if (st === 'normal') out.italic = false
    } else if (prop === 'line-height') {
      if (/^normal$/i.test(val)) continue
      const numMatch = /^(\d+\.?\d*|\.\d+)$/.exec(val)
      const pctMatch = /^(\d+\.?\d*|\.\d+)%$/.exec(val)
      const emMatch = /^(\d+\.?\d*|\.\d+)em$/i.exec(val)
      if (numMatch || pctMatch || emMatch) {
        const mult = numMatch
          ? Number(numMatch[1])
          : pctMatch
            ? Number(pctMatch[1]) / 100
            : Number(emMatch![1])
        if (Number.isFinite(mult) && mult > 0) {
          out.spacing = {
            ...(out.spacing ?? {}),
            line: Math.round(mult * 240),
            lineRule: 'auto',
            multiple: round4(mult),
          }
          delete out.spacing.fixedPt
        }
      } else {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined && pt > 0) {
          const rule = msoLineRule === 'at-least' ? 'atLeast' : 'exact'
          out.spacing = {
            ...(out.spacing ?? {}),
            line: Math.round(pt * 20),
            lineRule: rule,
            fixedPt: round4(pt),
          }
          delete out.spacing.multiple
        }
      }
    } else if (prop === 'margin-top') {
      const pt = parseCssLengthToPt(val)
      if (pt !== undefined && pt >= 0) out.spacing = { ...(out.spacing ?? {}), beforePt: round4(pt) }
    } else if (prop === 'margin-bottom') {
      const pt = parseCssLengthToPt(val)
      if (pt !== undefined && pt >= 0) out.spacing = { ...(out.spacing ?? {}), afterPt: round4(pt) }
    } else if (prop === 'text-indent') {
      const emM = /^(-?(?:\d+\.?\d*|\.\d+))\s*(?:em|ch|字符)$/i.exec(val)
      if (emM) {
        const chars = Number(emM[1])
        if (Number.isFinite(chars)) {
          if (chars >= 0) out.indent = { firstChars: round4(chars) }
          else out.indent = { hangingChars: round4(Math.abs(chars)) }
        }
      } else {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined) {
          if (pt >= 0) {
            out.indent = {
              firstPt: round4(pt),
              ...(msoCharIndent !== undefined && msoCharIndent > 0 ? { firstChars: round4(msoCharIndent) } : {}),
            }
          } else {
            out.indent = {
              hangingPt: round4(Math.abs(pt)),
              ...(msoCharIndent !== undefined && msoCharIndent < 0
                ? { hangingChars: round4(Math.abs(msoCharIndent)) }
                : {}),
            }
          }
        }
      }
    }
  }
  return out
}

function parseCssPageSection(cssSource: string): SectionReport {
  let widthPt: number | undefined
  let heightPt: number | undefined
  let orientation: string | undefined
  let topPt: number | undefined
  let bottomPt: number | undefined
  let leftPt: number | undefined
  let rightPt: number | undefined
  let gutterPt: number | undefined
  let headerPt: number | undefined
  let footerPt: number | undefined
  let differentFirstPage = false

  for (const m of cssSource.matchAll(/@page\b([^{]*)\{([^}]*)\}/gi)) {
    const sel = (m[1] ?? '').trim()
    const body = m[2] ?? ''
    if (/:\s*first\b/i.test(sel)) {
      differentFirstPage = true
      continue
    }
    if (/:\s*(?:left|right)\b/i.test(sel)) continue

    for (const decl of body.split(';')) {
      const colon = decl.indexOf(':')
      if (colon < 0) continue
      const prop = decl.slice(0, colon).trim().toLowerCase()
      const val = decl.slice(colon + 1).replace(/!important/gi, '').trim()
      if (!prop || !val) continue

      if (prop === 'size') {
        const tokens = val.split(/\s+/).filter(Boolean)
        let explicitOrient: 'portrait' | 'landscape' | undefined
        let paperKey: string | undefined
        const lengths: number[] = []
        for (const tok of tokens) {
          const low = tok.toLowerCase()
          if (low === 'landscape' || low === 'portrait') {
            explicitOrient = low
          } else if (low in CSS_PAPER_SIZES_PT) {
            paperKey = low
          } else {
            const pt = parseCssLengthToPt(tok)
            if (pt !== undefined && pt > 0) lengths.push(pt)
          }
        }
        if (paperKey) {
          const base = CSS_PAPER_SIZES_PT[paperKey]!
          orientation = explicitOrient ?? 'portrait'
          widthPt = orientation === 'landscape' ? base.h : base.w
          heightPt = orientation === 'landscape' ? base.w : base.h
        } else if (lengths.length >= 2) {
          let w = lengths[0]!
          let h = lengths[1]!
          if (explicitOrient === 'landscape' && w < h) [w, h] = [h, w]
          widthPt = w
          heightPt = h
          orientation = explicitOrient ?? (w > h ? 'landscape' : 'portrait')
        } else if (lengths.length === 1) {
          widthPt = lengths[0]!
          heightPt = lengths[0]!
          orientation = explicitOrient ?? 'portrait'
        } else if (explicitOrient) {
          orientation = explicitOrient
        }
      } else if (prop === 'margin') {
        const pts = val
          .split(/\s+/)
          .filter(Boolean)
          .map((t) => parseCssLengthToPt(t))
        if (pts.length > 0 && pts.every((x): x is number => x !== undefined && x >= 0)) {
          if (pts.length === 1) {
            topPt = rightPt = bottomPt = leftPt = pts[0]!
          } else if (pts.length === 2) {
            topPt = bottomPt = pts[0]!
            rightPt = leftPt = pts[1]!
          } else if (pts.length === 3) {
            topPt = pts[0]!
            rightPt = leftPt = pts[1]!
            bottomPt = pts[2]!
          } else {
            topPt = pts[0]!
            rightPt = pts[1]!
            bottomPt = pts[2]!
            leftPt = pts[3]!
          }
        }
      } else if (prop === 'margin-top') {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined && pt >= 0) topPt = pt
      } else if (prop === 'margin-right') {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined && pt >= 0) rightPt = pt
      } else if (prop === 'margin-bottom') {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined && pt >= 0) bottomPt = pt
      } else if (prop === 'margin-left') {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined && pt >= 0) leftPt = pt
      } else if (prop === 'mso-header-margin') {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined && pt >= 0) headerPt = pt
      } else if (prop === 'mso-footer-margin') {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined && pt >= 0) footerPt = pt
      } else if (prop === 'mso-gutter-margin') {
        const pt = parseCssLengthToPt(val)
        if (pt !== undefined && pt >= 0) gutterPt = pt
      }
    }
  }

  return makeSectionReport(
    1,
    { widthPt, heightPt, orientation },
    { topPt, bottomPt, leftPt, rightPt, gutterPt, headerPt, footerPt },
    { differentFirstPage },
  )
}

function formatHtmlDoc(
  htmlRaw: string,
  file: string,
  opts: { paras?: { start: number; end: number } },
): Record<string, unknown> {
  // 先提取所有 <style>（注意 Word 导出 HTML 常把样式写在 <!-- ... --> 注释包裹内）
  const styleBlocks: string[] = []
  for (const sm of htmlRaw.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    styleBlocks.push((sm[1] ?? '').replace(/<!--|-->/g, '').replace(/\/\*[\s\S]*?\*\//g, ''))
  }
  const combinedCss = styleBlocks.join('\n')
  const section0 = parseCssPageSection(combinedCss)

  // 解析样式表选择器规则
  const cssWithoutAt = combinedCss
    .replace(/@(?:page|font-face)\b[^{]*\{[^}]*\}/gi, '')
    .replace(/@media\b[^{]*\{([\s\S]*?)\}/gi, '$1')
  const ruleMap = new Map<string, FmtProps>()
  for (const rm of cssWithoutAt.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selGroup = rm[1] ?? ''
    const props = parseCssDeclsToProps(rm[2] ?? '')
    if (Object.keys(props).length === 0) continue
    for (const rawSel of selGroup.split(',')) {
      const sel = rawSel.trim().toLowerCase()
      if (!sel) continue
      const prev = ruleMap.get(sel)
      ruleMap.set(sel, prev ? mergeFmtProps(prev, props) : props)
    }
  }

  // body 内联样式也可提供文档默认属性
  const bodyOpenMatch = /<body\b([^>]*)>/i.exec(htmlRaw)
  const bodyInlineStyle = bodyOpenMatch ? parseHtmlAttrValue(bodyOpenMatch[1] ?? '', 'style') : undefined
  const defaults = mergeFmtProps(
    ruleMap.get('html') ?? {},
    ruleMap.get('body') ?? {},
    bodyInlineStyle ? parseCssDeclsToProps(bodyInlineStyle) : {},
  )

  const matchElementStyleRules = (tag: string, attrs: string): FmtProps => {
    const lowTag = tag.toLowerCase()
    const parts: FmtProps[] = []
    const tagRule = ruleMap.get(lowTag)
    if (tagRule) parts.push(tagRule)
    const clsAttr = parseHtmlAttrValue(attrs, 'class')
    if (clsAttr) {
      for (const cls of clsAttr.split(/\s+/).filter(Boolean)) {
        const lowCls = cls.toLowerCase()
        const dotRule = ruleMap.get(`.${lowCls}`)
        if (dotRule) parts.push(dotRule)
        const tagDotRule = ruleMap.get(`${lowTag}.${lowCls}`)
        if (tagDotRule) parts.push(tagDotRule)
      }
    }
    const idAttr = parseHtmlAttrValue(attrs, 'id')
    if (idAttr) {
      const lowId = idAttr.trim().toLowerCase()
      const idRule = ruleMap.get(`#${lowId}`)
      if (idRule) parts.push(idRule)
      const tagIdRule = ruleMap.get(`${lowTag}#${lowId}`)
      if (tagIdRule) parts.push(tagIdRule)
    }
    return mergeFmtProps(...parts)
  }

  // 提取段落内部子标签（如 Word HTML 常见的 <span style="...">）上的直接字符样式
  const extractInnerSpanProps = (innerHtml: string, inlines: Inline[]): FmtProps => {
    const spanParts: FmtProps[] = []
    for (const sm of innerHtml.matchAll(/<(span|font)\b([^>]*)>/gi)) {
      const tag = sm[1]!.toLowerCase()
      const attrs = sm[2] ?? ''
      const sStyle = parseHtmlAttrValue(attrs, 'style')
      if (sStyle) spanParts.push(parseCssDeclsToProps(sStyle))
      if (tag === 'font') {
        const face = parseHtmlAttrValue(attrs, 'face')
        if (face) {
          const ff = parseCssFontFamilies(face)
          if (ff.cjk || ff.latin) spanParts.push({ font: ff })
        }
      }
      const clsStyle = matchElementStyleRules(tag, attrs)
      if (Object.keys(clsStyle).length > 0) spanParts.push(clsStyle)
    }
    const mergedSpan = mergeFmtProps(...spanParts)
    const textInls = inlines.filter((x): x is Extract<Inline, { t: 'text' }> => x.t === 'text' && x.text.trim().length > 0)
    if (textInls.length > 0) {
      if (mergedSpan.bold === undefined && textInls.every((x) => x.b === true)) mergedSpan.bold = true
      if (mergedSpan.italic === undefined && textInls.every((x) => x.i === true)) mergedSpan.italic = true
    }
    return mergedSpan
  }

  const finalizeHtmlIndent = (defaultsIn: FmtProps, styleIn: FmtProps, directIn: FmtProps) => {
    const effSize = directIn.sizePt ?? styleIn.sizePt ?? defaultsIn.sizePt
    const enrich = (layer: FmtProps): FmtProps => {
      if (!layer.indent || effSize === undefined) return layer
      const ind = { ...layer.indent }
      if (ind.firstChars !== undefined && ind.firstPt === undefined) {
        ind.firstPt = round4(ind.firstChars * effSize)
      }
      if (ind.hangingChars !== undefined && ind.hangingPt === undefined) {
        ind.hangingPt = round4(ind.hangingChars * effSize)
      }
      return { ...layer, indent: ind }
    }
    return {
      styleAdj: enrich(styleIn),
      directAdj: enrich(directIn),
    }
  }

  const bodyClean = htmlRaw
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<![^>]*>/g, '')
    .replace(/<(script|style|head|noscript|xml)\b[\s\S]*?<\/\1\s*>/gi, '')

  const allParas: { index: number; [k: string]: unknown }[] = []
  const tables: Record<string, unknown>[] = []

  const pushHtmlPara = (
    inls: Inline[],
    tag: string,
    attrs: string,
    innerHtml: string,
    inheritedStyle: FmtProps,
    inTable: boolean,
  ) => {
    const txt = inls.map((x) => (x.t === 'text' ? x.text : x.t === 'br' ? '\n' : '')).join('')
    if (!txt.trim()) return
    const hMatch = /^h([1-6])$/i.exec(tag)
    const hLevel = hMatch ? Number(hMatch[1]) : undefined
    const clsName = parseHtmlAttrValue(attrs, 'class')?.split(/\s+/).filter(Boolean)[0]
    const styleId = hLevel ? clsName ?? `Heading ${hLevel}` : clsName

    const styleBase = mergeFmtProps(inheritedStyle, matchElementStyleRules(tag, attrs))
    const alignAttr = parseHtmlAttrValue(attrs, 'align')?.toLowerCase()
    const alignProps: FmtProps =
      alignAttr === 'center' || alignAttr === 'right' || alignAttr === 'left' || alignAttr === 'justify'
        ? { align: alignAttr }
        : {}
    const blockInline = parseHtmlAttrValue(attrs, 'style')
    const innerSpanProps = extractInnerSpanProps(innerHtml, inls)
    const directBase = mergeFmtProps(
      innerSpanProps,
      alignProps,
      blockInline ? parseCssDeclsToProps(blockInline) : {},
    )

    const { styleAdj, directAdj } = finalizeHtmlIndent(defaults, styleBase, directBase)

    allParas.push({
      index: allParas.length + 1,
      section: 1,
      text: txt,
      style: styleId ? { id: styleId, name: styleId, displayName: styleId } : undefined,
      direct: buildDirectDiff(styleAdj, directAdj),
      resolved: buildResolvedProps(defaults, styleAdj, directAdj),
      ...(hLevel !== undefined ? { outlineLevel: hLevel } : {}),
      inTable,
    })
  }

  const flushRichSegment = (seg: string, inheritedStyle: FmtProps) => {
    const blockRe = /<(h[1-6]|p|li|div|blockquote)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi
    let lastEnd = 0
    let matchedAny = false
    for (const m of seg.matchAll(blockRe)) {
      matchedAny = true
      const gap = seg.slice(lastEnd, m.index).trim()
      if (gap) {
        const gInl = parseHtmlFragmentToInlines(gap)
        if (gInl.length) pushHtmlPara(gInl, 'p', '', gap, inheritedStyle, false)
      }
      const tag = m[1]!.toLowerCase()
      const attrs = m[2] ?? ''
      const inner = m[3] ?? ''
      if (tag === 'div' && /<(h[1-6]|p|li|div|table)\b/i.test(inner)) {
        const divInline = parseHtmlAttrValue(attrs, 'style')
        const nextInherited = mergeFmtProps(
          inheritedStyle,
          matchElementStyleRules('div', attrs),
          divInline ? parseCssDeclsToProps(divInline) : {},
        )
        walkHtmlSegmentWithTables(inner, nextInherited)
      } else {
        const inl = parseHtmlFragmentToInlines(inner)
        if (inl.length) pushHtmlPara(inl, tag, attrs, inner, inheritedStyle, false)
      }
      lastEnd = m.index! + m[0].length
    }
    const tail = matchedAny ? seg.slice(lastEnd).trim() : seg.trim()
    if (tail) {
      for (const line of tail.split(/<br\b[^>]*>/i)) {
        const inl = parseHtmlFragmentToInlines(line)
        if (inl.length) pushHtmlPara(inl, 'p', '', line, inheritedStyle, false)
      }
    }
  }

  const walkHtmlSegmentWithTables = (segment: string, inheritedStyle: FmtProps) => {
    const tableRe = /<table\b[^>]*>([\s\S]*?)<\/table\s*>/gi
    let cursor = 0
    for (const tm of segment.matchAll(tableRe)) {
      const before = segment.slice(cursor, tm.index)
      if (before.trim()) flushRichSegment(before, inheritedStyle)
      const tblInner = tm[1] ?? ''
      let rowCount = 0
      let maxCols = 0
      for (const tr of tblInner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
        let colSum = 0
        let hasCell = false
        for (const td of (tr[1] ?? '').matchAll(/<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi)) {
          hasCell = true
          const cellTag = td[1]!.toLowerCase()
          const cellAttrs = td[2] ?? ''
          const cellInner = td[3] ?? ''
          const colspan = Math.max(1, Number(/colspan=["']?(\d+)/i.exec(cellAttrs)?.[1] ?? 1))
          colSum += colspan
          const cellInl = parseHtmlFragmentToInlines(cellInner)
          if (cellInl.length) pushHtmlPara(cellInl, cellTag, cellAttrs, cellInner, inheritedStyle, true)
        }
        if (hasCell) {
          rowCount += 1
          if (colSum > maxCols) maxCols = colSum
        }
      }
      if (rowCount > 0) {
        tables.push({ index: tables.length + 1, rows: rowCount, columns: maxCols, borders: true })
      }
      cursor = tm.index! + tm[0].length
    }
    const rest = segment.slice(cursor)
    if (rest.trim()) flushRichSegment(rest, inheritedStyle)
  }

  walkHtmlSegmentWithTables(bodyClean, {})

  return {
    file,
    documentDefaults: { resolved: buildResolvedProps(defaults, {}, {}) },
    sections: [section0],
    styles: [],
    paragraphs: filterParasByRange(allParas, opts.paras),
    comments: [],
    textboxes: [],
    shapes: [],
    tables,
    settings: { differentOddEven: false },
  }
}

// ---------------- 4. RTF 伪 .doc 版式提取

function parseRtfFontTable(src: string, dec: TextDecoder): Map<number, string> {
  const fonts = new Map<number, string>()
  const startMatch = /\{\\fonttbl\b/i.exec(src)
  if (!startMatch) return fonts
  let pos = startMatch.index
  let depth = 0
  let curFontId: number | undefined
  let nameChars = ''
  const hexBuf: number[] = []
  let skipSubgroupDepth = 0

  const flushHex = () => {
    if (!hexBuf.length) return
    const decoded = dec.decode(Uint8Array.from(hexBuf))
    hexBuf.length = 0
    if (skipSubgroupDepth === 0) nameChars += decoded
  }
  const commitEntry = () => {
    flushHex()
    if (curFontId !== undefined) {
      const cleaned = nameChars.replace(/;+\s*$/, '').trim()
      if (cleaned) fonts.set(curFontId, cleaned)
    }
    curFontId = undefined
    nameChars = ''
  }

  while (pos < src.length) {
    const ch = src[pos]!
    if (ch === '{') {
      flushHex()
      depth += 1
      if (depth >= 3 && src.slice(pos + 1, pos + 4) === '\\*\\') {
        skipSubgroupDepth += 1
      }
      pos += 1
      continue
    }
    if (ch === '}') {
      flushHex()
      if (skipSubgroupDepth > 0 && depth >= 3) skipSubgroupDepth -= 1
      if (depth === 2) commitEntry()
      depth -= 1
      pos += 1
      if (depth <= 0) break
      continue
    }
    if (ch === '\\') {
      const next = src[pos + 1]
      if (next === "'" && /^[0-9a-fA-F]{2}$/.test(src.slice(pos + 2, pos + 4))) {
        hexBuf.push(Number.parseInt(src.slice(pos + 2, pos + 4), 16))
        pos += 4
        continue
      }
      flushHex()
      const ctrl = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(src.slice(pos))
      if (ctrl) {
        const w = ctrl[1]!.toLowerCase()
        const param = ctrl[2] !== undefined ? Number(ctrl[2]) : undefined
        pos += ctrl[0].length
        if (w === 'f' && param !== undefined && skipSubgroupDepth === 0) {
          if (depth === 1 && curFontId !== undefined) commitEntry()
          curFontId = param
        } else if (w === 'u' && param !== undefined) {
          const cp = param < 0 ? param + 65536 : param
          if (skipSubgroupDepth === 0) nameChars += String.fromCodePoint(cp)
          if (pos < src.length && src[pos] === '?') pos += 1
        }
        continue
      }
      pos += 1
      continue
    }
    if (ch === '\r' || ch === '\n') {
      flushHex()
      pos += 1
      continue
    }
    flushHex()
    if (ch === ';' && depth === 1) {
      commitEntry()
      pos += 1
      continue
    }
    if (skipSubgroupDepth === 0 && depth >= 1) nameChars += ch
    pos += 1
  }
  return fonts
}

function formatRtfDoc(
  buf: Buffer,
  file: string,
  opts: { paras?: { start: number; end: number } },
): Record<string, unknown> {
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

  const fontTable = parseRtfFontTable(src, dec)
  const deffMatch = /\\deff(-?\d+)/.exec(src)
  const defaultFontIdx = deffMatch ? Number(deffMatch[1]) : undefined
  const defaultFontName = defaultFontIdx !== undefined ? fontTable.get(defaultFontIdx) : undefined
  const defaults: FmtProps = defaultFontName
    ? { font: isCjkFontFamily(defaultFontName) ? { cjk: defaultFontName } : { latin: defaultFontName } }
    : {}

  const SKIP_DEST = new Set([
    'fonttbl',
    'colortbl',
    'stylesheet',
    'info',
    'pict',
    'object',
    'header',
    'footer',
    'headerl',
    'headerr',
    'footerl',
    'footerr',
  ])

  interface RtfFmtState {
    uc: number
    skip: boolean
    b: boolean
    bSet: boolean
    i: boolean
    iSet: boolean
    fs?: number
    f?: number
    align?: string
    fi?: number
    cufi?: number
    sb?: number
    sa?: number
    sl?: number
    slmult?: number
  }
  interface RtfRunSample {
    weight: number
    b: boolean
    bSet: boolean
    i: boolean
    iSet: boolean
    fs?: number
    f?: number
    align?: string
    fi?: number
    cufi?: number
    sb?: number
    sa?: number
    sl?: number
    slmult?: number
  }

  let pageW: number | undefined
  let pageH: number | undefined
  let orient: 'portrait' | 'landscape' | undefined
  let margL: number | undefined
  let margR: number | undefined
  let margT: number | undefined
  let margB: number | undefined
  let gutter: number | undefined
  let headerY: number | undefined
  let footerY: number | undefined
  let titlePg = false

  const stateStack: RtfFmtState[] = []
  let cur: RtfFmtState = { uc: 1, skip: false, b: false, bSet: false, i: false, iSet: false }
  const hexBytes: number[] = []
  let curRuns: Inline[] = []
  let curSamples: RtfRunSample[] = []
  let curRow: { inls: Inline[]; samples: RtfRunSample[] }[] = []
  let tableRows: { inls: Inline[]; samples: RtfRunSample[] }[][] = []

  const allParas: { index: number; [k: string]: unknown }[] = []
  const tables: Record<string, unknown>[] = []

  const recordSample = (txt: string) => {
    const w = txt.replace(/\s+/g, '').length
    if (w <= 0) return
    curSamples.push({
      weight: w,
      b: cur.b,
      bSet: cur.bSet,
      i: cur.i,
      iSet: cur.iSet,
      fs: cur.fs,
      f: cur.f,
      align: cur.align,
      fi: cur.fi,
      cufi: cur.cufi,
      sb: cur.sb,
      sa: cur.sa,
      sl: cur.sl,
      slmult: cur.slmult,
    })
  }

  const buildRtfDirectProps = (samples: RtfRunSample[], stateAtEnd: RtfFmtState): FmtProps => {
    const direct: FmtProps = {}
    const totalW = samples.reduce((s, x) => s + x.weight, 0)

    // 主字号 \fsN（按非空白字符数加权）
    const fsWeights = new Map<number, number>()
    for (const s of samples) {
      if (s.fs !== undefined && s.fs > 0) {
        fsWeights.set(s.fs, (fsWeights.get(s.fs) ?? 0) + s.weight)
      }
    }
    const bestFs = [...fsWeights.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? stateAtEnd.fs
    if (bestFs !== undefined && bestFs > 0) {
      const pt = round4(bestFs / 2)
      direct.sizePt = pt
      const sn = ptToSizeName(pt)
      if (sn) direct.sizeName = sn
    }

    // 字体 \fN（可分别收集段落中出现的 CJK 与西文字体）
    let cjkFont: string | undefined
    let latinFont: string | undefined
    for (const s of samples) {
      if (s.f === undefined) continue
      const fname = fontTable.get(s.f)
      if (!fname) continue
      if (isCjkFontFamily(fname)) {
        if (!cjkFont) cjkFont = fname
      } else if (!latinFont) {
        latinFont = fname
      }
    }
    if (cjkFont || latinFont) {
      direct.font = { ...(cjkFont ? { cjk: cjkFont } : {}), ...(latinFont ? { latin: latinFont } : {}) }
    }

    // 加粗与斜体
    if (totalW > 0 && samples.some((s) => s.bSet)) {
      const boldW = samples.reduce((acc, s) => acc + (s.b ? s.weight : 0), 0)
      if (boldW * 2 >= totalW) direct.bold = true
      else if (boldW === 0) direct.bold = false
    }
    if (totalW > 0 && samples.some((s) => s.iSet)) {
      const italW = samples.reduce((acc, s) => acc + (s.i ? s.weight : 0), 0)
      if (italW * 2 >= totalW) direct.italic = true
      else if (italW === 0) direct.italic = false
    }

    // 段落级对齐与缩进（若文本位于子组内已先闭合 '}'，从采样回退）
    const lastSample = samples.at(-1)
    const align = stateAtEnd.align ?? lastSample?.align
    if (align) direct.align = align

    const fi = stateAtEnd.fi ?? lastSample?.fi
    const cufi = stateAtEnd.cufi ?? lastSample?.cufi
    if (fi !== undefined || cufi !== undefined) {
      const ind: NonNullable<FmtProps['indent']> = {}
      if (cufi !== undefined) {
        if (cufi >= 0) ind.firstChars = round4(cufi / 100)
        else ind.hangingChars = round4(Math.abs(cufi) / 100)
      }
      if (fi !== undefined) {
        if (fi >= 0) ind.firstPt = round4(fi / 20)
        else ind.hangingPt = round4(Math.abs(fi) / 20)
      }
      if (Object.keys(ind).length > 0) direct.indent = ind
    }

    const sb = stateAtEnd.sb ?? lastSample?.sb
    const sa = stateAtEnd.sa ?? lastSample?.sa
    const sl = stateAtEnd.sl ?? lastSample?.sl
    const slmult = stateAtEnd.slmult ?? lastSample?.slmult
    if (sb !== undefined || sa !== undefined || sl !== undefined) {
      const sp: NonNullable<FmtProps['spacing']> = {}
      if (sb !== undefined) sp.beforePt = round4(sb / 20)
      if (sa !== undefined) sp.afterPt = round4(sa / 20)
      if (sl !== undefined && sl !== 0) {
        if (slmult === 1 && sl > 0) {
          sp.line = sl
          sp.lineRule = 'auto'
          sp.multiple = round4(sl / 240)
        } else {
          const absTw = Math.abs(sl)
          sp.line = absTw
          sp.lineRule = sl < 0 ? 'exact' : 'atLeast'
          sp.fixedPt = round4(absTw / 20)
        }
      }
      if (Object.keys(sp).length > 0) direct.spacing = sp
    }

    return direct
  }

  const flushHex = () => {
    if (!hexBytes.length) return
    const txt = dec.decode(Uint8Array.from(hexBytes))
    hexBytes.length = 0
    if (!cur.skip && txt) {
      curRuns.push({ t: 'text', text: txt, ...(cur.b ? { b: true } : {}), ...(cur.i ? { i: true } : {}) })
      recordSample(txt)
    }
  }

  const flushTable = () => {
    if (!tableRows.length) return
    const cols = Math.max(1, ...tableRows.map((r) => r.length))
    tables.push({ index: tables.length + 1, rows: tableRows.length, columns: cols, borders: true })
    for (const row of tableRows) {
      for (const cell of row) {
        const fin = finishInlines(cell.inls)
        const txt = fin.map((x) => (x.t === 'text' ? x.text : x.t === 'br' ? '\n' : '')).join('')
        if (txt.trim()) {
          const direct = buildRtfDirectProps(cell.samples, cur)
          allParas.push({
            index: allParas.length + 1,
            section: 1,
            text: txt,
            style: undefined,
            direct: buildDirectDiff({}, direct),
            resolved: buildResolvedProps(defaults, {}, direct),
            inTable: true,
          })
        }
      }
    }
    tableRows = []
  }

  const flushPara = () => {
    flushHex()
    flushTable()
    const fin = finishInlines(curRuns)
    const samples = curSamples
    curRuns = []
    curSamples = []
    if (fin.length && fin.some((x) => x.t !== 'text' || x.text.trim())) {
      const txt = fin.map((x) => (x.t === 'text' ? x.text : x.t === 'br' ? '\n' : '')).join('')
      const direct = buildRtfDirectProps(samples, cur)
      allParas.push({
        index: allParas.length + 1,
        section: 1,
        text: txt,
        style: undefined,
        direct: buildDirectDiff({}, direct),
        resolved: buildResolvedProps(defaults, {}, direct),
        inTable: false,
      })
    }
  }

  let i = 0
  while (i < src.length) {
    const ch = src[i]!
    if (ch === '{') {
      flushHex()
      stateStack.push({ ...cur })
      if (src.slice(i + 1, i + 4) === '\\*\\') cur.skip = true
      i += 1
      continue
    }
    if (ch === '}') {
      flushHex()
      cur = stateStack.pop() ?? { uc: 1, skip: false, b: false, bSet: false, i: false, iSet: false }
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
        if (!cur.skip) {
          curRuns.push({ t: 'text', text: next, ...(cur.b ? { b: true } : {}), ...(cur.i ? { i: true } : {}) })
          recordSample(next)
        }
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
          if (!cur.skip) {
            const chStr = String.fromCodePoint(cp)
            curRuns.push({ t: 'text', text: chStr, ...(cur.b ? { b: true } : {}), ...(cur.i ? { i: true } : {}) })
            recordSample(chStr)
          }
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
            curRow.push({ inls: finishInlines(curRuns), samples: curSamples })
            curRuns = []
            curSamples = []
          } else if (word === 'row') {
            if (curRow.length) tableRows.push(curRow)
            curRow = []
          } else if (word === 'paperw' || word === 'pgwsxn') {
            if (param !== undefined && param > 0) pageW = param / 20
          } else if (word === 'paperh' || word === 'pghsxn') {
            if (param !== undefined && param > 0) pageH = param / 20
          } else if (word === 'landscape' || word === 'lndscpsxn') {
            orient = 'landscape'
          } else if (word === 'margl' || word === 'marglsxn') {
            if (param !== undefined && param >= 0) margL = param / 20
          } else if (word === 'margr' || word === 'margrsxn') {
            if (param !== undefined && param >= 0) margR = param / 20
          } else if (word === 'margt' || word === 'margtsxn') {
            if (param !== undefined && param >= 0) margT = param / 20
          } else if (word === 'margb' || word === 'margbsxn') {
            if (param !== undefined && param >= 0) margB = param / 20
          } else if (word === 'gutter' || word === 'guttersxn') {
            if (param !== undefined && param >= 0) gutter = param / 20
          } else if (word === 'headery') {
            if (param !== undefined && param >= 0) headerY = param / 20
          } else if (word === 'footery') {
            if (param !== undefined && param >= 0) footerY = param / 20
          } else if (word === 'titlepg') {
            titlePg = param !== 0
          } else if (word === 'qc') cur.align = 'center'
          else if (word === 'qr') cur.align = 'right'
          else if (word === 'qj' || word === 'qd') cur.align = 'justify'
          else if (word === 'ql') cur.align = 'left'
          else if (word === 'fi' && param !== undefined) cur.fi = param
          else if (word === 'cufi' && param !== undefined) cur.cufi = param
          else if (word === 'sb' && param !== undefined && param >= 0) cur.sb = param
          else if (word === 'sa' && param !== undefined && param >= 0) cur.sa = param
          else if (word === 'sl' && param !== undefined && param !== 0) cur.sl = param
          else if (word === 'slmult' && param !== undefined) cur.slmult = param
          else if (word === 'fs' && param !== undefined && param > 0) cur.fs = param
          else if (word === 'f' && param !== undefined) cur.f = param
          else if (word === 'b') {
            cur.b = param !== 0
            cur.bSet = true
          } else if (word === 'i') {
            cur.i = param !== 0
            cur.iSet = true
          } else if (word === 'plain') {
            cur.b = false
            cur.bSet = false
            cur.i = false
            cur.iSet = false
            cur.fs = undefined
            cur.f = defaultFontIdx
          } else if (word === 'pard') {
            cur.b = false
            cur.bSet = false
            cur.i = false
            cur.iSet = false
            cur.align = undefined
            cur.fi = undefined
            cur.cufi = undefined
            cur.sb = undefined
            cur.sa = undefined
            cur.sl = undefined
            cur.slmult = undefined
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
    if (!cur.skip) {
      curRuns.push({ t: 'text', text: ch, ...(cur.b ? { b: true } : {}), ...(cur.i ? { i: true } : {}) })
      recordSample(ch)
    }
    i += 1
  }
  if (curRow.length) tableRows.push(curRow)
  flushTable()
  flushPara()

  if (orient === 'landscape' && pageW !== undefined && pageH !== undefined && pageW < pageH) {
    ;[pageW, pageH] = [pageH, pageW]
  }
  const hasRtfPage = pageW !== undefined || pageH !== undefined || orient !== undefined
  const section0 = makeSectionReport(
    1,
    hasRtfPage ? { widthPt: pageW, heightPt: pageH, orientation: orient ?? 'portrait' } : {},
    {
      topPt: margT,
      bottomPt: margB,
      leftPt: margL,
      rightPt: margR,
      gutterPt: gutter,
      headerPt: headerY,
      footerPt: footerY,
    },
    { differentFirstPage: titlePg },
  )

  return {
    file,
    documentDefaults: { resolved: buildResolvedProps(defaults, {}, {}) },
    sections: [section0],
    styles: [],
    paragraphs: filterParasByRange(allParas, opts.paras),
    comments: [],
    textboxes: [],
    shapes: [],
    tables,
    settings: { differentOddEven: false },
  }
}

/** 为无法转成 OOXML ZIP 的异构 .doc 生成兼容 docxFormat 的结构化摘要，供子 agent 与 checkWord 统一读取。 */
export function docFormatFallback(
  file: string,
  opts: { paras?: { start: number; end: number }; pureParser?: boolean } = {},
): Record<string, unknown> {
  const buf = fs.readFileSync(file)
  const kind = detectDocKind(buf)

  try {
    if (kind === 'word2003xml') {
      return formatWord2003Xml(decodeSmartText(buf), file, opts)
    }
    if (kind === 'ole2') {
      return formatOle2Doc(buf, file, opts)
    }
    if (kind === 'mhtml') {
      return formatHtmlDoc(extractHtmlFromMhtml(buf), file, opts)
    }
    if (kind === 'html') {
      const charsetHint = /charset=["']?([a-zA-Z0-9_-]+)/i.exec(buf.subarray(0, 2048).toString('latin1'))?.[1]
      return formatHtmlDoc(decodeSmartText(buf, charsetHint), file, opts)
    }
    if (kind === 'rtf') {
      return formatRtfDoc(buf, file, opts)
    }
  } catch {
    return emptyDocFormatResult(file)
  }

  // 纯文本或其他未知 .doc 容器回退
  let ing: IngestResult
  try {
    ing = ingestDoc(file, { pureParser: opts.pureParser })
  } catch {
    return emptyDocFormatResult(file)
  }
  const comments = extractDocComments(file, { pureParser: opts.pureParser })
  const allParas: { index: number; [k: string]: unknown }[] = []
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
              section: 1,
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
      section: 1,
      text: txt,
      style: b.clues.style ? { id: b.clues.style, name: b.clues.style, displayName: b.clues.style } : undefined,
      direct: {},
      resolved: {},
      ...(b.clues.outline !== undefined ? { outlineLevel: b.clues.outline } : {}),
      inTable: false,
    })
  })

  return {
    file,
    documentDefaults: { resolved: {} },
    sections: [emptySectionReport(1)],
    styles: [],
    paragraphs: filterParasByRange(allParas, opts.paras),
    comments,
    textboxes,
    shapes: [],
    tables,
    settings: { differentOddEven: false },
  }
}
