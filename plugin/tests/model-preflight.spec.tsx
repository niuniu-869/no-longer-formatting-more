import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { IntakeView } from '../src/client/Intake.tsx'
import { apply as applyHost } from '../src/index.ts'
import {
  alignAgentRequestIfDefaultOfficialBroken,
  clearModelPreflightCache,
  preflightSessionModel,
} from '../src/model-preflight.ts'

const stripTags = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

describe('开排前模型连通性预检与 DSH 0.2.2-rc.5 路由对齐', () => {
  beforeEach(() => {
    clearModelPreflightCache()
  })

  it('复现 DSH 0.2.2-rc.5 thesis profile：默认 deepseek-official 401 而 deepseek-account 已登录时，自动切到账号路由并实测放行', async () => {
    const selectedCalls: unknown[] = []
    const savedDefaults: unknown[] = []
    const probedRoutes: string[] = []

    const fakeCtx = {
      get: (name: string) => {
        if (name === 'agentDefaultModel') {
          return {
            currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
            saveSelection: async (sel: unknown) => {
              savedDefaults.push(sel)
            },
          }
        }
        if (name === 'sessionController') {
          return {
            modelCatalog: async () => ({
              default: { provider: 'deepseek-official', model: 'deepseek-flash' },
              routableProviders: ['deepseek-account'],
              groups: [
                {
                  id: 'deepseek-account',
                  name: 'DeepSeek Account',
                  models: [
                    {
                      id: 'deepseek-v4-flash',
                      name: 'DeepSeek-V4.1-Flash',
                      reasoning: { efforts: [{ id: 'off' }, { id: 'low' }, { id: 'max' }], defaultEffort: 'max' },
                    },
                    {
                      id: 'deepseek-v4-pro',
                      name: 'DeepSeek-V4-Pro',
                    },
                  ],
                },
              ],
              failures: [
                {
                  id: 'deepseek-official',
                  name: 'DeepSeek',
                  message: 'LlmError: https://api.deepseek.com/models answered HTTP 401',
                },
              ],
            }),
            selectModel: async (req: unknown) => {
              selectedCalls.push(req)
              return { selected: req }
            },
          }
        }
        if (name === 'llm') {
          return {
            prepareCall: async (cfg: { provider: string; model: string }) => ({
              config: cfg,
              stream: async function* () {
                probedRoutes.push(`${cfg.provider}/${cfg.model}`)
                if (cfg.provider !== 'deepseek-account') {
                  yield {
                    type: 'finish',
                    reason: { kind: 'error', failure: { code: 'AUTH', status: 401, message: 'HTTP 401' } },
                  }
                  return
                }
                yield { type: 'text-delta', index: 0, text: '1' }
                yield { type: 'finish', reason: { kind: 'stop' } }
              },
            }),
          }
        }
        return undefined
      },
    }

    const res = await preflightSessionModel(fakeCtx as never, 's-thesis')
    expect(res).toEqual({
      ok: true,
      provider: 'deepseek-account',
      model: 'deepseek-v4-flash',
      switchedFrom: 'deepseek-official',
    })
    expect(probedRoutes).toEqual(['deepseek-account/deepseek-v4-flash'])
    expect(selectedCalls).toEqual([
      { sessionId: 's-thesis', provider: 'deepseek-account', model: 'deepseek-v4-flash', reasoningEffort: 'max' },
    ])
    expect(savedDefaults).toHaveLength(1)

    // 用户未点按钮直接在输入框发消息时，agent/request 同样把失效默认路由切到 deepseek-account
    const aligned = await alignAgentRequestIfDefaultOfficialBroken(
      fakeCtx as never,
      { session: { id: 's-direct' } },
      { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' },
    )
    expect(aligned).toEqual({
      provider: 'deepseek-account',
      model: 'deepseek-v4-flash',
      reasoningEffort: 'max',
    })
  })

  it('无可用 API Key 且未登录账号时：在插件层当场拦截（ok: false），修好密钥后下一次点击立即放行且失败绝不缓存', async () => {
    let apiKeyValid = false
    let streamCount = 0

    const fakeCtx = {
      get: (name: string) => {
        if (name === 'agentDefaultModel') {
          return {
            currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }),
          }
        }
        if (name === 'sessionController') {
          return {
            modelCatalog: async () => ({
              default: { provider: 'deepseek-official', model: 'deepseek-flash' },
              routableProviders: ['deepseek-official'],
              groups: [
                {
                  id: 'deepseek-official',
                  name: 'DeepSeek',
                  models: [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
                },
              ],
              failures: [],
            }),
          }
        }
        if (name === 'llm') {
          return {
            prepareCall: async (cfg: { provider: string; model: string }) => ({
              config: cfg,
              stream: async function* () {
                streamCount += 1
                if (!apiKeyValid) {
                  yield {
                    type: 'finish',
                    reason: {
                      kind: 'error',
                      failure: { code: 'AUTH', status: 401, message: 'Authentication Fails (invalid api key)' },
                    },
                  }
                  return
                }
                yield { type: 'text-delta', index: 0, text: '1' }
                yield { type: 'finish', reason: { kind: 'stop' } }
              },
            }),
          }
        }
        return undefined
      },
    }

    // 第一次点击开始排：密钥无效 → 当场拦截，不许继续
    const blocked = await preflightSessionModel(fakeCtx as never, 's-1')
    expect(blocked.ok).toBe(false)
    expect(blocked.code).toBe('AUTH')
    expect(blocked.status).toBe(401)
    expect(blocked.error).toContain('已拦截本次启动')
    expect(blocked.error).toContain('打开模型设置')
    expect(streamCount).toBe(1)

    // 用户修好密钥后立刻再点开始排：实时重测并放行
    apiKeyValid = true
    const passed = await preflightSessionModel(fakeCtx as never, 's-1')
    expect(passed).toEqual({ ok: true, provider: 'deepseek-official', model: 'deepseek-flash' })
    expect(streamCount).toBe(2)

    // 若用户随后又改坏了密钥并点击重试/开始，绝不因旧成功缓存误放行，当场再次拦截
    apiKeyValid = false
    const blockedAgain = await preflightSessionModel(fakeCtx as never, 's-1')
    expect(blockedAgain.ok).toBe(false)
    expect(streamCount).toBe(3)
  })

  it('用户显式选定 deepseek-official 但密钥无效、同时本机已登录 deepseek-account 时：拦截并提供一键切换账号路由', async () => {
    let selectedRoute: { provider: string; model: string } | undefined
    const fakeSession = {
      snapshotEvents: () => [{ type: 'model/selection', data: { provider: 'deepseek-official', model: 'deepseek-flash' } }],
    }
    const fakeCtx = {
      get: (name: string) => {
        if (name === 'sessions') return { get: () => fakeSession }
        if (name === 'sessionController') {
          return {
            modelCatalog: async () => ({
              routableProviders: ['deepseek-account'],
              groups: [
                {
                  id: 'deepseek-account',
                  name: 'DeepSeek Account',
                  models: [{ id: 'deepseek-v4-flash', name: 'DeepSeek-V4.1-Flash' }],
                },
              ],
              failures: [{ id: 'deepseek-official', name: 'DeepSeek', message: 'HTTP 401' }],
            }),
            selectModel: async (req: { provider: string; model: string }) => {
              selectedRoute = { provider: req.provider, model: req.model }
              return { selected: req }
            },
          }
        }
        if (name === 'llm') {
          return {
            stream: async function* (opts: { provider: string }) {
              if (opts.provider === 'deepseek-account') {
                yield { type: 'text-delta', index: 0, text: '1' }
                return
              }
              yield {
                type: 'finish',
                reason: { kind: 'error', failure: { code: 'AUTH', status: 401, message: 'HTTP 401' } },
              }
            },
          }
        }
        return undefined
      },
    }

    const res = await preflightSessionModel(fakeCtx as never, 's-explicit')
    expect(res.ok).toBe(false)
    expect(res.alternativeRoute).toEqual({
      provider: 'deepseek-account',
      model: 'deepseek-v4-flash',
      label: '已登录的DeepSeek账号',
    })

    // 用户点击“改用已登录的DeepSeek账号开始”后放行
    const adopted = await preflightSessionModel(fakeCtx as never, 's-explicit', {
      adoptRoute: { provider: 'deepseek-account', model: 'deepseek-v4-flash' },
    })
    expect(adopted).toEqual({ ok: true, provider: 'deepseek-account', model: 'deepseek-v4-flash' })
    expect(selectedRoute).toEqual({ provider: 'deepseek-account', model: 'deepseek-v4-flash' })
  })

  it('宿主 /api/nlfm/preflight 路由与交件区 IntakeView 拦截面板渲染「打开模型设置」和「改用已登录的DeepSeek账号开始」', async () => {
    const routes = new Map<string, (req: Request) => Promise<Response>>()
    const fakeCtx = {
      effect: (fn: () => unknown) => { fn() },
      provide: () => () => {},
      on: () => () => {},
      inject: (_d: string[], fn: (c: unknown) => void) => {
        fn({
          effect: (ef: () => unknown) => { ef() },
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
      get: (k: string) => {
        if (k === 'llm') {
          return {
            listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
            listModels: async () => [{ id: 'deepseek-flash', name: 'DeepSeek Flash' }],
            stream: async function* () {
              yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', status: 401, message: 'Invalid key' } } }
            },
          }
        }
        if (k === 'agentDefaultModel') {
          return { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-flash' }) }
        }
        return undefined
      },
    }

    process.env.VITEST = '1'
    applyHost(fakeCtx as never, { build: 'test' })
    const routeRes = await routes.get('/api/nlfm/preflight')!(
      new Request('http://localhost/api/nlfm/preflight?session=s-route', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      }),
    )
    const json = (await routeRes.json()) as { ok: boolean; code?: string; error?: string }
    expect(json.ok).toBe(false)
    expect(json.code).toBe('AUTH')
    expect(json.error).toContain('已拦截本次启动')

    const html = renderToStaticMarkup(
      <IntakeView
        mode="auto"
        draft={{
          paper: { name: '论文原稿.docx', bytes: 31744 },
          spec: { name: '学位论文格式规范.doc', bytes: 44032 },
        }}
        profiles={[]}
        errors={{}}
        error={json.error!}
        preflightBlock={{
          ok: false,
          code: 'AUTH',
          error: json.error!,
          alternativeRoute: { provider: 'deepseek-account', model: 'deepseek-v4-flash', label: '已登录的DeepSeek账号' },
        }}
        on={{ add: () => {}, remove: () => {}, setKind: () => {}, setProfile: () => {}, start: () => {} }}
        onOpenSettings={() => {}}
        onUseAlternativeRoute={() => {}}
      />,
    )
    const text = stripTags(html)
    expect(html).toContain('data-nlfm-intake-error=""')
    expect(html).toContain('data-nlfm-intake-open-settings=""')
    expect(html).toContain('data-nlfm-intake-use-account=""')
    expect(text).toContain('论文原稿.docx')
    expect(text).toContain('学位论文格式规范.doc')
    expect(text).toContain('打开模型设置')
    expect(text).toContain('改用已登录的DeepSeek账号开始')
  })
})
