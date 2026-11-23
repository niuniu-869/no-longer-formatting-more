// 正文段落。封面、签名这些段落以后另做（它们的版式由封面模板定）。
// 旁边没有图（表）的图题、表题（图在无框表格里、是 Word 画的形状、或没读进来）：装配把它保留成单独的一段，角色还是图题、表题
// （SPEC 3.14 第 4 条）。这里按档案里图题、表题的字体字号对齐排成一段，typeset 列成要人看的事并提醒。

import { inlineText, type Inline, type Paragraph } from '../../model.ts'
import type { FlowEntry } from '../../measure/stats.ts'
import type { PartName } from '../../profile.ts'
import type { ReviewItem } from '../index.ts'
import { type BlockRenderer, type FlowItem, UnsupportedError } from '../flow.ts'

/** 单独成段的图题、表题：角色 → 部位。 */
const ORPHAN: Readonly<Record<string, PartName>> = { 'figure-caption': '图题', 'table-caption': '表题' }
/** 单独成段的图题、表题的流项带这个类（不加样式，只用来认）。 */
export const ORPHAN_CLASS = 'nlfm-orphan'

/** 单独成段的图题、表题 → 要人看的事（页码取对照表里首行所在的页）。 */
export function orphanNotes(items: readonly FlowItem[], map: readonly FlowEntry[]): ReviewItem[] {
  const pageOf = new Map(map.map((e) => [e.id, e.segments[0]?.page]))
  return items
    .filter((it) => it.cls?.split(' ').includes(ORPHAN_CLASS))
    // 图题紧跟在放着图片的表格后面（几张图并排放在无框表格里）：图就是那张表，不用列
    .filter((it) => !(it.part === '图题' && items[items.indexOf(it) - 1]?.images))
    .map((it) => {
      const what = it.part === '图题' ? '图' : '表'
      const text = it.texts.map((x) => x.text).join('')
      const page = pageOf.get(it.id)
      return {
        ...(page !== undefined ? { page } : {}),
        where: `${it.part} ${it.id}「${[...text].slice(0, 20).join('')}${[...text].length > 20 ? '…' : ''}」`,
        what: `这个${it.part}旁边没有读到${what}（${what}可能在无框表格里、是 Word 画的形状，或没读进来），按${it.part}的格式单独排了一段`,
      }
    })
}

const LEADING_LAYOUT_SPACE = /^[ \t\u00a0\u3000]+/

/** 去掉段首用于手打缩进的空白；调用方决定该段是否有档案首行缩进。 */
export function stripLeadingParagraphWhitespace(content: readonly Inline[]): { content: Inline[]; stripped: boolean } {
  const out: Inline[] = []
  let open = true
  let stripped = false
  for (const x of content) {
    if (!open || x.t !== 'text') {
      out.push(x)
      open = false
      continue
    }
    const text = x.text.replace(LEADING_LAYOUT_SPACE, (s) => {
      if (s) stripped = true
      return ''
    })
    if (text) {
      out.push(text === x.text ? x : { ...x, text })
      open = false
    }
  }
  return { content: out, stripped }
}

export const paragraph: BlockRenderer<Paragraph> = {
  kind: 'paragraph',
  parts: (b) => (ORPHAN[b.role] ? [ORPHAN[b.role]!] : b.role === 'body' || b.role === 'signature' ? ['正文'] : []),
  flow(b, ctx) {
    if (b.role === 'toc-entry') return [] // 原目录条目：目录由引擎重新生成
    const orphan = ORPHAN[b.role]
    if (orphan) return [{ id: b.id, part: orphan, cls: ORPHAN_CLASS, tag: 'p', inner: ctx.inline(b.content), texts: [{ id: b.id, text: inlineText(b.content) }] }]
    const mainPart = ['chapter', 'references', 'appendix', 'acknowledgements', 'achievements'].includes(ctx.part.kind)
    if (b.role === 'signature' && mainPart)
      return [
        {
          id: b.id,
          part: '正文',
          cls: 'signature',
          tag: 'p',
          inner: ctx.inline(b.content),
          texts: [{ id: b.id, text: inlineText(b.content) }],
        },
      ]
    if (b.role !== 'body') throw new UnsupportedError(`块 ${b.id}：${b.role} 段落还没有实现`)
    const style = ctx.spec.styles.get('正文')
    const clean = style && style.indent > 0 && style.align !== 'center' ? stripLeadingParagraphWhitespace(b.content) : { content: [...b.content], stripped: false }
    return [
      {
        id: b.id,
        part: '正文',
        tag: 'p',
        inner: ctx.inline(clean.content),
        texts: [{ id: b.id, text: inlineText(b.content) }],
        ...(clean.stripped ? { leadingWhitespaceStripped: true as const } : {}),
      },
    ]
  },
}
