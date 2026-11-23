// 行内片段的收尾：合并同格式的相邻文字，认出引用标注。两件事都只切分、不改字。

import type { Inline } from '../model.ts'

type Text = Extract<Inline, { t: 'text' }>

const sameFmt = (a: Text, b: Text) => !!a.b === !!b.b && !!a.i === !!b.i && !!a.sup === !!b.sup && !!a.sub === !!b.sub && a.font === b.font

/** 合并格式相同的相邻文字（Word 经常把一句话切成好几个 run），去掉空文字。 */
export function mergeInlines(list: readonly Inline[]): Inline[] {
  const out: Inline[] = []
  for (const x of list) {
    if (x.t === 'text') {
      if (!x.text) continue
      const last = out.at(-1)
      if (last?.t === 'text' && sameFmt(last, x)) {
        out[out.length - 1] = { ...last, text: last.text + x.text }
        continue
      }
    }
    out.push(x)
  }
  return out
}

/**
 * 引用标注：方括号里是 1～3 位的数字，可以用逗号、顿号、连字符连起来，如 [1]、[2,3]、[4-6]、［7］。
 * 段落开头的不算（那是参考文献条目自己的序号）。上标的、平排的都认；认出来的标注不再带上标标记，
 * 排成上标还是平排由档案定（model.ts 的 cite）。recordSup：记下原稿里这一处是不是上标（cite.sup，
 * 档案写“照原稿”时用）；读入格式靠得住的（docx 的 run 属性、字符样式）才记，Markdown 不记。
 */
const CITE = /[[［]\d{1,3}(?:\s*[,，、\-–—~～]\s*\d{1,3})*[\]］]/g

export function markCites(list: readonly Inline[], recordSup = false): Inline[] {
  const out: Inline[] = []
  let atStart = true
  for (const x of list) {
    if (x.t !== 'text') {
      out.push(x)
      if (x.t === 'cite') atStart = false
      continue
    }
    let pos = 0
    for (const m of x.text.matchAll(CITE)) {
      const k = m.index
      const startsPara = atStart && x.text.slice(0, k).trim() === ''
      if (startsPara) continue
      if (k > pos) out.push({ ...x, text: x.text.slice(pos, k) })
      out.push(recordSup ? { t: 'cite', text: m[0], sup: !!x.sup } : { t: 'cite', text: m[0] })
      pos = k + m[0].length
    }
    if (pos < x.text.length) out.push(pos ? { ...x, text: x.text.slice(pos) } : x)
    if (x.text.trim()) atStart = false
  }
  return mergeInlines(out)
}

/** 读入器的收尾：合并、认引用标注（recordSup 见 markCites）。 */
export function finishInlines(list: readonly Inline[], recordSup = false): Inline[] {
  return markCites(mergeInlines(trimBr(list)), recordSup)
}

/** 去掉开头和结尾的硬换行（空段落拼接留下的）。 */
function trimBr(list: readonly Inline[]): Inline[] {
  let a = 0
  let b = list.length
  while (a < b && list[a]!.t === 'br') a++
  while (b > a && list[b - 1]!.t === 'br') b--
  return list.slice(a, b)
}
