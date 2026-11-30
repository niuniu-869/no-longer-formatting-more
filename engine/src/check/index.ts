// 查：PDF + 格式档案（+ 可选的对照表）→ 检查结果（SPEC 3.7）。
//
// 档案里每条格式项出一条结果，顺序同档案：
//   - 有量法、这份 PDF 里量到了：每一处都量，一处不过就算不过，列出不过的位置（页码、基线）；
//   - 没写量法的、这份 PDF 里没有这个部位的：标“没量”并写原因，不算通过。
// 结果里只有数值、字体名和位置，不带 PDF 里的文字。
//
// 各量法量的是什么（长度 pt，纵向从纸张上沿往下量，指基线）：
//   gap            同一页上紧挨着的两块：前一块末行基线到后一块首行基线（中间隔了别的行或图就不量）。
//   pitch          同一块里相邻两行的基线距离。相邻两块（同一部位）之间，档案没有另写段前段后的，也算行距
//                  （目录的节、目条目一条一行，条目之间的距离就是行距；章条目前另有段前，不算）。
//                  表内文字按栏量：同一张表里同一栏（左右有重叠）上下相邻两行的基线距离，中间隔着横线的不量
//                  （隔着表头线、格线的是两行格子，不是行距；多行格竖直居中时各栏的行交错，跨栏比没有意义；
//                  超过 2.2 倍字号的是中间隔了空格子，也不量）。
//   position       这一部位排在页首时首行的基线；页眉、页码每一处都量。
//                  目录、参考文献这类有自己标题的部分，量的是标题页上标题之后第一行（档案注释如此）。
//   last-baseline  整页都是这一部位、下一页也从这一部位开始（分页落在它中间）时，本页末行的基线。
//   lines-per-page 同上那种页的行数。
//   margin-left    每页这一部位段落续行（折行处的下一行）里最靠左的左端到纸左边（以开引号、括号开头的行不算，标点可能挤压）。
//   margin-right   每页这一部位折行前的满行里最靠右的右端到纸右边（以标点结尾的行不算，行末标点可以出头）。
//                  一页上没有折行的段落（全是单行短段）就不量这一页。
//   font-size      每一行每一段字的字号（上下标、行内公式的斜体变量和符号字体除外）。
//   font           每一段含汉字（cjk）或含字母数字（latin）的字的字体（同上，行内公式除外）。正文里加粗的字（接排的小标题）不算正文。
//   bold           每一行一半以上的字是不是粗体。
//   align          每一行：居中量行中点到版心中线，顶格量左端到版心左边界，右对齐量右端到版心右边界，
//                  两端对齐量段落里除末行外各行的右端。版心边界取本 PDF 正文的统计值。容差 1pt。
//   indent         段落首行左端减同一页上第一行续行的左端（以开引号、括号开头的行不拿来比）。
//   rule           页眉下的横线：上沿、粗细、比版心左右各宽出多少（偶数页粗细不同时按 even 查）。
//   inset          每一块首行左端到版心左边界的距离（目录各级条目的缩进）。
//   paper          每一页的纸张宽高。
//   starts-page    这一部位的每一块都在页首；odd 还要求是奇数页（按 PDF 的物理页码）。
//   text           每一块首行的文字要匹配正则（章标题里的“摘要”“参考文献”这类不编号的标题、不编号的小标题不查）。
//   rule-thickness 表格：不写 level 是表体中间的分隔线（同一张表上下都有字的线，每段去掉第一条，那是栏目线）；
//                  level 1、2、3 是顶线、栏目线、底线（tableRules，页眉线不算）。脚注：脚注上面那条短线。
//   none           不量（档案写明不查的）。
// 量法带 title 的只量这一部分（摘要、目录、参考文献……）的标题行；pitch 带 within 的只量同一块里上下两行。
// 档案里没写量法的项按部位和属性推一个（defaults.ts 的 resolveCheck），结果带 checkFrom: 'default'。
//
// 格式项写了 level（目录条目的 1 章、2 节、3 目）的，只量这一级的条目。
// 前置部分（摘要到英文目录）：档案里有 X.front 的格式项时，X 只查正文部分的页，X.front 只查前置部分的页；没有就都按 X 查。
// 容差分两档：带对照表的（自己排的 PDF）按档案里的容差；不带的（别人交来的，Word 导出的位置约按 0.12 取整）
// 长度类的容差不小于 FOREIGN_TOL。结果里的 tol 是实际用的容差。

import { matchesFont } from '../fonts.ts'
import { extractLines, type PageLines, type Rule } from '../measure/index.ts'
import type { FlowEntry } from '../measure/stats.ts'
import { normText, type PartKind } from '../model.ts'
import { findItem, itemIndentPt, itemPt, itemSizePt, type Check, type FormatItem, type PartName, type Profile, type PropName, itemQueryKey, noteItemUse } from '../profile.ts'
import type { PageInfo as TypesetPageInfo } from '../render/typeset.ts'
import { isExcludedRunInLead } from '../runhead.ts'
import { isRefContainerItalicItem } from '../render/ref-italic.ts'
import { declKeysInText } from '../render/parts/declaration.ts'
import { numberAlign, type NumberFormat, type PageGroup, type Presence, presentOn, resolveFurniture, sanitizeHeaderRule } from '../render/page/style.ts'
import { resolveOrder } from '../render/parts/plan.ts'
import { type Figure, isNumberedHeading, isUnnumberedTitle, type Labeled, labelPages, type LLine, type PageInfo, type SectionKind } from './classify.ts'
import { resolveCheck, TITLE_PARTS } from './defaults.ts'
import { type CheckReport, type CheckResult, type CheckWhere, MAX_WHERE, type PageIssue, type ReportNotice } from './types.ts'

export type { CheckReport, CheckResult, CheckWhere, PageIssue, ReportNotice } from './types.ts'
export { labelPages, titleKind, type Labeled, type LLine } from './classify.ts'
export { resolveCheck, DEFAULT_TOL, DEFAULT_INDENT_TOL, type CheckFrom, type ResolvedCheck } from './defaults.ts'

/** 别人交来的 PDF（没有对照表）长度类容差的下限，pt：Word 导出的 PDF 位置约按 0.12 取整。 */
export const FOREIGN_TOL = 0.13

export interface CheckOptions {
  /**
   * 对照表（自己排出来的 PDF 附带）：块 id → 每页的基线。给了就按它认块，并按档案里的容差查；
   * 不给就当成别人交来的 PDF，按档案特征认块，长度类容差不小于 FOREIGN_TOL。
   */
  map?: readonly FlowEntry[]
  /** 外来 PDF 即使有对照表也使用外来文件的容差下限。 */
  foreign?: boolean
  /** 只使用对照表覆盖的行，未覆盖的行不按特征猜部位。 */
  mapOnly?: boolean
  /** 对照表由子 agent 认出。 */
  labeling?: 'map' | 'agent'
  /** 排版器已知的逐页清单（pageTable）：有它时直接信任每页的 kind/group，blank 仍由检查器按页面内容实测。 */
  pageTable?: readonly TypesetPageInfo[]
  /** 调试用：每条格式项量到的每一处（量值和位置）。 */
  trace?: (id: string, samples: { value: number | string | boolean; ok: boolean; where: CheckWhere }[]) => void
}

/** 查一份 PDF。 */
export async function checkPdf(data: Uint8Array, profile: Profile, opts: CheckOptions = {}): Promise<CheckReport> {
  const t0 = Date.now()
  const pages = await extractLines(data)
  const report = checkPages(pages, profile, opts)
  report.ms = Date.now() - t0
  return report
}

/** 查已经量好的页。 */
export function checkPages(pages: readonly PageLines[], profile: Profile, opts: CheckOptions = {}): CheckReport {
  const lab = labelPages(pages, profile, opts.map?.length ? { map: opts.map, mapOnly: opts.mapOnly, labeling: opts.labeling } : {})
  const minTol = opts.foreign || !opts.map?.length ? FOREIGN_TOL : 0
  // 前置部分和正文部分分开查：X.front 只量前置部分的页，有 X.front 的 X 只量其余的页
  const scoped = new Map<string, Measurer>()
  const measurer = (scope: 'all' | 'front' | 'main') => {
    let m = scoped.get(scope)
    if (!m) {
      const sub = scope === 'all' ? lab : { ...lab, pages: lab.pages.filter((p) => (scope === 'front') === !!p.front) }
      m = new Measurer(sub, profile, minTol, opts.trace, scope)
      scoped.set(scope, m)
    }
    return m
  }
  const ids = new Set(profile.items.map((it) => it.id))
  const items = profile.items.map((it) => measurer(it.id.endsWith('.front') ? 'front' : ids.has(`${it.id}.front`) ? 'main' : 'all').check(it))
  const notices = documentNotices(pages)
  const pageIssues = notices.some((n) => n.kind === 'no-text') ? [] : auditPages(lab, profile, items, opts.pageTable)
  const summary = { pass: 0, fail: 0, unmeasured: 0 }
  for (const r of items) summary[r.status === 'pass' ? 'pass' : r.status === 'fail' ? 'fail' : 'unmeasured']++
  const parts: Record<string, number> = {}
  let unlabeled = 0
  for (const p of lab.pages)
    for (const l of p.lines) {
      if (l.part) parts[l.part] = (parts[l.part] ?? 0) + 1
      else unlabeled++
    }
  return {
    profile: profile.id,
    pages: pages.length,
    summary,
    items,
    labeling: lab.labeling,
    parts,
    unlabeled,
    ...(notices.length ? { notices } : {}),
    ...(pageIssues.length ? { pageIssues } : {}),
  }
}

/** 文档一级的提示：整份没有文字层（扫描件）；整页旋转、文字不是横排而没读的页。 */
function documentNotices(pages: readonly PageLines[]): ReportNotice[] {
  const out: ReportNotice[] = []
  const all = pages.map((p) => p.page)
  const range = (ns: number[]) => (ns.length === 1 ? `第 ${ns[0]} 页` : ns.length === all.length ? `全部 ${ns.length} 页` : `第 ${ns.slice(0, 8).join('、')}${ns.length > 8 ? ` 等 ${ns.length}` : ''} 页`)
  const rotated = pages.filter((p) => (p.unread ?? 0) > 0 && (p.rotate ? p.rotate % 180 !== 0 : p.lines.length === 0)).map((p) => p.page)
  if (rotated.length) {
    const turned = pages.some((p) => rotated.includes(p.page) && p.rotate && p.rotate % 180 !== 0)
    out.push({
      kind: 'rotated',
      pages: rotated,
      message: `${range(rotated)}${turned ? '整页旋转了 90 度' : '的文字不是横排'}，这些页上的文字没有量，格式项在这些页上都是“没量”。把页面转正（或另存为不旋转的 PDF）再查。`,
    })
  }
  const textless = pages.every((p) => p.lines.length === 0 && !(p.unread ?? 0))
  if (pages.length && textless) {
    const scanned = pages.filter((p) => (p.images ?? []).some((im) => im.kind === 'image')).map((p) => p.page)
    out.push({
      kind: 'no-text',
      pages: all,
      message: `整份 PDF 没有文字层${scanned.length ? `（${range(scanned)}只有图片，像是扫描件）` : ''}，量不了字号、字体和位置，除纸张大小外的格式项都是“没量”。请交 Word 或排版软件直接导出的 PDF，或者先做文字识别（OCR）。`,
    })
  }
  return out
}

const SECTION_TO_PART_KIND: Partial<Record<SectionKind, PartKind>> = {
  声明页: 'declaration',
  中文摘要: 'abstract-zh',
  英文摘要: 'abstract-en',
  目录: 'toc',
  英文目录: 'toc-en',
  chapter: 'chapter',
  参考文献: 'references',
  附录: 'appendix',
  致谢: 'acknowledgements',
  成果清单: 'achievements',
}

function sectionToPartKind(raw: string | undefined): PartKind | undefined {
  if (!raw) return undefined
  const s = raw.trim()
  if (!s) return undefined
  const direct = SECTION_TO_PART_KIND[s as SectionKind]
  if (direct) return direct
  if (s === '正文' || /^第.+[章节篇]|^chapter\b/i.test(s)) return 'chapter'
  if (s === '摘要' || s === '内容摘要' || s === '内容提要') return 'abstract-zh'
  if (/^abstract$/i.test(s) || /^english\s*abstract$/i.test(s)) return 'abstract-en'
  if (s === '目次') return 'toc'
  if (/^(?:table\s*of\s*)?contents$/i.test(s)) return 'toc-en'
  if (s === '封面' || s === '扉页' || s === '题名页') return 'cover'
  if (/声明|授权/.test(s)) return 'declaration'
  if (/^references$|^bibliography$/i.test(s)) return 'references'
  if (/^appendi(?:x|ces)/i.test(s)) return 'appendix'
  if (/^acknowledge?ments?$/i.test(s) || s === '谢辞' || s === '后记') return 'acknowledgements'
  return undefined
}

const CHAPTER_CONTENT_PARTS: ReadonlySet<string> = new Set([
  '正文', '一级标题', '二级标题', '三级标题', '四级标题', '表内文字', '表题', '图题',
])

const PART_KIND_LABEL: Record<PartKind, string> = {
  cover: '封面',
  declaration: '声明页',
  front: '前置部分',
  'abstract-zh': '中文摘要',
  'abstract-en': '英文摘要',
  toc: '目录',
  'toc-en': '英文目录',
  chapter: '正文',
  references: '参考文献',
  appendix: '附录',
  acknowledgements: '致谢',
  achievements: '成果清单',
}

const HEADER_PLACEHOLDER_RE = /博士\s*[/／、或]\s*硕士|硕士\s*[/／、或]\s*博士|[×✕＊*]{2,}|(?<![A-Za-z])[XＸ]{3,}(?![A-Za-z])|某某(大学|学院|学校)|\{[A-Za-z]\w*\}/

function parseRomanValue(raw: string): { n: number; upper: boolean } | undefined {
  const s = raw.replace(/^[-–—\s]+|[-–—\s]+$/g, '')
  if (!/^(?:[IVXLCDM]+|[ivxlcdm]+)$/.test(s)) return undefined
  const upper = s === s.toUpperCase()
  const u = s.toUpperCase()
  const val: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }
  let total = 0
  for (let i = 0; i < u.length; i++) {
    const cur = val[u[i]!]!
    const next = i + 1 < u.length ? val[u[i + 1]!]! : 0
    total += cur < next ? -cur : cur
  }
  return total > 0 ? { n: total, upper } : undefined
}

function parseArabicPageNum(raw: string): number | undefined {
  const m = /^[-–—\s]*(?:第\s*)?(\d{1,4})(?:\s*页)?[-–—\s]*$/.exec(raw)
  return m ? Number(m[1]) : undefined
}

/**
 * 页面级核查 + 存在性门槛（P17 第 11、12 项）：
 * 1. 页码：该编的页有没有页码、不该编的页（封面、声明、点名不编的目录）有没有多出页码、罗马/阿拉伯格式和连续性；
 *    存在性门槛：应有页码的页缺页码时，“页码”各项不得判通过（全部缺失或本范围缺页码时直接判 fail）。
 * 2. 页眉：该有的页有没有页眉、不该有的页有没有页眉、页眉上有没有残留模板占位词（“博士/硕士”“××大学”）；
 * 3. 多余空白页：没有单双面奇数页依据的空白页；
 * 4. 重复声明页：同一种声明（如使用授权声明）出现两页；
 * 5. 各部分先后顺序：对照“全文/顺序”（如目录排到了摘要前面）。
 * 注意遵守 SPEC 3.7：结果里只写页码、部位名和数值/格式类别，绝不抄录 PDF 里的正文文字。
 */
function auditPages(lab: Labeled, profile: Profile, items: CheckResult[], pageTable?: readonly TypesetPageInfo[]): PageIssue[] {
  const issues: PageIssue[] = []
  if (!lab.pages.length) return issues
  const manifestByPage = pageTable?.length ? new Map(pageTable.map((x) => [x.page, x])) : undefined
  const order = resolveOrder(profile)
  let headerOn: Presence | undefined
  let pagenumOn: Presence | undefined
  let pagenumFormats: { front: NumberFormat; main: NumberFormat } = { front: 'upper-roman', main: 'arabic' }
  try {
    const { furniture } = resolveFurniture(profile)
    headerOn = furniture.header?.on
    pagenumOn = furniture.pagenum?.on
    if (furniture.pagenum) pagenumFormats = furniture.pagenum.formats
  } catch {
    if (profile.items.some((it) => it.part === '页眉')) headerOn = { groups: ['front', 'main'], kinds: [] }
    if (profile.items.some((it) => it.part === '页码')) pagenumOn = { groups: ['front', 'main'], kinds: [] }
  }

  // 逐页识别部分种类与分组
  interface PageRole {
    page: number
    blank: boolean
    front: boolean
    hasChapterContent: boolean
    kind?: PartKind
    group: PageGroup
    pagenum?: LLine
    headers: LLine[]
  }
  const roles: PageRole[] = lab.pages.map((p) => {
    const content = p.lines.filter((l) => !l.furniture)
    const contentRules = p.rules.filter((rl) => rl.top >= lab.geom.headerBelow && rl.top <= lab.geom.footerAbove)
    const m = manifestByPage?.get(p.page)
    // 空白页判定必须以 PDF 实测为准，不盲信排版器清单的 blank 标记，防止溢出内容或意外白页被漏检
    const measuredBlank = content.length === 0 && p.images.length === 0 && contentRules.length === 0
    const blank = measuredBlank
    const pagenum = p.lines.find((l) => l.part === '页码')
    const headers = p.lines.filter((l) => l.part === '页眉')
    const hasChapterContent = content.some((l) => l.part !== undefined && CHAPTER_CONTENT_PARTS.has(l.part))
    let kind: PartKind | undefined = m?.kind
    if (!blank && !kind) {
      const nonTitle = content.filter((l) => !l.title)
      const sec = (nonTitle[0] ?? content[0])?.section
      const secKind = sectionToPartKind(sec)
      if (content.some((l) => l.part === '封面')) kind = 'cover'
      else if (content.some((l) => l.part === '声明页' || l.section === '声明页')) kind = 'declaration'
      else if (
        // 声明页优先于封面正则识别：声明正文常同时含“学位论文”和“导师/作者”，若先走封面正则会把第2–3页声明误判为封面
        p.page <= 8 &&
        !pagenum &&
        content.slice(0, 3).some((l) => /(原创性|独创性|著作权|版权使用|使用授权|承诺书|人工智能).{0,6}(声明|授权书|说明)|^承诺书$|^声明$/.test(l.text))
      ) {
        kind = 'declaration'
      } else if (
        p.page <= 4 &&
        !pagenum &&
        content.some((l) => /(学位|毕业)论文/.test(l.text)) &&
        content.some((l) => /(指导教师|导师|论文作者|研究生|姓名|作者|专业|学院|学科|学号|培养单位)/.test(l.text))
      ) {
        kind = 'cover'
      } else if (secKind) {
        kind = secKind
      } else if (
        p.page <= 5 &&
        !pagenum &&
        !headers.length &&
        content.some((l) => /(学位|毕业)论文/.test(l.text) || /\b(thesis|dissertation)\b/i.test(l.raw))
      ) {
        kind = 'cover'
      }
    }
    const group: PageGroup = m?.group ?? (kind ? (order.group.get(kind) ?? (p.front ? 'front' : 'main')) : p.front ? 'front' : 'main')
    return { page: p.page, blank, front: !!p.front, hasChapterContent, ...(kind ? { kind } : {}), group, ...(pagenum ? { pagenum } : {}), headers }
  })
  // 声明页之前的无页码无页眉未归类页（如英文扉页、答辩委员会页）归入封面组
  const lastDeclIdx = roles.reduce((acc, r, idx) => (r.kind === 'declaration' ? idx : acc), -1)
  for (let i = 0; i < lastDeclIdx; i++) {
    const r = roles[i]!
    if (!r.blank && !r.kind && !r.pagenum && !r.headers.length) {
      r.kind = 'cover'
      r.group = 'cover'
    }
  }
  // 非前置部分中含正文/各级标题/图表块而仍未归类的页（如外来 PDF 未标标准 section），归为正文章节页
  for (const r of roles) {
    if (!r.blank && !r.kind && !r.front && r.hasChapterContent) {
      r.kind = 'chapter'
      r.group = order.group.get('chapter') ?? 'main'
    }
  }
  // 空白页的分组随前后的封面/前置段走
  for (let i = 0; i < roles.length; i++) {
    const r = roles[i]!
    if (!r.blank) continue
    const prev = roles[i - 1]
    const next = roles.slice(i + 1).find((x) => !x.blank)
    if (prev?.group === 'cover' && (next?.group === 'cover' || prev.kind === 'cover' || prev.kind === 'declaration')) r.group = 'cover'
    else if (prev?.group === 'front') r.group = 'front'
  }

  const distinctKinds = new Set(roles.map((r) => r.kind).filter((k): k is PartKind => !!k))
  const hasAnyPageNum = roles.some((r) => !!r.pagenum)
  const hasAnyHeader = roles.some((r) => r.headers.length > 0)
  // 合成单页/正文局部探针（只有 1 种正文块且完全没排页眉页码和前置后置部分）不是整本论文，不按整本缺页眉页码误伤单测
  const isFullThesis =
    hasAnyPageNum ||
    hasAnyHeader ||
    distinctKinds.size >= 2 ||
    ['cover', 'declaration', 'abstract-zh', 'abstract-en', 'toc', 'references', 'acknowledgements'].some((k) => distinctKinds.has(k as PartKind))

  const byId = new Map(items.map((r) => [r.id, r]))
  const profileById = new Map(profile.items.map((it) => [it.id, it]))
  const pageList = (ps: number[]) => (ps.length <= 6 ? `第 ${ps.join('、')} 页` : `第 ${ps.slice(0, 6).join('、')} 等 ${ps.length} 页`)
  const failItem = (r: CheckResult | undefined, pages: number[], why: string, measured?: string | number | boolean) => {
    if (!r) return
    r.status = 'fail'
    if (measured !== undefined) r.measured = measured
    r.failed = Math.max(r.failed ?? 0, pages.length)
    r.where = pages.slice(0, MAX_WHERE).map((page) => ({ page, y: 0 }))
    r.why = r.why && r.status === 'fail' && !r.why.includes(why) && !/没有量法|没有认出|内容性的规则/.test(r.why) ? `${r.why}；${why}` : why
  }

  // 1. 页眉占位符检查（单页也查）
  const placeholderPages = roles.filter((r) => r.headers.some((h) => HEADER_PLACEHOLDER_RE.test(h.raw))).map((r) => r.page)
  if (placeholderPages.length) {
    const msg = `${pageList(placeholderPages)}页眉含有未替换的模板占位词（如“博士/硕士”或“××”）`
    issues.push({ kind: 'header-placeholder', part: '页眉', prop: '内容', pages: placeholderPages, message: msg })
    for (const it of profile.items.filter((x) => x.part === '页眉' && x.prop === '内容')) failItem(byId.get(it.id), placeholderPages, msg, '含模板占位词')
  }

  // 2. 重复声明页检查
  const declByKey = new Map<string, number[]>()
  for (const r of roles) {
    if (r.kind !== 'declaration') continue
    const p = lab.pages[r.page - 1]!
    const text = p.lines.filter((l) => !l.furniture).map((l) => l.raw).join('')
    const keys = declKeysInText(text)
    const sig = keys.length ? keys.sort().join('+') : ''
    if (!sig) continue
    declByKey.set(sig, [...(declByKey.get(sig) ?? []), r.page])
  }
  for (const [sig, ps] of declByKey) {
    if (ps.length <= 1) continue
    const label = sig.includes('copyright') && !sig.includes('original') ? '使用授权/著作权声明' : sig.includes('original') && !sig.includes('copyright') ? '原创性/独创性声明' : '同类声明'
    const msg = `${pageList(ps)}重复出现了${label}（共 ${ps.length} 页）`
    issues.push({ kind: 'duplicate-declaration', part: '声明页', prop: '顺序', pages: ps, message: msg })
    const declItem = profile.items.find((x) => x.part === '声明页' && (x.prop === '顺序' || x.prop === '内容'))
    if (declItem) failItem(byId.get(declItem.id), ps, msg, `重复 ${ps.length} 页`)
  }

  // 3. 多余空白页检查
  const isOddRule = (v: unknown) => v === 'odd-page' || v === 'odd'
  const duplex = findItem(profile, '全文', '单双面')?.value === '双面'
  const coverOdd = isOddRule(findItem(profile, '封面', '起始规则')?.value)
  const declOdd = isOddRule(findItem(profile, '声明页', '起始规则')?.value)
  const h1Odd = isOddRule(findItem(profile, '一级标题', '起始规则')?.value)
  const kindStartPart: Partial<Record<PartKind, PartName>> = {
    cover: '封面',
    declaration: '声明页',
    'abstract-zh': '中文摘要',
    'abstract-en': '英文摘要',
    toc: '目录',
    'toc-en': '英文目录',
    chapter: '一级标题',
    references: '参考文献',
    appendix: '附录',
    acknowledgements: '致谢',
    achievements: '成果清单',
  }
  const partWantsOdd = (kind: PartKind | undefined): boolean => {
    if (!kind) return false
    const pn = kindStartPart[kind]
    const explicit = pn ? findItem(profile, pn, '起始规则')?.value : undefined
    if (explicit !== undefined) return isOddRule(explicit)
    return kind !== 'cover' && kind !== 'declaration' && kind !== 'front' && h1Odd
  }
  const badBlanks: number[] = []
  let badAfterDecl = false
  let badAfterCover = false
  for (let i = 0; i < roles.length; i++) {
    const r = roles[i]!
    if (!r.blank) continue
    const prev = roles[i - 1]
    const next = roles[i + 1]
    const markBad = () => {
      badBlanks.push(r.page)
      if (prev?.kind === 'declaration') badAfterDecl = true
      if (prev?.kind === 'cover') badAfterCover = true
    }
    // 连续两页空白，或奇数物理页空白，一律不合理
    if (r.page % 2 === 1 || prev?.blank) {
      markBad()
      continue
    }
    // 偶数页空白：
    // (a) 前一项要求背面留白（封面/声明 odd-page）；
    // (b) 下一页开启新部分/新章，且该部分或双面主体要求从奇数页起；
    // (c) 双面印刷全书最末一页（奇数末页背面的成张留白）。
    const coverJustified = (prev?.kind === 'cover' && coverOdd) || (prev?.kind === 'declaration' && declOdd)
    const nextFirstLine = next ? lab.pages[next.page - 1]?.lines.find((l) => !l.furniture) : undefined
    const nextStartsPart =
      !!next &&
      !next.blank &&
      (next.kind !== prev?.kind || nextFirstLine?.part === '一级标题' || nextFirstLine?.title !== undefined)
    const nextJustified =
      nextStartsPart &&
      (partWantsOdd(next!.kind) || (duplex && prev?.group !== 'main' && next!.group === 'main'))
    const trailingJustified = !next && duplex
    if (!coverJustified && !nextJustified && !trailingJustified) markBad()
  }
  if (badBlanks.length) {
    const msg = `${pageList(badBlanks)}为多余空白页（无双面奇数页起始依据）`
    issues.push({ kind: 'blank-page', part: '全文', prop: '单双面', pages: badBlanks, message: msg })
    const targetIt = badAfterDecl
      ? findItem(profile, '声明页', '起始规则') ?? findItem(profile, '全文', '单双面')
      : badAfterCover
        ? findItem(profile, '封面', '单双面') ?? findItem(profile, '封面', '起始规则') ?? findItem(profile, '全文', '单双面')
        : findItem(profile, '全文', '单双面')
    if (targetIt && targetIt.source.kind !== 'default') failItem(byId.get(targetIt.id), badBlanks, msg, '含多余空白页')
  }

  // 4. 各部分先后顺序（对照 全文/顺序）
  const firstPageOfKind = new Map<PartKind, number>()
  for (const r of roles) {
    if (!r.kind || r.kind === 'cover' || r.kind === 'declaration' || r.kind === 'front') continue
    if (!firstPageOfKind.has(r.kind)) firstPageOfKind.set(r.kind, r.page)
  }
  const presentOrdered = [...firstPageOfKind.entries()].sort((a, b) => a[1] - b[1])
  for (let i = 0; i < presentOrdered.length; i++) {
    for (let j = i + 1; j < presentOrdered.length; j++) {
      const [ka, pa] = presentOrdered[i]!
      const [kb, pb] = presentOrdered[j]!
      const ra = order.rank.get(ka)
      const rb = order.rank.get(kb)
      if (ra !== undefined && rb !== undefined && ra > rb) {
        const msg = `${PART_KIND_LABEL[ka]}（第 ${pa} 页）排在了${PART_KIND_LABEL[kb]}（第 ${pb} 页）之前，按顺序应在${PART_KIND_LABEL[kb]}之后`
        issues.push({ kind: 'part-order', part: '全文', prop: '顺序', pages: [pa, pb], message: msg })
        const ordIt = findItem(profile, '全文', '顺序')
        if (ordIt) failItem(byId.get(ordIt.id), [pa, pb], msg, `${PART_KIND_LABEL[ka]}在${PART_KIND_LABEL[kb]}前`)
        break
      }
    }
    if (issues.some((x) => x.kind === 'part-order')) break
  }

  // 4b. 正文频繁“段首加粗短词同行接排起段”检测（只推入 pageIssues 提醒，不调 failItem，严禁泄露 PDF 原文文字）
  {
    const chapterBodyGroups: LLine[][] = []
    const byBlock = new Map<string, LLine[]>()
    for (const p of lab.pages) {
      for (const l of p.lines) {
        if (l.furniture || l.section !== 'chapter' || l.part !== '正文') continue
        const key = l.block ?? `line:${l.page}:${l.baseline}`
        let arr = byBlock.get(key)
        if (!arr) {
          arr = []
          byBlock.set(key, arr)
          chapterBodyGroups.push(arr)
        }
        arr.push(l)
      }
    }
    if (isFullThesis || chapterBodyGroups.length >= 3) {
      const bodyFontValue = String(findItem(profile, '正文', '字体')?.value ?? '')
      const bodyIsHei = /hei|黑/i.test(bodyFontValue)
      const hitPages: number[] = []
      for (const ls of chapterBodyGroups) {
        const first = ls[0]!
        const totalChars = [...normText(ls.map((x) => x.raw).join(''))].length
        if (totalChars < 25) continue
        const runs = first.line.runs.filter((r) => !r.script && (r.space || r.size >= 0.6 * first.line.size))
        let startIdx = 0
        while (startIdx < runs.length && (runs[startIdx]!.space || !runs[startIdx]!.text.trim())) startIdx++
        if (startIdx >= runs.length) continue
        const isHeadRun = (r: (typeof runs)[number]) => Boolean(r.bold) || (!bodyIsHei && /hei|黑/i.test(r.font))
        if (!isHeadRun(runs[startIdx]!)) continue

        const headRuns: (typeof runs)[number][] = []
        const pendingSpace: (typeof runs)[number][] = []
        let restStartIdx = -1
        for (let k = startIdx; k < runs.length; k++) {
          const r = runs[k]!
          if (r.space || !r.text.trim()) {
            pendingSpace.push(r)
            continue
          }
          if (isHeadRun(r)) {
            if (pendingSpace.length) {
              headRuns.push(...pendingSpace)
              pendingSpace.length = 0
            }
            headRuns.push(r)
          } else {
            restStartIdx = k
            break
          }
        }
        if (restStartIdx < 0 || !headRuns.length) continue

        const rawHead = headRuns.map((r) => r.text).join('').trim()
        const trailMatch = /([ \t\u00a0\u3000]*[:：.。—–-]+|[ \t\u00a0\u3000]+)$/.exec(rawHead)
        const headCore = (trailMatch ? rawHead.slice(0, rawHead.length - trailMatch[0].length) : rawHead).trim()
        const normHead = normText(headCore)
        const headLen = [...normHead].length
        if (headLen < 2 || headLen > 18) continue
        if (!/[A-Za-z\u3400-\u9fff]/.test(headCore) || /[！？；!?;，,]/.test(headCore)) continue
        if (isExcludedRunInLead(headCore)) continue

        const restRuns = runs.slice(restStartIdx)
        const hasMainBodyRun = restRuns.some((r) => !r.space && !isHeadRun(r) && normText(r.text).length > 0)
        if (!hasMainBodyRun) continue
        const rawRest = restRuns.map((r) => r.text).join('')
        const restLeadMatch = /^([ \t\u00a0\u3000]*[:：.。—–-]?[ \t\u00a0\u3000]*)/.exec(rawRest)
        const cleanedRest = (restLeadMatch ? rawRest.slice(restLeadMatch[0].length) : rawRest).trimStart()
        if ([...normText(cleanedRest)].length < 6) continue

        const gapX = restRuns[0]!.x0 - headRuns[headRuns.length - 1]!.x1
        const hasSep =
          Boolean(trailMatch?.[0]) ||
          pendingSpace.length > 0 ||
          Boolean(restLeadMatch?.[1]) ||
          gapX >= 0.25 * first.size
        if (!hasSep) {
          if (
            !normText(cleanedRest).startsWith(normHead) &&
            /^(?:的|了|着|过|地|得|与|和|及|或|并|是|为|有|在|于|对|向|从|由|把|被|将|使|让|占|达|呈)/.test(cleanedRest)
          ) {
            continue
          }
        } else if (/^(?:的|了|着|过)[，。、；！？]/.test(cleanedRest)) {
          continue
        }
        hitPages.push(first.page)
      }
      if (hitPages.length >= 3) {
        const pages = [...new Set(hitPages)].sort((a, b) => a - b)
        const message = `${pageList(pages)}正文有 ${hitPages.length} 处以加粗短词同行接排起段，学位论文通常建议改用带统一编号的次一级标题`
        issues.push({ kind: 'run-in-heading', part: '四级标题', prop: '编号格式', pages, message })
      }
    }
  }

  if (!isFullThesis) return issues

  // 5. 页码：有无、排除项、格式（罗马/阿拉伯）、连续性，以及存在性门槛
  if (pagenumOn) {
    const missingPn: number[] = []
    const missingGroups = new Set<PageGroup>()
    const extraPn: number[] = []
    const extraKinds = new Set<PartKind>()
    const badFmtPages: number[] = []
    const badSeqPages: number[] = []
    const seenNums: Record<'front' | 'main', { page: number; n: number }[]> = { front: [], main: [] }

    for (const r of roles) {
      const want = r.group === 'cover'
        ? (r.kind !== undefined && pagenumOn.kinds.includes(r.kind) && !pagenumOn.except?.includes(r.kind))
        : presentOn(pagenumOn, r.group, r.kind)
      if (r.blank) {
        if (!want && r.pagenum) extraPn.push(r.page)
        continue
      }
      if (want && !r.pagenum) {
        missingPn.push(r.page)
        missingGroups.add(r.group)
      } else if (!want && r.pagenum) {
        extraPn.push(r.page)
        if (r.kind) extraKinds.add(r.kind)
      }
      if (want && r.pagenum) {
        const grp: 'front' | 'main' = r.group === 'main' ? 'main' : 'front'
        const wantFmt = pagenumFormats[grp]
        const raw = r.pagenum.raw.trim()
        if (wantFmt === 'arabic') {
          const n = parseArabicPageNum(raw)
          if (n === undefined) badFmtPages.push(r.page)
          else seenNums[grp].push({ page: r.page, n })
        } else {
          const rom = parseRomanValue(raw)
          if (!rom || (wantFmt === 'upper-roman' && !rom.upper) || (wantFmt === 'lower-roman' && rom.upper)) badFmtPages.push(r.page)
          else seenNums[grp].push({ page: r.page, n: rom.n })
        }
      }
    }
    for (const grp of ['front', 'main'] as const) {
      const seq = seenNums[grp]
      if (!seq.length) continue
      if (seq[0]!.n !== 1) badSeqPages.push(seq[0]!.page)
      for (let k = 1; k < seq.length; k++) {
        const d = seq[k]!.n - seq[k - 1]!.n
        // 允许中间夹了 1 页带页码但未进非空统计的空白页（差 1 或 2），不允许倒退、重排或跳号
        if (d < 1 || d > 2) badSeqPages.push(seq[k]!.page)
      }
    }
    if (missingPn.length) {
      const msg = `${pageList(missingPn)}应编页码但实际没有页码`
      issues.push({ kind: 'missing-pagenum', part: '页码', prop: '起始规则', pages: missingPn, message: msg })
      // 存在性门槛：缺页码时，“页码”相关项不能报通过；覆盖缺页码范围的项直接判 fail
      for (const r of items) {
        if (r.part !== '页码' && r.part !== '页脚') continue
        const it = profileById.get(r.id)
        const isFrontOnly = r.id.endsWith('.front')
        const hasMainVariant = items.some((x) => x.id === `${r.id}.front`)
        const scopeHit = isFrontOnly ? missingGroups.has('front') : hasMainVariant ? missingGroups.has('main') : true
        if (!scopeHit) continue
        if (r.status === 'pass' || !hasAnyPageNum || it?.prop === '起始规则' || it?.prop === '页码格式' || it?.source.kind !== 'default') {
          failItem(r, missingPn, msg, '缺页码')
        }
      }
    }
    if (extraPn.length) {
      const msg = `${pageList(extraPn)}按规定不应编页码，但实际印了页码`
      issues.push({ kind: 'extra-pagenum', part: '页码', prop: '起始规则', pages: extraPn, message: msg })
      const startIt = findItem(profile, '页码', '起始规则') ?? profile.items.find((x) => x.part === '页码' && x.prop === '其他')
      if (startIt) failItem(byId.get(startIt.id), extraPn, msg, '多出页码')
      if (extraKinds.has('toc')) {
        for (const it of profile.items.filter((x) => x.part === '目录' && x.prop === '其他' && /页码/.test(`${x.say} ${String(x.value)}`))) {
          failItem(byId.get(it.id), extraPn, msg, '目录印了页码')
        }
      }
    }
    if (badFmtPages.length) {
      const msg = `${pageList(badFmtPages)}页码数字格式与规定不符（罗马数字大小写或阿拉伯数字不符）`
      issues.push({ kind: 'pagenum-format', part: '页码', prop: '页码格式', pages: badFmtPages, message: msg })
      const fmtIt = findItem(profile, '页码', '页码格式')
      if (fmtIt) failItem(byId.get(fmtIt.id), badFmtPages, msg, '页码格式不符')
    }
    if (badSeqPages.length) {
      const uniq = [...new Set(badSeqPages)]
      const msg = `${pageList(uniq)}页码未从 1 连续递增（断号或中途重编）`
      issues.push({ kind: 'pagenum-order', part: '页码', prop: '起始规则', pages: uniq, message: msg })
      const fmtIt = findItem(profile, '页码', '起始规则') ?? findItem(profile, '页码', '页码格式')
      if (fmtIt) failItem(byId.get(fmtIt.id), uniq, msg, '页码不连续')
    }
    if (!missingPn.length && !extraPn.length && !badSeqPages.length && hasAnyPageNum) {
      const startIt = findItem(profile, '页码', '起始规则')
      const sr = startIt ? byId.get(startIt.id) : undefined
      if (sr && sr.status === 'unmeasured') {
        const startText = `${String(startIt!.value ?? '')} ${startIt!.say ?? ''}`
        const parsedOk = pagenumOn.read === undefined || pagenumOn.read.understood === true
        const oddRequired = /从.*奇|右页/.test(startText)
        const firstMainPage = seenNums.main[0]?.page
        const firstAnyPage = seenNums.front[0]?.page ?? firstMainPage
        const oddOk = !oddRequired || (firstMainPage !== undefined ? firstMainPage % 2 === 1 : firstAnyPage !== undefined && firstAnyPage % 2 === 1)
        const startValOk =
          (seenNums.main.length === 0 || seenNums.main[0]!.n === 1) &&
          (seenNums.front.length === 0 || seenNums.front[0]!.n === 1) &&
          !/从第?[2-9]|与正文连续编|统一连续编/.test(startText)
        if (parsedOk && oddOk && startValOk) {
          sr.status = 'pass'
          sr.measured = '按起始规则核对通过'
          sr.samples = roles.filter((r) => !r.blank).length
          delete sr.why
        } else if (!oddOk) {
          failItem(sr, [firstMainPage ?? firstAnyPage ?? 1], '页码未从奇数页开始', '起始页为偶数页')
        } else {
          sr.why = '页码有无与连续性核对无误，但起始规则含未自动解析的条款，需人工核对'
        }
      }
    }
  }

  // 6. 页眉：有无与排除项、存在性门槛
  if (headerOn) {
    // 只有页眉内容全为 none 时才不要求有页眉字
    const headerAllNone = (() => {
      const slots = profile.items.filter((x) => x.part === '页眉' && x.prop === '内容')
      return slots.length > 0 && slots.every((x) => String(x.value).trim() === 'none')
    })()
    if (!headerAllNone) {
      const missingHdr: number[] = []
      const missingHdrGroups = new Set<PageGroup>()
      const extraHdr: number[] = []
      for (const r of roles) {
        const want = r.group === 'cover'
          ? (r.kind !== undefined && headerOn.kinds.includes(r.kind) && !headerOn.except?.includes(r.kind))
          : presentOn(headerOn, r.group, r.kind)
        if (r.blank) continue
        const hasH = r.headers.length > 0
        if (want && !hasH) {
          missingHdr.push(r.page)
          missingHdrGroups.add(r.group)
        } else if (!want && hasH) {
          extraHdr.push(r.page)
        }
      }
      // 如果仅偶数页缺页眉且偶数页配的是 title（原稿没题目时留空已另报），只对完全缺页眉或规范要求页眉的项触发门槛
      if (missingHdr.length && (!hasAnyHeader || missingHdr.some((p) => p % 2 === 1))) {
        const msg = `${pageList(missingHdr)}应有页眉但实际没有页眉`
        issues.push({ kind: 'missing-header', part: '页眉', prop: '起始规则', pages: missingHdr, message: msg })
        for (const r of items) {
          if (r.part !== '页眉') continue
          const it = profileById.get(r.id)
          const isFrontOnly = r.id.endsWith('.front')
          const hasMainVariant = items.some((x) => x.id === `${r.id}.front`)
          const scopeHit = isFrontOnly ? missingHdrGroups.has('front') : hasMainVariant ? missingHdrGroups.has('main') : true
          if (!scopeHit) continue
          if (r.status === 'pass' || (!hasAnyHeader && it?.source.kind !== 'default') || it?.prop === '起始规则') {
            failItem(r, missingHdr, msg, '缺页眉')
          }
        }
      }
      if (extraHdr.length) {
        const msg = `${pageList(extraHdr)}按规定不应有页眉，但实际印了页眉`
        issues.push({ kind: 'extra-header', part: '页眉', prop: '起始规则', pages: extraHdr, message: msg })
        const startIt = findItem(profile, '页眉', '起始规则') ?? profile.items.find((x) => x.part === '页眉' && x.prop === '其他')
        if (startIt) failItem(byId.get(startIt.id), extraHdr, msg, '多出页眉')
      }
      if (!missingHdr.length && !extraHdr.length && hasAnyHeader) {
        const startIt = findItem(profile, '页眉', '起始规则')
        const sr = startIt ? byId.get(startIt.id) : undefined
        if (sr && sr.status === 'unmeasured') {
          const startText = `${String(startIt!.value ?? '')} ${startIt!.say ?? ''}`
          const parsedOk = headerOn.read === undefined || headerOn.read.understood === true
          const oddRequired = /从.*奇|右页/.test(startText)
          const firstHdrPage = roles.find((r) => !r.blank && r.headers.length > 0)?.page
          const oddOk = !oddRequired || (firstHdrPage !== undefined && firstHdrPage % 2 === 1)
          if (parsedOk && oddOk) {
            sr.status = 'pass'
            sr.measured = '按起始规则核对通过'
            sr.samples = roles.filter((r) => !r.blank).length
            delete sr.why
          } else if (!oddOk) {
            failItem(sr, [firstHdrPage ?? 1], '页眉未从奇数页开始', '起始页为偶数页')
          } else {
            sr.why = '页眉有无核对无误，但起始规则含未自动解析的条款，需人工核对'
          }
        }
      }
    }
  }

  return issues
}

// ---------------------------------------------------------------- 量

interface Sample {
  value: number | string | boolean
  /** 偏差（数值类：|量值 - 目标|；其他：通过 0，不通过 1）。 */
  dev: number
  ok: boolean
  where: CheckWhere
  components?: Record<string, { target: number; measured: number }>
}

type El = { kind: 'line'; y: number; l: LLine } | { kind: 'image'; y: number; im: Figure }

const r3 = (x: number) => Math.round(x * 1000) / 1000
const EPS = 1e-6
/** 数值类的一处：偏差不超过容差就通过。 */
function num(v: number, target: number, tol: number, where: CheckWhere): Sample {
  const dev = Math.abs(v - target)
  return { value: v, dev, ok: dev <= tol + EPS, where }
}
/** 对齐的容差，pt。 */
const ALIGN_TOL = 1
const OPEN_PUNCT = /^[“‘（《〈【「『(［[]/
const CLOSE_PUNCT = /[，。、；：！？）」』”’》〉】,.;:!?)\]］]$/
/** 行末那个标点的字宽（溢出边界时最多伸出这么多）：最后一个看得见的片段的字号。 */
function hangingWidth(l: LLine): number {
  const last = [...l.line.runs].reverse().find((r) => r.text.trim())
  return last?.size ?? l.size
}
const CJK = /[㐀-鿿豈-﫿]/
const LATIN = /[A-Za-z0-9]/
/** 有自己标题的部分：位置量标题页上标题之后的第一行。 */
const TITLED: Partial<Record<PartName, SectionKind>> = {
  目录: '目录',
  英文目录: '英文目录',
  参考文献: '参考文献',
  中文摘要: '中文摘要',
  英文摘要: '英文摘要',
  致谢: '致谢',
  成果清单: '成果清单',
}
/** 引用标注会出现的部位。 */
const CITE_HOSTS: ReadonlySet<string> = new Set(['正文', '表内文字', '中文摘要', '英文摘要', '附录', '表注', '图注'])
/** 量引用标注字号的部位（正文字号的文字）。 */
const CITE_SIZE_HOSTS: ReadonlySet<string> = new Set(['正文', '中文摘要', '英文摘要', '附录'])
/** 平排的引用标注：一段只有方括号括起来的编号（逗号、连接号分隔）。 */
const INLINE_CITE = /^[[［](?=.*\d)[\d,，\-–~～、\s]+[\]］]$/
/** 各部分的标题行对应的部位（看这一部位有没有单独写标题位置）。 */
const TITLE_OWNER: Partial<Record<SectionKind, PartName>> = { 中文摘要: '中文摘要', 英文摘要: '英文摘要', 目录: '目录', 英文目录: '英文目录', 参考文献: '参考文献', 附录: '附录', 致谢: '致谢', 成果清单: '成果清单' }
/** 分级的部位：格式项的 level 指这一级的条目。 */
const LEVELED: ReadonlySet<string> = new Set(['目录', '英文目录'])
/** 编号格式只查编号的标题，不编号的小标题不查。 */
const HEADING_PARTS: ReadonlySet<string> = new Set(['二级标题', '三级标题', '四级标题'])
/** 量字体时不算加粗片段的部位（接排的加粗小标题、“关键词：”这类引导语）。 */
const RUN_IN: ReadonlySet<string> = new Set(['正文', '关键词', '中文摘要', '英文摘要'])
/** 只算中文的开引号、括号（会被挤压的）。 */
const OPEN_PUNCT_CJK = /^[“‘（《〈【「『［]/
/** 列表项的记号：这样开头的行是列表项（记号在缩进里、续行悬挂），不当成段落首行量首行缩进。 */
const LIST_MARK = /^[•●▪◦·‧]/
/** 右边界取最靠右的行时，离最右一行多近的算同一簇，pt。 */
const RIGHT_BAND = 0.5

/**
 * 这些量法依赖排版器给出的块边界。特征认块只能看出“像公式/脚注”，
 * 无法证明它就是对应的块，误认时不应把结果报成格式不通过。
 */
function needsMap(c: Check): boolean {
  const isSpecial = (part: PartName) => part === '公式' || part === '脚注'
  if ('of' in c && isSpecial(c.of)) return true
  return c.metric === 'gap' && (isSpecial(c.from) || isSpecial(c.to))
}

class Measurer {
  private readonly lab: Labeled
  private readonly profile: Profile
  /** 每页的内容（页眉页码除外的行和图），按 y 排。 */
  private readonly seq = new Map<number, El[]>()
  /** 每个块的行（按阅读顺序）。 */
  private readonly blocks = new Map<string, LLine[]>()
  private readonly trace: CheckOptions['trace']
  /** 长度类容差的下限（别人交来的 PDF）。 */
  private readonly minTol: number
  /** 量哪些页：全部、只量前置部分、只量正文部分。 */
  private readonly scope: 'all' | 'front' | 'main'
  /** 没有对照表时，公式和脚注无法可靠认块，宁可不量。 */
  private readonly hasMap: boolean

  constructor(lab: Labeled, profile: Profile, minTol: number, trace?: CheckOptions['trace'], scope: 'all' | 'front' | 'main' = 'all') {
    this.lab = lab
    this.profile = profile
    this.minTol = minTol
    this.trace = trace
    this.scope = scope
    this.hasMap = lab.labeling === 'map'
    for (const p of lab.pages) {
      // 图、公式范围里的行不单独排进去，由图（公式）本身代表
      const els: El[] = [
        ...p.lines.filter((l) => !l.furniture && !l.inside).map((l) => ({ kind: 'line' as const, y: l.baseline, l })),
        ...p.images.map((im) => ({ kind: 'image' as const, y: im.top, im })),
      ]
      els.sort((a, b) => a.y - b.y)
      this.seq.set(p.page, els)
      for (const l of p.lines) if (l.block) (this.blocks.get(l.block) ?? this.blocks.set(l.block, []).get(l.block)!).push(l)
    }
  }

  private get g() {
    return this.lab.geom
  }

  /** 这一部位的行；level 给了只要这一级的（目录条目）。 */
  private lines(part: string, level?: number): LLine[] {
    return this.lab.pages.flatMap((p) => p.lines.filter((l) => l.part === part && (level === undefined || l.level === level)))
  }

  /** 不分级的目录/英文目录检查项：排除已在档案里写了显式分级规则的级别，避免拿通则去否决分级规范（如 L1 用 Arial、通则用 Times New Roman）。 */
  private excludeOverriddenLevels(lines: LLine[], part: PartName, prop: FormatItem['prop'], level?: number): LLine[] {
    if (level !== undefined || !LEVELED.has(part)) return lines
    const overridden = new Set(
      this.profile.items.filter((it) => it.part === part && it.prop === prop && it.level !== undefined).map((it) => it.level!),
    )
    if (!overridden.size) return lines
    return lines.filter((l) => l.level === undefined || !overridden.has(l.level as 1 | 2 | 3 | 4))
  }

  /** 实测关键词之间的分隔符是否符合规范（分号、逗号、顿号、空格）。 */
  private checkKeywordSeparator(it: FormatItem): CheckResult | undefined {
    if (it.part !== '关键词' || it.prop !== '分隔符') return undefined
    const desc = `${String(it.value ?? '')} ${it.say ?? ''}`
    const ALL_PUNCT_SEPS = [
      { label: '分号', re: /[;；]/ },
      { label: '逗号', re: /[,，]/ },
      { label: '顿号', re: /、/ },
    ] as const
    const want = /分号|[;；]/.test(desc)
      ? ALL_PUNCT_SEPS[0]
      : /逗号|[,，]/.test(desc)
        ? ALL_PUNCT_SEPS[1]
        : /顿号|、/.test(desc)
          ? ALL_PUNCT_SEPS[2]
          : /空格|空白/.test(desc)
            ? { label: '空格', re: /[\s\u3000]+/ }
            : undefined
    if (!want) return undefined
    const base: CheckResult = { id: it.id, part: it.part, prop: it.prop, say: it.say, status: 'unmeasured', target: want.label }
    const kwLines = this.lines('关键词').filter((l) => !l.furniture)
    if (!kwLines.length) return { ...base, why: '这份 PDF 里没有认出“关键词”' }
    // 按块拼接关键词文本（不人为插入空格，避免多行折行让“空格”分隔空过；跳过独立成行的“关键词”/“Keywords”纯标签行）
    const byBlock = new Map<string, LLine[]>()
    for (const l of kwLines) {
      const k = l.block ?? `p${l.page}:${l.baseline}`
      const arr = byBlock.get(k) ?? []
      arr.push(l)
      byBlock.set(k, arr)
    }
    const samples: Sample[] = []
    let singleKwBlocks = 0
    for (const ls of byBlock.values()) {
      const raw = ls.map((l) => l.raw).join('').trim()
      const stripped = raw.replace(/^[【[]?(?:关\s*键\s*[词字]|key\s*-?\s*words?)[】\]]?\s*[:：]?\s*/i, '').trim()
      if (!stripped) continue
      const tokens = want.label === '空格'
        ? stripped.split(/[;；,，、]|[\s\u3000]+/).filter(Boolean)
        : stripped.split(/[;；,，、]|[\s\u3000]{2,}/).filter(Boolean)
      if (tokens.length < 2) {
        singleKwBlocks++
        continue
      }
      let ok: boolean
      let measuredVal: string
      if (want.label === '空格') {
        const hasPunct = /[;；,，、]/.test(stripped)
        const hasSpace = /[\s\u3000]/.test(stripped)
        ok = !hasPunct && hasSpace
        measuredVal = ok ? '空格分隔' : hasPunct ? '含标点分隔' : '未见空格'
      } else {
        const other = ALL_PUNCT_SEPS.find((s) => s.label !== want.label && s.re.test(stripped))
        ok = want.re.test(stripped) && !other
        measuredVal = ok ? `全为${want.label}` : other ? `混用${other.label}` : `未见${want.label}`
      }
      samples.push({
        value: measuredVal,
        dev: ok ? 0 : 1,
        ok,
        where: { page: ls[0]!.page, y: ls[0]!.baseline },
      })
    }
    if (!samples.length) {
      return { ...base, why: singleKwBlocks ? '关键词不足 2 个，无分隔符可量' : '这份 PDF 里没有认出关键词内容行' }
    }
    const bad = samples.filter((s) => !s.ok)
    const worst = samples.reduce((a, b) => (b.dev > a.dev ? b : a))
    return {
      ...base,
      status: bad.length ? 'fail' : 'pass',
      measured: String(worst.value),
      samples: samples.length,
      ...(bad.length
        ? {
            failed: bad.length,
            where: bad.slice(0, MAX_WHERE).map((s) => ({ page: s.where.page, y: r3(s.where.y) })),
            why: `${samples.length} 处里有 ${bad.length} 处未统一使用${want.label}分隔，偏差最大的一处在第 ${worst.where.page} 页`,
          }
        : {}),
    }
  }

  /** 实测英文参考文献条目中期刊名/书名是否为局部斜体（有斜体片段且作者/题名保持正体）。 */
  private checkRefContainerItalic(it: FormatItem): CheckResult {
    const base: CheckResult = { id: it.id, part: it.part, prop: it.prop, say: it.say, status: 'unmeasured', target: '刊名/书名斜体，其余正体' }
    const refLines = this.lines('参考文献').filter((l) => !l.title && !l.furniture)
    if (!refLines.length) return { ...base, why: '这份 PDF 里没有认出“参考文献”' }

    const groups: LLine[][] = []
    if (this.hasMap && refLines.some((l) => l.block)) {
      const byBlock = new Map<string, LLine[]>()
      for (const l of refLines) {
        const k = l.block ?? `${l.page}:${l.baseline}`
        const arr = byBlock.get(k) ?? []
        arr.push(l)
        byBlock.set(k, arr)
      }
      groups.push(...byBlock.values())
    } else {
      let cur: LLine[] = []
      for (const l of refLines) {
        const startsNew =
          !cur.length ||
          /^\s*(?:[[［【(（]\d+[\]］】)）]|\d+[.．、)）])\s*/.test(l.text) ||
          (cur[0] !== undefined && l.page === cur[0].page && l.x0 < cur[0].x0 - 2)
        if (startsNew) {
          if (cur.length) groups.push(cur)
          cur = [l]
        } else {
          cur.push(l)
        }
      }
      if (cur.length) groups.push(cur)
    }

    const enGroups = groups.filter((g) => {
      const txt = g.map((l) => l.text).join(' ')
      return !/[\u3400-\u9fff]/.test(txt) && /[A-Za-z]{4}/.test(txt)
    })
    if (!enGroups.length) return { ...base, why: '“参考文献”里没有英文文献条目' }

    const samples: Sample[] = enGroups.map((g) => {
      const latinRuns = g.flatMap((l) => l.line.runs).filter((r) => /[A-Za-z]{2}/.test(r.text))
      const hasItalic = latinRuns.some((r) => Boolean(r.italic))
      const hasUpright = latinRuns.some((r) => !r.italic)
      const ok = hasItalic && hasUpright
      const value = ok ? '刊名/书名斜体，其余正体' : hasItalic ? '整条全斜体' : '全正体无斜体'
      return {
        value,
        dev: ok ? 0 : 1,
        ok,
        where: { page: g[0]!.page, y: g[0]!.baseline },
      }
    })
    const bad = samples.filter((s) => !s.ok)
    const worst = samples.reduce((a, b) => (b.dev > a.dev ? b : a))
    return {
      ...base,
      status: bad.length ? 'fail' : 'pass',
      measured: String(worst.value),
      samples: samples.length,
      ...(bad.length
        ? {
            failed: bad.length,
            where: bad.slice(0, MAX_WHERE).map((s) => ({ page: s.where.page, y: r3(s.where.y) })),
            why: `${samples.length} 处里有 ${bad.length} 处不符，偏差最大的一处在第 ${worst.where.page} 页`,
          }
        : {}),
    }
  }

  check(it: FormatItem): CheckResult {
    const base: CheckResult = { id: it.id, part: it.part, prop: it.prop, say: it.say, status: 'unmeasured' }
    // 引用标注的位置写“照原稿”（asis）：上标、平排都照原稿，不判对错（就算以后给它写了量法也不量）
    if (it.part === '引用标注' && it.prop === '位置' && it.value === 'asis') return { ...base, why: '引用标注的位置照原稿（上标的、平排的都照原稿排），不判对错' }
    if (isRefContainerItalicItem(it)) return this.checkRefContainerItalic(it)
    const kwSep = this.checkKeywordSeparator(it)
    if (kwSep) return kwSep
    // 量法：档案里写了的用档案的；没写的按部位和属性推（defaults.ts），推出来的结果标 checkFrom: default
    const resolved = resolveCheck(it, this.profile)
    const c0 = resolved.check
    if (!c0) return { ...base, why: resolved.why ?? '这一项没有量法，要人看' }
    const from = resolved.from === 'default' ? { checkFrom: 'default' as const } : {}
    if (!this.hasMap && needsMap(c0)) return { ...base, ...from, target: targetOf(c0), why: '没有对照表，认不准公式和脚注的边界，不量' }
    // 别人交来的 PDF：长度类的容差不小于下限（行数是整数，不放宽）；页眉线若误采到高于基线或贯通纸边的装饰框线，同步修正目标值
    let c: Check = 'tol' in c0 && c0.metric !== 'lines-per-page' && c0.tol < this.minTol ? { ...c0, tol: this.minTol } : c0
    if (c.metric === 'rule' && c.of === '页眉') {
      const posIt = this.scope === 'front' ? (this.profile.items.find((x) => x.part === '页眉' && x.prop === '位置' && x.id.endsWith('.front')) ?? findItem(this.profile, '页眉', '位置')) : findItem(this.profile, '页眉', '位置')
      const base = posIt ? itemPt(posIt) : undefined
      const fixed = sanitizeHeaderRule(c.target, base)
      if (fixed && fixed !== c.target) c = { ...c, target: fixed }
    }
    const target = targetOf(c)
    const tol = 'tol' in c ? c.tol : undefined
    const out: CheckResult = { ...base, ...from, target, ...(tol !== undefined ? { tol } : {}) }
    if (this.scope === 'front' && !this.lab.pages.length) return { ...out, why: '这份 PDF 里没有认出前置部分（摘要到英文目录）的页' }
    // level：目录条目的级别；表格的线 1 顶线、2 栏目线、3 底线
    const level = LEVELED.has(it.part) || (c.metric === 'rule-thickness' && c.of === '表格') ? it.level : undefined
    const res = this.measure(c, level)
    if (typeof res === 'string') return { ...out, why: res }
    const { samples, why } = res
    this.trace?.(it.id, samples.map((x) => ({ value: x.value, ok: x.ok, where: x.where })))
    if (!samples.length) return { ...out, why: why ?? '这份 PDF 里没有量到' }
    const bad = samples.filter((s) => !s.ok)
    const worst = samples.reduce((a, b) => (b.dev > a.dev ? b : a))
    const status = bad.length ? 'fail' : 'pass'
    // 不通过时用一句话说清多少处里有多少处不符、偏差最大的在哪一页
    const tally = bad.length ? `${samples.length} 处里有 ${bad.length} 处不符，偏差最大的一处在第 ${worst.where.page} 页` : undefined
    const note = [tally, why].filter(Boolean).join('；')
    return {
      ...out,
      status,
      measured: typeof worst.value === 'number' ? r3(worst.value) : worst.value,
      samples: samples.length,
      ...(worst.components ? { components: worst.components } : {}),
      ...(bad.length
        ? {
            failed: bad.length,
            where: [...bad]
              .sort((a, b) => b.dev - a.dev)
              .slice(0, MAX_WHERE)
              .sort((a, b) => a.where.page - b.where.page || a.where.y - b.where.y)
              .map((s) => ({ ...s.where, y: r3(s.where.y), ...(s.where.x !== undefined ? { x: r3(s.where.x) } : {}) })),
          }
        : {}),
      ...(note ? { why: note } : {}),
    }
  }

  /** 量一条；返回字符串表示量不了（原因）。level：只量这一级的目录条目。 */
  private measure(c: Check, level?: number): { samples: Sample[]; why?: string } | string {
    const none = (part: string) => `这份 PDF 里没有认出“${part}”`
    if ('title' in c && c.title) return this.titleMeasure(c)
    switch (c.metric) {
      case 'none':
        return c.why
      case 'paper': {
        const samples = this.lab.pages.map((p) => {
          const dw = p.width - c.target.width
          const dh = p.height - c.target.height
          const dev = Math.max(Math.abs(dw), Math.abs(dh))
          return {
            value: `${r3(p.width)} × ${r3(p.height)}`,
            dev,
            ok: dev <= c.tol + EPS,
            where: { page: p.page, y: 0 },
            components: { width: { target: c.target.width, measured: r3(p.width) }, height: { target: c.target.height, measured: r3(p.height) } },
          }
        })
        return { samples }
      }
      case 'gap': {
        if (c.from === '公式' || c.to === '公式') return this.formulaGap(c.from, c.to, c.target, c.tol)
        // 两行之间量基线到基线；行到图量到图的上沿，图到行从图的下沿量起
        const samples: Sample[] = []
        for (const [page, els] of this.seq)
          for (let k = 1; k < els.length; k++) {
            const a = els[k - 1]!
            const b = els[k]!
            const pa = a.kind === 'line' ? a.l.part : a.im.part
            const pb = b.kind === 'line' ? b.l.part : b.im.part
            if (pa !== c.from || pb !== c.to) continue
            if (level !== undefined && (b.kind !== 'line' || b.l.level !== level)) continue
            if (a.kind === 'line' && b.kind === 'line') {
              if (a.l.block !== b.l.block) samples.push(num(b.l.baseline - a.l.baseline, c.target, c.tol, { page, y: b.l.baseline }))
            } else if (a.kind === 'line' && b.kind === 'image') samples.push(num(b.im.top - a.l.baseline, c.target, c.tol, { page, y: b.im.top }))
            else if (a.kind === 'image' && b.kind === 'line') samples.push(num(b.l.baseline - a.im.bottom, c.target, c.tol, { page, y: b.l.baseline }))
          }
        return { samples, ...(samples.length ? {} : { why: `没有找到同一页上紧挨着的“${c.from}”和“${c.to}”` }) }
      }
      case 'pitch': {
        if (c.of === '表内文字') return this.tablePitch(c.target, c.tol)
        if (c.of === '脚注') {
          const samples: Sample[] = []
          const noteItem = this.profile.items.find((it) => it.part === '脚注' && it.prop === '字号' && !it.slot)
          noteItemUse(noteItem, itemQueryKey('脚注', '字号'))
          const noteSize = noteItem ? itemSizePt(noteItem) ?? c.target / 2 : c.target / 2
          const minSize = 0.75 * noteSize
          for (const p of this.lab.pages) {
            const ls = p.lines
              .filter((l) => l.part === '脚注' && !l.furniture && l.size >= minSize)
              .sort((a, b) => a.baseline - b.baseline)
            for (let i = 1; i < ls.length; i++) {
              const a = ls[i - 1]!
              const b = ls[i]!
              if (a.block !== b.block) continue
              samples.push(num(b.baseline - a.baseline, c.target, c.tol, { page: b.page, y: b.baseline }))
            }
          }
          return { samples, ...(samples.length ? {} : { why: '没有同一条脚注里上下相邻的正文行' }) }
        }
        const samples: Sample[] = []
        const overriddenPitch =
          level === undefined && LEVELED.has(c.of)
            ? new Set(this.profile.items.filter((it) => it.part === c.of && it.prop === '行距' && it.level !== undefined).map((it) => it.level!))
            : undefined
        this.adjacent((a, b) => {
          if (a.part !== c.of || b.part !== c.of) return
          if (level !== undefined && b.level !== level) return
          if (overriddenPitch && b.level !== undefined && overriddenPitch.has(b.level as 1 | 2 | 3 | 4)) return
          if (a.block === b.block || (!c.within && !this.hasGapItem(c.of, b.level))) samples.push(num(b.baseline - a.baseline, c.target, c.tol, { page: b.page, y: b.baseline }))
        })
        return { samples, ...(samples.length ? {} : { why: c.within ? `没有折成两行以上的“${c.of}”` : `没有两行以上的“${c.of}”` }) }
      }
      case 'position': {
        const samples: Sample[] = []
        let ownTitled = 0
        const furniture = c.of === '页眉' || c.of === '页码' || c.of === '页脚'
        const titled = TITLED[c.of]
        for (const p of this.lab.pages) {
          if (furniture) {
            for (const l of p.lines) if (l.part === c.of) samples.push(num(l.baseline, c.target, c.tol, { page: p.page, y: l.baseline }))
          } else if (titled) {
            const els = this.seq.get(p.page) ?? []
            const ti = els.findIndex((e) => e.kind === 'line' && e.l.title === titled)
            const first = ti >= 0 ? els.slice(ti + 1).find((e) => e.kind === 'line' && !e.l.title) : undefined
            if (first?.kind === 'line' && first.l.part === c.of) samples.push(num(first.l.baseline, c.target, c.tol, { page: p.page, y: first.l.baseline }))
          } else {
            const first = this.seq.get(p.page)?.[0]
            if (first?.kind !== 'line' || first.l.part !== c.of) continue
            // 摘要这类部分在档案里单独写了标题位置（slot 为 title 的“位置”），它们的标题按那一条，不按章标题查
            if (c.of === '一级标题' && first.l.title && this.ownTitle(first.l.title, '位置')) {
              ownTitled++
              continue
            }
            samples.push(num(first.l.baseline, c.target, c.tol, { page: p.page, y: first.l.baseline }))
          }
        }
        const why = titled ? `没有找到标题之后紧接着“${c.of}”的标题页` : furniture ? none(c.of) : `没有以“${c.of}”开头的页`
        const skippedWhy = ownTitled ? `摘要等 ${ownTitled} 处标题按各自部分的“标题位置”，这里不查` : undefined
        return { samples, ...(samples.length ? (skippedWhy ? { why: skippedWhy } : {}) : { why: skippedWhy ?? why }) }
      }
      case 'last-baseline':
      case 'lines-per-page': {
        if (c.metric === 'last-baseline' && c.of === '脚注') return this.lastBaselineOf(c.target, c.tol, c.of)
        const samples: Sample[] = []
        const full = this.fullPages(c.of)
        for (const p of full) {
          const last = p.lines.at(-1)!
          if (c.metric === 'last-baseline') samples.push(num(last.baseline, c.target, c.tol, { page: p.page, y: last.baseline }))
          else samples.push(num(p.lines.length, c.target, c.tol, { page: p.page, y: last.baseline }))
        }
        // 多图/多节论文常没有“整页纯正文”的页，但只要某页末尾连排正文且下一页继续以正文续排，分页就真实落在下边距处，照量末行基线
        let usedMixedFallback = false
        if (!samples.length && c.metric === 'last-baseline') {
          const pitch = Math.max(this.g.bodyPitch, 12)
          for (const p of this.lab.pages) {
            const els = this.seq.get(p.page) ?? []
            if (els.length < 2) continue
            const last = els.at(-1)!
            const prev = els.at(-2)!
            if (last.kind !== 'line' || last.l.part !== c.of || prev.kind !== 'line' || prev.l.part !== c.of) continue
            const next = this.seq.get(p.page + 1)?.[0]
            if (next?.kind !== 'line' || next.l.part !== c.of) continue
            // 混排页（页内含标题或图）因段间距错开整行栅格，末行会自然落在 [target - pitch, target + 0.5*pitch] 版心下界缓冲带内；
            // 仅当真正超出下边距盒或过早截断时才判不符，绝不把正常混排栅格偏移误报成下边距超界
            const sameBlockWrap = last.l.block && next.l.block && last.l.block === next.l.block
            const nearBottom = last.l.baseline >= c.target - 1.5 * Math.max(pitch, last.l.size * 1.4)
            if (sameBlockWrap || nearBottom) {
              usedMixedFallback = true
              const lo = c.target - pitch - c.tol
              const hi = c.target + 0.5 * pitch + c.tol
              const ok = last.l.baseline >= lo - EPS && last.l.baseline <= hi + EPS
              const dev = ok ? 0 : last.l.baseline > hi ? last.l.baseline - hi : lo - last.l.baseline
              samples.push({ value: last.l.baseline, dev, ok, where: { page: p.page, y: last.l.baseline } })
            }
          }
        }
        return {
          samples,
          ...(samples.length
            ? (usedMixedFallback ? { why: '无整页纯正文页，按混排页下界缓冲带（−1~+0.5 行距）核对' } : {})
            : { why: `没有整页都是“${c.of}”、且下一页也从“${c.of}”开始的页` }),
        }
      }
      case 'margin-left':
      case 'margin-right': {
        // 只拿能说明版心的行：左边界看段落的续行（上一行是满行、或对照表上同一块的上一行），右边界看后面还有续行的行
        // （满行）。整页都是单行短段（表单、占位、签名栏）的页定不了版心，这一页不量（不判不过）。
        const samples: Sample[] = []
        let skipped = 0
        for (const p of this.lab.pages) {
          const ls = p.lines.filter((l) => l.part === c.of && !l.furniture)
          if (ls.length < 2) continue
          const wrapped = this.wrappedPairs(p.page, c.of)
          if (c.metric === 'margin-left') {
            const cand = wrapped.map(([, b]) => b).filter((l) => !OPEN_PUNCT.test(l.text))
            if (!cand.length) {
              skipped++
              continue
            }
            const m = cand.reduce((a, b) => (b.x0 < a.x0 ? b : a))
            samples.push(num(m.x0, c.target, c.tol, { page: p.page, y: m.baseline, x: m.x0 }))
          } else {
            // 右边界：最靠右的那些行（离最右一行不到 RIGHT_BAND）的右端取中位数。两端对齐时 Word 按整数个设备点分配字距，
            // 行末会前后错开零点几磅；单独一行出头超过 RIGHT_BAND 的，它自己成一簇，照样量出来
            const cand = wrapped.map(([a]) => a).filter((l) => !CLOSE_PUNCT.test(l.text))
            if (!cand.length) {
              skipped++
              continue
            }
            const max = Math.max(...cand.map((l) => l.x1))
            const band = cand.filter((l) => l.x1 >= max - RIGHT_BAND).sort((a, b) => a.x1 - b.x1)
            const m = band[Math.floor((band.length - 1) / 2)]!
            samples.push(num(p.width - m.x1, c.target, c.tol, { page: p.page, y: m.baseline, x: m.x1 }))
          }
        }
        const why = skipped ? `${skipped} 页上的“${c.of}”都是单行的短段（没有折行的段落），定不了版心，这几页不量` : undefined
        return { samples, ...(why ? { why } : samples.length ? {} : { why: `没有一页上有两行以上的“${c.of}”` }) }
      }
      case 'font-size': {
        const samples: Sample[] = []
        if (c.of === '引用标注') {
          // 引用标注的字号：正文里每一处上标引用（拼起来的几个上标片段取最大的字号）
          // 只量正文字号的文字里的（表注、图注里的引用随所在文字缩小）
          for (const p of this.lab.pages)
            for (const l of p.lines)
              if (l.part && CITE_SIZE_HOSTS.has(l.part)) for (const cite of citations(l)) samples.push(num(cite.size, c.target, c.tol, { page: l.page, y: l.baseline, x: cite.x0 }))
          return { samples, ...(samples.length ? {} : { why: '这份 PDF 里没有认出上标的引用标注' }) }
        }
        const { lines: rawSizeLines, skipped } = this.ownTitled(this.lines(c.of, level), c.of, '字号')
        const lines = this.excludeOverriddenLevels(rawSizeLines, c.of, '字号', level)
        samples.push(...this.sizeSamples(lines, c))
        return { samples, ...(samples.length ? (skipped ? { why: skipped } : {}) : { why: skipped ?? none(c.of) }) }
      }
      case 'font': {
        const prop = c.script === 'cjk' ? '字体' : '西文字体'
        const { lines: rawLs, skipped } = this.ownTitled(this.lines(c.of, level), c.of, prop)
        const ls = this.excludeOverriddenLevels(rawLs, c.of, prop, level)
        const samples = fontSamples(ls, c, RUN_IN.has(c.of))
        const why = ls.length ? `“${c.of}”里没有${c.script === 'cjk' ? '汉字' : '西文或数字'}` : none(c.of)
        return { samples, ...(samples.length ? (skipped ? { why: skipped } : {}) : { why: skipped ?? why }) }
      }
      case 'bold': {
        const { lines, skipped } = this.ownTitled(this.lines(c.of, level), c.of, '加粗')
        // 目录不分级加粗项：若该级已有显式分级的目录/加粗规则（如一级目录加粗），不拿不分级项去否决它
        const explicitTocLevels =
          level === undefined && (c.of === '目录' || c.of === '英文目录')
            ? new Set(this.profile.items.filter((it) => it.part === c.of && it.prop === '加粗' && it.level !== undefined).map((it) => it.level!))
            : undefined
        // 正文/摘要/关键词等允许行内局部加粗（作者强调词、“关键词：”前缀）：当目标是不加粗时，仅当整块中非加粗文字占主体（≥50%）时才豁免块内的局部加粗行，避免误放行“整段错加粗只剩一处细体”
        const mixedNormalBlocks = new Set<string>()
        if (c.target === false && (RUN_IN.has(c.of) || c.of === '关键词')) {
          const byBlock = new Map<string, LLine[]>()
          for (const l of lines) {
            if (!l.block) continue
            const arr = byBlock.get(l.block) ?? []
            arr.push(l)
            byBlock.set(l.block, arr)
          }
          for (const [bid, bls] of byBlock) {
            let totalInk = 0
            let normalInk = 0
            for (const l of bls) {
              for (const r of l.line.runs) {
                if (r.space) continue
                const n = r.text.replace(/\s+/g, '').length
                if (!n) continue
                totalInk += n
                if (!r.bold) normalInk += n
              }
            }
            if (totalInk > 0 && normalInk >= totalInk * 0.5) mixedNormalBlocks.add(bid)
          }
        }
        const filtered = lines.filter((l) => {
          if (explicitTocLevels && l.level !== undefined && explicitTocLevels.has(l.level as 1 | 2 | 3 | 4)) return false
          if (c.target === false && l.bold && l.block && mixedNormalBlocks.has(l.block)) return false
          if (c.target === false && c.of === '关键词' && /^[【[]?关\s*键\s*[词字][】\]]?\s*[:：]?$|^[【[]?key\s*-?\s*words?[】\]]?\s*[:：]?$/i.test(l.text.trim())) return false
          return true
        })
        const samples = filtered.map((l) => ({ value: l.bold, dev: l.bold === c.target ? 0 : 1, ok: l.bold === c.target, where: { page: l.page, y: l.baseline } }))
        return { samples, ...(samples.length ? (skipped ? { why: skipped } : {}) : { why: skipped ?? none(c.of) }) }
      }
      case 'align':
        return this.align(c.of, c.target, undefined, level)
      case 'indent': {
        // 首行减同一页上第一行续行（以开引号、括号开头的行不拿来比：标点可能挤压）
        // 参考文献的序号是半角方括号，不会被挤压，照量（悬挂缩进的目标是负数：首行比续行靠左）
        const open = c.of === '参考文献' ? OPEN_PUNCT_CJK : OPEN_PUNCT
        const samples: Sample[] = []
        for (const [, ls] of this.blocks) {
          const a = ls[0]!
          if (a.part !== c.of || open.test(a.text) || LIST_MARK.test(a.text)) continue
          const b = ls.slice(1).find((l) => l.page === a.page && !open.test(l.text) && !LIST_MARK.test(l.text))
          if (!b) continue
          samples.push(num(a.x0 - b.x0, c.target, c.tol, { page: a.page, y: a.baseline, x: a.x0 }))
        }
        return { samples, ...(samples.length ? {} : { why: `没有首行和第二行在同一页的“${c.of}”段落` }) }
      }
      case 'inset': {
        // 每一块首行左端到版心左边界
        const samples: Sample[] = []
        for (const [, ls] of this.blocks) {
          const a = ls[0]!
          if (a.part !== c.of || (level !== undefined && a.level !== level)) continue
          samples.push(num(a.x0 - this.g.left, c.target, c.tol, { page: a.page, y: a.baseline, x: a.x0 }))
        }
        return { samples, ...(samples.length ? {} : { why: none(c.of) }) }
      }
      case 'rule':
        return this.rule(c.of, c.target, c.tol)
      case 'rule-thickness':
        return this.shortRule(c.of, 'thickness', c.target, c.tol, level)
      case 'rule-length':
        return this.shortRule(c.of, 'length', c.target, c.tol)
      case 'formula-right':
        return this.formulaRight(c.target, c.tol)
      case 'starts-page': {
        const samples: Sample[] = []
        const titled = TITLED[c.of]
        if (titled) {
          for (const p of this.lab.pages) {
            const els = this.seq.get(p.page) ?? []
            const titleEl = els.find((el) => el.kind === 'line' && el.l.title === titled)
            if (titleEl?.kind !== 'line') continue
            const first = els[0]
            const atTop = first?.kind === 'line' && first.l === titleEl.l
            const odd = p.page % 2 === 1
            const ok = atTop && (c.target === 'any' || odd)
            samples.push({ value: !atTop ? '不在页首' : odd ? 'odd' : 'even', dev: ok ? 0 : 1, ok, where: { page: p.page, y: titleEl.l.baseline } })
          }
          return { samples, ...(samples.length ? {} : { why: none(c.of) }) }
        }
        for (const [, ls] of this.blocks) {
          const a = ls[0]!
          if (a.part !== c.of) continue
          const first = this.seq.get(a.page)?.[0]
          const atTop = first?.kind === 'line' && first.l === a
          const odd = a.page % 2 === 1
          const ok = atTop && (c.target === 'any' || odd)
          samples.push({ value: !atTop ? '不在页首' : odd ? 'odd' : 'even', dev: ok ? 0 : 1, ok, where: { page: a.page, y: a.baseline } })
        }
        return { samples, ...(samples.length ? {} : { why: none(c.of) }) }
      }
      case 'text': {
        const samples: Sample[] = []
        const re = new RegExp(c.pattern)
        if (c.of === '引用标注') {
          for (const p of this.lab.pages)
            for (const l of p.lines) {
              if (!l.part || !CITE_HOSTS.has(l.part)) continue
              for (const cite of citations(l)) {
                const ok = re.test(cite.text)
                samples.push({ value: ok, dev: ok ? 0 : 1, ok, where: { page: l.page, y: l.baseline, x: cite.x0 } })
              }
            }
          return { samples, ...(samples.length ? {} : { why: '这份 PDF 里没有认出上标的引用标注' }) }
        }
        let skipped = 0
        for (const [, ls] of this.blocks) {
          const a = ls[0]!
          if (a.part !== c.of) continue
          if ((c.of === '一级标题' && isUnnumberedTitle(a.raw)) || (HEADING_PARTS.has(c.of) && !isNumberedHeading(a.raw))) {
            skipped++
            continue
          }
          const raw = a.raw.replace(/\s+/g, ' ').trim()
          const ok = re.test(raw) || re.test(a.text)
          samples.push({ value: ok, dev: ok ? 0 : 1, ok, where: { page: a.page, y: a.baseline, x: a.x0 } })
        }
        const why = skipped ? `不编号的标题（${c.of === '一级标题' ? '摘要、目录、参考文献等' : '小标题'}）${skipped} 处不查编号` : undefined
        return { samples, ...(why ? { why } : samples.length ? {} : { why: none(c.of) }) }
      }
      case 'order':
        return this.orderMeasure(c)
      case 'separator':
        return this.separatorMeasure(c)
    }
  }

  /**
   * 一页上段落折行处的上下两行（同一部位、紧挨着）：上一行是折行前的满行，下一行是续行。有对照表时要同一块；
   * 认法：从下一行的左端到上一行的右端正好是一个版心宽（差不到一个字）。只比宽度、不比位置，
   * 整页版心挪了位的页照样认得出折行，量出来是不过（不会当成“定不了版心”跳过）。
   */
  private wrappedPairs(page: number, part: string): [LLine, LLine][] {
    const out: [LLine, LLine][] = []
    const els = this.seq.get(page) ?? []
    for (let k = 1; k < els.length; k++) {
      const a = els[k - 1]!
      const b = els[k]!
      if (a.kind !== 'line' || b.kind !== 'line' || a.l.part !== part || b.l.part !== part) continue
      if (this.hasMap && a.l.block !== b.l.block) continue
      if (b.l.baseline - a.l.baseline > 2 * Math.max(a.l.size, this.g.bodyPitch)) continue
      if (a.l.x1 - b.l.x0 >= this.g.right - this.g.left - Math.max(a.l.size, b.l.size)) out.push([a.l, b.l])
    }
    return out
  }

  /** 同一页上紧挨着的两行（中间没有别的行或图）。 */
  private adjacent(fn: (a: LLine, b: LLine) => void) {
    for (const els of this.seq.values())
      for (let k = 1; k < els.length; k++) {
        const a = els[k - 1]!
        const b = els[k]!
        if (a.kind === 'line' && b.kind === 'line') fn(a.l, b.l)
      }
  }

  /** 表内行距：同一张表（中间没有别的行、图）里同一栏上下相邻两行，中间没有横线。 */
  private tablePitch(target: number, tol: number): { samples: Sample[]; why?: string } {
    const samples: Sample[] = []
    const ink = (l: LLine) => l.line.runs.filter((r) => !r.space && r.text.trim())
    const overlap = (a: LLine, b: LLine) =>
      ink(a).some((ra) => ink(b).some((rb) => Math.min(ra.x1, rb.x1) - Math.max(ra.x0, rb.x0) > 0.5 * Math.min(ra.x1 - ra.x0, rb.x1 - rb.x0)))
    for (const p of this.lab.pages) {
      let table: LLine[] = []
      for (const e of this.seq.get(p.page) ?? []) {
        if (e.kind !== 'line' || e.l.part !== '表内文字') {
          table = []
          continue
        }
        const b = e.l
        const a = [...table].reverse().find((x) => overlap(x, b))
        table.push(b)
        if (!a) continue
        const x0 = Math.max(a.x0, b.x0)
        const x1 = Math.min(a.x1, b.x1)
        if (p.rules.some((r) => r.top > a.baseline && r.top < b.baseline && r.x0 < x1 && r.x1 > x0)) continue
        // 隔了一格空格子（两行以上的距离）不是行距
        if (b.baseline - a.baseline > 2.2 * Math.max(a.size, b.size)) continue
        samples.push(num(b.baseline - a.baseline, target, tol, { page: p.page, y: b.baseline }))
      }
    }
    return { samples, ...(samples.length ? {} : { why: '没有同一栏里上下相邻、中间没有横线的两行“表内文字”' }) }
  }

  private lastBaselineOf(target: number, tol: number, part: string): { samples: Sample[]; why?: string } {
    const samples: Sample[] = []
    for (const p of this.lab.pages) {
      const ls = p.lines.filter((l) => l.part === part && !l.furniture).sort((a, b) => a.baseline - b.baseline)
      if (ls.length) {
        // 一页有多条脚注时只量页面最下面那一条脚注的最后一行。
        const last = ls.at(-1)!
        samples.push(num(last.baseline, target, tol, { page: p.page, y: last.baseline }))
      }
    }
    return { samples, ...(samples.length ? {} : { why: `这份 PDF 里没有认出“${part}”` }) }
  }

  private formulaRows(): LLine[] {
    const rows: LLine[] = []
    for (const p of this.lab.pages) {
      const groups = new Map<string, LLine[]>()
      for (const l of p.lines) {
        if (l.part !== '公式' || l.furniture) continue
        const key = l.inside ?? `line:${l.page}:${l.baseline}:${l.x0}`
        ;(groups.get(key) ?? groups.set(key, []).get(key)!).push(l)
      }
      for (const ls of groups.values()) {
        const number = ls.find((l) => /[（(]\s*\d/.test(l.text) || /\d\s*[）)]/.test(l.text))
        rows.push(number ?? ls.reduce((a, b) => (b.baseline > a.baseline ? b : a)))
      }
    }
    return rows.sort((a, b) => a.page - b.page || a.baseline - b.baseline)
  }

  private formulaGap(from: string, to: string, target: number, tol: number): { samples: Sample[]; why?: string } {
    const samples: Sample[] = []
    for (const p of this.lab.pages) {
      const formulas = this.formulaRows().filter((l) => l.page === p.page)
      if (!formulas.length) continue
      const regular = p.lines.filter((l) => !l.furniture && l.part !== '公式' && !l.inside).sort((a, b) => a.baseline - b.baseline)
      const all = [...regular, ...formulas].sort((a, b) => a.baseline - b.baseline)
      if (from === '公式' && to === '公式') {
        for (let i = 1; i < formulas.length; i++) samples.push(num(formulas[i]!.baseline - formulas[i - 1]!.baseline, target, tol, { page: p.page, y: formulas[i]!.baseline }))
      } else if (from === '正文' && to === '公式') {
        for (const f of formulas) {
          const i = all.indexOf(f)
          const b = i > 0 ? all[i - 1] : undefined
          if (b?.part === from) samples.push(num(f.baseline - b.baseline, target, tol, { page: p.page, y: f.baseline }))
        }
      } else if (from === '公式' && to === '正文') {
        for (const f of formulas) {
          const i = all.indexOf(f)
          const b = i >= 0 ? all[i + 1] : undefined
          if (b?.part === to) samples.push(num(b.baseline - f.baseline, target, tol, { page: p.page, y: b.baseline }))
        }
      }
    }
    return { samples, ...(samples.length ? {} : { why: '没有认出带编号的独立公式及其相邻正文' }) }
  }

  private formulaRight(target: number, tol: number): { samples: Sample[]; why?: string } {
    const samples: Sample[] = []
    for (const l of this.lab.pages.flatMap((p) => p.lines).filter((l) => l.part === '公式' && /[（(]\s*\d/.test(l.text))) {
      const p = this.lab.pages.find((x) => x.page === l.page)!
      samples.push(num(p.width - l.x1, target, tol, { page: l.page, y: l.baseline, x: l.x1 }))
    }
    return { samples, ...(samples.length ? {} : { why: '没有认出带括号编号的独立公式' }) }
  }

  /** level：表格的线，1 顶线、2 栏目线、3 底线；不给是表体中间的分隔线。 */
  private shortRule(part: string, what: 'thickness' | 'length', target: number, tol: number, level?: number): { samples: Sample[]; why?: string } {
    const samples: Sample[] = []
    const width = this.g.right - this.g.left
    const long = (r: Rule) => r.x1 - r.x0 >= 0.6 * width
    // 页眉线：有页眉字的页上，页眉下面第一条长线（同 rule 量法）
    const headerRuleOf = (p: PageInfo, rules: readonly Rule[]): Rule | undefined => {
      const heads = p.lines.filter((l) => l.part === '页眉')
      if (!heads.length) return undefined
      const hb = Math.max(...heads.map((l) => l.baseline))
      return rules.filter((r) => r.top > hb - 2 && r.top < hb + 15 && long(r)).sort((a, b) => a.top - b.top)[0]
    }
    // 页眉线的高度：有的页只有页眉线没有页眉字（奇偶页页眉不同、某些页页眉留空），按别的页上页眉线的高度认
    const headerYs = part === '表格' && level !== undefined ? this.lab.pages.flatMap((p) => headerRuleOf(p, joinRules(p.rules))?.top ?? []) : []
    for (const p of this.lab.pages) {
      const lines = p.lines.filter((l) => l.part === part && !l.furniture).sort((a, b) => a.baseline - b.baseline)
      if (part === '脚注') {
        if (!lines.length) continue
        const first = lines[0]!
        const r = p.rules.filter((x) => x.top < first.baseline && first.baseline - x.top < 50 && x.x0 <= this.g.left + 2 && x.x1 - x.x0 < 0.6 * width).sort((a, b) => b.top - a.top)[0]
        if (!r) continue
        const v = what === 'thickness' ? r.thickness : r.x1 - r.x0
        samples.push(num(v, target, tol, { page: p.page, y: r.top, x: r.x0 }))
        continue
      }
      if (part !== '表格') continue
      const joined = joinRules(p.rules)
      if (level !== undefined) {
        // 三线表的线（level 1 顶线、2 栏目线、3 底线）：按这一页上连着的表内文字分表（中间夹了别的行就是另一张表）。
        // 页眉线不算：跨页的表接在页首时，表的顶线会紧贴在页眉线下面（这一页没有页眉字时按别的页上页眉线的高度认）
        const headerRule = headerRuleOf(p, joined)
        const tableLines = joined.filter((r) => r !== headerRule && !(long(r) && headerYs.some((y) => Math.abs(r.top - y) < 0.3)))
        for (const rows of this.tableRuns(p.page)) {
          const t = tableRules(rows, tableLines)
          const r = level === 1 ? t.top : level === 2 ? t.mid : level === 3 ? t.bottom : undefined
          if (r) samples.push(num(what === 'thickness' ? r.thickness : r.x1 - r.x0, target, tol, { page: p.page, y: r.top, x: r.x0 }))
        }
        continue
      }
      // 表体中间的分隔线：上下都是同一张表的表内文字的横线，去掉每一段里最上面那条（表头下的栏目线）。
      // 同一页上两张表时，前一张的底线、后一张的顶线上下也有表内文字，但不是同一张表的，不算。
      const tables = new Map<string, LLine[]>()
      for (const l of p.lines) if (l.part === '表内文字' && l.block) (tables.get(l.block) ?? tables.set(l.block, []).get(l.block)!).push(l)
      for (const rows of tables.values()) {
        const across = (r: Rule, side: 1 | -1) => rows.some((l) => side * (l.baseline - r.top) > 0 && l.x1 > r.x0 && l.x0 < r.x1)
        const inside = joined.filter((r) => across(r, -1) && across(r, 1)).sort((a, b) => a.top - b.top)
        for (const r of inside.slice(1)) {
          const v = what === 'thickness' ? r.thickness : r.x1 - r.x0
          samples.push(num(v, target, tol, { page: p.page, y: r.top, x: r.x0 }))
        }
      }
    }
    const which = part === '表格' && level !== undefined ? ['', '顶线', '栏目线', '底线'][level] : ''
    return { samples, ...(samples.length ? {} : { why: `没有认出“${part}”里的目标横线${which ? `（${which}）` : ''}` }) }
  }

  /** 一页上连着的几行表内文字（中间没有别的行、图）：一段一张表。 */
  private tableRuns(page: number): LLine[][] {
    const out: LLine[][] = []
    let cur: LLine[] = []
    for (const e of this.seq.get(page) ?? []) {
      if (e.kind === 'line' && e.l.part === '表内文字') cur.push(e.l)
      else if (cur.length) {
        out.push(cur)
        cur = []
      }
    }
    if (cur.length) out.push(cur)
    return out
  }

  /**
   * 这一部分的标题在档案里有没有单独写这一属性：部位是这一部分、slot 为 title 的项，
   * 或者量法写了 title（只量这一部分的标题）的项。
   */
  private ownTitle(kind: SectionKind, prop: PropName): boolean {
    const part = TITLE_OWNER[kind]
    return !!part && this.profile.items.some((it) => it.part === part && it.prop === prop && (it.slot === 'title' || (!!it.check && 'title' in it.check && it.check.title === true)))
  }

  /** 章标题的字体、字号、粗细：摘要、目录这类标题在档案里另写了这一属性的，不算进章标题，按各自那一条查。 */
  private ownTitled(lines: LLine[], part: string, prop: PropName): { lines: LLine[]; skipped?: string } {
    if (part !== '一级标题') return { lines }
    const kept = lines.filter((l) => !(l.title && this.ownTitle(l.title, prop)))
    const n = lines.length - kept.length
    return n ? { lines: kept, skipped: `摘要、目录这类标题 ${n} 行按各自部分的标题项查，这里不查` } : { lines }
  }

  /**
   * 每一行偏差最大的一段字的字号（脚注只看不小于目标四分之三的字，序号除外）。
   * 正文、摘要、附录里平排的引用标注（“[1]”“[3,4]”这样带方括号的编号，字号由“引用标注/字号”管）不算这一部位的字号：
   * 档案写引用标注平排、小五号时，上标认不出来，以前这几段 9 磅的编号被当成正文字号报不符（P14，A1 盲审：8 所的正文字号都是这样误报）。
   */
  private sizeSamples(lines: readonly LLine[], c: { of: PartName; target: number; tol: number }): Sample[] {
    const samples: Sample[] = []
    const host = CITE_SIZE_HOSTS.has(c.of)
    for (const l of lines) {
      const runs = inkRuns(l).filter((r) => (c.of !== '脚注' || r.size >= 0.75 * c.target) && !(host && INLINE_CITE.test(r.text.replace(/\s+/g, ''))))
      if (!runs.length) continue
      const r = runs.reduce((a, b) => (Math.abs(b.size - c.target) > Math.abs(a.size - c.target) ? b : a))
      samples.push(num(r.size, c.target, c.tol, { page: l.page, y: l.baseline, x: r.x0 }))
    }
    return samples
  }

  /** 部分的标题行（摘要、目录、参考文献、致谢、附录、成果清单的标题）：量法写了 title 的项。 */
  private titleMeasure(c: Check): { samples: Sample[]; why?: string } | string {
    if (!('of' in c) || !TITLE_PARTS.has(c.of)) return `“${'of' in c ? c.of : ''}”没有自己的标题，不量`
    const kind = c.of as SectionKind
    const lines = this.lab.pages.flatMap((p) => p.lines.filter((l) => l.title === kind && !l.furniture))
    const none = `这份 PDF 里没有认出“${c.of}”的标题`
    const samples: Sample[] = []
    switch (c.metric) {
      case 'position':
        // 标题排在页首时标题首行的基线
        for (const p of this.lab.pages) {
          const first = this.seq.get(p.page)?.[0]
          if (first?.kind === 'line' && first.l.title === kind) samples.push(num(first.l.baseline, c.target, c.tol, { page: p.page, y: first.l.baseline }))
        }
        return { samples, ...(samples.length ? {} : { why: lines.length ? `“${c.of}”的标题都不在页首` : none }) }
      case 'font':
        samples.push(...fontSamples(lines, c, false))
        return { samples, ...(samples.length ? {} : { why: lines.length ? `“${c.of}”的标题里没有${c.script === 'cjk' ? '汉字' : '西文或数字'}` : none }) }
      case 'font-size':
        samples.push(...this.sizeSamples(lines, c))
        return { samples, ...(samples.length ? {} : { why: none }) }
      case 'bold':
        for (const l of lines) samples.push({ value: l.bold, dev: l.bold === c.target ? 0 : 1, ok: l.bold === c.target, where: { page: l.page, y: l.baseline } })
        return { samples, ...(samples.length ? {} : { why: none }) }
      case 'align': {
        const r = this.align(c.of, c.target, (ls) => ls[0]!.title === kind)
        return r.samples.length ? r : { samples: [], why: none }
      }
      case 'pitch': {
        for (const p of this.lab.pages) {
          const tls = p.lines.filter((l) => l.title === kind && !l.furniture).sort((a, b) => a.baseline - b.baseline)
          for (let i = 1; i < tls.length; i++) {
            const a = tls[i - 1]!
            const b = tls[i]!
            if (this.hasMap && a.block !== b.block) continue
            if (b.baseline - a.baseline > 3 * Math.max(a.size, c.target)) continue
            samples.push(num(b.baseline - a.baseline, c.target, c.tol, { page: b.page, y: b.baseline }))
          }
        }
        return { samples, ...(samples.length ? {} : { why: lines.length ? `“${c.of}”的标题只有一行，没有多行行距可量` : none }) }
      }
      default:
        return `“${c.metric}”这种量法不分标题，不量`
    }
  }

  /** 档案有没有另写这一部位条目之间的段前段后（有就不把条目之间的距离当行距）。 */
  private hasGapItem(part: PartName, level?: number): boolean {
    return this.profile.items.some(
      (it) => (it.prop === '段前' || it.prop === '段后') && it.pair?.from === part && it.pair?.to === part && (it.level === undefined || it.level === level),
    )
  }

  /** 整页都是这一部位、下一页也从这一部位开始（分页落在这一部位中间）的页。 */
  private fullPages(part: string): { page: number; lines: LLine[] }[] {
    const out: { page: number; lines: LLine[] }[] = []
    for (const p of this.lab.pages) {
      const els = this.seq.get(p.page) ?? []
      if (!els.length || !els.every((e) => e.kind === 'line' && e.l.part === part)) continue
      const next = this.seq.get(p.page + 1)?.[0]
      if (next?.kind === 'line' && next.l.part === part) out.push({ page: p.page, lines: els.map((e) => (e as { l: LLine }).l) })
    }
    return out
  }

  /** 对齐。pick 给了就只量它挑的块（部分的标题），不给量这一部位的块；level 给了只量该级条目（如目录一级）。 */
  private align(part: string, target: string, pick?: (ls: LLine[]) => boolean, level?: number): { samples: Sample[]; why?: string } {
    const g = this.g
    const samples: Sample[] = []
    const isTocPart = part === '目录' || part === '英文目录'
    const tocIndentOf = (lv?: number): number => {
      if (!isTocPart || lv === undefined) return 0
      const indentIt = findItem(this.profile, part as PartName, '首行缩进', { level: lv }) ?? findItem(this.profile, '目录', '首行缩进', { level: lv })
      const sizeIt = findItem(this.profile, part as PartName, '字号', { level: lv }) ?? findItem(this.profile, '目录', '字号', { level: lv })
      const size = sizeIt ? itemSizePt(sizeIt) : undefined
      return indentIt && size !== undefined ? (itemIndentPt(indentIt, size) ?? 0) : indentIt ? (itemPt(indentIt) ?? 0) : 0
    }
    const maxRunGap = (l: LLine): number => {
      const ink = l.line.runs.filter((r) => !r.space && r.text.trim()).sort((a, b) => a.x0 - b.x0)
      let m = 0
      for (let k = 1; k < ink.length; k++) m = Math.max(m, ink[k]!.x0 - ink[k - 1]!.x1)
      return m
    }
    const detect = (l: LLine, split: boolean): string => {
      const touchL = Math.abs(l.x0 - g.left) <= ALIGN_TOL
      const touchR = Math.abs(l.x1 - g.right) <= ALIGN_TOL
      if (split) return touchL && touchR ? 'left-right' : 'split'
      if (touchL && touchR) return 'justify'
      if (Math.abs((l.x0 + l.x1) / 2 - g.center) <= ALIGN_TOL) return 'center'
      if (touchL) return 'left'
      if (touchR) return 'right'
      return 'none'
    }
    let pnExpected: Map<number, string> | undefined
    if (!pick && part === '页码') {
      try {
        const pn = resolveFurniture(this.profile).furniture.pagenum
        if (pn && (pn.alignOdd || pn.alignEven)) {
          pnExpected = new Map<number, string>()
          const parseRoman = (raw: string): number | undefined => {
            const norm = raw
              .replace(/[Ⅰ-Ⅻ]/g, (ch) => ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'][ch.charCodeAt(0) - 0x2160]!)
              .replace(/[ⅰ-ⅻ]/g, (ch) => ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'][ch.charCodeAt(0) - 0x2170]!)
              .toUpperCase()
            if (!/^[IVXLCDM]+$/.test(norm)) return undefined
            const V: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 }
            let total = 0
            for (let i = 0; i < norm.length; i++) {
              const cur = V[norm[i]!]!
              const nxt = V[norm[i + 1] ?? ''] ?? 0
              total += cur < nxt ? -cur : cur
            }
            return total > 0 ? total : undefined
          }
          const firstMainPage = this.lab.pages.find((p) =>
            p.lines.some((l) => !l.furniture && (l.part === '正文' || l.part === '参考文献' || l.part === '附录' || (l.part === '一级标题' && !l.title))),
          )?.page
          let frontSeq = 0
          let mainSeq = 0
          for (const p of this.lab.pages) {
            const pl = p.lines.find((l) => l.part === '页码')
            if (!pl) continue
            const raw = pl.text.replace(/^[\s\-—–~～·•PagePAGE第页]+|[\s\-—–~～·•页]+$/g, '').trim()
            const roman = parseRoman(raw)
            const arabic = /^\d+$/.test(raw) ? Number(raw) : undefined
            const group: PageGroup = roman !== undefined || (arabic === undefined && firstMainPage !== undefined && p.page < firstMainPage) ? 'front' : 'main'
            const seq = group === 'front' ? (roman ?? ++frontSeq) : (arabic ?? ++mainSeq)
            if (group === 'front') frontSeq = seq
            else mainSeq = seq
            pnExpected.set(p.page, numberAlign(pn, seq, group))
          }
        }
      } catch {
        /* 局部残缺档案沿用单一 target */
      }
    }
    for (const [, ls] of this.blocks) {
      if (pick ? !pick(ls) : ls[0]!.part !== part) continue
      if (!pick && level !== undefined && ls[0]!.level !== level) continue
      // 不编号的标题（目次、摘要……）的对齐档案另写了的（slot 为 title），不算进章标题的对齐
      if (!pick && part === '一级标题' && ls[0]!.title && this.ownTitle(ls[0]!.title, '对齐')) continue
      ls.forEach((l, i) => {
        const lineTarget = pnExpected?.get(l.page) ?? target
        const gap = maxRunGap(l)
        // 同一行中间空出 3 个字以上（如左右分栏的页眉、带大空白的行）不是居中也不是普通两端对齐（H1：以前报 target=center, measured=justify 却判 pass）
        const split = gap > 3 * l.size
        const expectedLeft = g.left + (isTocPart ? tocIndentOf(l.level) : 0)
        let off: number
        if (lineTarget === 'center') off = (l.x0 + l.x1) / 2 - g.center
        else if (lineTarget === 'left') off = l.x0 - expectedLeft
        else if (lineTarget === 'right') off = l.x1 - g.right
        else {
          if (i === ls.length - 1) return // 两端对齐：段落末行不量
          if (this.lab.labeling === 'agent') {
            const next = ls[i + 1]!
            const rightGap = g.right - l.x1
            const hangingPart = part === '参考文献' || part === '目录' || part === '英文目录' || part === '列表' || part === '脚注'
            const nextPageShort = next.page !== l.page && rightGap > 2 * l.size
            const nextIndented =
              next.page === l.page &&
              !hangingPart &&
              next.x0 - g.left >= 1.4 * next.size &&
              (Math.abs(l.x0 - g.left) <= 1.2 * l.size || next.x0 - l.x0 >= 1.2 * l.size)
            const paraGap = next.page === l.page && next.baseline - l.baseline > 1.35 * Math.max(this.g.bodyPitch, l.size * 1.3)
            const veryShort = rightGap > 3 * l.size
            if (nextPageShort || nextIndented || paraGap || veryShort) return
          }
          off = l.x1 - g.right
          // 行末标点溢出边界（Word 中文版式的默认设置）：标点整个落在版心右边界之外，不超过一个字宽
          if (off > ALIGN_TOL && CLOSE_PUNCT.test(l.text) && off <= hangingWidth(l) + ALIGN_TOL) off = 0
        }
        // 连续满行的居中标题两端都顶着版心，也算居中；分栏断开的行不算
        const full = !split && Math.abs(l.x0 - g.left) <= ALIGN_TOL && Math.abs(l.x1 - g.right) <= ALIGN_TOL
        const ok = split && (lineTarget === 'center' || lineTarget === 'justify') ? false : Math.abs(off) <= ALIGN_TOL || (lineTarget === 'center' && full)
        const dev = split && (lineTarget === 'center' || lineTarget === 'justify') ? Math.max(Math.abs(off), r3(gap)) : Math.abs(off)
        samples.push({ value: ok ? target : detect(l, split), dev, ok, where: { page: l.page, y: l.baseline, x: l.x0 }, components: { offset: { target: 0, measured: r3(off) } } })
      })
    }
    return { samples, ...(samples.length ? {} : { why: `这份 PDF 里没有认出“${part}”` }) }
  }

  private rule(part: string, t: { top: number; thickness: number; overhang: number; even?: number }, tol: number): { samples: Sample[]; why?: string } {
    const g = this.g
    const samples: Sample[] = []
    for (const p of this.lab.pages as PageInfo[]) {
      const heads = p.lines.filter((l) => l.part === part)
      if (!heads.length) continue
      const hb = Math.max(...heads.map((l) => l.baseline))
      const rs = p.rules
        .filter((r) => r.top > hb - 0.5 && r.top < hb + 15 && r.x0 >= 25 && p.width - r.x1 >= 25 && r.x1 - r.x0 >= 0.6 * (g.right - g.left))
        .sort((a, b) => a.top - b.top)
      const r = rs[0]
      if (!r) {
        samples.push({ value: '没有横线', dev: Infinity, ok: false, where: { page: p.page, y: hb } })
        continue
      }
      const oL = g.left - r.x0
      const oR = r.x1 - g.right
      const thick = p.page % 2 === 0 && t.even !== undefined ? t.even : t.thickness
      const devs = [Math.abs(r.top - t.top), Math.abs(r.thickness - thick), Math.abs(oL - t.overhang), Math.abs(oR - t.overhang)]
      const dev = Math.max(...devs)
      samples.push({
        value: `上沿 ${r3(r.top)}，粗 ${r3(r.thickness)}，左宽出 ${r3(oL)}，右宽出 ${r3(oR)}`,
        dev,
        ok: dev <= tol + EPS,
        where: { page: p.page, y: r3(r.top), x: r3(r.x0) },
        components: {
          top: { target: t.top, measured: r3(r.top) },
          thickness: { target: thick, measured: r3(r.thickness) },
          overhangLeft: { target: t.overhang, measured: r3(oL) },
          overhangRight: { target: t.overhang, measured: r3(oR) },
        },
      })
    }
    return { samples, ...(samples.length ? {} : { why: `这份 PDF 里没有认出“${part}”` }) }
  }

  /** 图表附属部位与主体/同伴部位的同页上下顺序实测。 */
  private orderMeasure(c: Extract<Check, { metric: 'order' }>): { samples: Sample[]; why?: string } {
    const anchorLabel = c.anchor === '表内文字' ? '表' : c.anchor
    type PageBlock = {
      kind: 'line' | 'image'
      part: PartName
      block?: string
      topY: number
      bottomY: number
      reportY: number
    }

    const allowedBetween = (of: PartName, anchor: PartName): ReadonlySet<PartName> => {
      if (of === '图注' && anchor === '图题') return new Set<PartName>(['图注'])
      if (of === '图题' && anchor === '图') return new Set<PartName>(['图注'])
      if (of === '图注' && anchor === '图') return new Set<PartName>(['图注', '图题'])
      if (of === '表题' && anchor === '表内文字') return new Set<PartName>(['表格', '表注'])
      if (of === '表注' && anchor === '表内文字') return new Set<PartName>(['表格', '表注', '表题'])
      return new Set<PartName>()
    }
    const allowed = allowedBetween(c.of, c.anchor)
    const maxDist = (c.of === '图注' && c.anchor === '图题' ? 4 : 4.5) * this.g.bodyPitch
    const oneToOne = (c.of === '表题' && c.anchor === '表内文字') || (c.of === '图题' && c.anchor === '图')

    const samples: Sample[] = []
    let seenOf = false

    for (const p of this.lab.pages) {
      const els = this.seq.get(p.page) ?? []
      const blocks: PageBlock[] = []
      for (const e of els) {
        if (e.kind === 'image') {
          blocks.push({
            kind: 'image',
            part: e.im.part,
            block: e.im.id,
            topY: e.im.top,
            bottomY: e.im.bottom,
            reportY: e.im.top,
          })
          continue
        }
        const l = e.l
        const part: PartName = l.part ?? '其他'
        if (part === c.of) seenOf = true
        const prev = blocks.at(-1)
        const mergeTable =
          prev?.kind === 'line' &&
          prev.part === '表内文字' &&
          (part === '表内文字' || part === '表格') &&
          !(part === '表内文字' && prev.block && l.block && prev.block !== l.block && l.baseline - prev.bottomY > 2.5 * this.g.bodyPitch)
        const mergeTableUnitIntoNext =
          prev?.kind === 'line' &&
          prev.part === '表格' &&
          part === '表内文字' &&
          l.baseline - prev.bottomY <= 2.5 * this.g.bodyPitch
        const mergeSameBlock =
          prev?.kind === 'line' && prev.part === part && l.block !== undefined && prev.block === l.block
        if (mergeTable || mergeSameBlock) {
          prev!.bottomY = Math.max(prev!.bottomY, l.baseline)
        } else if (mergeTableUnitIntoNext) {
          prev!.part = '表内文字'
          if (l.block) prev!.block = l.block
          prev!.bottomY = Math.max(prev!.bottomY, l.baseline)
        } else {
          blocks.push({
            kind: 'line',
            part,
            ...(l.block ? { block: l.block } : {}),
            topY: l.baseline,
            bottomY: l.baseline,
            reportY: l.baseline,
          })
        }
      }

      const ofIndices: number[] = []
      const anchorIndices: number[] = []
      blocks.forEach((b, idx) => {
        if (b.part === c.of) {
          seenOf = true
          ofIndices.push(idx)
        } else if (b.part === c.anchor) {
          anchorIndices.push(idx)
        }
      })
      if (!ofIndices.length || !anchorIndices.length) continue

      const evalPair = (i: number, j: number): { actual: 'above' | 'below'; cost: number } | undefined => {
        const item = blocks[i]!
        const anc = blocks[j]!
        const lo = Math.min(i, j)
        const hi = Math.max(i, j)
        for (let k = lo + 1; k < hi; k++) {
          if (!allowed.has(blocks[k]!.part)) return undefined
        }
        let actual: 'above' | 'below'
        let rawGap: number
        if (item.bottomY <= anc.topY + 0.5) {
          actual = 'above'
          rawGap = Math.max(0, anc.topY - item.bottomY)
        } else if (item.topY >= anc.bottomY - 0.5) {
          actual = 'below'
          rawGap = Math.max(0, item.topY - anc.bottomY)
        } else {
          return undefined
        }
        if (rawGap > maxDist) return undefined
        // 中间若夹了同组紧邻附属项（如图与图题之间的图注），扣除附属项跨度衡量真实组内紧密度
        let innerSpan = 0
        if (hi - lo > 1) {
          const firstInner = blocks[lo + 1]!
          const lastInner = blocks[hi - 1]!
          innerSpan = Math.max(0, lastInner.bottomY - firstInner.topY) + 0.5 * this.g.bodyPitch
        }
        return { actual, cost: Math.max(0, rawGap - innerSpan) }
      }

      const recordSample = (item: PageBlock, actual: 'above' | 'below') => {
        const ok = actual === c.relation
        samples.push({
          value: actual === 'above' ? `在${anchorLabel}上方` : `在${anchorLabel}下方`,
          dev: ok ? 0 : 1,
          ok,
          where: { page: p.page, y: item.reportY },
        })
      }

      if (oneToOne) {
        // 保序一对一最大匹配（先最大化配对数，再最小化总距离代价），防止同页连续多图表串组
        const m = ofIndices.length
        const n = anchorIndices.length
        type State = { count: number; cost: number; pairs: [number, number, 'above' | 'below'][] }
        const better = (a: State, b: State) => a.count > b.count || (a.count === b.count && a.cost < b.cost - 1e-6)
        const dp: State[][] = Array.from({ length: m + 1 }, () =>
          Array.from({ length: n + 1 }, () => ({ count: 0, cost: 0, pairs: [] })),
        )
        for (let a = 0; a <= m; a++) {
          for (let b = 0; b <= n; b++) {
            const cur = dp[a]![b]!
            if (a < m && better(cur, dp[a + 1]![b]!)) dp[a + 1]![b] = cur
            if (b < n && better(cur, dp[a]![b + 1]!)) dp[a]![b + 1] = cur
            if (a < m && b < n) {
              const e = evalPair(ofIndices[a]!, anchorIndices[b]!)
              if (e) {
                const cand: State = {
                  count: cur.count + 1,
                  cost: cur.cost + e.cost,
                  pairs: [...cur.pairs, [ofIndices[a]!, anchorIndices[b]!, e.actual]],
                }
                if (better(cand, dp[a + 1]![b + 1]!)) dp[a + 1]![b + 1] = cand
              }
            }
          }
        }
        for (const [oi, , actual] of dp[m]![n]!.pairs) {
          recordSample(blocks[oi]!, actual)
        }
      } else {
        for (const oi of ofIndices) {
          let best: { actual: 'above' | 'below'; cost: number } | undefined
          for (const aj of anchorIndices) {
            const e = evalPair(oi, aj)
            if (e && (!best || e.cost < best.cost)) best = e
          }
          if (best) recordSample(blocks[oi]!, best.actual)
        }
      }
    }

    if (!samples.length) {
      if (!seenOf && !this.lines(c.of).length) return { samples: [], why: `这份 PDF 里没有认出“${c.of}”` }
      return { samples: [], why: `没有在同一页找到成对的“${c.of}”和“${anchorLabel}”` }
    }
    return { samples }
  }

  /**
   * 标题序号与题名之间的分隔空白（如“空一个汉字符” = 1em）：
   * 对带编号的标题首行，量序号片段末端的 x1 到题名首个非空片段 x0 的水平间距；
   * 若序号和题名合在同一个 PDF run 内、靠全角/半角空格分隔，则按空格字数换算宽度。
   */
  private separatorMeasure(c: { of: PartName; target: number; tol: number }): { samples: Sample[]; why?: string } {
    const samples: Sample[] = []
    const CAPTION_PREFIX = /^(?:图|表|Figure|Table|Fig\.?|Tab\.?)\s*[A-Z]?\s*\d+(?:[-.．]\d+)*/i
    const LABEL_PREFIX =
      c.of === '图题' || c.of === '表题'
        ? CAPTION_PREFIX
        : /^(第[一二三四五六七八九十百\d]+章|附录\s*[A-Z\d]|[A-Z]\.\d+(?:\.\d+)*|\d{1,2}(?:\.\d{1,2}){0,3}[.．、]?(?![\d年])|[一二三四五六七八九十百]+[、.．]|[（(][一二三四五六七八九十百\d]+[)）])/
    let unnumbered = 0
    for (const [, ls] of this.blocks) {
      const a = ls[0]!
      if (a.part !== c.of) continue
      const trimmed = a.raw.trimStart()
      const m = LABEL_PREFIX.exec(trimmed)
      if ((c.of === '一级标题' && isUnnumberedTitle(a.raw)) || !m || !trimmed.slice(m[0].length).trim()) {
        unnumbered++
        continue
      }
      const ink = a.line.runs.filter((r) => !r.space && r.text.trim()).sort((x, y) => x.x0 - y.x0)
      if (!ink.length) continue
      // 找到首个覆盖编号前缀的 run 边界
      let acc = ''
      let labelEndIdx = -1
      const wantLen = m[0].replace(/\s+/g, '').length
      for (let i = 0; i < ink.length; i++) {
        acc += ink[i]!.text.replace(/\s+/g, '')
        if (acc.length >= wantLen) {
          labelEndIdx = i
          break
        }
      }
      if (labelEndIdx < 0) continue
      if (acc.length === wantLen && labelEndIdx + 1 < ink.length) {
        const gap = Math.max(0, ink[labelEndIdx + 1]!.x0 - ink[labelEndIdx]!.x1)
        samples.push(num(gap, c.target, c.tol, { page: a.page, y: a.baseline, x: ink[labelEndIdx]!.x1 }))
      } else {
        // 编号和题名合并在同一个 PDF run 里时无法直接量两段边界间距：
        // 仅当有明确无空白粘连（ws.length === 0 且要求有空距）或全角空格可精确换算（且非外来单 run 估算）时计入样本，避免对外来 PDF 单 run 空格误判
        const afterLabel = a.raw.trimStart().slice(m[0].length)
        const ws = /^[\s\u3000]+/.exec(afterLabel)?.[0] ?? ''
        if (ws.length === 0) {
          samples.push(num(0, c.target, c.tol, { page: a.page, y: a.baseline, x: a.x0 }))
        } else if (this.hasMap) {
          const fullSpaces = (ws.match(/\u3000/g) ?? []).length
          const halfSpaces = ws.length - fullSpaces
          const est = fullSpaces * a.size + halfSpaces * a.size * 0.5
          samples.push(num(est, c.target, c.tol, { page: a.page, y: a.baseline, x: a.x0 }))
        }
      }
    }
    const why = !samples.length ? (unnumbered ? `本稿“${c.of}”均为不编号标题，无序号分隔可量` : `这份 PDF 里没有认出带编号的“${c.of}”`) : undefined
    return { samples, ...(why ? { why } : {}) }
  }
}

/** 同一高度、同样粗细、首尾相接的几段横线并成一条（浏览器给每个格子各画一段下框线）。 */
function joinRules(rules: readonly Rule[]): Rule[] {
  const out: Rule[] = []
  for (const r of [...rules].sort((a, b) => a.top - b.top || a.x0 - b.x0)) {
    const last = out.at(-1)
    if (last && Math.abs(last.top - r.top) < 0.01 && Math.abs(last.thickness - r.thickness) < 0.01 && r.x0 <= last.x1 + 0.5) last.x1 = Math.max(last.x1, r.x1)
    else out.push({ ...r })
  }
  return out
}

/**
 * 一张表（一页上连着的几行表内文字）的三线表的线。只看横跨这张表的线（和表里的字左右重叠过半）、
 * 上下在首行以上两个半字到末行以下一个半字之间的，从上往下排：
 *   顶线：第一条，上面没有这张表的字（上面混进了别的行，比如没认出来的单位行，就认不准，这张表的顶线、栏目线不量）；
 *   栏目线：认出了顶线时的第二条，上下都有这张表的字；
 *   底线：一共三条以上时的最后一条，下面没有这张表的字，离末行不到一个半字。跨页的表在没有底线的那一页上量不到底线（不算不过）。
 */
function tableRules(rows: readonly LLine[], rules: readonly Rule[]): { top?: Rule; mid?: Rule; bottom?: Rule } {
  const x0 = Math.min(...rows.map((l) => l.x0))
  const x1 = Math.max(...rows.map((l) => l.x1))
  const first = rows.reduce((a, b) => (b.baseline < a.baseline ? b : a))
  const last = rows.reduce((a, b) => (b.baseline > a.baseline ? b : a))
  const rs = rules
    .filter((r) => Math.min(r.x1, x1) - Math.max(r.x0, x0) >= 0.5 * (x1 - x0))
    .filter((r) => r.top > first.baseline - 2.5 * first.size && r.top < last.baseline + 1.5 * last.size)
    .sort((a, b) => a.top - b.top)
  if (!rs.length) return {}
  const above = (r: Rule) => rows.filter((l) => l.baseline < r.top)
  const below = (r: Rule) => rows.filter((l) => l.baseline > r.top)
  const out: { top?: Rule; mid?: Rule; bottom?: Rule } = {}
  const t = rs[0]!
  if (!above(t).length && below(t).length) out.top = t
  // 只有两条时分不清是“顶线 + 底线”还是“顶线 + 栏目线”（跨页的表在这一页没有底线，或表体的行没认全），底线不量
  const b = rs.at(-1)!
  if (rs.length >= 3 && !below(b).length && above(b).length) out.bottom = b
  const m = rs[1]
  if (out.top && m && above(m).length && below(m).length) out.mid = m
  return out
}

function targetOf(c: Check): number | string | boolean | undefined {
  switch (c.metric) {
    case 'rule':
      return `上沿 ${c.target.top}，粗 ${c.target.thickness}${c.target.even !== undefined ? `（偶数页 ${c.target.even}）` : ''}，左右各宽出 ${c.target.overhang}`
    case 'paper':
      return `${c.target.width} × ${c.target.height}`
    case 'text':
      return c.pattern
    case 'order': {
      const anchorLabel = c.anchor === '表内文字' ? '表' : c.anchor
      return `在${anchorLabel}${c.relation === 'above' ? '上方' : '下方'}`
    }
    case 'none':
      return undefined
    default:
      return c.target
  }
}

/** 行内公式的字：符号、数学字体，或不含汉字的斜体（公式里的变量）。它们不是这一部位的文字，不量字号、字体。 */
const MATH_FONT = /math|symbol|mtextra|euclid|stix|^cm(mi|sy|ex)\d|^lmmath/i
const isMath = (r: { font: string; text: string; italic?: boolean }) => MATH_FONT.test(r.font) || ((r.italic || /italic|oblique/i.test(r.font)) && !CJK.test(r.text))

/** 一行里看得见的字（上下标、空白、同基线的碎字、行内公式除外）。
 *  行内公式：数学字体、斜体变量，以及同一行里有公式时、字号和本行汉字不一样的西文（公式里的括号、运算符）。 */
function inkRuns(l: LLine) {
  const runs = l.line.runs.filter((r) => !r.space && !r.script && r.size >= 0.6 * l.line.size && r.text.trim())
  const hasMath = runs.some(isMath)
  const cjkSize = runs.find((r) => CJK.test(r.text))?.size
  return runs.filter((r) => !isMath(r) && !(hasMath && cjkSize !== undefined && !CJK.test(r.text) && Math.abs(r.size - cjkSize) > 0.05))
}

/** 每一段含汉字（cjk）或含字母数字（latin）的字是不是这种字体。skipBold：加粗的字（接排的小标题、引导语）不算。 */
function fontSamples(lines: readonly LLine[], c: { script: 'cjk' | 'latin'; target: string }, skipBold: boolean): Sample[] {
  const samples: Sample[] = []
  const re = c.script === 'cjk' ? CJK : LATIN
  for (const l of lines)
    for (const r of inkRuns(l)) {
      if (!re.test(r.text)) continue
      if (skipBold && r.bold) continue
      const ok = matchesFont(r.font, c.target)
      samples.push({ value: r.font, dev: ok ? 0 : 1, ok, where: { page: l.page, y: l.baseline, x: r.x0 } })
    }
  return samples
}

/** 一行里的上标引用：相邻的上标片段拼起来，只要由数字、括号、逗号、连接号组成的。 */
function citations(l: LLine): { text: string; x0: number; size: number }[] {
  const out: { text: string; x0: number; x1: number; size: number }[] = []
  const runs = l.line.runs
  runs.forEach((r, i) => {
    if (r.script !== 'super') return
    const last = out.at(-1)
    if (last && runs[i - 1]?.script === 'super' && r.x0 - last.x1 < 1) {
      last.text += r.text
      last.x1 = r.x1
      if (!r.space) last.size = Math.max(last.size, r.size)
    } else out.push({ text: r.text, x0: r.x0, x1: r.x1, size: r.space ? 0 : r.size })
  })
  return out
    .map((c) => ({ ...c, text: c.text.replace(/\s+/g, '') }))
    .filter((c) => /\d/.test(c.text) && /^[[［(（]?[\d,，\-–~～、]+[\]］)）]?$/.test(c.text))
    .filter((c) => {
      // 光秃秃的数字上标，紧跟在字母或数字后面的是乘方（m2、R2），不是引用
      if (/[[［(（\]］)）]/.test(c.text)) return true
      const before = runs.filter((r) => r.x1 <= c.x0 + 0.5 && !r.script && !r.space).at(-1)
      return !before || !/[A-Za-z0-9]$/.test(before.text)
    })
    .map(({ text, x0, size }) => ({ text, x0, size }))
}
