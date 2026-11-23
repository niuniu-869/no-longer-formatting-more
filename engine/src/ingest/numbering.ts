// Word 自动编号：按 numbering.xml 算出每个编号段落显示出来的文字（“第二章”“2.1”“[7]”“（1）”“•”）。
// 计数规则按 Word：同一个抽象编号的多个实例共用计数，除非实例里写了 startOverride（那就自己从头数）；
// 某一级出现时，比它低的级别（ilvl 更大）重新计数（lvlRestart 另有规定的照它）。

import { fromSymbolFont } from './symbol.ts'
import { type XEl, kid, kids, path } from './xml.ts'

interface Level {
  start: number
  fmt: string
  text: string
  /** lvlRestart：undefined 是默认（上面任何一级出现就重来），0 是从不重来，n 是第 n 级（1 起）出现后重来。 */
  restart?: number
  isLgl: boolean
  pStyle?: string
  /** 编号文字的西文字体（项目符号用 Symbol、Wingdings 时要按字体转字）。 */
  font?: string
}

interface Abstract {
  id: string
  levels: Map<number, Level>
  styleLink?: string
  numStyleLink?: string
}

interface Num {
  abstract: string
  starts: Map<number, number>
  levels: Map<number, Level>
}

const int = (el: XEl | undefined, dflt?: number): number | undefined => {
  const v = el?.attrs['w:val']
  return v === undefined ? dflt : Number.parseInt(v, 10)
}

function readLevel(el: XEl): Level {
  return {
    start: int(kid(el, 'w:start'), 0)!,
    fmt: kid(el, 'w:numFmt')?.attrs['w:val'] ?? 'decimal',
    text: kid(el, 'w:lvlText')?.attrs['w:val'] ?? '',
    restart: int(kid(el, 'w:lvlRestart')),
    isLgl: !!kid(el, 'w:isLgl'),
    pStyle: kid(el, 'w:pStyle')?.attrs['w:val'],
    font: (() => {
      const f = kid(kid(el, 'w:rPr'), 'w:rFonts')
      return f?.attrs['w:ascii'] ?? f?.attrs['w:hAnsi']
    })(),
  }
}

export class Numbering {
  private abstracts = new Map<string, Abstract>()
  private nums = new Map<string, Num>()
  private counters = new Map<string, Map<number, number>>()
  private styleNum: Map<string, string>

  /** styleNum：编号样式（type="numbering"）的 styleId → 它的 numId，用来解 numStyleLink。 */
  constructor(xml: XEl | undefined, styleNum: Map<string, string> = new Map()) {
    this.styleNum = styleNum
    if (!xml) return
    for (const a of kids(xml, 'w:abstractNum')) {
      const id = a.attrs['w:abstractNumId'] ?? ''
      const levels = new Map<number, Level>()
      for (const l of kids(a, 'w:lvl')) levels.set(Number(l.attrs['w:ilvl'] ?? 0), readLevel(l))
      this.abstracts.set(id, { id, levels, styleLink: kid(a, 'w:styleLink')?.attrs['w:val'], numStyleLink: kid(a, 'w:numStyleLink')?.attrs['w:val'] })
    }
    for (const n of kids(xml, 'w:num')) {
      const starts = new Map<number, number>()
      const levels = new Map<number, Level>()
      for (const o of kids(n, 'w:lvlOverride')) {
        const ilvl = Number(o.attrs['w:ilvl'] ?? 0)
        const s = int(kid(o, 'w:startOverride'))
        if (s !== undefined) starts.set(ilvl, s)
        const l = kid(o, 'w:lvl')
        if (l) levels.set(ilvl, readLevel(l))
      }
      this.nums.set(n.attrs['w:numId'] ?? '', { abstract: path(n, 'w:abstractNumId')?.attrs['w:val'] ?? '', starts, levels })
    }
  }

  private abstractOf(num: Num): Abstract | undefined {
    let a = this.abstracts.get(num.abstract)
    // numStyleLink：真正的级别定义在编号样式指向的那个编号里
    for (let guard = 0; a?.numStyleLink && guard < 5; guard++) {
      const numId = this.styleNum.get(a.numStyleLink)
      const target = numId ? this.nums.get(numId) : undefined
      const b = target ? this.abstracts.get(target.abstract) : undefined
      if (!b || b === a) break
      a = b
    }
    return a
  }

  private level(num: Num, ilvl: number): Level | undefined {
    return num.levels.get(ilvl) ?? this.abstractOf(num)?.levels.get(ilvl)
  }

  /** 段落样式绑定在哪一级（lvl 里写了 pStyle 的）。 */
  levelForStyle(numId: string, styleId: string): number | undefined {
    const num = this.nums.get(numId)
    const a = num && this.abstractOf(num)
    if (!a) return undefined
    for (const [k, l] of a.levels) if (l.pStyle === styleId) return k
    return undefined
  }

  /** 走过一个编号段落：计数加一，返回显示的文字。numId 为 0 或找不到定义时返回 undefined。 */
  next(numId: string, ilvl: number): string | undefined {
    const num = this.nums.get(numId)
    if (!num || numId === '0') return undefined
    const lvl = this.level(num, ilvl)
    if (!lvl) return undefined
    const key = num.starts.size ? `n${numId}` : `a${this.abstractOf(num)?.id ?? num.abstract}`
    let c = this.counters.get(key)
    if (!c) this.counters.set(key, (c = new Map()))
    const startOf = (k: number) => num.starts.get(k) ?? this.level(num, k)?.start ?? 0
    c.set(ilvl, c.has(ilvl) ? c.get(ilvl)! + 1 : startOf(ilvl))
    for (const k of [...c.keys()]) {
      if (k <= ilvl) continue
      const r = this.level(num, k)?.restart
      if (r === undefined || (r !== 0 && ilvl <= r - 1)) c.delete(k)
    }
    if (lvl.fmt === 'none') return undefined
    if (lvl.fmt === 'bullet') return bulletChar(lvl.text, lvl.font) || undefined
    const shown = lvl.text.replace(/%([1-9])/g, (_, d: string) => {
      const k = Number(d) - 1
      const v = c.get(k) ?? startOf(k)
      // isLgl（正规形式编号）：这一级的编号文字里各级都用阿拉伯数字
      return formatNumber(v, lvl.isLgl ? 'decimal' : (this.level(num, k)?.fmt ?? 'decimal'))
    })
    return shown || undefined
  }
}

/**
 * 项目符号：先按编号的字体转（ingest/symbol.ts 的 Symbol、ZapfDingbats、Wingdings 对照表）；还剩的私用区字
 * （字体没写、或对照表里没有）按下面这张常见的样子换（多是 Wingdings 的项目符号）。
 */
function bulletChar(s: string, font?: string): string {
  s = fromSymbolFont(font, s).text
  const MAP: Record<number, string> = { 0xf0b7: '•', 0xf06c: '●', 0xf0a7: '▪', 0xf06e: '■', 0xf075: '◆', 0xf0d8: '➢', 0xf0fc: '✓', 0xf076: '❖', 0xf0a8: '◆', 0xf0b2: '☆', 0xf0e8: '➔', 0xf06f: '□', 0xf0a1: '○' }
  return [...s].map((ch) => MAP[ch.codePointAt(0)!] ?? ch).join('')
}

const CN = '〇一二三四五六七八九'
const CN_LEGAL = '零壹贰叁肆伍陆柒捌玖'

/** 中文计数：1→一、10→十、11→十一、20→二十、101→一百零一。 */
function chinese(n: number, digits: string, units: [string, string, string, string]): string {
  if (n === 0) return digits[0]!
  if (n >= 10000) return chinese(Math.floor(n / 10000), digits, units) + units[3] + (n % 10000 ? (n % 10000 < 1000 ? digits[0] : '') + chinese(n % 10000, digits, units) : '')
  const parts: string[] = []
  const d = [Math.floor(n / 1000), Math.floor(n / 100) % 10, Math.floor(n / 10) % 10, n % 10]
  const u = [units[2], units[1], units[0], '']
  let zero = false
  let started = false
  for (let k = 0; k < 4; k++) {
    if (d[k] === 0) {
      if (started) zero = true
      continue
    }
    if (zero) parts.push(digits[0]!)
    zero = false
    // “十一”而不是“一十一”（只在最高位是十位时）
    if (!(k === 2 && d[k] === 1 && !started && units[0] === '十')) parts.push(digits[d[k]!]!)
    parts.push(u[k]!)
    started = true
  }
  return parts.join('')
}

function letters(n: number, upper: boolean): string {
  if (n <= 0) return ''
  // Word：A..Z, AA..ZZ, AAA…（同一个字母重复）
  const ch = String.fromCharCode(((n - 1) % 26) + 65)
  const s = ch.repeat(Math.floor((n - 1) / 26) + 1)
  return upper ? s : s.toLowerCase()
}

function roman(n: number): string {
  if (n <= 0) return ''
  const t: [number, string][] = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]
  let s = ''
  for (const [v, r] of t) while (n >= v) ((s += r), (n -= v))
  return s
}

export function formatNumber(n: number, fmt: string): string {
  switch (fmt) {
    case 'decimalZero':
      return n < 10 ? `0${n}` : String(n)
    case 'upperRoman':
      return roman(n)
    case 'lowerRoman':
      return roman(n).toLowerCase()
    case 'upperLetter':
      return letters(n, true)
    case 'lowerLetter':
      return letters(n, false)
    case 'chineseCounting':
    case 'chineseCountingThousand':
    case 'japaneseCounting':
    case 'taiwaneseCounting':
    case 'taiwaneseCountingThousand':
    case 'koreanCounting':
      return chinese(n, CN, ['十', '百', '千', '万'])
    case 'chineseLegalSimplified':
    case 'ideographLegalTraditional':
      return chinese(n, CN_LEGAL, ['拾', '佰', '仟', '万'])
    case 'ideographTraditional':
      return '甲乙丙丁戊己庚辛壬癸'[(n - 1) % 10] ?? String(n)
    case 'ideographZodiac':
      return '子丑寅卯辰巳午未申酉戌亥'[(n - 1) % 12] ?? String(n)
    case 'decimalEnclosedCircle':
    case 'decimalEnclosedCircleChinese':
    case 'ideographEnclosedCircle':
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : String(n)
    case 'decimalEnclosedParen':
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x2474 + n - 1) : `(${n})`
    case 'decimalEnclosedFullstop':
      return n >= 1 && n <= 20 ? String.fromCodePoint(0x2488 + n - 1) : `${n}.`
    case 'decimalFullWidth':
    case 'decimalFullWidth2':
      return [...String(n)].map((c) => String.fromCodePoint(0xff10 + Number(c))).join('')
    default:
      return String(n)
  }
}
