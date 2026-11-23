import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export interface PagesOptions { pages: string; out: string; dpi?: number; sheet?: boolean }
export interface PagesResult { pdf: string; pages: number[]; files: string[]; sheet?: string }

export function parsePageList(spec: string): number[] {
  const out = new Set<number>()
  for (const raw of spec.split(',')) {
    const s = raw.trim()
    if (!s) continue
    const m = /^(\d+)(?:-(\d+))?$/.exec(s)
    if (!m) throw new Error(`页码写法不对：${raw}（例：1-4,7）`)
    const a = Number(m[1]), b = Number(m[2] ?? m[1])
    if (a < 1 || b < a) throw new Error(`页码范围不对：${raw}`)
    for (let i = a; i <= b; i++) out.add(i)
  }
  const pages = [...out].sort((a, b) => a - b)
  if (!pages.length) throw new Error('--pages 不能为空')
  return pages
}

export function renderPages(pdf: string, opts: PagesOptions): PagesResult {
  const pages = parsePageList(opts.pages)
  fs.mkdirSync(opts.out, { recursive: true })
  const prefix = path.join(path.resolve(opts.out), 'page-')
  const range = pages.length === 1 ? String(pages[0]) : pages.join(',')
  const args = ['draw', '-F', 'png', '-r', String(opts.dpi ?? 72), '-o', `${prefix}%d.png`, pdf, range]
  const r = spawnSync('mutool', args, { encoding: 'utf8' })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error(`mutool draw 失败：${r.stderr || r.stdout}`)
  const files = pages.map((p) => `${prefix}${p}.png`).filter((f) => fs.existsSync(f))
  if (files.length !== pages.length) throw new Error(`mutool 没有生成全部页面（得到 ${files.length}/${pages.length}）`)
  let sheet: string | undefined
  if (opts.sheet) {
    sheet = path.join(path.resolve(opts.out), 'sheet.png')
    const r2 = spawnSync('montage', [...files, '-tile', '4x', '-geometry', '+12+36', '-label', '%f', sheet], { encoding: 'utf8' })
    if (r2.error || r2.status !== 0) throw new Error(`拼总览图失败：${r2.stderr || r2.stdout}`)
  }
  return { pdf, pages, files, ...(sheet ? { sheet } : {}) }
}

