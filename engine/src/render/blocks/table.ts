// 表格：表名（表上方）、表体（三线表）、资料来源和表注（表下方），各是一个流项，前后间距按档案校准。
//
// 表体是一个 <table>：
//   - 表头放进 <thead>，跨页时浏览器在下一页顶部重复；每一行不拆到两页（break-inside: avoid）。
//   - 三条线（顶线、栏目线、底线）用格子的伪元素画（行的伪元素会被浏览器当成多出来的一格），不占版面高度：
//     表内任意相邻两行（同格换行、跨行、跨栏目线）的基线距离都是档案的表内行距。线贴着行框的边沿画在行框里面
//     （顶线贴首行的上沿，栏目线贴表头末行的下沿，底线贴末行的下沿），像 Word 把边框画在单元格边上。
//     不画到行框外面：跨页时浏览器会把越过页边的部分画到相邻那一页上。粗细按档案（表格/线型 level 1、2、3）。
//   - 跨页时下一页的表头连同顶线、栏目线一起重复；底线只在表的最后一行下面，断页处不加线。
//   - 列宽：Doc 给了相对列宽（Table.widths）就按它；没给按格子里的字数估（autoWidths）。
//   - 单元格左右留 Word 的默认边距 0.19 厘米，上下不留；文字顶端对齐、靠左。
//   - 表体中间的分隔线（Table.dividers）：画在指定行的格子下沿，像 Word 的单元格边框一样占它自己粗细的高度
//     （那一行的格子多留出线粗的下边距），所以隔着分隔线的两行，基线距离是表内行距加线粗。线的上沿离上一行基线多远
//     按档案（表格/位置 level 4），由校准页量出来修正（calibrate.ts 的 divider 探针）。跨页时分隔线不在下一页重复。
//   - 每一行带 data-r（行号），脚注要在表中间断页时按它找行（footnote.ts）。
//   - 续表（档案写了续页上表题的写法，LayoutSpec.tableContinued）：表头前多一行空行（cont-sp），高度 = 表题的行框加
//     表题到表的距离，表往上提一个表题行框（第一页上空行正好盖住表题，版面和没有空行时一样）。跨页时浏览器连同空行一起
//     重复表头，续页顶上就空出一行表题的位置；续页的表题（“表 2.1 ……（续）”）由排版器画在叠加层上（typeset.ts）。
//     表题和表之间有单位行时，空行再盖住单位行和它前后的距离，表往上提到表题行框的顶（续页上单位行的位置空着）。
//
// 单位行（Table.unit，“单位：万元”）：单独一行，排在表名下、表的上方，对齐按档案（表格/对齐，规范说在表右上方）。
// 部位是“表格”，字体字号和前后距离按档案（表题>表格、表格>表内文字）。只出现在表的开头，续表不重复。
// “表格/加粗”在档案里是表头加粗，不管单位行，单位行一律不加粗。

import { type Doc, inlineText, type Table } from '../../model.ts'
import type { PartName } from '../../profile.ts'
import { CSS_PX_PER_PT as U, toPt } from '../../units.ts'
import type { CssParams } from '../css.ts'
import { type BlockRenderer, type FlowItem, partClass, type RenderCtx } from '../flow.ts'
import type { LayoutSpec } from '../layout.ts'
import { browserImage, captionInner, inlineImageSize } from './figure.ts'

/** 续表要在续页写表题的表（见文件开头）。 */
export const CONT_CLASS = 'nlfm-cont'

/** 续页上表题的文字：{caption} 表题全文，{label} 表的编号（表题开头到编号末尾）。 */
export function continuedCaption(template: string, caption: string): string {
  const cap = caption.trim()
  const label = /^(?:表|Table)\s*[\dA-Za-z]+(?:[.．\-－—][\dA-Za-z]+)*/i.exec(cap)?.[0]
    ?? /^\S*?\s*[\dA-Z]+(?:[.．-][\dA-Z]+)*/.exec(cap)?.[0]
    ?? cap
  const tpl = template.trim()
  if (/\{caption\}|\{label\}/.test(tpl)) {
    return tpl.replace(/\{caption\}/g, cap).replace(/\{label\}/g, label)
  }
  // 规范条文里常直接举例“表1-1（续）”“续表 1.1”“Table 1-1 (continued)”：将示例编号替换为当前表的真实编号，避免张冠李戴
  const exampleRe = /(?:表|Table)\s*[\dA-Za-z]+(?:[.．\-－—][\dA-Za-z]+)*/i
  if (exampleRe.test(tpl)) {
    return tpl.replace(exampleRe, label)
  }
  if (/^[（(]?\s*续\s*[）)]?$/.test(tpl)) return `${label}${tpl}`
  if (/^续表$/.test(tpl)) return `续${label}`
  return `${label}（续）`
}

/** Word 表格单元格默认的左右边距。 */
const CELL_PAD = toPt(0.19, '厘米')

export const table: BlockRenderer<Table> = {
  kind: 'table',
  parts: (b) => {
    const out: PartName[] = []
    if (b.caption) out.push('表题')
    if (b.unit) out.push('表格')
    if (b.rows.length) out.push('表内文字')
    if (b.notes.length) out.push('表注')
    return out
  },
  flow(b, ctx) {
    const items: FlowItem[] = []
    const useSep = Boolean(ctx.spec.styles.get('表题')?.explicitLabelGap)
    if (b.caption) items.push({ id: b.caption.id, part: '表题', tag: 'p', inner: captionInner(b.caption.content, ctx.inline, useSep), texts: [{ id: b.caption.id, text: inlineText(b.caption.content) }] })
    if (b.unit) items.push({ id: b.unit.id, part: '表格', tag: 'p', inner: ctx.inline(b.unit.content), texts: [{ id: b.unit.id, text: inlineText(b.unit.content) }] })
    if (b.rows.length) items.push(body(b, ctx))
    for (const n of b.notes) items.push({ id: n.id, part: '表注', tag: 'p', inner: ctx.inline(n.content), texts: [{ id: n.id, text: inlineText(n.content) }] })
    return items
  },
}

function body(b: Table, ctx: RenderCtx): FlowItem {
  const n = b.rows.length
  const header = Math.min(b.headerRows, n)
  const texts: FlowItem['texts'] = []
  const grid: number[][] = []
  const dividers = new Set(b.dividers ?? [])
  const row = (r: number) => {
    const tag = r < header ? 'th' : 'td'
    const idx: number[] = []
    const cells = b.rows[r]!.map((c, k) => {
      idx.push(texts.length)
      // id 和 model.ts 的 textUnits 一致：<表 id>#r<行>c<列>
      texts.push({ id: `${b.id}#r${r}c${k}`, text: inlineText(c.content) })
      const span = `${c.colspan && c.colspan > 1 ? ` colspan="${c.colspan}"` : ''}${c.rowspan && c.rowspan > 1 ? ` rowspan="${c.rowspan}"` : ''}`
      // 线画在格子上（行的伪元素会被浏览器当成多出来的一格）：首行的格子画顶线；下沿落在表头末行、表的末行的格子画栏目线、底线；
      // 下沿落在分隔线那一行的格子画分隔线
      const end = r + (c.rowspan ?? 1) - 1
      const cls = [r === 0 ? 'c-top' : '', end === header - 1 && header < n ? 'c-mid' : '', end >= n - 1 ? 'c-bot' : '', dividers.has(end) && end >= header && end < n - 1 ? 'c-div' : '']
        .filter(Boolean)
        .join(' ')
      return `<${tag}${span}${cls ? ` class="${cls}"` : ''}>${ctx.inline(c.content)}</${tag}>`
    })
    grid.push(idx)
    return `<tr data-r="${r}">${cells.join('')}</tr>`
  }
  const rows = b.rows.map((_, r) => row(r))
  const place = placeCells(b)
  const style = ctx.spec.styles.get('表内文字')!
  const widths = b.widths?.length ? b.widths : autoWidths(b, style.size, ctx.spec.paper.width - ctx.spec.left - ctx.spec.right)
  const cols = widths ? colgroup(widths) : ''
  const cont = !!(ctx.spec.tableContinued && b.caption && header > 0 && header < n)
  const ncol = Math.max(1, ...b.rows.map((r) => r.reduce((s, c) => s + (c.colspan ?? 1), 0)))
  const spacer = cont ? `<tr class="cont-sp"><td colspan="${ncol}"></td></tr>` : ''
  const thead = header ? `<thead>${spacer}${rows.slice(0, header).join('')}</thead>` : ''
  const tbody = header < n ? `<tbody>${rows.slice(header).join('')}</tbody>` : ''
  // 单元格里画出来的图片（浏览器画得出来、知道尺寸的）：认图片时跳过
  const images = b.rows.flat().reduce((n, c) => n + c.content.filter((x) => x.t === 'image' && browserImage(x.src) && inlineImageSize(x)).length, 0)
  return {
    id: b.id,
    part: '表内文字',
    tag: 'table',
    inner: cols + thead + tbody,
    texts,
    grid: { rows: grid, header, place },
    ...(cont ? { cls: CONT_CLASS } : {}),
    ...(images ? { images } : {}),
  }
}

/** 表格单元格里排不出来的图片（浏览器画不出来的格式、不知道尺寸）：哪张表、哪张图、怎么了。成品里那一格留空白。 */
export function cellImageNotes(doc: Doc): { table: string; src: string; what: string }[] {
  const out: { table: string; src: string; what: string }[] = []
  for (const p of doc.parts)
    for (const b of p.blocks) {
      if (b.kind !== 'table') continue
      for (const c of b.rows.flat())
        for (const x of c.content) {
          if (x.t !== 'image') continue
          const name = x.src.startsWith('data:') ? '（内嵌图片）' : x.src.split(/[\\/]/).at(-1)!
          if (!browserImage(x.src)) out.push({ table: b.id, src: x.src, what: `单元格里的图片 ${name} 是浏览器画不出来的格式，成品里这一格留了同样大小的空白；导出 Word 时照原图写回` })
          else if (!inlineImageSize(x)) out.push({ table: b.id, src: x.src, what: `单元格里的图片 ${name} 读不出尺寸，成品里没有排` })
        }
    }
  return out
}

/** 每格从第几列起、占到第几行（同 HTML 表格的排法：跨行的格子占住下面几行的列）。 */
function placeCells(b: Table): { col: number; end: number }[][] {
  const taken = new Set<string>()
  return b.rows.map((cells, r) => {
    let col = 0
    return cells.map((c) => {
      while (taken.has(`${r},${col}`)) col++
      const cs = Math.max(1, c.colspan ?? 1)
      const rs = Math.max(1, c.rowspan ?? 1)
      for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) taken.add(`${r + i},${col + j}`)
      const at = { col, end: r + rs - 1 }
      col += cs
      return at
    })
  })
}

/**
 * Doc 没给列宽时估一个：每列按最长的格子估出不折行要多宽（汉字一个字宽，西文半个）。都放得下就按这个比例；
 * 放不下时，不超过平均宽度的短列按它自己的宽度给足（不折行），剩下的宽度按长列各自的长度分。
 * 浏览器的自动表格布局对中文会把短列挤成一两个字宽，所以不用它。跨列的格子不参与估算。
 */
export function autoWidths(b: Table, size: number, avail: number): number[] | undefined {
  const ncol = Math.max(0, ...b.rows.map((r) => r.reduce((s, c) => s + (c.colspan ?? 1), 0)))
  if (!ncol) return undefined
  const need = new Array<number>(ncol).fill(0)
  for (const r of b.rows) {
    let k = 0
    for (const c of r) {
      const span = c.colspan ?? 1
      if (span === 1) {
        const lines = inlineText(c.content).split('\n')
        let maxW = 0
        for (const line of lines) {
          let w = 0
          for (const ch of line) w += /[\u0000-\u024f]/.test(ch) ? 0.58 : 1
          if (w > maxW) maxW = w
        }
        // 格子里的图片：按图片的显示宽度
        const img = Math.max(0, ...c.content.map((x) => (x.t === 'image' ? (inlineImageSize(x)?.width ?? 0) : 0)))
        need[k] = Math.max(need[k]!, maxW * size + 2 * CELL_PAD + 1.5, img ? img + 2 * CELL_PAD : 0)
      }
      k += span
    }
  }
  const total = need.reduce((a, x) => a + x, 0)
  if (total <= avail || !total) return need.map((x) => x || 1)
  const fair = avail / ncol
  // 短列与数值/单位列（如“−1355.8 ± 126”“1000 元/月/人”）优先给足不折行宽度，避免窄列被挤成单字折行
  const shortCap = Math.min(avail * 0.28, fair * 1.35)
  const short = need.map((x) => x <= shortCap)
  const shortSum = need.reduce((a, x, i) => a + (short[i] ? x : 0), 0)
  const useShort = shortSum <= avail * 0.75 ? short : need.map((x) => x <= fair)
  const rest = avail - need.reduce((a, x, i) => a + (useShort[i] ? x : 0), 0)
  const long = need.reduce((a, x, i) => a + (useShort[i] ? 0 : x), 0)
  if (!(long > 0)) return need.map((x) => (x / total) * avail)
  return need.map((x, i) => (useShort[i] ? x : (rest * x) / long))
}

function colgroup(widths: readonly number[]): string {
  const sum = widths.reduce((a, x) => a + x, 0)
  if (!(sum > 0)) return ''
  return `<colgroup>${widths.map((w) => `<col style="width:${Math.round((w / sum) * 1e6) / 1e4}%">`).join('')}</colgroup>`
}

export function tableCss(spec: LayoutSpec, pt: (v: number) => string, params?: CssParams): string {
  // 单位行：“表格/加粗”是表头加粗，单位行不跟着加粗
  const unit = spec.styles.has('表格') ? `.${partClass('表格')}{font-weight:400}` : ''
  if (!spec.table || !spec.styles.has('表内文字')) return unit
  const t = `table.${partClass('表内文字')}`
  const { top, mid, bottom } = spec.table.rules
  const line = "content:'';position:absolute;left:0;right:0;background:#000"
  // 浏览器画底色时把高度取整到整 px（0.1pt），0.96 磅会画成 1.0 磅。先取整 px 的高，再按比例压扁：变换不取整
  const rule = (w: number, origin: 'top' | 'bottom') => {
    const h = Math.ceil(w * U - 1e-9)
    return `height:${pt(h / U)};transform:scaleY(${Math.round(((w * U) / h) * 1e6) / 1e6});transform-origin:${origin}`
  }
  // 分隔线：那一行的格子多留出线粗（取整 px，基线在 PDF 里对齐到整 px）的下边距，线画在里面，离格子下沿 params.divider
  const div = spec.table.divider
  const divCss = div
    ? [
        `${t} th.c-div,${t} td.c-div{padding-bottom:${Math.max(1, Math.round(div.thickness * U))}px}`,
        `${t} .c-div::after{${line};bottom:${params?.divider ?? 0}px;${rule(div.thickness, 'bottom')}}`,
      ]
    : []
  // 续表的空行和上提量（见文件开头）。表直接接在表题后面：上提一个表题行框，空行 = 表题行框 + 表题到表的距离。
  // 表题和表之间有单位行：上提到表题行框的顶（表题行框 + 表题到单位 + 单位行框），空行再加上单位到表的距离。
  // 两种表各用各的选择器，第一页上表的位置都和不续表时一样；单位行在续页不重复（续页那一行空着）。
  const capLine = params?.lineHeight['表题']
  const unitLine = params?.lineHeight['表格']
  const m = (k: string) => params?.margin[k] ?? 0
  const cont = (lift: number, spacer: number, before: string) => [`${before}${t}.${CONT_CLASS}{margin-top:${-lift}px}`, `${before}${t} tr.cont-sp td{height:${spacer}px;padding:0}`]
  const contCss =
    spec.tableContinued && capLine !== undefined
      ? [
          ...cont(capLine, capLine + m('表题>表内文字'), `.${partClass('表题')}+`),
          ...(unitLine !== undefined ? cont(capLine + m('表题>表格') + unitLine, capLine + m('表题>表格') + unitLine + m('表格>表内文字'), `.${partClass('表题')}+.${partClass('表格')}+`) : []),
        ]
      : []
  return [
    unit,
    `${t}{width:100%;border-collapse:separate;border-spacing:0;break-inside:auto}`,
    `${t}:has(col){table-layout:fixed}`,
    `${t} th,${t} td{position:relative;padding:0 ${pt(CELL_PAD)};vertical-align:top;text-align:inherit;font-weight:inherit;font-style:inherit}`,
    spec.table.headerBold ? `${t} thead th{font-weight:700}` : '',
    `${t} thead,${t} thead tr{break-after:avoid}`,
    `${t} tbody tr:first-child{break-before:avoid}`,
    `${t} tr{break-inside:avoid}`,
    `${t} .c-top::before,${t} .c-mid::after,${t} .c-bot::after{${line}}`,
    `${t} .c-top::before{top:0;${rule(top, 'top')}}`,
    `${t} .c-mid::after{bottom:0;${rule(mid, 'bottom')}}`,
    `${t} .c-bot::after{bottom:0;${rule(bottom, 'bottom')}}`,
    ...divCss,
    ...contCss,
    // 表名要和表连在一页；表的末尾（最后一条资料来源，或没有资料来源时的表体）之后可以分页
    `${t}:not(:has(+ .${partClass('表注')})){break-after:auto}`,
    spec.styles.has('表注') ? `.${partClass('表注')}:not(:has(+ .${partClass('表注')})){break-after:auto}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}
