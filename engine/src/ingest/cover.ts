// 从原稿的封面块里认出栏目值（SPEC 3.14 第 2 条）：装配时（model.ts 的 assemble）调用，填进 Doc.meta 里调用方没给的键。
//
// 只认写明了的东西，认不准的不填：
//   - 栏目：“作者姓名：张三”（一行一栏，也可以一行几栏：“学校代码：10200   密级：公开”）；栏目名和值分在表格的两格里
//     （中间可以隔一格只有冒号的）；值写在下划线上、前后是空格（空格、下划线、点不算值）；“姓名与学号 张三 3210100000”
//     一栏两值；表格里题目折成两行（下一行栏目名那格空着）。栏目名的叫法用 vocab.ts 的通用词表，字间留空也认（“学    号”）。
//     栏目名单独一行、值在下一行的不认（真实模板里下一行常是别的东西，认错的比认对的多）。
//   - 题目：写明“论文题目：”的；没写的，取封面上字号最大、居中或加粗、又不是校名、学位论文字样、日期、栏目的那一行
//     （紧挨着的同字号的几行是折行的题目，并成一个），只在这样的行恰好有一处、封面上又有栏目或学位论文字样时才填
//     （规范、表格这类不是论文的文档，第一行的大字不当题目）。英文题目同理，只看英文行。
//   - 学位层次和类别：“硕士学位论文”“（专业学位）”这样的行，只出现一种时才填。日期：单独一行的“二〇二六年四月”“2026 年 4 月”。
//   - 每种栏目的值有个样子（学号是字母数字、学校代码是数字、日期像日期、学院名里有“院”“系”……），不像的不填；
//     模板里的占位（“XXX”“××××”、全是下划线、空着的）、填写说明（“（三号仿宋加黑）”“填写申请人的学号”）不算值。
// 只返回认出来的值和它来自哪一块（块 id；表格单元格是“表 id#r行c列”），填不填由装配决定。

import type { Inline, RawBlock } from '../model.ts'
import { COVER_FIELDS } from './vocab.ts'

export interface CoverHit {
  /** Doc.meta 的键（多数在 COVER_META_KEYS 里；词表里有、排版器不认的键也照样返回，由装配决定填不填）。 */
  key: string
  value: string
  /** 来自哪一块：块 id，表格单元格是“表 id#r行c列”（行列从 0 起，和 textUnits 的写法一样）。 */
  from: string
}

// ---------------------------------------------------------------- 栏目名

/** 本模块自己加的栏目名（题目），放在通用词表前面。 */
const EXTRA: readonly [RegExp, string][] = [
  [/^(英文|外文)(论文)?(题目|题名)/, 'titleEn'],
  [/^(中文)?(论文)?(题目|题名)/, 'title'],
]
/** 一栏两值。 */
const COMBO: readonly [RegExp, string[]][] = [
  [/^(作者|学生|研究生)?姓名[与和及、/／](学号)/, ['author', 'studentId']],
  [/^学号[与和及、/／](作者|学生|研究生)?姓名/, ['studentId', 'author']],
]
const LABELS: readonly [RegExp, string[]][] = [...COMBO, ...EXTRA.map(([re, k]) => [re, [k]] as [RegExp, string[]]), ...COVER_FIELDS.map(([re, k]) => [re, [k]] as [RegExp, string[]])]

const COLON = /[:：]/
const SEP_BEFORE = /[；;，,、|｜/]/
const WS = /[\s 　]/
const squeeze = (s: string) => s.replace(/[\s 　]+/g, '')

interface Squeezed {
  /** 去掉空白的文字。 */
  q: string
  /** q[i] 在原文里的位置。 */
  m: number[]
}
function squeezeMap(s: string): Squeezed {
  let q = ''
  const m: number[] = []
  for (let i = 0; i < s.length; i++) {
    if (WS.test(s[i]!)) continue
    q += s[i]
    m.push(i)
  }
  return { q, m }
}

interface LabelAt {
  keys: string[]
  /** 栏目名在 q 里的起止（止不含冒号）。 */
  start: number
  end: number
  /** 值从 q 的哪里开始（跳过冒号）。 */
  valueStart: number
}

/**
 * 一行里的栏目名。栏目名只出现在行首、空白之后、分隔符之后；后面要紧跟冒号、空白或行尾（“专业学位”里的“专业”不是栏目名）；
 * 英文的要跟冒号或独占一行（“Department of …”是句子）。
 */
function labelsIn(s: string): { sq: Squeezed; labels: LabelAt[] } {
  const sq = squeezeMap(s)
  const { q, m } = sq
  const out: LabelAt[] = []
  const gapBefore = (i: number) => i === 0 || m[i]! > m[i - 1]! + 1 || SEP_BEFORE.test(q[i - 1]!)
  const gapAfter = (e: number) => e >= q.length || m[e]! > m[e - 1]! + 1
  for (let i = 0; i < q.length; i++) {
    if (!gapBefore(i) || COLON.test(q[i]!)) continue
    const rest = q.slice(i)
    for (const [re, keys] of LABELS) {
      const hit = re.exec(rest)
      if (!hit || !hit[0]) continue
      let end = i + hit[0].length
      if (/^[\x21-\x7e]+$/.test(hit[0]) && !(end >= q.length || COLON.test(q[end]!))) continue
      if (!(end >= q.length || COLON.test(q[end]!) || gapAfter(end))) {
        // 栏目名后面还跟着几个字再冒号（“指导教师姓名：”“导师姓名及职称：”），中间没有空白：整段都是栏目名
        let k = end
        while (k < q.length && k - end <= 6 && !COLON.test(q[k]!) && !gapAfter(k)) k++
        if (k < q.length && COLON.test(q[k]!) && k - end <= 6) end = k
        else continue
      }
      let v = end
      while (v < q.length && COLON.test(q[v]!)) v++
      out.push({ keys, start: i, end, valueStart: v })
      i = v - 1
      break
    }
  }
  return { sq, labels: out }
}

// ---------------------------------------------------------------- 值

/** 占位：只有标点、符号、下划线、X、×、空白。 */
function isBlank(v: string): boolean {
  const t = squeeze(v)
  return !t || /^[\p{P}\p{S}_＿xX×○]+$/u.test(t)
}

const DATE_KEYS: ReadonlySet<string> = new Set(['submitDate', 'defenseDate', 'conferDate', 'coverDate'])
const DATE_VALUE =
  /^[\d〇零一二三四五六七八九○Ｏ]{4}年[\d〇零一二三四五六七八九十]{1,3}月([\d〇零一二三四五六七八九十]{1,3}日)?$|^\d{4}[-./]\d{1,2}([-./]\d{1,2})?$|^(january|february|march|april|may|june|july|august|september|october|november|december),?\d{4}$/i

/** 值像不像这一栏的值。不像的（模板的占位、填写说明、又一个栏目名、句子）不填。 */
function plausible(key: string, v: string): boolean {
  const t = squeeze(v)
  if (isBlank(v)) return false
  if (/[xX×＊*]{3,}/.test(t)) return false
  if (HONORIFIC.test(t)) return false
  // 值是另一个栏目名、表头（“姓名 | 职称 | 班级”这样的表头行）
  if (COLUMN_HEAD.test(t)) return false
  // 以占位符开头的（“XX系”“××学院”“○○大学”）
  if (/^([XＸ×○〇]{2,}|某某)/.test(t)) return false
  if (/[:：]$/.test(t)) return false
  if (/^([（(【[〔][^)）】\]〕]*[)）】\]〕])+$/.test(t)) return false
  if (/^(请|填写|选择|选取|输入|注明|按照?|见|如[:：])|填写|请输入/.test(t)) return false
  if (DATE_KEYS.has(key)) return DATE_VALUE.test(t)
  if (/[。！？]/.test(t)) return false
  if (/年.{0,6}月/.test(t)) return false
  switch (key) {
    case 'title':
      return t.length <= 80 && !TITLE_PLACEHOLDER.test(t) && !FORMAT_HINT.test(t)
    case 'titleEn':
      return t.length <= 300 && /[A-Za-z]{2}/.test(t) && !FORMAT_HINT.test(t)
    case 'studentId':
      return /^[A-Za-z0-9-]{4,20}$/.test(t)
    case 'schoolCode':
      return /^\d{4,6}$/.test(t)
    case 'classNumber':
      return t.length <= 24 && /[A-Za-z0-9]/.test(t)
    case 'secretLevel':
      return t.length <= 12
    case 'college':
      return t.length <= 30 && /院|系|部|所|中心|school|department|college|faculty|institute/i.test(t)
    case 'author':
      return t.length <= 30 && !/大学|学院|学校|[，,]/.test(t)
    case 'reviewers':
    case 'committee':
    case 'committeeChair':
      return t.length <= 160
    default:
      return t.length <= 40 && !/[，,；;]/.test(t)
  }
}

/** 收拾值：去掉两头的空白、下划线、冒号，开头的逗号，末尾的分号和用来撑下划线的点；制表符换成一个空格。 */
function cleanValue(v: string): string {
  return v
    .replace(/^[\s 　_＿:：，,]+/, '')
    .replace(/[\s 　_＿]+[.．·]?[\s 　_＿]*$/, '')
    .replace(/[\s 　_＿；;]+$/, '')
    .replace(/\s*\t\s*/g, ' ')
}

/** 一栏两值（“张三 3210100000”）拆开：学号是 5 位以上的数字（可带一两个字母），剩下的是姓名。拆不开的不填。 */
function splitCombo(keys: string[], v: string): [string, string][] {
  const toks = v.split(/[\s 　]+/).filter(Boolean)
  const isId = (x: string) => /^[A-Za-z]{0,2}\d{5,}[A-Za-z\d]*$/.test(x)
  const ids = toks.filter(isId)
  const names = toks.filter((x) => !isId(x))
  if (ids.length !== 1 || !names.length) return []
  const name = names.join(names.every((x) => /^[\x21-\x7e]+$/.test(x)) ? ' ' : '')
  return keys.map((k) => [k, k === 'studentId' ? ids[0]! : name])
}

/** 一行文字里的栏目：[键, 值]。值是到下一个栏目名为止的原文（收拾过）。 */
function fieldsInLine(s: string): { keys: string[]; value: string }[] {
  const { sq, labels } = labelsIn(s)
  if (!labels.length) return []
  // 长句子里出现的栏目名不算（“学位论文要求……专业……”）：行首要是栏目名，或者全行不长
  if (labels[0]!.start !== 0 && sq.q.length > 30) return []
  if (sq.q.length > 60 && !/^[^：:，,。]{1,14}[：:]/.test(sq.q)) return []
  return labels.map((l, k) => {
    const next = labels[k + 1]
    const a = l.valueStart < sq.q.length ? sq.m[l.valueStart]! : s.length
    const b = next ? sq.m[next.start]! : s.length
    return { keys: l.keys, value: a < b ? cleanValue(s.slice(a, b)) : '' }
  })
}

/** 这一行是不是只有一个栏目名（没有值）。 */
function labelOnly(s: string): string[] | undefined {
  const f = fieldsInLine(s)
  return f.length === 1 && !f[0]!.value ? f[0]!.keys : undefined
}

// ---------------------------------------------------------------- 题目、学位、日期

const text = (xs: readonly Inline[]) => xs.map((x) => (x.t === 'text' || x.t === 'cite' ? x.text : x.t === 'br' ? '\n' : '')).join('')

/** 单独一行的日期：“二〇二六年四月”“2026 年 4 月”“2026年4月20日”。 */
const DATE_LINE = /^[〇零一二三四五六七八九○Ｏ\d]{4}年[〇零一二三四五六七八九十\d]{1,3}月([〇零一二三四五六七八九十\d]{1,3}日)?$/
/** 学位论文字样：“硕士学位论文”“博 士 学 位 论 文”“本科生毕业论文（设计）”“XX大学硕士专业学位论文”。 */
const DEGREE_LINE = /^.{0,16}(博士|硕士|学士|本科生?|研究生|专业学位|学术学位|毕业)[^，。：:]{0,10}(论文|设计)([（(](设计|论文)[)）])?$/
/** 校名、学院名单独一行。 */
const SCHOOL_LINE = /^[^，。：:]{2,16}(大学|学院|学校)([（(][^)）]{1,8}[)）])?(研究生院|学位办公室|学位评定委员会)?$/
/** 括号里的学位类别：“（专业学位）”。 */
const DEGREE_TYPE_LINE = /^[（(]?(学术|专业)(学位|型)[)）]?$/
/** 封面上的说明、提示（模板常见）。 */
const NOTE_LINE = /^[【[（(]?\s*(注|说明|提示)\s*[:：]|^[←↓↑→]|^此页|^请|^需要时|^\(?note/i
/** 题目的占位。 */
const TITLE_PLACEHOLDER = /^(中文|英文)?(论文)?(题目|题名|标题)([（(](中文|英文)[)）])?$/
const EN_PLACEHOLDER = /\btitle\b/i
/** 不是论文的文档的名字（表、书、规范……）：封面上有这样的大字，就不是论文的封面。 */
const DOC_NOUN = /(检查表|考核表|记录表|意见表|进度表|评分表|登记表|申请表|任务书|协议书|委托书|指南|规范|规定|手册|模板|通知|办法|细则|须知|评阅意见|评语)$/
/** 封面上这些大字也不是题目（声明、说明的标题，图表题，“第一部分”，评阅人页）。 */
const NOT_TITLE = /(承诺书|授权书|声明|说明|格式|要求)$|^[图表]\s*\d|^第[一二三四五六七八九十\d]+(部分|章|节|篇)|评阅|答辩委员会|\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/i
/** 表头里常见的栏目名：出现在值的位置上，说明这一行是表头，不是填好的栏目。 */
const COLUMN_HEAD = /^(职称|职务|班级|年级|性别|年龄|民族|学历|学位|电话|手机|邮箱|备注|序号|签名|签字|日期|单位|工作单位|姓名|学号|专业)$/
/** 只有职称、称呼的值（“Prof.”“教授”）。 */
const HONORIFIC = /^(prof\.?|professor|dr\.?|associateprof\.?|教授|副教授|研究员|副研究员|讲师)$/i
/** 模板的格式提示：“（三号仿宋加黑）”“（此页单面打印）”。 */
const FORMAT_HINT = /[（(][^)）]*(号|体|加黑|加粗|居中|打印|磅|pt\b)[^)）]*[)）]/i
/** 英文封面上不是题目的行。 */
const EN_NOT_TITLE =
  /\b(thesis|dissertation)\b.*\b(submitted|for|of|in)\b|^(a|an)\s+(thesis|dissertation)\b|(thesis|dissertation)s?$|^(doctoral|master|bachelor|ph\.?\s?d)\b|submitted|partial fulfil|requirements? for|degree of|\buniversity\b|\bcollege\b|\binstitute\b|\bschool of\b|\bdepartment\b|^by\b|\bcandidate\b|\bsupervisor\b|\badvis[eo]r\b|^(january|february|march|april|may|june|july|august|september|october|november|december)\b|^\d{4}$|committee|copyright|authori[sz]ation|declaration|statement|originality|abstract|acknowledg/i

const isEnglish = (s: string) => {
  const letters = s.replace(/[^A-Za-z一-鿿]/g, '')
  return letters.length > 0 && letters.replace(/[^A-Za-z]/g, '').length / letters.length > 0.9
}

interface Line {
  id: string
  text: string
  size?: number
  emph: boolean
  /** 是不是栏目行、说明行这类不该当题目的行。 */
  taken: boolean
  /** 在封面块的第几页（0 起，按分页线索数）。 */
  page: number
}

/** 字号最大的一串相邻行（只在恰好一处时返回；内容相同的几处算一处）。 */
function biggestRun(lines: Line[], ok: (l: Line) => boolean, floor: number): Line[] | undefined {
  const cand = lines.map((l, k) => ({ l, k })).filter(({ l }) => !l.taken && l.size !== undefined && l.emph && ok(l))
  if (!cand.length) return undefined
  const max = Math.max(...cand.map(({ l }) => l.size!))
  if (max < floor) return undefined
  const top = cand.filter(({ l }) => l.size === max)
  const runs: Line[][] = []
  for (const c of top) {
    const last = runs.at(-1)
    const prev = last?.at(-1)
    if (prev && lines.indexOf(prev) === c.k - 1) last!.push(c.l)
    else runs.push([c.l])
  }
  const key = (r: Line[]) => r.map((l) => squeeze(l.text)).join('')
  const distinct = [...new Map(runs.map((r) => [key(r), r])).values()]
  // 同一段里重复的一行（书脊、封二上的题目）只算一次
  const dedup = distinct.map((r) => r.filter((l, k) => k === 0 || squeeze(l.text) !== squeeze(r[k - 1]!.text)))
  return dedup.length === 1 && dedup[0]!.length <= 3 ? dedup[0] : undefined
}

// ---------------------------------------------------------------- 入口

/**
 * 封面块（按原文顺序：角色是封面的段落，和封面部分里的表格）→ 认出来的栏目值，按出现的先后。
 * 同一个键可能出现几次（封面和题名页），用哪一个由调用方定（装配取第一个）。
 */
export function recognizeCover(blocks: readonly RawBlock[]): CoverHit[] {
  const hits: CoverHit[] = []
  /** 封面上有栏目（哪怕空着）或学位论文字样：是论文的封面，才按字号认题目。 */
  let evidence = false
  const add = (key: string, value: string, from: string) => {
    const v = value.trim()
    if (!plausible(key, v)) return
    hits.push({ key, value: v, from })
  }
  const addField = (keys: string[], value: string, from: string) => {
    if (keys.length > 1) {
      for (const [k, v] of splitCombo(keys, value)) add(k, v, from)
      return
    }
    add(keys[0]!, value, from)
  }

  const lines: Line[] = []
  const fieldSizes: number[] = []
  let firstFieldLine: number | undefined
  let page = 0
  for (const [k, b] of blocks.entries()) {
    if (k > 0 && b.clues.pageBreak) page++
    if (b.table) {
      if (tableFields(b, addField)) {
        evidence = true
        if (firstFieldLine === undefined) firstFieldLine = lines.length
      }
      continue
    }
    if (b.image || b.clues.shape === 'equation') continue
    let any = false
    for (const s of text(b.content).split('\n')) {
      const fs = fieldsInLine(s)
      if (!fs.length) continue
      any = true
      for (const f of fs) addField(f.keys, f.value, b.id)
    }
    if (any) {
      evidence = true
      if (firstFieldLine === undefined) firstFieldLine = lines.length
      if (b.clues.size) fieldSizes.push(b.clues.size)
    }
    const t = squeeze(text(b.content))
    const emph = !!b.clues.bold || b.clues.align === 'center'
    const taken = any || !!b.clues.textbox || NOTE_LINE.test(t) || t.length > (isEnglish(t) ? 240 : 80)
    lines.push({ id: b.id, text: text(b.content).replace(/\n/g, ' '), ...(b.clues.size !== undefined ? { size: b.clues.size } : {}), emph, taken, page })

    // 学位论文字样、学位类别、校名、日期
    if (taken) continue
    if (DEGREE_LINE.test(t) && t.length <= 30) {
      evidence = true
      const lv = ['博士', '硕士'].filter((x) => t.includes(x))
      if (lv.length === 1) add('degreeLevel', lv[0]!, b.id)
      const ty = ['学术学位', '专业学位'].filter((x) => t.includes(x))
      if (ty.length === 1) add('degreeType', ty[0]!, b.id)
      const sm = /^([^，。：:()（）]{2,14}(?:大学|学院|学校))/.exec(t)
      if (sm && !/^(示例|某某|[XＸ×○〇＊*]{2,})/.test(sm[1]!) && !hits.some((h) => h.key === 'degreeGrantor')) {
        add('degreeGrantor', sm[1]!, b.id)
      }
    } else if (DEGREE_TYPE_LINE.test(t)) add('degreeType', /学术/.test(t) ? '学术学位' : '专业学位', b.id)
    else if (SCHOOL_LINE.test(t) && !/^(示例|某某|[XＸ×○〇＊*]{2,})/.test(t) && !hits.some((h) => h.key === 'degreeGrantor')) {
      const cleanSchool = t.replace(/(研究生院|学位办公室|学位评定委员会)$/, '')
      add('degreeGrantor', cleanSchool, b.id)
    }
    else if (DATE_LINE.test(t)) add('coverDate', text(b.content).trim(), b.id)
  }

  // 题目：没写明“题目：”时，按字号认
  if (lines.some((l) => !l.taken && l.emph && DOC_NOUN.test(squeeze(l.text)))) return normalize(hits)
  const floor = fieldSizes.length ? Math.max(...fieldSizes) : 0
  const notTitle = (t: string) =>
    DEGREE_LINE.test(t) ||
    SCHOOL_LINE.test(t) ||
    DEGREE_TYPE_LINE.test(t) ||
    DATE_LINE.test(t) ||
    /年.{0,6}月/.test(t) ||
    TITLE_PLACEHOLDER.test(t) ||
    DOC_NOUN.test(t) ||
    NOT_TITLE.test(t) ||
    FORMAT_HINT.test(t) ||
    /^(——|—|--)/.test(t) ||
    /^\p{P}/u.test(t) ||
    /[:：]$/.test(t) ||
    /^(分类号|密级|UDC|学号|学校代码|编号|培养单位|指导教师|导师|作者|专业|学院|学科)/i.test(t) ||
    t.length > 60

  // 简化原稿封面（无“题目：”/“硕士学位论文”字样，仅 1–6 行居中/加粗大标题 + 作者名单）：
  // 严格过滤校名、学位字样、机构、日期、占位符后，若唯一最大字号/突出行清晰可辨则提取题目；紧随其后的纯人名列表才提取作者。
  if (!evidence) {
    const bareLines = lines.filter((l) => l.page === 0 && !l.taken)
    const hasProse = bareLines.some((l) => /[。！？!?]$/.test(squeeze(l.text)) && squeeze(l.text).length > 30)
    if (bareLines.length < 1 || bareLines.length > 6 || hasProse) return normalize(hits)
    const zhBareOk = (l: Line) => l.page === 0 && !isEnglish(l.text) && /[一-鿿]{4}/.test(l.text) && !notTitle(squeeze(l.text))
    const bareCandidates = bareLines.filter((l) => zhBareOk(l) && l.emph)
    if (!bareCandidates.length) return normalize(hits)
    const zhBare = biggestRun(lines, zhBareOk, 0)
    const chosenTitle =
      zhBare ??
      (bareCandidates.length === 1 && bareCandidates[0] === bareLines[0] ? [bareCandidates[0]!] : undefined)
    if (chosenTitle) {
      const titleVal = chosenTitle.map((l) => l.text.trim()).join('')
      add('title', titleVal, chosenTitle[0]!.id)
      const afterIdx = lines.indexOf(chosenTitle.at(-1)!) + 1
      const nextLine = lines[afterIdx]
      if (nextLine && !nextLine.taken && nextLine.page === 0) {
        const rawAuthor = nextLine.text.trim()
        const sqAuthor = squeeze(rawAuthor)
        const notOrg = !/(大学|学院|学校|研究院|研究所|中心|实验室|公司|部|系|基金|项目|摘要|关键词|邮编|省|市|区|[:：。！？])/.test(sqAuthor)
        const tokens = rawAuthor.split(/[\s\u3000、]+/).filter(Boolean)
        const looksNameList = tokens.length >= 1 && tokens.length <= 10 && tokens.every((tk) => /^[一-鿿·]{2,4}$/.test(tk))
        if (notOrg && looksNameList) add('author', rawAuthor, nextLine.id)
      }
    }
    return normalize(hits)
  }
  const isSubtitle = (l: Line) =>
    l.page === 0 && !l.taken && !isEnglish(l.text) && /^(?:——|—|--|──)\s*[一-鿿A-Za-z0-9]/.test(l.text.trim()) && squeeze(l.text).length <= 60
  const appendSubtitleAfter = (lastId: string, base: string): string => {
    if (hits.some((h) => h.key === 'subtitle')) return base
    const idx = lines.findIndex((l) => l.id === lastId)
    if (idx < 0) return base
    let out = base
    for (let k = idx + 1; k < lines.length; k++) {
      const nl = lines[k]!
      if (!isSubtitle(nl)) break
      out += nl.text.trim()
    }
    return out
  }
  const existingTitle = hits.find((h) => h.key === 'title')
  if (existingTitle && !existingTitle.from.includes('#')) {
    existingTitle.value = appendSubtitleAfter(existingTitle.from, existingTitle.value)
  }
  // 中文题目在封面第一页上（后面几页的大字多是题名页的重复、附件的标题）；英文题目在前两页
  const zhOk = (l: Line) => l.page === 0 && !isEnglish(l.text) && /[一-鿿]{4}/.test(l.text) && !notTitle(squeeze(l.text))
  const zh = biggestRun(lines, zhOk, floor)
  // 紧挨着的同样大小的一行没被当成题目（“某某大学研究生学位论文”+“格式规范”）：分不清题目从哪里起，不填
  const sameSizeNeighbour = (run: Line[]) =>
    [lines.indexOf(run[0]!) - 1, lines.indexOf(run.at(-1)!) + 1].some((k) => {
      const l = lines[k]
      return !!l && !l.taken && l.size === run[0]!.size && l.emph && !zhOk(l) && !isEnglish(l.text) && !isSubtitle(l)
    })
  if (zh && !sameSizeNeighbour(zh)) {
    const joined = appendSubtitleAfter(zh.at(-1)!.id, zh.map((l) => l.text.trim()).join(''))
    add('title', joined, zh[0]!.id)
  }
  const enOk = (l: Line) => {
    const t = l.text.trim()
    return l.page <= 1 && isEnglish(t) && t.split(/\s+/).length >= 3 && !EN_NOT_TITLE.test(t) && !EN_PLACEHOLDER.test(t) && !/[:：]$/.test(t)
  }
  const en = biggestRun(lines, enOk, floor)
  if (en) add('titleEn', en.map((l) => l.text.trim()).join('\n'), en[0]!.id)

  // 凌乱原稿兜底（H1 messy.docx：封面题目没加粗也没居中，字号和栏目一样大）：
  // 在已确认是论文封面的第一页、第一个栏目行之前，如果恰好只有一串连续的候选题目行（含紧随其后的“——副标题”），认作论文题目。
  const cut = firstFieldLine ?? lines.length
  if (!hits.some((h) => h.key === 'title')) {
    const runs: Line[][] = []
    for (let i = 0; i < cut; i++) {
      const l = lines[i]!
      if (l.taken || l.page !== 0) continue
      if (zhOk(l)) {
        const prev = runs.at(-1)
        if (prev && lines.indexOf(prev.at(-1)!) === i - 1) prev.push(l)
        else runs.push([l])
      } else if (isSubtitle(l)) {
        const prev = runs.at(-1)
        if (prev && lines.indexOf(prev.at(-1)!) === i - 1) prev.push(l)
      }
    }
    if (runs.length === 1 && runs[0]!.length <= 3) {
      add('title', runs[0]!.map((l) => l.text.trim()).join(''), runs[0]![0]!.id)
    }
  }
  if (!hits.some((h) => h.key === 'titleEn')) {
    const runs: Line[][] = []
    for (let i = 0; i < cut; i++) {
      const l = lines[i]!
      if (l.taken || !enOk(l)) continue
      const prev = runs.at(-1)
      if (prev && lines.indexOf(prev.at(-1)!) === i - 1) prev.push(l)
      else runs.push([l])
    }
    if (runs.length === 1 && runs[0]!.length <= 3) {
      add('titleEn', runs[0]!.map((l) => l.text.trim()).join('\n'), runs[0]![0]!.id)
    }
  }

  return normalize(hits)
}

/**
 * 表格里的栏目：一格是栏目名，值在右边那格（中间可以隔一格只有冒号）；一格里写着“栏目名：值”的按行认；
 * 题目那一栏的下一行栏目名那格空着、只有一格有字的，是折行的题目，接上。返回这张表里有没有栏目名。
 */
function tableFields(b: RawBlock, addField: (keys: string[], value: string, from: string) => void): boolean {
  const rows = b.table!.rows
  let seen = false
  let lastTitle: { keys: string[]; parts: string[]; from: string } | undefined
  const flush = () => {
    if (lastTitle) addField(lastTitle.keys, lastTitle.keys[0] === 'titleEn' ? lastTitle.parts.join('\n') : lastTitle.parts.join(''), lastTitle.from)
    lastTitle = undefined
  }
  const isColon = (s: string) => /^[:：\s]*$/.test(s) && /[:：]/.test(s)
  rows.forEach((row, r) => {
    const cells = row.map((c) => text(c.content))
    const filled = cells.map((s, k) => ({ s, k })).filter(({ s }) => squeeze(s) && !isColon(s))
    if (lastTitle && filled.length === 1 && filled[0]!.k > 0 && !fieldsInLine(filled[0]!.s).length) {
      lastTitle.parts.push(cleanValue(filled[0]!.s).replace(/\n/g, ''))
      return
    }
    flush()
    for (let c = 0; c < cells.length; c++) {
      const s = cells[c]!
      const only = labelOnly(s.replace(/\n/g, ''))
      if (only) {
        seen = true
        // 值在右边那格；中间隔着一格只有冒号的、或者空着的（排版用的空列），跳过它
        let v = c + 1
        if (v + 1 < cells.length && (isColon(cells[v]!) || !squeeze(cells[v]!))) v++
        if (v >= cells.length) continue
        const val = cells[v]!
        if (labelOnly(val.replace(/\n/g, '')) || fieldsInLine(val.split('\n')[0]!).length) continue
        const parts = val.split('\n').map(cleanValue).filter(Boolean)
        c = v
        if (!parts.length) continue
        if (only[0] === 'title' || only[0] === 'titleEn') lastTitle = { keys: only, parts, from: `${b.id}#r${r}c${v}` }
        else addField(only, parts.join(only.length > 1 ? ' ' : ['reviewers', 'committee'].includes(only[0]!) ? '\n' : ''), `${b.id}#r${r}c${v}`)
        continue
      }
      for (const line of s.split('\n'))
        for (const f of fieldsInLine(line)) {
          seen = true
          addField(f.keys, f.value, `${b.id}#r${r}c${c}`)
        }
    }
  })
  flush()
  return seen
}

/** 学位类别和层次：“学位类别：硕士”其实是层次；只认“学术学位”“专业学位”和“博士”“硕士”。 */
function normalize(hits: CoverHit[]): CoverHit[] {
  const out: CoverHit[] = []
  for (const h of hits) {
    if (h.key === 'degreeType') {
      const t = squeeze(h.value)
      const ty = ['学术学位', '专业学位'].filter((x) => t.includes(x))
      const lv = ['博士', '硕士'].filter((x) => t.includes(x))
      if (ty.length === 1) out.push({ ...h, value: ty[0]! })
      else if (/^(学术|专业)型?$/.test(t)) out.push({ ...h, value: `${t.replace('型', '')}学位` })
      if (lv.length === 1 && t.length <= 6) out.push({ ...h, key: 'degreeLevel', value: lv[0]! })
      continue
    }
    out.push(h)
  }
  return out
}
