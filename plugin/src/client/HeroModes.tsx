/**
 * 新会话页上的三个功能入口，和选好功能以后的交件区（client/Intake.tsx：两个位置分开交论文和格式要求）。
 *
 * 点卡片 = 对当前空白会话调 `agentPresets.select(sessionId, presetId)`；宿主只允许在第一轮之前换，进去之后就换不了。
 * 发出第一条消息后，宽屏上顺手打开右侧「排版」面板；窄屏上由会话顶栏的「排版面板」按钮一键打开。
 */
import { useEffect, useRef, useState } from 'react'
import { MODE_LABELS, MODES, type Mode, modeOfPreset, PRESET_IDS, type ProgressEvent, type SessionState } from '../shared.ts'
import { receive } from '../state.ts'
import css from './Hero.module.css'
import {
  type AgentPresetsRemote, AUTO_OPEN_MIN_WIDTH, type FileUploadLike, markSessionAutoOpen, openPanelTab, readDomTurnErrorText,
  scheduleAutoOpenPanel, type SessionSnapshotLike, type SessionsLike, type SidebarRight, triggerHostOpenSettings, type UseSessions,
} from './host.ts'
import { IntakeDock } from './Intake.tsx'
import { sayToSession } from './Panel.tsx'
import { api, checkModelPreflight } from './pdf.ts'
import { type RetryBanner, retryBannerOf } from './view.ts'

/** 做什么。 */
export const MODE_WHAT: Record<Mode, string> = {
  auto: '从读规范到验收一口气做完，只在必须你拿主意的时候停下来问你。',
  step: '只在三段之间停下来给你看：准备好的格式、排版循环的页面、交付前的成品。',
  check: '已经自己排好了？把PDF或Word文档交给我，逐项核对一遍，告诉你哪里不符，不改你的文件。',
}
/** 适合谁。 */
export const MODE_WHO: Record<Mode, string> = {
  auto: '适合想直接拿到排好的论文',
  step: '适合第一次用，或者导师对格式特别讲究',
  check: '适合交稿前最后核一遍',
}

/** 右侧面板的 tab 类型（client/index.ts 注册）。 */
export const PANEL_KIND = 'nlfm-panel'

interface DoorsProps {
  sessionId?: string
  session?: SessionSnapshotLike
  useSessions?: UseSessions
}

export function createModeDoors(
  remote: () => AgentPresetsRemote | undefined,
  sidebar: () => SidebarRight | undefined,
  services: { fileUpload: () => FileUploadLike | undefined; sessions: () => SessionsLike | undefined } = { fileUpload: () => undefined, sessions: () => undefined },
) {
  return function ModeDoors({ sessionId, session, useSessions }: DoorsProps) {
    const preset = useSessions ? useSessions((s) => {
      const v = sessionId ? s.byId[sessionId]?.projectionValues?.agentPreset : undefined
      return typeof v === 'string' ? v : undefined
    }) : undefined
    const [picked, setPicked] = useState<Mode>()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const sawBlank = useRef(false)
    const presetMode = modeOfPreset(preset)
    const current = picked ?? presetMode
    const blank = session?.blank === true && !session.promptAttempted

    // 宿主投影里的 preset 变化时清掉本地暂存，防止多标签页或外部切换造成模式与卡片显示脱节
    useEffect(() => {
      setPicked(undefined)
    }, [preset, sessionId])

    // 空白会话里发出第一条消息：宽屏上打开右侧面板，进度和结果都在那里
    useEffect(() => {
      if (blank) sawBlank.current = true
      else if (sawBlank.current && session?.promptAttempted && current && window.innerWidth >= AUTO_OPEN_MIN_WIDTH) {
        sawBlank.current = false
        openPanelTab(sidebar(), PANEL_KIND)
      }
    }, [blank, session?.promptAttempted, current])

    if (!sessionId) return null

    if (!blank) {
      if (!current) return null
      return (
        <SessionRetryDock
          key={`retry-${sessionId}`}
          sessionId={sessionId}
          mode={current}
          promptAttempted={Boolean(session?.promptAttempted)}
          useSessions={useSessions}
          sessions={services.sessions}
        />
      )
    }

    const pick = async (mode: Mode): Promise<void> => {
      const service = remote()
      if (!service) {
        setError('现在选不了，刷新页面再试')
        return
      }
      setBusy(true)
      setError('')
      try {
        const r = await service.select(sessionId, PRESET_IDS[mode])
        if (r.ok) setPicked(mode)
        else setError(r.error.message)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      } finally {
        setBusy(false)
      }
    }

    return (
      <div className={css.dock}>
        <Doors current={current} busy={busy} error={error} onPick={(m) => void pick(m)} />
        {current && (
          <IntakeDock
            key={sessionId}
            mode={current}
            sessionId={sessionId}
            fileUpload={services.fileUpload}
            sessions={services.sessions}
            ensurePreset={async (m) => {
              const svc = remote()
              if (svc) await svc.select(sessionId, PRESET_IDS[m]).catch(() => undefined)
            }}
            onStarted={() => {
              markSessionAutoOpen(sessionId)
              scheduleAutoOpenPanel(sidebar, PANEL_KIND)
            }}
          />
        )}
      </div>
    )
  }
}

/** 三张卡片本身（无状态，方便测试）。 */
export function Doors({ current, busy, error, onPick }: { current: Mode | undefined; busy: boolean; error: string; onPick: (m: Mode) => void }) {
  return (
    <section className={css.doors} aria-label="这次想怎么做" data-nlfm-hero-modes="">
      <p className={css.head}>这次想怎么做<span className={css.headHint}>（开始后锁定，换功能请新建会话）</span></p>
      <div className={css.grid}>
        {MODES.map((mode) => {
          const on = current === mode
          return (
            <button
              key={mode}
              type="button"
              className={[css.door, mode === 'auto' ? css.main : '', on ? css.on : ''].filter(Boolean).join(' ')}
              data-nlfm-mode={mode}
              aria-pressed={on}
              disabled={busy}
              onClick={() => onPick(mode)}
            >
              <span className={css.top}>
                <b>{MODE_LABELS[mode]}</b>
                {on && <i className={css.mark}>已选</i>}
              </span>
              <span className={css.what}>{MODE_WHAT[mode]}</span>
              <span className={css.who}>{MODE_WHO[mode]}</span>
            </button>
          )
        })}
      </div>
      {current && <p className={css.picked1}>{MODE_LABELS[current]}：{MODE_WHAT[current]}</p>}
      {error && <p role="alert" className={css.error}>{error}</p>}
    </section>
  )
}

/** 占住 dsh 自带的 preset chip 的位置：有会话时什么也不画（卡片在输入框上方），没有会话时提示先选工作区。 */
export function HeroSeat({ sessionId }: { sessionId?: string }) {
  if (sessionId) return null
  return <span className={css.seat}>先选工作区，再选这次怎么做</span>
}

/** 对话输入框正上方的失败/中断重试横幅（无状态，方便单测）。 */
export function RetryDockView({
  banner,
  busy,
  manualTip,
  onRetry,
  onOpenSettings,
}: {
  banner: RetryBanner
  busy?: boolean
  manualTip?: string
  onRetry: () => void
  onOpenSettings?: () => void
}) {
  const isErrorTone = banner.kind === 'auth' || banner.kind === 'quota' || banner.kind === 'error'
  return (
    <div className={css.dock}>
      <section
        className={[css.retryDock, isErrorTone ? css.retryError : css.retryPaused].join(' ')}
        role="region"
        aria-label="重试当前步骤"
        data-nlfm-retry-dock={banner.kind}
      >
        <div className={css.retryBody}>
          <b className={css.retryTitle}>{banner.title}</b>
          <p className={css.retrySub}>{banner.detail}</p>
          {manualTip && <p className={css.retryManual}>{manualTip}</p>}
        </div>
        <div className={css.retryActs}>
          {banner.showOpenSettings && onOpenSettings && (
            <button
              type="button"
              className={css.retryGhost}
              data-nlfm-open-settings=""
              disabled={busy}
              onClick={onOpenSettings}
            >
              打开模型设置
            </button>
          )}
          <button
            type="button"
            className={css.retryBtn}
            data-nlfm-retry-btn=""
            disabled={busy}
            onClick={onRetry}
          >
            {busy ? '正在重试…' : banner.buttonLabel}
          </button>
        </div>
      </section>
    </div>
  )
}

function SessionRetryDock({
  sessionId,
  mode,
  promptAttempted,
  useSessions,
  sessions,
}: {
  sessionId: string
  mode: Mode
  promptAttempted: boolean
  useSessions?: UseSessions
  sessions: () => SessionsLike | undefined
}) {
  const running = useSessions ? useSessions((s) => s.byId[sessionId]?.running === true) : false
  const [state, setState] = useState<SessionState>()
  const [domErr, setDomErr] = useState('')
  const [retrying, setRetrying] = useState(false)
  const [manualTip, setManualTip] = useState('')

  useEffect(() => {
    if (running) {
      setRetrying(false)
      setManualTip('')
      setDomErr('')
    }
  }, [running])

  useEffect(() => {
    let alive = true
    if (typeof fetch === 'function') {
      fetch(api(`state?session=${encodeURIComponent(sessionId)}&mode=${mode}`))
        .then(async (r) => {
          const j = (await r.json()) as { ok: boolean; state?: SessionState }
          if (alive && j.ok && j.state) {
            setState((cur) => (cur && cur.session === j.state!.session && cur.rev > j.state!.rev ? cur : j.state))
          }
        })
        .catch(() => undefined)
    }
    if (!running && typeof document !== 'undefined') {
      const scan = () => {
        if (!alive) return
        setDomErr(readDomTurnErrorText(document))
      }
      scan()
      const timer = setTimeout(scan, 150)
      return () => {
        alive = false
        clearTimeout(timer)
      }
    }
    return () => {
      alive = false
    }
  }, [sessionId, mode, running])

  useEffect(() => {
    if (typeof EventSource !== 'function') return undefined
    let source: EventSource | undefined
    try {
      source = new EventSource(api(`events?session=${encodeURIComponent(sessionId)}`))
      source.onmessage = (m: MessageEvent<string>) => {
        try {
          const e = JSON.parse(m.data) as ProgressEvent
          if (e.kind === 'state') {
            setState((cur) => receive(cur, e))
          }
        } catch {
          // 忽略坏帧
        }
      }
    } catch {
      // 测试环境无 EventSource 时忽略
    }
    return () => {
      source?.close()
    }
  }, [sessionId])

  if (running) return null
  const banner = retryBannerOf(state, {
    sessionRunning: false,
    promptAttempted,
    ...(domErr ? { domTurnErrorText: domErr } : {}),
  })
  if (!banner) return null

  const handleRetry = async () => {
    setRetrying(true)
    setManualTip('')
    const pre = await checkModelPreflight(sessionId)
    if (!pre.ok) {
      setRetrying(false)
      setManualTip(pre.error ?? '当前模型仍不可用，请先点「打开模型设置」检查API密钥或登录状态后再重试。')
      return
    }
    const ok = await sayToSession(sessions(), sessionId, banner.prompt)
    if (!ok) {
      setRetrying(false)
      setManualTip('请在下方输入框发一句“继续”，排版员就会直接接着跑。')
    }
  }

  return (
    <RetryDockView
      banner={banner}
      busy={retrying}
      {...(manualTip ? { manualTip } : {})}
      onRetry={() => void handleRetry()}
      onOpenSettings={() => {
        if (!triggerHostOpenSettings(typeof document !== 'undefined' ? document : undefined, { preferModels: true })) {
          setManualTip('请点左下角「设置 → 模型」检查或填写API密钥。')
        }
      }}
    />
  )
}
