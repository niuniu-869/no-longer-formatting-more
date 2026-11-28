/**
 * 用户手动修改格式项（一步步来三处停顿、一键排完排好后，在右侧面板点“改”或在对话里请排版员改）：
 * - 持久化在会话目录 `user-edits.json`；
 * - 支持按 `id` 或 `(part, prop)` 定位，认识常见中文叫法（章标题→一级标题、表名→表题、五号、1.5倍行距、居中、不加粗、2字符、2.5厘米等）；
 * - 修改字号、行距、边距、段前段后时，复用 wordspec 的基线换算，联动重算多倍行距、版心行数和检查器的 target，并把出处标成 `{ kind: 'user' }`。
 */
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Engine, FormatItem, Profile } from './engine.ts'
import { lengthFor } from './wordcheck.ts'
import { parseAmount, tidySpecItem, type WordSetting, wordToBaselines } from './wordspec.ts'

export const USER_EDITS_FILE = 'user-edits.json'

export interface UserEditInput {
  id?: string
  part?: string
  prop?: string
  value: string
}

export interface SavedUserEdit {
  id: string
  part: string
  prop: FormatItem['prop']
  raw: string
  say: string
  value: FormatItem['value']
  unit: FormatItem['unit']
  updatedAt: number
}

/** 界面上的口语部位名 → 档案里的标准部位名。 */
const PART_ALIASES: Record<string, string> = {
  章标题: '一级标题',
  一级标题: '一级标题',
  节标题: '二级标题',
  二级标题: '二级标题',
  条标题: '三级标题',
  小节标题: '三级标题',
  三级标题: '三级标题',
  四级标题: '四级标题',
  表名: '表题',
  表题: '表题',
  表注: '表注',
  表的资料来源: '表注',
  表格资料来源: '表注',
  表头: '表格',
  表内文字: '表内文字',
  表格: '表格',
  图名: '图题',
  图题: '图题',
  图注: '图注',
  图的资料来源: '图注',
  图片资料来源: '图注',
  图表来源: '图注',
  引用标注: '引用标注',
  页边距: '页边距',
  页面: '页边距',
  正文: '正文',
  页眉: '页眉',
  页脚: '页码',
  页码: '页码',
  目录: '目录',
  英文目录: '英文目录',
  参考文献: '参考文献',
  摘要: '中文摘要',
  中文摘要: '中文摘要',
  英文摘要: '英文摘要',
  封面: '封面',
  声明: '声明页',
  声明页: '声明页',
  致谢: '致谢',
  脚注: '脚注',
}

const PROP_ALIASES: Record<string, FormatItem['prop']> = {
  字号: '字号',
  字体: '字体',
  中文字体: '字体',
  西文字体: '西文字体',
  英文字体: '西文字体',
  加粗: '加粗',
  粗体: '加粗',
  对齐: '对齐',
  对齐方式: '对齐',
  行距: '行距',
  行高: '行距',
  首行缩进: '首行缩进',
  缩进: '首行缩进',
  悬挂缩进: '悬挂缩进',
  段前: '段前',
  段前距: '段前',
  段后: '段后',
  段后距: '段后',
  上边距: '上边距',
  下边距: '下边距',
  左边距: '左边距',
  右边距: '右边距',
  页眉距: '页眉距',
  页脚距: '页脚距',
  位置: '位置',
  起始规则: '起始规则',
  换页: '起始规则',
}

const ALIGN_MAP: [RegExp, string, string][] = [
  [/^(?:居中|居中对齐|center)$/i, 'center', '居中'],
  [/^(?:左对齐|居左|顶格|靠左|left)$/i, 'left', '左对齐'],
  [/^(?:右对齐|居右|靠右|right)$/i, 'right', '右对齐'],
  [/^(?:两端对齐|分散对齐|justify)$/i, 'justify', '两端对齐'],
]

const r2 = (v: number) => Math.round(v * 100) / 100

const TABLE_TEXT_PROPS: ReadonlySet<string> = new Set(['字体', '西文字体', '字号', '行距'])

const SYNTHETIC_PLACEMENT_ITEMS: Readonly<Record<string, FormatItem>> = {
  表题: { id: 'table-caption.position', part: '表题', prop: '位置', say: '表名置于表上方', value: '表上方', unit: '无', source: { kind: 'default', why: '通行做法' } },
  表注: { id: 'table-note.position', part: '表注', prop: '位置', say: '资料来源置于表下方', value: '表下方', unit: '无', source: { kind: 'default', why: '通行做法' } },
  图题: { id: 'figure-caption.position', part: '图题', prop: '位置', say: '图名置于图下方', value: '图下方', unit: '无', source: { kind: 'default', why: '通行做法' } },
  图注: { id: 'figure-note.position', part: '图注', prop: '位置', say: '资料来源置于图名下方', value: '图名之下', unit: '无', source: { kind: 'default', why: '通行做法' } },
  引用标注: { id: 'cite.position', part: '引用标注', prop: '位置', say: '引用标注置于正文中', value: 'inline', unit: '无', source: { kind: 'default', why: '通行做法' } },
}

export function resolveTargetItem(items: readonly FormatItem[], input: UserEditInput): FormatItem | undefined {
  const wantedId = input.id?.trim()
  if (wantedId) {
    const exact = items.find((x) => x.id === wantedId)
    if (exact) return exact
  }
  const rawPart = (input.part ?? '').trim()
  const rawProp = (input.prop ?? '').trim()
  if (!rawPart && !rawProp) return undefined
  const part = PART_ALIASES[rawPart] ?? rawPart
  const prop = PROP_ALIASES[rawProp] ?? (rawProp as FormatItem['prop'])
  // 用户写“表格 + 字体/西文字体/字号/行距”时，排版器表内各格归“表内文字”管，优先命中“表内文字”主项（G-03）
  if ((rawPart === '表格' || part === '表格') && TABLE_TEXT_PROPS.has(prop)) {
    const cellTarget =
      items.find((x) => x.part === '表内文字' && x.prop === prop && !x.slot && !x.pair && !x.id.endsWith('.front')) ??
      items.find((x) => x.part === '表内文字' && x.prop === prop)
    if (cellTarget) return cellTarget
  }
  // 优先找没有 slot、没有特殊 pair 的主项
  return (
    items.find((x) => x.part === part && x.prop === prop && !x.slot && !x.id.endsWith('.front')) ??
    items.find((x) => x.part === part && x.prop === prop) ??
    (prop === '页眉距' ? items.find((x) => x.part === '页眉' && x.prop === '位置' && !x.slot) : undefined) ??
    (prop === '页脚距' ? items.find((x) => x.part === '页码' && x.prop === '位置' && !x.slot) : undefined) ??
    (prop === '位置' && SYNTHETIC_PLACEMENT_ITEMS[part] ? structuredClone(SYNTHETIC_PLACEMENT_ITEMS[part]) : undefined)
  )
}

/** 把用户输入的规范说法解析成 `{ say, value, unit }`；无法识别时返回错误原因。 */
export function parseUserFormatValue(
  e: Engine,
  target: FormatItem,
  rawInput: string,
  requestedProp?: string,
): { ok: true; prop: FormatItem['prop']; say: string; value: FormatItem['value']; unit: FormatItem['unit'] } | { ok: false; error: string } {
  const raw = rawInput.trim()
  if (!raw) return { ok: false, error: '请输入要改成的格式值' }
  if (raw.length > 120) return { ok: false, error: '格式值太长，请写简短的规范说法（如“五号”“1.5倍行距”“居中”）' }
  const prop = requestedProp && PROP_ALIASES[requestedProp] ? PROP_ALIASES[requestedProp]! : target.prop

  if (prop === '字号') {
    const cleaned = raw.replace(/（[^）]*）|\([^)]*\)/g, '').replace(/字号|号字|字$/g, '').trim()
    const sizeName = e.normalizeSizeName(cleaned) ?? e.normalizeSizeName(raw.replace(/字$/, ''))
    if (sizeName) {
      const say = sizeName.endsWith('号') || sizeName.endsWith('初') || sizeName.endsWith('小') ? `${sizeName.replace(/号$/, '')}号`.replace(/^(初|小初|一|小一|二|小二|三|小三|四|小四|五|小五|六|小六|七|八)号$/, (_, n: string) => `${n}号`) : sizeName
      return { ok: true, prop: '字号', say: say.endsWith('号') ? say : `${sizeName}号`, value: sizeName, unit: '字号名' }
    }
    const amt = parseAmount(raw)
    if (amt && amt.value >= 5 && amt.value <= 72 && /磅|pt|^\d+(?:\.\d+)?$/i.test(raw)) {
      return { ok: true, prop: '字号', say: `${amt.value}磅`, value: amt.value, unit: '磅' }
    }
    return { ok: false, error: `没认出字号“${raw}”，可填如：三号、小三、四号、小四、五号，或 12磅` }
  }

  if (prop === '字体' || prop === '西文字体') {
    const font = raw.replace(/^(?:中文|西文|英文)?字体[：:\s]*/, '').trim()
    if (!font) return { ok: false, error: '请填写字体名称，如：宋体、黑体、仿宋、楷体、Times New Roman' }
    return { ok: true, prop, say: font, value: font, unit: '无' }
  }

  if (prop === '加粗') {
    if (/^(?:加粗|粗体|是|true|bold|1)$/i.test(raw)) return { ok: true, prop: '加粗', say: '加粗', value: true, unit: '无' }
    if (/^(?:不加粗|常规|正常|否|false|normal|0|取消加粗)$/i.test(raw)) return { ok: true, prop: '加粗', say: '不加粗', value: false, unit: '无' }
    return { ok: false, error: `加粗请填“加粗”或“不加粗”` }
  }

  if (prop === '对齐') {
    const hit = ALIGN_MAP.find(([re]) => re.test(raw))
    if (hit) return { ok: true, prop: '对齐', say: hit[2], value: hit[1], unit: '无' }
    return { ok: false, error: `对齐方式请填：居中、左对齐、右对齐 或 两端对齐` }
  }

  if (prop === '行距') {
    if (/^单倍(?:行距)?$/.test(raw)) return { ok: true, prop: '行距', say: '单倍行距', value: 1, unit: '倍' }
    if (/^双倍(?:行距)?$/.test(raw)) return { ok: true, prop: '行距', say: '2倍行距', value: 2, unit: '倍' }
    const amt = parseAmount(raw)
    if (!amt || amt.value <= 0) return { ok: false, error: `没认出行距“${raw}”，可填如：1.5倍行距、单倍行距、固定值20磅` }
    if (/倍/.test(raw) || (!/磅|pt|厘米|cm|毫米|mm/i.test(raw) && amt.value <= 4)) {
      return { ok: true, prop: '行距', say: `${amt.value}倍行距`, value: amt.value, unit: '倍' }
    }
    if (/厘米|cm/i.test(raw)) return { ok: true, prop: '行距', say: `${amt.value}厘米`, value: amt.value, unit: '厘米' }
    if (/毫米|mm/i.test(raw)) return { ok: true, prop: '行距', say: `${amt.value}毫米`, value: amt.value, unit: '毫米' }
    const min = /最小值|至少/.test(raw)
    return { ok: true, prop: '行距', say: `${min ? '最小值' : '固定值'}${amt.value}磅`, value: amt.value, unit: '磅' }
  }

  if (prop === '首行缩进' || prop === '悬挂缩进') {
    if (/^(?:无|无缩进|不缩进|顶格|0|0字符)$/.test(raw)) {
      return { ok: true, prop, say: '无缩进', value: 0, unit: '字符' }
    }
    const amt = parseAmount(raw)
    if (amt && amt.value >= 0 && amt.value <= 10) {
      if (/磅|pt/i.test(raw)) return { ok: true, prop, say: `${prop}${amt.value}磅`, value: amt.value, unit: '磅' }
      return { ok: true, prop, say: `${prop}${amt.value}字符`, value: amt.value, unit: '字符' }
    }
    return { ok: false, error: `${prop}请填如：2字符、无缩进` }
  }

  if (prop === '段前' || prop === '段后') {
    if (/^(?:无|0|0行|0磅)$/.test(raw)) return { ok: true, prop, say: `${prop}0行`, value: 0, unit: '行' }
    const amt = parseAmount(raw)
    if (!amt || amt.value < 0 || amt.value > 200) return { ok: false, error: `${prop}请填如：0.5行、1行、6磅、12磅` }
    if (/磅|pt/i.test(raw) || (!/行/.test(raw) && amt.value > 5)) {
      return { ok: true, prop, say: `${prop}${amt.value}磅`, value: amt.value, unit: '磅' }
    }
    return { ok: true, prop, say: `${prop}${amt.value}行`, value: amt.value, unit: '行' }
  }

  if (prop === '位置') {
    if (target.part === '表题' || target.part === '表注' || target.part === '图题' || target.part === '图注') {
      const parsed = e.parseRelativePlacement(target.part, raw, raw)
      if (parsed) {
        const stdValue =
          target.part === '表题'
            ? parsed.relation === 'below' ? '表下方' : '表上方'
            : target.part === '表注'
              ? parsed.relation === 'above' ? '表上方' : '表下方'
              : target.part === '图题'
                ? parsed.relation === 'above' ? '图上方' : '图下方'
                : parsed.ambiguousBelowFigure
                  ? '图名之下'
                  : parsed.relation === 'above'
                    ? '图名之上'
                    : '图名之下'
        return { ok: true, prop: '位置', say: raw, value: stdValue, unit: '无' }
      }
      const amt = parseAmount(raw)
      if (!(amt && amt.value > 0 && amt.value <= 500 && /毫米|mm|厘米|cm|磅|pt|英寸|in/i.test(raw))) {
        const hint =
          target.part === '图注'
            ? '图注位置请填：图名之下 或 图名之上'
            : target.part === '图题'
              ? '图题位置请填：图下方 或 图上方'
              : target.part === '表题'
                ? '表题位置请填：表上方 或 表下方'
                : '表注位置请填：表下方 或 表上方'
        return { ok: false, error: hint }
      }
    } else if (target.part === '引用标注') {
      if (/^(?:上标|右上角?|superscript|super)$/i.test(raw)) {
        return { ok: true, prop: '位置', say: /^(?:super|superscript)$/i.test(raw) ? '上标' : raw, value: 'super', unit: '无' }
      }
      if (/^(?:平排|同行|同一行|与正文同高?|inline)$/i.test(raw)) {
        return { ok: true, prop: '位置', say: /^inline$/i.test(raw) ? '平排' : raw, value: 'inline', unit: '无' }
      }
      if (/^(?:照原稿|保持原样|asis)$/i.test(raw)) {
        return { ok: true, prop: '位置', say: /^asis$/i.test(raw) ? '照原稿' : raw, value: 'asis', unit: '无' }
      }
      return { ok: false, error: '引用标注位置请填：上标、平排 或 照原稿' }
    }
  }

  if (prop === '上边距' || prop === '下边距' || prop === '左边距' || prop === '右边距' || prop === '页眉距' || prop === '页脚距' || prop === '位置') {
    const amt = parseAmount(raw)
    if (!amt || amt.value <= 0 || amt.value > 500) {
      return { ok: false, error: `${prop}请填带单位的数值，如：2.5厘米、25毫米、72磅` }
    }
    const unit: FormatItem['unit'] = /毫米|mm/i.test(raw) ? '毫米' : /磅|pt/i.test(raw) ? '磅' : /英寸|in/i.test(raw) ? '英寸' : '厘米'
    return { ok: true, prop, say: `${prop}${amt.value}${unit}`, value: amt.value, unit }
  }

  if (prop === '起始规则') {
    if (/奇数页|odd/i.test(raw)) return { ok: true, prop, say: '奇数页起', value: 'odd-page', unit: '无' }
    if (/另起一页|新页|换页|page/i.test(raw)) return { ok: true, prop, say: '另起一页', value: 'page', unit: '无' }
    if (/接排|连续|不换页|inline/i.test(raw)) return { ok: true, prop, say: '接排', value: 'inline', unit: '无' }
    return { ok: false, error: '起始规则请填：另起一页、奇数页起 或 接排' }
  }

  return { ok: true, prop, say: raw, value: raw, unit: target.unit }
}

/** 根据已有的多倍行距说法（如“1.5倍行距”），当同部位字号被用户修改时同步重算它的基线行距。 */
function inferExistingPitchWord(it: FormatItem): WordSetting | undefined {
  if (it.prop !== '行距') return undefined
  const s = String(it.say ?? '').replace(/\s+/g, '')
  if (/单倍/.test(s)) return { kind: 'pitch', rule: 'auto', value: 1 }
  if (/双倍/.test(s)) return { kind: 'pitch', rule: 'auto', value: 2 }
  const m = /(\d+(?:\.\d+)?)倍/.exec(s)
  if (m) return { kind: 'pitch', rule: 'auto', value: Number(m[1]) }
  return undefined
}

/** 更新单条格式项上的检查器 target，让后续 checkPdf / honest 按用户改后的目标核对。 */
function syncItemCheck(e: Engine, it: FormatItem): void {
  const of = it.part
  if (it.prop === '字号') {
    const pt = e.itemSizePt(it)
    if (pt !== undefined) it.check = { metric: 'font-size', of, target: r2(pt), tol: 0.2 }
  } else if ((it.prop === '字体' || it.prop === '西文字体') && typeof it.value === 'string') {
    const script: 'cjk' | 'latin' = it.prop === '西文字体' ? 'latin' : /^[A-Za-z0-9\s-]+$/.test(it.value) ? 'latin' : 'cjk'
    it.check = { metric: 'font', of, script, target: it.value }
  } else if (it.prop === '加粗' && typeof it.value === 'boolean') {
    it.check = { metric: 'bold', of, target: it.value }
  } else if (it.prop === '对齐' && typeof it.value === 'string') {
    if (it.check && 'target' in it.check) (it.check as { target: unknown }).target = it.value
    else it.check = { metric: 'align', of, target: it.value as 'left' | 'center' | 'right' | 'justify' }
  } else if (it.prop === '首行缩进') {
    const pt = typeof it.value === 'number' && it.unit === '磅' ? it.value : undefined
    if (it.check?.metric === 'indent' && typeof it.value === 'number') {
      if (pt !== undefined) it.check = { ...it.check, target: r2(pt) }
      else if (it.unit === '字符') {
        // 字符缩进在渲染和检查里按该部位字号换算，先删旧的固定磅值 check 或重算
        delete it.check
      }
    }
  } else if ((it.prop === '左边距' || it.prop === '右边距') && it.part === '页边距') {
    const pt = e.itemPt(it)
    if (pt !== undefined) {
      it.check = { metric: it.prop === '左边距' ? 'margin-left' : 'margin-right', of: '正文', target: r2(pt), tol: 0.6 }
    }
  } else if (it.prop === '行距' && typeof it.value === 'number' && it.unit === '磅') {
    it.check = { metric: 'pitch', of, target: r2(it.value), tol: 0.5 }
  } else if (it.prop === '位置' && typeof it.value === 'string') {
    delete it.check
  }
}

/** 把保存的用户修改套到档案上（返回新 Profile，不改入参）。 */
export function applyUserEditsToProfile(e: Engine, profile: Profile, edits: readonly SavedUserEdit[]): Profile {
  if (!edits.length) return profile
  const oldBodySizeIt = profile.items.find((x) => x.part === '正文' && x.prop === '字号' && !x.slot && !x.pair)
  const oldBodyPitchIt = profile.items.find((x) => x.part === '正文' && x.prop === '行距' && !x.slot && !x.pair)
  const oldBodySize = (oldBodySizeIt ? e.itemSizePt(oldBodySizeIt) : undefined) ?? 12
  const oldBodyPitch =
    oldBodyPitchIt && typeof oldBodyPitchIt.value === 'number' && oldBodyPitchIt.unit === '磅'
      ? oldBodyPitchIt.value
      : oldBodySize * 1.3 * 1.5
  const oldBodyAbove = oldBodyPitch / 2 + 0.36 * oldBodySize
  const oldBodyBelow = oldBodyPitch - oldBodyAbove
  const paperItem = profile.items.find((x) => x.part === '纸张' && x.prop === '纸张大小')
  const paperH = (typeof paperItem?.value === 'string' ? e.PAPER[paperItem.value]?.height : undefined) ?? e.PAPER.A4?.height ?? 841.89

  const items: FormatItem[] = structuredClone(profile.items)
  const wordMap = new Map<FormatItem, WordSetting>()
  const touchedParts = new Set<string>()
  const editedIds = new Set<string>()

  for (const ed of edits) {
    const idx = items.findIndex((x) => x.id === ed.id)
    const cur = idx >= 0 ? items[idx]! : resolveTargetItem(items, { id: ed.id, part: ed.part, prop: ed.prop, value: ed.raw })
    if (!cur) continue
    const existingIdx = idx >= 0 ? idx : items.indexOf(cur)
    const pos = existingIdx >= 0 ? existingIdx : items.length
    // 借用 tidySpecItem 做 Word 单位换算（先挂 spec source，换算完再标 user）
    const temp: FormatItem = {
      ...cur,
      prop: ed.prop,
      say: ed.say,
      value: ed.value,
      unit: ed.unit,
      source: { kind: 'spec', ref: { clause: '你定的', quote: ed.raw } },
    }
    delete temp.note
    const tidied = tidySpecItem(e, temp)
    tidied.item.source = { kind: 'user', note: `你改成了「${ed.say}」` }
    items[pos] = tidied.item
    editedIds.add(tidied.item.id)
    touchedParts.add(tidied.item.part)
    if (tidied.word) wordMap.set(tidied.item, tidied.word)
  }

  const recomputeLayout = touchedParts.has('正文') || touchedParts.has('页边距') || wordMap.size > 0

  // 未被用户编辑的规范项/用户项先记住原出处与说法，并把上下页边距与页眉页脚距还原进 wordMap，
  // 防止修改正文字号重算版心时，wordToBaselines 把原本 source.kind === 'spec' 的上下边距覆盖成 default 或沿用旧末行溢出纸高
  const preserved = new Map<string, { source: FormatItem['source']; say: string }>()
  for (const it of items) {
    if (!editedIds.has(it.id) && it.source.kind !== 'default') {
      preserved.set(it.id, { source: structuredClone(it.source), say: it.say })
    }
    if (!wordMap.has(it) && touchedParts.has(it.part)) {
      const inferred = inferExistingPitchWord(it)
      if (inferred) wordMap.set(it, inferred)
    }
    if (!wordMap.has(it) && it.source.kind !== 'sample' && it.part === '页边距' && (it.prop === '上边距' || it.prop === '下边距')) {
      let pt =
        (['毫米', '厘米', '英寸'].includes(it.unit) ? e.itemPt(it) : undefined) ??
        lengthFor(String(it.say ?? ''), it.prop) ??
        (it.source.kind === 'spec' ? lengthFor(it.source.ref.quote, it.prop) : undefined)
      if (pt === undefined && recomputeLayout && typeof it.value === 'number' && it.unit === '磅') {
        const backPt = it.prop === '上边距' ? r2(it.value - oldBodyAbove) : r2(paperH - it.value - oldBodyBelow)
        if (backPt >= 18 && backPt <= 220) pt = backPt
      }
      if (pt !== undefined) wordMap.set(it, { kind: 'margin', side: it.prop === '上边距' ? 'top' : 'bottom', pt })
    }
  }

  const defaults = e.BUILTIN_PROFILES['generic-cn']?.items ?? []
  const converted = recomputeLayout
    ? wordToBaselines(e, items, wordMap, { defaults })
    : items

  for (const it of converted) {
    if (editedIds.has(it.id)) {
      it.source = { kind: 'user', note: `你定的` }
      syncItemCheck(e, it)
    } else {
      const orig = preserved.get(it.id)
      if (orig) {
        it.source = orig.source
        if (!(recomputeLayout && it.part === '正文' && it.prop === '数量')) {
          it.say = orig.say
        }
      }
    }
  }
  return { ...profile, items: converted }
}

export async function readUserEdits(dir: string): Promise<SavedUserEdit[]> {
  try {
    const raw = JSON.parse(await readFile(path.join(dir, USER_EDITS_FILE), 'utf8'))
    return Array.isArray(raw) ? (raw as SavedUserEdit[]) : []
  } catch {
    return []
  }
}

export async function writeUserEdits(dir: string, edits: readonly SavedUserEdit[]): Promise<void> {
  await writeFile(path.join(dir, USER_EDITS_FILE), `${JSON.stringify(edits, null, 2)}\n`, 'utf8')
}

export async function userEditsDigest(dir: string): Promise<string> {
  const edits = await readUserEdits(dir)
  if (!edits.length) return ''
  return createHash('sha256')
    .update(edits.map((x) => `${x.id}:${x.prop}:${JSON.stringify(x.value)}:${x.unit}`).join('|'))
    .digest('hex')
    .slice(0, 12)
}

/** 读 `user-edits.json` 并套到给定档案上；没有修改时原样返回。 */
export async function applyUserEditsFile(e: Engine, dir: string, profile: Profile): Promise<Profile> {
  const edits = await readUserEdits(dir)
  if (!edits.length) return profile
  return applyUserEditsToProfile(e, profile, edits)
}

/** 合并一批新修改到 `user-edits.json`，返回更新后的档案与逐条摘要。 */
export async function recordUserEdits(
  e: Engine,
  dir: string,
  profile: Profile,
  inputs: readonly UserEditInput[],
): Promise<
  | { ok: true; profile: Profile; applied: { id: string; part: string; prop: string; say: string }[]; saved: SavedUserEdit[] }
  | { ok: false; error: string }
> {
  if (!inputs.length) return { ok: false, error: '没有要修改的格式项' }
  const existing = await readUserEdits(dir)
  const byId = new Map(existing.map((x) => [x.id, x]))
  const applied: { id: string; part: string; prop: string; say: string }[] = []

  for (const inp of inputs) {
    const target = resolveTargetItem(profile.items, inp)
    if (!target) {
      const label = [inp.part, inp.prop, inp.id].filter(Boolean).join('·') || '该项'
      return { ok: false, error: `在这份格式清单里没找到「${label}」，请核对部位名（如：正文、一级标题、二级标题、页边距、页眉、页码）和属性名（如：字号、字体、行距、对齐、加粗、首行缩进）` }
    }
    const parsed = parseUserFormatValue(e, target, inp.value, inp.prop)
    if (!parsed.ok) return parsed
    const entry: SavedUserEdit = {
      id: target.id,
      part: target.part,
      prop: parsed.prop,
      raw: inp.value.trim(),
      say: parsed.say,
      value: parsed.value,
      unit: parsed.unit,
      updatedAt: Date.now(),
    }
    byId.set(target.id, entry)
    applied.push({ id: target.id, part: target.part, prop: parsed.prop, say: parsed.say })
  }

  const saved = [...byId.values()]
  await writeUserEdits(dir, saved)
  const nextProfile = applyUserEditsToProfile(e, profile, saved)
  return { ok: true, profile: nextProfile, applied, saved }
}

/** 常见属性在面板点“改”时给用户的快捷预设。 */
export function presetsForProp(prop: string, part?: string): readonly string[] {
  switch (prop) {
    case '字号': return ['三号', '小三', '四号', '小四', '五号', '小五']
    case '字体': return ['宋体', '黑体', '仿宋', '楷体', 'Times New Roman']
    case '西文字体': return ['Times New Roman', 'Arial', 'Courier New']
    case '对齐': return ['居中', '左对齐', '右对齐', '两端对齐']
    case '加粗': return ['加粗', '不加粗']
    case '行距': return ['单倍行距', '1.25倍行距', '1.5倍行距', '固定值20磅', '固定值22磅']
    case '首行缩进': return ['首行缩进2字符', '无缩进']
    case '悬挂缩进': return ['悬挂缩进2字符', '无缩进']
    case '段前': return ['段前0行', '段前0.5行', '段前1行', '段前6磅', '段前12磅']
    case '段后': return ['段后0行', '段后0.5行', '段后1行', '段后6磅', '段后12磅']
    case '上边距':
    case '下边距':
    case '左边距':
    case '右边距': return ['2.5厘米', '2.54厘米', '3厘米', '2厘米']
    case '页眉距':
    case '页脚距': return ['1.5厘米', '1.75厘米', '2厘米']
    case '位置':
      if (part === '图注') return ['图名之下', '图名之上']
      if (part === '图题') return ['图下方', '图上方']
      if (part === '表题') return ['表上方', '表下方']
      if (part === '表注') return ['表下方', '表上方']
      if (part === '引用标注') return ['上标', '平排', '照原稿']
      if (part === '页眉' || part === '页码') return ['1.5厘米', '1.75厘米', '2厘米']
      return []
    case '起始规则': return ['另起一页', '奇数页起', '接排']
    default: return []
  }
}

export const EDITABLE_PROPS: ReadonlySet<string> = new Set([
  '字号', '字体', '西文字体', '加粗', '对齐', '行距', '首行缩进', '悬挂缩进',
  '段前', '段后', '上边距', '下边距', '左边距', '右边距', '页眉距', '页脚距', '位置', '起始规则',
])
