// 基线档案：开发机上另登记的第一份本机档案（engine/local-profiles/，数值来自范文实测；SPEC 3.4）。它不随发布包，
// 用到它的用例没有它就带原因跳过；能用随包的档案或合成档案测同一件事的，不用它。
import { engine } from '../src/engine.ts'

const e = await engine()
const id = e.LOCAL_PROFILES.ids[0]

/** 有没有基线档案（发布树里没有）。 */
export const HAS_BASE = id !== undefined
/** 基线档案的 id；没有时是通用档案占位（用到它的用例都跳过）。 */
export const BASE_ID = id ?? 'generic-cn'
/** 用到基线档案的用例标题：没有基线档案时写明跳过的原因。 */
export const baseTitle = (title: string): string => (HAS_BASE ? title : `${title}（跳过：没有开发机的基线档案 engine/local-profiles）`)

/** 本机档案目录的 index 还交了什么（specs：各份档案依据的规范文字版）。没登记本机档案时是空的。 */
export const localIndex: { specs?: Record<string, string> } = e.LOCAL_PROFILES.index ? await import(/* @vite-ignore */ e.LOCAL_PROFILES.index) : {}
