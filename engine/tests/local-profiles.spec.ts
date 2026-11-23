// 本机档案的登记约定（SPEC 3.4“档案放在哪”，src/profiles/index.ts）：NLFM_LOCAL_PROFILES 指的目录（没设是 engine/local-profiles/）
// 的 index 导出 profiles，引擎加载时登记进 BUILTIN_PROFILES；设成空串不登记；目录在却读不了、重名的报错。档案是合成的。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { BUILTIN_PROFILES, genericCn, LOCAL_PROFILES } from '../src/profiles/index.ts'

const BIN = path.resolve(import.meta.dirname, '../bin/nlfm')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-local-profiles-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

/** 一个本机档案目录：index.mjs 导出给定的档案。 */
function dirWith(name: string, profiles: unknown[] | undefined): string {
  const d = path.join(tmp, name)
  fs.mkdirSync(d)
  if (profiles) fs.writeFileSync(path.join(d, 'index.mjs'), `export const profiles = ${JSON.stringify(profiles)}\n`)
  return d
}
const nlfm = (env: string | undefined, ...args: string[]) => {
  const e = { ...process.env }
  if (env === undefined) delete e.NLFM_LOCAL_PROFILES
  else e.NLFM_LOCAL_PROFILES = env
  const r = spawnSync(process.execPath, [BIN, ...args], { encoding: 'utf8', env: e, timeout: 60_000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
const demo = { ...genericCn, id: 'demo-local', name: '示例大学硕士学位论文' }

describe('本机档案的登记', () => {
  it('登记了的都在 BUILTIN_PROFILES 里，排在随包的后面', () => {
    const ids = Object.keys(BUILTIN_PROFILES)
    for (const id of LOCAL_PROFILES.ids) expect(BUILTIN_PROFILES[id], id).toBeDefined()
    expect(ids.slice(0, 3)).toEqual(['generic-cn', 'zju-graduate', 'zju-undergraduate'])
    expect(ids.slice(3)).toEqual([...LOCAL_PROFILES.ids])
  })

  it('NLFM_LOCAL_PROFILES 指的目录：index 导出的档案登记进来，命令行按名字取得到', () => {
    const d = dirWith('ok', [demo])
    const r = nlfm(d, 'profile', 'demo-local', '--json')
    expect(r.code, r.err).toBe(0)
    expect(JSON.parse(r.out)).toMatchObject({ id: 'demo-local', name: '示例大学硕士学位论文' })
    expect(JSON.parse(r.out).items).toHaveLength(genericCn.items.length)
  })

  it('设成空串不登记：只剩随包的档案', () => {
    const r = nlfm('', 'profile')
    expect(r.code).toBe(2)
    expect(r.err).toContain('内置：generic-cn、zju-graduate、zju-undergraduate')
    expect(r.err).not.toMatch(/内置：[^\n]*、[^、\n]*、[^、\n]*、/)
  })

  it('指的目录不在、没有 index，或档案不合格、和随包的重名：报错，不悄悄少一份', () => {
    expect(nlfm(dirWith('empty', undefined), 'profile', 'generic-cn').err).toContain('没有 index.ts')
    expect(nlfm(dirWith('dup', [{ ...genericCn }]), 'profile', 'generic-cn').err).toContain('和随包的档案重名')
    expect(nlfm(dirWith('bad', [{ ...demo, items: [{ ...genericCn.items[0]!, part: '章标题' }] }]), 'profile', 'generic-cn').err).toContain('不合格')
    expect(nlfm(path.join(tmp, 'missing'), 'profile', 'generic-cn').err).toContain('本机档案目录不在')
  })
})
