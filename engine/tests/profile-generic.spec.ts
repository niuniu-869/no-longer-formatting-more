import { describe, expect, it } from 'vitest'
import { genericCn, resolveLayout, validateProfile } from '../src/index.ts'

describe('generic-cn 通用中文论文档案', () => {
  it('档案本身通过校验，并覆盖排版器的必需部位', () => {
    expect(validateProfile(genericCn)).toEqual([])
    const layout = resolveLayout(genericCn, [
      '正文', '一级标题', '二级标题', '三级标题', '四级标题', '表格', '表题', '表内文字', '表注', '图', '图题', '图注', '公式', '参考文献', '脚注',
    ])
    expect(layout.paper.width).toBeGreaterThan(590)
    expect(layout.styles.get('正文')?.pitch).toBe(18)
    expect(layout.styles.get('四级标题')).toBeTruthy()
    expect(layout.table?.rules).toEqual({ top: 1.5, mid: 0.75, bottom: 1.5 })
    expect(layout.footnote?.rule.thickness).toBe(0.5)
  })

  it('默认项带有语料库或换算依据，且有稳定 id', () => {
    expect(genericCn.id).toBe('generic-cn')
    expect(genericCn.items.length).toBeGreaterThan(100)
    expect(genericCn.items.every((item) => item.source.kind === 'default')).toBe(true)
    expect(new Set(genericCn.items.map((item) => item.id)).size).toBe(genericCn.items.length)
    expect(genericCn.items.some((item) => item.source.kind === 'default' && item.source.why.includes('语料库'))).toBe(true)
    expect(genericCn.items.some((item) => item.source.kind === 'default' && item.source.why.includes('换算'))).toBe(true)
  })
})
