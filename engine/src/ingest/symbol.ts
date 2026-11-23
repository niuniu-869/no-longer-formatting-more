// 符号字体的字符：Word 里用 Symbol 字体写的符号（w:sym，或者字体是 Symbol 的普通 run）存的是私用区码位（U+F02D）
// 或者 ASCII 码位（字体是 Symbol 时 “p” 显示成 π），读进来要转成真正的 Unicode 字符，否则成品里取不出字。
// 对照表是 Adobe Symbol 编码（Windows 的 Symbol 字体同此，0xA0 是欧元符号）。拼大括号、大根号用的笔画片段
// 和没有对照的码位不转。
// Monotype Sorts / Zapf Dingbats 按 Adobe 的 ZapfDingbats 编码转（Unicode 的 Dingbats 区就是照它编的）。
// Wingdings 只转字形明确的常用码位（项目符号、方框、勾叉、带圈数字、箭头）：Unicode 7.0 给 Wingdings 另编了一批码位
// （如 U+1F5F9 🗹），常见字体里没有，这里取字形相同、各字体都有的老字符（☑）。
// Wingdings 2/3、Webdings、MT Extra 等没有对照的字体，和上面几张表里没有的码位一样，保留原字，由调用方记进 missed。

/** Symbol 字体的码位（0x20～0xFE）→ Unicode。 */
const SYMBOL: Record<number, string> = {
  0x20: ' ', 0x21: '!', 0x22: '∀', 0x23: '#', 0x24: '∃', 0x25: '%', 0x26: '&', 0x27: '∋', 0x28: '(', 0x29: ')', 0x2a: '∗', 0x2b: '+',
  0x2c: ',', 0x2d: '−', 0x2e: '.', 0x2f: '/', 0x30: '0', 0x31: '1', 0x32: '2', 0x33: '3', 0x34: '4', 0x35: '5', 0x36: '6', 0x37: '7',
  0x38: '8', 0x39: '9', 0x3a: ':', 0x3b: ';', 0x3c: '<', 0x3d: '=', 0x3e: '>', 0x3f: '?', 0x40: '≅',
  0x41: 'Α', 0x42: 'Β', 0x43: 'Χ', 0x44: 'Δ', 0x45: 'Ε', 0x46: 'Φ', 0x47: 'Γ', 0x48: 'Η', 0x49: 'Ι', 0x4a: 'ϑ', 0x4b: 'Κ', 0x4c: 'Λ',
  0x4d: 'Μ', 0x4e: 'Ν', 0x4f: 'Ο', 0x50: 'Π', 0x51: 'Θ', 0x52: 'Ρ', 0x53: 'Σ', 0x54: 'Τ', 0x55: 'Υ', 0x56: 'ς', 0x57: 'Ω', 0x58: 'Ξ',
  0x59: 'Ψ', 0x5a: 'Ζ', 0x5b: '[', 0x5c: '∴', 0x5d: ']', 0x5e: '⊥', 0x5f: '_',
  0x61: 'α', 0x62: 'β', 0x63: 'χ', 0x64: 'δ', 0x65: 'ε', 0x66: 'φ', 0x67: 'γ', 0x68: 'η', 0x69: 'ι', 0x6a: 'ϕ', 0x6b: 'κ', 0x6c: 'λ',
  0x6d: 'μ', 0x6e: 'ν', 0x6f: 'ο', 0x70: 'π', 0x71: 'θ', 0x72: 'ρ', 0x73: 'σ', 0x74: 'τ', 0x75: 'υ', 0x76: 'ϖ', 0x77: 'ω', 0x78: 'ξ',
  0x79: 'ψ', 0x7a: 'ζ', 0x7b: '{', 0x7c: '|', 0x7d: '}', 0x7e: '∼',
  0xa0: '€', 0xa1: 'ϒ', 0xa2: '′', 0xa3: '≤', 0xa4: '⁄', 0xa5: '∞', 0xa6: 'ƒ', 0xa7: '♣', 0xa8: '♦', 0xa9: '♥', 0xaa: '♠', 0xab: '↔',
  0xac: '←', 0xad: '↑', 0xae: '→', 0xaf: '↓', 0xb0: '°', 0xb1: '±', 0xb2: '″', 0xb3: '≥', 0xb4: '×', 0xb5: '∝', 0xb6: '∂', 0xb7: '•',
  0xb8: '÷', 0xb9: '≠', 0xba: '≡', 0xbb: '≈', 0xbc: '…', 0xbf: '↵', 0xc0: 'ℵ', 0xc1: 'ℑ', 0xc2: 'ℜ', 0xc3: '℘', 0xc4: '⊗', 0xc5: '⊕',
  0xc6: '∅', 0xc7: '∩', 0xc8: '∪', 0xc9: '⊃', 0xca: '⊇', 0xcb: '⊄', 0xcc: '⊂', 0xcd: '⊆', 0xce: '∈', 0xcf: '∉', 0xd0: '∠', 0xd1: '∇',
  0xd2: '®', 0xd3: '©', 0xd4: '™', 0xd5: '∏', 0xd6: '√', 0xd7: '⋅', 0xd8: '¬', 0xd9: '∧', 0xda: '∨', 0xdb: '⇔', 0xdc: '⇐', 0xdd: '⇑',
  0xde: '⇒', 0xdf: '⇓', 0xe0: '◊', 0xe1: '〈', 0xe2: '®', 0xe3: '©', 0xe4: '™', 0xe5: '∑', 0xf1: '〉', 0xf2: '∫',
}

/** ZapfDingbats（Monotype Sorts）的码位 → Unicode：大部分是 U+2701 起连续编的，已有别处码位的几个例外。 */
const ZAPF: Record<number, string> = (() => {
  const m: Record<number, string> = { 0x20: ' ' }
  for (let c = 0x21; c <= 0x7e; c++) m[c] = String.fromCodePoint(0x2701 + (c - 0x21))
  Object.assign(m, { 0x25: '☎', 0x2a: '☛', 0x2b: '☞', 0x48: '★', 0x6c: '●', 0x6e: '■', 0x73: '▲', 0x74: '▼', 0x75: '◆', 0x77: '◗' })
  for (let c = 0xa1; c <= 0xa7; c++) m[c] = String.fromCodePoint(0x2761 + (c - 0xa1))
  Object.assign(m, { 0xa8: '♣', 0xa9: '♦', 0xaa: '♥', 0xab: '♠' })
  for (let c = 0xac; c <= 0xd3; c++) m[c] = String.fromCodePoint(c <= 0xb5 ? 0x2460 + (c - 0xac) : 0x2776 + (c - 0xb6))
  Object.assign(m, { 0xd4: '➔', 0xd5: '→', 0xd6: '↔', 0xd7: '↕' })
  for (let c = 0xd8; c <= 0xef; c++) m[c] = String.fromCodePoint(0x2798 + (c - 0xd8))
  for (let c = 0xf1; c <= 0xfe; c++) m[c] = String.fromCodePoint(0x27b1 + (c - 0xf1))
  return m
})()

/** Wingdings 里字形明确的常用码位 → Unicode（见文件开头）。 */
const WINGDINGS: Record<number, string> = (() => {
  const m: Record<number, string> = {
    0x20: ' ', 0x22: '✂', 0x28: '☎', 0x4a: '☺', 0x4c: '☹', 0x6c: '●', 0x6d: '❍', 0x6e: '■', 0x6f: '□', 0x71: '❑', 0x72: '❒',
    0x75: '◆', 0x76: '❖', 0x80: '⓪', 0x8b: '⓿', 0xa1: '○', 0xa7: '▪', 0xd8: '➢', 0xe8: '➔',
    0xef: '⇦', 0xf0: '⇨', 0xf1: '⇧', 0xf2: '⇩', 0xfb: '✗', 0xfc: '✓', 0xfd: '☒', 0xfe: '☑',
  }
  for (let c = 0x81; c <= 0x8a; c++) m[c] = String.fromCodePoint(0x2460 + (c - 0x81))
  for (let c = 0x8c; c <= 0x95; c++) m[c] = String.fromCodePoint(0x2776 + (c - 0x8c))
  return m
})()

const SYMBOL_FONT = /^symbol( mt)?$/i
/** 有对照表的符号字体。 */
const TABLES: [RegExp, Record<number, string>][] = [
  [SYMBOL_FONT, SYMBOL],
  [/^(zapf ?dingbats|monotype sorts|itc zapf dingbats)$/i, ZAPF],
  [/^wingdings$/i, WINGDINGS],
]
/** 有自己一套码位、没有对照表的符号字体：字都保留原样，都要记下。 */
const DINGBAT_FONT = /^(wingdings [23]|webdings|mt extra|marlett|bookshelf symbol \d)$/i

const isPua = (cp: number) => cp >= 0xf020 && cp <= 0xf0ff

export interface SymbolText {
  text: string
  /** 没转的字（没有对照的码位，或者 Wingdings 这类字体的字）。 */
  kept: string[]
}

/** 按字体转符号字符。font 是这段文字的西文字体（w:rFonts 的 ascii/hAnsi，或 w:sym 的 w:font）。 */
export function fromSymbolFont(font: string | undefined, text: string): SymbolText {
  const kept: string[] = []
  const f = font?.trim() ?? ''
  const table = TABLES.find(([re]) => re.test(f))?.[1]
  if (table) {
    let out = ''
    for (const ch of text) {
      const cp = ch.codePointAt(0)!
      const base = isPua(cp) ? cp - 0xf000 : cp >= 0x20 && cp <= 0xff ? cp : undefined
      const u = base === undefined ? undefined : table[base]
      if (u !== undefined) out += u
      else {
        out += ch
        if (base !== undefined) kept.push(ch)
      }
    }
    return { text: out, kept }
  }
  if (DINGBAT_FONT.test(f)) {
    for (const ch of text) if (ch.trim()) kept.push(ch)
    return { text, kept }
  }
  // 别的字体里的私用区字符：不知道是什么，原样留着
  for (const ch of text) if (isPua(ch.codePointAt(0)!)) kept.push(ch)
  return { text, kept }
}

/** 码位的写法：U+F0FE。 */
export const codeOf = (ch: string) => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`
