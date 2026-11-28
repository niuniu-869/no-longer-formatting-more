/**
 * 子 agent 写的样式（format/*.css）和固定页（format/pages/*.html，封面 agent 的草稿也从这里进来）里的 font-family，
 * 并进排版前由代码按字体表核对（P15 续）。字体表里没有的名字，浏览器会去拿系统字体：系统的中文字体常常整份嵌成 Type3，
 * 文字层取出来是康熙部首（“⽰例⼤学”），交付前核对没过、整篇失败。引擎给字体表的每个字体都加了真实名字的别名（宋体、SimSun、
 * FangSong……），这里是另一层，不靠别名表全不全：认不出的名字换成同一类的已有字体（方正小标宋 → 宋体，STFangsong → 仿宋，
 * 微软雅黑 → 黑体，serif → 宋体），认不出类的换成这一处的字体（调用方给，没有就用宋体、字体表第一个）。
 * 只看 font-family（font 简写不拆）；CSS 关键字（inherit 之类）和引擎自己的族名（nf0、fx1……）不动。
 */

import { fontKey } from './buildfix.ts'

export interface FontFamilyFix {
  from: string
  /** 换成的字体；没有（字体表是空的）时这一个名字拿掉。 */
  to?: string
}

const KEYWORDS = new Set(['inherit', 'initial', 'unset', 'revert', 'revert-layer'])
const ENGINE_FAMILY = /^(nf|fx|tf|pg|tc|nff)\d+$/

/** 同一类的字体（字体表里的名字）。认不出类的返回 undefined。 */
function kindOf(name: string): string | undefined {
  const x = name.toLowerCase()
  if (/仿宋|fangsong|fang ?song/.test(x)) return '仿宋'
  if (/楷|kai/.test(x)) return '楷体'
  if (/黑|hei|yahei|雅黑|sans|gothic|等线|dengxian/.test(x)) return '黑体'
  if (/宋|song|serif|ming|明朝|mincho/.test(x)) return '宋体'
  if (/times|termes/.test(x)) return 'Times New Roman'
  if (/arial|helvetica/.test(x)) return 'Arial'
  if (/courier|mono/.test(x)) return 'Courier New'
  return undefined
}

/** 字体表的名字和它的各种写法（不区分大小写、空格、连字符）→ 字体表的名字。 */
function knownNames(fonts: readonly string[], aliases: Readonly<Record<string, readonly string[]>>): Map<string, string> {
  const out = new Map<string, string>()
  for (const f of fonts) for (const a of [f, ...(aliases[f] ?? [])]) out.set(fontKey(a), f)
  return out
}

/** 一条 font-family 的值（不含 !important）：逐个名字核对，返回新值和改了什么。 */
function fixList(value: string, known: Map<string, string>, fonts: readonly string[], fallback: string | undefined, quote: '"' | "'"): { value: string; fixes: FontFamilyFix[] } {
  const fixes: FontFamilyFix[] = []
  const names = value.split(',').map((s) => s.trim()).filter(Boolean)
  const out: string[] = []
  const has = new Set(fonts)
  const last = [fallback, '宋体', fonts[0]].find((x): x is string => !!x && has.has(x))
  for (const raw of names) {
    const bare = raw.replace(/^(["'])([\s\S]*)\1$/, '$2').replace(/&quot;|&#34;|&#39;/g, '').trim()
    if (!bare) continue
    if (KEYWORDS.has(bare.toLowerCase()) || ENGINE_FAMILY.test(bare) || known.has(fontKey(bare))) {
      if (!out.includes(raw)) out.push(raw)
      continue
    }
    const k = kindOf(bare)
    const to = k && has.has(k) ? k : last
    fixes.push({ from: bare, ...(to ? { to } : {}) })
    if (to) {
      const q = `${quote}${to}${quote}`
      if (!out.some((x) => x.replace(/^(["'])([\s\S]*)\1$/, '$2') === to)) out.push(q)
    }
  }
  return { value: out.join(', '), fixes }
}

/** CSS 文本里的每条 font-family 声明。 */
function fixCss(css: string, known: Map<string, string>, fonts: readonly string[], fallback: string | undefined, quote: '"' | "'"): { text: string; fixes: FontFamilyFix[] } {
  const fixes: FontFamilyFix[] = []
  const text = css.replace(/(font-family\s*:\s*)([^;}]*)/gi, (whole, head: string, body: string) => {
    const m = /^([\s\S]*?)(\s*!\s*important\s*)?$/i.exec(body)!
    const r = fixList(m[1]!, known, fonts, fallback, quote)
    if (!r.fixes.length) return whole
    fixes.push(...r.fixes)
    // 一个名字都不剩（字体表是空的）：整条声明不要
    return r.value ? `${head}${r.value}${m[2] ?? ''}` : ''
  })
  return { text, fixes }
}

/**
 * 核对一份样式或固定页（kind 'css' | 'html'）。html 查 <style> 里的和 style="" 属性里的。
 * fallback 是这一处的字体（档案里这个部位的字体），认不出类的名字换成它。
 */
export function fixFontFamilies(text: string, kind: 'css' | 'html', fonts: readonly string[], aliases: Readonly<Record<string, readonly string[]>>, fallback?: string): { text: string; fixes: FontFamilyFix[] } {
  const known = knownNames(fonts, aliases)
  if (kind === 'css') return fixCss(text, known, fonts, fallback, '"')
  const fixes: FontFamilyFix[] = []
  let out = text.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_w, a: string, body: string, b: string) => {
    const r = fixCss(body, known, fonts, fallback, '"')
    fixes.push(...r.fixes)
    return `${a}${r.text}${b}`
  })
  out = out.replace(/(\sstyle\s*=\s*)(["'])([\s\S]*?)\2/gi, (_w, a: string, q: string, body: string) => {
    const r = fixCss(body, known, fonts, fallback, q === '"' ? "'" : '"')
    fixes.push(...r.fixes)
    return `${a}${q}${r.text}${q}`
  })
  return { text: out, fixes }
}

/** 交付说明里的一句：“方正小标宋”→宋体、“XX”拿掉。 */
export function fontFixText(fixes: readonly FontFamilyFix[]): string {
  const seen = new Set<string>()
  const parts: string[] = []
  for (const f of fixes) {
    const s = f.to ? `“${f.from}”换成“${f.to}”` : `“${f.from}”拿掉`
    if (!seen.has(s)) { seen.add(s); parts.push(s) }
  }
  return parts.join('、')
}

function sanitizeDeclValueUnits(propLower: string, valRaw: string, fixes: string[]): { drop: boolean; value: string } {
  let out = ''
  let i = 0
  let drop = false
  while (i < valRaw.length) {
    if (valRaw[i] === '/' && valRaw[i + 1] === '*') {
      const end = valRaw.indexOf('*/', i + 2)
      if (end < 0) { out += valRaw.slice(i); break }
      out += valRaw.slice(i, end + 2)
      i = end + 2
      continue
    }
    if (valRaw[i] === '"' || valRaw[i] === "'") {
      const q = valRaw[i]!
      let j = i + 1
      while (j < valRaw.length) {
        if (valRaw[j] === '\\') { j += 2; continue }
        if (valRaw[j] === q) { j += 1; break }
        j += 1
      }
      out += valRaw.slice(i, j)
      i = j
      continue
    }
    const urlMatch = /^url\s*\(/i.exec(valRaw.slice(i))
    if (urlMatch && (i === 0 || !/[A-Za-z0-9_-]/.test(valRaw[i - 1]!))) {
      let j = i + urlMatch[0].length
      let depth = 1
      while (j < valRaw.length && depth > 0) {
        if (valRaw[j] === '\\') { j += 2; continue }
        if (valRaw[j] === '"' || valRaw[j] === "'") {
          const q = valRaw[j]!
          j += 1
          while (j < valRaw.length) {
            if (valRaw[j] === '\\') { j += 2; continue }
            if (valRaw[j] === q) { j += 1; break }
            j += 1
          }
          continue
        }
        if (valRaw[j] === '(') depth += 1
        else if (valRaw[j] === ')') depth -= 1
        j += 1
      }
      out += valRaw.slice(i, j)
      i = j
      continue
    }
    const prev = i > 0 ? valRaw[i - 1]! : ''
    const unitMatch = /^(-?\d+(?:\.\d+)?)(pt|mm|cm|px)\b/i.exec(valRaw.slice(i))
    if (unitMatch && !(unitMatch[1]!.startsWith('-') ? /[A-Za-z0-9_-]/.test(prev) : /[A-Za-z0-9_.-]/.test(prev))) {
      const numStr = unitMatch[1]!
      const unitLower = unitMatch[2]!.toLowerCase()
      const n = Number(numStr)
      if (unitLower === 'pt' || unitLower === 'mm' || unitLower === 'cm') {
        const pt = unitLower === 'mm' ? (n * 72) / 25.4 : unitLower === 'cm' ? (n * 72) / 2.54 : n
        const px = Math.round(pt * 10 * 1000) / 1000
        if (propLower === 'font-size' && px > 0 && px < 50) {
          fixes.push(`移除小于5磅的异常微缩font-size（${numStr}${unitMatch[2]}）`)
          drop = true
        } else {
          fixes.push(`${propLower}的${numStr}${unitMatch[2]}换算为${px}px`)
          out += `${px}px`
        }
      } else if (propLower === 'font-size' && n > 0 && n < 50) {
        if (n >= 5 && n <= 48) {
          const scaled = Math.round(n * 10 * 1000) / 1000
          fixes.push(`font-size的${numStr}px按10倍排版换算为${scaled}px`)
          out += `${scaled}px`
        } else {
          fixes.push(`移除异常微缩font-size（${numStr}px）`)
          drop = true
        }
      } else {
        out += unitMatch[0]
      }
      i += unitMatch[0].length
      continue
    }
    out += valRaw[i]!
    i += 1
  }
  return { drop, value: out }
}

/** 修复手写或模型生成 CSS 中声明末尾漏写分号导致下一行 font-size/text-align 被浏览器整条丢弃的问题。 */
function repairMissingSemicolons(css: string): { text: string; fixed: boolean } {
  const next = css.replace(
    /((?:^|[{\n;])[ \t]*(?:--[\w-]+|-?[a-zA-Z][\w-]*)[ \t]*:[ \t]*[^\n;{}]+?)(?=[ \t]*\r?\n[ \t]*(?:--[\w-]+|-?[a-zA-Z][\w-]*)[ \t]*:)/g,
    (m) => (/[,\\(]$/.test(m.trimEnd()) ? m : `${m};`),
  )
  return { text: next, fixed: next !== css }
}

/**
 * 10 倍缩放排版引擎（1px = 0.1pt）中自定义 CSS 的单位换算与微缩字号防护（G-04）：
 * - 修复声明末尾漏写分号导致的属性吞并；
 * - 将声明值（排除选择器、注释、字符串、url()）里的 pt / mm / cm 换算为 10x px；
 * - 对 font-size < 50px（成品 < 5pt）：[5, 48]px 按网页 1x 误写换算为 * 10 px，其余异常微缩声明直接移除。
 */
export function sanitizeCustomCssUnits(rawCss: string): { text: string; fixes: string[] } {
  const fixes: string[] = []
  if (!rawCss) return { text: rawCss, fixes }
  const repaired = repairMissingSemicolons(rawCss)
  if (repaired.fixed) fixes.push('补齐自定义CSS声明末尾漏写的分号')
  const css = repaired.text
  let out = ''
  let i = 0
  let braceDepth = 0
  while (i < css.length) {
    let stmt = ''
    let parenDepth = 0
    while (i < css.length) {
      if (css[i] === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2)
        if (end < 0) { stmt += css.slice(i); i = css.length; break }
        stmt += css.slice(i, end + 2)
        i = end + 2
        continue
      }
      if (css[i] === '"' || css[i] === "'") {
        const q = css[i]!
        let j = i + 1
        while (j < css.length) {
          if (css[j] === '\\') { j += 2; continue }
          if (css[j] === q) { j += 1; break }
          j += 1
        }
        stmt += css.slice(i, j)
        i = j
        continue
      }
      const ch = css[i]!
      if (ch === '(') { parenDepth += 1; stmt += ch; i += 1; continue }
      if (ch === ')') { parenDepth = Math.max(0, parenDepth - 1); stmt += ch; i += 1; continue }
      if (parenDepth === 0 && (ch === '{' || ch === '}' || ch === ';')) break
      stmt += ch
      i += 1
    }
    const term = i < css.length ? css[i]! : ''
    if (term) i += 1
    if (term === '{') {
      braceDepth += 1
      out += stmt + term
      continue
    }
    let droppedDecl = false
    if (braceDepth > 0) {
      let colon = -1
      let pDepth = 0
      for (let k = 0; k < stmt.length; k += 1) {
        if (stmt[k] === '/' && stmt[k + 1] === '*') {
          const end = stmt.indexOf('*/', k + 2)
          k = end < 0 ? stmt.length : end + 1
          continue
        }
        if (stmt[k] === '"' || stmt[k] === "'") {
          const q = stmt[k]!
          k += 1
          while (k < stmt.length) {
            if (stmt[k] === '\\') { k += 1; continue }
            if (stmt[k] === q) break
            k += 1
          }
          continue
        }
        if (stmt[k] === '(') pDepth += 1
        else if (stmt[k] === ')') pDepth = Math.max(0, pDepth - 1)
        else if (stmt[k] === ':' && pDepth === 0) { colon = k; break }
      }
      if (colon > 0) {
        const propRaw = stmt.slice(0, colon)
        const propClean = propRaw.replace(/\/\*[\s\S]*?\*\//g, '').trim()
        if (/^(?:--[\w-]+|-?[A-Za-z_][\w-]*)$/.test(propClean)) {
          const r = sanitizeDeclValueUnits(propClean.toLowerCase(), stmt.slice(colon + 1), fixes)
          if (r.drop) droppedDecl = true
          else stmt = `${propRaw}:${r.value}`
        }
      }
    }
    if (term === '}') braceDepth = Math.max(0, braceDepth - 1)
    if (droppedDecl) {
      const leadWs = /^\s*/.exec(stmt)?.[0] ?? ''
      out += term === '}' ? `${leadWs}}` : ''
    } else {
      out += stmt + term
    }
  }
  return { text: out, fixes: [...new Set(fixes)] }
}

/**
 * 固定页 HTML（format/pages/*.html）同样在 10 倍缩放画布（1px = 0.1pt）中渲染后整体缩回 1/10：
 * 将 <style> 块和内联 style="" 属性中的 pt / mm / cm 及 5–48px 网页字号换算为 10x px，避免渲染成 1/10 微缩蚂蚁字。
 */
export function sanitizeCustomHtmlUnits(html: string): { text: string; fixes: string[] } {
  const fixes: string[] = []
  if (!html) return { text: html, fixes }
  let out = html.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_w, open: string, body: string, close: string) => {
    const r = sanitizeCustomCssUnits(body)
    fixes.push(...r.fixes)
    return `${open}${r.text}${close}`
  })
  out = out.replace(/(\sstyle\s*=\s*)(["'])([\s\S]*?)\2/gi, (_w, attr: string, q: string, body: string) => {
    const wrapped = sanitizeCustomCssUnits(`x{${body}}`)
    fixes.push(...wrapped.fixes)
    const inner = /^x\{([\s\S]*)\}$/.exec(wrapped.text)?.[1] ?? body
    return `${attr}${q}${inner}${q}`
  })
  return { text: out, fixes: [...new Set(fixes)] }
}
