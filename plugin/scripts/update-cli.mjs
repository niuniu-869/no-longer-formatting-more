#!/usr/bin/env node
/**
 * 命令行一键更新与自动更新配置入口（由根目录 `./nlfm update` 调用）：
 *   ./nlfm update                  # 从 GitHub 拉取最新提交、按需装依赖、重编插件并更新本机所有已装本插件的 DSH profile
 *   ./nlfm update --check          # 只检查 GitHub 远端是否有新提交，不修改本地文件
 *   ./nlfm update --profile <名字> # 只更新指定的 DSH profile（可重复传多个）
 *   ./nlfm update --force          # 即使远端无新提交也强制重新打包并覆盖安装插件
 *   ./nlfm update --auto on|off    # 开启或关闭 DSH 后台自动从 GitHub 更新
 *   ./nlfm update --json           # 输出结构化 JSON 结果
 */
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { UpdaterController } from '../src/updater.ts'

const args = process.argv.slice(2)
const hasFlag = (f) => args.includes(f)
const jsonMode = hasFlag('--json')
const checkOnly = hasFlag('--check')
const forceRebuild = hasFlag('--force')

if (hasFlag('--help') || hasFlag('-h')) {
  console.log([
    '用法：',
    '  ./nlfm update                  从GitHub拉取最新代码并一键更新引擎与所有已安装的DSH profile',
    '  ./nlfm update --check          只检查GitHub远端是否有新版本',
    '  ./nlfm update --profile <名>   只更新指定的DSH profile',
    '  ./nlfm update --force          强制重新编译打包并覆盖安装插件',
    '  ./nlfm update --auto on|off    开启或关闭DSH网页服务后台自动更新',
    '  ./nlfm update --json           输出JSON格式结果',
  ].join('\n'))
  process.exit(0)
}

const profiles = []
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--profile' && args[i + 1]) {
    profiles.push(args[i + 1])
    i += 1
  }
}

let autoSetting
const autoIdx = args.indexOf('--auto')
if (autoIdx >= 0) {
  const val = (args[autoIdx + 1] ?? '').toLowerCase()
  if (val === 'on' || val === 'true' || val === '1') autoSetting = true
  else if (val === 'off' || val === 'false' || val === '0') autoSetting = false
  else {
    console.error('参数错误：--auto 请传 on 或 off')
    process.exit(2)
  }
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const updater = new UpdaterController({ env: { repoRoot } })

try {
  if (autoSetting !== undefined) {
    const st = await updater.setAutoUpdate(autoSetting, () => false)
    if (jsonMode) console.log(JSON.stringify({ ok: true, autoUpdate: st.autoUpdate, status: st }, null, 2))
    else console.log(`GitHub后台自动更新已${st.autoUpdate ? '开启' : '关闭'}。`)
    if (!checkOnly && args.length === 2) process.exit(0)
  }

  if (checkOnly) {
    const st = await updater.check({ fetchRemote: true })
    if (jsonMode) {
      console.log(JSON.stringify({ ok: true, status: st }, null, 2))
    } else if (!st.supported) {
      console.error(st.reason ?? '当前目录不支持Git更新检查')
      process.exit(1)
    } else if (st.error) {
      console.error(`检查失败：${st.error}`)
      process.exit(1)
    } else if (st.behind > 0) {
      console.log(`发现GitHub新版本：落后 ${st.behind} 个提交（本地 ${st.currentShort} → 远端 ${st.remoteShort}）`)
      for (const c of st.commits) console.log(`  - ${c.sha} ${c.subject}`)
      console.log('运行 `./nlfm update` 即可一键更新。')
    } else {
      console.log(`已是最新版本（${st.branch}@${st.currentShort}，后台自动更新：${st.autoUpdate ? '开' : '关'}）。`)
    }
    process.exit(0)
  }

  const res = await updater.apply({
    ...(profiles.length ? { profiles } : {}),
    ...(forceRebuild ? { forceRebuild: true } : {}),
  })
  if (jsonMode) {
    console.log(JSON.stringify({ ok: true, updated: res.updated, status: res.status }, null, 2))
  } else if (!res.updated) {
    console.log(`当前已是GitHub最新版本（${res.status.branch}@${res.status.currentShort}），无需更新。`)
  } else {
    const list = res.status.updatedProfiles?.length ? `，已同步更新DSH profile：${res.status.updatedProfiles.join('、')}` : ''
    console.log(`更新完成：已升级至 ${res.status.branch}@${res.status.currentShort}${list}。`)
    if (res.status.updatedProfiles?.length) {
      console.log('若 dsh 正在后台运行，空闲时重启对应 dsh 进程即可加载最新宿主路由（排版引擎与前端页面支持即刻刷新）。')
    }
  }
} catch (err) {
  const msg = err instanceof Error ? err.message : String(err)
  if (jsonMode) console.log(JSON.stringify({ ok: false, error: msg }, null, 2))
  else console.error(`一键更新失败：${msg}`)
  process.exit(1)
}
