// 整条链路：样例论文 读入 → 规则贴标签（待定的用标准答案补齐）→ 装配 → 排版出 PDF。
// 排版器这一轮还在加块：它还不会排的块先跳过并列出来（警告），但链路不能崩。排版那一步要 NLFM_FONTS。
// 命令行的 ingest、label 两个子命令也在这里测（和 assemble 接起来）。样例全是合成文字。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { fontTableFromDir } from '../src/fonts.ts'
import { ingestFile } from '../src/ingest/index.ts'
import { labelBlocks } from '../src/ingest/label.ts'
import { assemble, type Doc, docText, inlineText, normText, type Part, parseDoc } from '../src/model.ts'
import type { Profile } from '../src/profile.ts'

import { RENDERERS } from '../src/render/blocks/index.ts'
import { buildFlow, UnsupportedError } from '../src/render/flow.ts'
import { partsUsed, render } from '../src/render/index.ts'
import { inlineHtml } from '../src/render/inline.ts'
import { resolveLayout } from '../src/render/layout.ts'
import { type Answer, checkAssembled, complete } from './helpers/ingest-check.ts'
import { mutoolChars } from './helpers/mutool.ts'

import { BASE } from './helpers/base-profile.ts'
const SAMPLE = path.resolve(import.meta.dirname, '../fixtures/sample')
const FONTS = process.env.NLFM_FONTS
const BIN = path.resolve(import.meta.dirname, '../bin/nlfm')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-pipeline-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))
const answer: Answer[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))

/**
 * 排版器还不会排的东西先拿掉：用 buildFlow 预演（不开浏览器），按它报的 UnsupportedError 去掉对应的块、脚注、脚注标记，
 * 直到能排为止。返回拿掉了什么。只在这个测试里用：真正的产品不许悄悄丢东西。
 */
function renderable(doc: Doc, profile: Profile): { doc: Doc; skipped: string[] } {
  const d: Doc = structuredClone(doc)
  const skipped: string[] = []
  const stripRefs = (part: Part, note?: string) => {
    for (const b of part.blocks) if ('content' in b) b.content = b.content.filter((x) => x.t !== 'fnref' || (note !== undefined && x.note !== note))
  }
  for (let round = 0; round < 1000; round++) {
    try {
      buildFlow(d, resolveLayout(profile, partsUsed(d)), RENDERERS, inlineHtml)
      return { doc: d, skipped }
    } catch (e) {
      if (!(e instanceof UnsupportedError)) throw e
      const msg = e.message
      let m: RegExpExecArray | null
      if ((m = /^部分 (\S+) 有脚注/.exec(msg))) {
        const part = d.parts.find((p) => p.id === m![1])!
        skipped.push(`${part.footnotes.length} 个脚注（${msg}）`)
        part.footnotes = []
        stripRefs(part)
      } else if ((m = /脚注标记（([^）]+)）/.exec(msg))) {
        skipped.push(`脚注标记 ${m[1]}`)
        for (const p of d.parts) stripRefs(p, m[1])
      } else {
        // 报错里提到的第一个块 id（“块 b12：……”“表 b107 有单位……”）
        const ids = new Set(d.parts.flatMap((p) => p.blocks.map((b) => b.id)))
        const id = msg.match(/[A-Za-z][\w.-]*/g)?.find((w) => ids.has(w))
        const part = id && d.parts.find((p) => p.blocks.some((b) => b.id === id))
        if (!id || !part) throw e
        skipped.push(`块 ${id}：${msg}`)
        part.blocks = part.blocks.filter((b) => b.id !== id)
      }
      d.parts = d.parts.filter((p) => p.blocks.length || p.footnotes.length)
    }
  }
  throw new Error('预演一千轮还没排得了')
}

/** 两段文字按字比（和顺序无关）：a 比 b 多出的字、少了的字。 */
function bagDiff(a: string, b: string): { extra: string; missing: string } {
  const n = new Map<string, number>()
  for (const c of a) n.set(c, (n.get(c) ?? 0) + 1)
  for (const c of b) n.set(c, (n.get(c) ?? 0) - 1)
  const extra = [...n].filter(([, v]) => v > 0).map(([c, v]) => c.repeat(v)).join('')
  const missing = [...n].filter(([, v]) => v < 0).map(([c, v]) => c.repeat(-v)).join('')
  return { extra, missing }
}

describe('样例论文：读入 → 贴标签 → 装配 → 排版', () => {
  const raw = ingestFile(path.join(SAMPLE, 'sample.docx'), { imageDir: path.join(tmp, 'img') }).blocks
  const r = labelBlocks(raw)
  const answerOf = new Map(raw.map((b, i) => [b.id, answer[i]!.role]))
  const labels = complete(r, (id) => answerOf.get(id)!)
  const doc = assemble(raw, labels, { title: '城市社区图书馆借阅服务效率研究' })

  it('装配成功，文字和读入的一致', () => {
    expect(checkAssembled(raw, labels, doc)).toEqual([])
    expect(parseDoc(JSON.parse(JSON.stringify(doc)))).toEqual(doc)
  })

  it.skipIf(!FONTS)('排版出 PDF：排版器不会的块跳过并列出，会的块文字一致', async () => {
    const { doc: d, skipped } = renderable(doc, BASE)
    console.log(`排版器这一轮还不会、跳过的：\n${skipped.map((s) => `  - ${s}`).join('\n') || '  （没有）'}`)
    const res = await render(d, BASE, { fonts: fontTableFromDir(FONTS!) })
    const file = path.join(tmp, 'sample.pdf')
    fs.writeFileSync(file, res.pdf)
    expect(Buffer.from(res.pdf.subarray(0, 5)).toString()).toBe('%PDF-')
    console.log(`排出 ${res.pages.length} 页；警告：${res.warnings.join('；') || '无'}`)
    expect(res.warnings).toContain('原稿有 18 段用空格缩进，已改成首行缩进 2 字符')
    const mu = mutoolChars(file)
    for (const id of ['b48', 'b49', 'b50']) {
      const seg = res.map.find((e) => e.id === id)?.segments[0]
      expect(seg, id).toBeDefined()
      const chars = mu[seg!.page - 1]!.filter((c) => Math.abs(c.y - seg!.baselines[0]!) < 0.08 && c.c.trim())
      expect(Math.min(...chars.map((c) => c.x0)), id).toBeCloseTo(res.spec.left + 24, 1)
    }
    expect(res.text.same, JSON.stringify({ unmatched: res.text.unmatched.slice(0, 3), missing: res.text.missing.slice(0, 5) })).toBe(true)
    // 独立量具：PDF 里的字（mutool）和排进去的 Doc 的文字按字比
    const pdfChars = mutoolChars(file).flat().map((c) => c.c).join('')
    // 脚注标记是排版器按页生成的字，Doc 的 docText 按约定不含 fnref；正文标记和脚注编号各应出现一次。
    const labels = res.footnotes?.pages.flatMap((p) => p.labels) ?? []
    const expected = `${docText(d)}${labels.join('')}${labels.join('')}`
    let diff = bagDiff(normText(pdfChars), normText(expected))
    // 表格跨页时重复的表头是多出来的字，按整行表头扣掉（只能扣整行，扣不干净就是真多了字）
    const heads = d.parts.flatMap((p) => p.blocks).flatMap((b) => (b.kind === 'table' ? [normText(b.rows.slice(0, b.headerRows).flat().map((c) => inlineText(c.content)).join(''))] : [])).filter(Boolean)
    const repeated: string[] = []
    for (let again = true; again; ) {
      again = false
      for (const h of heads) {
        const rest = bagDiff(diff.extra, h)
        if (!rest.missing) {
          diff = { extra: rest.extra, missing: diff.missing }
          repeated.push(h)
          again = true
        }
      }
    }
    console.log(`独立量具（mutool）：PDF 里的字和 Doc 按字比；跨页重复的表头 ${repeated.length} 行`)
    expect(diff, '左边是 PDF 多出的字，右边是 Doc 里有、PDF 里没有的字').toEqual({ extra: '', missing: '' })
    // 跳过的块之外，整篇文字都排进去了
    const kept = new Set(d.parts.flatMap((p) => p.blocks.map((b) => b.id)))
    expect(doc.parts.flatMap((p) => p.blocks).filter((b) => !kept.has(b.id)).length).toBe(skipped.filter((s) => s.startsWith('块 ')).length)
  })
})

describe('命令行 ingest、label', () => {
  const nlfm = (...args: string[]) => {
    const res = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: process.env, timeout: 120_000 })
    return { code: res.status, out: res.stdout, err: res.stderr }
  }

  it('ingest：docx → 原始块 JSON，图片导出到指定目录；md 也行；不认识的文件报错', () => {
    const out = path.join(tmp, 'cli', 'raw.json')
    const res = nlfm('ingest', path.join(SAMPLE, 'sample.docx'), '--out', out, '--images', path.join(tmp, 'cli', 'img'), '--json')
    expect(res.code, res.err).toBe(0)
    const info = JSON.parse(res.out)
    expect(info.blocks).toBe(answer.length)
    expect(info.shapes).toMatchObject({ table: 4, image: 2 })
    expect(fs.readdirSync(path.join(tmp, 'cli', 'img')).sort()).toEqual(['image1.png', 'image2.png'])
    expect(JSON.parse(fs.readFileSync(out, 'utf8')).length).toBe(answer.length)
    // 不给 --images 时导出到 <out>.images/
    const md = nlfm('ingest', path.join(SAMPLE, 'sample.md'), '--out', path.join(tmp, 'cli', 'md.json'))
    expect(md.code, md.err).toBe(0)
    expect(md.out).toContain('已读入')
    expect(fs.existsSync(path.join(tmp, 'cli', 'md.images', 'fig1.png'))).toBe(true)
    const bad = nlfm('ingest', path.join(SAMPLE, 'make_sample.py'), '--out', path.join(tmp, 'cli', 'x.json'))
    expect(bad.code).toBe(1)
    expect(bad.err).toContain('不认识的文件类型')
    expect(nlfm('ingest', path.join(SAMPLE, 'sample.docx')).code).toBe(2)
  })

  it('label：原始块 → 有把握的标签 + 待定清单；补齐后 assemble 能用', () => {
    const raw = path.join(tmp, 'cli', 'raw.json')
    const out = path.join(tmp, 'cli', 'labels.json')
    const res = nlfm('label', raw, '--out', out, '--json')
    expect(res.code, res.err).toBe(0)
    const info = JSON.parse(res.out)
    expect(info.sure + info.pendingCount).toBe(answer.length)
    const sure: Record<string, string> = JSON.parse(fs.readFileSync(out, 'utf8'))
    const pending: { id: string; candidates: string[]; why: string }[] = JSON.parse(fs.readFileSync(path.join(tmp, 'cli', 'labels.pending.json'), 'utf8'))
    expect(pending.length).toBe(info.pendingCount)
    // 待定的用标准答案补上，交给 assemble
    const blocks: { id: string }[] = JSON.parse(fs.readFileSync(raw, 'utf8'))
    const full = { ...sure, ...Object.fromEntries(pending.map((p) => [p.id, answer[blocks.findIndex((b) => b.id === p.id)]!.role])) }
    fs.writeFileSync(path.join(tmp, 'cli', 'full.json'), JSON.stringify(full))
    const asm = nlfm('assemble', raw, path.join(tmp, 'cli', 'full.json'), '--out', path.join(tmp, 'cli', 'doc.json'), '--json')
    expect(asm.code, asm.err).toBe(0)
    expect(JSON.parse(asm.out).parts.map((p: { kind: string }) => p.kind)).toContain('references')
    // 只给有把握的那部分：装配报“没有标签”
    const part = nlfm('assemble', raw, out, '--out', path.join(tmp, 'cli', 'doc2.json'))
    expect(part.code).toBe(1)
    expect(part.err).toContain('没有标签')
  })
})
