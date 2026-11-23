import { describe, expect, it } from 'vitest'
import { normalizeSizeName, PAPER, ptToCm, SIZE_NAMES, sizeNamePt, toPt } from '../src/units.ts'

describe('字号和长度', () => {
  it('字号表与 SPEC 3.3 一致', () => {
    expect(SIZE_NAMES).toEqual({
      初号: 42, 小初: 36, 一号: 26, 小一: 24, 二号: 22, 小二: 18, 三号: 16, 小三: 15, 四号: 14, 小四: 12, 五号: 10.5, 小五: 9, 六号: 7.5, 小六: 6.5,
    })
  })

  it('规范里的各种写法都认得', () => {
    expect(normalizeSizeName('小3号')).toBe('小三')
    expect(normalizeSizeName('4号')).toBe('四号')
    expect(normalizeSizeName('小四号')).toBe('小四')
    expect(normalizeSizeName('小4')).toBe('小四')
    expect(normalizeSizeName('五号')).toBe('五号')
    expect(normalizeSizeName('初号')).toBe('初号')
    expect(normalizeSizeName('七号')).toBeUndefined()
    expect(normalizeSizeName('12pt')).toBeUndefined()
    expect(sizeNamePt('小3号')).toBe(15)
    expect(sizeNamePt('小五')).toBe(9)
  })

  it('长度换算', () => {
    expect(toPt(2.54, '厘米')).toBeCloseTo(72, 9)
    expect(toPt(25.4, '毫米')).toBeCloseTo(72, 9)
    expect(toPt(1, '英寸')).toBe(72)
    expect(ptToCm(90)).toBe(3.17)
    expect(PAPER.A4!.width).toBeCloseTo(595.2756, 3)
    expect(PAPER.A4!.height).toBeCloseTo(841.8898, 3)
  })
})
