import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { createModeDoors, RetryDockView } from '../src/client/HeroModes.tsx'
import { readDomTurnErrorText, triggerHostOpenSettings } from '../src/client/host.ts'
import { headline, retryBannerOf, retryPromptForState } from '../src/client/view.ts'
import { Workbench } from '../src/client/Workbench.tsx'
import { apply as applyHost, extractLatestTurnFailure } from '../src/index.ts'
import { initialState } from '../src/rounds.ts'
import type { Intake, SessionState } from '../src/shared.ts'
import { applyPatch } from '../src/state.ts'

const stripTags = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

const sampleIntake: Intake = {
  paper: { attachmentId: 'sha256:1111111111111111', name: '论文原稿.docx', bytes: 31744 },
  spec: { attachmentId: 'sha256:2222222222222222', name: '学位论文格式规范.doc', bytes: 44032 },
  at: 1_700_000_000_000,
}

describe('轮次失败与一键重试（无需重传已交文件）', () => {
  it('extractLatestTurnFailure 识别 AUTH/QUOTA/INTERRUPTED 并在新一轮开始或完成后清零', () => {
    const authEvents = [
      { type: 'user/message', seq: 1, time: 100 },
      { type: 'turn/start', seq: 2, time: 101, data: { turn: 1 } },
      {
        type: 'turn/end',
        seq: 3,
        time: 120,
        data: { turn: 1, reason: { kind: 'error', error: { code: 'AUTH', status: 401, message: 'Authentication Fails' } } },
      },
    ]
    expect(extractLatestTurnFailure(authEvents)).toEqual({
      code: 'AUTH',
      status: 401,
      message: 'Authentication Fails',
      at: 120,
    })

    // 用户点了重试发出新消息后，立即清掉旧失败标记
    expect(
      extractLatestTurnFailure([...authEvents, { type: 'user/message', seq: 4, time: 200 }]),
    ).toBeUndefined()
    expect(
      extractLatestTurnFailure([
        ...authEvents,
        { type: 'turn/start', seq: 4, time: 200, data: { turn: 2 } },
        { type: 'turn/end', seq: 5, time: 260, data: { turn: 2, reason: { kind: 'completed' } } },
      ]),
    ).toBeUndefined()

    // 父会话撤回子 agent 的 parent abort 不算顶层用户暂停
    expect(
      extractLatestTurnFailure([
        { type: 'turn/end', seq: 1, time: 150, data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'parent' } } } },
      ]),
    ).toBeUndefined()
    expect(
      extractLatestTurnFailure([
        { type: 'turn/end', seq: 1, time: 150, data: { turn: 1, reason: { kind: 'aborted', reason: { kind: 'user' } } } },
      ]),
    ).toMatchObject({ code: 'ABORTED' })
  })

  it('宿主监听 session/event 实时同步 turnError，并在下一轮 turn/start 时自动清零', async () => {
    const listeners = new Map<string, ((...args: unknown[]) => void)[]>()
    const routes = new Map<string, (req: Request) => Promise<Response>>()
    const provided = new Map<string, unknown>()
    const fakeCtx = {
      effect: (fn: () => unknown) => {
        fn()
      },
      provide: (k: string, v: unknown) => {
        provided.set(k, v)
        return () => {}
      },
      on: (ev: string, fn: (...args: unknown[]) => void) => {
        listeners.set(ev, [...(listeners.get(ev) ?? []), fn])
        return () => {}
      },
      inject: (_deps: string[], fn: (c: unknown) => void) => {
        fn({
          effect: (ef: () => unknown) => {
            ef()
          },
          connection: {
            fetch: {
              register: (r: { path: string; fetch: (req: Request) => Promise<Response> }) => {
                routes.set(r.path, r.fetch)
                return async () => {}
              },
            },
          },
        })
      },
      get: (k: string) => provided.get(k),
    }

    process.env.VITEST = '1'
    applyHost(fakeCtx as never, { build: 'test' })

    const intakeRes = await routes.get('/api/nlfm/intake')!(
      new Request('http://localhost/api/nlfm/intake?session=s-retry&mode=auto', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ paper: sampleIntake.paper, spec: sampleIntake.spec }),
      }),
    )
    expect(intakeRes.status).toBe(200)

    const emitSessionEvent = (ev: unknown) => {
      for (const fn of listeners.get('session/event') ?? []) {
        fn({ id: 's-retry', header: { agentPreset: 'nlfm-auto' } }, ev)
      }
    }

    emitSessionEvent({
      type: 'turn/end',
      time: 1_700_000_000_500,
      data: { turn: 1, reason: { kind: 'error', error: { code: 'AUTH', status: 401, message: 'Invalid API key' } } },
    })

    const stateRes1 = await routes.get('/api/nlfm/state')!(
      new Request('http://localhost/api/nlfm/state?session=s-retry&mode=auto'),
    )
    const body1 = (await stateRes1.json()) as { ok: boolean; state: SessionState }
    expect(body1.ok).toBe(true)
    expect(body1.state.turnError).toMatchObject({ code: 'AUTH', status: 401, message: 'Invalid API key' })

    // 点了一键重试后发出 user/message，turnError 立即清零
    emitSessionEvent({ type: 'user/message', time: 1_700_000_001_000 })
    const stateRes2 = await routes.get('/api/nlfm/state')!(
      new Request('http://localhost/api/nlfm/state?session=s-retry&mode=auto'),
    )
    const body2 = (await stateRes2.json()) as { ok: boolean; state: SessionState }
    expect(body2.state.turnError).toBeUndefined()
  })

  it('首轮 API 密钥无效时生成一键重试横幅，复用已传 docx + doc 附件而不要求重传；搜到规范待确认时不误弹', () => {
    const base = applyPatch(
      initialState('s1', 'auto'),
      {
        op: 'set',
        fields: {
          intake: sampleIntake,
          turnError: { code: 'AUTH', status: 401, message: 'API 密钥无效', at: sampleIntake.at + 500 },
        },
      },
      1,
    )
    const banner = retryBannerOf(base, { sessionRunning: false, promptAttempted: true })
    expect(banner).toBeDefined()
    expect(banner!.kind).toBe('auth')
    expect(banner!.buttonLabel).toBe('一键重试')
    expect(banner!.showOpenSettings).toBe(true)
    expect(banner!.title).toBe('本轮未跑通：API密钥无效或未配置')
    expect(banner!.detail).toContain('设置 → 模型')
    expect(banner!.detail).toContain('《论文原稿.docx》')
    expect(banner!.detail).toContain('不用重传')
    expect(banner!.prompt).toBe('开始排。论文是《论文原稿.docx》，格式按学校规范《学位论文格式规范.doc》。')
    expect(retryPromptForState(base)).toBe(banner!.prompt)

    // 正常停在“搜到格式规范待用户确认”时，不算失败，不弹重试横幅
    const waitingConfirm: SessionState = {
      ...initialState('s2', 'auto'),
      intake: { paper: sampleIntake.paper, searchQuery: '示例大学硕士学位论文', at: sampleIntake.at },
      asks: [
        {
          id: 'confirm-searched-spec',
          title: '确认使用搜到的「示例大学学位论文规范」吗？',
          detail: '来源：https://example.edu.cn/spec',
          options: [{ id: 'confirm', label: '确认用这份规范排' }],
        },
      ],
    }
    expect(retryBannerOf(waitingConfirm, { sessionRunning: false, promptAttempted: true })).toBeUndefined()
  })

  it('左侧输入框上方 RetryDock 与右侧 Workbench 面板同时给出「一键重试」与「打开模型设置」', () => {
    const failedState: SessionState = {
      ...initialState('s-ui', 'auto'),
      intake: sampleIntake,
      turnError: { code: 'AUTH', status: 401, message: 'API key is invalid', at: sampleIntake.at + 800 },
    }
    const banner = retryBannerOf(failedState, { sessionRunning: false, promptAttempted: true })!

    const dockHtml = renderToStaticMarkup(
      <RetryDockView banner={banner} onRetry={() => {}} onOpenSettings={() => {}} />,
    )
    const dockText = stripTags(dockHtml)
    expect(dockHtml).toContain('data-nlfm-retry-dock="auth"')
    expect(dockHtml).toContain('data-nlfm-retry-btn=""')
    expect(dockHtml).toContain('data-nlfm-open-settings=""')
    expect(dockText).toContain('一键重试')
    expect(dockText).toContain('打开模型设置')
    expect(dockText).not.toMatch(/API\s+密钥/)

    // ModeDoors 在非空白会话下挂载重试栏分支而非新会话三卡片
    const Doors = createModeDoors(() => undefined, () => undefined)
    const nonBlankHtml = renderToStaticMarkup(
      <Doors
        sessionId="s-ui"
        session={{ blank: false, promptAttempted: true }}
        useSessions={(sel) => sel({ byId: { 's-ui': { running: false, projectionValues: { agentPreset: 'nlfm-auto' } } } })}
      />,
    )
    expect(nonBlankHtml).not.toContain('data-nlfm-hero-modes')

    // 右侧面板顶栏标题从“收到了，排版员马上开始”切换为明确错误引导，并渲染「一键重试」+「打开模型设置」
    const head = headline(failedState, { sessionRunning: false })
    expect(head.title).toBe('本轮未跑通：API密钥无效或未配置')

    const panelHtml = renderToStaticMarkup(
      <Workbench
        state={failedState}
        sessionRunning={false}
        actions={{ answer: () => {}, continueRun: async () => true }}
      />,
    )
    const panelText = stripTags(panelHtml)
    expect(panelHtml).toContain('data-nlfm-retry-kind="auth"')
    expect(panelHtml).toContain('data-nlfm-retry-btn=""')
    expect(panelHtml).toContain('data-nlfm-open-settings=""')
    expect(panelHtml).toContain('data-nlfm-foot="retry"')
    expect(panelText).toContain('一键重试')
    expect(panelText).toContain('打开模型设置')
    expect(panelText).toContain('刚才未跑通（点上方「一键重试」即可继续）')
    expect(panelText).not.toContain('收到了，排版员马上开始')
  })

  it('triggerHostOpenSettings 打开宿主设置弹窗并切到「模型」页；readDomTurnErrorText 识别对话区报错', () => {
    vi.useFakeTimers()
    let openedDialog = 0
    let clickedModels = 0
    const fakeDoc = {
      querySelector: (sel: string) =>
        sel.includes('aria-label="设置"')
          ? {
              disabled: false,
              getAttribute: (k: string) => (k === 'aria-expanded' ? 'false' : null),
              click: () => {
                openedDialog += 1
              },
            }
          : null,
      querySelectorAll: (sel: string) => {
        if (sel.includes('[role="dialog"]')) {
          return [
            { getAttribute: () => null, textContent: '通用', click: () => {} },
            {
              getAttribute: () => null,
              textContent: '模型',
              click: () => {
                clickedModels += 1
              },
            },
          ]
        }
        return [
          {
            closest: () => null,
            textContent: '本轮运行失败 API 密钥无效',
          },
        ]
      },
    }
    expect(readDomTurnErrorText(fakeDoc as never)).toBe('API密钥无效')
    expect(triggerHostOpenSettings(fakeDoc as never, { preferModels: true })).toBe(true)
    vi.advanceTimersByTime(120)
    expect(openedDialog).toBe(1)
    expect(clickedModels).toBe(1)
    vi.useRealTimers()
  })
})
