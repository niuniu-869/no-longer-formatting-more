/**
 * 面板用到的纯函数：出处标记、规范说法拼装、数值格式、页面上的标签和量线、点一项定位到哪、Word检查与复核清单的人话转换。
 * 不碰 DOM，测试直接跑。
 */
import { groupOf, partName } from '../groups.ts'
import { formatPhrase, startText } from '../intake.ts'
import { firstSpot, pageEntries, pairSpots, type Spot } from '../locate.ts'
import type { Ask, CheckReport, CheckResult, FlowEntry, FormatItem, HonestReviewItem, Round, SessionState } from '../shared.ts'

export type Tone = 'ok' | 'fail' | 'wait' | 'blue' | 'plain'

// ---------------------------------------------------------------- 出处

/** “第 9 条（3）”→“第9条”；第一轮写的段号“[12]”→“第12段”。 */
const clauseShort = (clause: string): string => {
  const m = /第\s*(\d+)\s*条/.exec(clause)
  if (m) return `第${m[1]}条`
  return clause.replace(/^\[(\d+)\]$/, '第$1段').replace(/第\s+(\d+)\s*([条段页节])/g, '第$1$2')
}

/** 通用默认档案的理由里的程序名不给人看。 */
const plainWhy = (why: string): string => why.replace(/generic-cn\s*(默认档案|档案)?/g, '通行做法').replace(/\s+/g, ' ').trim()

/** 一份格式里各出处的条数，用规范的说法写：“规范写了的96项 · 规范没写、按通行做法补的246项”。当有未拆解部位时单独区分，绝不谎称“规范没写”。 */
export function sourceLegend(items: readonly FormatItem[], failedAreas?: readonly string[]): string {
  const failedSet = failedAreas?.length ? new Set(failedAreas) : undefined
  const n = { spec: 0, sample: 0, default: 0, fallback: 0, user: 0 }
  for (const it of items) {
    if (it.source.kind === 'default' && failedSet?.has(groupOf(it.part))) {
      n.fallback += 1
    } else {
      n[it.source.kind] += 1
    }
  }
  return [
    n.spec && `规范写了的${n.spec}项`,
    n.sample && `照范文量的${n.sample}项`,
    n.fallback && `规范未拆解·暂按通行做法补的${n.fallback}项`,
    n.default && `规范没写、按通行做法补的${n.default}项`,
    n.user && `你定的${n.user}项`,
  ].filter(Boolean).join(' · ')
}

/** 出处标记：照范文、规范第几条、规范和范文不一致已按范文、默认、未拆解兜底、你定的。note 是要跟在条目下面的说明。 */
export function sourceTag(
  item: FormatItem,
  failedAreas?: readonly string[],
): { text: string; tone: Tone; title?: string; note?: string } {
  const s = item.source
  switch (s.kind) {
    case 'spec':
      return { text: `规范${clauseShort(s.ref.clause)}`, tone: 'ok', title: `规范${clauseShort(s.ref.clause)}：“${s.ref.quote}”` }
    case 'sample':
      if (s.overrides) return { text: '规范和范文不一致，已按范文', tone: 'wait', title: `规范${clauseShort(s.overrides.clause)}：“${s.overrides.quote}”`, note: s.overrides.why }
      return { text: '照范文', tone: 'blue', ...(s.agrees ? { title: `规范${clauseShort(s.agrees.clause)}也这么写：“${s.agrees.quote}”` } : {}) }
    case 'default':
      if (failedAreas?.includes(groupOf(item.part))) {
        return {
          text: '未拆解·暂按通行做法',
          tone: 'wait',
          title: '该部位规范未能完成拆解，当前暂按通行做法排，请结合规范核对或切换权限重试。',
        }
      }
      return { text: '规范没写·按通行做法', tone: 'plain', title: `规范没写这一项${item.say ? `，按通行做法：${item.say}` : '，按通行做法'}。${plainWhy(s.why)}` }
    case 'user':
      return { text: '你定的', tone: 'blue', ...(s.note ? { title: s.note } : {}) }
  }
}

// ---------------------------------------------------------------- 规范说法

const own = (items: readonly FormatItem[], part: string, prop: string) => items.find((i) => i.part === part && i.prop === prop && !i.pair && i.level === undefined)

/** 一个部位的版式，用规范的说法拼成一句：“小三号黑体加粗，居中”“小四号宋体，1.5倍行距”。 */
export function partSay(items: readonly FormatItem[], part: string): string {
  const size = own(items, part, '字号')?.say ?? ''
  const font = own(items, part, '字体')?.say ?? ''
  const bold = own(items, part, '加粗')?.value === true ? '加粗' : ''
  const head = `${size}${font}${bold}`
  const tail: string[] = []
  const align = own(items, part, '对齐')
  if (align && (align.value === 'center' || align.value === 'right')) tail.push(align.say)
  if (part === '正文') {
    const pitch = own(items, part, '行距')
    if (pitch) tail.push(pitch.say)
  }
  return [head, ...tail].filter(Boolean).join('，')
}

/** 正文和各级标题的标签只写版式（一眼看得出是什么），别的部位前面带上部位名。 */
const BARE = new Set(['正文', '一级标题', '二级标题', '三级标题'])
export function partLabel(items: readonly FormatItem[], part: string): string {
  const say = partSay(items, part)
  if (!say) return ''
  return BARE.has(part) ? say : `${partName(part)}　${say}`
}

// ---------------------------------------------------------------- 数值与人话清洗

const LENGTH_METRICS = new Set([
  'gap', 'pitch', 'position', 'last-baseline', 'margin-left', 'margin-right', 'indent', 'font-size', 'rule',
  'rule-thickness', 'rule-length', 'formula-right', 'inset',
])
const ALIGN_TEXT: Record<string, string> = { left: '顶格', center: '居中', right: '居右', justify: '两端对齐' }

function roundLongFloatsInText(s: string): string {
  return s.replace(/\d+\.\d{3,}/g, (m) => Number(m).toFixed(1))
}

export function fmtValue(v: number | string | boolean | undefined, metric?: string): string {
  if (v === undefined) return ''
  if (typeof v === 'boolean') return v ? '是' : '否'
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return String(v)
    if (metric === 'lines-per-page') return `${Number.isInteger(v) ? v : Number(v.toFixed(1))}行`
    if (metric && LENGTH_METRICS.has(metric)) return `${v.toFixed(1)}磅`
    if (Math.abs(v * 100 - Math.round(v * 100)) > 1e-6) return String(Math.round(v * 100) / 100)
    return String(v)
  }
  if (ALIGN_TEXT[v]) return ALIGN_TEXT[v]!
  const hasLongFloat = /\d+\.\d{3,}/.test(v)
  const dimMatch = /^\s*(\d+(?:\.\d+)?)\s*[×xX]\s*(\d+(?:\.\d+)?)\s*$/.exec(v)
  if (dimMatch && (hasLongFloat || metric === 'paper')) {
    return `${Number(dimMatch[1]).toFixed(1)} × ${Number(dimMatch[2]).toFixed(1)}磅`
  }
  return hasLongFloat ? roundLongFloatsInText(v) : v
}

/** “看数值”打开时条目下面那一行。 */
export function numbersLine(item: FormatItem, r: CheckResult | undefined): string {
  if (!r) return '还没查'
  if (r.status === 'unmeasured') return `没量：${humanizeCheckWhy(r.why ?? '这一项没有量法')}`
  const metric = item.check?.metric
  const parts: string[] = []
  if (r.measured !== undefined) parts.push(`量得${humanizeWordText(fmtValue(r.measured, metric))}`)
  if (r.target !== undefined) parts.push(`要求${fmtValue(r.target, metric)}`)
  if (r.samples) parts.push(`量了${r.samples}处`)
  return parts.join('，') || '量过，没有数值'
}

/**
 * 去掉一句话里带磅值的分句（数值默认收起，看数值时才显示）。
 */
export function plainWords(s: string): string {
  return s.replace(/[，：；、,:;]?[^，：；。、（）,:;]*?\d+(?:\.\d+)? ?磅/g, '').replace(/^[，：；、]/, '')
}

/** 去掉面向读者文案里中英文/数字之间多余的空格（保留英文单词之间的空格）。 */
export function tightenCjkSpacing(s: string): string {
  return s
    .replace(/([\u4e00-\u9fff）〉》」』】〕]) +([A-Za-z0-9])/g, '$1$2')
    .replace(/([A-Za-z0-9%]) +([\u4e00-\u9fff（〈《「『【〔])/g, '$1$2')
}

/** 进度条子与超时提示去掉内部开发黑话。 */
export function humanizeSlipText(s: string | undefined): string | undefined {
  if (!s) return s
  return tightenCjkSpacing(
    s
      .replace(/（预算内没交，规则兜底）/g, '（超时，按默认规则处理）')
      .replace(/预算内没交[，,]\s*规则兜底/g, '超时，按默认规则处理')
      .replace(/退回了规则/g, '按默认规则处理')
      .replace(/离整篇的截止还剩\s*\d+\s*秒[，,]\s*不够再派一次（[^）]*）/g, '剩余时间不足重派，已按默认规则兜底')
      .replace(/离整篇的截止还剩\s*\d+\s*秒[，,]\s*不够再派一次/g, '剩余时间不足重派，已按默认规则兜底'),
  )
}

/** 进度墙轮次说明：sections 未切好（0段）时不显示“论文分成0段并认结构，0个帮手各认一段”。 */
export function humanizeRoundAbout(round: Pick<Round, 'id' | 'about' | 'slips'>): string {
  if (round.id === 'content' && (round.slips.length === 0 || /分成\s*0\s*段|0\s*个帮手/.test(round.about))) {
    if (!/分成\s*[1-9]\d*\s*段/.test(round.about)) {
      return '按章节拆分论文并识别结构'
    }
  }
  return tightenCjkSpacing(round.about)
}

const WORD_ALIGN_LABELS: Record<string, string> = {
  center: '居中',
  left: '左对齐',
  right: '右对齐',
  both: '两端对齐',
  justify: '两端对齐',
  distribute: '分散对齐',
}

/** 把 Word 检查报告里的 XML / OOXML 开发术语换成研究生能懂的人话。 */
export function humanizeWordText(raw: string | undefined): string {
  if (!raw) return ''
  const out = raw
    .replace(/w:br\s*type=["']?page["']?/gi, '手动分页符')
    .replace(/\bw:br\b/gi, '手动分页符')
    .replace(/段前分页\s*=\s*false/gi, '未开启“段前分页”')
    .replace(/段前分页\s*=\s*true/gi, '已开启“段前分页”')
    .replace(/\bNormal\s*样式/gi, '正文（Normal）样式')
    .replace(/\bHeading\s*([1-6])\s*(?:样式)?/gi, '$1级标题样式')
    // 复合行距：line=276、auto、multiple=1.15 或 line=360, lineRule=exact, fixedPt=18
    .replace(/\bline\s*=\s*\d+(?:\s*[、,，/]\s*(?:lineRule\s*=\s*)?(?:auto|exact|atLeast))?\s*[、,，/]\s*multiple\s*=\s*([\d.]+)/gi, '$1倍行距')
    .replace(/\bline\s*=\s*\d+(?:\s*[、,，/]\s*(?:lineRule\s*=\s*)?(?:auto|exact|atLeast))?\s*[、,，/]\s*fixedPt\s*=\s*([\d.]+)/gi, '固定值$1磅行距')
    .replace(/\bmultiple\s*=\s*([\d.]+)/gi, '$1倍行距')
    .replace(/\bfixedPt\s*=\s*([\d.]+)/gi, '固定值$1磅')
    .replace(/\bline\s*=\s*(\d+)\s*[、,，/]\s*(?:lineRule\s*=\s*)?auto\b/gi, (_, n: string) => {
      const mult = Math.round((Number(n) / 240) * 100) / 100
      return `${mult}倍行距`
    })
    .replace(/\bline\s*=\s*(\d+)\b/gi, (_, n: string) => {
      const v = Number(n)
      if (v > 0 && v % 12 === 0 && v <= 960) return `${Math.round((v / 240) * 100) / 100}倍行距`
      return `行距值${n}`
    })
    .replace(/[、,，]\s*lineRule\s*=\s*auto\b/gi, '（多倍行距）')
    .replace(/\blineRule\s*=\s*auto\b/gi, '多倍行距')
    .replace(/\blineRule\s*=\s*exact\b/gi, '固定值行距')
    .replace(/\blineRule\s*=\s*atLeast\b/gi, '最小值行距')
    .replace(/([、,，/\s]|^)\bauto\b(?=[、,，/\s。；]|$)/gi, (_, sep: string) => (sep.trim() ? '' : '自动'))
    // 段前段后与缩进属性
    .replace(/(?:没有|无)\s*beforePt\b/gi, '未设置段前距离')
    .replace(/(?:没有|无)\s*afterPt\b/gi, '未设置段后距离')
    .replace(/\bbeforePt\s*=\s*([\d.]+)\s*(?:pt|磅)?/gi, '段前$1磅')
    .replace(/\bafterPt\s*=\s*([\d.]+)\s*(?:pt|磅)?/gi, '段后$1磅')
    .replace(/\bbeforePt\b/gi, '段前距离')
    .replace(/\bafterPt\b/gi, '段后距离')
    .replace(/\bfirstChars\s*=\s*([\d.]+)/gi, '首行缩进$1字符')
    .replace(/\bhangingChars\s*=\s*([\d.]+)/gi, '悬挂缩进$1字符')
    .replace(/\bfirstPt\s*=\s*([\d.]+)/gi, '首行缩进$1磅')
    .replace(/\bhangingPt\s*=\s*([\d.]+)/gi, '悬挂缩进$1磅')
    // 文档默认与生效格式链
    .replace(/来自\s*document-default\b/gi, '来自文档默认样式')
    .replace(/\bdocument-default\b/gi, '文档默认样式')
    .replace(/\bdocumentDefaults\b/gi, '文档默认样式')
    .replace(/\bresolved\.font\.cjk\s*=\s*/gi, '实际生效中文字体为')
    .replace(/\bresolved\.font\.latin\s*=\s*/gi, '实际生效西文字体为')
    .replace(/(?:\bresolved|实际生效格式)\.font\b/gi, '实际生效字体')
    .replace(/\bresolved\.sizePt\s*=\s*([\d.]+)/gi, '实际生效字号$1磅')
    .replace(/\bresolved\.align\s*=\s*([a-z]+)/gi, (_, a: string) => `实际生效对齐为${WORD_ALIGN_LABELS[a.toLowerCase()] ?? a}`)
    .replace(/\bresolved\.bold\s*=\s*true\b/gi, '实际生效为加粗')
    .replace(/\bresolved\.bold\s*=\s*false\b/gi, '实际生效为不加粗')
    .replace(/\bresolved\b/gi, '实际生效格式')
    .replace(/加粗\s*=\s*true\b/gi, '已加粗')
    .replace(/加粗\s*=\s*false\b/gi, '未加粗')
    .replace(/\bbold\s*=\s*true\b/gi, '已加粗')
    .replace(/\bbold\s*=\s*false\b/gi, '未加粗')
    .replace(/（子\s*agent\s*判\s*(?:pass|fail|unmeasured)，以代码为准）/gi, '（按文档节设置实测判定）')
    .replace(/子\s*agent\s*没交这一项（Word\s*里没有对照）/gi, 'Word源文件里看不出这一项，请用打印预览核对')
    .replace(/代码按\s*Word\s*每一节的页面设置核对/g, '按Word各节页面设置核对')
    .replace(/(\d+)\s*twips?\b/gi, (_, n: string) => `${(Number(n) / 20).toFixed(1)}磅`)
    .replace(/第\s+(\d+(?:[–\-~至到、,]\d+)*)\s*([节段页行])/g, '第$1$2')
    .replace(/段落\s*(\d+(?:[、,，–\-~]\s*\d+)*)/g, (_, nums: string) => `第${nums.replace(/\s+/g, '')}段`)
    .replace(/样式\s*样式/g, '样式')
    .replace(/\d+\.\d{3,}/g, (m) => Number(m).toFixed(1))
    .trim()
  return tightenCjkSpacing(out)
}

export function humanizeCheckWhy(raw: string | undefined): string {
  return humanizeWordText(raw)
}

/** 把“要你看的事”里含糊的“有一行”标题转译成明确的人话。 */
export function humanizeReviewWhere(where: string): string {
  const trimmed = where.trim()
  if (trimmed === '有一行') return '固定页版面文字位置'
  return tightenCjkSpacing(trimmed.replace(/^有一行([：:])/, '固定页版面文字位置$1'))
}

/** 从 Word 检查的 measured / why 里提取“第几节”或“第几段”作定位标签。 */
export function extractWordWhere(r: CheckResult | undefined): string {
  if (!r) return ''
  const combined = `${String(r.measured ?? '')} ${r.why ?? ''}`
  const sec = /第\s*(\d+(?:[–\-~、]\d+)*)\s*节/.exec(combined)
  const para = /(?:第\s*(\d+(?:[、,，–\-~]\d+){0,2})\s*段|段落\s*(\d+(?:[、,，–\-~]\s*\d+){0,2}))/.exec(combined)
  const paraNum = (para?.[1] ?? para?.[2] ?? '').replace(/\s+/g, '')
  if (sec && paraNum) return `第${sec[1]}节·第${paraNum}段`
  if (sec) return `第${sec[1]}节`
  if (paraNum) return `第${paraNum}段`
  return ''
}

const SLOT_LABELS: Record<string, string> = {
  en: '英文',
  zh: '中文',
  odd: '奇数页',
  even: '偶数页',
  front: '前置部分',
  body: '正文部分',
  'zh-title': '中文题目',
  'en-title': '英文题目',
  'title-en': '英文题目',
  original: '原创性声明',
  copyright: '版权使用声明',
  left: '左侧',
  right: '右侧',
  center: '居中',
  rows: '各栏',
  title: '标题',
  page: '页面',
  header: '页眉',
  footer: '页脚',
  note: '注释',
}

const EN_PART_LABELS: Record<string, string> = {
  page: '页面和正文',
  paper: '纸张',
  margin: '页边距',
  margins: '页边距',
  binding: '装订',
  global: '全文',
  body: '正文',
  heading: '各级标题',
  headings: '各级标题',
  h1: '章标题',
  h2: '节标题',
  h3: '目标题',
  h4: '子目标题',
  figure: '图',
  figures: '表和图',
  'figure-caption': '图名',
  'figure-note': '图注',
  table: '表格',
  'table-caption': '表名',
  'table-cell': '表内文字',
  'table-note': '表注',
  caption: '图表题',
  header: '页眉',
  footer: '页脚',
  pagenum: '页码',
  'page-number': '页码',
  toc: '目录',
  'en-toc': '英文目录',
  refs: '参考文献',
  references: '参考文献',
  citation: '引用标注',
  abstract: '摘要和关键词',
  'zh-abstract': '中文摘要',
  'en-abstract': '英文摘要',
  keywords: '关键词',
  cover: '封面',
  spine: '书脊',
  'title-page': '题名页',
  declaration: '声明页',
  title: '题目',
  author: '作者信息',
  footnote: '脚注',
  footnotes: '脚注',
  formula: '公式',
  equation: '公式',
  appendix: '附录',
  acknowledgements: '致谢',
  acknowledgement: '致谢',
  other: '其他',
}

/** 将可能混入的内部英文 part / group id 转成中文规范部位名。 */
export function humanizePartName(part: string): string {
  const trimmed = part.trim()
  const mapped = EN_PART_LABELS[trimmed.toLowerCase()]
  return mapped ?? partName(trimmed)
}

/** 把 honest.json 里带内部 slot 名（如 `封面（rows）：...`）或内部英文 part 名（如 `cover：...`、`「page」`）的说法换成干净的人话。 */
export function humanizeHonestSay(say: string, rawPart?: string): string {
  let cleaned = say
    .replace(/[（(]([a-z0-9_-]+)[）)]/gi, (full, slot: string) => {
      const mapped = SLOT_LABELS[slot.toLowerCase()]
      if (mapped) return `（${mapped}）`
      return full.startsWith('（') ? '' : full
    })
    .replace(/^「([a-z0-9_-]+)」$/i, (full, p: string) => {
      const mapped = EN_PART_LABELS[p.toLowerCase()]
      return mapped ? `「${mapped}」` : full
    })
    .replace(/^([a-z][a-z0-9_-]*)(（[^）]*）)?([：:])/i, (full, p: string, slotPart: string | undefined, colon: string) => {
      const mapped = EN_PART_LABELS[p.toLowerCase()]
      return mapped ? `${mapped}${slotPart ?? ''}${colon}` : full
    })
    .trim()
  if (rawPart && /^[a-z][a-z0-9_-]*$/i.test(rawPart)) {
    const mappedPart = EN_PART_LABELS[rawPart.toLowerCase()]
    if (mappedPart && cleaned === rawPart) cleaned = mappedPart
  }
  if (cleaned === '有一行') return '固定页版面文字位置'
  return tightenCjkSpacing(cleaned.replace(/^有一行([：:])/, '固定页版面文字位置$1'))
}

/** 把 honest.json 里面向开发者的 `why` 换成普通研究生一眼看懂的说明。 */
export function humanizeHonestWhy(why: string, showNumbers = false): string {
  let out = why
    .replace(/排版器用不上这一项（排版器不认它写的位置），成品里没照它排/g, '这项细则暂不支持自动套用，请打开PDF对照规范人工确认')
    .replace(/规范对这一项有写法（写在排版器用不上的位置上），成品按通行做法排的，请对照规范看/g, '规范对这一处另有细则，当前按通用论文版式排，请打开PDF对照规范确认')
    .replace(/规范对这一项有写法（写在检查器用不上的位置上），这一项是按通行做法查的，请对照规范看/g, '规范对这一处另有细则，当前按通用标准核对，请对照规范确认')
    .replace(/规范写的是文字要求，排版器没有对应的设置，代码也量不了/g, '这是文字内容或写作体例要求，无法自动测量，请人工核对')
    .replace(/已按该样式排版，检查器暂量不到这一项（对照表也只记到“([^”]+)”，不分栏），请人工核对/g, '已按该样式排版，$1各栏无法自动分栏测量，请打开PDF人工确认')
    .replace(/已按该样式排版，检查器暂量不到这一项（([^）]*)），请人工核对/g, (_, inner: string) => {
      const clean = inner
        .replace(/对照表/g, '版面记录')
        .replace(/内容性的规则，检查器量不出来，要人看/g, '属于文字或编排规则细节')
        .replace(/检查器量不出来，要人看/g, '属于文字或版式细节')
        .replace(/检查器没有量法，要人看/g, '属于文字间距或符号细节')
        .replace(/这一项没有量法，要人看/g, '暂不支持自动测量')
        .replace(/子\s*agent\s*没交这一项（Word\s*里没有对照）/g, 'Word源文件里看不出实际分页效果')
      return `已按该样式排版，暂无法自动测量（${clean}），请人工核对`
    })
    .replace(/排了，但检查器量不到这一项（对照表也只记到“([^”]+)”，不分栏）/g, '已排版，$1各栏无法自动分栏测量，请打开PDF人工确认')
    .replace(/排了，但检查器量不到这一项（([^）]*)）/g, (_, inner: string) => {
      const clean = inner
        .replace(/对照表/g, '版面记录')
        .replace(/内容性的规则，检查器量不出来，要人看/g, '属于文字或编排规则细节')
        .replace(/检查器量不出来，要人看/g, '属于文字或版式细节')
        .replace(/检查器没有量法，要人看/g, '属于文字间距或符号细节')
        .replace(/子\s*agent\s*没交这一项（Word\s*里没有对照）/g, 'Word源文件里看不出实际分页效果')
      return `无法自动测量（${clean}），请人工核对`
    })
    .replace(/排了，但检查器量不到这一项/g, '已排版，这一项无法自动测量，请打开PDF人工确认')
    .replace(/对照表/g, '版面记录')
    .replace(/\[(\d+)\]/g, '第$1段')
    .replace(/第\s+(\d+(?:、\d+)*)\s*([页段条节])/g, '第$1$2')
    .replace(/(\d+)\s+([处项页段])/g, '$1$2')
  if (!showNumbers && /^量了，没对上/.test(out)) {
    out = plainWords(out) || '实测数值与规范要求有偏差（打开“看数值”可看具体磅值）'
    if (/要\s*[\d.]+\s*，量到/.test(out)) {
      out = '实测数值与规范要求有偏差（打开右上角“看数值”查看具体测量值）'
    }
  }
  return tightenCjkSpacing(humanizeWordText(out))
}

export function honestClauseBadge(item: Pick<HonestReviewItem, 'clause' | 'from'>): string {
  if (item.clause) return `规范${clauseShort(item.clause)}`
  if (item.from === 'template') return '格式模板'
  if (item.from === 'sample') return '范文'
  if (item.from === 'user') return '你定的'
  return '通用补齐'
}

export const STATUS_TEXT: Record<CheckResult['status'], string> = { pass: '通过', fail: '不通过', unmeasured: '没量' }
export const STATUS_TONE: Record<CheckResult['status'], Tone> = { pass: 'ok', fail: 'fail', unmeasured: 'plain' }

/** 不通过的位置写成页码：“第4页”“第3、5页”“第3到9页”。 */
export function whereText(where: CheckResult['where']): string {
  const pages = [...new Set((where ?? []).map((w) => w.page))].sort((a, b) => a - b)
  if (!pages.length) return ''
  const run = pages.length > 2 && pages.at(-1)! - pages[0]! === pages.length - 1
  if (run) return `第${pages[0]}到${pages.at(-1)}页`
  if (pages.length > 4) return `第${pages.slice(0, 3).join('、')}页等${pages.length}页`
  return `第${pages.join('、')}页`
}

// ---------------------------------------------------------------- 汇总

export function resultIndex(report: CheckReport | undefined): Map<string, CheckResult> {
  return new Map((report?.items ?? []).map((r) => [r.id, r]))
}

export const pendingAsks = (asks: readonly Ask[]): Ask[] => asks.filter((a) => !a.chosen || a.outcome?.status === 'failed')

export function isWordCheckState(s: SessionState): boolean {
  if (s.mode !== 'check') return false
  if (s.output?.wordCheck) return true
  if (s.output?.report && s.output.pages === 0) return true
  const name = s.paper.name ?? s.intake?.paper.name ?? ''
  return /\.(docx|doc)$/i.test(name)
}

export function isStoppedMidway(s: SessionState, sessionRunning?: boolean): boolean {
  if (sessionRunning !== false || s.activeStage) return false
  if (s.step === 'intake' || s.step === 'deliver') return false
  if (s.rounds.some((r) => r.status === 'running')) return true
  if (s.mode === 'auto') return true
  if (s.mode === 'check' && !s.output?.report) return true
  return false
}

export interface RetryBanner {
  /** auth: API密钥无效或未登录；quota: 额度不足或限流；error: 其他报错或首轮未跑通；paused: 手动停止的中途恢复 */
  kind: 'auth' | 'quota' | 'error' | 'paused'
  title: string
  detail: string
  buttonLabel: string
  prompt: string
  showOpenSettings?: boolean
}

/** 点「一键重试 / 继续往下走」时替用户发给同一会话的自然中文指令（复用已上传附件与已完成缓存，无需重传文件）。 */
export function retryPromptForState(s: SessionState): string {
  if (s.step === 'intake') {
    if (s.asks.some((a) => a.id === 'confirm-searched-spec' && a.chosen === 'confirm')) {
      return '我已确认用搜到的这份格式规范，请继续开始。'
    }
    if (s.intake) return startText(s.mode, s.intake)
    if (s.mode === 'check') return '请按我刚才发的文件重新开始检查。'
    if (s.mode === 'step') return '请按我刚才发的文件重新开始，一步步来。'
    return '请按我刚才发的文件重新开始排。'
  }
  if (s.step === 'deliver') {
    return '刚才请求没跑通，请按我上一条消息的要求重试。'
  }
  return '请接着刚才停下的地方继续往下做。'
}

function summarizeOtherFailure(code: string | undefined, message: string): string {
  if (code === 'INTERRUPTED') return '服务重启导致本轮中断'
  if (code === 'BLOCKED') return '本轮请求被拦截'
  if (code === 'MAX_TOKENS') return '已达到单轮输出上限'
  const cleaned = tightenCjkSpacing(message.replace(/\s+/g, ' ').trim())
  if (!cleaned || cleaned === '本轮运行失败') return ''
  if (/network|fetch failed|econn|socket|timeout|timed out|upstream/i.test(cleaned)) return '网络连接或上游响应超时'
  return cleaned.length > 36 ? `${cleaned.slice(0, 36)}…` : cleaned
}

/** 计算当前会话是否需要展示「一键重试」或「继续往下走」横幅（左侧对话底栏、顶栏与右侧面板同源调用）。 */
export function retryBannerOf(
  s: SessionState | undefined,
  opts: { sessionRunning?: boolean; promptAttempted?: boolean; domTurnErrorText?: string; now?: number } = {},
): RetryBanner | undefined {
  if (!s) return undefined
  if (opts.sessionRunning === true || Boolean(s.activeStage)) return undefined
  const waitingSearchConfirm = s.step === 'intake' && s.asks.some((a) => a.id === 'confirm-searched-spec' && !a.chosen)
  const prompt = retryPromptForState(s)
  const fileNote = s.intake?.paper.name
    ? `已上传的《${s.intake.paper.name}》等文件都留着，不用重传`
    : '已上传的文件和完成的进度都留着，不用重传'

  const effErr = s.turnError ?? (opts.domTurnErrorText ? { message: opts.domTurnErrorText, at: opts.now ?? 0 } : undefined)
  if (effErr) {
    if (effErr.code === 'ABORTED') {
      if (s.step === 'deliver') return undefined
      if (s.step === 'intake') {
        return {
          kind: 'error',
          title: '刚才已停止，点一键重试即可重新开始',
          detail: `${fileNote}；点「一键重试」马上继续。`,
          buttonLabel: '一键重试',
          prompt,
        }
      }
      return {
        kind: 'paused',
        title: '已暂停，做完的进度都留着',
        detail: '刚才中断了当前轮次；直接点「继续往下走」就能接着做，无需从历史消息分支。',
        buttonLabel: '继续往下走',
        prompt,
      }
    }
    const code = effErr.code ?? ''
    const status = effErr.status
    const msg = effErr.message ?? ''
    const isAuth =
      code === 'AUTH' ||
      code === 'ACCOUNT_SIGN_IN_REQUIRED' ||
      code === 'ACCOUNT_SIGNED_OUT' ||
      status === 401 ||
      status === 403 ||
      /api[\s_-]*key|密钥|unauthorized|invalid.*key|authentication|登录.*deepseek|sign[\s_-]*in/i.test(msg)
    if (isAuth) {
      const isSignIn =
        code === 'ACCOUNT_SIGN_IN_REQUIRED' ||
        code === 'ACCOUNT_SIGNED_OUT' ||
        /登录.*deepseek|退出.*登录|sign[\s_-]*in/i.test(msg)
      return {
        kind: 'auth',
        title: isSignIn ? '本轮未跑通：账号登录状态已失效' : '本轮未跑通：API密钥无效或未配置',
        detail: isSignIn
          ? `请先点左下角「设置」重新登录账号（或在「设置 → 模型」填好有效的API密钥），再点「一键重试」。${fileNote}。`
          : `请先点左下角「设置 → 模型」填好有效的API密钥，再点「一键重试」。${fileNote}。`,
        buttonLabel: '一键重试',
        prompt,
        showOpenSettings: true,
      }
    }
    const isQuota =
      code === 'QUOTA' ||
      code === 'ACCOUNT_QUOTA' ||
      status === 402 ||
      status === 429 ||
      /quota|balance|insufficient|额度|余额不足|rate[\s_-]*limit/i.test(msg)
    if (isQuota) {
      return {
        kind: 'quota',
        title: '本轮未跑通：接口额度不足或请求受限',
        detail: `请充值模型额度、切换可用模型或稍候片刻，再点「一键重试」。${fileNote}。`,
        buttonLabel: '一键重试',
        prompt,
        showOpenSettings: true,
      }
    }
    const shortReason = summarizeOtherFailure(code, msg)
    return {
      kind: 'error',
      title: shortReason ? `本轮未跑通：${shortReason}` : '刚才这一轮没跑通',
      detail: `${fileNote}；点「一键重试」即可直接继续。`,
      buttonLabel: '一键重试',
      prompt,
    }
  }

  if (s.error && opts.sessionRunning === false) {
    return {
      kind: 'error',
      title: '刚才这一步遇到了问题，可一键重试',
      detail: `${fileNote}；排查后点「一键重试」即可接着往下做。`,
      buttonLabel: '一键重试',
      prompt,
    }
  }

  if (s.step === 'intake' && !waitingSearchConfirm && opts.sessionRunning === false && Boolean(s.intake) && opts.promptAttempted !== false) {
    const now = opts.now ?? Date.now()
    const freshBeforePrompt = opts.promptAttempted === undefined && now - s.intake!.at < 1500
    if (!freshBeforePrompt) {
      return {
        kind: 'error',
        title: '刚才没跑起来，点一键重试即可继续',
        detail: `${fileNote}；若提示密钥或网络异常，修好后直接点「一键重试」即可开始。`,
        buttonLabel: '一键重试',
        prompt,
        showOpenSettings: true,
      }
    }
  }

  if (isStoppedMidway(s, opts.sessionRunning)) {
    return {
      kind: 'paused',
      title: '已暂停，做完的进度都留着',
      detail: '刚才中断了当前轮次；直接点「继续往下走」就能接着做，无需从历史消息分支。',
      buttonLabel: '继续往下走',
      prompt,
    }
  }
  return undefined
}

/** 一步步来（或重排）是否已完成第二遍查证微调，用于精确区分第二站（初稿）与第三站（交付前）。 */
export function isVerifyRoundDone(
  s: (Pick<SessionState, 'rounds' | 'output' | 'step'> & { mode?: SessionState['mode']; loopPaused?: boolean }) | undefined,
): boolean {
  if (!s) return false
  if ((s as SessionState & { loopPaused?: boolean }).loopPaused === true) return false
  if (s.mode === 'step' && s.step !== 'deliver' && !s.output?.selftest) return false
  return (
    s.rounds.some((r) => ((r.id as string) === 'selftest' || r.id === 'verify') && (r.status === 'done' || r.status === 'skipped')) ||
    !!s.output?.selftest ||
    s.step === 'deliver'
  )
}

export interface CheckTallySegment {
  key: 'specPass' | 'defaultPass' | 'pass' | 'fail' | 'unmeasured'
  label: string
  count: number
  bar: 'ok' | 'blue' | 'fail' | 'waitBar' | 'plain'
}

/**
 * “只帮我查”顶栏统计：必须醒目包含“不符”（红色），且各分项加总严格等于 report.items.length。
 * 当同时有 honest 时，将 report 中的 pass 精确拆成“按规范通过”与“规范没写·按通用标准查”。
 */
export function checkTally(s: SessionState): { total: number; segments: CheckTallySegment[] } | undefined {
  const report = s.output?.report
  if (s.mode !== 'check' || !report) return undefined
  const items = report.items
  const total = items.length
  const passTotal = total ? items.filter((r) => r.status === 'pass').length : report.summary.pass
  const fail = total ? items.filter((r) => r.status === 'fail').length : report.summary.fail
  const unmeasured = total ? items.filter((r) => r.status === 'unmeasured').length : report.summary.unmeasured
  const honest = s.output?.honest
  if (honest) {
    const profileById = new Map(s.profile.items.map((it) => [it.id, it]))
    const reviewIds = new Set(honest.review.map((r) => r.id).filter((id): id is string => !!id))
    const computedSpecPass = items.filter((r) => {
      if (r.status !== 'pass') return false
      const it = profileById.get(r.id)
      return !!it && it.source.kind !== 'default' && !reviewIds.has(r.id)
    }).length
    // 优先使用与 honest.pass 一致且不超 passTotal 的精确计数，保证四项非负且总和恒等于 report.items.length
    const specPass = honest.pass >= 0 && honest.pass <= passTotal ? honest.pass : Math.min(passTotal, computedSpecPass)
    const defaultPass = Math.max(0, passTotal - specPass)
    return {
      total: specPass + defaultPass + fail + unmeasured,
      segments: [
        { key: 'specPass', label: '按规范通过', count: specPass, bar: 'ok' },
        { key: 'defaultPass', label: '规范没写·按通用标准查', count: defaultPass, bar: 'blue' },
        { key: 'fail', label: '不符', count: fail, bar: 'fail' },
        { key: 'unmeasured', label: '待人工核对', count: unmeasured, bar: 'plain' },
      ],
    }
  }
  return {
    total: passTotal + fail + unmeasured,
    segments: [
      { key: 'pass', label: '通过', count: passTotal, bar: 'ok' },
      { key: 'fail', label: '不符', count: fail, bar: 'fail' },
      { key: 'unmeasured', label: '待人工核对', count: unmeasured, bar: 'plain' },
    ],
  }
}

/** 面板顶上的一句话和下面的小字。 */
export function headline(s: SessionState, opts: { sessionRunning?: boolean } = {}): { title: string; sub: string } {
  const report = s.output?.report
  const honest = s.output?.honest
  const waiting = pendingAsks(s.asks).length
  const fail = report?.summary.fail ?? 0
  const unmeasured = report?.summary.unmeasured ?? 0
  const pages = s.output?.pages ?? 0
  const fmt = s.profile.name ? `「${s.profile.name}」` : s.intake ? formatPhrase(s.intake) : ''
  const running = opts.sessionRunning === true || !!s.activeStage
  const stopped = isStoppedMidway(s, opts.sessionRunning)
  const retry = !running ? retryBannerOf(s, opts.sessionRunning !== undefined ? { sessionRunning: opts.sessionRunning } : {}) : undefined

  if (retry && retry.kind !== 'paused') {
    return {
      title: retry.title,
      sub: retry.detail,
    }
  }

  if (s.step === 'intake') {
    const waitingSearchConfirm = s.asks.some((a) => a.id === 'confirm-searched-spec' && !a.chosen)
    if (waitingSearchConfirm && !running) {
      return {
        title: '已搜到格式规范，请先确认',
        sub: '请核对下方搜到的规范名称、来源与核心格式要求；点「确认用这份规范排」或在对话里回复“确认”后马上开始。',
      }
    }
    if (s.intake) {
      return {
        title: '收到了，排版员马上开始',
        sub: `${s.mode === 'check' ? '要查的论文' : '论文'}《${s.intake.paper.name}》，格式按${fmt}。${s.mode === 'check' ? '你的文件不会被改动。' : '正文一个字不改。'}`,
      }
    }
    return s.mode === 'check'
      ? { title: '把要查的PDF或Word发过来', sub: '新建会话时，在“要查的论文”里放PDF或Word（docx、doc），“格式要求”里放规范/模板/范文、选内置学校或让排版员搜规范；你的文件不会被改动。' }
      : { title: '把论文发过来', sub: '新建会话时，在“论文”里放Word（docx、doc）或Markdown原稿，“格式要求”里放规范/模板/范文、选内置学校或让排版员搜规范给你确认。' }
  }

  if (stopped) {
    return {
      title: '已暂停，做完的进度都留着',
      sub: '刚才中断了当前轮次；直接点下方「继续往下走」或在输入框发一句“继续”就能接着做，不用点消息下方的分支按钮。',
    }
  }

  if (s.mode === 'check') {
    const wordMode = isWordCheckState(s)
    if (s.step === 'format' || (running && !report)) {
      return {
        title: s.step === 'format' ? '先把你交的格式拆成一条条要求' : (wordMode ? '正在逐节逐段核对Word样式' : '正在认PDF版面并逐项测量'),
        sub: `${fmt ? `格式按${fmt}。` : ''}${wordMode ? '正在读取Word各节页面设置与段落样式并逐项比对。' : '几个帮手并行拆格式、量页面。'}你的文件不会被改动。`,
      }
    }
    if (!report) {
      return { title: wordMode ? '核对Word文档格式' : '认PDF、逐项量、复核', sub: `${fmt ? `格式按${fmt}。` : ''}查完后这里会列出哪几项不符、在哪一处。你的文件不会被改动。` }
    }
    if (wordMode) {
      return {
        title: fail ? `${report.items.length}项里有${fail}项不符` : `${report.items.length}项里没有查出不符`,
        sub: `按${fmt || '格式档案'}核对了你这份Word文档的节设置与段落样式，你的文件没有被改动。${unmeasured ? `另有${unmeasured}项在Word源文件里看不出分页效果，请用Word打印预览过一眼。` : ''}`,
      }
    }
    return {
      title: fail ? `${report.items.length}项里有${fail}项不符` : `${report.items.length}项里没有不符的`,
      sub: `按${fmt || '格式档案'}查的是你这份PDF实际排出来的样子，共${pages}页，你的文件没有被改动。${unmeasured ? `另有${unmeasured}项没量，不算通过。` : ''}`,
    }
  }

  // 一键排完：只要还在跑（比如第一遍刚排出来，还在做按部位复核微调），绝不提前显示“排好了，可以交了”
  if (s.mode === 'auto' && running && s.step !== 'deliver') {
    if (report) {
      return {
        title: '初稿已排出，正在逐部位复核微调',
        sub: `第一遍共${pages}页，帮手正在按部位核对版式并微调，全部跑完后即可一键下载PDF和Word。`,
      }
    }
    return { title: '正在排', sub: '这段时间没有要你做的事。排好以后，这里只列必须你拿主意的，并给出PDF和Word下载按钮。' }
  }

  if (s.mode === 'step' && s.step === 'format') {
    return {
      title: '准备好了，先看格式',
      sub: '论文已经读入，格式要求也拆好了。想改哪一项可点右侧「改」或在对话里直接说；确认无误后点下方按钮开始排第一遍。',
    }
  }
  if (s.mode === 'step' && (s.step === 'content' || s.step === 'verify')) {
    if (running) {
      return { title: report ? '正在按部位复核与重排' : '正在认结构并排第一遍', sub: '这一步跑完会自动停下来给你看页面。' }
    }
    if (isVerifyRoundDone(s)) {
      return {
        title: '复核微调已完成，确认后即可交付',
        sub: `共${pages}页。你仍可点任意格式项右侧「改」微调版式，满意后点下方按钮导出最终PDF和Word。`,
      }
    }
    return {
      title: '初稿已排好，请过目页面与格式',
      sub: '你可以翻看页面、填改封面栏目或点格式项右侧「改」调整版式；确认后继续下一轮复核微调。',
    }
  }
  if (!report) return { title: '正在排', sub: '' }

  const reviewCount = s.output?.review?.length ?? 0
  if (honest) {
    const needReview = honest.review.length
    const left = [
      needReview ? `${needReview}项需要你复核` : '',
      waiting ? `${waiting}件事等你定` : '',
      reviewCount ? `${reviewCount}处版面提醒` : '',
    ].filter(Boolean)
    return {
      title: left.length ? `排好了，还有${left.join('，')}` : '排好了，可以交了',
      sub: `共${pages}页，点上方按钮即可下载PDF和Word；点击清单里任意一项可在页面上定位。`,
    }
  }

  const left = [fail ? `${fail}项没通过` : '', waiting ? `${waiting}件事等你定` : '', reviewCount ? `${reviewCount}处要你看` : ''].filter(Boolean)
  return {
    title: left.length ? `排好了，还有${left.join('，')}` : '排好了，可以交了',
    sub: `共${pages}页，每一项都是拿排好的PDF量出来的，点一项看它在哪。${unmeasured ? `另有${unmeasured}项没量，不算通过。` : ''}`,
  }
}

export const STEP_BAR = [
  { id: 'format', label: '准备' },
  { id: 'verify', label: '排版循环' },
  { id: 'deliver', label: '交付' },
] as const

// ---------------------------------------------------------------- 页面上的标签和量线

export interface PageMark {
  y: number
  text: string
  short: string
  tone: 'blue' | 'fail'
}

export function pageMarks(items: readonly FormatItem[], map: readonly FlowEntry[], results: Map<string, CheckResult>, page: number): PageMark[] {
  const fails: PageMark[] = []
  for (const r of results.values()) {
    if (r.status !== 'fail') continue
    const w = r.where?.find((x) => x.page === page)
    if (w && !fails.some((f) => Math.abs(f.y - w.y) < 1)) fails.push({ y: w.y, text: r.why ?? r.say, short: '不符', tone: 'fail' })
  }
  const seen = new Set<string>()
  const blue: PageMark[] = []
  for (const e of pageEntries(map, page)) {
    if (seen.has(e.part)) continue
    seen.add(e.part)
    const text = partLabel(items, e.part)
    const y = e.baselines[0]!
    if (text && !fails.some((f) => Math.abs(f.y - y) < 14)) blue.push({ y: y, text, short: own(items, e.part, '字号')?.say ?? partName(e.part), tone: 'blue' })
  }
  return [...blue, ...fails].sort((a, b) => a.y - b.y)
}

export function spread<T extends { y: number }>(marks: readonly T[], minGap: number): (T & { at: number })[] {
  let last = -Infinity
  return marks.map((m) => {
    const at = Math.max(m.y, last + minGap)
    last = at
    return { ...m, at }
  })
}

export interface Dim {
  kind: 'v' | 'h'
  at: number
  from: number
  to: number
  text: string
  bad?: boolean
}

export function pageDims(map: readonly FlowEntry[], page: number, paperWidth: number, bad: ReadonlySet<string> = new Set()): Dim[] {
  const es = pageEntries(map, page)
  if (!es.length) return []
  const out: Dim[] = []
  const first = es[0]!
  out.push({ kind: 'v', at: 40, from: 0, to: first.baselines[0]!, text: first.baselines[0]!.toFixed(1), bad: bad.has(`@${first.part}`) })
  for (let i = 0; i + 1 < es.length; i++) {
    const a = es[i]!
    const b = es[i + 1]!
    if (a.part === '正文' && b.part === '正文') continue
    const y0 = a.baselines.at(-1)!
    const y1 = b.baselines[0]!
    out.push({ kind: 'v', at: 40, from: y0, to: y1, text: (y1 - y0).toFixed(1), bad: bad.has(`${a.part}>${b.part}`) })
  }
  const body = es.find((e) => e.part === '正文' && e.baselines.length > 1)
  if (body) out.push({ kind: 'v', at: paperWidth - 46, from: body.baselines[0]!, to: body.baselines[1]!, text: (body.baselines[1]! - body.baselines[0]!).toFixed(1), bad: bad.has('正文') })
  const bodies = es.filter((e) => e.part === '正文')
  if (bodies.length) {
    const x0 = Math.min(...bodies.map((e) => e.x0))
    const x1 = Math.max(...bodies.map((e) => e.x1))
    out.push({ kind: 'h', at: 800, from: 0, to: x0, text: x0.toFixed(1) })
    out.push({ kind: 'h', at: 800, from: x1, to: paperWidth, text: (paperWidth - x1).toFixed(1) })
  }
  return out
}

export function badDimKeys(items: readonly FormatItem[], results: Map<string, CheckResult>): Set<string> {
  const out = new Set<string>()
  for (const it of items) {
    if (results.get(it.id)?.status !== 'fail' || !it.check) continue
    const c = it.check
    if (c.metric === 'gap') out.add(`${c.from}>${c.to}`)
    if (c.metric === 'pitch') out.add(c.of)
    if (c.metric === 'position') out.add(`@${c.of}`)
  }
  return out
}

// ---------------------------------------------------------------- 定位

export function partSize(items: readonly FormatItem[], part: string): number {
  const c = items.find((i) => i.part === part && i.check?.metric === 'font-size')?.check
  return c && c.metric === 'font-size' ? c.target : 12
}

const ON_BODY = new Set(['页边距', '纸张', '全文'])

export function locateItem(item: FormatItem, result: CheckResult | undefined, map: readonly FlowEntry[]): Spot | undefined {
  const w = result?.status === 'fail' ? result.where?.[0] : undefined
  if (w) {
    const line = pageEntries(map, w.page).find((e) => e.baselines.some((y) => Math.abs(y - w.y) < 1))
    return { page: w.page, y: w.y, yEnd: w.y, x0: line?.x0 ?? 90, x1: line?.x1 ?? 505 }
  }
  if (item.pair) return pairSpots(map, item.pair.from, item.pair.to)[0]
  const part = ON_BODY.has(item.part) ? '正文' : item.part
  return firstSpot(map, part)
}
