/**
 * 让排版员上网/本地检索学校或期刊的官方格式规范，整理成可读摘要交给用户确认，确认后才允许进入排版或检查（P20 / P22）。
 *
 * 铁律：
 * 1. 搜到的规范在未经用户明确确认前（`confirmed !== true` 且面板/对话未选 `confirm`），绝不静默进 `nlfm_prepare` 开排；
 * 2. 所有条款与来源 URL 必须来自真实检索页面或下载到的官方附件，严禁凭印象编造数值；
 * 3. 按规范化查询词将检索结果及已下载附件缓存到 `~/.dsh/nlfm/search-cache/`，同一所学校/期刊再次检索零 Token 秒回。
 */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve, sep } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import type { Engine } from './engine.ts'
import { combineFormatSpecs, extractSpecFileText } from './inputs.ts'
import type { Ask, SessionState } from './shared.ts'
import type { CompanionFile, Work } from './stages.ts'
import type { FanoutTask } from './workflow.ts'

export const SEARCH_ASK_ID = 'confirm-searched-spec'
export const SPEC_SUPPLEMENT_ASK_ID = 'spec-supplement'

export interface SearchedSource {
  title: string
  url: string
}

export interface SearchedSpecCandidate {
  query: string
  title: string
  organization: string
  sources: SearchedSource[]
  /** 相对于 `<w.dir>/searched-spec/` 的首个已下载官方规范附件名（向后兼容旧调用方）。 */
  downloadedFile?: string
  /** 相对于 `<w.dir>/searched-spec/` 的全部已下载/解包官方配套附件名列表（P22）。 */
  downloadedFiles?: string[]
  /** 是否为针对用户已上传单文件规范补齐缺失外部配套附件的检索（P22）。 */
  supplement?: boolean
  /** 相对于 `<w.dir>/searched-spec/` 的结构化规范全文（`searched-spec.md`）。 */
  specTextFile: string
  /** 面向用户确认的 5–10 条核心格式摘要。 */
  keyRules: string[]
  notes?: string
  confirmed: boolean
  reusedCache?: boolean
  searchedAt: number
}

interface RawSearchOutput {
  found: boolean
  title: string
  organization: string
  sources: { title: string; url: string }[]
  downloadedFile?: string
  downloadedFiles?: string[]
  keyRules: string[]
  specMarkdown: string
  notes?: string
  reason?: string
}

interface CachedSearchEntry {
  version: 1 | 2
  normalizedQuery: string
  title: string
  organization: string
  sources: SearchedSource[]
  keyRules: string[]
  specMarkdown: string
  notes?: string
  downloadedFiles?: string[]
  supplement?: boolean
  cachedAt: number
}

export interface DanglingSpecReport {
  danglingCover: boolean
  coverHint?: string
  danglingDeclarations: string[]
  missingMargins: boolean
  suggestedQuery?: string
  hasDangling: boolean
}

const SEARCH_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000
const SEARCH_SUBDIR = 'searched-spec'
const CANDIDATE_FILE = 'candidate.json'
const SPEC_MD_FILE = 'searched-spec.md'
const COMBINED_SPEC_FILE = 'confirmed-combined-spec.txt'
const INTERNAL_SEARCH_FILES = new Set([CANDIDATE_FILE, SPEC_MD_FILE, COMBINED_SPEC_FILE])
const ALLOWED_DL_EXTS = new Set(['.pdf', '.docx', '.doc', '.txt', '.md', '.html', '.htm'])

const MAX_ZIP_BUNDLE_BYTES = 60 * 1024 * 1024
const MAX_ZIP_FILES = 12
const MAX_ZIP_SINGLE_BYTES = 15 * 1024 * 1024
const MAX_ZIP_TOTAL_BYTES = 30 * 1024 * 1024

function decodeZipEntryName(rawName: Uint8Array, flags: number): string {
  if (flags & 0x800) {
    return new TextDecoder('utf-8').decode(rawName)
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(rawName)
  } catch {
    return new TextDecoder('gb18030').decode(rawName)
  }
}

function hasZip64ExtraField(extra: Uint8Array): boolean {
  let offset = 0
  while (offset + 4 <= extra.length) {
    const headerId = extra[offset]! | (extra[offset + 1]! << 8)
    const dataSize = extra[offset + 2]! | (extra[offset + 3]! << 8)
    if (headerId === 0x0001) return true
    offset += 4 + dataSize
  }
  return false
}

/**
 * 纯 Node 安全解包 `.zip` 规范附件包（不依赖系统 `unzip`，支持 UTF-8 与 GB18030/GBK 中文文件名）。
 * 拦截加密、ZIP64、符号链接、路径穿越与超限压缩炸弹；跳过目录、系统垃圾文件与非白名单后缀。
 */
export async function unpackSafeZipBundle(zipPath: string, outDir: string): Promise<string[]> {
  const st = await stat(zipPath)
  if (!st.isFile()) throw new Error('待解包的ZIP文件不存在')
  if (st.size > MAX_ZIP_BUNDLE_BYTES) {
    throw new Error('ZIP压缩包体积超过60MB安全上限，已拦截')
  }

  const buf = await readFile(zipPath)
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) {
    throw new Error('不是合法的ZIP压缩包（找不到中央目录）')
  }

  const diskEntries = buf.readUInt16LE(eocd + 8)
  const count = buf.readUInt16LE(eocd + 10)
  const cdSize = buf.readUInt32LE(eocd + 12)
  let p = buf.readUInt32LE(eocd + 16)
  if (count === 0xffff || diskEntries === 0xffff || cdSize === 0xffffffff || p === 0xffffffff) {
    throw new Error('不支持ZIP64压缩包格式，已拦截')
  }

  interface PendingEntry {
    baseName: string
    method: number
    csize: number
    usize: number
    local: number
  }

  const eligible: PendingEntry[] = []
  let declaredTotalBytes = 0

  for (let k = 0; k < count; k += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new Error('ZIP中央目录损坏')
    }
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const usize = buf.readUInt32LE(p + 24)
    const nlen = buf.readUInt16LE(p + 28)
    const xlen = buf.readUInt16LE(p + 30)
    const clen = buf.readUInt16LE(p + 32)
    const extAttr = buf.readUInt32LE(p + 38)
    const local = buf.readUInt32LE(p + 42)
    const headerEnd = p + 46 + nlen + xlen + clen
    if (headerEnd > buf.length) {
      throw new Error('ZIP中央目录条目越界')
    }

    const rawName = buf.subarray(p + 46, p + 46 + nlen)
    const extraBuf = buf.subarray(p + 46 + nlen, p + 46 + nlen + xlen)
    p = headerEnd

    if (flags & 1) {
      throw new Error('拒绝解包加密的ZIP条目')
    }
    if (csize === 0xffffffff || usize === 0xffffffff || local === 0xffffffff || hasZip64ExtraField(extraBuf)) {
      throw new Error('不支持ZIP64条目，已拦截')
    }
    const unixModeType = (extAttr >>> 16) & 0o170000
    if (unixModeType === 0o120000) {
      throw new Error('拒绝解包含符号链接的ZIP压缩包')
    }

    const decodedName = decodeZipEntryName(rawName, flags)
    const normPath = decodedName.replace(/\\/g, '/')
    if (normPath.includes('\0') || normPath.startsWith('/') || /^[A-Za-z]:/.test(normPath)) {
      throw new Error(`拒绝不安全的ZIP路径条目：${normPath}`)
    }
    const segments = normPath.split('/')
    if (segments.some((seg) => seg === '..')) {
      throw new Error(`拒绝路径穿越的ZIP条目：${normPath}`)
    }

    if (!normPath || normPath.endsWith('/') || unixModeType === 0o040000) continue
    if (segments.some((seg) => seg === '__MACOSX')) continue

    const rawBase = segments[segments.length - 1]!.trim()
    if (!rawBase) continue
    const lowerBase = rawBase.toLowerCase()
    if (lowerBase === '.ds_store' || lowerBase === 'thumbs.db' || rawBase.startsWith('~$') || rawBase.startsWith('._')) {
      continue
    }

    const ext = extname(rawBase).toLowerCase()
    if (!ALLOWED_DL_EXTS.has(ext)) continue

    if (usize > MAX_ZIP_SINGLE_BYTES) {
      throw new Error(`ZIP单文件「${rawBase}」声明体积超过15MB安全上限，已拦截`)
    }
    declaredTotalBytes += usize
    if (declaredTotalBytes > MAX_ZIP_TOTAL_BYTES) {
      throw new Error('ZIP总解压声明体积超过30MB安全上限，已拦截')
    }

    const cleanBase = rawBase.replace(/[/\\:\0<>|"?*]/g, '_').trim()
    if (!cleanBase || cleanBase === '.' || cleanBase === '..') continue
    eligible.push({ baseName: cleanBase, method, csize, usize, local })
  }

  await mkdir(outDir, { recursive: true })
  const absOutDir = resolve(outDir)
  const existingEntries = await readdir(absOutDir).catch(() => [] as string[])
  const usedNames = new Set<string>(existingEntries)
  const extracted: string[] = []
  let actualTotalBytes = 0

  for (const entry of eligible.slice(0, MAX_ZIP_FILES)) {
    if (entry.local + 30 > buf.length || buf.readUInt32LE(entry.local) !== 0x04034b50) {
      throw new Error(`ZIP本地文件头损坏：${entry.baseName}`)
    }
    const localFlags = buf.readUInt16LE(entry.local + 6)
    if (localFlags & 1) {
      throw new Error(`拒绝解包加密的ZIP条目：${entry.baseName}`)
    }
    const localNlen = buf.readUInt16LE(entry.local + 26)
    const localXlen = buf.readUInt16LE(entry.local + 28)
    const dataStart = entry.local + 30 + localNlen + localXlen
    const dataEnd = dataStart + entry.csize
    if (dataStart < 0 || dataEnd > buf.length) {
      throw new Error(`ZIP条目压缩数据越界：${entry.baseName}`)
    }
    const compData = buf.subarray(dataStart, dataEnd)
    const maxAllowed = Math.min(MAX_ZIP_SINGLE_BYTES, MAX_ZIP_TOTAL_BYTES - actualTotalBytes)
    if (maxAllowed < 0) {
      throw new Error('ZIP总解压体积超过30MB安全上限，已拦截')
    }

    let outBuf: Buffer
    if (entry.method === 0) {
      if (compData.length > maxAllowed) {
        throw new Error(`ZIP条目「${entry.baseName}」解压体积超出安全上限，已拦截`)
      }
      outBuf = Buffer.from(compData)
    } else if (entry.method === 8) {
      try {
        outBuf = inflateRawSync(compData, { maxOutputLength: maxAllowed })
      } catch (err) {
        const code = (err as { code?: string } | undefined)?.code
        if (code === 'ERR_BUFFER_TOO_LARGE' || err instanceof RangeError) {
          throw new Error(`ZIP条目「${entry.baseName}」实际解压体积超出安全上限（防炸弹拦截）`)
        }
        throw err
      }
    } else {
      throw new Error(`ZIP条目「${entry.baseName}」使用了不支持的压缩算法（${entry.method}）`)
    }

    if (outBuf.length > MAX_ZIP_SINGLE_BYTES) {
      throw new Error(`ZIP单文件「${entry.baseName}」解压后超过15MB安全上限，已拦截`)
    }
    actualTotalBytes += outBuf.length
    if (actualTotalBytes > MAX_ZIP_TOTAL_BYTES) {
      throw new Error('ZIP总解压字节超过30MB安全上限，已拦截')
    }

    const ext = extname(entry.baseName)
    const stem = entry.baseName.slice(0, entry.baseName.length - ext.length) || 'attachment'
    let finalName = entry.baseName
    let suffix = 2
    while (usedNames.has(finalName)) {
      finalName = `${stem}-${suffix}${ext}`
      suffix += 1
    }
    const destPath = resolve(absOutDir, finalName)
    if (!destPath.startsWith(`${absOutDir}${sep}`)) {
      throw new Error(`拒绝写入目标目录之外的路径：${finalName}`)
    }
    await writeFile(destPath, outBuf)
    usedNames.add(finalName)
    extracted.push(finalName)
  }

  return extracted
}

const COVER_FORM_GROUPS: readonly RegExp[] = [
  /论文题目|题目名称|学位论文题目/,
  /作者姓名|申请人姓名|研究生姓名|学生姓名/,
  /指导教师|导师姓名/,
  /学科专业|专业名称|专业学位名称|一级学科/,
  /学院名称|所在学院|培养单位|院系名称/,
  /申请学位|学位类别|专业学位类别/,
]

const EXTERNAL_COVER_RES: readonly RegExp[] = [
  /(?:详见|参见|参照|见|按照?)[^。\n；;，,]{0,35}封面(?:格式|模[板版]|式样|样本|样式|WORD版本|Word版本)+/i,
  /(?:采用|使用)[^。\n；;，,]{0,25}封面(?:格式|模[板版]|式样|样本|样式|WORD版本|Word版本)+/i,
  /封面(?:格式|式样|模[板版]|样式)?[^。\n；;]{0,25}(?:见|详见|参见|参照)\s*(?:附件|附表|附录|另附|模板|模版|网站|研究生院)/i,
  /附件\s*\d*\s*[：:、.]?\s*[^\n。；;]{0,24}封面(?:格式|模[板版]|式样|样本|WORD版本|Word版本)+/i,
]

const DECL_TITLE_PAIR_RES: readonly RegExp[] = [
  /《([^《》。；;]{2,80})》/g,
  /「([^「」。；;]{2,80})」/g,
  /“([^“”。；;]{2,80})”/g,
]
const DECL_PLEDGE_BODY_RE =
  /本人郑重声明|本人完全了解|谨此声明|特此声明|本学位论文作者|本人声明所呈交|本人保证|本人授权|兹授权|本人承诺|使用人工智能工具的情况|未使用人工智能|作者完全同意|学校有权保留/
const DIRECT_MARGIN_WORD_RE = /页边距|上边距|下边距|左边距|右边距/
const HEADER_FOOTER_MARGIN_RE =
  /(?:(?:天头|地脚)[^。\n；;]{0,12}\d+(?:\.\d+)?\s*(?:cm|mm|厘米|毫米|磅|pt)|\d+(?:\.\d+)?\s*(?:cm|mm|厘米|毫米|磅|pt)[^。\n；;]{0,12}(?:天头|地脚))/i

function hasExplicitMarginSpec(specText: string): boolean {
  return DIRECT_MARGIN_WORD_RE.test(specText) || HEADER_FOOTER_MARGIN_RE.test(specText)
}

function extractDeclarationTitles(specText: string): string[] {
  const hits: { index: number; title: string }[] = []
  for (const re of DECL_TITLE_PAIR_RES) {
    for (const m of specText.matchAll(re)) {
      const rawInner = m[1] ?? ''
      // 允许 Word 段落提取在长书名号内产生的少量断行/空行（<=3处换行段），排除跨越多段的正文误匹配
      const breakBlocks = (rawInner.match(/(?:\r?\n)+/g) ?? []).length
      if (breakBlocks > 3) continue
      const collapsed = rawInner.replace(/\s+/g, '').trim()
      if (collapsed.length < 2 || collapsed.length > 48) continue
      if (!/(?:声明|授权书|承诺书)$/.test(collapsed)) continue
      hits.push({ index: m.index ?? 0, title: collapsed })
    }
  }
  hits.sort((a, b) => a.index - b.index)
  const deduped: string[] = []
  for (const h of hits) {
    if (!deduped.includes(h.title)) deduped.push(h.title)
  }
  return deduped
}

function cleanStandaloneDeclHeading(compactLine: string): string | undefined {
  if (compactLine.length < 4 || compactLine.length > 48) return undefined
  if (compactLine.startsWith('===')) return undefined
  if (/[。；;，、]/.test(compactLine)) return undefined
  if ((compactLine.match(/[《「“]/g) ?? []).length > 1) return undefined
  if (/(?:附入|装订|详见|参见|参照|下载|依次|须将|应将|须附|应附|包括|包含|如下)/.test(compactLine)) return undefined
  const stripped = compactLine
    .replace(/^(?:附件[一二三四五六七八九十\d]*[：:、.．]?|[一二三四五六七八九十\d]+[、.．]|[（(][一二三四五六七八九十\d]+[)）])/, '')
    .replace(/^[《「“]/, '')
    .replace(/[》」”]?[：:]?$/, '')
  if (stripped.length < 4 || !/(?:声明|授权书|承诺书)$/.test(stripped)) return undefined
  return stripped
}

function declarationCoreOf(title: string): string {
  const withoutOrg = title.replace(/^.*?(?:大学|学院|研究院|研究所|科学院|党校)/, '')
  const withoutThesis = withoutOrg
    .replace(/^(?:研究生|博士生?|硕士生?|本科生?)*(?:学位论文|毕业论文|毕业设计|论文)*(?:[（(][^）)]{1,18}[)）])*/, '')
  if (withoutThesis.length >= 4) return withoutThesis
  if (withoutOrg.length >= 4) return withoutOrg
  return title
}

function matchesDeclHeadingTitle(headingText: string, fullTitle: string, core: string): boolean {
  if (headingText.includes(fullTitle) || headingText.includes(core)) return true
  if (/原创|独创/.test(core) && /(?:原创性?|独创性?)声明$/.test(headingText)) return true
  if (/著作权|版权/.test(core) && /(?:著作权|版权)[^，。；]{0,8}(?:声明|授权书)$/.test(headingText)) return true
  if (/人工智能|AI/i.test(core) && /(?:人工智能|AI)[^，。；]{0,10}(?:声明|承诺书)$/i.test(headingText)) return true
  return false
}

/**
 * 逐份判定某个具体声明/授权书/承诺书在 `specText` 中是否拥有独立标题行及其后 1000 字窗口内的真实声明正文。
 */
export function hasBodyForDeclaration(specText: string, title: string): boolean {
  const normTitle = title.replace(/\s+/g, '').trim()
  if (!normTitle) return false
  const core = declarationCoreOf(normTitle)
  const rawLines = specText.split(/\r?\n/)

  const lineSpans: { start: number; end: number; raw: string; compact: string; declHead?: string }[] = []
  let offset = 0
  for (const raw of rawLines) {
    const start = offset
    const end = offset + raw.length
    const compact = raw.replace(/\s+/g, '').trim()
    lineSpans.push({
      start,
      end,
      raw,
      compact,
      declHead: cleanStandaloneDeclHeading(compact),
    })
    // 计入换行符长度（\n 或 \r\n 在 slice 误差不超过 1 字符，用 indexOf 精确定位更稳）
    offset = end + (specText[end] === '\r' && specText[end + 1] === '\n' ? 2 : 1)
  }

  for (let i = 0; i < lineSpans.length; i += 1) {
    const cur = lineSpans[i]!
    if (!cur.declHead || !matchesDeclHeadingTitle(cur.declHead, normTitle, core)) continue

    let winEnd = Math.min(specText.length, cur.end + 1000)
    for (let j = i + 1; j < lineSpans.length; j += 1) {
      const next = lineSpans[j]!
      if (next.start >= winEnd) break
      if (next.compact.startsWith('===')) {
        winEnd = next.start
        break
      }
      if (next.declHead && !matchesDeclHeadingTitle(next.declHead, normTitle, core)) {
        winEnd = next.start
        break
      }
    }

    const windowText = specText.slice(cur.end, winEnd)
    if (DECL_PLEDGE_BODY_RE.test(windowText)) return true
  }

  return false
}

function countCoverFormFields(specText: string): number {
  const matchedGroups = new Set<number>()
  for (const rawLine of specText.split(/\r?\n/)) {
    const cells = rawLine.includes('|') ? rawLine.split('|') : [rawLine]
    for (const rawCell of cells) {
      const line = rawCell.trim()
      if (!line || line.length > 40 || line.includes('。')) continue
      const hitIndices: number[] = []
      COVER_FORM_GROUPS.forEach((re, idx) => {
        if (re.test(line)) hitIndices.push(idx)
      })
      // 排除正文中把多个封面项用顿号或逗号串成一句的叙述文字，只认独立表单短行
      if (hitIndices.length === 1 || (!/[，、]/.test(line) && hitIndices.length > 0)) {
        for (const idx of hitIndices) matchedGroups.add(idx)
      }
    }
  }
  return matchedGroups.size
}

function extractSuggestedQuery(specText: string, specName?: string): string | undefined {
  const cleanFileStem = specName
    ? basename(specName, extname(specName)).replace(/[_—–-]+/g, ' ').trim()
    : ''
  const head = `${specText.slice(0, 600)}\n${cleanFileStem}`
  const rawSegments = head.split(/[\r\n，。；;：:！!？?《》「」『』【】“”"'｜|]+/)

  const stripNoticePrefix = (s: string) =>
    s
      .trim()
      .replace(/^(?:附件\s*[一二三四五六七八九十\d]*\s*[.、:：]?\s*)/, '')
      .replace(/^(?:关于\s*)?(?:进一步\s*)?(?:做好|印发|发布|修订|公布|执行|试行|规范)+\s*/, '')
      .replace(/^(?:\d{4}\s*[年届级度]\s*(?:春|秋|上|下)?(?:季|半年)?\s*)/, '')
      .trim()

  const badOrg = /^(?:各|本|所在|培养|二级|相关)(?:大学|学院|研究院|研究所)$/

  for (const rawSeg of rawSegments) {
    const seg = stripNoticePrefix(rawSeg)
    if (!seg) continue
    const m = /([\u4e00-\u9fff]{2,16}?(?:大学|学院|研究院|研究所))([\u4e00-\u9fff（）()、/]{0,16}?(?:学位论文|毕业论文)(?:[（(]设计[)）])?(?:撰写规范|格式规范|写作规范|排版规范|基本要求|格式要求)?)/.exec(seg)
    if (m && !badOrg.test(m[1]!)) {
      const org = m[1]!
      const tail = m[2]!.replace(/[（(][^）)]*$/, '')
      const full = `${org}${tail}`
      return /规范|要求/.test(full) ? full : `${full}格式规范`
    }
  }

  let foundOrg: string | undefined
  for (const rawSeg of rawSegments) {
    const seg = stripNoticePrefix(rawSeg)
    const om = /([\u4e00-\u9fff]{2,16}?(?:大学|学院|研究院|研究所))/.exec(seg)
    if (om && !badOrg.test(om[1]!)) {
      foundOrg = om[1]!
      break
    }
  }
  if (!foundOrg) return undefined

  const levelMatch = /((?:博士|硕士|研究生|本科生|本科)(?:、?(?:博士|硕士))?(?:学位论文|毕业论文))/.exec(head)
  const thesisKind = levelMatch?.[1] ?? (/毕业论文/.test(head) ? '毕业论文' : '学位论文')
  return `${foundOrg}${thesisKind}格式规范`
}

/**
 * 纯函数检测用户已上传规范是否引用了未随附的外部配套附件（封面格式模板、声明全文、页边距模板）。
 */
export function detectDanglingSpecReferences(
  specText: string,
  opts?: {
    specName?: string
    hasSampleOrTemplate?: boolean
    hasMarginsInTemplate?: boolean
  },
): DanglingSpecReport {
  let coverHint: string | undefined
  for (const re of EXTERNAL_COVER_RES) {
    const m = re.exec(specText)
    if (m) {
      coverHint = m[0].replace(/\s+/g, ' ').trim().slice(0, 60)
      break
    }
  }
  const coverFieldsCount = countCoverFormFields(specText)
  const danglingCover = Boolean(coverHint) && coverFieldsCount < 3

  const mentionedDecls = extractDeclarationTitles(specText)
  const danglingDeclarations = mentionedDecls.filter((title) => !hasBodyForDeclaration(specText, title))

  const hasMarginWords = hasExplicitMarginSpec(specText)
  const missingMargins = !hasMarginWords && !opts?.hasSampleOrTemplate && !opts?.hasMarginsInTemplate

  const suggestedQuery = extractSuggestedQuery(specText, opts?.specName)
  const hasDangling = danglingCover || danglingDeclarations.length > 0

  return {
    danglingCover,
    ...(danglingCover && coverHint ? { coverHint } : {}),
    danglingDeclarations,
    missingMargins,
    ...(suggestedQuery ? { suggestedQuery } : {}),
    hasDangling,
  }
}

export function buildSpecSupplementAsk(specName: string | undefined, report: DanglingSpecReport): Ask {
  const missingParts: string[] = []
  if (report.danglingCover) missingParts.push('封面格式模板')
  if (report.danglingDeclarations.length > 0) {
    const shown = report.danglingDeclarations.slice(0, 3).map((d) => `《${d}》`).join('、')
    missingParts.push(
      report.danglingDeclarations.length > 3
        ? `${shown}等${report.danglingDeclarations.length}份声明全文`
        : `${shown}全文`,
    )
  }
  const missingText = missingParts.join('、') || '外部配套附件'
  const specLabel = specName ? `《${specName}》` : '已上传的格式规范'
  const marginNote = report.missingMargins ? '，且规范正文未写明页边距数值' : ''
  return {
    id: SPEC_SUPPLEMENT_ASK_ID,
    title: `规范提到了未随附的配套文件（${missingText}），需要补齐吗？`,
    detail: `${specLabel}把${missingText}指向了外部附件${marginNote}。先直接排时封面暂按通用版式排，声明页不会凭空编造正文；你也可以让排版员联网搜齐配套模板或自己补传附件。`,
    options: [
      { id: 'keep', label: '先按现有规范排（稍后我自己补）' },
      { id: 'search', label: '帮我联网搜齐配套模板' },
      { id: 'upload', label: '我自己补传配套附件' },
    ],
  }
}

export function normalizeSearchQuery(q: string): string {
  return q
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[《》「」『』【】]/g, '')
    .toLowerCase()
}

function searchCacheStemOf(query: string, supplement?: boolean): string {
  const norm = normalizeSearchQuery(query)
  const prefix = supplement ? 'sup:' : ''
  return createHash('sha256').update(`search-v1:${prefix}${norm}`).digest('hex')
}

function searchCachePathsOf(cacheRoot: string, query: string, supplement?: boolean): { jsonFile: string; filesDir: string } {
  const sha = searchCacheStemOf(query, supplement)
  return {
    jsonFile: join(cacheRoot, `${sha}.json`),
    filesDir: join(cacheRoot, `${sha}.files`),
  }
}

export function buildSearchedSpecAsk(c: SearchedSpecCandidate): Ask {
  const srcText = c.sources
    .slice(0, 3)
    .map((s) => `${s.title}（${s.url}）`)
    .join('；')
  const rulesText = c.keyRules.slice(0, 8).join('；')
  const dlList = c.downloadedFiles?.length ? c.downloadedFiles : c.downloadedFile ? [c.downloadedFile] : []
  const dlText = dlList.length ? `已下载配套附件：共${dlList.length}份（${dlList.join('、')}）` : ''
  const parts = [
    c.organization ? `发布单位：${c.organization}` : '',
    srcText ? `来源：${srcText}` : '',
    dlText,
    rulesText ? `核心要求：${rulesText}` : '',
    c.notes ? `说明：${c.notes}` : '',
    '请核对年份与适用范围；确认无误后点下方「确认用这份规范排」或在对话里回复“确认”。',
  ].filter(Boolean)
  return {
    id: SEARCH_ASK_ID,
    title: c.supplement
      ? `确认补充采用搜到的「${c.title}」配套模板与附件？`
      : `确认采用搜到的「${c.title}」格式规范？`,
    detail: parts.join('。'),
    options: [
      { id: 'confirm', label: '确认用这份规范排' },
      { id: 'upload', label: '不对，我自己上传格式文件' },
    ],
    ...(c.confirmed ? { chosen: 'confirm' } : {}),
  }
}

export async function loadSearchedCandidate(sessionDir: string): Promise<SearchedSpecCandidate | undefined> {
  try {
    const raw = await readFile(join(sessionDir, SEARCH_SUBDIR, CANDIDATE_FILE), 'utf8')
    const parsed = JSON.parse(raw) as SearchedSpecCandidate
    if (!parsed || typeof parsed.title !== 'string' || typeof parsed.specTextFile !== 'string') return undefined
    return parsed
  } catch {
    return undefined
  }
}

export async function markSearchedCandidateConfirmed(sessionDir: string, confirmed: boolean): Promise<SearchedSpecCandidate | undefined> {
  const cur = await loadSearchedCandidate(sessionDir)
  if (!cur) return undefined
  const next: SearchedSpecCandidate = { ...cur, confirmed }
  await writeFile(join(sessionDir, SEARCH_SUBDIR, CANDIDATE_FILE), `${JSON.stringify(next, null, 2)}\n`, 'utf8').catch(() => undefined)
  return next
}

function candidateDownloadedList(candidate: SearchedSpecCandidate): string[] {
  const raw = [
    ...(Array.isArray(candidate.downloadedFiles) ? candidate.downloadedFiles : []),
    ...(candidate.downloadedFile ? [candidate.downloadedFile] : []),
  ]
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const base = basename(String(item ?? '').trim())
    if (!base || seen.has(base)) continue
    seen.add(base)
    out.push(base)
  }
  return out
}

function pickBestSampleFromFiles(files: readonly CompanionFile[]): CompanionFile | undefined {
  const wordPreferred = files.find(
    (f) => /\.(docx|doc)$/i.test(f.name) && /模板|模版|template|撰写|全文/i.test(f.name),
  )
  if (wordPreferred) return wordPreferred
  return files.find((f) => /\.(docx|doc|pdf)$/i.test(f.name))
}

async function combineReadableSpecs(
  e: Engine,
  outPath: string,
  entries: readonly { path: string; name: string; label: string }[],
): Promise<{ path: string; name: string }> {
  try {
    return await combineFormatSpecs(e, outPath, entries)
  } catch {
    const readable: { path: string; name: string; label: string }[] = []
    for (const entry of entries) {
      try {
        await extractSpecFileText(e, entry.path)
        readable.push(entry)
      } catch {
        /* 某个二进制或扫描件附件无法抽文本时跳过文本拼接，原件仍保留在 companionFiles */
      }
    }
    if (!readable.length) throw new Error('检索到的规范与配套附件无法读取文本')
    return combineFormatSpecs(e, outPath, readable)
  }
}

/**
 * 读取当前会话的已搜索规范状态：
 * - `none`：本会话没有搜过规范；
 * - `pending`：已搜出候选规范，正在等用户确认（硬门禁拦截 `nlfm_prepare`）；
 * - `rejected`：用户明确选了“不对，我自己上传格式文件”；
 * - `confirmed`：用户已在面板或对话确认，返回可直接传给 `prepare` / `draftFormat` 的规范文件路径、配套原件列表与样本路径。
 */
export async function resolveSearchedSpecForPrepare(
  e: Engine,
  sessionDir: string,
  state: SessionState,
  opts?: { baseSpec?: { path: string; name: string } },
): Promise<{
  status: 'none' | 'pending' | 'rejected' | 'confirmed'
  candidate?: SearchedSpecCandidate
  spec?: string
  specName?: string
  sample?: string
  sampleName?: string
  sameAllowed?: boolean
  companionFiles?: CompanionFile[]
}> {
  const candidate = await loadSearchedCandidate(sessionDir)
  if (!candidate) return { status: 'none' }
  const ask = state.asks.find((a) => a.id === SEARCH_ASK_ID)
  if (ask?.chosen === 'upload') return { status: 'rejected', candidate }
  const isConfirmed = candidate.confirmed === true || ask?.chosen === 'confirm'
  if (!isConfirmed) return { status: 'pending', candidate }

  if (!candidate.confirmed) {
    await markSearchedCandidateConfirmed(sessionDir, true)
  }

  const baseDir = join(sessionDir, SEARCH_SUBDIR)
  const mdPath = join(baseDir, basename(candidate.specTextFile))
  const dlNames = candidateDownloadedList(candidate)
  const existingDls: CompanionFile[] = []
  for (const name of dlNames) {
    const p = join(baseDir, name)
    if ((await stat(p).catch(() => undefined))?.isFile()) {
      existingDls.push({ path: p, name })
    }
  }

  const dlCompanions = existingDls.filter((f) => /\.(pdf|docx|doc)$/i.test(f.path))
  const chosenSample = pickBestSampleFromFiles(dlCompanions)

  const allCompanions: CompanionFile[] = []
  const pushCompanion = (f: CompanionFile) => {
    if (!/\.(pdf|docx|doc)$/i.test(f.path)) return
    const abs = resolve(f.path)
    if (!allCompanions.some((x) => resolve(x.path) === abs)) {
      allCompanions.push(f)
    }
  }

  if (candidate.supplement && opts?.baseSpec && (await stat(opts.baseSpec.path).catch(() => undefined))?.isFile()) {
    pushCompanion({ path: opts.baseSpec.path, name: opts.baseSpec.name })
    for (const f of dlCompanions) pushCompanion(f)
    const combineInputs = [
      { path: opts.baseSpec.path, name: opts.baseSpec.name, label: '用户上传的学校格式规范' },
      { path: mdPath, name: `${candidate.title}（检索整理条款）`, label: '检索补齐的官方规范条款' },
      ...existingDls.map((f) => ({ path: f.path, name: f.name, label: '检索下载的官方配套附件' })),
    ]
    const combined = await combineReadableSpecs(e, join(baseDir, COMBINED_SPEC_FILE), combineInputs)
    return {
      status: 'confirmed',
      candidate,
      spec: combined.path,
      specName: `${opts.baseSpec.name}（含检索补齐：${candidate.title}）`,
      ...(chosenSample ? { sample: chosenSample.path, sampleName: chosenSample.name } : {}),
      ...(allCompanions.length ? { companionFiles: allCompanions } : {}),
      sameAllowed: true,
    }
  }

  for (const f of dlCompanions) pushCompanion(f)

  if (existingDls.length > 0) {
    const combineInputs = [
      { path: mdPath, name: `${candidate.title}（检索整理条款）`, label: '检索到的官方规范条款' },
      ...existingDls.map((f) => ({ path: f.path, name: f.name, label: '检索下载的官方规范原件' })),
    ]
    const combined = await combineReadableSpecs(e, join(baseDir, COMBINED_SPEC_FILE), combineInputs)
    return {
      status: 'confirmed',
      candidate,
      spec: combined.path,
      specName: candidate.title,
      ...(chosenSample ? { sample: chosenSample.path, sampleName: chosenSample.name } : {}),
      ...(allCompanions.length ? { companionFiles: allCompanions } : {}),
      sameAllowed: true,
    }
  }

  return {
    status: 'confirmed',
    candidate,
    spec: mdPath,
    specName: candidate.title,
  }
}

function applySearchAskToState(w: Work, candidate: SearchedSpecCandidate): void {
  const cur = w.state.get()
  const ask = buildSearchedSpecAsk(candidate)
  const others = cur.asks
    .filter((a) => a.id !== SEARCH_ASK_ID)
    .map((a) =>
      candidate.supplement && a.id === SPEC_SUPPLEMENT_ASK_ID
        ? { ...a, outcome: { status: 'succeeded' as const, message: '已搜到配套模板，请确认下方候选', at: Date.now() } }
        : a,
    )
  w.state.apply({
    op: 'set',
    fields: {
      asks: [ask, ...others],
      error: null,
    },
  })
}

const SEARCH_PROMPT_PREFIX = [
  '任务：检索目标高校学位论文或学术期刊的最新官方格式规范（撰写规范 / 排版要求 / 投稿体例）及全部公开配套模板附件，提取真实可核查的格式条款与官方来源链接，供用户确认后用于排版。',
  '硬约束：',
  '1. 优先使用 `web_search` 搜索目标学校研究生院/教务处（`.edu.cn`）或期刊官网发布的学位论文撰写规范、投稿体例通知页，再用 `web_fetch` 抓取最权威页面的完整正文与附件链接清单。若官网页面因校方防火墙直连超时，可改用公开只读镜像 `https://r.jina.ai/<官方完整URL>` 读取通知正文与附件链接。',
  '2. 高校学位论文通知页常以“多附件”或 `.zip` 压缩包形式发布整套配套文件（例如：格式规范正文 + 封面格式Word版或ZIP压缩包 + 原创性声明/著作权使用授权书/人工智能声明 + 学位论文Word模板）。遇到公开可下载的配套附件（`.pdf` / `.docx` / `.doc` / `.zip`），用 `curl -fL --connect-timeout 6 --max-time 15` 下载到指定保存目录（使用清晰的英文短文件名，如 `spec.doc`、`cover.zip`、`decl-1.doc`、`template.docx`，最多下载6个包或文件；严禁把探路临时网页存进该目录），并把成功下载的文件名填入 `downloadedFiles` 数组。若遇境外防火墙丢包、连接超时或 403 拦截（6秒快败），绝不死等或反复重试下载，直接保留已抓到的官方通知条款与真实来源 URL，在 `notes` 里注明配套附件受校方网络限制可由用户在浏览器点开来源链接下载补传。',
  '3. **提速铁律**：凡已成功下载进保存目录的 `.docx` / `.doc` / `.pdf` / `.zip` 附件，宿主代码会自动安全解包并提取合并全部正文，**绝对不要自己花工具轮次去解包 ZIP 或用脚本逐字把已下载附件的全文手抄进 `specMarkdown`**！只需把网页通知里的核心格式条款或配套文件说明如实写入 `specMarkdown`（绝不凭印象编造任何字号、行距、页边距数值或虚构 URL），填好 `downloadedFiles` 后立即调用 `structured_output` 提交。',
  '4. 检索完成后立即调用 `structured_output` 提交，工具调用不超过8次，不要浏览本地项目仓库。',
].join('\n')

const WAF_OR_ERROR_PAGE_RE =
  /403\s+Forbidden|404\s+Not\s+Found|502\s+Bad\s+Gateway|503\s+Service\s+Unavailable|504\s+Gateway\s+Time-out|Access\s+Denied|Request\s+Blocked|Web\s+Application\s+Firewall|安全狗|网站防火墙|防火墙拦截|访问被拦截|禁止访问|页面不存在|未找到页面/i

async function isValidDownloadedAttachment(filePath: string, ext: string): Promise<boolean> {
  const buf = await readFile(filePath).catch(() => undefined)
  if (!buf || buf.length === 0) return false

  if (ext === '.pdf') {
    return buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-'
  }
  if (ext === '.docx') {
    return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04
  }

  const isOle2 = buf.length >= 8 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0
  const isZip = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04
  const isRtf = buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '{\\rtf'
  if (ext === '.doc' && (isOle2 || isZip || isRtf)) {
    return true
  }

  const headStr = buf.subarray(0, Math.min(buf.length, 8192)).toString('utf8')
  const trimmedStart = headStr.trimStart()
  const looksLikeHtml = /^(?:<!doctype\s+html|<html\b)/i.test(trimmedStart)
  if ((looksLikeHtml || (ext === '.doc' && buf.length < 1024)) && WAF_OR_ERROR_PAGE_RE.test(headStr)) {
    return false
  }
  if ((ext === '.html' || ext === '.htm') && WAF_OR_ERROR_PAGE_RE.test(headStr)) {
    return false
  }
  return true
}

async function collectAndUnpackDownloadedFiles(outDir: string, raw: RawSearchOutput): Promise<string[]> {
  const reportedNames = [
    ...(Array.isArray(raw.downloadedFiles) ? raw.downloadedFiles : []),
    ...(raw.downloadedFile ? [raw.downloadedFile] : []),
  ]
    .map((s) => basename(String(s ?? '').trim()))
    .filter(Boolean)
  const explicitlyReported = new Set(reportedNames)

  const diskEntries = await readdir(outDir, { withFileTypes: true }).catch(() => [])
  const diskFiles = diskEntries
    .filter((d) => {
      if (!d.isFile() || INTERNAL_SEARCH_FILES.has(d.name) || d.name.startsWith('.') || d.name.startsWith('~$')) {
        return false
      }
      const ext = extname(d.name).toLowerCase()
      // 未在 downloadedFiles 显式列出的 .html/.htm 多为子 agent 探路抓网页留下的临时文件（如 acad.html），不自动收入配套附件
      if ((ext === '.html' || ext === '.htm') && !explicitlyReported.has(d.name)) {
        return false
      }
      return true
    })
    .map((d) => d.name)
    .sort()

  const candidateOrder: string[] = []
  for (const name of [...reportedNames, ...diskFiles]) {
    if (!candidateOrder.includes(name) && !INTERNAL_SEARCH_FILES.has(name)) {
      candidateOrder.push(name)
    }
  }

  const finalFiles: string[] = []
  const pushValidated = async (name: string) => {
    if (finalFiles.includes(name) || finalFiles.length >= MAX_ZIP_FILES) return
    const p = join(outDir, name)
    const ext = extname(name).toLowerCase()
    if (!ALLOWED_DL_EXTS.has(ext)) return
    if (await isValidDownloadedAttachment(p, ext)) {
      finalFiles.push(name)
    } else {
      await rm(p, { force: true }).catch(() => undefined)
    }
  }

  for (const name of candidateOrder) {
    if (finalFiles.length >= MAX_ZIP_FILES) break
    const filePath = join(outDir, name)
    if ((await stat(filePath).catch(() => undefined))?.isFile() !== true) continue
    const ext = extname(name).toLowerCase()
    if (ext === '.zip') {
      try {
        const unpacked = await unpackSafeZipBundle(filePath, outDir)
        for (const u of unpacked) {
          await pushValidated(u)
        }
      } catch {
        /* 损坏或不安全的远端压缩包已拦截，跳过该包 */
      } finally {
        await rm(filePath, { force: true }).catch(() => undefined)
      }
    } else if (ALLOWED_DL_EXTS.has(ext)) {
      await pushValidated(name)
    }
  }

  // 顺手清理未纳入 finalFiles 的探路临时网页，保持 searched-spec 目录干净
  for (const d of diskEntries) {
    if (!d.isFile() || INTERNAL_SEARCH_FILES.has(d.name) || finalFiles.includes(d.name)) continue
    const ext = extname(d.name).toLowerCase()
    if (ext === '.html' || ext === '.htm') {
      await rm(join(outDir, d.name), { force: true }).catch(() => undefined)
    }
  }

  return finalFiles
}

export async function searchFormatSpec(
  w: Work,
  options: {
    query: string
    refresh?: boolean
    supplement?: boolean
    missingHints?: string[]
    searchCacheDir?: string
    runWithWebTools?: <T>(fn: () => Promise<T>) => Promise<T>
  },
): Promise<{
  found: boolean
  awaitingConfirmation: boolean
  reusedCache?: boolean
  supplement?: boolean
  title?: string
  organization?: string
  sources?: SearchedSource[]
  downloadedFiles?: string[]
  keyRules?: string[]
  notes?: string
  askId?: string
  message: string
}> {
  const query = options.query.trim()
  if (query.length < 2) {
    throw new Error('请提供要搜索的目标高校或期刊名称（至少2个字）')
  }

  const outDir = join(w.dir, SEARCH_SUBDIR)
  // 若当前会话之前已有检索产物，清理旧附件以免串入新检索
  if ((await stat(join(outDir, CANDIDATE_FILE)).catch(() => undefined))?.isFile()) {
    await rm(outDir, { recursive: true, force: true }).catch(() => undefined)
  }
  await mkdir(outDir, { recursive: true })

  const cachePaths = options.searchCacheDir
    ? searchCachePathsOf(options.searchCacheDir, query, options.supplement)
    : undefined

  // 1. 先查跨会话本地检索缓存（含多附件包完整恢复）
  if (cachePaths && !options.refresh) {
    try {
      const cached = JSON.parse(await readFile(cachePaths.jsonFile, 'utf8')) as CachedSearchEntry
      if (
        (cached?.version === 1 || cached?.version === 2) &&
        cached.title &&
        cached.specMarkdown?.trim().length >= 40 &&
        Array.isArray(cached.sources) &&
        cached.sources.length > 0 &&
        Date.now() - cached.cachedAt < SEARCH_CACHE_TTL_MS
      ) {
        const expectedDls = Array.isArray(cached.downloadedFiles) ? cached.downloadedFiles : []
        const restoredFiles: string[] = []
        for (const rawName of expectedDls) {
          const fn = basename(String(rawName ?? '').trim())
          const ext = extname(fn).toLowerCase()
          if (!fn || !ALLOWED_DL_EXTS.has(ext)) continue
          const src = join(cachePaths.filesDir, fn)
          if ((await stat(src).catch(() => undefined))?.isFile()) {
            await copyFile(src, join(outDir, fn))
            restoredFiles.push(fn)
          }
        }
        if (expectedDls.length > 0 && restoredFiles.length !== expectedDls.length) {
          throw new Error('检索缓存附件不完整，重新联网检索')
        }

        await writeFile(join(outDir, SPEC_MD_FILE), `${cached.specMarkdown.trim()}\n`, 'utf8')
        const isSup = Boolean(options.supplement || cached.supplement)
        const candidate: SearchedSpecCandidate = {
          query,
          title: cached.title,
          organization: cached.organization,
          sources: cached.sources,
          ...(restoredFiles.length ? { downloadedFile: restoredFiles[0]!, downloadedFiles: restoredFiles } : {}),
          ...(isSup ? { supplement: true } : {}),
          specTextFile: SPEC_MD_FILE,
          keyRules: cached.keyRules,
          ...(cached.notes ? { notes: cached.notes } : {}),
          confirmed: false,
          reusedCache: true,
          searchedAt: Date.now(),
        }
        await writeFile(join(outDir, CANDIDATE_FILE), `${JSON.stringify(candidate, null, 2)}\n`, 'utf8')
        applySearchAskToState(w, candidate)
        return {
          found: true,
          awaitingConfirmation: true,
          reusedCache: true,
          ...(isSup ? { supplement: true } : {}),
          title: candidate.title,
          organization: candidate.organization,
          sources: candidate.sources,
          ...(restoredFiles.length ? { downloadedFiles: restoredFiles } : {}),
          keyRules: candidate.keyRules,
          ...(candidate.notes ? { notes: candidate.notes } : {}),
          askId: SEARCH_ASK_ID,
          message: isSup
            ? '已找到配套模板与附件并生成确认项：请把配套文件名称、来源链接和补充内容列给用户确认；用户确认前严禁调用nlfm_prepare或nlfm_loop。'
            : '已找到格式规范并生成确认项：请把规范名称、来源链接和核心格式要求列给用户确认；在用户确认前严禁调用 nlfm_prepare 或 nlfm_loop。',
        }
      }
    } catch { /* 未命中缓存，继续实时检索 */ }
  }

  // 2. 派发单个联网检索子 agent（预算 180 秒，兼容多附件下载及镜像回退）
  const supplementLines = options.supplement
    ? [
        '',
        '本次为【补齐配套模板与外部附件模式】：用户已上传了该校的部分格式规范正文，但其中引用了未随附的外部附件。',
        options.missingHints?.length
          ? `请重点在官网通知页找齐并下载以下缺失配套文件：${options.missingHints.join('；')}。`
          : '请重点在官网通知页找齐并下载配套的封面格式Word模板/ZIP压缩包、声明页全文（原创性声明/著作权授权书等）及学位论文Word模板。',
        '所有 `curl` 下载一律带 `--connect-timeout 6 --max-time 15`；已下载进目录的 `.doc/.docx/.pdf/.zip` 原件会由宿主代码自动解包并提取全文，请填入 `downloadedFiles` 后立即调用 `structured_output` 提交，切勿自己花轮次解包或把已下载附件的全文逐字手抄进 `specMarkdown`（若附件受校方网络限制超时或403，直接提交已获通知条款与真实附件链接并在 `notes` 说明即可）。',
      ]
    : []

  const task: FanoutTask = {
    id: 'search-spec',
    label: `${options.supplement ? '补齐配套' : '检索规范'}·${query.slice(0, 18)}`,
    prompt: [
      SEARCH_PROMPT_PREFIX,
      '',
      `附件保存目录（下载的官方规范、封面模板、声明文件、ZIP包均保存在此目录）：${resolve(outDir)}`,
      `用户要找的格式规范：「${query}」`,
      ...supplementLines,
    ].join('\n'),
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        found: { type: 'boolean' },
        title: { type: 'string' },
        organization: { type: 'string' },
        sources: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string' },
              url: { type: 'string' },
            },
            required: ['title', 'url'],
          },
        },
        downloadedFile: { type: 'string' },
        downloadedFiles: { type: 'array', items: { type: 'string' } },
        keyRules: { type: 'array', items: { type: 'string' } },
        specMarkdown: { type: 'string' },
        notes: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['found', 'title', 'organization', 'sources', 'keyRules', 'specMarkdown'],
    },
  }

  const execFanout = () => w.fanout.run('format', [task], undefined, { budgetMs: 180_000 })
  const fan = options.runWithWebTools ? await options.runWithWebTools(execFanout) : await execFanout()
  const raw = fan.results[0] as RawSearchOutput | null | undefined

  if (!raw || !raw.found || !raw.specMarkdown || raw.specMarkdown.trim().length < 40) {
    const isSandboxBlocked = fan.stopReason === 'env_blocked' || /workflow runtime cannot enforce/i.test(fan.fatalError ?? fan.error ?? '')
    const why = isSandboxBlocked
      ? `当前权限模式不支持启动工作流子代理（${fan.fatalError ?? fan.error ?? '请切换到「完全权限」后重试'}）`
      : raw?.reason?.trim() ||
        (fan.fatalError ? `子代理执行受阻（${fan.fatalError}）` : fan.stopReason === 'timeout' ? '联网检索超时' : '未能从公开网页找到足够具体的官方格式条款')
    // P2-3：将 spec-supplement 异步搜索动作回写为 failed，避免卡片留在绿色“已定”
    if (options.supplement) {
      const curAsk = w.state.get().asks.find((a) => a.id === SPEC_SUPPLEMENT_ASK_ID)
      if (curAsk) {
        const { chosen: _c, ...restAsk } = curAsk
        w.state.apply({
          op: 'ask',
          ask: { ...restAsk, outcome: { status: 'failed', message: why, at: Date.now() } },
        })
      }
    }
    return {
      found: false,
      awaitingConfirmation: false,
      message: isSandboxBlocked
        ? `未能启动联网检索（${why}）。请先在左下角权限选择器切换为「完全权限」后重试，或直接上传配套格式文件。`
        : `没能自动搜到「${query}」的完整官方格式规范（${why}）。请让用户直接上传学校或期刊的格式规范文件（支持docx、doc、pdf、txt、md、html）或一篇已通过的范文。`,
    }
  }

  const validSources = (raw.sources ?? [])
    .filter((s) => typeof s?.url === 'string' && /^https?:\/\/\S+/i.test(s.url.trim()))
    .map((s) => ({ title: (s.title || s.url).trim(), url: s.url.trim() }))

  if (!validSources.length) {
    if (options.supplement) {
      const curAsk = w.state.get().asks.find((a) => a.id === SPEC_SUPPLEMENT_ASK_ID)
      if (curAsk) {
        const { chosen: _c, ...restAsk } = curAsk
        w.state.apply({
          op: 'ask',
          ask: { ...restAsk, outcome: { status: 'failed', message: '未取得可核查的官方来源链接，请重试或直接上传附件', at: Date.now() } },
        })
      }
    }
    return {
      found: false,
      awaitingConfirmation: false,
      message: `检索「${query}」时未取得可核查的来源链接，为免用错规范，请让用户上传学校或期刊的官方格式规范文件（docx、doc、pdf、txt、md、html）。`,
    }
  }

  const safeDlFiles = await collectAndUnpackDownloadedFiles(outDir, raw)

  const headerLines = [
    `# ${raw.title.trim()}`,
    raw.organization?.trim() ? `发布单位：${raw.organization.trim()}` : '',
    `来源链接：${validSources.map((s) => `${s.title} (${s.url})`).join('；')}`,
    raw.notes?.trim() ? `适用说明：${raw.notes.trim()}` : '',
    '',
    raw.specMarkdown.trim(),
  ].filter((x, idx) => idx === 4 || Boolean(x))
  const fullSpecMarkdown = `${headerLines.join('\n')}\n`
  await writeFile(join(outDir, SPEC_MD_FILE), fullSpecMarkdown, 'utf8')

  const keyRules = (raw.keyRules ?? []).map((r) => r.trim()).filter(Boolean).slice(0, 10)
  const candidate: SearchedSpecCandidate = {
    query,
    title: raw.title.trim(),
    organization: (raw.organization ?? '').trim(),
    sources: validSources,
    ...(safeDlFiles.length ? { downloadedFile: safeDlFiles[0]!, downloadedFiles: safeDlFiles } : {}),
    ...(options.supplement ? { supplement: true } : {}),
    specTextFile: SPEC_MD_FILE,
    keyRules,
    ...(raw.notes?.trim() ? { notes: raw.notes.trim() } : {}),
    confirmed: false,
    searchedAt: Date.now(),
  }
  await writeFile(join(outDir, CANDIDATE_FILE), `${JSON.stringify(candidate, null, 2)}\n`, 'utf8')

  if (cachePaths) {
    try {
      await mkdir(join(cachePaths.jsonFile, '..'), { recursive: true })
      if (safeDlFiles.length > 0) {
        await rm(cachePaths.filesDir, { recursive: true, force: true }).catch(() => undefined)
        await mkdir(cachePaths.filesDir, { recursive: true })
        for (const fn of safeDlFiles) {
          await copyFile(join(outDir, fn), join(cachePaths.filesDir, fn))
        }
      }
      const entry: CachedSearchEntry = {
        version: 2,
        normalizedQuery: normalizeSearchQuery(query),
        title: candidate.title,
        organization: candidate.organization,
        sources: candidate.sources,
        keyRules: candidate.keyRules,
        specMarkdown: fullSpecMarkdown,
        ...(candidate.notes ? { notes: candidate.notes } : {}),
        ...(safeDlFiles.length ? { downloadedFiles: safeDlFiles } : {}),
        ...(options.supplement ? { supplement: true } : {}),
        cachedAt: Date.now(),
      }
      await writeFile(cachePaths.jsonFile, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 })
    } catch {
      /* 写本地检索缓存失败不影响本次返回 */
    }
  }

  applySearchAskToState(w, candidate)
  return {
    found: true,
    awaitingConfirmation: true,
    ...(options.supplement ? { supplement: true } : {}),
    title: candidate.title,
    organization: candidate.organization,
    sources: candidate.sources,
    ...(safeDlFiles.length ? { downloadedFiles: safeDlFiles } : {}),
    keyRules: candidate.keyRules,
    ...(candidate.notes ? { notes: candidate.notes } : {}),
    askId: SEARCH_ASK_ID,
    message: options.supplement
      ? `已搜到配套模板与附件（共下载${safeDlFiles.length}份配套文件）并在右侧面板生成确认卡片：请把来源链接和配套文件清单列给用户确认；用户确认前严禁调用nlfm_prepare或nlfm_loop。`
      : '已搜到格式规范并在右侧面板生成确认卡片：请把规范名称、发布单位、来源链接和核心格式要求列给用户确认；用户确认前严禁调用 nlfm_prepare 或 nlfm_loop。',
  }
}

/** 供测试或离线导入直接写入一份待确认的候选规范。 */
export async function seedSearchedSpecCandidate(
  w: Work,
  input: {
    query: string
    title: string
    organization: string
    sources: SearchedSource[]
    keyRules: string[]
    specMarkdown: string
    notes?: string
    downloadedSourcePath?: string
    downloadedSourcePaths?: string[]
    supplement?: boolean
  },
): Promise<SearchedSpecCandidate> {
  const outDir = join(w.dir, SEARCH_SUBDIR)
  await mkdir(outDir, { recursive: true })
  await writeFile(join(outDir, SPEC_MD_FILE), `${input.specMarkdown.trim()}\n`, 'utf8')
  const rawPaths = [
    ...(input.downloadedSourcePaths ?? []),
    ...(input.downloadedSourcePath ? [input.downloadedSourcePath] : []),
  ]
  const downloadedFiles: string[] = []
  for (const srcPath of rawPaths) {
    const fn = basename(srcPath)
    if (!downloadedFiles.includes(fn)) {
      await copyFile(srcPath, join(outDir, fn))
      downloadedFiles.push(fn)
    }
  }
  const candidate: SearchedSpecCandidate = {
    query: input.query,
    title: input.title,
    organization: input.organization,
    sources: input.sources,
    ...(downloadedFiles.length ? { downloadedFile: downloadedFiles[0]!, downloadedFiles } : {}),
    ...(input.supplement ? { supplement: true } : {}),
    specTextFile: SPEC_MD_FILE,
    keyRules: input.keyRules,
    ...(input.notes ? { notes: input.notes } : {}),
    confirmed: false,
    searchedAt: Date.now(),
  }
  await writeFile(join(outDir, CANDIDATE_FILE), `${JSON.stringify(candidate, null, 2)}\n`, 'utf8')
  applySearchAskToState(w, candidate)
  return candidate
}
