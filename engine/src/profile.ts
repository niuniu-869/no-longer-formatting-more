// 格式档案（SPEC 3.4）：一份数据，同时驱动排版、检查、界面上的清单。
//
// 一条格式项只说一个部位（part）的一个属性（prop），取值和语料库 research/format-corpus/CONTRACT.md 相同。
// 纵向位置一律用“基线到基线的距离”表达（能在任何 PDF 上量），不存 CSS 的 padding：
//   - 段前 / 段后：pair 给出相邻两块的部位，value 是前一块末行基线到后一块首行基线的距离。
//     段前写在后一块上（part === pair.to），段后写在前一块上（part === pair.from），同一对只写一次。
//   - 行距：同一块里相邻两行的基线距离。
//   - 位置：这一块排在页首（或固定在页面上，如页眉、页码）时，首行基线距纸张上沿。
//   - 页边距的上边距 / 下边距：满页正文的首行 / 末行基线距纸张上沿。左边距 / 右边距：版心左右边界到纸边。
// 字号可以写字号名（unit 字号名，如 小三）或磅值；长度可以写 磅、厘米、毫米、英寸，引擎统一换成 pt。

import { AsyncLocalStorage } from 'node:async_hooks'
import { z } from 'zod'
import { isLengthUnit, normalizeSizeName, PAPER, sizeNamePt, toPt } from './units.ts'

// ---------------------------------------------------------------- 取值表（与语料库约定一致）

export const PARTS = [
  '纸张', '页边距', '装订', '封面', '书脊', '题名页', '声明页', '题目', '作者信息', '中文摘要', '英文摘要', '关键词',
  '目录', '英文目录', '图表清单', '符号说明', '正文', '一级标题', '二级标题', '三级标题', '四级标题',
  '页眉', '页脚', '页码', '表题', '表内文字', '表注', '表格', '图题', '图注', '图', '公式', '脚注', '引用标注',
  '参考文献', '附录', '致谢', '成果清单', '全文', '其他',
] as const
export type PartName = (typeof PARTS)[number]

export const PROPS = [
  '字体', '西文字体', '字号', '加粗', '斜体', '对齐', '行距', '段前', '段后', '首行缩进', '悬挂缩进',
  '上边距', '下边距', '左边距', '右边距', '页眉距', '页脚距', '装订线', '纸张大小', '分栏', '单双面',
  '位置', '编号格式', '内容', '页码格式', '起始规则', '线型', '颜色', '字数', '数量', '顺序', '分隔符', '著录标准', '语言', '其他',
] as const
export type PropName = (typeof PROPS)[number]

export const UNITS = ['字号名', '磅', '倍', '行', '字符', '字', '个', '厘米', '毫米', '英寸', '词', '无', '其他'] as const
export type UnitName = (typeof UNITS)[number]

/** 对齐的取值（value 用英文键，say 用规范的说法）。 */
export const ALIGNS = ['left', 'center', 'right', 'justify'] as const
export type Align = (typeof ALIGNS)[number]

// ---------------------------------------------------------------- 出处

/** 规范的条款和原句。quote 必须能在规范原文里逐字找到（空白不计）。 */
export interface SpecRef {
  /** 如 "第 9 条（1）"。 */
  clause: string
  quote: string
}

/**
 * 量的是哪份文件的哪一页（P13）：规范本身是排好的模板示例、格式没用文字写时，子 agent 量规范文件本身，
 * 记 kind='sample'，ref 写规范文件名和页码（从 1 起）。代码直接从范文量的项不写 ref。
 * line（P14）：`nlfm measure-page` 输出的那一页上的行号（从 1 起，从上往下数），复量时按文件、页码、行号找回那一行。
 */
export interface SampleRef { file: string; page?: number; line?: number }

export type Source =
  /** 规范定的。stats 同 sample 的 stats（范文上也量过的）。 */
  | { kind: 'spec'; ref: SpecRef; /** 范文也是这样（可选，写怎么看出来的）。 */ sample?: string; stats?: SampleStats }
  /**
   * 范文实测。measured 写量的是什么、怎么量的。
   * agrees：规范也这么说。overrides：规范说的不一样，按范文，why 写清楚差在哪。
   * stats：用本引擎的量法在范文上量出的分布（有量法的项才有）。
   */
  | { kind: 'sample'; measured: string; agrees?: SpecRef; overrides?: SpecRef & { why: string }; stats?: SampleStats; ref?: SampleRef }
  /** 规范和范文都没说，引擎的默认。why 写为什么取这个值。 */
  | { kind: 'default'; why: string }
  /** 用户定的。 */
  | { kind: 'user'; note?: string }

/**
 * 范文上量出的分布：量了几处（n）、众数（mode，数值取到 0.01）、最小最大、标准差；
 * off 是不合主流做法的几处（范文自己不一致的地方，具体写在 measured 或 note 里）。
 */
export interface SampleStats {
  n: number
  mode: number | string | boolean
  min?: number
  max?: number
  sd?: number
  off?: number
}

// ---------------------------------------------------------------- 怎么量

/**
 * 量法。of / from / to 用部位名（PARTS），量的对象是排出来的 PDF 里属于这个部位的行。
 * 所有长度 pt，纵向坐标从纸张上沿往下量，指基线。
 * title：只量这一部分（摘要、目录、参考文献、致谢、附录、成果清单）的标题行，不量这一部分的内容
 * （slot 为 title 的项；不带 slot、但说的是标题的项也可以在量法里写 title）。
 */
export type Check =
  /** 相邻两块（同一页）：前一块末行基线到后一块首行基线。 */
  | { metric: 'gap'; from: PartName; to: PartName; target: number; tol: number }
  /**
   * 同一块里相邻两行的基线距离。不写 within 时，相邻两块（同一部位）之间档案没另写段前段后的也算行距（目录条目一条一行）；
   * within：只量同一块里的（段落之间的距离不算，档案没写时各家排法不一）。
   */
  | { metric: 'pitch'; of: PartName; target: number; tol: number; within?: true; title?: true }
  /** 这一部位排在页首（或固定在页上）时，首行基线距纸张上沿。title：这一部分的标题在页首时标题的基线。 */
  | { metric: 'position'; of: PartName; target: number; tol: number; title?: true }
  /** 满页时末行基线距纸张上沿。 */
  | { metric: 'last-baseline'; of: PartName; target: number; tol: number }
  /** 整页都是这一部位、且分页落在它中间时的行数。 */
  | { metric: 'lines-per-page'; of: PartName; target: number; tol: number }
  /** 行的最左 / 最右边界到纸边。 */
  | { metric: 'margin-left'; of: PartName; target: number; tol: number }
  | { metric: 'margin-right'; of: PartName; target: number; tol: number }
  | { metric: 'font-size'; of: PartName; target: number; tol: number; title?: true }
  /** 字体：target 是档案里的字体名（宋体、Times New Roman），按 fonts.ts 的别名表认 PDF 里的字体名。 */
  | { metric: 'font'; of: PartName; script: 'cjk' | 'latin'; target: string; title?: true }
  | { metric: 'bold'; of: PartName; target: boolean; title?: true }
  | { metric: 'align'; of: PartName; target: Align; title?: true }
  /** 段首行比续行多缩进多少。 */
  | { metric: 'indent'; of: PartName; target: number; tol: number }
  /** 横线：上沿位置、粗细、比版心左右各宽出多少；偶数页粗细不同时写 even（偶数页的粗细）。 */
  | { metric: 'rule'; of: PartName; target: { top: number; thickness: number; overhang: number; even?: number }; tol: number }
  /** 量指定部位里的短横线粗细或长度。 */
  | { metric: 'rule-thickness'; of: PartName; target: number; tol: number }
  | { metric: 'rule-length'; of: PartName; target: number; tol: number }
  /** 量公式编号（或公式对象）右端到纸张右边的距离。 */
  | { metric: 'formula-right'; of: PartName; target: number; tol: number }
  /** 每一块首行左端到版心左边界的距离（目录条目的缩进这类没有续行可比的）。 */
  | { metric: 'inset'; of: PartName; target: number; tol: number }
  /** 纸张尺寸。 */
  | { metric: 'paper'; target: { width: number; height: number }; tol: number }
  /** 这一部位从哪种页开始：odd 奇数页，any 任意页。 */
  | { metric: 'starts-page'; of: PartName; target: 'odd' | 'any' }
  /** 文字形式：每一处这一部位的文字都要匹配正则（如编号格式）。 */
  | { metric: 'text'; of: PartName; pattern: string }
  /** 图表附属部位相对主体或同伴部位的上下顺序（如表题在表上方、图注在图题下方）。 */
  | { metric: 'order'; of: PartName; relation: 'above' | 'below'; anchor: PartName }
  /** 标题序号与题名之间的分隔空白宽度（如空一个汉字符 = 1em）。 */
  | { metric: 'separator'; of: PartName; target: number; tol: number }
  /**
   * 不量：这一项看得出是什么，但量法和它说的对不上（档案作者写明不查的）。why 写原因，结果记“没量”。
   * 没写 check 的项检查时会按部位和属性推一个默认量法（check/defaults.ts），要它不量就写这一条。
   */
  | { metric: 'none'; why: string }

// ---------------------------------------------------------------- 格式项和档案

export type Value = number | string | boolean

export interface FormatItem {
  /** 稳定的标识，如 body.pitch、gap.body-h2。 */
  id: string
  part: PartName
  prop: PropName
  /** 部位里的级别，只用于目录条目这类分级的部位：1 章、2 节、3 目。 */
  level?: 1 | 2 | 3 | 4
  /**
   * 部位里的哪一个元素（封面上的某一栏、声明页的标题和签名栏、摘要的标题……），小写字母、数字、连字符。
   * 同一部位同一属性可以按元素各写一条；findItem 不给 slot 时只找没有 slot 的那条。
   */
  slot?: string
  /** 段前、段后用：相邻两块各是什么部位。 */
  pair?: { from: PartName; to: PartName }
  /** 给人看的说法，用学校规范的词。不直接报量出来的数值。 */
  say: string
  value: Value
  unit: UnitName
  source: Source
  check?: Check
  /** 补充说明（解释、已知偏差）。 */
  note?: string
}

export interface Profile {
  /** 档案名，如 generic-cn。 */
  id: string
  /** 给人看的名字。 */
  name: string
  /** 档案的版本（日期）。 */
  version: string
  /** 依据说明：规范是哪份、范文是哪篇（不写范文作者的个人信息以外的东西）。 */
  basis: string
  items: FormatItem[]
  /** 追加在引擎生成样式之后的 CSS。 */
  css?: string
  /** 固定页的自定义 HTML，键可用 cover/title-zh/title-en/declaration 或现有部位名。 */
  pages?: Record<string, string>
}

const PartSchema = z.enum(PARTS)
const SpecRefSchema = z.object({ clause: z.string().min(1), quote: z.string().min(1) })
const StatsSchema = z
  .object({ n: z.number().int().min(0), mode: z.union([z.number(), z.string(), z.boolean()]), min: z.number().optional(), max: z.number().optional(), sd: z.number().optional(), off: z.number().int().min(0).optional() })
  .optional()
const SourceSchema: z.ZodType<Source> = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('spec'), ref: SpecRefSchema, sample: z.string().optional(), stats: StatsSchema }),
  z.object({
    kind: z.literal('sample'),
    measured: z.string().min(1),
    agrees: SpecRefSchema.optional(),
    overrides: SpecRefSchema.extend({ why: z.string().min(1) }).optional(),
    stats: StatsSchema,
    ref: z.object({ file: z.string().min(1), page: z.number().int().positive().optional(), line: z.number().int().positive().optional() }).optional(),
  }),
  z.object({ kind: z.literal('default'), why: z.string().min(1) }),
  z.object({ kind: z.literal('user'), note: z.string().optional() }),
])
const num = z.number().finite()
/** 只量这一部分的标题行。 */
const titleOnly = z.literal(true).optional()
const CheckSchema: z.ZodType<Check> = z.discriminatedUnion('metric', [
  z.object({ metric: z.literal('gap'), from: PartSchema, to: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('pitch'), of: PartSchema, target: num, tol: num, within: z.literal(true).optional(), title: titleOnly }),
  z.object({ metric: z.literal('position'), of: PartSchema, target: num, tol: num, title: titleOnly }),
  z.object({ metric: z.literal('last-baseline'), of: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('lines-per-page'), of: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('margin-left'), of: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('margin-right'), of: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('font-size'), of: PartSchema, target: num, tol: num, title: titleOnly }),
  z.object({ metric: z.literal('font'), of: PartSchema, script: z.enum(['cjk', 'latin']), target: z.string().min(1), title: titleOnly }),
  z.object({ metric: z.literal('bold'), of: PartSchema, target: z.boolean(), title: titleOnly }),
  z.object({ metric: z.literal('align'), of: PartSchema, target: z.enum(ALIGNS), title: titleOnly }),
  z.object({ metric: z.literal('indent'), of: PartSchema, target: num, tol: num }),
  z.object({
    metric: z.literal('rule'),
    of: PartSchema,
    target: z.object({ top: num, thickness: num, overhang: num, even: num.optional() }),
    tol: num,
  }),
  z.object({ metric: z.literal('rule-thickness'), of: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('rule-length'), of: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('formula-right'), of: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('inset'), of: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('paper'), target: z.object({ width: num, height: num }), tol: num }),
  z.object({ metric: z.literal('starts-page'), of: PartSchema, target: z.enum(['odd', 'any']) }),
  z.object({ metric: z.literal('text'), of: PartSchema, pattern: z.string().min(1) }),
  z.object({ metric: z.literal('order'), of: PartSchema, relation: z.enum(['above', 'below']), anchor: PartSchema }),
  z.object({ metric: z.literal('separator'), of: PartSchema, target: num, tol: num }),
  z.object({ metric: z.literal('none'), why: z.string().min(1) }),
])
const ItemSchema: z.ZodType<FormatItem> = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/, 'id 只用小写字母、数字、点和连字符'),
  part: PartSchema,
  prop: z.enum(PROPS),
  level: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]).optional(),
  slot: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'slot 只用小写字母、数字和连字符').optional(),
  pair: z.object({ from: PartSchema, to: PartSchema }).optional(),
  say: z.string().min(1),
  value: z.union([num, z.string(), z.boolean()]),
  unit: z.enum(UNITS),
  source: SourceSchema,
  check: CheckSchema.optional(),
  note: z.string().optional(),
})
export const ProfileSchema: z.ZodType<Profile> = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(1),
  version: z.string().min(1),
  basis: z.string().min(1),
  items: z.array(ItemSchema),
  css: z.string().optional(),
  pages: z.record(z.string(), z.string()).optional(),
})

// ---------------------------------------------------------------- 取值

const LENGTH_PROPS: ReadonlySet<PropName> = new Set(['行距', '段前', '段后', '位置', '上边距', '下边距', '左边距', '右边距', '页眉距', '页脚距', '装订线'])

/** 长度类的值 → pt。不是长度（或单位不对）返回 undefined。 */
export function itemPt(item: FormatItem): number | undefined {
  if (typeof item.value !== 'number') return undefined
  return isLengthUnit(item.unit) ? toPt(item.value, item.unit) : undefined
}

/** 字号 → pt。 */
export function itemSizePt(item: FormatItem): number | undefined {
  if (item.unit === '字号名' && typeof item.value === 'string') return sizeNamePt(item.value)
  if (item.unit === '磅' && typeof item.value === 'number') return item.value
  return undefined
}

/** 缩进 → pt（字符按本部位字号算）。 */
export function itemIndentPt(item: FormatItem, fontSize: number): number | undefined {
  if (typeof item.value !== 'number') return undefined
  if (item.unit === '字符' || item.unit === '字') return item.value * fontSize
  return isLengthUnit(item.unit) ? toPt(item.value, item.unit) : undefined
}

/** 找一条格式项。pair、level 不给时只找没有 pair、level 的那条。在 trackItemUse 里调用时记账（查的键和找到的 id）。 */
export function findItem(
  profile: Profile,
  part: PartName,
  prop: PropName,
  opts: { pair?: { from: PartName; to: PartName }; level?: number; slot?: string } = {},
): FormatItem | undefined {
  const found = profile.items.find(
    (it) =>
      it.part === part &&
      it.prop === prop &&
      (it.level ?? 0) === (opts.level ?? 0) &&
      (it.slot ?? '') === (opts.slot ?? '') &&
      (opts.pair ? it.pair?.from === opts.pair.from && it.pair?.to === opts.pair.to : !it.pair),
  )
  const use = itemUseStore.getStore()
  if (use) {
    use.keys.add(itemQueryKey(part, prop, opts))
    if (found) use.ids.add(found.id)
  }
  return found
}

/** 某一对部位之间的基线距离（段前或段后，哪个写了用哪个），pt。记账时记这一对的两个写法（段前写在后一块、段后写在前一块）。 */
export function findGap(profile: Profile, from: PartName, to: PartName): FormatItem | undefined {
  const found = profile.items.find((it) => (it.prop === '段前' || it.prop === '段后') && it.pair?.from === from && it.pair?.to === to && !it.slot)
  const use = itemUseStore.getStore()
  if (use) {
    use.keys.add(itemQueryKey(to, '段前', { pair: { from, to } }))
    use.keys.add(itemQueryKey(from, '段后', { pair: { from, to } }))
    if (found) {
      use.keys.add(itemKeyOf(found))
      use.ids.add(found.id)
    }
  }
  return found
}

// ---------------------------------------------------------------- 记账（P14）：排版、导出、检查用到了哪些格式项
//
// 只记账，不改任何结果。trackItemUse(fn) 里（同一条异步调用链上）的 findItem、findGap、ProfileReader.byId
// 把查的键记进 keys、找到的那条的 id 记进 ids。档案里一条项的 itemKeyOf 不在 keys 里，说明排版器从来不查这个属性
// （比如带了排版器不认的 slot）；键在 keys 里、id 不在 ids 里，说明同属性另有一条在生效。
// 用 AsyncLocalStorage：并发的两次记账各记各的；嵌套时只记进最里层那一次，不往外层串。不在 trackItemUse 里时什么也不做。
// 不经过 findItem 直接读 profile.items 的地方要自己调 noteItemUse。

/** 一次记账的结果。ids：用到的格式项 id；keys：查过的属性键（itemQueryKey 的写法，找没找到都记）。 */
export interface ItemUse {
  ids: Set<string>
  keys: Set<string>
}

const itemUseStore = new AsyncLocalStorage<ItemUse>()

/** 在记账里跑 fn，返回 fn 的结果和这次用到的格式项。 */
export async function trackItemUse<T>(fn: () => T | Promise<T>): Promise<{ result: T; use: ItemUse }> {
  const use: ItemUse = { ids: new Set(), keys: new Set() }
  const result = await itemUseStore.run(use, fn)
  return { result, use }
}

/** 直接读 profile.items 的地方补记一笔：用到了哪一条（item）、查的是哪个键（key）。不在记账里时什么也不做。 */
export function noteItemUse(item: FormatItem | undefined, key?: string): void {
  const use = itemUseStore.getStore()
  if (!use) return
  if (key !== undefined) use.keys.add(key)
  if (item) use.ids.add(item.id)
}

/** 查询的键：`部位|属性|级别(没有记 0)|slot|pair 的 from>to`。和 itemKeyOf 同一写法。 */
export function itemQueryKey(part: string, prop: string, opts: { level?: number; slot?: string; pair?: { from: string; to: string } } = {}): string {
  return `${part}|${prop}|${opts.level ?? 0}|${opts.slot ?? ''}|${opts.pair ? `${opts.pair.from}>${opts.pair.to}` : ''}`
}

/** 一条格式项的键（同 itemQueryKey）。 */
export function itemKeyOf(it: FormatItem): string {
  return itemQueryKey(it.part, it.prop, { ...(it.level !== undefined ? { level: it.level } : {}), ...(it.slot !== undefined ? { slot: it.slot } : {}), ...(it.pair ? { pair: it.pair } : {}) })
}

/** 纸张尺寸，pt。 */
export function paperSize(profile: Profile): { width: number; height: number } {
  const it = findItem(profile, '纸张', '纸张大小')
  const p = typeof it?.value === 'string' ? PAPER[it.value] : undefined
  if (!p) throw new Error(`档案 ${profile.id} 没有可用的纸张大小（纸张/纸张大小）`)
  return p
}

// ---------------------------------------------------------------- 校验

export interface ProfileProblem {
  id?: string
  message: string
}

/**
 * 运行时校验。结构（取值表）之外还查：id 唯一；各属性的值和单位对得上；段前段后有 pair 且部位一致；
 * 同一对部位只写一次；出处字段齐全；check 和本条的部位、值一致；版心的首行、末行、行距、行数自洽。
 * 返回问题清单，空数组表示通过。
 */
export function validateProfile(input: unknown): ProfileProblem[] {
  const parsed = ProfileSchema.safeParse(input)
  if (!parsed.success) {
    return parsed.error.issues.map((i) => {
      const idx = i.path[0] === 'items' && typeof i.path[1] === 'number' ? i.path[1] : undefined
      const id = idx !== undefined ? ((input as Profile).items?.[idx]?.id ?? `items[${idx}]`) : undefined
      return { ...(id ? { id } : {}), message: `${i.path.join('.')}: ${i.message}` }
    })
  }
  const p = parsed.data
  const out: ProfileProblem[] = []
  if (p.css !== undefined && typeof p.css !== 'string') out.push({ message: 'css 必须是字符串' })
  for (const [key, html] of Object.entries(p.pages ?? {})) {
    if (/<\s*script\b/i.test(html)) out.push({ id: key, message: 'pages 的 HTML 不允许有 <script>' })
    if (/(?:src|href)\s*=\s*["']?\s*(?:https?:|data:|file:|\/\/)/i.test(html) || /@import\s+[^;]*(?:https?:|\/\/)/i.test(html) || /url\(\s*["']?(?:https?:|data:|file:|\/\/)/i.test(html))
      out.push({ id: key, message: 'pages 的 HTML 不允许引用外部网址或 data/file 资源' })
  }
  const bad = (it: FormatItem, message: string) => out.push({ id: it.id, message })
  const ids = new Set<string>()
  const keys = new Set<string>()
  const pairs = new Set<string>()
  for (const it of p.items) {
    if (ids.has(it.id)) bad(it, 'id 重复')
    ids.add(it.id)
    // id 以 .front 结尾的是前置部分的值（SPEC 3.12），和正文那条不算重复
    const key = `${it.part}/${it.prop}/${it.level ?? 0}/${it.pair ? `${it.pair.from}>${it.pair.to}` : ''}${it.slot ? `/${it.slot}` : ''}${it.id.endsWith('.front') ? '/.front' : ''}`
    // “其他”是兜底，可以有多条；别的属性同一部位只能写一条，否则排版不知道用哪个
    if (keys.has(key) && it.prop !== '其他') bad(it, `同一部位同一属性写了两条（${key}）`)
    keys.add(key)

    switch (it.prop) {
      case '字号':
        if (itemSizePt(it) === undefined) bad(it, `字号写成“${it.value}”（${it.unit}）认不出；用字号名或磅值`)
        if (it.unit === '字号名' && typeof it.value === 'string' && normalizeSizeName(it.value) !== it.value)
          bad(it, `字号名请写成表里的写法（${normalizeSizeName(it.value) ?? '认不出'}）`)
        break
      case '加粗':
      case '斜体':
        if (typeof it.value !== 'boolean') bad(it, `${it.prop}的值要是 true / false`)
        break
      case '对齐':
        if (!(ALIGNS as readonly unknown[]).includes(it.value)) bad(it, `对齐的值要是 ${ALIGNS.join('、')} 之一`)
        break
      case '字体':
      case '西文字体':
        if (typeof it.value !== 'string' || !it.value) bad(it, '字体的值要是字体名')
        break
      case '首行缩进':
      case '悬挂缩进':
        if (typeof it.value !== 'number' || !['字符', '字', ...['磅', '厘米', '毫米', '英寸']].includes(it.unit))
          bad(it, '缩进要是数值，单位用字符、字或长度')
        break
      default:
        // 长度类属性：数值必须带长度单位；文字说明（如“表上方”）用单位“无”
        if (LENGTH_PROPS.has(it.prop) && itemPt(it) === undefined && it.unit !== '无' && it.unit !== '其他')
          bad(it, `${it.prop}要是长度（磅、厘米、毫米、英寸），文字说明的单位写“无”`)
    }
    if (it.prop === '段前' || it.prop === '段后') {
      if (!it.pair) bad(it, '段前、段后要写 pair（相邻两块的部位），值是基线到基线的距离')
      else {
        if (it.prop === '段前' && it.part !== it.pair.to) bad(it, '段前写在后一块上：part 要等于 pair.to')
        if (it.prop === '段后' && it.part !== it.pair.from) bad(it, '段后写在前一块上：part 要等于 pair.from')
        const pk = `${it.pair.from}>${it.pair.to}/${it.level ?? 0}${it.slot ? `/${it.slot}` : ''}`
        if (pairs.has(pk)) bad(it, `这一对部位（${pk}）已经在别的格式项里写过`)
        pairs.add(pk)
        if (itemPt(it) === undefined) bad(it, '基线距离要是长度')
      }
    } else if (it.pair) bad(it, '只有段前、段后可以写 pair')

    const s = it.source
    if (s.kind === 'spec' && !s.ref.quote.trim()) bad(it, '规范出处要带原句')
    if (s.kind === 'sample' && s.overrides && !s.overrides.why.trim()) bad(it, '和规范不一致时要写清楚为什么照范文')

    const c = it.check
    if (c) {
      if ('of' in c && c.of !== it.part && it.part !== '页边距') bad(it, `check 量的部位（${c.of}）和本条的部位不一致`)
      if (c.metric === 'gap') {
        if (!it.pair || c.from !== it.pair.from || c.to !== it.pair.to) bad(it, 'gap 的 from / to 要和 pair 一致')
        if (itemPt(it) !== undefined && Math.abs(itemPt(it)! - c.target) > 1e-6) bad(it, 'gap 的目标值要等于本条的值')
      }
      if ((c.metric === 'pitch' || c.metric === 'position' || c.metric === 'last-baseline' || c.metric === 'rule-thickness' || c.metric === 'rule-length' || c.metric === 'formula-right') && itemPt(it) !== undefined && Math.abs(itemPt(it)! - c.target) > 1e-6)
        bad(it, `${c.metric} 的目标值要等于本条的值`)
      if (c.metric === 'font-size' && itemSizePt(it) !== undefined && Math.abs(itemSizePt(it)! - c.target) > 1e-6)
        bad(it, 'font-size 的目标值要等于本条的字号')
      if ('tol' in c && !(c.tol >= 0)) bad(it, '容差不能是负数')
    }
  }
  // 版心自洽：末行 = 首行 + (行数 - 1) × 行距
  const first = findItem(p, '页边距', '上边距')
  const last = findItem(p, '页边距', '下边距')
  const lines = findItem(p, '正文', '数量')
  const pitch = findItem(p, '正文', '行距')
  if (first && last && lines && pitch && typeof lines.value === 'number') {
    const f = itemPt(first)
    const l = itemPt(last)
    const pt = itemPt(pitch)
    if (f !== undefined && l !== undefined && pt !== undefined && Math.abs(f + (lines.value - 1) * pt - l) > 0.05)
      out.push({ id: last.id, message: `版心不自洽：首行 ${f} + (${lines.value} - 1) × 行距 ${pt} ≠ 末行 ${l}` })
  }
  return out
}

/** 校验不过就抛错，过了返回带类型的档案。 */
export function parseProfile(input: unknown): Profile {
  const problems = validateProfile(input)
  if (problems.length) throw new Error(`档案校验失败：\n${problems.map((x) => `- ${x.id ? `${x.id}：` : ''}${x.message}`).join('\n')}`)
  return input as Profile
}

/**
 * 查规范原句：每条 spec 出处（含 sample 的 agrees、overrides）的 quote 都要在规范原文里逐字找到，空白不计。
 * 返回找不到的那些。
 */
export function checkQuotes(profile: Profile, specText: string): { id: string; quote: string }[] {
  const hay = specText.replace(/\s+/g, '')
  const miss: { id: string; quote: string }[] = []
  for (const it of profile.items) {
    const s = it.source
    const refs = s.kind === 'spec' ? [s.ref] : s.kind === 'sample' ? [s.agrees, s.overrides].filter((x) => x !== undefined) : []
    for (const r of refs) if (!hay.includes(r.quote.replace(/\s+/g, ''))) miss.push({ id: it.id, quote: r.quote })
  }
  return miss
}
