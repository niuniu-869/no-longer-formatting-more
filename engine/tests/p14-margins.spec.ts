// P14：范文实测的左右边距按满行定，几行溢出版心的标点、西文不把边距拉小（A1 盲审：有一所右边距取成 75.4 磅，应为 85.05 磅 = 30 毫米）
import { describe, expect, it } from 'vitest'
import { layoutStats } from '../src/measure/stats.ts'

const seg = (page: number, x0: number, x1: number, baselines = [100, 120]) => ({ page, x0, x1, baselines })

describe('layoutStats 的左右边界', () => {
  it('右界取满行最多的位置，不取最靠右的几行', () => {
    const entries = [
      ...Array.from({ length: 92 }, (_, i) => ({ id: `b${i}`, part: '正文', segments: [seg(1 + (i % 9), 85.04, 510.24 + (i % 2) * 0.05)] })),
      ...[517.9, 519.2, 519.9].map((x1, i) => ({ id: `o${i}`, part: '正文', segments: [seg(2 + i, 85.04, x1)] })),
      ...Array.from({ length: 9 }, (_, i) => ({ id: `s${i}`, part: '正文', segments: [seg(1 + i, 109.04, 300)] })),
    ]
    const s = layoutStats(entries as never, 595.28)
    expect(s.marginRight['正文']).toBeCloseTo(595.28 - 510.24, 1)
    expect(s.marginLeft['正文']).toBeCloseTo(85.04, 2)
  })
  it('只有一块时就是那一块的边界', () => {
    const s = layoutStats([{ id: 'a', part: '正文', segments: [seg(1, 90, 505)] }] as never, 595.28)
    expect(s.marginRight['正文']).toBeCloseTo(90.28, 2)
    expect(s.marginLeft['正文']).toBe(90)
  })
})
