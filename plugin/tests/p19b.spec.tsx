/**
 * P19b 专项回归测试：覆盖 H3 真人盲测暴露的前端面板布局、滚动、窄屏抽屉、Escape拦截、子智能体浮层压制、文案与数值修约修复。
 * 1. [G-01] 桌面端（1440×900）右侧面板视口高度精确锁定（--nlfm-top + 祖先链约束）与全屏防右侧裁切
 * 2. [G-02 & C-08] 手机端（390×844）全屏抽屉开/关闭环（data-nlfm-mobile-open）与左侧栏防挤压 110px
 * 3. [G-14] 运行中按 Escape 不因左侧常驻 body > div#root [role="tree"] 漏拦，准确弹出确认条
 * 4. [G-11] 非用户点击的「N个子智能体」浮层压制（data-nlfm-active / data-nlfm-subagent-open + CSS 兜底）
 * 5. [G-13 & G-15 & C-05] 一步步来第 2 站判据、只帮我查顶栏/进度墙措辞与单一检查报告下载按钮
 * 6. [G-17 & G-19] 数值长浮点数修约、SLOT_LABELS 与内部英文 part 中文化、Asks 待定事项超过 2 项自动折叠展开
 */
import fs from 'node:fs'
import path from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  collapseExpandedLeftSidebarOnNarrow,
  dismissSubagentPopovers,
  hasOpenBlockingOverlay,
  syncPanelRootTopOffset,
} from '../src/client/host.ts'
import {
  createHeaderActions,
  installEscapeGuard,
  installSubagentPopoverGuard,
  isDeliveredState,
  isStepPauseState,
  resolvePanelBtnLabel,
} from '../src/client/index.ts'
import { isRightPanelExpanded } from '../src/client/Panel.tsx'
import {
  fmtValue,
  headline,
  humanizeHonestSay,
  humanizePartName,
  humanizeWordText,
  isVerifyRoundDone,
} from '../src/client/view.ts'
import { Asks, HonestReview, RoundsWall, Workbench } from '../src/client/Workbench.tsx'
import type { Ask, HonestSummary, SessionState } from '../src/shared.ts'
import { autoDone, checkDone } from './fixtures.ts'

const stripTags = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
const cssPath = path.resolve(import.meta.dirname, '../src/client/Panel.module.css')
const cssSource = fs.readFileSync(cssPath, 'utf8')

describe('1. [G-01] 桌面端右侧面板视口高度锁定与全屏防右侧裁切', () => {
  it('CSS 同时约束 rightbarCol / 直接父节点高度与溢出，且 .root 高度精确使用 calc(100dvh - var(--nlfm-top, 0px))', () => {
    expect(cssSource).toContain(':global([class*="rightbarCol"]:has([data-nlfm-panel]))')
    expect(cssSource).toContain(':global(div:has(> [data-nlfm-panel]))')
    expect(cssSource).toContain('height: calc(100dvh - var(--nlfm-top, 0px));')
    expect(cssSource).toContain('max-height: calc(100dvh - var(--nlfm-top, 0px));')

    // 确保不再给 .P3OORG_panel（带 data-sidebar-right-session）覆盖 position: relative，消除 height:auto 坍塌与全屏右偏 56px
    const guardBlock = /:global\(\[data-sidebar-right-session\]:has\(\[data-nlfm-panel\]\)\)\s*\{([^}]*)\}/.exec(cssSource)
    expect(guardBlock).not.toBeNull()
    expect(guardBlock![1]).toContain('z-index: 110')
    expect(guardBlock![1]).not.toContain('position: relative')

    expect(cssSource).toContain('[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]:has([data-nlfm-panel])')
  })

  it('syncPanelRootTopOffset 在桌面端（>768px）写入真实顶栏高度 --nlfm-top，窄屏（<=768px）归零', () => {
    const vars = new Map<string, string>()
    let rectTop = 36.4
    const fakeEl = {
      getBoundingClientRect: () => ({ top: rectTop }),
      style: { setProperty: (k: string, v: string) => void vars.set(k, v) },
    }

    syncPanelRootTopOffset(fakeEl, { innerWidth: 1440 })
    expect(vars.get('--nlfm-top')).toBe('36px')

    // 异常大偏移（>=200）忽略，防止离屏动画污染高度
    rectTop = 260
    syncPanelRootTopOffset(fakeEl, { innerWidth: 1440 })
    expect(vars.get('--nlfm-top')).toBe('36px')

    // 缩窄到手机端（390px）时归零，让全屏抽屉占满 100dvh
    syncPanelRootTopOffset(fakeEl, { innerWidth: 390 })
    expect(vars.get('--nlfm-top')).toBe('0px')
  })
})

describe('2. [G-02 & C-08] 手机端（390×844）全屏抽屉开/关闭环与左侧栏防挤压', () => {
  it('仅在右侧面板处于展开态时启用 position:fixed 全屏覆盖，收起态隐藏且不阻挡主对话区', () => {
    expect(cssSource).toContain('.root[data-nlfm-mobile-open="true"]')
    expect(cssSource).toContain(':global([class*="_panel"][data-sidebar-right-open]:has([data-nlfm-panel]))')
    expect(cssSource).toContain(':global([class*="_panel"]:not([data-sidebar-right-open]):has([data-nlfm-panel]))')

    // 模拟 DSH 右侧栏宿主的三种状态：展开、收起（未卸载）、后台会话 hidden
    const makeHostProbe = (opts: { open: boolean; sessionHidden?: boolean }) => ({
      closest: (sel: string) => {
        if (sel.includes('_panel')) {
          return {
            hasAttribute: (attr: string) => (attr === 'data-sidebar-right-open' ? opts.open : false),
            closest: () => ({
              hasAttribute: (attr: string) => (attr === 'hidden' ? Boolean(opts.sessionHidden) : false),
            }),
          }
        }
        return null
      },
    }) as unknown as Element

    expect(isRightPanelExpanded(makeHostProbe({ open: true }))).toBe(true)
    expect(isRightPanelExpanded(makeHostProbe({ open: false }))).toBe(false)
    expect(isRightPanelExpanded(makeHostProbe({ open: true, sessionHidden: true }))).toBe(false)

    // 无宿主 DOM 包裹时回退读取 sidebar.isExpanded()
    expect(isRightPanelExpanded(null, () => ({ openTab() {}, isExpanded: () => true }))).toBe(true)
    expect(isRightPanelExpanded(null, () => ({ openTab() {}, isExpanded: () => false }))).toBe(false)

    const openHtml = renderToStaticMarkup(
      <Workbench state={autoDone()} mobileOpen actions={{ answer: () => {}, closePanel: () => {} }} />,
    )
    expect(openHtml).toContain('data-nlfm-mobile-open="true"')
    expect(openHtml).toContain('data-nlfm-close-panel=""')
    expect(stripTags(openHtml)).toContain('← 回对话')

    const closedHtml = renderToStaticMarkup(
      <Workbench state={autoDone()} mobileOpen={false} actions={{ answer: () => {}, closePanel: () => {} }} />,
    )
    expect(closedHtml).not.toContain('data-nlfm-mobile-open="true"')
  })

  it('窄屏（<=768px）下若宿主左侧会话栏展开挤压中间列，顺手触发收起按钮；已收起或宽屏不误触', () => {
    let collapseClicks = 0
    const makeNarrowDoc = (sidebarCollapsed: boolean) => ({
      querySelector: (sel: string) => {
        if (sel === '[class*="_frame"]') {
          return { hasAttribute: (k: string) => k === 'data-sidebar-collapsed' && sidebarCollapsed }
        }
        if (sel.includes('收起侧边栏')) {
          return sidebarCollapsed
            ? null
            : {
                disabled: false,
                hasAttribute: () => false,
                getAttribute: () => null,
                click: () => {
                  collapseClicks += 1
                },
              }
        }
        return null
      },
    }) as unknown as Document

    // 宽屏下即使左栏展开也不自动折叠
    expect(collapseExpandedLeftSidebarOnNarrow(makeNarrowDoc(false), { innerWidth: 1440 })).toBe(false)
    expect(collapseClicks).toBe(0)

    // 窄屏下左栏已折叠（56px 轨道）时不误触重新展开
    expect(collapseExpandedLeftSidebarOnNarrow(makeNarrowDoc(true), { innerWidth: 390 })).toBe(false)
    expect(collapseClicks).toBe(0)

    // 窄屏下左栏处于展开挤压态（无 data-sidebar-collapsed）时自动收起释放中间列
    expect(collapseExpandedLeftSidebarOnNarrow(makeNarrowDoc(false), { innerWidth: 390 })).toBe(true)
    expect(collapseClicks).toBe(1)
  })
})

describe('3. [G-14] 左侧常驻 body > div#root [role="tree"] 下按 Escape 准确弹出确认条', () => {
  it('左侧会话列表常驻 [role="tree"] 与非用户主动展开的子智能体按钮均不阻塞 Escape 防误触确认条', () => {
    const makeVisibleEl = (attrs: Record<string, string>) => ({
      hasAttribute: (k: string) => Object.hasOwn(attrs, k),
      getAttribute: (k: string) => attrs[k] ?? null,
      removeAttribute: (k: string) => {
        delete attrs[k]
      },
    })

    // 真实 DSH 页面：body > div#root 内常驻左侧会话树 role="tree"，且可能有悬停误开的 aria-expanded="true"（无 data-nlfm-user-opened）
    const sidebarTree = makeVisibleEl({ role: 'tree' })
    const hoverOpenedSubagentBtn = makeVisibleEl({ 'aria-haspopup': 'tree', 'aria-expanded': 'true' })
    let bodyPointerDowns = 0

    const realisticDshDoc = {
      body: {
        removeAttribute: () => {},
        dispatchEvent: () => {
          bodyPointerDowns += 1
          return true
        },
      },
      querySelectorAll: (sel: string) => {
        // 如果错误地查询了 body > div [role="tree"]，就会命中 sidebarTree！
        if (sel.includes('body > div [role="tree"]')) return [sidebarTree]
        if (sel.includes('data-nlfm-user-opened="1"')) return []
        if (sel.includes('button[aria-haspopup="tree"][aria-expanded="true"]')) return [hoverOpenedSubagentBtn]
        return []
      },
    } as unknown as Document

    expect(hasOpenBlockingOverlay(realisticDshDoc)).toBe(false)

    let keyListener: ((e: KeyboardEvent) => void) | undefined
    let escAsking = false
    const dispose = installEscapeGuard({
      isLive: () => true,
      isEscAsking: () => escAsking,
      setEscAsk: (v) => {
        escAsking = v
      },
      doc: realisticDshDoc,
      target: {
        addEventListener: (_t, fn) => {
          keyListener = fn
        },
        removeEventListener: () => {
          keyListener = undefined
        },
      },
    })

    let prevented = 0
    let stopped = 0
    keyListener!({
      key: 'Escape',
      repeat: false,
      isComposing: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault: () => {
        prevented += 1
      },
      stopPropagation: () => {
        stopped += 1
      },
    } as unknown as KeyboardEvent)

    // 必须成功拦截裸 Esc 弹出确认条，并顺手收起悬停误弹的子智能体浮层
    expect(escAsking).toBe(true)
    expect(prevented).toBe(1)
    expect(stopped).toBe(1)
    expect(bodyPointerDowns).toBe(1)

    // 若用户自己主动点开了子智能体菜单（带 data-nlfm-user-opened="1"），则先当作阻塞浮层放行关闭菜单
    const userOpenedBtn = makeVisibleEl({ 'aria-haspopup': 'tree', 'aria-expanded': 'true', 'data-nlfm-user-opened': '1' })
    const docWithUserSubagent = {
      body: { removeAttribute: () => {}, dispatchEvent: () => true },
      querySelectorAll: (sel: string) => (sel.includes('data-nlfm-user-opened="1"') ? [userOpenedBtn] : []),
    } as unknown as Document
    expect(hasOpenBlockingOverlay(docWithUserSubagent)).toBe(true)

    dispose()
  })

  it('真实挂载 HeaderActions：row.running=false 但存在未禁用 [data-composer-stop] 且并存 hidden 后台会话时，按 Escape 后前台 [data-nlfm-esc-guard] 持久存在', async () => {
    type ListenerEntry = { fn: (e: unknown) => void; capture: boolean }

    function splitSelectors(sel: string): string[] {
      const parts: string[] = []
      let depth = 0
      let cur = ''
      for (const ch of sel) {
        if (ch === '[') depth += 1
        else if (ch === ']') depth = Math.max(0, depth - 1)
        if (ch === ',' && depth === 0) {
          if (cur.trim()) parts.push(cur.trim())
          cur = ''
        } else {
          cur += ch
        }
      }
      if (cur.trim()) parts.push(cur.trim())
      return parts
    }

    function matchesCompound(el: MiniElement, raw: string): boolean {
      const s = raw.trim()
      if (!s || s.includes(' ') || s.includes('>')) return false
      const tagMatch = /^[a-zA-Z0-9-]+/.exec(s)
      if (tagMatch && el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false
      const rest = tagMatch ? s.slice(tagMatch[0].length) : s
      const attrRe = /\[([a-zA-Z0-9_-]+)(?:(\*=|=)"([^"]*)")?\]/g
      let m: RegExpExecArray | null
      let matchedLen = 0
      while ((m = attrRe.exec(rest)) !== null) {
        matchedLen += m[0].length
        const attr = m[1]!
        const op = m[2]
        const expected = m[3] ?? ''
        if (!op) {
          if (!el.hasAttribute(attr)) return false
        } else if (op === '=') {
          if (el.getAttribute(attr) !== expected) return false
        } else if (op === '*=') {
          const val = el.getAttribute(attr)
          if (val === null || !val.includes(expected)) return false
        }
      }
      return matchedLen === rest.length
    }

    function matchesSelector(el: MiniElement, sel: string): boolean {
      return splitSelectors(sel).some((part) => matchesCompound(el, part))
    }

    class MiniEventTarget {
      readonly listeners = new Map<string, ListenerEntry[]>()
      addEventListener(type: string, fn: (e: unknown) => void, opts?: boolean | { capture?: boolean }) {
        const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
        const list = this.listeners.get(type) ?? []
        list.push({ fn, capture })
        this.listeners.set(type, list)
      }
      removeEventListener(type: string, fn: (e: unknown) => void, opts?: boolean | { capture?: boolean }) {
        const capture = typeof opts === 'boolean' ? opts : Boolean(opts?.capture)
        const list = this.listeners.get(type) ?? []
        this.listeners.set(
          type,
          list.filter((item) => !(item.fn === fn && item.capture === capture)),
        )
      }
      dispatchEvent(ev: { type: string; _stopped?: boolean; _immediateStopped?: boolean }): boolean {
        const list = [...(this.listeners.get(ev.type) ?? [])]
        for (const phase of [true, false]) {
          for (const item of list) {
            if (item.capture !== phase) continue
            item.fn(ev)
            if (ev._immediateStopped) return true
          }
          if (ev._stopped) break
        }
        return true
      }
    }

    class MiniNode extends MiniEventTarget {
      nodeType = 1
      nodeName = ''
      namespaceURI = 'http://www.w3.org/1999/xhtml'
      ownerDocument: MiniDocument | null = null
      parentNode: MiniNode | null = null
      parentElement: MiniElement | null = null
      childNodes: MiniNode[] = []

      get firstChild(): MiniNode | null {
        return this.childNodes[0] ?? null
      }
      get nextSibling(): MiniNode | null {
        if (!this.parentNode) return null
        const idx = this.parentNode.childNodes.indexOf(this)
        return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
      }
      appendChild<T extends MiniNode>(child: T): T {
        if (child.parentNode) child.parentNode.removeChild(child)
        child.parentNode = this
        child.parentElement = this instanceof MiniElement ? this : null
        this.childNodes.push(child)
        return child
      }
      insertBefore<T extends MiniNode>(child: T, refNode: MiniNode | null): T {
        if (!refNode) return this.appendChild(child)
        if (child.parentNode) child.parentNode.removeChild(child)
        const idx = this.childNodes.indexOf(refNode)
        child.parentNode = this
        child.parentElement = this instanceof MiniElement ? this : null
        if (idx < 0) this.childNodes.push(child)
        else this.childNodes.splice(idx, 0, child)
        return child
      }
      removeChild<T extends MiniNode>(child: T): T {
        const idx = this.childNodes.indexOf(child)
        if (idx >= 0) this.childNodes.splice(idx, 1)
        child.parentNode = null
        child.parentElement = null
        return child
      }
      contains(other: MiniNode | null): boolean {
        let cur: MiniNode | null = other
        while (cur) {
          if (cur === this) return true
          cur = cur.parentNode
        }
        return false
      }
    }

    class MiniText extends MiniNode {
      data: string
      constructor(text: string, doc: MiniDocument) {
        super()
        this.nodeType = 3
        this.nodeName = '#text'
        this.data = text
        this.ownerDocument = doc
      }
      get nodeValue() {
        return this.data
      }
      set nodeValue(v: string) {
        this.data = v
      }
      get textContent() {
        return this.data
      }
      set textContent(v: string) {
        this.data = v
      }
    }

    class MiniElement extends MiniNode {
      readonly tagName: string
      readonly attrs = new Map<string, string>()
      readonly style: Record<string, unknown> & { setProperty: (k: string, v: string) => void } = {
        setProperty(k: string, v: string) {
          this[k] = v
        },
      }
      constructor(tag: string, doc: MiniDocument) {
        super()
        this.nodeType = 1
        this.tagName = tag.toUpperCase()
        this.nodeName = this.tagName
        this.ownerDocument = doc
      }
      get className(): string {
        return this.attrs.get('class') ?? ''
      }
      set className(v: string) {
        if (v) this.attrs.set('class', String(v))
        else this.attrs.delete('class')
      }
      get hidden(): boolean {
        return this.attrs.has('hidden')
      }
      set hidden(v: boolean) {
        if (v) this.attrs.set('hidden', '')
        else this.attrs.delete('hidden')
      }
      get disabled(): boolean {
        return this.attrs.has('disabled')
      }
      set disabled(v: boolean) {
        if (v) this.attrs.set('disabled', '')
        else this.attrs.delete('disabled')
      }
      get textContent(): string {
        return this.childNodes.map((c) => (c instanceof MiniElement || c instanceof MiniText ? c.textContent : '')).join('')
      }
      set textContent(v: string) {
        this.childNodes = v ? [new MiniText(v, this.ownerDocument!)] : []
      }
      setAttribute(k: string, v: string) {
        this.attrs.set(k, String(v))
      }
      getAttribute(k: string): string | null {
        return this.attrs.get(k) ?? null
      }
      hasAttribute(k: string): boolean {
        return this.attrs.has(k)
      }
      removeAttribute(k: string) {
        this.attrs.delete(k)
      }
      matches(sel: string): boolean {
        return matchesSelector(this, sel)
      }
      closest(sel: string): MiniElement | null {
        let cur: MiniElement | null = this
        while (cur) {
          if (matchesSelector(cur, sel)) return cur
          cur = cur.parentElement
        }
        return null
      }
      querySelectorAll(sel: string): MiniElement[] {
        const out: MiniElement[] = []
        const walk = (node: MiniNode) => {
          for (const ch of node.childNodes) {
            if (ch instanceof MiniElement) {
              if (matchesSelector(ch, sel)) out.push(ch)
              walk(ch)
            }
          }
        }
        walk(this)
        return out
      }
      querySelector(sel: string): MiniElement | null {
        return this.querySelectorAll(sel)[0] ?? null
      }
    }

    class MiniDocument extends MiniNode {
      readonly documentElement: MiniElement
      readonly body: MiniElement
      defaultView: unknown = null
      activeElement: MiniElement | null = null
      constructor() {
        super()
        this.nodeType = 9
        this.nodeName = '#document'
        this.ownerDocument = null
        this.documentElement = new MiniElement('html', this)
        this.body = new MiniElement('body', this)
        this.documentElement.appendChild(this.body)
        this.appendChild(this.documentElement)
      }
      createElement(tag: string): MiniElement {
        return new MiniElement(tag, this)
      }
      createElementNS(_ns: string, tag: string): MiniElement {
        return new MiniElement(tag, this)
      }
      createTextNode(text: string): MiniText {
        return new MiniText(text, this)
      }
      querySelectorAll(sel: string): MiniElement[] {
        return this.documentElement.querySelectorAll(sel)
      }
      querySelector(sel: string): MiniElement | null {
        return this.documentElement.querySelector(sel)
      }
    }

    const doc = new MiniDocument()
    const winTarget = new MiniEventTarget()
    class FakeHTMLIFrameElement {}
    const win = Object.assign(winTarget, {
      document: doc,
      innerWidth: 1440,
      innerHeight: 900,
      navigator: { userAgent: 'node' },
      HTMLIFrameElement: FakeHTMLIFrameElement,
      HTMLElement: MiniElement,
    }) as unknown as Window & typeof globalThis & MiniEventTarget
    ;(win as unknown as { window: unknown }).window = win
    doc.defaultView = win

    const g = globalThis as Record<string, unknown>
    const prevWindow = g.window
    const prevDocument = g.document
    const prevActEnv = g.IS_REACT_ACT_ENVIRONMENT
    const prevFetch = g.fetch

    g.window = win
    g.document = doc
    g.IS_REACT_ACT_ENVIRONMENT = true
    g.fetch = async () => ({
      json: async () => ({ ok: false }),
    })

    const container = doc.createElement('div')
    container.setAttribute('id', 'root')
    doc.body.appendChild(container)
    const root = createRoot(container as unknown as Element)

    try {
      const HeaderActions = createHeaderActions(() => undefined, () => undefined)
      // s0 是后台隐藏会话（甚至设 running=true 模拟后台仍在跑或残留状态），s1 是前台可见会话（row.running=false，靠宿主停止按钮判定运行态）
      const useDualSessions = <T,>(
        sel: (s: { byId: Record<string, { running?: boolean; projectionValues?: Record<string, unknown> }> }) => T,
      ) =>
        sel({
          byId: {
            s0: { running: true, projectionValues: { agentPreset: 'nlfm-auto' } },
            s1: { running: false, projectionValues: { agentPreset: 'nlfm-auto' } },
          },
        })

      await act(async () => {
        root.render(
          <div>
            <div hidden data-test-session="s0">
              <HeaderActions sessionId="s0" useSessions={useDualSessions} />
            </div>
            <div data-test-session="s1">
              <HeaderActions sessionId="s1" useSessions={useDualSessions} />
              <button type="button" data-composer-stop="1">
                停止
              </button>
            </div>
          </div>,
        )
      })

      const bgHost = container.querySelector('[data-test-session="s0"]')!
      const fgHost = container.querySelector('[data-test-session="s1"]')!
      expect(bgHost.querySelector('[data-nlfm-esc-guard]')).toBeNull()
      expect(fgHost.querySelector('[data-nlfm-esc-guard]')).toBeNull()

      const makeEscapeEvent = () => {
        const ev = {
          type: 'keydown',
          key: 'Escape',
          repeat: false,
          isComposing: false,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          shiftKey: false,
          defaultPrevented: false,
          _stopped: false,
          _immediateStopped: false,
          preventDefault() {
            this.defaultPrevented = true
          },
          stopPropagation() {
            this._stopped = true
          },
          stopImmediatePropagation() {
            this._stopped = true
            this._immediateStopped = true
          },
        }
        return ev
      }

      // 第一次派发真实 window Escape：后台 hidden 会话 s0 不得抢先拦截，前台 s1 的确认条必须弹出且持久存在（不被 useEffect 清回 false）
      const esc1 = makeEscapeEvent()
      await act(async () => {
        win.dispatchEvent(esc1)
      })

      expect(esc1.defaultPrevented).toBe(true)
      expect(bgHost.querySelector('[data-nlfm-esc-guard]')).toBeNull()
      const guard = fgHost.querySelector('[data-nlfm-esc-guard]')
      expect(guard).not.toBeNull()
      expect(guard!.textContent).toContain('正在排版，确定要停止吗？')

      // 第二次派发真实 window Escape：通过 escAskRef 准确感知已处于询问态，收起确认条且继续拦截不透传给宿主
      const esc2 = makeEscapeEvent()
      await act(async () => {
        win.dispatchEvent(esc2)
      })
      expect(esc2.defaultPrevented).toBe(true)
      expect(fgHost.querySelector('[data-nlfm-esc-guard]')).toBeNull()

      // 进一步验证 stageActive：即使移除宿主停止按钮且 row.running=false，只要后端 state 同步到 activeStage 非空，按 Escape 同样持久弹出确认条
      g.fetch = async () => ({
        json: async () => ({
          ok: true,
          state: {
            ...autoDone(),
            session: 's2',
            step: 'format',
            activeStage: { tool: 'nlfm_prepare', label: '准备中', startedAt: 1 },
          },
        }),
      })
      const useStageSessions = <T,>(
        sel: (s: { byId: Record<string, { running?: boolean; projectionValues?: Record<string, unknown> }> }) => T,
      ) =>
        sel({
          byId: {
            s0: { running: true, projectionValues: { agentPreset: 'nlfm-auto' } },
            s2: { running: false, projectionValues: { agentPreset: 'nlfm-auto' } },
          },
        })
      await act(async () => {
        root.render(
          <div>
            <div aria-hidden="true" data-test-session="s0">
              <HeaderActions sessionId="s0" useSessions={useStageSessions} />
            </div>
            <div data-test-session="s2">
              <HeaderActions sessionId="s2" useSessions={useStageSessions} />
            </div>
          </div>,
        )
      })
      const stageHost = container.querySelector('[data-test-session="s2"]')!
      const esc3 = makeEscapeEvent()
      await act(async () => {
        win.dispatchEvent(esc3)
      })
      expect(esc3.defaultPrevented).toBe(true)
      expect(stageHost.querySelector('[data-nlfm-esc-guard]')).not.toBeNull()
    } finally {
      await act(async () => {
        root.unmount()
      })
      if (prevWindow === undefined) delete g.window
      else g.window = prevWindow
      if (prevDocument === undefined) delete g.document
      else g.document = prevDocument
      if (prevActEnv === undefined) delete g.IS_REACT_ACT_ENVIRONMENT
      else g.IS_REACT_ACT_ENVIRONMENT = prevActEnv
      if (prevFetch === undefined) delete g.fetch
      else g.fetch = prevFetch
    }
  })
})

describe('4. [G-11] 非用户点击的「N个子智能体」浮层彻底压制与主动点击开/关状态追踪', () => {
  it('仅在本插件会话标记 body[data-nlfm-active="1"]；首次真实 click 才置 data-nlfm-subagent-open="1"，再点或点外部立即清除', () => {
    expect(cssSource).toContain('body[data-nlfm-active="1"]:not([data-nlfm-subagent-open="1"]) > div:not(#root):has([role="tree"])')
    expect(cssSource).toContain('display: none !important;')

    const bodyAttrs: Record<string, string> = {}
    const triggerAttrs: Record<string, string> = { 'aria-haspopup': 'tree', 'aria-expanded': 'false' }
    const listeners = new Map<string, ((e: unknown) => void)[]>()
    let pointerDownDispatched = 0

    const triggerEl = {
      hasAttribute: (k: string) => Object.hasOwn(triggerAttrs, k),
      getAttribute: (k: string) => triggerAttrs[k] ?? null,
      setAttribute: (k: string, v: string) => {
        triggerAttrs[k] = v
      },
      removeAttribute: (k: string) => {
        delete triggerAttrs[k]
      },
      closest: (sel: string) => (sel === 'button[aria-haspopup="tree"]' ? triggerEl : null),
    }

    const outsideInRoot = {
      closest: (sel: string) => (sel === '#root' ? {} : null),
    }

    const fakeDoc = {
      body: {
        getAttribute: (k: string) => bodyAttrs[k] ?? null,
        setAttribute: (k: string, v: string) => {
          bodyAttrs[k] = v
        },
        removeAttribute: (k: string) => {
          delete bodyAttrs[k]
        },
        dispatchEvent: () => {
          pointerDownDispatched += 1
          return true
        },
      },
      querySelectorAll: (sel: string) => {
        if (sel.includes('aria-expanded="true"')) {
          return triggerAttrs['aria-expanded'] === 'true' ? [triggerEl] : []
        }
        if (sel.includes('data-nlfm-user-opened')) {
          return triggerAttrs['data-nlfm-user-opened'] ? [triggerEl] : []
        }
        return []
      },
      addEventListener: (type: string, fn: (e: unknown) => void) => {
        listeners.set(type, [...(listeners.get(type) ?? []), fn])
      },
      removeEventListener: (type: string, fn: (e: unknown) => void) => {
        listeners.set(type, (listeners.get(type) ?? []).filter((x) => x !== fn))
      },
    } as unknown as Document

    const cleanup = installSubagentPopoverGuard(fakeDoc)
    expect(bodyAttrs['data-nlfm-active']).toBe('1')
    expect(bodyAttrs['data-nlfm-subagent-open']).toBeUndefined()

    // 1. 鼠标悬停掠过：拦截事件传播，且绝不标记 data-nlfm-subagent-open
    let hoverStopped = 0
    for (const fn of listeners.get('mouseover') ?? []) {
      fn({ target: triggerEl, stopPropagation: () => void (hoverStopped += 1) })
    }
    expect(hoverStopped).toBe(1)
    expect(bodyAttrs['data-nlfm-subagent-open']).toBeUndefined()

    // 2. 用户主动点击按钮展开：标记 body 与按钮的 data-nlfm-subagent-open="1" 和 data-nlfm-user-opened="1"
    for (const fn of listeners.get('click') ?? []) {
      fn({ target: triggerEl, preventDefault: () => {}, stopPropagation: () => {} })
    }
    triggerAttrs['aria-expanded'] = 'true'
    expect(bodyAttrs['data-nlfm-subagent-open']).toBe('1')
    expect(triggerAttrs['data-nlfm-subagent-open']).toBe('1')
    expect(triggerAttrs['data-nlfm-user-opened']).toBe('1')

    // 3. 用户再次点击同一按钮：移除标记并调用 dismissSubagentPopovers 收起
    for (const fn of listeners.get('click') ?? []) {
      fn({ target: triggerEl, preventDefault: () => {}, stopPropagation: () => {} })
    }
    expect(bodyAttrs['data-nlfm-subagent-open']).toBeUndefined()
    expect(triggerAttrs['data-nlfm-user-opened']).toBeUndefined()
    expect(pointerDownDispatched).toBe(1)

    // 4. 再次点击展开后，点击页面外部（#root 内空白处）：自动清除标记并收起
    for (const fn of listeners.get('click') ?? []) {
      fn({ target: triggerEl, preventDefault: () => {}, stopPropagation: () => {} })
    }
    expect(bodyAttrs['data-nlfm-subagent-open']).toBe('1')
    for (const fn of listeners.get('click') ?? []) {
      fn({ target: outsideInRoot, preventDefault: () => {}, stopPropagation: () => {} })
    }
    expect(bodyAttrs['data-nlfm-subagent-open']).toBeUndefined()
    expect(pointerDownDispatched).toBe(2)

    // 5. 离开本插件会话卸载时，彻底清除 data-nlfm-active，不污染普通会话
    cleanup()
    expect(bodyAttrs['data-nlfm-active']).toBeUndefined()
    expect(dismissSubagentPopovers(fakeDoc)).toBe(true)
  })
})

describe('5. [G-13 & G-15 & C-05] 一步步来第2站判据、只帮我查文案与单一报告下载按钮', () => {
  it('[G-13] 一步步来第 2 站（verify 轮已标 done 但无 selftest，或 loopPaused=true）：isVerifyRoundDone 返回 false，顶栏显示「请确认·看面板」', () => {
    const base = autoDone()
    // 复现真实后端 buildPaper 跑完第一遍：rounds[2] ('verify') 已是 'done'，但尚无 output.selftest
    const stepFirstDraft: SessionState & { loopPaused?: boolean } = {
      ...base,
      mode: 'step',
      step: 'verify',
      loopPaused: true,
      rounds: [
        { ...base.rounds[0]!, status: 'done' },
        { ...base.rounds[1]!, status: 'done' },
        { ...base.rounds[2]!, id: 'verify', status: 'done' },
      ],
      output: {
        ...base.output!,
        selftest: undefined,
      },
      delivered: undefined,
    }

    expect(isVerifyRoundDone(stepFirstDraft)).toBe(false)
    // 即使后端未传 loopPaused，仅凭 mode==='step' && step!=='deliver' && !output.selftest 也返回 false
    const { loopPaused: _lp, ...withoutLoopPaused } = stepFirstDraft
    expect(isVerifyRoundDone(withoutLoopPaused)).toBe(false)

    expect(headline(withoutLoopPaused).title).toBe('初稿已排好，请过目页面与格式')
    expect(isDeliveredState(withoutLoopPaused, false)).toBe(false)
    expect(isStepPauseState(withoutLoopPaused, false)).toBe(true)
    expect(resolvePanelBtnLabel('step', { running: false, ready: false, stepWaiting: true })).toBe('请确认·看面板')

    const HeaderActions = createHeaderActions(() => undefined, () => undefined)
    const useStepSession = <T,>(sel: (s: { byId: Record<string, { running?: boolean; projectionValues?: Record<string, unknown> }> }) => T) =>
      sel({ byId: { s2: { running: false, projectionValues: { agentPreset: 'nlfm-step' } } } })
    const headerPauseHtml = renderToStaticMarkup(
      createElement(HeaderActions, { sessionId: 's2', useSessions: useStepSession, stepWaitingHint: true }),
    )
    expect(stripTags(headerPauseHtml)).toContain('请确认·看面板')
    expect(stripTags(headerPauseHtml)).not.toContain('排好了·看面板')

    // 真正进入 deliver 后才显示“排好了·看面板”
    const stepDelivered: SessionState = { ...withoutLoopPaused, step: 'deliver' }
    expect(isVerifyRoundDone(stepDelivered)).toBe(true)
    expect(isDeliveredState(stepDelivered, false)).toBe(true)
    expect(resolvePanelBtnLabel('step', { running: false, ready: true, stepWaiting: false })).toBe('排好了·看面板')
  })

  it('[G-15 & C-05] 只帮我查顶栏按钮显示「检查报告 / 检查中·看报告 / 查好了·看报告」，进度墙不写「两轮都做完了」，且顶部仅保留单一「下载检查报告」按钮', () => {
    expect(resolvePanelBtnLabel('check', { running: false, ready: false })).toBe('检查报告')
    expect(resolvePanelBtnLabel('check', { running: true, ready: false })).toBe('检查中·看报告')
    expect(resolvePanelBtnLabel('check', { running: false, ready: true })).toBe('查好了·看报告')

    const HeaderActions = createHeaderActions(() => undefined, () => undefined)
    const makeCheckUseSessions = (running: boolean) => <T,>(
      sel: (s: { byId: Record<string, { running?: boolean; projectionValues?: Record<string, unknown> }> }) => T,
    ) => sel({ byId: { sc: { running, projectionValues: { agentPreset: 'nlfm-check' } } } })

    expect(stripTags(renderToStaticMarkup(createElement(HeaderActions, { sessionId: 'sc', useSessions: makeCheckUseSessions(false) })))).toContain('检查报告')
    expect(stripTags(renderToStaticMarkup(createElement(HeaderActions, { sessionId: 'sc', useSessions: makeCheckUseSessions(true) })))).toContain('检查中·看报告')
    expect(stripTags(renderToStaticMarkup(createElement(HeaderActions, { sessionId: 'sc', useSessions: makeCheckUseSessions(false), deliveredHint: true })))).toContain('查好了·看报告')

    // 进度墙标题在 check 模式下完成时说“格式拆解与逐项核对已完成”，过渡时不说“正在衔接下一步”
    const checkRounds = [
      { id: 'format' as const, title: '拆格式', about: '拆解规范', status: 'done' as const, slips: [] },
      { id: 'verify' as const, title: '逐项核对', about: '核对文档', status: 'done' as const, slips: [] },
    ]
    const wallDoneText = stripTags(renderToStaticMarkup(<RoundsWall rounds={checkRounds} mode="check" step="deliver" />))
    expect(wallDoneText).toContain('格式拆解与逐项核对已完成')
    expect(wallDoneText).not.toContain('两轮都做完了')

    const wallMidText = stripTags(
      renderToStaticMarkup(
        <RoundsWall
          rounds={[checkRounds[0]!, { ...checkRounds[1]!, status: 'waiting' }]}
          mode="check"
          step="verify"
          sessionRunning
        />,
      ),
    )
    expect(wallMidText).not.toContain('正在衔接下一步')

    // C-05：check 模式下即使存在 output.honest，顶部也只显示唯一的「下载检查报告」，不并排摆「下载复核清单」
    const honestMock: HonestSummary = {
      pass: 12,
      default: 20,
      review: [{ id: 'r1', part: 'cover', prop: '字体', say: 'cover（rows）：宋体', why: '需核对', pages: [1], from: 'spec' }],
      line: '按规范核对通过12项',
    }
    const checkWithHonest: SessionState = {
      ...checkDone(),
      mode: 'check',
      step: 'deliver',
      output: {
        ...checkDone().output!,
        honest: honestMock,
      },
    }
    const checkHtml = renderToStaticMarkup(<Workbench state={checkWithHonest} actions={{ answer: () => {} }} />)
    expect(checkHtml).toContain('data-nlfm-download="check"')
    expect(checkHtml).not.toContain('data-nlfm-download="honest"')
    expect(stripTags(checkHtml)).toContain('下载检查报告')
    expect(stripTags(checkHtml)).not.toContain('下载复核清单')

    // 对照：auto 模式下仍然保留复核清单下载按钮
    const autoWithHonest: SessionState = {
      ...autoDone(),
      output: { ...autoDone().output!, honest: honestMock },
    }
    const autoHtml = renderToStaticMarkup(<Workbench state={autoWithHonest} actions={{ answer: () => {} }} />)
    expect(autoHtml).toContain('data-nlfm-download="pdf"')
    expect(autoHtml).toContain('data-nlfm-download="honest"')
  })
})

describe('6. [G-17 & G-19] 数值浮点数修约、内部英文槽位/部位中文化与 Asks 多项折叠', () => {
  it('[G-17] fmtValue 与 humanizeWordText 修约长浮点数，扩充 SLOT_LABELS 并将 HonestReview 英文 part 转中文', () => {
    expect(fmtValue('595.2755905511812 × 841.8897637795277')).toBe('595.3 × 841.9磅')
    expect(fmtValue('595.276 × 841.89', 'paper')).toBe('595.3 × 841.9磅')
    expect(fmtValue(28.346456692913385)).toBe('28.35')
    expect(fmtValue(28.346456692913385, 'inset')).toBe('28.3磅')
    expect(fmtValue(1.5)).toBe('1.5')
    expect(fmtValue(29, 'lines-per-page')).toBe('29行')
    expect(humanizeWordText('上边距72.0000001磅，左边距90.7086614磅')).toBe('上边距72.0磅，左边距90.7磅')

    expect(humanizeHonestSay('封面（rows）：三号宋体')).toBe('封面（各栏）：三号宋体')
    expect(humanizeHonestSay('页眉（left）：示例大学硕士学位论文')).toBe('页眉（左侧）：示例大学硕士学位论文')
    expect(humanizeHonestSay('页眉（right）：章节标题')).toBe('页眉（右侧）：章节标题')
    expect(humanizeHonestSay('页脚（center）：页码居中')).toBe('页脚（居中）：页码居中')
    expect(humanizeHonestSay('表格（note）：五号宋体')).toBe('表格（注释）：五号宋体')
    expect(humanizeHonestSay('cover（title）：二号黑体')).toBe('封面（标题）：二号黑体')
    expect(humanizeHonestSay('header（page）：页眉距边界')).toBe('页眉（页面）：页眉距边界')
    expect(humanizeHonestSay('footer（footer）：页脚底边')).toBe('页脚（页脚）：页脚底边')
    expect(humanizeHonestSay('「cover」', 'cover')).toBe('「封面」')
    expect(humanizePartName('references')).toBe('参考文献')

    const s = autoDone()
    const honestHtml = renderToStaticMarkup(
      <HonestReview
        list={[
          {
            id: 'h1',
            part: 'cover',
            prop: '字体',
            say: 'cover（rows）：小三号黑体',
            why: '排了，但检查器量不到这一项',
            pages: [1],
            from: 'spec',
          },
        ]}
        c={{
          state: s,
          results: new Map(),
          numbers: false,
          setNumbers: () => {},
          located: undefined,
          pick: () => {},
          jump: () => {},
          canPick: () => false,
          actions: { answer: () => {} },
          sessionRunning: false,
          now: 0,
        }}
      />,
    )
    expect(stripTags(honestHtml)).toContain('封面（各栏）：小三号黑体')
    expect(stripTags(honestHtml)).not.toContain('cover')
    expect(stripTags(honestHtml)).not.toContain('rows')
  })

  it('[G-19] Asks 未选事项超过 2 项时默认仅展开前 2 项并显示「展开其余N项待定事项」，展开后显示全部', () => {
    const sixAsks: Ask[] = Array.from({ length: 6 }, (_, i) => ({
      id: `ask-${i + 1}`,
      title: `待定问题第${i + 1}项`,
      detail: '规范与范文写法不同，请确认按哪一种排。',
      options: [
        { id: 'spec', label: '按规范' },
        { id: 'sample', label: '按范文' },
      ],
    }))

    const ctx = { pick: () => {}, canPick: () => false, actions: { answer: () => {}, relay: 'auto' as const } }
    const collapsedHtml = renderToStaticMarkup(<Asks asks={sixAsks} c={ctx} />)
    const collapsedText = stripTags(collapsedHtml)
    expect(collapsedText).toContain('待定问题第1项')
    expect(collapsedText).toContain('待定问题第2项')
    expect(collapsedText).not.toContain('待定问题第3项')
    expect(collapsedText).not.toContain('待定问题第6项')
    expect(collapsedHtml).toContain('data-nlfm-asks-more="4"')
    expect(collapsedText).toContain('展开其余4项待定事项')

    // 点开（expanded）后全部 6 项可见且折叠按钮消失
    const expandedHtml = renderToStaticMarkup(<Asks asks={sixAsks} c={ctx} initialExpanded />)
    const expandedText = stripTags(expandedHtml)
    for (let i = 1; i <= 6; i += 1) {
      expect(expandedText).toContain(`待定问题第${i}项`)
    }
    expect(expandedHtml).not.toContain('data-nlfm-asks-more')

    // 未选项不超过 2 项时不渲染折叠按钮
    const twoAsksHtml = renderToStaticMarkup(<Asks asks={sixAsks.slice(0, 2)} c={ctx} />)
    expect(twoAsksHtml).not.toContain('data-nlfm-asks-more')
  })
})
