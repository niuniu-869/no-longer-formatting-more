import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CHILD_PROMPT, fromIntake, inject as agentInject, intakeFormat, isChildAgent, sessionFileAttachments, typesetterPrompt, type Upload } from '../src/agent.ts'
import { answerText, describeEvent } from '../src/client/Panel.tsx'
import { pingBody } from '../src/index.ts'
import { MODE_TOOLS, MODES, PRESET_IDS, TOOL } from '../src/shared.ts'

describe('子 agent 识别', () => {
  it('看会话头的 origin 和委派深度', () => {
    expect(isChildAgent({ session: { header: { origin: 'subagent', delegationDepth: 1 } } })).toBe(true)
    expect(isChildAgent({ session: { header: { delegationDepth: 2 } } })).toBe(true)
    expect(isChildAgent({ session: { header: {} } })).toBe(false)
    expect(isChildAgent(undefined)).toBe(false)
  })
  it('排版员和子 agent 的提示词不同；排版员的写明功能，只提自己这个功能的工具', () => {
    expect(typesetterPrompt('check')).toContain('只帮我查')
    expect(CHILD_PROMPT).not.toContain('排版员」')
    for (const mode of MODES) {
      const p = typesetterPrompt(mode)
      for (const t of Object.values(TOOL)) {
        if (MODE_TOOLS[mode].includes(t)) expect(p, `${mode} 应当提到 ${t}`).toContain(t)
        else expect(p, `${mode} 不该提到 ${t}`).not.toContain(t)
      }
      expect(p).toContain('不改论文的任何一个字')
      expect(p).toContain('新会话页的两个位置')
    }
    expect(typesetterPrompt('step')).toContain('edits')
    expect(typesetterPrompt('check')).toContain('PDF或Word')
    expect(typesetterPrompt('check')).toContain('nlfm_prepare')
    expect(typesetterPrompt('check')).toContain('nlfm_loop')
  })
  it('排版员的提示词列出内置格式（读引擎的清单），不默认任何学校', () => {
    const list = [{ id: 'zju-graduate', name: '浙江大学研究生学位论文' }, { id: 'generic-cn', name: '中国高校学位论文通用格式' }]
    for (const mode of MODES) {
      const p = typesetterPrompt(mode, list)
      expect(p).toContain('浙江大学研究生学位论文（zju-graduate）')
      expect(p).toContain('不要替用户默认任何一所学校')
      expect([...p.matchAll(/([一-龥]{2})大学/g)].every((m) => m[1] === '浙江')).toBe(true)
    }
  })
  it('子 agent 的提示词自带 structured_output 要求（complete 段会替掉 dsh 加的那段）', () => {
    expect(CHILD_PROMPT).toContain('structured_output')
  })
})

describe('会话附件', () => {
  it('只取 user/message 里的 file 块，记下附件 id 和第几条消息', () => {
    const ref = { attachmentId: 'a1', name: '论文.docx', bytes: 10 }
    const events = [
      { type: 'user/message', data: { content: [{ type: 'text', text: '看看' }] } },
      { type: 'user/message', data: { content: [{ type: 'text', text: '看看' }, { type: 'file', attachment: ref }] } },
      { type: 'tool/result', data: { content: [{ type: 'file', attachment: ref }] } },
    ]
    expect(sessionFileAttachments(events)).toEqual([{ name: '论文.docx', bytes: 10, id: 'a1', msg: 2, ref }])
  })
})

describe('交件区交的文件', () => {
  const up = (name: string, id: string, msg: number): Upload => ({ name, id, msg, path: `/att/${id}/${name}` })
  const ups = [up('off.pdf', 'p1', 1), up('规范.txt', 's1', 1), up('good.pdf', 'g1', 1)]
  const intake = { paper: { attachmentId: 'p1', name: 'off.pdf', bytes: 1 }, spec: { attachmentId: 's1', name: '规范.txt', bytes: 1 }, sample: { attachmentId: 'g1', name: 'good.pdf', bytes: 1 }, at: 0 }
  it('按附件 id 找：同一条消息里的范文 PDF 不会被当成要查的论文', () => {
    expect(fromIntake(intake.paper, ups, ['.pdf'])?.path).toBe('/att/p1/off.pdf')
    expect(intakeFormat(intake, ups)).toEqual({ spec: '/att/s1/规范.txt', sample: '/att/g1/good.pdf' })
  })
  it('交件以后用户又在对话里发了新的 PDF：用新的；没发进会话的不认', () => {
    expect(fromIntake(intake.paper, [...ups, up('改过的.pdf', 'p2', 2)], ['.pdf'])?.name).toBe('改过的.pdf')
    expect(fromIntake(intake.paper, [...ups, up('说明.txt', 'x', 2)], ['.pdf'])?.name).toBe('off.pdf')
    expect(fromIntake(intake.paper, [], ['.pdf'])).toBeUndefined()
    expect(intakeFormat(undefined, ups)).toEqual({})
  })
})

describe('面板文案', () => {
  it('每种进度事件都有一句话', () => {
    expect(describeEvent({ kind: 'agent-end', at: 0, session: 's', runId: 'r', seq: 2, label: 'x', outcome: 'completed' })).toContain('#2')
    expect(describeEvent({ kind: 'state', at: 0, session: 's', rev: 3, patch: { op: 'step', step: 'verify' } })).toContain('第3版')
  })
  it('面板替用户发的那句话带着事情和选项的 id，排版员照着调 decide', () => {
    const t = answerText({ id: 'label-s5', title: '「第二章」有1处帮手和规则认得不一样', detail: '', options: [{ id: 'rule', label: '按规则（现在这样）' }, { id: 'agent', label: '按帮手' }] }, 'agent')
    expect(t).toBe('关于「「第二章」有1处帮手和规则认得不一样」，我选：按帮手（ask=label-s5，option=agent）')
  })
})

describe('打包约定', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  it('三个 preset 都声明了，id 和 shared.ts 一致', () => {
    for (const mode of MODES) {
      expect(patch).toContain(`id: ${PRESET_IDS[mode]}`)
      expect(patch).toContain(`mode: ${mode}`)
    }
  })
  it('每个 preset 都把工作流引擎和排版员放进同一个隔离组，并发写死成 8', () => {
    const groups = patch.split('- id: preset-').slice(1)
    expect(groups).toHaveLength(3)
    for (const g of groups) {
      expect(g).toMatch(/isolate:\s*\n\s*workflowEngine: true[\s\S]*dsh-workflow-ptc[\s\S]*maxConcurrentAgents: 8[\s\S]*dsh-plugin-no-longer-formatting-more\/agent/)
    }
  })
  it('隐私默认值：会话日志不上传，不用第一条消息让模型起标题', () => {
    expect(patch).toMatch(/- id: session-log-deepseek\n\s+name: '@deepseek-ai\/dsh-session-log-deepseek'\n\s+config:\n\s+enabled: false/)
    expect(patch).toMatch(/- id: session-title-llm\n\s+name: '@deepseek-ai\/dsh-session-title-first-prompt-llm'\n\s+disabled: true/)
  })
  it('补丁里不配模型（模型和推理强度只在 profile 里配）', () => {
    expect(patch).not.toMatch(/deepseek-flash|reasoningEffort/)
  })
  it('ping 带插件名', () => {
    expect(pingBody('t')).toMatchObject({ ok: true, plugin: 'dsh-plugin-no-longer-formatting-more', build: 't' })
  })
  it('agent 静态 inject 不含 workingDirectory 与 sessionProjections，兼容无该服务的 dsh 0.2.0.x 宿主', () => {
    expect(agentInject).not.toContain('workingDirectory')
    expect(agentInject).not.toContain('sessionProjections')
  })
  it('每个 preset 同时声明 Linux/macOS 的 tool-bash 与 Windows 的 tool-pwsh', () => {
    const groups = patch.split('- id: preset-').slice(1)
    for (const g of groups) {
      expect(g).toContain('@deepseek-ai/dsh-tool-bash')
      expect(g).toContain('@deepseek-ai/dsh-tool-pwsh')
    }
  })
})
