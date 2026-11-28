import { describe, expect, it } from 'vitest'
import { BUILTIN_PROFILES, type FormatItem, type Profile } from '../src/index.ts'
import { continuedCaption } from '../src/render/blocks/table.ts'
import { presence, presentOn } from '../src/render/page/style.ts'

describe('h1-r5 模拟真人验收回归（引擎层）', () => {
  it('G-03: continuedCaption 收到规范示例字面量“表1-1（续）”时替换为当前表的真实编号，不张冠李戴', () => {
    expect(continuedCaption('表1-1（续）', '表3-2 样本分馆效率均值')).toBe('表3-2（续）')
    expect(continuedCaption('续表 1.1', '表 2.4 各组对比')).toBe('续表 2.4')
    expect(continuedCaption('（续）', '表 3.2 样本分馆')).toBe('表 3.2（续）')
    expect(continuedCaption('{label}（续）', '表3-2 样本分馆效率均值')).toBe('表3-2（续）')
    expect(continuedCaption('{caption}（续）', '表3-2 样本分馆效率均值')).toBe('表3-2 样本分馆效率均值（续）')
  })

  it('G-04: 页眉起始规则 value="正文"（从正文开始至最后一页）覆盖正文及参考文献、致谢、附录，不漏排后置页眉', () => {
    const profile: Profile = {
      ...structuredClone(BUILTIN_PROFILES['generic-cn']!),
      items: [
        ...structuredClone(BUILTIN_PROFILES['generic-cn']!).items,
        {
          id: 'header.start.test',
          part: '页眉',
          prop: '起始规则',
          say: '从正文开始至最后一页均编写页眉',
          value: '正文',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '1', quote: '从正文开始至最后一页均编写页眉' } },
        } as FormatItem,
      ],
    }
    const p = presence(profile, '页眉')
    expect(presentOn(p, 'front', 'abstract-zh')).toBe(false)
    expect(presentOn(p, 'front', 'toc')).toBe(false)
    expect(presentOn(p, 'main', 'chapter')).toBe(true)
    expect(presentOn(p, 'main', 'references')).toBe(true)
    expect(presentOn(p, 'main', 'acknowledgements')).toBe(true)
    expect(presentOn(p, 'main', 'appendix')).toBe(true)
  })
})
