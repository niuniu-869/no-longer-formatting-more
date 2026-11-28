import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { engine, type Doc } from '../src/engine.ts'
import { initialState } from '../src/rounds.ts'
import { applyPatch } from '../src/state.ts'
import {
  applyManuscriptConversionsSync,
  CITATION_ASK_ID,
  RUNHEAD_ASK_ID,
  UNIFY_NUM_ASK_ID,
  type Work,
} from '../src/stages.ts'
import { applyQuickFixToState, mergeQuickFixFile, parseQuickFixBody, readQuickFixFile } from '../src/quickfix.ts'
import { quickFixText } from '../src/client/Panel.tsx'
import { Workbench } from '../src/client/Workbench.tsx'
import type { SessionState, StatePatch } from '../src/shared.ts'
import { autoDone } from './fixtures.ts'

function makeWork(dir: string): Work {
  let st = initialState('s-p23', 'auto')
  return {
    session: 's-p23',
    mode: 'auto',
    dir,
    state: {
      get: () => st,
      apply: (patch: StatePatch) => {
        st = applyPatch(st, patch, st.rev + 1)
        return st
      },
    },
    fanout: { run: async () => ({ results: [], runs: [], stopReason: 'completed', ms: 0, timedOut: [] }) },
    url: (f) => `api/nlfm/file?session=s-p23&name=${f}`,
  }
}

describe('P23 插件受控转换 Ask 与缺项补录持久化', () => {
  it('未确认前不静默改写著者-年引文和混合编号，确认后执行受控转换且与 runhead Ask 共存互不覆盖', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nlfm-p23-'))
    try {
      const e = await engine()
      const profile = e.BUILTIN_PROFILES['generic-cn']!
      const w = makeWork(dir)
      const doc: Doc = {
        version: 1,
        meta: { title: '跨规范论文测试' },
        parts: [
          {
            kind: 'chapter',
            id: 'ch1',
            blocks: [
              { id: 'h1', kind: 'heading', level: 1, label: '1.', content: [{ t: 'text', text: '引言' }] },
              { id: 'h1a', kind: 'heading', level: 2, label: '1.A', content: [{ t: 'text', text: '研究背景' }] },
              {
                id: 'p1',
                kind: 'paragraph',
                role: 'body',
                content: [{ t: 'text', text: '背景介绍：', b: true }, { t: 'text', text: '已有文献（Smith, 2023）与 Ding 等（2024）指出关键边界，详见第 1.A 节。' }],
              },
              {
                id: 'p2',
                kind: 'paragraph',
                role: 'body',
                content: [{ t: 'text', text: '研究动机：', b: true }, { t: 'text', text: '我们在真实样本上检验这一边界并给出定量刻画。' }],
              },
            ],
            footnotes: [],
          },
          {
            kind: 'references',
            id: 'refs',
            blocks: [
              { id: 'rh', kind: 'heading', level: 1, content: [{ t: 'text', text: '参考文献' }] },
              { id: 'r1', kind: 'ref', content: [{ t: 'text', text: 'Ding, X. (2024). Prompt Boundaries. AI Journal, 1(1), 1-10' }] },
              { id: 'r2', kind: 'ref', content: [{ t: 'text', text: 'Smith, J. (2023). Structured Prompts. Review, 2(1), 5-15' }] },
            ],
            footnotes: [],
          },
        ],
      }

      const first = applyManuscriptConversionsSync(w, e, doc, profile, {})
      const askIds = w.state.get().asks.map((a) => a.id)
      expect(askIds).toContain(RUNHEAD_ASK_ID)
      expect(askIds).toContain(CITATION_ASK_ID)
      expect(askIds).toContain(UNIFY_NUM_ASK_ID)

      const ch1Before = first.doc.parts[0]!
      const hBefore = ch1Before.blocks.find((b) => b.id === 'h1a')
      expect(hBefore?.kind === 'heading' && hBefore.label).toBe('1.A')

      for (const id of [CITATION_ASK_ID, UNIFY_NUM_ASK_ID]) {
        const ask = w.state.get().asks.find((a) => a.id === id)!
        w.state.apply({ op: 'ask', ask: { ...ask, chosen: id === CITATION_ASK_ID ? 'convert' : 'unify' } })
      }

      const second = applyManuscriptConversionsSync(w, e, doc, profile, {})
      const ch1After = second.doc.parts[0]!
      const hAfter = ch1After.blocks.find((b) => b.id === 'h1a')
      expect(hAfter?.kind === 'heading' && hAfter.label).toBe('1.1')
      const bodyText = ch1After.blocks.map((b) => ('content' in b ? e.inlineText(b.content) : '')).join('\n')
      expect(bodyText).toContain('Ding 等（2024）[2]')
      expect(bodyText).toContain('第 1.1 节')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('quickfix.ts：校验请求、持久化 quick-fix.json 并更新前端状态', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'nlfm-qf-'))
    try {
      const bad = parseQuickFixBody({})
      expect('error' in bad).toBe(true)
      const parsed = parseQuickFixBody({
        titleEn: 'Prompt Structure Study',
        abstractEn: 'This paper investigates prompt structures.',
        stripEmoji: true,
      })
      expect('ok' in parsed).toBe(true)
      if ('ok' in parsed) {
        await mergeQuickFixFile(dir, parsed.ok)
        const loaded = await readQuickFixFile(dir)
        expect(loaded.titleEn).toBe('Prompt Structure Study')
        expect(loaded.stripEmoji).toBe(true)
        const nextSt = applyQuickFixToState(
          { missingTitleEn: true, missingAbstractEn: true, emoji: { count: 2, symbols: ['🎯', '⚠'] } },
          parsed.ok,
        )
        expect(nextSt?.missingTitleEn).toBe(false)
        expect(nextSt?.missingAbstractEn).toBe(false)
        expect(nextSt?.emoji?.cleaned).toBe(true)
        expect(quickFixText(parsed.labels)).toContain('英文题目')
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('P23-C UI: 交稿前缺失项补录与 Emoji 清理面板', () => {
  it('渲染克制的补录卡片（无刺眼草稿大横幅），包含英文题目、英文摘要、中文关键词与 Emoji 一键清理；只帮我查模式不显示', () => {
    const baseState: SessionState = {
      ...autoDone(),
      quickFix: {
        missingTitleEn: true,
        missingAbstractEn: true,
        keywordsZh: {
          current: '关键词：大模型；提示；结构；会计；财务；审计；风险',
          count: 7,
          max: 5,
          suggested: '关键词：大模型；提示；结构；会计；财务',
        },
        emoji: { count: 2, symbols: ['🎯', '⚠'] },
      },
    }

    const html = renderToStaticMarkup(
      createElement(Workbench, {
        state: baseState,
        actions: {
          answer: vi.fn(),
          quickFix: vi.fn(async () => true),
          relay: 'auto',
        },
      }),
    )

    expect(html).toContain('data-nlfm-quickfix')
    expect(html).toContain('交稿前顺手补齐与清理')
    expect(html).toContain('data-nlfm-quickfix-field="titleEn"')
    expect(html).toContain('data-nlfm-quickfix-field="abstractEn"')
    expect(html).toContain('data-nlfm-quickfix-field="keywordsZh"')
    expect(html).toContain('data-nlfm-quickfix-field="stripEmoji"')
    expect(html).toContain('一键清理正文与表格中残留的2处表情符号')
    // 绝不渲染刺眼“草稿”“不可提交”阻断文案
    expect(html).not.toMatch(/草稿|不可提交/)

    const checkHtml = renderToStaticMarkup(
      createElement(Workbench, {
        state: { ...baseState, mode: 'check' },
        actions: { answer: vi.fn(), relay: 'auto' },
      }),
    )
    expect(checkHtml).not.toContain('data-nlfm-quickfix')
  })
})
