// 声明页：原创性声明、著作权使用声明、人工智能工具声明，各占一页。
// 文档里有声明部分（kind declaration）时用文档里的文字（一字不改）；缺哪一份就用档案里学校模板的标准文字补上，并给提醒。
// 版式是档案“声明页”部位的格式项：通用值不写 slot（字号、行距、缩进、对齐、左右边距），元素的值按 slot 写
// （title 标题、body 正文、heading 小标题、label 楷体栏目名、sign 签名栏、date 日期栏），
// 某一份声明自己的值在 slot 前加声明的键（如 copyright-sign）。查找顺序：<声明>-<元素> → <元素> → <声明> → 通用。

import { type Block, type Heading, type Inline, inlineText, normText, type Part } from '../../model.ts'
import { ALIGNS, type Align, findItem, itemIndentPt, itemPt, itemSizePt, type Profile, type PropName } from '../../profile.ts'
import { esc } from '../flow.ts'
import { ProfileUnusableError } from '../layout.ts'
import { type BoxStyle, type FixedBox } from './fixed.ts'

export const DECL_KEYS = ['original', 'copyright', 'ai'] as const
export type DeclKey = (typeof DECL_KEYS)[number]
/** 模板文字里每段的种类：T 标题、P 正文、H 小标题、K 楷体栏目名、S 签名栏、D 日期栏。 */
export type DeclKind = 'T' | 'P' | 'H' | 'K' | 'S' | 'D'
const ELEMENT: Record<DeclKind, string> = { T: 'title', P: 'body', H: 'heading', K: 'label', S: 'sign', D: 'date' }
export const DECL_NAME: Record<DeclKey, string> = { original: '原创性声明', copyright: '著作权使用声明', ai: '人工智能工具声明' }

/** 一段声明：种类和文字片段。 */
export interface DeclPara {
  kind: DeclKind
  content: Inline[]
  /** 来自 Doc 的块 id；模板生成的没有。 */
  id?: string
}

export interface Declaration {
  key?: DeclKey
  paras: DeclPara[]
  /** 来自 Doc 的部分（可能是被拆成几个部分的标题合并起来的）；模板生成的没有。 */
  parts: Part[]
}

/** 档案里有没有声明页的版式。 */
export const hasDeclLayout = (p: Profile) => p.items.some((it) => it.part === '声明页' && it.slot === 'title')

/** 标题文字 → 哪一份声明。 */
export function declKeyOf(title: string): DeclKey | undefined {
  const t = normText(title)
  if (t === '承诺书') return 'original'
  if (t.includes('原创') || t.includes('独创')) return 'original'
  if (/著作权|版权|使用授权|授权声明|授权说明|授权书|保存使用/.test(t)) return 'copyright'
  if (/人工智能|\bAI\b/i.test(t)) return 'ai'
  return undefined
}

/** 一份声明的全文里实际涵盖了哪几种声明（一页合排“原创性声明 + 使用授权书”时两种都算涵盖，避免模板再重复补一份）。 */
export function declKeysInText(text: string): DeclKey[] {
  const t = normText(text)
  const out: DeclKey[] = []
  if (t === '承诺书' || /原创|独创|独立完成/.test(t)) out.push('original')
  if (/著作权|版权|使用授权|授权声明|授权说明|授权书|保存.{0,6}使用.{0,6}学位论文/.test(t)) out.push('copyright')
  if (/人工智能|生成式AI|\bAIGC\b/i.test(t)) out.push('ai')
  return out
}

/** 模板文字（档案 声明页/内容）→ 段落。**…** 加粗。 */
export function parseDeclTemplate(value: string): DeclPara[] {
  return value.split('\n').map((line) => {
    const m = /^([TPHKSD])\|(.*)$/.exec(line)
    if (!m) throw new Error(`声明模板的一行写法不对（要写成“P|文字”）：${line}`)
    const content: Inline[] = m[2]!
      .split(/(\*\*[^*]+\*\*)/)
      .filter(Boolean)
      .map((s) => (s.startsWith('**') ? { t: 'text', text: s.slice(2, -2), b: true } : { t: 'text', text: s }))
    return { kind: m[1] as DeclKind, content }
  })
}

const isDateLine = (t: string) => /^[\s　_]*(日期[:：]?)?[\s　_\d]*年[\s　_\d]*月[\s　_\d]*日[\s　]*$/.test(t)

/** Doc 的声明部分 → 声明。标题被拆成几个只有标题的部分时并成一份。 */
export function declarationsFromDoc(parts: readonly Part[]): Declaration[] {
  const out: Declaration[] = []
  for (const p of parts) {
    const last = out.at(-1)
    const paras: DeclPara[] = p.blocks.flatMap((b: Block, bi: number): DeclPara[] => {
      if (b.kind === 'heading') return [{ kind: 'T', content: b.label ? [{ t: 'text', text: b.label }, ...b.content] : b.content, id: b.id }]
      if (b.kind === 'paragraph') {
        const txt = normText(inlineText(b.content))
        if (b.role !== 'signature' && txt.length >= 4 && txt.length <= 26 && /(?:声明|授权书|授权说明|承诺书)$/.test(txt) && !/[，。；：！？]/.test(txt)) {
          return [{ kind: bi === 0 ? 'T' : 'H', content: b.content, id: b.id }]
        }
        return [{ kind: b.role === 'signature' ? (isDateLine(inlineText(b.content)) ? 'D' : 'S') : 'P', content: b.content, id: b.id }]
      }
      if (b.kind === 'list') return b.items.map((it) => ({ kind: 'P' as const, content: it.label ? [{ t: 'text' as const, text: it.label }, ...it.content] : it.content, id: it.id }))
      if (b.kind === 'keywords' || b.kind === 'ref') return [{ kind: 'P', content: b.content, id: b.id }]
      throw new Error(`声明部分 ${p.id} 里的 ${b.kind} 块 ${b.id} 这一版不会排`)
    })
    if (last && last.paras.every((x) => x.kind === 'T')) {
      last.paras.push(...paras)
      last.parts.push(p)
    } else out.push({ paras, parts: [p] })
  }
  for (const d of out) {
    const title = d.paras.filter((x) => x.kind === 'T').map((x) => inlineText(x.content)).join('')
    const key = declKeyOf(title)
    if (key) d.key = key
  }
  return out
}

export interface DeclLook extends BoxStyle {
  /** 和上一段的基线距离（这一种元素接在别的元素后面时）。 */
  before?: number
  position?: number
}

/** 查一个属性：<声明>-<元素> → <元素> → <声明> → 通用。 */
function lookup(profile: Profile, key: DeclKey | undefined, el: string, prop: PropName) {
  const slots = [...(key ? [`${key}-${el}`] : []), el, ...(key ? [key] : []), undefined]
  for (const slot of slots) {
    const it = findItem(profile, '声明页', prop, slot ? { slot } : {})
    if (it) return it
  }
  return undefined
}

export function declLook(profile: Profile, key: DeclKey | undefined, kind: DeclKind): DeclLook {
  const el = ELEMENT[kind]
  const missing: string[] = []
  const get = (prop: PropName) => lookup(profile, key, el, prop)
  const font = get('字体')?.value
  const sizeIt = get('字号')
  const size = sizeIt ? itemSizePt(sizeIt) : undefined
  const pitchIt = get('行距')
  const pitch = pitchIt ? itemPt(pitchIt) : undefined
  if (typeof font !== 'string') missing.push(`声明页/字体（${el}）`)
  if (size === undefined) missing.push(`声明页/字号（${el}）`)
  if (pitch === undefined) missing.push(`声明页/行距（${el}）`)
  if (missing.length) throw new ProfileUnusableError(profile.id, missing)
  const align = get('对齐')?.value
  const indentIt = kind === 'T' ? undefined : get('首行缩进')
  const latin = get('西文字体')?.value
  const pair = { from: '声明页', to: '声明页' } as const
  const before = (key ? findItem(profile, '声明页', '段前', { slot: `${key}-${el}`, pair }) : undefined) ?? findItem(profile, '声明页', '段前', { slot: el, pair })
  const pos = get('位置')
  const len = (prop: PropName, fallback: number) => {
    const it = findItem(profile, '声明页', prop) ?? findItem(profile, '页边距', prop)
    return (it ? itemPt(it) : undefined) ?? fallback
  }
  return {
    cjk: font as string,
    ...(typeof latin === 'string' ? { latin } : {}),
    size: size!,
    bold: get('加粗')?.value === true,
    align: (ALIGNS as readonly unknown[]).includes(align) ? (align as Align) : 'left',
    left: len('左边距', 90),
    right: len('右边距', 90),
    pitch: pitch!,
    indent: (indentIt ? itemIndentPt(indentIt, size!) : undefined) ?? 0,
    ...(before && itemPt(before) !== undefined ? { before: itemPt(before)! } : {}),
    ...(pos && itemPt(pos) !== undefined && kind === 'T' ? { position: itemPt(pos)! } : {}),
  }
}

/** 声明模板是否包含实质正文段落（排除规范仅写声明标题 T| 而未随附正文的空壳模板）。 */
export function hasDeclarationBody(paras: readonly DeclPara[] | undefined): boolean {
  if (!paras?.length) return false
  const bodyChars = paras
    .filter((p) => p.kind !== 'T')
    .map((p) => normText(inlineText(p.content)))
    .join('').length
  return bodyChars >= 8
}

/** 档案里某一份声明的模板文字。 */
export function declTemplate(profile: Profile, key: DeclKey): DeclPara[] | undefined {
  const v = findItem(profile, '声明页', '内容', { slot: key })?.value
  return typeof v === 'string' ? parseDeclTemplate(v) : undefined
}

/** 档案要求的声明（声明页/顺序 里列的，按次序；没写就按 DECL_KEYS）。 */
export function declOrder(profile: Profile): DeclKey[] {
  const v = findItem(profile, '声明页', '顺序')?.value
  if (typeof v !== 'string') return [...DECL_KEYS]
  const keys = v.split(/[,，、]/).map((s) => declKeyOf(s)).filter((k): k is DeclKey => !!k)
  return keys.length ? keys : [...DECL_KEYS]
}

const inlineHtml = (content: readonly Inline[], preserveBold = true) =>
  content.map((x) => (x.t === 'text' ? (x.b && preserveBold ? `<b>${esc(x.text)}</b>` : esc(x.text)) : x.t === 'cite' ? esc(x.text) : x.t === 'br' ? '<br>' : '')).join('')

/** 每页排几份声明（声明页/数量；没写时：若 original 总标题同时涵盖原创与授权且 copyright 无独立 T 仅以 H 接排，按 2 合排一页，否则 1）。 */
export function declPerPage(profile: Profile): number {
  const v = findItem(profile, '声明页', '数量')?.value
  if (typeof v === 'number' && v >= 1) return Math.floor(v)
  const orig = declTemplate(profile, 'original')
  const copy = declTemplate(profile, 'copyright')
  if (orig && copy) {
    const origTitle = orig.filter((p) => p.kind === 'T').map((p) => inlineText(p.content)).join('')
    const copyHasOwnTitle = copy.some((p) => p.kind === 'T')
    const tk = declKeysInText(origTitle)
    if (!copyHasOwnTitle && tk.includes('original') && tk.includes('copyright')) return 2
  }
  return 1
}

/**
 * 一份声明 → 定版页元素（第 page 页）。标题是一块、文字里有“）”后接“声明”的，在“）”后换行（不改字）。
 * follow：同一页上前面已经有一份声明（声明页/数量 大于 1），标题接在上一份末行后面，距离是标题的段前
 * （slot 为 <声明>-title 或 title）。
 */
export function declBoxes(profile: Profile, d: Declaration, page: number, follow = false): FixedBox[] {
  const boxes: FixedBox[] = []
  let prev: DeclKind | undefined
  d.paras.forEach((para, i) => {
    const text = inlineText(para.content)
    if (!normText(text)) return
    const look = declLook(profile, d.key, para.kind)
    // 原稿声明里的行内加粗是作者样式，声明页的字重由档案 slot 决定；
    // 档案生成的模板文字仍保留模板显式标出的加粗。
    let html = inlineHtml(para.content, d.parts.length === 0)
    if (para.kind === 'T') {
      const m = /^(.+）)(.+声明)$/.exec(text)
      if (m && para.content.length === 1 && para.content[0]!.t === 'text') html = `${esc(m[1]!)}<br>${esc(m[2]!)}`
    }
    const startPos = prev === undefined && !follow ? (look.position ?? declLook(profile, d.key, 'T').position) : look.position
    const followGap = prev === undefined && follow ? (look.before ?? declLook(profile, d.key, 'T').before ?? look.pitch) : look.before
    const at =
      prev === undefined
        ? follow
          ? { gap: followGap ?? 0 }
          : { position: startPos ?? look.before ?? 0 }
        : prev === para.kind
          ? { gap: look.pitch }
          : { gap: look.before ?? look.pitch }
    if (prev === undefined && !follow && startPos === undefined) throw new ProfileUnusableError(profile.id, ['声明页/位置（title：标题的位置）'])
    if (prev === undefined && follow && followGap === undefined)
      throw new ProfileUnusableError(profile.id, [`声明页/段前（${d.key ? `${d.key}-` : ''}title：同一页上后一份声明的标题和上一份末行的距离）`])
    boxes.push({
      id: para.id ?? `~decl-${d.key ?? 'x'}-${page}-${i}`,
      page,
      part: '声明页',
      style: look,
      html,
      text,
      texts: para.id ? [{ id: para.id, text }] : [],
      at,
      item: `声明页/${d.key ? `${d.key}-` : ''}${ELEMENT[para.kind]}`,
    })
    prev = para.kind
  })
  return boxes
}

/** 标题文字（页表、报告用）。 */
export const declTitle = (d: Declaration) => d.paras.filter((x) => x.kind === 'T').map((x) => inlineText(x.content)).join('')

export type { Heading }
