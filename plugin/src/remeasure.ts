// 子 agent 量模板报的数，由代码在同一页同一行复量（P14 第 4 项）。
//
// 第三次全跑有 4 所共 160 项是子 agent 量规范文件本身（排好的模板示例）交的，带 ref（文件、页码），
// 代码从没复量过。现在子 agent 用 measure-page 量、ref 写页码和行号，代码用同一个量具在同一页同一行再量一遍：
// 对上了记“对上”；对不上的以代码量的为准（值换成代码量的，记下子 agent 报的），告诉这个部位的子 agent；
// 没写行号、行号不在这一页、或这种属性一行量不出来的，记“没复核”（交付时列进“需要你复核”，不算通过）。

import type { Engine, PageLines } from './engine.ts'
import type { Flat } from './formatting.ts'
import type { Remeasure } from './stages.ts'

/** 字体名归一成族名比（宋体、黑体、楷体、仿宋、Times New Roman、Arial）；认不出的小写、去空白。 */
export function fontCanon(name: string | undefined): string | undefined {
  if (!name) return undefined
  const s = name.toLowerCase().replace(/[\s_-]+/g, '')
  if (/仿宋|fangsong|fang/.test(s)) return '仿宋'
  if (/宋|song|simsun|ming/.test(s)) return '宋体'
  if (/黑|hei|simhei/.test(s)) return '黑体'
  if (/楷|kai/.test(s)) return '楷体'
  if (/timesnewroman|times/.test(s)) return 'Times New Roman'
  if (/arial|helvetica/.test(s)) return 'Arial'
  return s
}

const r2 = (x: number) => Math.round(x * 100) / 100

/**
 * 复量一条子 agent 量规范 PDF 交的项（source sample、refPage、refLine）。对不上时改 f 的 value、unit（以代码量的为准）。
 * pages 是规范 PDF 每页的行（e.extractLines）。
 */
export function remeasureFlat(e: Engine, pages: readonly PageLines[] | undefined, f: Flat): Remeasure {
  try {
    return remeasureOnce(e, pages, f)
  } catch (err) {
    // 量具出错：不改子 agent 报的数，记“没复核”（交付时列进复核），不让拆格式失败
    return { id: f.id, part: f.part, prop: f.prop, ref: `${f.refFile ?? '规范'} 第 ${f.refPage ?? '?'} 页`, agent: `${f.value}`, status: 'unverified', why: `复量出错：${(err instanceof Error ? err.message : String(err)).split('\n').map((x) => x.trim()).filter(Boolean).join('；').slice(0, 300)}` }
  }
}

function remeasureOnce(e: Engine, pages: readonly PageLines[] | undefined, f: Flat): Remeasure {
  const ref = `${f.refFile ?? '规范'} 第 ${f.refPage ?? '?'} 页${f.refLine ? `第 ${f.refLine} 行` : ''}`
  const base = { id: f.id, part: f.part, prop: f.prop, ref, agent: `${f.value}${f.unit && f.unit !== '无' ? ` ${f.unit}` : ''}` }
  const no = (why: string): Remeasure => ({ ...base, status: 'unverified', why })
  if (!pages) return no('规范不是 PDF，代码没法按页复量')
  const page = Number(f.refPage)
  const n = Number(f.refLine)
  if (!Number.isInteger(n) || n < 1) return no('没写行号')
  if (!pages.some((p) => p.page === page)) return no(`规范没有第 ${page} 页`)
  const m = e.measurePage(pages as PageLines[], page)
  const line = m.lines.find((l) => l.n === n)
  if (!line) return no(`第 ${page} 页没有第 ${n} 行（这一页共 ${m.lines.length} 行）`)
  const set = (value: string, unit: string, code: string, ok: boolean): Remeasure => {
    if (ok) return { ...base, code, status: 'match' }
    f.measured = `${f.measured ? `${f.measured}；` : ''}代码在${ref}复量是 ${code}（子 agent 报 ${base.agent}），按代码量的`
    f.value = value
    f.unit = unit
    return { ...base, code, status: 'mismatch' }
  }
  const asItem = { id: f.id, part: f.part, prop: f.prop, say: f.say, value: f.valueType === 'number' ? Number(f.value) : f.value, unit: f.unit, source: { kind: 'default', why: '' } } as never
  switch (f.prop) {
    case '字号': {
      const pt = e.itemSizePt(asItem)
      return set(String(r2(line.size)), '磅', `${r2(line.size)} 磅`, pt !== undefined && Math.abs(pt - line.size) <= 0.3)
    }
    case '字体': {
      const got = line.cjk?.family ?? line.cjk?.font ?? line.family ?? line.font
      return set(got, '无', got, fontCanon(f.value) === fontCanon(got))
    }
    case '西文字体': {
      const got = line.latin?.family ?? line.latin?.font
      if (!got) return no('这一行没有西文字')
      return set(got, '无', got, fontCanon(f.value) === fontCanon(got))
    }
    case '加粗': {
      const want = /^(true|是|加粗|yes|1)$/i.test(String(f.value).trim())
      return set(String(line.bold), '无', line.bold ? '加粗' : '不加粗', want === line.bold)
    }
    case '对齐':
      if (m.column.from === 'extent') return no('这一页行太少，版心是估的，对齐量不准')
      return set(line.align, '无', line.align, String(f.value).trim() === line.align)
    case '位置': {
      const pt = Number(f.value)
      if (!Number.isFinite(pt) || !['磅', '厘米', '毫米', '英寸'].includes(f.unit)) return no('位置不是一个长度')
      const v = e.toPt(pt, f.unit as never)
      return set(String(r2(line.baseline)), '磅', `离页顶 ${r2(line.baseline)} 磅`, Math.abs(v - line.baseline) <= 0.6)
    }
    case '行距': {
      if (f.unit !== '磅') return no('行距不是磅数，一行量不出倍数')
      const next = m.lines.find((l) => l.n === n + 1)
      if (!next || Math.abs(next.size - line.size) > 0.3) return no('下一行不是同一段的，量不出行距')
      const pitch = r2(next.baseline - line.baseline)
      return set(String(pitch), '磅', `${pitch} 磅`, Math.abs(Number(f.value) - pitch) <= 0.3)
    }
    case '内容': {
      // 固定文字（页眉 text:…，或直接写的文字）：这一行的字里要有它（去空白、全半角统一后比）
      const want = String(f.value).replace(/^text:/, '')
      if (!want || /^(odd|even|part|title|none)\b/.test(String(f.value))) return no('内容写的是排法（章名、题目、奇偶页），一行量不出来')
      const key = (x: string) => x.normalize('NFKC').replace(/\s+/g, '')
      const got = key(line.text)
      const hit = got.length > 0 && (got.includes(key(want).slice(0, 40)) || key(want).startsWith(got))
      // 文字对不上时代码给不出“对的”文字：不改，记没复核（交付时列进复核）
      return hit ? { ...base, code: `这一行的字“${line.text.slice(0, 30)}”`, status: 'match' } : no(`这一行的字“${line.text.slice(0, 30)}”里没有它`)
    }
    case '首行缩进': {
      if (m.column.from === 'extent') return no('这一页行太少，版心是估的，缩进量不准')
      const chars = Math.round(((line.x0 - m.column.left) / line.size) * 10) / 10
      const want = f.unit === '字符' ? Number(f.value) : f.unit === '磅' ? Number(f.value) / line.size : NaN
      if (!Number.isFinite(want)) return no('缩进的单位不是字符或磅')
      return set(String(chars), '字符', `${chars} 字符`, Math.abs(chars - want) <= 0.3)
    }
    default:
      return no(`“${f.prop}”一行量不出来`)
  }
}
