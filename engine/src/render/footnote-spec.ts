// 脚注的排版规格：从档案的“脚注”各项解出来（layout.ts 在 Doc 有脚注时调用）。排法见 footnote.ts。
//
// 用到的格式项（slot 区分脚注里的几样东西）：
//   脚注/字体、西文字体、字号、行距、对齐、首行缩进       脚注文字
//   脚注/下边距                                       最后一行脚注的基线离纸张上边多远（同“页边距/下边距”的量法）
//   脚注/分隔符                                       序号和文字之间空多宽
//   脚注/编号格式、起始规则                            序号的样子（①、1）；每页、每章还是全文连续编号
//   脚注/字号、位置 slot mark                         正文里的序号：字号，比正文基线高多少
//   脚注/字号、位置 slot num                          脚注前面的序号：字号，比脚注基线高多少
//   脚注/线型；脚注/其他 slot rule；脚注/位置 slot rule  脚注线：粗细；长度；上沿在第一条脚注首行基线之上多远
//   脚注/段前（正文>脚注）                             正文末行基线到第一条脚注首行基线至少多远

import { type Align, ALIGNS, findItem, itemIndentPt, itemPt, itemSizePt, type Profile } from '../profile.ts'

export interface FootSpec {
  cjk: string
  latin?: string
  size: number
  pitch: number
  align: Align
  indent: number
  /** 最后一行脚注的基线到纸张上边，pt。 */
  bottom: number
  /** 序号和文字之间，pt。 */
  labelGap: number
  /** 序号的样子：含“①”的按带圈数字，含“1”的按阿拉伯数字，替换掉那个字。 */
  format: string
  restart: 'page' | 'part' | 'doc'
  /** 正文里的序号。 */
  mark: { size: number; raise: number }
  /** 脚注前面的序号。 */
  num: { size: number; raise: number }
  rule: { thickness: number; length: number; above: number }
  /** 正文末行基线到第一条脚注首行基线的最小距离。 */
  clear: number
}

/** 解脚注规格。缺项记进 need（由 layout.ts 汇总成 ProfileUnusableError）。 */
export function resolveFootnote(profile: Profile, need: <T>(v: T | undefined, what: string) => T): FootSpec {
  const it = (prop: Parameters<typeof findItem>[2], slot?: string) => findItem(profile, '脚注', prop, slot ? { slot } : {})
  const len = (prop: Parameters<typeof findItem>[2], slot: string | undefined, what: string) => {
    const x = it(prop, slot)
    return need(x ? itemPt(x) : undefined, what)
  }
  const sz = (slot: string | undefined, what: string) => {
    const x = it('字号', slot)
    return need(x ? itemSizePt(x) : undefined, what)
  }
  const font = it('字体')?.value
  const latin = it('西文字体')?.value
  const size = sz(undefined, '脚注/字号')
  const align = it('对齐')?.value
  const indent = it('首行缩进')
  const sep = it('分隔符')
  const fmt = it('编号格式')?.value
  const restart = String(it('起始规则')?.value ?? '每页')
  return {
    cjk: need(typeof font === 'string' ? font : undefined, '脚注/字体'),
    ...(typeof latin === 'string' ? { latin } : {}),
    size,
    pitch: len('行距', undefined, '脚注/行距'),
    align: (ALIGNS as readonly unknown[]).includes(align) ? (align as Align) : 'left',
    indent: (indent && size !== undefined ? itemIndentPt(indent, size) : undefined) ?? 0,
    bottom: len('下边距', undefined, '脚注/下边距（最后一行脚注的基线离纸张上边多远）'),
    labelGap: (sep && size !== undefined ? itemIndentPt(sep, size) : undefined) ?? 0,
    format: typeof fmt === 'string' && fmt ? fmt : '①',
    restart: /章|part|chapter/i.test(restart) ? 'part' : /全文|连续|doc|continuous/i.test(restart) ? 'doc' : 'page',
    mark: { size: sz('mark', '脚注/字号 slot mark（正文里序号的字号）'), raise: len('位置', 'mark', '脚注/位置 slot mark（正文里的序号比基线高多少）') },
    num: { size: sz('num', '脚注/字号 slot num（脚注前序号的字号）'), raise: len('位置', 'num', '脚注/位置 slot num（脚注前的序号比基线高多少）') },
    rule: {
      thickness: need(lineWidth(it('线型')), '脚注/线型（脚注线的粗细，磅）'),
      length: len('其他', 'rule', '脚注/其他 slot rule（脚注线的长度）'),
      above: len('位置', 'rule', '脚注/位置 slot rule（脚注线的上沿在第一条脚注首行基线之上多远）'),
    },
    clear: need(
      (() => {
        const x = findItem(profile, '脚注', '段前', { pair: { from: '正文', to: '脚注' } })
        return x ? itemPt(x) : undefined
      })(),
      '脚注/段前 正文>脚注（正文末行基线到第一条脚注首行基线至少多远）',
    ),
  }
}

function lineWidth(x: ReturnType<typeof findItem>): number | undefined {
  return x && typeof x.value === 'number' && x.unit === '磅' ? x.value : undefined
}

const CIRCLED = (n: number) =>
  n <= 20 ? String.fromCodePoint(0x2460 + n - 1) : n <= 35 ? String.fromCodePoint(0x3251 + n - 21) : n <= 50 ? String.fromCodePoint(0x32b1 + n - 36) : `(${n})`

/** 第 n 个序号（1 起）。 */
export function footLabel(format: string, n: number): string {
  if (format.includes('①')) return format.replace('①', CIRCLED(n))
  if (format.includes('1')) return format.replace('1', String(n))
  return `${format}${n}`
}
