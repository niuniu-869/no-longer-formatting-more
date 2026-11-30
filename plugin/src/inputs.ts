/**
 * 论文、规范、范文由调用方交进来的文件决定（P13 第 1 类：规范文件绑错）。
 *
 * 开发集全跑里，学校的规范是网页（.html）时工具不认，模型改传了论文（messy.docx）或范文当规范，拆格式“引用的原话”出自论文。
 * 所以：
 * - 调用方绑定的文件（无界面入口用环境变量 NLFM_BOUND_INPUTS 交，网页里是交件区记下的附件）就是这次的输入，模型传的参数换不掉；
 * - 规范不能是论文本身，范文也不能；规范和范文不能是同一个文件，除非调用方明确把同一个文件同时作规范和范文交进来（模板示例）；
 * - 拆格式记下规范、范文的原名和内容哈希（format.json 的 specFile、sampleFile），收尾时和调用方交的核对。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import type { Engine } from './engine.ts'
import { SAMPLE_EXTS, SPEC_EXTS, extOf } from './intake.ts'

/** 调用方交的一个文件：宿主上能读的路径和给人看的原名。 */
export interface BoundFile {
  path: string
  name: string
}

/** 调用方绑定的输入。profile 是调用方选的内置格式（没交规范、范文时）。 */
export interface BoundInputs {
  paper?: BoundFile
  spec?: BoundFile
  sample?: BoundFile
  profile?: string
}

const isBound = (v: unknown): v is BoundFile => {
  const f = v as BoundFile | undefined
  return !!f && typeof f.path === 'string' && f.path.length > 0 && typeof f.name === 'string' && f.name.length > 0
}

/** 读环境变量里的绑定（JSON：{paper?, spec?, sample?, profile?}，各文件 {path, name}）。没有或写坏了返回 undefined。 */
export function boundFromEnv(raw: string | undefined = process.env.NLFM_BOUND_INPUTS): BoundInputs | undefined {
  if (!raw) return undefined
  try {
    const v = JSON.parse(raw) as Record<string, unknown>
    const out: BoundInputs = {
      ...(isBound(v.paper) ? { paper: { path: v.paper.path, name: v.paper.name } } : {}),
      ...(isBound(v.spec) ? { spec: { path: v.spec.path, name: v.spec.name } } : {}),
      ...(isBound(v.sample) ? { sample: { path: v.sample.path, name: v.sample.name } } : {}),
      ...(typeof v.profile === 'string' && v.profile ? { profile: v.profile } : {}),
    }
    return Object.keys(out).length ? out : undefined
  } catch {
    return undefined
  }
}

/** 文件内容的 sha256（十六进制）。 */
export async function fileSha(file: string): Promise<string> {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex')
}

/** 拆格式记下的一份格式文件：原名、实际读的文件名、内容哈希。 */
export interface FormatFileRecord {
  /** 调用方交的原名。 */
  name: string
  /** 实际读的那个文件的文件名（会话里的副本名）。 */
  file: string
  sha256: string
}

/**
 * 规范、范文能不能这样用：扩展名对；不是论文本身；规范和范文不是同一个文件（调用方明确同时交了同一个文件的除外）。
 * 返回一句给人看的错；能用返回空串。
 */
export async function formatFilesProblem(paper: string | undefined, fmt: { spec?: string; sample?: string }, opts: { sameAllowed?: boolean } = {}): Promise<string> {
  if (fmt.spec && !(SPEC_EXTS as readonly string[]).includes(extOf(fmt.spec))) return `规范文档要是 ${SPEC_EXTS.join('、')} 之一，现在是“${fmt.spec.split(/[\\/]/).at(-1)}”`
  if (fmt.sample && !(SAMPLE_EXTS as readonly string[]).includes(extOf(fmt.sample))) return `范文要是 PDF 或 Word，现在是“${fmt.sample.split(/[\\/]/).at(-1)}”`
  const sha = async (f: string | undefined) => (f ? fileSha(f).catch(() => undefined) : undefined)
  const [p, s, m] = await Promise.all([sha(paper), sha(fmt.spec), sha(fmt.sample)])
  if (p && s && p === s) return '交来当规范的文件就是论文本身：规范要用学校的格式规范，不能拿论文当规范'
  if (p && m && p === m) return '交来当范文的文件就是论文本身：范文要用一篇按格式排好的论文'
  if (s && m && s === m && !opts.sameAllowed) return '规范和范文是同一个文件：调用方没有说这是同时当规范和范文用的模板示例，不能把一个文件当两样用'
  return ''
}

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’', mdash: '—', ndash: '–', hellip: '…', middot: '·', times: '×', deg: '°', frac14: '¼', frac12: '½', frac34: '¾', ensp: ' ', emsp: '　', thinsp: ' ' }

/**
 * 网页规范的文字（P13 第 1 类）：去掉脚本、样式、注释和标签再交给子 agent。
 * 块级标签（段落、标题、列表项、表格行、换行）换成换行；表格的格子之间用“ | ”隔开（不少学校把格式要求写在表格里）；解开常见的字符实体。
 */
export function htmlText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/(td|th)\s*>\s*(?=<(td|th)\b)/gi, ' | ')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/?(p|div|h[1-6]|li|ul|ol|tr|table|thead|tbody|tfoot|section|article|header|footer|nav|aside|blockquote|pre|dl|dt|dd|caption|figure|figcaption|main|form)\b[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z]+\d*);/gi, (m, n: string) => ENTITIES[n.toLowerCase()] ?? m)
  return text
    .split('\n')
    .map((l) => l.replace(/[ \t ]+/g, ' ').trim())
    .filter((l) => l && l !== '|')
    .join('\n\n')
}

/** 提取 Word 规范或模板的正文、表格、脚注与全部 Word 批注（保留批注锚点上下文，不用于读入论文原稿）。 */
export function docxSpecText(e: Engine, filePath: string, paragraphSep = '\n\n'): string {
  const blocks = e.ingestFile(filePath, {}).blocks
    .map((b) => {
      if (!b.table) return e.inlineText(b.content ?? [])
      return b.table.rows
        .map((row) => row.map((c) => e.inlineText(c.content).replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean).join(' | '))
        .filter(Boolean)
        .join(paragraphSep)
    })
    .map((s) => s.trim())
    .filter(Boolean)
  const comments = typeof (e as Partial<Engine>).extractDocxComments === 'function' ? e.extractDocxComments(filePath) : []
  const commentBlocks = comments
    .filter((c) => c.text.trim().length > 0)
    .map((c) => {
      const anchor = c.anchorText.replace(/\s+/g, ' ').trim().slice(0, 60)
      return anchor
        ? `【Word批注#${c.id}｜批注位置：「${anchor}」】${c.text.trim()}`
        : `【Word批注#${c.id}】${c.text.trim()}`
    })
  return [...blocks, ...commentBlocks].join(paragraphSep)
}

const PDF_PARA_START = /^(?:第[一二三四五六七八九十百\d]+[章节条款]|[一二三四五六七八九十]+[、.．]|[（(][一二三四五六七八九十\d]+[)）]|\d+(?:\.\d+){0,3}[\s、.．)]|附\s*录|表\s*\d|图\s*\d|注\s*[:：]|说明\s*[:：])/

/** 提取单份规范/模板文件的纯文本，保留双换行段落边界供 numberSpec() 分段与 scanRisk() 精确二分定位。 */
export async function extractSpecFileText(e: Engine, filePath: string): Promise<string> {
  const ext = extOf(filePath)
  if (ext === '.docx' || ext === '.doc') return docxSpecText(e, filePath, '\n\n')
  if (ext === '.md' || ext === '.markdown') {
    return e.ingestFile(filePath, {}).blocks
      .map((b) => {
        if (!b.table) return e.inlineText(b.content ?? [])
        return b.table.rows
          .map((row) => row.map((c) => e.inlineText(c.content).replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean).join(' | '))
          .filter(Boolean)
          .join('\n\n')
      })
      .map((s) => s.trim())
      .filter(Boolean)
      .join('\n\n')
  }
  if (ext === '.pdf') {
    const pages = await e.extractLines(new Uint8Array(await fs.readFile(filePath)))
    const paras: string[] = []
    for (const p of pages) {
      const lines = p.lines
        .map((l) => ({ baseline: l.baseline, size: l.size, x0: l.x0, text: l.text.trim() }))
        .filter((l) => l.text.length > 0)
      if (!lines.length) continue
      const gaps: number[] = []
      for (let i = 1; i < lines.length; i++) {
        const d = lines[i]!.baseline - lines[i - 1]!.baseline
        if (d > 2 && d < 60) gaps.push(d)
      }
      gaps.sort((a, b) => a - b)
      const medPitch = gaps.length ? gaps[Math.floor(gaps.length / 2)]! : 18
      let buf = ''
      let prev: (typeof lines)[number] | undefined
      const flush = () => {
        const t = buf.trim()
        if (t) paras.push(t)
        buf = ''
      }
      for (const l of lines) {
        const dy = prev ? l.baseline - prev.baseline : 0
        const newPara =
          !prev ||
          dy > medPitch * 1.45 ||
          PDF_PARA_START.test(l.text) ||
          (prev && /[。！？；：:]$/.test(prev.text)) ||
          (prev && Math.abs(l.size - prev.size) >= 1.5) ||
          buf.length >= 320
        if (newPara && buf) flush()
        buf = buf ? `${buf}${/[A-Za-z0-9]$/.test(buf) && /^[A-Za-z0-9]/.test(l.text) ? ' ' : ''}${l.text}` : l.text
        prev = l
      }
      flush()
    }
    return paras.join('\n\n')
  }
  const raw = await fs.readFile(filePath, 'utf8')
  if (ext === '.html' || ext === '.htm') return htmlText(raw)
  return raw
}

/** 把多份规范/模板文件合并成一份 UTF-8 文本写到 `outPath`，保留各自文件名标题，避免多份规范互相覆盖。 */
export async function combineFormatSpecs(
  e: Engine,
  outPath: string,
  files: readonly { path: string; name: string; label: string }[],
): Promise<{ path: string; name: string }> {
  const parts: string[] = []
  for (const f of files) {
    const body = (await extractSpecFileText(e, f.path)).trim()
    if (body) parts.push(`=== ${f.label}：《${f.name}》 ===\n\n${body}`)
  }
  await fs.mkdir(outPath.replace(/[\\/][^\\/]+$/, ''), { recursive: true })
  await fs.writeFile(outPath, `${parts.join('\n\n')}\n`, 'utf8')
  return { path: outPath, name: files.map((f) => f.name).join(' + ') }
}
