import { describe, expect, it } from 'vitest'
import { buildFlow } from '../src/render/flow.ts'
import { inlineHtml } from '../src/render/inline.ts'
import { RENDERERS } from '../src/render/blocks/index.ts'
import { partsUsed } from '../src/render/index.ts'
import { resolveLayout } from '../src/render/layout.ts'

import { assemble, docText, inlineText, type RawBlock } from '../src/model.ts'
import { readDocx } from '../src/ingest/docx.ts'
import { buildDocx } from './helpers/docx-build.ts'

import { BASE } from './helpers/base-profile.ts'
const text = (s: string) => [{ t: 'text' as const, text: s }]

describe('自动编号的正文文字', () => {
  it('从 Word numbering.xml 读到线索后，装配正文仍保留显示编号', () => {
    const p = (s: string, num = '') => `<w:p>${num ? `<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr></w:pPr>` : ''}<w:r><w:t>${s}</w:t></w:r></w:p>`
    const raw = readDocx(buildDocx({
      body: p('绪论') + p('自动编号正文', 'x'),
      numbering: '<w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="（%1）"/></w:lvl></w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="7"/></w:num>',
    })).blocks
    expect(raw[1]!.clues.numbering).toBe('（1）')
    const doc = assemble(raw, { [raw[0]!.id]: 'heading1', [raw[1]!.id]: 'body' })
    expect(docText(doc)).toContain('（1）自动编号正文')
  })

  it('正文和其他段落角色的全文都带编号，且编号在原文字前', () => {
    const raw: RawBlock[] = [
      { id: 'h', content: text('绪论'), clues: { shape: 'paragraph', outline: 1 } },
      { id: 'p', content: text('自动编号正文'), clues: { shape: 'paragraph', numbering: '（1）' } },
      { id: 's', content: text('自动编号签名'), clues: { shape: 'paragraph', numbering: '1.' } },
    ]
    const doc = assemble(raw, { h: 'heading1', p: 'body', s: 'signature' })
    expect(docText(doc)).toContain('（1）自动编号正文')
    expect(docText(doc)).toContain('1.自动编号签名')
    expect(inlineText(doc.parts[0]!.blocks[1]!.kind === 'paragraph' ? doc.parts[0]!.blocks[1]!.content : [])).toBe('（1）自动编号正文')
  })

  it('正文排版流的文字单元也带自动编号', () => {
    const raw: RawBlock[] = [
      { id: 'h', content: text('绪论'), clues: { shape: 'paragraph', outline: 1 } },
      { id: 'p', content: text('自动编号正文'), clues: { shape: 'paragraph', numbering: '（1）' } },
    ]
    const doc = assemble(raw, { h: 'heading1', p: 'body' })
    const flow = buildFlow(doc, resolveLayout(BASE, partsUsed(doc)), RENDERERS, inlineHtml)
    expect(flow.find((x) => x.id === 'p')?.texts[0]?.text).toBe('（1）自动编号正文')
  })
})
