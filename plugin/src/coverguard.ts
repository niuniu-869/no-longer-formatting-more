/**
 * 封面和声明页的代码核对（P14 第 5 项）。封面、声明的版面交给子 agent 照学校模板定（可以写 HTML、CSS），
 * 代码只守四条底线，四条都过才算 ok：
 *
 * 1. 不缺（missing）：原稿封面上的每一项信息原样印在封面页（封面、题名页）上。只按 normText 去空白、去下划线后找子串，
 *    不做模糊匹配。“一项信息”是：装配时从原稿封面认出来的栏目值（Doc.metaFrom 记的键，取 Doc.meta 的当前值，
 *    用户在面板改过的也以它为准）；原稿封面部分里其余的块去掉栏目名（“作者姓名：”）后的值，没有冒号的整块照算
 *    （校名、副标题、英文题目这类）。声明页不核这一条：声明的正文按模板的文字排，原稿的声明不要求照印。
 * 2. 不编（invented）：封面页、声明页上的每一段字都要在原稿（封面、声明、Doc.meta）或 allowedText（规范、模板、范文）里找得到。
 *    含数字的编号（学号、学校代码、分类号、日期里的数字）和汉字日期（“二〇二六年四月”）只认原稿：模板、范文里有也不行，
 *    因为模板上的示例值（“学校代码：10335”“2024 年 5 月”）不能照抄到别人的论文上，模板有、原稿没有的栏只能留空。
 *    例外两种：模板原文里的长句（段里至少 6 个字，连同上下文 15 字以上原样在 allowedText 里）里的年份、条款号；
 *    原样在 allowedText 里的段里的一两位数（条目序号“1.”、选项“□1年”）。这两种不是栏目值。
 *    栏目名（冒号前的一段）、下划线、冒号、空白不算内容，不核。
 * 3. 不出界（overflow）：字排到纸外（字框越过纸边）；封面这一组里同一部分占了不止一页（一份封面排成了两页）；
 *    给了档案时，自定义页面（profile.pages）里写的字在 PDF 那一页上找不到——浏览器把整个落在纸外、被页面裁掉的字直接丢掉，
 *    只看 PDF 上的坐标查不出来，要拿写进去的字来对。
 * 4. 字体都嵌入（unembedded）：这些页用到的字体，用 pdffonts 看嵌没嵌，没有 pdffonts 时用 mutool 读字体的 FontDescriptor；
 *    两个都没有就记一条 note，不算不过。
 *
 * 页是哪几页：按 out.map.json 的 pages（引擎排版结果的 pageTable）里 group 为 cover、不是空白页的那几页，
 * kind 为 declaration 的算声明页，其余算封面页。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Doc, Engine, PageLines, Profile } from './engine.ts'

export interface CoverGuard {
  ok: boolean
  /** 认出来的封面、声明页（成品的物理页码，1 起；不含为奇数页起排插的空白页）。 */
  pages: number[]
  missing: string[]
  invented: string[]
  overflow: string[]
  unembedded: string[]
  notes: string[]
}

type Line = PageLines['lines'][number]

interface GuardPage {
  page: number
  kind: 'cover' | 'declaration'
  part: string
}

/** 下划线一类的占位符：不算字。 */
const UNDERSCORE = /[_＿‗﹍﹎﹏]/g
/** 全是下划线、点、叉、星号这类占位的值（模板上的“××××”“XXX”）。 */
const PLACEHOLDER = /^[\s　_＿‗﹍﹎﹏.．·…xX×＊*\-—]*$/
const COLON = /[:：]/
/** 汉字写的日期：年份四个字，月、日可有可无。 */
const CN_DATE = /[〇零一二三四五六七八九十]{4}年(?:[〇零一二三四五六七八九十]{1,3}月)?(?:[〇零一二三四五六七八九十]{1,3}日)?/g
/** 含数字的编号（学号、代码、分类号、日期里的数字）。 */
const NUMERIC = /[0-9A-Za-z]*[0-9][0-9A-Za-z]*/g
/** 模板原文里的长句：里面的年份、条款号不当栏目值（见文件头第 2 条）。 */
const PROSE_LEN = 15
const HAS_CONTENT = /[\p{L}\p{N}]/u

const r1 = (v: number) => Math.round(v * 10) / 10
const short = (s: string, n = 24) => ([...s].length > n ? `${[...s].slice(0, n).join('')}…` : s)

/** pageTable（out.map.json 的 pages）里的封面、声明页。认不出就返回 undefined。 */
function guardPages(pageTable: unknown): GuardPage[] | undefined {
  if (!Array.isArray(pageTable)) return undefined
  const out: GuardPage[] = []
  for (const x of pageTable) {
    if (!x || typeof x !== 'object') continue
    const p = x as { page?: unknown; group?: unknown; blank?: unknown; kind?: unknown; part?: unknown }
    if (typeof p.page !== 'number' || p.group !== 'cover' || p.blank === true) continue
    out.push({ page: p.page, kind: p.kind === 'declaration' ? 'declaration' : 'cover', part: typeof p.part === 'string' ? p.part : '' })
  }
  return out.sort((a, b) => a.page - b.page)
}

/** 一块里的每段文字（表格逐格，格子 id 写成“表 id#r行c列”，和 Doc.metaFrom 一样）。 */
function blockTexts(e: Engine, b: Doc['parts'][number]['blocks'][number]): { id: string; text: string; row?: string; cells?: number }[] {
  if (b.kind === 'heading') return [{ id: b.id, text: `${b.label ?? ''}${e.inlineText(b.content)}` }]
  if (b.kind === 'list') return b.items.map((it) => ({ id: it.id, text: `${it.label ?? ''}${e.inlineText(it.content)}` }))
  if (b.kind === 'table') {
    return b.rows.flatMap((row, r) => row.map((c, k) => ({ id: `${b.id}#r${r}c${k}`, text: e.inlineText(c.content), row: `${b.id}#r${r}`, cells: row.length })))
  }
  if (b.kind === 'figure') return b.caption ? [{ id: b.caption.id, text: e.inlineText(b.caption.content) }] : []
  if ('content' in b) return [{ id: b.id, text: e.inlineText(b.content) }]
  return []
}

/**
 * 一段原稿封面文字里的“信息”：去掉栏目名。没有冒号的整段算一项；“栏目名：值”取值；一行几栏
 * （“学校代码：10200　密级：公开”）时值和下一栏的栏目名之间隔着空白。冒号前那段太长、带标点的不是栏目名（题目里的冒号），整段算一项。
 */
function valuesOf(text: string, whole: (s: string) => boolean): string[] {
  const t = text.trim()
  if (!t || PLACEHOLDER.test(t)) return []
  if (whole(t) || !COLON.test(t)) return [t]
  const parts = t.split(COLON)
  const head = parts[0]!.replace(/[\s　]+/g, '')
  if ([...head].length > 10 || /[，,。；;、（）()《》“”"——]/.test(head)) return [t]
  const out: string[] = []
  for (let i = 1; i < parts.length; i++) {
    let v = parts[i]!
    if (i < parts.length - 1) {
      const m = v.match(/^(.*\S)[\s　]+\S+$/u)
      v = m ? m[1]! : ''
    }
    v = v.trim()
    if (v && !PLACEHOLDER.test(v)) out.push(v)
  }
  return out
}

/** 原稿的封面信息（要原样印出的）和原稿文字池（封面、声明、开头的块、Doc.meta 的值；核“不编”用）。 */
function original(e: Engine, doc: Doc): { items: { text: string; from: string }[]; pool: string[]; fromMeta: number; fromBlocks: number } {
  const keys = e.COVER_META_KEYS as Record<string, string>
  const isImage = (k: string) => /图片的文件路径/.test(keys[k] ?? '')
  const metaFrom = doc.metaFrom ?? {}
  const srcIds = new Set(Object.values(metaFrom))
  const srcRows = new Set(Object.values(metaFrom).filter((x) => x.includes('#')).map((x) => x.replace(/c\d+$/, '')))
  const norm = (s: string) => e.normText(s)
  const wholeTexts = new Set([doc.meta.title, doc.meta.titleEn].filter((x): x is string => !!x?.trim()).map(norm))
  const items: { text: string; from: string }[] = []
  let fromMeta = 0
  for (const [k, src] of Object.entries(metaFrom)) {
    const v = doc.meta[k]
    if (!v?.trim() || isImage(k)) continue
    const label = (keys[k] ?? k).replace(/（.*$/, '')
    for (const line of v.split('\n').map((x) => x.trim()).filter(Boolean)) {
      items.push({ text: line, from: `${k}（${label}，原稿 ${src}）` })
      fromMeta++
    }
  }
  const pool: string[] = Object.entries(doc.meta).filter(([k, v]) => typeof v === 'string' && !isImage(k)).map(([, v]) => v!)
  let fromBlocks = 0
  let lead = true
  for (const p of doc.parts) {
    if (p.kind !== 'cover' && p.kind !== 'front') lead = false
    const inPool = p.kind === 'cover' || p.kind === 'declaration' || (p.kind === 'front' && lead)
    if (!inPool) continue
    for (const b of p.blocks) {
      for (const x of blockTexts(e, b)) {
        pool.push(x.text)
        if (p.kind !== 'cover' || srcIds.has(x.id) || (x.row && srcRows.has(x.row))) continue
        // 表格里左边一格的短字（后面还有格子）是栏目名，不算信息
        if (x.row && x.cells! > 1 && !/\d/.test(x.text) && [...x.text.replace(/[\s　:：]+/g, '')].length <= 8 && !x.id.endsWith(`c${x.cells! - 1}`)) continue
        for (const v of valuesOf(x.text, (s) => wholeTexts.has(norm(s)))) {
          items.push({ text: v, from: `原稿 ${x.id}` })
          fromBlocks++
        }
      }
    }
  }
  // 同一项只核一次
  const seen = new Set<string>()
  const uniq = items.filter((x) => {
    const k = norm(x.text)
    if (!k || seen.has(k)) return false
    seen.add(k)
    return true
  })
  return { items: uniq, pool, fromMeta, fromBlocks }
}

/** 常见封面、声明页固定栏目名（字间留空或分散对齐如“学　　号”“专 业 名 称”时整段作为栏目名，不当编造内容）。 */
const STANDARD_COVER_LABELS = new Set([
  '学校代码', '单位代码', '院校代码', '代码', '分类号', '中图分类号', '图书分类号', '密级', '论文密级', '保密级别', 'UDC', '编号', '论文编号',
  '学号', '研究生学号', '学生学号', '作者学号', '申请号',
  '作者姓名', '论文作者', '学生姓名', '研究生姓名', '申请人姓名', '学位申请人', '姓名', '作者', '研究生', '申请人',
  '指导教师', '指导教师姓名', '导师', '导师姓名', '指导老师', '校内导师', '合作导师', '副导师', '第二导师', '校外导师', '行业导师', '企业导师', '实践导师',
  '专业名称', '学科专业', '学科专业名称', '专业', '学科', '一级学科', '二级学科', '专业学位类别', '专业学位名称', '专业领域', '领域名称', '工程领域',
  '研究方向', '研究领域', '方向',
  '学位类别', '学位类型', '学位级别', '申请学位级别', '申请学位类别', '申请学位', '论文类型',
  '所在学院', '培养单位', '学院', '学院名称', '院系', '所在院系', '培养学院', '所在单位', '学位授予单位', '授予学位单位', '工作单位', '申请人单位',
  '提交日期', '论文提交日期', '论文完成日期', '完成日期', '提交时间', '完成时间', '论文日期', '答辩日期', '论文答辩日期', '学位授予日期', '日期',
  '答辩委员会主席', '论文评阅人', '评阅人', '答辩委员会委员',
  '作者签名', '导师签名', '指导教师签名', '学位论文作者签名', '签字日期',
  '论文题目', '中文题目', '英文题目', '外文题目',
])

/** 一行切成段：字之间空得多（超过 0.6 个字）、空白、下划线、冒号处断开；冒号前的一段及分散对齐的标准封面栏目名记为 label。 */
function lineSegments(line: Line): { text: string; label: boolean }[] {
  const runs = [...line.runs].sort((a, b) => a.x0 - b.x0)
  // 先识别字间留空或分散对齐的中文栏目名（如“密　　级：”“专 业 名 称”）
  const nonSpace = runs.filter((r) => !r.space && r.text.trim().length > 0)
  let prefixMerged = 0
  let prefixLabel = false
  if (nonSpace.length >= 2) {
    let acc = ''
    for (let k = 0; k < Math.min(nonSpace.length, 10); k++) {
      const cur = nonSpace[k]!
      const cleanCur = cur.text.replace(/[\s　:：_＿‗﹍﹎﹏]+/g, '')
      if (!cleanCur || !/^[\u4e00-\u9fffA-Za-z.]+$/.test(cleanCur)) break
      if (k > 0) {
        const prev = nonSpace[k - 1]!
        if (cur.x0 - prev.x1 > 4.5 * Math.max(cur.size, prev.size)) break
      }
      acc += cleanCur
      const nextRun = nonSpace[k + 1]
      const followedByBoundary =
        COLON.test(cur.text) ||
        !nextRun ||
        COLON.test(nextRun.text) ||
        nextRun.x0 - cur.x1 > 0.6 * cur.size
      if (acc.length >= 2 && followedByBoundary && STANDARD_COVER_LABELS.has(acc)) {
        prefixMerged = k + 1
        prefixLabel = true
      }
    }
  }
  const out: { text: string; label: boolean }[] = []
  let startRunIdx = 0
  if (prefixMerged > 0 && prefixLabel) {
    const lastMerged = nonSpace[prefixMerged - 1]!
    const mergedText = nonSpace
      .slice(0, prefixMerged)
      .map((r) => r.text.replace(/[:：_＿‗﹍﹎﹏\s　]+/g, ''))
      .join('')
    if (mergedText) out.push({ text: mergedText, label: true })
    startRunIdx = runs.indexOf(lastMerged) + 1
    // 跳过紧随其后的独立冒号 run
    while (startRunIdx < runs.length && /^[\s　:：]*$/.test(runs[startRunIdx]!.text)) startRunIdx++
  }

  let s = ''
  let end = Number.NEGATIVE_INFINITY
  for (let idx = startRunIdx; idx < runs.length; idx++) {
    const r = runs[idx]!
    if (r.space) {
      s += ' '
    } else {
      if (end > Number.NEGATIVE_INFINITY && r.x0 - end > 0.6 * r.size) s += ' '
      s += r.text
    }
    end = Math.max(end, r.x1)
  }
  const toks = s.match(/[^\s　_＿‗﹍﹎﹏:：]+|[:：]/gu) ?? []
  // 合并分散对齐或字间带空格的标准栏目名（含无冒号表格栏，如“专 业 名 称”“完 成 日 期”，以及后半行“密　　级：”）
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!
    if (COLON.test(t) && t.length === 1) continue
    let matchedEnd = -1
    let matchedText = ''
    if (/^[\u4e00-\u9fffA-Za-z.]{1,6}$/.test(t)) {
      let acc = t
      for (let j = i + 1; j < Math.min(toks.length, i + 8); j++) {
        const tj = toks[j]!
        if (COLON.test(tj) || !/^[\u4e00-\u9fffA-Za-z.]{1,6}$/.test(tj)) break
        acc += tj
        if (STANDARD_COVER_LABELS.has(acc)) {
          matchedEnd = j
          matchedText = acc
        }
      }
    }
    if (matchedEnd > i) {
      out.push({ text: matchedText, label: true })
      i = matchedEnd
      if (i + 1 < toks.length && COLON.test(toks[i + 1]!) && toks[i + 1]!.length === 1) i += 1
      continue
    }
    const isLabel =
      (i + 1 < toks.length && COLON.test(toks[i + 1]!) && [...t].length <= 12) ||
      STANDARD_COVER_LABELS.has(t)
    out.push({ text: t, label: isLabel })
  }
  // 英文行末断词的连字符
  const last = out.at(-1)
  if (last && /[A-Za-z]-$/.test(last.text)) last.text = last.text.slice(0, -1)
  return out
}

/** HTML 里写的字（填好栏目值），按块级标签、空白、冒号、下划线切成段。 */
function htmlTokens(html: string, meta: Doc['meta']): string[] {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
  let s = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(style|script|head|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/\{\{\s*([^{}]+?)\s*\}\}/g, (_m, k: string) => esc(meta[k.trim()] ?? ''))
    .replace(/<\/?(span|b|strong|i|em|u|s|font|sup|sub|small|big|a|label|mark|code)\b[^>]*>/gi, '')
    .replace(/<[^>]*>/g, '\n')
  s = s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (_m, x: string) => {
    const k = x.toLowerCase()
    if (k.startsWith('#x')) return String.fromCodePoint(Number.parseInt(k.slice(2), 16))
    if (k.startsWith('#')) return String.fromCodePoint(Number.parseInt(k.slice(1), 10))
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' } as Record<string, string>)[k] ?? ''
  })
  return (s.match(/[^\s　_＿‗﹍﹎﹏:：]+/gu) ?? []).filter((t) => HAS_CONTENT.test(t))
}

/** 这一页用的是档案里哪一份自定义页面（同引擎 cover-group.ts 的键；多页声明按 ~decl-N 对应切分后的单页片段）。 */
function customHtml(e: Engine, p: GuardPage, pages: Record<string, string> | undefined): { key: string; html: string } | undefined {
  if (!pages) return undefined
  const keys = p.kind === 'declaration' ? ['declaration', '声明页'] : p.part === '~title-zh' ? ['title-zh', '题名页'] : p.part === '~title-en' ? ['title-en', '英文题名页'] : p.part === '~cover' ? ['cover', '封面'] : []
  const key = keys.find((k) => pages[k] !== undefined)
  if (!key) return undefined
  const raw = pages[key]!
  if (p.kind === 'declaration' && typeof (e as { splitCustomDeclarationPages?: (s: string) => string[] }).splitCustomDeclarationPages === 'function') {
    const chunks = (e as unknown as { splitCustomDeclarationPages: (s: string) => string[] }).splitCustomDeclarationPages(raw)
    const m = /^~decl-(\d+)$/.exec(p.part)
    if (m && chunks.length > 1) {
      const idx = Number(m[1]) - 1
      if (idx >= 0 && idx < chunks.length) return { key, html: chunks[idx]! }
    }
  }
  return { key, html: raw }
}

/** 字体嵌入：pdffonts（逐页），没有时用 mutool。返回每页没嵌入的字体名；两个工具都用不了时返回 undefined。 */
export function unembeddedFonts(file: string, pages: readonly number[], tool?: 'pdffonts' | 'mutool'): { tool: string; fonts: { page: number; name: string }[] } | undefined {
  const run = (cmd: string, args: string[]) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 })
  if (tool !== 'mutool') {
    try {
      const fonts: { page: number; name: string }[] = []
      for (const page of pages) {
        // 每行末尾五栏是 emb sub uni 对象号 代号（字体名太长时前面的栏会错位，从后往前取）
        for (const line of run('pdffonts', ['-f', String(page), '-l', String(page), file]).split('\n').slice(2)) {
          const t = line.trim().split(/\s+/)
          if (t.length >= 6 && t.at(-5) === 'no') fonts.push({ page, name: t[0] || '[没有名字]' })
        }
      }
      return { tool: 'pdffonts', fonts }
    } catch {
      // 没装 pdffonts 或读不了：换 mutool
      if (tool === 'pdffonts') return undefined
    }
  }
  try {
    const fonts: { page: number; name: string }[] = []
    const show = (ref: string) => run('mutool', ['show', file, ref])
    const embedded = (ref: string): boolean => {
      const d = show(ref)
      if (/\/Subtype\s*\/Type3/.test(d)) return true
      const desc = d.match(/\/DescendantFonts\s*\[?\s*(\d+)\s+0\s+R/)
      if (desc) return embedded(desc[1]!)
      const fd = d.match(/\/FontDescriptor\s+(\d+)\s+0\s+R/)
      if (!fd) return false
      return /\/FontFile[23]?\s/.test(show(fd[1]!))
    }
    for (const page of pages) {
      const out = run('mutool', ['info', '-F', file, String(page)])
      for (const m of out.matchAll(/^\s*\d+\s+\(\d+ 0 R\):\s+\S+\s+'([^']*)'.*?\((\d+) 0 R\)\s*$/gm)) {
        if (!embedded(m[2]!)) fonts.push({ page, name: m[1] || '[没有名字]' })
      }
    }
    return { tool: 'mutool', fonts }
  } catch {
    return undefined
  }
}

/**
 * 核对成品里的封面、声明页（见文件头）。
 * profile 可不给：给了才核自定义页面里写了、却没印出来的字（被裁掉的模板文字）；原稿信息被裁掉照样记进 missing。
 */
export async function coverGuard(
  e: Engine,
  input: {
    pdf: Uint8Array
    /** out.map.json 的 pages，即引擎 typeset 结果的 pageTable。 */
    pageTable: unknown
    /** 排进 PDF 的那份 doc.typeset.json。 */
    doc: Doc
    /** 规范、模板、范文里抽出来的文字。 */
    allowedText: string
    /** 原稿开头（如副标题、题注行）的补充文字池：只用于核对“不编”，不额外要求原样印出。 */
    extraPool?: readonly string[]
    /** 排这份 PDF 用的档案（可选）：用它的 pages 核自定义页面写的字有没有印出来。 */
    profile?: Pick<Profile, 'pages'>
  },
): Promise<CoverGuard> {
  const missing: string[] = []
  const invented: string[] = []
  const overflow: string[] = []
  const unembedded: string[] = []
  const notes: string[] = []
  const clean = (s: string) => e.normText(s).replace(UNDERSCORE, '')
  const fold = (s: string) => clean(s).normalize('NFKC').toLowerCase()

  const gp = guardPages(input.pageTable)
  if (!gp) notes.push('页表（pageTable）认不出，封面、声明页一页也没认出来：原稿的封面信息都记作缺')
  const pages = gp ?? []
  const kindName = (k: GuardPage['kind']) => (k === 'cover' ? '封面' : '声明')
  if (pages.length) notes.push(`封面、声明页：${pages.map((p) => `第 ${p.page} 页（${kindName(p.kind)}）`).join('、')}`)
  else if (gp) notes.push('成品里没有封面、声明页')
  const lines = pages.length ? await e.extractLines(input.pdf, { pages: pages.map((p) => p.page) }) : []
  const byPage = new Map(lines.map((p) => [p.page, p]))

  // 1. 不缺：原稿封面信息在封面页上原样都在
  const orig = original(e, input.doc)
  notes.push(`原稿封面信息 ${orig.items.length} 项（认出的栏目值 ${orig.fromMeta} 项、其余封面块 ${orig.fromBlocks} 项）`)
  const coverText = pages
    .filter((p) => p.kind === 'cover')
    .map((p) => (byPage.get(p.page)?.lines ?? []).map((l) => clean(l.text)).join(''))
    .join('\u0001')
    .toLowerCase()
  for (const it of orig.items) if (!coverText.includes(clean(it.text).toLowerCase())) missing.push(`${it.from}「${it.text}」`)

  // 2. 不编：每段字都有出处；编号、日期只认原稿
  const origPool = fold([...orig.pool, ...(input.extraPool ?? [])].join('\u0001'))
  const allowed = fold(input.allowedText)
  const seen = new Set<string>()
  for (const p of pages) {
    const pageLines = byPage.get(p.page)?.lines ?? []
    const pageFold = pageLines.map((l) => fold(l.text)).join('')
    /** 这一段是模板原文里的长句：段里至少 6 个字，连同页上前后各 10 个字以内、凑够 15 字的一截原样在 allowedText 里（折行后的短行靠上下文认）。 */
    const isProse = (f: string) => {
      if ((f.match(/\p{L}/gu) ?? []).length < 6) return false
      const i = pageFold.indexOf(f)
      const spans = i < 0 ? [f] : [f, pageFold.slice(Math.max(0, i - 10), i + f.length), pageFold.slice(i, i + f.length + 10), pageFold.slice(Math.max(0, i - 10), i + f.length + 10)]
      return spans.some((s) => [...s].length >= PROSE_LEN && allowed.includes(s))
    }
    for (const line of pageLines) {
      for (const sg of lineSegments(line)) {
        const f = fold(sg.text)
        if (!f || !HAS_CONTENT.test(f)) continue
        const inAllowed = allowed.includes(f)
        const prose = inAllowed && isProse(f)
        // 模板原文里的一两位数（条目序号“1.”、选项“□1年”）不是栏目值；三位以上的编号、年份只认原稿
        const ids = prose ? [] : [...(f.match(NUMERIC) ?? []), ...(f.match(CN_DATE) ?? [])].filter((x) => !origPool.includes(x) && !(inAllowed && x.length <= 2))
        const say = ids.length
          ? `第 ${p.page} 页「${ids.join('、')}」（在「${short(sg.text)}」里）：编号、日期只能来自原稿，原稿里没有（模板、范文上的示例值不能照抄）`
          : !sg.label && !origPool.includes(f) && !allowed.includes(f)
            ? `第 ${p.page} 页「${short(sg.text)}」：原稿和规范、模板、范文里都没有这段字`
            : ''
        if (say && !seen.has(say)) {
          seen.add(say)
          invented.push(say)
        }
      }
    }
  }

  // 3. 不出界
  for (const p of pages) {
    const pl = byPage.get(p.page)
    if (!pl) continue
    for (const l of pl.lines) {
      for (const r of l.runs) {
        if (r.space) continue
        const out = r.x0 < -0.5 || r.x1 > pl.width + 0.5 || r.baseline - 0.8 * r.size < -0.5 || r.baseline + 0.2 * r.size > pl.height + 0.5
        if (out) overflow.push(`第 ${p.page} 页「${short(r.text)}」排到了纸外（左右 ${r1(r.x0)}–${r1(r.x1)} 磅、基线 ${r1(r.baseline)} 磅；纸宽 ${r1(pl.width)}、高 ${r1(pl.height)} 磅）`)
      }
    }
  }
  const perPart = new Map<string, number[]>()
  for (const p of pages) if (p.part) perPart.set(p.part, [...(perPart.get(p.part) ?? []), p.page])
  for (const [part, ps] of perPart) if (ps.length > 1) overflow.push(`封面这一组里同一部分（${part}）排成了 ${ps.length} 页（第 ${ps.join('、')} 页），一页没排下`)
  if (input.profile?.pages) {
    for (const p of pages) {
      const c = customHtml(e, p, input.profile.pages)
      const pl = byPage.get(p.page)
      if (!c || !pl) continue
      const text = pl.lines.map((l) => clean(l.text)).join('').toLowerCase()
      const lost = [...new Set(htmlTokens(c.html, input.doc.meta).filter((t) => clean(t) && !text.includes(clean(t).toLowerCase())))]
      if (lost.length) overflow.push(`第 ${p.page} 页（自定义页面 ${c.key}）写了却没印出来（排到纸外被裁掉，或被盖住、隐藏）：${lost.map((t) => `「${short(t)}」`).join('、')}`)
    }
  } else if (pages.length && !input.profile) notes.push('没给档案：自定义页面里写了、却被裁掉的模板文字没核（原稿信息被裁掉照样记作缺）')

  // 4. 字体都嵌入
  if (pages.length) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-coverguard-'))
    try {
      const file = path.join(dir, 'out.pdf')
      fs.writeFileSync(file, input.pdf)
      const r = unembeddedFonts(file, pages.map((p) => p.page))
      if (!r) notes.push('本机没有 pdffonts，也没有 mutool：字体嵌入没量')
      else {
        notes.push(`字体嵌入用 ${r.tool} 量`)
        const names = new Map<string, number[]>()
        for (const f of r.fonts) names.set(f.name, [...new Set([...(names.get(f.name) ?? []), f.page])])
        for (const [name, ps] of names) unembedded.push(`${name}（第 ${ps.join('、')} 页）`)
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  return {
    ok: !missing.length && !invented.length && !overflow.length && !unembedded.length,
    pages: pages.map((p) => p.page),
    missing,
    invented,
    overflow,
    unembedded,
    notes,
  }
}
