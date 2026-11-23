import fs from 'node:fs'
import { BASE_ID, localIndex } from './base.ts'

/** 基线档案依据的学校规范文字版（reference/，路径由本机档案目录的 index 给）。不随发布包走：没有时用到它的用例带原因跳过。 */
export const REF_SPEC = localIndex.specs?.[BASE_ID] ?? ''
export const HAS_REF = !!REF_SPEC && fs.existsSync(REF_SPEC)
export const refTitle = (title: string) => (HAS_REF ? title : `${title}（跳过：没有基线档案依据的规范文字版）`)
