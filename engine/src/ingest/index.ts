// 读入（SPEC 3.6）：docx / Markdown → 原始块；规则贴标签。

import nodePath from 'node:path'
import { ingestDocx, type IngestOptions, type IngestResult } from './docx.ts'
import { ingestMarkdown } from './markdown.ts'

export { readDocx, ingestDocx, type IngestOptions, type IngestResult } from './docx.ts'
export { readMarkdown, ingestMarkdown, type MarkdownOptions } from './markdown.ts'
export { labelBlocks, type LabelResult, type Pending } from './label.ts'
export { markCites, mergeInlines } from './inline.ts'

/** 按扩展名读入：.docx 走 docx 读入器，.md / .markdown / .txt 走 Markdown 读入器。 */
export function ingestFile(file: string, opts: IngestOptions = {}): IngestResult {
  const ext = nodePath.extname(file).toLowerCase()
  if (ext === '.docx' || ext === '.docm' || ext === '.dotx') return ingestDocx(file, opts)
  if (ext === '.md' || ext === '.markdown' || ext === '.txt') return ingestMarkdown(file, opts)
  if (ext === '.doc') throw new Error('不支持老式的 .doc 文件，请在 Word 里另存为 .docx')
  throw new Error(`不认识的文件类型：${ext || '（没有扩展名）'}，只能读 .docx 和 .md`)
}
