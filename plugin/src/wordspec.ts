/**
 * 第一轮拆出的规范项交给排版器之前，代码做的两件事（SPEC 5：模型只照规范原话交，数值换算归代码）。
 *
 * 一、整理写法（tidySpecItem，合并之前一条一条做）：
 *   - 数写成数：“两”“半”“一行半”、全角数字、“单倍”“双倍”；“30～36 磅”这样的范围取中间，note 里写明；
 *   - 字号名写成表里的写法（“小四号”“小4号”→“小四”）；
 *   - slot 只留小写字母、数字、连字符（子 agent 常写成中文，整份就校验不过）；
 *   - 段前段后没写是哪两块之间的，按“这一块和正文之间”配上；页眉距、页脚距边界换成页眉、页码的位置；
 *   - 排版器要数值、规范只写了文字说明的位置和线（“页码在页脚”“文武线”），改记成“其他”：清单里照样列出、照样标规范，
 *     不顶掉排版要用的那一条（顶掉了整本排不出来，排版员就去向用户要范文、要磅值）。
 *
 * 二、Word 说法换成档案的基线距离（wordToBaselines，合并之后整份做）。档案里纵向的值都是“基线到基线”“基线距纸张上沿”
 *   （SPEC 3.4），规范写的是 Word 的设置（几倍行距、段前 0.5 行、上边距 2.54 厘米、页眉距边界 1.5 厘米）。
 *   换算用引擎导出 Word 时的同一套模型（引擎 export/spacing.ts，这里反过来用；本机没有 Word，这套模型没在 Word 里验证过）：
 *     单倍行高 = 字号 × 1.3（中文）或 × 1.15（只有西文）；几倍行距 = 倍数 × 单倍行高；固定值就是那个值；
 *     基线距行顶 = 行高 / 2 + 0.36 × 字号；两段之间 = 前一段的段后 + 后一段的段前（相加）；段前段后的“1 行” = 正文的单倍行高；
 *     满页首行基线 = 上边距 + 正文一行的基线距行顶；每页行数 = ⌊(纸高 − 上边距 − 下边距) / 正文行距⌋；
 *     页眉基线 = 页眉距边界 + 页眉一行的基线距行顶；页码基线 = 纸高 − 页脚距边界 − 页码一行的基线距行底；
 *     另起一页的标题：页首的位置 = 上边距 + 段前 + 标题一行的基线距行顶。
 *   规范没写、由通用档案 generic-cn 补的段间距和页首位置，按 generic-cn 自己的版式还原成段间的空白，配上这份规范的字号、行距、
 *   页边距重算（不然规范把行距改成 20 磅，默认的“正文到正文 18 磅”会把行挤在一起）。范文量出来的值是实测，不动。
 *   换算过的项 say 照规范原话，note 写怎么算的。
 */
import type { Engine, FormatItem } from './engine.ts'

// ---------------------------------------------------------------- Word 的行（同引擎 export/spacing.ts 的假设 A、B、C；引擎没从入口导出这几个函数，这里照抄常数）

/** 有中文字体时单倍行高 / 字号；只有西文字体时。 */
const LINE_FACTOR_CJK = 1.3
const LINE_FACTOR_LATIN = 1.15
/** 基线比行框正中低多少个字号。 */
const BASELINE_SHIFT = 0.36

interface LineBox { size: number; cjk: boolean; line: { rule: 'auto' | 'exact' | 'atLeast'; value: number } }
const singleLine = (b: Pick<LineBox, 'size' | 'cjk'>) => b.size * (b.cjk ? LINE_FACTOR_CJK : LINE_FACTOR_LATIN)
function lineHeight(b: LineBox): number {
  const single = singleLine(b)
  if (b.line.rule === 'auto') return b.line.value * single
  if (b.line.rule === 'exact') return b.line.value
  return Math.max(b.line.value, single)
}
function lineMetrics(b: LineBox): { above: number; below: number } {
  const h = lineHeight(b)
  const above = h / 2 + BASELINE_SHIFT * b.size
  return { above, below: h - above }
}

type Prop = FormatItem['prop']

/** 一条规范项里 Word 的设置（换算前的原值）。 */
export type WordSetting =
  | { kind: 'pitch'; rule: 'auto' | 'exact' | 'atLeast'; value: number }
  | { kind: 'space'; side: 'before' | 'after'; pt?: number; lines?: number }
  | { kind: 'margin'; side: 'top' | 'bottom'; pt: number }
  | { kind: 'header'; pt: number }
  | { kind: 'footer'; pt: number }

const r2 = (v: number) => Math.round(v * 100) / 100
const LENGTH_UNITS = ['磅', '厘米', '毫米', '英寸'] as const
const isLength = (u: string): u is (typeof LENGTH_UNITS)[number] => (LENGTH_UNITS as readonly string[]).includes(u)

// ---------------------------------------------------------------- 数

const CN_DIGIT: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

function cnNumber(s: string): number | undefined {
  if (!s) return undefined
  if (s === '十') return 10
  const m = /^([一二两三四五六七八九])?十([一二三四五六七八九])?$/.exec(s)
  if (m) return (m[1] ? CN_DIGIT[m[1]]! : 1) * 10 + (m[2] ? CN_DIGIT[m[2]]! : 0)
  if (s.length === 1 && s in CN_DIGIT) return CN_DIGIT[s]
  return undefined
}

/**
 * 规范里的一个数：阿拉伯数字（全角也认）、中文数字（一、两、十二）、“半”“一行半”、“单倍”“双倍”、范围（“30～36”“18-24”，取中间）。
 * 认不出返回 undefined。
 */
export function parseAmount(raw: unknown): { value: number; range?: [number, number] } | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? { value: raw } : undefined
  if (typeof raw !== 'string') return undefined
  const s = raw.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0)).replace(/．/g, '.').replace(/\s+/g, '')
  if (/单倍/.test(s)) return { value: 1 }
  if (/双倍/.test(s)) return { value: 2 }
  const range = /(\d+(?:\.\d+)?)(?:[a-zA-Z磅厘米毫行字符个号]*)?[～~〜\-－—–至到](\d+(?:\.\d+)?)/.exec(s)
  if (range) {
    const a = Number(range[1])
    const b = Number(range[2])
    if (b > a) return { value: r2((a + b) / 2), range: [a, b] }
  }
  const num = /-?\d+(?:\.\d+)?/.exec(s)
  if (num) return { value: Number(num[0]) }
  const cn = /([零〇一二两三四五六七八九十]+)(?:个|行|字|磅|倍)?(半)?/.exec(s)
  if (cn) {
    const n = cnNumber(cn[1]!)
    if (n !== undefined) return { value: n + (cn[2] ? 0.5 : 0) }
  }
  if (/半/.test(s)) return { value: 0.5 }
  return undefined
}

// ---------------------------------------------------------------- 一、整理写法

/** 排版器要数值的“位置”（页首、页眉、页码的基线）：规范只写了文字的，不能顶掉排版要用的那条。 */
const NUMERIC_POSITION: ReadonlySet<string> = new Set(['页眉', '页码', '页脚', '正文', '一级标题', '二级标题', '三级标题', '四级标题', '目录', '英文目录', '中文摘要', '英文摘要', '参考文献', '致谢', '附录', '脚注'])
/** 长度类的属性（数值要带长度单位，或行、倍、字符）。 */
const NUMERIC_PROPS: ReadonlySet<string> = new Set(['行距', '段前', '段后', '首行缩进', '悬挂缩进', '上边距', '下边距', '左边距', '右边距', '页眉距', '页脚距', '装订线'])

const sanitizeSlot = (slot: string): string => {
  const s = slot.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '')
  if (/^[a-z0-9]/.test(s)) return s
  // 全是中文：取个稳定的短名（同一个词总是同一个 slot）
  let h = 0
  for (const ch of slot) h = (h * 31 + ch.codePointAt(0)!) >>> 0
  return `s${h.toString(36)}`
}

/**
 * 一条规范项整理成排版器认的写法（见文件头“一”）。返回整理过的格式项（原对象改过）和 Word 的设置（要在合并之后换算的）。
 * 只处理 source=spec 的项；别的原样返回。
 */
export function tidySpecItem(e: Engine, it: FormatItem): { item: FormatItem; word?: WordSetting } {
  // 规范项，和代码从 Word 模板、Word 范文读出的项（照 Word 的设置写的，换算同规范项）
  const wordTemplate = it.source.kind === 'sample' && !!it.source.ref && /\.(docx|doc)$/i.test(it.source.ref.file)
  if (it.source.kind !== 'spec' && !wordTemplate) return { item: it }
  const notes: string[] = it.note ? [it.note] : []
  if (it.slot !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(it.slot)) it.slot = sanitizeSlot(it.slot)
  if (it.slot === '') delete it.slot
  // 数
  const wantsNumber = NUMERIC_PROPS.has(it.prop) || ((it.prop === '位置' || it.prop === '线型') && (isLength(it.unit) || typeof it.value === 'number'))
  if (wantsNumber && typeof it.value !== 'number') {
    const a = parseAmount(it.value)
    if (a) {
      if (a.range) notes.push(`规范写的是 ${a.range[0]}～${a.range[1]}，取中间 ${a.value}`)
      it.value = a.value
      if (it.unit === '无' || it.unit === '其他') it.unit = it.prop === '首行缩进' || it.prop === '悬挂缩进' ? '字符' : it.prop === '行距' ? (/倍/.test(`${it.say}`) ? '倍' : '磅') : it.unit
    }
  } else if (typeof it.value === 'number' && typeof it.say === 'string') {
    // 子 agent 自己取了范围的一头：say 里有范围时照样取中间（说明写进 note）
    const a = NUMERIC_PROPS.has(it.prop) ? parseAmount(it.say) : undefined
    if (a?.range && (it.value === a.range[0] || it.value === a.range[1])) {
      notes.push(`规范写的是 ${a.range[0]}～${a.range[1]}，取中间 ${a.value}`)
      it.value = a.value
    }
  }
  // 字号
  if (it.prop === '字号') {
    if (typeof it.value === 'string') {
      const name = e.normalizeSizeName(it.value.replace(/字$/, ''))
      if (name) {
        it.value = name
        it.unit = '字号名'
      } else {
        const a = parseAmount(it.value)
        if (a && /磅|pt|^\s*[\d.]+\s*$/i.test(it.value)) {
          it.value = a.value
          it.unit = '磅'
        }
      }
    } else if (it.unit === '字号名') it.unit = '磅'
  }
  // 页眉距、页脚距边界 → 页眉、页码的位置
  let word: WordSetting | undefined
  if ((it.prop === '页眉距' || it.prop === '页脚距') && typeof it.value === 'number' && isLength(it.unit)) {
    const pt = e.toPt(it.value, it.unit)
    if (it.prop === '页眉距') {
      it.part = '页眉'
      word = { kind: 'header', pt }
    } else {
      it.part = '页码'
      word = { kind: 'footer', pt }
    }
    it.prop = '位置'
    delete it.slot
  } else if (it.prop === '位置' && (it.part === '页眉' || it.part === '页码' || it.part === '页脚') && typeof it.value === 'number' && isLength(it.unit) && !it.slot) {
    // 规范写页眉、页码的位置，说的都是距纸边多远（页眉距边界、页脚距边界）
    const pt = e.toPt(it.value, it.unit)
    word = it.part === '页眉' ? { kind: 'header', pt } : { kind: 'footer', pt }
    it.part = it.part === '页脚' ? '页码' : it.part
  } else if (it.prop === '位置' && NUMERIC_POSITION.has(it.part) && !(typeof it.value === 'number' && isLength(it.unit))) {
    it.prop = '其他'
  } else if (it.prop === '线型' && (it.part === '页眉' || it.part === '表格' || it.part === '脚注') && !(typeof it.value === 'number' && it.unit === '磅')) {
    it.prop = '其他'
  } else if (it.prop === '上边距' || it.prop === '下边距') {
    if (it.part === '页边距' && !it.slot && typeof it.value === 'number' && isLength(it.unit)) word = { kind: 'margin', side: it.prop === '上边距' ? 'top' : 'bottom', pt: e.toPt(it.value, it.unit) }
  } else if (it.prop === '行距' && typeof it.value === 'number') {
    const say = `${it.say}`.replace(/\s+/g, '')
    if (it.unit === '倍' || it.unit === '行' || (isLength(it.unit) && it.value <= 4 && /倍/.test(say) && !/磅|pt|厘米|cm|毫米|mm/i.test(say))) {
      it.unit = '倍'
      word = { kind: 'pitch', rule: 'auto', value: it.value }
    } else if (isLength(it.unit)) word = { kind: 'pitch', rule: /最小值|至少/.test(say) ? 'atLeast' : 'exact', value: e.toPt(it.value, it.unit) }
  } else if ((it.prop === '段前' || it.prop === '段后') && typeof it.value === 'number') {
    const side = it.prop === '段前' ? 'before' : 'after'
    if (it.unit === '行') word = { kind: 'space', side, lines: it.value }
    else if (isLength(it.unit)) word = { kind: 'space', side, pt: e.toPt(it.value, it.unit) }
    else if (it.value === 0) word = { kind: 'space', side, pt: 0 }
    // 没写是哪两块之间的：段前是“正文 → 这一块”，段后是“这一块 → 正文”；正文自己是正文和正文之间
    if (word && !it.pair) it.pair = side === 'before' ? { from: it.part === '正文' ? '正文' : '正文', to: it.part } : { from: it.part, to: '正文' }
    if (word && it.pair) it.part = side === 'before' ? it.pair.to : it.pair.from
  }
  if (it.prop !== '段前' && it.prop !== '段后' && it.pair) delete it.pair
  // 声明页的整页模板：排版器按这一份声明第一行的位置排这一页，位置只给标题（T）写；第一行写成小标题（H）的就是这份声明的标题，种类改成 T
  // （v3-p12-20261119-0303 有一篇“学位论文版权使用授权说明”写成了 H|，排版报“缺 声明页/位置（title）”，返工三次没解决）
  if (it.part === '声明页' && it.prop === '内容' && it.slot && DECL_SLOTS.has(it.slot) && typeof it.value === 'string' && /^H\|/.test(it.value)) {
    it.value = `T|${it.value.slice(2)}`
    notes.push('第一行是这一份声明的标题，种类按标题（T）排')
  }
  if (notes.length) it.note = notes.join('；')
  return { item: it, ...(word ? { word } : {}) }
}

/** 声明页/内容 当整页模板用的 slot（同 formatting.ts 的 DECL_TEMPLATE_SLOTS）。 */
const DECL_SLOTS = new Set(['original', 'copyright', 'ai'])

// ---------------------------------------------------------------- 二、换成基线距离

const own = (items: readonly FormatItem[], part: string, prop: string, slot?: string) =>
  items.find((i) => i.part === part && i.prop === prop && !i.pair && i.level === undefined && (i.slot ?? '') === (slot ?? '') && !i.id.endsWith('.front'))

interface Metrics { size: number; pitch: number; above: number; below: number }

/** 一份格式项里各部位一行的排法（字号、行距、基线在行里的位置）。 */
function metricsOf(e: Engine, items: readonly FormatItem[]) {
  const sizeOf = (part: string, slot?: string): number => {
    const it = own(items, part, '字号', slot) ?? own(items, part, '字号')
    const v = it ? e.itemSizePt(it) : undefined
    return v ?? (part === '正文' ? 12 : sizeOf('正文'))
  }
  const latinOnly = (part: string) => {
    const f = own(items, part, '字体')?.value
    return typeof f === 'string' && /times|arial|roman|helvetica/i.test(f)
  }
  const pitchOf = (part: string, slot?: string): number => {
    const it = own(items, part, '行距', slot) ?? own(items, part, '行距')
    const v = it ? e.itemPt(it) : undefined
    return v ?? (part === '正文' ? r2(sizeOf('正文') * 1.5) : pitchOf('正文'))
  }
  const m = (part: string, slot?: string): Metrics => {
    const size = sizeOf(part, slot)
    const pitch = pitchOf(part, slot)
    const lm = lineMetrics({ size, cjk: !latinOnly(part), line: { rule: 'exact', value: pitch } })
    return { size, pitch, above: lm.above, below: lm.below }
  }
  /** 单倍行距的一行（页眉、页码这类不排成段的） */
  const single = (part: string): Metrics => {
    const size = sizeOf(part)
    const lm = lineMetrics({ size, cjk: !latinOnly(part), line: { rule: 'auto', value: 1 } })
    return { size, pitch: lm.above + lm.below, above: lm.above, below: lm.below }
  }
  return { sizeOf, pitchOf, m, single, latinOnly }
}

const isStartRule = (v: unknown) => v === 'page' || v === 'odd-page'
const specRef = (it: FormatItem | undefined) => (it?.source.kind === 'spec' ? it.source.ref : undefined)

/** 通行做法的上下边距（generic-cn 的说法：上下 2.5 厘米）。 */
const DEFAULT_TB_PT = (25 * 72) / 25.4

/**
 * 合并好的格式项里，规范来的 Word 设置换成基线距离；generic-cn 补的段间距、页首位置按这份规范的行距重算（见文件头“二”）。
 * word：规范项 → 它的 Word 设置（tidySpecItem 给的）；extraSpace：同一对部位上被并掉的那条规范项的设置（如正文段前 0 和段后 0）。
 * defaults：generic-cn 的格式项（还原它自己的版式用）。返回新的格式项清单（原对象改过，有增删）。
 */
export function wordToBaselines(
  e: Engine,
  input: readonly FormatItem[],
  word: ReadonlyMap<FormatItem, WordSetting>,
  opts: { defaults?: readonly FormatItem[]; extraSpace?: readonly { item: FormatItem; word: WordSetting }[] } = {},
): FormatItem[] {
  let items = [...input]
  const paper = (() => {
    const p = own(items, '纸张', '纸张大小')?.value
    return (typeof p === 'string' && e.PAPER[p]) || e.PAPER.A4!
  })()
  const H = paper.height
  const wordOf = (it: FormatItem) => word.get(it)
  const isSpec = (it: FormatItem | undefined) => it?.source.kind === 'spec'
  const isDefault = (it: FormatItem | undefined) => it?.source.kind === 'default'
  const note = (it: FormatItem, s: string) => {
    it.note = it.note ? `${it.note}；${s}` : s
  }

  // 1. 行距：几倍、最小值换成磅；规范改了某部位字号时，generic-cn 默认的多倍行距与悬挂缩进跟着重算
  const gen = metricsOf(e, opts.defaults ?? [])
  /** generic-cn 原来的值（这一步可能做两遍：补回默认项以后再做一遍，按原值算，结果不变）。 */
  const genById = new Map((opts.defaults ?? []).map((it) => [it.id, it]))
  {
    const mo0 = metricsOf(e, items)
    for (const it of items) {
      const w = wordOf(it)
      if (w?.kind !== 'pitch') continue
      const size = mo0.sizeOf(it.part, it.slot)
      const h = lineHeight({ size, cjk: !mo0.latinOnly(it.part), line: { rule: w.rule, value: w.value } })
      if (w.rule === 'auto') note(it, `换算：${w.value} 倍 × 单倍行高 ${r2(size * (mo0.latinOnly(it.part) ? LINE_FACTOR_LATIN : LINE_FACTOR_CJK))} 磅（字号 ${size} 磅）= ${r2(h)} 磅`)
      else if (w.rule === 'atLeast') note(it, `换算：最小值 ${w.value} 磅，单倍行高 ${r2(size * LINE_FACTOR_CJK)} 磅，取大的 ${r2(h)} 磅`)
      it.value = r2(h)
      it.unit = '磅'
    }
    const mo1 = metricsOf(e, items)
    for (const it of items) {
      const orig = genById.get(it.id)
      if (!isDefault(it) || !orig) continue
      if (it.prop === '行距' && typeof orig.value === 'number' && orig.unit === '磅') {
        const say = String(orig.say ?? '').replace(/\s+/g, '')
        if (/按正文行距/.test(say)) {
          const bp = mo1.pitchOf('正文')
          if (Math.abs(bp - orig.value) > 0.005) { it.value = r2(bp); it.unit = '磅' }
          continue
        }
        const size = mo1.sizeOf(it.part, it.slot)
        const gSize = gen.sizeOf(it.part, it.slot)
        if (Math.abs(size - gSize) > 0.05 && gSize > 0) {
          const mult = /单倍/.test(say) ? 1 : /双倍/.test(say) ? 2 : (() => { const m = /(\d+(?:\.\d+)?)倍/.exec(say); return m ? Number(m[1]) : undefined })()
          const h = mult !== undefined
            ? lineHeight({ size, cjk: !mo1.latinOnly(it.part), line: { rule: 'auto', value: mult } })
            : orig.value * (size / gSize)
          it.value = r2(h)
          it.unit = '磅'
        }
      } else if (it.id === 'ref.hang' && typeof orig.value === 'number') {
        const size = mo1.sizeOf('参考文献')
        const gSize = gen.sizeOf('参考文献')
        if (Math.abs(size - gSize) > 0.05) { it.value = r2(size / 2); it.unit = '磅' }
      } else if (it.part === '封面' && it.prop === '段前' && it.slot && typeof orig.value === 'number' && orig.unit === '磅') {
        const slotKey = it.slot.replace(/-(?:before|after)$/, '')
        const size = mo1.sizeOf('封面', slotKey)
        const gSize = gen.sizeOf('封面', slotKey)
        if (size > gSize + 0.5) it.value = Math.max(orig.value, Math.ceil(size * 1.15))
      }
    }
  }
  const mo = metricsOf(e, items)
  const body = mo.m('正文')
  const genBody = gen.m('正文')

  // 2. 版心：上下边距 → 满页首行基线、每页行数、末行基线
  const topIt = own(items, '页边距', '上边距')
  const bottomIt = own(items, '页边距', '下边距')
  const linesIt = own(items, '正文', '数量')
  const pitchIt = own(items, '正文', '行距')
  const topW = topIt && wordOf(topIt)?.kind === 'margin' ? (wordOf(topIt) as { pt: number }).pt : undefined
  const bottomW = bottomIt && wordOf(bottomIt)?.kind === 'margin' ? (wordOf(bottomIt) as { pt: number }).pt : undefined
  // 范文实测的（基线距离）；代码从 Word 模板读的项（sample，带 Word 的设置）照规范项换算，不算在这里（P14）
  const sampled = (it: FormatItem | undefined) => it?.source.kind === 'sample' && typeof it.value === 'number' && !wordOf(it)
  const allSampled = sampled(topIt) && sampled(bottomIt) && !isSpec(pitchIt) && !isSpec(own(items, '正文', '字号'))
  const genFirst = own(opts.defaults ?? [], '页边距', '上边距')
  const genFirstPt = genFirst ? e.itemPt(genFirst) : undefined
  let T = topW ?? (sampled(topIt) ? (topIt!.value as number) - body.above : DEFAULT_TB_PT)
  let first = r2(T + body.above)
  // 档案里没有页面、正文这几项（只拆了一部分）就不动版心
  const hasPage = items.some((it) => it.part === '页边距' || (it.part === '正文' && (it.prop === '行距' || it.prop === '字号')))
  if (!allSampled && hasPage) {
    const B = bottomW ?? (sampled(bottomIt) ? H - (bottomIt!.value as number) - body.below : DEFAULT_TB_PT)
    const isDerivedLines =
      !!linesIt &&
      (/按(?:规范|通行)的页边距和(?:规范的)?行距算/.test(String(linesIt.say ?? '')) ||
        /^换算：/.test(String(linesIt.note ?? '')))
    const specLines =
      linesIt && isSpec(linesIt) && !isDerivedLines && typeof linesIt.value === 'number'
        ? (linesIt.value as number)
        : undefined
    const maxFit = Math.max(1, Math.floor((H - T - Math.min(B, DEFAULT_TB_PT)) / body.pitch + 0.01))
    let n = Math.max(1, specLines ?? Math.floor((H - T - B) / body.pitch + 0.01))
    let clampedSpecLines = false
    if (first + (n - 1) * body.pitch + body.below > H - Math.max(28, Math.min(B, 36))) {
      n = Math.min(n, maxFit)
      clampedSpecLines = true
    }
    const maxLast = H - Math.max(36, body.below + 24)
    while (n > 1 && r2(first + (n - 1) * body.pitch) > maxLast) {
      n -= 1
      clampedSpecLines = true
    }
    const last = r2(first + (n - 1) * body.pitch)
    const marginRef = specRef(topIt) ?? specRef(bottomIt)
    const fromSpec = topW !== undefined || bottomW !== undefined
    const how = `换算：上边距 ${r2(T)} 磅、下边距 ${r2(B)} 磅、正文行距 ${body.pitch} 磅（字号 ${body.size} 磅）：满页首行基线 ${first}，每页 ${n} 行，末行基线 ${last}`
    const setLen = (it: FormatItem | undefined, id: string, prop: Prop, value: number, say: string, check: FormatItem['check'], specSide: boolean) => {
      if (!it) {
        it = { id, part: '页边距', prop, say, value, unit: '磅', source: { kind: 'default', why: `规范没写${prop}，按通行的 2.5 厘米；${how}` } }
        items.push(it)
      } else if (!specSide && !sampled(it)) {
        it.source = { kind: 'default', why: `规范没写${prop}，按通行的 2.5 厘米；${how}` }
        it.say = `${prop} 2.5 厘米`
      }
      if (sampled(it) && Math.abs((it.value as number) - value) > 0.005) note(it, `按规范的行距重算：${how}`)
      if (specSide) note(it, how)
      it.value = value
      it.unit = '磅'
      it.check = check
      return it
    }
    setLen(topIt, 'page.top', '上边距', first, '上边距 2.5 厘米', { metric: 'position', of: '正文', target: first, tol: 0.6 }, topW !== undefined)
    setLen(bottomIt, 'page.bottom', '下边距', last, '下边距 2.5 厘米', { metric: 'last-baseline', of: '正文', target: last, tol: 0.6 }, bottomW !== undefined)
    // 每页行数：规范写了照规范（越界时钳制到纸高安全区）；派生出来的随字号、行距重算
    let lines = linesIt
    if (!lines) {
      lines = { id: 'body.lines', part: '正文', prop: '数量', say: `每页 ${n} 行`, value: n, unit: '行', source: { kind: 'default', why: how } }
      items.push(lines)
    }
    if (!isSpec(lines) || isDerivedLines || clampedSpecLines) {
      lines.value = n
      lines.unit = '行'
      lines.say = fromSpec ? `每页 ${n} 行（按规范的页边距和行距算）` : `每页 ${n} 行（按通行的页边距和规范的行距算）`
      if (!isSpec(lines) || isDerivedLines) {
        lines.source = fromSpec && marginRef ? { kind: 'spec', ref: marginRef } : { kind: 'default', why: how }
      }
      if (fromSpec || clampedSpecLines) lines.note = how
    }
    lines.check = { metric: 'lines-per-page', of: '正文', target: n, tol: 0 }
    // 脚注排到版心底（generic-cn 的脚注下沿 = 满页末行；若旧值已超过新末行也同步收紧）
    const fnBottom = own(items, '脚注', '下边距')
    if (fnBottom && (!isSpec(fnBottom) || (typeof fnBottom.value === 'number' && fnBottom.value > last))) fnBottom.value = last
  }
  // 左右边距：照写（排版器用的就是页边距），补上量法
  for (const [prop, metric] of [['左边距', 'margin-left'], ['右边距', 'margin-right']] as const) {
    const it = own(items, '页边距', prop)
    const v = it ? e.itemPt(it) : undefined
    if (it && isSpec(it) && v !== undefined) it.check = { metric, of: '正文', target: r2(v), tol: 0.6 }
  }
  T = first - body.above

  // 3. 段前段后：规范的 Word 设置相加（区分 slot，避免 slot=title 的标题间距覆盖段落间距）；generic-cn 补的按它自己的版式还原成段间空白再重算
  const space = new Map<string, number>() // `${part}|${slot}|before` → 磅
  const spaceKey = (part: string, slot: string | undefined, side: 'before' | 'after') => `${part}|${slot ?? ''}|${side}`
  const add = (it: FormatItem, w: WordSetting) => {
    if (w.kind !== 'space' || !it.pair) return
    const part = w.side === 'before' ? it.pair.to : it.pair.from
    const pt = w.pt ?? (w.lines ?? 0) * mo.single('正文').pitch
    space.set(spaceKey(part, it.slot, w.side), pt)
  }
  for (const it of items) {
    const w = wordOf(it)
    if (w) add(it, w)
  }
  for (const x of opts.extraSpace ?? []) add(x.item, x.word)
  const startsPage = (part: string) => isStartRule(own(items, part, '起始规则')?.value)
  const drop = new Set<FormatItem>()
  for (const it of items) {
    if ((it.prop !== '段前' && it.prop !== '段后') || !it.pair) continue
    const { from, to } = it.pair
    const w = wordOf(it)
    if (it.slot && w?.kind !== 'space') continue
    if (w?.kind === 'space') {
      // 另起一页的部位的段前（含摘要/目录等独立部分 slot=title 的标题段前）：变成它在页首的位置。
      // 目录条目除外：排版器里目录不带 slot 的“位置”是标题下面第一条目录的基线（render/parts/toc.ts）。
      const titledParts = new Set(['中文摘要', '英文摘要', '目录', '英文目录', '参考文献', '致谢', '附录', '成果清单'])
      if (w.side === 'before' && it.slot === 'title' && titledParts.has(it.part)) {
        const m = mo.m(it.part, 'title')
        const sb = space.get(spaceKey(it.part, 'title', 'before')) ?? 0
        const pos = r2(T + sb + m.above)
        for (const old of items) if (old !== it && old.part === it.part && old.prop === '位置' && old.slot === 'title' && !old.pair && !isSpec(old)) drop.add(old)
        it.prop = '位置'
        delete it.pair
        it.value = pos
        it.unit = '磅'
        note(it, `换算：${it.part}标题另起一页，页首基线 = 上边距 ${r2(T)} + 段前 ${r2(sb)} + 标题行基线距行顶 ${r2(m.above)} = ${pos} 磅`)
        it.check = { metric: 'position', of: it.part, target: pos, tol: 0.6, title: true }
        continue
      }
      if (w.side === 'after' && it.slot === 'title' && (it.part === '中文摘要' || it.part === '英文摘要')) {
        const targetPart = it.part
        const hasExplicitSpecGap = items.some((x) => x !== it && isSpec(x) && x.pair?.from === '一级标题' && x.pair?.to === targetPart && !x.slot)
        if (!hasExplicitSpecGap) {
          const a = mo.m(targetPart, 'title')
          const b = mo.m(targetPart)
          const after = space.get(spaceKey(targetPart, 'title', 'after')) ?? 0
          const before = space.get(spaceKey(targetPart, undefined, 'before')) ?? 0
          const g = r2(a.below + after + before + b.above)
          for (const old of items) if (old !== it && old.pair?.from === '一级标题' && old.pair?.to === targetPart && !old.slot && !isSpec(old)) drop.add(old)
          delete it.slot
          it.prop = '段前'
          it.pair = { from: '一级标题', to: targetPart }
          it.value = g
          it.unit = '磅'
          note(it, `换算：${targetPart}标题到${targetPart}正文首行基线距离 = 标题行底到基线 ${r2(a.below)} + 段后 ${r2(after)} + 段前 ${r2(before)} + 正文行顶到基线 ${r2(b.above)} = ${g} 磅`)
          it.check = { metric: 'gap', from: '一级标题', to: targetPart, target: g, tol: 0.6 }
          continue
        }
      }
      if (w.side === 'before' && !titledParts.has(to) && startsPage(to) && from !== to && !it.slot) {
        const m = mo.m(to)
        const sb = space.get(spaceKey(to, undefined, 'before')) ?? 0
        const pos = r2(T + sb + m.above)
        for (const old of items) if (old !== it && old.part === to && old.prop === '位置' && !old.pair && !old.slot && !isSpec(old)) drop.add(old)
        it.prop = '位置'
        delete it.pair
        it.value = pos
        it.unit = '磅'
        note(it, `换算：这一块另起一页，页首的位置 = 上边距 ${r2(T)} + 段前 ${r2(sb)} + 一行里基线距行顶 ${r2(m.above)} = ${pos} 磅`)
        it.check = { metric: 'position', of: to, target: pos, tol: 0.6 }
        continue
      }
      const fromSlot = it.slot && from === it.part ? it.slot : undefined
      const toSlot = it.slot && to === it.part ? it.slot : undefined
      const a = mo.m(from, fromSlot)
      const b = mo.m(to, toSlot)
      const after = space.get(spaceKey(from, fromSlot, 'after')) ?? 0
      const before = space.get(spaceKey(to, toSlot, 'before')) ?? 0
      const g = r2(a.below + after + before + b.above)
      note(it, `换算：前一块行底到基线 ${r2(a.below)} + 段后 ${r2(after)} + 段前 ${r2(before)} + 后一块行顶到基线 ${r2(b.above)} = 相邻两行基线相距 ${g} 磅`)
      it.value = g
      it.unit = '磅'
      continue
    }
    const orig = genById.get(it.id)
    if (!isDefault(it) || !orig || e.itemPt(orig) === undefined) continue
    // generic-cn 补的：还原成它版式里的段间空白，再按这份格式的字号行距重算；规范写了某一边的段前段后，用规范的
    const ga = gen.m(from)
    const gb = gen.m(to)
    const gap0 = e.itemPt(orig)!
    const restored = Math.max(0, gap0 - ga.below - gb.above)
    const specAfter = space.get(spaceKey(from, undefined, 'after'))
    const specBefore = space.get(spaceKey(to, undefined, 'before'))
    const extra = specAfter !== undefined || specBefore !== undefined ? (specAfter ?? 0) + (specBefore ?? 0) : restored
    const a = mo.m(from)
    const b = mo.m(to)
    const g = r2(a.below + extra + b.above)
    if (Math.abs(g - gap0) > 0.005) {
      it.value = g
      it.unit = '磅'
    }
  }
  // generic-cn 补的页首位置（章标题、摘要标题、目录……）：跟着版心挪
  if (genFirstPt !== undefined) {
    const shift = first - genFirstPt
    for (const it of items) {
      const orig = genById.get(it.id)
      if (it.prop !== '位置' || !isDefault(it) || !orig || drop.has(it) || it.pair || typeof orig.value !== 'number' || orig.unit !== '磅') continue
      if (['页眉', '页码', '页脚', '脚注', '正文', '页边距'].includes(it.part) || orig.value > 300) continue
      it.value = r2(orig.value + shift)
    }
  }
  // 目录第一条跟着目录标题走（目录标题按一级标题的位置排）：通用档案补的目录位置 = 档案里一级标题的位置 + 通用档案里两者的差。
  // P13：以前只跟着版心挪，规范把章标题定得低时（开发集两所学校）目录第一条跑到了目录标题上面，排版报“目录校准页对不上”
  {
    const toc = own(items, '目录', '位置')
    const h1 = own(items, '一级标题', '位置')
    const gToc = own(opts.defaults ?? [], '目录', '位置')
    const gH1 = own(opts.defaults ?? [], '一级标题', '位置')
    if (toc && h1 && isDefault(toc) && !drop.has(toc) && !drop.has(h1) && typeof h1.value === 'number' && h1.unit === '磅' && typeof gToc?.value === 'number' && gToc.unit === '磅' && typeof gH1?.value === 'number' && gH1.unit === '磅') {
      const v = r2(h1.value + gToc.value - gH1.value)
      if (v !== toc.value) {
        note(toc, `目录第一条跟着目录标题（一级标题位置 ${h1.value} 磅）走：加通用档案里两者的差 ${r2(gToc.value - gH1.value)} 磅 = ${v} 磅`)
        toc.value = v
        toc.unit = '磅'
        if (toc.check?.metric === 'position') toc.check = { ...toc.check, target: v }
      }
    }
  }

  // 4. 页眉距、页脚距边界 → 页眉、页码的基线
  let headerShift = 0
  const genHeader = own(opts.defaults ?? [], '页眉', '位置')
  for (const it of items) {
    const w = wordOf(it)
    if (w?.kind === 'header') {
      const m = mo.single('页眉')
      const v = r2(w.pt + m.above)
      if (typeof genHeader?.value === 'number') headerShift = v - genHeader.value
      for (const old of items) if (old !== it && old.part === '页眉' && old.prop === '位置' && !old.pair && !old.slot && !old.id.endsWith('.front') && !isSpec(old)) drop.add(old)
      note(it, `换算：页眉距边界 ${r2(w.pt)} 磅 + 页眉一行（单倍行距）里基线距行顶 ${r2(m.above)} = 页眉基线 ${v} 磅`)
      it.value = v
      it.unit = '磅'
      it.check = { metric: 'position', of: '页眉', target: v, tol: 0.6 }
    } else if (w?.kind === 'footer') {
      const m = mo.single('页码')
      const v = r2(H - w.pt - m.below)
      for (const old of items) if (old !== it && old.part === '页码' && old.prop === '位置' && !old.pair && !old.slot && !old.id.endsWith('.front') && !isSpec(old)) drop.add(old)
      note(it, `换算：纸高 ${r2(H)} − 页脚距边界 ${r2(w.pt)} − 页码一行（单倍行距）里基线距行底 ${r2(m.below)} = 页码基线 ${v} 磅`)
      it.value = v
      it.unit = '磅'
      it.check = { metric: 'position', of: '页码', target: v, tol: 0.6 }
    }
  }
  // 页眉线：跟着页眉挪；规范只写了粗细的，位置和宽出量照通用档案
  {
    const ruleIt = own(items, '页眉', '线型')
    const genRule = own(opts.defaults ?? [], '页眉', '线型')
    const target = genRule?.check?.metric === 'rule' ? genRule.check.target : undefined
    if (ruleIt && target) {
      if (isSpec(ruleIt) && typeof ruleIt.value === 'number') ruleIt.check = { metric: 'rule', of: '页眉', target: { ...target, top: r2(target.top + headerShift), thickness: ruleIt.value }, tol: 0.6 }
      else if (ruleIt.check?.metric === 'rule' && genById.get(ruleIt.id)) ruleIt.check = { ...ruleIt.check, target: { ...ruleIt.check.target, top: r2(target.top + headerShift) } }
    }
  }
  items = items.filter((it) => !drop.has(it))
  // 改过值的项，量法的目标跟着改（generic-cn 自己写了量法的那些）
  for (const it of items) {
    const c = it.check
    if (!c || typeof it.value !== 'number' || !('target' in c) || typeof c.target !== 'number') continue
    if (c.metric === 'gap' || c.metric === 'pitch' || c.metric === 'position' || c.metric === 'last-baseline' || c.metric === 'lines-per-page') {
      const v = c.metric === 'lines-per-page' ? it.value : e.itemPt(it)
      if (v !== undefined) (c as { target: number }).target = r2(v)
    } else if (c.metric === 'indent' && (it.unit === '字符' || it.unit === '字')) {
      ;(c as { target: number }).target = r2(it.value * mo.sizeOf(it.part, it.slot))
    }
  }
  return items
}
