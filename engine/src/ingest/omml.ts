// OOXML 公式（ECMA-376 §22.1 OMML：m:oMathPara / m:oMath）→ 行内片段（保留上下标、括号与分式斜杠）与 MathML。
//
// Word 的公式把定界符（括号、方括号、绝对值）存在 m:dPr 的 m:begChr / m:endChr 属性里，不在 m:t 里；
// 旧读入器只拼接 m:t，会把括号整对丢掉、把上下标拍平。这里同时产出两份：
//   1. inlines：带 sup/sub 和真实定界符、分式斜杠、根号的 Inline[]（行内公式直接排，也作独立公式的文字形式）；
//   2. mathml：纯符号独立公式用的标准 MathML（含汉字的文字型公式不转 MathML，避免数学字体缺汉字字形导致行内基线与文字核对失配）。

import type { Inline } from '../model.ts'
import { serializeOmmlNode } from '../export/omml.ts'
import { allText, kid, kids, type XEl } from './xml.ts'

export interface OmmlParsed {
  inlines: Inline[]
  mathml?: string
  omml?: string
}

const escXml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

const CJK_RE = /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/u

type ScriptFmt = { b?: boolean; i?: boolean; sup?: boolean; sub?: boolean }

function pushText(out: Inline[], text: string, fmt: ScriptFmt) {
  if (!text) return
  out.push({
    t: 'text',
    text,
    ...(fmt.b ? { b: true } : {}),
    ...(fmt.i ? { i: true } : {}),
    ...(fmt.sup ? { sup: true } : {}),
    ...(fmt.sub ? { sub: true } : {}),
  })
}

function walkInlines(el: XEl | undefined, out: Inline[], fmt: ScriptFmt) {
  if (!el) return
  switch (el.name) {
    case 'm:oMathPara':
    case 'm:oMath':
    case 'm:e':
    case 'm:num':
    case 'm:den':
    case 'm:sub':
    case 'm:sup':
    case 'm:deg':
    case 'm:lim':
    case 'm:fName':
    case 'm:box':
    case 'm:borderBox':
    case 'm:phant':
      for (const c of kids(el)) walkInlines(c, out, fmt)
      return
    case 'm:oMathParaPr':
    case 'm:rPr':
    case 'm:ctrlPr':
    case 'm:fPr':
    case 'm:dPr':
    case 'm:radPr':
    case 'm:naryPr':
    case 'm:sSubPr':
    case 'm:sSupPr':
    case 'm:sSubSupPr':
    case 'm:sPrePr':
    case 'm:limLowPr':
    case 'm:limUppPr':
    case 'm:accPr':
    case 'm:barPr':
    case 'm:funcPr':
    case 'm:eqArrPr':
    case 'm:mPr':
    case 'm:groupChrPr':
      return
    case 'm:r': {
      const rPr = kid(el, 'm:rPr')
      const nor = !!kid(rPr, 'm:nor')
      const sty = kid(rPr, 'm:sty')?.attrs['m:val']
      const isBold = sty === 'b' || sty === 'bi'
      const t = kids(el, 'm:t').map((x) => allText(x)).join('')
      if (!t) return
      const isSingleAsciiVar = !nor && sty !== 'p' && /^[A-Za-z]$/.test(t)
      pushText(out, t, { ...fmt, ...(isBold ? { b: true } : {}), ...(isSingleAsciiVar ? { i: true } : {}) })
      return
    }
    case 'm:d': {
      const dPr = kid(el, 'm:dPr')
      const beg = kid(dPr, 'm:begChr')?.attrs['m:val'] ?? '('
      const sep = kid(dPr, 'm:sepChr')?.attrs['m:val'] ?? '|'
      const end = kid(dPr, 'm:endChr')?.attrs['m:val'] ?? ')'
      const es = kids(el, 'm:e')
      if (beg) pushText(out, beg, fmt)
      es.forEach((e, idx) => {
        if (idx > 0 && sep) pushText(out, sep, fmt)
        walkInlines(e, out, fmt)
      })
      if (end) pushText(out, end, fmt)
      return
    }
    case 'm:f': {
      const fType = kid(kid(el, 'm:fPr'), 'm:type')?.attrs['m:val']
      const num = kid(el, 'm:num')
      const den = kid(el, 'm:den')
      const numStart = out.length
      walkInlines(num, out, fmt)
      const numLen = out.slice(numStart).reduce((n, x) => n + (x.t === 'text' ? x.text.length : 0), 0)
      if (fType !== 'noBar') {
        if (numLen > 2) {
          out.splice(numStart, 0, { t: 'text', text: '(', ...(fmt.sup ? { sup: true } : {}), ...(fmt.sub ? { sub: true } : {}) })
          pushText(out, ')', fmt)
        }
        pushText(out, '/', fmt)
      } else {
        pushText(out, ' ', fmt)
      }
      const denStart = out.length
      walkInlines(den, out, fmt)
      const denLen = out.slice(denStart).reduce((n, x) => n + (x.t === 'text' ? x.text.length : 0), 0)
      if (fType !== 'noBar' && denLen > 2) {
        out.splice(denStart, 0, { t: 'text', text: '(', ...(fmt.sup ? { sup: true } : {}), ...(fmt.sub ? { sub: true } : {}) })
        pushText(out, ')', fmt)
      }
      return
    }
    case 'm:sSub':
      walkInlines(kid(el, 'm:e'), out, fmt)
      walkInlines(kid(el, 'm:sub'), out, { ...fmt, sub: true, sup: undefined })
      return
    case 'm:sSup':
      walkInlines(kid(el, 'm:e'), out, fmt)
      walkInlines(kid(el, 'm:sup'), out, { ...fmt, sup: true, sub: undefined })
      return
    case 'm:sSubSup':
      walkInlines(kid(el, 'm:e'), out, fmt)
      walkInlines(kid(el, 'm:sub'), out, { ...fmt, sub: true, sup: undefined })
      walkInlines(kid(el, 'm:sup'), out, { ...fmt, sup: true, sub: undefined })
      return
    case 'm:sPre':
      walkInlines(kid(el, 'm:sub'), out, { ...fmt, sub: true, sup: undefined })
      walkInlines(kid(el, 'm:sup'), out, { ...fmt, sup: true, sub: undefined })
      walkInlines(kid(el, 'm:e'), out, fmt)
      return
    case 'm:rad': {
      const degHide = kid(kid(el, 'm:radPr'), 'm:degHide')?.attrs['m:val']
      const deg = kid(el, 'm:deg')
      if (deg && degHide !== '1' && degHide !== 'true' && degHide !== 'on') {
        walkInlines(deg, out, { ...fmt, sup: true, sub: undefined })
      }
      pushText(out, '√(', fmt)
      walkInlines(kid(el, 'm:e'), out, fmt)
      pushText(out, ')', fmt)
      return
    }
    case 'm:nary': {
      const nPr = kid(el, 'm:naryPr')
      const chr = kid(nPr, 'm:chr')?.attrs['m:val'] ?? '∑'
      const subHide = kid(nPr, 'm:subHide')?.attrs['m:val']
      const supHide = kid(nPr, 'm:supHide')?.attrs['m:val']
      pushText(out, chr, fmt)
      if (subHide !== '1' && subHide !== 'true') walkInlines(kid(el, 'm:sub'), out, { ...fmt, sub: true, sup: undefined })
      if (supHide !== '1' && supHide !== 'true') walkInlines(kid(el, 'm:sup'), out, { ...fmt, sup: true, sub: undefined })
      walkInlines(kid(el, 'm:e'), out, fmt)
      return
    }
    case 'm:func':
      walkInlines(kid(el, 'm:fName'), out, fmt)
      walkInlines(kid(el, 'm:e'), out, fmt)
      return
    case 'm:limLow':
      walkInlines(kid(el, 'm:e'), out, fmt)
      walkInlines(kid(el, 'm:lim'), out, { ...fmt, sub: true, sup: undefined })
      return
    case 'm:limUpp':
      walkInlines(kid(el, 'm:e'), out, fmt)
      walkInlines(kid(el, 'm:lim'), out, { ...fmt, sup: true, sub: undefined })
      return
    case 'm:acc': {
      const chr = kid(kid(el, 'm:accPr'), 'm:chr')?.attrs['m:val'] ?? '\u0302'
      const start = out.length
      walkInlines(kid(el, 'm:e'), out, fmt)
      const last = out.at(-1)
      if (out.length > start && last?.t === 'text' && [...chr].length === 1 && chr.codePointAt(0)! >= 0x0300 && chr.codePointAt(0)! <= 0x036f) {
        last.text += chr
      }
      return
    }
    case 'm:bar':
      walkInlines(kid(el, 'm:e'), out, fmt)
      return
    case 'm:groupChr': {
      const chr = kid(kid(el, 'm:groupChrPr'), 'm:chr')?.attrs['m:val']
      walkInlines(kid(el, 'm:e'), out, fmt)
      if (chr) pushText(out, chr, fmt)
      return
    }
    case 'm:eqArr': {
      const es = kids(el, 'm:e')
      es.forEach((e, idx) => {
        if (idx > 0) pushText(out, '；', fmt)
        walkInlines(e, out, fmt)
      })
      return
    }
    case 'm:m': {
      const mrs = kids(el, 'm:mr')
      pushText(out, '[', fmt)
      mrs.forEach((mr, rIdx) => {
        if (rIdx > 0) pushText(out, '; ', fmt)
        const ces = kids(mr, 'm:e')
        ces.forEach((ce, cIdx) => {
          if (cIdx > 0) pushText(out, ', ', fmt)
          walkInlines(ce, out, fmt)
        })
      })
      pushText(out, ']', fmt)
      return
    }
    default:
      for (const c of kids(el)) walkInlines(c, out, fmt)
  }
}

function wrapMrow(nodes: string[]): string {
  if (nodes.length === 1) return nodes[0]!
  if (nodes.length === 0) return '<mrow/>'
  return `<mrow>${nodes.join('')}</mrow>`
}

function runToMathml(el: XEl): string[] {
  const rPr = kid(el, 'm:rPr')
  const nor = !!kid(rPr, 'm:nor')
  const sty = kid(rPr, 'm:sty')?.attrs['m:val']
  const t = kids(el, 'm:t').map((x) => allText(x)).join('')
  if (!t) return []
  if (nor) return [`<mtext>${escXml(t)}</mtext>`]
  // 按数字串、标识符、空白、运算符切分成标准 MathML 记号元素
  const out: string[] = []
  for (const m of t.matchAll(/\d+(?:\.\d+)?|[A-Za-z\u0370-\u03ff\u1d400-\u1d7ff]+|\s+|./gu)) {
    const tok = m[0]!
    if (/^\s+$/.test(tok)) {
      out.push('<mspace width="0.25em"/>')
    } else if (/^\d/.test(tok)) {
      out.push(`<mn>${escXml(tok)}</mn>`)
    } else if (/^[A-Za-z\u0370-\u03ff\u1d400-\u1d7ff]+$/u.test(tok)) {
      const upright = sty === 'p' || tok.length > 1
      out.push(`<mi${upright ? ' mathvariant="normal"' : ''}>${escXml(tok)}</mi>`)
    } else {
      out.push(`<mo>${escXml(tok)}</mo>`)
    }
  }
  return out
}

function elToMathml(el: XEl | undefined): string[] {
  if (!el) return []
  switch (el.name) {
    case 'm:oMathPara':
    case 'm:oMath':
    case 'm:e':
    case 'm:num':
    case 'm:den':
    case 'm:sub':
    case 'm:sup':
    case 'm:deg':
    case 'm:lim':
    case 'm:fName':
    case 'm:box':
    case 'm:borderBox':
      return kids(el).flatMap((c) => elToMathml(c))
    case 'm:phant':
      return [`<mphantom>${wrapMrow(kids(el).flatMap((c) => elToMathml(c)))}</mphantom>`]
    case 'm:oMathParaPr':
    case 'm:rPr':
    case 'm:ctrlPr':
    case 'm:fPr':
    case 'm:dPr':
    case 'm:radPr':
    case 'm:naryPr':
    case 'm:sSubPr':
    case 'm:sSupPr':
    case 'm:sSubSupPr':
    case 'm:sPrePr':
    case 'm:limLowPr':
    case 'm:limUppPr':
    case 'm:accPr':
    case 'm:barPr':
    case 'm:funcPr':
    case 'm:eqArrPr':
    case 'm:mPr':
    case 'm:groupChrPr':
      return []
    case 'm:r':
      return runToMathml(el)
    case 'm:d': {
      const dPr = kid(el, 'm:dPr')
      const beg = kid(dPr, 'm:begChr')?.attrs['m:val'] ?? '('
      const sep = kid(dPr, 'm:sepChr')?.attrs['m:val'] ?? '|'
      const end = kid(dPr, 'm:endChr')?.attrs['m:val'] ?? ')'
      const es = kids(el, 'm:e')
      const inner: string[] = []
      if (beg) inner.push(`<mo>${escXml(beg)}</mo>`)
      es.forEach((e, idx) => {
        if (idx > 0 && sep) inner.push(`<mo>${escXml(sep)}</mo>`)
        inner.push(...elToMathml(e))
      })
      if (end) inner.push(`<mo>${escXml(end)}</mo>`)
      return [`<mrow>${inner.join('')}</mrow>`]
    }
    case 'm:f': {
      const fType = kid(kid(el, 'm:fPr'), 'm:type')?.attrs['m:val']
      const num = wrapMrow(elToMathml(kid(el, 'm:num')))
      const den = wrapMrow(elToMathml(kid(el, 'm:den')))
      return [`<mfrac${fType === 'noBar' ? ' linethickness="0"' : ''}>${num}${den}</mfrac>`]
    }
    case 'm:sSub':
      return [`<msub>${wrapMrow(elToMathml(kid(el, 'm:e')))}${wrapMrow(elToMathml(kid(el, 'm:sub')))}</msub>`]
    case 'm:sSup':
      return [`<msup>${wrapMrow(elToMathml(kid(el, 'm:e')))}${wrapMrow(elToMathml(kid(el, 'm:sup')))}</msup>`]
    case 'm:sSubSup':
      return [`<msubsup>${wrapMrow(elToMathml(kid(el, 'm:e')))}${wrapMrow(elToMathml(kid(el, 'm:sub')))}${wrapMrow(elToMathml(kid(el, 'm:sup')))}</msubsup>`]
    case 'm:sPre':
      return [`<mmultiscripts>${wrapMrow(elToMathml(kid(el, 'm:e')))}<mprescripts/>${wrapMrow(elToMathml(kid(el, 'm:sub')))}${wrapMrow(elToMathml(kid(el, 'm:sup')))}</mmultiscripts>`]
    case 'm:rad': {
      const degHide = kid(kid(el, 'm:radPr'), 'm:degHide')?.attrs['m:val']
      const deg = kid(el, 'm:deg')
      const body = wrapMrow(elToMathml(kid(el, 'm:e')))
      if (!deg || degHide === '1' || degHide === 'true' || degHide === 'on') return [`<msqrt>${body}</msqrt>`]
      return [`<mroot>${body}${wrapMrow(elToMathml(deg))}</mroot>`]
    }
    case 'm:nary': {
      const nPr = kid(el, 'm:naryPr')
      const chr = kid(nPr, 'm:chr')?.attrs['m:val'] ?? '∑'
      const subHide = kid(nPr, 'm:subHide')?.attrs['m:val']
      const supHide = kid(nPr, 'm:supHide')?.attrs['m:val']
      const op = `<mo>${escXml(chr)}</mo>`
      const hasSub = subHide !== '1' && subHide !== 'true' && !!kid(el, 'm:sub')
      const hasSup = supHide !== '1' && supHide !== 'true' && !!kid(el, 'm:sup')
      const head = hasSub && hasSup
        ? `<munderover>${op}${wrapMrow(elToMathml(kid(el, 'm:sub')))}${wrapMrow(elToMathml(kid(el, 'm:sup')))}</munderover>`
        : hasSub
          ? `<munder>${op}${wrapMrow(elToMathml(kid(el, 'm:sub')))}</munder>`
          : hasSup
            ? `<mover>${op}${wrapMrow(elToMathml(kid(el, 'm:sup')))}</mover>`
            : op
      return [`<mrow>${head}${wrapMrow(elToMathml(kid(el, 'm:e')))}</mrow>`]
    }
    case 'm:func':
      return [`<mrow>${wrapMrow(elToMathml(kid(el, 'm:fName')))}<mo>&#x2061;</mo>${wrapMrow(elToMathml(kid(el, 'm:e')))}</mrow>`]
    case 'm:limLow':
      return [`<munder>${wrapMrow(elToMathml(kid(el, 'm:e')))}${wrapMrow(elToMathml(kid(el, 'm:lim')))}</munder>`]
    case 'm:limUpp':
      return [`<mover>${wrapMrow(elToMathml(kid(el, 'm:e')))}${wrapMrow(elToMathml(kid(el, 'm:lim')))}</mover>`]
    case 'm:acc': {
      const chr = kid(kid(el, 'm:accPr'), 'm:chr')?.attrs['m:val'] ?? '^'
      return [`<mover accent="true">${wrapMrow(elToMathml(kid(el, 'm:e')))}<mo>${escXml(chr)}</mo></mover>`]
    }
    case 'm:bar': {
      const pos = kid(kid(el, 'm:barPr'), 'm:pos')?.attrs['m:val']
      return [pos === 'bot' ? `<munder>${wrapMrow(elToMathml(kid(el, 'm:e')))}<mo>_</mo></munder>` : `<mover>${wrapMrow(elToMathml(kid(el, 'm:e')))}<mo>&#x00af;</mo></mover>`]
    }
    case 'm:groupChr': {
      const gp = kid(el, 'm:groupChrPr')
      const chr = kid(gp, 'm:chr')?.attrs['m:val'] ?? '⏟'
      const pos = kid(gp, 'm:pos')?.attrs['m:val']
      return [pos === 'top' ? `<mover>${wrapMrow(elToMathml(kid(el, 'm:e')))}<mo>${escXml(chr)}</mo></mover>` : `<munder>${wrapMrow(elToMathml(kid(el, 'm:e')))}<mo>${escXml(chr)}</mo></munder>`]
    }
    case 'm:eqArr': {
      const rows = kids(el, 'm:e').map((e) => `<mtr><mtd>${wrapMrow(elToMathml(e))}</mtd></mtr>`).join('')
      return [`<mtable>${rows}</mtable>`]
    }
    case 'm:m': {
      const rows = kids(el, 'm:mr')
        .map((mr) => `<mtr>${kids(mr, 'm:e').map((ce) => `<mtd>${wrapMrow(elToMathml(ce))}</mtd>`).join('')}</mtr>`)
        .join('')
      return [`<mtable>${rows}</mtable>`]
    }
    default:
      return kids(el).flatMap((c) => elToMathml(c))
  }
}

export function parseOmml(el: XEl): OmmlParsed {
  const inlines: Inline[] = []
  walkInlines(el, inlines, {})
  const plain = inlines.map((x) => (x.t === 'text' ? x.text : '')).join('')
  const rawOmml = serializeOmmlNode(el)
  const omml = rawOmml.trim() ? rawOmml : undefined
  if (!plain.trim() || CJK_RE.test(plain)) {
    return { inlines, ...(omml ? { omml } : {}) }
  }
  const nodes = elToMathml(el)
  if (!nodes.length) return { inlines, ...(omml ? { omml } : {}) }
  return { inlines, mathml: `<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">${nodes.join('')}</math>`, ...(omml ? { omml } : {}) }
}
