// Word 原生数学公式（ECMA-376 §22.1 OMML：<m:oMath> / <m:oMathPara>）生成与透传工具。
//
// 支持三条路径：
//   1. 原稿 docx 里已有的 <m:oMath> / <m:oMathPara>（经 ingest/docx.ts 保存在 math.omml）直接规范化透传；
//   2. MathML（包括从 docx 解析或外部传入）确定性转换为标准 <m:oMath>；
//   3. LaTeX（math.tex）先经 temml 转成标准 MathML，再转为标准 <m:oMath>。
// 生成的 OMML 仅使用 m: 与 w: 前缀（与 word/document.xml 根元素命名空间一致），可在 Word / WPS 中原生双击编辑。

import temml from 'temml'
import { allText, kids, parseXml, type XEl } from '../ingest/xml.ts'

const BAD_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\uFFFE\uFFFF]/g

function escText(s: string): string {
  return s.replace(BAD_XML, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escAttr(s: string): string {
  return escText(s).replace(/"/g, '&quot;')
}

/** 仅允许安全合法的 OMML / WordprocessingML 前缀透传到 word/document.xml。 */
const ALLOWED_OMML_PREFIX = /^(?:m|w|xml):/

/** 把 XEl 树序列化回干净的 OMML XML 字符串（保留 m: 与 w: 节点及属性）。 */
export function serializeOmmlNode(el: XEl): string {
  if (!ALLOWED_OMML_PREFIX.test(el.name)) return ''
  const attrs = Object.entries(el.attrs)
    .filter(([k]) => ALLOWED_OMML_PREFIX.test(k) || !k.includes(':'))
    .map(([k, v]) => ` ${k}="${escAttr(v)}"`)
    .join('')
  if (!el.children.length) return `<${el.name}${attrs}/>`
  const inner = el.children
    .map((c) => (typeof c === 'string' ? escText(c) : serializeOmmlNode(c)))
    .join('')
  return `<${el.name}${attrs}>${inner}</${el.name}>`
}

/**
 * 清理并提取单条可嵌入段落内的 `<m:oMath>...</m:oMath>`：
 * - 若输入是 `<m:oMathPara>`，抽出内部所有 `<m:oMath>` 拼成单个 `<m:oMath>`（或取唯一子 `<m:oMath>`）；
 * - 若输入本身就是 `<m:oMath>`，校验后原样返回。
 */
export function normalizeOmmlInline(rawOmml: string): string | undefined {
  const trimmed = rawOmml.trim()
  if (!trimmed) return undefined
  try {
    const root = parseXml(trimmed)
    if (root.name === 'm:oMath') {
      const xml = serializeOmmlNode(root)
      return xml.includes('<m:t') || xml.includes('<m:f') || xml.includes('<m:rad') || xml.includes('<m:nary') ? xml : undefined
    }
    if (root.name === 'm:oMathPara') {
      const maths = kids(root, 'm:oMath')
      if (!maths.length) return undefined
      if (maths.length === 1) return serializeOmmlNode(maths[0]!)
      const merged = maths.map((m) => m.children.map((c) => (typeof c === 'string' ? escText(c) : serializeOmmlNode(c))).join('')).join('')
      return merged ? `<m:oMath>${merged}</m:oMath>` : undefined
    }
    return undefined
  } catch {
    return undefined
  }
}

const NARY_OPS = new Set(['∑', '∏', '∐', '∫', '∬', '∭', '∮', '∯', '∰', '⋃', '⋂', '⋁', '⋀', '⨁', '⨂', '⨀'])
const ACCENT_MAP: Record<string, string> = {
  '^': '\u0302',
  '\u02c6': '\u0302',
  '\u0302': '\u0302',
  '~': '\u0303',
  '\u02dc': '\u0303',
  '\u0303': '\u0303',
  '\u00af': '\u0304',
  '\u0304': '\u0304',
  '\u02d9': '\u0307',
  '\u0307': '\u0307',
  '\u00a8': '\u0308',
  '\u0308': '\u0308',
  '→': '\u20d7',
  '\u20d7': '\u20d7',
  '←': '\u20d6',
  'ˇ': '\u030c',
  '\u030c': '\u030c',
  '˘': '\u0306',
  '\u0306': '\u0306',
}

function mRun(text: string, opts: { normal?: boolean; bold?: boolean; italic?: boolean } = {}): string {
  const clean = text.replace(BAD_XML, '')
  if (!clean) return ''
  let rPr = ''
  if (opts.normal) rPr += '<m:nor/>'
  if (opts.bold && opts.italic) rPr += '<m:sty m:val="bi"/>'
  else if (opts.bold) rPr += '<m:sty m:val="b"/>'
  else if (opts.normal) rPr += '<m:sty m:val="p"/>'
  const wRPr =
    '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/>' +
    (opts.bold ? '<w:b/><w:bCs/>' : '') +
    '</w:rPr>'
  const needPreserve = /^\s|\s$|\s{2}/.test(clean)
  return `<m:r>${rPr ? `<m:rPr>${rPr}</m:rPr>` : ''}${wRPr}<m:t${needPreserve ? ' xml:space="preserve"' : ''}>${escText(clean)}</m:t></m:r>`
}

function localName(name: string): string {
  const i = name.indexOf(':')
  return (i >= 0 ? name.slice(i + 1) : name).toLowerCase()
}

function mathVariantFlags(el: XEl): { normal?: boolean; bold?: boolean; italic?: boolean } {
  const mv = (el.attrs.mathvariant ?? '').toLowerCase()
  if (mv === 'normal') return { normal: true }
  if (mv === 'bold') return { bold: true, normal: true }
  if (mv === 'bold-italic') return { bold: true, italic: true }
  if (mv === 'italic') return { italic: true }
  return {}
}

function isOpenDelim(op: string): string | undefined {
  if (op === '(') return ')'
  if (op === '[') return ']'
  if (op === '{') return '}'
  if (op === '|') return '|'
  if (op === '‖' || op === '∥') return op
  if (op === '⟨' || op === '〈') return op === '⟨' ? '⟩' : '〉'
  if (op === '⌊') return '⌋'
  if (op === '⌈') return '⌉'
  return undefined
}

function convertChildren(children: readonly XEl[]): string {
  // 识别 <mrow><mo>(</mo> ... <mo>)</mo></mrow> 模式转为原生可伸缩 <m:d>
  if (children.length >= 2) {
    const first = children[0]!
    const last = children.at(-1)!
    if (localName(first.name) === 'mo' && localName(last.name) === 'mo') {
      const beg = allText(first).trim()
      const end = allText(last).trim()
      const expectedEnd = isOpenDelim(beg)
      if (expectedEnd && end === expectedEnd) {
        const inner = convertChildren(children.slice(1, -1))
        return `<m:d><m:dPr><m:begChr m:val="${escAttr(beg)}"/><m:endChr m:val="${escAttr(end)}"/></m:dPr><m:e>${inner}</m:e></m:d>`
      }
    }
  }
  return children.map((c) => convertMathNode(c)).join('')
}

function convertNary(opChar: string, subEl: XEl | undefined, supEl: XEl | undefined, bodyEl?: XEl): string {
  const subXml = subEl ? convertMathNode(subEl) : ''
  const supXml = supEl ? convertMathNode(supEl) : ''
  const bodyXml = bodyEl ? convertMathNode(bodyEl) : ''
  return (
    `<m:nary><m:naryPr><m:chr m:val="${escAttr(opChar)}"/>` +
    `<m:subHide m:val="${subXml ? '0' : '1'}"/><m:supHide m:val="${supXml ? '0' : '1'}"/></m:naryPr>` +
    `<m:sub>${subXml}</m:sub><m:sup>${supXml}</m:sup><m:e>${bodyXml}</m:e></m:nary>`
  )
}

function convertMathNode(el: XEl): string {
  const tag = localName(el.name)
  const ch = kids(el)

  switch (tag) {
    case 'math':
    case 'mrow':
    case 'mstyle':
    case 'mpadded':
    case 'merror':
    case 'maction': {
      // 处理 <mrow><munderover><mo>∑</mo>...</munderover><e/></mrow> 合并为完整 <m:nary>
      const out: string[] = []
      for (let i = 0; i < ch.length; i++) {
        const cur = ch[i]!
        const curTag = localName(cur.name)
        if ((curTag === 'munder' || curTag === 'mover' || curTag === 'munderover' || curTag === 'msub' || curTag === 'msup' || curTag === 'msubsup') && i + 1 < ch.length) {
          const curKids = kids(cur)
          const base = curKids[0]
          const baseText = base && localName(base.name) === 'mo' ? allText(base).trim() : ''
          if (NARY_OPS.has(baseText)) {
            const sub = curTag === 'munder' || curTag === 'msub' || curTag === 'munderover' || curTag === 'msubsup' ? curKids[1] : undefined
            const sup = curTag === 'mover' || curTag === 'msup' ? curKids[1] : curTag === 'munderover' || curTag === 'msubsup' ? curKids[2] : undefined
            out.push(convertNary(baseText, sub, sup, ch[i + 1]))
            i += 1
            continue
          }
        }
        out.push(convertMathNode(cur))
      }
      if (tag === 'mrow' && ch.length >= 2) {
        const first = ch[0]!
        const last = ch.at(-1)!
        if (localName(first.name) === 'mo' && localName(last.name) === 'mo') {
          const beg = allText(first).trim()
          const end = allText(last).trim()
          if (isOpenDelim(beg) === end) {
            return `<m:d><m:dPr><m:begChr m:val="${escAttr(beg)}"/><m:endChr m:val="${escAttr(end)}"/></m:dPr><m:e>${convertChildren(ch.slice(1, -1))}</m:e></m:d>`
          }
        }
      }
      return out.join('')
    }

    case 'semantics': {
      const first = ch.find((c) => localName(c.name) !== 'annotation' && localName(c.name) !== 'annotation-xml')
      return first ? convertMathNode(first) : ''
    }

    case 'annotation':
    case 'annotation-xml':
      return ''

    case 'mi': {
      const text = allText(el)
      if (!text) return ''
      const flags = mathVariantFlags(el)
      // 多字母函数名（sin, log, exp）或显式 normal 按正体排
      const normal = flags.normal || (!flags.italic && text.length > 1 && /^[A-Za-z]+$/.test(text))
      return mRun(text, { ...flags, ...(normal ? { normal: true } : {}) })
    }

    case 'mn': {
      const text = allText(el)
      return text ? mRun(text, { ...mathVariantFlags(el), normal: true }) : ''
    }

    case 'mo': {
      const text = allText(el)
      if (!text || text === '\u2061' || text === '\u2062' || text === '\u2063' || text === '\u2064') return ''
      return mRun(text, mathVariantFlags(el))
    }

    case 'mtext':
    case 'ms': {
      const text = allText(el)
      return text ? mRun(text, { ...mathVariantFlags(el), normal: true }) : ''
    }

    case 'mspace':
      return mRun(' ', { normal: true })

    case 'mfrac': {
      const num = ch[0] ? convertMathNode(ch[0]) : ''
      const den = ch[1] ? convertMathNode(ch[1]) : ''
      const noBar = el.attrs.linethickness === '0' || el.attrs.linethickness === '0px'
      return `<m:f>${noBar ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ''}<m:num>${num}</m:num><m:den>${den}</m:den></m:f>`
    }

    case 'msqrt':
      return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${convertChildren(ch)}</m:e></m:rad>`

    case 'mroot': {
      const body = ch[0] ? convertMathNode(ch[0]) : ''
      const deg = ch[1] ? convertMathNode(ch[1]) : ''
      return `<m:rad><m:deg>${deg}</m:deg><m:e>${body}</m:e></m:rad>`
    }

    case 'msub': {
      const base = ch[0]
      const baseText = base && localName(base.name) === 'mo' ? allText(base).trim() : ''
      if (NARY_OPS.has(baseText)) return convertNary(baseText, ch[1], undefined)
      return `<m:sSub><m:e>${base ? convertMathNode(base) : ''}</m:e><m:sub>${ch[1] ? convertMathNode(ch[1]) : ''}</m:sub></m:sSub>`
    }

    case 'msup': {
      const base = ch[0]
      const baseText = base && localName(base.name) === 'mo' ? allText(base).trim() : ''
      if (NARY_OPS.has(baseText)) return convertNary(baseText, undefined, ch[1])
      return `<m:sSup><m:e>${base ? convertMathNode(base) : ''}</m:e><m:sup>${ch[1] ? convertMathNode(ch[1]) : ''}</m:sup></m:sSup>`
    }

    case 'msubsup': {
      const base = ch[0]
      const baseText = base && localName(base.name) === 'mo' ? allText(base).trim() : ''
      if (NARY_OPS.has(baseText)) return convertNary(baseText, ch[1], ch[2])
      return `<m:sSubSup><m:e>${base ? convertMathNode(base) : ''}</m:e><m:sub>${ch[1] ? convertMathNode(ch[1]) : ''}</m:sub><m:sup>${ch[2] ? convertMathNode(ch[2]) : ''}</m:sup></m:sSubSup>`
    }

    case 'munder': {
      const base = ch[0]
      const under = ch[1]
      const baseText = base && localName(base.name) === 'mo' ? allText(base).trim() : ''
      if (NARY_OPS.has(baseText)) return convertNary(baseText, under, undefined)
      const underText = under ? allText(under).trim() : ''
      if (underText === '_' || underText === '\u0332' || underText === '\u00af') {
        return `<m:bar><m:barPr><m:pos m:val="bot"/></m:barPr><m:e>${base ? convertMathNode(base) : ''}</m:e></m:bar>`
      }
      return `<m:limLow><m:e>${base ? convertMathNode(base) : ''}</m:e><m:lim>${under ? convertMathNode(under) : ''}</m:lim></m:limLow>`
    }

    case 'mover': {
      const base = ch[0]
      const over = ch[1]
      const baseText = base && localName(base.name) === 'mo' ? allText(base).trim() : ''
      if (NARY_OPS.has(baseText)) return convertNary(baseText, undefined, over)
      const overText = over ? allText(over).trim() : ''
      if (overText === '\u00af' || overText === '\u203e' || overText === '¯') {
        return `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr><m:e>${base ? convertMathNode(base) : ''}</m:e></m:bar>`
      }
      const acc = ACCENT_MAP[overText]
      if (acc) {
        return `<m:acc><m:accPr><m:chr m:val="${escAttr(acc)}"/></m:accPr><m:e>${base ? convertMathNode(base) : ''}</m:e></m:acc>`
      }
      return `<m:limUpp><m:e>${base ? convertMathNode(base) : ''}</m:e><m:lim>${over ? convertMathNode(over) : ''}</m:lim></m:limUpp>`
    }

    case 'munderover': {
      const base = ch[0]
      const under = ch[1]
      const over = ch[2]
      const baseText = base && localName(base.name) === 'mo' ? allText(base).trim() : ''
      if (NARY_OPS.has(baseText)) return convertNary(baseText, under, over)
      const inner = `<m:limLow><m:e>${base ? convertMathNode(base) : ''}</m:e><m:lim>${under ? convertMathNode(under) : ''}</m:lim></m:limLow>`
      return `<m:limUpp><m:e>${inner}</m:e><m:lim>${over ? convertMathNode(over) : ''}</m:lim></m:limUpp>`
    }

    case 'mfenced': {
      const beg = el.attrs.open ?? '('
      const end = el.attrs.close ?? ')'
      const sep = el.attrs.separators ?? ','
      const es = ch.map((c) => `<m:e>${convertMathNode(c)}</m:e>`).join('')
      return `<m:d><m:dPr><m:begChr m:val="${escAttr(beg)}"/><m:sepChr m:val="${escAttr(sep.slice(0, 1))}"/><m:endChr m:val="${escAttr(end)}"/></m:dPr>${es || '<m:e/>'}</m:d>`
    }

    case 'mtable': {
      const rows = ch
        .filter((r) => localName(r.name) === 'mtr' || localName(r.name) === 'mlabeledtr')
        .map((r) => {
          const cells = kids(r)
            .filter((c) => localName(c.name) === 'mtd')
            .map((c) => `<m:e>${convertChildren(kids(c))}</m:e>`)
            .join('')
          return `<m:mr>${cells}</m:mr>`
        })
        .join('')
      return `<m:m>${rows}</m:m>`
    }

    case 'mphantom':
      return `<m:phant><m:phantPr><m:show m:val="0"/></m:phantPr><m:e>${convertChildren(ch)}</m:e></m:phant>`

    case 'mmultiscripts': {
      const base = ch[0]
      const preIdx = ch.findIndex((c) => localName(c.name) === 'mprescripts')
      if (preIdx > 0 && ch[preIdx + 1]) {
        const preSub = localName(ch[preIdx + 1]!.name) !== 'none' ? convertMathNode(ch[preIdx + 1]!) : ''
        const preSup = ch[preIdx + 2] && localName(ch[preIdx + 2]!.name) !== 'none' ? convertMathNode(ch[preIdx + 2]!) : ''
        return `<m:sPre><m:sub>${preSub}</m:sub><m:sup>${preSup}</m:sup><m:e>${base ? convertMathNode(base) : ''}</m:e></m:sPre>`
      }
      const postSub = ch[1] && localName(ch[1].name) !== 'none' ? convertMathNode(ch[1]) : ''
      const postSup = ch[2] && localName(ch[2].name) !== 'none' ? convertMathNode(ch[2]) : ''
      if (postSub && postSup) return `<m:sSubSup><m:e>${base ? convertMathNode(base) : ''}</m:e><m:sub>${postSub}</m:sub><m:sup>${postSup}</m:sup></m:sSubSup>`
      if (postSub) return `<m:sSub><m:e>${base ? convertMathNode(base) : ''}</m:e><m:sub>${postSub}</m:sub></m:sSub>`
      if (postSup) return `<m:sSup><m:e>${base ? convertMathNode(base) : ''}</m:e><m:sup>${postSup}</m:sup></m:sSup>`
      return base ? convertMathNode(base) : ''
    }

    default:
      return convertChildren(ch)
  }
}

/** 将标准 MathML 转换为 Word 原生 `<m:oMath>...</m:oMath>`。转换失败返回 undefined。 */
export function mathmlToOmml(mathml: string): string | undefined {
  if (!mathml || !mathml.includes('<math')) return undefined
  try {
    const root = parseXml(mathml.trim())
    const body = convertMathNode(root)
    if (!body.trim()) return undefined
    return `<m:oMath>${body}</m:oMath>`
  } catch {
    return undefined
  }
}

/** 将 TeX 数学公式转为 Word 原生 `<m:oMath>...</m:oMath>`。转换失败返回 undefined。 */
export function texToOmml(tex: string): string | undefined {
  if (!tex || !tex.trim()) return undefined
  try {
    const mathml = temml.renderToString(tex, { displayMode: true, throwOnError: true })
    return mathmlToOmml(mathml)
  } catch {
    return undefined
  }
}

/** 根据 Equation.math（优先原生 omml，其次 mathml，再次 tex）生成可写入 Word 段落的 `<m:oMath>...</m:oMath>`。 */
export function resolveEquationOmml(math: { tex?: string; mathml?: string; omml?: string } | undefined): string | undefined {
  if (!math) return undefined
  if (math.omml) {
    const norm = normalizeOmmlInline(math.omml)
    if (norm) return norm
  }
  if (math.mathml) {
    const fromMml = mathmlToOmml(math.mathml)
    if (fromMml) return fromMml
  }
  if (math.tex) {
    const fromTex = texToOmml(math.tex)
    if (fromTex) return fromTex
  }
  return undefined
}
