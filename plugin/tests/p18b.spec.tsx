/**
 * P18b 专项回归测试：覆盖 H2 真人盲测暴露的全部 Web 前端交互、状态同步、术语人话化与窄屏/宿主兼容修复。
 * 1. [C-03 / G-10.1 / G-10.2] 一步步来第二站与第三站精确区分、自然中文代发消息（不暴露内部函数名）
 * 2. [C-04] 重排运行期间隐藏旧版成品下载按钮，预览标题标明“初稿预览（正在复核）/ 上一版预览（正在重排）”
 * 3. [G-08] 宿主顶部“子智能体”浮层自动收起与右侧面板层级保护
 * 4. [G-09] 只帮我查顶部统计条醒目包含“不符”且各分项加总严格等于 report.items.length
 * 5. [G-13.1 / G-13.2] 彻底人话化「需要你复核」、“有一行”与 Word 检查卡片内部开发术语
 * 6. [G-14 / G-15 / G-19 / G-16.1 / G-11] 0段占位消除、超时文案截断、暂停底栏文案、可点击新建会话、docx角色切换、Escape捕获确认条、窄屏完成胶囊提示
 */
import fs from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { dismissSubagentPopovers, hasOpenBlockingOverlay, triggerHostNewSession } from '../src/client/host.ts'
import { createHeaderActions, installEscapeGuard } from '../src/client/index.ts'
import { canUseFormatRole, type Draft, flipFormatRole, type IntakeHandlers, IntakeView } from '../src/client/Intake.tsx'
import { formatEditPrompt } from '../src/client/Panel.tsx'
import {
  checkTally, headline, humanizeCheckWhy, humanizeHonestSay, humanizeHonestWhy, humanizeReviewWhere,
  humanizeRoundAbout, humanizeSlipText, humanizeWordText, isVerifyRoundDone,
} from '../src/client/view.ts'
import { RoundsWall, Workbench } from '../src/client/Workbench.tsx'
import { initialState } from '../src/rounds.ts'
import type { CheckResult, HonestSummary, SessionState } from '../src/shared.ts'
import { autoDone, checkDone } from './fixtures.ts'

const stripTags = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

describe('1. [C-03 / G-10.1 / G-10.2] 一步步来第二站与第三站按钮区分及自然语言代发', () => {
  const honestSample: HonestSummary = {
    pass: 68,
    default: 120,
    review: [
      {
        id: 'toc.other',
        part: '目录',
        prop: '其他',
        say: '目录：不超过3级',
        why: '规范写的是文字要求，排版器没有对应的设置，代码也量不了',
        pages: [4],
        from: 'spec',
        clause: '[12]',
      },
    ],
    line: '按规范或模板核对通过68项；规范没写、按通行做法排120项；需要你复核1项',
  }

  it('第二站（第一遍刚生成 output.honest，但 verify 轮尚未完成且无 selftest）：显示确认初稿而非导出交付', () => {
    const base = autoDone()
    const station2: SessionState = {
      ...base,
      mode: 'step',
      step: 'verify',
      rounds: [
        { ...base.rounds[0]!, status: 'done' },
        { ...base.rounds[1]!, status: 'done' },
        { ...base.rounds[2]!, id: 'verify', status: 'waiting' },
      ],
      output: {
        ...base.output!,
        honest: honestSample,
        selftest: undefined,
      },
    }

    expect(isVerifyRoundDone(station2)).toBe(false)
    expect(headline(station2).title).toBe('初稿已排好，请过目页面与格式')
    expect(headline(station2).title).not.toContain('复核微调已完成')

    let relayedText = ''
    const html = renderToStaticMarkup(
      <Workbench
        state={station2}
        sessionRunning={false}
        actions={{
          answer: () => {},
          editFormat: async () => ({ ok: true }),
          continueRun: async (txt) => {
            relayedText = txt
            return true
          },
        }}
      />,
    )
    const text = stripTags(html)
    expect(text).toContain('确认初稿，继续复核微调')
    expect(text).not.toContain('确认无误，导出PDF和Word')
    expect(relayedText).toBe('')

    // 第二站点“保存并重排”代发自然中文，不含内部函数名
    const prompt2 = formatEditPrompt('正文', '字号', '五号', isVerifyRoundDone(station2))
    expect(prompt2).toBe('我在面板上把「正文·字号」改成了「五号」，请按新设置继续复核并重排。')
    expect(prompt2).not.toMatch(/nlfm_|rebuildNow|choices/)
  })

  it('第三站（verify 轮已完成或已有 selftest，尚未 deliver）：显示导出最终PDF和Word，代发消息无代码腔', () => {
    const base = autoDone()
    const station3: SessionState = {
      ...base,
      mode: 'step',
      step: 'verify',
      rounds: [
        { ...base.rounds[0]!, status: 'done' },
        { ...base.rounds[1]!, status: 'done' },
        { ...base.rounds[2]!, id: 'verify', status: 'done' },
      ],
      output: {
        ...base.output!,
        honest: honestSample,
        selftest: [{ part: 'page', label: '页面和正文', checked: 12, found: 1, changed: 1 }],
      },
    }

    expect(isVerifyRoundDone(station3)).toBe(true)
    expect(headline(station3).title).toBe('复核微调已完成，确认后即可交付')

    const html = renderToStaticMarkup(
      <Workbench
        state={station3}
        sessionRunning={false}
        actions={{
          answer: () => {},
          editFormat: async () => ({ ok: true }),
          continueRun: async () => true,
        }}
      />,
    )
    const text = stripTags(html)
    expect(text).toContain('确认无误，导出PDF和Word')
    expect(text).not.toContain('确认初稿，继续复核微调')

    const prompt3 = formatEditPrompt('页边距', '左边距', '3.5厘米', isVerifyRoundDone(station3))
    expect(prompt3).toBe('我在面板上把「页边距·左边距」改成了「3.5厘米」，请按新设置重新生成PDF和Word。')
    expect(prompt3).not.toMatch(/nlfm_|rebuildNow|choices/)
  })
})

describe('2. [C-04] 重排运行期间隐藏旧版成品下载按钮并标注上一版/初稿预览', () => {
  it('重排或复核运行中隐藏下载链接，显示重排提示条，并准确标注预览标题', () => {
    const done = autoDone()
    // 场景 A：初稿已出，正在做第二遍复核（verify 未 done）
    const reviewing: SessionState = {
      ...done,
      mode: 'step',
      step: 'verify',
      rounds: [
        { ...done.rounds[0]!, status: 'done' },
        { ...done.rounds[1]!, status: 'done' },
        { ...done.rounds[2]!, status: 'running' },
      ],
      output: { ...done.output!, selftest: undefined },
    }
    const reviewHtml = renderToStaticMarkup(<Workbench state={reviewing} sessionRunning actions={{ answer: () => {} }} />)
    expect(reviewHtml).toContain('data-nlfm-rebuilding-downloads=""')
    expect(reviewHtml).not.toContain('data-nlfm-download="pdf"')
    expect(reviewHtml).not.toContain('data-nlfm-download="word"')
    expect(stripTags(reviewHtml)).not.toContain('存PDF')
    expect(stripTags(reviewHtml)).toContain('正在按新设置重新排版，完成后更新PDF和Word下载')
    expect(stripTags(reviewHtml)).toContain('初稿预览（正在复核）')

    // 场景 B：已完成复核或交付后，用户改了格式触发重排（verify 已 done，sessionRunning=true）
    const rebuilding: SessionState = {
      ...done,
      mode: 'auto',
      step: 'deliver',
      activeStage: { tool: 'nlfm_decide', label: '正在按新格式重新生成PDF和Word', startedAt: 1000 },
    }
    const rebuildHtml = renderToStaticMarkup(<Workbench state={rebuilding} sessionRunning actions={{ answer: () => {} }} />)
    expect(rebuildHtml).toContain('data-nlfm-rebuilding-downloads=""')
    expect(rebuildHtml).not.toContain('data-nlfm-download="pdf"')
    expect(stripTags(rebuildHtml)).not.toContain('存PDF')
    expect(stripTags(rebuildHtml)).toContain('上一版预览（正在重排）')
  })
})

describe('3. [G-08] 宿主子智能体浮层自动折叠与面板层级保护', () => {
  it('只有子智能体浮层展开时才派发 pointerdown 关闭；忽略左侧常驻工作区会话树', () => {
    let pointerDownCount = 0
    const makeEl = (attrs: Record<string, string> = {}) => ({
      hasAttribute: (k: string) => Object.hasOwn(attrs, k),
      getAttribute: (k: string) => attrs[k] ?? null,
    })

    // 仅存在左侧常驻会话列表树（无展开的子智能体按钮或 body portal 树）
    const quietDoc = {
      body: {
        dispatchEvent: () => {
          pointerDownCount += 1
          return true
        },
      },
      querySelectorAll: (sel: string) => {
        if (sel.includes('aria-expanded="true"') || sel.includes('body > div [role="tree"]')) return []
        return [makeEl({ role: 'tree' })]
      },
    } as unknown as Document

    expect(dismissSubagentPopovers(quietDoc)).toBe(false)
    expect(pointerDownCount).toBe(0)

    // 顶部“23个子智能体”处于展开状态
    const openDoc = {
      body: {
        dispatchEvent: () => {
          pointerDownCount += 1
          return true
        },
      },
      querySelectorAll: (sel: string) => {
        if (sel.includes('aria-expanded="true"')) return [makeEl({ 'aria-haspopup': 'tree', 'aria-expanded': 'true' })]
        return []
      },
    } as unknown as Document

    expect(dismissSubagentPopovers(openDoc)).toBe(true)
    expect(pointerDownCount).toBe(1)

    // CSS 中对右侧排版面板宿主容器设置了高于子智能体菜单（z-index: 100）的层级保护
    const cssSource = fs.readFileSync(path.resolve(import.meta.dirname, '../src/client/Panel.module.css'), 'utf8')
    expect(cssSource).toContain('[data-sidebar-right-session]:has([data-nlfm-panel])')
    expect(cssSource).toContain('z-index: 110')
  })
})

describe('4. [G-09] 只帮我查顶部统计条醒目包含“不符”且四项之和严格等于 report.items.length', () => {
  it('复现旅程 3a 分布（403项：47 pass / 120 fail / 236 unmeasured + honest）：包含红色“不符”且加总恒为 403', () => {
    const base = checkDone()
    const items: CheckResult[] = []
    for (let i = 0; i < 47; i += 1) {
      items.push({ id: `p-${i}`, part: '正文', prop: '字号', say: '小四号', status: 'pass' })
    }
    for (let i = 0; i < 120; i += 1) {
      items.push({ id: `f-${i}`, part: '正文', prop: '行距', say: '1.5倍行距', status: 'fail', why: '实测不符' })
    }
    for (let i = 0; i < 236; i += 1) {
      items.push({ id: `u-${i}`, part: '封面', prop: '其他', say: '封面要求', status: 'unmeasured' })
    }
    expect(items).toHaveLength(403)

    const s: SessionState = {
      ...base,
      mode: 'check',
      step: 'deliver',
      output: {
        ...base.output!,
        report: {
          ...base.output!.report!,
          profile: 'from-spec',
          pages: 0,
          summary: { pass: 47, fail: 120, unmeasured: 236 },
          items,
        },
        honest: {
          pass: 42,
          default: 125,
          review: Array.from({ length: 237 }, (_, i) => ({
            id: `rev-${i}`,
            part: '封面',
            prop: '其他',
            say: '某项要求',
            why: '需人工核对',
            pages: [],
            from: 'spec' as const,
          })),
          line: '按规范核对通过42项；按通用标准核对125项；需要你复核237项',
        },
      },
    }

    const tally = checkTally(s)!
    expect(tally).toBeDefined()
    expect(tally.total).toBe(403)
    const sum = tally.segments.reduce((acc, seg) => acc + seg.count, 0)
    expect(sum).toBe(403)
    expect(tally.segments).toEqual([
      { key: 'specPass', label: '按规范通过', count: 42, bar: 'ok' },
      { key: 'defaultPass', label: '规范没写·按通用标准查', count: 5, bar: 'blue' },
      { key: 'fail', label: '不符', count: 120, bar: 'fail' },
      { key: 'unmeasured', label: '待人工核对', count: 236, bar: 'plain' },
    ])

    const html = renderToStaticMarkup(<Workbench state={s} actions={{ answer: () => {} }} />)
    const text = stripTags(html)
    expect(text).toContain('403项里有120项不符')
    expect(html).toContain('data-nlfm-bar="fail"')
    expect(html).toContain('data-nlfm-counts-total="403"')
    expect(text).toContain('42 按规范通过')
    expect(text).toContain('5 规范没写·按通用标准查')
    expect(text).toContain('120 不符')
    expect(text).toContain('236 待人工核对')
  })
})

describe('5. [G-13.1 / G-13.2] 彻底人话化需要你复核、“有一行”与 Word 检查术语', () => {
  it('转译排版器黑话、“有一行”标题以及 Word OOXML 样式字段，去除“样式样式”叠词与中英多余空格', () => {
    expect(humanizeHonestWhy('排版器用不上这一项（排版器不认它写的位置），成品里没照它排')).toBe(
      '这项细则暂不支持自动套用，请打开PDF对照规范人工确认',
    )
    expect(humanizeReviewWhere('有一行')).toBe('固定页版面文字位置')
    expect(humanizeHonestSay('有一行')).toBe('固定页版面文字位置')

    expect(humanizeCheckWhy('第40段没有beforePt，规范值为23.4磅。')).toBe('第40段未设置段前距离，规范值为23.4磅。')
    expect(humanizeCheckWhy('第40段继承文档默认afterPt=10，不是23.4磅。')).toBe('第40段继承文档默认段后10磅，不是23.4磅。')
    expect(humanizeWordText('第40段line=276、auto、multiple=1.15')).toBe('第40段1.15倍行距')
    expect(humanizeWordText('来自document-default，heading 1 样式符合，resolved.font为空')).toBe(
      '来自文档默认样式，1级标题样式符合，实际生效字体为空',
    )
    expect(humanizeWordText('Heading 4 样式')).toBe('4级标题样式')
    expect(humanizeWordText('Heading 4 样式')).not.toContain('样式样式')

    // 在 Review 组件中渲染“有一行”也会转成“固定页版面文字位置”
    const s: SessionState = {
      ...autoDone(),
      output: {
        ...autoDone().output!,
        review: [{ page: 1, where: '有一行', what: '文字与另一行位置重叠' }],
      },
    }
    const html = renderToStaticMarkup(<Workbench state={s} actions={{ answer: () => {} }} />)
    expect(stripTags(html)).toContain('固定页版面文字位置')
    expect(stripTags(html)).not.toContain('有一行')
  })
})

describe('6. [G-14 / G-15 / G-19 / G-16.1 / G-11] 进度墙、暂停文案、可点击新建会话、docx角色切换、Esc确认条与窄屏胶囊', () => {
  it('sections 尚未切好（0段）时显示“按章节拆分论文并识别结构”，超时文案带 title 且暂停底栏不写后台自动排版', () => {
    const init = initialState('s-zero', 'auto')
    expect(humanizeRoundAbout(init.rounds[1]!)).toBe('按章节拆分论文并识别结构')
    const wallHtml = renderToStaticMarkup(<RoundsWall rounds={init.rounds} step="format" sessionRunning />)
    expect(stripTags(wallHtml)).toContain('按章节拆分论文并识别结构')
    expect(stripTags(wallHtml)).not.toContain('分成0段')
    expect(stripTags(wallHtml)).not.toContain('0个帮手')

    const longTimeout = '离整篇的截止还剩190秒，不够再派一次（这一份上一次用了600秒）'
    expect(humanizeSlipText(longTimeout)).toBe('剩余时间不足重派，已按默认规则兜底')
    const wallWithTimeout = renderToStaticMarkup(
      <RoundsWall
        rounds={[
          {
            id: 'format',
            title: '拆格式',
            about: '规范拆成8个部位',
            status: 'running',
            slips: [{ id: 'page', label: '页面和正文', status: 'failed', result: longTimeout }],
          },
        ]}
        step="format"
        sessionRunning
      />,
    )
    expect(wallWithTimeout).toContain('title="剩余时间不足重派，已按默认规则兜底"')

    // 暂停后底栏文案与顶栏一致，不再写“正在后台自动排版”
    const paused: SessionState = {
      ...init,
      step: 'content',
      rounds: [
        { ...init.rounds[0]!, status: 'done' },
        { ...init.rounds[1]!, status: 'running', slips: [{ id: 'c1', label: '第一章', status: 'running' }] },
        init.rounds[2]!,
      ],
    }
    const pausedHtml = renderToStaticMarkup(
      <Workbench state={paused} sessionRunning={false} actions={{ answer: () => {}, continueRun: async () => true }} />,
    )
    const pausedText = stripTags(pausedHtml)
    expect(pausedHtml).toContain('data-nlfm-foot="paused"')
    expect(pausedText).toContain('当前已暂停；点击上方「继续往下走」即可接着排版。')
    expect(pausedText).not.toContain('正在后台自动排版')
  })

  it('面板与会话顶栏的“换功能请新建会话”均为可点击链接，且优先触发宿主新会话按钮；完成交付时胶囊高亮“排好了·看面板”', () => {
    const panelHtml = renderToStaticMarkup(<Workbench state={autoDone()} actions={{ answer: () => {} }} />)
    expect(panelHtml).toMatch(/<a[^>]*href="\/"[^>]*data-nlfm-new-session=""[^>]*>换功能请新建会话<\/a>/)

    const HeaderActions = createHeaderActions(() => undefined, () => undefined)
    const useSessionsRunning = <T,>(sel: (s: { byId: Record<string, { running?: boolean; projectionValues?: Record<string, unknown> }> }) => T) =>
      sel({ byId: { s1: { running: false, projectionValues: { agentPreset: 'nlfm-auto' } } } })

    const headerIdleHtml = renderToStaticMarkup(createElement(HeaderActions, { sessionId: 's1', useSessions: useSessionsRunning }))
    expect(headerIdleHtml).toMatch(/<a[^>]*href="\/"[^>]*data-nlfm-new-session=""[^>]*>换功能请新建会话<\/a>/)
    expect(stripTags(headerIdleHtml)).toContain('排版面板')

    const headerDoneHtml = renderToStaticMarkup(
      createElement(HeaderActions, { sessionId: 's1', useSessions: useSessionsRunning, deliveredHint: true }),
    )
    expect(headerDoneHtml).toContain('data-nlfm-panel-ready="true"')
    expect(stripTags(headerDoneHtml)).toContain('排好了·看面板')

    let clickedNew = 0
    const fakeDoc = {
      querySelector: (sel: string) =>
        sel.includes('_newSession')
          ? {
              disabled: false,
              click: () => {
                clickedNew += 1
              },
            }
          : null,
    } as unknown as Document
    expect(triggerHostNewSession(fakeDoc)).toBe(true)
    expect(clickedNew).toBe(1)
  })

  it('IntakeView 上传两份 .docx 格式文件时，允许和 .pdf 一样点击切换「规范 / 模板 / 范文」角色标签', () => {
    const noop: IntakeHandlers = { add() {}, remove() {}, setKind() {}, setProfile() {}, start() {} }
    const draft: Draft = {
      paper: { name: 'messy.docx', bytes: 2048 },
      spec: { name: '1.编写规范.docx', bytes: 4096 },
      template: { name: '2.基本格式.docx', bytes: 8192 },
    }
    const html = renderToStaticMarkup(<IntakeView mode="auto" draft={draft} profiles={[]} errors={{}} on={noop} />)
    expect(html).toContain('aria-label="《1.编写规范.docx》是"')
    expect(html).toContain('aria-label="《2.基本格式.docx》是"')
    expect(html.match(/data-nlfm-role-btn="spec"/g)).toHaveLength(2)
    expect(html.match(/data-nlfm-role-btn="template"/g)).toHaveLength(2)
    expect(html.match(/data-nlfm-role-btn="sample"/g)).toHaveLength(2)

    expect(canUseFormatRole('2.基本格式.docx', 'sample')).toBe(true)
    const swapped = flipFormatRole(draft, 'template', 'spec')
    expect(swapped.spec?.name).toBe('2.基本格式.docx')
    expect(swapped.template?.name).toBe('1.编写规范.docx')
    const toSample = flipFormatRole(swapped, 'template', 'sample')
    expect(toSample.sample?.name).toBe('1.编写规范.docx')
    expect(toSample.template).toBeUndefined()
  })

  it('Escape 监听在捕获阶段运行，不因左侧常驻会话列表 [role="tree"] 漏拦，且二按收起确认条不误杀会话', () => {
    const makeEl = (attrs: Record<string, string> = {}) => ({
      hasAttribute: (k: string) => Object.hasOwn(attrs, k),
      getAttribute: (k: string) => attrs[k] ?? null,
    })

    // 模拟真实桌面页面：左侧工作区会话列表常驻 [role="tree"]，无打开的模态框或子智能体浮层
    const docWithSidebarTree = {
      body: { dispatchEvent: () => true },
      querySelectorAll: (sel: string) => {
        // 新选择器不含裸 [role="tree"]，因此不会命中左侧会话树
        if (sel.includes('body > div [role="tree"]')) return []
        return []
      },
    } as unknown as Document
    expect(hasOpenBlockingOverlay(docWithSidebarTree)).toBe(false)

    let registeredCapture = false
    let keyListener: ((e: KeyboardEvent) => void) | undefined
    let escAsking = false
    const dispose = installEscapeGuard({
      isLive: () => true,
      isEscAsking: () => escAsking,
      setEscAsk: (v) => {
        escAsking = v
      },
      doc: docWithSidebarTree,
      target: {
        addEventListener: (_t, fn, cap) => {
          registeredCapture = cap === true
          keyListener = fn
        },
        removeEventListener: () => {
          keyListener = undefined
        },
      },
    })
    expect(registeredCapture).toBe(true)
    expect(keyListener).toBeDefined()

    // 第一次按裸 Escape：阻止默认与冒泡，弹出确认条（escAsking=true）
    let prevented = 0
    let stopped = 0
    const pressEsc = () =>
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

    pressEsc()
    expect(escAsking).toBe(true)
    expect(prevented).toBe(1)
    expect(stopped).toBe(1)

    // 确认条已弹出时再按第二次 Escape：收起确认条并继续拦截，绝不透传给宿主双 Esc 强杀
    pressEsc()
    expect(escAsking).toBe(false)
    expect(prevented).toBe(2)
    expect(stopped).toBe(2)

    // 若页面有真正打开的 dialog 模态框，则放行给模态框自己关闭
    const docWithDialog = {
      body: { dispatchEvent: () => true },
      querySelectorAll: () => [makeEl({ role: 'dialog' })],
    } as unknown as Document
    expect(hasOpenBlockingOverlay(docWithDialog)).toBe(true)

    dispose()
    expect(keyListener).toBeUndefined()
  })
})
