// 封面和声明页这一段（页序里的 cover 段）：封面、题名页、声明，不编页码、没有页眉。先后按档案的“全文/顺序”。
// 封面一页；题名页（中文、英文）各一页，只在档案有它的栏目表（题名页/内容，slot zh、en）时排；声明每页排“声明页/数量”份。
// 档案的封面写了栏目表（封面/内容，slot rows）时按栏目表生成（form.ts：左右两栏、栏目值写在下划线上），否则照 cover.ts。
// 由 typeset 调用：planCover 只看 Doc 和档案，决定排哪几页、每页是哪些元素；runCover 排出来并校准（fixed.ts）。
//
// 封面、题名页、声明是表单，不是正文（SPEC 3.14）：
//   - 档案的封面是填写式的：封面、题名页按 Doc.meta 生成；原稿的封面块不照排，逐块列进 leftOut。声明用档案的模板文字，
//     原稿的声明块也列进 leftOut（和模板同名但文字不同时提醒一句）；档案没有某一份声明的模板文字时才用原稿的。
//   - 档案的封面不是填写式的（照排原稿封面块，如 generic-cn）：照旧，原稿有的照排，缺的用模板补。
//   - 档案没有封面（声明）的版式，原稿却有：不排，列进 leftOut。
//   - 排出来对不上、排不下（字排到纸外、和别的栏叠在一起、超出版心、题目折行超出下划线的条数）：照样出 PDF，
//     列成要人看的事（runCover 的 review），不让整本失败。

import type { FontTable } from '../../fonts.ts'
import type { PageLines } from '../../measure/index.ts'
import type { FlowEntry } from '../../measure/stats.ts'
import { COVER_META_KEYS, type Doc, inlineText, normText, type Part } from '../../model.ts'
import { findItem, itemPt, type Profile } from '../../profile.ts'
import type { Residual } from '../calibrate.ts'
import type { PdfPrinter } from '../chrome.ts'
import type { FlowItem } from '../flow.ts'
import type { LeftOut, ReviewItem } from '../index.ts'
import { coverFromMeta, coverFromPart, hasCoverLayout, resolveCover } from './cover.ts'
import { DECL_NAME, type Declaration, type DeclKey, declarationsFromDoc, declBoxes, declKeysInText, declOrder, declPerPage, declTemplate, declTitle, hasDeclLayout } from './declaration.ts'
import { type FixedBox, type FixedImage, printFixed } from './fixed.ts'
import { drawFormLines, formCss, type FormLine, formPage, formRows } from './form.ts'
import { resolveOrder } from './plan.ts'

const escHtml = (s: string) => s.replace(/[&<>\"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export interface CoverPlan {
  boxes: FixedBox[]
  images: FixedImage[]
  pages: number
  /** 每页所在的部分：Doc 的部分，或引擎按模板生成的部分（id 以 ~ 开头，blocks 为空）。 */
  pageParts: Part[]
  /** Doc 里属于这一段的部分，按排版顺序（全文核对用）。 */
  docParts: Part[]
  /** 每页叫什么（警告里用）：封面，或声明的名字。 */
  pageNames: string[]
  /** 每页是否要从奇数页开始。 */
  odd: boolean[]
  /** 模板的下边距（纸张下沿往上），pt：排出去时给警告。 */
  bottom?: number
  /** 填写栏的下划线（元素 id → 线），值的字体（和栏目名不同时）。 */
  lines: Map<string, FormLine>
  valueLooks: Map<string, { cjk: string; latin?: string; size: number; bold: boolean }>
  warnings: string[]
  /** 原稿里没有照排的封面、声明块。 */
  leftOut: LeftOut[]
  /** 自定义固定页 HTML（页号从 0 起）。 */
  customPages: Map<number, string>
  customCss?: string
  customBaseFont?: { cjk: string; latin?: string }
}

const synthetic = (kind: Part['kind'], id: string): Part => ({ kind, id, blocks: [], footnotes: [] })

/** 决定封面和声明页排什么。档案没有这两种版式、文档里也没有这两种部分时返回 undefined。 */
export function planCover(doc: Doc, profile: Profile, paper: { width: number; height: number }): CoverPlan | undefined {
  const coverParts = doc.parts.filter((p) => p.kind === 'cover')
  const declParts = doc.parts.filter((p) => p.kind === 'declaration')
  const coverForm = formRows(profile, '封面', 'rows')
  const hasPage = (...keys: string[]) => keys.some((k) => profile.pages?.[k] !== undefined)
  const coverLayout = hasCoverLayout(profile) || !!coverForm || hasPage('cover', '封面')
  const declLayout = hasDeclLayout(profile) || hasPage('declaration', '声明页')
  const leftOut: LeftOut[] = []
  const warnings: string[] = []
  if (coverParts.length && !coverLayout) {
    leftOut.push(...leftOutOf(coverParts, `档案 ${profile.id} 没有封面的版式，原稿的封面没排`))
    warnings.push(`档案 ${profile.id} 没有封面的版式（“封面”部位按 slot 写的格式项），原稿里的封面（${coverParts.map((p) => p.id).join('、')}）没排，列在 leftOut 里`)
  }
  if (declParts.length && !declLayout) {
    leftOut.push(...leftOutOf(declParts, `档案 ${profile.id} 没有声明页的版式，原稿的声明没排`))
    warnings.push(`档案 ${profile.id} 没有声明页的版式（“声明页”部位按 slot 写的格式项），原稿里的声明（${declParts.map((p) => p.id).join('、')}）没排，列在 leftOut 里`)
  }
  if (!coverLayout && !declLayout) return leftOut.length ? { boxes: [], images: [], pages: 0, pageParts: [], docParts: [], pageNames: [], odd: [], lines: new Map(), valueLooks: new Map(), warnings, leftOut, customPages: new Map() } : undefined

  const bodyFont = findItem(profile, '正文', '字体')?.value
  const bodyLatin = findItem(profile, '正文', '西文字体')?.value
  const plan: CoverPlan = { boxes: [], images: [], pages: 0, pageParts: [], docParts: [], pageNames: [], odd: [], lines: new Map(), valueLooks: new Map(), warnings, leftOut, customPages: new Map(), ...(profile.css ? { customCss: profile.css } : {}), ...(typeof bodyFont === 'string' ? { customBaseFont: { cjk: bodyFont, ...(typeof bodyLatin === 'string' ? { latin: bodyLatin } : {}) } } : {}) }
  const custom = (keys: string[]) => {
    const pages = profile.pages ?? {}
    const key = keys.find((k) => pages[k] !== undefined)
    if (!key) return undefined
    const raw = pages[key]!
    const html = raw.replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_m, k: string) => {
      const v = doc.meta[k.trim()]
      if (v === undefined) missingCustom.push(k.trim())
      return escHtml(v ?? '')
    })
    return html
  }
  const missingCustom: string[] = []
  const bottom = findItem(profile, '封面', '下边距')
  if (bottom && itemPt(bottom) !== undefined) plan.bottom = itemPt(bottom)!
  const oddOf = (part: '封面' | '声明页' | '题名页') => findItem(profile, part, '起始规则')?.value === 'odd-page'
  /** 按栏目表生成一页（封面、题名页）。 */
  const formOn = (part: '封面' | '题名页', rows: NonNullable<ReturnType<typeof formRows>>, kind: Part['kind'], id: string, name: string) => {
    const customHtml = custom(part === '封面' ? ['cover', '封面'] : kind === 'cover' && id.includes('en') ? ['title-en', '英文题名页'] : ['title-zh', '题名页'])
    if (customHtml !== undefined) {
      plan.customPages.set(plan.pages, `<div class="nlfm-custom-page">${customHtml}</div>`)
      plan.pageParts.push(synthetic(kind, id)); plan.pageNames.push(name); plan.odd.push(oddOf(part)); plan.pages++
      return
    }
    const b = formPage(profile, part, rows, doc.meta, plan.pages, paper, name)
    plan.boxes.push(...b.boxes)
    plan.images.push(...b.images)
    for (const [k, v] of b.lines) plan.lines.set(k, v)
    for (const [k, v] of b.valueLooks) plan.valueLooks.set(k, v)
    plan.warnings.push(...b.warnings)
    // 多行的栏（评阅人、委员）只给了几行时，没给的那几行留空，不算缺
    const missing = [...new Set(b.missing.map((k) => k.replace(/\.\d+$/, '')))].filter((k) => !doc.meta[k]?.trim())
    if (missing.length)
      plan.warnings.push(`${name}上这些栏没有给值（Doc.meta），留空：${missing.map((k) => `${(COVER_META_KEYS as Record<string, string>)[k]?.replace(/（.*$/, '') ?? k}（${k}）`).join('、')}`)
    plan.pageParts.push(synthetic(kind, id))
    plan.pageNames.push(name)
    plan.odd.push(oddOf(part))
    plan.pages++
  }
  const coverPage = () => {
    if (!coverLayout) return
    if (coverForm) {
      if (coverParts.length) {
        plan.warnings.push(`原稿里的封面（${coverParts.map((p) => p.id).join('、')}）没有照排：档案的封面是填写式的（封面/内容 rows），栏目值取 Doc.meta；原稿的封面块列在 leftOut 里`)
        plan.leftOut.push(...leftOutOf(coverParts, '档案的封面是填写式的，封面按 Doc.meta 生成，原稿的封面块不照排'))
      }
      formOn('封面', coverForm, 'cover', '~cover', '封面')
      return
    }
    legacyCover()
  }
  const titlePage = (lang: 'zh' | 'en') => {
    const rows = formRows(profile, '题名页', lang)
    const customHtml = custom(lang === 'zh' ? ['title-zh', '题名页'] : ['title-en', '英文题名页'])
    if (!rows && customHtml === undefined) return
    if (lang === 'en' && !doc.meta.titleEn && customHtml === undefined) {
      plan.warnings.push('文档没有英文题目（meta.titleEn），英文题名页没排')
      return
    }
    if (customHtml !== undefined) {
      plan.customPages.set(plan.pages, `<div class="nlfm-custom-page">${customHtml}</div>`)
      plan.pageParts.push(synthetic('cover', `~title-${lang}`)); plan.pageNames.push(lang === 'zh' ? '题名页' : '英文题名页'); plan.odd.push(oddOf('题名页')); plan.pages++
    } else formOn('题名页', rows!, 'cover', `~title-${lang}`, lang === 'zh' ? '题名页' : '英文题名页')
  }
  const legacyCover = () => {
    const spec = resolveCover(profile, paper)
    const customHtml = custom(['cover', '封面'])
    if (customHtml !== undefined) {
      plan.customPages.set(plan.pages, `<div class="nlfm-custom-page">${customHtml}</div>`)
      plan.pageParts.push(synthetic('cover', '~cover')); plan.pageNames.push('封面'); plan.odd.push(oddOf('封面')); plan.pages++
      return
    }
    if (coverParts.length) {
      for (const part of coverParts) {
        const b = coverFromPart(spec, part, plan.pages)
        plan.boxes.push(...b.boxes)
        plan.images.push(...b.images)
        plan.warnings.push(...b.warnings)
        plan.pageParts.push(part)
        plan.pageNames.push('封面')
        plan.docParts.push(part)
        plan.odd.push(oddOf('封面'))
        plan.pages++
      }
    } else {
      const part = synthetic('cover', '~cover')
      const b = coverFromMeta(spec, doc.meta, plan.pages)
      plan.boxes.push(...b.boxes)
      plan.images.push(...b.images)
      plan.warnings.push(...b.warnings)
      plan.pageParts.push(part)
      plan.pageNames.push('封面')
      plan.odd.push(oddOf('封面'))
      plan.pages++
    }
  }
  const declPages = () => {
    if (!declLayout) return
    let fromDoc: Declaration[]
    try {
      fromDoc = declarationsFromDoc(declParts)
    } catch (e) {
      // 原稿的声明里有排不了的块：原稿的声明都不照排，用模板的文字
      plan.warnings.push(`原稿的声明没有照排（${(e as Error).message}），用模板的文字；原稿的声明块列在 leftOut 里`)
      plan.leftOut.push(...leftOutOf(declParts, `原稿的声明里有排不了的块：${(e as Error).message}`))
      fromDoc = []
    }
    const want = declOrder(profile)
    const list: Declaration[] = []
    const generated: string[] = []
    const dropped: Declaration[] = []
    const emittedKeys = new Set<DeclKey>()
    const usedDoc = new Set<Declaration>()
    const bodyKeysOf = (d: Declaration) => declKeysInText(d.paras.filter((x) => x.kind !== 'T').map((x) => inlineText(x.content)).join(''))
    const markEmittedDoc = (d: Declaration) => {
      if (d.key) emittedKeys.add(d.key)
      for (const k of bodyKeysOf(d)) emittedKeys.add(k)
    }
    const markEmittedTpl = (key: DeclKey, d: Declaration) => {
      emittedKeys.add(key)
      // 只有另一份声明没有独立模板时，才把本模板正文顺带涵盖的声明种类算作已排（防止共用大标题“原创性声明和使用授权说明”吞掉单独的 copyright 模板）
      for (const k of bodyKeysOf(d)) if (k === key || !declTemplate(profile, k)) emittedKeys.add(k)
    }
    const docCovering = (key: DeclKey) =>
      fromDoc.find((x) => !usedDoc.has(x) && (x.key === key || bodyKeysOf(x).includes(key)))
    for (const key of want) {
      if (emittedKeys.has(key)) continue
      const d = fromDoc.find((x) => !usedDoc.has(x) && x.key === key) ?? docCovering(key)
      const tplItem = findItem(profile, '声明页', '内容', { slot: key })
      const paras = declTemplate(profile, key)
      // 学校规范或模板明确给了这一份声明的标准文字（source !== 'default'）时，同一种声明只留一份（按学校模板排，原稿那份进 leftOut）；
      // 只有通用兜底文字（source === 'default'，即“原稿没有时用兜底文字”）才优先保留原稿自己的声明。
      const preferTemplate = !!paras && (coverForm || (tplItem !== undefined && tplItem.source.kind !== 'default'))
      if (d && !preferTemplate) {
        // 如果原稿这一份声明合排了多种（如“原创性+使用授权”），而另一种没有单独的学校规范模板，直接排原稿这一份并记下涵盖的全部种类
        usedDoc.add(d)
        list.push(d)
        markEmittedDoc(d)
      } else {
        if (d) {
          // 如果原稿一份合排了两种声明，但档案只给了其中一种的规范模板，保留原稿合排声明避免丢掉另一种声明
          const dKeys = bodyKeysOf(d)
          const tplKeys = paras ? declKeysInText(paras.filter((x) => x.kind !== 'T').map((p) => inlineText(p.content)).join('')) : []
          const uncovered = dKeys.filter((k) => k !== key && !tplKeys.includes(k) && !declTemplate(profile, k))
          if (uncovered.length) {
            usedDoc.add(d)
            list.push(d)
            markEmittedDoc(d)
            continue
          }
          usedDoc.add(d)
          dropped.push(d)
          const same = normText(d.paras.map((x) => inlineText(x.content)).join('')) === normText(paras!.map((x) => inlineText(x.content)).join(''))
          if (!same) plan.warnings.push(`原稿里的${declTitle(d) || DECL_NAME[key]}和档案模板的${DECL_NAME[key]}文字不同，用了模板的文字`)
        }
        if (!paras) {
          plan.warnings.push(`原稿里没有${DECL_NAME[key]}，档案里也没有它的模板文字，没排`)
          continue
        }
        const genDecl: Declaration = { key, paras, parts: [] }
        list.push(genDecl)
        markEmittedTpl(key, genDecl)
        if (!d) generated.push(DECL_NAME[key])
      }
    }
    // 认不出是哪一份的声明：照排原稿封面的档案照原稿的顺序排在后面；填写式或已被模板覆盖的不重复排
    const other = fromDoc.filter((x) => !usedDoc.has(x) && !dropped.includes(x))
    for (const o of other) {
      const oKeys = declKeysInText(o.paras.map((p) => inlineText(p.content)).join(''))
      if (coverForm || (oKeys.length > 0 && oKeys.every((k) => emittedKeys.has(k)))) dropped.push(o)
      else {
        list.push(o)
        markEmittedDoc(o)
      }
    }
    if (dropped.length) {
      plan.leftOut.push(...leftOutOf(dropped.flatMap((d) => d.parts), '档案的声明按模板的文字排，原稿的声明块不照排'))
      plan.warnings.push(`原稿里的声明（${dropped.map((d) => declTitle(d) || d.parts[0]?.id).join('、')}）没有照排：档案的声明按模板的文字排；原稿的声明块列在 leftOut 里`)
    }
    if (generated.length)
      plan.warnings.push(fromDoc.length ? `原稿里没有${generated.join('、')}，用了学校模板的文字` : `原稿里没有声明页，用了学校模板的文字（${generated.join('、')}）`)
    // 每页排几份（声明页/数量）：同一页上后面的声明接在前一份后面
    const per = declPerPage(profile)
    if (!list.length && custom(['declaration', '声明页']) !== undefined) list.push({ paras: [], parts: [] })
    for (let k = 0; k < list.length; k += per) {
      const page = plan.pages
      const onPage = list.slice(k, k + per)
      const customHtml = custom(['declaration', '声明页'])
      if (customHtml !== undefined) {
        plan.customPages.set(page, `<div class="nlfm-custom-page">${customHtml}</div>`)
        plan.pageParts.push(onPage[0]?.parts[0] ?? synthetic('declaration', `~decl-${page}`)); plan.pageNames.push(onPage.map((x) => (x.key ? DECL_NAME[x.key] : declTitle(x) || '声明页')).join('、')); plan.odd.push(oddOf('声明页')); plan.pages++
        continue
      }
      onPage.forEach((d, j) => {
        plan.boxes.push(...declBoxes(profile, d, page, j > 0))
        plan.docParts.push(...d.parts)
      })
      const d = onPage[0]!
      plan.pageParts.push(d.parts[0] ?? synthetic('declaration', `~decl-${d.key ?? page}`))
      plan.pageNames.push(onPage.map((x) => (x.key ? DECL_NAME[x.key] : declTitle(x) || '声明页')).join('、'))
      plan.odd.push(oddOf('声明页'))
      plan.pages++
    }
  }
  // 先后按档案的“全文/顺序”（没写时封面在前、声明在后）
  for (const key of resolveOrder(profile).cover) {
    if (key === 'cover') coverPage()
    else if (key === 'declaration') declPages()
    else titlePage(key === 'title-zh' ? 'zh' : 'en')
  }
  if (missingCustom.length) plan.warnings.push(`自定义固定页缺少这些栏目值，已留空：${[...new Set(missingCustom)].join('、')}`)
  return plan.pages || plan.leftOut.length ? plan : undefined
}

/** 部分里的每一块 → leftOut 的一条（文字开头最多 30 个字）。 */
function leftOutOf(parts: readonly Part[], why: string): LeftOut[] {
  return parts.flatMap((p) =>
    p.blocks.map((b) => {
      const raw = b.kind === 'heading' ? `${b.label ?? ''}${inlineText(b.content)}` : 'content' in b ? inlineText(b.content) : b.kind === 'table' ? `（表${b.caption ? `：${inlineText(b.caption.content)}` : ''}）` : b.kind === 'figure' ? `（图${b.caption ? `：${inlineText(b.caption.content)}` : ''}）` : b.kind === 'list' ? b.items.map((x) => inlineText(x.content)).join(' ') : ''
      const text = raw.replace(/\s+/g, ' ').trim()
      return { id: b.id, part: p.id, kind: p.kind, text: [...text].length > 30 ? `${[...text].slice(0, 30).join('')}…` : text, why }
    }),
  )
}

export interface CoverRun {
  pdf: Uint8Array
  pages: PageLines[]
  html: string
  /** Doc 里的块（全文核对、对照表用），按排版顺序。 */
  items: FlowItem[]
  /** 每个 item 在第几页（= 第几个部分，0 起）。 */
  itemPage: number[]
  entries: FlowEntry[]
  /** 引擎生成的行（这一段 PDF 的页码，1 起），对照文字时去掉。 */
  generated: { page: number; baseline: number }[]
  /** 有生成的图（校名题字）的页（1 起）：对照图片时去掉。 */
  generatedImagePages: number[]
  residuals: Residual[]
  converged: boolean
  rounds: number
  warnings: string[]
  /** 要人看的事（页码是这一段 PDF 的页码，1 起；typeset 换成成品的页码）。 */
  review: ReviewItem[]
}

export async function runCover(plan: CoverPlan, paper: { width: number; height: number }, fonts: FontTable, printer: PdfPrinter, workDir: string): Promise<CoverRun> {
  const fixed = await printFixed('cover', plan.boxes, plan.images, plan.pages, paper, fonts, printer, workDir, (faces) => {
    const base = plan.customBaseFont ? `.nlfm-custom-page{font-family:${faces.stack(plan.customBaseFont.cjk, plan.customBaseFont.latin)}}` : ''
    return `${formCss(plan.boxes, plan.valueLooks, faces)}\n${base}\n${plan.customCss ?? ''}`
  }, plan.customPages)
  // 填写栏的下划线：按量出的基线画
  const drawn = await drawFormLines(fixed.pdf, plan.lines, fixed.entries, paper.height)
  const r = { ...fixed, pdf: drawn.pdf }
  const items: FlowItem[] = []
  const itemPage: number[] = []
  const entries: FlowEntry[] = []
  const generated: CoverRun['generated'] = []
  plan.boxes.forEach((b, i) => {
    const e = r.entries[i]!
    if (b.texts.length) {
      items.push({ id: b.id, part: b.part, tag: 'div', inner: b.html, texts: b.texts })
      itemPage.push(b.page)
      entries.push(e)
    } else for (const sg of e.segments) for (const y of sg.baselines) generated.push({ page: sg.page, baseline: y })
  })
  // Doc 里的图（封面上的校名题字）：按页、按上沿认
  for (const im of plan.images) {
    if (im.id.startsWith('~')) continue
    const got = r.images.find((x) => x.page === im.page + 1)
    items.push({ id: im.id, part: '封面', tag: 'div', inner: '', texts: [], box: true })
    itemPage.push(im.page)
    entries.push({ id: im.id, part: '封面', segments: got ? [{ page: got.page, baselines: [got.top, got.bottom], x0: got.x0, x1: got.x1 }] : [] })
  }
  const generatedImagePages = [...new Set(plan.images.filter((im) => im.id.startsWith('~') && im.src).map((im) => im.page + 1))]
  const warnings: string[] = []
  const review: ReviewItem[] = []
  const r1 = (v: number) => Math.round(v * 10) / 10
  const nameOf = (page: number) => plan.pageNames[page - 1] ?? '声明页'
  const boxName = (id: string | undefined, item: string | undefined) => {
    const b = id ? plan.boxes.find((x) => x.id === id) : undefined
    const label = b?.text ? `「${[...b.text].slice(0, 12).join('')}${[...b.text].length > 12 ? '…' : ''}」` : ''
    return `${item ?? ''}${label}`
  }
  const note = (x: ReviewItem) => {
    review.push(x)
    warnings.push(`第 ${x.page} 页（${nameOf(x.page!)}）${x.where}：${x.what}`)
  }
  // 文字对不上：排到了纸外、和别的栏叠在一起、字体缺字（fixed.ts 的 problems）
  for (const x of r.problems)
    note(
      x.kind === 'missing'
        ? { page: x.page, where: boxName(x.id, x.item), what: `这一栏的字在 PDF 里没有全部找到（排到了纸外、和别的栏叠在一起，或字体缺字），要人看一下${x.y !== undefined && x.y > paper.height ? `；应排在 ${r1(x.y)} 磅，纸高只有 ${r1(paper.height)} 磅` : ''}`, ...(x.y !== undefined && x.y > paper.height ? { over: r1(x.y - paper.height) } : {}) }
        : { page: x.page, where: `基线 ${r1(x.y ?? 0)} 磅的一行`, what: `多出「${x.text}」，认不回哪一栏（多半是两栏叠在了一起）` },
    )
  // 填写栏的值折出的行数比模板的下划线多（题目太长这类）：照排、多出的行也画线，下面各栏往下移（同模板里的段落），列出来
  for (const [i, b] of plan.boxes.entries()) {
    const l = plan.lines.get(b.id)
    const seg = r.entries[i]?.segments[0]
    if (!l || !seg || seg.baselines.length <= l.count) continue
    const extra = seg.baselines.length - l.count
    note({ page: seg.page, where: boxName(b.id, b.item), what: `值折成 ${seg.baselines.length} 行，模板只有 ${l.count} 条下划线，多出 ${extra} 行（多出的行照样画了下划线，这一页下面的栏跟着往下移了 ${r1(extra * b.style.pitch)} 磅）`, over: r1(extra * l.pitch) })
  }
  // 排出了模板的版心（下边距以内）：每页给一条警告，不改版式（字号、行距照模板，不擅自压）
  if (plan.bottom !== undefined) {
    const edge = paper.height - plan.bottom
    const last = new Map<number, number>()
    for (const e of r.entries) for (const sg of e.segments) last.set(sg.page, Math.max(last.get(sg.page) ?? 0, ...sg.baselines))
    for (const [page, y] of [...last].sort((a, b) => a[0] - b[0]))
      if (y > edge + 0.05) {
        warnings.push(`${nameOf(page)}照模板的版式排不进版心：最后一行基线 ${r1(y)} 磅，超过下边距的位置 ${r1(edge)} 磅（排在同一页，没有压字号行距）`)
        review.push({ page, where: nameOf(page), what: `照模板的版式排不进版心：最后一行基线 ${r1(y)} 磅，下边距的位置 ${r1(edge)} 磅（排在同一页，没有压字号行距）`, over: r1(y - edge) })
      }
  }
  return { pdf: r.pdf, pages: r.pages, html: r.html, items, itemPage, entries, generated, generatedImagePages, residuals: r.residuals, converged: r.converged, rounds: r.rounds, warnings, review }
}
