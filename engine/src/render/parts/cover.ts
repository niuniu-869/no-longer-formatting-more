// 封面：文档里有封面部分（kind cover）时，按它的块排（文字一字不改，按内容认出每块是哪一栏，用那一栏的格式）；
// 没有时由 Doc.meta 的封面栏目（model.ts 的 COVER_META_KEYS）加档案里的模板文字排出来（生成的字不算正文文字）。
// 每一栏的字体、字号、位置都是档案“封面”部位按 slot 写的格式项（见 profiles/ 里各份档案的 .front.ts）。
// 栏目从上到下的次序：学校编码、学号，校名题字（图），学位论文类别，学位类别，中文题目，英文题目，作者，指导教师等各栏，日期。

import { type Doc, type Heading, inlineText, normText, type Part } from '../../model.ts'
import { ALIGNS, type Align, findItem, itemIndentPt, itemPt, itemSizePt, type Profile } from '../../profile.ts'
import { esc } from '../flow.ts'
import { ProfileUnusableError } from '../layout.ts'
import { type BoxStyle, type FixedBox, type FixedImage, spacedHtml } from './fixed.ts'
import { resolvePlaceholders } from './form.ts'

export const COVER_SLOTS = ['code', 'degree', 'degree-type', 'title', 'title-en', 'author', 'field', 'date'] as const
export type CoverSlot = (typeof COVER_SLOTS)[number]

export interface CoverSlotStyle extends BoxStyle {
  /** 首行基线位置（本页第一栏）或和上一栏的距离。 */
  position?: number
  before?: number
  /** 段前来自范文实测时不再套防重叠下限。 */
  fromSampleBefore?: boolean
  /** 字与字之间另加的空，pt。 */
  sep: number
}

export interface CoverSpec {
  slots: Partial<Record<CoverSlot, CoverSlotStyle>>
  emblem?: { top: number; bottom: number; left: number; right: number }
  /** [meta 的键, 栏目名, 默认值]；键带 ? 的栏只在 meta 里有这个键时排。 */
  codeRows: [string, string, string?][]
  fieldRows: [string, string][]
  blankDate: string
  degreeText: string
  degreeLevel: string
  degreeTypeBrackets: string
  dateBlank: string
}

/** 档案里有没有封面的版式（有 slot 的“封面”格式项）。 */
export const hasCoverLayout = (p: Profile) => p.items.some((it) => it.part === '封面' && it.slot === 'code')

const str = (v: unknown) => (typeof v === 'string' ? v : undefined)

export function resolveCover(profile: Profile, paper: { width: number }): CoverSpec {
  const missing: string[] = []
  // “段前”写成封面到封面的一对（pair），其余属性不带 pair
  const get = (prop: Parameters<typeof findItem>[2], slot: string) => findItem(profile, '封面', prop, { slot, ...(prop === '段前' ? { pair: { from: '封面', to: '封面' } } : {}) })
  const slots: CoverSpec['slots'] = {}
  for (const slot of COVER_SLOTS) {
    const sizeIt = get('字号', slot)
    if (!sizeIt) continue
    const size = itemSizePt(sizeIt)
    const font = str(get('字体', slot)?.value) ?? str(get('西文字体', slot)?.value)
    if (size === undefined) missing.push(`封面/字号（${slot}）`)
    if (!font) missing.push(`封面/字体（${slot}）`)
    if (size === undefined || !font) continue
    const align = get('对齐', slot)?.value
    const left = get('左边距', slot)
    const pitch = get('行距', slot)
    const pos = get('位置', slot)
    const before = get('段前', slot)
    const sep = get('分隔符', slot)
    const latin = str(get('西文字体', slot)?.value) ?? str(findItem(profile, '封面', '西文字体')?.value) ?? str(findItem(profile, '正文', '西文字体')?.value)
    const a: Align = (ALIGNS as readonly unknown[]).includes(align) ? (align as Align) : 'center'
    slots[slot] = {
      cjk: font,
      ...(latin ? { latin } : {}),
      size,
      bold: get('加粗', slot)?.value === true,
      align: a,
      // 左对齐的栏从档案写的左边起，居中的栏用整个版心（左右各 90，同正文）
      left: (left ? itemPt(left) : undefined) ?? itemPt(findItem(profile, '页边距', '左边距')!) ?? 90,
      right: itemPt(findItem(profile, '页边距', '右边距')!) ?? 90,
      pitch: (pitch ? itemPt(pitch) : undefined) ?? size * 1.3,
      indent: 0,
      ...(pos && itemPt(pos) !== undefined ? { position: itemPt(pos)! } : {}),
      ...(before && itemPt(before) !== undefined ? { before: itemPt(before)!, ...(before.source.kind === 'sample' ? { fromSampleBefore: true } : {}) } : {}),
      sep: sep ? (itemIndentPt(sep, size) ?? 0) : 0,
    }
    if (slots[slot]!.position === undefined && slots[slot]!.before === undefined) missing.push(`封面/位置 或 段前（${slot}）`)
  }
  if (!slots.code?.position && slots.code) missing.push('封面/位置（code：第一栏的位置）')
  const e = (prop: Parameters<typeof findItem>[2]) => {
    const it = get(prop, 'emblem')
    return it ? itemPt(it) : undefined
  }
  const [top, bottom, left, right] = [e('上边距'), e('下边距'), e('左边距'), e('右边距')]
  const emblem = top !== undefined && bottom !== undefined && left !== undefined && right !== undefined ? { top, bottom, left, right } : undefined
  const json = <T>(slot: string, fallback: T): T => {
    const v = str(get('内容', slot)?.value)
    if (!v) return fallback
    try {
      return JSON.parse(v) as T
    } catch {
      missing.push(`封面/内容（${slot}：要写 JSON 数组）`)
      return fallback
    }
  }
  if (missing.length) throw new ProfileUnusableError(profile.id, missing)
  void paper
  return {
    slots,
    ...(emblem ? { emblem } : {}),
    codeRows: json('code', []),
    fieldRows: json('field', []),
    blankDate: str(get('内容', 'blank-date')?.value) ?? '   年   月',
    degreeText: str(get('内容', 'degree')?.value) ?? '学位论文',
    degreeLevel: str(get('内容', 'degree-level')?.value) ?? '',
    degreeTypeBrackets: str(get('内容', 'degree-type')?.value) ?? '（）',
    dateBlank: str(get('内容', 'date')?.value) ?? '',
  }
}

export interface CoverBuild {
  boxes: FixedBox[]
  images: FixedImage[]
  warnings: string[]
}

const has = (meta: Doc['meta'], k: string) => Object.hasOwn(meta, k) && meta[k] !== undefined

/** 由 meta 加模板文字生成封面（第 page 页）。 */
export function coverFromMeta(spec: CoverSpec, meta: Doc['meta'], page: number): CoverBuild {
  const boxes: FixedBox[] = []
  const warnings: string[] = []
  const missing: string[] = []
  let n = 0
  const safeGap = (s: CoverSlotStyle) => {
    const raw = s.before ?? s.pitch
    if (s.fromSampleBefore || raw >= s.size * 1.05) return raw
    // 非实测的段前比本栏字号本身还小时（如初号 42pt 套用了通用档案 30pt 段前），至少留够字高避免大字压进上一行
    return Math.max(raw, Math.ceil(s.size * 1.15))
  }
  const add = (slot: CoverSlot, text: string, htmlText?: string) => {
    const s = spec.slots[slot]
    if (!s || !normText(text)) return
    const prev = boxes.at(-1)
    const sameSlot = prev && prev.id.startsWith(`~cover-${slot}-`)
    // 本页第一栏写的是“段前”（前面的栏没有值，没排）：放在第一栏（code）的位置上
    const at = !prev ? { position: s.position ?? spec.slots.code?.position ?? 88 } : sameSlot ? { gap: Math.max(s.pitch, Math.ceil(s.size * 1.1)) } : s.before !== undefined ? { gap: safeGap(s) } : { position: s.position! }
    boxes.push({ id: `~cover-${slot}-${n++}`, page, part: '封面', style: s, html: htmlText ?? spacedHtml(text, s.size, s.sep), text, texts: [], at, item: `封面/${slot}` })
  }
  for (const [key, label, dflt] of spec.codeRows) {
    const k = key.replace(/\?$/, '')
    if (key.endsWith('?') && !has(meta, k)) continue
    const v = meta[k] ?? dflt
    if (v === undefined) missing.push(label.replace(/[：:\s]/g, ''))
    add('code', `${label}${v ?? ''}`)
  }
  const cleanDegree = resolvePlaceholders(spec.degreeText, meta)
  const level = meta.degreeLevel ?? spec.degreeLevel
  const degText = cleanDegree.text || spec.degreeText
  add('degree', degText.includes(level) && level ? degText : `${level}${degText}`)
  if (meta.degreeType) {
    const [l, r] = [...spec.degreeTypeBrackets]
    const s = spec.slots['degree-type']
    if (s) add('degree-type', `${l ?? ''}${meta.degreeType}${r ?? ''}`, `${esc(l ?? '')}${spacedHtml(meta.degreeType, s.size, s.sep)}${esc(r ?? '')}`)
  } else if (spec.slots['degree-type']) warnings.push('封面没有学位类别（meta.degreeType：学术学位或专业学位），本年度模板要求注明一项；这一行没排')
  if (meta.title) for (const line of meta.title.split('\n').map((s) => s.trim()).filter(Boolean)) add('title', line)
  else missing.push('论文题目')
  if (meta.titleEn) for (const line of meta.titleEn.split('\n')) add('title-en', line.trim())
  else missing.push('英文题目')
  if (meta.author) add('author', meta.author)
  else missing.push('作者姓名')
  for (const [key, label] of spec.fieldRows) {
    const k = key.replace(/\?$/, '')
    if (key.endsWith('?') && !has(meta, k)) continue
    const v = meta[k]
    const blank = k.endsWith('Date') ? spec.blankDate : ''
    if (v === undefined && !k.endsWith('Date')) missing.push(label.replace(/[：:\s]/g, ''))
    add('field', `${label}${v || blank}`)
  }
  add('date', meta.coverDate ?? spec.dateBlank)
  if (!meta.coverDate) missing.push('封面日期')
  if (missing.length) warnings.push(`封面上这些栏没有给值（Doc.meta），按模板留空：${missing.join('、')}`)
  const images: FixedImage[] = []
  if (spec.emblem) {
    images.push({ id: '~cover-emblem', page, ...(meta.coverEmblem ? { src: meta.coverEmblem } : {}), ...spec.emblem })
    if (!meta.coverEmblem) warnings.push('封面的校名题字没有图片（meta.coverEmblem），留出了位置没有印')
  }
  return { boxes, images, warnings }
}

/** 一块封面文字是哪一栏（按内容认，不改字）。 */
export function coverSlotOf(text: string, seen: ReadonlySet<CoverSlot>): CoverSlot {
  const t = normText(text)
  if (/^(学校编码|学号|分类号|密级|UDC|单位代码)/i.test(t)) return 'code'
  if (/^[^，。：:]{2,16}(大学|学院|学校)$/.test(t) && !seen.has('degree') && !seen.has('title')) return 'code'
  if (/^(指导教师|导师|专业名称|学科专业|学位类别|培养单位|学院|院系|论文提交日期|论文答辩日期|答辩日期|学位授予日期|研究方向)/.test(t)) return 'field'
  if (/^[（(]?(学术|专业)(学位|型)/.test(t)) return 'degree-type'
  if (/(学位|毕业)论文([（(]设计[)）])?$/.test(t) && t.length <= 16) return 'degree'
  if (/^(\d{2,4}|二〇.{2})年(\d{1,2}|.{1,2})?月?(\d{1,2}日?)?$/.test(t) && seen.has('field')) return 'date'
  if (!/[㐀-鿿]/.test(t)) return 'title-en'
  if (/^(——|—|--)/.test(t) && seen.has('title') && !seen.has('author')) return 'title'
  if (!seen.has('title')) return 'title'
  if (!seen.has('author') && seen.has('title-en')) return 'author'
  if (!seen.has('title-en')) return 'title'
  return seen.has('field') ? 'date' : 'author'
}

/** 文档里的封面部分 → 定版页元素。块的文字一字不改；图（校名题字）按档案的位置排。 */
export function coverFromPart(spec: CoverSpec, part: Part, page: number): CoverBuild {
  const boxes: FixedBox[] = []
  const images: FixedImage[] = []
  const warnings: string[] = []
  const seen = new Set<CoverSlot>()
  let prevSlot: CoverSlot | undefined
  for (const b of part.blocks) {
    if (b.kind === 'figure') {
      if (spec.emblem) images.push({ id: b.id, page, src: b.image.src, ...spec.emblem })
      else warnings.push(`封面上的图 ${b.id} 档案里没有写位置，没排`)
      continue
    }
    const content = b.kind === 'paragraph' || b.kind === 'keywords' || b.kind === 'equation' ? b.content : b.kind === 'heading' ? b.content : undefined
    if (!content) {
      warnings.push(`封面上的 ${b.kind} 块 ${b.id} 这一版不会排，没排`)
      continue
    }
    const label = b.kind === 'heading' ? ((b as Heading).label ?? '') : ''
    const text = `${label}${inlineText(content)}`
    if (!normText(text)) continue
    const slot = coverSlotOf(text, seen)
    const s = spec.slots[slot] ?? spec.slots.field ?? Object.values(spec.slots)[0]!
    seen.add(slot)
    const prev = boxes.at(-1)
    const minGap = (prevSize: number) => (s.fromSampleBefore ? (s.before ?? s.pitch) : Math.max(s.before ?? s.pitch, Math.ceil(Math.max(s.size * 1.12, prevSize * 0.25 + s.size * 0.92))))
    const at = !prev ? { position: s.position ?? spec.slots.code?.position ?? 88 } : prevSlot === slot ? { gap: Math.max(s.pitch, Math.ceil(s.size * 1.1)) } : { gap: minGap(prev.style.size) }
    const bold = content.map((x) => (x.t === 'text' && x.b ? `<b>${spacedHtml(x.text, s.size, s.sep)}</b>` : x.t === 'text' || x.t === 'cite' ? spacedHtml(x.text, s.size, s.sep) : '')).join('')
    boxes.push({ id: b.id, page, part: '封面', style: s, html: `${label ? spacedHtml(label, s.size, s.sep) : ''}${bold}`, text, texts: [{ id: b.id, text }], at, item: `封面/${slot}` })
    prevSlot = slot
  }
  return { boxes, images, warnings }
}
