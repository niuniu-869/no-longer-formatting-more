// 填写式的定版页：按 Doc.meta 和档案里的“栏目表”生成（栏目式的封面、题名页：栏目名加下划线，值写在下划线上）。
//
// 栏目表是档案“<部位>/内容”的值（JSON 数组，封面 slot rows，题名页 slot zh、en），每一项是一行或一张图：
//   - 一行：格子的数组。格子 { slot, text?, value?, line?, valueSlot? }：
//       slot       这一格的格式（字体、字号、粗细、对齐、左右边距、位置或段前、行距）是档案里这一部位、这个 slot 的格式项；
//                  一行里第二格起没写的字体字号粗细行距，同第一格。
//       text       栏目名（原样印）。
//       value      值，可以引 Doc.meta：{键}、{键|没给时的字}、{键.N}（值里第 N 行，1 起）。
//       line       值写在下划线上：下划线的格式是这个 slot 的格式项（左边距、右边距是下划线两端到纸边，对齐是值在线上的对齐，
//                  数量是至少几条线，位置是线在基线下多远，线型是线粗；位置、线型没写时用 slot 为 line 的）。
//                  值长了在线的范围里折行，每行一条线。没有 line 时值紧接在栏目名后面。
//       valueSlot  值的字体、字号、粗细和栏目名不同时（如英文题目 Times New Roman 16 磅），用这个 slot 的。
//   - 一张图：{ image, src, name }：image 是图的 slot（上边距、下边距、左边距、右边距四项），src 是 Doc.meta 里图片路径的键，
//     name 是提醒里的叫法。没给图片时留出位置不印，并提醒。
// 一行的位置：第一格的 slot 写了“位置”就是绝对位置（同一个 slot 的下一行再加一个行距，前面的栏折了行也不跟着挪）；
// 写的是“段前”就接在上一行后面（同一个 slot 的下一行隔一个行距）。一行里第二格起和第一格同一条基线。
// 下划线不交给浏览器画（会对齐到整像素），排出来以后量出每格的基线，用 pdf-lib 按档案的位置和粗细画（同页眉线）。

import { PDFDocument, rgb } from 'pdf-lib'
import type { Doc } from '../../model.ts'
import { ALIGNS, type Align, findItem, itemIndentPt, itemPt, itemSizePt, type PartName, type Profile, type PropName } from '../../profile.ts'
import { U } from '../css.ts'
import { esc } from '../flow.ts'
import { ProfileUnusableError } from '../layout.ts'
import type { Faces } from '../page/faces.ts'
import { type BoxStyle, type FixedBox, type FixedImage, lineBox, spacedHtml } from './fixed.ts'

export interface FormCell {
  slot: string
  text?: string
  value?: string
  line?: string
  valueSlot?: string
}
export interface FormImageRow {
  image: string
  src: string
  name?: string
}
export type FormRow = FormCell[] | FormImageRow

/** 档案里的栏目表（<部位>/内容 的这个 slot）。没有返回 undefined；写法不对抛 ProfileUnusableError。 */
export function formRows(profile: Profile, part: PartName, slot: string): FormRow[] | undefined {
  const it = findItem(profile, part, '内容', { slot })
  if (typeof it?.value !== 'string') return undefined
  let rows: unknown
  try {
    rows = JSON.parse(it.value)
  } catch {
    throw new ProfileUnusableError(profile.id, [`${part}/内容（${slot}：栏目表要写 JSON 数组）`])
  }
  const ok =
    Array.isArray(rows) &&
    rows.every((r) =>
      Array.isArray(r)
        ? r.length > 0 && r.every((c) => c && typeof c === 'object' && typeof c.slot === 'string' && ['text', 'value', 'line', 'valueSlot'].every((k) => c[k] === undefined || typeof c[k] === 'string'))
        : r && typeof r === 'object' && typeof (r as FormImageRow).image === 'string' && typeof (r as FormImageRow).src === 'string',
    )
  if (!ok) throw new ProfileUnusableError(profile.id, [`${part}/内容（${slot}：栏目表每一项要是格子的数组 [{slot, text, value, line}]，或图 {image, src}）`])
  return rows as FormRow[]
}

/**
 * 栏目表（和页眉的固定文字）里的值：{键}、{键|没给时的字}、{键.N}。返回文字、没给值的键，
 * 和没给值、用了“没给时的字”的键（defaulted：[键, 用的字]，调用方提醒）。
 */
export function fillTemplate(tpl: string, meta: Doc['meta']): { text: string; missing: string[]; defaulted: [string, string][] } {
  const missing: string[] = []
  const defaulted: [string, string][] = []
  const text = tpl.replace(/\{([A-Za-z][\w]*)(?:\.(\d+))?(?:\|([^}]*))?\}/g, (_, key: string, nth: string | undefined, dflt: string | undefined) => {
    const raw = meta[key]
    let v = raw === undefined ? undefined : nth ? raw.split('\n')[Number(nth) - 1] : raw
    if (v !== undefined) v = v.trim()
    if (!v) {
      if (dflt !== undefined) {
        defaulted.push([nth ? `${key}.${nth}` : key, dflt])
        return dflt
      }
      missing.push(nth ? `${key}.${nth}` : key)
      return ''
    }
    return v
  })
  return { text, missing, defaulted }
}

/**
 * 清理规范或模板原句里残留的占位词（如“博士/硕士”“（博士/硕士）”“××大学”“XXX”）：
 * Doc.meta 有对应值时填进去；没有时把占位词剥掉，并把未决占位词记进 unresolved 供调用方列进复核。
 */
export function resolvePlaceholders(raw: string, meta: Doc['meta']): { text: string; unresolved: string[] } {
  const unresolved: string[] = []
  let text = raw
  const degRe = /[（(]?\s*(?:博士\s*[/／、或]\s*硕士|硕士\s*[/／、或]\s*博士)\s*[)）]?/g
  if (degRe.test(text)) {
    const lv = meta.degreeLevel?.trim()
    if (!lv) unresolved.push('学位层次（博士/硕士）')
    text = text.replace(degRe, lv ?? '')
  }
  const schoolRe = /(?:[×✕XＸ○〇＊*]{2,}|某某)(大学|学院|学校)/g
  if (schoolRe.test(text)) {
    const sc = meta.degreeGrantor?.trim()
    if (!sc) unresolved.push('学校名称（××大学）')
    text = text.replace(schoolRe, sc ?? '')
  }
  const xRe = /[×✕＊*]{2,}|(?<![A-Za-z])[XＸ]{3,}(?![A-Za-z])/g
  if (xRe.test(text)) {
    unresolved.push('模板占位符（××/XXX）')
    text = text.replace(xRe, '')
  }
  return { text: text.replace(/\s{2,}/g, ' ').trim(), unresolved }
}

/** 一条下划线（pt）：两端到纸左边的距离、线粗、线在基线下多远、至少几条、行距、值的对齐。 */
export interface FormLine {
  x0: number
  x1: number
  thickness: number
  offset: number
  count: number
  pitch: number
  align: Align
}

interface Look extends BoxStyle {
  position?: number
  before?: number
  sep: number
}

export interface FormBuild {
  boxes: FixedBox[]
  images: FixedImage[]
  /** 元素 id → 它的下划线。 */
  lines: Map<string, FormLine>
  /** 元素 id → 值的字体（和栏目名不同时）。 */
  valueLooks: Map<string, { cjk: string; latin?: string; size: number; bold: boolean }>
  /** 没给值的 meta 键。 */
  missing: string[]
  warnings: string[]
}

/** 生成一页（第 page 页）。name 是提醒里这一页的叫法。 */
export function formPage(profile: Profile, part: PartName, rows: readonly FormRow[], meta: Doc['meta'], page: number, paper: { width: number }, name: string): FormBuild {
  const problems: string[] = []
  const get = (prop: PropName, slot: string) => findItem(profile, part, prop, { slot, ...(prop === '段前' ? { pair: { from: part, to: part } } : {}) })
  const pt = (prop: PropName, slot: string) => {
    const it = get(prop, slot)
    return it ? itemPt(it) : undefined
  }
  const str = (prop: PropName, slot: string) => {
    const v = get(prop, slot)?.value
    return typeof v === 'string' ? v : undefined
  }
  const pageLeft = itemPt(findItem(profile, '页边距', '左边距')!) ?? 90
  const pageRight = itemPt(findItem(profile, '页边距', '右边距')!) ?? 90
  /** 一格的格式；base 是这一行第一格的 slot（字体字号粗细行距没写时用它的）。 */
  const look = (slot: string, base = slot): Look => {
    const pick = <T>(f: (s: string) => T | undefined): T | undefined => f(slot) ?? (base !== slot ? f(base) : undefined)
    const sizeIt = pick((s) => get('字号', s))
    const size = sizeIt ? itemSizePt(sizeIt) : undefined
    const font = pick((s) => str('字体', s)) ?? pick((s) => str('西文字体', s))
    if (size === undefined) problems.push(`${part}/字号（${slot}）`)
    if (!font) problems.push(`${part}/字体（${slot}）`)
    const align = pick((s) => get('对齐', s)?.value)
    const sep = pick((s) => get('分隔符', s))
    const fallbackLatin = () => {
      const a = findItem(profile, part, '西文字体')?.value
      if (typeof a === 'string' && a) return a
      const b = findItem(profile, '正文', '西文字体')?.value
      return typeof b === 'string' && b ? b : undefined
    }
    const latin = pick((s) => str('西文字体', s)) ?? fallbackLatin()
    return {
      cjk: font ?? '宋体',
      ...(latin ? { latin } : {}),
      size: size ?? 12,
      bold: pick((s) => get('加粗', s)?.value) === true,
      align: (ALIGNS as readonly unknown[]).includes(align) ? (align as Align) : 'left',
      left: pt('左边距', slot) ?? pageLeft,
      right: pt('右边距', slot) ?? pageRight,
      pitch: pick((s) => pt('行距', s)) ?? (size ?? 12) * 1.3,
      indent: 0,
      ...(pt('位置', slot) !== undefined ? { position: pt('位置', slot)! } : {}),
      ...(pt('段前', slot) !== undefined ? { before: pt('段前', slot)! } : {}),
      sep: sep && size !== undefined ? (itemIndentPt(sep, size) ?? 0) : 0,
    }
  }
  const lineOf = (slot: string, box: Look): FormLine | undefined => {
    const x0 = pt('左边距', slot)
    const right = pt('右边距', slot)
    if (x0 === undefined || right === undefined) {
      problems.push(`${part}/左边距、右边距（${slot}：下划线两端的位置）`)
      return undefined
    }
    const thick = get('线型', slot) ?? get('线型', 'line')
    const off = pt('位置', slot) ?? pt('位置', 'line')
    if (!thick || typeof thick.value !== 'number' || off === undefined) {
      problems.push(`${part}/线型、位置（${slot} 或 line：下划线的粗细、在基线下多远）`)
      return undefined
    }
    const n = get('数量', slot)?.value
    const align = get('对齐', slot)?.value
    return {
      x0,
      x1: paper.width - right,
      thickness: thick.value,
      offset: off,
      count: typeof n === 'number' && n >= 1 ? Math.floor(n) : 1,
      pitch: box.pitch,
      align: (ALIGNS as readonly unknown[]).includes(align) ? (align as Align) : 'left',
    }
  }

  const out: FormBuild = { boxes: [], images: [], lines: new Map(), valueLooks: new Map(), missing: [], warnings: [] }
  let prevSlot: string | undefined
  let run = 0
  let n = 0
  for (const row of rows) {
    if (!Array.isArray(row)) {
      const e = (prop: PropName) => pt(prop, row.image)
      const [top, bottom, left, right] = [e('上边距'), e('下边距'), e('左边距'), e('右边距')]
      if (top === undefined || bottom === undefined || left === undefined || right === undefined) {
        problems.push(`${part}/上边距、下边距、左边距、右边距（${row.image}：图的位置）`)
        continue
      }
      const src = meta[row.src]
      out.images.push({ id: `~form-${page}-${row.image}`, page, ...(src ? { src } : {}), top, bottom, left, right })
      if (!src) out.warnings.push(`${name}的${row.name ?? row.image}没有图片（meta.${row.src}），留出了位置没有印`)
      continue
    }
    const first = row[0]!
    const base = look(first.slot)
    run = prevSlot === first.slot ? run + 1 : 0
    const prev = out.boxes.at(-1)
    const at: FixedBox['at'] =
      base.position !== undefined
        ? { position: base.position + run * base.pitch }
        : !prev
          ? (problems.push(`${part}/位置（${first.slot}：这一页第一行的位置）`), { position: 0 })
          : run > 0
            ? { gap: base.pitch }
            : { gap: base.before ?? base.pitch }
    prevSlot = first.slot
    row.forEach((cell, k) => {
      const s = k === 0 ? base : look(cell.slot, first.slot)
      const id = `~form-${page}-${n++}`
      const label = cell.text ?? ''
      const filled = cell.value !== undefined ? fillTemplate(cell.value, meta) : { text: '', missing: [] }
      out.missing.push(...filled.missing)
      const line = cell.line ? lineOf(cell.line, s) : undefined
      const vs = cell.valueSlot ? look(cell.valueSlot, cell.slot) : undefined
      let html = spacedHtml(label, s.size, s.sep)
      if (line) {
        out.lines.set(id, line)
        // 值放在下划线的范围里（绝对定位，不占这一格的版面）：外层的字体字号同栏目名，保证基线一致；里面的字用值的字体
        const inner = vs ? `<span class="fv-x fv-${id.replace(/[^\w-]/g, '')}">${esc(filled.text)}</span>` : esc(filled.text)
        html += `<span class="fv" style="left:${r3((line.x0 - s.left) * U)}px;width:${r3((line.x1 - line.x0) * U)}px;text-align:${line.align};text-align-last:${line.align === 'justify' ? 'left' : line.align}">${inner}</span>`
      } else if (filled.text) html += vs ? `<span class="fv-x fv-${id.replace(/[^\w-]/g, '')}">${esc(filled.text)}</span>` : spacedHtml(filled.text, s.size, s.sep)
      if (vs) out.valueLooks.set(id, { cjk: vs.cjk, ...(vs.latin ? { latin: vs.latin } : {}), size: vs.size, bold: vs.bold })
      const text = `${label}${filled.text}`
      out.boxes.push({ id, page, part, style: s, html, text, texts: [], at: k === 0 ? at : { line: true }, item: `${part}/${cell.slot}`, cls: 'fx-form', ...(line ? { reserve: line.count } : {}) })
    })
  }
  if (problems.length) throw new ProfileUnusableError(profile.id, [...new Set(problems)])
  return out
}

const r3 = (v: number) => Math.round(v * 1000) / 1000

/** 填写栏的样式：格子相对定位，值在格子里绝对定位；格子至少一行高（只有值、没有栏目名的格子也占一行）。 */
export function formCss(boxes: readonly FixedBox[], looks: ReadonlyMap<string, { cjk: string; latin?: string; size: number; bold: boolean }>, faces: Faces): string {
  if (!boxes.some((b) => b.cls === 'fx-form')) return ''
  const rules = ['.fx-form{position:relative}', '.fv{position:absolute;top:0;display:block;white-space:pre-wrap;text-indent:0}', '.fv-x{line-height:0}']
  for (const b of boxes) if (b.cls === 'fx-form') rules.push(`.fx[data-id="${esc(b.id)}"]{min-height:${lineBox(b.style.pitch)}px}`)
  for (const [id, v] of looks)
    rules.push(`.fv-${id.replace(/[^\w-]/g, '')}{font-family:${faces.stack(v.cjk, v.latin)};font-size:${r3(v.size * U)}px;font-weight:${v.bold ? 700 : 400}}`)
  return rules.join('\n')
}

/** 按量出的基线画下划线（pdf-lib）。entries 是各元素在这一组定版页上的位置（页码 1 起）。 */
export async function drawFormLines(pdf: Uint8Array, lines: ReadonlyMap<string, FormLine>, entries: readonly { id: string; segments: { page: number; baselines: number[] }[] }[], paperHeight: number): Promise<{ pdf: Uint8Array; drawn: { id: string; page: number; top: number; x0: number; x1: number; thickness: number }[] }> {
  if (!lines.size) return { pdf, drawn: [] }
  const doc = await PDFDocument.load(pdf)
  const pages = doc.getPages()
  const drawn: { id: string; page: number; top: number; x0: number; x1: number; thickness: number }[] = []
  for (const e of entries) {
    const l = lines.get(e.id)
    const seg = e.segments[0]
    if (!l || !seg) continue
    const n = Math.max(l.count, seg.baselines.length)
    for (let k = 0; k < n; k++) {
      // 线的上沿在基线下 offset（同 mutool trace 量的线：上沿 = 中线 − 线粗 / 2，这里按上沿画）
      const top = r3(seg.baselines[0]! + k * l.pitch + l.offset - l.thickness / 2)
      pages[seg.page - 1]!.drawRectangle({ x: l.x0, y: paperHeight - top - l.thickness, width: l.x1 - l.x0, height: l.thickness, color: rgb(0, 0, 0) })
      drawn.push({ id: e.id, page: seg.page, top, x0: l.x0, x1: l.x1, thickness: l.thickness })
    }
  }
  return { pdf: await doc.save(), drawn }
}
