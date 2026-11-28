/**
 * 浏览器端入口：
 * - 右侧「排版」面板（tab 类型 + 正文）：成品页面预览、下载栏、需要你复核清单、可点改的格式清单、要你定的事、实时进度墙；
 * - 新会话页的三个功能入口和交件区（两个位置分开交论文和格式要求）：挂在 `conversation.input.dock`；
 * - 对话交付卡片上的「下载」按钮：挂在 `deliverables.file.actions`（解决无桌面Linux环境无法打开交付物的问题）；
 * - 右侧文件预览顶栏上的「下载到本地」按钮：挂在 `sidebar.right.tab.document.actions`；
 * - 会话顶栏 `conversation.session.header.actions`：提示“换功能请新建会话”、窄屏一键打开「排版面板」、运行中拦截误按 Esc 并给出即时停止反馈。
 */
import { createElement, useEffect, useRef, useState } from 'react'
import { type Mode, modeOfPreset, type ProgressEvent, type SessionState, type UpdateStatus } from '../shared.ts'
import { receive } from '../state.ts'
import { createModeDoors, HeroSeat, PANEL_KIND } from './HeroModes.tsx'
import {
  clearSubagentUserOpenMarks, type ClientContext, collapseExpandedLeftSidebarOnNarrow, consumeSessionAutoOpen,
  dismissSubagentPopovers, type FileUploadLike, findSubagentTrigger, hasOpenBlockingOverlay, notifyPanelVisibility,
  scheduleAutoOpenPanel, type SessionsLike, type SidebarRight, triggerHostNewSession, type UseSessions,
} from './host.ts'
import { createPanel, sayToSession } from './Panel.tsx'
import css from './Panel.module.css'
import { api, checkModelPreflight, downloadIndexUrl, downloadUrl } from './pdf.ts'
import { retryBannerOf } from './view.ts'

export const inject = ['slots', 'sidebarRightTabs', 'sidebarRight', 'remote', 'remote.agentPresets']

export const PANEL_TAB = 'dsh-plugin-no-longer-formatting-more/panel'
export { PANEL_KIND }
const DOORS_ID = 'nlfm-modes'

/** 对话交付物卡片右侧的「下载」按钮（deliverables.file.actions）。 */
function DeliverableDownloadAction(props: { sessionId?: string; actionUrl?: string; useSessions?: UseSessions }) {
  const { sessionId, actionUrl, useSessions } = props
  const preset = useSessions ? useSessions((s) => {
    const v = sessionId ? s.byId[sessionId]?.projectionValues?.agentPreset : undefined
    return typeof v === 'string' ? v : undefined
  }) : undefined
  if (!sessionId || !actionUrl || !modeOfPreset(preset)) return null
  let index: number | undefined
  try {
    const q = actionUrl.includes('?') ? actionUrl.slice(actionUrl.indexOf('?')) : ''
    const raw = new URLSearchParams(q).get('index')
    if (raw !== null && /^\d+$/.test(raw)) index = Number(raw)
  } catch {
    return null
  }
  if (index === undefined) return null
  return createElement(
    'a',
    {
      href: downloadIndexUrl(sessionId, index),
      download: true,
      className: css.cardDlBtn,
      'data-nlfm-card-download': index,
      onClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
      title: '下载到本地',
    },
    '下载',
  )
}

/** 右侧通用文档预览顶栏的「下载到本地」按钮（sidebar.right.tab.document.actions）。 */
function DocPreviewDownloadAction(props: { sessionId?: string; absolutePath?: string }) {
  const { sessionId, absolutePath } = props
  if (!sessionId || !absolutePath) return null
  const norm = absolutePath.replace(/\\/g, '/')
  const marker = `/.nlfm/${sessionId}/`
  const idx = norm.lastIndexOf(marker)
  if (idx < 0) return null
  const fileName = norm.slice(idx + marker.length)
  if (!fileName || fileName.includes('/')) return null
  return createElement(
    'a',
    {
      href: downloadUrl(sessionId, fileName),
      download: true,
      className: css.cardDlBtn,
      'data-nlfm-doc-download': fileName,
    },
    '下载到本地',
  )
}

export interface EscapeGuardOptions {
  isLive: () => boolean
  isEscAsking: () => boolean
  setEscAsk: (v: boolean) => void
  isBackground?: () => boolean
  target?: {
    addEventListener(type: string, listener: (e: KeyboardEvent) => void, options?: boolean): void
    removeEventListener(type: string, listener: (e: KeyboardEvent) => void, options?: boolean): void
  }
  doc?: Document
}

/**
 * 在 window 捕获阶段安装 Escape 防误触拦截：
 * - 忽略左侧工作区常驻的会话列表 `[role="tree"]`；
 * - 若有真正打开的模态框、下拉菜单或已展开的子智能体浮层，先收起子智能体浮层并放行；
 * - 否则拦截裸 Escape 弹出顶栏停止确认条；确认条已弹出时再按 Escape 收起确认条而不误杀会话。
 */
export function installEscapeGuard(opts: EscapeGuardOptions): () => void {
  const win = opts.target ?? (typeof window !== 'undefined' ? window : undefined)
  if (!win) return () => {}
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    if (opts.isBackground?.()) return
    if (!opts.isLive()) {
      dismissSubagentPopovers(opts.doc)
      return
    }
    if (opts.isEscAsking()) {
      e.preventDefault()
      e.stopPropagation()
      opts.setEscAsk(false)
      return
    }
    if (hasOpenBlockingOverlay(opts.doc)) {
      dismissSubagentPopovers(opts.doc)
      return
    }
    dismissSubagentPopovers(opts.doc)
    e.preventDefault()
    e.stopPropagation()
    opts.setEscAsk(true)
  }
  win.addEventListener('keydown', onKeyDown, true)
  return () => win.removeEventListener('keydown', onKeyDown, true)
}

/**
 * 跟踪用户是否主动点击 `button[aria-haspopup="tree"]`：
 * - 非用户点击（鼠标悬停或子代理动态产生）绝不置 `data-nlfm-subagent-open="1"`，配合 CSS 隐藏浮层；
 * - 用户主动点击未打开的该按钮时，在按钮和 `document.body` 上标 `data-nlfm-subagent-open="1"` 与 `data-nlfm-user-opened="1"`；
 * - 再次点击该按钮、点击浮层外部、按 Esc 时，清除标记并调用 `dismissSubagentPopovers`。
 */
export function installSubagentPopoverGuard(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): () => void {
  if (!doc?.body) return () => {}
  doc.body.setAttribute('data-nlfm-active', '1')
  dismissSubagentPopovers(doc)

  const onHover = (e: Event) => {
    const t = e.target as Element | null
    const trigger = findSubagentTrigger(t)
    if (trigger && doc.body.getAttribute('data-nlfm-subagent-open') !== '1') {
      e.stopPropagation()
    }
  }

  const onClickCapture = (e: MouseEvent) => {
    const t = e.target as Element | null
    const trigger = findSubagentTrigger(t)
    if (trigger) {
      const wasUserOpen =
        doc.body.getAttribute('data-nlfm-subagent-open') === '1' &&
        trigger.getAttribute('data-nlfm-user-opened') === '1'
      if (!wasUserOpen) {
        clearSubagentUserOpenMarks(doc)
        trigger.setAttribute('data-nlfm-user-opened', '1')
        trigger.setAttribute('data-nlfm-subagent-open', '1')
        doc.body.setAttribute('data-nlfm-subagent-open', '1')
      } else {
        e.preventDefault()
        e.stopPropagation()
        dismissSubagentPopovers(doc)
      }
      return
    }
    // 点击在浮层 portal（body > div:not(#root) 内的 [role="tree"] 或 [role="dialog"] 菜单）内部时保留，否则关闭
    if (doc.body.getAttribute('data-nlfm-subagent-open') === '1') {
      const inPortalMenu = Boolean((t?.closest?.('[role="tree"]') || t?.closest?.('[role="dialog"]')) && !t?.closest?.('#root'))
      if (!inPortalMenu) {
        dismissSubagentPopovers(doc)
      }
    }
  }

  const onKeyDownCapture = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && doc.body.getAttribute('data-nlfm-subagent-open') === '1') {
      queueMicrotask(() => clearSubagentUserOpenMarks(doc))
    }
  }

  doc.addEventListener('mouseover', onHover, true)
  doc.addEventListener('pointerover', onHover, true)
  doc.addEventListener('click', onClickCapture, true)
  doc.addEventListener('keydown', onKeyDownCapture, true)
  return () => {
    doc.removeEventListener('mouseover', onHover, true)
    doc.removeEventListener('pointerover', onHover, true)
    doc.removeEventListener('click', onClickCapture, true)
    doc.removeEventListener('keydown', onKeyDownCapture, true)
    clearSubagentUserOpenMarks(doc)
    doc.body?.removeAttribute?.('data-nlfm-active')
  }
}

function findLiveHostStopButton(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): HTMLButtonElement | undefined {
  if (!doc) return undefined
  const selector = 'button[aria-label*="停止"], button[aria-label*="Stop"], [data-composer-stop]'
  if (typeof doc.querySelectorAll === 'function') {
    const list = doc.querySelectorAll<HTMLButtonElement>(selector)
    return Array.from(list).find(
      (btn) => !btn.disabled && !btn.hasAttribute?.('disabled') && !btn.closest?.('[hidden], [aria-hidden="true"]'),
    )
  }
  const btn = doc.querySelector?.<HTMLButtonElement>(selector) ?? undefined
  return btn && !btn.disabled && !btn.hasAttribute?.('disabled') && !btn.closest?.('[hidden], [aria-hidden="true"]') ? btn : undefined
}

function hasLiveHostStopButton(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  return Boolean(findLiveHostStopButton(doc))
}

export function isDeliveredState(s: SessionState | undefined, running: boolean): boolean {
  if (!s || running) return false
  if (s.step === 'deliver') return true
  if (s.delivered && s.delivered.length > 0) return true
  if ((s as SessionState & { loopPaused?: boolean }).loopPaused === true) return false
  if (s.mode === 'step') return false
  return !!s.output?.report && s.rounds.length > 0 && s.rounds.every((r) => r.status === 'done' || r.status === 'skipped')
}

export function isStepPauseState(s: SessionState | undefined, running: boolean): boolean {
  if (!s || running || s.mode !== 'step') return false
  if (isDeliveredState(s, false)) return false
  if ((s as SessionState & { loopPaused?: boolean }).loopPaused === true) return true
  if (s.step === 'format' && s.profile.items.length > 0) return true
  if ((s.step === 'content' || s.step === 'verify') && !!s.output) return true
  return false
}

export function resolvePanelBtnLabel(mode: Mode, opts: { running: boolean; ready: boolean; stepWaiting?: boolean; paused?: boolean }): string {
  if (mode === 'check') {
    if (opts.running) return '检查中·看报告'
    if (opts.paused) return '已暂停·看报告'
    if (opts.ready) return '查好了·看报告'
    return '检查报告'
  }
  if (opts.running) return '排版中·看面板'
  if (opts.paused) return '已暂停·看面板'
  if (opts.ready) return '排好了·看面板'
  if (mode === 'step' && opts.stepWaiting) return '请确认·看面板'
  return '排版面板'
}

/** 会话顶栏：可点击新建会话入口 + 窄屏打开/完成高亮「排版面板」按钮 + 子智能体浮层防误弹 + 运行中防误触 Esc 确认条。 */
export function createHeaderActions(sidebar: () => SidebarRight | undefined, sessions: () => SessionsLike | undefined) {
  return function HeaderActions(props: {
    sessionId?: string
    useSessions?: UseSessions
    deliveredHint?: boolean
    stepWaitingHint?: boolean
  }) {
    const { sessionId, useSessions, deliveredHint, stepWaitingHint } = props
    const row = useSessions ? useSessions((s) => (sessionId ? s.byId[sessionId] : undefined)) : undefined
    const preset = typeof row?.projectionValues?.agentPreset === 'string' ? row.projectionValues.agentPreset : undefined
    const mode = modeOfPreset(preset)
    const running = row?.running === true
    const [escAsk, setEscAsk] = useState(false)
    const [stopping, setStopping] = useState(false)
    const [doneReady, setDoneReady] = useState(false)
    const [stepWaiting, setStepWaiting] = useState(false)
    const [pausedState, setPausedState] = useState(false)
    const [stageActive, setStageActive] = useState(false)
    const [retryPrompt, setRetryPrompt] = useState('')
    const [retryingNow, setRetryingNow] = useState(false)
    const [updateBehind, setUpdateBehind] = useState(0)
    const [updatingNow, setUpdatingNow] = useState(false)
    const [updatedShort, setUpdatedShort] = useState('')
    const barRef = useRef<HTMLDivElement>(null)
    const escAskRef = useRef(false)
    escAskRef.current = escAsk
    const liveRunning = running || stageActive

    // 会话切换、开始或完成/意外停止时：标记本插件激活态，压制非用户主动点击弹出的“N个子智能体”浮层，并在窄屏顺手收起挤压对话区的左栏
    useEffect(() => {
      if (!sessionId || !mode || typeof document === 'undefined') return undefined
      collapseExpandedLeftSidebarOnNarrow(document)
      return installSubagentPopoverGuard(document)
    }, [sessionId, mode])

    // 交件区发出首条消息后可能瞬间卸载：在常驻顶栏兜底消费自动打开标记，确保宽屏必开右侧「排版」面板
    useEffect(() => {
      if (!sessionId || !mode) return undefined
      if (!consumeSessionAutoOpen(sessionId)) return undefined
      return scheduleAutoOpenPanel(sidebar, PANEL_KIND)
    }, [sessionId, mode, running])

    useEffect(() => {
      if (!sessionId || !mode || typeof document === 'undefined') return undefined
      dismissSubagentPopovers(document)
    }, [running])

    // 同步本会话是否已完成交付、停在一步步来确认站点或处于后端阶段运行中，以准确展示顶栏胶囊与 Esc 保护
    useEffect(() => {
      if (!sessionId || !mode) {
        setDoneReady(false)
        setStepWaiting(false)
        setPausedState(false)
        setStageActive(false)
        setRetryPrompt('')
        setRetryingNow(false)
        return undefined
      }
      if (running) {
        setDoneReady(false)
        setStepWaiting(false)
        setPausedState(false)
        setStageActive(false)
        setRetryPrompt('')
        setRetryingNow(false)
        return undefined
      }
      let alive = true
      let latest: SessionState | undefined
      const syncFromState = (s: SessionState | undefined) => {
        if (!s) return
        latest = s
        const rb = retryBannerOf(s, { sessionRunning: false })
        const isPaused = rb?.kind === 'paused'
        setPausedState(isPaused)
        setDoneReady(!isPaused && isDeliveredState(s, false))
        setStepWaiting(!isPaused && isStepPauseState(s, false))
        setStageActive(Boolean(s.activeStage))
        setRetryPrompt(rb && rb.kind !== 'paused' ? rb.prompt : '')
      }
      if (typeof fetch === 'function') {
        fetch(api(`state?session=${encodeURIComponent(sessionId)}&mode=${mode}`))
          .then(async (r) => {
            const json = (await r.json()) as { ok: boolean; state?: SessionState }
            if (alive && json.ok) syncFromState(json.state)
          })
          .catch(() => undefined)
      }
      let source: EventSource | undefined
      if (typeof EventSource === 'function') {
        try {
          source = new EventSource(api(`events?session=${encodeURIComponent(sessionId)}`))
          source.onmessage = (m: MessageEvent<string>) => {
            try {
              const e = JSON.parse(m.data) as ProgressEvent
              if (e.kind === 'state') {
                const next = receive(latest, e)
                if (next) {
                  syncFromState(next)
                } else {
                  const p = e.patch
                  if (p.op === 'step' && p.step === 'deliver') {
                    setDoneReady(true)
                    setStepWaiting(false)
                    setStageActive(false)
                  } else if (p.op === 'set') {
                    if ('activeStage' in p.fields) {
                      setStageActive(Boolean(p.fields.activeStage))
                    }
                    if (p.fields.step === 'deliver' || (p.fields.delivered?.length ?? 0) > 0) {
                      setDoneReady(true)
                      setStepWaiting(false)
                    }
                  }
                }
              }
            } catch {
              // 忽略坏帧
            }
          }
        } catch {
          // 测试环境无 EventSource 时忽略
        }
      }
      return () => {
        alive = false
        source?.close()
      }
    }, [sessionId, mode, running])

    useEffect(() => {
      if (!sessionId || !mode) {
        setEscAsk(false)
        setStopping(false)
        return
      }
      if (!liveRunning && !hasLiveHostStopButton()) {
        setEscAsk(false)
        setStopping(false)
      }
    }, [sessionId, mode, liveRunning])

    useEffect(() => {
      if (!sessionId || !mode) return undefined
      const isHiddenSession = () => Boolean(barRef.current?.closest?.('[hidden], [aria-hidden="true"]'))
      const disposeEsc = installEscapeGuard({
        isBackground: isHiddenSession,
        isLive: () => {
          if (barRef.current?.closest?.('[hidden], [aria-hidden="true"]')) return false
          return liveRunning || hasLiveHostStopButton()
        },
        isEscAsking: () => escAskRef.current,
        setEscAsk,
      })
      // 监听宿主输入框旁停止按钮的点击，立即给出视觉响应
      const onClick = (e: MouseEvent) => {
        if (isHiddenSession()) return
        const t = e.target as Element | null
        const btn = t?.closest?.('button[aria-label*="停止"], button[aria-label*="Stop"], [data-composer-stop]')
        if (btn && (liveRunning || !btn.hasAttribute('disabled'))) setStopping(true)
      }
      window.addEventListener('click', onClick, true)
      return () => {
        disposeEsc()
        window.removeEventListener('click', onClick, true)
      }
    }, [sessionId, mode, liveRunning])

    useEffect(() => {
      if (!sessionId || !mode || typeof fetch !== 'function') return undefined
      let alive = true
      fetch(api('update'))
        .then((r) => r.json() as Promise<{ ok: boolean; status?: UpdateStatus }>)
        .then((j) => {
          if (!alive || !j.ok || !j.status?.supported) return
          setUpdateBehind(j.status.dirty ? 0 : j.status.behind)
        })
        .catch(() => undefined)
      return () => {
        alive = false
      }
    }, [sessionId, mode])

    if (!sessionId || !mode) return null

    const runQuickUpdate = async () => {
      if (updatingNow || liveRunning) return
      setUpdatingNow(true)
      try {
        const r = await fetch(api('update'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'apply' }),
        })
        const j = (await r.json()) as { ok: boolean; updated?: boolean; status?: UpdateStatus }
        if (j.ok && j.status) {
          setUpdateBehind(0)
          if (j.updated && j.status.currentShort) setUpdatedShort(j.status.currentShort)
        }
      } catch {
        // 交由新会话页更新栏展示详情
      } finally {
        setUpdatingNow(false)
      }
    }

    const confirmStop = async () => {
      setEscAsk(false)
      setStopping(true)
      const svc = sessions()
      let cancelled = false
      if (svc) {
        try {
          await svc.using(sessionId, { source: 'controllerOperation' }, async (ref) => {
            const b = await ref.ready
            if (b.session.cancel) {
              await b.session.cancel()
              cancelled = true
            }
          })
        } catch {
          // 退回点宿主的停止按钮
        }
      }
      if (!cancelled) {
        findLiveHostStopButton(document)?.click()
      }
    }

    const onNewSessionClick = (e: { button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; preventDefault: () => void }) => {
      if ((e.button !== undefined && e.button !== 0) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
      dismissSubagentPopovers()
      collapseExpandedLeftSidebarOnNarrow()
      if (triggerHostNewSession()) e.preventDefault()
    }

    const readyHighlight = !liveRunning && !pausedState && (deliveredHint === true || doneReady)
    const waitingPause = !liveRunning && !pausedState && !readyHighlight && (stepWaitingHint === true || stepWaiting)
    const panelBtnLabel = resolvePanelBtnLabel(mode, {
      running: liveRunning,
      ready: readyHighlight,
      stepWaiting: waitingPause,
      paused: !liveRunning && pausedState,
    })

    return createElement(
      'div',
      { className: css.slotBar, ref: barRef, 'data-nlfm-header-actions': mode },
      stopping
        ? createElement('span', { className: css.escGuard, 'data-nlfm-stopping': '' }, '正在停止当前步骤，已完成进度会保留…')
        : escAsk
          ? createElement(
              'span',
              { className: css.escGuard, role: 'status', 'data-nlfm-esc-guard': '' },
              '正在排版，确定要停止吗？',
              createElement('button', { type: 'button', className: css.escStopBtn, 'data-nlfm-esc-confirm': '', onClick: () => void confirmStop() }, '确认停止'),
              createElement('button', { type: 'button', className: css.escKeepBtn, 'data-nlfm-esc-cancel': '', onClick: () => setEscAsk(false) }, '继续排'),
            )
          : createElement(
              'a',
              {
                href: '/',
                className: css.headerHint,
                'data-nlfm-new-session': '',
                onClick: onNewSessionClick,
              },
              '换功能请新建会话',
            ),
      retryPrompt && !liveRunning
        ? createElement(
            'button',
            {
              type: 'button',
              className: css.cardDlBtn,
              'data-nlfm-header-retry': '',
              disabled: retryingNow,
              onClick: () => {
                setRetryingNow(true)
                void checkModelPreflight(sessionId).then(async (pre) => {
                  if (!pre.ok) {
                    setRetryingNow(false)
                    try {
                      const sb = sidebar()
                      sb?.openTab(PANEL_KIND)
                      if (sb?.isExpanded && !sb.isExpanded()) sb.toggleExpanded?.()
                    } catch {
                      // 忽略
                    }
                    return
                  }
                  const ok = await sayToSession(sessions(), sessionId, retryPrompt)
                  if (!ok) setRetryingNow(false)
                })
              },
            },
            retryingNow ? '正在重试…' : '一键重试',
          )
        : null,
      (updateBehind > 0 || updatingNow || updatedShort) && !liveRunning
        ? createElement(
            'button',
            {
              type: 'button',
              className: css.cardDlBtn,
              'data-nlfm-header-update': '',
              disabled: updatingNow,
              onClick: () => {
                if (updatedShort && typeof window !== 'undefined') window.location.reload()
                else void runQuickUpdate()
              },
            },
            updatingNow ? '正在更新插件…' : updatedShort ? `已更至${updatedShort}·刷新` : `新版本(+${updateBehind})·一键更新`,
          )
        : null,
      createElement(
        'button',
        {
          type: 'button',
          className: [css.panelOpenBtn, readyHighlight ? css.panelDoneBtn : ''].filter(Boolean).join(' '),
          'data-nlfm-open-panel': '',
          ...(readyHighlight ? { 'data-nlfm-panel-ready': 'true' } : {}),
          ...(waitingPause ? { 'data-nlfm-panel-pause': 'true' } : {}),
          onClick: () => {
            dismissSubagentPopovers()
            collapseExpandedLeftSidebarOnNarrow()
            notifyPanelVisibility(true)
            try {
              const sb = sidebar()
              sb?.openTab(PANEL_KIND)
              if (sb?.isExpanded && !sb.isExpanded()) sb.toggleExpanded?.()
            } catch {
              // 忽略
            }
          },
        },
        panelBtnLabel,
      ),
    )
  }
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.sidebarRightTabs.register({
    id: PANEL_TAB, kind: PANEL_KIND, priority: 'extension', title: () => '排版',
    guide: [{ id: PANEL_KIND, order: 1, title: () => '排版', description: () => '成品页面、一键下载、需要你复核清单与格式微调' }],
  }), 'nlfm: panel tab type')

  const service = <T,>(name: string) => (): T | undefined => {
    try {
      return ctx.get?.(name) as T | undefined
    } catch {
      return undefined
    }
  }
  const sessions = service<SessionsLike>('sessions')
  const fileUpload = service<FileUploadLike>('fileUpload')
  const Panel = createPanel(sessions, () => ctx.sidebarRight)
  ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({ name: 'sidebar.right.pane.tab', key: PANEL_TAB }, Panel as never))

  ctx.slots.inject('conversation.hero.agentPreset', () => ctx.slots.register({ name: 'conversation.hero.agentPreset', priority: -100 }, HeroSeat as never))
  const Doors = createModeDoors(() => ctx.remote.agentPresets, () => ctx.sidebarRight, { fileUpload, sessions })
  ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({ name: 'conversation.input.dock', id: DOORS_ID, order: 0 }, Doors as never))

  // 对话交付卡片与右侧文档预览上的下载入口
  ctx.slots.inject('deliverables.file.actions', () =>
    ctx.slots.register({ name: 'deliverables.file.actions', id: 'nlfm-deliverable-download', order: -10 }, DeliverableDownloadAction as never),
  )
  ctx.slots.inject('sidebar.right.tab.document.actions', () =>
    ctx.slots.register({ name: 'sidebar.right.tab.document.actions', id: 'nlfm-doc-download', order: -10 }, DocPreviewDownloadAction as never),
  )

  // 会话顶栏：换功能提示、窄屏一键打开「排版面板」、Esc 防误触拦截
  const HeaderActions = createHeaderActions(() => ctx.sidebarRight, sessions)
  ctx.slots.inject('conversation.session.header.actions', () =>
    ctx.slots.register({ name: 'conversation.session.header.actions', id: 'nlfm-header-actions', order: 10 }, HeaderActions as never),
  )

  // 窄屏（<=768px）点击新会话交件区「开始排版/开始核对」按钮时，顺手收起展开挤压中的左侧会话栏，避免中间列只剩 110px
  ctx.effect(() => {
    if (typeof document === 'undefined') return undefined
    const onIntakeStart = (e: MouseEvent) => {
      const t = e.target as Element | null
      if (t?.closest?.('[data-nlfm-start]')) {
        collapseExpandedLeftSidebarOnNarrow(document)
      }
    }
    document.addEventListener('click', onIntakeStart, true)
    return () => document.removeEventListener('click', onIntakeStart, true)
  }, 'nlfm: narrow intake sidebar guard')
}
