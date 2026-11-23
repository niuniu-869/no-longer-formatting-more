/**
 * 让排版员上网/本地检索学校或期刊的官方格式规范，整理成可读摘要交给用户确认，确认后才允许进入排版或检查（P20）。
 *
 * 铁律：
 * 1. 搜到的规范在未经用户明确确认前（`confirmed !== true` 且面板/对话未选 `confirm`），绝不静默进 `nlfm_prepare` 开排；
 * 2. 所有条款与来源 URL 必须来自真实检索页面或下载到的官方附件，严禁凭印象编造数值；
 * 3. 按规范化查询词将检索结果缓存到 `~/.dsh/nlfm/search-cache/`，同一所学校/期刊再次检索零 Token 秒回。
 */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import type { Engine } from './engine.ts'
import { combineFormatSpecs } from './inputs.ts'
import type { Ask, SessionState } from './shared.ts'
import type { Work } from './stages.ts'
import type { FanoutTask } from './workflow.ts'

export const SEARCH_ASK_ID = 'confirm-searched-spec'

export interface SearchedSource {
  title: string
  url: string
}

export interface SearchedSpecCandidate {
  query: string
  title: string
  organization: string
  sources: SearchedSource[]
  /** 相对于 `<w.dir>/searched-spec/` 的已下载官方规范附件名（如 `official-spec.pdf` / `official-spec.docx` / `official-spec.doc`）。 */
  downloadedFile?: string
  /** 相对于 `<w.dir>/searched-spec/` 的结构化规范全文（`searched-spec.md`）。 */
  specTextFile: string
  /** 面向用户确认的 5–10 条核心格式摘要。 */
  keyRules: string[]
  notes?: string
  confirmed: boolean
  reusedCache?: boolean
  searchedAt: number
}

interface RawSearchOutput {
  found: boolean
  title: string
  organization: string
  sources: { title: string; url: string }[]
  downloadedFile?: string
  keyRules: string[]
  specMarkdown: string
  notes?: string
  reason?: string
}

interface CachedSearchEntry {
  version: 1
  normalizedQuery: string
  title: string
  organization: string
  sources: SearchedSource[]
  keyRules: string[]
  specMarkdown: string
  notes?: string
  cachedAt: number
}

const SEARCH_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000
const SEARCH_SUBDIR = 'searched-spec'
const CANDIDATE_FILE = 'candidate.json'
const SPEC_MD_FILE = 'searched-spec.md'
const ALLOWED_DL_EXTS = new Set(['.pdf', '.docx', '.doc', '.txt', '.md', '.html', '.htm'])

export function normalizeSearchQuery(q: string): string {
  return q
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/[《》「」『』【】]/g, '')
    .toLowerCase()
}

function searchCacheFileOf(cacheRoot: string, query: string): string {
  const norm = normalizeSearchQuery(query)
  const sha = createHash('sha256').update(`search-v1:${norm}`).digest('hex')
  return join(cacheRoot, `${sha}.json`)
}

export function buildSearchedSpecAsk(c: SearchedSpecCandidate): Ask {
  const srcText = c.sources
    .slice(0, 3)
    .map((s) => `${s.title}（${s.url}）`)
    .join('；')
  const rulesText = c.keyRules.slice(0, 8).join('；')
  const parts = [
    c.organization ? `发布单位：${c.organization}` : '',
    srcText ? `来源：${srcText}` : '',
    rulesText ? `核心要求：${rulesText}` : '',
    c.notes ? `说明：${c.notes}` : '',
    '请核对年份与适用范围；确认无误后点下方「确认用这份规范排」或在对话里回复“确认”。',
  ].filter(Boolean)
  return {
    id: SEARCH_ASK_ID,
    title: `确认采用搜到的「${c.title}」格式规范？`,
    detail: parts.join('。'),
    options: [
      { id: 'confirm', label: '确认用这份规范排' },
      { id: 'upload', label: '不对，我自己上传格式文件' },
    ],
    ...(c.confirmed ? { chosen: 'confirm' } : {}),
  }
}

export async function loadSearchedCandidate(sessionDir: string): Promise<SearchedSpecCandidate | undefined> {
  try {
    const raw = await readFile(join(sessionDir, SEARCH_SUBDIR, CANDIDATE_FILE), 'utf8')
    const parsed = JSON.parse(raw) as SearchedSpecCandidate
    if (!parsed || typeof parsed.title !== 'string' || typeof parsed.specTextFile !== 'string') return undefined
    return parsed
  } catch {
    return undefined
  }
}

export async function markSearchedCandidateConfirmed(sessionDir: string, confirmed: boolean): Promise<SearchedSpecCandidate | undefined> {
  const cur = await loadSearchedCandidate(sessionDir)
  if (!cur) return undefined
  const next: SearchedSpecCandidate = { ...cur, confirmed }
  await writeFile(join(sessionDir, SEARCH_SUBDIR, CANDIDATE_FILE), `${JSON.stringify(next, null, 2)}\n`, 'utf8').catch(() => undefined)
  return next
}

/**
 * 读取当前会话的已搜索规范状态：
 * - `none`：本会话没有搜过规范；
 * - `pending`：已搜出候选规范，正在等用户确认（硬门禁拦截 `nlfm_prepare`）；
 * - `rejected`：用户明确选了“不对，我自己上传格式文件”；
 * - `confirmed`：用户已在面板或对话确认，返回可直接传给 `prepare` / `draftFormat` 的规范文件路径与名称。
 */
export async function resolveSearchedSpecForPrepare(
  e: Engine,
  sessionDir: string,
  state: SessionState,
): Promise<{
  status: 'none' | 'pending' | 'rejected' | 'confirmed'
  candidate?: SearchedSpecCandidate
  spec?: string
  specName?: string
  sample?: string
  sampleName?: string
  sameAllowed?: boolean
}> {
  const candidate = await loadSearchedCandidate(sessionDir)
  if (!candidate) return { status: 'none' }
  const ask = state.asks.find((a) => a.id === SEARCH_ASK_ID)
  if (ask?.chosen === 'upload') return { status: 'rejected', candidate }
  const isConfirmed = candidate.confirmed === true || ask?.chosen === 'confirm'
  if (!isConfirmed) return { status: 'pending', candidate }

  if (!candidate.confirmed) {
    await markSearchedCandidateConfirmed(sessionDir, true)
  }

  const baseDir = join(sessionDir, SEARCH_SUBDIR)
  const mdPath = join(baseDir, basename(candidate.specTextFile))
  const dlName = candidate.downloadedFile ? basename(candidate.downloadedFile) : undefined
  const dlPath = dlName ? join(baseDir, dlName) : undefined
  const hasDl = dlPath ? (await stat(dlPath).catch(() => undefined))?.isFile() === true : false

  if (hasDl && dlPath) {
    const ext = extname(dlPath).toLowerCase()
    const combined = await combineFormatSpecs(e, join(baseDir, 'confirmed-combined-spec.txt'), [
      { path: mdPath, name: `${candidate.title}（检索整理条款）`, label: '检索到的官方规范条款' },
      { path: dlPath, name: dlName!, label: '检索下载的官方规范原件' },
    ])
    const canSample = ext === '.pdf' || ext === '.docx' || ext === '.doc'
    return {
      status: 'confirmed',
      candidate,
      spec: combined.path,
      specName: candidate.title,
      ...(canSample ? { sample: dlPath, sampleName: dlName! } : {}),
      sameAllowed: true,
    }
  }

  return {
    status: 'confirmed',
    candidate,
    spec: mdPath,
    specName: candidate.title,
  }
}

function applySearchAskToState(w: Work, candidate: SearchedSpecCandidate): void {
  const cur = w.state.get()
  const ask = buildSearchedSpecAsk(candidate)
  const others = cur.asks.filter((a) => a.id !== SEARCH_ASK_ID)
  w.state.apply({
    op: 'set',
    fields: {
      asks: [ask, ...others],
      error: null,
    },
  })
}

const SEARCH_PROMPT_PREFIX = [
  '任务：检索目标高校学位论文或学术期刊的最新官方格式规范（撰写规范 / 排版要求 / 投稿体例），提取真实可核查的格式条款与官方来源链接，供用户确认后用于排版。',
  '硬约束：',
  '1. 优先使用 `web_search` 搜索目标学校研究生院/教务处（`.edu.cn`）或期刊官网发布的学位论文撰写规范、投稿体例，再用 `web_fetch` 抓取最权威页面的完整正文。',
  '2. 若当前环境 `web_search` 不可用或报错，可改用 `bash`（如 `curl -sL --max-time 15` 访问公开搜索页或高校官网页面，配合 `python3` 解析 HTML/文本）；若官方页面上直接提供了公开可下载的规范附件（`.pdf` / `.docx` / `.doc`），可用 `curl -fL --max-time 20` 下载到指定目录（文件名只用安全英文短名如 `official-spec.docx` 或 `official-spec.pdf`），并在 `downloadedFile` 填该文件名。',
  '3. 绝对禁止凭印象编造任何字号、行距、页边距数值或虚构 URL！`sources` 里的每条 URL 都必须是本次真实检索到的有效 http/https 链接；页面里写了哪些条款就如实抄录进 `specMarkdown`（保留原有章节号、字号、字体、行距、页边距、标题层级、图表题注、页眉页码、参考文献体例等细则），没写的不要猜。',
  '4. 检索到权威规范后立即调用 `structured_output` 提交，工具调用不超过 6 次，不要浏览本地项目仓库。',
].join('\n')

export async function searchFormatSpec(
  w: Work,
  options: {
    query: string
    refresh?: boolean
    searchCacheDir?: string
    runWithWebTools?: <T>(fn: () => Promise<T>) => Promise<T>
  },
): Promise<{
  found: boolean
  awaitingConfirmation: boolean
  reusedCache?: boolean
  title?: string
  organization?: string
  sources?: SearchedSource[]
  keyRules?: string[]
  notes?: string
  askId?: string
  message: string
}> {
  const query = options.query.trim()
  if (query.length < 2) {
    throw new Error('请提供要搜索的目标高校或期刊名称（至少2个字）')
  }

  const outDir = join(w.dir, SEARCH_SUBDIR)
  await mkdir(outDir, { recursive: true })

  // 1. 先查跨会话本地检索缓存（避免同一学校/期刊重复联网与消耗 Token）
  const cacheFile = options.searchCacheDir ? searchCacheFileOf(options.searchCacheDir, query) : undefined
  if (cacheFile && !options.refresh) {
    try {
      const cached = JSON.parse(await readFile(cacheFile, 'utf8')) as CachedSearchEntry
      if (
        cached?.version === 1 &&
        cached.title &&
        cached.specMarkdown?.trim().length >= 60 &&
        Array.isArray(cached.sources) &&
        cached.sources.length > 0 &&
        Date.now() - cached.cachedAt < SEARCH_CACHE_TTL_MS
      ) {
        await writeFile(join(outDir, SPEC_MD_FILE), `${cached.specMarkdown.trim()}\n`, 'utf8')
        const candidate: SearchedSpecCandidate = {
          query,
          title: cached.title,
          organization: cached.organization,
          sources: cached.sources,
          specTextFile: SPEC_MD_FILE,
          keyRules: cached.keyRules,
          ...(cached.notes ? { notes: cached.notes } : {}),
          confirmed: false,
          reusedCache: true,
          searchedAt: Date.now(),
        }
        await writeFile(join(outDir, CANDIDATE_FILE), `${JSON.stringify(candidate, null, 2)}\n`, 'utf8')
        applySearchAskToState(w, candidate)
        return {
          found: true,
          awaitingConfirmation: true,
          reusedCache: true,
          title: candidate.title,
          organization: candidate.organization,
          sources: candidate.sources,
          keyRules: candidate.keyRules,
          ...(candidate.notes ? { notes: candidate.notes } : {}),
          askId: SEARCH_ASK_ID,
          message: '已找到格式规范并生成确认项：请把规范名称、来源链接和核心格式要求列给用户确认；在用户确认前严禁调用 nlfm_prepare 或 nlfm_loop。',
        }
      }
    } catch { /* 未命中缓存，继续实时检索 */ }
  }

  // 2. 派发单个联网检索子 agent（预算 95 秒）
  const task: FanoutTask = {
    id: 'search-spec',
    label: `检索规范·${query.slice(0, 18)}`,
    prompt: [
      SEARCH_PROMPT_PREFIX,
      '',
      `附件保存目录（如需下载官方规范附件）：${resolve(outDir)}`,
      `用户要找的格式规范：「${query}」`,
    ].join('\n'),
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        found: { type: 'boolean' },
        title: { type: 'string' },
        organization: { type: 'string' },
        sources: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string' },
              url: { type: 'string' },
            },
            required: ['title', 'url'],
          },
        },
        downloadedFile: { type: 'string' },
        keyRules: { type: 'array', items: { type: 'string' } },
        specMarkdown: { type: 'string' },
        notes: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['found', 'title', 'organization', 'sources', 'keyRules', 'specMarkdown'],
    },
  }

  const execFanout = () => w.fanout.run('format', [task], undefined, { budgetMs: 95_000 })
  const fan = options.runWithWebTools ? await options.runWithWebTools(execFanout) : await execFanout()
  const raw = fan.results[0] as RawSearchOutput | null | undefined

  if (!raw || !raw.found || !raw.specMarkdown || raw.specMarkdown.trim().length < 40) {
    const why = raw?.reason?.trim() || (fan.stopReason === 'timeout' ? '联网检索超时' : '未能从公开网页找到足够具体的官方格式条款')
    return {
      found: false,
      awaitingConfirmation: false,
      message: `没能自动搜到「${query}」的完整官方格式规范（${why}）。请让用户直接上传学校或期刊的格式规范文件（支持docx、doc、pdf、txt、md、html）或一篇已通过的范文。`,
    }
  }

  const validSources = (raw.sources ?? [])
    .filter((s) => typeof s?.url === 'string' && /^https?:\/\/\S+/i.test(s.url.trim()))
    .map((s) => ({ title: (s.title || s.url).trim(), url: s.url.trim() }))

  if (!validSources.length) {
    return {
      found: false,
      awaitingConfirmation: false,
      message: `检索「${query}」时未取得可核查的来源链接，为免用错规范，请让用户上传学校或期刊的官方格式规范文件（docx、doc、pdf、txt、md、html）。`,
    }
  }

  let safeDlFile: string | undefined
  if (raw.downloadedFile?.trim()) {
    const base = basename(raw.downloadedFile.trim())
    const ext = extname(base).toLowerCase()
    const candidatePath = join(outDir, base)
    if (ALLOWED_DL_EXTS.has(ext) && (await stat(candidatePath).catch(() => undefined))?.isFile()) {
      safeDlFile = base
    }
  }

  const headerLines = [
    `# ${raw.title.trim()}`,
    raw.organization?.trim() ? `发布单位：${raw.organization.trim()}` : '',
    `来源链接：${validSources.map((s) => `${s.title} (${s.url})`).join('；')}`,
    raw.notes?.trim() ? `适用说明：${raw.notes.trim()}` : '',
    '',
    raw.specMarkdown.trim(),
  ].filter((x, idx) => idx === 4 || Boolean(x))
  const fullSpecMarkdown = `${headerLines.join('\n')}\n`
  await writeFile(join(outDir, SPEC_MD_FILE), fullSpecMarkdown, 'utf8')

  const keyRules = (raw.keyRules ?? []).map((r) => r.trim()).filter(Boolean).slice(0, 10)
  const candidate: SearchedSpecCandidate = {
    query,
    title: raw.title.trim(),
    organization: (raw.organization ?? '').trim(),
    sources: validSources,
    ...(safeDlFile ? { downloadedFile: safeDlFile } : {}),
    specTextFile: SPEC_MD_FILE,
    keyRules,
    ...(raw.notes?.trim() ? { notes: raw.notes.trim() } : {}),
    confirmed: false,
    searchedAt: Date.now(),
  }
  await writeFile(join(outDir, CANDIDATE_FILE), `${JSON.stringify(candidate, null, 2)}\n`, 'utf8')

  if (cacheFile && !safeDlFile) {
    const entry: CachedSearchEntry = {
      version: 1,
      normalizedQuery: normalizeSearchQuery(query),
      title: candidate.title,
      organization: candidate.organization,
      sources: candidate.sources,
      keyRules: candidate.keyRules,
      specMarkdown: fullSpecMarkdown,
      ...(candidate.notes ? { notes: candidate.notes } : {}),
      cachedAt: Date.now(),
    }
    await mkdir(join(cacheFile, '..'), { recursive: true }).catch(() => undefined)
    await writeFile(cacheFile, `${JSON.stringify(entry, null, 2)}\n`, { mode: 0o600 }).catch(() => undefined)
  }

  applySearchAskToState(w, candidate)
  return {
    found: true,
    awaitingConfirmation: true,
    title: candidate.title,
    organization: candidate.organization,
    sources: candidate.sources,
    keyRules: candidate.keyRules,
    ...(candidate.notes ? { notes: candidate.notes } : {}),
    askId: SEARCH_ASK_ID,
    message: '已搜到格式规范并在右侧面板生成确认卡片：请把规范名称、发布单位、来源链接和核心格式要求列给用户确认；用户确认前严禁调用 nlfm_prepare 或 nlfm_loop。',
  }
}

/** 供测试或离线导入直接写入一份待确认的候选规范。 */
export async function seedSearchedSpecCandidate(
  w: Work,
  input: {
    query: string
    title: string
    organization: string
    sources: SearchedSource[]
    keyRules: string[]
    specMarkdown: string
    notes?: string
    downloadedSourcePath?: string
  },
): Promise<SearchedSpecCandidate> {
  const outDir = join(w.dir, SEARCH_SUBDIR)
  await mkdir(outDir, { recursive: true })
  await writeFile(join(outDir, SPEC_MD_FILE), `${input.specMarkdown.trim()}\n`, 'utf8')
  let downloadedFile: string | undefined
  if (input.downloadedSourcePath) {
    downloadedFile = basename(input.downloadedSourcePath)
    await copyFile(input.downloadedSourcePath, join(outDir, downloadedFile))
  }
  const candidate: SearchedSpecCandidate = {
    query: input.query,
    title: input.title,
    organization: input.organization,
    sources: input.sources,
    ...(downloadedFile ? { downloadedFile } : {}),
    specTextFile: SPEC_MD_FILE,
    keyRules: input.keyRules,
    ...(input.notes ? { notes: input.notes } : {}),
    confirmed: false,
    searchedAt: Date.now(),
  }
  await writeFile(join(outDir, CANDIDATE_FILE), `${JSON.stringify(candidate, null, 2)}\n`, 'utf8')
  applySearchAskToState(w, candidate)
  return candidate
}
