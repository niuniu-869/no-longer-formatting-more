// 图表附属部位（表题、表注、图题、图注）相对上下位置的统一解析。
// 同时供排版（render/layout.ts）、Word 导出（export/styles.ts）与检查器（check/defaults.ts）调用。

import { findItem, type PartName, type Profile } from './profile.ts'

export interface RelativePlacement {
  relation: 'above' | 'below'
  anchor: PartName
  /** 图注只写“图下方/置图左下方”而未指明与图题先后，且图题也在图下方时为 true（按 CY/T 171-2019 落于图题下方）。 */
  ambiguousBelowFigure?: boolean
}

const PLACEMENT_PARTS: ReadonlySet<PartName> = new Set(['表题', '表注', '图题', '图注'])
const LENGTH_LIKE_RE = /^[+-]?\d+(?:\.\d+)?\s*(?:pt|bp|px|cm|mm|in|em|rem|磅|厘米|毫米|英寸|字符|字|行|倍)?$/i

const FIG_NOTE_CLAUSE_RE = /图注|(?:资料|数据|图片?|文献|图表)?来源|说明|备注|注释/
const TBL_NOTE_CLAUSE_RE = /表注|(?:资料|数据|文献|图表)?来源|说明|备注|注释|计量单位|单位/

function stripSecondaryClauses(raw: string, clauseRe: RegExp): string {
  const parts = raw
    .split(/[，,、；;。/／（）()\n]+|(?:且|并|同时)(?:在|位于|置于|居于?)?/)
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length <= 1) return raw.trim()
  const kept = parts.filter((s) => !clauseRe.test(s))
  return kept.length ? kept.join(' ') : raw.trim()
}

function parseSinglePlacementText(
  part: PartName,
  rawInput: string,
  opts?: { figureCaptionAbove?: boolean },
): RelativePlacement | undefined {
  const raw = rawInput.trim()
  if (!raw || LENGTH_LIKE_RE.test(raw)) return undefined

  switch (part) {
    case '表题': {
      const cleaned = stripSecondaryClauses(raw, TBL_NOTE_CLAUSE_RE)
        .replace(/^(?:表的?编号[和与及]?)?(?:表[题名号]|表格标题)\s*(?:应|均|一律)?(?:置于|位于|放在|排在|居于?)?\s*/, '')
        .trim()
      const s = cleaned || raw
      if (/表(?![题名号注])[格体]?[之的]?正?[左右]?下|置?表(?![题名号注])[格体]?左?下方|居表正?下|^正?[左右]?下方?$|^下$/.test(s)) {
        return { relation: 'below', anchor: '表内文字' }
      }
      if (/表(?![题名号注])[格体头]?[之的]?正?[左右]?上|置?表(?![题名号注])[格体头]?[左右]?上方|居表正?上|^正?[左右]?上方?$|^上$/.test(s)) {
        return { relation: 'above', anchor: '表内文字' }
      }
      return undefined
    }
    case '表注': {
      const s = raw
        .replace(/^(?:表的?)?(?:表注|(?:资料|数据)?来源(?:及表注)?|说明|注释)\s*(?:应|均|一律)?(?:置于|位于|放在|排在|居于?)?\s*/, '')
        .trim() || raw
      if (
        /表(?![题名号注])[格体头]?[之的]?正?[左右]?上|置?表(?![题名号注])[格体]?[左右]?上方|^正?[左右]?上方?$|^上$/.test(s) &&
        !/表(?![题名号注])[格体]?[之的]?正?[左右]?下|置?表(?![题名号注])[格体]?左?下方|表底/.test(s)
      ) {
        return { relation: 'above', anchor: '表内文字' }
      }
      if (/表(?![题名号注])[格体]?[之的]?正?[左右]?下|置?表(?![题名号注])[格体]?左?下方|表底|^正?[左右]?下方?$|^下$/.test(s)) {
        return { relation: 'below', anchor: '表内文字' }
      }
      return undefined
    }
    case '图题': {
      const cleaned = stripSecondaryClauses(raw, FIG_NOTE_CLAUSE_RE)
        .replace(/^(?:图的?编号[和与及]?)?(?:图[题名号]|插图题名)\s*(?:应|均|一律)?(?:置于|位于|放在|排在|居于?)?\s*/, '')
        .trim()
      const s = cleaned || raw
      const hasAbove = /插?图(?![题名号注])[形片]?[之的]?正?[左右]?上|居图正?上|^正?[左右]?上方?$|^上$/.test(s)
      const hasBelow = /插?图(?![题名号注])[形片]?[之的]?正?[左右]?下|居图正?下|^正?[左右]?下方?$|^下$/.test(s)
      if (hasAbove && !hasBelow) return { relation: 'above', anchor: '图' }
      if (hasBelow) return { relation: 'below', anchor: '图' }
      return undefined
    }
    case '图注': {
      if (/图[名题号][之的]?正?[左右]?上|图[名题号][之的]?前|图与图[名题号]之间/.test(raw)) {
        return { relation: 'above', anchor: '图题' }
      }
      if (/图[名题号][之的]?正?[左右]?下|图[名题号][之的]?后/.test(raw)) {
        return { relation: 'below', anchor: '图题' }
      }
      const s = raw
        .replace(/^(?:图的?)?(?:图注|(?:资料|数据|图片?)?来源(?:及图注)?|说明|注释)\s*(?:应|均|一律)?(?:置于|位于|放在|排在|居于?)?\s*/, '')
        .trim() || raw
      if (
        /插?图(?![名题号注])[形片]?[之的]?正?[左右]?上|居图正?上|^正?[左右]?上方?$|^上$/.test(s) &&
        !/插?图(?![名题号注])[形片]?[之的]?正?[左右]?下|居图正?下|图底/.test(s)
      ) {
        return { relation: 'above', anchor: '图' }
      }
      if (/置?插?图(?![名题号注])[形片]?[之的]?正?[左右]?下|居图正?[左右]?下|图底|^正?[左右]?下方?$|^下$/.test(s)) {
        if (opts?.figureCaptionAbove === true) return { relation: 'below', anchor: '图' }
        return { relation: 'below', anchor: '图题', ambiguousBelowFigure: true }
      }
      return undefined
    }
    default:
      return undefined
  }
}

export function parseRelativePlacement(
  part: PartName,
  value: unknown,
  say?: string,
  opts?: { figureCaptionAbove?: boolean },
): RelativePlacement | undefined {
  if (!PLACEMENT_PARTS.has(part) || typeof value !== 'string') return undefined
  const fromValue = parseSinglePlacementText(part, value, opts)
  if (fromValue) return fromValue
  if (typeof say === 'string' && say.trim()) return parseSinglePlacementText(part, say, opts)
  return undefined
}

export function resolveFigurePlacement(profile: Profile): { captionAbove: boolean; notesBeforeCaption: boolean } {
  const capIt = findItem(profile, '图题', '位置')
  const noteIt = findItem(profile, '图注', '位置')
  const cap = capIt ? parseRelativePlacement('图题', capIt.value, capIt.say) : undefined
  const captionAbove = cap?.relation === 'above' && cap.anchor === '图'
  const note = noteIt ? parseRelativePlacement('图注', noteIt.value, noteIt.say, { figureCaptionAbove: captionAbove }) : undefined
  const notesBeforeCaption = !captionAbove && note?.anchor === '图题' && note.relation === 'above'
  return { captionAbove, notesBeforeCaption }
}

export function resolveTableCaptionAbove(profile: Profile): boolean {
  const capIt = findItem(profile, '表题', '位置')
  const cap = capIt ? parseRelativePlacement('表题', capIt.value, capIt.say) : undefined
  return cap?.relation !== 'below'
}
