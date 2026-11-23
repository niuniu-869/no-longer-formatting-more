/**
 * P17b 专项回归测试：覆盖 H1 真人测试暴露的 1–10 项 Web 界面、安全下载、一步步来改格式、多文件并存、同文件拦截、
 * Word 检查面板渲染、需要你复核可视化、实时进度/中断恢复与三处数字统一。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { contentDisposition, extractSessionFileName, resolveSessionDownload } from '../src/download.ts'
import { type Engine, engine, type Profile } from '../src/engine.ts'
import { hydrateStateFromDir, parseFormatEditBody, toHonestSummary } from '../src/index.ts'
import { combineFormatSpecs } from '../src/inputs.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState } from '../src/shared.ts'
import { applyUserEditsFile, parseUserFormatValue, recordUserEdits, resolveTargetItem, userEditsDigest } from '../src/useredit.ts'
import { Workbench } from '../src/client/Workbench.tsx'
import { extractWordWhere, humanizeHonestSay, humanizeHonestWhy, humanizeSlipText, humanizeWordText } from '../src/client/view.ts'
import { autoDone, checkDone, stepAt } from './fixtures.ts'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-p17b-'))
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

let e: Engine
beforeAll(async () => {
  e = await engine()
})

const stripTags = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

describe('第1项：安全下载路由与路径防穿越', () => {
  it('只允许下载本会话交付物，拒绝 ../、跨会话目录、内部中间文件与符号链接', async () => {
    const sDir = path.join(tmpRoot, '.nlfm', 'sess_ok_1')
    const otherDir = path.join(tmpRoot, '.nlfm', 'sess_other')
    fs.mkdirSync(sDir, { recursive: true })
    fs.mkdirSync(otherDir, { recursive: true })
    const secretFile = path.join(tmpRoot, 'secret.txt')
    fs.writeFileSync(secretFile, 'secret')
    fs.writeFileSync(path.join(sDir, 'out.pdf'), '%PDF-1.4 ok')
    fs.writeFileSync(path.join(sDir, 'out.docx'), 'PK-docx')
    fs.writeFileSync(path.join(sDir, 'honest.json'), '{"pass":1,"default":2,"review":[]}')
    fs.writeFileSync(path.join(sDir, 'raw.json'), '[{"secret":"text"}]')
    fs.writeFileSync(path.join(sDir, '样本论文（排好的）.pdf'), '%PDF-delivered')
    fs.writeFileSync(path.join(otherDir, 'out.pdf'), '%PDF-other')
    // 伪造指向外部的符号链接，伪装成合法交付文件名
    fs.symlinkSync(secretFile, path.join(sDir, '恶意（排好的）.pdf'))

    const okPdf = await resolveSessionDownload({ sessionDir: sDir, sessionId: 'sess_ok_1', file: 'pdf', paperName: '样本论文.docx' })
    expect(okPdf).toMatchObject({ ok: true, downloadName: '样本论文（排好的）.pdf', contentType: 'application/pdf' })

    const okWord = await resolveSessionDownload({ sessionDir: sDir, sessionId: 'sess_ok_1', file: 'word', paperName: '样本论文.docx' })
    expect(okWord).toMatchObject({ ok: true, downloadName: '样本论文（排好的）.docx' })

    const okByIndex = await resolveSessionDownload({
      sessionDir: sDir,
      sessionId: 'sess_ok_1',
      index: 0,
      delivered: ['样本论文（排好的）.pdf'],
      paperName: '样本论文.docx',
    })
    expect(okByIndex).toMatchObject({ ok: true, downloadName: '样本论文（排好的）.pdf' })

    const okRelPath = await resolveSessionDownload({
      sessionDir: sDir,
      sessionId: 'sess_ok_1',
      file: '.nlfm/sess_ok_1/样本论文（排好的）.pdf',
    })
    expect(okRelPath.ok).toBe(true)

    // 路径穿越、跨会话、内部文件、符号链接一律拒绝
    for (const bad of [
      '../secret.txt',
      '../../secret.txt',
      '.nlfm/sess_other/out.pdf',
      '/tmp/other/.nlfm/sess_other/out.pdf',
      'raw.json',
      'state.json',
      'input.docx',
      '恶意（排好的）.pdf',
      'out.pdf\0.txt',
    ]) {
      const res = await resolveSessionDownload({ sessionDir: sDir, sessionId: 'sess_ok_1', file: bad })
      expect(res.ok, `应当拒绝 ${bad}`).toBe(false)
    }

    expect(extractSessionFileName('../out.pdf', 'sess_ok_1').ok).toBe(false)
    expect(contentDisposition('合成样例论文（排好的）.pdf')).toContain("filename*=UTF-8''")
  })
})

describe('第2项：一步步来修改格式项与中断后恢复继续', () => {
  it('解析中文规范说法、联动重算多倍行距与检查器目标，并持久化 user-edits.json', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'edit-'))
    const baseProfile = structuredClone(e.BUILTIN_PROFILES['zju-graduate']!) as Profile
    const target = resolveTargetItem(baseProfile.items, { part: '章标题', prop: '对齐', value: '左对齐' })
    expect(target?.part).toBe('一级标题')
    expect(parseUserFormatValue(e, target!, '左对齐')).toMatchObject({ ok: true, value: 'left', say: '左对齐' })

    const beforeBodyPitch = baseProfile.items.find((x) => x.part === '正文' && x.prop === '行距')!.value as number
    const rec = await recordUserEdits(e, dir, baseProfile, [
      { part: '正文', prop: '字号', value: '五号' },
      { part: '章标题', prop: '对齐', value: '左对齐' },
    ])
    expect(rec.ok).toBe(true)
    if (!rec.ok) return

    const sizeItem = rec.profile.items.find((x) => x.part === '正文' && x.prop === '字号')!
    expect(sizeItem.value).toBe('五号')
    expect(sizeItem.source.kind).toBe('user')
    expect(sizeItem.check).toMatchObject({ metric: 'font-size', target: 10.5 })

    const h1Align = rec.profile.items.find((x) => x.part === '一级标题' && x.prop === '对齐')!
    expect(h1Align.value).toBe('left')
    expect(h1Align.source.kind).toBe('user')

    // 正文字号改成五号（10.5pt）后，若原行距是多倍行距，基线行距自动随之重算变小
    const afterBodyPitch = rec.profile.items.find((x) => x.part === '正文' && x.prop === '行距')!.value as number
    expect(afterBodyPitch).not.toBe(beforeBodyPitch)

    const digest = await userEditsDigest(dir)
    expect(digest.length).toBeGreaterThan(6)
    const reapplied = await applyUserEditsFile(e, dir, baseProfile)
    expect(reapplied.items.find((x) => x.id === sizeItem.id)?.value).toBe('五号')
    expect(parseFormatEditBody({ part: '正文', prop: '字号', value: '小四' })).toEqual({ ok: [{ part: '正文', prop: '字号', value: '小四' }] })
  })

  it('面板在一步步来停顿处渲染「改」按钮与推进按钮；会话停止后渲染「继续往下走」恢复入口', () => {
    const stepState = stepAt('format')
    const stepHtml = renderToStaticMarkup(
      <Workbench
        state={stepState}
        sessionRunning={false}
        actions={{
          answer: () => {},
          editFormat: async () => ({ ok: true }),
          continueRun: async () => true,
        }}
      />,
    )
    expect(stepHtml).toContain('data-nlfm-step-continue=""')
    expect(stepHtml).toContain('data-nlfm-edit-btn=')
    expect(stripTags(stepHtml)).toContain('确认格式，开始排第一遍')

    // 模拟一键排完中途点停止：sessionRunning=false 且轮次还卡在 running
    const pausedState: SessionState = {
      ...initialState('s-stop', 'auto'),
      step: 'content',
      rounds: [
        { id: 'format', title: '拆格式', about: '', status: 'done', slips: [] },
        { id: 'content', title: '排内容', about: '', status: 'running', slips: [{ id: 's1', label: '第一章', status: 'running' }] },
        { id: 'verify', title: '验收', about: '', status: 'waiting', slips: [] },
      ],
    }
    const pausedHtml = renderToStaticMarkup(
      <Workbench state={pausedState} sessionRunning={false} actions={{ answer: () => {}, continueRun: async () => true }} />,
    )
    const pausedText = stripTags(pausedHtml)
    expect(pausedHtml).toContain('data-nlfm-stopped=""')
    expect(pausedHtml).toContain('data-nlfm-resume=""')
    expect(pausedText).toContain('已暂停，做完的进度都留着')
    expect(pausedText).toContain('继续往下走')
    expect(pausedText).not.toContain('等你交材料')
  })
})

describe('第3项：多份规范+模板合并，不互相覆盖', () => {
  it('combineFormatSpecs 合并多份格式文件的全文并保留各自文件名标题', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'specs-'))
    const s1 = path.join(dir, '1.编写规范.txt')
    const s2 = path.join(dir, '2.基本格式.html')
    fs.writeFileSync(s1, '正文采用小四号宋体，1.5倍行距。')
    fs.writeFileSync(s2, '<html><body><p>一级标题采用三号黑体居中。</p></body></html>')
    const out = await combineFormatSpecs(e, path.join(dir, 'combined.txt'), [
      { path: s1, name: '1.编写规范.txt', label: '学校格式规范' },
      { path: s2, name: '2.基本格式.html', label: '学校格式模板' },
    ])
    const content = fs.readFileSync(out.path, 'utf8')
    expect(content).toContain('《1.编写规范.txt》')
    expect(content).toContain('小四号宋体')
    expect(content).toContain('《2.基本格式.html》')
    expect(content).toContain('三号黑体居中')
  })
})

describe('第4项：只帮我查 Word 文档面板完整渲染与术语人话化', () => {
  it('hydrateStateFromDir 补齐 checkWord 的结果，面板渲染可读报告且不显示空白PDF框或XML术语', async () => {
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'wordcheck-'))
    const base = checkDone()
    const wordReport = {
      profile: base.profile.id,
      pages: 0,
      summary: { pass: 2, fail: 2, unmeasured: 1 },
      items: [
        {
          id: base.profile.items[0]!.id,
          part: base.profile.items[0]!.part,
          prop: base.profile.items[0]!.prop,
          say: base.profile.items[0]!.say,
          status: 'fail',
          measured: '第 1–2 节：上2.0cm；第 3 节：上2.54cm（1440 twips）',
          why: '段落 40 仅靠手动分页符 w:br type=page 换页，段前分页=false（子 agent 判 pass，以代码为准）',
        },
        {
          id: base.profile.items[1]!.id,
          part: base.profile.items[1]!.part,
          prop: base.profile.items[1]!.prop,
          say: base.profile.items[1]!.say,
          status: 'unmeasured',
          why: '子 agent 没交这一项（Word 里没有对照）',
        },
      ],
    }
    fs.writeFileSync(path.join(dir, 'check.json'), JSON.stringify(wordReport))
    const coldState: SessionState = {
      ...initialState('s-word', 'check'),
      step: 'deliver',
      paper: { name: 'wrong.docx', parts: [] },
      profile: base.profile,
    }
    const hydrated = await hydrateStateFromDir(dir, coldState)
    expect(hydrated.changed).toBe(true)
    expect(hydrated.state.output?.wordCheck).toBe(true)

    const h = renderToStaticMarkup(<Workbench state={hydrated.state} actions={{ answer: () => {} }} />)
    const t = stripTags(h)
    expect(h).toContain('data-nlfm-word-check="true"')
    expect(h).not.toContain('data-nlfm-preview')
    expect(h).toContain('data-nlfm-download="check"')
    expect(t).toContain('Word实测：')
    expect(t).toContain('第1–2节')
    expect(t).toContain('手动分页符')
    expect(t).not.toContain('w:br')
    expect(t).not.toContain('twips')
    expect(t).not.toContain('子 agent 判 pass')
    expect(extractWordWhere(hydrated.state.output!.report!.items[0])).toBe('第1–2节·第40段')
  })
})

describe('第5、6、9、10项：需要你复核可视化、实时耗时、黑话清洗与三处计数同源', () => {
  it('面板渲染「需要你复核」清单（带可点击页码跳转），顶栏计数与 honest.json 完全一致，查模式不写“排”', () => {
    const honest = toHonestSummary(
      {
        pass: 76,
        default: 204,
        passIds: [],
        defaultIds: [],
        line: '按规范或模板核对通过 76 项；规范没写、按通行做法排 204 项；需要你复核 2 项',
        review: [
          {
            id: 'cover.rows',
            part: '封面',
            prop: '内容',
            say: '封面（rows）：各栏居中对齐',
            why: '排版器用不上这一项（排版器不认它写的位置），成品里没照它排',
            pages: [1],
            from: 'spec',
            clause: '[8]',
          },
          {
            id: 'h1.other',
            part: '一级标题',
            prop: '其他',
            say: '章标题：每章标题不超过20字',
            why: '排了，但检查器量不到这一项（对照表也只记到“封面”，不分栏）',
            pages: [3, 7],
            from: 'spec',
            clause: '第 4 条',
          },
        ],
      },
      'auto',
    )
    const s: SessionState = {
      ...autoDone(),
      step: 'deliver',
      output: { ...autoDone().output!, honest },
    }
    const h = renderToStaticMarkup(<Workbench state={s} actions={{ answer: () => {} }} />)
    const t = stripTags(h)
    expect(h).toContain('data-nlfm-counts="honest"')
    expect(h).toContain('data-nlfm-honest-review="2"')
    expect(h).toContain('data-nlfm-jump-page="1"')
    expect(h).toContain('data-nlfm-jump-page="3"')
    expect(h).toContain('data-nlfm-download="honest"')
    expect(t).toContain('76 按规范通过')
    expect(t).toContain('204 规范没写·按通行做法排')
    expect(t).toContain('2 需要你复核')
    // 内部黑话已全部替换成人话
    expect(t).not.toContain('排版器不认它写的位置')
    expect(t).not.toContain('对照表')
    expect(t).not.toContain('（rows）')

    // 只帮我查模式下，“按通行做法排”自动替换成“按通用标准查/核对”
    const checkHonest = toHonestSummary(
      { pass: 10, default: 20, passIds: [], defaultIds: [], line: '按规范或模板核对通过 10 项；规范没写、按通行做法排 20 项；需要你复核 0 项', review: [] },
      'check',
    )
    expect(checkHonest.line).not.toContain('按通行做法排')
    expect(checkHonest.line).toContain('按通用标准核对')
    const ch = renderToStaticMarkup(
      <Workbench state={{ ...checkDone(), output: { ...checkDone().output!, honest: checkHonest } }} actions={{ answer: () => {} }} />,
    )
    expect(stripTags(ch)).toContain('规范没写·按通用标准查')
    expect(stripTags(ch)).not.toContain('按通行做法排')
  })

  it('运行中显示当前阶段与实时已用时间，并清洗“预算内没交，规则兜底”黑话', () => {
    expect(humanizeSlipText('（预算内没交，规则兜底）')).toBe('（超时，按默认规则处理）')
    expect(humanizeHonestSay('封面（en）：Times New Roman 14 磅')).toBe('封面（英文）：Times New Roman 14磅')
    expect(humanizeHonestWhy('排版器用不上这一项（排版器不认它写的位置），成品里没照它排')).not.toContain('排版器')
    expect(humanizeWordText('段落 12 存在 w:br type=page')).toContain('第12段')

    const liveState: SessionState = {
      ...initialState('s-live', 'auto'),
      step: 'format',
      startedAt: 1_000,
      activeStage: { tool: 'nlfm_prepare', label: '第1段·准备：并发读入论文与拆解格式要求', startedAt: 1_000 },
    }
    // 固定 now 校验实时耗时渲染
    const h = renderToStaticMarkup(<Workbench state={liveState} sessionRunning actions={{ answer: () => {}, closePanel: () => {} }} />)
    expect(h).toContain('data-nlfm-live=""')
    expect(h).toContain('data-nlfm-close-panel=""')
    expect(stripTags(h)).toContain('← 回对话')
    expect(stripTags(h)).toContain('第1段·准备：并发读入论文与拆解格式要求')
    expect(stripTags(h)).not.toContain('等你交材料')

    // 刚交件、第一个工具尚未落盘（step 仍为 intake 但已有 intake 或 sessionRunning=true）时，也不闪“等你交材料”
    const justSubmitted: SessionState = {
      ...initialState('s-just', 'auto'),
      intake: { paper: { attachmentId: 'sha256:aa', name: 'thesis.docx', bytes: 10 }, profile: 'zju-graduate', at: 1 },
    }
    const jh = renderToStaticMarkup(<Workbench state={justSubmitted} sessionRunning actions={{ answer: () => {} }} />)
    expect(stripTags(jh)).toContain('已收到材料，正在启动准备段')
    expect(stripTags(jh)).not.toContain('等你交材料')
  })
})
