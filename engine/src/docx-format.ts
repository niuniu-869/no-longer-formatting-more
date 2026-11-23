// 面向子 agent 的 Word 格式报告。只读 OOXML，不执行宏或外部内容。
import fs from 'node:fs'
import { docFormatFallback, ensureDocAsDocx, extractDocComments } from './ingest/doc.ts'
import { allText, descendants, kid, kids, onOff, parseXml, path, type XEl } from './ingest/xml.ts'
import { readZip } from './ingest/zip.ts'

type Any = Record<string, unknown>
type Props = { font?: { cjk?: string; latin?: string }; sizePt?: number; sizeName?: string; bold?: boolean; italic?: boolean; align?: string; indent?: { firstChars?: number; hangingChars?: number; firstPt?: number; hangingPt?: number }; spacing?: { beforePt?: number; afterPt?: number; line?: number; lineRule?: string; multiple?: number; fixedPt?: number } }
type Layered = { value: unknown; from: 'document-default' | 'style' | 'direct' | 'none' }

const FONT_NAMES: Record<string, number> = { 初号: 42, 小初: 36, 一号: 26, 小一: 24, 二号: 22, 小二: 18, 三号: 16, 小三: 15, 四号: 14, 小四: 12, 五号: 10.5, 小五: 9, 六号: 7.5, 小六: 6.5, 七号: 5.5, 八号: 5 }
const sizeName = (pt: number | undefined) => {
  if (pt === undefined) return undefined
  const hit = Object.entries(FONT_NAMES).find(([, v]) => Math.abs(v - pt) < 0.01)
  return hit?.[0]
}
const twips = (v: string | undefined) => (v === undefined ? undefined : Number(v) / 20)
const halfPoints = (v: string | undefined) => (v === undefined ? undefined : Number(v) / 2)
const num = (v: string | undefined) => (v === undefined ? undefined : Number(v))
const json = (v: unknown) => JSON.parse(JSON.stringify(v))
const text = (el: XEl | undefined) => (el ? allText(el) : '')
const attr = (el: XEl | undefined, key: string) => (key === 'id' ? el?.attrs['r:id'] ?? el?.attrs['w:id'] ?? el?.attrs[key] : el?.attrs[`w:${key}`] ?? el?.attrs[key])

function rProps(r: XEl | undefined): Props {
  if (!r) return {}
  const rf = kid(r, 'w:rFonts')
  const sz = halfPoints(attr(kid(r, 'w:sz'), 'val'))
  return {
    ...(rf && (attr(rf, 'eastAsia') || attr(rf, 'ascii') || attr(rf, 'hAnsi')) ? { font: { ...(attr(rf, 'eastAsia') ? { cjk: attr(rf, 'eastAsia') } : {}), ...(attr(rf, 'ascii') || attr(rf, 'hAnsi') ? { latin: attr(rf, 'ascii') ?? attr(rf, 'hAnsi') } : {}) } } : {}),
    ...(sz !== undefined ? { sizePt: sz, sizeName: sizeName(sz) } : {}),
    ...(onOff(kid(r, 'w:b')) !== undefined ? { bold: onOff(kid(r, 'w:b')) } : {}),
    ...(onOff(kid(r, 'w:i')) !== undefined ? { italic: onOff(kid(r, 'w:i')) } : {}),
  }
}

function pProps(p: XEl | undefined): Props {
  if (!p) return {}
  const ind = kid(p, 'w:ind')
  const sp = kid(p, 'w:spacing')
  const line = num(attr(sp, 'line'))
  const lineRule = attr(sp, 'lineRule')
  return {
    ...(kid(p, 'w:jc') ? { align: attr(kid(p, 'w:jc'), 'val') } : {}),
    ...(ind ? { indent: { ...(num(attr(ind, 'firstLineChars')) !== undefined ? { firstChars: num(attr(ind, 'firstLineChars'))! / 100 } : {}), ...(num(attr(ind, 'hangingChars')) !== undefined ? { hangingChars: num(attr(ind, 'hangingChars'))! / 100 } : {}), ...(twips(attr(ind, 'firstLine')) !== undefined ? { firstPt: twips(attr(ind, 'firstLine')) } : {}), ...(twips(attr(ind, 'hanging')) !== undefined ? { hangingPt: twips(attr(ind, 'hanging')) } : {}) } } : {}),
    ...(sp ? { spacing: { ...(twips(attr(sp, 'before')) !== undefined ? { beforePt: twips(attr(sp, 'before')) } : {}), ...(twips(attr(sp, 'after')) !== undefined ? { afterPt: twips(attr(sp, 'after')) } : {}), ...(line !== undefined ? { line, lineRule, ...(lineRule === 'auto' ? { multiple: line / 240 } : { fixedPt: line / 20 }) } : {}) } } : {}),
  }
}

function mergeProps(...xs: Props[]): Props {
  const out: Props = {}
  for (const x of xs) {
    if (x.font) out.font = { ...(out.font ?? {}), ...x.font }
    for (const k of ['sizePt', 'sizeName', 'bold', 'italic', 'align'] as const) if (x[k] !== undefined) (out as Any)[k] = x[k]
    if (x.indent) out.indent = { ...(out.indent ?? {}), ...x.indent }
    if (x.spacing) out.spacing = { ...(out.spacing ?? {}), ...x.spacing }
  }
  if (out.sizePt !== undefined) out.sizeName = sizeName(out.sizePt)
  return out
}

function styleId(s: XEl | undefined) { return attr(kid(s, 'w:pStyle'), 'val') }
function styleName(s: XEl | undefined) { return attr(kid(s, 'w:name'), 'val') }

function relations(xml: XEl | undefined) {
  const out = new Map<string, string>()
  for (const r of kids(xml, 'pr:Relationship')) out.set(r.attrs.Id ?? r.attrs['r:Id'] ?? '', r.attrs.Target ?? '')
  return out
}

function paraText(p: XEl) {
  return descendants(p, 'w:t').map((x) => text(x)).join('') + descendants(p, 'w:tab').map(() => '\t').join('')
}

function visibleBorders(el: XEl | undefined) {
  if (!el) return false
  return kids(el).some((x) => x.name.startsWith('w:') && x.name !== 'w:insideH' && x.name !== 'w:insideV' && !['nil', 'none', '0'].includes(attr(x, 'val') ?? ''))
}

function sectionInfo(sect: XEl, index: number, headers: Any, footers: Any) {
  const sz = kid(sect, 'w:pgSz')
  const mar = kid(sect, 'w:pgMar')
  const orient = attr(sz, 'orient') ?? 'portrait'
  const width = twips(attr(sz, 'w'))
  const height = twips(attr(sz, 'h'))
  return {
    index,
    page: { widthPt: width, heightPt: height, paper: width && height ? (orient === 'landscape' ? `${height} × ${width} pt` : `${width} × ${height} pt`) : undefined, orientation: orient },
    margins: { topPt: twips(attr(mar, 'top')), bottomPt: twips(attr(mar, 'bottom')), leftPt: twips(attr(mar, 'left')), rightPt: twips(attr(mar, 'right')), gutterPt: twips(attr(mar, 'gutter')), headerPt: twips(attr(mar, 'header')), footerPt: twips(attr(mar, 'footer')) },
    differentFirstPage: !!kid(sect, 'w:titlePg'),
    differentOddEven: false,
    headers,
    footers,
  }
}

function sectionXmls(doc: XEl) {
  const out: XEl[] = []
  for (const p of descendants(doc, 'w:p')) {
    const s = kid(kid(p, 'w:pPr'), 'w:sectPr')
    if (s) out.push(s)
  }
  const body = kid(doc, 'w:body')
  const last = kid(body, 'w:sectPr')
  if (last && !out.includes(last)) out.push(last)
  return out.length ? out : [{ name: 'w:sectPr', attrs: {}, children: [] }]
}

function finalWithSources(defaults: Props, style: Props, direct: Props) {
  const keys = ['font', 'sizePt', 'sizeName', 'bold', 'italic', 'align', 'indent', 'spacing'] as const
  const out: Any = {}
  for (const k of keys) {
    const d = (direct as Any)[k], s = (style as Any)[k], b = (defaults as Any)[k]
    const v = d ?? s ?? b
    if (v !== undefined) out[k] = { value: json(v), from: d !== undefined ? 'direct' : s !== undefined ? 'style' : b !== undefined ? 'document-default' : 'none' }
  }
  return out
}

function readPart(zip: Map<string, { read(): Buffer }>, name: string) {
  const e = zip.get(name)
  return e ? parseXml(e.read().toString('utf8')) : undefined
}

export interface DocxComment {
  id: string
  author?: string
  date?: string
  paragraphIndex?: number
  anchorText: string
  text: string
}

function parseCommentsFromXml(
  docXml: XEl,
  commentsXml: XEl | undefined,
): { comments: DocxComment[]; byPara: Map<number, { id: string; text: string; author?: string }[]> } {
  const byPara = new Map<number, { id: string; text: string; author?: string }[]>()
  if (!commentsXml) return { comments: [], byPara }

  const rawComments = new Map<string, { id: string; author?: string; date?: string; text: string }>()
  const commentEls = [...kids(commentsXml, 'w:comment'), ...descendants(commentsXml, 'w:comment')]
  for (const c of commentEls) {
    const id = attr(c, 'id')
    if (!id || rawComments.has(id)) continue
    const pTexts = descendants(c, 'w:p')
      .map((p) => paraText(p).replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    const body = (pTexts.length ? pTexts.join('\n') : text(c).replace(/\s+/g, ' ').trim()).trim()
    if (!body) continue
    const author = attr(c, 'author')?.trim()
    const date = attr(c, 'date')?.trim()
    rawComments.set(id, {
      id,
      ...(author ? { author } : {}),
      ...(date ? { date } : {}),
      text: body,
    })
  }
  if (!rawComments.size) return { comments: [], byPara }

  const activeIds = new Set<string>()
  const rangeSnippets = new Map<string, string[]>()
  const firstPara = new Map<string, { index: number; text: string }>()

  const walkAnchor = (el: XEl, pIndex: number, pTxt: string): void => {
    if (el.name === 'w:commentRangeStart') {
      const cid = attr(el, 'id')
      if (cid && rawComments.has(cid)) {
        activeIds.add(cid)
        if (!firstPara.has(cid)) firstPara.set(cid, { index: pIndex, text: pTxt })
      }
      return
    }
    if (el.name === 'w:commentRangeEnd') {
      const cid = attr(el, 'id')
      if (cid) activeIds.delete(cid)
      return
    }
    if (el.name === 'w:commentReference') {
      const cid = attr(el, 'id')
      if (cid && rawComments.has(cid) && !firstPara.has(cid)) {
        firstPara.set(cid, { index: pIndex, text: pTxt })
      }
      return
    }
    if (el.name === 'w:t') {
      const seg = text(el)
      if (seg && activeIds.size) {
        for (const cid of activeIds) {
          const arr = rangeSnippets.get(cid) ?? []
          arr.push(seg)
          rangeSnippets.set(cid, arr)
        }
      }
      return
    }
    for (const child of kids(el)) walkAnchor(child, pIndex, pTxt)
  }

  const allParas = descendants(docXml, 'w:p')
  allParas.forEach((p, idx) => {
    const pIndex = idx + 1
    const pTxt = paraText(p).replace(/\s+/g, ' ').trim()
    walkAnchor(p, pIndex, pTxt)
  })

  const comments: DocxComment[] = []
  for (const [cid, info] of rawComments) {
    const pHit = firstPara.get(cid)
    const spanTxt = (rangeSnippets.get(cid) ?? []).join('').replace(/\s+/g, ' ').trim()
    const anchorText = spanTxt || pHit?.text || ''
    const entry: DocxComment = {
      id: cid,
      ...(info.author ? { author: info.author } : {}),
      ...(info.date ? { date: info.date } : {}),
      ...(pHit ? { paragraphIndex: pHit.index } : {}),
      anchorText,
      text: info.text,
    }
    comments.push(entry)
    if (pHit) {
      const list = byPara.get(pHit.index) ?? []
      list.push({ id: cid, text: info.text, ...(info.author ? { author: info.author } : {}) })
      byPara.set(pHit.index, list)
    }
  }
  return { comments, byPara }
}

function isZipBuffer(buf: Buffer): boolean {
  return buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04
}

/** 提取 Word 文档中的所有批注（支持 .docx 的 `word/comments.xml` 以及各类 .doc 批注）。 */
export function extractDocxComments(file: string): DocxComment[] {
  const raw = fs.readFileSync(file)
  if (!isZipBuffer(raw)) {
    const converted = ensureDocAsDocx(file)
    if (converted && converted !== file) return extractDocxComments(converted)
    return extractDocComments(file)
  }
  const zip = readZip(raw)
  const docXml = readPart(zip, 'word/document.xml')
  if (!docXml) return []
  const commentsXml = readPart(zip, 'word/comments.xml')
  return parseCommentsFromXml(docXml, commentsXml).comments
}

export interface DocxFormatOptions { paras?: { start: number; end: number } }
export function docxFormat(file: string, opts: DocxFormatOptions = {}): Any {
  const raw = fs.readFileSync(file)
  if (!isZipBuffer(raw)) {
    const converted = ensureDocAsDocx(file)
    if (converted && converted !== file) {
      return { ...docxFormat(converted, opts), file }
    }
    return docFormatFallback(file, opts)
  }
  const zip = readZip(raw)
  const stylesXml = readPart(zip, 'word/styles.xml')
  const docXml = readPart(zip, 'word/document.xml')
  if (!docXml) throw new Error('DOCX 里没有 word/document.xml')
  const { comments, byPara: commentsByPara } = parseCommentsFromXml(docXml, readPart(zip, 'word/comments.xml'))
  const defaults = mergeProps(pProps(path(stylesXml, 'w:docDefaults', 'w:pPrDefault', 'w:pPr')), rProps(path(stylesXml, 'w:docDefaults', 'w:rPrDefault', 'w:rPr')))
  const defs = new Map<string, { id: string; name: string; displayName: string; type: string; basedOn?: string; props: Props }>()
  let defaultParaStyleId: string | undefined
  for (const s of kids(stylesXml, 'w:style')) {
    const id = attr(s, 'styleId') ?? ''
    const type = attr(s, 'type') ?? 'paragraph'
    if (type === 'paragraph' && ['1', 'true', 'on'].includes((attr(s, 'default') ?? '').toLowerCase())) {
      defaultParaStyleId = id
    }
    const props = mergeProps(pProps(kid(s, 'w:pPr')), rProps(kid(s, 'w:rPr')))
    defs.set(id, { id, name: id, displayName: attr(kid(s, 'w:name'), 'val') ?? id, type, basedOn: attr(kid(s, 'w:basedOn'), 'val'), props })
  }
  const resolveStyle = (id: string | undefined): Props => {
    const chain: Props[] = []
    const seen = new Set<string>()
    for (let cur = id; cur && !seen.has(cur); cur = defs.get(cur)?.basedOn) { seen.add(cur); const d = defs.get(cur); if (d) chain.unshift(d.props) }
    return mergeProps(...chain)
  }
  const relXml = readPart(zip, 'word/_rels/document.xml.rels')
  const rel = relations(relXml)
  const settings = readPart(zip, 'word/settings.xml')
  const sects = sectionXmls(docXml)
  const sectionReports = sects.map((s, i) => {
    const headers: Any = {}, footers: Any = {}
    for (const ref of kids(s, 'w:headerReference')) { const target = rel.get(attr(ref, 'id') ?? ''); const h = target ? readPart(zip, `word/${target.replace(/^.*?word\//, '')}`) ?? readPart(zip, target) : undefined; headers[attr(ref, 'type') ?? 'default'] = h ? { text: descendants(h, 'w:p').map(paraText).filter(Boolean).join('\n'), paragraphs: descendants(h, 'w:p').map(paraText).filter(Boolean) } : { text: '' } }
    for (const ref of kids(s, 'w:footerReference')) { const target = rel.get(attr(ref, 'id') ?? ''); const f = target ? readPart(zip, `word/${target.replace(/^.*?word\//, '')}`) ?? readPart(zip, target) : undefined; footers[attr(ref, 'type') ?? 'default'] = f ? { text: descendants(f, 'w:p').map(paraText).filter(Boolean).join('\n'), paragraphs: descendants(f, 'w:p').map(paraText).filter(Boolean) } : { text: '' } }
    return sectionInfo(s, i + 1, headers, footers)
  })
  const evenOdd = !!kid(settings, 'w:evenAndOddHeaders')
  for (const s of sectionReports) s.differentOddEven = evenOdd
  const paragraphs: Any[] = []
  const allParas = descendants(docXml, 'w:p')
  allParas.forEach((p, index) => {
    const ppr = kid(p, 'w:pPr')
    const sid = styleId(ppr) ?? defaultParaStyleId
    const st = resolveStyle(sid)
    const directP = pProps(ppr)
    const runs = kids(p, 'w:r')
    const directR = mergeProps(...runs.map((r) => rProps(kid(r, 'w:rPr'))))
    const final = mergeProps(defaults, st, directP, directR)
    const direct: Any = {}
    const styleFinal = mergeProps(st)
    for (const k of ['font', 'sizePt', 'sizeName', 'bold', 'italic', 'align', 'indent', 'spacing'] as const) if (JSON.stringify((directP as Any)[k] ?? (directR as Any)[k]) !== JSON.stringify((styleFinal as Any)[k])) (direct as Any)[k] = (directP as Any)[k] ?? (directR as Any)[k]
    const numPr = kid(ppr, 'w:numPr')
    const pComments = commentsByPara.get(index + 1)
    paragraphs.push({ index: index + 1, text: paraText(p), style: sid ? { id: sid, name: defs.get(sid)?.name ?? sid, displayName: defs.get(sid)?.displayName ?? sid } : undefined, direct, resolved: finalWithSources(defaults, st, mergeProps(directP, directR)), numbering: numPr ? { numId: attr(kid(numPr, 'w:numId'), 'val'), level: num(kid(numPr, 'w:ilvl')?.attrs['w:val']) } : undefined, outlineLevel: num(attr(kid(ppr, 'w:outlineLvl'), 'val')) !== undefined ? num(attr(kid(ppr, 'w:outlineLvl'), 'val'))! + 1 : undefined, ...(pComments?.length ? { comments: pComments } : {}), inTable: false, _p: p, _final: final })
  })
  // 标记表格内段落（避免把内部实现字段写出去）。
  for (const tbl of descendants(docXml, 'w:tbl')) for (const p of descendants(tbl, 'w:p')) { const x = paragraphs.find((q) => q._p === p); if (x) x.inTable = true }
  const paraOut = paragraphs.filter((p) => !opts.paras || (Number(p.index) >= opts.paras.start && Number(p.index) <= opts.paras.end)).map(({ _p, _final, ...p }) => p)
  const tables = descendants(docXml, 'w:tbl').map((t, index) => { const rows = kids(t, 'w:tr'); const cols = Math.max(0, ...rows.map((r) => kids(r, 'w:tc').length)); return { index: index + 1, rows: rows.length, columns: cols, borders: visibleBorders(kid(t, 'w:tblPr') && kid(kid(t, 'w:tblPr'), 'w:tblBorders')) } })
  const textboxes = descendants(docXml, 'w:txbxContent').map((x, index) => ({ index: index + 1, text: descendants(x, 'w:t').map((t) => text(t)).join('') })).filter((x) => x.text)
  const shapes = descendants(docXml, 'w:txbxContent').length ? [] : descendants(docXml, 'w:drawing').filter((x) => descendants(x, 'w:t').length).map((x, index) => ({ index: index + 1, text: descendants(x, 'w:t').map((t) => text(t)).join('') }))
  const styles = [...defs.values()].map((s) => ({ id: s.id, name: s.name, displayName: s.displayName, type: s.type, basedOn: s.basedOn, resolved: finalWithSources(defaults, resolveStyle(s.id), {}) }))
  return { file, documentDefaults: { resolved: finalWithSources(defaults, {}, {}) }, sections: sectionReports, styles, paragraphs: paraOut, comments, textboxes, shapes, tables, settings: { differentOddEven: evenOdd } }
}

