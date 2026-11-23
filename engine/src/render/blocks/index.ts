// 块渲染器登记处。加新块（表、图、公式、参考文献……）：在 blocks/ 下新建一个文件，在这里登记，
// 并在 sampleBlocks 里给校准页一个样本（这样它前后的间距也能自动校准）。
// 块自己的结构样式（表格的线、图片、列表的编号……）在 blockCss 里汇总，css.ts 把它接在各部位样式的后面。

import { deflateSync, crc32 } from 'node:zlib'
import type { Block, Inline } from '../../model.ts'
import type { PartName } from '../../profile.ts'
import type { CssParams } from '../css.ts'
import type { BlockRenderer } from '../flow.ts'
import type { LayoutSpec } from '../layout.ts'
import { equation, equationCss } from './equation.ts'
import { figure, figureCss } from './figure.ts'
import { heading } from './heading.ts'
import { keywords } from '../parts/keywords.ts'
import { list, listCss } from './list.ts'
import { paragraph } from './paragraph.ts'
import { ref, refCss } from './ref.ts'
import { table, tableCss } from './table.ts'

export const RENDERERS: Partial<Record<Block['kind'], BlockRenderer>> = {
  heading: heading as BlockRenderer,
  paragraph: paragraph as BlockRenderer,
  table: table as BlockRenderer,
  figure: figure as BlockRenderer,
  list: list as BlockRenderer,
  ref: ref as BlockRenderer,
  keywords: keywords as BlockRenderer,
  equation: equation as BlockRenderer,
}

/** 各种块的结构样式。pt 把 pt 换成 CSS 长度；params 是校准后的参数（表体分隔线的位置要用）。 */
export function blockCss(spec: LayoutSpec, pt: (v: number) => string, params?: CssParams): string {
  return [tableCss(spec, pt, params), figureCss(spec), listCss(spec, pt), refCss(spec), equationCss(spec, pt)].filter(Boolean).join('\n')
}

const BODY_SAMPLE = '排版校准用的正文段落，含 Latin 文字和数字 2026，用来量出基线在行内的位置'
const HEAD_SAMPLE = '校准用的标题 Calibration'
const NOTE_SAMPLE = '资料来源：校准用的资料来源 Source 2026，作者整理。'
const CELL_SAMPLE = '校准用的表格文字 Cell 2026，长一些好折行'
const REF_SAMPLE = 'Kaplan R S, Norton D P. 校准用的参考文献条目，用来量出条目内的行距和悬挂缩进[J]. Review, 2026, 1(1): 1-9.'

const txt = (text: string): Inline[] => [{ t: 'text', text }]

/** 校准页上的公式：y = (a+b)/c，一层分式。 */
const EQ_SAMPLE =
  '<math display="block"><mrow><mi>y</mi><mo>=</mo><mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mi>c</mi></mfrac></mrow></math>'

/** 表体有一条分隔线的校准样本：表头一行，表体两行，第一行下面有分隔线（量线的位置）。 */
export function dividerSample(id: string): Block {
  const row = (a: string, b: string) => [{ content: txt(a) }, { content: txt(b) }]
  return { kind: 'table', id, rows: [row('项目 Item', '说明'), row('分组一 1', '说明 2026'), row('分组二 2', '说明 2027')], headerRows: 1, dividers: [1], notes: [] }
}

/** 校准页上的图片：一张 8×4 像素的灰度图，宽高由样本块给定（pt）。 */
const SAMPLE_IMAGE = (() => {
  const w = 8
  const h = 4
  const raw = Buffer.alloc((w + 1) * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * (w + 1) + 1 + x] = (x * 32 + y * 16) & 0xff
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(td) >>> 0)
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8 // 位深
  ihdr[9] = 0 // 灰度
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
  return `data:image/png;base64,${png.toString('base64')}`
})()

/**
 * 校准页的样本块：给一个部位，造一个属于这个部位的块。long 为真时文字够长、会折成多行（量行距用）。
 * 文字是固定的合成文字，和用户论文无关。表名、资料来源、图名这些组合块里的部位，样本是只有这一部分的表或图
 * （流项的 id 就是给定的 id）。
 */
export function sampleBlock(part: PartName, id: string, long: boolean): Block {
  const level = ({ 一级标题: 1, 二级标题: 2, 三级标题: 3, 四级标题: 4 } as const)[part as '一级标题']
  if (level) {
    const label = ({ 1: '第一章', 2: '1.1', 3: '1.1.1', 4: '1.1.1.1' } as const)[level]
    return { kind: 'heading', id, level, label, content: [{ t: 'text', text: long ? HEAD_SAMPLE.repeat(4) : HEAD_SAMPLE }] }
  }
  const rep = (s: string, n: number) => (long ? s.repeat(n) : s)
  switch (part) {
    case '正文': {
      const text = long ? `${BODY_SAMPLE}。`.repeat(5) : `${BODY_SAMPLE.slice(0, 20)}。`
      return { kind: 'paragraph', id, role: 'body', content: [{ t: 'text', text }, { t: 'cite', text: '[1]' }, { t: 'text', text: '收尾。' }] }
    }
    case '表题':
      return { kind: 'table', id: `${id}-t`, caption: { id, content: txt(rep('表 1.1：校准用的表名 Calibration', 4)) }, rows: [], headerRows: 0, notes: [] }
    case '表内文字': {
      const row = (a: string, b: string) => [{ content: txt(a) }, { content: txt(b) }]
      const body = long ? [1, 2, 3].map((k) => row(`项目 ${k}`, CELL_SAMPLE.repeat(k + 1))) : [row('项目 1', '说明 2026')]
      return { kind: 'table', id, rows: [row('项目 Item', '说明'), ...body], headerRows: 1, notes: [] }
    }
    case '表注':
      return { kind: 'table', id: `${id}-t`, rows: [], headerRows: 0, notes: [{ id, role: 'source', content: txt(rep(NOTE_SAMPLE, 6)) }] }
    case '图':
      return { kind: 'figure', id, image: { src: SAMPLE_IMAGE, width: 200, height: 100 }, notes: [] }
    case '图注':
      return { kind: 'figure', id: `${id}-f`, image: { src: '' }, notes: [{ id, role: 'source', content: txt(rep(NOTE_SAMPLE, 6)) }] }
    case '图题':
      return { kind: 'figure', id: `${id}-f`, image: { src: '' }, caption: { id, content: txt(rep('图 1.1：校准用的图名 Calibration', 4)) }, notes: [] }
    case '参考文献':
      return { kind: 'ref', id, label: '[1]', content: txt(rep(REF_SAMPLE, 3)) }
    case '表格':
      // 表的单位行
      return { kind: 'table', id: `${id}-t`, unit: { id, content: txt(rep('单位：万元 Unit', 12)) }, rows: [], headerRows: 0, notes: [] }
    case '公式':
      // 校准页只量公式块的行距和间距；用文字样本避免浏览器数学字体的抽取差异污染校准。
      return { kind: 'equation', id, math: {}, content: txt('y = (a + b) / c\t(1)') }
  }
  throw new Error(`校准页还没有${part}的样本`)
}
