// 面板和入口组件：服务端渲染成 HTML 看文字和结构（effect 不跑，PDF 不加载）。
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { SessionState } from '../src/shared.ts'
import { initialState } from '../src/rounds.ts'
import { Doors, HeroSeat, MODE_WHO } from '../src/client/HeroModes.tsx'
import { type Draft, type IntakeHandlers, IntakeView } from '../src/client/Intake.tsx'
import { Asks, FormatList, RoundsWall, Row, Workbench } from '../src/client/Workbench.tsx'
import { numbersLine, resultIndex } from '../src/client/view.ts'
import { autoDone, autoZju, checkDone, item, stepAt } from './fixtures.ts'

const noop = { answer: () => {} }
const html = (s: SessionState, actions: Parameters<typeof Workbench>[0]['actions'] = noop) => renderToStaticMarkup(<Workbench state={s} actions={actions} />)
const text = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

function midRun(): SessionState {
  const s = autoDone()
  const { output: _o, ...rest } = s
  const [format, content, verify] = s.rounds
  const st = ['done', 'running', 'rework', 'waiting'] as const
  return {
    ...rest, step: 'content', asks: [],
    rounds: [format!, { ...content!, status: 'running', slips: content!.slips.map((x, i) => ({ ...x, status: st[i % 4]!, ...(st[i % 4] === 'rework' ? { result: '这些块没有角色：b46' } : {}) })) }, { ...verify!, status: 'waiting' }],
  }
}

describe('三个功能三套排列', () => {
  it('一键排完（排好了）：顶部给显眼的下载按钮，要你定的事在最前，接着进度墙、成品页面、格式清单', () => {
    const h = html(autoDone())
    const t = text(h)
    expect(h).toContain('data-nlfm-mode="auto"')
    expect(h).toContain('data-nlfm-download="pdf"')
    expect(t).toContain('下载PDF')
    expect(t).toContain('换功能请新建会话')
    expect(t).not.toContain('示例数据')
    expect(t).toContain('合成样例论文.docx')
    expect(t.indexOf('等你定')).toBeLessThan(t.indexOf('三轮都做完了'))
    expect(t.indexOf('三轮都做完了')).toBeLessThan(t.indexOf('格式清单'))
    expect(h).toContain('data-nlfm-preview')
    expect(t).toContain('第一轮 拆格式')
    expect(t).toContain('跳过')
    expect(t).toContain('封面照你原稿的封面排')
    expect(h).not.toContain('data-nlfm-cover-field')
    expect(t).not.toContain('这一版还排不了')
  })
  it('一键排完（排到一半）：只有进度墙，条子有在做、做完、返工、等着；返工写原因', () => {
    const h = html(midRun())
    const t = text(h)
    expect(t).toContain('正在排')
    expect(h).toContain('data-nlfm-wall="running"')
    expect(h).not.toContain('data-nlfm-preview')
    for (const st of ['running', 'done', 'rework', 'waiting']) expect(h).toContain(`data-status="${st}"`)
    expect(t).toContain('这些块没有角色')
  })
  it('一键排完（还没交论文）：告诉用户在新会话页交，或者作为附件发过来', () => {
    const t = text(html(initialState('s', 'auto')))
    expect(t).toContain('把论文发过来')
    expect(t).toContain('作为附件发给排版员')
    expect(t).toContain('“格式要求”')
  })
  it('只帮我查（交了文件、排版员还没开始）：写明要查的论文和格式按什么，不写死学校', () => {
    const s: SessionState = { ...initialState('s', 'check'), intake: { paper: { attachmentId: 'a', name: 'off.pdf', bytes: 1 }, profile: 'zju-graduate', profileName: '浙江大学研究生学位论文', at: 0 } }
    const t = text(html(s))
    expect(t).toContain('收到了')
    expect(t).toContain('《off.pdf》')
    expect(t).toContain('浙江大学研究生学位论文')
    expect([...t.matchAll(/([一-龥]{2})大学/g)].every((m) => m[1] === '浙江')).toBe(true)
  })
  it('只帮我查（先拆格式）：进度墙两轮，第一轮拆格式在做；还没有清单', () => {
    const c = checkDone()
    const { output: _o, ...rest } = c
    const s: SessionState = {
      ...rest, step: 'format', profile: { id: '', name: '', items: [] },
      rounds: [{ id: 'format', title: '拆格式', about: '规范按部位拆给8个帮手', status: 'running', slips: [{ id: 'page', label: '页面和正文', status: 'running' }] }, { id: 'verify', title: '验收', about: '', status: 'waiting', slips: [] }],
    }
    const t = text(html(s))
    expect(t).toContain('先把你交的格式拆成一条条要求')
    expect(t).toContain('正在做第一轮：拆格式')
    expect(t).toContain('第二轮 验收')
    expect(t).not.toContain('通过的')
  })
  it('一步步来：步骤条停在排版验收；页面在上，清单带出处；论文的结构列出各部分', () => {
    const t = text(html(stepAt('verify')))
    expect(t).toMatch(/✓ 准备 2 排版循环 3 交付/)
    expect(t).toMatch(/规范第\d+条/)
    expect(t).toContain('照范文')
    expect(t).toContain('规范和范文不一致，已按范文')
    expect(t).toContain('论文的结构')
  })
  it('只帮我查：先列不符的项（带页码），顶部有下载检查报告，没量的和通过的收起来', () => {
    const s = checkDone()
    const h = html(s)
    const t = text(h)
    expect(h).toContain('data-nlfm-download="check"')
    expect(t).toMatch(/\d+项里有\d+项不符/)
    expect(t).toContain('章标题与紧跟的节标题的距离同范文')
    expect(t).toMatch(/第\d+(、\d+)*页/)
    expect(t.indexOf('不符')).toBeLessThan(t.indexOf('通过的'))
    expect(t).toMatch(/没量的\d+项/)
  })
  it('默认不报量出来的数值（规范原话里写了磅的除外）', () => {
    for (const s of [autoDone(), stepAt('verify'), checkDone()]) {
      let t = text(html(s))
      for (const it of s.profile.items) t = t.split(it.say).join('')
      expect(t).not.toMatch(/\d+(\.\d+)? ?磅/)
    }
  })
  it('引擎的提醒收在“排版与导出提醒”里，原话照列', () => {
    const s = autoDone()
    const t = text(html({ ...s, output: { ...s.output!, warnings: ['声明页排到了下边距里'] } }))
    expect(t).toContain('排版与导出提醒1条')
    expect(text(html({ ...s, output: { ...s.output!, warnings: [] } }))).not.toContain('排版与导出提醒')
  })
  it('卡住了：顶上写哪一步、为什么', () => {
    expect(text(html({ ...autoDone(), error: '认结构没做成：subagent limit reached' }))).toContain('认结构没做成')
  })
})

describe('格式清单', () => {
  const s = autoDone()
  const results = resultIndex(s.output!.report)
  const ctx = { state: s, results, numbers: false, located: undefined, pick: () => {}, canPick: () => true }
  it('按部位分八组，组头写通过几项；有不通过的组打开', () => {
    const h = renderToStaticMarkup(<FormatList c={ctx} open={(st) => st.fail > 0} />)
    const fail = s.output!.report!.items.find((r) => r.status === 'fail')!
    expect(text(h)).toContain('页面和正文')
    expect(text(h)).toMatch(/项不通过/)
    expect(h).toContain(`data-nlfm-item="${fail.id}"`)
  })
  it('一条：规范说法、出处、状态；看数值时多一行量得多少', () => {
    const it = item(s, 'gap.h1-h2')
    const off = renderToStaticMarkup(<Row item={it} r={results.get(it.id)} numbers={false} selected={false} onPick={() => {}} />)
    const on = renderToStaticMarkup(<Row item={it} r={results.get(it.id)} numbers selected onPick={() => {}} />)
    expect(text(off)).toContain('章标题与紧跟的节标题的距离同范文')
    expect(text(off)).toContain('照范文')
    expect(text(off)).toContain('通过')
    expect(text(off)).not.toContain('量得')
    expect(text(on)).toContain(numbersLine(it, results.get(it.id)))
    expect(text(on)).toMatch(/量得\d+\.\d磅，要求\d+\.\d磅/)
    expect(on).toContain('aria-pressed="true"')
    expect(renderToStaticMarkup(<Row item={it} r={undefined} numbers={false} selected={false} />)).not.toContain('<button')
  })
  it('规范和范文不一致的说明里，括号里的数值收起来，看数值时才有', () => {
    const it = item(s, 'body.pitch')
    const hasNum = /\d+(\.\d+)? ?磅/.test(sourceNote(it))
    if (!hasNum) return
    expect(text(renderToStaticMarkup(<Row item={it} r={results.get(it.id)} numbers={false} selected={false} />))).not.toMatch(/（[^）]*\d[^）]*磅[^）]*）/)
  })
})

function sourceNote(it: ReturnType<typeof item>): string {
  return it.source.kind === 'sample' && it.source.overrides ? it.source.overrides.why : ''
}

describe('要你定的事', () => {
  const asks = [
    { id: 'a', title: '定了的事', detail: '说明', options: [{ id: 'x', label: '选项一' }, { id: 'y', label: '选项二' }], chosen: 'y' },
    { id: 'b', title: '没定的事', detail: '说明', options: [{ id: 'x', label: '推荐做法' }, { id: 'y', label: '另一种' }] },
  ]
  it('没定的在前，有标题、说明、选项；定了的写你选了什么，可以重新选', () => {
    const t = text(renderToStaticMarkup(<Asks asks={asks} c={{ pick: () => {}, canPick: () => false, actions: { answer: () => {} } }} />))
    expect(t.indexOf('没定的事')).toBeLessThan(t.indexOf('定了的事'))
    expect(t).toContain('等你定')
    expect(t).toContain('推荐做法')
    expect(t).toContain('已定')
    expect(t).toContain('你选了： 选项二')
    expect(t).toContain('重新选')
  })
  it('写清点了以后怎么告诉排版员：能替你发就替你发，发不了请你在对话里说一声', () => {
    const auto = text(renderToStaticMarkup(<Asks asks={asks} c={{ pick: () => {}, canPick: () => false, actions: { answer: () => {}, relay: 'auto' } }} />))
    const manual = text(renderToStaticMarkup(<Asks asks={asks} c={{ pick: () => {}, canPick: () => false, actions: { answer: () => {}, relay: 'manual' } }} />))
    expect(auto).toContain('面板会替你在对话里告诉排版员')
    expect(manual).toContain('在对话里跟排版员说一声')
  })
})

describe('进度墙', () => {
  it('第一轮跳过；第二轮写几段、用时；验收一轮是进度', () => {
    const t = text(renderToStaticMarkup(<RoundsWall rounds={autoDone().rounds} />))
    expect(t).toMatch(/第一轮 拆格式 跳过/)
    expect(t).toMatch(/第二轮 排内容 8\/8/)
    expect(t).toMatch(/第三轮 验收 \d+\/\d+项/)
  })
})

describe('新会话页的入口', () => {
  it('三张卡片：做什么、适合谁，选中的标“已选”，写明开始后锁定', () => {
    const h = renderToStaticMarkup(<Doors current="step" busy={false} error="" onPick={() => {}} />)
    const t = text(h)
    for (const w of Object.values(MODE_WHO)) expect(t).toContain(w)
    expect(h.match(/data-nlfm-mode=/g)).toHaveLength(3)
    expect(h).toMatch(/data-nlfm-mode="step" aria-pressed="true"/)
    expect(t).toContain('已选')
    expect(t).toContain('换功能请新建会话')
    expect(t).toContain('一步步来：只在三段之间停下来给你看')
  })
  it('有会话时chip的位置不画东西；没有会话时提示先选工作区', () => {
    expect(renderToStaticMarkup(<HeroSeat sessionId="s" />)).toBe('')
    expect(renderToStaticMarkup(<HeroSeat />)).toContain('先选工作区')
  })
})

describe('交件区：两个位置', () => {
  const noop: IntakeHandlers = { add() {}, remove() {}, setKind() {}, setProfile() {}, start() {} }
  const schools = [
    { id: 'demo-master', name: '示例大学硕士学位论文' },
    { id: 'zju-graduate', name: '浙江大学研究生学位论文' },
    { id: 'zju-undergraduate', name: '浙江大学本科生毕业论文（设计）' },
  ]
  const view = (mode: 'auto' | 'step' | 'check', draft: Draft, extra: Partial<Parameters<typeof IntakeView>[0]> = {}) =>
    renderToStaticMarkup(<IntakeView mode={mode} draft={draft} profiles={schools} errors={{}} on={noop} {...extra} />)
  it('只帮我查：“要查的论文”写明支持PDF或Word，“格式要求”标三选一且支持html；不默认选学校', () => {
    const h = view('check', {})
    const t = text(h)
    expect(t).toContain('要查的论文')
    expect(t).toContain('PDF或Word')
    expect(t).toContain('格式要求')
    expect(t).toContain('三选一')
    expect(t).toContain('html')
    expect(h.match(/data-nlfm-slot=/g)).toHaveLength(2)
    expect(h).toMatch(/accept="\.pdf,\.docx,\.doc"/)
    for (const p of schools) expect(t).toContain(p.name)
    expect(h).not.toContain('aria-checked="true"')
    expect(h).toMatch(/data-nlfm-start=""[^>]*disabled|disabled=""[^>]*data-nlfm-start/)
    expect(t).toContain('开始检查')
    expect(t).toContain('还差要查的论文')
  })
  it('交了论文、选了学校：显示文件名，能换能删，可以开始，说清按什么查', () => {
    const h = view('check', { paper: { name: 'off.pdf', bytes: 1662806 }, profile: 'zju-graduate' })
    const t = text(h)
    expect(t).toContain('off.pdf')
    expect(t).toContain('1.6MB')
    expect(h).toContain('换掉《off.pdf》')
    expect(h).toContain('删掉《off.pdf》')
    expect(h).toContain('aria-checked="true" data-nlfm-profile="zju-graduate"')
    expect(h).not.toMatch(/data-nlfm-start=""[^>]*disabled|disabled=""[^>]*data-nlfm-start/)
    expect(t).toContain('查《off.pdf》，格式按内置的「浙江大学研究生学位论文」')
  })
  it('同一学校的内置格式都列出，且没有默认选中', () => {
    const h = view('auto', { paper: { name: 'thesis.docx', bytes: 1 } })
    expect(h).toContain('data-nlfm-profile="zju-graduate"')
    expect(h).toContain('data-nlfm-profile="zju-undergraduate"')
    expect(h).not.toMatch(/data-nlfm-profile="zju-(?:graduate|undergraduate)"[^>]*aria-checked="true"/)
  })
  it('同时交了规范、模板、范文：三份同时显示、各标角色、各自可删；学校不用再选', () => {
    const h = view('auto', {
      paper: { name: 'thesis.docx', bytes: 1 },
      spec: { name: '1.编写规范.docx', bytes: 4000 },
      template: { name: '2.基本格式.docx', bytes: 8000 },
      sample: { name: 'good.pdf', bytes: 1 },
    })
    const t = text(h)
    expect(h).toContain('data-nlfm-picked="spec"')
    expect(h).toContain('data-nlfm-picked="template"')
    expect(h).toContain('data-nlfm-picked="sample"')
    expect(h).toContain('删掉《1.编写规范.docx》')
    expect(h).toContain('删掉《2.基本格式.docx》')
    expect(h).toContain('删掉《good.pdf》')
    expect(h).not.toContain('data-nlfm-schools')
    expect(t).toContain('格式按学校规范《1.编写规范.docx》、格式模板《2.基本格式.docx》和范文《good.pdf》')
    const two = view('check', { paper: { name: 'off.pdf', bytes: 10 }, spec: { name: '规范.pdf', bytes: 20 }, sample: { name: 'good.pdf', bytes: 30 } })
    expect(two).toContain('aria-label="《good.pdf》是"')
    expect(two).toContain('aria-label="《规范.pdf》是"')
  })
  it('交错了：位置下面红字说清楚', () => {
    const t = text(view('check', {}, { errors: { paper: '旧版Word（.doc）读不了' } }))
    expect(t).toContain('旧版Word')
  })
  it('一键排完和一步步来用同一个组件：论文位置收docx、doc和md，格式位置支持输入学校/期刊名让排版员搜索确认', () => {
    for (const m of ['auto', 'step'] as const) {
      const h = view(m, {})
      expect(text(h)).toContain('论文')
      expect(h).toMatch(/accept="\.docx,\.doc,\.md,\.markdown"/)
      expect(h).toContain('data-nlfm-search-input=""')
    }
    const withSearch = view('auto', { paper: { name: 'legacy.doc', bytes: 2048 }, searchQuery: '示例理工大学硕士论文' })
    expect(text(withSearch)).toContain('先搜索「示例理工大学硕士论文」官方规范给你确认')
    expect(withSearch).not.toMatch(/disabled=""[^>]*data-nlfm-start/)
    expect(text(view('auto', {}))).toContain('开始排')
  })
  it('内置格式还没取到、取不到时说清楚', () => {
    expect(text(renderToStaticMarkup(<IntakeView mode="check" draft={{}} profiles={undefined} errors={{}} on={noop} />))).toContain('正在读内置格式')
    expect(text(renderToStaticMarkup(<IntakeView mode="check" draft={{}} profiles={undefined} profilesError="HTTP 500" errors={{}} on={noop} />))).toContain('内置格式没取到')
  })
})

describe('清单里同一部位只有一个小标题', () => {
  it('档案里穿插的部位归拢到一起', () => {
    const s = checkDone()
    const ctx = { state: s, results: resultIndex(s.output!.report), numbers: false, located: undefined, pick: () => {}, canPick: () => false }
    const h = renderToStaticMarkup(<FormatList c={ctx} only="unmeasured" flat />)
    const heads = [...h.matchAll(/<p class="[^"]*partHead[^"]*">([^<]+)<\/p>/g)].map((m) => m[1])
    expect(heads.length).toBeGreaterThan(3)
    expect(new Set(heads).size).toBe(heads.length)
  })
})

describe('排完要你过一眼的四样（浙大研究生档案）', () => {
  const s = autoZju()
  const h = html(s)
  const t = text(h)
  it('封面栏目：每栏一个框，认出来的描虚线并写原稿上的字，空着的写“没找到，可以填”', () => {
    expect(h).toContain('data-nlfm-cover="form"')
    expect(t).toMatch(/封面上的\d+栏/)
    expect(t).toContain('申请人姓名')
    expect(h).toMatch(/data-nlfm-cover-field="author"[^>]*data-from="paper"/)
    expect(h).toMatch(/class="[^"]*guess[^"]*"[^>]*data-nlfm-cover-field="author"|data-nlfm-cover-field="author"[^>]*class="[^"]*guess/)
    expect(t).toContain('原稿上：作者姓名：示例作者')
    expect(h).toMatch(/placeholder="没找到，可以填"[^>]*data-nlfm-cover-field="studentId"/)
    expect(h).toContain('placeholder="空着时印“10335”"')
    expect(t).toMatch(/题名页、英文题名页上的\d+栏/)
    expect(h).toMatch(/disabled=""[^>]*data-nlfm-cover-send|data-nlfm-cover-send=""[^>]*disabled/)
    expect(t).toContain('也可以先空着')
  })
  it('要你看的事：哪一页、哪一栏、怎么了，标题能点（翻到那一页）；数值收起', () => {
    expect(h).toContain('data-nlfm-review="1"')
    expect(t).toContain('要你看的事1件')
    expect(t).toContain('第1页')
    expect(h).toMatch(/<button type="button" title="翻到这一页">封面「英文论文题目」一栏<\/button>/)
    expect(t).toContain('值折成 3 行')
    expect(t).not.toContain('超出')
    expect(t).toMatch(/1处要你看/)
  })
  it('没照排的原稿内容：默认收起，组头说块数和原因的概括', () => {
    expect(h).toMatch(/<details class="[^"]*leftOut[^"]*"[^>]*data-nlfm-leftout="19"/)
    expect(h).not.toMatch(/<details[^>]*open=""[^>]*data-nlfm-leftout/)
    expect(t).toContain('原稿里有19块没有照排')
    expect(t).toContain('封面11块、声明8块：封面和声明按学校模板重新生成')
    expect(t).not.toContain('示例大学')
  })
  it('原稿里没读进来的：N为0时不出现；有的话写几处、是什么，展开看在哪', () => {
    expect(h).not.toContain('data-nlfm-missed')
    const m = html({ ...s, paper: { ...s.paper, missed: [{ where: '第二章，「如图2所示」这一段后面', what: 'Word画的图形（形状、组合图或画布），没有图片也没有文字' }, { where: '第三章的一张表格第2行第1格', what: '表格单元格里有图片（image3.png）' }] } })
    expect(m).toContain('data-nlfm-missed="2"')
    expect(text(m)).toContain('原稿里有2处没读进来')
    expect(text(m)).toContain('Word画的图形、表格单元格里有图片')
    expect(text(m)).toContain('看是哪2处')
  })
  it('四样的先后：要你定的事、要你看的事、封面、没照排的；界面上没有程序里的词', () => {
    expect(t.indexOf('等你定')).toBeLessThan(t.indexOf('要你看的事1件'))
    expect(t.indexOf('要你看的事1件')).toBeLessThan(t.indexOf('封面上的'))
    expect(t.indexOf('封面上的')).toBeLessThan(t.indexOf('原稿里有19块没有照排'))
    expect(t).not.toMatch(/leftOut|metaFrom|Doc\.meta|\bmeta\b|\breview\b/)
  })
  it('一步步来用同一套：排版验收以后清单上面也有这四样', () => {
    const st = text(html({ ...s, mode: 'step', step: 'verify' }))
    expect(st).toContain('要你看的事1件')
    expect(st).toContain('原稿里有19块没有照排')
    expect(st).toContain('申请人姓名')
  })
  it('成品里少了内容的：组头标红“其中几块成品里没有”', () => {
    const lost = { ...s, output: { ...s.output!, leftOut: [...s.output!.leftOut!, { id: 'b99', section: '第二章 文献综述', text: '某个四级标题', why: '这一级标题这一版还排不了，成品PDF里没有（Word里有）', lost: true }] } }
    const lt = text(html(lost))
    expect(lt).toContain('原稿里有20块没有照排')
    expect(lt).toContain('其中1块成品里没有')
  })
})
