// 自查结果分三类给用户（P14 第 8 项）。用户的话：“我们大概有个 95% 左右，然后能诚实向用户标注剩下 5% 我们也排不出来，
// 需要用户复核也是 OK 的。但就是不能‘我们说排好了但实际上有问题’。”
//
// 第三次全跑有一所：规范“仿宋小四号，1.5 倍行距”拆成了排版器不认的位置（slot=body），排出来是通行做法的宋体，
// 自查拿通行做法的宋体当目标、记“通过”。A1 盲审 10 所 286 项里，这样“说通过、实际是错的”有 23 项，全是目标不出自规范的。
// 所以“通过”只给：目标出自规范或模板（范文），代码量过、对上，而且排版器真用了这一项。其余的：
// - 规范没写、按通行做法排的，单列一类，不叫“通过”；
// - 规范或模板有要求、但没量、排版器用不上、没对上、没拆出来、模板上量的数代码没法复核、这个部位没拆完的，一律“需要你复核”，逐项列说法和页码。

import type { CheckReport, FlowEntry, FormatItem, Profile } from './engine.ts'
import { areaOfPart, FRAME_MEASURED } from './formatting.ts'
import { partName } from './groups.ts'
import type { GroupId } from './groups.ts'
import { type DroppedItem, refHeadingOrLabelKind } from './normalize.ts'

export type HonestKind = 'pass' | 'default' | 'review'

/** “需要你复核”的一项：规范的说法、为什么要你看、在成品的哪几页。 */
export interface ReviewItem {
  id?: string
  part: string
  prop: string
  say: string
  why: string
  pages: number[]
  from: 'spec' | 'template' | 'sample' | 'user' | 'area'
  clause?: string
  quote?: string
}

/** 文档实际存在性快照（由 stages.ts 从 doc.json / coverState / map 推导；传入时启用文档存在性与降噪门控）。 */
export interface DocPresence {
  /** 封面排版模式：asIs 照原稿排时跳过 58 个表单封面子槽位默认值。 */
  coverHow?: 'form' | 'asIs' | 'meta'
  /** 成品是否包含带实质正文的声明页：false 时跳过 45 个声明子槽位默认值。 */
  hasDeclarationBody?: boolean
  /** 原稿实际包含的元素/部件集合（如 '图'、'表题'、'脚注'、'参考文献'、'中文摘要'、'英文摘要'、'四级标题' 等）。 */
  presentElements?: ReadonlySet<string> | readonly string[]
}

export interface Honest {
  /** 按规范或模板（范文）核对通过：目标出自规范或模板，代码量过、对上，排版器用了这一项。 */
  pass: number
  /** 规范没写、按通行做法排的（启用 docPresence 时仅计本文档实际生效项）。 */
  default: number
  /** 需要你复核的，逐项。 */
  review: ReviewItem[]
  passIds: string[]
  defaultIds: string[]
  /** 原稿未涉及的元素/部件及未生效默认槽位（绝不误算为 pass）。 */
  notApplicable?: ReviewItem[]
  /** 规范要求但原稿缺失的独立学位论文部件名称列表。 */
  omittedParts?: string[]
  /** 规范中的纯写作/内容/印刷体例参考（绝不误算为 pass，默认折叠供人工参考）。 */
  referenceNotes?: ReviewItem[]
  /** 未拆完或失败的格式部位 id（用于前端区分“未拆解兜底”与“规范未写”）。 */
  failedAreas?: string[]
  /** 三类各自的说明（交付说明里一句话）。 */
  line: string
}

export interface HonestInput {
  profile: Profile
  report?: CheckReport
  /** 这一版成品排版器、Word 导出用到的格式项；只帮我查没有排版，不给。 */
  use?: { typeset?: { ids: string[] } | null; word?: { ids: string[] } }
  /** 拆格式的记录：没拆出来的项、没拆完的部位、带 ref 的项复量结果。 */
  record?: { sample?: string; droppedItems?: DroppedItem[]; unprovidedAreas?: GroupId[]; remeasured?: { id: string; status: string; why?: string }[]; areas?: { id: GroupId; label: string; why?: string }[]; rejected?: { areas: GroupId[]; onlyRejected: GroupId[]; clauses: string[] } }
  /** 成品的对照表（哪个部位在哪几页）。 */
  map?: readonly FlowEntry[]
  /** 只帮我查：没有排版器这一层，只看量没量、对没对上。 */
  checkOnly?: boolean
  /** 后交的格式并进去、重排没收（或来不及重排）的项：成品没照它们排。 */
  notMerged?: { id: string; part: string; prop: string; say: string; why: string }[]
  /** 拆格式最后合并好的档案：规范、模板项在这里有、会话档案里没有的，成品没照它排（兜底，不管是哪一步漏的）。 */
  formatProfile?: readonly FormatItem[]
  /** 排版器生成的页面提醒（如页眉缺少论文题目、擦除了占位词）：有这类提醒的部位属性不能静默标成“核对通过”（P17a 第 13 项）。 */
  engineReview?: readonly { page?: number; where: string; what: string }[]
  /** 成品页表（用于准确识别前置后置部件是否真实生成及所在页码）。 */
  pageTable?: readonly { page: number; group?: string; kind?: string; blank?: boolean }[]
  /** 交付前核对检出的问题（其中 owner='source' 的原稿问题同步并入 review 清单供用户查看）。 */
  preflightIssues?: readonly { check: string; where?: 'pdf' | 'word'; what: string; page?: number; pages?: number[]; owner: 'typeset' | 'source' }[]
  /** 文档存在性快照：提供时启用告警降噪门控（把原稿不存在的元素/部件、纯写作体例与未启用槽位从主告警和通行做法计数中分流）。 */
  docPresence?: DocPresence
}

/** 章节/前置后置独立部件：若成品中完全未生成，绝不能说“排了”。 */
const SECTION_PARTS: ReadonlySet<string> = new Set([
  '封面', '题名页', '声明页', '书脊', '中文摘要', '英文摘要', '目录', '英文目录',
  '图表清单', '符号说明', '致谢', '附录', '成果清单', '参考文献',
])

/** 局部版面元素：若成品中未出现该元素，绝不能说“排了”。 */
const ELEMENT_PARTS: ReadonlySet<string> = new Set([
  '表题', '表格', '表内文字', '表注', '图题', '图', '图注', '脚注', '引用标注', '公式', '关键词',
  '二级标题', '三级标题', '四级标题',
])

/** 纯内容或体例类属性（即使该部位存在，也属于内容/体例要求，不应说“排了，但检查器量不到”）。 */
const CONTENT_PROPS: ReadonlySet<string> = new Set([
  '内容', '编号格式', '顺序', '字数', '数量', '语言', '著录标准', '颜色', '页码格式', '单双面', '分栏', '其他',
])

const PART_TO_PAGE_KIND: Readonly<Record<string, string>> = {
  封面: 'cover',
  题名页: 'title-page',
  声明页: 'declaration',
  中文摘要: 'abstract-zh',
  英文摘要: 'abstract-en',
  目录: 'toc',
  英文目录: 'toc-en',
  参考文献: 'references',
  致谢: 'acknowledgements',
  附录: 'appendix',
  成果清单: 'achievements',
}

function mapEngineReviewTarget(where: string): { part: string; prop: string; say: string } {
  const w = where.trim()
  if (/^中文摘要/.test(w)) return { part: '中文摘要', prop: '其他', say: '中文摘要：篇幅与分页核对' }
  if (/^英文摘要/.test(w)) return { part: '英文摘要', prop: '其他', say: '英文摘要：篇幅与分页核对' }
  if (/^关键词/.test(w)) return { part: '关键词', prop: '其他', say: '关键词：版面核对' }
  if (/^(?:图题|图名)/.test(w)) return { part: '图题', prop: '位置', say: w.includes('「') ? w : '图名：版面核对' }
  if (/^(?:表题|表名)/.test(w)) return { part: '表题', prop: '位置', say: w.includes('「') ? w : '表名：版面核对' }
  if (/^封面/.test(w)) return { part: '封面', prop: '内容', say: w.includes('「') ? w : '封面：栏目版面核对' }
  if (/^题名页/.test(w)) return { part: '题名页', prop: '内容', say: w.includes('「') ? w : '题名页：栏目版面核对' }
  if (/^声明/.test(w)) return { part: '声明页', prop: '内容', say: w.includes('「') ? w : '声明页：版面核对' }
  if (/^页眉/.test(w)) return { part: '页眉', prop: '内容', say: '页眉：内容核对' }
  if (/^页码/.test(w)) return { part: '页码', prop: '页码格式', say: '页码：版面核对' }
  if (/^英文目录/.test(w)) return { part: '英文目录', prop: '其他', say: '英文目录：版面核对' }
  if (/^目录/.test(w)) return { part: '目录', prop: '其他', say: '目录：版面核对' }
  if (/^参考文献/.test(w)) return { part: '参考文献', prop: '其他', say: '参考文献：版面核对' }
  if (/^致谢/.test(w)) return { part: '致谢', prop: '其他', say: '致谢：版面核对' }
  if (/^附录/.test(w)) return { part: '附录', prop: '其他', say: '附录：版面核对' }
  if (/^(?:有一行|基线|正文)/.test(w)) return { part: '正文', prop: '字体', say: '正文：版面文字核对' }
  return { part: '正文', prop: '其他', say: `${w || '正文'}：版面核对` }
}

/** 档案里一项的位置（同 stages.ts 的 placeOf）。 */
const placeOf = (it: Pick<FormatItem, 'part' | 'prop' | 'level' | 'slot' | 'pair' | 'id'>) => (it.prop === '其他' && !it.pair ? `${it.part}|其他|${it.id}` : `${it.part}|${it.pair ? `pair:${it.pair.from}>${it.pair.to}` : `${it.prop}|${it.level ?? 0}`}|${it.slot ?? ''}`)

const fromOf = (it: FormatItem): ReviewItem['from'] =>
  it.source.kind === 'spec' ? 'spec' : it.source.kind === 'sample' ? (it.source.ref ? 'template' : 'sample') : it.source.kind === 'user' ? 'user' : 'area'

const sayOf = (it: FormatItem) => `${partName(it.part)}${it.slot ? `（${it.slot}）` : ''}：${String(it.say ?? it.value)}`

/** 一条量法结果说的是哪几页：不过的那几处；没有就是这个部位排在哪几页。 */
function pagesFor(
  part: string,
  r: CheckReport['items'][number] | undefined,
  map: readonly FlowEntry[] | undefined,
  pageTable?: readonly { page: number; group?: string; kind?: string; blank?: boolean }[],
): number[] {
  const where = [...new Set((r?.where ?? []).map((x) => x.page))]
  if (where.length) return where.sort((a, b) => a - b).slice(0, 12)
  const pages = new Set<number>()
  for (const e of map ?? []) if (e.part === part) for (const s of e.segments) pages.add(s.page)
  if (!pages.size && pageTable?.length) {
    const kind = PART_TO_PAGE_KIND[part]
    if (kind) {
      for (const pt of pageTable) if (!pt.blank && pt.kind === kind) pages.add(pt.page)
    }
  }
  return [...pages].sort((a, b) => a - b).slice(0, 12)
}

/** 范文实测本该量得出的位置（formatting.ts 的 sampleItems；任何一篇论文的范文、模板里都有的几项）。 */
export const SAMPLE_MEASURABLE: ReadonlySet<string> = new Set([
  '页边距|左边距', '页边距|右边距', '页边距|上边距', '页边距|下边距',
  '正文|字体', '正文|字号', '正文|行距', '正文|数量',
  '一级标题|字体', '一级标题|字号', '一级标题|加粗', '二级标题|字体', '二级标题|字号', '二级标题|加粗',
])

/** 交了范文、或规范本身是排好的模板（拆格式的子 agent 量过规范文件本身）：返回说法（“范文”“规范模板”）；都没有返回 undefined。 */
function templateGiven(input: HonestInput): string | undefined {
  if (input.record?.sample) return '范文'
  const items = [...input.profile.items, ...(input.formatProfile ?? [])]
  return items.some((it) => it.source.kind === 'sample' && it.source.ref) ? '规范模板' : undefined
}

export function classify(input: HonestInput): Honest {
  const { profile, report, map } = input
  const used = input.use ? new Set([...(input.use.typeset?.ids ?? []), ...(input.use.word?.ids ?? [])]) : undefined
  const typesetKnown = !input.checkOnly && !!input.use?.typeset
  const results = new Map((report?.items ?? []).map((r) => [r.id, r]))
  const remeasured = new Map((input.record?.remeasured ?? []).map((x) => [x.id, x]))
  const unprovided = new Set(input.record?.unprovidedAreas ?? [])
  // 模型服务拒收了规范里这些部位的文字（P15）：这些部位按通行做法排的位置不能说“规范没写”，列进复核；整份没拆出来的另列一行
  const rejectedAreas = new Set(input.record?.rejected?.areas ?? [])
  const rejectedClauses = input.record?.rejected?.clauses ?? []
  const rejectedWhy = `模型服务拒收了规范里的某段文字${rejectedClauses.length ? `（第 ${rejectedClauses.slice(0, 8).join('、')} 段）` : ''}，这一位置没交给模型拆，按通行做法排的，请对照规范原文看`
  const review: ReviewItem[] = []
  const passIds: string[] = []
  const defaultIds: string[] = []
  const notApplicable: ReviewItem[] = []
  const referenceNotes: ReviewItem[] = []
  const omittedPartSet = new Set<string>()
  const referenceSeen = new Set<string>()
  const addRefNote = (item: ReviewItem) => {
    const k = `${item.part}|${item.say}`
    if (referenceSeen.has(k)) return
    referenceSeen.add(k)
    referenceNotes.push(item)
  }
  const useGate = !input.checkOnly && input.docPresence !== undefined
  const presentElSet: ReadonlySet<string> | undefined = input.docPresence?.presentElements
    ? (input.docPresence.presentElements instanceof Set ? input.docPresence.presentElements : new Set(input.docPresence.presentElements))
    : undefined
  const isUnusedCoverOrDeclSlot = (part: string): boolean => {
    if (!useGate) return false
    if (part === '封面' && input.docPresence?.coverHow === 'asIs') return true
    if (part === '声明页' && input.docPresence?.hasDeclarationBody === false) return true
    return false
  }
  const isPairMissingElement = (it: FormatItem, r: CheckReport['items'][number] | undefined): boolean => {
    if (!useGate) return false
    const why = r?.why ?? ''
    if (/没有找到同一页上紧挨着的/.test(why)) return true
    if (it.pair && presentElSet) {
      for (const side of [it.pair.from, it.pair.to]) {
        if ((ELEMENT_PARTS.has(side) || SECTION_PARTS.has(side)) && !presentElSet.has(side)) return true
      }
    }
    return false
  }
  // 没拆出来的规范项占着的位置：同一位置上通行做法那条不算“规范没写”
  const droppedAt = new Set((input.record?.droppedItems ?? []).map((d) => `${d.part}|${d.prop}`))
  // 拆格式拆出了、会话档案里没有的规范和模板项（循环里没并进去）：列进复核，那个位置上的通行做法也不算“规范没写”
  const have = new Set(profile.items.map((it) => it.id))
  const localFontBaseIds = new Set(
    profile.items
      .filter((it) => it.id.endsWith('.local-font'))
      .map((it) => it.id.slice(0, -'.local-font'.length)),
  )
  const missed = (input.formatProfile ?? []).filter((it) => it.source.kind !== 'default' && !have.has(it.id) && !localFontBaseIds.has(it.id))
  const missedAt = new Set(missed.map(placeOf))
  for (const x of input.notMerged ?? []) droppedAt.add(`${x.part}|${x.prop}`)
  // 规范、模板对这个部位的这个属性写了（哪怕写在排版器不认的小名、级别上）：同一部位同一属性上的通行做法不算“规范没写”，列进复核
  const writtenAt = new Set([...profile.items, ...(input.formatProfile ?? [])].filter((it) => it.source.kind !== 'default').map((it) => `${it.part}|${it.prop}`))
  // 交了范文（或规范本身是排好的模板：拆格式的子 agent 量过规范文件本身）时，范文实测本该量得出的位置落到通行做法的，
  // 不是“规范没写”，是代码没从范文、模板上量出来（P15：一所学校的范文右边距 25 毫米，参照档案认不出正文，落到通行做法 20 毫米还说规范没写）
  const templateNote = templateGiven(input)
  const sampleIsPdf = Boolean(input.record?.sample && /\.pdf$/i.test(input.record.sample))
  // 按（原要求字体 → 实际替代字体）聚合本机缺字替换，避免同一款缺失字体克隆出十余条复核噪点，同时绝不隐瞒真实字体替换
  const localFontGroups = new Map<string, { asked: string; to: string; items: FormatItem[] }>()
  const rejectedAreaHit = new Set<GroupId>()
  const pageIssues = report?.pageIssues ?? []
  /** 页级核对或排版提醒命中的部位/属性：不能静默算“通过”，挪进复核并带上页码和原因（P17a 第 13 项）。 */
  const pageIssueGate = (it: FormatItem): { why: string; pages: number[] } | undefined => {
    for (const pi of pageIssues) {
      if (pi.kind === 'missing-pagenum' && it.part === '页码') return { why: pi.message, pages: pi.pages }
      if ((pi.kind === 'extra-pagenum' || pi.kind === 'pagenum-order' || pi.kind === 'pagenum-format') && it.part === '页码' && (it.prop === '起始规则' || it.prop === '页码格式')) return { why: pi.message, pages: pi.pages }
      if (pi.kind === 'header-placeholder' && it.part === '页眉' && it.prop === '内容') return { why: pi.message, pages: pi.pages }
      if ((pi.kind === 'missing-header' || pi.kind === 'extra-header') && it.part === '页眉' && (it.prop === '起始规则' || it.prop === '内容')) return { why: pi.message, pages: pi.pages }
      if (pi.kind === 'duplicate-declaration' && it.part === '声明页') return { why: pi.message, pages: pi.pages }
      if (pi.kind === 'part-order' && it.part === '全文' && (it.prop === '顺序' || it.prop === '其他')) return { why: pi.message, pages: pi.pages }
      if (pi.kind === 'run-in-heading' && ((it.part === '四级标题' && it.prop === '编号格式') || (it.part === '全文' && it.prop === '编号格式'))) return { why: pi.message, pages: pi.pages }
    }
    if (it.part === '页眉' && it.prop === '内容') {
      const er = (input.engineReview ?? []).find((x) => x.where.startsWith('页眉'))
      if (er) return { why: er.what, pages: er.page ? [er.page] : [] }
    }
    return undefined
  }
  const coveredPageIssues = new Set<string>()
  const hasDocEvidence =
    map !== undefined ||
    (input.pageTable !== undefined && input.pageTable.length > 0) ||
    (report?.parts !== undefined && Object.keys(report.parts).length > 0)
  const partPresence = (it: FormatItem, r: CheckReport['items'][number] | undefined): 'present' | 'missing-section' | 'missing-element' | 'missing-subitem' => {
    const rWhy = r?.why ?? ''
    const hasPages = pagesFor(it.part, r, map, input.pageTable).length > 0
    const hasPartLines = (report?.parts?.[it.part] ?? 0) > 0
    const hasMeasuredSibling = (report?.items ?? []).some(
      (x) => x.part === it.part && (((x as { samples?: number }).samples ?? 0) > 0 || x.status === 'pass' || x.status === 'fail'),
    )
    const partExists = hasPages || hasPartLines || hasMeasuredSibling
    if (/没有认出上标的引用标注|没有英文文献条目|没有认出带(?:括号)?编号的独立公式/.test(rWhy)) return 'missing-element'
    if (/这份\s*PDF\s*里没有认出|没有认出前置部分|没有这一部分/.test(rWhy)) {
      if (partExists) return 'missing-subitem'
      return SECTION_PARTS.has(it.part) ? 'missing-section' : 'missing-element'
    }
    if (
      it.part === '引用标注' &&
      (report?.items ?? []).some((x) => x.part === '引用标注' && /没有认出上标的引用标注/.test(x.why ?? '')) &&
      !hasMeasuredSibling
    ) {
      return 'missing-element'
    }
    if (!hasDocEvidence) return 'present'
    if (!partExists) {
      if (SECTION_PARTS.has(it.part)) return 'missing-section'
      if (ELEMENT_PARTS.has(it.part) && it.part !== '引用标注') return 'missing-element'
    }
    return 'present'
  }
  for (const it of profile.items) {
    const r = results.get(it.id)
    const from = fromOf(it)
    const pages = () => pagesFor(it.part, r, map, input.pageTable)
    const ref = it.source.kind === 'spec' ? { clause: it.source.ref.clause, quote: it.source.ref.quote } : {}
    if (from === 'area') {
      // 本机缺字替代项（*.local-font）：绝不计入 defaultIds，改为按（原字体→替代字体）聚合输出一条清晰诚实的复核提示
      if (it.id.endsWith('.local-font')) {
        const baseId = it.id.slice(0, -'.local-font'.length)
        const orig = (input.formatProfile ?? []).find((x) => x.id === baseId)
        const askedFont = typeof orig?.value === 'string' ? orig.value : (/本机没有“([^”]+)”/.exec(String(it.say ?? ''))?.[1] ?? '指定字体')
        const toFont = String(it.value)
        const gk = `${askedFont}=>${toFont}`
        let g = localFontGroups.get(gk)
        if (!g) {
          g = { asked: askedFont, to: toFont, items: [] }
          localFontGroups.set(gk, g)
        }
        g.items.push(orig ?? it)
        continue
      }
      // 通行做法：这个部位没拆完、或规范这一项没拆出来的，不能说“规范没写”
      if (unprovided.has(areaOfPart(it.part)) || droppedAt.has(`${it.part}|${it.prop}`) || missedAt.has(placeOf(it))) continue
      // 启用文档存在性门控时：原稿不存在的元素/部件、asIs 封面空槽位与无正文声明页槽位不计入 defaultIds（也不算 pass），避免把 46 项生效默认项吹成 228 项
      if (useGate) {
        if (isUnusedCoverOrDeclSlot(it.part)) {
          notApplicable.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '当前版面未启用该模板槽位', pages: [], from: 'area' })
          continue
        }
        const defPresence = partPresence(it, r)
        if (defPresence === 'missing-section' || defPresence === 'missing-element' || isPairMissingElement(it, r)) {
          notApplicable.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '原稿未包含该部件或元素，未生效', pages: [], from: 'area' })
          continue
        }
        if (presentElSet && (SECTION_PARTS.has(it.part) || ELEMENT_PARTS.has(it.part)) && !presentElSet.has(it.part) && (!r || r.status === 'unmeasured')) {
          notApplicable.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '原稿未包含该部件或元素，未生效', pages: [], from: 'area' })
          continue
        }
      }
      if (rejectedAreas.has(areaOfPart(it.part)) && it.prop !== '其他') {
        if (useGate) {
          rejectedAreaHit.add(areaOfPart(it.part))
          defaultIds.push(it.id)
        } else {
          review.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: rejectedWhy, pages: pagesFor(it.part, results.get(it.id), map, input.pageTable), from: 'area' })
        }
        continue
      }
      // 这一位置本身没有规范项，但同一部位同一属性规范写了（写在排版器用不上的小名、级别上）：成品按通行做法排的，要你对照规范看
      if (it.prop !== '其他' && writtenAt.has(`${it.part}|${it.prop}`) && !profile.items.some((x) => x !== it && x.source.kind !== 'default' && placeOf(x) === placeOf(it))) {
        const msg = input.checkOnly ? '规范对这一项有写法（写在检查器用不上的位置上），这一项是按通行做法查的，请对照规范看' : '规范对这一项有写法（写在排版器用不上的位置上），成品按通行做法排的，请对照规范看'
        if (useGate) {
          addRefNote({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: msg, pages: pagesFor(it.part, results.get(it.id), map, input.pageTable), from: 'area' })
        } else {
          review.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: msg, pages: pagesFor(it.part, results.get(it.id), map, input.pageTable), from: 'area' })
        }
        continue
      }
      if (
        templateNote &&
        SAMPLE_MEASURABLE.has(`${it.part}|${it.prop}`) &&
        !(it.part === '正文' && it.prop === '数量' && !sampleIsPdf) &&
        !it.slot &&
        !it.pair &&
        it.level === undefined &&
        !profile.items.some((x) => x !== it && x.source.kind !== 'default' && placeOf(x) === placeOf(it))
      ) {
        review.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: `交了${templateNote}，代码没从上面量出这一项（认不出这一部分），${input.checkOnly ? '这一项是按通行做法查的' : '成品按通行做法排的'}，请对照${templateNote}看`, pages: pagesFor(it.part, results.get(it.id), map, input.pageTable), from: 'area' })
        continue
      }
      defaultIds.push(it.id)
      continue
    }
    const add = (why: string) => review.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why, pages: pages(), from, ...ref })
    // 这一位置规范另有写法、拆出来了却没并进成品：成品按范文实测或模板排的，不能说“按规范核对通过”（调试真跑一所的一级标题）
    if (missedAt.has(placeOf(it)) && it.source.kind !== 'spec') { add('规范对这一项另有写法（拆出来了，没并进这一版成品），这一版按范文实测排的'); continue }
    if (it.prop === '加粗' && it.source.kind !== 'spec' && missedAt.has(`${it.part}|字体|${it.level ?? 0}|${it.slot ?? ''}`)) {
      add('同一位置的字体在规范里另有写法（未并进这一版成品），字重随范文实测一并请对照规范复核')
      continue
    }
    const presence = partPresence(it, r)
    const missingByPresence =
      presence === 'missing-section' ||
      presence === 'missing-element' ||
      (useGate && presentElSet !== undefined && (SECTION_PARTS.has(it.part) || ELEMENT_PARTS.has(it.part)) && !presentElSet.has(it.part) && (!r || r.status === 'unmeasured'))
    if (useGate && missingByPresence) {
      const isSection = presence === 'missing-section' || SECTION_PARTS.has(it.part)
      if (isSection && it.part !== '封面' && it.part !== '目录') omittedPartSet.add(it.part)
      notApplicable.push({
        id: it.id, part: it.part, prop: it.prop, say: sayOf(it),
        why: isSection ? '原稿或模板没有这一部分内容，未生成' : '成品中没有检出这一元素，未涉及',
        pages: [], from, ...ref,
      })
      continue
    }
    if (useGate && isUnusedCoverOrDeclSlot(it.part) && (!r || r.status === 'unmeasured')) {
      notApplicable.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '当前版面未启用该模板槽位', pages: [], from, ...ref })
      continue
    }
    if (useGate && (!r || r.status === 'unmeasured') && isPairMissingElement(it, r)) {
      notApplicable.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '文档中未出现该相邻元素组合，未涉及', pages: [], from, ...ref })
      continue
    }
    const refKind = !it.pair && it.source.kind === 'spec' ? refHeadingOrLabelKind(it) : undefined
    if (refKind === 'colon-label') {
      add('规范要求以带冒号的“参考文献：”作为前置标识行，当前按章节标题排版，请对照规范人工核对')
      continue
    }
    if (refKind === 'section-title' && !it.slot && it.prop !== '其他') {
      add('规范这一项描述的是参考文献标题而非文献条目，未带标题位置标记，请对照规范核对标题版式')
      continue
    }
    if (presence === 'missing-section' && (!r || r.status === 'unmeasured')) {
      add(input.checkOnly ? '文档中没有检出这一部分内容，无法自动核验，请对照规范核对' : '原稿或模板没有这一部分内容，成品未生成，提交前请对照规范补齐')
      continue
    }
    if (presence === 'missing-element' && (!r || r.status === 'unmeasured')) {
      add(input.checkOnly ? '文档中没有检出这一元素，无法自动核验，请对照规范核对' : '成品中没有检出这一元素（如原稿未写表注或资料来源、无脚注或正文未使用上标引用），请对照规范核对')
      continue
    }
    if (presence === 'missing-subitem' && (!r || r.status === 'unmeasured')) {
      if (useGate) {
        notApplicable.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '成品未包含这一细分层级，未涉及', pages: [], from, ...ref })
      } else {
        add(
          it.level !== undefined
            ? `该部分已生成，但成品中未包含第${it.level}级条目，请对照规范核对`
            : '该部分已生成，但未检出这一细分项，请对照规范核对',
        )
      }
      continue
    }
    if (it.prop === '其他' && (!r || r.status === 'unmeasured' || (typesetKnown && used && !used.has(it.id)))) {
      if (useGate) addRefNote({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '属于内容或体例要求，代码无法自动核验，供人工参考', pages: pages(), from, ...ref })
      else add('属于内容或体例要求，代码无法自动核验，请人工核对')
      continue
    }
    if (typesetKnown && used && !used.has(it.id)) {
      const isPrintOnlySpec =
        (it.part === '纸张' && !!it.slot) ||
        it.part === '书脊' ||
        it.part === '装订' ||
        (it.part === '全文' && (CONTENT_PROPS.has(it.prop) || it.prop === '行距'))
      if (
        useGate &&
        (isPrintOnlySpec ||
          CONTENT_PROPS.has(it.prop) ||
          it.part === '封面' ||
          it.part === '题目' ||
          it.part === '声明页' ||
          it.part === '目录' ||
          it.part === '表格' ||
          it.part === '正文' ||
          it.part === '其他' ||
          it.part === '作者信息' ||
          it.part === '图' ||
          (it.part === '关键词' && (it.slot === 'cn' || it.slot === 'en') && it.prop !== '分隔符') ||
          (it.part === '图题' && it.slot === 'sub'))
      ) {
        if (it.part === '图题' && it.slot === 'sub') {
          notApplicable.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '本稿不含分图子图，未涉及', pages: [], from, ...ref })
        } else {
          addRefNote({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '规范另有细则或印装体例（引擎不直接驱动该位置），供人工参考', pages: pages(), from, ...ref })
        }
      } else {
        add('排版器用不上这一项（排版器不认它写的位置），成品里没照它排')
      }
      continue
    }
    const rm = remeasured.get(it.id)
    if (from === 'template' && rm?.status === 'unverified') { add(`模板上量的数，代码没法在同一页同一行复核（${rm.why ?? '没写行号'}）`); continue }
    // 认不出范文正文时按版面统计量的版心边界（formatting.ts 的 measureFrame）：数是估的，不算按模板核对通过
    if (it.source.kind === 'sample' && String(it.source.measured ?? '').startsWith(FRAME_MEASURED)) { add('范文的正文没认出来，版心边界是按满行统计量的，成品照这个排了，请对照范文核对'); continue }
    if (!r || r.status === 'unmeasured') {
      const rWhy = r?.why ?? ''
      if (isPairMissingElement(it, r)) {
        notApplicable.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '文档中未出现该相邻元素组合，未涉及', pages: [], from, ...ref })
        continue
      }
      // 基于真实零样本实测证据（n === 0）分流空集检查项，绝不把真失败藏进 notApplicable，也绝不把无样本标成 pass
      const zeroSamples = ((r as { samples?: number } | undefined)?.samples ?? 0) === 0
      if (useGate && zeroSamples && /只管封面或印制用纸/.test(rWhy)) {
        addRefNote({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: rWhy, pages: [], from, ...ref })
        continue
      }
      if (
        useGate &&
        zeroSamples &&
        /没有两行以上的|没有折成两行以上的|只有一行，没有多行行距可量|没有以.*开头的页|里没有汉字|里没有西文或数字|本稿.*均为不编号标题|没有认出带编号的|没有在同一页找到成对的/.test(rWhy)
      ) {
        notApplicable.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: rWhy, pages: [], from, ...ref })
        continue
      }
      if (CONTENT_PROPS.has(it.prop) || /内容性的规则|位置照原稿/.test(rWhy)) {
        if (useGate) addRefNote({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '属于内容或体例要求，代码无法自动核验，供人工参考', pages: pages(), from, ...ref })
        else add('属于内容或体例要求，代码无法自动核验，请人工核对')
      } else {
        const detail = rWhy ? `（${rWhy.slice(0, 60)}）` : ''
        add(input.checkOnly ? `检查器暂量不到这一项${detail}，请人工核对` : `已按该样式排版，检查器暂量不到这一项${detail}，请人工核对`)
      }
      continue
    }
    if (r.status === 'fail') { add(`量了，没对上：要 ${String(r.target ?? it.value)}，量到 ${String(r.measured ?? '')}${r.failed ? `（${r.failed} 处）` : ''}`); continue }
    const gated = pageIssueGate(it)
    if (gated) {
      coveredPageIssues.add(gated.why)
      review.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: gated.why, pages: gated.pages.length ? gated.pages.slice(0, 12) : pages(), from, ...ref })
      continue
    }
    passIds.push(it.id)
  }
  for (const pi of pageIssues) {
    if (coveredPageIssues.has(pi.message) || review.some((x) => x.why.includes(pi.message) || pi.message.includes(x.why))) continue
    review.push({ part: pi.part, prop: pi.prop, say: `${partName(pi.part)}：${pi.prop}`, why: pi.message, pages: pi.pages.slice(0, 12), from: 'spec' })
  }
  const pfSource = (input.preflightIssues ?? []).filter((x) => x.owner === 'source')
  const hasPdfSourceKangxi = pfSource.some((x) => x.check === 'kangxi' && x.where === 'pdf')
  for (const si of pfSource) {
    if (si.check === 'kangxi' && si.where === 'word' && hasPdfSourceKangxi) continue
    if (review.some((x) => x.why === si.what || x.why.includes(si.what) || si.what.includes(x.why))) continue
    const mapped: { part: string; prop: string; say: string } =
      /缺少表题/.test(si.what)
        ? { part: '表题', prop: '编号格式', say: '表名：原稿缺表题编号' }
        : /著者-出版年/.test(si.what)
          ? { part: '引用标注', prop: '编号格式', say: '引用标注：正文引文体例核对' }
          : si.check === 'emoji' || /表情|符号/.test(si.what)
            ? { part: '正文', prop: '其他', say: '正文：原稿非正式表情或符号' }
            : /参考文献/.test(si.what)
              ? { part: '参考文献', prop: '编号格式', say: '参考文献：原稿编号核对' }
              : /表题/.test(si.what)
                ? { part: '表题', prop: '编号格式', say: '表名：原稿编号核对' }
                : /图题/.test(si.what)
                  ? { part: '图题', prop: '编号格式', say: '图名：原稿编号核对' }
                  : /标题/.test(si.what)
                    ? (() => {
                        const hp = ['一级标题', '二级标题', '三级标题', '四级标题'].find((p) => si.what.includes(p)) ?? '一级标题'
                        return { part: hp, prop: '编号格式', say: `${partName(hp)}：原稿编号核对` }
                      })()
                    : { part: '正文', prop: '其他', say: '正文：原稿文字核对' }
    const siPages = (si.pages?.length ? si.pages : si.page ? [si.page] : []).slice(0, 12)
    review.push({ ...mapped, why: si.what, pages: siPages, from: 'spec' })
  }
  if (input.engineReview?.length) {
    // 若 preflight 已汇总报告非正式表情符号（⚠❌等），同源的单个表情缺字（含 U+FE0F 变体选择符）不再重复展开成多条 review
    const hasEmojiPreflight = review.some((x) => x.say.includes('原稿非正式表情或符号') || /残留非正式表情/.test(x.why))
    const groupedEr = new Map<string, { where: string; what: string; pages: Set<number> }>()
    for (const er of input.engineReview) {
      const what = er.what.trim()
      if (!what) continue
      if (hasEmojiPreflight && /(?:排成了|用占位字)[“「]〓[”」]/.test(what)) {
        const mChar = /U\+([0-9A-F]{4,6})/i.exec(what)
        if (mChar) {
          const cp = Number.parseInt(mChar[1]!, 16)
          if (cp === 0xfe0f || cp === 0xfe0e || (cp >= 0x2600 && cp <= 0x27bf) || (cp >= 0x1f300 && cp <= 0x1faff)) {
            continue
          }
        }
      }
      const key = `${er.where.trim()}|${what}`
      let g = groupedEr.get(key)
      if (!g) {
        g = { where: er.where, what, pages: new Set() }
        groupedEr.set(key, g)
      }
      if (er.page !== undefined) g.pages.add(er.page)
    }
    for (const g of groupedEr.values()) {
      if (coveredPageIssues.has(g.what) || review.some((x) => x.why === g.what || x.why.includes(g.what) || g.what.includes(x.why))) continue
      const mapped = mapEngineReviewTarget(g.where)
      const erPages = [...g.pages].sort((a, b) => a - b).slice(0, 12)
      review.push({ ...mapped, why: g.what, pages: erPages, from: 'spec' })
    }
  }
  for (const d of input.record?.droppedItems ?? []) {
    if (useGate && /已经在别的格式项里写过/.test(d.why)) {
      addRefNote({ id: d.id, part: d.part, prop: d.prop, say: `${partName(d.part)}：${d.say}`, why: `已在其他格式项里覆盖（${d.why.slice(0, 80)}）`, pages: [], from: 'spec', ...(d.clause ? { clause: d.clause } : {}), ...(d.quote ? { quote: d.quote } : {}) })
      continue
    }
    review.push({ id: d.id, part: d.part, prop: d.prop, say: `${partName(d.part)}：${d.say}`, why: `规范写了，没拆出来（${d.why.slice(0, 80)}），按通行做法排的`, pages: pagesFor(d.part, undefined, map, input.pageTable), from: 'spec', ...(d.clause ? { clause: d.clause } : {}), ...(d.quote ? { quote: d.quote } : {}) })
  }
  for (const g of localFontGroups.values()) {
    const parts = [...new Set(g.items.map((x) => partName(x.part)))]
    const allPages = [...new Set(g.items.flatMap((x) => pagesFor(x.part, undefined, map, input.pageTable)))].sort((a, b) => a - b).slice(0, 12)
    const first = g.items[0]!
    const baseId = first.id.replace(/\.local-font$/, '')
    const partSummary = parts.length > 3 ? `${parts.slice(0, 3).join('、')}等 ${parts.length} 个部位` : parts.join('、')
    review.push({
      id: baseId,
      part: g.items.length === 1 ? first.part : '全文',
      prop: first.prop,
      say: g.items.length === 1 ? sayOf(first) : `本地字体替代：${g.asked} → ${g.to}`,
      why: `规范或模板要求的字体「${g.asked}」本机未安装，已自动用「${g.to}」替代排版（涉及${partSummary}，共 ${g.items.length} 处），请确认是否需安装原字体`,
      pages: allPages,
      from: fromOf(first),
      ...(first.source.kind === 'spec' ? { clause: first.source.ref.clause, quote: first.source.ref.quote } : {}),
    })
  }
  for (const it of missed) {
    if ((input.notMerged ?? []).some((x) => x.id === it.id)) continue
    review.push({ id: it.id, part: it.part, prop: it.prop, say: sayOf(it), why: '规范或模板写了，拆出来了，但没并进这一版成品（成品按通行做法或范文排的）', pages: pagesFor(it.part, undefined, map, input.pageTable), from: fromOf(it), ...(it.source.kind === 'spec' ? { clause: it.source.ref.clause, quote: it.source.ref.quote } : {}) })
  }
  for (const x of input.notMerged ?? []) {
    if (profile.items.some((it) => it.id === x.id)) continue
    review.push({ id: x.id, part: x.part, prop: x.prop, say: `${partName(x.part)}：${x.say}`, why: `规范写了，后交的格式没并进这一版（${x.why.slice(0, 120)}），成品没照它排`, pages: pagesFor(x.part, undefined, map, input.pageTable), from: 'spec' })
  }
  for (const a of rejectedAreaHit) {
    if (unprovided.has(a) || (input.record?.rejected?.onlyRejected ?? []).includes(a)) continue
    const area = input.record?.areas?.find((x) => x.id === a)
    review.push({ part: a, prop: '全部', say: `「${area?.label ?? a}」部分条款被拒收`, why: rejectedWhy, pages: [], from: 'area' })
  }
  for (const a of input.record?.rejected?.onlyRejected ?? []) {
    if (unprovided.has(a)) continue
    const area = input.record?.areas?.find((x) => x.id === a)
    review.push({ part: a, prop: '全部', say: `「${area?.label ?? a}」`, why: `${area?.why ?? '模型服务拒收了规范里这个部位的文字，没有拆'}；按范文实测和通行做法排的，请对照规范看`, pages: [], from: 'area' })
  }
  const failedAreas = [...unprovided]
  for (const a of unprovided) {
    const area = input.record?.areas?.find((x) => x.id === a)
    const parts = new Set(profile.items.filter((it) => areaOfPart(it.part) === a).map((it) => it.part))
    const pages = [...new Set([...parts].flatMap((p) => pagesFor(p, undefined, map, input.pageTable)))].sort((x, y) => x - y).slice(0, 12)
    review.push({ part: a, prop: '全部', say: `「${area?.label ?? a}」`, why: `这个部位规范没拆完（${area?.why ?? '没交'}），按${'范文实测和'}通行做法排的，请对照规范看`, pages, from: 'area' })
  }
  const omittedParts = [...omittedPartSet]
  if (useGate && omittedParts.length > 0) {
    review.push({
      part: '全文',
      prop: '其他',
      say: `原稿暂缺规范涉及的 ${omittedParts.length} 个独立部件`,
      why: `原稿未包含：${omittedParts.join('、')}；如作为正式学位论文提交请按学校规范补齐，若仅为汇报/正文草稿可忽略`,
      pages: [],
      from: 'spec',
    })
  }
  const line = `按规范或模板核对通过 ${passIds.length} 项；规范没写、按通行做法排 ${defaultIds.length} 项；需要你复核 ${review.length} 项`
  return {
    pass: passIds.length,
    default: defaultIds.length,
    review,
    passIds,
    defaultIds,
    ...(notApplicable.length ? { notApplicable } : {}),
    ...(omittedParts.length ? { omittedParts } : {}),
    ...(referenceNotes.length ? { referenceNotes } : {}),
    ...(failedAreas.length ? { failedAreas } : {}),
    line,
  }
}

/** 交付说明里“需要你复核”的几行（说法、为什么、第几页）。 */
export function reviewLines(h: Honest, max = 40): string[] {
  return h.review.slice(0, max).map((x) => `${x.say}——${x.why}${x.pages.length ? `（第 ${x.pages.join('、')} 页）` : ''}`)
    .concat(h.review.length > max ? [`……还有 ${h.review.length - max} 项，见 honest.json`] : [])
}
