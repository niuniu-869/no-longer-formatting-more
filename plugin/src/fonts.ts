/**
 * 本机字体自动发现、缓存与子 agent 全盘寻字兜底：
 * - 缓存位于 `<DSH_HOME || ~/.dsh>/nlfm-fonts-cache.json`（权限 0o600），只存经二进制校验有效的字体文件绝对路径；
 * - 未显式设 NLFM_FONTS 时先扫系统目录、缓存与当前工作区，若核心5字体（宋体、黑体、楷体、仿宋、Times New Roman）缺失或仅有开源兼容替代，
 *   且当前会话有 fanout，则派发 1 个限时 60 秒的只读 `find-fonts` 子 agent 寻字，返回路径全部经 inspectFontFile 验真后写回缓存；
 * - 物化到 `<w.dir>/auto-fonts`，赋给 `w.fonts`，并把兼容替代或缺失情况转成清晰的提醒告知用户。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { Engine } from './engine.ts'
import type { Fanout } from './fanout.ts'
import type { FanoutTask } from './workflow.ts'

export const FONTS_STATUS_FILE = 'fonts-status.json'

export interface FontsCacheRecord {
  files: string[]
  updatedAt: string
}

export interface SessionFontsResult {
  dir: string
  autoDiscovered: boolean
  agentFound: string[]
  substitutes: string[]
  missing: string[]
  warnings: string[]
}

export interface EnsureSessionFontsOptions {
  cachePath?: string
  systemDirs?: string[]
  extraDirs?: string[]
  useFcList?: boolean
}

export function fontsCachePath(custom?: string): string {
  if (custom) return custom
  if (process.env.NLFM_FONTS_CACHE) return process.env.NLFM_FONTS_CACHE
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(dshHome, 'nlfm-fonts-cache.json')
}

export function readFontsCache(customPath?: string): string[] {
  const file = fontsCachePath(customPath)
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { files?: unknown }
    if (!Array.isArray(raw?.files)) return []
    const out: string[] = []
    const seen = new Set<string>()
    for (const item of raw.files) {
      if (typeof item !== 'string' || !item.trim()) continue
      const resolved = path.resolve(item)
      if (seen.has(resolved)) continue
      if (fs.existsSync(resolved)) {
        seen.add(resolved)
        out.push(resolved)
      }
    }
    return out
  } catch {
    return []
  }
}

export function writeFontsCache(files: readonly string[], customPath?: string): void {
  const file = fontsCachePath(customPath)
  const unique: string[] = []
  const seen = new Set<string>()
  for (const f of files) {
    if (typeof f !== 'string' || !f.trim()) continue
    const resolved = path.resolve(f)
    if (seen.has(resolved) || !fs.existsSync(resolved)) continue
    seen.add(resolved)
    unique.push(resolved)
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const payload: FontsCacheRecord = { files: unique, updatedAt: new Date().toISOString() }
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 })
    fs.chmodSync(file, 0o600)
  } catch {
    /* 沙箱或只读环境写缓存失败不影响当次排版 */
  }
}

const FIND_FONTS_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  properties: {
    files: { type: 'array', items: { type: 'string' } },
    note: { type: 'string' },
  },
  required: ['files'],
}

function buildFindFontsPrompt(missingSlots: readonly string[], substituteSlots: readonly string[]): string {
  const home = os.homedir()
  const roots = new Set<string>([home])
  let cur = path.resolve(process.cwd())
  for (let i = 0; i < 4; i += 1) {
    const up = path.dirname(cur)
    if (!up || up === cur || up === path.parse(up).root) break
    cur = up
  }
  if (cur && cur !== path.parse(cur).root) roots.add(cur)
  const rootArgs = [...roots].map((r) => `"${r}"`).join(' ')
  const targets = [...new Set([...missingSlots, ...substituteSlots])]
  return [
    '只读寻字任务：在本机查找论文排版所需的真实字库文件（.ttf / .ttc / .otf），严禁修改、移动、复制或删除任何文件！',
    `当前需要补齐或替换为精确传统字库的字体：${targets.join('、')}（常见文件名如 SimSun.ttc、simsun.ttc、SimHei.ttf、KaiTi.ttf、simkai.ttf、FangSong.ttf、simfang.ttf、TimesNewRoman.ttf、times.ttf、STIXTwoMath-Regular.otf、Songti.ttc、STHeiti.ttc、Kaiti.ttc 等）。`,
    '做法（最多执行 2–3 条只读命令，总耗时控制在 20 秒内）：',
    `1. 用一条 find 命令在常见目录（${rootArgs}、/opt、/usr/share/fonts、/mnt/c/Windows/Fonts、/Library/Fonts）搜索 .ttf / .ttc / .otf 文件（跳过 node_modules、.git、.cache、.nlfm 等目录，限制层数避免卡住）：`,
    `   find ${rootArgs} /opt /mnt/c/Windows/Fonts /Library/Fonts -maxdepth 6 \\( -name node_modules -o -name .git -o -name .cache -o -name .nlfm \\) -prune -o -type f \\( -iname '*simsun*' -o -iname '*song*' -o -iname '*simhei*' -o -iname '*hei*' -o -iname '*kaiti*' -o -iname '*simkai*' -o -iname '*fang*' -o -iname '*times*' -o -iname '*arial*' -o -iname '*cour*' -o -iname '*stix*' \\) -print 2>/dev/null | head -n 120`,
    '2. 挑出真实存在的字体文件绝对路径放进 files 数组，立即调用 structured_output 提交 { "files": [...] }，不要做任何其他事。如果没找到就提交 { "files": [] }。',
  ].join('\n')
}

function summarizeFontDiagnostics(
  e: Engine,
  details: Record<string, { exact: boolean; sourceFamily: string }>,
  missingCore: readonly string[],
): { substitutes: string[]; warnings: string[] } {
  const substitutes: string[] = []
  const coreSubs: string[] = []
  for (const slot of e.FONT_SLOTS) {
    const d = details[slot]
    if (d && !d.exact) {
      substitutes.push(`${slot}（${d.sourceFamily}）`)
      if ((e.CORE_FONTS as readonly string[]).includes(slot)) {
        coreSubs.push(`${slot}→${d.sourceFamily}`)
      }
    }
  }
  const warnings: string[] = []
  if (coreSubs.length) {
    warnings.push(`本机未找到传统字库，已自动使用开源兼容字库排版（${coreSubs.join('、')}），字形与字宽可能与Windows略有差异`)
  }
  if (missingCore.length) {
    warnings.push(`本机未找到「${missingCore.join('、')}」字库，涉及该字体的文字将按已有后备字体排版`)
  }
  return { substitutes, warnings }
}

/** 同步快速兜底（供 fontsDir(explicit?) 在未预先调用 ensureSessionFonts 时使用）。 */
export function resolveFontsDirSync(e: Engine, explicit?: string, customCachePath?: string): string {
  const raw = explicit || process.env.NLFM_FONTS || ''
  if (raw) {
    if (path.basename(raw) === 'auto-fonts' && fs.existsSync(raw)) return raw
    const direct = e.fontTableFromDir(raw)
    if (e.CORE_FONTS.every((k) => Boolean(direct[k])) && Boolean(direct['STIX Two Math'])) return raw
    const cached = readFontsCache(customCachePath)
    const discovered = e.discoverLocalFonts({ explicitDir: raw, extraFiles: cached })
    const allDirect = Object.keys(discovered.table).every((k) => direct[k]?.regular === discovered.table[k]?.regular)
    if (allDirect && Object.keys(direct).length > 0) return raw
    const hash = createHash('sha1').update(path.resolve(raw)).digest('hex').slice(0, 10)
    const target = path.join(os.tmpdir(), `nlfm-explicit-fonts-${process.getuid?.() ?? 0}-${hash}`)
    return e.stageFontDir({ ...discovered.table, ...direct }, target)
  }

  const cached = readFontsCache(customCachePath)
  const discovered = e.discoverLocalFonts({ explicitDir: '', extraFiles: cached, extraDirs: [process.cwd()] })
  const hasAny = Object.keys(discovered.table).length > 0
  if (!hasAny) {
    throw new Error('本机没有找到可用的中英文字体：请安装常见字库（宋体、黑体、Times New Roman 等）或设环境变量 NLFM_FONTS')
  }
  const sysDir = path.join(os.tmpdir(), `nlfm-system-fonts-${process.getuid?.() ?? 0}`)
  return e.stageFontDir(discovered.table, sysDir)
}

/**
 * 异步准备当前会话的字体目录：
 * - 若显式指定了 w.fonts 或 NLFM_FONTS，优先使用该目录并用本机已装字体补齐缺失槽位（如 STIX Two Math）；
 * - 若均未指定，先扫描本机标准目录 + 缓存 + 当前工作目录；核心5字体仍缺或仅有兼容替代时，自动派 1 个只读子 agent 全盘寻字、校验并写缓存。
 */
export async function ensureSessionFonts(
  e: Engine,
  w: { dir: string; fonts?: string; fanout?: Fanout },
  opts?: EnsureSessionFontsOptions,
): Promise<SessionFontsResult> {
  const autoDir = path.join(w.dir, 'auto-fonts')
  const statusFile = path.join(w.dir, FONTS_STATUS_FILE)

  // 同一会话内前面阶段（如 prepare）已经跑过 ensureSessionFonts 时直接复用，避免在 loop 中重复扫描或重派子 agent
  if (w.fonts && path.resolve(w.fonts) === path.resolve(autoDir) && fs.existsSync(autoDir) && fs.existsSync(statusFile)) {
    try {
      const saved = JSON.parse(await fsp.readFile(statusFile, 'utf8')) as SessionFontsResult
      if (saved?.dir && fs.existsSync(saved.dir)) {
        w.fonts = saved.dir
        return saved
      }
    } catch {
      /* 状态文件损坏时重新扫描 */
    }
  }

  const cachedFiles = readFontsCache(opts?.cachePath)
  const rawExplicit =
    (w.fonts && path.resolve(w.fonts) !== path.resolve(autoDir) ? w.fonts : '') ||
    process.env.NLFM_FONTS ||
    ''

  if (rawExplicit) {
    const direct = e.fontTableFromDir(rawExplicit)
    const allReadyInDirect = e.CORE_FONTS.every((k) => Boolean(direct[k])) && Boolean(direct['STIX Two Math'])
    if (allReadyInDirect) {
      w.fonts = rawExplicit
      const res: SessionFontsResult = {
        dir: rawExplicit,
        autoDiscovered: false,
        agentFound: [],
        substitutes: [],
        missing: [],
        warnings: [],
      }
      await fsp.mkdir(w.dir, { recursive: true })
      await fsp.writeFile(statusFile, `${JSON.stringify(res, null, 2)}\n`)
      return res
    }

    const discovered = e.discoverLocalFonts({
      explicitDir: rawExplicit,
      extraFiles: cachedFiles,
      ...(opts?.systemDirs !== undefined ? { systemDirs: opts.systemDirs } : {}),
      ...(opts?.useFcList !== undefined ? { useFcList: opts.useFcList } : {}),
    })
    const mergedTable = { ...discovered.table, ...direct }
    const sameAsDirect =
      Object.keys(mergedTable).length > 0 &&
      Object.keys(mergedTable).every((k) => direct[k]?.regular === mergedTable[k]?.regular)
    const finalDir = sameAsDirect ? rawExplicit : e.stageFontDir(mergedTable, autoDir)
    w.fonts = finalDir
    const missing = e.CORE_FONTS.filter((k) => !mergedTable[k])
    const { substitutes, warnings } = summarizeFontDiagnostics(e, discovered.details, missing)
    const res: SessionFontsResult = {
      dir: finalDir,
      autoDiscovered: false,
      agentFound: [],
      substitutes,
      missing,
      warnings,
    }
    await fsp.mkdir(w.dir, { recursive: true })
    await fsp.writeFile(statusFile, `${JSON.stringify(res, null, 2)}\n`)
    return res
  }

  // 未显式指定字体目录：自动扫描 + 必要时派发 find-fonts 子 agent 寻字兜底
  const extraDirs = opts?.extraDirs ?? [process.cwd()]
  let discovered = e.discoverLocalFonts({
    explicitDir: '',
    extraFiles: cachedFiles,
    extraDirs,
    ...(opts?.systemDirs !== undefined ? { systemDirs: opts.systemDirs } : {}),
    ...(opts?.useFcList !== undefined ? { useFcList: opts.useFcList } : {}),
  })

  const nonExactCores = e.CORE_FONTS.filter((slot) => discovered.details[slot] && !discovered.details[slot]!.exact)
  const agentFound: string[] = []

  if ((discovered.missingCore.length > 0 || nonExactCores.length > 0) && w.fanout) {
    const task: FanoutTask = {
      id: 'find-fonts',
      label: '查找本机字库',
      prompt: buildFindFontsPrompt(discovered.missingCore, nonExactCores),
      schema: FIND_FONTS_SCHEMA,
    }
    try {
      const out = await w.fanout.run('fonts', [task], undefined, { budgetMs: 60_000, priority: 0 })
      const payload = out.results?.[0] as { files?: unknown } | null | undefined
      const rawList = Array.isArray(payload?.files) ? payload.files : []
      const seen = new Set<string>()
      for (const item of rawList) {
        if (typeof item !== 'string' || !item.trim()) continue
        const resolved = path.resolve(item.trim())
        if (seen.has(resolved) || !fs.existsSync(resolved)) continue
        seen.add(resolved)
        // 对子 agent 返回的每一个路径做真实二进制 OpenType 表核验，过滤编造路径与非目标字库文件
        const info = e.inspectFontFile(resolved)
        if (info?.slot) {
          agentFound.push(info.file)
        }
      }
      if (agentFound.length > 0) {
        discovered = e.discoverLocalFonts({
          explicitDir: '',
          extraFiles: [...cachedFiles, ...agentFound],
          extraDirs,
          ...(opts?.systemDirs !== undefined ? { systemDirs: opts.systemDirs } : {}),
          ...(opts?.useFcList !== undefined ? { useFcList: opts.useFcList } : {}),
        })
        writeFontsCache([...cachedFiles, ...agentFound], opts?.cachePath)
      }
    } catch {
      /* 子 agent 寻字失败时静默沿用第 1 步系统扫描结果 */
    }
  }

  await fsp.mkdir(w.dir, { recursive: true })
  const stagedDir = e.stageFontDir(discovered.table, autoDir)
  w.fonts = stagedDir
  const { substitutes, warnings } = summarizeFontDiagnostics(e, discovered.details, discovered.missingCore)
  const res: SessionFontsResult = {
    dir: stagedDir,
    autoDiscovered: true,
    agentFound,
    substitutes,
    missing: discovered.missingCore,
    warnings,
  }
  await fsp.writeFile(statusFile, `${JSON.stringify(res, null, 2)}\n`)
  return res
}

export async function readSessionFontWarnings(dir: string): Promise<string[]> {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(dir, FONTS_STATUS_FILE), 'utf8')) as { warnings?: unknown }
    return Array.isArray(raw?.warnings) ? raw.warnings.filter((x): x is string => typeof x === 'string' && x.length > 0) : []
  } catch {
    return []
  }
}
