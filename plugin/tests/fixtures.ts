/**
 * 测试数据：插件各阶段用真引擎对合成样例论文跑出来的会话状态（scripts/make-fixtures.mts 生成，子 agent 换成按标准答案交的假帮手）。
 * - auto：一键排完做完的样子（成品 PDF 的真对照表和真检查结果），合成的“示例大学”档案；auto-zju：同一篇按浙大研究生档案；
 * - check：只帮我查，查的是故意改错三个值（章到节、节到正文、正文到目）排出来的 PDF，按档案特征认块。
 */
import { readFileSync } from 'node:fs'
import type { FormatItem, SessionState } from '../src/shared.ts'

const load = (name: string): SessionState => JSON.parse(readFileSync(new URL(`./fixtures/${name}.state.json`, import.meta.url), 'utf8'))

export const autoDone = (): SessionState => load('auto')
/** 一键排完做完、按浙大研究生档案：封面按栏目生成（认出来的栏、空着的栏），原稿的封面、声明没照排，要你看的事一件。 */
export const autoZju = (): SessionState => load('auto-zju')
export const checkDone = (): SessionState => load('check')
/** 一步步来：同一份成品，停在排版验收这一步。 */
export const stepAt = (step: SessionState['step']): SessionState => ({ ...autoDone(), mode: 'step', step })
export const item = (s: SessionState, id: string): FormatItem => s.profile.items.find((i) => i.id === id)!
