/**
 * GitHub 自动更新开关与一键更新状态条（纯视图 + 连接宿主组件）。
 * - 发现远端有新提交时醒目展示「发现新版本（+N）· 一键更新」胶囊按钮；
 * - 无新提交时低调展示当前提交短哈希、「检查更新」按钮与「GitHub自动更新」勾选开关；
 * - 更新完成后支持一键刷新前端页面生效（若宿主端模块亦有变更则温和提示空闲时重启 dsh）。
 */
import { useCallback, useEffect, useState } from 'react'
import type { UpdateStatus } from '../shared.ts'
import css from './Hero.module.css'
import { api } from './pdf.ts'

export function UpdateBarView({
  status,
  busy,
  justUpdated,
  localError,
  onCheck,
  onApply,
  onToggleAuto,
  onReloadPage,
}: {
  status: UpdateStatus | undefined
  busy?: 'checking' | 'applying'
  justUpdated?: boolean
  localError?: string
  onCheck: () => void
  onApply: () => void
  onToggleAuto: (next: boolean) => void
  onReloadPage?: () => void
}) {
  if (!status || !status.supported) return null
  const updating = busy === 'applying' || status.updating
  const checking = busy === 'checking'
  const err = localError || status.error
  const commitTip = status.commits.length
    ? `待更新内容：\n${status.commits.map((c) => `· ${c.sha} ${c.subject}`).join('\n')}`
    : undefined

  return (
    <div className={css.updateBar} data-nlfm-updater="">
      <span className={css.updateMeta}>
        <span className={css.updateRepo}>
          {status.repoSlug ? `GitHub · ${status.repoSlug}` : 'GitHub仓库'}
          {status.currentShort ? ` (${status.currentShort})` : ''}
        </span>
        <label className={css.updateAutoLabel} title="开启后会在空闲且本地无未提交修改时自动从GitHub拉取并编译最新插件">
          <input
            type="checkbox"
            checked={status.autoUpdate}
            disabled={updating}
            data-nlfm-update-auto=""
            onChange={(e) => onToggleAuto(e.currentTarget.checked)}
          />
          <span>自动更新</span>
        </label>
      </span>

      <span className={css.updateActions}>
        {updating ? (
          <span className={css.updatePhase} role="status" data-nlfm-update-phase="">
            {status.phase || '正在从GitHub拉取并编译更新…'}
          </span>
        ) : justUpdated || status.needsRestart ? (
          <>
            <span className={css.updateDone}>
              已更新至{status.currentShort ?? '最新版'}
              {status.needsRestart ? '（引擎已热刷新，空闲时重启dsh可刷新宿主路由）' : ''}
            </span>
            {onReloadPage && (
              <button type="button" className={css.updatePrimaryBtn} data-nlfm-update-reload="" onClick={onReloadPage}>
                刷新页面
              </button>
            )}
          </>
        ) : status.behind > 0 ? (
          <button
            type="button"
            className={css.updatePrimaryBtn}
            disabled={status.dirty}
            title={status.dirty ? '本地仓库有未提交的修改，请先提交后再更新' : commitTip}
            data-nlfm-update-apply=""
            onClick={onApply}
          >
            发现新版本（+{status.behind}）· 一键更新
          </button>
        ) : (
          <button
            type="button"
            className={css.updateGhostBtn}
            disabled={checking}
            data-nlfm-update-check=""
            onClick={onCheck}
          >
            {checking ? '正在检查…' : '检查更新'}
          </button>
        )}
      </span>
      {err && <span className={css.updateErr} role="alert">{err}</span>}
    </div>
  )
}

export function UpdateBar() {
  const [status, setStatus] = useState<UpdateStatus>()
  const [busy, setBusy] = useState<'checking' | 'applying'>()
  const [justUpdated, setJustUpdated] = useState(false)
  const [localError, setLocalError] = useState<string>()

  const load = useCallback(async (forceCheck = false) => {
    if (typeof fetch !== 'function') return
    if (forceCheck) setBusy('checking')
    setLocalError(undefined)
    try {
      const r = await fetch(api(forceCheck ? 'update?check=1' : 'update'))
      const json = (await r.json()) as { ok: boolean; status?: UpdateStatus; error?: string }
      if (json.ok && json.status) setStatus(json.status)
      else if (forceCheck && json.error) setLocalError(json.error)
    } catch (err) {
      if (forceCheck) setLocalError(err instanceof Error ? err.message : String(err))
    } finally {
      if (forceCheck) setBusy(undefined)
    }
  }, [])

  useEffect(() => {
    void load(false)
  }, [load])

  // 当后端处于后台自动更新中时，每 1.5s 轮询阶段文案直到结束
  useEffect(() => {
    if (!status?.updating && busy !== 'applying') return undefined
    const t = setInterval(() => {
      void fetch(api('update'))
        .then((r) => r.json() as Promise<{ ok: boolean; status?: UpdateStatus }>)
        .then((j) => {
          if (j.ok && j.status) setStatus(j.status)
        })
        .catch(() => undefined)
    }, 1500)
    return () => clearInterval(t)
  }, [status?.updating, busy])

  const applyNow = async () => {
    setBusy('applying')
    setLocalError(undefined)
    try {
      const r = await fetch(api('update'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply' }),
      })
      const json = (await r.json()) as { ok: boolean; updated?: boolean; status?: UpdateStatus; error?: string }
      if (!json.ok) throw new Error(json.error ?? `HTTP ${r.status}`)
      if (json.status) setStatus(json.status)
      if (json.updated) setJustUpdated(true)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(undefined)
    }
  }

  const toggleAuto = async (autoUpdate: boolean) => {
    setLocalError(undefined)
    setStatus((s) => (s ? { ...s, autoUpdate } : s))
    try {
      const r = await fetch(api('update'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'settings', autoUpdate }),
      })
      const json = (await r.json()) as { ok: boolean; status?: UpdateStatus; error?: string }
      if (json.ok && json.status) setStatus(json.status)
      else if (!json.ok && json.error) setLocalError(json.error)
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <UpdateBarView
      status={status}
      {...(busy ? { busy } : {})}
      {...(justUpdated ? { justUpdated } : {})}
      {...(localError ? { localError } : {})}
      onCheck={() => void load(true)}
      onApply={() => void applyNow()}
      onToggleAuto={(v) => void toggleAuto(v)}
      onReloadPage={typeof window !== 'undefined' ? () => window.location.reload() : undefined}
    />
  )
}
