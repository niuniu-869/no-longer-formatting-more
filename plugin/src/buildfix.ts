/**
 * 排版这一步报错时代码能做的几件无歧义的规整，和给返工子 agent 看的材料（SPEC 5.4“排版报错进返工环”）。
 * 代码只做没有第二种读法的事：字体名按字体表认（大小写、空格、连字符不算）；引擎报缺的排版必需项从通用档案补。
 * 别的（值不合理、部位认错、自定义样式写坏）交给子 agent 带着报错去改，代码不逐个打补丁。
 */
import type { FormatItem, Profile } from './engine.ts'

const FONT_PROPS: ReadonlySet<string> = new Set(['字体', '西文字体'])

/** 字体名比较用的键：不区分大小写，去掉空格（含全角）和连字符。 */
export const fontKey = (s: string) => s.toLowerCase().replace(/[\s　\-‐‑–—－]/g, '')

const where = (it: FormatItem) => `${it.part}/${it.prop}${it.level !== undefined ? ` level ${it.level}` : ''}${it.slot ? ` ${it.slot}` : ''}`

/** 常见中文 GB2312 / GBK / 英文别名 → 标准字体名（仅在字体表真有该标准字体时规整）。 */
const CJK_FONT_CANONICAL: readonly [RegExp, string][] = [
  [/^(?:楷体|kaiti|simkai)[-_]?(?:gb2312|gbk|sc)?$/i, '楷体'],
  [/^(?:仿宋体?|fangsong)[-_]?(?:gb2312|gbk|sc)?$/i, '仿宋'],
  [/^(?:宋体|simsun|nsimsun)[-_]?(?:gb2312|gbk|sc)?$/i, '宋体'],
  [/^(?:黑体|simhei)[-_]?(?:gb2312|gbk|sc)?$/i, '黑体'],
]

/**
 * 档案里的字体名按字体表规整（“Times NewRoman”“times new roman”“TimesNewRoman”都认成表里的 Times New Roman；
 * “楷体_GB2312”“仿宋_GB2312”在字体表有楷体、仿宋时规整成表里的楷体、仿宋）。
 * 表里本来就有的、按键也认不出的不动。返回改了哪几项（一项一句）。
 */
export function tidyFontNames(profile: Profile, fonts: readonly string[]): { profile: Profile; changed: string[] } {
  const have = new Set(fonts)
  const byKey = new Map(fonts.map((f) => [fontKey(f), f]))
  const resolveFont = (raw: string, prop: string): string | undefined => {
    const direct = byKey.get(fontKey(raw))
    if (direct) return direct
    if (prop === '西文字体') return undefined
    const compact = raw.trim().replace(/\s+/g, '')
    const cjk = CJK_FONT_CANONICAL.find(([rx]) => rx.test(compact))?.[1]
    return cjk && have.has(cjk) ? cjk : undefined
  }
  const changed: string[] = []
  const items = profile.items.map((it) => {
    if (!FONT_PROPS.has(it.prop) || typeof it.value !== 'string' || have.has(it.value)) return it
    const hit = resolveFont(it.value, it.prop)
    if (!hit) return it
    changed.push(`${where(it)}：字体名“${it.value}”按字体表规整成“${hit}”`)
    const check = it.check && 'target' in it.check && it.check.target === it.value ? { ...it.check, target: hit } : it.check
    return { ...it, value: hit, ...(check ? { check } : {}) } as FormatItem
  })
  return changed.length ? { profile: { ...profile, items }, changed } : { profile, changed }
}

/** Word 把上标、下标的字缩到字号的约三分之二排（规范说“小四号上标”，印出来的上标字约 8 磅）。 */
export const WORD_SCRIPT_SCALE = 2 / 3

/**
 * 引用标注排成上标、字号写得和正文一样大（或更大）：规范说的是 Word 的写法（“序号用小4号字、上角标”，在 Word 里这一段字设小四再设上标，
 * 印出来按约三分之二排）。排版器把“引用标注/字号”当成上标印出来的字号，照 12 磅排上标会抬出行框：页首那一行的上标墨迹画到上一页底边外，
 * 文字层多出“[ ]”，整本文字核对对不上（P15：两所学校的校准页“多出 711 行”，一所排版返工 4 次没交、一所并进后交的格式整批没收）。
 * 这里换成 Word 印出来的字号（三分之二，取到 0.5 磅），量法跟着值走；原来的说法留在 say 里。只改位置是上标的；平排、照原稿的不动。
 */
export function wordScriptSize(e: { itemSizePt(it: FormatItem): number | undefined }, profile: Profile): { profile: Profile; notes: string[] } {
  const find = (part: string, prop: string) => profile.items.find((it) => it.part === part && it.prop === prop && !it.slot && !it.pair && it.level === undefined)
  const pos = find('引用标注', '位置')
  const size = find('引用标注', '字号')
  const body = find('正文', '字号')
  if (pos?.value !== 'super' || !size || !body) return { profile, notes: [] }
  const pt = e.itemSizePt(size)
  const bodyPt = e.itemSizePt(body)
  if (pt === undefined || bodyPt === undefined || pt < 0.95 * bodyPt) return { profile, notes: [] }
  const to = Math.round(pt * WORD_SCRIPT_SCALE * 2) / 2
  const note = `引用标注/字号：上标写成 ${String(size.value)}（${pt} 磅，和正文一样大），按 Word 的上标印出来约三分之二排成 ${to} 磅`
  const items = profile.items.map((it) => {
    if (it !== size) return it
    const check = it.check && it.check.metric === 'font-size' ? { ...it.check, target: to } : it.check
    return { ...it, value: to, unit: '磅', say: `${String(it.say ?? it.value)}（上标，按 Word 印出来的 ${to} 磅）`, ...(check ? { check } : {}) } as FormatItem
  })
  return { profile: { ...profile, items }, notes: [note] }
}

/**
 * 字体表里没有的字体（规整字体名之后还对不上）：这一项换成通行做法的字体、改成新的 id 记 default，原来那一条从档案里拿掉。
 * 交付时拆格式档案里有、成品档案里没有的那一条列进“需要你复核”（honest.ts 的兜底），不会被当成“按规范核对通过”。
 * 冒烟真跑：循环里并进后交的格式时，规范要的“方正小标宋简体”本机没有，整次重排报错没收，后交的 371 项全没并进去。
 */
export function substituteMissingFonts(profile: Profile, fonts: readonly string[], generic: readonly FormatItem[]): { profile: Profile; notes: string[] } {
  const have = new Set(fonts)
  const notes: string[] = []
  /**
   * 同一类的字体（华文楷体 → 楷体，华文仿宋 → 仿宋，Noto Sans → 黑体，Noto Serif、方正小标宋 → 宋体，TeX Gyre Termes → Times New Roman）。
   * P14 曾把楷体排除是因为当时 wordspec 二次换算把段间距算成 12.72 磅撞上上标；根因修复后楷体正常映射到本机楷体字库（P17a 第 11 项）。
   */
  const family = (name: string, prop: string): string | undefined => {
    const x = name.toLowerCase()
    if (prop !== '西文字体') {
      if (/楷|kai/.test(x)) return '楷体'
      if (/仿宋|fangsong/.test(x)) return '仿宋'
      if (/黑|hei|sans|gothic/.test(x)) return '黑体'
      if (/宋|song|serif|ming/.test(x)) return '宋体'
    }
    if (/times|termes/.test(x)) return 'Times New Roman'
    if (/arial|helvetica/.test(x)) return 'Arial'
    return undefined
  }
  const fallback = (it: FormatItem): string | undefined => {
    const g = generic.find((x) => x.part === it.part && x.prop === it.prop && (x.level ?? 0) === (it.level ?? 0) && (x.slot ?? '') === (it.slot ?? ''))
    const cands = [family(String(it.value), it.prop), typeof g?.value === 'string' ? g.value : undefined, it.prop === '西文字体' ? 'Times New Roman' : '宋体', fonts[0]]
    return cands.find((x): x is string => !!x && have.has(x))
  }
  const items = profile.items.map((it) => {
    if (!FONT_PROPS.has(it.prop) || typeof it.value !== 'string' || have.has(it.value)) return it
    const to = fallback(it)
    if (!to) return it
    const asked = it.source.kind === 'spec' ? '规范要' : '模板、范文用的是'
    notes.push(`${where(it)}：${asked}“${it.value}”，本机字体表里没有，这一版按“${to}”排（列进需要你复核）`)
    const { check: _check, ...rest } = it
    return { ...rest, id: `${it.id}.local-font`, value: to, say: `${to}（本机没有“${it.value}”）`, source: { kind: 'default', why: `${asked}“${it.value}”，本机字体表里没有，按“${to}”排` } } as FormatItem
  })
  return notes.length ? { profile: { ...profile, items }, notes } : { profile, notes }
}

/**
 * 规范、模板按左、中、右写了页眉页脚的内容（带 slot），通行做法那条不带 slot 的内容就不排（排版器会把它排在中间，和左右两段叠在一起），
 * 同时通行做法的“页眉居中对齐”（header.align）也拿掉（左右两栏页眉不是居中，留着会误报对齐不符）；
 * 规范写了不带 level 的目录段前时，通行做法的 level=1 目录段前（toc.first-gap）也拿掉。
 */
export function dropShadowedDefaults(profile: Profile): { profile: Profile; dropped: string[] } {
  const slotted = new Set(profile.items.filter((it) => it.prop === '内容' && it.slot && it.source.kind !== 'default').map((it) => it.part))
  const headerLR = profile.items.some((it) => it.part === '页眉' && it.prop === '内容' && (it.slot === 'left' || it.slot === 'right') && it.source.kind !== 'default')
  const tocGap = profile.items.some((it) => it.part === '目录' && (it.prop === '段前' || it.prop === '段后') && it.level === undefined && it.source.kind !== 'default')
  const dropped = profile.items.filter((it) => {
    if (it.source.kind !== 'default') return false
    if (it.prop === '内容' && !it.slot && slotted.has(it.part)) return true
    if (headerLR && it.part === '页眉' && it.prop === '对齐' && !it.slot) return true
    if (tocGap && it.part === '目录' && it.prop === '段前' && it.level === 1 && !it.slot) return true
    return false
  })
  if (!dropped.length) return { profile, dropped: [] }
  const ids = new Set(dropped.map((it) => it.id))
  return { profile: { ...profile, items: profile.items.filter((it) => !ids.has(it.id)) }, dropped: dropped.map((it) => it.id) }
}

/** 同一格式项的键（部位、属性、级别、slot，段前段后再加 pair）。 */
export const itemKey = (it: FormatItem) => `${it.part}|${it.pair ? `pair:${it.pair.from}>${it.pair.to}` : `${it.prop}|${it.level ?? 0}`}|${it.slot ?? ''}`

/**
 * 引擎报缺的排版必需项（ProfileUnusableError.missing，形如“部位/属性（说明）”）从通用档案补：同部位同属性、档案里还没有的项照搬。
 * 通用档案的项出处是 default（界面上标“规范没写·按通行做法”）。通用档案里也没有的不补，留给子 agent。
 */
export function fillMissing(items: readonly FormatItem[], missing: readonly string[], defaults: readonly FormatItem[]): { items: FormatItem[]; filled: string[] } {
  const out = [...items]
  const filled: string[] = []
  for (const m of missing) {
    const [part, rest] = m.split('/')
    const prop = rest?.split(/[（(\s]/)[0]
    if (!part || !prop) continue
    for (const d of defaults.filter((it) => it.part === part && it.prop === prop && !out.some((g) => itemKey(g) === itemKey(it)))) {
      out.push(d)
      if (!filled.includes(m)) filled.push(m)
    }
  }
  return { items: out, filled }
}

/** 报错里点到的格式项：报错里出现的部位名、引号里的值；目录的标题按一级标题排，点到目录时连一级标题一起给。 */
export function relatedItems(profile: Profile, message: string, max = 80): FormatItem[] {
  const parts = new Set<string>()
  for (const p of new Set(profile.items.map((it) => it.part))) if (message.includes(p)) parts.add(p)
  if (parts.has('目录')) parts.add('一级标题')
  if (parts.has('页眉') || parts.has('页码')) parts.add('页边距')
  const quoted = [...message.matchAll(/[“"]([^”"]+)[”"]/g)].map((m) => m[1]!)
  const hit = profile.items.filter((it) => parts.has(it.part) || (typeof it.value === 'string' && quoted.includes(it.value)))
  const base = hit.length ? hit : profile.items.filter((it) => ['页边距', '正文', '一级标题'].includes(it.part))
  return base.slice(0, max)
}

/** 给子 agent 看的一行：id｜部位/属性｜值 单位｜规范说法｜出处。 */
export function itemLine(it: FormatItem): string {
  return `${it.id}｜${where(it)}${it.pair ? ` ${it.pair.from}>${it.pair.to}` : ''}｜${JSON.stringify(it.value)} ${it.unit}｜${it.say}｜${it.source.kind}`
}

/** 排出来了但有问题（文字对不上、版面冲突）：给子 agent 看的说明、问题有多少（越少越好）、是不是只像引擎自己生成的编号之类的误判。 */
export interface LayoutProblem {
  message: string
  score: number
  /** 对不上的只有编号、符号这类没有文字的行（多半是引擎生成的编号认错了），不让子 agent 改格式凑合，如实报。 */
  engineOnly: boolean
}

/** 引擎生成的编号、符号一类的行：没有汉字、没有字母（①、[3]、12、—— 之类）。 */
const numberingOnly = (text: string) => !/[\p{Script=Han}\p{L}]/u.test(text.replace(/[①-⑳㉑-㊿]/g, ''))

/**
 * 整本排出来以后代码查得出的问题：render 报的文字对不上（text.unmatched、text.missing），
 * 以及明显的版面冲突——页眉基线落进正文首行的高度里（页眉/位置 比 页边距/上边距 减正文字号还低）。
 * 没问题返回 undefined。
 */
export function layoutProblem(
  e: { itemPt(it: FormatItem): number | undefined; itemSizePt(it: FormatItem): number | undefined },
  profile: Profile,
  text: { same: boolean; unmatched?: readonly { page: number; baseline: number; text: string }[]; missing?: readonly string[] },
): LayoutProblem | undefined {
  const lines: string[] = []
  const find = (part: string, prop: string) => profile.items.find((it) => it.part === part && it.prop === prop && !it.slot && !it.pair && it.level === undefined)
  const header = find('页眉', '位置')
  const top = find('页边距', '上边距')
  const size = find('正文', '字号')
  const h = header ? e.itemPt(header) : undefined
  const t = top ? e.itemPt(top) : undefined
  const s = size ? e.itemSizePt(size) : undefined
  let conflict = false
  if (h !== undefined && t !== undefined && s !== undefined && h > t - s) {
    conflict = true
    lines.push(`版面冲突：页眉基线 ${h} 磅（${header!.id}）落进了正文首行的高度里（正文首行基线 ${t} 磅，正文字号 ${s} 磅，首行顶约在 ${Math.round((t - s) * 100) / 100} 磅），页眉和正文首行会叠成一行。`)
  }
  const unmatched = text.unmatched ?? []
  const missing = text.missing ?? []
  if (!text.same || unmatched.length || missing.length) {
    lines.push(`文字核对对不上：PDF 里有 ${unmatched.length} 行和原稿对不上，原稿里有 ${missing.length} 处在 PDF 里没找到。`)
    for (const u of unmatched.slice(0, 12)) lines.push(`- 第 ${u.page} 页，基线 ${Math.round(u.baseline * 100) / 100} 磅：“${[...u.text].slice(0, 40).join('')}”`)
    if (missing.length) lines.push(`- 没找到的块：${missing.slice(0, 12).join('、')}`)
    if (!unmatched.length && !missing.length) lines.push('- 行都对上了，但有字没排出来（缺字）')
  }
  if (!lines.length) return undefined
  // 没有冲突、没有缺块、对不上的只有编号符号（或只是缺字）：不是格式能修的
  const engineOnly = !conflict && !missing.length && unmatched.every((u) => numberingOnly(u.text))
  return { message: lines.join('\n'), score: unmatched.length + missing.length + (conflict ? 1 : 0), engineOnly }
}

/** 两版档案差在哪（按 id）：加了、去了、改了值的项，css、pages 变了没有。给 result.json 记“改了什么”。 */
export function profileDiff(before: Profile, after: Profile, max = 20): string[] {
  const out: string[] = []
  const a = new Map(before.items.map((it) => [it.id, it]))
  const b = new Map(after.items.map((it) => [it.id, it]))
  for (const [id, it] of b) {
    const old = a.get(id)
    if (!old) out.push(`加了 ${where(it)} = ${JSON.stringify(it.value)} ${it.unit}`)
    else if (JSON.stringify(old.value) !== JSON.stringify(it.value) || old.unit !== it.unit) out.push(`${where(it)}：${JSON.stringify(old.value)} ${old.unit} → ${JSON.stringify(it.value)} ${it.unit}`)
    else if (JSON.stringify(old) !== JSON.stringify(it)) out.push(`改了 ${where(it)} 的说明或量法`)
  }
  for (const [id, it] of a) if (!b.has(id)) out.push(`去掉了 ${where(it)}（${JSON.stringify(it.value)} ${it.unit}）`)
  const extra = (p: Profile) => p as Profile & { css?: string; pages?: Record<string, string> }
  if ((extra(before).css ?? '') !== (extra(after).css ?? '')) out.push('改了档案里的 css')
  if (JSON.stringify(extra(before).pages ?? {}) !== JSON.stringify(extra(after).pages ?? {})) out.push('改了档案里的固定页 pages')
  return out.length > max ? [...out.slice(0, max), `……另有 ${out.length - max} 处`] : out
}

/**
 * 排版前核对档案里互相关联的几何数值（P13 第 5 类）。开发集两所学校的档案里目录第一条的位置在目录标题上面，
 * 排版器报“目录校准页对不上（多半是字体问题）”，返工了五分钟才找到。现在排版前由代码先查：
 * - 目录第一条（目录/位置）要在目录标题（按一级标题/位置排）下面至少 0.8 个条目字号；
 * - 页眉的基线（页眉/位置）要在正文首行的顶上面（上边距 − 正文字号）；
 * - 各级标题到正文的距离（一级标题>正文 这类段前段后，已换成基线距离）至少半个正文字号。
 * 每一处冲突写明是哪两项、各是多少；change 是该改的那一项（规范来的项由子 agent 改，通用档案、范文来的由代码按 fix 改）。
 */
export interface GeometryConflict {
  /** 该改的那一项和它对照的那一项。 */
  change: FormatItem
  against: FormatItem
  /** change 是规范（或用户）定的：要退给子 agent；不是的由代码改成 fix。 */
  spec: boolean
  fix?: number
  message: string
}

type Pt = { itemPt(it: FormatItem): number | undefined; itemSizePt(it: FormatItem): number | undefined }
/** 另起一页、首行位置写在“位置”上的部分（各自的标题，或这一部分的第一行）。 */
const START_PARTS: ReadonlySet<string> = new Set(['一级标题', '目录', '英文目录', '图表清单', '符号说明', '中文摘要', '英文摘要', '参考文献', '致谢', '附录', '成果清单', '声明页'])
const r2b = (v: number) => Math.round(v * 100) / 100

export function geometryProblems(e: Pt, profile: Profile, generic: readonly FormatItem[] = []): GeometryConflict[] {
  const find = (items: readonly FormatItem[], part: string, prop: string) => items.find((it) => it.part === part && it.prop === prop && !it.slot && !it.pair && it.level === undefined && !it.id.endsWith('.front'))
  const pt = (it: FormatItem | undefined) => (it ? e.itemPt(it) : undefined)
  const sizeOf = (items: readonly FormatItem[], part: string) => { const it = find(items, part, '字号'); return it ? e.itemSizePt(it) : undefined }
  const fixed = (it: FormatItem) => it.source.kind === 'spec' || it.source.kind === 'user'
  const out: GeometryConflict[] = []
  const bodySize = sizeOf(profile.items, '正文') ?? 12
  // 目录标题和第一条
  const toc = find(profile.items, '目录', '位置')
  const h1 = find(profile.items, '一级标题', '位置')
  const tocPt = pt(toc)
  const h1Pt = pt(h1)
  if (toc && h1 && tocPt !== undefined && h1Pt !== undefined) {
    const size = sizeOf(profile.items, '目录') ?? bodySize
    if (tocPt - h1Pt < 0.8 * size) {
      const gGap = (pt(find(generic, '目录', '位置')) ?? Number.NaN) - (pt(find(generic, '一级标题', '位置')) ?? Number.NaN)
      const gap = Number.isFinite(gGap) && gGap >= 0.8 * size ? gGap : 2 * size
      out.push({
        change: toc, against: h1, spec: fixed(toc), fix: r2b(h1Pt + gap),
        message: `${toc.id}：目录第一条的位置 ${r2b(tocPt)} 磅在目录标题（按一级标题的位置 ${r2b(h1Pt)} 磅排，${h1.id}）${tocPt < h1Pt ? '上面' : '下面只差 ' + r2b(tocPt - h1Pt) + ' 磅'}，不到一个条目字号（${size} 磅），第一条会被顶进标题那一行；目录/位置要比一级标题/位置大至少一行`,
      })
    }
  }
  // 页眉和正文首行
  const header = find(profile.items, '页眉', '位置')
  const top = find(profile.items, '页边距', '上边距')
  const hPt = pt(header)
  const tPt = pt(top)
  if (header && top && hPt !== undefined && tPt !== undefined && hPt > tPt - bodySize) {
    const gH = pt(find(generic, '页眉', '位置'))
    const gT = pt(find(generic, '页边距', '上边距'))
    const gS = sizeOf(generic, '正文') ?? bodySize
    const room = gH !== undefined && gT !== undefined && gT - gS - gH > 0 ? gT - gS - gH : 0.5 * bodySize
    out.push({
      change: header, against: top, spec: fixed(header), fix: r2b(tPt - bodySize - room),
      message: `${header.id}：页眉基线 ${r2b(hPt)} 磅落进了正文首行的高度里（正文首行基线 ${r2b(tPt)} 磅，${top.id}；正文字号 ${bodySize} 磅，首行顶约在 ${r2b(tPt - bodySize)} 磅），页眉和正文首行会叠成一行`,
    })
  }
  // 另起一页的部分，首行基线（位置，离页顶）落在版心下半页以下（P14 第 4 项：第三次全跑有一所的一级标题位置 746.7 磅，
  // 是从页底附近的行量来的，排版器把一级标题和正文排不到同一页，返工到预算用完）
  const tp = pt(top)
  const bottom = find(profile.items, '页边距', '下边距')
  const bp = pt(bottom)
  if (top && tp !== undefined && bp !== undefined && bp > tp) {
    const gTop = pt(find(generic, '页边距', '上边距'))
    for (const it of profile.items) {
      if (it.prop !== '位置' || it.pair || it.level !== undefined || !START_PARTS.has(it.part) || (it.slot !== undefined && it.slot !== 'title')) continue
      const v = pt(it)
      if (v === undefined || v <= tp + 0.5 * (bp - tp)) continue
      const g = pt(generic.find((x) => x.part === it.part && x.prop === '位置' && x.slot === it.slot && !x.pair && x.level === undefined))
      const fix = g !== undefined && gTop !== undefined && g >= gTop ? r2b(tp + (g - gTop)) : r2b(tp + bodySize)
      out.push({
        change: it, against: top, spec: fixed(it), fix,
        message: `${it.id}：${it.part}${it.slot === 'title' ? '标题' : ''}的位置（首行基线离页顶）是 ${r2b(v)} 磅，落在版心下半页（版心首行 ${r2b(tp)} 磅、末行 ${r2b(bp)} 磅）；另起一页的部分不会从这么低的地方起，多半是从页底量的`,
      })
    }
  }
  // 各级标题到正文
  for (const it of profile.items) {
    if (!it.pair || !/级标题$/.test(it.pair.from) || it.pair.to !== '正文' || (it.prop !== '段前' && it.prop !== '段后') || it.unit !== '磅' || typeof it.value !== 'number') continue
    // 只抓明显叠在一起的（不到半个字号）：段前段后在这里已经换成基线距离
    if (it.value >= 0.5 * bodySize) continue
    const g = generic.find((x) => x.pair?.from === it.pair!.from && x.pair?.to === '正文' && x.unit === '磅' && typeof x.value === 'number')
    const head = find(profile.items, it.pair.from, '位置') ?? it
    out.push({
      change: it, against: head, spec: fixed(it), ...(g && typeof g.value === 'number' && g.value >= 0.8 * bodySize ? { fix: g.value } : { fix: r2b(1.5 * bodySize) }),
      message: `${it.id}：${it.pair.from}到下面正文的基线距离只有 ${it.value} 磅，不到一个正文字号（${bodySize} 磅），标题和正文第一行会叠在一起`,
    })
  }
  return out
}

/** 不是规范定的那一方由代码按 fix 改掉（记进 note）；规范定的冲突原样返回，交给子 agent。 */
export function repairGeometry(e: Pt, profile: Profile, generic: readonly FormatItem[] = []): { profile: Profile; repaired: string[]; left: GeometryConflict[] } {
  let cur = profile
  const repaired: string[] = []
  for (let i = 0; i < 3; i += 1) {
    const all = geometryProblems(e, cur, generic)
    const auto = all.filter((c) => !c.spec && c.fix !== undefined)
    if (!auto.length) return { profile: cur, repaired, left: all }
    cur = { ...cur, items: cur.items.map((it) => {
      const c = auto.find((x) => x.change.id === it.id)
      if (!c) return it
      repaired.push(`${it.id}：${it.value} ${it.unit} → ${c.fix} 磅（${c.message.split('：').slice(1).join('：')}；这一项不是规范定的，代码按通用档案的间距改）`)
      return { ...it, value: c.fix!, unit: '磅', note: [it.note, `排版前几何核对改过：原来 ${it.value} ${it.unit}`].filter(Boolean).join('；'), ...(it.check && 'target' in it.check && typeof it.check.target === 'number' ? { check: { ...it.check, target: c.fix! } } : {}) } as FormatItem
    }) }
  }
  return { profile: cur, repaired, left: geometryProblems(e, cur, generic) }
}

const HEADING_PARTS = ['', '一级标题', '二级标题', '三级标题', '四级标题'] as const
const HEADING_LEVEL: Readonly<Record<string, number>> = { 一级标题: 1, 二级标题: 2, 三级标题: 3, 四级标题: 4 }

/** 原稿里各级标题的编号（只看正文各章）：级别 → 原稿的编号（按出现先后）。 */
function originalLabels(doc: { parts: readonly { kind: string; blocks: readonly unknown[] }[] }): Map<number, string[]> {
  const out = new Map<number, string[]>()
  for (const p of doc.parts) {
    if (p.kind !== 'chapter') continue
    for (const b of p.blocks as { kind?: string; level?: number; label?: string }[]) {
      if (b.kind !== 'heading' || !b.level || !b.label?.trim()) continue
      out.set(b.level, [...(out.get(b.level) ?? []), b.label.trim()])
    }
  }
  return out
}

/** 一个编号像不像编号：不空、不长、不夹说明文字的冒号分号。 */
const looksLikeLabel = (s: string | undefined) => !!s && s.trim().length > 0 && s.length <= 16 && !/[：:；;]/.test(s)

/**
 * 交付前核对查出“原稿有编号、成品没编号（或编号印成了别的样子）”的标题（P15 第 4 类）：能由代码按“写法按规范、数值保留原稿”补回的由代码补。
 * 这一级标题的编号格式依次试：拆格式时规范写的那一条（format-profile.json 里这一级的编号格式，规范来的）、原稿自己的写法（这一级第一个标题的编号）；
 * 用引擎的编号器（applyProfileNumbering，数值保留原稿）对原稿试一遍，这一级原稿有编号的标题都排得出一个像样的编号才用。
 * 一条都不行的这一级不改，留给子 agent。只给档案换这一级的编号格式（id 不变的照原 id；新加的记 default 并写明依据），不动别的项。
 */
export function numberingRepair(
  e: { applyProfileNumbering(doc: never, profile: Profile): { doc: { parts: readonly { kind: string; blocks: readonly unknown[] }[] } } },
  profile: Profile,
  original: { parts: readonly { kind: string; blocks: readonly unknown[] }[] },
  issues: readonly { check: string; owner: string; what: string }[],
  specItems: readonly FormatItem[] = [],
): { profile: Profile; changed: string[] } | undefined {
  const levels = new Set<number>()
  for (const x of issues) {
    if (x.check !== 'numbering' || x.owner !== 'typeset') continue
    const m = /^(一级标题|二级标题|三级标题|四级标题)“/.exec(x.what)
    if (m && /没有编号|编号印成/.test(x.what)) levels.add(HEADING_LEVEL[m[1]!]!)
  }
  if (!levels.size) return undefined
  const orig = originalLabels(original)
  let items = [...profile.items]
  const changed: string[] = []
  /** 按这一版的档案给原稿编号以后，这一级各标题排出来的编号；排不出来（报错）是 undefined。 */
  const labelsWith = (lv: number, its: readonly FormatItem[]): string[] | undefined => {
    try {
      const r = e.applyProfileNumbering(original as never, { ...profile, items: [...its] })
      return r.doc.parts.filter((p) => p.kind === 'chapter').flatMap((p) => (p.blocks as { kind?: string; level?: number; label?: string }[]).filter((b) => b.kind === 'heading' && b.level === lv).map((b) => b.label ?? ''))
    } catch {
      return undefined
    }
  }
  const good = (labels: string[] | undefined, want: readonly string[]) => !!labels && labels.length >= want.length && labels.every(looksLikeLabel)
  for (const lv of [...levels].sort()) {
    const part = HEADING_PARTS[lv]!
    const want = orig.get(lv) ?? []
    if (!want.length) continue
    // 按现在的档案编号排得出像样的编号：编号丢在别处（样式把编号藏了、认结构丢了编号），不是档案的事，交给子 agent
    if (good(labelsWith(lv, items), want)) continue
    const find = (xs: readonly FormatItem[]) => xs.find((it) => it.part === part && it.prop === '编号格式' && !it.slot && it.level === undefined)
    const cur = find(items)
    const spec = find(specItems.filter((it) => it.source.kind === 'spec'))
    const candidates: { value: string; item: FormatItem }[] = []
    if (spec && typeof spec.value === 'string' && looksLikeLabel(spec.value)) candidates.push({ value: spec.value, item: { ...spec } })
    candidates.push({ value: want[0]!, item: { id: cur?.id ?? `numbering.h${lv}`, part: part as FormatItem['part'], prop: '编号格式', say: `照原稿的写法（如“${want[0]}”）`, value: want[0]!, unit: '无', source: { kind: 'default', why: `成品里${part}没有编号（原稿有），规范的写法排不出来，代码按原稿的写法补回，编号数值保留原稿` } } as FormatItem })
    for (const c of candidates) {
      if (cur && String(cur.value) === c.value && cur.source.kind === c.item.source.kind) continue
      const trial = [...items.filter((it) => it !== cur), c.item]
      if (!good(labelsWith(lv, trial), want)) continue
      items = trial
      changed.push(`${part}/编号格式：成品里没有编号，${c.item.source.kind === 'spec' ? `按规范的写法“${c.value}”` : `按原稿的写法“${c.value}”`}补回（数值保留原稿${cur ? `；原来是“${String(cur.value).slice(0, 30)}”` : ''}）`)
      break
    }
  }
  return changed.length ? { profile: { ...profile, items }, changed } : undefined
}

/** 排版器报缺的一项（“部位/属性（说明）”、“表格/线型 level 1（…）”）拆成部位、属性、级别。 */
function parseMissing(m: string): { part: string; prop: string; level?: number } | undefined {
  const [part, rest] = m.split('/')
  const prop = rest?.split(/[（(\s]/)[0]
  if (!part || !prop) return undefined
  const lv = /level\s*(\d)/.exec(rest ?? '')?.[1]
  return { part, prop, ...(lv ? { level: Number(lv) } : {}) }
}

/** 一条项是不是这一部位这一属性上排版器读的那一条（不带小名、不是前后部位的间距；给了级别时级别要对上）。 */
const atPlace = (it: FormatItem, part: string, prop: string, level?: number) =>
  it.part === part && it.prop === prop && !it.slot && !it.pair && (level === undefined ? it.level === undefined : it.level === level)

export interface LayoutRevert { item: FormatItem; why: string }

/**
 * 重排时排版器报缺排版必需的项（P15 续：一键排完后交的格式并进档案以后统一重排，报“档案 from-spec 缺排版要用的格式项”，
 * 整次没收，几百项规范项没进成品。离线复现第五次全跑一篇：后交的“中文摘要/起始规则 = 另起页”并进来了，排版器要另起页的部位
 * 写排在页首的基线位置（“中文摘要/位置”），规范没写、通用档案也没有，于是整本排不出来）。由代码按缺项逐条补：
 * 1. 通用档案里这一部位这一属性有的，照搬（同第一遍排版的 fillMissing）；
 * 2. 上一次排出来的那份档案（baseline）里这一部位这一属性有一条的，放回去（换掉这一位置上现在那条用不了的）；
 * 3. 还缺的：缺“X/位置（另起页…）”是 X/起始规则 新改成另起页带出来的，起始规则退回上一次的（上一次没有就拿掉）；
 *    别的属性，这一位置上现在那条（值或单位排版器用不了）退回上一次的或拿掉，再从通用档案补。
 * 退回、拿掉的项记下来（为什么），交付时列进“需要你复核”；别的项照常并进去，不连累整批。补不上的缺项留在 left 里。
 */
export function repairLayout(missing: readonly string[], profile: Profile, baseline: Profile | undefined, defaults: readonly FormatItem[]): { profile: Profile; filled: string[]; reverted: LayoutRevert[]; left: string[] } {
  let items = [...profile.items]
  const reverted: LayoutRevert[] = []
  const left: string[] = []
  const filled: string[] = []
  const base = baseline?.items ?? []
  const revert = (cur: FormatItem, why: string) => {
    const old = base.find((b) => b.id === cur.id) ?? base.find((b) => b.part === cur.part && b.prop === cur.prop && (b.slot ?? '') === (cur.slot ?? '') && (b.level ?? 0) === (cur.level ?? 0) && !b.pair && !cur.pair)
    items = items.filter((x) => x !== cur)
    if (old && JSON.stringify(old) !== JSON.stringify(cur)) items.push(old)
    if (!old || JSON.stringify(old) !== JSON.stringify(cur)) reverted.push({ item: cur, why })
  }
  for (const m of missing) {
    const p = parseMissing(m)
    if (!p) { left.push(m); continue }
    // 1. 通用档案（只认排版器读的那一位置上的，带小名的不算）
    const placed = defaults.filter((d) => atPlace(d, p.part, p.prop, p.level))
    const f = fillMissing(items, [m], placed)
    if (f.filled.length) { items = f.items; filled.push(...f.filled.map((x) => `${x}（从通用档案补）`)); continue }
    // 2. 上一次排出来的档案里这一位置的那一条
    const old = base.find((b) => atPlace(b, p.part, p.prop, p.level))
    const now = items.find((x) => atPlace(x, p.part, p.prop, p.level))
    if (old && JSON.stringify(old) !== JSON.stringify(now ?? null)) {
      if (now) reverted.push({ item: now, why: `排版器用不了这一条（${m}），退回上一版的` })
      items = [...items.filter((x) => x !== now), old]
      filled.push(`${m}（放回上一版的）`)
      continue
    }
    // 3. 带出这一缺项的那一条退回
    if (p.prop === '位置' && /另起页/.test(m)) {
      const start = items.find((x) => atPlace(x, p.part, '起始规则') && (x.value === 'page' || x.value === 'odd-page'))
      if (start) {
        revert(start, `${p.part}写成另起页，排版器还要这一部位排在页首的基线位置（${p.part}/位置），规范没写、通用档案也没有，这一项没并进去`)
        continue
      }
    }
    if (now) {
      revert(now, `排版器用不了这一条（${m}：值或单位排版器认不出），没并进去`)
      const g = fillMissing(items, [m], placed)
      if (g.filled.length) { items = g.items; filled.push(...g.filled.map((x) => `${x}（从通用档案补）`)) }
      continue
    }
    left.push(m)
  }
  return { profile: { ...profile, items }, filled, reverted, left }
}
