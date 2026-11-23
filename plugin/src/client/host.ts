/**
 * 浏览器端用到的 dsh 宿主接口（0.2.1-rc.2）。
 * 按 dsh 插件约定，不把 dsh 客户端包当模块引用，只按结构声明用到的字段。
 */
import type { ComponentType } from 'react'

/** keyed 插槽给 key，list 插槽给 id（和 order）。 */
interface SlotSpec { readonly name: string; readonly key?: string; readonly id?: string; readonly order?: number; readonly priority?: number }

/** dsh-agent-preset-registry 的 remote（typert.remote-client.d.ts）中用到的部分。 */
export type RemoteResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly message: string; readonly details?: unknown } }
export interface PresetRow { readonly id: string; readonly name?: string; readonly description?: string; readonly isDefault: boolean; readonly broken?: string }
export interface AgentPresetsRemote {
  list(): Promise<RemoteResult<{ readonly presets: readonly PresetRow[] }>>
  select(sessionId: string, agentPreset: string): Promise<RemoteResult<string>>
}

/** dsh-client-ui-sidebar-right `ISidebarRight`（`ctx.sidebarRight`）中用到的部分。 */
export interface SidebarRight {
  openTab(kind: string, options?: { readonly params?: unknown }): void
  isExpanded?(): boolean
  toggleExpanded?(): void
}

/**
 * dsh-client-ui-session 的标准属性 `useSessions`（SessionListState 的选择器 hook）中用到的部分。
 * 会话的当前功能在投影 `projectionValues.agentPreset` 里，运行状态在 `running` 里。
 */
export interface SessionRowLike {
  readonly running?: boolean
  readonly projectionValues?: Readonly<Record<string, unknown>>
}
export interface SessionListLike {
  readonly byId: Readonly<Record<string, SessionRowLike | undefined>>
}
export type UseSessions = <T>(selector: (state: SessionListLike) => T) => T

/** dsh-api-session-controller `SessionSnapshot` 中用到的部分（conversation.input.dock 的 owner 属性 `session`）。 */
export interface SessionSnapshotLike {
  /** 空白会话：还没开始第一轮。 */
  readonly blank: boolean
  /** 这个会话已经发过消息（第一轮可能还没落盘）。 */
  readonly promptAttempted: boolean
}

/**
 * dsh-api-session-controller 客户端 `ctx.sessions`（ISessions）中用到的部分：
 * 借用一个会话，往里发一条用户消息或中止当前轮次。
 */
export type PromptPart = { type: 'text'; text: string } | { type: 'file'; receiptId: string }
export interface SessionsLike {
  using<T>(
    target: string,
    options: { source: string },
    operation: (ref: {
      ready: Promise<{
        session: {
          prompt(content: PromptPart[], mode: 'queue' | 'steer'): Promise<RemoteResult<unknown>>
          cancel?(): Promise<RemoteResult<unknown>>
        }
      }>
    }) => Promise<T>,
  ): Promise<T>
}

/**
 * dsh-client-file-upload 的客户端服务 `ctx.fileUpload`（FileUploadService）中用到的部分。
 */
export interface FileUploadLike {
  upload(sessionId: string, data: Blob, name?: string, signal?: AbortSignal, onProgress?: (p: { loaded: number; total?: number }) => void):
    Promise<RemoteResult<{ receiptId: string; file: { attachmentId: string; name: string; bytes: number } }>>
}

/** 本插件用到的客户端上下文。 */
export interface ClientContext {
  readonly slots: {
    inject(name: string, fn: () => unknown): void
    register(spec: SlotSpec, component: ComponentType<never>): unknown
  }
  readonly sidebarRightTabs: { register(def: unknown): () => void }
  readonly sidebarRight: SidebarRight
  readonly remote: { readonly agentPresets?: AgentPresetsRemote }
  /** 有就用（替用户发消息），没有就请用户自己在对话里说。按名字取，不进 inject，免得缺了它整个插件起不来。 */
  get?(name: string): unknown
  effect(fn: () => unknown, label?: string): void
}

function isElementVisible(el: Element): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false
  if (typeof getComputedStyle === 'function') {
    const st = getComputedStyle(el)
    if (st.display === 'none' || st.visibility === 'hidden') return false
  }
  return true
}

export const NLFM_PANEL_VISIBILITY_EVENT = 'nlfm:panel-visibility'

export function notifyPanelVisibility(
  open: boolean,
  target: Pick<EventTarget, 'dispatchEvent'> | undefined = typeof window !== 'undefined' ? window : undefined,
): void {
  if (!target || typeof CustomEvent !== 'function') return
  try {
    target.dispatchEvent(new CustomEvent(NLFM_PANEL_VISIBILITY_EVENT, { detail: { open } }))
  } catch {
    // 忽略受限环境
  }
}

/** 桌面端按面板真实视口起点写入 `--nlfm-top`，使 `.root` 精确等于 `100dvh - top`；窄屏全屏抽屉归零。 */
export function syncPanelRootTopOffset(
  el: { getBoundingClientRect: () => { top: number }; style: { setProperty: (k: string, v: string) => void } } | null | undefined,
  win: { innerWidth: number } | undefined = typeof window !== 'undefined' ? window : undefined,
): void {
  if (!el || !win) return
  if (win.innerWidth <= 768) {
    el.style.setProperty('--nlfm-top', '0px')
    return
  }
  const top = Math.max(0, Math.round(el.getBoundingClientRect().top))
  if (top >= 0 && top < 200) {
    el.style.setProperty('--nlfm-top', `${top}px`)
  }
}

export function clearSubagentUserOpenMarks(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  if (!doc) return
  doc.body?.removeAttribute?.('data-nlfm-subagent-open')
  const marked = doc.querySelectorAll?.('button[aria-haspopup="tree"][data-nlfm-user-opened], button[aria-haspopup="tree"][data-nlfm-subagent-open]') ?? []
  for (const el of Array.from(marked)) {
    el.removeAttribute?.('data-nlfm-user-opened')
    el.removeAttribute?.('data-nlfm-subagent-open')
  }
}

/**
 * 关闭 dsh 宿主顶部非用户正在操作的“N个子智能体”下拉浮层（CatalogDropdown 在 document 上监听 pointerdown 关闭外部点击）。
 * 注意绝不触碰左侧工作区常驻的会话列表树（`body > div#root [role="tree"]`）。
 */
export function dismissSubagentPopovers(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc?.body) return false
  clearSubagentUserOpenMarks(doc)
  const expandedTrigger = Array.from(doc.querySelectorAll('button[aria-haspopup="tree"][aria-expanded="true"]')).find(isElementVisible)
  if (!expandedTrigger) return false
  try {
    const ev = typeof PointerEvent === 'function'
      ? new PointerEvent('pointerdown', { bubbles: true, cancelable: true })
      : typeof MouseEvent === 'function'
        ? new MouseEvent('pointerdown', { bubbles: true, cancelable: true })
        : new Event('pointerdown', { bubbles: true, cancelable: true })
    doc.body.dispatchEvent(ev)
    return true
  } catch {
    return false
  }
}

/**
 * 检查当前页面是否有真正打开的模态框、下拉菜单或用户主动点开的子智能体浮层（供 Esc 拦截放行）。
 * 严禁包含 `body > div [role="tree"]`，因为宿主 `#root` 左侧工作区会话列表常驻 `role="tree"`。
 */
export function hasOpenBlockingOverlay(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc) return false
  const candidates = doc.querySelectorAll(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], button[aria-haspopup="tree"][aria-expanded="true"][data-nlfm-user-opened="1"]',
  )
  return Array.from(candidates).some(isElementVisible)
}

/** 窄屏（<=768px）下若宿主左侧会话栏正处于展开挤压态（无 `data-sidebar-collapsed`），顺手点击收起按钮释放对话区宽度。 */
export function collapseExpandedLeftSidebarOnNarrow(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  win: { innerWidth: number } | undefined = typeof window !== 'undefined' ? window : undefined,
): boolean {
  if (!doc || !win || win.innerWidth > 768) return false
  const frame = doc.querySelector?.('[class*="_frame"]')
  if (frame?.hasAttribute?.('data-sidebar-collapsed')) return false
  const btn = doc.querySelector<HTMLButtonElement>(
    'button[aria-label="收起侧边栏"], button[aria-label="Collapse sidebar"], [class*="_sidebarCol"] [class*="_root"]:not([class*="_collapsed"]) button[class*="_toggle"]',
  )
  if (!btn || btn.disabled || !isElementVisible(btn)) return false
  btn.click()
  return true
}

/** 触发宿主新建空白会话（优先点击宿主侧栏/顶栏的新会话按钮走 SPA 路由，未命中则返回 false 交由链接跳转）。 */
export function triggerHostNewSession(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): boolean {
  if (!doc) return false
  const btn = doc.querySelector<HTMLButtonElement>(
    'button[class*="_newSession"], button[aria-label*="新会话"], button[aria-label*="New session"], button[aria-label*="New Session"]',
  )
  if (!btn || btn.disabled) return false
  btn.click()
  return true
}
