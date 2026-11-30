// 字体表：档案里的字体名（宋体、黑体、Times New Roman……）→ 本机字体文件。
// 字体不随包分发，只引用路径（SPEC 3.1）；支持自动扫描本机目录与二进制解析 OpenType/TrueType/TTC name 表。

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 无独立粗体字库的中文字体生成的合成粗体 PostScript 名称后缀（pdf.ts 据此注入 Word 同款 2 Tr 描边加粗）。 */
export const SYNTH_BOLD_SUFFIX = '-NlfmBold'

export interface FontFiles {
  regular: string
  bold?: string
  italic?: string
  boldItalic?: string
  /**
   * 排版前查缺字时加的后备字体（render/glyphs.ts 的 prepareGlyphs）：table 是字体表里本来就有、但不在缺字那一部位字体栈里的字体，
   * system 是从本机已装的字体里找来的。这些字体接在每个字体栈的最后，只给前面的字体都没有的字用。
   */
  fallback?: 'table' | 'system'
}

/** 档案字体名 → 文件。 */
export type FontTable = Record<string, FontFiles>

/** 引擎标准 8 个字体槽位。 */
export const FONT_SLOTS = [
  '宋体',
  '黑体',
  '楷体',
  '仿宋',
  'Times New Roman',
  'Arial',
  'Courier New',
  'STIX Two Math',
] as const

export type FontSlot = (typeof FONT_SLOTS)[number]

/** 学位论文排版核心 5 项字体。 */
export const CORE_FONTS = ['宋体', '黑体', '楷体', '仿宋', 'Times New Roman'] as const

const SUPPORTED_FONT_EXT = /\.(ttf|otf|ttc|otc)$/i

/** 标准物化文件名前缀（stageFontDir 与 KNOWN 对齐，保留原文件扩展名 .ttc/.ttf/.otf 后可被 fontTableFromDir 100% 读回）。 */
const STAGE_STEMS: Record<FontSlot, { regular: string; bold: string; italic: string; boldItalic: string }> = {
  宋体: { regular: 'SimSun', bold: 'SimSunBold', italic: 'SimSunItalic', boldItalic: 'SimSunBoldItalic' },
  黑体: { regular: 'SimHei', bold: 'SimHeiBold', italic: 'SimHeiItalic', boldItalic: 'SimHeiBoldItalic' },
  楷体: { regular: 'KaiTi', bold: 'KaiTiBold', italic: 'KaiTiItalic', boldItalic: 'KaiTiBoldItalic' },
  仿宋: { regular: 'FangSong', bold: 'FangSongBold', italic: 'FangSongItalic', boldItalic: 'FangSongBoldItalic' },
  'Times New Roman': {
    regular: 'TimesNewRoman',
    bold: 'TimesNewRomanBold',
    italic: 'TimesNewRomanItalic',
    boldItalic: 'TimesNewRomanBoldItalic',
  },
  Arial: {
    regular: 'Arial',
    bold: 'ArialBold',
    italic: 'ArialItalic',
    boldItalic: 'ArialBoldItalic',
  },
  'Courier New': {
    regular: 'CourierNew',
    bold: 'CourierNewBold',
    italic: 'CourierNewItalic',
    boldItalic: 'CourierNewBoldItalic',
  },
  'STIX Two Math': {
    regular: 'STIXTwoMath-Regular',
    bold: 'STIXTwoMath-Bold',
    italic: 'STIXTwoMath-Italic',
    boldItalic: 'STIXTwoMath-BoldItalic',
  },
}

const withExts = (stems: readonly string[]): string[] => {
  const out: string[] = []
  for (const s of stems) {
    if (/\.[a-z0-9]+$/i.test(s)) {
      if (!out.includes(s)) out.push(s)
    } else {
      for (const ext of ['.ttc', '.ttf', '.otf']) {
        const name = `${s}${ext}`
        if (!out.includes(name)) out.push(name)
      }
    }
  }
  return out
}

/** 常见字体的文件名（Windows / macOS / Linux 常见系统文件名及物化标准名）。fontTableFromDir 按这张表在目录里找。 */
const KNOWN: Record<string, { regular: string[]; bold?: string[]; italic?: string[]; boldItalic?: string[] }> = {
  宋体: {
    regular: withExts(['SimSun.ttc', 'simsun.ttc', 'SimSun.ttf', 'simsun.ttf', 'SimSun.otf', 'Songti.ttc', 'STSong.ttf', 'STSong.ttc', 'SimSun']),
    bold: withExts(['SimSunBold']),
    italic: withExts(['SimSunItalic']),
    boldItalic: withExts(['SimSunBoldItalic']),
  },
  黑体: {
    regular: withExts(['SimHei.ttf', 'simhei.ttf', 'SimHei.ttc', 'simhei.ttc', 'SimHei.otf', 'STHeiti.ttc', 'Heiti.ttc', 'SimHei']),
    bold: withExts(['SimHeiBold']),
    italic: withExts(['SimHeiItalic']),
    boldItalic: withExts(['SimHeiBoldItalic']),
  },
  楷体: {
    regular: withExts(['KaiTi.ttf', 'simkai.ttf', 'KaiTi.ttc', 'KaiTi.otf', 'Kaiti.ttc', 'STKaiti.ttf', 'STKaiti.ttc', 'KaiTi_GB2312.ttf', 'KaiTi']),
    bold: withExts(['KaiTiBold']),
    italic: withExts(['KaiTiItalic']),
    boldItalic: withExts(['KaiTiBoldItalic']),
  },
  仿宋: {
    regular: withExts(['FangSong.ttf', 'simfang.ttf', 'FangSong.ttc', 'FangSong.otf', 'STFangsong.ttf', 'STFangsong.ttc', 'FangSong_GB2312.ttf', 'FangSong']),
    bold: withExts(['FangSongBold']),
    italic: withExts(['FangSongItalic']),
    boldItalic: withExts(['FangSongBoldItalic']),
  },
  'Times New Roman': {
    regular: withExts(['TimesNewRoman.ttf', 'times.ttf', 'Times New Roman.ttf', 'Times New Roman.otf', 'TimesNewRoman']),
    bold: withExts(['TimesNewRomanBold.ttf', 'timesbd.ttf', 'Times New Roman Bold.ttf', 'Times New Roman Bold.otf', 'TimesNewRomanBold']),
    italic: withExts(['TimesNewRomanItalic.ttf', 'timesi.ttf', 'Times New Roman Italic.ttf', 'Times New Roman Italic.otf', 'TimesNewRomanItalic']),
    boldItalic: withExts(['TimesNewRomanBoldItalic.ttf', 'timesbi.ttf', 'Times New Roman Bold Italic.ttf', 'Times New Roman Bold Italic.otf', 'TimesNewRomanBoldItalic']),
  },
  Arial: {
    regular: withExts(['Arial.ttf', 'arial.ttf', 'Arial']),
    bold: withExts(['ArialBold.ttf', 'arialbd.ttf', 'Arial Bold.ttf', 'Arial Bold.otf', 'ArialBold']),
    italic: withExts(['ArialItalic.ttf', 'ariali.ttf', 'Arial Italic.ttf', 'ArialItalic']),
    boldItalic: withExts(['ArialBoldItalic.ttf', 'arialbi.ttf', 'Arial Bold Italic.ttf', 'ArialBoldItalic']),
  },
  'Courier New': {
    regular: withExts(['CourierNew.ttf', 'cour.ttf', 'Courier New.ttf', 'CourierNew']),
    bold: withExts(['CourierNewBold.ttf', 'courbd.ttf', 'Courier New Bold.ttf', 'CourierNewBold']),
    italic: withExts(['CourierNewItalic.ttf', 'couri.ttf', 'Courier New Italic.ttf', 'CourierNewItalic']),
    boldItalic: withExts(['CourierNewBoldItalic.ttf', 'courbi.ttf', 'Courier New Bold Italic.ttf', 'CourierNewBoldItalic']),
  },
  // 排独立公式用的数学字体（带 OpenType MATH 表），见 render/blocks/equation.ts
  'STIX Two Math': {
    regular: withExts(['STIXTwoMath-Regular.otf', 'STIXTwoMath.otf', 'STIXTwoMath-Regular.ttf', 'STIXTwoMath.ttf', 'STIXTwoMath-Regular']),
  },
}

/** 在一个目录里按常见文件名建字体表。找不到的字体不列。 */
export function fontTableFromDir(dir: string): FontTable {
  const table: FontTable = {}
  const pick = (names: string[] | undefined) => names?.map((n) => path.join(dir, n)).find((p) => fs.existsSync(p))
  for (const [family, files] of Object.entries(KNOWN)) {
    const regular = pick(files.regular)
    if (!regular) continue
    const bold = pick(files.bold)
    const italic = pick(files.italic)
    const boldItalic = pick(files.boldItalic)
    table[family] = { regular, ...(bold ? { bold } : {}), ...(italic ? { italic } : {}), ...(boldItalic ? { boldItalic } : {}) }
  }
  return table
}

/** PDF 里的字体名（去掉子集前缀后）可能出现的写法，用来认字体。 */
export const FONT_ALIASES: Record<string, string[]> = {
  宋体: ['SimSun', 'NSimSun', 'Songti SC', 'STSong', 'SimSun_GB2312', 'NotoSerifCJK', 'SourceHanSerif', '思源宋体', 'Song', '宋体_GB2312', '宋体'],
  黑体: ['SimHei', 'Heiti SC', 'STHeiti', 'NotoSansCJK', 'SourceHanSans', '思源黑体', 'Hei', '黑体'],
  楷体: ['KaiTi', 'KaiTi_GB2312', 'Kaiti SC', 'STKaiti', 'SimKai', 'Kai', '楷体_GB2312', '楷体'],
  仿宋: ['FangSong', 'FangSong_GB2312', 'SimFang', 'Fang', '仿宋_GB2312', '仿宋', '仿宋体'],
  'Times New Roman': ['TimesNewRoman', 'Times New Roman', 'Times-Roman', 'Times', 'NimbusRoman', 'NimbusRomNo9L', 'TeXGyreTermes', 'LiberationSerif'],
  Arial: ['Arial', 'Helvetica', 'NimbusSans', 'TeXGyreHeros', 'LiberationSans'],
  'Courier New': ['CourierNew', 'Courier', 'NimbusMono', 'TeXGyreCursor', 'LiberationMono'],
}

/** 去掉 PDF 字体名的子集前缀（如 "AAAAAA+SimSun" → "SimSun"）。 */
export function baseFontName(name: string): string {
  return name.replace(/^[A-Z]{6}\+/, '')
}

/** PDF 字体名是不是档案里的这个字体。 */
export function matchesFont(pdfFontName: string, family: string): boolean {
  const n = baseFontName(pdfFontName).replace(/[\s-]/g, '').toLowerCase()
  const aliases = FONT_ALIASES[family] ?? [family]
  return aliases.some((a) => n.includes(a.replace(/[\s-]/g, '').toLowerCase()))
}

// ---------------------------------------------------------------- 纯 Buffer 字库表校验与本机自动扫描

export interface FontInspection {
  file: string
  format: 'ttf' | 'otf' | 'ttc'
  isCollection: boolean
  numFaces: number
  families: string[]
  subfamilies: string[]
  fullNames: string[]
  postScriptNames: string[]
  bold: boolean
  italic: boolean
  /** 是否为标准常规字重（排除 Light / Medium / SemiBold / Heavy / Condensed 等变体）。 */
  plainWeight: boolean
  /** 命中的标准字体槽位。 */
  slot?: FontSlot
  /** true 表示传统精确字库（如 SimSun / Times New Roman），false 表示开源度量或风格兼容替代字库。 */
  exact?: boolean
  /** 命中的源字体族名。 */
  sourceFamily?: string
  /** 单字体文件，或 TTC 合集中第 0 号位即命中目标槽位（Chrome @font-face 默认取第 0 号位）。 */
  primaryFace?: boolean
}

export interface DiscoveredFontDetail {
  regular: string
  bold?: string
  italic?: string
  boldItalic?: string
  exact: boolean
  sourceFamily: string
}

export interface DiscoverFontsOptions {
  explicitDir?: string
  extraFiles?: string[]
  extraDirs?: string[]
  useFcList?: boolean
  /** 测试隔离用：覆盖默认跨平台系统字体目录列表。 */
  systemDirs?: string[]
}

export interface DiscoveredFonts {
  table: FontTable
  details: Record<string, DiscoveredFontDetail>
  missingCore: string[]
}

const MAC_ROMAN_HIGH = [
  'Ä', 'Å', 'Ç', 'É', 'Ñ', 'Ö', 'Ü', 'á', 'à', 'â', 'ä', 'ã', 'å', 'ç', 'é', 'è',
  'ê', 'ë', 'í', 'ì', 'î', 'ï', 'ñ', 'ó', 'ò', 'ô', 'ö', 'õ', 'ú', 'ù', 'û', 'ü',
  '†', '°', '¢', '£', '§', '•', '¶', 'ß', '®', '©', '™', '´', '¨', '≠', 'Æ', 'Ø',
  '∞', '±', '≤', '≥', '¥', 'µ', '∂', '∑', '∏', 'π', '∫', 'ª', 'º', 'Ω', 'æ', 'ø',
  '¿', '¡', '¬', '√', 'ƒ', '≈', '∆', '«', '»', '…', ' ', 'À', 'Ã', 'Õ', 'Œ', 'œ',
  '–', '—', '“', '”', '‘', '’', '÷', '◊', 'ÿ', 'Ÿ', '⁄', '€', '‹', '›', 'ﬁ', 'ﬂ',
  '‡', '·', '‚', '„', '‰', 'Â', 'Ê', 'Á', 'Ë', 'È', 'Í', 'Î', 'Ï', 'Ì', 'Ó', 'Ô',
  '', 'Ò', 'Ú', 'Û', 'Ù', 'ı', 'ˆ', '˜', '¯', '˘', '˙', '˚', '¸', '˝', '˛', 'ˇ',
]

function decodeNameBytes(buf: Buffer, offset: number, length: number, platformId: number, encodingId: number): string {
  if (offset < 0 || length <= 0 || offset + length > buf.length) return ''
  if (platformId === 0 || platformId === 3) {
    const evenLen = length & ~1
    if (evenLen <= 0) return ''
    const codes: number[] = []
    for (let i = 0; i < evenLen; i += 2) {
      const code = buf.readUInt16BE(offset + i)
      if (code !== 0) codes.push(code)
    }
    return String.fromCharCode(...codes).trim()
  }
  if (platformId === 1) {
    if (encodingId !== 0) {
      // 非 MacRoman（如 Mac Chinese Simplified）仅在纯可见 ASCII 时读取，避免把双字节编码误作单字节字符
      for (let i = 0; i < length; i++) {
        const b = buf[offset + i]!
        if (b !== 0 && (b < 0x20 || b > 0x7e)) return ''
      }
    }
    let s = ''
    for (let i = 0; i < length; i++) {
      const b = buf[offset + i]!
      if (b === 0) continue
      if (b >= 0x20 && b <= 0x7e) s += String.fromCharCode(b)
      else if (b >= 0x80 && encodingId === 0) s += MAC_ROMAN_HIGH[b - 0x80] ?? ''
    }
    return s.trim()
  }
  return ''
}

const VALID_SFNT_MAGICS = new Set([0x00010000, 0x4f54544f, 0x74727565, 0x74797031])

interface ParsedFace {
  format: 'ttf' | 'otf'
  families: string[]
  subfamilies: string[]
  fullNames: string[]
  postScriptNames: string[]
  bold: boolean
  italic: boolean
  plainWeight: boolean
}

function readSlice(fd: number, fileSize: number, offset: number, length: number): Buffer | undefined {
  if (offset < 0 || length <= 0 || offset >= fileSize) return undefined
  const safeLen = Math.min(length, fileSize - offset)
  if (safeLen <= 0) return undefined
  const buf = Buffer.allocUnsafe(safeLen)
  const got = fs.readSync(fd, buf, 0, safeLen, offset)
  return got === safeLen ? buf : buf.subarray(0, got)
}

function parseSingleFace(fd: number, fileSize: number, faceOffset: number): ParsedFace | undefined {
  const head12 = readSlice(fd, fileSize, faceOffset, 12)
  if (!head12 || head12.length < 12) return undefined
  const magic = head12.readUInt32BE(0)
  if (!VALID_SFNT_MAGICS.has(magic)) return undefined
  const numTables = head12.readUInt16BE(4)
  if (numTables === 0 || numTables > 256) return undefined
  const dirBuf = readSlice(fd, fileSize, faceOffset + 12, numTables * 16)
  if (!dirBuf || dirBuf.length < numTables * 16) return undefined

  let nameOff = -1
  let nameLen = 0
  let headOff = -1
  let headLen = 0
  let os2Off = -1
  let os2Len = 0

  for (let i = 0; i < numTables; i++) {
    const pos = i * 16
    const tag = dirBuf.toString('latin1', pos, pos + 4)
    const off = dirBuf.readUInt32BE(pos + 8)
    const len = dirBuf.readUInt32BE(pos + 12)
    if (tag === 'name') {
      nameOff = off
      nameLen = len
    } else if (tag === 'head') {
      headOff = off
      headLen = len
    } else if (tag === 'OS/2') {
      os2Off = off
      os2Len = len
    }
  }
  if (nameOff < 0 || nameLen < 6) return undefined

  const nameBuf = readSlice(fd, fileSize, nameOff, Math.min(nameLen, 512 * 1024))
  if (!nameBuf || nameBuf.length < 6) return undefined
  const count = nameBuf.readUInt16BE(2)
  const stringOffset = nameBuf.readUInt16BE(4)
  if (6 + count * 12 > nameBuf.length && count > 4096) return undefined
  const maxRecords = Math.min(count, Math.floor((nameBuf.length - 6) / 12))

  const families = new Set<string>()
  const subfamilies = new Set<string>()
  const fullNames = new Set<string>()
  const postScriptNames = new Set<string>()

  for (let i = 0; i < maxRecords; i++) {
    const rec = 6 + i * 12
    const platformId = nameBuf.readUInt16BE(rec)
    const encodingId = nameBuf.readUInt16BE(rec + 2)
    const nameId = nameBuf.readUInt16BE(rec + 6)
    if (nameId !== 1 && nameId !== 2 && nameId !== 4 && nameId !== 6 && nameId !== 16 && nameId !== 17) continue
    const len = nameBuf.readUInt16BE(rec + 8)
    const strOff = nameBuf.readUInt16BE(rec + 10)
    const val = decodeNameBytes(nameBuf, stringOffset + strOff, len, platformId, encodingId)
    if (!val) continue
    if (nameId === 1 || nameId === 16) families.add(val)
    else if (nameId === 2 || nameId === 17) subfamilies.add(val)
    else if (nameId === 4) fullNames.add(val)
    else if (nameId === 6) postScriptNames.add(val)
  }

  let headBold = false
  let headItalic = false
  if (headOff >= 0 && headLen >= 46) {
    const hb = readSlice(fd, fileSize, headOff, 46)
    if (hb && hb.length >= 46) {
      const macStyle = hb.readUInt16BE(44)
      headBold = (macStyle & 1) !== 0
      headItalic = (macStyle & 2) !== 0
    }
  }
  let os2Bold = false
  let os2Italic = false
  if (os2Off >= 0 && os2Len >= 64) {
    const ob = readSlice(fd, fileSize, os2Off, 64)
    if (ob && ob.length >= 64) {
      const fsSel = ob.readUInt16BE(62)
      os2Italic = (fsSel & 1) !== 0 || (fsSel & 0x200) !== 0
      os2Bold = (fsSel & 0x20) !== 0
    }
  }

  const subJoined = [...subfamilies].join(' ')
  const psJoined = [...postScriptNames].join(' ')
  const subBold = /\bbold\b|粗体|黑粗/i.test(subJoined) && !/\b(?:semibold|demibold)\b/i.test(subJoined)
  const subItalic = /\b(?:italic|oblique|slanted)\b|斜体/i.test(subJoined)
  const psBold = /(?:^|[-_])bold/i.test(psJoined) && !/semibold|demibold/i.test(psJoined)
  const psItalic = /(?:^|[-_])(?:italic|oblique)/i.test(psJoined)

  const bold = headBold || os2Bold || subBold || psBold
  const italic = headItalic || os2Italic || subItalic || psItalic
  const nonStandard = /\b(?:light|extralight|ultralight|thin|hairline|medium|semibold|demibold|extrabold|ultrabold|black|heavy|condensed|narrow|compressed)\b/i.test(
    `${subJoined} ${[...families].join(' ')}`,
  )

  return {
    format: magic === 0x4f54544f ? 'otf' : 'ttf',
    families: [...families],
    subfamilies: [...subfamilies],
    fullNames: [...fullNames],
    postScriptNames: [...postScriptNames],
    bold,
    italic,
    plainWeight: !nonStandard,
  }
}

const normToken = (s: string): string => s.replace(/[\s_-]+/g, '').toLowerCase()

interface SlotMatchRule {
  slot: FontSlot
  exact: boolean
  /** 优先度越小在同一 exact 层级内越靠前（例如 FandolSong / Noto Serif CJK SC 优先于泛化的 Noto Serif CJK）。 */
  rank: number
  match: (norm: string, raw: string) => boolean
}

const SLOT_RULES: readonly SlotMatchRule[] = [
  // 1. 数学字体优先识别（避免 TeX Gyre Termes Math 误入 Times New Roman）
  {
    slot: 'STIX Two Math',
    exact: true,
    rank: 0,
    match: (n) => n === 'stixtwomath' || n === 'stixtwomathregular' || n.startsWith('stix2math'),
  },
  {
    slot: 'STIX Two Math',
    exact: false,
    rank: 1,
    match: (n) =>
      n === 'latinmodernmath' ||
      n === 'texgyretermesmath' ||
      n === 'texgyrepagellamath' ||
      n === 'texgyredejavumath' ||
      n === 'xitsmath' ||
      n === 'libertinusmath' ||
      n === 'asanamath',
  },

  // 2. 等宽西文字体优先于无衬线（避免 DejaVu Sans Mono 误入 Arial）
  {
    slot: 'Courier New',
    exact: true,
    rank: 0,
    match: (n) => n === 'couriernew' || n === 'couriernewpsmt' || n === 'couriernewps',
  },
  {
    slot: 'Courier New',
    exact: false,
    rank: 1,
    match: (n) =>
      n === 'texgyrecursor' ||
      n === 'liberationmono' ||
      n === 'dejavusansmono' ||
      n === 'cousine' ||
      n === 'nimbusmonops' ||
      n === 'nimbusmono',
  },

  // 3. 宋体（排除 SimSun-ExtB 扩展字集）
  {
    slot: '宋体',
    exact: true,
    rank: 0,
    match: (n) =>
      !n.includes('extb') &&
      !n.includes('extg') &&
      (n === 'simsun' ||
        n === 'nsimsun' ||
        n === '宋体' ||
        n === '新宋体' ||
        n === 'simsungb2312' ||
        n === '宋体gb2312' ||
        n === 'songtisc' ||
        n === 'stsong' ||
        n === '华文宋体'),
  },
  {
    slot: '宋体',
    exact: false,
    rank: 1,
    match: (n) => n === 'fandolsong' || n === 'notoserifcjksc' || n === 'sourcehanserifsc' || n === 'sourcehanserifcn' || n === '思源宋体' || n === 'arplumingcn',
  },
  {
    slot: '宋体',
    exact: false,
    rank: 2,
    match: (n) => n === 'arplsungtilgb' || n === '文鼎ｐｌ简报宋' || n === 'arpluming' || n === 'notoserifcjk' || n === 'sourcehanserif' || n === 'notoserifsc',
  },

  // 4. 黑体
  {
    slot: '黑体',
    exact: true,
    rank: 0,
    match: (n) =>
      !n.includes('extb') &&
      (n === 'simhei' || n === '黑体' || n === 'heitisc' || n === 'stheiti' || n === '华文黑体'),
  },
  {
    slot: '黑体',
    exact: false,
    rank: 1,
    match: (n) =>
      n === 'fandolhei' ||
      n === 'notosanscjksc' ||
      n === 'sourcehansanssc' ||
      n === 'sourcehansanscn' ||
      n === '思源黑体' ||
      n === 'wenquanyimicrohei' ||
      n === 'wenquanyizenhei',
  },
  {
    slot: '黑体',
    exact: false,
    rank: 2,
    match: (n) => n === 'notosanscjk' || n === 'sourcehansans' || n === 'notosanssc',
  },

  // 5. 楷体
  {
    slot: '楷体',
    exact: true,
    rank: 0,
    match: (n) =>
      n === 'kaiti' ||
      n === 'kaitigb2312' ||
      n === '楷体' ||
      n === '楷体gb2312' ||
      n === '楷体简' ||
      n === 'kaitisc' ||
      n === 'stkaiti' ||
      n === '华文楷体' ||
      n === 'simkai',
  },
  {
    slot: '楷体',
    exact: false,
    rank: 1,
    match: (n) => n === 'fandolkai' || n === 'arplkaitimgb' || n === '文鼎ｐｌ简中楷' || n === 'arplukaicn' || n === 'arplukai' || n === 'lxgwwenkai',
  },

  // 6. 仿宋
  {
    slot: '仿宋',
    exact: true,
    rank: 0,
    match: (n) =>
      n === 'fangsong' ||
      n === 'fangsonggb2312' ||
      n === '仿宋' ||
      n === '仿宋gb2312' ||
      n === '仿宋简' ||
      n === 'fangsongsc' ||
      n === 'stfangsong' ||
      n === '华文仿宋' ||
      n === 'simfang',
  },
  {
    slot: '仿宋',
    exact: false,
    rank: 1,
    match: (n) => n === 'fandolfang' || n === 'twfangsong',
  },

  // 7. Times New Roman
  {
    slot: 'Times New Roman',
    exact: true,
    rank: 0,
    match: (n) => n === 'timesnewroman' || n === 'timesnewromanpsmt' || n === 'timesnewromanps',
  },
  {
    slot: 'Times New Roman',
    exact: false,
    rank: 1,
    match: (n) =>
      !n.includes('math') &&
      (n === 'texgyretermes' || n === 'liberationserif' || n === 'nimbusroman' || n === 'nimbusromanno9l' || n === 'tinos'),
  },

  // 8. Arial（排除 Arial Black / Narrow / Rounded / Unicode，以及 Condensed/Mono 变体）
  {
    slot: 'Arial',
    exact: true,
    rank: 0,
    match: (n) => n === 'arial' || n === 'arialmt',
  },
  {
    slot: 'Arial',
    exact: false,
    rank: 1,
    match: (n) =>
      !n.includes('mono') &&
      !n.includes('condensed') &&
      !n.includes('narrow') &&
      n !== 'texgyreheroscn' &&
      (n === 'texgyreheros' || n === 'liberationsans' || n === 'dejavusans' || n === 'arimo' || n === 'nimbussans'),
  },
]

function matchFaceToSlot(face: ParsedFace, fileStemNorm: string): { slot: FontSlot; exact: boolean; rank: number; sourceFamily: string } | undefined {
  // 去掉族名末尾可能附带的 Regular/Bold/Italic 再匹配，同时保留原始族名供展示
  const candidates: { norm: string; raw: string }[] = []
  for (const raw of face.families) {
    const n = normToken(raw)
    if (n) candidates.push({ norm: n, raw })
    const stripped = normToken(raw.replace(/\s+(?:Regular|Bold|Italic|Oblique|Bold\s+Italic)$/i, ''))
    if (stripped && stripped !== n) candidates.push({ norm: stripped, raw })
  }
  for (const raw of face.postScriptNames) {
    const stripped = normToken(raw.replace(/[-_](?:Regular|BoldItalic|Bold|Italic|Oblique|Roman|PSMT|MT)+$/gi, ''))
    if (stripped) candidates.push({ norm: stripped, raw: face.families[0] ?? raw })
  }
  if (!candidates.length && fileStemNorm) {
    candidates.push({ norm: fileStemNorm, raw: fileStemNorm })
  }

  let best: { slot: FontSlot; exact: boolean; rank: number; sourceFamily: string } | undefined
  for (const c of candidates) {
    for (const rule of SLOT_RULES) {
      if (!rule.match(c.norm, c.raw)) continue
      if (!best || (rule.exact && !best.exact) || (rule.exact === best.exact && rule.rank < best.rank)) {
        best = { slot: rule.slot, exact: rule.exact, rank: rule.rank, sourceFamily: c.raw }
      }
    }
  }
  return best
}

const inspectCache = new Map<string, FontInspection | null>()

/**
 * 零外部依赖解析 .ttf / .otf / .ttc / .otc 二进制头与 name 表，识别中英文族名、粗斜体及对应的引擎标准槽位。
 * 非法文件、不存在的文件或 Type1（.pfb/.t1）字体返回 undefined。
 */
export function inspectFontFile(filePath: string): FontInspection | undefined {
  if (!filePath || !SUPPORTED_FONT_EXT.test(filePath)) return undefined
  let resolved: string
  try {
    resolved = path.resolve(filePath)
  } catch {
    return undefined
  }
  const cached = inspectCache.get(resolved)
  if (cached !== undefined) return cached ?? undefined

  let fd: number | undefined
  try {
    const st = fs.statSync(resolved)
    if (!st.isFile() || st.size < 32) {
      inspectCache.set(resolved, null)
      return undefined
    }
    fd = fs.openSync(resolved, 'r')
    const head16 = readSlice(fd, st.size, 0, 16)
    if (!head16 || head16.length < 12) {
      inspectCache.set(resolved, null)
      return undefined
    }
    const tag = head16.toString('latin1', 0, 4)
    const faces: ParsedFace[] = []
    let isCollection = false
    let numFaces = 1

    if (tag === 'ttcf') {
      isCollection = true
      numFaces = head16.readUInt32BE(8)
      if (numFaces === 0 || numFaces > 256) {
        inspectCache.set(resolved, null)
        return undefined
      }
      const inspectCount = Math.min(numFaces, 8)
      const offsBuf = readSlice(fd, st.size, 12, inspectCount * 4)
      if (!offsBuf || offsBuf.length < 4) {
        inspectCache.set(resolved, null)
        return undefined
      }
      const face0 = parseSingleFace(fd, st.size, offsBuf.readUInt32BE(0))
      if (!face0) {
        inspectCache.set(resolved, null)
        return undefined
      }
      faces.push(face0)
      for (let i = 1; i < inspectCount; i++) {
        const f = parseSingleFace(fd, st.size, offsBuf.readUInt32BE(i * 4))
        if (f) faces.push(f)
      }
    } else {
      const single = parseSingleFace(fd, st.size, 0)
      if (!single) {
        inspectCache.set(resolved, null)
        return undefined
      }
      faces.push(single)
    }

    const stemRaw = path.basename(resolved, path.extname(resolved))
    const stemClean = normToken(stemRaw.replace(/[-_ ]?(?:regular|bolditalic|bold|italic|oblique|bd|bi)$/i, ''))
    const fileLooksBold = /(?:[-_ ]bold|timesbd|arialbd|courbd|bolditalic|timesbi|arialbi|courbi)$/i.test(stemRaw)
    const fileLooksItalic = /(?:[-_ ](?:italic|oblique)|timesi|ariali|couri|bolditalic|timesbi|arialbi|courbi)$/i.test(stemRaw)

    const allFamilies = new Set<string>()
    const allSubfamilies = new Set<string>()
    const allFullNames = new Set<string>()
    const allPsNames = new Set<string>()
    for (const f of faces) {
      for (const x of f.families) allFamilies.add(x)
      for (const x of f.subfamilies) allSubfamilies.add(x)
      for (const x of f.fullNames) allFullNames.add(x)
      for (const x of f.postScriptNames) allPsNames.add(x)
    }

    let chosen: { slot: FontSlot; exact: boolean; rank: number; sourceFamily: string; faceIdx: number; face: ParsedFace } | undefined
    faces.forEach((f, idx) => {
      const m = matchFaceToSlot(f, idx === 0 ? stemClean : '')
      if (!m) return
      if (
        !chosen ||
        (m.exact && !chosen.exact) ||
        (m.exact === chosen.exact && (idx === 0) !== (chosen.faceIdx === 0) && idx === 0) ||
        (m.exact === chosen.exact && m.rank < chosen.rank)
      ) {
        chosen = { ...m, faceIdx: idx, face: f }
      }
    })

    const refFace = chosen?.face ?? faces[0]!
    const bold = refFace.bold || (!refFace.subfamilies.length && fileLooksBold)
    const italic = refFace.italic || (!refFace.subfamilies.length && fileLooksItalic)

    const info: FontInspection = {
      file: resolved,
      format: isCollection ? 'ttc' : faces[0]!.format,
      isCollection,
      numFaces,
      families: [...allFamilies],
      subfamilies: [...allSubfamilies],
      fullNames: [...allFullNames],
      postScriptNames: [...allPsNames],
      bold,
      italic,
      plainWeight: refFace.plainWeight,
      ...(chosen
        ? {
            slot: chosen.slot,
            exact: chosen.exact,
            sourceFamily: chosen.sourceFamily,
            primaryFace: chosen.faceIdx === 0,
          }
        : {}),
    }
    inspectCache.set(resolved, info)
    return info
  } catch {
    inspectCache.set(resolved, null)
    return undefined
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd)
      } catch {
        /* 忽略关闭异常 */
      }
    }
  }
}

/** 跨平台标准字体目录（按平台与常见办公/TeX路径排列）。 */
export function defaultSystemFontDirs(): string[] {
  const home = os.homedir()
  const windir = process.env.WINDIR || 'C:\\Windows'
  const localAppData = process.env.LOCALAPPDATA
  const dirs = [
    // Windows & WSL
    path.join(windir, 'Fonts'),
    ...(localAppData ? [path.join(localAppData, 'Microsoft', 'Windows', 'Fonts')] : []),
    '/mnt/c/Windows/Fonts',
    // macOS
    '/System/Library/Fonts/Supplemental',
    '/System/Library/Fonts',
    '/Library/Fonts',
    path.join(home, 'Library', 'Fonts'),
    '/Applications/Microsoft Word.app/Contents/Resources/DFonts',
    // Linux & TeX / WPS
    '/usr/local/share/fonts',
    path.join(home, '.local', 'share', 'fonts'),
    path.join(home, '.fonts'),
    '/usr/share/fonts/wps-office',
    '/opt/kingsoft/wps-office/office6/fonts',
    path.join(home, 'texmf', 'fonts'),
    '/usr/share/texmf/fonts/opentype',
    '/usr/share/texlive/texmf-dist/fonts/opentype',
    '/usr/share/fonts/truetype',
    '/usr/share/fonts/opentype',
  ]
  return [...new Set(dirs.filter(Boolean))]
}

const SKIP_SCAN_DIRS = new Set(['node_modules', '.git', '.nlfm', 'dist', 'lib', '.vitest-cache', '__pycache__'])

function collectFontFilesInDir(rootDir: string, maxDepth: number, into: string[], seenDirs: Set<string>): void {
  if (!rootDir) return
  let realDir: string
  try {
    const st = fs.statSync(rootDir)
    if (!st.isDirectory()) return
    realDir = fs.realpathSync(rootDir)
  } catch {
    return
  }
  if (seenDirs.has(realDir)) return
  seenDirs.add(realDir)

  const walk = (dir: string, depth: number) => {
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const en of entries) {
      if (en.name.startsWith('.') && depth > 0) continue
      const full = path.join(dir, en.name)
      if (en.isFile() || en.isSymbolicLink()) {
        if (SUPPORTED_FONT_EXT.test(en.name)) into.push(full)
      } else if (en.isDirectory() && depth < maxDepth && !SKIP_SCAN_DIRS.has(en.name)) {
        walk(full, depth + 1)
      }
    }
  }
  walk(rootDir, 0)
}

function queryFcListFiles(): string[] {
  try {
    const txt = execFileSync('fc-list', ['--format', '%{file}\t%{index}\t%{family}\t%{style}\n'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const out: string[] = []
    const seen = new Set<string>()
    for (const line of txt.split('\n')) {
      const file = line.split('\t')[0]?.trim()
      if (!file || !SUPPORTED_FONT_EXT.test(file) || seen.has(file)) continue
      seen.add(file)
      out.push(file)
    }
    return out
  } catch {
    return []
  }
}

interface Candidate {
  info: FontInspection
  slot: FontSlot
  exact: boolean
  tier: number
  order: number
}

function compareCandidates(a: Candidate, b: Candidate): number {
  if (a.exact !== b.exact) return a.exact ? -1 : 1
  if (a.info.plainWeight !== b.info.plainWeight) return a.info.plainWeight ? -1 : 1
  const aPrimary = a.info.primaryFace !== false
  const bPrimary = b.info.primaryFace !== false
  if (aPrimary !== bPrimary) return aPrimary ? -1 : 1
  if (a.tier !== b.tier) return a.tier - b.tier
  return a.order - b.order
}

/**
 * 跨平台自动扫描本机可用字库并构建引擎字体表。
 * 同一槽位始终 exact: true（传统精确字库）优先于 exact: false（开源兼容替代字库）。
 */
export function discoverLocalFonts(opts?: DiscoverFontsOptions): DiscoveredFonts {
  const explicitDir = (opts?.explicitDir !== undefined ? opts.explicitDir : process.env.NLFM_FONTS) || ''
  const stixEnv = process.env.NLFM_STIX_MATH || ''

  const seenFiles = new Set<string>()
  const seenDirs = new Set<string>()
  const candidatesBySlot = new Map<FontSlot, Candidate[]>()
  let orderSeq = 0

  const addFile = (filePath: string, tier: number, forcedSlot?: FontSlot) => {
    if (!filePath) return
    let key: string
    try {
      key = path.resolve(filePath)
    } catch {
      return
    }
    if (seenFiles.has(key)) return
    seenFiles.add(key)
    const info = inspectFontFile(key)
    if (!info) return
    const slot = forcedSlot ?? info.slot
    if (!slot) return
    const exact = forcedSlot ? true : Boolean(info.exact)
    const list = candidatesBySlot.get(slot) ?? []
    list.push({
      info: forcedSlot && !info.slot ? { ...info, slot: forcedSlot, exact: true, sourceFamily: info.families[0] ?? forcedSlot, primaryFace: true } : info,
      slot,
      exact,
      tier,
      order: orderSeq++,
    })
    candidatesBySlot.set(slot, list)
  }

  // 1. explicitDir || NLFM_FONTS
  if (explicitDir) {
    const knownTable = fontTableFromDir(explicitDir)
    for (const [slotName, files] of Object.entries(knownTable)) {
      const slot = slotName as FontSlot
      addFile(files.regular, 0, slot)
      if (files.bold) addFile(files.bold, 0, slot)
      if (files.italic) addFile(files.italic, 0, slot)
      if (files.boldItalic) addFile(files.boldItalic, 0, slot)
    }
    const dirFiles: string[] = []
    collectFontFilesInDir(explicitDir, 4, dirFiles, seenDirs)
    for (const f of dirFiles) addFile(f, 0)
  }

  // 2. NLFM_STIX_MATH（若文件存在，归入 STIX Two Math）
  if (stixEnv && (opts?.systemDirs === undefined || explicitDir !== '')) {
    try {
      if (fs.existsSync(stixEnv)) addFile(stixEnv, 1, 'STIX Two Math')
    } catch {
      /* 忽略不可读路径 */
    }
  }

  // 3. extraFiles 与 extraDirs（缓存路径或子 agent 找到的路径）
  for (const f of opts?.extraFiles ?? []) addFile(f, 2)
  if (opts?.extraDirs?.length) {
    const extraCollected: string[] = []
    for (const d of opts.extraDirs) collectFontFilesInDir(d, 4, extraCollected, seenDirs)
    for (const f of extraCollected) addFile(f, 2)
  }

  // 若全部 8 个槽位都已经拥有 exact: true 的常规字库，跳过全盘系统字体目录与 fc-list 以保证毫秒级返回
  const allExactReady = () =>
    FONT_SLOTS.every((slot) => (candidatesBySlot.get(slot) ?? []).some((c) => c.exact && !c.info.bold && !c.info.italic))

  if (!allExactReady()) {
    // 4. 跨平台标准系统字体目录（递归最多 4 层）
    const sysDirs = opts?.systemDirs ?? defaultSystemFontDirs()
    if (sysDirs.length) {
      const sysFiles: string[] = []
      for (const d of sysDirs) collectFontFilesInDir(d, 4, sysFiles, seenDirs)
      for (const f of sysFiles) addFile(f, 3)
    }

    // 5. fc-list 查询兜底
    if (opts?.useFcList !== false && !allExactReady()) {
      for (const f of queryFcListFiles()) addFile(f, 4)
    }
  }

  const table: FontTable = {}
  const details: Record<string, DiscoveredFontDetail> = {}

  for (const slot of FONT_SLOTS) {
    const list = candidatesBySlot.get(slot)
    if (!list?.length) continue
    const regulars = list.filter((c) => !c.info.bold && !c.info.italic).sort(compareCandidates)
    const fallbackAny = [...list].sort(compareCandidates)
    const pickedRegular = regulars[0] ?? fallbackAny[0]
    if (!pickedRegular) continue

    const targetExact = pickedRegular.exact
    const regFamNorm = normToken(pickedRegular.info.sourceFamily ?? pickedRegular.info.families[0] ?? slot)
    const sameLineage = (c: Candidate) => {
      if (c.exact !== targetExact) return false
      if (targetExact) return true
      const fam = normToken(c.info.sourceFamily ?? c.info.families[0] ?? '')
      return fam === regFamNorm
    }

    const pickVariant = (wantBold: boolean, wantItalic: boolean): string | undefined => {
      const hits = list.filter((c) => c.info.bold === wantBold && c.info.italic === wantItalic && sameLineage(c)).sort(compareCandidates)
      return hits[0]?.info.file
    }

    const bold = pickVariant(true, false)
    const italic = pickVariant(false, true)
    const boldItalic = pickVariant(true, true)
    const sourceFamily = pickedRegular.info.sourceFamily ?? pickedRegular.info.families[0] ?? slot

    const entry: FontFiles = {
      regular: pickedRegular.info.file,
      ...(bold && bold !== pickedRegular.info.file ? { bold } : {}),
      ...(italic && italic !== pickedRegular.info.file ? { italic } : {}),
      ...(boldItalic && boldItalic !== pickedRegular.info.file ? { boldItalic } : {}),
    }
    table[slot] = entry
    details[slot] = {
      ...entry,
      exact: targetExact,
      sourceFamily,
    }
  }

  const missingCore = CORE_FONTS.filter((slot) => !table[slot])
  return { table, details, missingCore }
}

function sfntChecksum(buf: Buffer, offset: number, length: number): number {
  let sum = 0
  const end = Math.min(buf.length, offset + length)
  let p = offset
  for (; p + 4 <= end; p += 4) {
    sum = (sum + buf.readUInt32BE(p)) >>> 0
  }
  if (p < end) {
    let tail = 0
    for (let i = 0; i < 4; i++) {
      tail = ((tail << 8) | (p + i < end ? buf[p + i]! : 0)) >>> 0
    }
    sum = (sum + tail) >>> 0
  }
  return sum >>> 0
}

/**
 * 剥离单字体（.ttf/.otf）cmap 表中与常规汉字（U+3400–U+9FFF）共用同一 glyphId 的康熙部首/中日韩部首补充码位（U+2E80–U+2FDF）。
 * 原因：部分开源字库（如 FandolSong / FandolHei / FandolKai / FandolFang）把 U+2F00 段部首与正字映射到同一个 GID，
 * Chromium/Skia 生成 PDF 子集字体的 ToUnicode 表时会优先取码位更小的 U+2Fxx，导致 PDF 文字层变成康熙部首（复制、检索和交付前核对不过）。
 * 原地清零共享 GID 的部首映射并重算 SFNT 表校验和，文件字节长度不变，也不影响不与正字共享 GID 的独立部首字形。
 */
export function stripDuplicateKangxiCmap(buf: Buffer): Buffer | undefined {
  if (buf.length < 32) return undefined
  const magic = buf.readUInt32BE(0)
  if (!VALID_SFNT_MAGICS.has(magic)) return undefined
  const numTables = buf.readUInt16BE(4)
  if (numTables === 0 || numTables > 256 || 12 + numTables * 16 > buf.length) return undefined

  let cmapDirPos = -1
  let cmapOff = -1
  let cmapLen = 0
  let headDirPos = -1
  let headOff = -1
  let headLen = 0

  for (let i = 0; i < numTables; i++) {
    const pos = 12 + i * 16
    const tag = buf.toString('latin1', pos, pos + 4)
    const off = buf.readUInt32BE(pos + 8)
    const len = buf.readUInt32BE(pos + 12)
    if (off + len > buf.length) return undefined
    if (tag === 'cmap') {
      cmapDirPos = pos
      cmapOff = off
      cmapLen = len
    } else if (tag === 'head') {
      headDirPos = pos
      headOff = off
      headLen = len
    }
  }
  if (cmapOff < 0 || cmapLen < 4) return undefined

  const numSub = buf.readUInt16BE(cmapOff + 2)
  if (cmapOff + 4 + numSub * 8 > buf.length) return undefined

  const subOffsets = new Set<number>()
  for (let i = 0; i < numSub; i++) {
    const rec = cmapOff + 4 + i * 8
    const pid = buf.readUInt16BE(rec)
    if (pid !== 0 && pid !== 3) continue
    const subOff = cmapOff + buf.readUInt32BE(rec + 4)
    if (subOff + 14 <= buf.length) subOffsets.add(subOff)
  }
  if (!subOffsets.size) return undefined

  const hanGids = new Set<number>()
  for (const subOff of subOffsets) {
    const fmt = buf.readUInt16BE(subOff)
    if (fmt === 4) {
      const segCount = buf.readUInt16BE(subOff + 6) >> 1
      const ends = subOff + 14
      const starts = ends + segCount * 2 + 2
      const deltas = starts + segCount * 2
      const ranges = deltas + segCount * 2
      if (ranges + segCount * 2 > buf.length) continue
      for (let s = 0; s < segCount; s++) {
        const end = buf.readUInt16BE(ends + s * 2)
        const start = buf.readUInt16BE(starts + s * 2)
        if (end < 0x3400 || start > 0x9fff) continue
        const delta = buf.readInt16BE(deltas + s * 2)
        const ro = buf.readUInt16BE(ranges + s * 2)
        const lo = Math.max(start, 0x3400)
        const hi = Math.min(end, 0x9fff)
        for (let cp = lo; cp <= hi; cp++) {
          let gid = 0
          if (ro === 0) {
            gid = (cp + delta) & 0xffff
          } else {
            const p = ranges + s * 2 + ro + (cp - start) * 2
            if (p + 2 <= buf.length) {
              const raw = buf.readUInt16BE(p)
              if (raw !== 0) gid = (raw + delta) & 0xffff
            }
          }
          if (gid !== 0) hanGids.add(gid)
        }
      }
    } else if (fmt === 12 && subOff + 16 <= buf.length) {
      const groups = buf.readUInt32BE(subOff + 12)
      if (subOff + 16 + groups * 12 > buf.length) continue
      for (let g = 0; g < groups; g++) {
        const r = subOff + 16 + g * 12
        const start = buf.readUInt32BE(r)
        const end = buf.readUInt32BE(r + 4)
        if (end < 0x3400 || start > 0x9fff) continue
        const baseGid = buf.readUInt32BE(r + 8)
        const lo = Math.max(start, 0x3400)
        const hi = Math.min(end, 0x9fff)
        for (let cp = lo; cp <= hi; cp++) {
          const gid = baseGid + (cp - start)
          if (gid !== 0) hanGids.add(gid)
        }
      }
    }
  }
  if (!hanGids.size) return undefined

  let out: Buffer | undefined
  const ensureCopy = () => {
    if (!out) out = Buffer.from(buf)
    return out
  }

  for (const subOff of subOffsets) {
    const fmt = buf.readUInt16BE(subOff)
    if (fmt === 4) {
      const segCount = buf.readUInt16BE(subOff + 6) >> 1
      const ends = subOff + 14
      const starts = ends + segCount * 2 + 2
      const deltas = starts + segCount * 2
      const ranges = deltas + segCount * 2
      if (ranges + segCount * 2 > buf.length) continue
      for (let s = 0; s < segCount; s++) {
        const end = buf.readUInt16BE(ends + s * 2)
        const start = buf.readUInt16BE(starts + s * 2)
        if (end < 0x2e80 || start > 0x2fdf) continue
        const delta = buf.readInt16BE(deltas + s * 2)
        const ro = buf.readUInt16BE(ranges + s * 2)
        if (ro !== 0) {
          const lo = Math.max(start, 0x2e80)
          const hi = Math.min(end, 0x2fdf)
          for (let cp = lo; cp <= hi; cp++) {
            const p = ranges + s * 2 + ro + (cp - start) * 2
            if (p + 2 > buf.length) continue
            const raw = (out ?? buf).readUInt16BE(p)
            if (raw === 0) continue
            const gid = (raw + delta) & 0xffff
            if (hanGids.has(gid)) {
              ensureCopy().writeUInt16BE(0, p)
            }
          }
        } else if (start === end && start >= 0x2e80 && start <= 0x2fdf) {
          const gid = (start + delta) & 0xffff
          if (gid !== 0 && hanGids.has(gid)) {
            ensureCopy().writeUInt16BE((0x10000 - start) & 0xffff, deltas + s * 2)
          }
        }
      }
    } else if (fmt === 12 && subOff + 16 <= buf.length) {
      const groups = buf.readUInt32BE(subOff + 12)
      if (subOff + 16 + groups * 12 > buf.length) continue
      for (let g = 0; g < groups; g++) {
        const r = subOff + 16 + g * 12
        let start = (out ?? buf).readUInt32BE(r)
        let end = (out ?? buf).readUInt32BE(r + 4)
        let baseGid = (out ?? buf).readUInt32BE(r + 8)
        if (end < 0x2e80 || start > 0x2fdf || baseGid === 0) continue
        while (start < end && start >= 0x2e80 && start <= 0x2fdf && hanGids.has(baseGid)) {
          start++
          baseGid++
          const dst = ensureCopy()
          dst.writeUInt32BE(start, r)
          dst.writeUInt32BE(baseGid, r + 8)
        }
        while (end > start && end >= 0x2e80 && end <= 0x2fdf && hanGids.has(baseGid + (end - start))) {
          end--
          ensureCopy().writeUInt32BE(end, r + 4)
        }
        if (start === end && start >= 0x2e80 && start <= 0x2fdf && hanGids.has(baseGid)) {
          ensureCopy().writeUInt32BE(0, r + 8)
        }
      }
    }
  }

  if (!out) return undefined

  if (cmapDirPos >= 0) {
    out.writeUInt32BE(sfntChecksum(out, cmapOff, cmapLen), cmapDirPos + 4)
  }
  if (headOff >= 0 && headLen >= 12) {
    out.writeUInt32BE(0, headOff + 8)
    if (headDirPos >= 0) {
      out.writeUInt32BE(sfntChecksum(out, headOff, headLen), headDirPos + 4)
    }
    const total = sfntChecksum(out, 0, out.length)
    out.writeUInt32BE((0xb1b0afba - total) >>> 0, headOff + 8)
  }
  return out
}

const pdfFontCache = new Map<string, string>()
const synthBoldFontCache = new Map<string, string | null>()

interface SfntTable {
  tag: string
  data: Buffer
}

function encodeUtf16BE(str: string): Buffer {
  const buf = Buffer.alloc(str.length * 2)
  for (let i = 0; i < str.length; i++) buf.writeUInt16BE(str.charCodeAt(i), i * 2)
  return buf
}

function encodeMacAscii(str: string): Buffer {
  const bytes: number[] = []
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i)
    bytes.push(code >= 0x20 && code <= 0x7e ? code : 0x5f)
  }
  return Buffer.from(bytes)
}

function sanitizePsName(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, '').replace(/-+$/g, '')
  const base = cleaned || 'NlfmFont'
  const maxBase = 63 - SYNTH_BOLD_SUFFIX.length
  return `${base.slice(0, Math.max(1, maxBase))}${SYNTH_BOLD_SUFFIX}`
}

function rebuildNameTableForBold(nameBuf: Buffer, fallbackStem: string): Buffer | undefined {
  if (nameBuf.length < 6) return undefined
  const count = nameBuf.readUInt16BE(2)
  const stringOffset = nameBuf.readUInt16BE(4)
  const maxRecords = Math.min(count, Math.floor((nameBuf.length - 6) / 12))
  if (maxRecords <= 0) return undefined

  interface Rec {
    platformID: number
    encodingID: number
    languageID: number
    nameID: number
    bytes: Buffer
  }
  const recs: Rec[] = []
  let psBase = ''
  let hasPsWin = false
  let hasPsMac = false

  for (let i = 0; i < maxRecords; i++) {
    const p = 6 + i * 12
    const platformID = nameBuf.readUInt16BE(p)
    const encodingID = nameBuf.readUInt16BE(p + 2)
    const languageID = nameBuf.readUInt16BE(p + 4)
    const nameID = nameBuf.readUInt16BE(p + 6)
    const len = nameBuf.readUInt16BE(p + 8)
    const off = nameBuf.readUInt16BE(p + 10)
    const start = stringOffset + off
    if (start < 0 || len < 0 || start + len > nameBuf.length) continue
    const rawSlice = nameBuf.subarray(start, start + len)
    if (nameID === 6 && !psBase) {
      const dec = decodeNameBytes(nameBuf, start, len, platformID, encodingID)
      if (dec) psBase = dec
    }
    if (nameID === 1 && !psBase) {
      const dec = decodeNameBytes(nameBuf, start, len, platformID, encodingID)
      if (dec && /^[A-Za-z0-9\s_-]+$/.test(dec)) psBase = dec
    }
    recs.push({ platformID, encodingID, languageID, nameID, bytes: Buffer.from(rawSlice) })
  }

  const psName = sanitizePsName(psBase || fallbackStem)
  const encodeFor = (platformID: number, encodingID: number, text: string): Buffer | undefined => {
    if (platformID === 0 || platformID === 3) return encodeUtf16BE(text)
    if (platformID === 1 && encodingID === 0) return encodeMacAscii(text)
    return undefined
  }

  for (const r of recs) {
    if (r.nameID === 2 || r.nameID === 17) {
      const enc = encodeFor(r.platformID, r.encodingID, 'Bold')
      if (enc) r.bytes = enc
    } else if (r.nameID === 4) {
      const dec = decodeNameBytes(r.bytes, 0, r.bytes.length, r.platformID, r.encodingID)
      if (dec && !dec.includes('NlfmBold')) {
        const enc = encodeFor(r.platformID, r.encodingID, `${dec} NlfmBold`)
        if (enc) r.bytes = enc
      }
    } else if (r.nameID === 6) {
      const enc = encodeFor(r.platformID, r.encodingID, psName)
      if (enc) r.bytes = enc
      if (r.platformID === 3) hasPsWin = true
      if (r.platformID === 1) hasPsMac = true
    }
  }

  if (!hasPsWin) recs.push({ platformID: 3, encodingID: 1, languageID: 0x0409, nameID: 6, bytes: encodeUtf16BE(psName) })
  if (!hasPsMac) recs.push({ platformID: 1, encodingID: 0, languageID: 0, nameID: 6, bytes: encodeMacAscii(psName) })

  // OpenType name 表要求记录按 (platformID, encodingID, languageID, nameID) 严格升序且去重
  recs.sort(
    (a, b) =>
      a.platformID - b.platformID ||
      a.encodingID - b.encodingID ||
      a.languageID - b.languageID ||
      a.nameID - b.nameID,
  )
  const deduped: Rec[] = []
  for (const r of recs) {
    const prev = deduped.at(-1)
    if (
      prev &&
      prev.platformID === r.platformID &&
      prev.encodingID === r.encodingID &&
      prev.languageID === r.languageID &&
      prev.nameID === r.nameID
    ) {
      deduped[deduped.length - 1] = r
    } else {
      deduped.push(r)
    }
  }

  const headerSize = 6 + deduped.length * 12
  const strChunks: Buffer[] = []
  let strCursor = 0
  const recBuf = Buffer.alloc(headerSize)
  recBuf.writeUInt16BE(0, 0) // format 0
  recBuf.writeUInt16BE(deduped.length, 2)
  recBuf.writeUInt16BE(headerSize, 4)

  deduped.forEach((r, idx) => {
    const p = 6 + idx * 12
    recBuf.writeUInt16BE(r.platformID, p)
    recBuf.writeUInt16BE(r.encodingID, p + 2)
    recBuf.writeUInt16BE(r.languageID, p + 4)
    recBuf.writeUInt16BE(r.nameID, p + 6)
    recBuf.writeUInt16BE(r.bytes.length, p + 8)
    recBuf.writeUInt16BE(strCursor, p + 10)
    strChunks.push(r.bytes)
    strCursor += r.bytes.length
  })

  return Buffer.concat([recBuf, ...strChunks])
}

/**
 * 从单字体 TTF/OTF 或 TTC/OTC 合集的第 0 号字面提取单字体 SFNT，并改写 OS/2、head、name 元数据为 Bold（后缀 -NlfmBold）：
 * - 轮廓与字宽度量表 100% 保持原样，确保排版基线/断行/分页 0 偏差；
 * - 让 Chromium Skia 将其作为原生 Bold 字库嵌入为单一 CID TrueType 子集，彻底消除合成粗体引发的 Type 3 字体爆炸；
 * - 同时剥离共享 GID 的康熙部首码位。
 */
export function buildSyntheticBoldSfnt(buf: Buffer, fallbackStem = 'NlfmFont'): Buffer | undefined {
  if (buf.length < 16) return undefined
  let faceOffset = 0
  if (buf.toString('latin1', 0, 4) === 'ttcf') {
    if (buf.length < 16) return undefined
    const numFonts = buf.readUInt32BE(8)
    if (numFonts < 1 || 12 + 4 > buf.length) return undefined
    faceOffset = buf.readUInt32BE(12)
  }
  if (faceOffset < 0 || faceOffset + 12 > buf.length) return undefined
  const sfntVersion = buf.readUInt32BE(faceOffset)
  if (!VALID_SFNT_MAGICS.has(sfntVersion)) return undefined
  const numTables = buf.readUInt16BE(faceOffset + 4)
  if (numTables === 0 || numTables > 256 || faceOffset + 12 + numTables * 16 > buf.length) return undefined

  const tables: SfntTable[] = []
  let hasHead = false
  let hasOs2 = false
  let hasName = false

  for (let i = 0; i < numTables; i++) {
    const p = faceOffset + 12 + i * 16
    const tag = buf.toString('latin1', p, p + 4)
    const off = buf.readUInt32BE(p + 8)
    const len = buf.readUInt32BE(p + 12)
    if (off + len > buf.length) return undefined
    // 跳过旧数字签名表 DSIG（修改元数据后签名会失效，部分阅读器对失效 DSIG 敏感）
    if (tag === 'DSIG') continue
    const data = Buffer.from(buf.subarray(off, off + len))
    if (tag === 'head') hasHead = true
    else if (tag === 'OS/2') hasOs2 = true
    else if (tag === 'name') hasName = true
    tables.push({ tag, data })
  }
  if (!hasHead || !hasOs2 || !hasName) return undefined

  for (const t of tables) {
    if (t.tag === 'OS/2' && t.data.length >= 64) {
      t.data.writeUInt16BE(700, 4) // usWeightClass = Bold
      const fsSel = t.data.readUInt16BE(62)
      t.data.writeUInt16BE((fsSel & ~0x0040) | 0x0020, 62) // clear REGULAR, set BOLD
    } else if (t.tag === 'head' && t.data.length >= 54) {
      t.data.writeUInt32BE(0, 8) // checkSumAdjustment 清零待重算
      const macStyle = t.data.readUInt16BE(44)
      t.data.writeUInt16BE(macStyle | 0x0001, 44) // set Bold bit
    } else if (t.tag === 'name') {
      const rebuilt = rebuildNameTableForBold(t.data, fallbackStem)
      if (!rebuilt) return undefined
      t.data = rebuilt
    }
  }

  tables.sort((a, b) => (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0))
  const n = tables.length
  const maxPow2 = 1 << Math.floor(Math.log2(n))
  const searchRange = maxPow2 * 16
  const entrySelector = Math.floor(Math.log2(n))
  const rangeShift = n * 16 - searchRange

  const headerLen = 12 + n * 16
  let cursor = headerLen
  const offsets: number[] = []
  for (const t of tables) {
    offsets.push(cursor)
    cursor += (t.data.length + 3) & ~3
  }

  const out = Buffer.alloc(cursor)
  out.writeUInt32BE(sfntVersion, 0)
  out.writeUInt16BE(n, 4)
  out.writeUInt16BE(searchRange, 6)
  out.writeUInt16BE(entrySelector, 8)
  out.writeUInt16BE(rangeShift, 10)

  let headOff = -1
  let headLen = 0
  let headDirPos = -1
  tables.forEach((t, idx) => {
    const dirPos = 12 + idx * 16
    const off = offsets[idx]!
    t.data.copy(out, off)
    const csum = sfntChecksum(out, off, t.data.length)
    out.write(t.tag, dirPos, 4, 'latin1')
    out.writeUInt32BE(csum, dirPos + 4)
    out.writeUInt32BE(off, dirPos + 8)
    out.writeUInt32BE(t.data.length, dirPos + 12)
    if (t.tag === 'head') {
      headOff = off
      headLen = t.data.length
      headDirPos = dirPos
    }
  })

  if (headOff >= 0 && headLen >= 12) {
    out.writeUInt32BE(0, headOff + 8)
    if (headDirPos >= 0) out.writeUInt32BE(sfntChecksum(out, headOff, headLen), headDirPos + 4)
    const total = sfntChecksum(out, 0, out.length)
    out.writeUInt32BE((0xb1b0afba - total) >>> 0, headOff + 8)
  }

  return stripDuplicateKangxiCmap(out) ?? out
}

/**
 * 为缺失独立粗体文件的字体生成并缓存 `-NlfmBold` 单字体 TTF/OTF 副本。
 * 这样 Chromium 打印 PDF 时会将加粗文字嵌入为单一 CID TrueType 子集而非数百个 Type 3 字体。
 */
export function syntheticBoldFontFileForPdf(regularFilePath: string): string | undefined {
  if (!regularFilePath) return undefined
  let realPath: string
  let st: fs.Stats
  try {
    realPath = fs.realpathSync(regularFilePath)
    st = fs.statSync(realPath)
    if (!st.isFile() || st.size < 32) return undefined
  } catch {
    return undefined
  }

  const cacheKey = `bold:${realPath}:${st.size}:${st.mtimeMs}`
  const cached = synthBoldFontCache.get(cacheKey)
  if (cached !== undefined) {
    if (cached && fs.existsSync(cached)) return cached
    if (cached === null) return undefined
  }

  try {
    const raw = fs.readFileSync(realPath)
    const stem = path.basename(realPath, path.extname(realPath))
    const built = buildSyntheticBoldSfnt(raw, stem)
    if (!built) {
      synthBoldFontCache.set(cacheKey, null)
      return undefined
    }
    const isOtf = built.readUInt32BE(0) === 0x4f54544f
    const cacheDir = path.join(os.tmpdir(), `nlfm-bold-fonts-${process.getuid?.() ?? 0}`)
    fs.mkdirSync(cacheDir, { recursive: true })
    const hash = createHash('sha1').update(cacheKey).digest('hex').slice(0, 12)
    const outFile = path.join(cacheDir, `${hash}-${stem}-nlfmbold${isOtf ? '.otf' : '.ttf'}`)
    if (!fs.existsSync(outFile)) {
      const tmpFile = `${outFile}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
      fs.writeFileSync(tmpFile, built, { mode: 0o644 })
      fs.renameSync(tmpFile, outFile)
    }
    synthBoldFontCache.set(cacheKey, outFile)
    return outFile
  } catch {
    synthBoldFontCache.set(cacheKey, null)
    return undefined
  }
}

/** 返回 PDF 渲染时 `font-weight: 700` 应绑定的字库文件：优先原生粗体，缺失时生成 `-NlfmBold` 单字体避免 Type 3 爆炸。 */
export function boldFaceFileForPdf(files: Pick<FontFiles, 'regular' | 'bold'>): string | undefined {
  if (files.bold) return fontFileForPdf(files.bold)
  return syntheticBoldFontFileForPdf(files.regular)
}

/**
 * 返回可供 Chromium 打印 PDF 使用的本地字库路径：
 * 若单字体含共享 GID 的康熙部首码位，则在系统临时目录生成剥离后的干净副本并缓存，消除 PDF 文字层康熙部首问题。
 */
export function fontFileForPdf(filePath: string): string {
  if (!filePath) return filePath
  let realPath: string
  let st: fs.Stats
  try {
    realPath = fs.realpathSync(filePath)
    st = fs.statSync(realPath)
    if (!st.isFile() || st.size < 32) return filePath
  } catch {
    return filePath
  }
  const ext = path.extname(realPath).toLowerCase()
  if (ext === '.ttc' || ext === '.otc') return realPath

  const cacheKey = `${realPath}:${st.size}:${st.mtimeMs}`
  const cached = pdfFontCache.get(cacheKey)
  if (cached && fs.existsSync(cached)) return cached

  try {
    const fd = fs.openSync(realPath, 'r')
    let magic = 0
    try {
      const h4 = Buffer.allocUnsafe(4)
      if (fs.readSync(fd, h4, 0, 4, 0) === 4) magic = h4.readUInt32BE(0)
    } finally {
      fs.closeSync(fd)
    }
    if (!VALID_SFNT_MAGICS.has(magic)) {
      pdfFontCache.set(cacheKey, realPath)
      return realPath
    }
    const cleaned = stripDuplicateKangxiCmap(fs.readFileSync(realPath))
    if (!cleaned) {
      pdfFontCache.set(cacheKey, realPath)
      return realPath
    }
    const cacheDir = path.join(os.tmpdir(), `nlfm-clean-fonts-${process.getuid?.() ?? 0}`)
    fs.mkdirSync(cacheDir, { recursive: true })
    const hash = createHash('sha1').update(cacheKey).digest('hex').slice(0, 12)
    const outFile = path.join(cacheDir, `${hash}-${path.basename(realPath)}`)
    if (!fs.existsSync(outFile)) {
      const tmpFile = `${outFile}.tmp-${process.pid}`
      fs.writeFileSync(tmpFile, cleaned, { mode: 0o644 })
      fs.renameSync(tmpFile, outFile)
    }
    pdfFontCache.set(cacheKey, outFile)
    return outFile
  } catch {
    return realPath
  }
}

/**
 * 将 FontTable 物化到一个标准字体目录（POSIX 优先符号链接，Windows 和权限不足时复制文件；对含共享 GID 康熙部首的单字体自动写入剥离后的副本），
 * 使用 KNOWN 标准文件名并保留原文件扩展名（.ttc/.ttf/.otf），保证 fontTableFromDir(targetDir) 可完整读回。
 */
export function stageFontDir(table: FontTable, targetDir: string): string {
  const outDir = path.resolve(targetDir)
  fs.mkdirSync(outDir, { recursive: true })

  const normExt = (filePath: string): '.ttc' | '.ttf' | '.otf' => {
    const ext = path.extname(filePath).toLowerCase()
    if (ext === '.ttc' || ext === '.otc') return '.ttc'
    if (ext === '.otf') return '.otf'
    return '.ttf'
  }

  const linkOne = (stem: string, srcFile: string | undefined) => {
    for (const ext of ['.ttc', '.ttf', '.otf']) {
      const old = path.join(outDir, `${stem}${ext}`)
      try {
        if (fs.lstatSync(old)) fs.rmSync(old, { force: true })
      } catch {
        /* 不存在忽略 */
      }
    }
    if (!srcFile) return
    let realSrc = path.resolve(srcFile)
    try {
      realSrc = fs.realpathSync(srcFile)
    } catch {
      if (!fs.existsSync(realSrc)) return
    }
    const ext = normExt(realSrc)
    const dest = path.join(outDir, `${stem}${ext}`)
    if (path.resolve(dest) === path.resolve(realSrc)) return
    if (ext !== '.ttc') {
      try {
        const cleaned = stripDuplicateKangxiCmap(fs.readFileSync(realSrc))
        if (cleaned) {
          fs.writeFileSync(dest, cleaned, { mode: 0o644 })
          return
        }
      } catch {
        /* 读取失败时退回原文件链接或复制 */
      }
    }
    // Chromium loads fonts from local file:// pages. On Windows it can resolve
    // the source file but rejects the staged symlink, so materialize a real file.
    if (process.platform === 'win32') {
      fs.copyFileSync(realSrc, dest)
      return
    }
    try {
      fs.symlinkSync(realSrc, dest)
    } catch {
      fs.copyFileSync(realSrc, dest)
    }
  }

  for (const slot of FONT_SLOTS) {
    const files = table[slot]
    const stems = STAGE_STEMS[slot]
    if (!files) {
      linkOne(stems.regular, undefined)
      linkOne(stems.bold, undefined)
      linkOne(stems.italic, undefined)
      linkOne(stems.boldItalic, undefined)
      continue
    }
    linkOne(stems.regular, files.regular)
    linkOne(stems.bold, files.bold)
    linkOne(stems.italic, files.italic)
    linkOne(stems.boldItalic, files.boldItalic)
  }

  return outDir
}
