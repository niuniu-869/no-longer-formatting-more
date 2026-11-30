// 把档案解成排版要用的数：版心、每个部位的文字样式、相邻两种部位的基线距离。
// 这里只读档案，不碰 CSS；CSS 由 css.ts 按这些数和校准结果生成。

import {
  ALIGNS,
  type Align,
  findGap,
  findItem,
  itemIndentPt,
  itemPt,
  itemSizePt,
  paperSize,
  type PartName,
  type Profile,
} from '../profile.ts'
import { resolveFigurePlacement } from '../placement.ts'
import { type FootSpec, resolveFootnote } from './footnote-spec.ts'

/** 一个部位的文字样式。长度 pt。 */
export interface TextStyle {
  part: PartName
  /** 中文字体（档案里的字体名）。 */
  cjk: string
  /** 西文字体；没写就全用中文字体。 */
  latin?: string
  size: number
  bold: boolean
  italic: boolean
  align: Align
  /** 首行缩进，pt。 */
  indent: number
  /** 块内行距（基线到基线），pt。 */
  pitch: number
  /** 编号和题名之间的空白，pt（档案“分隔符”；没写取一个字宽）。 */
  labelGap: number
  /** 档案里显式写了该部位的“分隔符”宽度（用于图题/表题按规范拉开序号与题名间距）。 */
  explicitLabelGap?: boolean
  /** 排在页首时首行基线的位置（另起页的部位用），pt。 */
  position?: number
  /** 另起页规则。 */
  start?: 'page' | 'odd-page'
  /** 悬挂缩进（续行比首行多缩进多少，如参考文献），pt。 */
  hang?: number
  /** 没有文字的部位（图）：字体字号不用；对照表里它的首行、末行“基线”是图的上沿和下沿。 */
  box?: true
}

/** 没有文字的部位。档案不用写它的字体字号。 */
export const BOX_PARTS: ReadonlySet<PartName> = new Set(['图'])

/** 表格的线（三线表）：顶线、栏目线（表头下）、底线的粗细，pt。 */
export interface TableSpec {
  rules: { top: number; mid: number; bottom: number }
  headerBold: boolean
  /**
   * 表体中间的分隔线（表格/线型、表格/位置的 slot divider）：粗细，线的上沿在上一行末行基线之下多远，pt。
   * 线占它自己粗细的高度：隔着分隔线的两行，基线距离是表内行距加线粗。档案没写时用表的栏目线粗细、贴在行框下沿。
   */
  divider?: { thickness: number; top?: number }
}

export interface Gap {
  from: PartName
  to: PartName
  /** 基线到基线，pt。 */
  value: number
  /** 来自哪条格式项；没有就是按规则推出来的（derived）。 */
  item?: string
}

export interface LayoutSpec {
  paper: { width: number; height: number }
  left: number
  right: number
  /** 满页正文首行基线，pt。 */
  firstBaseline: number
  linesPerPage: number
  /**
   * 版心下边界：正文行的基线最低到哪里（档案 页边距/下边距 slot limit），pt。写了就严格按它分页，被标题、表格打乱网格的页上
   * 正文末行也不越过它；没写时照旧给半行余量（放得下每页行数、放不下多一行，见 css.ts 的 bottomMargin）。
   */
  bottomLimit?: number
  /**
   * 表跨页时续页上表的上方写什么（档案 表题/内容 slot continued）：{caption} 是表题全文，{label} 是表的编号（“表 2.1”）。
   * 没写时续页只重复表头（同以前）。
   */
  tableContinued?: string
  styles: Map<PartName, TextStyle>
  /** 正文部分里的签名和日期；没有专门格式项时沿用正文并靠右。 */
  signature?: TextStyle
  /** 上一正文行到签名首行的基线距离。 */
  signatureGap?: number
  /** 有样式的部位两两之间的基线距离（后一块不是另起页的部位）。 */
  gaps: Gap[]
  /** 引用标注：上标的字号；位置 super 一律上标，inline 一律平排，asis 照原稿（每一处按 Doc 的 cite.sup，没记的按上标）。 */
  cite: { size: number; position: 'super' | 'inline' | 'asis' }
  /** 用到表内文字时才有。 */
  table?: TableSpec
  /** 图名、资料来源相对图片的位置（档案的图题/位置、图注/位置）。用到图的部位时才有。 */
  figure?: { captionAbove: boolean; notesBeforeCaption: boolean }
  /** 独立公式：编号的右端超出版心右边多少（档案“公式/右边距”比版心的右边距小时为正），pt。用到公式时才有。 */
  equation?: { numberOut: number }
  /** 脚注（Doc 有脚注时才有，见 footnote-spec.ts）。脚注不进 styles：它不在正文流里，不和别的部位算间距。 */
  footnote?: FootSpec
}

export class ProfileUnusableError extends Error {
  readonly missing: string[]
  constructor(profile: string, missing: string[]) {
    super(`档案 ${profile} 缺排版要用的格式项：\n${missing.map((m) => `- ${m}`).join('\n')}`)
    this.missing = missing
  }
}

/**
 * 解档案。required 是这份 Doc 用到的部位（render 里由块渲染器申报；默认正文和一级到三级标题），
 * 只解这些部位的样式和它们两两之间的间距。缺东西时抛 ProfileUnusableError，列出全部缺项。
 */
export function resolveLayout(profile: Profile, required: readonly PartName[] = ['正文', '一级标题', '二级标题', '三级标题']): LayoutSpec {
  const missing: string[] = []
  const need = <T>(v: T | undefined, what: string): T => {
    if (v === undefined) missing.push(what)
    return v as T
  }
  const paper = paperSize(profile)
  const len = (part: PartName, prop: Parameters<typeof findItem>[2]) => {
    const it = findItem(profile, part, prop)
    return it ? itemPt(it) : undefined
  }
  const left = need(len('页边距', '左边距'), '页边距/左边距')
  const right = need(len('页边距', '右边距'), '页边距/右边距')
  const firstBaseline = need(len('页边距', '上边距'), '页边距/上边距（满页正文首行基线）')
  const bodyPitch = need(len('正文', '行距'), '正文/行距')
  let linesPerPage: number | undefined
  const lines = findItem(profile, '正文', '数量')
  if (lines && typeof lines.value === 'number') linesPerPage = lines.value
  else {
    const last = len('页边距', '下边距')
    if (last !== undefined && firstBaseline !== undefined && bodyPitch) linesPerPage = Math.floor((last - firstBaseline) / bodyPitch + 1e-6) + 1
  }
  need(linesPerPage, '正文/数量（每页行数）或 页边距/下边距（末行基线）')

  const contIt = findItem(profile, '表题', '内容', { slot: 'continued' })
  const tableContinued = typeof contIt?.value === 'string' && contIt.value.trim() ? contIt.value : undefined
  const limitIt = findItem(profile, '页边距', '下边距', { slot: 'limit' })
  const bottomLimit = limitIt ? itemPt(limitIt) : undefined
  if (limitIt && bottomLimit === undefined) missing.push('页边距/下边距（limit：正文行基线的最低位置，要写长度）')

  const styles = new Map<PartName, TextStyle>()
  for (const part of new Set<PartName>(['正文', ...required])) {
    if (part === '脚注') continue // 脚注另解（footnote-spec.ts）
    if (BOX_PARTS.has(part)) {
      // 没有文字：字体字号随正文（只为生成 CSS），行距不用
      const body = styles.get('正文')
      if (body) styles.set(part, { ...body, part, align: 'center', indent: 0, box: true })
      continue
    }
    const font = findItem(profile, part, '字体')
    const sizeIt = findItem(profile, part, '字号')
    const size = sizeIt ? itemSizePt(sizeIt) : undefined
    const pitchIt = findItem(profile, part, '行距')
    const alignIt = findItem(profile, part, '对齐')
    const indentIt = findItem(profile, part, '首行缩进')
    const posIt = findItem(profile, part, '位置')
    const startIt = findItem(profile, part, '起始规则')
    const latin = findItem(profile, part, '西文字体')
    const sepIt = findItem(profile, part, '分隔符')
    const parsedSepGap = (() => {
      if (!sepIt || size === undefined) return undefined
      const numeric = itemIndentPt(sepIt, size)
      if (numeric !== undefined) return numeric
      const desc = `${String(sepIt.value ?? '')} ${sepIt.say ?? ''}`
      if (/空\s*(?:一|1)\s*个?\s*(?:汉字符|全角|汉字|字)/.test(desc)) return size
      if (/空\s*(?:二|两|2)\s*个?\s*(?:汉字符|全角|汉字|字)/.test(desc)) return 2 * size
      if (/空\s*(?:半|0\.5)\s*个?\s*(?:汉字符|汉字|字)|空\s*(?:一|1)\s*个?\s*(?:半角|英文)?(?:空格|字符|格)/.test(desc)) return 0.5 * size
      return undefined
    })()
    const style: TextStyle = {
      part,
      cjk: need(typeof font?.value === 'string' ? font.value : undefined, `${part}/字体`),
      ...(typeof latin?.value === 'string' ? { latin: latin.value } : {}),
      size: need(size, `${part}/字号`),
      bold: findItem(profile, part, '加粗')?.value === true,
      italic: findItem(profile, part, '斜体')?.value === true,
      align: alignIt && (ALIGNS as readonly unknown[]).includes(alignIt.value) ? (alignIt.value as Align) : part === '公式' ? 'center' : 'left',
      indent: indentIt && size !== undefined ? (itemIndentPt(indentIt, size) ?? 0) : 0,
      // 标题等没写行距的，取正文行距
      pitch: (pitchIt ? itemPt(pitchIt) : undefined) ?? bodyPitch,
      labelGap: parsedSepGap ?? size ?? 0,
      ...(parsedSepGap !== undefined ? { explicitLabelGap: true } : {}),
    }
    if (startIt?.value === 'page' || startIt?.value === 'odd-page') {
      style.start = startIt.value
      style.position = need(posIt ? itemPt(posIt) : undefined, `${part}/位置（另起页的部位要写排在页首时的基线位置）`)
    }
    const hangIt = findItem(profile, part, '悬挂缩进')
    const hang = hangIt && size !== undefined ? itemIndentPt(hangIt, size) : undefined
    if (hang) style.hang = hang
    styles.set(part, style)
  }

  // 三线表：顶线、栏目线、底线的粗细（表格/线型，level 1、2、3）
  let table: TableSpec | undefined
  if (styles.has('表内文字')) {
    const rule = (level: number, what: string) => {
      const it = findItem(profile, '表格', '线型', { level })
      return need(it && typeof it.value === 'number' && it.unit === '磅' ? it.value : undefined, `表格/线型 level ${level}（${what}的粗细，磅）`)
    }
    table = {
      rules: { top: rule(1, '顶线'), mid: rule(2, '栏目线'), bottom: rule(3, '底线') },
      headerBold: findItem(profile, '表格', '加粗')?.value === true,
    }
    // 表体中间的分隔线（slot divider）：粗细；线的上沿在上一行基线之下多远
    const dw = findItem(profile, '表格', '线型', { slot: 'divider' })
    const dt = findItem(profile, '表格', '位置', { slot: 'divider' })
    const dtop = dt ? itemPt(dt) : undefined
    table.divider = {
      thickness: dw && typeof dw.value === 'number' && dw.unit === '磅' ? dw.value : table.rules.mid,
      ...(dtop !== undefined ? { top: dtop } : {}),
    }
  }
  // 图名在图上方还是下方；资料来源在图名之上还是之下（文字说明，如“图下方”“图名之上”）
  let figure: LayoutSpec['figure']
  if (styles.has('图') || styles.has('图题') || styles.has('图注')) {
    figure = resolveFigurePlacement(profile)
  }

  // 公式编号的右端（公式/右边距：编号右端到纸边）
  let equation: LayoutSpec['equation']
  if (styles.has('公式')) {
    const r = findItem(profile, '公式', '右边距')
    const v = r ? itemPt(r) : undefined
    equation = { numberOut: v !== undefined && right !== undefined ? Math.round((right - v) * 1000) / 1000 : 0 }
  }

  const footnote = required.includes('脚注') ? resolveFootnote(profile, need) : undefined

  // 正文各部分里的签名和日期是正文的变体，不单独占一个 PartName；slot 里的格式项覆盖正文对应属性。
  const body = styles.get('正文')
  const signature = body
    ? (() => {
        const slot = (prop: Parameters<typeof findItem>[2]) => findItem(profile, '正文', prop, { slot: 'signature' })
        const font = slot('字体')
        const latin = slot('西文字体')
        const sizeIt = slot('字号')
        const size = sizeIt ? itemSizePt(sizeIt) : undefined
        const pitchIt = slot('行距')
        const alignIt = slot('对齐')
        const indentIt = slot('首行缩进')
        const sepIt = slot('分隔符')
        return {
          ...body,
          ...(typeof font?.value === 'string' ? { cjk: font.value } : {}),
          ...(typeof latin?.value === 'string' ? { latin: latin.value } : {}),
          ...(size !== undefined ? { size } : {}),
          align: alignIt && (ALIGNS as readonly unknown[]).includes(alignIt.value) ? (alignIt.value as Align) : 'right',
          indent: indentIt && size !== undefined ? (itemIndentPt(indentIt, size) ?? 0) : 0,
          pitch: (pitchIt ? itemPt(pitchIt) : undefined) ?? body.pitch,
          labelGap: (sepIt && size !== undefined ? itemIndentPt(sepIt, size) : undefined) ?? size ?? body.size,
        }
      })()
    : undefined
  const signatureGapItem = findItem(profile, '正文', '段前', { slot: 'signature', pair: { from: '正文', to: '正文' } })
  const signatureGap = signatureGapItem ? itemPt(signatureGapItem) : undefined

  const headingStartParts = new Set<PartName>(['一级标题', '二级标题', '三级标题', '四级标题'])
  const gaps: Gap[] = []
  const explicit = (from: PartName, to: PartName) => {
    const it = findGap(profile, from, to)
    const v = it ? itemPt(it) : undefined
    if (!it || v === undefined) return undefined
    // 非范文实测的段间距不能明显小于字号（否则两段基线叠进同一行，导致校准页与正文文字层粘连）
    const floor = it.source.kind === 'sample' ? 0 : Math.round(styles.get(to)!.size * 0.9 * 100) / 100
    return { value: Math.max(v, floor), item: it.id }
  }
  for (const from of styles.keys()) {
    for (const to of styles.keys()) {
      // 标题类的另起页总在页首；非标题部位（中文摘要、参考文献）在同一部分内续排仍需段间距
      if (headingStartParts.has(to) && styles.get(to)!.start) continue
      const e = explicit(from, to)
      if (e) {
        gaps.push({ from, to, ...e })
        continue
      }
      // 同一部位连续两块之间未显式写同部位段间距时（如 参考文献>参考文献），默认取本部位自身行距，
      // 避免用 (X>正文)+(正文>X)-bodyPitch 反推把参考文献挤扁（如上交 9.5pt）或误拉成正文行距（如北大 19pt、复旦 20pt）
      if (from === to) {
        const ownPitch = styles.get(to)!.pitch
        const value = Math.max(ownPitch, Math.round(styles.get(to)!.size * 0.9 * 100) / 100)
        gaps.push({ from, to, value })
        continue
      }
      // 档案没写的一对：前一块“到正文”加上“正文到”后一块，再减去一个正文行距（两段都算进了一个正文行）
      const a = explicit(from, '正文')?.value ?? (from === '正文' ? bodyPitch : undefined)
      const b = explicit('正文', to)?.value ?? (to === '正文' ? bodyPitch : undefined)
      const raw = a !== undefined && b !== undefined ? a + b - bodyPitch : bodyPitch
      const value = Math.max(raw, Math.round(styles.get(to)!.size * 0.9 * 100) / 100)
      gaps.push({ from, to, value })
    }
  }

  const citeSize = findItem(profile, '引用标注', '字号')
  const citePos = findItem(profile, '引用标注', '位置')
  const bodySize = styles.get('正文')?.size ?? 12
  if (missing.length) throw new ProfileUnusableError(profile.id, missing)
  return {
    paper,
    left,
    right,
    firstBaseline,
    linesPerPage: linesPerPage!,
    ...(bottomLimit !== undefined ? { bottomLimit } : {}),
    ...(tableContinued ? { tableContinued } : {}),
    styles,
    ...(signature ? { signature } : {}),
    ...(signature ? { signatureGap: signatureGap ?? bodyPitch } : {}),
    gaps,
    cite: {
      size: (citeSize ? itemSizePt(citeSize) : undefined) ?? Math.round(bodySize * (2 / 3) * 10) / 10,
      position: citePos?.value === 'inline' ? 'inline' : citePos?.value === 'asis' ? 'asis' : 'super',
    },
    ...(table ? { table } : {}),
    ...(figure ? { figure } : {}),
    ...(equation ? { equation } : {}),
    ...(footnote ? { footnote } : {}),
  }
}
