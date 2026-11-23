// 内置档案 zju-undergraduate 三个文件共用的出处写法（单独一个文件，免得主文件和 .front、.body 互相引用）。

import type { FormatItem, Source, SpecRef } from '../profile.ts'

export const ref = (clause: string, quote: string): SpecRef => ({ clause, quote })
/** 规则或官方参考格式上写明的：原句在 reference/zju-undergraduate-spec.txt 里逐字找得到（空白不计）。 */
export const spec = (clause: string, quote: string, sample?: string): Source => ({ kind: 'spec', ref: ref(clause, quote), ...(sample ? { sample } : {}) })
export const dflt = (why: string): Source => ({ kind: 'default', why })
/** 取通用档案 generic-cn 的值。 */
export const gen = (what: string): Source => dflt(`规则和官方参考格式都没写；取通用档案 generic-cn 的值（${what}）。`)

/** 官方参考格式：本科生院的 Word 模板（学院页面挂出，不是学院自己的要求）。 */
export const TPL = '官方参考格式（《浙江大学本科生毕业论文（设计）参考格式》Word 模板，SHA256 前 8 位 42ff8ed4）'
export const TPL_NOTE = '读自官方 Word 模板的样式设置，没有在 Word 里量过排出来的结果。'

/** 读自官方 Word 模板的样式设置（字体、字号、缩进、行距倍数、页边距……原样取）。 */
export function tpl(setting: string, more: { agrees?: SpecRef; note?: string } = {}): Pick<FormatItem, 'source' | 'note'> {
  return {
    source: { kind: 'sample', measured: `${TPL}的样式设置：${setting}`, ...(more.agrees ? { agrees: more.agrees } : {}) },
    note: `${TPL_NOTE}${more.note ?? ''}`,
  }
}

/** 由官方 Word 模板的设置换算成引擎要的基线距离（换算办法见 zju-undergraduate.ts 开头）。 */
export function calc(how: string, note?: string): Pick<FormatItem, 'source' | 'note'> {
  return {
    source: { kind: 'default', why: `由官方 Word 模板的设置换算：${how}` },
    note: `${TPL_NOTE}换算办法见档案开头，没有在 Word 上验证。${note ?? ''}`,
  }
}

/**
 * 量自材料学院 2025 年模板的 PDF：材料科学与工程学院“本科生毕业论文定稿模板”“送审模板”（2025）的 PDF，
 * 两份逐行一致。学院细化过学校的参考格式，只在这一部位两份 docx 的样式设置和官方参考格式相同时才拿它当依据。
 * 这两份 PDF 是 WPS 文字排的（PDF 的 Creator），不是 Word，和 Word 可能差零点几磅。
 */
export const MAT = '量自材料学院 2025 年模板的 PDF'
export const MAT_NOTE = '材料学院 2025 年定稿模板、送审模板的 PDF（WPS 文字排的，不是 Word）上量的，这一部位的样式设置和官方参考格式相同。'
export function mat(measured: string, note?: string): Pick<FormatItem, 'source' | 'note'> {
  return { source: { kind: 'sample', measured: `${MAT}：${measured}` }, note: `${MAT_NOTE}${note ?? ''}` }
}

/** 位置类的容差，pt（查自己排的 PDF）。 */
export const T = 0.05
export const TNR = 'Times New Roman'
