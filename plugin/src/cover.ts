/**
 * 封面栏目（SPEC 3.14）：目标格式的封面、题名页要哪些栏，每栏现在的值、值从哪来。
 * 宿主端在排版以后算好放进会话状态（CoverState），面板照着画；面板上改了值，宿主端存进会话目录的 cover.json，
 * 排版员重排时作为 Doc.meta 交给装配（用户给的优先于从原稿封面认出来的）。
 * 不 import 引擎的运行时代码：栏目的说明（引擎的 COVER_META_KEYS）由调用方传进来。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { CoverField, CoverState } from './shared.ts'

/** 用户给的栏目值存在会话目录的这个文件里（键 → 值；空串表示“这一栏就空着”，不再用原稿上认出来的）。 */
export const COVER_FILE = 'cover.json'

/** 读会话目录里存的栏目值。 */
export async function readCoverFile(dir: string): Promise<Record<string, string>> {
  try {
    const v: unknown = JSON.parse(await fs.readFile(path.join(dir, COVER_FILE), 'utf8'))
    return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Record<string, string> : {}
  } catch {
    return {}
  }
}

/** 把新给的栏目值并进会话目录的 cover.json（面板上改的、在对话里说的都走这里），返回并好的全部值。 */
export async function mergeCoverFile(dir: string, values: Readonly<Record<string, string>>): Promise<Record<string, string>> {
  const all = { ...(await readCoverFile(dir)), ...values }
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, COVER_FILE), `${JSON.stringify(all, null, 1)}\n`)
  return all
}

interface ItemLike { part: string; prop: string; slot?: string; value?: unknown }
interface DocLike {
  meta: Readonly<Record<string, string | undefined>>
  metaFrom?: Readonly<Record<string, string>>
  parts: readonly { kind: string; blocks?: readonly { kind: string; id: string; level?: number; label?: string; content?: readonly InlineLike[] }[] }[]
}
type InlineLike = { t: string; text?: string }
export interface RawLike { id: string; content: readonly InlineLike[]; table?: { rows: readonly (readonly { content: readonly InlineLike[] }[])[] } }

/** 栏目表里的一栏。 */
interface Slot { key: string; label: string; page: string; fallback?: string; lines?: boolean }

/** 栏目表（档案“<部位>/内容”的这个 slot，JSON）→ 在哪一页。 */
const FORMS: readonly [part: string, slot: string, page: string][] = [['封面', 'rows', '封面'], ['题名页', 'zh', '题名页'], ['题名页', 'en', '英文题名页']]
/** 栏目值的写法：{键}、{键.N}（第 N 行）、{键|没给时的字}（引擎 render/parts/form.ts 的 fillTemplate）。 */
const KEY_RE = /\{([A-Za-z]\w*)(?:\.(\d+))?(?:\|([^}]*))?\}/g
/** 栏目说明里没有好叫法的几个键。 */
const NICE: Record<string, string> = { title: '论文题目', titleEn: '英文题目', degreeLevel: '学位级别', degreeType: '学位类别', coverDate: '封面日期' }
/** 一人一行、可以换行的键。 */
const LINES = new Set(['titleEn', 'reviewers', 'committee'])

/** 栏目名：去掉空白和末尾的冒号（“学　　号：”→“学号”）。 */
const tidy = (s: string): string => s.replace(/[\s\u3000]+/g, '').replace(/[：:]+$/, '')
const plain = (inl: readonly InlineLike[]): string => inl.map((x) => x.text ?? '').join('')
const squeeze = (s: string): string => s.replace(/[\s\u3000]+/g, ' ').trim()

/** 栏目说明（“指导教师姓名（含职称）”）的名字和括号里的话。 */
function describe(key: string, keys: Readonly<Record<string, string>>): { label: string; hint?: string } {
  const d = keys[key] ?? key
  const m = /^([^（]+)（(.*)）$/.exec(d)
  const label = NICE[key] ?? (m ? m[1]! : d)
  if (key === 'titleEn') return { label, hint: '要在哪里换行，就在那里回车' }
  const hint = m?.[2]?.replace(/要在哪里换行就在那里写 \\n/, '').replace(/[；;]\s*$/, '')
  return { label, ...(hint && !/路径/.test(hint) ? { hint } : {}) }
}

function json(items: readonly ItemLike[], part: string, slot: string): unknown[] {
  const it = items.find((i) => i.part === part && i.prop === '内容' && i.slot === slot)
  if (typeof it?.value !== 'string') return []
  try {
    const v: unknown = JSON.parse(it.value)
    return Array.isArray(v) ? v : []
  } catch {
    return []
  }
}

/** 档案的封面是填写式的（有“封面/内容”的栏目表 rows）。 */
export function isFormCover(items: readonly ItemLike[]): boolean {
  return json(items, '封面', 'rows').length > 0
}

/** 填写式封面、题名页的栏：每格的值里引了哪几个键。图（校徽、校名题字）不算栏。 */
function formSlots(items: readonly ItemLike[], keys: Readonly<Record<string, string>>): Slot[] {
  const out: Slot[] = []
  for (const [part, slot, page] of FORMS) {
    for (const row of json(items, part, slot)) {
      if (!Array.isArray(row)) continue
      for (const cell of row as { text?: unknown; value?: unknown }[]) {
        if (typeof cell?.value !== 'string') continue
        const refs = [...cell.value.matchAll(KEY_RE)]
        const text = typeof cell.text === 'string' ? tidy(cell.text) : ''
        for (const m of refs) {
          const key = m[1]!
          // 一格只引一个键、也不是“第 N 行”时，栏目名就用模板上的字（“申请人姓名”）；否则用栏目说明的名字
          const label = refs.length === 1 && !m[2] && text ? text : describe(key, keys).label
          out.push({ key, label, page, ...(m[3] !== undefined ? { fallback: m[3] } : {}), ...(m[2] || LINES.has(key) ? { lines: true } : {}) })
        }
      }
    }
  }
  return out
}

/** 照原稿排封面的老式内置档案在原稿没有封面时，按这些栏和学校模板排（引擎 render/parts/cover.ts 的 coverFromMeta）。 */
function legacySlots(items: readonly ItemLike[], keys: Readonly<Record<string, string>>): Slot[] {
  const rows = (slot: string) =>
    json(items, '封面', slot).filter((r): r is string[] => Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'string')
      .map(([k, label, dflt]) => ({ key: k!.replace(/\?$/, ''), label: tidy(label!), page: '封面', ...(typeof dflt === 'string' ? { fallback: dflt } : {}) }))
  const named = (key: string): Slot => ({ key, label: describe(key, keys).label, page: '封面', ...(LINES.has(key) ? { lines: true } : {}) })
  const code = rows('code')
  const field = rows('field')
  if (!code.length && !field.length) return []
  return [...code, named('degreeType'), named('title'), named('titleEn'), named('author'), ...field, named('coverDate')]
}

/**
 * 帮手认的题目那一块常带着栏目名（“论文题目：……”“题　目  ……”），去掉栏目名只留题目。
 * 栏目名的字之间可以有空白；中文标签后接空白、冒号或文本结束都算标签，英文标签只接受冒号或文本结束，避免截断“题目反应理论”和“Title IX”。
 */
export function dropTitleLabel(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim()
  // 中文栏目名后接空白也能分隔；英文里 “Title” 是普通单词，只有冒号或行尾才是栏目名。
  const m = /^(?:(?:(?:中\s*文|英\s*文)\s*)?(?:论\s*文\s*)?题\s*[目名])(?:\s*[：:]\s*|\s+|$)/iu.exec(t)
    ?? /^(?:thesis\s+title|dissertation\s+title|english\s+title|title)(?:\s*[：:]\s*|$)/iu.exec(t)
  return m ? t.slice(m[0].length).trim() : t
}

/** 帮手退路认出的文字是否像真正的论文题目；无效时返回空串。 */
export function titleCandidate(text: string): string {
  const title = dropTitleLabel(text)
  if (!title) return ''

  // 栏目名本身、括号里的填写说明，以及纯占位符都不是题目。
  if (/^(?:中文)?(?:论文)?题[目名]$/i.test(title) || /^title$/i.test(title)) return ''
  if (/^(?:\([^()]*\)|（[^（）]*）)+$/.test(title)) return ''
  const placeholderText = title.replace(/[\s\p{P}\p{S}]+/gu, '')
  if (/^[×xX□＿_.…⋯·•]+$/.test(placeholderText)) return ''

  // 模板常把字体、字号、对齐和打印要求写在“题目”栏；这些词占主体时拒绝。
  const compact = title.replace(/[\s\p{P}\p{S}]+/gu, '')
  if (!compact) return ''
  const formatTerm = /初号|小初|一号|小一|二号|小二|三号|小三|四号|小四|五号|小五|六号|小六|七号|八号|仿宋|宋体|黑体|楷体|加粗|加黑|粗体|居中|左对齐|右对齐|两端对齐|行距|倍行距|固定值|打印|单面|双面|页眉|页脚|字号|字体|磅/gu
  let formatChars = 0
  for (const m of compact.matchAll(formatTerm)) formatChars += m[0].length
  if (formatChars / compact.length >= 0.5) return ''

  return title
}

/** 没有封面元数据时，从正文第一块明确的一级标题补齐页眉题目。章节标题与关键词等短节名不作为论文题目。 */
export function titleFromFirstChapterHeading(
  doc: Pick<DocLike, 'parts'>,
  inlineText: (content: readonly InlineLike[]) => string,
): { title: string; block?: string } {
  if (doc.parts.some((p) => p.kind === 'cover')) return { title: '' }
  const block = doc.parts.find((p) => p.kind === 'chapter')?.blocks?.[0]
  if (!block || block.kind !== 'heading' || block.level !== 1 || !block.content) return { title: '' }
  const raw = `${block.label ?? ''}${inlineText(block.content)}`.replace(/\s+/g, ' ').trim()
  if (/^(?:第[一二三四五六七八九十百\d]+章|[一二三四五六七八九十百\d]+[、.．\s]|绪论|导论|引言|导言|结论|摘要|英文摘要|abstract|关键词|keywords?|目录|contents|title|参考文献|附录|致谢)/iu.test(raw)) return { title: '' }
  if ([...raw].length <= 6) return { title: '' }
  const title = titleCandidate(raw)
  return title ? { title, block: block.id } : { title: '' }
}

/** 原稿里某一块（或表格的某一格“表 id#r行c列”）的字，给人看认出来的值是从哪来的。 */
export function seenText(raw: ReadonlyMap<string, RawLike>, ref: string): string | undefined {
  const m = /^(.+)#r(\d+)c(\d+)$/.exec(ref)
  const b = raw.get(m ? m[1]! : ref)
  if (!b) return undefined
  let t: string
  if (m) {
    const row = b.table?.rows[Number(m[2])]
    const c = Number(m[3])
    const cell = row?.[c]
    if (!cell) return undefined
    const left = c > 0 ? squeeze(plain(row[c - 1]!.content)) : ''
    t = `${left ? `${left}：` : ''}${squeeze(plain(cell.content))}`
  } else {
    t = squeeze(plain(b.content))
  }
  return t ? ([...t].length > 40 ? `${[...t].slice(0, 40).join('')}…` : t) : undefined
}

export interface CoverInput {
  /** 用到的档案的格式项。 */
  items: readonly ItemLike[]
  /** 装配好的文档（meta、metaFrom、各部分的种类）。 */
  doc: DocLike
  /** 引擎的 COVER_META_KEYS（键 → 说明）。 */
  keys: Readonly<Record<string, string>>
  /** 用户给过的栏目值（cover.json）。 */
  user: Readonly<Record<string, string>>
  raw: ReadonlyMap<string, RawLike>
  /** 论文题目从哪来：帮手从封面认的（块 id），或暂用文件名。 */
  title?: { from: 'agent' | 'file'; block?: string }
  /** 启用的自定义封面/题名页 HTML（format/pages/cover.html 等），从中提取 {{key}} 栏目供面板编辑。 */
  customPages?: Readonly<Record<string, string>>
}

const MUSTACHE_KEY_RE = /\{\{\s*([A-Za-z]\w*)\s*\}\}/g

function customPageSlots(pages: Readonly<Record<string, string>> | undefined, keys: Readonly<Record<string, string>>): Slot[] {
  if (!pages) return []
  const out: Slot[] = []
  const seen = new Set<string>()
  const map: readonly [string[], string][] = [
    [['cover', '封面'], '封面'],
    [['title-zh', '题名页'], '题名页'],
    [['title-en', '英文题名页'], '英文题名页'],
  ]
  for (const [names, page] of map) {
    const html = names.map((n) => pages[n]).find((s): s is string => typeof s === 'string' && s.trim().length > 0)
    if (!html) continue
    for (const m of html.matchAll(MUSTACHE_KEY_RE)) {
      const key = m[1]!
      if (!(key in keys)) continue
      const sig = `${key}|${page}`
      if (seen.has(sig)) continue
      seen.add(sig)
      out.push({ key, label: describe(key, keys).label, page, ...(LINES.has(key) ? { lines: true } : {}) })
    }
  }
  return out
}

/** 封面怎么排、每栏的值和来处。档案没有封面的版式时返回 undefined。 */
export function coverState(o: CoverInput): CoverState | undefined {
  const customSlots = customPageSlots(o.customPages, o.keys)
  const form = isFormCover(o.items) || customSlots.length > 0
  if (!form && o.doc.parts.some((p) => p.kind === 'cover')) return { how: 'asIs', fields: [] }
  const slots = customSlots.length > 0 ? customSlots : isFormCover(o.items) ? formSlots(o.items, o.keys) : legacySlots(o.items, o.keys)
  if (!slots.length) return undefined
  const fields: CoverField[] = []
  for (const s of slots) {
    const had = fields.find((f) => f.key === s.key)
    if (had) {
      if (!had.pages.includes(s.page)) had.pages.push(s.page)
      continue
    }
    const value = o.doc.meta[s.key] ?? ''
    const from = o.doc.metaFrom?.[s.key]
    const base = { key: s.key, label: s.label, pages: [s.page], value, ...(s.fallback !== undefined ? { fallback: s.fallback } : {}), ...(s.lines ? { lines: true } : {}), ...(describe(s.key, o.keys).hint ? { hint: describe(s.key, o.keys).hint! } : {}) }
    if (Object.hasOwn(o.user, s.key)) fields.push({ ...base, from: 'user' })
    else if (from) fields.push({ ...base, from: 'paper', ...withSeen(o.raw, from) })
    else if (s.key === 'title' && o.title && value.trim()) fields.push({ ...base, from: o.title.from === 'agent' ? 'paper' : 'file', ...(o.title.block ? withSeen(o.raw, o.title.block) : {}) })
    else if (value.trim()) fields.push({ ...base, from: 'paper' })
    else fields.push({ ...base, from: 'empty' })
  }
  return { how: form ? 'form' : 'meta', fields }
}

const withSeen = (raw: ReadonlyMap<string, RawLike>, ref: string): { seen?: string } => {
  const t = seenText(raw, ref)
  return t ? { seen: t } : {}
}

/** 面板上改了、或在对话里告诉排版员的栏目值：换进封面状态（来处改成“你填的”）。 */
export function applyCoverValues(cover: CoverState | undefined, values: Readonly<Record<string, string>>): CoverState | undefined {
  if (!cover) return cover
  return {
    ...cover,
    fields: cover.fields.map((f) => {
      if (!Object.hasOwn(values, f.key)) return f
      const { seen: _s, ...rest } = f
      return { ...rest, value: values[f.key]!, from: 'user' as const }
    }),
  }
}

/** 给排版员（模型）看的封面摘要：栏目名和来处，不带值（值是用户的个人信息，不发给模型）。 */
export function coverForModel(cover: CoverState | undefined) {
  if (!cover) return undefined
  if (cover.how === 'asIs') return { how: '照原稿的封面排，不按栏目生成', panelEditable: false }
  const by = (from: CoverField['from']) => cover.fields.filter((f) => f.from === from).map((f) => f.label)
  return {
    how: cover.how === 'form' ? '按学校的栏目生成，原稿的封面不照排' : '原稿没有封面，按栏目值和学校模板排',
    panelEditable: true,
    fields: cover.fields.map((f) => ({ key: f.key, label: f.label, from: f.from })),
    fromPaper: by('paper'),
    filledByUser: by('user'),
    empty: cover.fields.filter((f) => !f.value.trim() && f.fallback === undefined).map((f) => f.label),
  }
}
