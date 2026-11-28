import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { sanitizeCustomCssUnits } from '../src/cssfonts.ts'
import { IntakeView } from '../src/client/Intake.tsx'
import { resolvePanelBtnLabel } from '../src/client/index.ts'
import { judgeParagraphStyles } from '../src/wordcheck.ts'
import { engine } from '../src/engine.ts'

describe('h1-r5 模拟真人验收回归（插件与前端层）', () => {
  it('G-02: sanitizeCustomCssUnits 自动补齐漏写分号，防止 text-align 与 font-size 被浏览器吞掉', () => {
    const broken = `
.nlfm-cover {
  font-family: "宋体", SimSun
  text-align: center;
  padding: 0.8cm 0 0 0;
}
.nlfm-cover .title-en {
  margin-top: 0.5cm;
  font-family: "Times New Roman"
  font-size: 16pt;
  font-weight: bold;
}`
    const r = sanitizeCustomCssUnits(broken)
    expect(r.text).toContain('font-family: "宋体", SimSun;')
    expect(r.text).toContain('text-align: center;')
    expect(r.text).toContain('font-family: "Times New Roman";')
    expect(r.text).toContain('font-size: 160px;')
  })

  it('G-06: Word 段落核对不把目录区域中的“第一章……1”误归类为一级标题', async () => {
    const e = await engine()
    const docxFmt = {
      paragraphs: [
        { index: 49, text: '目 录', inTable: false, style: { id: 'Title', name: 'Title' }, resolved: { sizePt: { value: 18 }, bold: { value: false }, align: { value: 'center' } } },
        { index: 50, text: '第一章 绪论\t1', inTable: false, style: { id: 'TOC1', name: 'toc 1' }, resolved: { sizePt: { value: 12 }, bold: { value: true }, align: { value: 'left' } } },
        { index: 54, text: '第二章 文献综述......5', inTable: false, style: { id: 'Normal', name: 'Normal' }, resolved: { sizePt: { value: 12 }, bold: { value: false }, align: { value: 'left' } } },
        { index: 67, text: '第一章 绪论', inTable: false, style: { id: 'Heading1', name: 'heading 1' }, resolved: { sizePt: { value: 18 }, bold: { value: false }, align: { value: 'center' } } },
      ],
    }
    const items = [
      { id: 'h1.size', part: '一级标题', prop: '字号', say: '小二号', value: '小二', unit: '字号名', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } },
      { id: 'h1.align', part: '一级标题', prop: '对齐', say: '居中', value: 'center', unit: '无', source: { kind: 'spec', ref: { clause: '1', quote: '1' } } },
    ]
    const res = judgeParagraphStyles(e, items as never, docxFmt)
    expect(res.verdicts.get('h1.size')?.status).toBe('pass')
    expect(res.verdicts.get('h1.align')?.status).toBe('pass')
    expect(res.verdicts.get('h1.size')?.measured).toContain('共1段')
  })

  it('G-01: 模型预检超时（TIMEOUT）时提供「跳过检测直接开始」放行按钮，不硬阻断慢思考模型', () => {
    const html = renderToStaticMarkup(
      createElement(IntakeView, {
        mode: 'auto',
        draft: { paper: { name: 'messy.docx', bytes: 1024 }, profile: 'zju-graduate' },
        profiles: [{ id: 'zju-graduate', name: '浙江大学研究生学位论文' }],
        errors: {},
        error: '模型响应偏慢',
        preflightBlock: { ok: false, code: 'TIMEOUT', provider: 'example-provider', model: 'example-reasoner', error: '模型响应偏慢' },
        on: { add: () => {}, remove: () => {}, setKind: () => {}, setProfile: () => {}, setSearchQuery: () => {}, start: () => {} },
        onOpenSettings: () => {},
        onSkipPreflight: () => {},
      }),
    )
    expect(html).toContain('data-nlfm-intake-skip-preflight')
    expect(html).toContain('跳过检测直接开始')
  })

  it('G-09: 中途暂停态顶栏状态胶囊显示「已暂停」，绝不误显「排好了」', () => {
    expect(resolvePanelBtnLabel('auto', { running: false, ready: false, paused: true })).toBe('已暂停·看面板')
    expect(resolvePanelBtnLabel('check', { running: false, ready: false, paused: true })).toBe('已暂停·看报告')
    expect(resolvePanelBtnLabel('auto', { running: false, ready: true, paused: false })).toBe('排好了·看面板')
  })
})
