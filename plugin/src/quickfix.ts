/**
 * 会话目录里的缺项补录与一键清理持久化（quick-fix.json）：
 * 涵盖英文题目、英文摘要/关键词、中文关键词精简和一键清理正文非正式表情符号。
 * 不直接 import 引擎运行时代码，由宿主路由、排版阶段与 nlfm_decide 共用。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { QuickFixState } from './shared.ts'

export const QUICK_FIX_FILE = 'quick-fix.json'

export interface QuickFixPatch {
  titleEn?: string
  abstractEn?: string
  keywordsEn?: string
  keywordsZh?: string
  stripEmoji?: boolean
}

export async function readQuickFixFile(dir: string): Promise<QuickFixPatch> {
  try {
    const raw: unknown = JSON.parse(await fs.readFile(path.join(dir, QUICK_FIX_FILE), 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const r = raw as Record<string, unknown>
    return {
      ...(typeof r.titleEn === 'string' && r.titleEn.trim() ? { titleEn: r.titleEn } : {}),
      ...(typeof r.abstractEn === 'string' && r.abstractEn.trim() ? { abstractEn: r.abstractEn } : {}),
      ...(typeof r.keywordsEn === 'string' && r.keywordsEn.trim() ? { keywordsEn: r.keywordsEn } : {}),
      ...(typeof r.keywordsZh === 'string' && r.keywordsZh.trim() ? { keywordsZh: r.keywordsZh } : {}),
      ...(r.stripEmoji === true ? { stripEmoji: true } : {}),
    }
  } catch {
    return {}
  }
}

export async function mergeQuickFixFile(dir: string, patch: QuickFixPatch): Promise<QuickFixPatch> {
  const prev = await readQuickFixFile(dir)
  const next: QuickFixPatch = { ...prev }
  if (patch.titleEn !== undefined) {
    if (patch.titleEn.trim()) next.titleEn = patch.titleEn.replace(/\r\n?/g, '\n').trim()
    else delete next.titleEn
  }
  if (patch.abstractEn !== undefined) {
    if (patch.abstractEn.trim()) next.abstractEn = patch.abstractEn.replace(/\r\n?/g, '\n').trim()
    else delete next.abstractEn
  }
  if (patch.keywordsEn !== undefined) {
    if (patch.keywordsEn.trim()) next.keywordsEn = patch.keywordsEn.replace(/\r\n?/g, ' ').trim()
    else delete next.keywordsEn
  }
  if (patch.keywordsZh !== undefined) {
    if (patch.keywordsZh.trim()) next.keywordsZh = patch.keywordsZh.replace(/\r\n?/g, ' ').trim()
    else delete next.keywordsZh
  }
  if (patch.stripEmoji !== undefined) {
    if (patch.stripEmoji) next.stripEmoji = true
    else delete next.stripEmoji
  }
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, QUICK_FIX_FILE), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  return next
}

export function parseQuickFixBody(raw: unknown): { ok: QuickFixPatch; labels: string[] } | { error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: '请求体需要是JSON对象' }
  const r = raw as Record<string, unknown>
  const patch: QuickFixPatch = {}
  const labels: string[] = []
  if (r.titleEn !== undefined) {
    if (typeof r.titleEn !== 'string' || r.titleEn.length > 500) return { error: '英文题目长度不能超过500字符' }
    patch.titleEn = r.titleEn
    if (r.titleEn.trim()) labels.push('英文题目')
  }
  if (r.abstractEn !== undefined) {
    if (typeof r.abstractEn !== 'string' || r.abstractEn.length > 12000) return { error: '英文摘要长度不能超过12000字符' }
    patch.abstractEn = r.abstractEn
    if (r.abstractEn.trim()) labels.push('英文摘要')
  }
  if (r.keywordsEn !== undefined) {
    if (typeof r.keywordsEn !== 'string' || r.keywordsEn.length > 500) return { error: '英文关键词长度不能超过500字符' }
    patch.keywordsEn = r.keywordsEn
    if (r.keywordsEn.trim()) labels.push('英文关键词')
  }
  if (r.keywordsZh !== undefined) {
    if (typeof r.keywordsZh !== 'string' || r.keywordsZh.length > 500) return { error: '中文关键词长度不能超过500字符' }
    patch.keywordsZh = r.keywordsZh
    if (r.keywordsZh.trim()) labels.push('中文关键词')
  }
  if (r.stripEmoji !== undefined) {
    if (typeof r.stripEmoji !== 'boolean') return { error: 'stripEmoji需要是布尔值' }
    patch.stripEmoji = r.stripEmoji
    if (r.stripEmoji) labels.push('清理非正式表情符号')
  }
  if (!Object.keys(patch).length) return { error: '没有需要补录或清理的内容' }
  return { ok: patch, labels }
}

export function applyQuickFixToState(prev: QuickFixState | undefined, patch: QuickFixPatch): QuickFixState | undefined {
  if (!prev) return prev
  return {
    ...prev,
    ...(patch.titleEn !== undefined ? { titleEn: patch.titleEn.trim(), missingTitleEn: !patch.titleEn.trim() } : {}),
    ...(patch.abstractEn !== undefined ? { abstractEn: patch.abstractEn.trim(), missingAbstractEn: !patch.abstractEn.trim() } : {}),
    ...(patch.keywordsEn !== undefined ? { keywordsEn: patch.keywordsEn.trim() } : {}),
    ...(patch.keywordsZh !== undefined && prev.keywordsZh ? { keywordsZh: { ...prev.keywordsZh, current: patch.keywordsZh.trim() } } : {}),
    ...(patch.stripEmoji !== undefined && prev.emoji ? { emoji: { ...prev.emoji, cleaned: patch.stripEmoji } } : {}),
  }
}
