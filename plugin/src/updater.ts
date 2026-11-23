/**
 * GitHub 自动更新与一键更新引擎：
 * - 自动定位本仓库 Git 根目录与已安装本插件的 DSH profile；
 * - 支持非阻塞检查 GitHub 远端提交（兼容私有仓库 SSH 密钥 / gh 凭据助手 / HTTPS 凭据，剥离 URL 敏感信息）；
 * - 支持一键更新（`git pull --ff-only` → 按锁文件指纹增量同步依赖 → 重新打包插件 → 更新 DSH profile → 热刷新内存排版引擎）；
 * - 支持后台定时静默自动更新（默认开启，可在网页工作台或 `./nlfm update --auto on|off` 一键开关；遇到未提交改动或活跃排版任务自动跳过，绝不覆盖本地工作）。
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { engineRoot, reloadEngine } from './engine.ts'
import { PLUGIN, type UpdateCommitItem, type UpdateStatus } from './shared.ts'

export interface UpdaterSettings {
  autoUpdate: boolean
  checkIntervalMinutes: number
  lastCheckedAt?: number
  lastUpdatedAt?: number
  lastAppliedSha?: string
}

export interface UpdaterEnv {
  dshHome: string
  repoRoot?: string
  profileName?: string
  profileDir?: string
}

export interface RunCommandResult {
  code: number
  stdout: string
  stderr: string
}

export type CommandRunner = (
  cmd: string,
  args: readonly string[],
  opts: { cwd: string; timeoutMs: number; env?: NodeJS.ProcessEnv },
) => Promise<RunCommandResult>

const DEFAULT_CHECK_INTERVAL_MINUTES = 180
const STALE_CHECK_MS = 15 * 60 * 1000

const defaultRunner: CommandRunner = (cmd, args, opts) =>
  new Promise((resolveRun) => {
    const child = spawn(cmd, [...args], {
      cwd: opts.cwd,
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GCM_INTERACTIVE: 'never',
        ...(opts.env ?? {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (code: number, extraErr = '') => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolveRun({ code, stdout, stderr: extraErr ? `${stderr}\n${extraErr}`.trim() : stderr })
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM')
      } catch { /* 忽略 */ }
      finish(124, `命令超时（>${Math.round(opts.timeoutMs / 1000)}s）：${cmd} ${args.join(' ')}`)
    }, opts.timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 256_000) stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 256_000) stderr += chunk.toString('utf8')
    })
    child.on('error', (err) => finish(127, err.message))
    child.on('close', (code) => finish(code ?? 1))
  })

/** 脱敏 Git 远端地址（彻底剥离 https://user:token@ 中的凭据），供界面和日志安全展示。 */
export function sanitizeRemoteUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed)
      u.username = ''
      u.password = ''
      return u.toString().replace(/\.git\/?$/, '')
    }
  } catch { /* 非标准 URL 走正则兜底 */ }
  return trimmed.replace(/^(https?:\/\/)[^/@]+@/i, '$1').replace(/\.git$/, '')
}

/** 从 GitHub SSH 或 HTTPS 远端地址提取 `owner/repo` 简写。 */
export function parseGitHubSlug(raw: string): string | undefined {
  const clean = sanitizeRemoteUrl(raw)
  const mHttps = /^https?:\/\/github\.com\/([^/\s]+\/[^/\s#?]+?)(?:\.git)?\/?$/i.exec(clean)
  if (mHttps?.[1]) return mHttps[1]
  const mSsh = /^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/i.exec(raw.trim())
  if (mSsh?.[1]) return mSsh[1]
  return undefined
}

function isRepoRootCandidate(dir: string | undefined): dir is string {
  if (!dir) return false
  return (
    existsSync(join(dir, '.git')) &&
    existsSync(join(dir, 'engine', 'package.json')) &&
    existsSync(join(dir, 'plugin', 'package.json'))
  )
}

function parseRepoFromTgzSpec(spec: string | undefined, profileDir: string): string | undefined {
  if (!spec) return undefined
  let p = spec.trim()
  if (p.startsWith('file:')) p = p.slice('file:'.length)
  else if (p.startsWith('link:')) p = p.slice('link:'.length)
  else return undefined
  const abs = isAbsolute(p) ? p : resolve(profileDir, p)
  // <repoRoot>/plugin/dsh-plugin-no-longer-formatting-more-*.tgz -> dirname(dirname(abs))
  const maybeRepo = dirname(dirname(abs))
  return isRepoRootCandidate(maybeRepo) ? maybeRepo : undefined
}

/** 解析当前运行环境的 DSH 目录、所属 profile 以及 Git 仓库根目录。 */
export async function resolveUpdaterEnv(overrides: Partial<UpdaterEnv> = {}): Promise<UpdaterEnv> {
  const dshHome = overrides.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')
  let profileDir = overrides.profileDir
  let profileName = overrides.profileName

  if (!profileDir) {
    const here = dirname(fileURLToPath(import.meta.url))
    // 若运行在 <dshHome>/profiles/<name>/node_modules/dsh-plugin-no-longer-formatting-more/lib 中
    const marker = `${join('node_modules', PLUGIN)}`
    const idx = here.lastIndexOf(marker)
    if (idx > 0) {
      const candProfileDir = here.slice(0, idx).replace(/[\\/]+$/, '')
      if (existsSync(join(candProfileDir, 'package.json'))) {
        profileDir = candProfileDir
        profileName ??= basename(candProfileDir)
      }
    }
  }
  if (!profileDir && profileName) {
    const cand = join(dshHome, 'profiles', profileName)
    if (existsSync(join(cand, 'package.json'))) profileDir = cand
  }

  let repoRoot = overrides.repoRoot || process.env.NLFM_REPO_DIR
  if (!isRepoRootCandidate(repoRoot)) {
    const fromEngine = (() => {
      try {
        return dirname(engineRoot())
      } catch {
        return undefined
      }
    })()
    if (isRepoRootCandidate(fromEngine)) {
      repoRoot = fromEngine
    }
  }
  if (!isRepoRootCandidate(repoRoot) && profileDir) {
    try {
      const pkg = JSON.parse(await readFile(join(profileDir, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>
      }
      const fromSpec = parseRepoFromTgzSpec(pkg.dependencies?.[PLUGIN], profileDir)
      if (fromSpec) repoRoot = fromSpec
    } catch { /* 忽略 */ }
  }
  if (!isRepoRootCandidate(repoRoot) && isRepoRootCandidate(process.cwd())) {
    repoRoot = process.cwd()
  }

  return {
    dshHome,
    ...(isRepoRootCandidate(repoRoot) ? { repoRoot: resolve(repoRoot) } : {}),
    ...(profileName ? { profileName } : {}),
    ...(profileDir ? { profileDir } : {}),
  }
}

/** 扫描 `<dshHome>/profiles` 下所有安装了本插件的有效 profile 名称（跳过备份目录）。 */
export async function discoverInstalledProfiles(dshHome: string): Promise<string[]> {
  const root = join(dshHome, 'profiles')
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  const matched: string[] = []
  for (const en of entries) {
    if (!en.isDirectory() || en.name.startsWith('.') || en.name.includes('.bak')) continue
    try {
      const raw = await readFile(join(root, en.name, 'package.json'), 'utf8')
      const pkg = JSON.parse(raw) as {
        dependencies?: Record<string, string>
        dsh?: { profile?: { bundles?: string[] } }
      }
      const hasDep = Boolean(pkg.dependencies?.[PLUGIN])
      const hasBundle = Boolean(pkg.dsh?.profile?.bundles?.includes(PLUGIN))
      if (hasDep || hasBundle) matched.push(en.name)
    } catch { /* 非标准 profile 目录跳过 */ }
  }
  return matched.sort()
}

async function fileSha256(filePath: string): Promise<string | undefined> {
  try {
    return createHash('sha256').update(await readFile(filePath)).digest('hex')
  } catch {
    return undefined
  }
}

function settingsPathOf(dshHome: string): string {
  return join(dshHome, 'nlfm', 'updater.json')
}

export async function readUpdaterSettings(dshHome: string): Promise<UpdaterSettings> {
  try {
    const raw = JSON.parse(await readFile(settingsPathOf(dshHome), 'utf8')) as Partial<UpdaterSettings>
    return {
      autoUpdate: typeof raw.autoUpdate === 'boolean' ? raw.autoUpdate : true,
      checkIntervalMinutes:
        typeof raw.checkIntervalMinutes === 'number' && raw.checkIntervalMinutes >= 5
          ? raw.checkIntervalMinutes
          : DEFAULT_CHECK_INTERVAL_MINUTES,
      ...(typeof raw.lastCheckedAt === 'number' ? { lastCheckedAt: raw.lastCheckedAt } : {}),
      ...(typeof raw.lastUpdatedAt === 'number' ? { lastUpdatedAt: raw.lastUpdatedAt } : {}),
      ...(typeof raw.lastAppliedSha === 'string' ? { lastAppliedSha: raw.lastAppliedSha } : {}),
    }
  } catch {
    return { autoUpdate: true, checkIntervalMinutes: DEFAULT_CHECK_INTERVAL_MINUTES }
  }
}

export async function writeUpdaterSettings(dshHome: string, next: UpdaterSettings): Promise<void> {
  const file = settingsPathOf(dshHome)
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
}

export class UpdaterController {
  private readonly overrides: Partial<UpdaterEnv>
  private readonly runner: CommandRunner
  private bootSha: string | undefined
  private status: UpdateStatus | undefined
  private checking: Promise<UpdateStatus> | undefined
  private applying: Promise<{ updated: boolean; status: UpdateStatus }> | undefined
  private currentPhase: string | undefined

  constructor(opts: { env?: Partial<UpdaterEnv>; runner?: CommandRunner } = {}) {
    this.overrides = opts.env ?? {}
    this.runner = opts.runner ?? defaultRunner
  }

  /** 快速获取当前状态；若从未检查过或距上次检查已超过 15 分钟，顺手在后台异步触发一次检查。 */
  async getStatus(opts: { forceCheck?: boolean } = {}): Promise<UpdateStatus> {
    if (opts.forceCheck) return this.check({ fetchRemote: true })
    if (!this.status) {
      const local = await this.check({ fetchRemote: false })
      void this.check({ fetchRemote: true }).catch(() => undefined)
      return local
    }
    const age = Date.now() - (this.status.lastCheckedAt ?? 0)
    if (age > STALE_CHECK_MS && !this.checking && !this.applying) {
      void this.check({ fetchRemote: true }).catch(() => undefined)
    }
    return {
      ...this.status,
      updating: Boolean(this.applying),
      ...(this.currentPhase ? { phase: this.currentPhase } : {}),
    }
  }

  async setAutoUpdate(autoUpdate: boolean, canAutoApply?: () => boolean): Promise<UpdateStatus> {
    const env = await resolveUpdaterEnv(this.overrides)
    const curSettings = await readUpdaterSettings(env.dshHome)
    await writeUpdaterSettings(env.dshHome, { ...curSettings, autoUpdate })
    const st = await this.getStatus()
    this.status = { ...st, autoUpdate }
    if (
      autoUpdate &&
      this.status.supported &&
      this.status.behind > 0 &&
      this.status.ahead === 0 &&
      !this.status.dirty &&
      !this.applying &&
      (canAutoApply ? canAutoApply() : true)
    ) {
      void this.apply().catch(() => undefined)
    }
    return this.status
  }

  async check(opts: { fetchRemote?: boolean } = {}): Promise<UpdateStatus> {
    if (this.checking && opts.fetchRemote !== false) return this.checking
    const work = this.doCheck(opts.fetchRemote !== false)
    if (opts.fetchRemote !== false) {
      this.checking = work.finally(() => {
        this.checking = undefined
      })
      return this.checking
    }
    return work
  }

  private async doCheck(fetchRemote: boolean): Promise<UpdateStatus> {
    const env = await resolveUpdaterEnv(this.overrides)
    const settings = await readUpdaterSettings(env.dshHome)
    if (!env.repoRoot) {
      const unsupported: UpdateStatus = {
        supported: false,
        reason: '未定位到GitHub克隆仓库目录（克隆完整仓库安装或设置NLFM_REPO_DIR后即可使用一键更新与自动更新）',
        behind: 0,
        ahead: 0,
        dirty: false,
        commits: [],
        autoUpdate: settings.autoUpdate,
        updating: false,
        needsRestart: false,
      }
      this.status = unsupported
      return unsupported
    }

    const repo = env.repoRoot
    const git = (args: string[], timeoutMs = 20_000) => this.runner('git', args, { cwd: repo, timeoutMs })

    const [headRes, branchRes, remoteRes, statusRes] = await Promise.all([
      git(['rev-parse', 'HEAD']),
      git(['rev-parse', '--abbrev-ref', 'HEAD']),
      git(['remote', 'get-url', 'origin']),
      git(['status', '--porcelain', '--untracked-files=no']),
    ])

    if (headRes.code !== 0) {
      const bad: UpdateStatus = {
        supported: false,
        reason: `Git状态读取失败：${headRes.stderr || '未知错误'}`,
        behind: 0,
        ahead: 0,
        dirty: false,
        commits: [],
        autoUpdate: settings.autoUpdate,
        updating: false,
        needsRestart: false,
      }
      this.status = bad
      return bad
    }

    const currentSha = headRes.stdout.trim()
    const currentShort = currentSha.slice(0, 7)
    this.bootSha ??= currentSha
    const rawBranch = branchRes.code === 0 ? branchRes.stdout.trim() : 'main'
    const branch = rawBranch && rawBranch !== 'HEAD' ? rawBranch : 'main'
    const remoteUrl = remoteRes.code === 0 ? remoteRes.stdout.trim() : ''
    const repoSlug = parseGitHubSlug(remoteUrl)
    const dirty = statusRes.code === 0 && statusRes.stdout.trim().length > 0

    let fetchError: string | undefined
    if (fetchRemote && remoteUrl) {
      const fRes = await git(['fetch', '--quiet', 'origin', branch], 25_000)
      if (fRes.code !== 0) {
        fetchError = (fRes.stderr || '无法连接GitHub远端仓库，请检查网络或Git鉴权配置').split('\n')[0]?.trim()
      }
    }

    let remoteSha: string | undefined
    let behind = 0
    let ahead = 0
    const commits: UpdateCommitItem[] = []
    const remoteRef = `origin/${branch}`
    const revRes = await git(['rev-parse', remoteRef])
    if (revRes.code === 0 && revRes.stdout.trim()) {
      remoteSha = revRes.stdout.trim()
      const cntRes = await git(['rev-list', '--left-right', '--count', `HEAD...${remoteRef}`])
      if (cntRes.code === 0) {
        const parts = cntRes.stdout.trim().split(/\s+/)
        ahead = Number(parts[0] ?? 0) || 0
        behind = Number(parts[1] ?? 0) || 0
      }
      if (behind > 0) {
        const logRes = await git(['log', '--format=%h\t%s', '-n', '6', `HEAD..${remoteRef}`])
        if (logRes.code === 0) {
          for (const line of logRes.stdout.split('\n')) {
            const [sha, ...rest] = line.trim().split('\t')
            if (sha && rest.length) commits.push({ sha, subject: rest.join('\t') })
          }
        }
      }
    }

    const now = Date.now()
    if (fetchRemote && !fetchError) {
      await writeUpdaterSettings(env.dshHome, { ...settings, lastCheckedAt: now }).catch(() => undefined)
    }

    const nextStatus: UpdateStatus = {
      supported: true,
      ...(repoSlug ? { repoSlug } : {}),
      branch,
      currentSha,
      currentShort,
      bootShort: this.bootSha.slice(0, 7),
      ...(remoteSha ? { remoteSha, remoteShort: remoteSha.slice(0, 7) } : {}),
      behind,
      ahead,
      dirty,
      commits,
      autoUpdate: settings.autoUpdate,
      updating: Boolean(this.applying),
      ...(this.currentPhase ? { phase: this.currentPhase } : {}),
      lastCheckedAt: fetchRemote && !fetchError ? now : (settings.lastCheckedAt ?? this.status?.lastCheckedAt),
      ...(settings.lastUpdatedAt ? { lastUpdatedAt: settings.lastUpdatedAt } : {}),
      needsRestart: Boolean(this.bootSha && currentSha !== this.bootSha),
      ...(this.status?.updatedProfiles ? { updatedProfiles: this.status.updatedProfiles } : {}),
      ...(fetchError ? { error: fetchError } : {}),
    }
    this.status = nextStatus
    return nextStatus
  }

  /** 执行一键更新或静默自动更新。 */
  async apply(opts: { profiles?: string[]; forceRebuild?: boolean } = {}): Promise<{ updated: boolean; status: UpdateStatus }> {
    if (this.applying) return this.applying
    this.applying = this.doApply(opts).finally(() => {
      this.applying = undefined
      this.currentPhase = undefined
      if (this.status) this.status = { ...this.status, updating: false, phase: undefined }
    })
    return this.applying
  }

  private setPhase(phase: string): void {
    this.currentPhase = phase
    if (this.status) this.status = { ...this.status, updating: true, phase }
  }

  private async doApply(opts: { profiles?: string[]; forceRebuild?: boolean }): Promise<{ updated: boolean; status: UpdateStatus }> {
    const env = await resolveUpdaterEnv(this.overrides)
    this.setPhase('正在检查GitHub远端版本…')
    const before = await this.doCheck(true)
    if (!before.supported || !env.repoRoot) {
      throw new Error(before.reason ?? '当前环境不支持从GitHub自动更新')
    }
    if (before.error) {
      throw new Error(`连接GitHub失败：${before.error}`)
    }
    if (before.dirty) {
      throw new Error('检测到本地仓库存在未提交的修改，为免覆盖本地代码已中止更新；请先 git commit 或 git stash 后再试')
    }
    if (before.ahead > 0 && before.behind > 0) {
      throw new Error('本地分支存在未推送的分叉提交，无法安全快进合并；请在仓库目录手动执行 git pull --rebase')
    }
    if (before.behind === 0 && !opts.forceRebuild) {
      return { updated: false, status: before }
    }

    const repo = env.repoRoot
    const engineDir = join(repo, 'engine')
    const pluginDir = join(repo, 'plugin')
    const oldEngineLock = await fileSha256(join(engineDir, 'pnpm-lock.yaml'))
    const oldPluginLock = await fileSha256(join(pluginDir, 'pnpm-lock.yaml'))

    if (before.behind > 0) {
      this.setPhase(`正在从GitHub拉取${before.behind}个新提交…`)
      const pullRes = await this.runner('git', ['pull', '--ff-only', 'origin', before.branch ?? 'main'], {
        cwd: repo,
        timeoutMs: 60_000,
      })
      if (pullRes.code !== 0) {
        throw new Error(`git pull 失败：${(pullRes.stderr || pullRes.stdout || '未知错误').trim()}`)
      }
    }

    const [newEngineLock, newPluginLock, hasEngineNm, hasPluginNm] = await Promise.all([
      fileSha256(join(engineDir, 'pnpm-lock.yaml')),
      fileSha256(join(pluginDir, 'pnpm-lock.yaml')),
      stat(join(engineDir, 'node_modules')).then((s) => s.isDirectory(), () => false),
      stat(join(pluginDir, 'node_modules')).then((s) => s.isDirectory(), () => false),
    ])

    if (!hasEngineNm || oldEngineLock !== newEngineLock) {
      this.setPhase('正在同步排版引擎依赖…')
      const r = await this.runner('pnpm', ['--dir', engineDir, 'install', '--frozen-lockfile'], { cwd: repo, timeoutMs: 180_000 })
      if (r.code !== 0) throw new Error(`引擎依赖安装失败：${(r.stderr || r.stdout).slice(-300)}`)
    }

    if (!hasPluginNm || oldPluginLock !== newPluginLock) {
      this.setPhase('正在同步插件依赖…')
      const r = await this.runner('pnpm', ['--dir', pluginDir, 'install', '--frozen-lockfile'], { cwd: repo, timeoutMs: 180_000 })
      if (r.code !== 0) throw new Error(`插件依赖安装失败：${(r.stderr || r.stdout).slice(-300)}`)
    }

    this.setPhase('正在重新编译并打包插件…')
    await rm(join(pluginDir, 'lib'), { recursive: true, force: true }).catch(() => undefined)
    for (const f of await readdir(pluginDir).catch(() => [])) {
      if (f.endsWith('.tgz')) await rm(join(pluginDir, f), { force: true }).catch(() => undefined)
    }
    const buildRes = await this.runner('pnpm', ['--dir', pluginDir, 'build'], { cwd: repo, timeoutMs: 120_000 })
    if (buildRes.code !== 0) throw new Error(`插件编译失败：${(buildRes.stderr || buildRes.stdout).slice(-300)}`)
    const packRes = await this.runner('pnpm', ['--dir', pluginDir, 'pack'], { cwd: repo, timeoutMs: 60_000 })
    if (packRes.code !== 0) throw new Error(`插件打包失败：${(packRes.stderr || packRes.stdout).slice(-300)}`)

    const tgzName = (await readdir(pluginDir)).find((f) => f.startsWith(`${PLUGIN}-`) && f.endsWith('.tgz'))
    if (!tgzName) throw new Error('未找到打包产出的插件 .tgz 文件')
    const tgzPath = join(pluginDir, tgzName)

    const targetProfiles = opts.profiles?.length
      ? opts.profiles
      : env.profileName
        ? [env.profileName]
        : await discoverInstalledProfiles(env.dshHome)

    const updatedProfiles: string[] = []
    for (const p of targetProfiles) {
      this.setPhase(`正在更新DSH配置档案（${p}）…`)
      const addRes = await this.runner('dsh', ['plugin', '--profile', p, 'add', tgzPath], {
        cwd: tmpdir(),
        timeoutMs: 120_000,
        env: { ...process.env, DSH_HOME: env.dshHome },
      })
      if (addRes.code !== 0) {
        throw new Error(`更新 profile「${p}」失败：${(addRes.stderr || addRes.stdout).slice(-300)}`)
      }
      updatedProfiles.push(p)
    }

    // 热刷新当前进程内的排版引擎缓存，使下一次排版无需重启即刻使用新引擎源码
    reloadEngine()

    const now = Date.now()
    const headAfter = await this.runner('git', ['rev-parse', 'HEAD'], { cwd: repo, timeoutMs: 10_000 })
    const finalSha = headAfter.code === 0 ? headAfter.stdout.trim() : before.remoteSha ?? before.currentSha ?? ''
    const settings = await readUpdaterSettings(env.dshHome)
    await writeUpdaterSettings(env.dshHome, {
      ...settings,
      lastCheckedAt: now,
      lastUpdatedAt: now,
      lastAppliedSha: finalSha,
    }).catch(() => undefined)

    const after = await this.doCheck(false)
    this.status = {
      ...after,
      updating: false,
      phase: undefined,
      lastUpdatedAt: now,
      updatedProfiles,
      needsRestart: Boolean(this.bootSha && finalSha && finalSha !== this.bootSha),
    }
    return { updated: true, status: this.status }
  }

  /** 启动后台非阻塞自动检查与自动更新循环；返回清理函数。 */
  startAutoLoop(canAutoApply: () => boolean): () => void {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const tick = async () => {
      if (disposed) return
      try {
        const env = await resolveUpdaterEnv(this.overrides)
        const settings = await readUpdaterSettings(env.dshHome)
        const st = await this.check({ fetchRemote: true })
        if (
          !disposed &&
          settings.autoUpdate &&
          st.supported &&
          st.behind > 0 &&
          st.ahead === 0 &&
          !st.dirty &&
          !st.error &&
          canAutoApply()
        ) {
          await this.apply()
        }
        const nextMs = Math.max(5, settings.checkIntervalMinutes) * 60 * 1000
        if (!disposed) {
          timer = setTimeout(() => void tick(), nextMs)
          timer.unref?.()
        }
      } catch {
        if (!disposed) {
          timer = setTimeout(() => void tick(), DEFAULT_CHECK_INTERVAL_MINUTES * 60 * 1000)
          timer.unref?.()
        }
      }
    }

    timer = setTimeout(() => void tick(), 12_000)
    timer.unref?.()
    return () => {
      disposed = true
      if (timer) clearTimeout(timer)
    }
  }
}
