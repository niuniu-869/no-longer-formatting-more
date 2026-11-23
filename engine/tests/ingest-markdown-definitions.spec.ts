import { describe, expect, it } from 'vitest'
import { readMarkdown } from '../src/ingest/markdown.ts'
import { inlineText } from '../src/model.ts'

describe('Markdown 代码块中的定义行', () => {
  it('围栏代码块里的脚注和链接定义整行保留', () => {
    const r = readMarkdown('```text\n[MD_CODE_REF_LABEL]: https://example.invalid/MD_CODE_REF_VALUE_TOKEN\n[^MD_CODE_NOTE_LABEL]: MD_CODE_NOTE_VALUE_TOKEN\n```\n')
    expect(r.blocks).toHaveLength(1)
    expect(inlineText(r.blocks[0]!.content)).toContain('MD_CODE_REF_VALUE_TOKEN')
    expect(inlineText(r.blocks[0]!.content)).toContain('MD_CODE_NOTE_VALUE_TOKEN')
  })

  it('缩进代码块里的脚注和链接定义也整行保留', () => {
    const r = readMarkdown('    [MD_INDENT_REF_LABEL]: https://example.invalid/MD_INDENT_REF_VALUE_TOKEN\n    [^MD_INDENT_NOTE_LABEL]: MD_INDENT_NOTE_VALUE_TOKEN\n')
    expect(r.blocks).toHaveLength(1)
    expect(inlineText(r.blocks[0]!.content)).toContain('MD_INDENT_REF_VALUE_TOKEN')
    expect(inlineText(r.blocks[0]!.content)).toContain('MD_INDENT_NOTE_VALUE_TOKEN')
  })
})
