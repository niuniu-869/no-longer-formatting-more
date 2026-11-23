import { describe, expect, it } from 'vitest'
import { type FormatItem, type Profile, validateProfile } from '../src/profile.ts'
import { zjuGraduate } from '../src/profiles/index.ts'
import { testProfile } from './helpers/test-profile.ts'

// 档案校验的规则用随包的浙大研究生档案做底子。基线档案本身的用例在 engine/local-profiles/（不随发布包）。
const withItems = (items: FormatItem[]): Profile => ({ ...zjuGraduate, items })
const messages = (p: unknown) => validateProfile(p).map((x) => `${x.id ?? ''} ${x.message}`)

describe('档案校验', () => {
  const base = zjuGraduate.items
  it('测试档案也过校验', () => {
    expect(validateProfile(testProfile)).toEqual([])
  })

  it('结构不对：取值表外的部位、id 写法', () => {
    const bad = withItems([{ ...base[0]!, part: '章标题' as FormatItem['part'] }, { ...base[1]!, id: 'Bad Id' }])
    const ms = messages(bad)
    expect(ms.some((m) => m.includes('part'))).toBe(true)
    expect(ms.some((m) => m.includes('id 只用小写'))).toBe(true)
  })

  it('id 重复、同一部位同一属性两条；id 加 .front 的是前置部分的值，不算重复', () => {
    const it0 = base.find((x) => x.id === 'body.size')!
    expect(messages(withItems([...base, { ...it0 }]))).toContain('body.size id 重复')
    expect(messages(withItems([...base, { ...it0, id: 'body.size2' }])).join()).toContain('同一部位同一属性写了两条')
    expect(messages(withItems([...base, { ...it0, id: 'body.size.front' }]))).toEqual([])
  })

  it('值和单位对不上', () => {
    const it0 = base.find((x) => x.id === 'body.size')!
    expect(messages(withItems([{ ...it0, value: '七号' }])).join()).toContain('认不出')
    expect(messages(withItems([{ ...it0, value: '小4号' }])).join()).toContain('写成表里的写法')
    const pitch = base.find((x) => x.id === 'body.pitch')!
    expect(messages(withItems([{ ...pitch, value: 1.5, unit: '倍', check: undefined }])).join()).toContain('要是长度')
    const bold = base.find((x) => x.id === 'h1.bold')!
    expect(messages(withItems([{ ...bold, value: '加粗' }])).join()).toContain('true / false')
  })

  it('段前段后要有 pair，部位要一致，同一对只写一次', () => {
    const g = base.find((x) => x.id === 'gap.body-h2')!
    const { pair: _, ...noPair } = g
    expect(messages(withItems([{ ...noPair, check: undefined }])).join()).toContain('要写 pair')
    expect(messages(withItems([{ ...g, part: '正文', check: undefined }])).join()).toContain('part 要等于 pair.to')
    expect(messages(withItems([g, { ...g, id: 'gap.x', prop: '段后', part: '正文' }])).join()).toContain('已经在别的格式项里写过')
    expect(messages(withItems([{ ...g, check: { metric: 'gap', from: '正文', to: '三级标题', target: 52, tol: 0.05 } }])).join()).toContain('from / to 要和 pair 一致')
  })

  it('版心不自洽', () => {
    const items = base.map((x) => (x.id === 'body.lines' ? { ...x, value: 30, check: undefined } : x))
    expect(messages(withItems(items)).join()).toContain('版心不自洽')
  })
})
