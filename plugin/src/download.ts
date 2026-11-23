/**
 * 会话成品与报告的安全下载：
 * - 严格限制在当前会话自己的 `.nlfm/<session>` 目录内，拒绝 `..`、空字节、跨会话路径和符号链接；
 * - 只允许下载交付给用户的成品与报告（排好的PDF、排好的Word、需要你复核JSON、检查报告JSON、自测JSON、格式清单JSON），不暴露内部中间文件；
 * - 生成带 UTF-8 中文文件名的 Content-Disposition: attachment 响应头。
 */
import { lstat, readFile, realpath } from 'node:fs/promises'
import path from 'node:path'

const SAFE_SESSION = /^[A-Za-z0-9_-]{1,120}$/

const MIME_BY_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
}

/** 允许下载的内部固定文件名 → 下载给用户时的后缀。 */
const INTERNAL_SUFFIX: Record<string, { suffix: string; ext: string }> = {
  'out.pdf': { suffix: '（排好的）.pdf', ext: '.pdf' },
  'out.docx': { suffix: '（排好的）.docx', ext: '.docx' },
  'honest.json': { suffix: '（需要你复核）.json', ext: '.json' },
  'check.json': { suffix: '（检查报告）.json', ext: '.json' },
  'selftest.json': { suffix: '（自测）.json', ext: '.json' },
  'format.json': { suffix: '（格式清单）.json', ext: '.json' },
}

/** 逻辑别名（面板按钮传 `file=pdf`、`file=word`、`file=honest` 等）。 */
const ALIAS_CANDIDATES: Record<string, readonly { suffix: string; fixedName: string; markdownKind?: 'honest' | 'check' }[]> = {
  pdf: [{ suffix: '（排好的）.pdf', fixedName: 'out.pdf' }],
  word: [{ suffix: '（排好的）.docx', fixedName: 'out.docx' }],
  docx: [{ suffix: '（排好的）.docx', fixedName: 'out.docx' }],
  honest: [{ suffix: '（需要你复核）.json', fixedName: 'honest.json', markdownKind: 'honest' }],
  review: [{ suffix: '（需要你复核）.json', fixedName: 'honest.json', markdownKind: 'honest' }],
  check: [{ suffix: '（检查报告）.json', fixedName: 'check.json', markdownKind: 'check' }],
  selftest: [{ suffix: '（自测）.json', fixedName: 'selftest.json' }],
  format: [{ suffix: '（格式清单）.json', fixedName: 'format.json' }],
}

/** 交付时生成在会话目录里的中文文件名白名单。 */
const DELIVERED_PATTERN = /^[^/\\\0]{1,200}（(?:排好的|需要你复核|检查报告|自测|格式清单)）\.(?:pdf|docx|json|md)$/

function tidyUserText(s: string): string {
  return s
    .replace(/对照表/g, '版面识别记录')
    .replace(/\bw:[A-Za-z]+\b/g, 'Word标记')
    .replace(/\btwips?\b/gi, '间距单位')
    .replace(/([\u4e00-\u9fff])\s+([A-Za-z0-9])/g, '$1$2')
    .replace(/([A-Za-z0-9])\s+([\u4e00-\u9fff])/g, '$1$2')
    .replace(/([\u4e00-\u9fff])\s+(\d)/g, '$1$2')
    .replace(/(\d)\s+([\u4e00-\u9fff])/g, '$1$2')
    .trim()
}

const SOURCE_HUMAN: Record<string, string> = {
  spec: '学校规范',
  template: '学校模板',
  sample: '范文实测',
  user: '你的设置',
  area: '通用惯例',
}

const PART_HUMAN: Record<string, string> = {
  page: '页面和正文',
  'page-body': '页面和正文',
  heading: '各级标题',
  headings: '各级标题',
  figure: '表和图',
  tables: '表和图',
  'tables-figures': '表和图',
  header: '页眉和页码',
  'header-pagenum': '页眉和页码',
  toc: '目录',
  refs: '参考文献',
  references: '参考文献',
  cover: '封面和声明',
  'cover-declaration': '封面和声明',
  abstract: '摘要和关键词',
  'abstract-keywords': '摘要和关键词',
}

const SLOT_HUMAN: Record<string, string> = {
  left: '左侧',
  right: '右侧',
  center: '居中',
  odd: '奇数页',
  even: '偶数页',
  rows: '各栏',
  title: '标题',
  front: '前置部分',
  main: '正文部分',
  body: '正文',
  subtitle: '副标题',
  copyright: '著作权声明',
  ai: '人工智能声明',
}

function humanizePartName(raw: string | undefined): string {
  const s = (raw ?? '').trim()
  if (!s) return '其他'
  const mapped = PART_HUMAN[s.toLowerCase()]
  return tidyUserText(mapped ?? s)
}

function humanizeSlotParens(s: string): string {
  return s.replace(/[（(]\s*([A-Za-z][A-Za-z0-9_-]*)\s*[）)]/g, (whole, key: string) => {
    const zh = SLOT_HUMAN[key.toLowerCase()]
    return zh ? `（${zh}）` : whole
  })
}

export function renderHonestMarkdown(rawJson: string, stem: string): string | undefined {
  let data: {
    pass?: number
    default?: number
    line?: string
    review?: {
      part?: string
      prop?: string
      say?: string
      why?: string
      pages?: number[]
      from?: string
      clause?: string
      quote?: string
    }[]
  }
  try {
    data = JSON.parse(rawJson)
  } catch {
    return undefined
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.review)) return undefined
  const passCount = data.pass ?? 0
  const defCount = data.default ?? 0
  const revCount = data.review.length
  const lines: string[] = [
    `# ${tidyUserText(stem)}·需要你复核的事项`,
    '',
    '## 汇总',
    '',
    `- 按规范或模板核对通过：${passCount}项`,
    `- 规范未单独规定、按通用做法排：${defCount}项`,
    `- 需要你人工复核：${revCount}项`,
    '',
  ]
  if (!revCount) {
    lines.push('当前没有需要额外人工复核的格式项，建议交稿前通览一遍封面、目录和图表跨页版面。', '')
    return lines.join('\n')
  }
  const byPart = new Map<string, NonNullable<typeof data.review>>()
  for (const item of data.review) {
    const p = humanizePartName(item.part)
    const arr = byPart.get(p) ?? []
    arr.push(item)
    byPart.set(p, arr)
  }
  for (const [part, list] of byPart) {
    lines.push(`## ${part}（${list.length}项）`, '')
    list.forEach((it, idx) => {
      const say = tidyUserText(humanizeSlotParens(String(it.say || it.prop || part)))
      const why = tidyUserText(humanizeSlotParens(String(it.why || '需人工核对')))
      const pages = Array.isArray(it.pages) && it.pages.length ? `第${it.pages.join('、')}页` : ''
      const src = it.from ? SOURCE_HUMAN[it.from] ?? '' : ''
      const clause = it.clause ? tidyUserText(it.clause) : ''
      lines.push(`${idx + 1}. **${say}**`)
      lines.push(`   - 说明：${why}`)
      if (pages) lines.push(`   - 页码：${pages}`)
      if (src || clause) lines.push(`   - 依据：${[src, clause].filter(Boolean).join('·')}`)
      if (it.quote) lines.push(`   - 规范原句：「${tidyUserText(it.quote).slice(0, 120)}」`)
    })
    lines.push('')
  }
  return lines.join('\n')
}

export function renderCheckMarkdown(rawJson: string, stem: string, rawHonestJson?: string): string | undefined {
  let data: {
    pages?: number
    summary?: { pass?: number; fail?: number; unmeasured?: number }
    pageIssues?: { part?: string; prop?: string; message?: string; pages?: number[] }[]
    items?: {
      id?: string
      part?: string
      prop?: string
      say?: string
      status?: 'pass' | 'fail' | 'unmeasured'
      target?: unknown
      measured?: unknown
      why?: string
      where?: { page?: number; y?: number }[]
    }[]
  }
  try {
    data = JSON.parse(rawJson)
  } catch {
    return undefined
  }
  if (!data || typeof data !== 'object' || !Array.isArray(data.items)) return undefined
  let honestData: { pass?: number; default?: number } | undefined
  if (rawHonestJson) {
    try {
      const parsed = JSON.parse(rawHonestJson)
      if (parsed && typeof parsed === 'object') honestData = parsed as { pass?: number; default?: number }
    } catch {
      honestData = undefined
    }
  }
  const passCount = data.summary?.pass ?? data.items.filter((x) => x.status === 'pass').length
  const failCount = data.summary?.fail ?? data.items.filter((x) => x.status === 'fail').length
  const unmCount = data.summary?.unmeasured ?? data.items.filter((x) => x.status === 'unmeasured').length
  const passLine =
    honestData && typeof honestData.pass === 'number'
      ? (() => {
          const specPass = Math.min(passCount, Math.max(0, honestData.pass))
          const stdPass = Math.max(0, passCount - specPass)
          return `- 核对通过：${passCount}项（按规范通过${specPass}项，按通用标准核对${stdPass}项）`
        })()
      : `- 核对通过：${passCount}项`
  const lines: string[] = [
    `# ${tidyUserText(stem)}·格式检查报告`,
    '',
    '## 汇总',
    '',
    ...(data.pages ? [`- 检查页数：共${data.pages}页`] : []),
    passLine,
    `- 发现不符：${failCount}项`,
    `- 待人工核对（未自动判定）：${unmCount}项`,
    '',
  ]
  const pageIssues = Array.isArray(data.pageIssues) ? data.pageIssues : []
  if (pageIssues.length) {
    lines.push(`## 页面整体提醒（${pageIssues.length}处）`, '')
    pageIssues.forEach((pi, idx) => {
      const pgs = Array.isArray(pi.pages) && pi.pages.length ? `（第${pi.pages.join('、')}页）` : ''
      lines.push(`${idx + 1}. **${tidyUserText(String(pi.part || '页面'))}·${tidyUserText(String(pi.prop || '检查'))}**：${tidyUserText(String(pi.message || ''))}${pgs}`)
    })
    lines.push('')
  }
  const fails = data.items.filter((x) => x.status === 'fail')
  lines.push(`## 不符合规范的项（${fails.length}项）`, '')
  if (!fails.length) {
    lines.push('自动量测的格式项均符合要求。', '')
  } else {
    const byPart = new Map<string, typeof fails>()
    for (const f of fails) {
      const p = tidyUserText(String(f.part || '其他'))
      const arr = byPart.get(p) ?? []
      arr.push(f)
      byPart.set(p, arr)
    }
    for (const [part, list] of byPart) {
      lines.push(`### ${part}（${list.length}项）`, '')
      list.forEach((f, idx) => {
        const say = tidyUserText(String(f.say || f.prop || part))
        const pgs = Array.isArray(f.where) && f.where.length
          ? [...new Set(f.where.map((w) => w.page).filter((p): p is number => typeof p === 'number'))]
          : []
        lines.push(`${idx + 1}. **${ tidyUserText(String(f.prop || '格式')) }**：要求「${say}」`)
        if (f.measured !== undefined && typeof f.measured !== 'boolean') {
          lines.push(`   - 实测情况：${tidyUserText(String(f.measured))}`)
        }
        if (f.why) lines.push(`   - 原因说明：${tidyUserText(String(f.why))}`)
        if (pgs.length) lines.push(`   - 涉及页码：第${pgs.join('、')}页`)
      })
      lines.push('')
    }
  }
  const unmeasured = data.items.filter((x) => x.status === 'unmeasured')
  if (unmeasured.length) {
    lines.push(`## 需人工复核的项（${unmeasured.length}项）`, '')
    unmeasured.forEach((u, idx) => {
      const say = tidyUserText(String(u.say || u.prop || u.part || '格式项'))
      const why = u.why ? `——${tidyUserText(String(u.why))}` : ''
      lines.push(`${idx + 1}. **${tidyUserText(String(u.part || '其他'))}·${tidyUserText(String(u.prop || '其他'))}**：${say}${why}`)
    })
    lines.push('')
  }
  const passed = data.items.filter((x) => x.status === 'pass')
  if (passed.length) {
    lines.push(`## 已核对通过的项（${passed.length}项）`, '')
    const grouped = new Map<string, string[]>()
    for (const p of passed) {
      const k = tidyUserText(String(p.part || '其他'))
      const arr = grouped.get(k) ?? []
      arr.push(tidyUserText(String(p.say || p.prop || '')))
      grouped.set(k, arr)
    }
    for (const [part, says] of grouped) {
      lines.push(`- **${part}**：${says.join('；')}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

export function cleanStem(paperName?: string): string {
  const base = (paperName ?? '').trim().replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim()
  const safe = base.replace(/[/\\\0<>:"|?*\x00-\x1f]/g, '_').slice(0, 120)
  return safe || '论文'
}

/** RFC 5987 下载头：ASCII 兜底 + UTF-8 原名。 */
export function contentDisposition(downloadName: string): string {
  const clean = downloadName.replace(/[\r\n"/\\\0]/g, '_').trim() || 'download'
  const ext = path.extname(clean)
  const asciiStem = clean.slice(0, clean.length - ext.length).replace(/[^\x20-\x7e]/g, '_').replace(/^[_\s]+|[_\s]+$/g, '') || 'document'
  const ascii = `${asciiStem}${ext.replace(/[^\x20-\x7e]/g, '')}`
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`
}

/**
 * 从路径或文件名提取会话内的单层文件名：
 * - 允许单层文件名（`out.pdf`、`xxx（排好的）.pdf`）；
 * - 允许 `.nlfm/<sessionId>/<file>` 或 `/.../cwd/.nlfm/<sessionId>/<file>`，但 `<sessionId>` 必须与当前会话一致；
 * - 任何含 `..`、空字节、别的会话目录或子目录的写法一律拒绝。
 */
export function extractSessionFileName(raw: string, sessionId: string): { ok: true; name: string } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'string') return { ok: false, error: '缺少文件名' }
  if (raw.includes('\0')) return { ok: false, error: '文件名非法' }
  const norm = raw.replace(/\\/g, '/').trim()
  const segs = norm.split('/').filter(Boolean)
  if (!segs.length || segs.includes('..') || segs.includes('.')) {
    return { ok: false, error: '路径超出本会话交付目录' }
  }
  const nlfmIdx = segs.lastIndexOf('.nlfm')
  if (nlfmIdx >= 0) {
    const owner = segs[nlfmIdx + 1]
    const rest = segs.slice(nlfmIdx + 2)
    if (owner !== sessionId || rest.length !== 1) {
      return { ok: false, error: '只能下载当前会话自己的交付文件' }
    }
    return { ok: true, name: rest[0]! }
  }
  if (segs.length !== 1) {
    return { ok: false, error: '只能下载会话根目录下的交付文件' }
  }
  return { ok: true, name: segs[0]! }
}

export function isAllowedDeliverableName(name: string): boolean {
  return Object.hasOwn(INTERNAL_SUFFIX, name) || DELIVERED_PATTERN.test(name)
}

async function safeRegularFile(rootDir: string, fileName: string): Promise<string | undefined> {
  const root = path.resolve(rootDir)
  const target = path.resolve(root, fileName)
  if (path.dirname(target) !== root || !target.startsWith(`${root}${path.sep}`)) return undefined
  const st = await lstat(target).catch(() => undefined)
  if (!st || !st.isFile() || st.isSymbolicLink()) return undefined
  const [realRoot, realTarget] = await Promise.all([
    realpath(root).catch(() => undefined),
    realpath(target).catch(() => undefined),
  ])
  if (!realRoot || !realTarget) return undefined
  if (path.dirname(realTarget) !== realRoot || !realTarget.startsWith(`${realRoot}${path.sep}`)) return undefined
  return realTarget
}

export async function resolveSessionDownload(opts: {
  sessionDir: string | undefined
  sessionId: string
  file?: string
  index?: number
  paperName?: string
  delivered?: readonly string[]
  format?: string
}): Promise<
  | { ok: true; filePath: string; downloadName: string; contentType: string; body?: string }
  | { ok: false; status: number; error: string }
> {
  const { sessionDir, sessionId, paperName, delivered } = opts
  const wantJson = opts.format?.toLowerCase() === 'json'
  if (!SAFE_SESSION.test(sessionId)) return { ok: false, status: 400, error: '会话标识不合法' }
  if (!sessionDir) return { ok: false, status: 404, error: '当前会话还没有生成可下载的文件' }

  const stem = cleanStem(paperName)
  const candidates: { diskName: string; downloadName: string; markdownKind?: 'honest' | 'check' }[] = []

  const detectMarkdownKind = (name: string): 'honest' | 'check' | undefined => {
    if (name === 'honest.json' || /（需要你复核）\.json$/i.test(name)) return 'honest'
    if (name === 'check.json' || /（检查报告）\.json$/i.test(name)) return 'check'
    return undefined
  }

  if (opts.index !== undefined && Number.isInteger(opts.index) && opts.index >= 0) {
    const picked = delivered?.[opts.index]
    if (!picked) return { ok: false, status: 404, error: '没有找到对应的交付文件' }
    const ex = extractSessionFileName(picked, sessionId)
    if (!ex.ok) return { ok: false, status: 403, error: ex.error }
    if (!isAllowedDeliverableName(ex.name)) return { ok: false, status: 403, error: '该文件不在可下载交付物范围内' }
    const internal = INTERNAL_SUFFIX[ex.name]
    const mdKind = !wantJson ? detectMarkdownKind(ex.name) : undefined
    candidates.push({
      diskName: ex.name,
      downloadName: internal ? `${stem}${internal.suffix}` : ex.name,
      ...(mdKind ? { markdownKind: mdKind } : {}),
    })
  } else {
    const raw = (opts.file ?? '').trim()
    if (!raw) return { ok: false, status: 400, error: '缺少要下载的文件参数' }
    const alias = ALIAS_CANDIDATES[raw.toLowerCase()]
    if (alias) {
      for (const a of alias) {
        const mdKind = !wantJson ? a.markdownKind : undefined
        if (mdKind) {
          const mdName = `${stem}${mdKind === 'honest' ? '（需要你复核）.md' : '（检查报告）.md'}`
          candidates.push({ diskName: mdName, downloadName: mdName })
        }
        const deliveredName = `${stem}${a.suffix}`
        candidates.push({ diskName: deliveredName, downloadName: deliveredName, ...(mdKind ? { markdownKind: mdKind } : {}) })
        candidates.push({ diskName: a.fixedName, downloadName: deliveredName, ...(mdKind ? { markdownKind: mdKind } : {}) })
      }
    } else {
      const ex = extractSessionFileName(raw, sessionId)
      if (!ex.ok) return { ok: false, status: 403, error: ex.error }
      if (!isAllowedDeliverableName(ex.name)) return { ok: false, status: 403, error: '只能下载本会话的成品PDF、Word或检查复核报告' }
      const internal = INTERNAL_SUFFIX[ex.name]
      candidates.push({ diskName: ex.name, downloadName: internal ? `${stem}${internal.suffix}` : ex.name })
    }
  }

  for (const c of candidates) {
    const hit = await safeRegularFile(sessionDir, c.diskName)
    if (!hit) continue
    if (c.markdownKind) {
      const rawText = await readFile(hit, 'utf8').catch(() => undefined)
      let md: string | undefined
      if (rawText) {
        if (c.markdownKind === 'honest') {
          md = renderHonestMarkdown(rawText, stem)
        } else {
          const honestFile = await safeRegularFile(sessionDir, 'honest.json')
          const rawHonest = honestFile ? await readFile(honestFile, 'utf8').catch(() => undefined) : undefined
          md = renderCheckMarkdown(rawText, stem, rawHonest)
        }
      }
      if (md !== undefined) {
        const mdDownloadName = c.downloadName.replace(/\.json$/i, '.md')
        return { ok: true, filePath: hit, downloadName: mdDownloadName, contentType: MIME_BY_EXT['.md']!, body: md }
      }
    }
    const ext = path.extname(c.diskName).toLowerCase()
    const contentType = MIME_BY_EXT[ext]
    if (!contentType) continue
    return { ok: true, filePath: hit, downloadName: c.downloadName, contentType }
  }
  return { ok: false, status: 404, error: '文件还没生成，请等这一步跑完再试' }
}
