// 拆格式子 agent 交的格式项：能认的写法由代码归一（P14 第 2 项），并把带了排版器不认的小名（slot）、写错部位的项挪到排版器真用的那个属性上（第 8 项）。
//
// 第三次全跑（v3-dev30c-20261119-1245）460 个拆格式子会话里，代码退回 61 次，退回的问题里只有“原话在规范里找不到”是红线；
// 别的都是写法：纸张写成“A4（210mm×297mm）”、字号写“与正文相同”、分隔符的单位写“个”、对齐写“居中”、起始规则写在正文上、
// 同一属性写两条、id 撞名……以前每一条都把整份退回去重拆（一次返工中位 107 秒、九成 307 秒），现在由代码归一并记下依据；
// 归一不了的只拿掉那一项、记进“没拆出来”，不退回。
//
// slot：有一份规范写“正文：仿宋小四号，1.5 倍行距”，子 agent 交成 正文/字体 slot=body，排版器只查不带 slot 的 正文/字体，
// 排出来是通行做法的宋体，自查却记“通过”。所以表示“正文那一处”“中文那一处”“这一级标题本身”的小名去掉；“英文那一处”的字体是西文字体；
// 写在正文上、带级别（第几级标题）的，挪到对应的那一级标题上。只在挪过去的位置没有别的子 agent 项时才挪（有的话两条都留着，排版器用不上的那条交给用户复核）。

import type { Engine, FormatItem } from './engine.ts'

/** 一条归一：哪一项、怎么改的、依据。 */
export interface Normalized { id: string; what: string }
/** 拿掉的一项（没拆出来）：哪一项、规范的说法、为什么。 */
export interface DroppedItem { id: string; part: string; prop: string; say: string; why: string; clause?: string; quote?: string }

/** 管“长相”的属性：这些属性上表示“这一处就是这个部位本身”的小名可以去掉。 */
const LOOK_PROPS: ReadonlySet<string> = new Set(['字体', '西文字体', '字号', '加粗', '斜体', '对齐', '行距', '首行缩进', '悬挂缩进'])
/** slot 是表格式栏位、整页模板的部位：小名有结构上的意思，不动。 */
const STRUCTURAL_PARTS: ReadonlySet<string> = new Set(['封面', '书脊', '题名页', '声明页', '作者信息'])
/** 表示“这个部位的正文、中文、条目本身”的小名。 */
const CONTENT_SLOT = /^(body|text|main|content|contents|normal|default|general|all|plain|para|paragraph|paragraphs|cn|zh|chs|chinese|cjk|han|entry|entries|item|items|line|lines)$/
/** 表示“英文那一处”的小名：字体就是西文字体。 */
const LATIN_SLOT = /^(en|eng|english|latin|western|ascii|roman|digits?|numbers?)$/
/** 标题本身：写在各级标题上的这几个小名去掉。 */
const HEADING_SELF_SLOT = /^(title|heading|head|chapter|section|subsection|name|self)$/
const LEVEL_PART = ['', '一级标题', '二级标题', '三级标题', '四级标题'] as const
/** 整页设置上说“全文、主体、正文部分”的小名。 */
const PAGE_ALL_SLOT = /^(main|main-?body|mainmatter|whole|global|thesis|paper|document|doc|page|pages|full|overall|common|standard|正文|全文|主体)$/i

/** 正文上的小名说的是哪一级标题。 */
const BODY_HEADING_SLOT: Readonly<Record<string, number>> = { chapter: 1, 'chapter-title': 1, h1: 1, section: 2, h2: 2, subsection: 3, h3: 3, subsubsection: 4, h4: 4 }

const TABLE_CELL_PROPS: ReadonlySet<string> = new Set(['字体', '西文字体', '字号', '行距'])
const TABLE_CELL_SLOTS = /^(?:body|text|main|content|contents|normal|default|general|all|cell|cells|td|table-text)$/i

const LOCAL_SIZE_PT: Readonly<Record<string, number>> = {
  初号: 42, 小初: 36, 一号: 26, 小一: 24, 二号: 22, 小二: 18,
  三号: 16, 小三: 15, 四号: 14, 小四: 12, 五号: 10.5, 小五: 9, 六号: 7.5, 小六: 6.5,
}
const SIZE_DIGIT_ZH: Readonly<Record<string, string>> = { '1': '一', '2': '二', '3': '三', '4': '四', '5': '五', '6': '六' }

function parseZhSizePt(raw: string): number | undefined {
  let s = raw.replace(/\s+/g, '').replace(/字$/, '')
  s = s.replace(/[1-6]/g, (d) => SIZE_DIGIT_ZH[d] ?? d)
  if (s === '初号' || s === '小初') return LOCAL_SIZE_PT[s]
  if (s === '小初号') return LOCAL_SIZE_PT.小初
  const m = /^(小?)([一二三四五六])号?$/.exec(s)
  if (!m) return undefined
  const key = `${m[1]}${m[2]}${m[1] ? '' : '号'}`
  return LOCAL_SIZE_PT[key]
}

function resolveItemSizePt(e: Pick<Engine, 'itemSizePt'> | undefined, it: FormatItem): number | undefined {
  if ((it as FormatItem & { sizeOf?: string }).sizeOf) return undefined
  if (e) return e.itemSizePt(it)
  if (typeof it.value === 'number' && it.unit === '磅') return it.value
  if (typeof it.value === 'string') {
    const byName = parseZhSizePt(it.value)
    if (byName !== undefined) return byName
    const num = /^(\d+(?:\.\d+)?)\s*(?:pt|磅)?$/i.exec(it.value.trim())
    if (num && (it.unit === '磅' || /pt|磅/i.test(it.value))) return Number(num[1])
  }
  return undefined
}

export type RefHeadingKind = 'colon-label' | 'section-title'

/**
 * 识别“参考文献”部位上实际描述章节标题或“参考文献：”前置标识行的格式项：
 * - `'colon-label'`：要求写带冒号或方括号的“参考文献：”独立标识行（排版器按章节标题排且不改原文加冒号，应转入复核）；
 * - `'section-title'`：描述“参考文献”章节标题本身（若漏写 slot='title' 需补上，防止误落到文献条目上造成假通过）。
 */
export function refHeadingOrLabelKind(
  it: Pick<FormatItem, 'id' | 'part' | 'prop' | 'slot' | 'value'> & { say?: string; source?: FormatItem['source'] },
): RefHeadingKind | undefined {
  if (it.part !== '参考文献' || it.prop === '起始规则') return undefined
  const say = String(it.say ?? '')
  const valStr = typeof it.value === 'string' ? it.value : ''
  const quote = it.source?.kind === 'spec' ? (it.source.ref?.quote ?? '') : ''
  if (it.prop === '斜体' || /期刊名|书名|专著|文章题名|论文题[目名]|析出文献|container|journal|book/i.test(`${it.id} ${it.slot ?? ''} ${say}`)) {
    return undefined
  }
  const slotIsHeading = !!it.slot && /^(?:title|heading|head|label|header|caption|mark)$/i.test(it.slot)
  const idLower = it.id.toLowerCase()
  const idIsHeading =
    /(?:^|[._-])(?:list-?)?(?:title|heading|head|header|label)(?:$|[._-])/.test(idLower) &&
    !/(?:book|journal|article|paper|periodical|container)[._-]?(?:title|name)/.test(idLower)
  const sayIsHeading = /(?:标题|标识|字样|[“"「『［【]\s*参考文献\s*[：:］】”"」』]|[“"「『]?\s*参考文献\s*[”"」』]?\s*(?:两|四|4)\s*个?字)/.test(say)
  const quoteHasHeading = /(?:写|排|打印|列)?\s*[“"「『［【]\s*参考文献\s*[：:]?\s*[”"」』］】](?:\s*(?:作为|为)?标识|\s*(?:两|四|4)?\s*个?字)?|参考文献(?:部分的?)?标题|作为标识/.test(quote)
  const quoteHasEntry = /(?:条目|序号|编号|著录|悬挂缩进|文后文献|各条文献|\[\s*1\s*\]|［\s*1\s*］|期刊|作者|出版)/.test(quote)
  if (!slotIsHeading && !idIsHeading && !sayIsHeading && !(quoteHasHeading && !quoteHasEntry)) return undefined
  const combined = `${say} ${valStr} ${quote}`
  if (/[“"「『]?\s*参考文献\s*[：:]|[［【]\s*参考文献\s*[］】]|作为标识|标识行/.test(combined)) {
    return 'colon-label'
  }
  return 'section-title'
}

/**
 * 核对多级目录或各级标题的“字号”项与规范原话（quote）中对应层级的字号是否错位：
 * 仅当引文中至少识别出2个不同层级各自明确的字号、且目标层级的所有引文字号与所填字号相差均超过0.3pt时返回错误说明。
 */
export function levelSizeMismatchInQuote(
  e: Pick<Engine, 'itemSizePt'> | undefined,
  item: FormatItem,
  quote?: string,
): string | undefined {
  if (item.source?.kind !== 'spec' || item.prop !== '字号' || item.slot) return undefined
  let targetLevel: number | undefined
  if ((item.part === '目录' || item.part === '英文目录') && (item.level === 1 || item.level === 2 || item.level === 3 || item.level === 4)) {
    targetLevel = item.level
  } else if (item.part === '一级标题') targetLevel = 1
  else if (item.part === '二级标题') targetLevel = 2
  else if (item.part === '三级标题') targetLevel = 3
  else if (item.part === '四级标题') targetLevel = 4
  if (!targetLevel) return undefined

  const actualPt = resolveItemSizePt(e, item)
  if (actualPt === undefined) return undefined
  const rawQuote = (quote ?? item.source.ref?.quote ?? '').trim()
  if (!rawQuote) return undefined

  const extractByLevel = (src: string): Map<number, { pt: number; raw: string }[]> => {
    const q = src.normalize('NFKC')
    const hasExplicitLevels = /(?:[一二三四1-4]级(?:标题|目录|条目)?|第[一二三四]级|(?:各|每)?[章节条](?:的)?标题|目标题|子目标题)/.test(q)
    const hasJie = /第[一二三四五六七八九十百\dXx]+节|(?:各|每)?节(?:的)?标题/.test(q)
    const hasZhang = /第[一二三四五六七八九十百\dXx]+章|chapter\s*(?:\d+|[ivx]+)|(?:各|每)?章(?:的)?标题/i.test(q)
    const cnCommaLevel = hasJie || hasExplicitLevels ? 3 : hasZhang ? 2 : 1
    const cnParenLevel = hasJie || hasExplicitLevels ? 4 : hasZhang ? 3 : 2

    type Marker = { start: number; end: number; level: number; explicit: boolean }
    const candidates: Marker[] = []
    const addMatches = (re: RegExp, levelOf: (m: RegExpExecArray) => number | undefined, explicit: boolean) => {
      for (const m of q.matchAll(re)) {
        const start = m.index ?? 0
        const end = start + m[0].length
        const lv = levelOf(m)
        if (lv !== undefined) candidates.push({ start, end, level: lv, explicit })
      }
    }
    addMatches(/(?:第?[一1]级(?:标题|目录|条目)?|(?:各|每)?章(?:的)?标题|章名)(?!学科|指标|市场)/g, () => 1, true)
    addMatches(/(?:第?[二2]级(?:标题|目录|条目)?|(?:各|每)?节(?:的)?标题|节名)(?!学科|指标|市场)/g, () => 2, true)
    addMatches(/(?:第?[三3]级(?:标题|目录|条目)?|条标题|目标题|小节标题)(?!学科|指标|市场)/g, () => 3, true)
    addMatches(/(?:第?[四4]级(?:标题|目录|条目)?|子目标题|款标题)(?!学科|指标|市场)/g, () => 4, true)

    addMatches(/第[一二三四五六七八九十百\dXx]+章|\bchapter\s*(?:\d+|[ivx]+)\b/gi, () => 1, false)
    addMatches(/第[一二三四五六七八九十百\dXx]+节|\bsection\s*\d+(?:\.\d+)?\b/gi, () => 2, false)
    addMatches(/(?<![.\dA-Za-z])(?:1\d|[1-9])(?:\.\d+){3}(?![.\d])/g, () => 4, false)
    addMatches(/(?<![.\dA-Za-z])(?:1\d|[1-9])(?:\.\d+){2}(?![.\d])/g, () => 3, false)
    addMatches(/(?<![.\dA-Za-z])[1-9]\.[1-9](?![.\d]|倍|行|厘米|毫米|英寸|寸|字|字符|号|cm|mm|pt|px|磅|%)/gi, (m) => {
      const before = q.slice(Math.max(0, (m.index ?? 0) - 8), m.index ?? 0)
      return /(?:行距|固定值|最小值|段前|段后|缩进|边距|线宽|粗细)\s*[：:=]?\s*$/.test(before) ? undefined : 2
    }, false)
    addMatches(/(?<![第(（])[一二三]、/g, () => cnCommaLevel, false)
    addMatches(/[(（][一二三][)）]/g, () => cnParenLevel, false)
    if (!hasZhang && !hasJie && !hasExplicitLevels) {
      addMatches(/(?<![.\d])[1-3][.、](?!\d|倍|行|厘米|毫米|cm|mm|pt|磅)/gi, () => 3, false)
      addMatches(/[(（][1-3][)）]/g, () => 4, false)
    }

    candidates.sort((a, b) => a.start - b.start || (a.explicit === b.explicit ? (b.end - b.start) - (a.end - a.start) : a.explicit ? -1 : 1))
    const deduped: Marker[] = []
    for (const c of candidates) {
      const prev = deduped.at(-1)
      if (prev && c.start < prev.end) continue
      deduped.push(c)
    }

    const sizesIn = (seg: string): { pt: number; raw: string }[] => {
      const found: { idx: number; pt: number; raw: string }[] = []
      const zhRe = /初号|小初号?|(?<![\d.月])(?:小?[一二三四五六1-6]号|小[一二三四五六1-6](?![号级节章条点倍行厘米毫\d]))/g
      for (const m of seg.matchAll(zhRe)) {
        const pt = parseZhSizePt(m[0])
        if (pt !== undefined) found.push({ idx: m.index ?? 0, pt, raw: m[0] })
      }
      const ptRe = /(?<![\d.])(\d{1,2}(?:\.\d+)?)\s*(?:pt(?![a-zA-Z])|磅)/gi
      for (const m of seg.matchAll(ptRe)) {
        const idx = m.index ?? 0
        const clauseStart = Math.max(
          seg.lastIndexOf('，', idx),
          seg.lastIndexOf(',', idx),
          seg.lastIndexOf('；', idx),
          seg.lastIndexOf(';', idx),
          seg.lastIndexOf('。', idx),
          seg.lastIndexOf('：', idx),
          seg.lastIndexOf(':', idx),
          seg.lastIndexOf('(', idx),
          seg.lastIndexOf('（', idx),
        )
        const prefix = seg.slice(clauseStart + 1, idx)
        const spacingMatch = [...prefix.matchAll(/行距|固定值|最小值|段前|段后|间距|缩进|边距|页眉|页脚|线宽|粗细|距离|空/g)].at(-1)
        const fontMatch = [...prefix.matchAll(/字号|字体/g)].at(-1)
        if (spacingMatch && (!fontMatch || (fontMatch.index ?? 0) < (spacingMatch.index ?? 0))) continue
        const pt = Number(m[1])
        if (pt >= 5 && pt <= 72) found.push({ idx, pt, raw: m[0].trim() })
      }
      return found.sort((a, b) => a.idx - b.idx).map(({ pt, raw }) => ({ pt, raw }))
    }

    // 显式层级名后面紧跟括号或引号内的示例标记（如“一级标题（如‘一、’）小三号”），吸收该示例标记以免抢走字号
    const markers: Marker[] = []
    for (const cur of deduped) {
      const prev = markers.at(-1)
      if (prev && prev.explicit && !cur.explicit) {
        const between = q.slice(prev.end, cur.start)
        if (!/[；;。]/.test(between) && sizesIn(between).length === 0) {
          prev.end = cur.end
          continue
        }
      }
      markers.push({ ...cur })
    }

    const segSizes: { pt: number; raw: string }[][] = markers.map((m, idx) =>
      sizesIn(q.slice(m.end, markers[idx + 1]?.start ?? q.length)),
    )
    // 并列主语共享字号（如“一级标题、二级标题采用四号黑体”）
    for (let i = markers.length - 2; i >= 0; i -= 1) {
      if (segSizes[i]!.length === 0) {
        const between = q.slice(markers[i]!.end, markers[i + 1]!.start).trim()
        if (/^[、/／和与及或~\-—–至到\s]*$/.test(between) && segSizes[i + 1]!.length > 0) {
          segSizes[i] = [...segSizes[i + 1]!]
        }
      }
    }

    const byLevel = new Map<number, { pt: number; raw: string }[]>()
    markers.forEach((m, idx) => {
      const list = segSizes[idx]!
      if (!list.length) return
      byLevel.set(m.level, [...(byLevel.get(m.level) ?? []), ...list])
    })
    return byLevel
  }

  let scoped = rawQuote
  const enIdx = rawQuote.search(/(?:英文|外文)目\s*[录次]|english\s+(?:table\s+of\s+)?contents/i)
  if (enIdx > 0) {
    if (item.part === '目录') scoped = rawQuote.slice(0, enIdx)
    else if (item.part === '英文目录') scoped = rawQuote.slice(enIdx)
  }
  let byLevel = extractByLevel(scoped)
  if (byLevel.size < 2 && scoped !== rawQuote) byLevel = extractByLevel(rawQuote)
  if (byLevel.size < 2) return undefined

  const expected = byLevel.get(targetLevel)
  if (!expected || !expected.length) return undefined
  if (expected.some((x) => Math.abs(x.pt - actualPt) <= 0.3)) return undefined

  const expDesc = [...new Map(expected.map((x) => [x.pt, `${x.raw}（${x.pt}磅）`])).values()].join('或')
  const levelLabel = item.part === '目录' || item.part === '英文目录' ? `${item.part}第${targetLevel}级` : item.part
  return `引文中${levelLabel}字号为${expDesc}，与所填“${String(item.value)}”（${actualPt}磅）不符，请按对应级别重填`
}

/**
 * 小名和级别的归一（第 8 项）：返回挪过去以后的部位、属性、级别、小名和说明；不用挪返回 undefined。
 * 调用方要确认挪过去的位置没有别的子 agent 项。
 */
export function canonicalPlace(it: Pick<FormatItem, 'part' | 'prop' | 'level' | 'slot' | 'pair'> & { say?: string }): { part: string; prop: string; level?: number; slot?: string; why: string } | undefined {
  if (it.pair || STRUCTURAL_PARTS.has(it.part)) return undefined
  const slot = it.slot?.toLowerCase()
  // 表格的字体、西文字体、字号、行距（没有明确写“单位”的）：排版器里“表格”只管表上方单位行，表内单元格文字归“表内文字”
  if (
    it.part === '表格' &&
    TABLE_CELL_PROPS.has(it.prop) &&
    it.level === undefined &&
    (!it.slot || TABLE_CELL_SLOTS.test(it.slot)) &&
    !/单位/.test(String((it as { say?: string }).say ?? ''))
  ) {
    return { part: '表内文字', prop: it.prop, why: '规范写表格的字体、字号、行距指的是表内各格文字，挪到表内文字上' }
  }
  // 写在正文上、带级别或“章、节”小名的：说的是那一级标题（“正文章标题黑体三号”）
  if (it.part === '正文' && (LOOK_PROPS.has(it.prop) || it.prop === '起始规则' || it.prop === '位置')) {
    const n = it.level !== undefined && it.level >= 1 && it.level <= 4 ? it.level : slot ? BODY_HEADING_SLOT[slot] : undefined
    if (n) return { part: LEVEL_PART[n]!, prop: it.prop, why: `写在正文上${it.level ? `、级别 ${it.level}` : `、小名 ${it.slot}`}，说的是${LEVEL_PART[n]}，挪到${LEVEL_PART[n]}上` }
  }
  // 写在“全文”上的行距（如“全文行距为固定值 20 磅”）：挪到正文/行距上，免得排版器用不上
  if (it.part === '全文' && it.prop === '行距' && !it.slot && it.level === undefined) {
    return { part: '正文', prop: '行距', why: '规范写全文行距，挪到正文/行距上驱动正文排版' }
  }
  // 页边距、纸张这类整页的设置：小名写“正文部分、主体、全文”的就是这一项本身（冒烟真跑一所的左边距交成 slot=main，排版器用的是通行做法的 25 毫米）
  if (slot && (it.part === '页边距' || it.part === '纸张') && (CONTENT_SLOT.test(slot) || PAGE_ALL_SLOT.test(slot))) return { part: it.part, prop: it.prop, why: `小名 ${it.slot} 说的就是全文的${it.prop}，排版器只查不带小名的那一条` }
  if (slot && (it.part === '页码' || it.part === '页眉') && it.prop === '起始规则') return { part: it.part, prop: '起始规则', why: `${it.part}的起始规则排版器只查不带小名的那一条（去掉小名 ${it.slot}）` }
  // 参考文献章节标题未写 slot=title（或写成了 heading/label 等小名）：补上 slot=title，避免落到文献条目属性上造成假通过
  if (it.part === '参考文献' && it.prop !== '其他' && it.slot !== 'title') {
    const refKind = refHeadingOrLabelKind(it as Pick<FormatItem, 'id' | 'part' | 'prop' | 'slot' | 'value'> & { say?: string; source?: FormatItem['source'] })
    if (refKind === 'section-title') {
      return { part: '参考文献', prop: it.prop, slot: 'title', why: '规范这一项说的是参考文献标题而非文献条目，补上 slot=title' }
    }
  }
  if (!slot || !LOOK_PROPS.has(it.prop)) return undefined
  if (/级标题$/.test(it.part) && HEADING_SELF_SLOT.test(slot)) return { part: it.part, prop: it.prop, ...(it.level !== undefined ? { level: it.level } : {}), why: `小名 ${it.slot} 说的就是${it.part}本身，排版器只查不带小名的那一条` }
  if (LATIN_SLOT.test(slot) && it.prop === '字体') return { part: it.part, prop: '西文字体', ...(it.level !== undefined ? { level: it.level } : {}), why: `小名 ${it.slot} 说的是英文、数字那一处的字体，就是西文字体` }
  if (CONTENT_SLOT.test(slot)) return { part: it.part, prop: it.prop, ...(it.level !== undefined ? { level: it.level } : {}), why: `小名 ${it.slot} 说的就是${it.part}的文字本身，排版器只查不带小名的那一条` }
  return undefined
}

/** 规范原话比对用的写法：全角半角统一（NFKC），去掉空白、各种引号，破折号、波浪号统一。只为比对，不改原话。 */
export function quoteKey(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[\s　]+/g, '')
    .replace(/[“”‘’"'「」『』〝〞]/g, '')
    .replace(/[—–‐‑‒―－-]+/g, '-')
    .replace(/[～〜~]/g, '~')
    .replace(/[…]+|\.{3,}/g, '…')
}

/**
 * 原话在规范里找得到吗（按 quoteKey 比）。规范是 PDF 时，取出来的文字里常夹着页码、页眉、旁边栏的字
 * （第三次全跑：“文献表中的序号与正文中标11注的”“开始撰致谢写”），子 agent 照规范读的原话反而对不上：
 * 原话的每个字按顺序都在规范的同一小段里、中间多出来的字不超过 max(4, 原话的 8%) 个，也算找得到。
 * 原话里有规范没有的字（编的、改的）照样找不到。
 */
export function quoteFound(quote: string, specText: string): boolean {
  const q = quoteKey(quote)
  if (!q.length) return false
  const hay = quoteKey(specText)
  if (hay.includes(q)) return true
  if (q.length < 8) return false
  const slack = Math.max(4, Math.ceil(q.length * 0.08))
  const head = q.slice(0, 6)
  for (let at = hay.indexOf(head); at >= 0; at = hay.indexOf(head, at + 1)) {
    let i = 0
    let extra = 0
    for (let j = at; j < hay.length && i < q.length && extra <= slack; j += 1) {
      if (hay[j] === q[i]) i += 1
      else extra += 1
    }
    if (i === q.length && extra <= slack) return true
  }
  return false
}

const SIZE_REF: readonly [RegExp, string][] = [
  [/正文|段落文字|段落|论文正文|正文文字|body/i, '正文'],
  [/章标题|一级标题|章名/, '一级标题'],
  [/节标题|二级标题/, '二级标题'],
  [/三级标题/, '三级标题'],
]

/** “与正文相同”“同章标题”这类相对说法：说的是哪个部位的字号。认不出返回 undefined。 */
export function sizeReference(text: string): string | undefined {
  if (!/(同|与|和|跟).{0,8}(相同|一致|一样)|^同.{1,6}$|同.{0,4}(字号|大小)/.test(text)) return undefined
  return SIZE_REF.find(([rx]) => rx.test(text))?.[1]
}

const ALIGN_WORDS: readonly [RegExp, FormatItem['value']][] = [
  [/^(居中|中|居中对齐|中间|center|centred|centered)$/i, 'center'],
  [/^(居左|左|左对齐|顶格|靠左|left|左顶格|顶格书写)$/i, 'left'],
  [/^(居右|右|右对齐|靠右|right)$/i, 'right'],
  [/^(两端对齐|两端|justify|justified)$/i, 'justify'],
]

const START_WORDS: readonly [RegExp, string][] = [
  [/奇数页|右页|单页码页|odd/i, 'odd-page'],
  [/另起一页|另起页|另页|新页|单独一页|另起新页|新的一页|换页|起一页|page/i, 'page'],
]

/** 分隔符写成“空几个（半角、全角）空格、空一格”时换成字符数：半角一个算 0.5 字符，全角（一个字）算 1 字符，只说“空格”的按半角。 */
export function separatorChars(value: number, say: string): { chars: number; why: string } | undefined {
  if (!Number.isFinite(value) || value < 0) return undefined
  if (/半角|英文空格|西文空格/.test(say)) return { chars: value * 0.5, why: `“${say}”：半角空格一个算 0.5 字符` }
  if (/全角|汉字|中文空格|字符?位|个字/.test(say)) return { chars: value, why: `“${say}”：全角空格（一个字）一个算 1 字符` }
  if (/空格/.test(say)) return { chars: value * 0.5, why: `“${say}”：只说空格，按半角空格，一个算 0.5 字符` }
  if (/空.{0,3}格/.test(say)) return { chars: value, why: `“${say}”：空一格按一个字的位置，算 1 字符` }
  return undefined
}

const LENGTH_PROPS: ReadonlySet<string> = new Set(['上边距', '下边距', '左边距', '右边距', '页眉距', '页脚距', '装订线', '段前', '段后', '位置', '线型'])
const LENGTH_UNITS: ReadonlySet<string> = new Set(['磅', '厘米', '毫米', '英寸'])

/**
 * 一条子 agent 项的写法归一（原对象改过）。返回做了哪些归一；归一不了、又不合写法的，由合并时的校验拿掉（记“没拆出来”）。
 * 规范说的是文字、落不到排版器的一个值的，prop 改成“其他”、value 写规范的说法：规范的要求留着，交付时列进“需要你复核”。
 */
export function normalizeWording(e: Engine, it: FormatItem): string[] {
  const notes: string[] = []
  const say = String(it.say ?? '')
  const v = typeof it.value === 'string' ? it.value.trim() : it.value
  const toOther = (why: string) => {
    notes.push(`${it.part}/${it.prop}：${why}，改成“其他”记下规范的说法`)
    it.prop = '其他'
    it.value = typeof it.value === 'string' ? it.value : say || String(it.value)
    it.unit = '无'
    delete it.pair
    delete it.check
  }
  // 规范要求在参考文献前独立写带冒号或方括号的“参考文献：”作为标识行：排版器按章节标题排且不自动加冒号，不能落到文献条目混成假通过，也不把一级标题单独拉歪
  if (it.part === '参考文献' && it.prop !== '其他' && refHeadingOrLabelKind(it) === 'colon-label') {
    it.slot = 'title'
    toOther('规范要求以“参考文献：”等特定标识行排版，排版器按章节标题排且不改原文文字')
    return notes
  }
  // 规范明确允许加粗或不加粗（如“可选择加粗或不加粗”“加粗或不加粗均可”“可加粗，也可不加粗”）：两种做法都合规，不死判其中一种为不符
  if (
    (it.prop === '加粗' || it.prop === '斜体') &&
    /(?:可选择|可选|允许).{0,8}(?:加粗|加黑|黑体|斜体).{0,4}(?:或|、).{0,6}(?:不加粗|不加黑|常规|正体|不斜体)|(?:加粗|加黑|斜体)\s*(?:或|与|和)?\s*不(?:加粗|加黑|斜体).{0,6}(?:均可|皆可|都可|任选|自选)|可(?:加粗|加黑|斜体)[，,、\s]*也可不(?:加粗|加黑|斜体)|(?:加粗|加黑|斜体)与否(?:均可|皆可|不限)/.test(
      say,
    )
  ) {
    toOther('规范允许两种做法，不判不符')
    return notes
  }
  // 引用标注排成上标还是平排（排版器读“引用标注/位置”：super、inline、asis）：第三次全跑有 3 所规范写了“上标”，
  // 子 agent 交成“其他”，生效的是通行做法的平排（A1 盲审）
  if (it.part === '引用标注' && (it.prop === '位置' || it.prop === '其他') && !['super', 'inline', 'asis'].includes(String(v))) {
    const text = `${String(v ?? '')} ${say}`
    const pos = /上标|右上|上角|superscript|\bsuper\b/i.test(text) ? 'super' : /平排|平齐|同一行|与正文同|inline/i.test(text) ? 'inline' : undefined
    if (pos) {
      notes.push(`引用标注/${it.prop}：“${String(v ?? say).slice(0, 30)}”归一成位置 ${pos}`)
      it.prop = '位置'
      it.value = pos
      it.unit = '无'
      delete it.pair
      delete it.check
      return notes
    }
  }
  // 图表附属部位（表题、表注、图题、图注）的相对位置归一（含子 agent 将纯位置说法填在“其他”上的场景）
  if (
    (it.prop === '位置' || (it.prop === '其他' && typeof v === 'string' && !/标明|示明|注明|编号|单位|字号|字体|宋体|黑体|楷体|仿宋|行距|三线/.test(v))) &&
    (it.part === '表题' || it.part === '表注' || it.part === '图题' || it.part === '图注') &&
    typeof v === 'string'
  ) {
    const parsed = e.parseRelativePlacement(it.part as never, v, say)
    if (parsed) {
      const wasOther = it.prop === '其他'
      it.prop = '位置'
      it.unit = '无'
      delete it.pair
      delete it.check
      const stdValue =
        it.part === '表题'
          ? parsed.relation === 'below' ? '表下方' : '表上方'
          : it.part === '表注'
            ? parsed.relation === 'above' ? '表上方' : '表下方'
            : it.part === '图题'
              ? parsed.relation === 'above' ? '图上方' : '图下方'
              : parsed.ambiguousBelowFigure
                ? '图名之下'
                : parsed.relation === 'above'
                  ? '图名之上'
                  : '图名之下'
      if (it.part === '图注' && parsed.ambiguousBelowFigure) {
        ;(it as FormatItem & { ambiguousFigureNotePos?: boolean }).ambiguousFigureNotePos = true
        notes.push(`图注/${wasOther ? '其他→位置' : '位置'}：“${v}”未写明与图名的上下先后，按通行出版规范归一为图名之下`)
      } else if (wasOther || v !== stdValue) {
        notes.push(`${it.part}/${wasOther ? '其他→位置' : '位置'}：“${v}”归一成 ${stdValue}`)
      }
      it.value = stdValue
      return notes
    }
  }
  // 纸张：写成“A4（210mm×297mm）”或只写尺寸的，取纸型名
  if (it.prop === '纸张大小' && typeof v === 'string' && !e.PAPER[v]) {
    const names = Object.keys(e.PAPER)
    const named = names.find((n) => new RegExp(`(^|[^A-Za-z])${n}([^0-9A-Za-z]|$)`, 'i').test(v))
    const dims = [...v.matchAll(/(\d+(?:\.\d+)?)\s*(mm|毫米|cm|厘米)?/gi)].map((m) => Number(m[1]) * (/cm|厘米/i.test(m[2] ?? '') ? 10 : 1))
    const bySize = dims.length >= 2 ? names.find((n) => {
      const p = e.PAPER[n]!
      const w = (p.width * 25.4) / 72
      const h = (p.height * 25.4) / 72
      return Math.abs(Math.min(dims[0]!, dims[1]!) - w) < 1.5 && Math.abs(Math.max(dims[0]!, dims[1]!) - h) < 1.5
    }) : undefined
    const name = named ?? bySize
    if (name) {
      notes.push(`纸张/纸张大小：“${v}”就是 ${name}`)
      it.value = name
      it.unit = '无'
    }
  }
  // 对齐的说法
  if (it.prop === '对齐' && typeof v === 'string' && !(e.ALIGNS as readonly string[]).includes(v)) {
    const hit = ALIGN_WORDS.find(([rx]) => rx.test(v))
    if (hit) { notes.push(`${it.part}/对齐：“${v}”就是 ${String(hit[1])}`); it.value = hit[1]; delete it.check }
    else toOther(`对齐写的是“${v}”，不是居中、居左、居右、两端对齐之一`)
  }
  // 页脚上的页码起始规则挪到页码上
  if (it.prop === '起始规则' && it.part === '页脚') {
    notes.push('页脚/起始规则：页脚里的起始规则说的是页码范围，挪到页码/起始规则上')
    it.part = '页码'
    delete it.slot
  }
  // 起始规则：“各置一页内 / 同一页内”说的是篇幅限制或与上文同页，不是另起页；关键词紧接摘要排，不单独另起一页
  if (
    it.prop === '起始规则' &&
    !['页眉', '页码', '页脚', '脚注', '全文'].includes(it.part) &&
    ((/一页(?:之)?内|同(?:一)?页/.test(`${String(v)} ${say}`) && !/另起|奇数页|右页|单页码/.test(`${String(v)} ${say}`)) ||
      (it.part === '关键词' && !/(?:^|[，。；\s])(?:中文|英文)?(?:关键词|keywords?)\s*(?:另起|换页)/i.test(`${String(v)} ${say}`)))
  ) {
    toOther(`起始规则写的是“${say || String(v)}”，说的是置于同一页或篇幅在一页以内，不是单独另起一页`)
  }
  // 起始规则：写成中文的；说的不是从哪一页起的
  if (it.prop === '起始规则' && !['页眉', '页码', '页脚', '脚注', '全文'].includes(it.part) && v !== 'page' && v !== 'odd-page') {
    const hit = typeof v === 'string' ? START_WORDS.find(([rx]) => rx.test(v)) : undefined
    if (hit) { notes.push(`${it.part}/起始规则：“${String(v)}”就是 ${hit[1]}`); it.value = hit[1] }
    else toOther(`起始规则写的是“${String(v)}”，说的不是这一部分从哪一页起`)
  }
  // 起始规则写在正文上（每一段都会另起一页）：说的是正文部分、每一章从哪一页起，挪到一级标题上
  if (it.prop === '起始规则' && it.part === '正文') {
    notes.push('正文/起始规则：正文部分、每一章从哪一页起，挪到一级标题上')
    it.part = '一级标题'
    delete it.level
    delete it.slot
  }
  // 字号：“与正文相同”这类相对说法，合并时照那个部位的字号（见 mergeAndCheckWithDefaults）；别的认不出的落不到一个值
  if (it.prop === '字号' && e.itemSizePt(it) === undefined) {
    const ref = sizeReference(`${typeof v === 'string' ? v : ''} ${say}`)
    if (ref && ref !== it.part) { (it as FormatItem & { sizeOf?: string }).sizeOf = ref; notes.push(`${it.part}/字号：“${say || String(v)}”照${ref}的字号`) }
    else toOther(`字号写的是“${say || String(v)}”，认不出是哪个字号`)
  } else if (it.prop === '字号' && it.unit === '字号名' && typeof v === 'string' && e.normalizeSizeName(v) && e.normalizeSizeName(v) !== v) {
    notes.push(`${it.part}/字号：“${v}”写成 ${e.normalizeSizeName(v)}`)
    it.value = e.normalizeSizeName(v)!
  }
  // 分隔符写成“空 2 个半角空格”（unit 个、格）：换成字符
  if (it.prop === '分隔符' && typeof it.value === 'number' && !['字符', '字', '磅', '厘米', '毫米', '英寸'].includes(it.unit)) {
    const c = separatorChars(it.value, say)
    if (c) { notes.push(`${it.part}/分隔符：${c.why}`); it.value = c.chars; it.unit = '字符' }
    else toOther(`分隔符“${say}”认不出是多宽`)
  }
  // 脚注编号格式
  if (it.part === '脚注' && it.prop === '编号格式' && !it.slot && !(typeof v === 'string' && /^[[［(（]?[①1][\]］)）]?$/.test(v))) {
    const s = `${typeof v === 'string' ? v : ''}${say}`
    const to = /圈|①|②/.test(s) ? '①' : /\[\s*1\s*\]|［1］/.test(s) ? '[1]' : /阿拉伯|^\s*1\s*[,，、]/.test(s) ? '1' : undefined
    if (to) { notes.push(`脚注/编号格式：“${String(v)}”写成 ${to}`); it.value = to }
    else toOther(`脚注的编号格式写的是“${String(v)}”，不是序号的样子`)
  }
  // 单双面
  if (it.prop === '单双面' && v !== '单面' && v !== '双面') {
    const to = typeof v === 'string' && /双/.test(v) ? '双面' : typeof v === 'string' && /单/.test(v) ? '单面' : undefined
    if (to) { notes.push(`${it.part}/单双面：“${String(v)}”就是${to}`); it.value = to }
    else toOther(`单双面写的是“${String(v)}”`)
  }
  // 页码格式：只认写明的几种，别的说法落不到 front/main 两个值
  if (it.part === '页码' && it.prop === '页码格式' && !(typeof v === 'string' && v.split(',').every((kv) => /^(front|main):(upper-roman|lower-roman|arabic)$/.test(kv.trim())))) {
    toOther(`页码格式写的是“${String(v)}”，不是 front:甲,main:乙 的写法`)
  }
  // 页眉内容：不是排版器认的写法的，记下说法
  if (it.part === '页眉' && it.prop === '内容' && (!it.slot || ['left', 'center', 'right', 'odd', 'even'].includes(it.slot))) {
    const one = (x: string) => /^(part|title|none|text:.+)$/.test(x.trim())
    const ok = typeof v === 'string' && (v.startsWith('odd:') ? (() => { const k = v.indexOf(',even:'); return k > 4 && one(v.slice(4, k)) && one(v.slice(k + 6)) })() : one(v))
    if (!ok || it.slot === 'odd' || it.slot === 'even') toOther(`页眉内容写的是“${String(v)}”，不是 odd:甲,even:乙 的写法`)
  }
  // 长度写成文字的（“与正文对齐”“左缩进 2 字符”写在左边距上、“页码离纸边 ¾ 英寸”的数没读出来）：记下说法。
  // 位置、线型可以是文字说明（unit 无，如表题“表上方”），别的长度属性要是一个长度
  if (LENGTH_PROPS.has(it.prop)) {
    const n = typeof it.value === 'number'
    const numericOk = n && (LENGTH_UNITS.has(it.unit) || ((it.prop === '段前' || it.prop === '段后') && (it.unit === '行' || it.value === 0)) || ((it.unit === '无' || it.unit === '其他') && it.value === 0))
    const textOk = (it.prop === '位置' || it.prop === '线型') && !n && (it.unit === '无' || it.unit === '其他')
    if (!numericOk && !textOk) toOther(`${it.prop}写的是“${say || String(it.value)}”，不是一个长度`)
  }
  if ((it.prop === '首行缩进' || it.prop === '悬挂缩进') && !(typeof it.value === 'number' && ['字符', '字', '磅', '厘米', '毫米', '英寸'].includes(it.unit))) {
    toOther(`${it.prop}写的是“${say || String(it.value)}”，不是一个缩进量`)
  }
  return notes
}

/**
 * 排版器读、随包的档案里却没有的位置（SPEC 5.4.6）：以前靠一份不随发布包的本机档案带进位置表。合成样例按那份档案排版、
 * 导出、检查时，引擎记账（trackItemUse）记下排版器查过这些键；那份档案里排版器不查的位置（内容、字数、颜色、书脊……）不补。
 * 含义是另写的通用说法。
 */
const EXTRA_KEYS: readonly (readonly [key: string, say: string])[] = [
  ['四级标题/段前 pair=三级标题>四级标题', '三级标题到紧跟的四级标题'],
  ['英文目录/分隔符 level=1', '章编号和标题之间空一点'],
  ['表格/位置', '单位写在表的右上方'],
  ['表格/线型', '三线表'],
  ['表注/段前 pair=表内文字>表注', '资料来源紧挨在表下'],
  ['表注/段后 pair=表注>正文', '表注和下面正文的距离'],
  ['表注/段前 pair=表注>表注', '表注之间不另空'],
  ['图注/西文字体', 'Times New Roman'],
  ['图注/行距', '单倍行距'],
  ['图注/段前 pair=图注>图注', '图注之间不另空'],
  ['图注/段前 pair=图>图注', '资料来源紧挨在图下'],
  ['图题/段前 pair=图注>图题', '图名紧挨在资料来源下'],
  ['脚注/位置', '放在当页页脚'],
  ['封面/上边距', '上边距 2.54 厘米'],
  ['封面/左边距', '左边距 3.17 厘米'],
  ['封面/右边距', '右边距 3.17 厘米'],
  ['声明页/位置 slot=copyright-title', '著作权声明的标题位置'],
  ['声明页/位置 slot=ai-title', '人工智能工具声明的标题位置'],
  ['声明页/加粗 slot=ai-title', '人工智能工具声明的标题不加粗'],
  ['声明页/段前 slot=copyright-body pair=声明页>声明页', '著作权声明的标题到正文'],
  ['声明页/段前 slot=ai-body pair=声明页>声明页', '人工智能工具声明的标题到正文'],
  ['声明页/行距 slot=ai', '人工智能工具声明的行距'],
  ['声明页/首行缩进 slot=copyright-sign', '著作权声明签名栏的缩进'],
  ['声明页/段前 slot=copyright-date pair=声明页>声明页', '签名栏到日期栏'],
  ['声明页/首行缩进 slot=copyright-date', '著作权声明日期栏的缩进'],
  ['声明页/段前 slot=ai-sign pair=声明页>声明页', '正文到签名栏'],
  ['声明页/对齐 slot=ai-sign', '签名栏居中'],
  ['声明页/首行缩进 slot=ai-sign', '签名栏不缩进'],
  ['声明页/段前 slot=ai-date pair=声明页>声明页', '签名栏到日期栏'],
  ['声明页/对齐 slot=ai-date', '日期栏居中'],
  ['声明页/首行缩进 slot=ai-date', '日期栏不缩进'],
  ['声明页/内容 slot=ai', '人工智能工具声明的模板文字'],
  ['正文/字体 slot=signature', '签名和日期用正文的字体'],
  ['正文/西文字体 slot=signature', '签名和日期的西文字体'],
  ['正文/字号 slot=signature', '签名和日期的字号'],
  ['正文/对齐 slot=signature', '签名和日期靠右'],
  ['正文/行距 slot=signature', '签名和日期的行距'],
  ['正文/首行缩进 slot=signature', '签名和日期不缩进'],
  ['正文/段前 slot=signature pair=正文>正文', '签名和日期与上文的距离'],
]

/**
 * 排版器认的格式项位置（第 8 项）：随包的内置档案里出现过的（部位、属性、级别、小名、前后部位），加上 EXTRA_KEYS，
 * 每个带一句说法当含义。本机另登记的档案（engine/local-profiles）不算：这张表开发机和发布包一模一样（SPEC 5.4.6）。
 * 给拆格式子 agent 当要填的表：写在这些位置上的排得上去、量得出来；写在别的位置上的排版器用不上，交付时列给用户复核。
 */
export function typesetKeyTable(e: Engine, parts: readonly string[]): string {
  const local = new Set(e.LOCAL_PROFILES.ids)
  const seen = new Map<string, string>()
  for (const p of Object.values(e.BUILTIN_PROFILES)) {
    if (local.has(p.id)) continue
    for (const it of p.items) {
      // 封面、题名页的栏位（slot）是各校表格式封面自己的栏，不列（封面由封面那一份照模板定版面）
      if (!parts.includes(it.part) || it.prop === '其他' || (STRUCTURAL_PARTS.has(it.part) && it.slot && it.part !== '声明页')) continue
      const k = `${it.part}/${it.prop}${it.level !== undefined ? ` level=${it.level}` : ''}${it.slot ? ` slot=${it.slot}` : ''}${it.pair ? ` pair=${it.pair.from}>${it.pair.to}` : ''}`
      if (!seen.has(k)) seen.set(k, String(it.say ?? '').slice(0, 24))
    }
  }
  for (const [k, say] of EXTRA_KEYS) if (parts.includes(k.slice(0, k.indexOf('/'))) && !seen.has(k)) seen.set(k, say)
  const all = [...seen].sort((a, b) => a[0].localeCompare(b[0], 'zh')).map(([k, say]) => `${k}${say ? `（如“${say}”）` : ''}`)
  // 太长的只列位置不带例子
  const text = all.join('；')
  return text.length <= 2500 ? text : [...seen.keys()].sort((a, b) => a.localeCompare(b, 'zh')).join('；')
}
