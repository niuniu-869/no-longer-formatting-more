// 基线档案：开发机上另登记的第一份本机档案（engine/local-profiles/，数值来自范文实测、用户确认过；SPEC 3.4）。
// 它不随发布包。用一份范文实测的完整档案测排版、检查、导出对不对的用例，没有它就带原因跳过（写法同 skip.ts）；
// 只测这份档案本身的用例放在 engine/local-profiles/ 里，跟着档案走。

import { type Profile } from '../../src/profile.ts'
import { BUILTIN_PROFILES, genericCn, LOCAL_PROFILES } from '../../src/profiles/index.ts'
import { skipTitle } from './skip.ts'

const id = LOCAL_PROFILES.ids[0]

/** 有没有基线档案（发布树里没有）。 */
export const HAS_BASE = id !== undefined

/** 基线档案。没有时用通用档案代替：换成通用档案也成立的用例照跑，离不开基线档案数值的用例（skipIf(!HAS_BASE)）跳过。 */
export const BASE: Profile = id ? BUILTIN_PROFILES[id]! : genericCn

/** 跳过原因里写的名字。 */
export const BASE_NEED = '开发机的基线档案 engine/local-profiles'

/** 用到基线档案的用例标题：没有基线档案时写明跳过的原因。 */
export const baseTitle = (title: string): string => skipTitle(title, { [BASE_NEED]: HAS_BASE })
