// 内置档案的登记处。命令行和插件按名字取。
//
// 随包的档案在这个目录里，静态登记。开发机另有不随发布包的档案（SPEC 3.4“档案放在哪”）：
// 引擎加载时读本机档案目录的 index（.ts/.mts/.js/.mjs），把它导出的 profiles 数组逐份登记进 BUILTIN_PROFILES。
//   - 目录：环境变量 NLFM_LOCAL_PROFILES；没设就是 engine/local-profiles/（引擎包目录下，不在发布白名单里）。
//   - NLFM_LOCAL_PROFILES 设成空串：不登记（开发机上照发布包的样子跑）。
//   - 没设环境变量、engine/local-profiles/ 也不在：什么也不登记（发布包就是这样）。
//     环境变量指的目录不在、index 读不了、档案不合格：报错，不悄悄少一份。
// 本机档案的 id 不能和随包的重名。登记了哪几份见 LOCAL_PROFILES；插件的行为不许依赖它们在不在（SPEC 5.4.6）。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseProfile, type Profile, validateProfile } from '../profile.ts'
import { genericCn } from './generic-cn.ts'
import { zjuGraduate } from './zju-graduate.ts'
import { zjuUndergraduate } from './zju-undergraduate.ts'

const registry: Record<string, Profile> = {
  [genericCn.id]: genericCn,
  [zjuGraduate.id]: zjuGraduate,
  [zjuUndergraduate.id]: zjuUndergraduate,
}

/** 本机档案目录：环境变量优先（空串表示不登记）；否则是引擎包目录（往上找到 package.json 的那一层）下的 local-profiles。 */
function localDir(): string | undefined {
  const env = process.env.NLFM_LOCAL_PROFILES
  if (env !== undefined) return env.trim() ? path.resolve(env.trim()) : undefined
  let dir = path.dirname(fileURLToPath(import.meta.url))
  while (!fs.existsSync(path.join(dir, 'package.json')) && path.dirname(dir) !== dir) dir = path.dirname(dir)
  const d = path.join(dir, 'local-profiles')
  return fs.existsSync(d) ? d : undefined
}

/** 读本机档案目录的 index，登记它导出的 profiles。返回从哪个目录、哪个 index 登记了哪几份。 */
async function registerLocal(): Promise<{ dir?: string; index?: string; ids: string[] }> {
  const dir = localDir()
  if (!dir) return { ids: [] }
  if (!fs.existsSync(dir)) throw new Error(`NLFM_LOCAL_PROFILES 指的本机档案目录不在：${dir}`)
  const index = ['index.ts', 'index.mts', 'index.js', 'index.mjs'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f))
  if (!index) throw new Error(`本机档案目录 ${dir} 里没有 index.ts（要导出 profiles 数组）`)
  const mod = (await import(/* @vite-ignore */ pathToFileURL(index).href)) as { profiles?: unknown }
  if (!Array.isArray(mod.profiles)) throw new Error(`${index} 没有导出 profiles 数组`)
  const ids: string[] = []
  for (const p of mod.profiles as unknown[]) {
    const problems = validateProfile(p)
    const id = (p as { id?: unknown })?.id
    if (problems.length) throw new Error(`${index} 里的档案 ${String(id)} 不合格：${problems.slice(0, 3).map((x) => `${x.id ?? ''} ${x.message}`).join('；')}`)
    if (typeof id !== 'string' || registry[id]) throw new Error(`${index} 里的档案 ${String(id)} 和随包的档案重名`)
    registry[id] = p as Profile
    ids.push(id)
  }
  return { dir, index, ids }
}

/** 本机另登记的档案（不随发布包）：目录、index 文件、id（按 index 里的先后）。没登记时 ids 是空的。 */
export const LOCAL_PROFILES: Readonly<{ dir?: string; index?: string; ids: readonly string[] }> = await registerLocal()

export const BUILTIN_PROFILES: Readonly<Record<string, Profile>> = registry

/** 按名字取内置档案；不是内置名字就当成 JSON 文件路径读，并做校验。 */
export function loadProfile(nameOrPath: string): Profile {
  const builtin = BUILTIN_PROFILES[nameOrPath]
  if (builtin) return builtin
  if (!fs.existsSync(nameOrPath)) throw new Error(`没有叫 ${nameOrPath} 的内置档案，也没有这个文件。内置档案：${Object.keys(BUILTIN_PROFILES).join('、')}`)
  return parseProfile(JSON.parse(fs.readFileSync(nameOrPath, 'utf8')))
}

export { genericCn, zjuGraduate, zjuUndergraduate }
