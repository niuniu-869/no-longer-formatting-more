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

/** 窗口够宽才自动打开右侧面板；窄屏上右栏会盖住整个对话，改由顶栏显眼按钮打开。 */
export const AUTO_OPEN_MIN_WIDTH = 900

const pendingAutoOpenSessions = new Set<string>()

/** 标记该会话刚由交件区发起，跨越 IntakeDock 卸载窗口后由顶栏/壳层补开右侧面板。 */
export function markSessionAutoOpen(sessionId: string): void {
  if (sessionId) pendingAutoOpenSessions.add(sessionId)
}

/** 取出并消费该会话的待自动打开标记。 */
export function consumeSessionAutoOpen(sessionId: string): boolean {
  return pendingAutoOpenSessions.delete(sessionId)
}

/** 打开并确保展开右侧排版面板（兼容侧栏收起态）。 */
export function openPanelTab(sidebar: SidebarRight | undefined, kind: string): boolean {
  if (!sidebar) return false
  try {
    sidebar.openTab(kind)
    if (sidebar.isExpanded && !sidebar.isExpanded()) sidebar.toggleExpanded?.()
    return true
  } catch {
    return false
  }
}

/** 宽屏下带短延迟重试地自动打开右侧面板，避免会话尚未上屏或 IntakeDock 卸载竞态吞掉 openTab。 */
export function scheduleAutoOpenPanel(
  sidebar: () => SidebarRight | undefined,
  kind: string,
  win: { innerWidth: number } | undefined = typeof window !== 'undefined' ? window : undefined,
): () => void {
  if (!win || win.innerWidth < AUTO_OPEN_MIN_WIDTH) return () => {}
  const timers: ReturnType<typeof setTimeout>[] = []
  const attempt = () => {
    const sb = sidebar()
    if (!sb) return
    openPanelTab(sb, kind)
  }
  attempt()
  if (typeof setTimeout === 'function') {
    for (const ms of [150, 500]) {
      timers.push(
        setTimeout(() => {
          const sb = sidebar()
          if (!sb) return
          if (sb.isExpanded?.()) return
          openPanelTab(sb, kind)
        }, ms),
      )
    }
  }
  return () => {
    for (const t of timers) clearTimeout(t)
  }
}

/** 识别宿主顶栏的「N个子智能体」触发按钮（同时兼容旧版 aria-haspopup="tree" 与 DSH 0.2.2-rc.5 的 aria-haspopup="dialog"）。 */
export function findSubagentTrigger(target: Element | null | undefined): Element | null {
  if (!target?.closest) return null
  const treeBtn = target.closest('button[aria-haspopup="tree"]')
  if (treeBtn) return treeBtn
  const dialogBtn = target.closest('button[aria-haspopup="dialog"]')
  if (dialogBtn && isSubagentDialogButton(dialogBtn)) return dialogBtn
  return null
}

function isSubagentDialogButton(el: Element): boolean {
  const label = `${el.getAttribute('aria-label') ?? ''} ${el.textContent ?? ''}`.trim()
  if (/子智能体|subagent/i.test(label)) return true
  if (el.closest?.('[class*="_lineage"], [class*="_subagent"]')) return true
  return false
}

export function clearSubagentUserOpenMarks(doc: Document | undefined = typeof document !== 'undefined' ? document : undefined): void {
  if (!doc) return
  doc.body?.removeAttribute?.('data-nlfm-subagent-open')
  const marked = doc.querySelectorAll?.('button[data-nlfm-user-opened], button[data-nlfm-subagent-open]') ?? []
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
  const expandedTrigger = Array.from(
    doc.querySelectorAll('button[aria-haspopup="tree"][aria-expanded="true"], button[aria-haspopup="dialog"][aria-expanded="true"]'),
  ).find((btn) => (btn.getAttribute('aria-haspopup') === 'tree' || isSubagentDialogButton(btn)) && isElementVisible(btn))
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
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], button[aria-haspopup="tree"][aria-expanded="true"][data-nlfm-user-opened="1"], button[aria-haspopup="dialog"][aria-expanded="true"][data-nlfm-user-opened="1"]',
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

/** 打开宿主设置面板（兼容直接设置按钮与 AccountMenu 二级菜单，API密钥或额度报错时自动切到「模型」分页）。 */
export function triggerHostOpenSettings(
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
  opts: { preferModels?: boolean } = {},
): boolean {
  if (!doc) return false
  const clickModelsTab = () => {
    const candidates = doc.querySelectorAll?.<HTMLElement>('[role="dialog"] button, [role="dialog"] [role="tab"], [role="dialog"] a') ?? []
    for (const el of Array.from(candidates)) {
      const label = (el.getAttribute?.('aria-label') || el.textContent || '').trim()
      if (label === '模型' || label === 'Models') {
        el.click()
        return true
      }
    }
    return false
  }
  const directTrigger = doc.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="dialog"][aria-label="设置"], button[aria-haspopup="dialog"][aria-label="Settings"], button[aria-label="设置"], button[aria-label="Settings"]',
  )
  if (directTrigger && !directTrigger.disabled) {
    if (directTrigger.getAttribute('aria-expanded') !== 'true') {
      directTrigger.click()
    }
    if (opts.preferModels !== false && typeof setTimeout === 'function') {
      setTimeout(() => {
        clickModelsTab()
      }, 80)
    }
    return true
  }
  const accountLauncher = doc.querySelector<HTMLButtonElement>(
    '[class*="_triggerRow"] button[aria-haspopup="menu"], [class*="_triggerRow"] button',
  )
  if (accountLauncher && !accountLauncher.disabled) {
    if (accountLauncher.getAttribute('aria-expanded') !== 'true') {
      accountLauncher.click()
    }
    if (typeof setTimeout === 'function') {
      setTimeout(() => {
        const menuItems = doc.querySelectorAll?.<HTMLElement>('[role="menu"] [role="menuitem"], [role="menu"] button') ?? []
        for (const item of Array.from(menuItems)) {
          const text = (item.getAttribute?.('aria-label') || item.textContent || '').trim()
          if (/^(设置|Settings)\b/.test(text) || text.includes('设置') || /\bSettings\b/i.test(text)) {
            item.click()
            break
          }
        }
        if (opts.preferModels !== false) {
          setTimeout(() => {
            clickModelsTab()
          }, 80)
        }
      }, 60)
    }
    return true
  }
  return clickModelsTab()
}

/** 兜底扫描当前可见对话区是否出现了宿主渲染的「本轮运行失败 / API密钥无效」提示。 */
export function readDomTurnErrorText(
  root: ParentNode | null | undefined = typeof document !== 'undefined' ? document : undefined,
): string {
  if (!root || typeof (root as Document).querySelectorAll !== 'function') return ''
  const nodes = (root as Document).querySelectorAll('[role="alert"], [class*="_turnError"], [class*="_failure"], [class*="_error"]')
  for (const el of Array.from(nodes)) {
    if (el.closest?.('[hidden], [aria-hidden="true"], [data-nlfm-retry-dock], [data-nlfm-panel]')) continue
    const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
    if (!t) continue
    if (/API\s*密钥无效|API key is invalid/i.test(t)) return 'API密钥无效'
    if (/当前请求的额度已用尽|quota/i.test(t)) return '当前请求的额度已用尽'
    if (/请先登录\s*DeepSeek|退出\s*DeepSeek\s*登录|Sign in to DeepSeek/i.test(t)) return '请先登录DeepSeek账号'
    if (/本轮运行失败/.test(t)) return t.replace(/^.*本轮运行失败\s*/, '').trim() || '本轮运行失败'
  }
  return ''
}
