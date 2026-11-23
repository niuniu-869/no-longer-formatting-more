// 独立成行的公式。
//
// 排法：公式是一个块（部位“公式”），一行里放公式本身和编号。
//   - 公式内容：有 MathML 直接用（只留 MathML 的元素，别的标签一律不收）；只有 TeX 就用 temml 转成 MathML；
//     两样都没有，或者转不了，就把公式的文字形式（去掉编号）按公式的字体排，并给一条提醒（equationNotes）。
//   - 字体：公式本身用数学字体（要带 OpenType MATH 表，浏览器靠它排分式、上下标、大运算符）。数学字体不是学校的格式要求，
//     由引擎从字体表里挑（MATH_FONTS，和 Times New Roman 最像的 STIX Two Math 在前），css.ts 接上；字体表里没有就用
//     浏览器的默认数学字体，并提醒。编号和按文字排的公式用档案的“公式/字体”“公式/西文字体”，字号“公式/字号”。
//     公式按行间公式的显示样式排（分式、求和号不缩小）。
//   - 位置：公式按“公式/对齐”放（左对齐时从“公式/首行缩进”起，居中时在版心正中）；编号靠右，
//     右端距纸张右边“公式/右边距”（范文的编号比版心右边多出一个字）。公式和编号在同一条基线上。
//   - 前后距离：“正文>公式”“公式>公式”“公式>正文”是基线到基线（公式的基线就是编号的基线），按校准页上的一层分式校准；
//     公式比行距高时，行框跟着撑高（和 Word 一样，高的公式前后的距离更大）。
// 编号来自文字形式末尾的“（3.1）”“(1)”：只拆不改，引擎不编号、不添字。
//
// 对照（footnote.ts 的 alignBody 调用这里的 takeMath、attachMath）：公式里的字用数学字体，先从 PDF 的行里按字体拿出来，
// 编号照常按文字对照；拿出来的公式字按前后两项的位置认回公式，再和 MathML 里的字母、数字比（NFKC 归一：
// 浏览器把单个字母的变量排成数学斜体字母 𝑥，归一后就是 x；运算符、括号伸缩时会拆成几段，不比）。对不上的公式记进 missing。

import temml from 'temml'
import type { FontTable } from '../../fonts.ts'
import { type Equation, type Inline, inlineText, normText } from '../../model.ts'
import type { FlowEntry } from '../../measure/stats.ts'
import type { Line, PageLines, Run } from '../../measure/index.ts'
import { type BlockRenderer, esc, type FlowItem, partClass } from '../flow.ts'
import type { LayoutSpec } from '../layout.ts'
import { CSS_PX_PER_PT as U } from '../../units.ts'

/**
 * 公式末尾的编号：（1）、(3.1)、（3-2）、（A.1）。前面要隔着空白（制表符、空格），或者整段只有编号；
 * 这样“f(1)”“g(x)”这类公式自己的括号不会被认成编号。
 */
const SEP = '[\\s\\u3000]*[.．\\-－–—][\\s\\u3000]*\\d+'
const LABEL_RE = new RegExp(`^(?:([\\s\\S]*?)[\\s\\u3000]+)?([（(][\\s\\u3000]*(?:\\d+(?:${SEP})*|[A-Z](?:${SEP})+)[\\s\\u3000]*[）)])[\\s\\u3000]*$`)

/** 把文字形式末尾的编号拆出来。只拆不改：rest + 空白 + label = 原文。编号要整个落在最后一段普通文字里。 */
export function splitEquationLabel(content: readonly Inline[]): { label?: string; rest: Inline[] } {
  const last = content.at(-1)
  if (!last || last.t !== 'text') return { rest: [...content] }
  const m = LABEL_RE.exec(last.text)
  // 编号前面没有空白时，它前面不能还有别的片段（否则“f”“(1)”分在两段也会被拆开）
  if (!m || (m[1] === undefined && content.length > 1)) return { rest: [...content] }
  const head = m[1] ?? ''
  return { label: m[2]!, rest: [...content.slice(0, -1), ...(head ? [{ ...last, text: head }] : [])] }
}

// ---------------------------------------------------------------- MathML

/** MathML 的元素。别的标签（script、style、a……）出现就整段不用。 */
const MATHML_TAGS = new Set(
  (
    'math mi mn mo ms mtext mspace mrow mfrac msqrt mroot mstyle merror mpadded mphantom mfenced menclose msub msup msubsup ' +
    'munder mover munderover mmultiscripts mprescripts none mtable mtr mtd mlabeledtr maligngroup malignmark semantics annotation annotation-xml mglyph maction'
  ).split(' '),
)

/** 只留 MathML 元素；去掉事件属性、链接、样式里的 url()。有别的标签返回 undefined。 */
export function sanitizeMathml(src: string): string | undefined {
  let ok = true
  const out = src.replace(/<!--[\s\S]*?-->/g, '').replace(/<(\/?)([A-Za-z][\w:-]*)([^>]*)>/g, (_, close: string, name: string, attrs: string) => {
    const tag = name.toLowerCase().replace(/^m:/, '')
    if (!MATHML_TAGS.has(tag)) ok = false
    const kept = close
      ? ''
      : attrs.replace(/\s([\w:-]+)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/g, (a: string, k: string, v: string) =>
          /^on|^(xlink:)?href$|^src$/i.test(k) || /url\s*\(|expression\s*\(/i.test(v) ? '' : a,
        )
    return `<${close}${tag}${kept}>`
  })
  if (!ok || !/^\s*<math[\s>]/.test(out)) return undefined
  return out.trim()
}

/** TeX → MathML（行间公式的显示样式）。转不了抛错。 */
export function texToMathml(tex: string): string {
  return temml.renderToString(tex, { displayMode: true, throwOnError: true })
}

/** MathML 里应当印出来的字母和数字：各个记号元素（mi、mn、mtext、ms）的文字（annotation 里的 TeX 不算），见 normGlyphs。 */
export function mathGlyphs(mathml: string): string {
  let s = ''
  const shown = mathml.replace(/<annotation(-xml)?\b[\s\S]*?<\/annotation(-xml)?>/g, '')
  for (const m of shown.matchAll(/<(mi|mn|mo|mtext|ms)\b[^>]*>([\s\S]*?)<\/\1>/g)) s += decodeEntities(m[2]!.replace(/<[^>]*>/g, ''))
  return normGlyphs(s)
}

/** 公式字的比较用的归一：NFKC（数学斜体字母 → 普通字母）后只留字母和数字。 */
export function normGlyphs(s: string): string {
  return [...s.normalize('NFKC')].filter((c) => /[\p{L}\p{N}]/u.test(c)).join('')
}

/** 数学字体（带 OpenType MATH 表），按和 Times New Roman 像不像排。 */
export const MATH_FONTS = ['STIX Two Math', 'XITS Math', 'TeX Gyre Termes Math', 'Libertinus Math', 'TeX Gyre Pagella Math', 'Latin Modern Math', 'DejaVu Math TeX Gyre', 'Cambria Math']
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** 字体表里能用的第一种数学字体。 */
export function mathFont(fonts: FontTable): string | undefined {
  return MATH_FONTS.find((f) => fonts[f]) ?? Object.keys(fonts).find((f) => MATH_FONTS.some((m) => key(m) === key(f)))
}

/** PDF 里的字体名是不是数学字体（PDF 里的名字如 STIXTwoMath-Regular、子集前缀 ABCDEF+）。 */
export function isMathFont(name: string): boolean {
  const k = key(name.replace(/^[A-Z]{6}\+/, ''))
  return MATH_FONTS.some((m) => k.startsWith(key(m))) || /math/.test(k)
}

function decodeEntities(s: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', minus: '−', times: '×', InvisibleTimes: '\u2062', ApplyFunction: '\u2061' }
  return s.replace(/&(#x[0-9a-f]+|#\d+|[A-Za-z]+);/gi, (all, e: string) =>
    e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1))) : (named[e] ?? all),
  )
}

/** 一个公式最后用什么排：MathML、TeX 转来的 MathML，还是文字。why 是按文字排的原因。 */
export function equationSource(b: Equation): { mathml?: string; why?: string } {
  if (b.math.mathml) {
    const m = sanitizeMathml(b.math.mathml)
    if (m) return { mathml: m }
    if (!b.math.tex) return { why: 'MathML 里有不是 MathML 的标签，没有用' }
  }
  if (b.math.tex) {
    try {
      return { mathml: texToMathml(b.math.tex) }
    } catch (e) {
      return { why: `TeX 转不成 MathML（${(e as Error).message.split('\n')[0]}）` }
    }
  }
  return { why: '没有 MathML 也没有 TeX' }
}

// ---------------------------------------------------------------- 渲染器

export const equation: BlockRenderer<Equation> = {
  kind: 'equation',
  parts: () => ['公式'],
  flow(b, ctx) {
    const { label, rest } = splitEquationLabel(b.content)
    const src = equationSource(b)
    const style = ctx.spec.styles.get('公式')!
    const no = label ? `<span class="eq-no">${esc(label)}</span>` : ''
    const ph = label && style.align === 'center' ? `<span class="eq-ph">${esc(label)}</span> ` : ''
    const texts = [{ id: b.id, text: inlineText(b.content) }]
    const cls = `eq-${style.align === 'center' ? 'center' : style.align === 'right' ? 'right' : 'left'}${label ? ' eq-numbered' : ''}`
    if (!src.mathml) {
      // 按文字排：文字形式（去掉编号）用正文的字，编号照常靠右
      const body = `<span class="eq-t" data-why="${esc(src.why ?? '')}">${ctx.inline(rest)}</span>`
      return [{ id: b.id, part: '公式', tag: 'div', inner: `<span class="${cls}">${ph}${body}${no ? ` ${no}` : ''}</span>`, texts }]
    }
    const math = { label: label ?? '', glyphs: mathGlyphs(src.mathml) }
    return [{ id: b.id, part: '公式', tag: 'div', inner: `<span class="${cls}">${ph}<span class="eq-m">${src.mathml}</span>${no ? ` ${no}` : ''}</span>`, texts, math }]
  },
}

/**
 * 公式的结构样式。外层 div 是部位样式（字体是数学字体、字号、行距、首行缩进），里面一个 span 承担对齐：
 * 公式和编号排在同一行，两端对齐把它们之间的空白撑开（编号靠右）；居中时左边放一个看不见的编号，让公式正好在中间。
 * 编号的右端可以超出版心（档案“公式/右边距”比版心的右边距小时，外层 div 的右边用负的外边距伸出去）。
 */
export function equationCss(spec: LayoutSpec, pt: (v: number) => string): string {
  const s = spec.styles.get('公式')
  if (!s) return ''
  const eq = `.${partClass('公式')}`
  // 取整到 px，和 css.ts 放宽页面内容区的量一致
  const out = Math.round((spec.equation?.numberOut ?? 0) * U) / U
  return [
    `${eq}{${out ? `margin-right:${pt(-out)};` : ''}white-space:nowrap}`,
    `${eq} math{display:inline math!important;math-style:normal;font-size:inherit}`,
    `${eq} .eq-no,${eq} .eq-ph,${eq} .eq-t{display:inline-block;text-indent:0;margin:0;padding:0;break-after:auto;white-space:nowrap}`,
    `${eq} .eq-ph{visibility:hidden}`,
    // 编号：两端对齐把公式和编号之间的空白撑开；居中时左右空白一样宽
    `${eq} .eq-numbered{display:block;text-align:justify;text-align-last:justify;white-space:normal}`,
    `${eq} .eq-right:not(.eq-numbered){display:block;text-align:right}`,
    `${eq} .eq-center:not(.eq-numbered){display:block;text-align:center}`,
    `${eq} .eq-right.eq-numbered{text-align-last:right}`,
  ].join('\n')
}

// ---------------------------------------------------------------- 对照：公式的字

/** 一行里的公式字。 */
export interface MathRow {
  page: number
  baseline: number
  x0: number
  x1: number
  /** 这一行公式字的最大字号。 */
  size: number
  text: string
}

/** 从每一页的行里拿出公式字（用数学字体的片段；只在有 MathML 公式项时动）。拿走以后没有字的行整行去掉。 */
export function takeMath(items: readonly FlowItem[], pages: readonly PageLines[]): { pages: PageLines[]; rows: MathRow[] } | undefined {
  if (!items.some((it) => it.math)) return undefined
  const isMath = (r: Run) => !r.space && isMathFont(r.font)
  const isMathCode = (ch: string) => {
    const cp = ch.codePointAt(0)!
    return cp >= 0x1d400 && cp <= 0x1d7ff
  }
  const rows: MathRow[] = []
  const out = pages.map((pg) => {
    const lines: Line[] = []
    for (const l of pg.lines) {
      const hasCjk = /[\u3400-\u9fff]/u.test(l.text)
      const artifact = (r: Run) => !r.space && isMath(r) && [...r.text].some(isMathCode)
      const math = hasCjk ? l.runs.filter(artifact) : l.runs.filter(isMath)
      if (!math.length) {
        lines.push(l)
        continue
      }
      rows.push({
        page: pg.page,
        baseline: l.baseline,
        x0: Math.min(...math.map((r) => Math.min(r.x0, r.x1))),
        x1: Math.max(...math.map((r) => Math.max(r.x0, r.x1))),
        size: Math.max(...math.map((r) => r.size)),
        text: math.map((r) => r.text).join(''),
      })
      const rest = hasCjk ? l.runs.filter((r) => !artifact(r)) : l.runs.filter((r) => !isMath(r))
      const ink = rest.filter((r) => !r.space && r.text.trim())
      if (!ink.length) continue
      const main = ink.filter((r) => !r.script)
      lines.push({
        ...l,
        x0: Math.min(...ink.map((r) => r.x0)),
        x1: Math.max(...ink.map((r) => r.x1)),
        size: Math.max(...(main.length ? main : ink).map((r) => r.size)),
        text: rest.map((r) => r.text).join(''),
        runs: rest,
      })
    }
    return { ...pg, lines }
  })
  return { pages: out, rows }
}

/**
 * 把拿出来的公式字认回公式项，补进对照表；字和 MathML 对不上的公式记进 missing，没人认的公式字记进 unmatched。
 * 一个公式的范围：前一项的末行之后、后一项的首行之前（中间连着几个公式时，有编号的按离哪个编号近分，
 * 没编号的按最大的几处空隙分）。公式在对照表里的基线是编号的基线；没有编号时取字最多的一行。
 */
export function attachMath(
  items: readonly FlowItem[],
  rows: readonly MathRow[],
  entries: FlowEntry[],
  missing: string[],
  unmatched: { page: number; baseline: number; text: string }[],
): void {
  const pos = (page: number, y: number) => page * 1e5 + y
  const sorted = [...rows].sort((a, b) => pos(a.page, a.baseline) - pos(b.page, b.baseline))
  const used = new Set<MathRow>()
  // 连续的公式项分成一段一段：段前后各是一个有位置的非公式项
  let k = 0
  while (k < items.length) {
    if (!items[k]!.math) {
      k++
      continue
    }
    let j = k
    while (j < items.length && items[j]!.math) j++
    const group = items.slice(k, j).map((_, i) => k + i)
    const prev = [...entries.slice(0, k)].reverse().find((e, i) => !items[k - 1 - i]!.math && e.segments.length)
    const next = entries.slice(j).find((e) => e.segments.length)
    const lo = prev ? pos(prev.segments.at(-1)!.page, prev.segments.at(-1)!.baselines.at(-1)!) : -Infinity
    const hi = next ? pos(next.segments[0]!.page, next.segments[0]!.baselines[0]!) : Infinity
    const mine = sorted.filter((r) => !used.has(r) && pos(r.page, r.baseline) > lo && pos(r.page, r.baseline) < hi)
    for (const r of mine) used.add(r)
    const anchor = group.map((i) => {
      const s = entries[i]!.segments[0]
      return s && items[i]!.math!.label ? pos(s.page, s.baselines[0]!) : undefined
    })
    const share: MathRow[][] = group.map(() => [])
    if (anchor.every((a) => a !== undefined)) {
      for (const r of mine) {
        const p = pos(r.page, r.baseline)
        let best = 0
        anchor.forEach((a, i) => {
          if (Math.abs(p - a!) < Math.abs(p - anchor[best]!)) best = i
        })
        share[best]!.push(r)
      }
    } else {
      // 按最大的几处空隙切开（换页算无穷大）
      const gaps = mine.slice(1).map((r, i) => ({ i: i + 1, d: r.page !== mine[i]!.page ? Infinity : r.baseline - mine[i]!.baseline }))
      const cuts = gaps
        .sort((a, b) => b.d - a.d)
        .slice(0, group.length - 1)
        .map((g) => g.i)
        .sort((a, b) => a - b)
      let from = 0
      ;[...cuts, mine.length].forEach((c, i) => {
        share[i]!.push(...mine.slice(from, c))
        from = c
      })
    }
    group.forEach((i, n) => {
      const it = items[i]!
      const rs = share[n]!
      const e = entries[i]!
      const got = normGlyphs(rs.map((r) => r.text).join(''))
      if ([...got].sort().join('') !== [...it.math!.glyphs].sort().join('')) missing.push(it.id)
      if (!rs.length) return
      if (!e.segments.length) {
        // 没有编号：基线取字最多（字号最大的字最多）的一行
        const big = Math.max(...rs.map((r) => r.size))
        const main = rs.filter((r) => r.size >= big - 0.01).sort((a, b) => normGlyphs(b.text).length - normGlyphs(a.text).length)[0]!
        e.segments.push({ page: main.page, baselines: [main.baseline], x0: main.x0, x1: main.x1 })
      }
      for (const s of e.segments)
        for (const r of rs)
          if (r.page === s.page) {
            s.x0 = Math.min(s.x0, r.x0)
            s.x1 = Math.max(s.x1, r.x1)
          }
    })
    k = j
  }
  for (const r of sorted) if (!used.has(r)) unmatched.push({ page: r.page, baseline: r.baseline, text: r.text })
}
