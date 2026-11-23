// 命令行：子命令的输入输出都是文件。排版那一条要起浏览器，需要 NLFM_FONTS；样例全是合成文字。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { RawBlock } from '../src/model.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const BIN = path.resolve(import.meta.dirname, '../bin/nlfm')
const FONTS = process.env.NLFM_FONTS
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-cli-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

const nlfm = (...args: string[]) => {
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: process.env, timeout: 170_000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}

const FILLER = '这是一段合成的样例正文，用来检查命令行能不能把文档排成 PDF，数字 2026 和 Latin 文字也在里面。'
const raw: RawBlock[] = [
  { id: 'a1', content: [{ t: 'text', text: '第一章 合成样例' }], clues: { style: 'Heading 1', outline: 1 } },
  { id: 'a2', content: [{ t: 'text', text: FILLER.repeat(3) }, { t: 'cite', text: '[1]' }, { t: 'text', text: '。' }], clues: { style: 'Normal' } },
  { id: 'a3', content: [{ t: 'text', text: '1.1 第一节' }], clues: { style: 'Heading 2', outline: 2 } },
  { id: 'a4', content: [{ t: 'text', text: FILLER.repeat(8) }], clues: { style: 'Normal' } },
  { id: 'a5', content: [{ t: 'text', text: '1.1.1 第一目' }], clues: { style: 'Heading 3', outline: 3 } },
  { id: 'a6', content: [{ t: 'text', text: FILLER.repeat(2) }], clues: { style: 'Normal' } },
]
const labels = { a1: 'heading1', a2: 'body', a3: 'heading2', a4: 'body', a5: 'heading3', a6: 'body' }

describe('nlfm 命令行', () => {
  it('不带子命令给用法，退出码 2；不认识的子命令也是 2', () => {
    expect(nlfm().code).toBe(2)
    const r = nlfm('frobnicate')
    expect(r.code).toBe(2)
    expect(r.err).toContain('不认识的子命令')
  })

  it('roles、profile 输出 JSON', () => {
    const roles = nlfm('roles', '--json')
    expect(roles.code).toBe(0)
    expect(JSON.parse(roles.out).heading1).toBe('一级标题（章）')
    const prof = nlfm('profile', BASE.id, '--json')
    expect(prof.code).toBe(0)
    expect(JSON.parse(prof.out).id).toBe(BASE.id)
    const bad = path.join(dir, 'bad.json')
    fs.writeFileSync(bad, JSON.stringify({ id: 'x', name: 'x', version: '1', basis: 'x', items: [{ id: 'a', part: '正文', prop: '字号', say: '七号', value: '七号', unit: '字号名', source: { kind: 'user' } }] }))
    expect(nlfm('profile', bad).code).toBe(1)
  })

  it('assemble：原始块 + 标签 → Doc', () => {
    fs.writeFileSync(path.join(dir, 'raw.json'), JSON.stringify(raw))
    fs.writeFileSync(path.join(dir, 'labels.json'), JSON.stringify(labels))
    const r = nlfm('assemble', path.join(dir, 'raw.json'), path.join(dir, 'labels.json'), '--out', path.join(dir, 'doc.json'), '--json')
    expect(r.code, r.err).toBe(0)
    expect(JSON.parse(r.out).parts).toEqual([{ kind: 'chapter', id: 'a1', blocks: 6 }])
    const doc = JSON.parse(fs.readFileSync(path.join(dir, 'doc.json'), 'utf8'))
    expect(doc.parts[0].blocks[2]).toMatchObject({ kind: 'heading', level: 2, label: '1.1' })
    // 标签不全时报错，退出码 1
    fs.writeFileSync(path.join(dir, 'labels-bad.json'), JSON.stringify({ ...labels, a6: '正文' }))
    const bad = nlfm('assemble', path.join(dir, 'raw.json'), path.join(dir, 'labels-bad.json'), '--out', path.join(dir, 'x.json'))
    expect(bad.code).toBe(1)
    expect(bad.err).toContain('不在取值表里')
  })

  it.skipIf(!HAS_BASE || !FONTS)(baseTitle('render：Doc + 档案名 → PDF 和对照表；measure 能读回来'), () => {
    const out = path.join(dir, 'out', 'doc.pdf')
    const r = nlfm('render', path.join(dir, 'doc.json'), '--profile', BASE.id, '--out', out, '--fonts', FONTS!, '--json')
    expect(r.code, r.err).toBe(0)
    const res = JSON.parse(r.out)
    expect(res.text.same).toBe(true)
    expect(res.calibration.converged).toBe(true)
    expect(res.pages).toBeGreaterThanOrEqual(1)
    expect(fs.readFileSync(out).subarray(0, 5).toString()).toBe('%PDF-')
    const map = JSON.parse(fs.readFileSync(path.join(dir, 'out', 'doc.map.json'), 'utf8'))
    expect(map.entries.map((e: { id: string }) => e.id)).toEqual(['a1', 'a2', 'a3', 'a4', 'a5', 'a6'])
    expect(map.entries[0].segments[0].baselines[0]).toBeCloseTo(117, 1)
    expect(res.stats.gaps['正文>二级标题'][0]).toBeCloseTo(52, 1)
    const m = nlfm('measure', out, '--json')
    expect(m.code).toBe(0)
    expect(JSON.parse(m.out)[0].lines[0].text).toContain('第一章')
  })
})
