// 只帮我查交 Word 时，按节的页面设置由代码核对（P15 第 5 类）。
//
// 开发集最后一次全跑：六个“埋了已知错误的 Word”里有 4 处埋的错被说成“通过”，全是页边距：改错的那一节（封面、声明所在的第 1 节）
// 上边距 54 磅、下边距 90 磅、左边距 54 磅，正文那一节没动。子 agent 的 measured 自己写着“正文节 72 磅；封面节 54 磅（与正文节不一致）”，
// status 却交了 pass；代码照收（以前 Word 的过没过全由子 agent 说了算）。
//
// 现在：页边距四边、装订线、页眉距、页脚距、纸张大小这些“每一节各有一份”的设置，由代码拿 docx-format 读出的每一节逐节比：
// 每一节都对上才 pass；有一节不合就 fail，measured 写明是第几节（管哪几段、从哪段文字到哪段文字）、各是多少。
// 节和节本来就该不同的，只认规范（或模板）给那一部分另写了的：比如规范写了封面另有边距、这一节正好是封面那一节（不含正文章节），
// 而且这一节对上了封面的那一条，这一节才不算全文边距的“不合”。子 agent 的判断只用在代码判不了的项上（目标说不出一个长度的，如“同范文”）。

import type { Engine, FormatItem, PageIssue, RelativePlacement } from './engine.ts'
import { sameFontAlias } from './formatting.ts'
import { provisional } from './labeling.ts'
import type { WordSectionSpan } from './template.ts'

/** docx-format 读出的一节（只用到这些字段）。 */
export interface DocxSection {
  index: number
  page?: { widthPt?: number; heightPt?: number }
  margins?: { topPt?: number; bottomPt?: number; leftPt?: number; rightPt?: number; gutterPt?: number; headerPt?: number; footerPt?: number }
}

export interface SectionVerdict { status: 'pass' | 'fail'; measured: string; why: string; sections: number[] }

/** 页面设置的属性 → docx-format 的哪个字段。 */
const MARGIN_FIELD: Readonly<Record<string, keyof NonNullable<DocxSection['margins']>>> = {
  上边距: 'topPt', 下边距: 'bottomPt', 左边距: 'leftPt', 右边距: 'rightPt', 装订线: 'gutterPt', 页眉距: 'headerPt', 页脚距: 'footerPt',
}
/** 说这个属性的词（从规范说法里取这一条的长度用）。 */
const PROP_WORDS: Readonly<Record<string, RegExp>> = {
  上边距: /上(?:页)?边距|上边界|上空|天头|\btop\b/i,
  下边距: /下(?:页)?边距|下边界|下空|地脚|\bbottom\b/i,
  左边距: /左(?:页)?边距|左边界|左空|\bleft\b/i,
  右边距: /右(?:页)?边距|右边界|右空|\bright\b/i,
  装订线: /装订/,
  页眉距: /页眉/,
  页脚距: /页脚/,
}
/** 长度容差（磅）：Word 里输 2.5 厘米存成 1417 或 1418 缇，差不到 0.1 磅；25.4 毫米对 25 毫米差 1.1 磅，算不合。 */
export const MARGIN_TOL = 0.6
/** 纸张宽高容差（磅）。 */
export const PAPER_TOL = 2

const LEN = /(\d+(?:\.\d+)?)\s*(mm|毫米|cm|厘米|公分|in(?:ch(?:es)?)?|英寸|pt|磅)(?![a-z])/gi
const toPt = (v: number, u: string) => (/mm|毫米/i.test(u) ? (v * 72) / 25.4 : /cm|厘米|公分/i.test(u) ? (v * 72) / 2.54 : /in|英寸/i.test(u) ? v * 72 : v)
const r2 = (v: number) => Math.round(v * 100) / 100
const mm = (pt: number) => r2((pt * 25.4) / 72)

/** 一段说法里这个属性的长度（磅）：先找“上边距 25mm”这样紧挨着的，找不到而整段只有一个长度就用它。 */
export function lengthFor(text: string, prop: string): number | undefined {
  const words = PROP_WORDS[prop]
  const all = [...text.matchAll(LEN)]
  if (words) {
    for (const m of all) {
      const before = text.slice(Math.max(0, m.index! - 12), m.index!)
      const near = before.split(/[；;。，,、]/).at(-1) ?? ''
      if (words.test(near)) return toPt(Number(m[1]), m[2]!)
    }
  }
  return all.length === 1 ? toPt(Number(all[0]![1]), all[0]![2]!) : undefined
}

/**
 * 一条格式项在 Word 里该是多少（磅）。档案里上下边距按排版器的约定存的是首行、末行基线（磅），不是 Word 的页边距，
 * 这两项从规范的说法（say，规范项再看原话）里取长度；别的边距本来就是到纸边的距离。说不出一个长度的返回 undefined（交给子 agent 的判断）。
 */
export function wordTarget(it: FormatItem): number | undefined {
  if (!(it.prop in MARGIN_FIELD)) return undefined
  if (typeof it.value === 'number' && ['毫米', '厘米', '英寸'].includes(it.unit)) return toPt(it.value, it.unit === '毫米' ? 'mm' : it.unit === '厘米' ? 'cm' : 'in')
  if (typeof it.value === 'number' && it.unit === '磅' && it.prop !== '上边距' && it.prop !== '下边距') return it.value
  const said = lengthFor(String(it.say ?? ''), it.prop)
  if (said !== undefined) return said
  if (it.source.kind === 'spec') return lengthFor(it.source.ref.quote, it.prop)
  return undefined
}

/** 这一节里有没有这一部分（按这一节短段落的文字认；认不出就当没有）。 */
const ANCHORS: Readonly<Record<string, RegExp>> = {
  声明页: /声明|授权|承诺书|版权/,
  中文摘要: /^摘\s*要$/,
  英文摘要: /^abstract$/i,
  目录: /^目\s*录$|^contents$/i,
  参考文献: /^参考文献$|^references$|^bibliography$/i,
  致谢: /^致\s*谢$|^acknowledg/i,
  附录: /^附\s*录/,
}
const BODY_ANCHOR = /^第\s*[一二三四五六七八九十百零〇\d]+\s*章|^chapter\s+\d/i
export function sectionHas(span: WordSectionSpan | undefined, part: string): boolean {
  if (!span) return false
  if (part === '正文') return span.texts.some((t) => BODY_ANCHOR.test(t))
  // 封面：第 1 节、而且这一节不含正文章节
  if (part === '封面' || part === '题名页') return span.index === 1 && !span.texts.some((t) => BODY_ANCHOR.test(t))
  const rx = ANCHORS[part]
  return !!rx && span.texts.some((t) => rx.test(t))
}

function where(span: WordSectionSpan | undefined, n: number): string {
  if (!span) return `第 ${n} 节`
  const t = span.texts
  const what = t.length ? `：${t[0]!.slice(0, 12)}${t.length > 1 ? ` … ${t.at(-1)!.slice(0, 12)}` : ''}` : ''
  return `第 ${n} 节（第 ${span.first}–${span.last} 段${what}）`
}

const WHOLE_PARTS: ReadonlySet<string> = new Set(['页边距', '纸张', '全文', '页眉', '页码', '页脚'])

/**
 * 代码能判的项逐节判。返回 id → 判定；判不了的（不是页面设置、目标说不出一个长度、Word 里没读到节）不在里面。
 * paper：纸型名 → 宽高（磅），用引擎的 PAPER 表。
 */
export function judgeSections(items: readonly FormatItem[], sections: readonly DocxSection[], spans: readonly WordSectionSpan[], paper: Readonly<Record<string, { width: number; height: number }>>): Map<string, SectionVerdict> {
  const out = new Map<string, SectionVerdict>()
  if (!sections.length) return out
  const spanOf = (s: DocxSection) => spans.find((x) => x.index === s.index)
  // 规范（或模板）给某一部分另写的页面设置：部位、属性、目标
  const partial = items.filter((it) => !WHOLE_PARTS.has(it.part) && it.prop in MARGIN_FIELD && it.source.kind !== 'default' && wordTarget(it) !== undefined)
  for (const it of items) {
    if (it.prop === '纸张大小') {
      const p = typeof it.value === 'string' ? paper[it.value] : undefined
      if (!p) continue
      const rows = sections.map((s) => {
        const w = s.page?.widthPt
        const h = s.page?.heightPt
        if (w === undefined || h === undefined) return { s, ok: undefined as boolean | undefined, text: `${where(spanOf(s), s.index)} 没写纸张` }
        const ok = (Math.abs(w - p.width) <= PAPER_TOL && Math.abs(h - p.height) <= PAPER_TOL) || (Math.abs(h - p.width) <= PAPER_TOL && Math.abs(w - p.height) <= PAPER_TOL)
        return { s, ok, text: `${where(spanOf(s), s.index)} ${r2(w)}×${r2(h)} 磅（${mm(w)}×${mm(h)} 毫米）${ok ? '' : '，不合'}` }
      })
      const known = rows.filter((r) => r.ok !== undefined)
      if (!known.length) continue
      const bad = known.filter((r) => !r.ok)
      out.set(it.id, {
        status: bad.length ? 'fail' : 'pass',
        measured: `${rows.map((r) => r.text).join('；')}；要 ${it.value}（${r2(p.width)}×${r2(p.height)} 磅）`,
        why: bad.length ? `代码按 Word 每一节的页面设置核对：${bad.map((r) => `第 ${r.s.index} 节`).join('、')}纸张不合` : `代码按 Word 每一节的页面设置核对：${known.length} 节纸张都对上`,
        sections: bad.map((r) => r.s.index),
      })
      continue
    }
    const field = MARGIN_FIELD[it.prop]
    if (!field) continue
    const target = wordTarget(it)
    if (target === undefined) continue
    const whole = WHOLE_PARTS.has(it.part)
    // 某一部分另写的：只看含这一部分的节；认不出是哪一节的交给子 agent
    const mine = whole ? [...sections] : sections.filter((s) => sectionHas(spanOf(s), it.part))
    if (!mine.length) continue
    const rows = mine.map((s) => {
      const v = s.margins?.[field]
      const span = spanOf(s)
      if (v === undefined) return { s, ok: undefined as boolean | undefined, text: `${where(span, s.index)} 没写${it.prop}` }
      if (Math.abs(v - target) <= MARGIN_TOL) return { s, ok: true, text: `${where(span, s.index)} ${r2(v)} 磅（${mm(v)} 毫米）` }
      // 全文的边距：这一节是规范另写了边距的那一部分（不含正文章节），而且对上了那一条，不算全文这一条的不合
      const other = whole && !sectionHas(span, '正文') ? partial.find((p) => p.prop === it.prop && sectionHas(span, p.part) && Math.abs(v - wordTarget(p)!) <= MARGIN_TOL) : undefined
      if (other) return { s, ok: true, text: `${where(span, s.index)} ${r2(v)} 磅（${mm(v)} 毫米），按${other.part}另写的${it.prop}（${other.id}）对上` }
      return { s, ok: false, text: `${where(span, s.index)} ${r2(v)} 磅（${mm(v)} 毫米），不合` }
    })
    const known = rows.filter((r) => r.ok !== undefined)
    if (!known.length) continue
    const bad = known.filter((r) => !r.ok)
    out.set(it.id, {
      status: bad.length ? 'fail' : 'pass',
      measured: `${rows.map((r) => r.text).join('；')}；要 ${mm(target)} 毫米（${r2(target)} 磅）`,
      why: bad.length
        ? `代码按 Word 每一节的页面设置核对${whole ? '' : `（含“${it.part}”的节）`}：${bad.map((r) => `第 ${r.s.index} 节`).join('、')}的${it.prop}不合，有一节不合就不算通过`
        : `代码按 Word 每一节的页面设置核对${whole ? '' : `（含“${it.part}”的节）`}：${known.length} 节的${it.prop}都对上`,
      sections: bad.map((r) => r.s.index),
    })
  }
  return out
}

// ---------------------------------------------------------------- 段落实际格式确定性核对（G-04）

export interface DocxParagraphInfo {
  index: number
  text: string
  style?: { id?: string; name?: string; displayName?: string }
  outlineLevel?: number
  inTable?: boolean
  resolved?: {
    font?: { value?: { cjk?: string; latin?: string } }
    sizePt?: { value?: number }
    bold?: { value?: boolean }
    italic?: { value?: boolean }
    align?: { value?: string }
    indent?: { value?: { firstChars?: number; hangingChars?: number; firstPt?: number; hangingPt?: number } }
    spacing?: { value?: { beforePt?: number; afterPt?: number; line?: number; lineRule?: string; multiple?: number; fixedPt?: number } }
  }
}

export interface ParagraphVerdict {
  status: 'pass' | 'fail'
  measured: string
  why: string
  paragraphs: number[]
}

const PARA_PARTS: ReadonlySet<string> = new Set([
  '正文',
  '一级标题',
  '二级标题',
  '三级标题',
  '四级标题',
  '中文摘要',
  '英文摘要',
  '参考文献',
])

const ALIGN_HUMAN_WORD: Readonly<Record<string, string>> = {
  left: '左对齐',
  center: '居中',
  right: '右对齐',
  justify: '两端对齐',
}

function normWordAlign(raw: string | undefined): string {
  const s = (raw ?? '').trim().toLowerCase()
  if (s === 'both' || s === 'justify' || s === 'distribute') return 'justify'
  if (s === 'center') return 'center'
  if (s === 'right' || s === 'end') return 'right'
  return 'left'
}

function styleHeadingLevel(p: DocxParagraphInfo): 1 | 2 | 3 | 4 | undefined {
  if (p.outlineLevel !== undefined && p.outlineLevel >= 1 && p.outlineLevel <= 4) {
    return p.outlineLevel as 1 | 2 | 3 | 4
  }
  const s = `${p.style?.id ?? ''} | ${p.style?.name ?? ''} | ${p.style?.displayName ?? ''}`.toLowerCase()
  const m = /(?:^|[\s|_.-])(?:heading|标题)\s*([1-4])(?![0-9])/.exec(s) ?? /^(?:h)?([1-4])\s*\|/.exec(s)
  if (m) return Number(m[1]) as 1 | 2 | 3 | 4
  return undefined
}

function isSpecialNonBodyStyle(p: DocxParagraphInfo): boolean {
  const s = `${p.style?.id ?? ''} ${p.style?.name ?? ''} ${p.style?.displayName ?? ''}`.toLowerCase()
  return /\b(?:toc|caption|header|footer|footnote|signature)\b|目录|题注|表题|图题|表注|图注|页眉|页脚|脚注|公式|封面|声明|关键词/.test(s)
}

function classifyActualParagraphs(paras: readonly DocxParagraphInfo[], items: readonly FormatItem[]): Map<string, DocxParagraphInfo[]> {
  const byPart = new Map<string, DocxParagraphInfo[]>()
  for (const k of PARA_PARTS) byPart.set(k, [])
  const push = (part: string, p: DocxParagraphInfo) => byPart.get(part)?.push(p)

  const nonEmpty = paras.filter((p) => !p.inTable && p.text.replace(/[\s\u3000]+/g, '').length > 0)
  const hasDotHeading = nonEmpty.some((p) => /^\s*\d{1,2}\.\d{1,2}(?:\.\d{1,2})*\s*\S/.test(p.text))
  const h4SpecUsesParenCn = items.some((it) => it.part === '四级标题' && /[（(][一二三1]/.test(`${it.say ?? ''} ${String(it.value ?? '')}`))

  type Region = 'pre' | 'abstract-zh' | 'abstract-en' | 'toc' | 'main' | 'references' | 'back'
  let region: Region = 'pre'

  for (const p of nonEmpty) {
    const trimmed = p.text.trim()
    const sq = trimmed.replace(/[\s\u3000]+/g, '')
    const stLv = styleHeadingLevel(p)

    if (/^(?:中文)?摘\s*要$/.test(trimmed) || sq === '摘要' || sq === '中文摘要') {
      region = 'abstract-zh'
      continue
    }
    if (/^abstract$/i.test(sq) || /^english\s*abstract$/i.test(trimmed)) {
      region = 'abstract-en'
      continue
    }
    if (/^(?:中文)?目\s*[录次]$/.test(trimmed) || /^contents$/i.test(sq) || /^table\s+of\s+contents$/i.test(trimmed)) {
      region = 'toc'
      continue
    }
    if (/^参考文献$|^references$|^bibliography$/i.test(sq)) {
      region = 'references'
      continue
    }
    if (/^(?:致谢|后记)$|^acknowledg/i.test(sq) || /^附录[A-Z一二三四]?$/i.test(sq) || /^(?:作者简历|个人简历|攻读.*成果|在学期间.*成果)/.test(sq)) {
      region = 'back'
      continue
    }
    if (
      region === 'toc' &&
      (isSpecialNonBodyStyle(p) || /\t\s*(?:\d+|[IVXLCDM]+)\s*$/i.test(p.text) || /[.…·]{2,}\s*(?:\d+|[IVXLCDM]+)\s*$/i.test(trimmed))
    ) {
      continue
    }
    if (
      !isSpecialNonBodyStyle(p) &&
      (/^第\s*[一二三四五六七八九十百零〇\d]+\s*[章节篇]/.test(trimmed) ||
        /^chapter\s+\d+/i.test(trimmed) ||
        (stLv === 1 && !/声明|授权|承诺/.test(sq)) ||
        (region !== 'pre' && region !== 'toc' && region !== 'references' && /^\d{1,2}[\s　]+[\u4e00-\u9fffA-Za-z]/.test(trimmed) && trimmed.length <= 40 && !/[。！？；;]$/.test(trimmed)))
    ) {
      region = 'main'
      push('一级标题', p)
      continue
    }

    if (region === 'toc') continue
    if (region === 'abstract-zh') {
      if (/^(?:关键词|关键字)\s*[：:]/.test(trimmed)) {
        region = 'pre'
        continue
      }
      if (!isSpecialNonBodyStyle(p) || /摘要/.test(`${p.style?.name ?? ''}${p.style?.displayName ?? ''}`)) push('中文摘要', p)
      continue
    }
    if (region === 'abstract-en') {
      if (/^key\s*words?\s*[：:]/i.test(trimmed)) {
        region = 'pre'
        continue
      }
      if (!isSpecialNonBodyStyle(p) || /abstract|摘要/i.test(`${p.style?.name ?? ''}${p.style?.displayName ?? ''}`)) push('英文摘要', p)
      continue
    }
    if (region === 'references') {
      if (!isSpecialNonBodyStyle(p) || /bib|ref|文献/i.test(`${p.style?.id ?? ''}${p.style?.name ?? ''}${p.style?.displayName ?? ''}`)) {
        push('参考文献', p)
      }
      continue
    }
    if (region !== 'main') continue

    if (stLv && stLv >= 1 && stLv <= 4) {
      push((['', '一级标题', '二级标题', '三级标题', '四级标题'] as const)[stLv]!, p)
      continue
    }

    // 即使作者误用了 Normal 样式，也按章节内的独立短标题编号识别出真实标题段落（如四级标题“（一）……”用成 Normal 10pt Arial）
    if (trimmed.length <= 48 && !/[。！？；;]$/.test(trimmed)) {
      if (/^\d{1,2}\.\d{1,2}\.\d{1,2}\.\d{1,2}(?![.\d])\s*\S/.test(trimmed)) {
        push('四级标题', p)
        continue
      }
      if (/^[（(][一二三四五六七八九十]{1,3}[)）]\s*\S/.test(trimmed) && (hasDotHeading || h4SpecUsesParenCn)) {
        push('四级标题', p)
        continue
      }
      if (/^\d{1,2}\.\d{1,2}\.\d{1,2}(?![.\d])\s*\S/.test(trimmed)) {
        push('三级标题', p)
        continue
      }
      if (/^\d{1,2}\.\d{1,2}(?![.\d])\s*\S/.test(trimmed)) {
        push('二级标题', p)
        continue
      }
    }

    if (isSpecialNonBodyStyle(p)) continue
    if (/^(?:表|图|Figure|Fig\.?|Table|Tab\.?)\s*[\dA-Z]/i.test(trimmed)) continue
    if (/^(?:资料来源|数据来源|注[：:])/.test(trimmed)) continue
    if (/^[•●▪◦]/.test(trimmed)) continue
    push('正文', p)
  }

  return byPart
}

function parseWordLineSpec(it: FormatItem):
  | { kind: 'multiple'; mult: number; label: string }
  | { kind: 'pt'; pt: number; minOnly: boolean; label: string }
  | undefined {
  const txt = `${it.say ?? ''} ${it.source.kind === 'spec' ? it.source.ref.quote : ''}`.replace(/\s+/g, '')
  if (!txt || /同范文|同模板|同zjuthesis|换行时/i.test(txt)) return undefined
  if (/单倍行距|^单倍$/.test(txt)) return { kind: 'multiple', mult: 1, label: '单倍行距' }
  if (/双倍行距|^双倍$/.test(txt)) return { kind: 'multiple', mult: 2, label: '2倍行距' }
  const multM = /(\d+(?:\.\d+)?)倍/.exec(txt)
  if (multM) return { kind: 'multiple', mult: Number(multM[1]), label: `${multM[1]}倍行距` }
  const ptM = /(固定值?|最小值?|至少)?(\d+(?:\.\d+)?)(?:磅|pt)/i.exec(txt)
  if (ptM) {
    const minOnly = /最小值?|至少/.test(ptM[1] ?? '')
    return { kind: 'pt', pt: Number(ptM[2]), minOnly, label: `${minOnly ? '最小值' : '固定值'}${ptM[2]}磅` }
  }
  if (it.unit === '倍' && typeof it.value === 'number') return { kind: 'multiple', mult: it.value, label: `${it.value}倍行距` }
  return undefined
}

function parseWordSpaceSpec(
  it: FormatItem,
): { kind: 'zero'; label: string } | { kind: 'pt'; pt: number; label: string } | { kind: 'lines'; lines: number; label: string } | undefined {
  const prop = it.prop as '段前' | '段后'
  if (it.pair) {
    const isHeading = /级标题$/.test(it.part)
    if (!isHeading && (it.pair.from !== it.part || it.pair.to !== it.part)) return undefined
    if (isHeading && !((prop === '段前' && it.pair.to === it.part) || (prop === '段后' && it.pair.from === it.part))) return undefined
  }
  const txt = `${it.say ?? ''} ${it.source.kind === 'spec' ? it.source.ref.quote : ''}`.replace(/\s+/g, '')
  if (!txt || /同范文|同模板|同zjuthesis|推算/i.test(txt)) return undefined
  if (/段前[、和与及]?段后(?:均为|都是|各为|为)?(?:0|零)(?:行|磅|pt)?|不空行|不另空|无段前段后/i.test(txt)) {
    return { kind: 'zero', label: '0行（0磅）' }
  }
  const propZero = new RegExp(`${prop}(?:间距|距离)?(?:为|是|:|：)?(?:0|零)(?:行|磅|pt)?(?![.\\d])`, 'i')
  if (propZero.test(txt)) return { kind: 'zero', label: '0行（0磅）' }
  const otherProp = prop === '段前' ? '段后' : '段前'
  const specific = new RegExp(`${prop}(?:间距|距离)?(?:为|是|:|：)?(\\d+(?:\\.\\d+)?)(行|磅|pt)`, 'i').exec(txt)
  const solo = !txt.includes(otherProp) ? /(\d+(?:\.\d+)?)(行|磅|pt)/i.exec(txt) : null
  const m = specific ?? solo
  if (m) {
    const v = Number(m[1])
    if (v === 0) return { kind: 'zero', label: '0行（0磅）' }
    if (/行/.test(m[2]!)) return { kind: 'lines', lines: v, label: `${v}行` }
    return { kind: 'pt', pt: v, label: `${v}磅` }
  }
  if (it.unit === '行' && typeof it.value === 'number') {
    return it.value === 0 ? { kind: 'zero', label: '0行（0磅）' } : { kind: 'lines', lines: it.value, label: `${it.value}行` }
  }
  return undefined
}

const TOC_ENTRY_PROPS: ReadonlySet<string> = new Set(['字体', '西文字体', '字号', '加粗', '行距'])

const FIG_CAP_WORD_RE = /^续?(?:图|Figure|Fig\.?)\s*[\dA-Z一二三四五六七八九十]/i
const TBL_CAP_WORD_RE = /^续?(?:表|Table|Tab\.?)\s*[\dA-Z一二三四五六七八九十]/i
const NOTE_WORD_RE = /^(?:(?:资料|数据|图片?|文献|图表)?来源|(?:注|注释|说明|备注)\s*\d*|Source|Notes?)\s*[：:]/i
const TBL_UNIT_WORD_RE = /^[（(]?\s*(?:计量)?单位\s*[：:]/

function resolveWordPlacement(
  e: Partial<Pick<Engine, 'parseRelativePlacement'>>,
  part: '图注' | '表题' | '表注',
  value: unknown,
  say?: string,
): RelativePlacement | undefined {
  if (typeof e.parseRelativePlacement === 'function') {
    return e.parseRelativePlacement(part, value, say)
  }
  const s = `${typeof value === 'string' ? value : ''} ${say ?? ''}`
  if (part === '图注') {
    if (/图[名题号][之的]?正?[左右]?上|图与图[名题号]之间/.test(s)) return { relation: 'above', anchor: '图题' }
    if (/图[名题号][之的]?正?[左右]?下|图[之的]?[左右]?下/.test(s)) return { relation: 'below', anchor: '图题' }
    return undefined
  }
  if (part === '表题') {
    if (/表(?![题名号注])[格体]?[之的]?正?[左右]?下/.test(s)) return { relation: 'below', anchor: '表内文字' }
    if (/表(?![题名号注])[格体头]?[之的]?正?[左右]?上/.test(s)) return { relation: 'above', anchor: '表内文字' }
    return undefined
  }
  if (/表(?![题名号注])[格体头]?[之的]?正?[左右]?上/.test(s) && !/表(?![题名号注])[格体]?[之的]?正?[左右]?下/.test(s)) {
    return { relation: 'above', anchor: '表内文字' }
  }
  if (/表(?![题名号注])[格体]?[之的]?正?[左右]?下|表底/.test(s)) return { relation: 'below', anchor: '表内文字' }
  return undefined
}

function analyzeCaptionAndNoteOrders(paras: readonly DocxParagraphInfo[]) {
  const isEmpty = (p: DocxParagraphInfo) => !p.inTable && p.text.replace(/[\s\u3000]+/g, '').length === 0
  const styleText = (p: DocxParagraphInfo) => `${p.style?.id ?? ''} ${p.style?.name ?? ''} ${p.style?.displayName ?? ''}`
  const isNotePara = (p: DocxParagraphInfo) =>
    !p.inTable &&
    !TBL_UNIT_WORD_RE.test(p.text.trim()) &&
    (NOTE_WORD_RE.test(p.text.trim()) || /(?:图注|表注|(?:figure|table)\s*note)/i.test(styleText(p)))
  const isTblCap = (p: DocxParagraphInfo) => !p.inTable && TBL_CAP_WORD_RE.test(p.text.trim())
  const isFigCap = (p: DocxParagraphInfo) => !p.inTable && FIG_CAP_WORD_RE.test(p.text.trim())

  const tableSpans: { start: number; end: number }[] = []
  for (let i = 0; i < paras.length; i += 1) {
    if (!paras[i]!.inTable) continue
    const start = i
    while (i + 1 < paras.length && paras[i + 1]!.inTable) i += 1
    tableSpans.push({ start, end: i })
  }

  const claimedTblCaps = new Set<number>()
  const claimedTblNotes = new Set<number>()
  const tableCaptionOrders: { p: DocxParagraphInfo; actual: 'above' | 'below' }[] = []
  const tableNoteOrders: { p: DocxParagraphInfo; actual: 'above' | 'below' }[] = []

  // 第一遍扫描每张表格紧邻上方（表题通常在表上方；若把表注误放在表上方也一并识别）
  for (const t of tableSpans) {
    for (let k = t.start - 1; k >= Math.max(0, t.start - 4); k -= 1) {
      const p = paras[k]!
      if (p.inTable || claimedTblCaps.has(k) || claimedTblNotes.has(k)) break
      if (isEmpty(p)) {
        if (k - 1 >= 0 && isFigCap(paras[k - 1]!)) break
        continue
      }
      if (TBL_UNIT_WORD_RE.test(p.text.trim())) continue
      if (isTblCap(p)) {
        claimedTblCaps.add(k)
        tableCaptionOrders.push({ p, actual: 'above' })
        continue
      }
      if (isNotePara(p) && !(k - 1 >= 0 && isFigCap(paras[k - 1]!)) && !(k + 1 < paras.length && isFigCap(paras[k + 1]!))) {
        claimedTblNotes.add(k)
        tableNoteOrders.push({ p, actual: 'above' })
        continue
      }
      break
    }
  }

  // 第二遍扫描每张表格紧邻下方（表注通常在表下方；若表题置于表下方也在此识别）
  for (const t of tableSpans) {
    const afterHits: { idx: number; kind: 'cap' | 'note'; p: DocxParagraphInfo }[] = []
    for (let k = t.end + 1; k <= Math.min(paras.length - 1, t.end + 4); k += 1) {
      const p = paras[k]!
      if (p.inTable || claimedTblCaps.has(k) || claimedTblNotes.has(k)) break
      if (isEmpty(p)) {
        if (k + 1 < paras.length && (isFigCap(paras[k + 1]!) || isNotePara(paras[k + 1]!))) break
        continue
      }
      if (isTblCap(p)) {
        claimedTblCaps.add(k)
        afterHits.push({ idx: k, kind: 'cap', p })
        continue
      }
      if (isNotePara(p) && !(k + 1 < paras.length && isFigCap(paras[k + 1]!))) {
        claimedTblNotes.add(k)
        afterHits.push({ idx: k, kind: 'note', p })
        continue
      }
      break
    }
    for (const h of afterHits) {
      if (h.kind === 'cap') tableCaptionOrders.push({ p: h.p, actual: 'below' })
      else tableNoteOrders.push({ p: h.p, actual: 'below' })
    }
  }
  tableCaptionOrders.sort((a, b) => a.p.index - b.p.index)
  tableNoteOrders.sort((a, b) => a.p.index - b.p.index)

  const figNotePairs: { p: DocxParagraphInfo; cap: DocxParagraphInfo; actual: 'above' | 'below' }[] = []
  for (let i = 0; i < paras.length; i += 1) {
    const p = paras[i]!
    if (p.inTable || claimedTblNotes.has(i) || !isNotePara(p)) continue
    let matchedCap: DocxParagraphInfo | undefined
    // 先找紧邻（距离 1），再找隔一段（距离 2，仅允许中间是另一条注文或图片空段，不跨正文长句或标题）
    const candidates: { cap: DocxParagraphInfo; score: number }[] = []
    for (const d of [-1, 1, -2, 2] as const) {
      const j = i + d
      if (j < 0 || j >= paras.length) continue
      const cand = paras[j]!
      if (!isFigCap(cand)) continue
      if (Math.abs(d) === 1) {
        candidates.push({ cap: cand, score: 0 })
      } else {
        const mid = paras[i + d / 2]!
        if (mid.inTable) continue
        if (isNotePara(mid)) candidates.push({ cap: cand, score: 1 })
        else if (isEmpty(mid)) candidates.push({ cap: cand, score: 2 })
      }
    }
    candidates.sort((a, b) => a.score - b.score)
    matchedCap = candidates[0]?.cap
    if (matchedCap) {
      figNotePairs.push({ p, cap: matchedCap, actual: p.index < matchedCap.index ? 'above' : 'below' })
    }
  }

  return { figNotePairs, tableCaptionOrders, tableNoteOrders }
}

function tocEntryLevel(p: DocxParagraphInfo): number | 'any' | undefined {
  if (p.inTable) return undefined
  const trimmed = p.text.trim()
  const sq = trimmed.replace(/[\s\u3000]+/g, '')
  if (!sq || /^(?:中文|英文)?目[录次]$|^contents$|^tableofcontents$/i.test(sq)) return undefined
  const rawStyle = `${p.style?.id ?? ''} | ${p.style?.name ?? ''} | ${p.style?.displayName ?? ''}`
  if (/toc\s*heading|目录标题|英文目录|table\s*of\s*figures|插图|附表|图表目录/i.test(rawStyle)) return undefined
  const m = /(?:^|[\s|_.-])toc\s*([1-9])(?![0-9a-z])/i.exec(rawStyle) ?? /目录\s*([1-9])(?![0-9])/.exec(rawStyle)
  if (m) return Number(m[1])
  if (/(?:^|[\s|_.-])toc(?![a-z])/i.test(rawStyle) || /目录/.test(rawStyle)) return 'any'
  return undefined
}

/**
 * 由代码对 docx-format.json 里实际出现的段落做确定性核对（正文、一至四级标题、中英文摘要、参考文献、目录条目）。
 * 绝不拿 0 段使用的空置样式充当 pass，也绝不拿 PDF 基线距去比 Word 段前段后。
 */
export function judgeParagraphStyles(
  e: Pick<Engine, 'matchesFont' | 'itemSizePt' | 'itemPt'> & Partial<Pick<Engine, 'parseRelativePlacement'>>,
  items: readonly FormatItem[],
  docxFmt: unknown,
): { verdicts: Map<string, ParagraphVerdict>; emptyParts: ReadonlySet<string> } {
  const verdicts = new Map<string, ParagraphVerdict>()
  const emptyParts = new Set<string>()
  const paras = (docxFmt as { paragraphs?: DocxParagraphInfo[] } | undefined)?.paragraphs
  if (!Array.isArray(paras) || !paras.length) return { verdicts, emptyParts }

  const byPart = classifyActualParagraphs(paras, items)
  for (const [part, list] of byPart) {
    if (!list.length) emptyParts.add(part)
  }

  const tocAll: DocxParagraphInfo[] = []
  const tocByLevel = new Map<number, DocxParagraphInfo[]>([[1, []], [2, []], [3, []]])
  for (const p of paras) {
    const tlv = tocEntryLevel(p)
    if (tlv === undefined) continue
    tocAll.push(p)
    if (typeof tlv === 'number') tocByLevel.get(tlv)?.push(p)
  }
  if (!tocAll.length) emptyParts.add('目录')

  const orders = analyzeCaptionAndNoteOrders(paras)

  for (const it of items) {
    if (it.prop === '位置' && !it.slot && !it.pair && it.level === undefined && (it.part === '图注' || it.part === '表题' || it.part === '表注')) {
      const parsed = resolveWordPlacement(e, it.part, it.value, it.say)
      if (parsed) {
        const orderChecked: { p: DocxParagraphInfo; ok: boolean; desc: string; detail: string }[] = []
        if (it.part === '图注') {
          if (!orders.figNotePairs.length) {
            emptyParts.add('图注')
            continue
          }
          for (const x of orders.figNotePairs) {
            const ok = x.actual === parsed.relation
            const desc = x.actual === 'above' ? '在图题上方' : '在图题下方'
            orderChecked.push({
              p: x.p,
              ok,
              desc,
              detail: `第${x.p.index}段图注位于第${x.cap.index}段图题${x.actual === 'above' ? '上方' : '下方'}`,
            })
          }
        } else if (it.part === '表题') {
          if (!orders.tableCaptionOrders.length) {
            emptyParts.add('表题')
            continue
          }
          for (const x of orders.tableCaptionOrders) {
            const ok = x.actual === parsed.relation
            const desc = x.actual === 'above' ? '在表格上方' : '在表格下方'
            orderChecked.push({
              p: x.p,
              ok,
              desc,
              detail: `第${x.p.index}段表题位于表格${x.actual === 'above' ? '上方' : '下方'}`,
            })
          }
        } else {
          if (!orders.tableNoteOrders.length) {
            emptyParts.add('表注')
            continue
          }
          for (const x of orders.tableNoteOrders) {
            const ok = x.actual === parsed.relation
            const desc = x.actual === 'above' ? '在表格上方' : '在表格下方'
            orderChecked.push({
              p: x.p,
              ok,
              desc,
              detail: `第${x.p.index}段表注位于表格${x.actual === 'above' ? '上方' : '下方'}`,
            })
          }
        }
        const badOrder = orderChecked.filter((c) => !c.ok)
        verdicts.set(it.id, {
          status: badOrder.length ? 'fail' : 'pass',
          measured: badOrder.length
            ? `${badOrder.slice(0, 4).map((c) => c.detail).join('；')}${badOrder.length > 4 ? `等${badOrder.length}处` : ''}`
            : `${it.part}共${orderChecked.length}处均${orderChecked[0]!.desc}`,
          why: badOrder.length
            ? `代码按Word实际段落顺序核对：${badOrder.slice(0, 4).map((c) => c.detail).join('；')}，不合「${it.say}」`
            : `代码按Word实际段落顺序核对：${it.part}共${orderChecked.length}处位置均符合「${it.say}」`,
          paragraphs: badOrder.map((c) => c.p.index),
        })
        continue
      }
    }
    let list: DocxParagraphInfo[] = []
    let partLabel: string = it.part
    if (it.part === '目录') {
      if (it.slot || it.pair || !TOC_ENTRY_PROPS.has(it.prop)) continue
      if (it.level === 1 || it.level === 2 || it.level === 3) {
        list = tocByLevel.get(it.level) ?? []
        partLabel = `目录（第${it.level}级）`
      } else if (it.level === undefined) {
        list = tocAll
      } else {
        continue
      }
    } else {
      if (!PARA_PARTS.has(it.part) || it.slot || it.level !== undefined) continue
      list = byPart.get(it.part) ?? []
    }
    if (!list.length) continue

    const checked: { p: DocxParagraphInfo; ok: boolean; desc: string }[] = []

    if (it.prop === '字体' && typeof it.value === 'string') {
      for (const p of list) {
        if (!/[\u4e00-\u9fff]/.test(p.text)) continue
        const cjk = p.resolved?.font?.value?.cjk
        const ok = !!cjk && sameFontAlias(cjk, it.value, e)
        checked.push({ p, ok, desc: cjk || '未设中文字体' })
      }
      if (!checked.length) continue
    } else if (it.prop === '西文字体' && typeof it.value === 'string') {
      for (const p of list) {
        if (!/[A-Za-z0-9]/.test(p.text)) continue
        const latin = p.resolved?.font?.value?.latin
        const ok = !!latin && sameFontAlias(latin, it.value, e)
        checked.push({ p, ok, desc: latin || '未设西文字体' })
      }
      if (!checked.length) continue
    } else if (it.prop === '字号') {
      const targetPt = e.itemSizePt(it)
      if (targetPt === undefined) continue
      for (const p of list) {
        const sz = p.resolved?.sizePt?.value
        if (typeof sz !== 'number') continue
        const ok = Math.abs(sz - targetPt) <= 0.25
        checked.push({ p, ok, desc: `${r2(sz)}磅` })
      }
      if (!checked.length) continue
    } else if (it.prop === '加粗' && typeof it.value === 'boolean') {
      for (const p of list) {
        const b = Boolean(p.resolved?.bold?.value)
        checked.push({ p, ok: b === it.value, desc: b ? '加粗' : '不加粗' })
      }
    } else if (it.prop === '对齐' && typeof it.value === 'string') {
      if (!['left', 'center', 'right', 'justify'].includes(it.value)) continue
      for (const p of list) {
        const al = normWordAlign(p.resolved?.align?.value)
        checked.push({ p, ok: al === it.value, desc: ALIGN_HUMAN_WORD[al] ?? al })
      }
    } else if (it.prop === '行距') {
      const spec = parseWordLineSpec(it)
      if (!spec) continue
      for (const p of list) {
        const sp = p.resolved?.spacing?.value
        const rule = sp?.lineRule
        const mult = sp?.multiple ?? (!rule ? 1 : undefined)
        const fixed = sp?.fixedPt
        if (spec.kind === 'multiple') {
          const ok = (rule === 'auto' || !rule) && mult !== undefined && Math.abs(mult - spec.mult) <= 0.06
          const desc =
            rule === 'auto' || !rule
              ? `${r2(mult ?? 1)}倍行距`
              : `${rule === 'atLeast' ? '最小值' : '固定值'}${r2(fixed ?? 0)}磅`
          checked.push({ p, ok, desc })
        } else {
          const ruleOk = spec.minOnly ? rule === 'atLeast' : rule === 'exact' || rule === 'atLeast'
          const ok = ruleOk && fixed !== undefined && Math.abs(fixed - spec.pt) <= 0.8
          const desc =
            fixed !== undefined && rule !== 'auto'
              ? `${rule === 'atLeast' ? '最小值' : '固定值'}${r2(fixed)}磅`
              : `${r2(mult ?? 1)}倍行距`
          checked.push({ p, ok, desc })
        }
      }
    } else if (it.prop === '段前' || it.prop === '段后') {
      const spec = parseWordSpaceSpec(it)
      if (!spec) continue
      const field = it.prop === '段前' ? 'beforePt' : 'afterPt'
      for (const p of list) {
        const rawPt = p.resolved?.spacing?.value?.[field]
        if (spec.kind === 'zero') {
          const pt = rawPt ?? 0
          checked.push({ p, ok: Math.abs(pt) <= 0.6, desc: `${r2(pt)}磅` })
        } else if (spec.kind === 'pt') {
          const pt = rawPt ?? 0
          checked.push({ p, ok: Math.abs(pt - spec.pt) <= 0.8, desc: `${r2(pt)}磅` })
        } else {
          if (rawPt === undefined) continue
          const sz = p.resolved?.sizePt?.value ?? 12
          const lo = spec.lines * Math.min(12, sz) - 1.2
          const hi = spec.lines * Math.max(15.6, sz * 1.35) + 1.2
          checked.push({ p, ok: rawPt >= lo && rawPt <= hi, desc: `${r2(rawPt)}磅` })
        }
      }
      if (!checked.length) continue
    } else {
      continue
    }

    const bad = checked.filter((c) => !c.ok)
    const sampleDescs = [...new Set((bad.length ? bad : checked).map((c) => c.desc))].slice(0, 4).join('、')
    const paraList = (bad.length ? bad : checked).slice(0, 6).map((c) => `第${c.p.index}段`).join('、')
    verdicts.set(it.id, {
      status: bad.length ? 'fail' : 'pass',
      measured: bad.length
        ? `${partLabel}共${checked.length}段中有${bad.length}段为${sampleDescs}（如${paraList}）`
        : `${partLabel}共${checked.length}段均为${sampleDescs}`,
      why: bad.length
        ? `代码按Word实际段落核对：${partLabel}${checked.length}段中有${bad.length}段${it.prop}为${sampleDescs}（${paraList}），不合「${it.say}」`
        : `代码按Word实际段落核对：${partLabel}${checked.length}段的${it.prop}均符合「${it.say}」`,
      paragraphs: bad.map((c) => c.p.index),
    })
  }

  return { verdicts, emptyParts }
}

/**
 * 纯代码快速审计 Word 原稿正文是否频繁使用“段首加粗短词同行接排起段”（几十毫秒，不调模型）。
 */
export function auditWordRunInHeadings(
  e: Pick<Engine, 'ingestFile' | 'labelBlocks' | 'assemble' | 'detectRunInHeadings'>,
  docxFile: string,
): PageIssue | undefined {
  try {
    const raw = e.ingestFile(docxFile, {}).blocks
    if (!raw.length) return undefined
    const rules = e.labelBlocks(raw)
    const labels = Object.fromEntries(provisional(rules))
    const doc = e.assemble(raw, labels, {})
    const det = e.detectRunInHeadings(doc)
    if (!det.clusters.length) return undefined
    const count = det.hits.length
    if (!(count >= 3 || det.clusters.some((c) => c.hits.length >= 2))) return undefined
    return {
      kind: 'run-in-heading',
      part: '四级标题',
      prop: '编号格式',
      pages: [],
      message: `Word原稿正文有${count}处以加粗短词同行接排起段，学位论文通常建议改用带统一编号的次一级标题`,
    }
  } catch {
    return undefined
  }
}
