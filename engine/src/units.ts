// 长度和字号的换算。引擎内部一律用 pt（1/72 英寸）。

/** 字号名 → pt（SPEC 3.3）。 */
export const SIZE_NAMES: Readonly<Record<string, number>> = {
  初号: 42,
  小初: 36,
  一号: 26,
  小一: 24,
  二号: 22,
  小二: 18,
  三号: 16,
  小三: 15,
  四号: 14,
  小四: 12,
  五号: 10.5,
  小五: 9,
  六号: 7.5,
  小六: 6.5,
}

const DIGIT: Record<string, string> = { '1': '一', '2': '二', '3': '三', '4': '四', '5': '五', '6': '六' }

/**
 * 规范里的字号写法很多：“小3号”“小三号”“四号”“4号”“小四”。统一成表里的键，认不出返回 undefined。
 */
export function normalizeSizeName(raw: string): string | undefined {
  let s = raw.replace(/\s+/g, '').replace(/字$/, '')
  s = s.replace(/[1-6]/g, (d) => DIGIT[d] ?? d)
  if (s === '初号' || s === '小初') return s
  const m = /^(小?)([一二三四五六])号?$/.exec(s)
  if (!m) return undefined
  const key = `${m[1]}${m[2]}${m[1] ? '' : '号'}`
  return key in SIZE_NAMES ? key : undefined
}

/** 字号名或磅值 → pt。 */
export function sizeNamePt(raw: string): number | undefined {
  const key = normalizeSizeName(raw)
  return key === undefined ? undefined : SIZE_NAMES[key]
}

export const LENGTH_UNITS = ['磅', '厘米', '毫米', '英寸'] as const
export type LengthUnit = (typeof LENGTH_UNITS)[number]

const PER_PT: Record<LengthUnit, number> = { 磅: 1, 厘米: 72 / 2.54, 毫米: 72 / 25.4, 英寸: 72 }

export function isLengthUnit(u: string): u is LengthUnit {
  return (LENGTH_UNITS as readonly string[]).includes(u)
}

/** 排版时 CSS 的 px / pt：页面放大 10 倍排，1px 当 0.1pt（SPEC 3.2）。render/css.ts 的 U 就是它；放在这里，块渲染器取它不用引 css.ts（免得循环引用）。 */
export const CSS_PX_PER_PT = 10

/** 长度 → pt。 */
export function toPt(value: number, unit: LengthUnit): number {
  return value * PER_PT[unit]
}

/** pt → 厘米，保留两位（给“说法”用，如 90 磅 → 3.17 厘米）。 */
export function ptToCm(pt: number): number {
  return Math.floor((pt / PER_PT.厘米) * 100 + 1e-9) / 100
}

/** 纸张尺寸（pt，宽 × 高）。 */
export const PAPER: Readonly<Record<string, { width: number; height: number }>> = {
  A4: { width: (210 * 72) / 25.4, height: (297 * 72) / 25.4 },
  A3: { width: (297 * 72) / 25.4, height: (420 * 72) / 25.4 },
  B5: { width: (176 * 72) / 25.4, height: (250 * 72) / 25.4 },
  Letter: { width: 612, height: 792 },
}
