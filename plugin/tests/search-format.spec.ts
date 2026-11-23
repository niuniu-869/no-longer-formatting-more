import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { afterAll, describe, expect, it } from 'vitest'
import { Workbench } from '../src/client/Workbench.tsx'
import { engine } from '../src/engine.ts'
import { initialState } from '../src/rounds.ts'
import {
  markSearchedCandidateConfirmed,
  resolveSearchedSpecForPrepare,
  SEARCH_ASK_ID,
  searchFormatSpec,
} from '../src/search-format.ts'
import type { Fanout, Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'

const tmpDirs: string[] = []
afterAll(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
})

function mkWork(name: string, fanout: Fanout): Work {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nlfm-search-${name}-`))
  tmpDirs.push(dir)
  let state = initialState(name, 'auto')
  return {
    session: name,
    mode: 'auto',
    dir,
    fanout,
    agentic: true,
    state: { get: () => state, apply: (p) => (state = applyPatch(state, p, state.rev + 1)) },
    url: (f) => f,
  }
}

describe('让排版员搜索格式规范并交用户确认（缓存复用 + 确认前硬门禁 + 面板确认卡片）', () => {
  it('检索后生成待确认卡片与本地检索缓存；未经用户确认硬性阻断准备段，确认后自动绑定规范', async () => {
    const e = await engine()
    const searchCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-search-cache-'))
    tmpDirs.push(searchCacheDir)

    let subagentCalls = 0
    const mockFanout: Fanout = {
      async run(_round, tasks) {
        subagentCalls += tasks.length
        return {
          results: [
            {
              found: true,
              title: '示例理工大学硕士学位论文撰写规范（2025年修订）',
              organization: '示例理工大学研究生院',
              sources: [{ title: '示例理工大学研究生院通知', url: 'https://gs.example.edu.cn/specs/2025.html' }],
              keyRules: [
                '页边距：上下2.54厘米，左右3.17厘米',
                '正文：小四号宋体，西文Times New Roman，1.5倍行距',
                '一级标题：三号黑体居中；二级标题：四号黑体左对齐',
                '参考文献：五号字，英文期刊名和书名用斜体',
              ],
              specMarkdown: [
                '一、页面设置：A4纸，上下页边距2.54厘米，左右页边距3.17厘米。',
                '二、正文格式：中文采用小四号宋体，英文采用Times New Roman，行距1.5倍，段首缩进2字符。',
                '三、标题层级：章标题三号黑体居中；节标题四号黑体左对齐。',
                '四、参考文献：五号字，悬挂缩进2字符，英文参考文献中的期刊名和书名用斜体。',
              ].join('\n'),
              notes: '适用于2025届及以后硕士研究生',
            },
          ],
          stopReason: 'completed',
          runs: [],
          ms: 12,
        }
      },
    }

    const w1 = mkWork('s1', mockFanout)
    const res1 = await searchFormatSpec(w1, { query: '示例理工大学硕士学位论文', searchCacheDir })
    expect(res1.found).toBe(true)
    expect(res1.awaitingConfirmation).toBe(true)
    expect(res1.askId).toBe(SEARCH_ASK_ID)
    expect(subagentCalls).toBe(1)

    // 一键排完（auto）在开排前也必须在右侧面板渲染出待确认卡片
    const htmlBefore = renderToStaticMarkup(
      createElement(Workbench, {
        state: w1.state.get(),
        actions: { answer: () => {} },
        sessionRunning: false,
      }),
    )
    expect(htmlBefore).toContain('确认采用搜到的「示例理工大学硕士学位论文撰写规范（2025年修订）」格式规范？')
    expect(htmlBefore).toContain('确认用这份规范排')

    // 未确认前：resolveSearchedSpecForPrepare 严格返回 pending，绝不允许静默进入排版
    const gatePending = await resolveSearchedSpecForPrepare(e, w1.dir, w1.state.get())
    expect(gatePending.status).toBe('pending')

    // 用户确认后：状态转为 confirmed，返回可直接拆格式的规范文件路径与标题
    await markSearchedCandidateConfirmed(w1.dir, true)
    const gateConfirmed = await resolveSearchedSpecForPrepare(e, w1.dir, w1.state.get())
    expect(gateConfirmed.status).toBe('confirmed')
    expect(gateConfirmed.specName).toBe('示例理工大学硕士学位论文撰写规范（2025年修订）')
    expect(fs.readFileSync(gateConfirmed.spec!, 'utf8')).toContain('英文参考文献中的期刊名和书名用斜体')

    // 第二次新会话搜索同一学校（带书名号/空格差异）：命中本地 searchCacheDir，0 次子 agent，且依然生成新会话确认门禁
    const zeroCallFanout: Fanout = {
      async run() {
        throw new Error('命中检索缓存时不应再调用联网子 agent')
      },
    }
    const w2 = mkWork('s2', zeroCallFanout)
    const res2 = await searchFormatSpec(w2, { query: '《示例理工大学硕士学位论文》', searchCacheDir })
    expect(res2.found).toBe(true)
    expect(res2.reusedCache).toBe(true)
    expect(res2.awaitingConfirmation).toBe(true)
    expect((await resolveSearchedSpecForPrepare(e, w2.dir, w2.state.get())).status).toBe('pending')
  })
})
