// 最小的 XML 解析：够读 OOXML（docx 里的 document.xml、styles.xml……）。
// 元素名和属性名按命名空间换成固定前缀（w:、m:、wp:、a:……），这样不管生成器用什么前缀都能认。
// 文字原样保留（不折叠空白），实体按 XML 规则解码。不处理 DTD。

export interface XEl {
  name: string
  attrs: Record<string, string>
  children: XNode[]
}
export type XNode = XEl | string

const NS: Record<string, string> = {
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main': 'w',
  'http://purl.oclc.org/ooxml/wordprocessingml/main': 'w',
  'http://schemas.openxmlformats.org/officeDocument/2006/math': 'm',
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships': 'r',
  'http://purl.oclc.org/ooxml/officeDocument/relationships': 'r',
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing': 'wp',
  'http://schemas.openxmlformats.org/drawingml/2006/main': 'a',
  'http://schemas.openxmlformats.org/drawingml/2006/picture': 'pic',
  'http://schemas.openxmlformats.org/drawingml/2006/chart': 'c',
  'http://schemas.openxmlformats.org/markup-compatibility/2006': 'mc',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingShape': 'wps',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup': 'wpg',
  'http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas': 'wpc',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:schemas-microsoft-com:office:office': 'o',
  'http://schemas.openxmlformats.org/package/2006/relationships': 'pr',
  'http://www.w3.org/XML/1998/namespace': 'xml',
}

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }
function decode(s: string): string {
  if (!s.includes('&')) return s
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === '#') return String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? Number.parseInt(e.slice(2), 16) : Number(e.slice(1)))
    return ENT[e] ?? m
  })
}

const ATTR = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g

export function parseXml(src: string): XEl {
  const root: XEl = { name: '#root', attrs: {}, children: [] }
  const stack: { el: XEl; ns: Map<string, string> }[] = [{ el: root, ns: new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]) }]
  const canon = (qname: string, ns: Map<string, string>, isAttr: boolean): string => {
    const k = qname.indexOf(':')
    const prefix = k < 0 ? '' : qname.slice(0, k)
    const local = k < 0 ? qname : qname.slice(k + 1)
    if (!prefix && isAttr) return local
    const uri = ns.get(prefix)
    const p = uri ? (NS[uri] ?? prefix) : prefix
    return p ? `${p}:${local}` : local
  }
  let i = 0
  const n = src.length
  while (i < n) {
    const lt = src.indexOf('<', i)
    if (lt < 0) {
      pushText(stack.at(-1)!.el, decode(src.slice(i)))
      break
    }
    if (lt > i) pushText(stack.at(-1)!.el, decode(src.slice(i, lt)))
    if (src.startsWith('<?', lt)) {
      i = src.indexOf('?>', lt) + 2
    } else if (src.startsWith('<!--', lt)) {
      i = src.indexOf('-->', lt) + 3
    } else if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt)
      pushText(stack.at(-1)!.el, src.slice(lt + 9, end))
      i = end + 3
    } else if (src.startsWith('<!', lt)) {
      i = src.indexOf('>', lt) + 1
    } else if (src[lt + 1] === '/') {
      const gt = src.indexOf('>', lt)
      if (stack.length > 1) stack.pop()
      i = gt + 1
    } else {
      // 开始标签：属性值里可能有 '>'，按引号找结尾
      let j = lt + 1
      let q = ''
      for (; j < n; j++) {
        const c = src[j]
        if (q) {
          if (c === q) q = ''
        } else if (c === '"' || c === "'") q = c
        else if (c === '>') break
      }
      const selfClose = src[j - 1] === '/'
      const body = src.slice(lt + 1, selfClose ? j - 1 : j)
      const sp = body.search(/\s/)
      const qname = sp < 0 ? body : body.slice(0, sp)
      const rawAttrs: [string, string][] = []
      const parent = stack.at(-1)!
      let ns = parent.ns
      if (sp >= 0) {
        for (const m of body.slice(sp).matchAll(ATTR)) {
          const k = m[1]!
          const v = decode(m[3] ?? m[4] ?? '')
          if (k === 'xmlns' || k.startsWith('xmlns:')) {
            if (ns === parent.ns) ns = new Map(parent.ns)
            ns.set(k === 'xmlns' ? '' : k.slice(6), v)
          } else rawAttrs.push([k, v])
        }
      }
      const el: XEl = { name: canon(qname, ns, false), attrs: {}, children: [] }
      for (const [k, v] of rawAttrs) el.attrs[canon(k, ns, true)] = v
      parent.el.children.push(el)
      if (!selfClose) stack.push({ el, ns })
      i = j + 1
    }
  }
  const top = root.children.find((c): c is XEl => typeof c !== 'string')
  if (!top) throw new Error('XML 里没有元素')
  return top
}

function pushText(el: XEl, s: string) {
  if (!s) return
  const last = el.children.at(-1)
  if (typeof last === 'string') el.children[el.children.length - 1] = last + s
  else el.children.push(s)
}

// ---------------------------------------------------------------- 取值的小工具

export const kids = (el: XEl | undefined, name?: string): XEl[] =>
  el ? (el.children.filter((c) => typeof c !== 'string' && (!name || c.name === name)) as XEl[]) : []

export const kid = (el: XEl | undefined, name: string): XEl | undefined =>
  el?.children.find((c): c is XEl => typeof c !== 'string' && c.name === name)

/** 按路径往下找第一个，如 path(el, 'w:pPr', 'w:jc')。 */
export function path(el: XEl | undefined, ...names: string[]): XEl | undefined {
  let cur = el
  for (const n of names) cur = kid(cur, n)
  return cur
}

/** 所有后代里名字匹配的元素（深度优先、文档顺序）。 */
export function descendants(el: XEl, name: string, out: XEl[] = []): XEl[] {
  for (const c of el.children) {
    if (typeof c === 'string') continue
    if (c.name === name) out.push(c)
    descendants(c, name, out)
  }
  return out
}

/** 元素下面全部文字（不分元素）。 */
export function allText(el: XEl): string {
  let s = ''
  for (const c of el.children) s += typeof c === 'string' ? c : allText(c)
  return s
}

/** OOXML 的开关属性：<w:b/>、<w:b w:val="1"/> 为真，val 为 0/false/off/none 为假，没有元素为 undefined。 */
export function onOff(el: XEl | undefined): boolean | undefined {
  if (!el) return undefined
  const v = el.attrs['w:val']
  return v === undefined || !['0', 'false', 'off', 'none'].includes(v)
}
