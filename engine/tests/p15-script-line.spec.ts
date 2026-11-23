// P15 回归（第 3 类）：和正文一样大的上标（规范写“上标、五号”，排出来的引用标注和正文同一个字号、基线抬高）
// 认行时并进它跟着的那一行，不单独成一行。以前单独成一行，校准页的文字核对对不上（多出一行“[1]”），排版返工四次都没过。
import { describe, expect, it } from 'vitest'
import { groupLines, type Run } from '../src/measure/index.ts'

const run = (text: string, x0: number, x1: number, baseline: number, size = 12): Run => ({ text, x0, x1, baseline, size, font: 'SimSun' })

describe('和正文一样大的上标并进它跟着的那一行', () => {
  it('“……研究[1]”：上标 [1] 和正文同一个字号、基线高 4 磅，紧挨着正文末字：并成一行，记成上标', () => {
    const lines = groupLines(1, [run('城市绿地布局的研究', 90, 198, 200), run('[1]', 198.5, 216, 196)])
    expect(lines).toHaveLength(1)
    expect(lines[0]!.text.replace(/\s+/g, '')).toBe('城市绿地布局的研究[1]')
    expect(lines[0]!.baseline).toBe(200)
  })

  it('两行正文中间的一行（基线差一个行距）、离得远的同号字、和正文叠在一起的字：都不并', () => {
    // 下一行正文：基线差 20 磅（大于字号的 0.45）
    expect(groupLines(1, [run('第一行正文', 90, 150, 200), run('第二行', 90, 126, 220)])).toHaveLength(2)
    // 同一高度附近、但横向离得远（隔了半个字号以上）的短字：不是上标
    expect(groupLines(1, [run('左边的正文', 90, 150, 200), run('[2]', 400, 418, 196)])).toHaveLength(2)
    // 横向和正文叠在一起（页眉压在正文上之类）：不并
    expect(groupLines(1, [run('一行正文文字', 90, 162, 200), run('[3]', 140, 158, 196)])).toHaveLength(2)
    // 两段都长（超过 12 个字）：谁也不是谁的上标（如分栏排的两段字基线差几磅）
    expect(groupLines(1, [run('这是左边一栏很长的一行正文文字', 90, 270, 200), run('这一段很长不会是上标的文字内容啊', 270.5, 460, 196)])).toHaveLength(2)
  })
})
