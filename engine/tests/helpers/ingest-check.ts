// 读入测试共用：对标准答案、混淆表、装配后的文字核对。

import { assemble, type Doc, inlineText, normText, type RawBlock, type Role, textUnits } from '../../src/model.ts'
import type { LabelResult } from '../../src/ingest/label.ts'

export interface Answer {
  role: string
  text: string
  num?: string
}

/** 规则标签对标准答案：有把握的对了几个、错在哪、待定几个。answer 和 raw 按顺序一一对应。 */
export function score(raw: readonly RawBlock[], answer: readonly Answer[], r: LabelResult) {
  const confusion = new Map<string, Map<string, number>>()
  const wrong: { id: string; want: string; got: string; why: string; text: string }[] = []
  let right = 0
  raw.forEach((b, i) => {
    const want = answer[i]!.role
    const got = r.sure[b.id] ?? '待定'
    const row = confusion.get(want) ?? new Map<string, number>()
    row.set(got, (row.get(got) ?? 0) + 1)
    confusion.set(want, row)
    if (got === '待定') return
    if (got === want) right++
    else wrong.push({ id: b.id, want, got, why: r.why[b.id] ?? '', text: inlineText(b.content).slice(0, 20) })
  })
  const sure = Object.keys(r.sure).length
  return { sure, right, wrong, pending: r.pending.length, total: raw.length, accuracy: sure ? right / sure : 1, confusion }
}

/** 混淆表的文字版：每个标准答案角色一行，列出规则贴成了什么。只列有错或有待定的行，另给一行合计。 */
export function confusionText(c: Map<string, Map<string, number>>): string {
  const lines: string[] = []
  let diag = 0
  for (const [want, row] of c) {
    const cells = [...row.entries()].sort((a, b) => b[1] - a[1])
    if (cells.length === 1 && cells[0]![0] === want) {
      diag += cells[0]![1]
      continue
    }
    lines.push(`  ${want.padEnd(22)} → ${cells.map(([g, n]) => `${g === want ? '✔' : g} ${n}`).join('，')}`)
  }
  return [`  （其余 ${diag} 块全部正确）`, ...lines].join('\n')
}

/** 规则标签 + 别处来的标签（标准答案、模型）补齐待定。 */
export function complete(r: LabelResult, fill: (id: string) => string): Record<string, string> {
  return { ...r.sure, ...Object.fromEntries(r.pending.map((p) => [p.id, fill(p.id)])) }
}

const TITLE_ROLES = new Set<string>(['declaration-title', 'abstract-title', 'abstract-en-title', 'toc-title', 'toc-en-title', 'heading1', 'heading2', 'heading3', 'heading4', 'references-title', 'appendix-title', 'acknowledgements-title', 'achievements-title'])

/**
 * 装配后的文字核对：Doc 的每个文字单元（textUnits）和原始块逐个对上（按 id，空白不计），一个不多一个不少；
 * 再把 docText 和原始块全部文字按字比一遍（和顺序无关，防止按 id 对时漏掉什么）。
 * 编号：标题、列表项、参考文献的自动编号装配时成了 label，算文字；原目录条目不进 Doc（目录由引擎重新生成）。
 */
export function checkAssembled(raw: readonly RawBlock[], labels: Record<string, string>, doc: Doc): string[] {
  const problems: string[] = []
  const want = new Map<string, string>()
  for (const b of raw) {
    const role = labels[b.id] as Role
    if (role === 'toc-entry') continue
    if (b.table) {
      b.table.rows.forEach((row, r) => row.forEach((c, k) => want.set(`${b.id}#r${r}c${k}`, normText(inlineText(c.content)))))
      continue
    }
    const num = TITLE_ROLES.has(role) || role === 'list-item' || role === 'ref-entry' ? (b.clues.numbering ?? '') : ''
    want.set(b.id, normText(num + inlineText(b.content)))
  }
  for (const [k, v] of want) if (!v) want.delete(k)
  const got = new Map(textUnits(doc).map((u) => [u.id, normText(u.text)]))
  for (const [id, t] of want) if (got.get(id) !== t) problems.push(`${id}：原始块“${t.slice(0, 20)}”，Doc 里“${(got.get(id) ?? '（没有）').slice(0, 20)}”`)
  for (const id of got.keys()) if (!want.has(id)) problems.push(`Doc 里多出 ${id}`)
  const bag = (s: string) => [...s].sort().join('')
  const all = textUnits(doc).map((u) => u.text).join('')
  if (bag(normText(all)) !== bag([...want.values()].join(''))) problems.push('docText 和原始块的全部文字按字比不一致')
  return problems
}

/** 装配，装不上时把出问题的块改成正文再试（只给没有标准答案的真实文档用），返回改了哪些。 */
export function assembleLoose(raw: readonly RawBlock[], labels: Record<string, string>): { doc: Doc; changed: string[] } {
  const changed: string[] = []
  for (let round = 0; round < 10; round++) {
    try {
      return { doc: assemble(raw, labels), changed }
    } catch (e) {
      const ps = (e as { problems?: string[] }).problems ?? []
      const ids = ps.map((p) => /块 (\S+?)[（ ]/.exec(p)?.[1]).filter((x): x is string => !!x && x in labels)
      if (!ids.length) throw e
      for (const id of ids) {
        labels[id] = 'body'
        changed.push(id)
      }
    }
  }
  throw new Error('装配十轮还没成功')
}
