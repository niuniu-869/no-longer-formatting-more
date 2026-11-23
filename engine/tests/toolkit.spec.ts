import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { components } from '../src/components.ts'
import { docxFormat } from '../src/docx-format.ts'
import { parsePageList } from '../src/pages.ts'
import { validateProfile } from '../src/profile.ts'
import { zjuGraduate } from '../src/profiles/index.ts'

describe('agent toolkit', () => {
  it('解析 Word 样例并给出继承来源', () => {
    const file = path.resolve(import.meta.dirname, '../fixtures/sample/sample.docx')
    const r = docxFormat(file, { paras: { start: 1, end: 3 } }) as any
    expect(r.sections.length).toBeGreaterThan(0)
    expect(r.paragraphs).toHaveLength(3)
    expect(r.paragraphs[0]).toHaveProperty('resolved')
    expect(r.tables.length).toBeGreaterThan(0)
  })

  it('页码选择器和组件清单来自源码登记', () => {
    expect(parsePageList('1-3,7,3')).toEqual([1, 2, 3, 7])
    const body = components(zjuGraduate).find((x) => x.part === '正文')!
    expect(body.cssClass).toBe('p-body')
    expect(body.html).toContain('p')
    expect(body.controlledBy.some((x) => x.prop === '字体')).toBe(true)
  })

  it('校验自定义出口的危险内容', () => {
    const base = { ...zjuGraduate, items: zjuGraduate.items.slice(0, 1) }
    expect(validateProfile({ ...base, pages: { cover: '<script>alert(1)</script>' } }).some((x) => x.message.includes('script'))).toBe(true)
    expect(validateProfile({ ...base, pages: { cover: '<img src="https://example.com/x.png">' } }).some((x) => x.message.includes('外部网址'))).toBe(true)
    expect(validateProfile({ ...base, css: '.p-body{color:red}' }).length).toBe(0)
  })
})

