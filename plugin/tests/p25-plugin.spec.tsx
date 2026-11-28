/**
 * P25 插件专项回归测试：
 * 1. P0-1：Windows workspace-write 沙箱预检当场拦截（WORKFLOW_SANDBOX_UNSUPPORTED），且交件区不展示误导性的「打开模型设置」按钮。
 * 2. P0-2 & P0-3：agent/created 使用 agent.model.select() 同步完成子代理推理档位降档与路由对齐；存在 model.select 时 agent/request 不再触碰模型配置；fanout 确定性启动阻断 0 重试 + 契约报错 permanent 分类 + 同指纹快败熔断。
 * 3. Alert-Fatigue 降噪：honest.classify 携带 docPresence 时，缺席文档要素与缺失章节归入 notApplicable / omittedParts（绝不入 passIds），非动作性 unsure 与印装项自动过滤，同条款耦合并列选项合并。
 * 4. Wave 4 前端 UX：DSH 0.2.2-rc.5 aria-haspopup="dialog" 子智能体按钮识别、failedAreas 诚实口径、Ask pending/failed 态、重排独立计时 currentRunStartedAt、foldedHint 与 CSS 作用域/z-index 守卫。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { apply as applyAgent } from '../src/agent.ts'
import { findSubagentTrigger, hasOpenBlockingOverlay } from '../src/client/host.ts'
import { installSubagentPopoverGuard } from '../src/client/index.ts'
import { IntakeView } from '../src/client/Intake.tsx'
import { pendingAsks, sourceLegend, sourceTag } from '../src/client/view.ts'
import { Asks, Workbench } from '../src/client/Workbench.tsx'
import type { Profile } from '../src/engine.ts'
import { failureKind, isFatalStartError, pooledFanout, type RunOne } from '../src/fanout.ts'
import { dedupeAsks, isActionableUnsure } from '../src/formatting.ts'
import { classify } from '../src/honest.ts'
import {
  checkWorkflowSandboxCompatibility,
  clearModelPreflightCache,
  preflightSessionModel,
} from '../src/model-preflight.ts'
import { SlotPool } from '../src/pool.ts'
import type { Ask, CheckReport, FormatItem } from '../src/shared.ts'
import { autoDone } from './fixtures.ts'

const stripTags = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
const cssSource = fs.readFileSync(path.resolve(import.meta.dirname, '../src/client/Panel.module.css'), 'utf8')

describe('P25-1: Windows workspace-write 沙箱兼容预检', () => {
  beforeEach(() => clearModelPreflightCache())

  it('ptcRuntime.sandboxMode 为 undefined 且会话为 workspace-write 时，开排预检立刻拦截并提示切换完全权限', async () => {
    const fakeCtx = {
      get: (name: string) => {
        if (name === 'ptcRuntime') return { sandboxMode: undefined }
        if (name === 'sandboxPolicy') {
          return {
            resolve: () => ({ mode: 'workspace-write', source: 'default' }),
          }
        }
        return undefined
      },
    }

    const compat = await checkWorkflowSandboxCompatibility(fakeCtx as never, 's-win')
    expect(compat?.ok).toBe(false)
    expect(compat?.code).toBe('WORKFLOW_SANDBOX_UNSUPPORTED')
    expect(compat?.workflowBlocked).toBe(true)
    expect(compat?.sandboxMode).toBe('workspace-write')
    expect(compat?.error).toContain('完全权限')

    const pre = await preflightSessionModel(fakeCtx as never, 's-win')
    expect(pre.ok).toBe(false)
    expect(pre.code).toBe('WORKFLOW_SANDBOX_UNSUPPORTED')

    // 交件区针对沙箱阻断不展示误导性的「打开模型设置」按钮
    const html = renderToStaticMarkup(
      createElement(IntakeView, {
        mode: 'auto',
        draft: { paper: { name: 'paper.md', bytes: 1024 }, profile: 'generic-cn' },
        profiles: [{ id: 'generic-cn', name: '通用' }],
        errors: {},
        error: pre.error,
        preflightBlock: pre,
        on: { add() {}, remove() {}, setKind() {}, setProfile() {}, start() {} },
        onOpenSettings() {},
      }),
    )
    expect(stripTags(html)).toContain('完全权限')
    expect(html).not.toContain('data-nlfm-intake-open-settings')
  })

  it('ptcRuntime.sandboxMode 非空但 Windows ACL sandbox.confine() 报 SetNamedSecurityInfoW Win32 5 时，同样当场拦截', async () => {
    const fakeCtx = {
      get: (name: string) => {
        if (name === 'ptcRuntime') return { sandboxMode: 'workspace-write' }
        if (name === 'sandboxPolicy') {
          return {
            resolve: () => ({ mode: 'workspace-write', workspaceRoot: 'G:\\MOYU\\新建文件夹', sessionId: 's-acl' }),
          }
        }
        if (name === 'sandbox') {
          return {
            confine: async () => {
              throw new Error('sandbox-local: windows-acl workspace grant failed: SetNamedSecurityInfoW failed (Win32 5)')
            },
          }
        }
        return undefined
      },
    }
    const compat = await checkWorkflowSandboxCompatibility(fakeCtx as never, 's-acl')
    expect(compat?.ok).toBe(false)
    expect(compat?.code).toBe('WORKFLOW_SANDBOX_UNSUPPORTED')
    expect(compat?.error).toContain('完全权限')
    expect(compat?.error).toContain('SetNamedSecurityInfoW')
  })

  it('切换为 danger-full-access 后沙箱预检放行', async () => {
    const fakeCtx = {
      get: (name: string) => {
        if (name === 'ptcRuntime') return { sandboxMode: undefined }
        if (name === 'sandboxPolicy') return { resolve: () => ({ mode: 'danger-full-access', source: 'session' }) }
        return undefined
      },
    }
    expect(await checkWorkflowSandboxCompatibility(fakeCtx as never, 's-win')).toBeUndefined()
  })
})

describe('P25-2: agent/created 使用 agent.model.select() 与 fanout 熔断守卫', () => {
  it('子代理在 agent/created 阶段经 agent.model.select() 降档推理力度；支持 model.select 时 agent/request 不触碰模型配置', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const selected: unknown[] = []
    const fakeCtx = {
      on: (ev: string, fn: (...args: unknown[]) => unknown) => {
        handlers.set(ev, fn)
      },
      get: () => undefined,
      effect: (fn: () => unknown) => fn(),
      systemPrompt: {
        getSectionOrder: () => 0,
        section: () => () => {},
      },
      tools: {
        schemas: () => [],
        register: () => () => {},
        restrict: () => () => {},
      },
    }
    applyAgent(fakeCtx as never, { mode: 'auto' } as never)

    const createdHandler = handlers.get('agent/created') as ((arg: { agent: unknown }) => Promise<void>) | undefined
    const reqHandler = handlers.get('agent/request') as ((payload: unknown, next: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>) | undefined
    expect(createdHandler).toBeDefined()
    expect(reqHandler).toBeDefined()

    const childAgent = {
      session: { id: 'child-1', header: { origin: 'subagent', delegationDepth: 1 } },
      ctx: fakeCtx,
      model: {
        current: () => ({ provider: 'deepseek-account', model: 'deepseek-v4-flash', reasoningEffort: 'max' }),
        select: (sel: unknown) => {
          selected.push(sel)
        },
      },
    }

    await createdHandler!({ agent: childAgent })
    expect(selected).toEqual([{ provider: 'deepseek-account', model: 'deepseek-v4-flash', reasoningEffort: 'low' }])

    // agent/request 在存在 agent.model.select 时绝对不改写 request 的 provider/model/reasoningEffort
    const rawReq = { provider: 'deepseek-account', model: 'deepseek-v4-flash', reasoningEffort: 'max' }
    const outReq = await reqHandler!({ agent: childAgent }, async () => rawReq)
    expect(outReq).toBe(rawReq)
    expect(outReq.reasoningEffort).toBe('max')
  })

  it('fanout：确定性启动阻断 0 重试且记 env_blocked；契约异常归 permanent；同指纹连续快败触发批次熔断', async () => {
    expect(isFatalStartError('workflow runtime cannot enforce the workspace-write file policy')).toBe(true)
    expect(failureKind({ message: 'agent/request hook cannot change reasoningEffort after step preparation fixed' })).toBe('permanent')

    const pool = new SlotPool(() => 4)
    let calls = 0
    const blockedRunner: RunOne = async () => {
      calls += 1
      return {
        result: null,
        started: false,
        timedOut: false,
        error: 'workflow runtime cannot enforce the workspace-write file policy on Windows',
      }
    }
    const fan1 = pooledFanout(pool, blockedRunner, { retryMs: [5, 5, 5] })
    const out1 = await fan1.run(
      'format',
      [
        { id: 'a', label: 'a', prompt: 'a', schema: { type: 'object' } },
        { id: 'b', label: 'b', prompt: 'b', schema: { type: 'object' } },
      ],
    )
    expect(out1.stopReason).toBe('env_blocked')
    expect(out1.fatalError).toContain('workspace-write')
    expect(calls).toBeLessThanOrEqual(2)

    // 契约异常 permanent：即使启动了也绝不退避重试 20 次
    let contractCalls = 0
    const contractRunner: RunOne = async (_r, t) => {
      contractCalls += 1
      return {
        result: null,
        started: true,
        startedAt: Date.now(),
        endedAt: Date.now(),
        outcome: 'error',
        timedOut: false,
        error: 'agent/request hook cannot change model after step preparation fixed',
        failure: { message: `agent/request hook cannot change model after step preparation fixed (${t.id})` },
      }
    }
    const fan2 = pooledFanout(new SlotPool(() => 2), contractRunner, {
      errorBackoff: { baseMs: 1, capMs: 2, maxRetries: 10 },
    })
    const out2 = await fan2.run('format', [{ id: 'x', label: 'x', prompt: 'x', schema: { type: 'object' } }])
    expect(contractCalls).toBe(1)
    expect(out2.failed).toEqual([0])
    expect(out2.errorRetries).toBeUndefined()
  })
})

describe('P25-3: Alert-Fatigue 降噪与 Ask 精简合并', () => {
  it('classify() 传入 docPresence 时：缺席要素/缺失章节不塞进 review 和 passIds，写作体例归 referenceNotes，重复 Emoji 去重', () => {
    const items: FormatItem[] = [
      { id: 'body-size', part: '正文', prop: '字号', say: '小四', value: 12, unit: '磅', source: { kind: 'spec', ref: { clause: '第1条', quote: '正文小四' } } },
      { id: 'eq-align', part: '公式', prop: '对齐', say: '居中', value: 'center', unit: '无', source: { kind: 'spec', ref: { clause: '第2条', quote: '公式居中' } } },
      { id: 'abs-en', part: '英文摘要', prop: '字体', say: 'Times New Roman', value: 'Times New Roman', unit: '无', source: { kind: 'spec', ref: { clause: '第3条', quote: '英文摘要字体' } } },
      { id: 'refs-font', part: '参考文献', prop: '字号', say: '五号', value: 10.5, unit: '磅', source: { kind: 'spec', ref: { clause: '第4条', quote: '参考文献五号' } } },
      { id: 'bind-note', part: '装订', prop: '其他', say: 'A4 双面打印胶装', value: 'A4 双面打印胶装', unit: '无', source: { kind: 'spec', ref: { clause: '第5条', quote: '双面打印' } } },
      { id: 'cover-def', part: '封面', slot: 'school', prop: '字号', say: '二号', value: 22, unit: '磅', source: { kind: 'default', why: 'generic-cn' } },
      { id: 'decl-def', part: '声明页', slot: 'body', prop: '字号', say: '小四', value: 12, unit: '磅', source: { kind: 'default', why: 'generic-cn' } },
    ]
    const profile: Profile = { version: '1', id: 'p', name: '测试规范', basis: '测试规范', items }
    const report: CheckReport = {
      profile: 'p',
      pages: 5,
      labeling: 'map',
      parts: {},
      unlabeled: 0,
      summary: { pass: 1, fail: 0, unmeasured: 6 },
      items: [
        { id: 'body-size', part: '正文', prop: '字号', say: '小四', status: 'pass' },
        { id: 'eq-align', part: '公式', prop: '对齐', say: '居中', status: 'unmeasured', why: '文档里没有公式' },
        { id: 'abs-en', part: '英文摘要', prop: '字体', say: 'Times New Roman', status: 'unmeasured', why: '文档里没有英文摘要' },
        { id: 'refs-font', part: '参考文献', prop: '字号', say: '五号', status: 'unmeasured', why: '文档里没有参考文献' },
        { id: 'bind-note', part: '装订', prop: '其他', say: 'A4 双面打印胶装', status: 'unmeasured', why: '内容性的规则，检查器量不出来，要人看' },
        { id: 'cover-def', part: '封面', prop: '字号', say: '二号', status: 'unmeasured' },
        { id: 'decl-def', part: '声明页', prop: '字号', say: '小四', status: 'unmeasured' },
      ],
    }

    const h = classify({
      profile,
      report,
      preflightIssues: [
        { check: 'emoji', where: 'pdf', what: '正文含 2 处非正式表情符号（⚠️），建议清理', page: 3, owner: 'source' },
      ],
      engineReview: [
        { where: '块 p1', page: 3, what: '符号 ⚠️（U+26A0）用占位字「〓」排了' },
        { where: '块 p1', page: 3, what: '符号（U+FE0F）用占位字「〓」排了' },
      ],
      docPresence: {
        coverHow: 'asIs',
        hasDeclarationBody: false,
        presentElements: new Set(['正文', '封面']),
      },
    })

    // 铁律：缺席项绝不伪装成通过
    expect(h.passIds).toEqual(['body-size'])
    expect(h.defaultIds).toEqual([])
    expect((h.notApplicable ?? []).map((x) => x.id)).toEqual(expect.arrayContaining(['eq-align', 'abs-en', 'refs-font', 'cover-def', 'decl-def']))
    expect(h.omittedParts).toEqual(expect.arrayContaining(['英文摘要', '参考文献']))
    expect((h.referenceNotes ?? []).some((n) => n.id === 'bind-note')).toBe(true)
    // review 里只有 1 条缺失章节聚合提醒 + 1 条 preflight emoji（engineReview 两条重复 emoji 全部折叠）
    expect(h.review).toHaveLength(2)
    expect(h.review.some((r) => /未包含|英文摘要|参考文献/.test(`${r.say} ${r.why}`))).toBe(true)
    expect(h.review.filter((r) => /表情|U\+26A0|U\+FE0F/.test(`${r.say} ${r.why}`))).toHaveLength(1)
  })

  it('isActionableUnsure 过滤印装物理项与写作修辞伪选项，dedupeAsks 合并同条款耦合选项', () => {
    expect(
      isActionableUnsure({
        id: 'u1',
        part: '封面',
        prop: '颜色',
        say: '浅蓝色',
        why: '博士浅蓝硕士白',
        clause: '第2条',
        quote: '博士浅蓝硕士白',
        alt: { say: '白色', value: '白色', unit: '无', quote: '博士浅蓝硕士白' },
      }),
    ).toBe(false)
    expect(
      isActionableUnsure({
        id: 'u2',
        part: '中文摘要',
        prop: '内容',
        say: '按所在学科惯例控制整体表述篇幅',
        why: '视学科而定',
        clause: '第3条',
        quote: '按学科惯例',
        alt: { say: '结合导师指导意见自行把握说明详略', value: '结合导师指导意见自行把握说明详略', unit: '无', quote: '按学科惯例' },
      }),
    ).toBe(false)
    expect(
      isActionableUnsure({
        id: 'u3',
        part: '正文',
        prop: '行距',
        say: '1.5倍行距',
        why: '规范写了可选',
        clause: '第4条',
        quote: '1.5倍或20磅',
        alt: { say: '固定值20磅', value: '20', unit: '磅', quote: '1.5倍或20磅' },
      }),
    ).toBe(true)

    const merged = dedupeAsks([
      {
        id: 'unsure-refs-1',
        title: '参考文献的标题文字：「参考文献：」还是「［参考文献］」',
        detail: '规范第8条写“参考文献：左顶格或［参考文献］居中”。',
        items: ['refs-title'],
        options: [
          { id: 'a', label: '按「参考文献：」' },
          { id: 'b', label: '按「［参考文献］」' },
        ],
      },
      {
        id: 'unsure-refs-2',
        title: '参考文献的对齐：左顶格还是居中',
        detail: '规范第8条写“参考文献：左顶格或［参考文献］居中”。',
        items: ['refs-align'],
        options: [
          { id: 'a', label: '按「左顶格」' },
          { id: 'b', label: '按「居中」' },
        ],
      },
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]!.items).toEqual(['refs-title', 'refs-align'])
  })
})

describe('P25-4: Wave 4 前端交互、口径统一、Ask 异步状态与 CSS 守卫', () => {
  it('DSH 0.2.2-rc.5 的 aria-haspopup="dialog" 子智能体按钮可被守卫识别，且不误伤「设置」按钮', () => {
    const subBtn = {
      tagName: 'BUTTON',
      getAttribute: (k: string) =>
        k === 'aria-haspopup' ? 'dialog' : k === 'aria-expanded' ? 'true' : k === 'data-nlfm-user-opened' ? '1' : null,
      hasAttribute: () => false,
      textContent: '8 个子智能体',
      closest: (sel: string) => (sel.includes('aria-haspopup="dialog"') ? subBtn : null),
    } as unknown as Element
    const settingsBtn = {
      tagName: 'BUTTON',
      getAttribute: (k: string) => (k === 'aria-haspopup' ? 'dialog' : k === 'aria-label' ? '设置' : null),
      hasAttribute: () => false,
      textContent: '设置',
      closest: (sel: string) => (sel.includes('aria-haspopup="dialog"') ? settingsBtn : null),
    } as unknown as Element

    expect(findSubagentTrigger(subBtn)).toBe(subBtn)
    expect(findSubagentTrigger(settingsBtn)).toBeNull()

    const fakeDoc = {
      querySelectorAll: () => [subBtn],
    } as unknown as Document
    expect(hasOpenBlockingOverlay(fakeDoc)).toBe(true)
    expect(typeof installSubagentPopoverGuard).toBe('function')
  })

  it('sourceLegend / sourceTag 在存在 failedAreas 时区分「未拆解·暂按通行做法」与「规范没写·按通行做法」', () => {
    const items: FormatItem[] = [
      { id: 'p1', part: '正文', prop: '字号', say: '小四', value: 12, unit: '磅', source: { kind: 'default', why: 'generic-cn' } },
      { id: 'c1', part: '封面', prop: '字号', say: '二号', value: 22, unit: '磅', source: { kind: 'default', why: 'generic-cn' } },
    ]
    expect(sourceLegend(items, ['cover'])).toContain('规范未拆解·暂按通行做法补的1项')
    expect(sourceLegend(items, ['cover'])).toContain('规范没写、按通行做法补的1项')
    expect(sourceTag(items[1]!, ['cover']).text).toBe('未拆解·暂按通行做法')
    expect(sourceTag(items[0]!, ['cover']).text).toBe('规范没写·按通行做法')
  })

  it('Asks 正确展示 pending（处理中）与 failed（执行失败+重试按钮），并计入 pendingAsks', () => {
    const asks: Ask[] = [
      {
        id: 'spec-supplement',
        title: '需要联网补齐配套模板吗？',
        detail: '规范引用了外部封面模板',
        chosen: 'search',
        outcome: { status: 'pending', message: '正在联网检索配套模板…', at: 1000 },
        options: [
          { id: 'keep', label: '先按现有规范排' },
          { id: 'search', label: '帮我联网搜齐配套模板' },
        ],
      },
      {
        id: 'spec-supplement-2',
        title: '补齐失败测试',
        detail: '规范引用了外部附件',
        outcome: { status: 'failed', message: '当前权限模式不支持联网检索', at: 2000 },
        options: [
          { id: 'keep', label: '先按现有规范排' },
          { id: 'search', label: '重试联网检索' },
        ],
      },
    ]
    expect(pendingAsks(asks).map((a) => a.id)).toEqual(['spec-supplement-2'])

    const html = renderToStaticMarkup(
      createElement(Asks, {
        asks,
        c: {
          pick() {},
          canPick: () => false,
          actions: { answer() {}, relay: 'auto' },
        },
      }),
    )
    const text = stripTags(html)
    expect(text).toContain('处理中')
    expect(text).toContain('执行失败')
    expect(text).toContain('当前权限模式不支持联网检索')
    expect(text).toContain('重试联网检索')
  })

  it('Workbench 展示 foldedHint、重排独立计时，且 Panel.module.css 满足 checkbox 与窄屏层级守卫', () => {
    const st = autoDone()
    const baseTime = Date.now() - 600_000
    st.startedAt = baseTime
    st.currentRunStartedAt = Date.now() - 5_000
    st.activeStage = { tool: 'nlfm_deliver', label: '正在导出交付文件', startedAt: Date.now() - 5_000 }
    st.output = {
      ...st.output!,
      honest: {
        pass: 100,
        default: 20,
        review: [],
        notApplicableCount: 42,
        omittedParts: ['英文摘要', '参考文献'],
        referenceNotesCount: 9,
        line: '按规范通过 100 项',
      },
    }
    const html = renderToStaticMarkup(
      createElement(Workbench, { state: st, sessionRunning: true, actions: { answer() {} } }),
    )
    const text = stripTags(html)
    expect(text).toContain('本次重排已用')
    expect(text).toContain('本稿未涉及的42项规范要求')
    expect(text).toContain('9条写作体例/印装参考')

    // CSS 回归守卫：P2-1 checkbox 不被 100% 撑爆、P2-5 弹窗 z-index 300、P2-6 窄屏左栏 75 > mask 70 > 右栏 60
    expect(cssSource).toContain('.field > label:not(.matToggle)')
    expect(cssSource).toContain('.field input:not([type="checkbox"]):not([type="radio"])')
    expect(cssSource).toContain('z-index: 300 !important;')
    expect(cssSource).toContain('z-index: 75;')
    expect(cssSource).toContain('z-index: 60;')
  })
})
