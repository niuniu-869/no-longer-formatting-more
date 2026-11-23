// 交件区的规则（src/intake.ts、client/Intake.tsx 的纯函数）：哪个位置收什么、多文件并存不覆盖、同文件拦截、什么时候能开始、发什么话、宿主怎么校验。
import { describe, expect, it } from 'vitest'
import { addFormat, addPaper, flipKind } from '../src/client/Intake.tsx'
import { duplicateIntakeProblem, formatPhrase, formatProblem, guessFormatKind, missingFor, paperProblem, parseIntake, startText } from '../src/intake.ts'

const f = (name: string, bytes = 100, sha256?: string) => ({ name, bytes, ...(sha256 ? { sha256 } : {}) })
const file = (name: string, id = `sha256:${'a'.repeat(64)}`, bytes = 100) => ({ attachmentId: id, name, bytes })
const schools = new Map([
  ['demo-master', '示例大学硕士学位论文'],
  ['zju-graduate', '浙江大学研究生学位论文'],
  ['zju-undergraduate', '浙江大学本科生毕业论文（设计）'],
])

describe('论文位置', () => {
  it('只帮我查收PDF、docx和doc；别的格式说清楚', () => {
    expect(paperProblem('check', '论文.pdf')).toBe('')
    expect(paperProblem('check', '论文.PDF')).toBe('')
    expect(paperProblem('check', '论文.docx')).toBe('')
    expect(paperProblem('check', '论文.doc')).toBe('')
    expect(paperProblem('check', '论文.txt')).not.toBe('')
  })
  it('排版收docx、doc和Markdown；交了PDF的说清楚要原稿', () => {
    for (const m of ['auto', 'step'] as const) {
      expect(paperProblem(m, 'a.docx')).toBe('')
      expect(paperProblem(m, 'a.doc')).toBe('')
      expect(paperProblem(m, 'a.md')).toBe('')
      expect(paperProblem(m, 'a.pdf')).toMatch(/原稿/)
      expect(paperProblem(m, 'a.xlsx')).toMatch(/docx/)
    }
  })
  it('放进去：类型不对不收、留着原来的；一次给几份只用第一份', () => {
    const d = addPaper('check', {}, [f('好.pdf')]).draft
    expect(d.paper?.name).toBe('好.pdf')
    const bad = addPaper('check', d, [f('错.png')])
    expect(bad.draft.paper?.name).toBe('好.pdf')
    expect(bad.error).toMatch(/PDF或Word/)
    expect(addPaper('check', {}, [f('a.pdf', 100), f('b.pdf', 200)]).error).toMatch(/只收一份/)
  })
})

describe('格式要求位置（支持规范+模板+范文并存，含.doc，不静默覆盖）', () => {
  it('收docx、doc、pdf、txt、md、html；别的说清楚', () => {
    for (const n of ['规范.docx', '老规范.doc', '规范.pdf', 'spec.txt', 'spec.md', 'spec.html']) expect(formatProblem(n)).toBe('')
    expect(formatProblem('a.png')).not.toBe('')
    expect(formatProblem('a.xlsx')).toMatch(/docx/)
  })
  it('猜是规范、模板还是范文（含.doc）', () => {
    expect(guessFormatKind('demo-format-spec.txt')).toBe('spec')
    expect(guessFormatKind('附件10.学位论文格式规范.pdf')).toBe('spec')
    expect(guessFormatKind('师兄的论文.pdf')).toBe('sample')
    expect(guessFormatKind('研究生论文模板.docx')).toBe('template')
    expect(guessFormatKind('老版论文模板.doc')).toBe('template')
    expect(guessFormatKind('往届优秀范文.doc')).toBe('sample')
  })
  it('多份规范/模板/范文同时保留，各自可删，点“换”才替换对应位置', () => {
    let r = addFormat({ profile: 'demo-master' }, [f('1.编写规范.docx', 101)])
    expect(r.draft).toEqual({ spec: f('1.编写规范.docx', 101) })
    // 再传第二份基本格式 docx：放进 template，绝不盖掉第一份规范
    r = addFormat(r.draft, [f('2.基本格式.docx', 202)])
    expect(r.draft.spec?.name).toBe('1.编写规范.docx')
    expect(r.draft.template?.name).toBe('2.基本格式.docx')
    // 再传一篇范文 PDF：三份同时都在
    r = addFormat(r.draft, [f('3.范文.pdf', 303)])
    expect(r.draft.spec?.name).toBe('1.编写规范.docx')
    expect(r.draft.template?.name).toBe('2.基本格式.docx')
    expect(r.draft.sample?.name).toBe('3.范文.pdf')
    // 点范文右侧的“换”：只换范文，不动规范和模板
    r = addFormat(r.draft, [f('另一篇.pdf', 404)], 'sample')
    expect(r.draft.sample?.name).toBe('另一篇.pdf')
    expect(r.draft.spec?.name).toBe('1.编写规范.docx')
    expect(r.draft.template?.name).toBe('2.基本格式.docx')
    // 两份 PDF 一起拖进来：一份规范一份范文
    const two = addFormat({}, [f('a.pdf', 10), f('b.pdf', 20)]).draft
    expect(two.sample?.name).toBe('a.pdf')
    expect(two.spec?.name).toBe('b.pdf')
    // 收不了的说清楚，收得了的照收
    const mixed = addFormat({}, [f('x.png', 10), f('s.md', 20)])
    expect(mixed.draft.spec?.name).toBe('s.md')
    expect(mixed.error).toMatch(/x\.png/)
  })
  it('PDF在规范和范文之间换：另一种是PDF就对调，是docx就换不了', () => {
    expect(flipKind({ sample: f('a.pdf') }, 'sample', 'spec')).toEqual({ spec: f('a.pdf') })
    expect(flipKind({ sample: f('a.pdf', 10), spec: f('b.pdf', 20) }, 'sample', 'spec')).toEqual({ spec: f('a.pdf', 10), sample: f('b.pdf', 20) })
    const d = { sample: f('a.pdf', 10), spec: f('b.docx', 20) }
    expect(flipKind(d, 'sample', 'spec')).toBe(d)
    const s = { spec: f('b.docx', 20) }
    expect(flipKind(s, 'spec', 'sample')).toBe(s)
  })
  it('论文与格式要求传同一个文件时在界面当场拦下（含改名但内容哈希相同）', () => {
    const withPaper = addPaper('auto', {}, [f('thesis.docx', 512, 'sha-same')]).draft
    const badFmt = addFormat(withPaper, [f('thesis.docx', 512, 'sha-same')])
    expect(badFmt.draft.spec).toBeUndefined()
    expect(badFmt.error).toMatch(/论文/)
    // 改名后字节不同但 sha256 一样：duplicateIntakeProblem 与 missingFor 同样拦截
    const renamed = { paper: f('thesis.docx', 512, 'sha-same'), spec: f('renamed-spec.docx', 512, 'sha-same') }
    expect(duplicateIntakeProblem(renamed)).toMatch(/同一个文件/)
    expect(missingFor('auto', renamed)).toMatch(/同一个文件/)
  })
})

describe('什么时候能开始', () => {
  it('论文交了且类型对，格式文件给了、选了学校或填了搜索词', () => {
    expect(missingFor('check', {})).toMatch(/还差要查的论文/)
    expect(missingFor('check', { paper: f('a.pdf') })).toMatch(/还差格式/)
    expect(missingFor('check', { paper: f('a.pdf'), profile: 'zju-graduate' })).toBe('')
    expect(missingFor('check', { paper: f('a.pdf', 10), spec: f('s.txt', 20) })).toBe('')
    expect(missingFor('check', { paper: f('a.pdf', 10), template: f('t.doc', 20) })).toBe('')
    expect(missingFor('check', { paper: f('a.pdf', 10), sample: f('s.pdf', 20) })).toBe('')
    expect(missingFor('check', { paper: f('a.png'), profile: 'x' })).toMatch(/类型不对/)
    expect(missingFor('check', { paper: f('a.doc'), profile: 'x' })).toBe('')
    expect(missingFor('auto', { paper: f('a.doc'), profile: 'x' })).toBe('')
    expect(missingFor('auto', { paper: f('a.doc'), searchQuery: '示例理工大学硕士论文' })).toBe('')
    expect(missingFor('auto', { paper: f('a.doc'), searchQuery: '单' })).toMatch(/至少写2个字/)
  })
})

describe('替用户发的话', () => {
  it('说清哪个文件是干什么的、格式按什么（含让排版员先搜索确认）', () => {
    expect(startText('check', { paper: f('off.pdf'), profile: 'demo-master', profileName: '示例大学硕士学位论文' })).toBe('开始检查。要查的论文是《off.pdf》，格式按内置的「示例大学硕士学位论文」。')
    expect(startText('check', { paper: f('off.pdf'), spec: f('规范.txt'), sample: f('good.pdf') })).toBe('开始检查。要查的论文是《off.pdf》，格式按学校规范《规范.txt》和范文《good.pdf》。')
    expect(startText('auto', { paper: f('a.doc'), spec: f('规范.doc'), template: f('模板.docx'), sample: f('good.pdf') })).toContain('学校规范《规范.doc》、格式模板《模板.docx》和范文《good.pdf》')
    expect(startText('auto', { paper: f('a.docx'), sample: f('good.pdf') })).toContain('格式按范文《good.pdf》')
    expect(startText('auto', { paper: f('a.doc'), searchQuery: '示例理工大学硕士学位论文' })).toContain('请先帮我搜索「示例理工大学硕士学位论文」的官方格式规范，列出规范来源和主要要求给我确认')
    expect(formatPhrase({ searchQuery: '示例理工大学' })).toContain('先搜索「示例理工大学」官方规范给你确认')
    expect(formatPhrase({})).toBe('')
  })
})

describe('宿主收交件记录', () => {
  it('形状、类型、学校或搜索词都对才收；支持.doc与规范+模板+范文', () => {
    const ok = parseIntake('check', { paper: file('off.pdf'), profile: 'zju-graduate' }, schools, 7)
    expect(ok).toEqual({ intake: { paper: file('off.pdf'), profile: 'zju-graduate', profileName: '浙江大学研究生学位论文', at: 7 } })
    const docSearch = parseIntake('auto', { paper: file('legacy.doc'), searchQuery: ' 示例理工大学硕士学位论文 ' }, schools, 9)
    expect(docSearch).toEqual({ intake: { paper: file('legacy.doc'), searchQuery: '示例理工大学硕士学位论文', at: 9 } })
    const allThree = parseIntake(
      'auto',
      { paper: file('t.doc'), spec: file('s.doc', 'b'.repeat(64)), template: file('m.docx', 'd'.repeat(64)), sample: file('g.pdf', 'c'.repeat(64)), profile: 'demo-master' },
      schools,
      7,
    )
    expect('intake' in allThree && allThree.intake).toEqual({
      paper: file('t.doc'),
      spec: file('s.doc', 'b'.repeat(64)),
      template: file('m.docx', 'd'.repeat(64)),
      sample: file('g.pdf', 'c'.repeat(64)),
      at: 7,
    })
    expect(parseIntake('check', { paper: file('off.pdf'), profile: 'zju-undergraduate' }, schools, 7)).toMatchObject({ intake: { profile: 'zju-undergraduate', profileName: '浙江大学本科生毕业论文（设计）' } })
  })
  it('交错了或传了同一个文件都说清楚', () => {
    expect(parseIntake('check', { paper: file('a.png'), profile: 'demo-master' }, schools)).toMatchObject({ error: expect.stringMatching(/PDF或Word/) })
    expect(parseIntake('check', { paper: file('a.pdf') }, schools)).toMatchObject({ error: expect.stringMatching(/格式要求没给/) })
    expect(parseIntake('check', { paper: file('a.pdf'), profile: 'generic-cn' }, schools)).toMatchObject({ error: expect.stringMatching(/没有叫generic-cn/) })
    expect(parseIntake('check', { paper: file('a.pdf'), sample: file('s.docx', 'e'.repeat(64)) }, schools)).toMatchObject({ error: expect.stringMatching(/范文要是PDF/) })
    expect(parseIntake('auto', { paper: file('a.docx', 'same1234'), spec: file('spec.docx', 'same1234') }, schools)).toMatchObject({ error: expect.stringMatching(/同一个文件/) })
    expect(parseIntake('auto', { paper: file('a.docx', 'same1234'), template: file('tpl.docx', 'same1234') }, schools)).toMatchObject({ error: expect.stringMatching(/同一个文件/) })
    expect(parseIntake('check', { paper: { attachmentId: '../x', name: 'a.pdf', bytes: 1 }, profile: 'demo-master' }, schools)).toMatchObject({ error: expect.any(String) })
    expect(parseIntake('auto', { paper: file('a.pdf'), profile: 'demo-master' }, schools)).toMatchObject({ error: expect.stringMatching(/原稿/) })
  })
})
