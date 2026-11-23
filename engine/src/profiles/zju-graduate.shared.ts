// 内置档案 zju-graduate 三个文件共用的出处写法（单独一个文件，免得主文件和 .front、.body 互相引用）。

import type { FormatItem, SampleStats, Source, SpecRef } from '../profile.ts'

export const ref = (clause: string, quote: string): SpecRef => ({ clause, quote })
/** 规则（reference/zju-format-spec.txt）里逐字找得到的原句。 */
export const spec = (clause: string, quote: string, sample?: string): Source => ({ kind: 'spec', ref: ref(clause, quote), ...(sample ? { sample } : {}) })
export const dflt = (why: string): Source => ({ kind: 'default', why })
/** 取通用档案 generic-cn 的值。 */
export const gen = (what: string): Source => dflt(`规则和 zjuthesis 示例成品都没有；取通用档案 generic-cn 的值（${what}）。`)

/** zjuthesis 示例成品（社区模板，不是学校官方范文）。 */
export const ZJ = 'zjuthesis（社区 LaTeX 模板 v10.0.1）硕士通用模板的示例成品 PDF'

/** 范文实测（量自 zjuthesis 示例成品）：出处和 note 一起给。n 是量了几处。 */
export function zj(measured: string, n: number, more: { agrees?: SpecRef; stats?: SampleStats; note?: string } = {}): Pick<FormatItem, 'source' | 'note'> {
  return {
    source: { kind: 'sample', measured: `${ZJ}：${measured}`, ...(more.agrees ? { agrees: more.agrees } : {}), ...(more.stats ? { stats: more.stats } : {}) },
    note: `量自社区模板 zjuthesis 的示例成品，不是学校官方范文；量了 ${n} 处。${more.note ?? ''}`,
  }
}

/** 研究生院的官方原件：规则 PDF（Word 排的）附件 1–5 的样式页，和研究生院发的封面 docx。 */
export const OFF = '研究生院规则 PDF 原件（《浙江大学研究生院 研究生学位论文编写规则》，2008）'
export const OFF_DOCX = '研究生院《博士硕士专业学位论文封面格式》docx'

/** 量自官方原件：规则 PDF 附件样式页上 mutool 量的；docx 写的是封面 docx 的样式设置（只解包读 XML）。n 是 PDF 上量了几处。 */
export function off(measured: string, n: number, more: { docx?: string; agrees?: SpecRef; note?: string } = {}): Pick<FormatItem, 'source' | 'note'> {
  return {
    source: { kind: 'sample', measured: `${OFF}：${measured}${more.docx ? `；${OFF_DOCX}的样式设置：${more.docx}` : ''}`, ...(more.agrees ? { agrees: more.agrees } : {}) },
    note: `量自研究生院发的规则 PDF 原件的附件样式页（官方，Word 排的），量了 ${n} 处。${more.docx ? '封面 docx 那一半读自官方 Word 模板的样式设置，没有在 Word 里量过排出来的结果。' : ''}${more.note ?? ''}`,
  }
}

/** 位置类的容差，pt（查自己排的 PDF；查别人的 PDF 时检查器自动放宽到 0.13）。 */
export const T = 0.05
export const TNR = 'Times New Roman'
