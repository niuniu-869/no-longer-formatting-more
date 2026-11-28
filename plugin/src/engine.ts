/**
 * 插件用引擎的唯一入口（SPEC 3.12）：插件别处只 import 这里，不直接 import 引擎的运行时代码。
 *
 * 引擎不打进插件包，运行时动态加载同仓库或调用方提供的引擎源码（Node 22 自带去类型，命令行 bin/nlfm 也是这么跑的）：
 * - 引擎的依赖（playwright-core、pdfjs-dist、zod……）留在 engine/node_modules，不往 dsh profile 里装；
 * - 别的子任务同时在改引擎，dsh 进程第一次用到时加载当时的版本，之后不再换（要换就重启 dsh）。
 * 路径优先级：环境变量 NLFM_ENGINE；其次是当前工作目录或插件包旁的 engine/src/index.ts。
 * 构建产物不携带开发机绝对路径。
 */
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type * as EngineModule from '../../engine/src/index.ts'
import { resolveFontsDirSync } from './fonts.ts'

export type Engine = typeof EngineModule
export type {
  CheckReport, CheckResult, CitationStyleAnalysis, ConvertCitationsResult, DiscoveredFontDetail, DiscoveredFonts, DiscoverFontsOptions, Doc, FlowEntry, FontInspection, FontSlot, FontTable, FormatItem, LabelResult, ManuscriptQuickFixDetection, ManuscriptQuickFixPatch, NumberingChange, NumberingMixDetection, PageIssue, PageLines, Part as DocPart, Pending,
  Profile, ProfileProblem, RawBlock, RelativePlacement, Role, RunInCluster, RunInDetection, RunInHit, TypesetResult, UnifyNumberingResult,
} from '../../engine/src/index.ts'
export {
  ensureSessionFonts, FONTS_STATUS_FILE, fontsCachePath, readFontsCache, readSessionFontWarnings, resolveFontsDirSync, type EnsureSessionFontsOptions, type FontsCacheRecord, type SessionFontsResult, writeFontsCache,
} from './fonts.ts'

declare const __NLFM_ENGINE__: string | undefined

let cacheBust = 0

/** 引擎入口文件的本地绝对路径（不带查询串）。 */
export function engineFilePath(): string {
  const configured = process.env.NLFM_ENGINE || (typeof __NLFM_ENGINE__ === 'string' ? __NLFM_ENGINE__ : '')
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [
    configured.startsWith('file:') ? fileURLToPath(configured) : configured,
    resolve(process.cwd(), 'engine/src/index.ts'),
    resolve(here, '../../engine/src/index.ts'),
    resolve(here, '../../../engine/src/index.ts'),
  ].filter(Boolean)
  return candidates.find((x) => existsSync(x)) ?? candidates[0] ?? resolve(process.cwd(), 'engine/src/index.ts')
}

/** 引擎入口文件的 URL（热更新后附带时间戳查询串以刷新 Node ESM 缓存）。 */
export function engineUrl(): string {
  const configured = process.env.NLFM_ENGINE || (typeof __NLFM_ENGINE__ === 'string' ? __NLFM_ENGINE__ : '')
  const baseHref = configured.startsWith('file:') ? configured : pathToFileURL(engineFilePath()).href
  return cacheBust > 0 ? `${baseHref}${baseHref.includes('?') ? '&' : '?'}t=${cacheBust}` : baseHref
}

/** 引擎目录（engine/，含 bin/nlfm 和 TOOLKIT.md）：由引擎入口 engine/src/index.ts 往上两层。 */
export function engineRoot(): string {
  return dirname(dirname(engineFilePath()))
}

let loading: Promise<Engine> | undefined
let loadedSync: Engine | undefined

/** GitHub 一键更新或自动更新完成后清空引擎模块缓存，下一次调用重新加载最新引擎代码。 */
export function reloadEngine(): void {
  loading = undefined
  loadedSync = undefined
  cacheBust = Date.now()
}

/** 加载引擎（同一进程只加载一次；失败不缓存，下次重试）。 */
export function engine(): Promise<Engine> {
  loading ??= (import(/* @vite-ignore */ engineUrl()) as Promise<Engine>)
    .then((mod) => {
      loadedSync = mod
      return mod
    })
    .catch((err: unknown) => {
      loading = undefined
      throw new Error(`排版引擎加载失败（${engineUrl()}）：${err instanceof Error ? err.message : String(err)}`)
    })
  return loading
}

function engineSync(): Engine | undefined {
  if (loadedSync) return loadedSync
  try {
    const req = createRequire(import.meta.url)
    loadedSync = req(engineFilePath()) as Engine
    return loadedSync
  } catch {
    return undefined
  }
}

/** 内置的学校格式（引擎 BUILTIN_PROFILES 里名字以“××大学”开头的；通用默认档案 generic-cn 不算），给用户选。 */
export function schoolProfiles(e: Engine): { id: string; name: string }[] {
  return Object.values(e.BUILTIN_PROFILES).filter((p) => /^\S+?大学/.test(p.name)).map((p) => ({ id: p.id, name: p.name }))
}

/**
 * 字体目录（SPEC 7：字体不随包分发，只引用本机路径）。
 * 显式传了目录或 NLFM_FONTS 时优先使用；均为空时自动读取本机字体缓存并扫描系统常见目录，物化到临时标准字体目录。
 */
export function fontsDir(explicit?: string): string {
  const dir = explicit || process.env.NLFM_FONTS || ''
  const e = engineSync()
  if (e) return resolveFontsDirSync(e, dir || undefined)
  if (!dir) throw new Error('没有字体目录：启动 dsh 时设环境变量 NLFM_FONTS，或等待排版引擎加载后自动查找本机字体')
  return dir
}

/** 引擎的 Word 导出（engine/src/export/ 的 exportDocx）。引擎没有这个导出时返回 undefined，只交 PDF。 */
export function wordExporter(e: Engine): ((doc: EngineModule.Doc, profile: EngineModule.Profile, opts: { baseDir?: string }) => { docx: Uint8Array; warnings: string[]; unused: number }) | undefined {
  const fn = (e as Partial<Engine>).exportDocx
  if (typeof fn !== 'function') return undefined
  return (doc, profile, opts) => {
    const r = fn(doc, profile, opts)
    return { docx: r.docx, warnings: [...r.report.warnings], unused: r.report.unusedItems?.length ?? 0 }
  }
}
