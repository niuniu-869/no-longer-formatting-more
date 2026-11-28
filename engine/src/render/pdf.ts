// PDF 后处理：把放大 10 倍排出的 PDF 整页缩回纸张大小（SPEC 3.2），并为合成粗体（-NlfmBold）注入 Word 同款 2 Tr 描边加粗。
//
// 浏览器给的页面框和 CSS 的纸张大小差零点几 pt（Chrome 148：A4 出来是 595.328 × 841.856），
// 这里缩放后再按纸张上沿对齐、把页面框设成档案的纸张大小，让坐标从纸张左上角量起。
// 对没有原生粗体字库的中文字体，我们用单字体 CID TrueType 副本（后缀 -NlfmBold）替代 Skia 的 Type 3 合成粗体，
// 在这里只对引用了 -NlfmBold 的 BT...ET 文本块用 q...Q 隔离注入 `2 Tr 1 j <0.032*size> w`，
// 既保证视觉笔画真实加粗且不污染页面横线线宽，又保持文字层单遍提取、0 个 Type 3 字体爆炸。

import { deflateSync } from 'node:zlib'
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef } from 'pdf-lib'
import { SYNTH_BOLD_SUFFIX } from '../fonts.ts'
import { U } from './css.ts'

/** CSS px 在 PDF 里是 0.75pt；放大 U 倍排，缩回要乘 1 / (0.75 U)。U = 10 时是 2/15。 */
export const SHRINK = 1 / (0.75 * U)

/** Word 中文字体描边加粗比例：线宽约为字号的 3.2%（清晰饱满且远高于量具 1% 判定门槛）。 */
const SYNTH_BOLD_STROKE_RATIO = 0.032

const SYNTH_BOLD_FONT_RE = new RegExp(`${SYNTH_BOLD_SUFFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')

function collectSynthBoldFontKeys(doc: PDFDocument, resources: PDFDict | undefined): Set<string> {
  const keys = new Set<string>()
  if (!resources) return keys
  const fontObj = resources.get(PDFName.of('Font'))
  const fontDict = fontObj ? doc.context.lookupMaybe(fontObj, PDFDict) : undefined
  if (!fontDict) return keys
  for (const [key, val] of fontDict.entries()) {
    const f = doc.context.lookupMaybe(val, PDFDict)
    const base = f?.get(PDFName.of('BaseFont'))
    const baseStr = base instanceof PDFName ? base.decodeText() : base?.toString() ?? ''
    if (SYNTH_BOLD_FONT_RE.test(baseStr.replace(/^\//, ''))) {
      keys.add(key.decodeText())
    }
  }
  return keys
}

interface PdfToken {
  text: string
  start: number
  end: number
  kind: 'word' | 'string' | 'hex' | 'other'
}

/** 轻量 PDF content stream 词法切分：正确跳过 (...) 括号串、<...> 十六进制串与 % 注释，不误伤任何字节内容。 */
function tokenizeContentStream(src: string): PdfToken[] {
  const tokens: PdfToken[] = []
  const n = src.length
  let i = 0
  while (i < n) {
    const ch = src.charCodeAt(i)
    if (ch <= 0x20) {
      i++
      continue
    }
    if (ch === 0x25 /* % */) {
      while (i < n && src.charCodeAt(i) !== 0x0a && src.charCodeAt(i) !== 0x0d) i++
      continue
    }
    const start = i
    if (ch === 0x28 /* ( */) {
      let depth = 1
      i++
      while (i < n && depth > 0) {
        const c = src.charCodeAt(i)
        if (c === 0x5c /* \ */) {
          i += 2
          continue
        }
        if (c === 0x28) depth++
        else if (c === 0x29) depth--
        i++
      }
      tokens.push({ text: src.slice(start, i), start, end: i, kind: 'string' })
      continue
    }
    if (ch === 0x3c /* < */) {
      if (i + 1 < n && src.charCodeAt(i + 1) === 0x3c) {
        i += 2
        tokens.push({ text: '<<', start, end: i, kind: 'other' })
      } else {
        i++
        while (i < n && src.charCodeAt(i) !== 0x3e) i++
        if (i < n) i++
        tokens.push({ text: src.slice(start, i), start, end: i, kind: 'hex' })
      }
      continue
    }
    if (ch === 0x3e /* > */ && i + 1 < n && src.charCodeAt(i + 1) === 0x3e) {
      i += 2
      tokens.push({ text: '>>', start, end: i, kind: 'other' })
      continue
    }
    if (ch === 0x5b || ch === 0x5d || ch === 0x7b || ch === 0x7d) {
      i++
      tokens.push({ text: src.slice(start, i), start, end: i, kind: 'other' })
      continue
    }
    if (ch === 0x2f /* / */) {
      i++
      while (i < n) {
        const c = src.charCodeAt(i)
        if (c <= 0x20 || c === 0x2f || c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x25) break
        i++
      }
      tokens.push({ text: src.slice(start, i), start, end: i, kind: 'word' })
      continue
    }
    while (i < n) {
      const c = src.charCodeAt(i)
      if (c <= 0x20 || c === 0x2f || c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x25) break
      i++
    }
    tokens.push({ text: src.slice(start, i), start, end: i, kind: 'word' })
  }
  return tokens
}

/**
 * 仅对引用了 `boldFontKeys` 中字体的 `BT ... ET` 块包一层 `q ... Q`，并在 `/F<n> <size> Tf` 后注入
 * `2 Tr 1 j <w> w`（切回普通字体时恢复 `0 Tr`）。外部线宽、颜色与坐标矩阵丝毫不受影响。
 */
export function injectSyntheticBoldStrokes(streamText: string, boldFontKeys: ReadonlySet<string>): string | undefined {
  if (!boldFontKeys.size) return undefined
  let anyBoldHint = false
  for (const k of boldFontKeys) {
    if (streamText.includes(`/${k}`)) {
      anyBoldHint = true
      break
    }
  }
  if (!anyBoldHint) return undefined

  const tokens = tokenizeContentStream(streamText)
  interface Edit {
    pos: number
    insert: string
  }
  const edits: Edit[] = []

  let i = 0
  while (i < tokens.length) {
    if (tokens[i]!.kind !== 'word' || tokens[i]!.text !== 'BT') {
      i++
      continue
    }
    const btIdx = i
    let etIdx = -1
    for (let j = btIdx + 1; j < tokens.length; j++) {
      if (tokens[j]!.kind === 'word' && tokens[j]!.text === 'ET') {
        etIdx = j
        break
      }
    }
    if (etIdx < 0) break

    const blockEdits: Edit[] = []
    let hasBoldInBlock = false
    let curBold = false

    for (let j = btIdx + 1; j < etIdx; j++) {
      const tk = tokens[j]!
      if (tk.kind === 'word' && tk.text === 'Tf' && j >= btIdx + 3) {
        const fontTok = tokens[j - 2]!
        const sizeTok = tokens[j - 1]!
        if (fontTok.kind === 'word' && fontTok.text.startsWith('/') && sizeTok.kind === 'word') {
          const fontKey = fontTok.text.slice(1)
          const size = Math.abs(Number(sizeTok.text))
          if (boldFontKeys.has(fontKey) && Number.isFinite(size) && size > 0) {
            hasBoldInBlock = true
            curBold = true
            const strokeW = (size * SYNTH_BOLD_STROKE_RATIO).toFixed(3)
            blockEdits.push({ pos: tk.end, insert: `\n2 Tr 1 j ${strokeW} w` })
          } else if (curBold) {
            curBold = false
            blockEdits.push({ pos: tk.end, insert: '\n0 Tr' })
          }
        }
      }
    }

    if (hasBoldInBlock) {
      edits.push({ pos: tokens[btIdx]!.start, insert: 'q\n' })
      edits.push(...blockEdits)
      edits.push({ pos: tokens[etIdx]!.end, insert: '\nQ' })
    }
    i = etIdx + 1
  }

  if (!edits.length) return undefined
  edits.sort((a, b) => a.pos - b.pos)
  let out = ''
  let last = 0
  for (const e of edits) {
    out += streamText.slice(last, e.pos) + e.insert
    last = e.pos
  }
  out += streamText.slice(last)
  return out
}

function rewriteRawStream(doc: PDFDocument, streamRef: PDFRef | PDFRawStream, boldFontKeys: ReadonlySet<string>): PDFRef | undefined {
  const looked = streamRef instanceof PDFRef ? doc.context.lookup(streamRef) : streamRef
  const stream = looked instanceof PDFRawStream ? looked : undefined
  if (!stream) return undefined
  const decodedBytes = decodePDFRawStream(stream).decode()
  const latin1 = Buffer.from(decodedBytes).toString('latin1')
  const patched = injectSyntheticBoldStrokes(latin1, boldFontKeys)
  if (!patched) return undefined
  const compressed = deflateSync(Buffer.from(patched, 'latin1'))
  const nextDict = stream.dict.clone(doc.context)
  nextDict.set(PDFName.of('Filter'), PDFName.of('FlateDecode'))
  nextDict.set(PDFName.of('Length'), PDFNumber.of(compressed.length))
  nextDict.delete(PDFName.of('DecodeParms'))
  const nextStream = PDFRawStream.of(nextDict, compressed)
  if (streamRef instanceof PDFRef) {
    doc.context.assign(streamRef, nextStream)
    return streamRef
  }
  return doc.context.register(nextStream)
}

function applySynthBoldToResources(doc: PDFDocument, resources: PDFDict | undefined, visited: Set<string>): Set<string> {
  const keys = collectSynthBoldFontKeys(doc, resources)
  if (!resources) return keys
  const xObj = resources.get(PDFName.of('XObject'))
  const xDict = xObj ? doc.context.lookupMaybe(xObj, PDFDict) : undefined
  if (!xDict) return keys
  for (const [, val] of xDict.entries()) {
    if (!(val instanceof PDFRef)) continue
    const refTag = val.toString()
    if (visited.has(refTag)) continue
    visited.add(refTag)
    const formObj = doc.context.lookup(val)
    const form = formObj instanceof PDFRawStream ? formObj : undefined
    if (!form) continue
    const subtype = form.dict.get(PDFName.of('Subtype'))
    if (subtype?.toString() !== '/Form') continue
    const formResObj = form.dict.get(PDFName.of('Resources'))
    const formRes = formResObj ? doc.context.lookupMaybe(formResObj, PDFDict) : undefined
    const formKeys = applySynthBoldToResources(doc, formRes ?? resources, visited)
    if (formKeys.size > 0) rewriteRawStream(doc, val, formKeys)
  }
  return keys
}

function applySyntheticBoldInPdf(doc: PDFDocument): void {
  const visited = new Set<string>()
  for (const page of doc.getPages()) {
    const resources = page.node.Resources()
    const boldKeys = applySynthBoldToResources(doc, resources, visited)
    if (!boldKeys.size) continue
    const contents = page.node.Contents()
    if (!contents) continue
    if (contents instanceof PDFRef) {
      const target = doc.context.lookup(contents)
      if (target instanceof PDFRawStream) {
        rewriteRawStream(doc, contents, boldKeys)
      } else if (target instanceof PDFArray) {
        for (let i = 0; i < target.size(); i++) {
          const item = target.get(i)
          if (item instanceof PDFRef) rewriteRawStream(doc, item, boldKeys)
        }
      }
    } else if (contents instanceof PDFRawStream) {
      const newRef = rewriteRawStream(doc, contents, boldKeys)
      if (newRef) page.node.set(PDFName.of('Contents'), newRef)
    } else if (contents instanceof PDFArray) {
      for (let i = 0; i < contents.size(); i++) {
        const item = contents.get(i)
        if (item instanceof PDFRef) rewriteRawStream(doc, item, boldKeys)
        else if (item instanceof PDFRawStream) {
          const newRef = rewriteRawStream(doc, item, boldKeys)
          if (newRef) contents.set(i, newRef)
        }
      }
    }
  }
}

export async function shrinkToPaper(big: Uint8Array, paper: { width: number; height: number }): Promise<Uint8Array> {
  const doc = await PDFDocument.load(big)
  applySyntheticBoldInPdf(doc)
  for (const page of doc.getPages()) {
    const { height } = page.getSize()
    page.scale(SHRINK, SHRINK)
    // 缩放后的页面高和纸张高的差，往上挪，保持内容相对纸张上沿的位置
    page.translateContent(0, paper.height - height * SHRINK)
    page.setMediaBox(0, 0, paper.width, paper.height)
    page.setCropBox(0, 0, paper.width, paper.height)
  }
  doc.setProducer('nlfm-engine')
  doc.setCreator('nlfm-engine')
  return doc.save()
}
