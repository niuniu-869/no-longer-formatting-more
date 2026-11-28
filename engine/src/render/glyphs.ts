// 缺字的后备字体（档案的字体里没有某个字时用哪个字体排，排完说一声是哪些字）。
//
// 浏览器排一个字时按 font-family 依次找：西文字体（只管西文字符）→ 中文字体 → 后备字体。档案的字体缺字时，
// 不让浏览器去拿系统字体（PDF 里会出来字体表以外的字，取出的文字也可能变样），而是接着用确定的后备字体：
// 先是这一部位的西文字体（这回不限字符范围），再是宋体（字体表里有、又不是这一部位的中文字体时）。
// 哪些字用了后备字体：读字体文件的 cmap 表，看这一部位的字体有没有这个字（不用排出来再猜）。

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { boldFaceFileForPdf, fontFileForPdf, type FontTable } from '../fonts.ts'
import { type Doc, textUnits } from '../model.ts'
import { findItem, type Profile } from '../profile.ts'

/** 西文字体管的字符（同 css.ts、page/faces.ts 的 unicode-range）。 */
export function inLatinRange(cp: number): boolean {
  return (cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xb6) || (cp >= 0xb8 && cp <= 0x24f) || (cp >= 0x370 && cp <= 0x3ff)
}

/** 最后的后备字体（字体表里有它时）。 */
export const LAST_RESORT = '宋体'

/** 一个部位的后备字体：西文字体（不限范围），再是宋体，再是排版前查缺字时加的后备字体（prepareGlyphs）。都是字体表里的名字，按先后。 */
export function fallbackFonts(cjk: string, latin: string | undefined, fonts: FontTable): string[] {
  const out: string[] = []
  if (latin && fonts[latin]) out.push(latin)
  if (fonts[LAST_RESORT] && LAST_RESORT !== cjk && !out.includes(LAST_RESORT)) out.push(LAST_RESORT)
  for (const [name, f] of Object.entries(fonts)) if (f.fallback && name !== cjk && !out.includes(name)) out.push(name)
  return out
}

const cache = new Map<string, Set<number>>()

/** 字体文件里有哪些字（cmap 的码位）。认不出的文件返回 undefined（当它什么字都有，不报缺字）。 */
export function fontCoverage(file: string): Set<number> | undefined {
  const hit = cache.get(file)
  if (hit) return hit
  let set: Set<number> | undefined
  try {
    set = parseCmap(fs.readFileSync(file))
  } catch {
    set = undefined
  }
  if (set) cache.set(file, set)
  return set
}

function parseCmap(buf: Buffer): Set<number> | undefined {
  let off = 0
  if (buf.toString('latin1', 0, 4) === 'ttcf') off = buf.readUInt32BE(12) // 字体集取第一个字体（浏览器 @font-face 默认用的也是它）
  const n = buf.readUInt16BE(off + 4)
  let cmap = -1
  for (let i = 0; i < n; i++) {
    const r = off + 12 + i * 16
    if (buf.toString('latin1', r, r + 4) === 'cmap') cmap = buf.readUInt32BE(r + 8)
  }
  if (cmap < 0) return undefined
  const subs: { pid: number; eid: number; at: number; fmt: number }[] = []
  const m = buf.readUInt16BE(cmap + 2)
  for (let i = 0; i < m; i++) {
    const r = cmap + 4 + i * 8
    const at = cmap + buf.readUInt32BE(r + 4)
    subs.push({ pid: buf.readUInt16BE(r), eid: buf.readUInt16BE(r + 2), at, fmt: buf.readUInt16BE(at) })
  }
  const pick = subs.find((s) => s.fmt === 12 && (s.pid === 3 || s.pid === 0)) ?? subs.find((s) => s.fmt === 4 && (s.pid === 3 || s.pid === 0))
  if (!pick) return undefined
  const out = new Set<number>()
  const a = pick.at
  if (pick.fmt === 12) {
    const groups = buf.readUInt32BE(a + 12)
    for (let g = 0; g < groups; g++) {
      const r = a + 16 + g * 12
      const start = buf.readUInt32BE(r)
      const end = buf.readUInt32BE(r + 4)
      const glyph = buf.readUInt32BE(r + 8)
      for (let c = start; c <= end; c++) if (glyph + (c - start) !== 0) out.add(c)
    }
    return out
  }
  const seg = buf.readUInt16BE(a + 6) / 2
  const ends = a + 14
  const starts = ends + seg * 2 + 2
  const deltas = starts + seg * 2
  const ranges = deltas + seg * 2
  for (let i = 0; i < seg; i++) {
    const end = buf.readUInt16BE(ends + i * 2)
    const start = buf.readUInt16BE(starts + i * 2)
    const delta = buf.readInt16BE(deltas + i * 2)
    const ro = buf.readUInt16BE(ranges + i * 2)
    for (let c = start; c <= end && c !== 0xffff; c++) {
      let glyph: number
      if (ro === 0) glyph = (c + delta) & 0xffff
      else {
        const p = ranges + i * 2 + ro + (c - start) * 2
        glyph = p + 1 < buf.length ? buf.readUInt16BE(p) : 0
        if (glyph) glyph = (glyph + delta) & 0xffff
      }
      if (glyph) out.add(c)
    }
  }
  return out
}

/** 字体表里这个字体有没有这个字（读不出字体文件时当有）。 */
export function hasGlyph(fonts: FontTable, name: string, cp: number): boolean {
  const f = fonts[name]
  if (!f) return false
  const cov = fontCoverage(f.regular)
  return !cov || cov.has(cp)
}

/**
 * 字体表里每个字体的真实名字（字体表的名字和 FONT_ALIASES 的写法：宋体、SimSun、仿宋、FangSong、Times New Roman……）
 * 都指向同一份本地字体的 @font-face（P15 续）。子 agent 写的样式、固定页（封面、声明页）的版面用真实字体名时，
 * 以前只有排版器自己用到的字体有别名，固定页一个都没有，浏览器就去拿系统字体：系统的中文字体整份嵌成 Type3，
 * 文字层取出来是康熙部首（“⽰例⼤学”），交付前核对没过。没有汉字的字体（西文字体）只管西文字符，同排版器自己的分派；
 * skip 里的名字已经有别名了（css.ts 给排版器用到的字体加的），不重复。
 */
export function aliasFaces(fonts: FontTable, aliases: Readonly<Record<string, readonly string[]>>, latinRange: string, skip: ReadonlySet<string> = new Set()): string {
  const out: string[] = []
  for (const [name, files] of Object.entries(fonts)) {
    const latin = !hasGlyph(fonts, name, 0x4e00)
    const range = latin ? `;unicode-range:${latinRange}` : ''
    const regFile = fontFileForPdf(files.regular)
    const boldFile = boldFaceFileForPdf(files)
    const italicFile = files.italic ? fontFileForPdf(files.italic) : undefined
    const boldItalicFile = files.boldItalic ? fontFileForPdf(files.boldItalic) : undefined
    for (const alias of new Set([name, ...(aliases[name] ?? [])])) {
      if (skip.has(alias)) continue
      const fam = JSON.stringify(alias)
      const face = (file: string, weight: number, style: string) => `@font-face{font-family:${fam};src:url("${pathToFileURL(file).href}");font-weight:${weight};font-style:${style}${range}}`
      out.push(face(regFile, 400, 'normal'))
      if (boldFile) out.push(face(boldFile, 700, 'normal'))
      if (italicFile) out.push(face(italicFile, 400, 'italic'))
      if (boldItalicFile) out.push(face(boldItalicFile, 700, 'italic'))
    }
  }
  return out.join('\n')
}

/**
 * 一段文字在某一组字体（中文字体、西文字体）下哪些字要用后备字体排：字 → 用了哪个后备字体（都没有时是“无”）。
 * 西文字符先看西文字体，其余看中文字体；空白不算。
 */
export function fallbackChars(text: string, cjk: string, latin: string | undefined, fonts: FontTable, into = new Map<string, string>(), fallbackLatin = latin): Map<string, string> {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (/\s/.test(ch) || cp < 0x20) continue
    if (latin && inLatinRange(cp) && hasGlyph(fonts, latin, cp)) continue
    if (hasGlyph(fonts, cjk, cp)) continue
    if (into.has(ch)) continue
    into.set(ch, fallbackFonts(cjk, fallbackLatin, fonts).find((f) => hasGlyph(fonts, f, cp)) ?? '无')
  }
  return into
}

/** 提醒的说法：按“原来的字体 → 后备字体”归类。 */
export function fallbackWarning(found: ReadonlyMap<string, { from: string; to: string }>): string | undefined {
  if (!found.size) return undefined
  const groups = new Map<string, string[]>()
  for (const [ch, { from, to }] of found) {
    const k = `${from}|${to}`
    groups.set(k, [...(groups.get(k) ?? []), ch])
  }
  const parts = [...groups].map(([k, chs]) => {
    const [from, to] = k.split('|')
    return to === '无' ? `「${chs.join('')}」${from}和后备字体里都没有` : `「${chs.join('')}」${from}里没有，改用${to}排`
  })
  return `有字档案的字体里没有，用了后备字体：${parts.join('；')}`
}

/** 正文流里各项（按各自部位的字体）用了后备字体的字。 */
export function flowFallbacks(
  items: readonly { part: string; texts: readonly { text: string }[]; cls?: string }[],
  styles: ReadonlyMap<string, { cjk: string; latin?: string; box?: true }>,
  fonts: FontTable,
  signature?: { cjk: string; latin?: string },
): Map<string, { from: string; to: string }> {
  const out = new Map<string, { from: string; to: string }>()
  const bodyLatin = styles.get('正文')?.latin
  for (const it of items) {
    const s = it.cls?.split(' ').includes('signature') && signature ? signature : styles.get(it.part)
    if (!s || ('box' in s && s.box)) continue
    // 后备字体里的西文字体按“这一部位的西文字体，没有就用正文的”（同 css.ts）
    const found = fallbackChars(it.texts.map((x) => x.text).join(''), s.cjk, s.latin, fonts, new Map(), s.latin ?? bodyLatin)
    for (const [ch, to] of found) if (!out.has(ch)) out.set(ch, { from: s.cjk, to })
  }
  return out
}

/** 定版页（封面、题名页、声明）的文字用了后备字体的字。 */
export function fixedFallbacks(
  boxes: readonly { text: string; style: { cjk: string; latin?: string } }[],
  fonts: FontTable,
): Map<string, { from: string; to: string }> {
  const out = new Map<string, { from: string; to: string }>()
  for (const b of boxes) {
    const found = fallbackChars(b.text, b.style.cjk, b.style.latin, fonts)
    for (const [ch, to] of found) if (!out.has(ch)) out.set(ch, { from: b.style.cjk, to })
  }
  return out
}

/** 页眉、页码和续表题的文字用了后备字体的字。 */
export function furnitureFallbacks(
  texts: readonly { text: string; style: { cjk: string; latin?: string } }[],
  fonts: FontTable,
): Map<string, { from: string; to: string }> {
  const out = new Map<string, { from: string; to: string }>()
  for (const x of texts) {
    const found = fallbackChars(x.text, x.style.cjk, x.style.latin, fonts)
    for (const [ch, to] of found) if (!out.has(ch)) out.set(ch, { from: x.style.cjk, to })
  }
  return out
}

// ---------------------------------------------------------------- 排版前查缺字

/** 哪个字都排不出来时，成品里放的占位字（中文排版的缺字符号）；字体表里没有它时用 □。 */
const PLACEHOLDERS = ['〓', '□']

/** 排不出来的字（所有字体里都没有）：哪一块、哪个字、码位、原稿的字体（符号字体里没转的字才知道）。 */
export interface GlyphHole {
  /** 文字单元 id（textUnits 的 id；封面栏目值是 meta.<栏目>）。 */
  id: string
  /** 所在的块 id。 */
  block: string
  char: string
  /** 码位，如 U+F0CE。 */
  code: string
  font?: string
}

export interface GlyphPrep {
  /** 排不出来的字换成了占位字的文档（没有这种字时就是原文档）。 */
  doc: Doc
  /** 加上缺字后备字体的字体表。 */
  fonts: FontTable
  holes: GlyphHole[]
  placeholder: string
  /** 用了哪些字体顶缺字。 */
  warnings: string[]
  /** 有占位字时的一句总的提醒（哪些字、几处）。 */
  holeSummary?: string
}

const codeOf = (ch: string) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`
/** 私用区：同一个码位在不同字体里是不相干的字（Wingdings 的符号、图标字体的图标），不拿别的字体顶。 */
const isPrivate = (cp: number) => (cp >= 0xe000 && cp <= 0xf8ff) || cp >= 0xf0000

/** 档案里用到的字体组合（各部位的中文字体、西文字体）：查缺字用，宁多勿少。 */
function profileChains(profile: Profile, fonts: FontTable): { cjk: string; latin?: string }[] {
  const latinOf = (part: Parameters<typeof findItem>[1]) => {
    const v = findItem(profile, part, '西文字体')?.value
    return typeof v === 'string' && fonts[v] ? v : undefined
  }
  const body = latinOf('正文')
  const out = new Map<string, { cjk: string; latin?: string }>()
  for (const it of profile.items) {
    if (it.prop !== '字体' || typeof it.value !== 'string' || !fonts[it.value]) continue
    const latin = latinOf(it.part) ?? body
    out.set(`${it.value}|${latin ?? ''}`, { cjk: it.value, ...(latin ? { latin } : {}) })
  }
  if (!out.size && fonts[LAST_RESORT]) out.set(LAST_RESORT, { cjk: LAST_RESORT, ...(body ? { latin: body } : {}) })
  return [...out.values()]
}

/** 本机已装的、有这个字的字体文件（fontconfig 的 fc-list；没有 fc-list 时返回空）。只要浏览器能直接加载的 TrueType/OpenType。 */
interface SysFont {
  family: string
  file: string
  /** 正体（Regular、Book 这类）：挑字体时排在粗体、斜体前面。 */
  plain: boolean
  /** 彩色/Emoji 字体：只在单色矢量字体都没有这个字时兜底。 */
  emoji: boolean
}
/** 不可见格式/变体控制码点（变体选择符 U+FE00-U+FE0F、零宽连字符等）：不占可见字形，不应报缺字或排成“〓”。 */
export function isInvisibleFormatCp(cp: number): boolean {
  return (
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0xfeff
  )
}

/** Windows 无 fc-list 时可安全用于 PDF 嵌入的单色矢量符号字体（排除彩色 seguiemj.ttf，缓存一次）。 */
const WIN_FALLBACK_CANDIDATES: readonly { file: string; family: string }[] = [
  { file: 'seguisym.ttf', family: 'Segoe UI Symbol' },
  { file: 'cambria.ttc', family: 'Cambria' },
  { file: 'simsunb.ttf', family: 'SimSun-ExtB' },
]
let winFallbackFontsCache: SysFont[] | undefined
function winFallbackFonts(): SysFont[] {
  if (winFallbackFontsCache !== undefined) return winFallbackFontsCache
  if (process.platform !== 'win32') {
    winFallbackFontsCache = []
    return winFallbackFontsCache
  }
  const fontDir = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts')
  const out: SysFont[] = []
  for (const cand of WIN_FALLBACK_CANDIDATES) {
    const full = path.join(fontDir, cand.file)
    try {
      if (fs.existsSync(full) && fs.statSync(full).size > 0) {
        out.push({ family: cand.family, file: full, plain: true, emoji: false })
      }
    } catch {
      // 忽略不可读字体
    }
  }
  winFallbackFontsCache = out
  return out
}

const sysCache = new Map<number, SysFont[]>()
function systemFontsWith(cp: number): SysFont[] {
  const hit = sysCache.get(cp)
  if (hit) return hit
  let out: SysFont[] = []
  try {
    const txt = execFileSync('fc-list', ['--format', '%{file}\t%{index}\t%{family[0]}\t%{style[0]}\n', `:charset=${cp.toString(16)}`], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'ignore'] })
    out = txt
      .split('\n')
      .map((l) => l.split('\t'))
      .filter(([file, index, family]) => file && family && index === '0' && /\.(ttf|otf|ttc|otc)$/i.test(file) && (cp >= 0x2000 || !/emoji/i.test(family)))
      .map(([file, , family, style]) => ({
        family: family!,
        file: file!,
        plain: /^(regular|book|normal|roman|medium)$/i.test(style ?? ''),
        emoji: /emoji/i.test(family!) || /emoji/i.test(file!),
      }))
      .filter((x) => fontCoverage(x.file)?.has(cp))
  } catch {
    out = []
  }
  if (!out.length && process.platform === 'win32') {
    out = winFallbackFonts().filter((x) => fontCoverage(x.file)?.has(cp))
  }
  sysCache.set(cp, out)
  return out
}

/** 选系统字体时先看这几个（字多、常见），其余按名字排。 */
const PREFERRED = ['DejaVu Sans', 'DejaVu Serif', 'Noto Sans Symbols2', 'Noto Sans Symbols', 'Symbola', 'Segoe UI Symbol', 'Noto Sans CJK SC']

/**
 * 排版前查缺字：文档里每个字（正文、表格、脚注、编号、封面栏目值），在档案各部位的字体和后备字体里有没有字形。
 *   1. 有部位的字体栈里没有的字：先在字体表里别的字体找，再到本机已装的字体里找（不装新字体），找到的接在每个字体栈的最后，
 *      提醒里说用哪个字体顶的；
 *   2. 哪儿都没有的字：换成占位字（〓），逐处记下（holes），由调用方列进 review，文字核对算不一致（退出码 3）。
 * systemFonts 为 false 时不找本机字体（测试用）。
 */
export function prepareGlyphs(doc: Doc, profile: Profile, fonts: FontTable, opts: { systemFonts?: boolean } = {}): GlyphPrep {
  const chains = profileChains(profile, fonts)
  const covered = (cp: number, c: { cjk: string; latin?: string }) =>
    (c.latin && inLatinRange(cp) && hasGlyph(fonts, c.latin, cp)) || hasGlyph(fonts, c.cjk, cp) || fallbackFonts(c.cjk, c.latin, fonts).some((f) => hasGlyph(fonts, f, cp))
  // 文档里的字（和下面换占位字走同样的字段）
  const fontOf = new Map<string, string>()
  const chars = new Set<string>()
  walkText(doc, (s, font) => {
    for (const ch of s) {
      chars.add(ch)
      if (font && !fontOf.has(ch)) fontOf.set(ch, font)
    }
    return s
  })
  const lacking = [...chars].filter((ch) => {
    const cp = ch.codePointAt(0)!
    return cp >= 0x20 && !/\s/.test(ch) && !isInvisibleFormatCp(cp) && !chains.every((c) => covered(cp, c))
  })
  const warnings: string[] = []
  if (!lacking.length) return { doc, fonts, holes: [], placeholder: PLACEHOLDERS[0]!, warnings }

  const table: FontTable = { ...fonts }
  const inChains = new Set(chains.flatMap((c) => [c.cjk, ...(c.latin ? [c.latin] : []), ...fallbackFonts(c.cjk, c.latin, fonts)]))
  const priv = lacking.filter((ch) => isPrivate(ch.codePointAt(0)!))
  let rest = lacking.filter((ch) => !isPrivate(ch.codePointAt(0)!))
  // 1. 字体表里别的字体
  for (const name of Object.keys(fonts)) {
    if (inChains.has(name)) continue
    const has = rest.filter((ch) => hasGlyph(fonts, name, ch.codePointAt(0)!) && fontCoverage(fonts[name]!.regular))
    if (!has.length) continue
    table[name] = { ...fonts[name]!, fallback: 'table' }
    warnings.push(`有字档案各部位的字体里没有，用字体表里的${name}顶上：「${has.join('')}」`)
    rest = rest.filter((ch) => !has.includes(ch))
  }
  // 2. 本机已装的字体：每次挑有最多剩下的字的那一个
  if (opts.systemFonts !== false) {
    const cands = new Map<string, SysFont & { chars: Set<string> }>()
    for (const ch of rest)
      for (const f of systemFontsWith(ch.codePointAt(0)!)) {
        const k = f.file
        const x = cands.get(k) ?? cands.set(k, { ...f, chars: new Set() }).get(k)!
        x.chars.add(ch)
      }
    const rank = (x: { family: string; file: string }) => (PREFERRED.indexOf(x.family) < 0 ? PREFERRED.length : PREFERRED.indexOf(x.family))
    while (rest.length) {
      const best = [...cands.values()]
        .map((x) => ({ ...x, n: rest.filter((ch) => x.chars.has(ch)).length }))
        .filter((x) => x.n > 0)
        .sort((a, b) => Number(a.emoji) - Number(b.emoji) || b.n - a.n || rank(a) - rank(b) || Number(b.plain) - Number(a.plain) || a.family.localeCompare(b.family) || a.file.localeCompare(b.file))[0]
      if (!best) break
      const name = table[best.family] ? `${best.family}（${path.basename(best.file)}）` : best.family
      table[name] = { regular: best.file, fallback: 'system' }
      const got = rest.filter((ch) => best.chars.has(ch))
      warnings.push(`有字档案的字体和字体表里都没有，用本机已装的 ${best.family}（${best.file}）顶上：「${got.join('')}」`)
      rest = rest.filter((ch) => !best.chars.has(ch))
    }
  }
  // 3. 哪儿都没有的字（和部位字体栈里没有的私用区字）换成占位字
  const none = [...priv, ...rest]
  const placeholder = PLACEHOLDERS.find((p) => chains.every((c) => covered(p.codePointAt(0)!, c))) ?? '?'
  if (!none.length) return { doc, fonts: table, holes: [], placeholder, warnings }
  const gone = new Set(none)
  const holes: GlyphHole[] = []
  for (const u of textUnits(doc)) for (const ch of u.text) if (gone.has(ch)) holes.push({ id: u.id, block: u.block, char: ch, code: codeOf(ch), ...(fontOf.has(ch) ? { font: fontOf.get(ch)! } : {}) })
  for (const [k, v] of Object.entries(doc.meta ?? {}))
    if (typeof v === 'string') for (const ch of v) if (gone.has(ch)) holes.push({ id: `meta.${k}`, block: `meta.${k}`, char: ch, code: codeOf(ch), ...(fontOf.has(ch) ? { font: fontOf.get(ch)! } : {}) })
  const out = structuredClone(doc)
  walkText(out, (s) => {
    const cps = [...s]
    const next: string[] = []
    for (let i = 0; i < cps.length; i++) {
      const ch = cps[i]!
      if (gone.has(ch)) {
        next.push(placeholder)
        // 若缺字后面紧跟变体选择符（如 ⚠️ = U+26A0 + U+FE0F），一并吸收，避免在占位符后留悬挂控制码
        while (i + 1 < cps.length && isInvisibleFormatCp(cps[i + 1]!.codePointAt(0)!)) i++
      } else {
        next.push(ch)
      }
    }
    return next.join('')
  })
  const holeSummary =
    `有 ${holes.length} 处字所有字体里都没有（档案的字体、字体表、本机已装的字体），成品里排成“${placeholder}”：` +
    [...new Set(none)].map((ch) => `「${ch}」${codeOf(ch)}${fontOf.has(ch) ? `（原稿字体 ${fontOf.get(ch)}）` : ''}`).join('、')
  return { doc: out, fonts: table, holes, placeholder, warnings, holeSummary }
}

/** 文档里要排出来的文字：行内文字和引用标注、标题和列表的编号、封面栏目值。fn 返回替换后的文字。 */
function walkText(doc: Doc, fn: (s: string, font?: string) => string) {
  const walk = (x: unknown) => {
    if (Array.isArray(x)) {
      for (const v of x) walk(v)
      return
    }
    if (!x || typeof x !== 'object') return
    const o = x as Record<string, unknown>
    const set = (k: 'text' | 'label', v: string) => {
      if (v !== o[k]) o[k] = v
    }
    if ((o.t === 'text' || o.t === 'cite') && typeof o.text === 'string') set('text', fn(o.text, typeof o.font === 'string' ? o.font : undefined))
    // 标题、列表项的编号（有 content 的对象上的 label）
    if (typeof o.label === 'string' && 'content' in o) set('label', fn(o.label))
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v)
  }
  walk(doc.parts)
  const meta = doc.meta as Record<string, unknown> | undefined
  if (meta)
    for (const [k, v] of Object.entries(meta))
      if (typeof v === 'string') {
        const w = fn(v)
        if (w !== v) meta[k] = w
      }
}
