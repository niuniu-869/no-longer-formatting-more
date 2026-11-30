// 默认量法（SPEC 3.7）：档案里没写 check 的格式项，按“部位 + 属性”推一个检查器已有的量法。
//
// 只在检查时现推，不写回档案（排版器、Word 导出读档案里的 check，推出来的量法不该影响它们）。
// 内置档案、用户规范拆出来的档案都走这一处。档案里显式写了 check 的优先，原样用。
//
// 推不出来的（内容性的规则、检查器没有这种量法、认不出说的是哪一处）写明原因，结果记“没量”，不拿别的行顶替：
//   - 封面、题名页、声明页、书脊上的各栏：版面特征认不出是哪一栏，对照表也只记到“封面”“声明页”，不分栏。
//   - 带 slot 的项（某一部位里的某一处：签名栏、脚注序号、表体分隔线……）：检查器只认到部位，不分这一处。
//     例外是 slot 为 title 的（摘要、目录、参考文献、致谢、附录这类部分的标题）：标题行认得出，量这一部分的标题。
//   - 量法和这一项说的不是一回事的：表格里各格的对齐、表头加粗、公式的对齐缩进行距、左对齐又带缩进的段落。

import { parseRelativePlacement } from '../placement.ts'
import { ALIGNS, type Align, type Check, type FormatItem, findItem, itemIndentPt, itemPt, itemSizePt, type Profile } from '../profile.ts'
import { PAPER } from '../units.ts'

/** 量法从哪来：档案里写的（explicit）、按部位和属性推的（default）、没有（none）。 */
export type CheckFrom = 'explicit' | 'default' | 'none'

export interface ResolvedCheck {
  from: CheckFrom
  check?: Check
  /** 没有量法的原因（from 为 none 时）。 */
  why?: string
}

/**
 * 推出来的量法用的容差，pt。自己排的 PDF 基线落在 0.1 磅的格上（SPEC 3.2：CSS 的 1px 当 0.1pt），
 * 目标不在格上时（如 24.45）逐行 24.4、24.5 交替，最多差 0.05，再留 0.01 给量具；别人交来的 PDF 另有下限 FOREIGN_TOL。
 */
export const DEFAULT_TOL = 0.06
/** 缩进的容差，pt。 */
export const DEFAULT_INDENT_TOL = 0.1

/** 表单式的部位：各栏认不出是哪一栏。 */
const FORM_PARTS: ReadonlySet<string> = new Set(['封面', '题名页', '声明页', '书脊'])
/** 有自己标题的部分（slot 为 title 的项量这一部分的标题行）。 */
export const TITLE_PARTS: ReadonlySet<string> = new Set(['中文摘要', '英文摘要', '目录', '英文目录', '参考文献', '附录', '致谢', '成果清单'])
/** 一行一块的部位：首行缩进量首行左端到版心左沿（inset），没有续行可比。 */
const INSET_PARTS: ReadonlySet<string> = new Set(['一级标题', '二级标题', '三级标题', '四级标题', '目录', '英文目录'])
/** 段落类的部位：首行缩进量首行比续行多缩进多少（indent）。 */
const INDENT_PARTS: ReadonlySet<string> = new Set(['正文', '中文摘要', '英文摘要', '关键词', '参考文献', '致谢', '附录', '成果清单', '表注', '图注', '脚注'])
/** 没有自己的行可量的部位（版面、全文这一类，量法另写在页边距、正文上）。 */
const NO_LINES: ReadonlySet<string> = new Set(['纸张', '页边距', '装订', '全文', '其他', '题目', '作者信息', '图表清单', '符号说明', '图'])
/** 内容性的属性：量不出来，要人看。 */
const CONTENT_PROPS: ReadonlySet<string> = new Set(['内容', '编号格式', '顺序', '字数', '数量', '语言', '著录标准', '颜色', '页码格式', '单双面', '分栏', '其他'])

const none = (why: string): ResolvedCheck => ({ from: 'none', why })
const dflt = (check: Check): ResolvedCheck => ({ from: 'default', check })

/** 这一部位（同一级、同一 slot）有没有不为 0 的首行缩进或悬挂缩进。 */
function hasIndent(profile: Profile, it: FormatItem): boolean {
  const opts = { ...(it.level ? { level: it.level } : {}), ...(it.slot ? { slot: it.slot } : {}) }
  return (['首行缩进', '悬挂缩进'] as const).some((prop) => {
    const x = findItem(profile, it.part, prop, opts)
    return typeof x?.value === 'number' && x.value !== 0
  })
}

/** 这一部位（同一级）的字号，pt：字符数换成磅用。 */
function partSize(profile: Profile, it: FormatItem): number | undefined {
  const x = findItem(profile, it.part, '字号', it.level ? { level: it.level } : {})
  return x ? itemSizePt(x) : undefined
}

/** 一条格式项用什么量法：档案里写了用档案的；没写按部位和属性推；推不出写原因。 */
export function resolveCheck(it: FormatItem, profile: Profile): ResolvedCheck {
  if (it.check?.metric === 'none') return { from: 'explicit', why: it.check.why }
  if (it.check?.metric === 'align' && it.check.target === 'left' && !it.check.title && hasIndent(profile, it))
    return none('左对齐又写了首行缩进（或悬挂缩进）：按版心左沿量会把缩进当成没对齐，不量（缩进另有一项）')
  if (it.check) return { from: 'explicit', check: it.check }
  const of = it.part
  const prop = it.prop
  if (CONTENT_PROPS.has(prop)) return none('内容性的规则，检查器量不出来，要人看')
  // 纸张大小：只对正文/内页按纸型宽高量每一页；封面/封皮/印制用纸（如 A3 封皮）不拿去校验正文内页
  if (of === '纸张' && prop === '纸张大小') {
    if (it.slot && !/^(body|main|content|inner|内页|正文)$/i.test(it.slot)) {
      return none(`这一项只管封面或印制用纸（${it.slot}），不拿它校验正文内页纸张`)
    }
    const paper = typeof it.value === 'string' ? PAPER[it.value] : undefined
    return paper ? dflt({ metric: 'paper', target: { width: paper.width, height: paper.height }, tol: 0.1 }) : none('纸型认不出')
  }
  if (FORM_PARTS.has(of))
    return none(`${of}上的各栏认不出是哪一栏（按版面特征认不出；对照表也只记到“${of}”，不分栏），不拿别的行顶替，要人看`)
  if (NO_LINES.has(of)) return none(`“${of}”没有自己的行可量，这一项检查器没有量法，要人看`)
  const title = it.slot === 'title' && TITLE_PARTS.has(of)
  if (it.slot && !title) return none(`这一项只管“${of}”里的某一处（${it.slot}），检查器只认到部位、分不出这一处，不量`)
  const t = title ? { title: true as const } : {}
  const len = itemPt(it)

  if (it.pair) {
    if (it.pair.to === '脚注') return none('正文末行到脚注的距离随这一页排了几行变（脚注排在页底），档案的值是下限，检查器不量')
    if ((prop === '段前' || prop === '段后') && len !== undefined) return dflt({ metric: 'gap', from: it.pair.from, to: it.pair.to, target: len, tol: DEFAULT_TOL })
    return none('这一对部位之间的距离写的不是长度，量不了')
  }
  if (of === '表格' && (prop === '字体' || prop === '西文字体' || prop === '字号' || prop === '行距')) {
    return none('“表格”部位在排版器里只指表上方的单位行，表内各格文字按“表内文字”核对，不拿单位行顶替整张表')
  }
  switch (prop) {
    case '字体':
    case '西文字体':
      if (typeof it.value !== 'string' || !it.value) return none('字体名认不出')
      return dflt({ metric: 'font', of, script: prop === '字体' ? 'cjk' : 'latin', target: it.value, ...t })
    case '字号': {
      const pt = itemSizePt(it)
      return pt === undefined ? none('字号认不出') : dflt({ metric: 'font-size', of, target: pt, tol: DEFAULT_TOL, ...t })
    }
    case '加粗':
      if (typeof it.value !== 'boolean') return none('加粗的值不是“是 / 否”')
      if (of === '表格') return none('表头加粗：检查器认不出表头那一行，不量')
      return dflt({ metric: 'bold', of, target: it.value, ...t })
    case '对齐': {
      if (!(ALIGNS as readonly unknown[]).includes(it.value)) return none('对齐的写法认不出')
      if (of === '表内文字') return none('表格里各格的对齐：检查器只会按版心左右沿量对齐，量不了格子里的对齐')
      if (of === '公式') return none('公式的对齐：公式行带着编号，按版心量对齐量不准，不量')
      const target = it.value as Align
      if (target === 'left' && !title && hasIndent(profile, it))
        return none('左对齐又写了首行缩进（或悬挂缩进）：按版心左沿量会把缩进当成没对齐，不量（缩进另有一项）')
      return dflt({ metric: 'align', of, target, ...t })
    }
    case '首行缩进':
    case '悬挂缩进': {
      if (of === '公式') return none('公式的缩进：公式行不是段落，不量')
      if (!INSET_PARTS.has(of) && !INDENT_PARTS.has(of)) return none(`“${of}”的缩进检查器没有量法`)
      if (prop === '悬挂缩进' && !INDENT_PARTS.has(of)) return none(`“${of}”的悬挂缩进检查器没有量法`)
      const size = partSize(profile, it)
      const chars = it.unit === '字符' || it.unit === '字'
      const pt = chars ? (size !== undefined ? itemIndentPt(it, size) : undefined) : itemPt(it)
      if (pt === undefined) return none(chars ? `缩进写成字符数，档案里没有“${of}”的字号，换不成磅` : '缩进写的不是长度')
      // 悬挂缩进：首行比续行靠左，目标是负数
      if (prop === '悬挂缩进') return dflt({ metric: 'indent', of, target: -pt, tol: DEFAULT_INDENT_TOL })
      if (INSET_PARTS.has(of)) {
        // 居中或右对齐的标题写“无缩进（首行缩进 0）”指不加首行偏移，不应要求左端贴版心左边（否则居中章标题全被误判不符）
        if (pt === 0) {
          const al = findItem(profile, of, '对齐', { ...(it.level ? { level: it.level } : {}), ...(it.slot ? { slot: it.slot } : {}) })?.value
          if (al === 'center' || al === 'right') return dflt({ metric: 'align', of, target: al, ...t })
        }
        return dflt({ metric: 'inset', of, target: pt, tol: DEFAULT_TOL })
      }
      return dflt({ metric: 'indent', of, target: pt, tol: DEFAULT_INDENT_TOL })
    }
    case '行距':
      if (of === '公式') return none('公式的行距：一条公式里上下几行（分式、上下标）的基线不是行距，不量')
      if (len === undefined) return none('行距写成倍数，不知道这种字体一倍是多少磅，换不成磅')
      // 目录条目一条一行，条目之间的距离就是行距；别的部位只量同一段里折行的行距（段落之间的距离档案没写时各家排法不一）
      return dflt({ metric: 'pitch', of, target: len, tol: DEFAULT_TOL, ...(of === '目录' || of === '英文目录' ? {} : { within: true as const }), ...t })
    case '位置': {
      if (len !== undefined) return dflt({ metric: 'position', of, target: len, tol: DEFAULT_TOL, ...t })
      if (!title && (of === '表题' || of === '表注' || of === '图题' || of === '图注')) {
        let figureCaptionAbove: boolean | undefined
        if (of === '图注') {
          const fcap = findItem(profile, '图题', '位置')
          const parsedCap = fcap ? parseRelativePlacement('图题', fcap.value, fcap.say) : undefined
          figureCaptionAbove = parsedCap?.relation === 'above' && parsedCap.anchor === '图'
        }
        const parsed = parseRelativePlacement(of, it.value, it.say, { figureCaptionAbove })
        if (parsed) return dflt({ metric: 'order', of, relation: parsed.relation, anchor: parsed.anchor })
      }
      return none('位置写的是文字说明，不是距离，要人看')
    }
    case '下边距':
      if (of === '脚注' && len !== undefined) return dflt({ metric: 'last-baseline', of, target: len, tol: DEFAULT_TOL })
      return none(`“${of}”的下边距检查器没有量法`)
    case '左边距':
    case '右边距':
      if (of === '公式') return none('公式的左右边距：写法各档案不一（到版心还是到纸边），不量')
      if (len === undefined) return none('边距写的不是长度')
      return dflt({ metric: prop === '左边距' ? 'margin-left' : 'margin-right', of, target: len, tol: DEFAULT_TOL })
    case '线型':
      if (typeof it.value !== 'number' || len === undefined) return none('线型写的不是粗细')
      if (of === '脚注') return dflt({ metric: 'rule-thickness', of, target: len, tol: DEFAULT_TOL })
      // 表格的线：level 1 顶线、2 栏目线（表头下）、3 底线
      if (of === '表格' && it.level !== undefined && it.level <= 3) return dflt({ metric: 'rule-thickness', of, target: len, tol: DEFAULT_TOL })
      return none(`“${of}”的这种线检查器没有量法`)
    case '起始规则':
      if (of !== '一级标题' && !TITLE_PARTS.has(of)) return none('起始规则检查器只量章标题和独立部分从哪一页开始')
      if (it.value === 'odd-page' || it.value === 'odd') return dflt({ metric: 'starts-page', of, target: 'odd' })
      if (it.value === 'page' || it.value === 'new-page' || it.value === 'any') return dflt({ metric: 'starts-page', of, target: 'any' })
      return none('起始规则的写法认不出')
    case '分隔符': {
      if (of === '一级标题' || of === '二级标题' || of === '三级标题' || of === '四级标题' || of === '图题' || of === '表题') {
        const size = partSize(profile, it)
        let pt = size !== undefined ? itemIndentPt(it, size) : itemPt(it)
        if (pt === undefined && size !== undefined) {
          const desc = `${String(it.value ?? '')} ${it.say ?? ''}`
          if (/空\s*(?:一|1)\s*个?\s*(?:汉字符|全角|汉字|字)/.test(desc)) pt = size
          else if (/空\s*(?:二|两|2)\s*个?\s*(?:汉字符|全角|汉字|字)/.test(desc)) pt = 2 * size
          else if (/空\s*(?:半|0\.5)\s*个?\s*(?:汉字符|汉字|字)|空\s*(?:一|1)\s*个?\s*(?:半角|英文)?(?:空格|字符|格)/.test(desc)) pt = 0.5 * size
        }
        if (pt !== undefined && pt >= 0) {
          return dflt({ metric: 'separator', of, target: pt, tol: Math.max(1.0, Math.round(pt * 0.3 * 100) / 100) })
        }
      }
      return none(`“${prop}”这种属性检查器没有量法，要人看`)
    }
    default:
      return none(`“${prop}”这种属性检查器没有量法，要人看`)
  }
}
