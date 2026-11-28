/**
 * 右侧「排版」面板的外壳：认出这个会话是哪个功能，取一份会话状态（宿主的 /api/nlfm/state），
 * 订阅进度流按 rev 套补丁，结合 dsh 会话实时运行状态（running），交给 Workbench 画。
 *
 * 面板支持：
 * - 点选“要你定的事” → /api/nlfm/answer + 自动给排版员发消息；
 * - 填改封面栏目 → /api/nlfm/cover + 请排版员重排；
 * - 点改格式项 → /api/nlfm/format-item（实时更新档案，已排过版时可一键请排版员按新格式重排）；
 * - 中途停止后恢复继续 / 一步步来点按钮进下一段 → 直接经 sessions.prompt 发继续指令，绕开宿主未完成轮次分支限制。
 */
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { type Ask, modeOfPreset, type Mode, type ProgressEvent, type SessionState } from '../shared.ts'
import { receive } from '../state.ts'
import {
  dismissSubagentPopovers, NLFM_PANEL_VISIBILITY_EVENT, notifyPanelVisibility, type SessionsLike, type SidebarRight, syncPanelRootTopOffset, triggerHostNewSession, type UseSessions,
} from './host.ts'
import css from './Panel.module.css'
import { api } from './pdf.ts'
import { isVerifyRoundDone } from './view.ts'
import { Workbench } from './Workbench.tsx'

export { api }

const STATE_PATH = 'state'

/** 替用户发的那句话。 */
export function answerText(ask: Ask, option: string): string {
  const label = ask.options.find((o) => o.id === option)?.label ?? option
  return `关于「${ask.title}」，我选：${label}（ask=${ask.id}，option=${option}）`
}

/** 替用户在对话里发一句话；发不出去返回 false。 */
export async function sayToSession(sessions: SessionsLike | undefined, sessionId: string, text: string): Promise<boolean> {
  if (!sessions) return false
  try {
    const r = await sessions.using(sessionId, { source: 'controllerOperation' }, async (ref) => {
      const b = await ref.ready
      return b.session.prompt([{ type: 'text', text }], 'queue')
    })
    return r.ok
  } catch {
    return false
  }
}

/** 改了封面以后替用户发的那句话：只写栏目名，不写填的值（值不发给模型）。 */
export function coverText(labels: readonly string[]): string {
  return `我在面板上改了封面上的${labels.length}栏（${labels.join('、')}），请按新的封面重排。`
}

/** 面板上补录了缺失项或清理非正式符号后替用户发的话（不把大段内容贴进对话）。 */
export function quickFixText(labels: readonly string[]): string {
  return `我在面板上完成了${labels.join('、')}，请按更新后的内容重新生成PDF和Word。`
}

/** 面板上改了格式项且需要重排时，替用户发给排版员的自然中文（不暴露内部工具名）。 */
export function formatEditPrompt(partLabel: string, prop: string, say: string, verifyDone: boolean): string {
  if (verifyDone) {
    return `我在面板上把「${partLabel}·${prop}」改成了「${say}」，请按新设置重新生成PDF和Word。`
  }
  return `我在面板上把「${partLabel}·${prop}」改成了「${say}」，请按新设置继续复核并重排。`
}

/** 一条进度事件的一句话（调试和测试用）。 */
export function describeEvent(e: ProgressEvent): string {
  switch (e.kind) {
    case 'workflow-start': return `工作流开始：${e.name}`
    case 'phase': return `阶段：${e.title}`
    case 'log': return `日志：${e.message}`
    case 'agent-start': return `子agent #${e.seq}开始：${e.label}`
    case 'agent-end': return `子agent #${e.seq}结束：${e.outcome}`
    case 'workflow-end': return `工作流结束：${e.stopReason}（${e.agentsStarted}个子agent）${e.error ? ` ${e.error}` : ''}`
    case 'tool-progress': return `${e.tool}：${e.done}/${e.total} ${e.message}`
    case 'state': return `状态更新到第${e.rev}版：${e.patch.op}`
  }
}

async function post(path: string, body?: unknown): Promise<SessionState | undefined> {
  const r = await fetch(api(path), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })
  const json = (await r.json()) as { ok: boolean; state?: SessionState; error?: string }
  if (!json.ok) throw new Error(json.error ?? `HTTP ${r.status}`)
  return json.state
}

/** 取会话状态并跟着进度流更新。 */
export function useSessionState(sessionId: string | undefined, mode: Mode | undefined, sessions?: () => SessionsLike | undefined) {
  const [state, setState] = useState<SessionState>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [relay, setRelay] = useState<'auto' | 'manual'>(sessions?.() ? 'auto' : 'manual')
  const newer = useCallback((next: SessionState | undefined) => {
    if (next) setState((s) => (s && s.session === next.session && s.rev >= next.rev ? s : next))
  }, [])

  useEffect(() => {
    if (!sessionId || !mode) return undefined
    let alive = true
    setState(undefined)
    setError(undefined)
    const source = new EventSource(api(`events?session=${encodeURIComponent(sessionId)}`))
    source.onmessage = (m: MessageEvent<string>) => {
      try {
        const e = JSON.parse(m.data) as ProgressEvent
        if (e.kind === 'state') setState((s) => receive(s, e))
      } catch {
        // 忽略坏帧
      }
    }
    fetch(api(`${STATE_PATH}?session=${encodeURIComponent(sessionId)}&mode=${mode}`))
      .then(async (r) => {
        const json = (await r.json()) as { ok: boolean; state?: SessionState; error?: string }
        if (!alive) return
        if (json.ok) newer(json.state)
        else setError(json.error ?? `HTTP ${r.status}`)
      })
      .catch((err: unknown) => alive && setError(err instanceof Error ? err.message : String(err)))
    return () => {
      alive = false
      source.close()
    }
  }, [sessionId, mode, attempt, newer])

  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err))
  const actions = {
    answer: (askId: string, option: string | null) => {
      if (!sessionId) return
      const ask = state?.asks.find((a) => a.id === askId)
      post(`answer?session=${encodeURIComponent(sessionId)}`, { ask: askId, option })
        .then(async (next) => {
          newer(next)
          if (ask && option !== null) setRelay((await sayToSession(sessions?.(), sessionId, answerText(ask, option))) ? 'auto' : 'manual')
        }, fail)
    },
    cover: async (values: Record<string, string>, labels: string[]): Promise<boolean> => {
      if (!sessionId) return false
      try {
        newer(await post(`cover?session=${encodeURIComponent(sessionId)}`, { values }))
      } catch (err) {
        fail(err)
        return false
      }
      const sent = await sayToSession(sessions?.(), sessionId, coverText(labels))
      setRelay(sent ? 'auto' : 'manual')
      return sent
    },
    quickFix: async (
      patch: { titleEn?: string; abstractEn?: string; keywordsEn?: string; keywordsZh?: string; stripEmoji?: boolean },
      labels: string[],
    ): Promise<boolean> => {
      if (!sessionId) return false
      try {
        newer(await post(`quick-fix?session=${encodeURIComponent(sessionId)}`, patch))
      } catch (err) {
        fail(err)
        return false
      }
      const sent = await sayToSession(sessions?.(), sessionId, quickFixText(labels))
      setRelay(sent ? 'auto' : 'manual')
      return sent
    },
    editFormat: async (
      edit: { id: string; partLabel: string; prop: string; value: string },
      rebuildAfter: boolean,
    ): Promise<{ ok: true; relayed?: boolean } | { ok: false; error: string }> => {
      if (!sessionId) return { ok: false, error: '当前没有活跃会话' }
      try {
        const next = await post(`format-item?session=${encodeURIComponent(sessionId)}`, { id: edit.id, prop: edit.prop, value: edit.value })
        newer(next)
        if (!rebuildAfter) return { ok: true }
        const changedItem = next?.profile.items.find((x) => x.id === edit.id)
        const verifyDone = isVerifyRoundDone(next ?? state)
        const sent = await sayToSession(sessions?.(), sessionId, formatEditPrompt(edit.partLabel, edit.prop, changedItem?.say ?? edit.value, verifyDone))
        setRelay(sent ? 'auto' : 'manual')
        return { ok: true, relayed: sent }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) }
      }
    },
    continueRun: async (text: string): Promise<boolean> => {
      if (!sessionId) return false
      const sent = await sayToSession(sessions?.(), sessionId, text)
      setRelay(sent ? 'auto' : 'manual')
      return sent
    },
    retry: () => setAttempt((n) => n + 1),
  }
  return { state, error, actions, relay }
}

/** 判断右侧排版面板当前是否处于展开可见态（优先看宿主 `.P3OORG_panel[data-sidebar-right-open]`，其次读 `sidebar.isExpanded()`）。 */
export function isRightPanelExpanded(
  probeEl?: Element | null,
  sidebar?: () => SidebarRight | undefined,
): boolean {
  const hostPanel = probeEl?.closest?.('[class*="_panel"][data-sidebar-right-session]')
  if (hostPanel) {
    const hostSession = hostPanel.closest?.('[class*="_session"][data-sidebar-right-session]')
    if (hostSession?.hasAttribute('hidden')) return false
    return hostPanel.hasAttribute('data-sidebar-right-open')
  }
  try {
    const sb = sidebar?.()
    if (sb?.isExpanded) return sb.isExpanded()
  } catch {
    // 忽略宿主侧栏未就绪
  }
  return false
}

export function createPanel(sessions?: () => SessionsLike | undefined, sidebar?: () => SidebarRight | undefined) {
  return function NlfmPanel({ sessionId, useSessions }: { sessionId?: string; useSessions?: UseSessions }) {
    const probeRef = useRef<HTMLDivElement>(null)
    const preset = useSessions ? useSessions((s) => {
      const v = sessionId ? s.byId[sessionId]?.projectionValues?.agentPreset : undefined
      return typeof v === 'string' ? v : undefined
    }) : undefined
    const sessionRunning = useSessions ? useSessions((s) => (sessionId ? s.byId[sessionId]?.running : undefined)) : undefined
    const mode = modeOfPreset(preset)
    const { state, error, actions, relay } = useSessionState(sessionId, mode, sessions)
    const [mobileOpen, setMobileOpen] = useState(() => isRightPanelExpanded(null, sidebar))

    useEffect(() => {
      const syncOpen = (e?: Event) => {
        const detailOpen = (e as CustomEvent<{ open?: boolean }> | undefined)?.detail?.open
        if (typeof detailOpen === 'boolean') {
          setMobileOpen(detailOpen)
          return
        }
        setMobileOpen(isRightPanelExpanded(probeRef.current, sidebar))
      }
      syncOpen()
      if (typeof window === 'undefined') return undefined
      window.addEventListener(NLFM_PANEL_VISIBILITY_EVENT, syncOpen)
      window.addEventListener('resize', syncOpen)
      let mo: MutationObserver | undefined
      const hostPanel = probeRef.current?.closest?.('[class*="_panel"][data-sidebar-right-session]')
      if (hostPanel && typeof MutationObserver === 'function') {
        mo = new MutationObserver(() => syncOpen())
        mo.observe(hostPanel, { attributes: true, attributeFilter: ['data-sidebar-right-open', 'aria-hidden'] })
        const hostSession = hostPanel.closest?.('[class*="_session"][data-sidebar-right-session]')
        if (hostSession && hostSession !== hostPanel) {
          mo.observe(hostSession, { attributes: true, attributeFilter: ['hidden'] })
        }
      }
      return () => {
        window.removeEventListener(NLFM_PANEL_VISIBILITY_EVENT, syncOpen)
        window.removeEventListener('resize', syncOpen)
        mo?.disconnect()
      }
    }, [sessionId, Boolean(state), Boolean(error)])

    const closePanel = sidebar
      ? () => {
          setMobileOpen(false)
          notifyPanelVisibility(false)
          try {
            const sb = sidebar()
            if (!sb) return
            if (sb.isExpanded ? sb.isExpanded() : true) sb.toggleExpanded?.()
          } catch {
            // 忽略宿主侧栏未就绪
          }
        }
      : undefined

    // 窄屏互斥：左侧导航抽屉被打开时（_frame 失去 data-sidebar-collapsed），自动收起右侧面板避免双层叠撞
    useEffect(() => {
      if (typeof window === 'undefined' || typeof document === 'undefined' || typeof MutationObserver !== 'function' || !closePanel) {
        return undefined
      }
      const frame = document.querySelector('[class*="_frame"]')
      if (!frame) return undefined
      const mo = new MutationObserver(() => {
        if (window.innerWidth <= 768 && !frame.hasAttribute('data-sidebar-collapsed') && isRightPanelExpanded(probeRef.current, sidebar)) {
          closePanel()
        }
      })
      mo.observe(frame, { attributes: true, attributeFilter: ['data-sidebar-collapsed'] })
      return () => mo.disconnect()
    }, [sessionId, Boolean(sidebar)])

    // 打开或切换右侧排版面板、以及排版运行态变化时，自动收起宿主悬停残留的“子智能体”浮层，避免遮挡面板左侧按钮
    useEffect(() => {
      dismissSubagentPopovers()
    }, [sessionId, sessionRunning, state?.step])

    const startNewSession = () => {
      dismissSubagentPopovers()
      if (typeof window !== 'undefined' && window.innerWidth <= 768) closePanel?.()
      return triggerHostNewSession()
    }

    if (!sessionId) return <Notice probeRef={probeRef} mobileOpen={mobileOpen} closePanel={closePanel} title="还没有会话">新建一个会话，在输入框上方选这次怎么做。</Notice>
    if (preset !== undefined && !mode) return <Notice probeRef={probeRef} mobileOpen={mobileOpen} closePanel={closePanel} title="这个会话不是排版">新建会话时，在输入框上方选一键排完、一步步来或只帮我查。</Notice>
    if (error) {
      return (
        <Notice probeRef={probeRef} mobileOpen={mobileOpen} closePanel={closePanel} title="面板没有取到数据">
          {error}
          <br />
          <button type="button" className={css.btn} style={{ marginTop: 10 }} onClick={actions.retry}>再试一次</button>
        </Notice>
      )
    }
    if (!state) return <Notice probeRef={probeRef} mobileOpen={mobileOpen} closePanel={closePanel} title="正在打开">稍等一下。</Notice>
    return (
      <Workbench
        panelRef={probeRef}
        state={state}
        {...(sessionRunning !== undefined ? { sessionRunning } : {})}
        mobileOpen={mobileOpen}
        actions={{
          answer: actions.answer,
          cover: actions.cover,
          quickFix: actions.quickFix,
          editFormat: actions.editFormat,
          continueRun: actions.continueRun,
          newSession: startNewSession,
          ...(closePanel ? { closePanel } : {}),
          relay,
        }}
      />
    )
  }
}

function Notice({
  title,
  children,
  probeRef,
  mobileOpen,
  closePanel,
}: {
  title: string
  children: ReactNode
  probeRef?: { current: HTMLDivElement | null }
  mobileOpen?: boolean
  closePanel?: () => void
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = rootRef.current
    if (probeRef) probeRef.current = el
    const sync = () => syncPanelRootTopOffset(el)
    sync()
    if (typeof window === 'undefined') return undefined
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [probeRef])
  return (
    <div ref={rootRef} className={css.root} data-nlfm-panel="" data-nlfm-mobile-open={mobileOpen ? 'true' : undefined}>
      {closePanel && (
        <header className={css.head}>
          <div className={css.headTop}>
            <button type="button" className={css.mobileBackBtn} style={{ marginLeft: 'auto' }} data-nlfm-close-panel="" onClick={closePanel}>
              ← 回对话
            </button>
          </div>
        </header>
      )}
      <div className={css.notice}>
        <b>{title}</b>
        {children}
      </div>
    </div>
  )
}
