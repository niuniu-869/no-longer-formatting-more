/**
 * 引擎给的几样结构化提醒，换成面板上给人看的说法（宿主端算好放进会话状态，不 import 运行时代码）：
 *   leftOutBlocks  没照排的原稿块（引擎 typeset 的 leftOut，加上插件这一版排不了、拿掉的块）
 *   reviewNotes    要人看的事（引擎的 review）
 *   missedNotes    原稿里没读进来的东西（引擎读入的 missed）
 *   panelWarnings  其余的提醒：上面几样已经列过的不重复，程序里的词（Doc.meta、leftOut、键名）去掉
 * 另有给排版员（模型）看的版本：只给数量、位置和原因，不带论文的文字。
 */
import { partName } from './groups.ts'
import type { LeftOutBlock, MissedNote, ReviewNote } from './shared.ts'

/** 引擎的 LeftOut（render/index.ts）。 */
export interface EngineLeftOut { id: string; part: string; kind: string; text: string; why: string }
/** 引擎的 ReviewItem（render/index.ts）。 */
export interface EngineReview { page?: number; where: string; what: string; over?: number }

const KIND_SECTION: Record<string, string> = { cover: '封面', declaration: '声明' }

/** 引擎说的“为什么没照排”换成给人看的一句。 */
export function leftOutWhy(kind: string, why: string): string {
  if (/填写式/.test(why)) return '学校的封面按栏目重新生成，原稿的封面不照排'
  if (/声明按模板|模板的文字排/.test(why)) return '声明用学校模板的文字重新生成，原稿的声明不照排'
  if (/没有封面的版式/.test(why)) return '这份格式里没有封面的版式，原稿的封面没有排'
  if (/没有声明页的版式/.test(why)) return '这份格式里没有声明页的版式，原稿的声明没有排'
  if (/声明里有排不了/.test(why)) return '原稿的声明里有这一版排不了的内容，改用学校模板的文字'
  return scrub(why) || (KIND_SECTION[kind] ? `${KIND_SECTION[kind]}没有照排` : '没有照排')
}

/** 引擎的 leftOut 和插件拿掉的块并成一张单子。section 给出块所在的论文分段的名字。 */
export function leftOutBlocks(engine: readonly EngineLeftOut[], dropped: readonly (EngineLeftOut & { lost?: boolean })[], section: (blockId: string) => string | undefined): LeftOutBlock[] {
  const one = (x: EngineLeftOut, lost: boolean): LeftOutBlock => ({
    id: x.id,
    section: KIND_SECTION[x.kind] ?? section(x.id) ?? '',
    text: x.text,
    why: lost ? x.why : leftOutWhy(x.kind, x.why),
    ...(lost ? { lost: true } : {}),
  })
  return [...engine.map((x) => one(x, false)), ...dropped.map((x) => one(x, x.lost !== false))]
}

/** 一张单子的概括：“封面 14 块、声明 5 块”。 */
export function leftOutTally(list: readonly LeftOutBlock[]): string {
  const n = new Map<string, number>()
  for (const x of list) n.set(x.section || '其他', (n.get(x.section || '其他') ?? 0) + 1)
  return [...n].map(([s, k]) => `${s} ${k} 块`).join('、')
}

/** 给排版员看的：按原因数块数，不带文字。 */
export function leftOutForModel(list: readonly LeftOutBlock[]) {
  const by = new Map<string, { why: string; sections: Set<string>; blocks: number; lost: boolean }>()
  for (const x of list) {
    const g = by.get(x.why) ?? { why: x.why, sections: new Set<string>(), blocks: 0, lost: !!x.lost }
    g.blocks += 1
    g.sections.add(x.section)
    by.set(x.why, g)
  }
  return { blocks: list.length, lostFromPdf: list.filter((x) => x.lost).length, reasons: [...by.values()].map((g) => ({ why: g.why, where: [...g.sections].join('、'), blocks: g.blocks, ...(g.lost ? { lostFromPdf: true } : {}) })) }
}

const cut = (s: string, n: number) => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s)

/**
 * 要人看的事：“封面/title-en「英文论文题目：A Stu…」”→“封面「英文论文题目」”；“图题 f3c「图 3 …」”→“图名「图 3 …」”（记下块 id，点了能框出来）；
 * “基线 412.3 磅的一行”→“有一行”。
 */
export function reviewNote(x: EngineReview): ReviewNote {
  let where = x.where
  let block: string | undefined
  let m: RegExpExecArray | null
  if ((m = /^([^/「\s]+)\/[\w-]+(?:「(.*)」)?$/.exec(where))) {
    const inner = m[2] ?? ''
    const label = /[：:]/.test(inner) ? tidyLabel(inner.split(/[：:]/)[0]!) : ''
    where = label ? `${m[1]}「${label}」一栏` : inner ? `${m[1]}「${cut(inner.replace(/…$/, ''), 12)}」` : m[1]!
  } else if ((m = /^(\S+) ([A-Za-z][\w.-]*)「(.*)」$/.exec(where))) {
    block = m[2]
    where = `${partName(m[1]!)}「${m[3]}」`
  } else if (/^基线 [\d.]+ ?磅的一行$/.test(where)) {
    where = '有一行'
  }
  return { ...(x.page !== undefined ? { page: x.page } : {}), where, what: scrub(x.what), ...(x.over !== undefined ? { over: x.over } : {}), ...(block ? { block } : {}) }
}

const tidyLabel = (s: string) => s.replace(/[\s　]+/g, '')

export const reviewNotes = (list: readonly EngineReview[]): ReviewNote[] => list.map(reviewNote)

/** 给排版员看的：页码、哪一栏（栏目名是模板上的字，留着）、怎么了；论文的文字（引号里的）去掉。 */
export function reviewForModel(list: readonly EngineReview[]) {
  return list.map((x) => {
    let where = x.where
    let m: RegExpExecArray | null
    if ((m = /^([^/「\s]+)\/[\w-]+(?:「(.*)」)?$/.exec(where))) {
      const inner = m[2] ?? ''
      where = /[：:]/.test(inner) ? `${m[1]}「${tidyLabel(inner.split(/[：:]/)[0]!)}」一栏` : m[1]!
    } else if ((m = /^(\S+) [A-Za-z][\w.-]*「.*」$/.exec(where))) {
      where = `一处${partName(m[1]!)}`
    } else if (/^基线 [\d.]+ ?磅的一行$/.test(where)) {
      where = '有一行'
    }
    return { ...(x.page !== undefined ? { page: x.page } : {}), where, what: noQuotes(scrub(x.what)) }
  })
}

/** 去掉「」里的字（多半是论文的文字）。 */
export function noQuotes(s: string): string {
  return s.replace(/「[^」]*」(一栏)?/g, (_, col: string | undefined) => (col ? '某一栏' : '')).replace(/\s{2,}/g, ' ').trim()
}

/** 程序里的词：Doc.meta、meta.xxx、leftOut、括号里的键名（“（author）”“（table.pitch）”）。 */
export function scrub(s: string): string {
  return s
    .replace(/（--json[^）]*）/g, '')
    .replace(/[，,；;]?\s*(?:原稿的[^，；。]*?)?列在 ?leftOut ?里/g, '')
    .replace(/（(?:Doc\.)?meta\b[^）]*）/g, '')
    // 括号里的键名：“（author）”“（table.pitch）”整个去掉；“（gap.h2-h3；样式的……）”只去键名
    .replace(/（[A-Za-z][\w.-]*(?:[；;][^）]*)?）/g, (all) => (/^（[A-Za-z][\w.-]*）$/.test(all) ? '' : all.replace(/^（[A-Za-z][\w.-]*[；;]\s*/, '（')))
    // 档案里格式项的写法：“（全文/顺序）”“（封面/内容 rows）”
    .replace(/（[^（）/]*\/[^（）]*）/g, '')
    .replace(/\b(?:Doc\.)?meta(?:\.\w+)?\b/g, '栏目值')
    .replace(/\b(?:leftOut|review|metaFrom)\b/g, '')
    .replace(/（\s*）/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/**
 * 其余的提醒：要人看的事、封面栏目、没照排的块已经各有地方列，这里不重复；剩下的去掉程序里的词。
 */
export function panelWarnings(warnings: readonly string[], review: readonly EngineReview[]): string[] {
  const head = (what: string) => what.split(/[：:]/)[0]!
  const dup = (w: string) =>
    review.some((r) => w.includes(`${r.where}：${r.what}`) || (w.startsWith(r.where) && w.includes(head(r.what)))) ||
    /没有给值|没有照排|列在 ?leftOut/.test(w)
  return [...new Set(warnings.filter((w) => !dup(w)).map(scrub).filter(Boolean))]
}

// ---------------------------------------------------------------- 没读进来的

interface RawAt { id: string; content: readonly { t: string; text?: string }[]; clues: { at?: string } }

/** “word/document.xml#p37”→ 文件和段号；“…#tbl2”→ 文件和表号。 */
function parseAt(at: string): { file: string; p?: number; tbl?: number } {
  const m = /^(.+?)#(p|tbl)(\d+)$/.exec(at.trim())
  if (!m) return { file: at.trim() }
  return m[2] === 'p' ? { file: m[1]!, p: Number(m[3]) } : { file: m[1]!, tbl: Number(m[3]) }
}

const FILE_NAMES: [RegExp, string][] = [[/footnotes/, '脚注里'], [/endnotes/, '尾注里'], [/header/, '页眉里'], [/footer/, '页脚里'], [/comments/, '批注里']]

/**
 * 原稿里没读进来的东西：位置写成论文的哪一部分、哪一段附近（“第二章 文献综述，「如图 2 所示……」这一段后面”），
 * 表格里的写第几行第几格。
 */
export function missedNotes(missed: readonly { at: string; what: string }[], raw: readonly RawAt[], section: (blockId: string) => string | undefined): MissedNote[] {
  const text = (b: RawAt) => cut(b.content.map((x) => x.text ?? '').join('').replace(/[\s　]+/g, ' ').trim(), 16).replace(/[，。、；：,.;:]…$/, '…')
  const located = raw.map((b) => ({ b, ...parseAt(b.clues.at ?? '') }))
  const describe = (at: string): string => {
    const loc = parseAt(at)
    const other = FILE_NAMES.find(([re]) => re.test(loc.file))
    if (other) return other[1]
    if (loc.tbl !== undefined) {
      const t = located.find((x) => x.file === loc.file && x.tbl === loc.tbl)?.b
      return t ? `${section(t.id) ?? ''}的一张表格`.replace(/^的/, '') : '一张表格'
    }
    if (loc.p !== undefined) {
      const before = located.filter((x) => x.file === loc.file && x.p !== undefined && x.p <= loc.p! && text(x.b))
      const hit = before.at(-1)
      if (!hit) return '论文开头'
      const sec = section(hit.b.id)
      return `${sec ? `${sec}，` : ''}「${text(hit.b)}」这一段${hit.p === loc.p ? '里' : '后面'}`
    }
    return '原稿里'
  }
  return missed.map((m) => {
    // 表格格子里的：“word/document.xml#p55，word/document.xml#tbl2 第 3 行第 1 格”
    const [first, ...rest] = m.at.split('，')
    const cell = rest.join('，')
    const cm = /^(.+?#tbl\d+)\s*(.*)$/.exec(cell)
    const where = cm ? `${describe(cm[1]!)}${cm[2] ? ` ${cm[2]}` : ''}` : describe(first!)
    return { where, what: m.what.replace(/^有\s*/, '') }
  })
}
