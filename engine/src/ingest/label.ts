// 规则贴标签（SPEC 3.6 第二步的规则版）：只看线索和文字的形式，给每个原始块一个角色。
// 只碰标签，不碰文字。
//
// 结果分两份：有把握的（sure）和待定的（pending）。待定不是硬猜一个角色，而是给出候选和原因，留给模型判断。
// 规则宁可多给待定，也不要错贴：错的标签会一路装进 Doc，待定的会有人（模型）再看一眼。
//
// 大致的判断顺序：
//   1. 结构决定的：脚注、表格、图片、公式、目录域里的段落。
//   2. 表和图的附属：紧挨着表或图、文字形如“表 3.1”“资料来源：”“注：”“单位：”的段落。
//   3. 部分的标题：“摘要”“Abstract”“目录”“参考文献”“致谢”“附录”、声明的标题……（短、不成句）。
//      叫法用通用同义词表（vocab.ts，从各校规范归纳），不只认某一所学校的写法。
//   4. 关键词。
//   5. 按所在部分：封面、声明、摘要、目录、正文各章、参考文献、致谢、成果。
//      正文里认标题（编号 + 样式/加粗/放大/居中，两者一致才算有把握）、列表项、正文段落。
//      编号按层级规律认（vocab.ts）：第一章 / 第 1 章 / 1、1.1、1.1.1 本身定级；一、（一）、（1）这类相对的写法
//      看上下文（跟在几级标题下面），拿不准的进待定，候选按上下文和字号排。
// 封面、声明这两个部分没有“结束”的标记，规则给它们设了上界：封面上只收短行和栏目，声明只收几段正文和签名，
// 超出的（一份规范文档读进来，封面之后几十段都没有部分标题）进待定，不整片归进去。

import { inlineText, normText, type RawBlock, type Role } from '../model.ts'
import { coverFieldOf, declarationOf, FIXED_LEVEL, HEADING_RELATIVE, type NumStyle, numStyleOf, partTitleOf, type PartTitleKind, SIGNATURE } from './vocab.ts'

export interface Pending {
  id: string
  /** 规则觉得可能的角色，可能性大的在前。 */
  candidates: Role[]
  /** 拿不准的原因。 */
  why: string
}

export interface LabelResult {
  /** 规则有把握的：块 id → 角色。 */
  sure: Record<string, Role>
  /** 待定的，按原文顺序。sure 和 pending 合起来恰好覆盖每个原始块一次。 */
  pending: Pending[]
  /** 有把握的块各用了哪条规则（排错用）。 */
  why: Record<string, string>
}

type Zone = 'cover' | 'declaration' | 'abstract-zh' | 'abstract-en' | 'toc' | 'chapter' | 'references' | 'appendix' | 'ack' | 'achievements' | 'lists'

interface Feat {
  b: RawBlock
  /** 原文文字。 */
  text: string
  /** 去空白后的文字。 */
  t: string
  /** 去掉末尾括号里的说明（“致谢（单面打印）”“目录（示例）（右页起页打印）”里的括号）之后的 t，认部分标题用。 */
  core: string
  len: number
  /** 编号 + 文字（自动编号也算上），去掉开头空白。 */
  disp: string
  style: string
  /** 样式名或大纲级别给出的标题级别。 */
  styleLevel?: number
  /** 加粗、放大、居中，任一。 */
  emph: boolean
  /** 短、不成句：像个标题。 */
  titleLike: boolean
}

// ---------------------------------------------------------------- 文字的形式

/** 句末：去掉收尾的括号、引号之后，以句号、问号、叹号、分号结尾。 */
const SENT_END = /[。！？；;!?．.][)）"”’'」』】\]]*$/
const LEAD_END = /[，,、：:]$/

const CHAPTER = /^第[\s　]*[一二三四五六七八九十百零〇\d]+[\s　]*章/
const SECTION_CN = /^第[\s　]*[一二三四五六七八九十百零〇\d]+[\s　]*节/
const D4 = /^\d{1,2}[.．]\d{1,2}[.．]\d{1,2}[.．]\d{1,2}(?![\d.．%])/
const D3 = /^\d{1,2}[.．]\d{1,2}[.．]\d{1,2}(?![\d.．%])/
const D2 = /^\d{1,2}[.．]\d{1,2}(?![\d.．%])/
const APPENDIX_H = /^附录\s*[A-Z\d一二三四五六七八九十]/
const A_SEC = /^[A-Z][.．]\d+(?![\d])/
const D1 = /^\d{1,2}[\s　]+\S/
const CN_ENUM = /^[一二三四五六七八九十]+[、．.]/
const CN_PAREN = /^[（(][一二三四五六七八九十]+[)）]/
const LIST_MARK = /^([（(]\d{1,2}[)）]|\d{1,2}[)）]|[①-⑳]|\d{1,2}[、]|[•·●○■□◆▪➢✓-]\s)/

const TAB_CAP = /^(续)?表\s*([0-9A-Z一二三四五六七八九十]+([.．\-－—–]\d+)*)(?![\d])/
const FIG_CAP = /^图\s*([0-9A-Z一二三四五六七八九十]+([.．\-－—–]\d+)*)(?![\d])/
const SOURCE = /^[（(]?(资料|数据|图片|文献)?来源\s*[:：]/
const NOTE = /^[（(]?(注|说明|备注)\s*\d*\s*[:：]/
const UNIT = /^[（(]?(计量)?单位\s*[:：]/
const CAP_STYLE = /caption|题注|图题|表题/i
/**
 * 英文表名、图名：“Table 2.1 …”“TABLE I. …”“Fig. 3 …”“Figure A-1: …”。编号后面是行尾、冒号、句点，或者空白加大写字母、数字、汉字
 * （“Table 2 lists …”“Figure 2-1 illustrates …”是句子，不是表名、图名）。
 */
const CAP_NO_EN = String.raw`\s*([0-9]+([.．\-–]\d+)*|[A-Z]([.．\-–]\d+)+|[IVXL]+)(?=\s*$|\s*[.:：]|\s+[A-Z\d(（一-鿿])`
const TAB_CAP_EN = new RegExp(`^(Table|TABLE)${CAP_NO_EN}`)
const FIG_CAP_EN = new RegExp(`^(Fig\\.|FIG\\.|Figure|FIGURE)${CAP_NO_EN}`)
/** 编号的域代码漏成了文字（转换坏了的文档：“表 STYLEREF 1 \s 1. SEQ 表 …”）。 */
const TAB_CAP_FIELD = /^(续?表|Table)\s*(STYLEREF|SEQ)\b/
const FIG_CAP_FIELD = /^(图|Figure|Fig\.)\s*(STYLEREF|SEQ)\b/
/** 分图的说明：“(a) 甲”“（b）”。 */
const SUBFIG = /^[（(][a-h][)）]/
/** 嵌入公式对象的域代码漏成了文字（“EMBED Equation.3 （1-1）”），后面最多跟一个公式编号。 */
const EMBED_EQ = /^EMBED(Equation|MathType)[.\w]*([（(][\dA-Z]+([.．\-－—–]\d+)*[)）])?$/i
/** 目录样式：Word 的 toc 1、目录 1。 */
const TOC_STYLE = /^(toc|目录)\s*\d$/i
/** “参考文献：”“References:”：带冒号的参考文献标题（或者参考文献前的一行引导语）。 */
const REF_LEAD = /^(参考文献|主要参考文献|references|bibliography)[:：]$/i
/** 模板里部分标题后面括号里的填写说明：（单面打印）（示例）（中文）（根据需要）。去掉之后再认部分标题。 */
const TRAILING_NOTE = /[（(]([^（）()]{1,20})[)）]$/
/** 括号里写的是格式（“（小二号黑体）”）：多半是规范文档在讲这个标题怎么排，不是模板里的标题，不去掉。 */
const FORMAT_WORDS = /[号体磅]|行距|居中|加粗|加黑|字号|字体|\bpt\b/i
function stripNotes(t: string): string {
  let s = t
  for (let k = 0; k < 4; k++) {
    const m = TRAILING_NOTE.exec(s)
    if (!m || FORMAT_WORDS.test(m[1]!)) break
    const next = s.replace(TRAILING_NOTE, '')
    if (!next) break
    s = next
  }
  return s
}
/** 目录的标题（去掉括号说明之后）。 */
const TOC_TITLE = /^(目录|目次|contents|tableofcontents)$/i
/** 表单的标题：任务书、进度表、记录表、评阅书……（论文后面附的表格，不是论文的章）。 */
const FORM_TITLE = /(任务书|进度表|考核表?|记录表|申请表|评阅书|评阅意见表?|调查表|检查表|登记表|审批表|评分表|意见表|协议书|委托书)$/
/** 签字处：“指导教师（签名）”“年 月 日”（日期空着待填）。 */
const SIGN_LINE = /签名|签字|签章|盖章|^[_\d]*年[_\d]*月([_\d]*日)?$/

const KW_ZH = /^[【[]?关\s*键\s*[词字][】\]]?\s*([:：]|\s+\S)/
const KW_ZH_HEAD = /^[【[]?关\s*键\s*[词字][】\]]?\s*[:：]?$/
const KW_EN = /^[【[]?key\s*-?\s*words?[】\]]?\s*([:：]|\s+\S)/i
const KW_EN_HEAD = /^[【[]?key\s*-?\s*words?[】\]]?\s*[:：]?$/i

const SIGN = SIGNATURE
const DATE = /^[〇零一二三四五六七八九十○Ｏ\d]{4}年[〇零一二三四五六七八九十\d]{1,3}月([〇零一二三四五六七八九十\d]{1,3}日)?$/
const PAGE_END = /(\.{2,}|…+|·{2,}|-{3,}|\t|[ 　])\s*(\d{1,3}|[ivxlcdmIVXLCDM]{1,6})\s*$/
const REF_LIKE = /^[[［]\d+[\]］]|\[[A-Z]{1,2}(\/OL)?\]|\b(1[89]|20)\d{2}\b/

const ANCHORS: [RegExp, Role][] = [
  [/^((中文|内容)?摘要|摘要[:：])$/, 'abstract-title'],
  [/^(abstract|英文摘要)[:：]?$/i, 'abstract-en-title'],
  [/^(目录|目次)$/, 'toc-title'],
  [/^(contents|tableofcontents)$/i, 'toc-en-title'],
  [/^(参考文献|主要参考文献|参考资料|references|bibliography)$/i, 'references-title'],
  [/^(致谢|谢辞|致谢辞|后记|acknowledge?ments?)$/i, 'acknowledgements-title'],
  [/^附录([A-Z\d一二三四五六七八九十].*)?$/, 'appendix-title'],
  [/^(攻读|在学|在读|在校).{0,24}(成果|论文|科研)/, 'achievements-title'],
]

/** 同义词表里的部分标题 → 角色。没有专门角色的（插图清单、符号说明、序言、索引、勘误表）不在这里，按不编号的一级标题待定。 */
const PART_ROLE: Partial<Record<PartTitleKind, Role>> = {
  abstract: 'abstract-title',
  'abstract-en': 'abstract-en-title',
  toc: 'toc-title',
  'toc-en': 'toc-en-title',
  references: 'references-title',
  appendix: 'appendix-title',
  acknowledgements: 'acknowledgements-title',
  achievements: 'achievements-title',
}
const OTHER_PART: Partial<Record<PartTitleKind, string>> = { lists: '插图和附表清单', symbols: '符号说明', preface: '序言', index: '索引', errata: '勘误表', dataset: '学位论文数据集' }

/** 封面上最多收几块（校名、题目、各栏、日期，加上模板里的提示）；超出的进待定。 */
const COVER_MAX = 60
/** 一份声明最多收几段正文（不算签名、日期）；超出的进待定。 */
const DECL_MAX_BODY = 6

const ZONE_OF: Partial<Record<Role, Zone>> = {
  'declaration-title': 'declaration',
  'abstract-title': 'abstract-zh',
  'abstract-en-title': 'abstract-en',
  'toc-title': 'toc',
  'toc-en-title': 'toc',
  'references-title': 'references',
  'appendix-title': 'appendix',
  'acknowledgements-title': 'ack',
  'achievements-title': 'achievements',
}

const HEADING: Record<number, Role> = { 1: 'heading1', 2: 'heading2', 3: 'heading3', 4: 'heading4' }

/**
 * 标题编号的级别：有把握的编号格式（第X章、1.1、1.1.1、附录A、A.1）。
 * decimal：全文用十进制编号（有“1.1”这样的标题）时，单独一个数字加空白（“1 绪论”）也是章的编号。
 */
/** 去掉所有空白（“考 核”）。 */
const squeezeAll = (s: string) => s.replace(/[\s\u3000]+/g, '')

/** 形如表名、图名（中文看去掉空白的文字，英文和漏成文字的域代码看带自动编号的原文）。 */
function isTabCap(f: Feat): boolean {
  const d = f.disp.trimStart()
  return TAB_CAP.test(f.t) || TAB_CAP.test(normText(d)) || TAB_CAP_EN.test(d) || TAB_CAP_FIELD.test(d)
}
function isFigCap(f: Feat): boolean {
  const d = f.disp.trimStart()
  return FIG_CAP.test(f.t) || FIG_CAP.test(normText(d)) || FIG_CAP_EN.test(d) || FIG_CAP_FIELD.test(d)
}

function strongLevel(disp: string, decimal = false): number | undefined {
  if (CHAPTER.test(disp) || APPENDIX_H.test(disp)) return 1
  if (D4.test(disp)) return 4
  if (D3.test(disp)) return 3
  if (D2.test(disp) || SECTION_CN.test(disp) || A_SEC.test(disp)) return 2
  if (decimal && D1.test(disp) && !/^\d{1,2}[\s　]+(年|月|日|个|种|项|次|%)/.test(disp)) return 1
  return undefined
}

function styleLevel(b: RawBlock): number | undefined {
  const s = b.clues.style ?? ''
  const m = /^(?:heading|标题)\s*([1-9])$/i.exec(s) ?? /^h([1-6])$/.exec(s)
  if (m) return Number(m[1])
  return b.clues.outline
}

// ---------------------------------------------------------------- 主体

export function labelBlocks(raw: readonly RawBlock[]): LabelResult {
  const sure: Record<string, Role> = {}
  const why: Record<string, string> = {}
  const pending: Pending[] = []
  const decided = new Set<string>()
  // 标题的上下文（相对写法的编号看它）：这一章里从上到下各级标题用的编号写法
  let ladder: { style?: NumStyle; level: number }[] = []
  const pushLevel = (style: NumStyle | undefined, level: number) => {
    ladder = ladder.filter((x) => x.level < level)
    ladder.push({ ...(style ? { style } : {}), level })
  }
  /** 这种相对写法按上下文该是几级：这一章里出现过的照旧，没出现过的是前一个标题的下一级。 */
  const expectLevel = (style: NumStyle) => ladder.find((x) => x.style === style)?.level ?? Math.min(4, (ladder.at(-1)?.level ?? 1) + 1)
  /** 待定的标题按上下文该是几级（排候选用）。 */
  const expected = new Map<string, number>()
  const dispOf = new Map<string, string>()
  const set = (id: string, role: Role, rule: string) => {
    if (decided.has(id)) return
    decided.add(id)
    sure[id] = role
    why[id] = rule
    const h = /^heading([1-4])$/.exec(role)
    if (h) {
      if (h[1] === '1') ladder = []
      pushLevel(numStyleOf(dispOf.get(id) ?? ''), Number(h[1]))
    } else if (role.endsWith('-title')) ladder = []
  }
  const hold = (id: string, candidates: Role[], reason: string) => {
    if (decided.has(id)) return
    decided.add(id)
    pending.push({ id, candidates: [...new Set(candidates)], why: reason })
  }

  // 正文字号：长段落里最常见的字号
  const sizeVotes = new Map<number, number>()
  for (const b of raw) {
    const n = normText(inlineText(b.content)).length
    if (b.clues.size && n >= 60) sizeVotes.set(b.clues.size, (sizeVotes.get(b.clues.size) ?? 0) + n)
  }
  const bodySize = [...sizeVotes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]

  // Markdown / Pandoc 常见层级偏移：全文仅在开头用唯一一个 H1 写论文题目，而摘要、各章、参考文献、附录统一用 H2 起（节用 H3、目用 H4）
  const rawLevels = raw.map((b) => styleLevel(b))
  const h1Indices = rawLevels.flatMap((lv, idx) => (lv === 1 ? [idx] : []))
  const h2Count = rawLevels.filter((lv) => lv === 2).length
  const docTitleIdx = (() => {
    if (h1Indices.length !== 1 || h2Count < 2) return -1
    const idx = h1Indices[0]!
    if (idx > 6) return -1
    const b = raw[idx]!
    const text = inlineText(b.content)
    const t = normText(text)
    const core = stripNotes(t)
    const disp = ((b.clues.numbering ? `${b.clues.numbering} ` : '') + text).trimStart()
    if (!t || t.length > 80) return -1
    if (CHAPTER.test(disp) || APPENDIX_H.test(disp) || D1.test(disp) || D2.test(disp) || CN_ENUM.test(disp) || /^\d{1,2}[.．、]/.test(disp)) return -1
    if (ANCHORS.some(([re]) => re.test(core)) || partTitleOf(core) || declarationOf(t)) return -1
    for (let j = 0; j < idx; j++) {
      const prevT = normText(inlineText(raw[j]!.content))
      const prevCore = stripNotes(prevT)
      if (ANCHORS.some(([re]) => re.test(prevCore)) || partTitleOf(prevCore) || declarationOf(prevT)) return -1
    }
    return idx
  })()
  const outlineShift = docTitleIdx >= 0 ? -1 : 0

  const feats: Feat[] = raw.map((b, idx) => {
    const text = inlineText(b.content)
    const t = normText(text)
    const core = stripNotes(t)
    const disp = ((b.clues.numbering ? `${b.clues.numbering} ` : '') + text).trimStart()
    dispOf.set(b.id, disp)
    const big = !!(b.clues.size && bodySize && b.clues.size > bodySize + 0.4)
    const rawLv = rawLevels[idx]
    const shiftedLv =
      idx === docTitleIdx
        ? undefined
        : rawLv !== undefined && idx > docTitleIdx && outlineShift < 0
          ? Math.max(1, rawLv + outlineShift)
          : rawLv
    return {
      b,
      text,
      t,
      core,
      len: t.length,
      disp,
      style: b.clues.style ?? '',
      styleLevel: shiftedLv,
      emph: !!b.clues.bold || big || b.clues.align === 'center',
      titleLike: t.length > 0 && t.length <= 40 && !SENT_END.test(t) && !LEAD_END.test(t),
    }
  })

  // 全文用十进制编号（有像标题的“1.1”）：“1 绪论”这样单独一个数字的是章标题
  const decimal = feats.some((f) => f.titleLike && D2.test(f.disp) && (!!f.styleLevel || f.emph))

  // 1. 结构决定的
  const fnTargets = new Set<string>()
  for (const b of raw) for (const x of b.content) if (x.t === 'fnref') fnTargets.add(x.note)
  for (const b of raw)
    for (const row of b.table?.rows ?? []) for (const c of row) for (const x of c.content) if (x.t === 'fnref') fnTargets.add(x.note)
  feats.forEach((f) => {
    const { id, clues } = f.b
    if (fnTargets.has(id)) set(id, 'footnote', '被脚注标记引用')
    else if (clues.shape === 'table' || f.b.table) set(id, 'table', '表格')
    else if (clues.shape === 'image' || f.b.image) set(id, 'figure', '图片')
    else if (clues.shape === 'equation' || f.b.math) set(id, 'equation', '公式')
    // 目录域里的第一段常是目录的标题（“目录（示例）”），末尾没有页码
    else if ((clues.fields?.includes('TOC') || clues.fields?.includes('PAGEREF')) && !PAGE_END.test(f.text) && TOC_TITLE.test(f.core)) set(id, 'toc-title', '在目录域里，文字是“目录”（括号里的说明不算）')
    else if (clues.fields?.includes('TOC') || clues.fields?.includes('PAGEREF')) set(id, 'toc-entry', '在目录域里')
    // 用了 Word 的目录样式、末尾又是页码：不管在哪个部分都是目录条目（规范文档里的目录示例也是）
    else if (TOC_STYLE.test(f.style) && PAGE_END.test(f.text)) set(id, 'toc-entry', '用了目录样式，末尾是页码')
    else if (EMBED_EQ.test(f.t)) set(id, 'equation', '嵌入公式对象的域代码（EMBED Equation…），后面最多一个公式编号')
  })

  // 2. 表和图的附属：紧挨着才算
  const isPara = (k: number) => k >= 0 && k < raw.length && !decided.has(raw[k]!.id) && (raw[k]!.clues.shape ?? 'paragraph') === 'paragraph'
  const shortish = (f: Feat) => f.len <= 80 && !/[。]$/.test(f.t)
  const tabCap = (k: number) => isPara(k) && shortish(feats[k]!) && (isTabCap(feats[k]!) || (CAP_STYLE.test(feats[k]!.style) && !isFigCap(feats[k]!)))
  const figCap = (k: number) => isPara(k) && shortish(feats[k]!) && (isFigCap(feats[k]!) || (CAP_STYLE.test(feats[k]!.style) && !isTabCap(feats[k]!)) || feats[k]!.style === 'img-alt')
  const subfig = (k: number) => isPara(k) && feats[k]!.len <= 60 && SUBFIG.test(feats[k]!.t)
  const source = (k: number) => isPara(k) && feats[k]!.len <= 150 && SOURCE.test(feats[k]!.t)
  const note = (k: number) => isPara(k) && feats[k]!.len <= 300 && NOTE.test(feats[k]!.t)
  const unit = (k: number) => isPara(k) && feats[k]!.len <= 40 && UNIT.test(feats[k]!.t)
  const shapeAt = (k: number) => (k >= 0 && k < raw.length ? raw[k]!.clues.shape : undefined)
  raw.forEach((b, i) => {
    const shape = b.clues.shape
    if (shape !== 'table' && shape !== 'image') return
    const isTable = shape === 'table'
    const cap = isTable ? tabCap : figCap
    let hasCap = false
    let hasUnit = false
    for (let j = i - 1, steps = 0; steps < 2; j--, steps++) {
      if (isTable && !hasUnit && unit(j)) {
        set(raw[j]!.id, 'table-unit', '紧挨在表格前，“单位：”')
        hasUnit = true
      } else if (!hasCap && cap(j)) {
        set(raw[j]!.id, isTable ? 'table-caption' : 'figure-caption', `紧挨在${isTable ? '表格' : '图'}前，形如表名/图名`)
        hasCap = true
      } else break
    }
    for (let k = i + 1; k < raw.length; k++) {
      // 图下面的分图说明（“(a) 甲”“(b) 乙”）：图名可能在它们后面
      if (!isTable && subfig(k)) set(raw[k]!.id, 'figure-note', '紧跟在图后，分图说明“(a)…”')
      else if (!hasCap && cap(k)) {
        // 表格通常表题在表上方：后面紧跟着另一张表时，这是下一张表的名字；
        // 图通常图题在图下方：连续多图（[图1, 图名1, 图2, 图名2]）时，图名1紧跟在图1后，应归属图1，不能让给后面的图2
        if (isTable && (shapeAt(k + 1) === shape || (unit(k + 1) && shapeAt(k + 2) === shape))) break
        set(raw[k]!.id, isTable ? 'table-caption' : 'figure-caption', `紧挨在${isTable ? '表格' : '图'}后，形如表名/图名`)
        hasCap = true
      } else if (source(k)) set(raw[k]!.id, isTable ? 'table-source' : 'figure-source', `紧跟在${isTable ? '表格' : '图'}后，“资料来源：”`)
      else if (note(k)) set(raw[k]!.id, isTable ? 'table-note' : 'figure-note', `紧跟在${isTable ? '表格' : '图'}后，“注：”`)
      else break
    }
  })

  // 3～5. 按顺序走一遍，记住在哪个部分
  const indexOf = new Map(raw.map((b, k) => [b.id, k]))
  /** 前后四块之内有图片。 */
  const nearImage = (id: string) => {
    const k = indexOf.get(id)!
    return raw.slice(Math.max(0, k - 4), k + 5).some((b) => b.clues.shape === 'image' || !!b.image)
  }
  let zone: Zone = 'cover'
  let appendixSeen = false
  let zoneBody = 0 // 当前部分里已有几段正文
  let abstractKeywordsSeen = false
  let expectKw: 'zh' | 'en' | undefined
  const enter = (z: Zone) => {
    zone = z
    zoneBody = 0
    abstractKeywordsSeen = false
    expectKw = undefined
  }

  /** 正文里的标题。返回 true 表示已经处理（有把握或待定）。 */
  const heading = (f: Feat): boolean => {
    const id = f.b.id
    const sl = f.styleLevel
    // 表单的标题（“本科生毕业论文任务书”“现场答辩记录表”，论文后面附的表）：多半不是论文的章，正文排前面
    if (!sl && f.titleLike && FORM_TITLE.test(squeezeAll(f.core))) {
      hold(id, ['body', 'heading1'], '表单的标题（任务书、记录表、评阅书这类），多半不是论文的一章')
      return true
    }
    if (!f.titleLike) {
      if (sl && sl <= 4 && f.len <= 80 && !SENT_END.test(f.t)) {
        hold(id, [HEADING[sl]!, 'body'], `用了${sl}级标题样式，但文字偏长或像句子`)
        return true
      }
      return false
    }
    const strong = strongLevel(f.disp, decimal)
    if (strong) {
      if (sl && sl !== strong) {
        hold(id, [HEADING[strong]!, HEADING[Math.min(sl, 4)]!], `编号是${strong}级（${f.disp.slice(0, 8)}），样式或大纲是${sl}级，两者不一致`)
        return true
      }
      if (sl || f.emph) {
        set(id, HEADING[strong]!, sl ? `编号是${strong}级，样式或大纲也是` : `编号是${strong}级，且加粗、放大或居中`)
        return true
      }
      hold(id, [HEADING[strong]!, 'body', 'list-item'], `像${strong}级标题的编号，但没有标题样式，也没有加粗、放大、居中`)
      return true
    }
    if (sl) {
      if (sl <= 4) set(id, HEADING[sl]!, `${sl}级标题样式或大纲级别`)
      else hold(id, ['heading4', 'body'], `${sl}级标题样式，超出四级`)
      return true
    }
    const st = numStyleOf(f.disp)
    const weak = CN_ENUM.test(f.disp) || CN_PAREN.test(f.disp) || D1.test(f.disp) || (!!st && HEADING_RELATIVE.has(st) && !!f.b.clues.bold)
    if (weak && f.emph) {
      // 相对写法（一、（一）、（1）……）的级别看上下文：跟在几级标题下面，这一章里同样的写法排在哪一级
      const lv = st && FIXED_LEVEL[st] === undefined ? expectLevel(st) : undefined
      const heads = ([4, 3, 2] as const).slice().sort((a, b) => (lv === undefined ? 0 : Math.abs(a - lv) - Math.abs(b - lv) || b - a)).map((k) => HEADING[k]!)
      const seen = !!st && ladder.some((x) => x.style === st)
      const ctx = lv === undefined ? '' : seen ? `；这一章里上一个同样写法的标题按${lv}级` : `；按上下文（前一个标题是${ladder.at(-1)?.level ?? 1}级）更像${lv}级标题`
      hold(id, [...heads, 'list-item', 'body'], `编号形如“${f.disp.slice(0, 4)}”且加粗，可能是标题，也可能是列表${ctx}`)
      if (lv !== undefined && st) {
        expected.set(id, lv)
        pushLevel(st, lv)
      }
      return true
    }
    const big = !!(f.b.clues.size && bodySize && f.b.clues.size > bodySize + 0.4)
    if (!weak && !f.b.clues.numbering && f.b.clues.bold && (big || f.b.clues.align === 'center') && f.len <= 30) {
      hold(id, ['heading1', 'heading2', 'heading3', 'heading4', 'body'], '短、加粗并且放大或居中，但没有编号也没有标题样式')
      return true
    }
    return false
  }

  /** 各章（和附录）里的块。 */
  const chapterBlock = (f: Feat) => {
    const id = f.b.id
    // 正文里的一行封面栏目（“指导教师⇥　”“所在学院：某学院”，表格、意见页、第二个封面上的）：不是标题
    if (!f.styleLevel && !f.b.clues.numbering && f.len <= 30 && !SENT_END.test(f.t) && /^[^：:\t]{2,12}([：:]|\t|\s{2,})/.test(f.text.trimStart()) && coverFieldOf(f.t))
      return hold(id, ['body', 'cover'], '正文里的一行封面栏目（多半是表格、意见页或第二个封面上的栏目），不是标题')
    if (heading(f)) {
      if (sure[id] === 'heading1' && zone !== 'appendix') enter('chapter')
      return
    }
    // 表名、图名（含英文的、自动编号的）：比自动编号先认
    const capLike = f.titleLike || (CAP_STYLE.test(f.style) && shortish(f))
    if (isTabCap(f) && capLike) return hold(id, ['table-caption', 'body'], '形如表名，但没有紧挨着表格')
    if (isFigCap(f) && capLike) return hold(id, ['figure-caption', 'body'], '形如图名，但没有紧挨着图')
    if (SUBFIG.test(f.t) && f.len <= 40 && nearImage(id)) return hold(id, ['figure-note', 'body'], '图附近的分图说明“(a)…”，但没有紧跟在图后')
    if (f.b.clues.numbering) {
      set(id, 'list-item', `自动编号“${f.b.clues.numbering}”，不是标题编号`)
      return
    }
    if (SIGN_LINE.test(f.t) && f.len <= 40 && !SENT_END.test(f.t)) return hold(id, ['signature', 'body'], '签字处（“签名”“年 月 日”），多半在意见页、表格页上')
    // “一、”“（一）”开头的一行短标题，没有加粗、放大、居中（规范文档里常见）：级别按上下文，也可能是列表或正文
    if (f.titleLike && (CN_ENUM.test(f.disp) || CN_PAREN.test(f.disp))) {
      const st = numStyleOf(f.disp)
      const lv = st ? expectLevel(st) : 2
      return hold(id, [HEADING[lv]!, 'body', 'list-item'], `编号形如“${f.disp.slice(0, 4)}”的一行短标题，但没有加粗、放大、居中；按上下文像${lv}级标题`)
    }
    if (SOURCE.test(f.t) && f.len <= 150) return hold(id, ['table-source', 'figure-source', 'body'], '形如资料来源，但没有紧跟着表或图')
    if (/list|列表/i.test(f.style) && f.len < 80) return hold(id, ['list-item', 'body'], '列表样式但没有编号')
    if (LIST_MARK.test(f.disp) && f.len < 60) return hold(id, ['list-item', 'body'], `手打的列表记号“${f.disp.slice(0, 3)}”，短`)
    if (f.len >= 30 || SENT_END.test(f.t) || LEAD_END.test(f.t)) {
      zoneBody++
      return set(id, 'body', '正文：成句或够长')
    }
    hold(id, ['body'], '短、不成句、没有标题的特征')
  }

  /** 部分的标题（叫法查同义词表）。声明的标题不带编号（“2. 使用边界与责任说明”是声明里的小标题）。 */
  const anchorOf = (f: Feat): Role | undefined => {
    // 去掉括号说明后以冒号、逗号结尾的（“发表的学术论文：（小四号……）”）是引导语，不是部分标题
    if (!f.titleLike || f.len > 30 || LEAD_END.test(f.core)) return undefined
    const old = ANCHORS.find(([re]) => re.test(f.core))?.[1]
    if (old) return old
    const k = partTitleOf(f.core)
    if (k && PART_ROLE[k]) return PART_ROLE[k]
    if (declarationOf(f.t) && !numStyleOf(f.disp)) return 'declaration-title'
    return undefined
  }
  /** 没有专门角色的部分标题（插图清单、符号说明、序言、索引、勘误表）。 */
  const otherPartOf = (f: Feat): PartTitleKind | undefined => {
    if (!f.titleLike || f.len > 30 || LEAD_END.test(f.core)) return undefined
    const k = partTitleOf(f.core)
    return k && !PART_ROLE[k] ? k : undefined
  }
  /** 封面栏目或单独的日期（“年 月”“二〇二六年五月”）。 */
  const fieldOrDate = (f: Feat) => DATE.test(f.t) || /^[_\d〇零一二三四五六七八九十○Ｏ]*年[_\d〇零一二三四五六七八九十]*月([_\d〇零一二三四五六七八九十]*日)?$/.test(f.t) || coverFieldOf(f.t) !== undefined
  /** 目录条目：末尾是页码，或者用了目录样式。 */
  const tocEntryLike = (f: Feat) => PAGE_END.test(f.text) || /^(toc|目录)\s*\d/i.test(f.style)
  let coverCount = 0
  let declBody = 0
  let declSigned = false

  // 不是论文的文档（规范、说明）开头没有封面：第一页上、第一个部分标题和一级标题之前，还没出现封面栏目、日期、表格、图片，
  // 就来了一段成句的长段落（文本框里的提示不算）。这样的文档从头按正文认（标题、正文段落、列表），不往封面里套。
  const noCover = (() => {
    for (const [k, f] of feats.entries()) {
      if (k > 0 && f.b.clues.pageBreak) return false
      if (f.styleLevel === 1) return false
      if (f.b.table || f.b.image || f.b.clues.shape === 'table' || f.b.clues.shape === 'image') return false
      if (anchorOf(f) || otherPartOf(f) || fieldOrDate(f) || sure[f.b.id] === 'toc-entry') return false
      if (decided.has(f.b.id) || f.b.clues.textbox) continue
      // 模板封面上的提示（“（注：……。）”“说明：……。”）不算
      if (f.len >= 40 && SENT_END.test(f.t) && /[，,]/.test(f.t) && !/^[（(【[]|^(注|说明|提示|备注)/.test(f.t)) return true
    }
    return false
  })()
  if (noCover) enter('chapter')

  feats.forEach((f, k) => {
    const id = f.b.id
    if (decided.has(id)) {
      if ((sure[id] === 'toc-entry' || sure[id] === 'toc-title') && zone !== 'toc') enter('toc')
      return
    }
    // 目录里：末尾是页码的、用了目录样式的都是目录条目（“参考文献 45”“附录 A …… 50”不是部分的标题）
    if (zone === 'toc' && tocEntryLike(f)) return set(id, 'toc-entry', '在目录里，末尾是页码（或目录样式）')
    // 声明页的标题常分两行（“某某大学学位论文”+“原创性声明”）：前一行拿不准。封面栏目、日期（“年 月”）不算
    const nx = feats[k + 1]
    if ((zone === 'cover' || zone === 'declaration') && f.titleLike && (f.b.clues.bold || f.b.clues.align === 'center') && nx && !nx.b.clues.pageBreak && anchorOf(nx) === 'declaration-title' && !anchorOf(f) && !fieldOrDate(f))
      return hold(id, ['declaration-title', zone === 'cover' ? 'cover' : 'body'], '紧挨在声明标题前的一行短标题，可能是声明标题的第一行')
    // “参考文献：”“References:”：后面紧跟着像文献条目的段落，或者它本身加粗、居中、用了标题样式，是参考文献部分的标题；
    // 否则是一行引导语（多半在规范文档里列格式），拿不准
    if (REF_LEAD.test(f.t)) {
      const nf = feats[k + 1]
      const refNext = !!nf && (!!nf.b.clues.numbering || REF_LIKE.test(nf.t) || /^\d+[.．、]\s*\S/.test(nf.text.trimStart()))
      if (f.emph || f.styleLevel || refNext) {
        set(id, 'references-title', `带冒号的参考文献标题“${f.t}”${refNext ? '，后面紧跟着文献条目' : '，加粗、居中或用了标题样式'}`)
        enter('references')
        return
      }
      return hold(id, ['body', 'references-title'], `“${f.t}”带冒号、不加粗不居中，后面也不是文献条目：多半是一行引导语`)
    }
    // 3. 部分的标题
    let role = anchorOf(f)
    // 参考文献部分里带自动编号的一条，文字恰好是“参考文献”（模板里的占位条目）：是条目，不是新的参考文献标题
    if (role === 'references-title' && zone === 'references' && f.b.clues.numbering) return set(id, 'ref-entry', `参考文献部分里带自动编号“${f.b.clues.numbering}”的一条`)
    if (role) {
      if (role === 'appendix-title' && appendixSeen) role = 'heading1'
      // 正文里出现的“……声明”多半不是声明页
      if (role === 'declaration-title' && zone !== 'cover' && zone !== 'declaration') return hold(id, ['declaration-title', 'heading2', 'body'], '像声明的标题，但不在论文开头')
      set(id, role, `部分的标题“${f.t}”`)
      if (role === 'appendix-title') appendixSeen = true
      if (role !== 'heading1') enter(ZONE_OF[role]!)
      if (role === 'declaration-title') {
        declBody = 0
        declSigned = false
      }
      return
    }
    // 角色表里没有专门角色的部分（插图清单、符号说明……）：按不编号的一级标题待定，下面的条目另认
    const other = otherPartOf(f)
    if (other && zone !== 'chapter' && zone !== 'appendix') {
      hold(id, ['heading1', 'body'], `“${f.t}”是${OTHER_PART[other]}这类部分的标题，角色表里没有专门的角色，按不编号的一级标题`)
      ladder = []
      enter('lists')
      return
    }
    // 4. 关键词（含独立成行的“关键词”/“Keywords”标题及其紧随的关键词内容行，绝不落成第一章）
    const lead = f.text.trim()
    if (KW_ZH.test(lead)) {
      expectKw = undefined
      if (zone === 'abstract-zh' || zone === 'abstract-en') abstractKeywordsSeen = true
      return set(id, 'keywords', '以“关键词”开头')
    }
    if (KW_ZH_HEAD.test(lead)) {
      expectKw = 'zh'
      if (zone === 'abstract-zh' || zone === 'abstract-en') abstractKeywordsSeen = true
      return set(id, 'keywords', '独立成行的“关键词”标题')
    }
    if (KW_EN.test(lead)) {
      expectKw = undefined
      if (zone === 'abstract-zh' || zone === 'abstract-en') abstractKeywordsSeen = true
      return set(id, 'keywords-en', '以“Key words”开头')
    }
    if (KW_EN_HEAD.test(lead)) {
      expectKw = 'en'
      if (zone === 'abstract-zh' || zone === 'abstract-en') abstractKeywordsSeen = true
      return set(id, 'keywords-en', '独立成行的“Keywords”标题')
    }
    if (expectKw) {
      const want = expectKw
      expectKw = undefined
      const looksHeading =
        f.styleLevel !== undefined ||
        strongLevel(f.disp, decimal) !== undefined ||
        CN_ENUM.test(f.disp) ||
        /^\d{1,2}[.．、]\s*\S/.test(f.disp)
      if (!looksHeading && f.len > 0 && f.len <= 200 && !/[。！？!?]$/.test(f.t)) {
        if (zone === 'abstract-zh' || zone === 'abstract-en') abstractKeywordsSeen = true
        return set(id, want === 'zh' ? 'keywords' : 'keywords-en', `紧跟独立“${want === 'zh' ? '关键词' : 'Keywords'}”标题的关键词列表`)
      }
    }

    // 文档开头唯一的 H1 大标题（后续用 H2 起章）：即使后面无封面直接进正文，这一行也按论文题目归封面，不当第一章
    if (k === docTitleIdx) {
      return set(id, 'cover', '文档开头唯一的 1 级标题样式，按论文题目归封面')
    }

    // 紧挨在英文摘要（Abstract）之前的独立“Title”/“English Title”+ 英文题目行：归入正文待装配时并入英文摘要并提取 meta.titleEn，绝不当成正文新章
    if (
      /^(?:english\s*)?title\s*[:：]?$|^英文(?:论文)?(?:题目|标题)\s*[:：]?$/i.test(f.text.trim()) &&
      feats.slice(k + 1, k + 4).some((nx) => anchorOf(nx) === 'abstract-en-title')
    ) {
      set(id, 'body', '紧挨英文摘要前的英文题目标签，不当作正文新章')
      for (let j = k + 1; j < Math.min(feats.length, k + 4); j++) {
        const nx = feats[j]!
        if (anchorOf(nx) === 'abstract-en-title') break
        if (!decided.has(nx.b.id)) set(nx.b.id, 'body', '紧挨英文摘要前的英文题目文本')
      }
      return
    }

    // 一级标题（不是部分的标题）：不在附录里时就是新的一章，不管前面在哪个部分
    const decimalDotChap = decimal && /^\d{1,2}[.．]\s*\S/.test(f.disp) && !D2.test(f.disp) && f.emph
    if (
      zone !== 'chapter' &&
      zone !== 'appendix' &&
      f.titleLike &&
      (f.styleLevel === 1 || ((strongLevel(f.disp, decimal) === 1 || decimalDotChap) && f.emph && !APPENDIX_H.test(f.disp)))
    ) {
      enter('chapter')
      return chapterBlock(f)
    }
    // 5. 按部分
    switch (zone) {
      case 'cover': {
        // 封面上只有短行和栏目：成段的话、带标题编号的行、太多块，都不硬归封面
        coverCount++
        if (f.len > 80 && SENT_END.test(f.t)) return hold(id, ['cover', 'body'], '在第一个部分标题之前，但是一段长句子')
        if (coverFieldOf(f.t) || fieldOrDate(f)) return set(id, 'cover', '在第一个部分标题之前，封面栏目或日期')
        if (coverCount > COVER_MAX) return hold(id, ['cover', 'body'], `在第一个部分标题之前，但封面已经有 ${COVER_MAX} 块了，多半不是封面`)
        const lv = strongLevel(f.disp, decimal) ?? (CN_ENUM.test(f.disp) || CN_PAREN.test(f.disp) ? 1 : undefined)
        if (lv && f.titleLike) return hold(id, [HEADING[lv]!, 'cover', 'body'], `在第一个部分标题之前，但带着标题的编号“${f.disp.slice(0, 4)}”，像正文里的标题，不像封面上的字`)
        if ((f.len > 30 || (f.len > 16 && /[，；]/.test(f.t))) && (SENT_END.test(f.t) || LEAD_END.test(f.t))) return hold(id, ['cover', 'body'], '在第一个部分标题之前，但是成句的一段话（封面上一般只有短行和栏目）')
        return set(id, 'cover', '在第一个部分标题之前')
      }
      case 'declaration': {
        if (SIGN.test(f.text) && f.len <= 50) {
          declSigned = true
          return set(id, 'signature', '声明页上的签名、日期行')
        }
        // 声明只有几段话和签名：签名、日期之后又来的，或者段数超了，声明多半已经结束（下一部分的标题没认出来）
        if (declSigned || declBody >= DECL_MAX_BODY) {
          const head = strongLevel(f.disp, decimal) ?? (CN_ENUM.test(f.disp) || CN_PAREN.test(f.disp) ? 1 : undefined)
          const after = declSigned ? '声明的签名、日期之后' : `声明已经有 ${declBody} 段正文`
          if (f.titleLike && (head || f.emph)) return hold(id, [HEADING[head ?? 1]!, 'body'], `${after}又来一行像标题的短行，但不是声明或部分的标题`)
          return hold(id, ['body'], `${after}的一段：声明多半已经结束，这一段可能属于没认出标题的下一部分`)
        }
        declBody++
        return set(id, 'body', '声明的正文')
      }
      case 'lists':
        if (tocEntryLike(f)) return hold(id, ['toc-entry', 'body'], '插图清单、符号说明这类部分里末尾是页码的条目：当目录条目排版器不排（它不重新生成这类清单），当正文会原样排出')
        return chapterBlock(f)
      case 'abstract-zh':
      case 'abstract-en':
        if (
          f.titleLike &&
          (f.styleLevel !== undefined ||
            (f.emph && (strongLevel(f.disp, decimal) !== undefined || CN_ENUM.test(f.disp) || /^\d{1,2}[.．、]\s*\S/.test(f.disp))))
        ) {
          enter('chapter')
          return chapterBlock(f)
        }
        if (abstractKeywordsSeen) {
          return hold(id, f.titleLike && (f.styleLevel || f.emph) ? ['heading1', 'heading2', 'body'] : ['body'], '关键词之后的一段，摘要通常在关键词处结束')
        }
        if (zoneBody === 0 && f.titleLike && f.emph) return hold(id, ['body'], '摘要页上、正文前面的一行短标题（多半是论文题目）')
        zoneBody++
        return set(id, 'body', '摘要的正文')
      case 'toc': {
        if (tocEntryLike(f)) return set(id, 'toc-entry', '在目录里，末尾是页码')
        // 夹在目录条目中间的一行（“……”、空着页码的条目）：后面几块还是目录条目，就还在目录里
        if (feats.slice(k + 1, k + 4).some((x) => tocEntryLike(x))) return hold(id, ['toc-entry', 'body'], '目录里夹着的一行（后面还是目录条目），末尾没有页码')
        enter('chapter')
        return chapterBlock(f)
      }
      case 'references': {
        if (f.b.clues.numbering || REF_LIKE.test(f.t) || /^\d+[.．、]\s*\S/.test(f.text.trimStart())) return set(id, 'ref-entry', '参考文献部分里，有序号或文献类型标识、年份')
        if (f.titleLike && (f.emph || f.styleLevel)) return hold(id, ['heading2', 'ref-entry', 'body'], '参考文献部分里的一行短标题（如“中文文献”）')
        // 说明句（“下面按著录规则列出：”“参考文献是……。”）：没有序号、文献类型标识、年份，又以冒号或句号结尾
        if (/[:：。]$/.test(f.t)) return hold(id, ['body', 'ref-entry'], '参考文献部分里的说明句：以冒号或句号结尾，没有序号、文献类型标识和年份')
        if (f.len >= 15) return set(id, 'ref-entry', '参考文献部分里的一段')
        return hold(id, ['ref-entry', 'body'], '参考文献部分里很短的一段')
      }
      case 'ack':
        // 致谢后面附的表单标题（任务书、记录表）：比署名行先认
        if (FORM_TITLE.test(squeezeAll(f.core)) && heading(f)) return
        if (f.b.clues.align === 'right' && f.len <= 30 && !SENT_END.test(f.t)) return set(id, 'signature', '致谢末尾右对齐的短行（署名、日期）')
        if (DATE.test(f.t)) return set(id, 'signature', '致谢里单独一行的日期')
        if (f.len <= 12 && !SENT_END.test(f.t)) return hold(id, ['signature', 'body'], '致谢里不成句的短行，可能是署名')
        if (heading(f)) return
        return set(id, 'body', '致谢的正文')
      case 'achievements':
        if (heading(f)) return
        if (REF_LIKE.test(f.t) || f.b.clues.numbering) return hold(id, ['ref-entry', 'body'], '成果列表里的条目，取值表没有专门的角色')
        return set(id, 'body', '成果部分的正文')
      default:
        return chapterBlock(f)
    }
  })

  // 待定的标题候选：按上下文定了级别的（相对写法的编号），先排和这一级字号对得上的、离这一级近的；
  // 没有上下文的，按已有标题的字号排：和哪一级的字号最接近，哪一级排前面。
  // （只按字号排时，“3.1.2”下面和三级标题一样大的“（一）”会排成三级，所以上下文优先，字号只用来排除对不上的级别。）
  const levelSize = new Map<Role, number[]>()
  for (const b of raw) {
    const r = sure[b.id]
    if (r && /^heading[1-4]$/.test(r) && b.clues.size) levelSize.set(r, [...(levelSize.get(r) ?? []), b.clues.size])
  }
  const isHead = (r: Role) => /^heading[1-4]$/.test(r)
  for (const p of pending) {
    const heads = p.candidates.filter(isHead)
    if (heads.length < 2) continue
    const size = raw.find((b) => b.id === p.id)?.clues.size
    const dist = (r: Role) => {
      const xs = levelSize.get(r)
      return xs && size ? Math.min(...xs.map((x) => Math.abs(x - size))) : Infinity
    }
    const lv = expected.get(p.id)
    let sorted: Role[]
    if (lv !== undefined) {
      // 字号对得上（这一级还没有有把握的标题，或者和它的字号差不到半磅）的在前，再按离上下文的级别远近
      const fits = (r: Role) => (!size || !levelSize.has(r) || dist(r) <= 0.5 ? 0 : 1)
      const level = (r: Role) => Number(r.slice(-1))
      sorted = [...heads].sort((a, b) => fits(a) - fits(b) || Math.abs(level(a) - lv) - Math.abs(level(b) - lv) || level(b) - level(a))
    } else if (levelSize.size && size) sorted = [...heads].sort((a, b) => dist(a) - dist(b))
    else continue
    let k = 0
    p.candidates = p.candidates.map((r) => (isHead(r) ? sorted[k++]! : r))
  }

  // 按原文顺序
  const order = new Map(raw.map((b, k) => [b.id, k]))
  pending.sort((a, b) => order.get(a.id)! - order.get(b.id)!)
  return { sure, pending, why }
}
