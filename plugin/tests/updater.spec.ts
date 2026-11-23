import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it } from 'vitest'
import { UpdateBarView } from '../src/client/UpdateBar.tsx'
import { PLUGIN } from '../src/shared.ts'
import {
  type CommandRunner,
  discoverInstalledProfiles,
  parseGitHubSlug,
  sanitizeRemoteUrl,
  UpdaterController,
} from '../src/updater.ts'

const tmpDirs: string[] = []
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})

function mkRepoAndDsh() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-updater-'))
  tmpDirs.push(root)
  const repoRoot = path.join(root, 'repo')
  const dshHome = path.join(root, 'dsh')
  fs.mkdirSync(path.join(repoRoot, '.git'), { recursive: true })
  fs.mkdirSync(path.join(repoRoot, 'engine', 'node_modules'), { recursive: true })
  fs.mkdirSync(path.join(repoRoot, 'plugin', 'node_modules'), { recursive: true })
  fs.writeFileSync(path.join(repoRoot, 'engine', 'package.json'), '{"name":"nlfm-engine","license":"MIT"}\n')
  fs.writeFileSync(path.join(repoRoot, 'plugin', 'package.json'), `{"name":"${PLUGIN}","license":"MIT"}\n`)
  fs.writeFileSync(path.join(repoRoot, 'engine', 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')
  fs.writeFileSync(path.join(repoRoot, 'plugin', 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n')

  const thesisDir = path.join(dshHome, 'profiles', 'thesis')
  const otherDir = path.join(dshHome, 'profiles', 'plain')
  const bakDir = path.join(dshHome, 'profiles', 'thesis.bak-1')
  fs.mkdirSync(thesisDir, { recursive: true })
  fs.mkdirSync(otherDir, { recursive: true })
  fs.mkdirSync(bakDir, { recursive: true })
  fs.writeFileSync(
    path.join(thesisDir, 'package.json'),
    JSON.stringify({ dependencies: { [PLUGIN]: `file:${repoRoot}/plugin/${PLUGIN}-0.0.1.tgz` } }),
  )
  fs.writeFileSync(path.join(otherDir, 'package.json'), JSON.stringify({ dependencies: {} }))
  fs.writeFileSync(path.join(bakDir, 'package.json'), JSON.stringify({ dependencies: { [PLUGIN]: 'file:x.tgz' } }))
  return { repoRoot, dshHome }
}

describe('GitHub 自动更新与一键更新（UpdaterController + UpdateBarView）', () => {
  const AT = String.fromCharCode(64)

  it('剥离 HTTPS 远端 URL 凭据并准确提取 GitHub owner/repo 简写', () => {
    expect(sanitizeRemoteUrl(`https://user:demoCredValue${AT}github.com/acme/no-longer-formatting-more.git`)).toBe(
      'https://github.com/acme/no-longer-formatting-more',
    )
    expect(parseGitHubSlug(`git${AT}github.com:acme/no-longer-formatting-more.git`)).toBe('acme/no-longer-formatting-more')
    expect(parseGitHubSlug(`https://demoCred${AT}github.com/acme/no-longer-formatting-more.git`)).toBe('acme/no-longer-formatting-more')
  })

  it('discoverInstalledProfiles 只返回装了本插件的正式 profile，跳过备份与无关 profile', async () => {
    const { dshHome } = mkRepoAndDsh()
    expect(await discoverInstalledProfiles(dshHome)).toEqual(['thesis'])
  })

  it('远端有新提交时支持检查与一键更新（锁文件未变时跳过 pnpm install，自动重编打包并更新 profile）；脏工作树安全拦截', async () => {
    const { repoRoot, dshHome } = mkRepoAndDsh()
    let headSha = '1111111aaaaaaaabbbbbbbbccccccccdddddddd'
    const remoteSha = '2222222eeeeeeeffffffff0000000011111111'
    let isDirty = false
    const executed: string[] = []

    const runner: CommandRunner = async (cmd, args) => {
      const line = `${cmd} ${args.join(' ')}`
      executed.push(line)
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'HEAD') return { code: 0, stdout: `${headSha}\n`, stderr: '' }
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === '--abbrev-ref') return { code: 0, stdout: 'main\n', stderr: '' }
      if (cmd === 'git' && args[0] === 'remote') return { code: 0, stdout: `git${AT}github.com:acme/no-longer-formatting-more.git\n`, stderr: '' }
      if (cmd === 'git' && args[0] === 'status') return { code: 0, stdout: isDirty ? ' M plugin/src/index.ts\n' : '', stderr: '' }
      if (cmd === 'git' && args[0] === 'fetch') return { code: 0, stdout: '', stderr: '' }
      if (cmd === 'git' && args[0] === 'rev-parse' && args[1] === 'origin/main') return { code: 0, stdout: `${remoteSha}\n`, stderr: '' }
      if (cmd === 'git' && args[0] === 'rev-list') {
        return { code: 0, stdout: headSha === remoteSha ? '0\t0\n' : '0\t2\n', stderr: '' }
      }
      if (cmd === 'git' && args[0] === 'log') {
        return { code: 0, stdout: '2222222\tfeat: support auto update\n1999999\tfix: edge case\n', stderr: '' }
      }
      if (cmd === 'git' && args[0] === 'pull') {
        headSha = remoteSha
        return { code: 0, stdout: 'Fast-forward\n', stderr: '' }
      }
      if (cmd === 'pnpm' && args.includes('pack')) {
        fs.writeFileSync(path.join(repoRoot, 'plugin', `${PLUGIN}-0.0.1.tgz`), 'dummy-tgz')
        return { code: 0, stdout: '', stderr: '' }
      }
      return { code: 0, stdout: '', stderr: '' }
    }

    const ctl = new UpdaterController({ env: { repoRoot, dshHome }, runner })
    const st1 = await ctl.check({ fetchRemote: true })
    expect(st1.supported).toBe(true)
    expect(st1.repoSlug).toBe('acme/no-longer-formatting-more')
    expect(st1.behind).toBe(2)
    expect(st1.commits).toHaveLength(2)

    // 脏工作树时拒绝一键更新，保护本地未提交代码
    isDirty = true
    await expect(ctl.apply()).rejects.toThrow(/未提交的修改/)

    // 干净工作树时执行完整一键更新：git pull -> pnpm build -> pnpm pack -> dsh plugin --profile thesis add
    isDirty = false
    const applied = await ctl.apply()
    expect(applied.updated).toBe(true)
    expect(applied.status.currentShort).toBe('2222222')
    expect(applied.status.behind).toBe(0)
    expect(applied.status.updatedProfiles).toEqual(['thesis'])
    expect(applied.status.needsRestart).toBe(true)
    expect(executed.some((x) => x.includes('install --frozen-lockfile'))).toBe(false)
    expect(executed.some((x) => x.startsWith('dsh plugin --profile thesis add '))).toBe(true)

    // 自动更新开关持久化
    const toggled = await ctl.setAutoUpdate(false)
    expect(toggled.autoUpdate).toBe(false)
  })

  it('UpdateBarView 在无更新与有新版本时分别展示检查按钮与醒目一键更新胶囊', () => {
    const upToDateHtml = renderToStaticMarkup(
      createElement(UpdateBarView, {
        status: {
          supported: true,
          repoSlug: 'acme/no-longer-formatting-more',
          branch: 'main',
          currentShort: '77cd5c4',
          behind: 0,
          ahead: 0,
          dirty: false,
          commits: [],
          autoUpdate: true,
          updating: false,
          needsRestart: false,
        },
        onCheck: () => {},
        onApply: () => {},
        onToggleAuto: () => {},
      }),
    )
    expect(upToDateHtml).toContain('data-nlfm-update-check=""')
    expect(upToDateHtml).toContain('自动更新')

    const behindHtml = renderToStaticMarkup(
      createElement(UpdateBarView, {
        status: {
          supported: true,
          repoSlug: 'acme/no-longer-formatting-more',
          branch: 'main',
          currentShort: '77cd5c4',
          remoteShort: '99ab12e',
          behind: 3,
          ahead: 0,
          dirty: false,
          commits: [{ sha: '99ab12e', subject: 'feat: github auto update' }],
          autoUpdate: true,
          updating: false,
          needsRestart: false,
        },
        onCheck: () => {},
        onApply: () => {},
        onToggleAuto: () => {},
      }),
    )
    expect(behindHtml).toContain('发现新版本（+3）· 一键更新')
    expect(behindHtml).toContain('data-nlfm-update-apply=""')
  })
})
