import { describe, expect, it } from 'vitest'
import { exportDocx, planWord } from '../src/export/index.ts'
import { SID } from '../src/export/styles.ts'
import { readZip } from '../src/ingest/zip.ts'

import type { Doc } from '../src/model.ts'

import { BASE, baseTitle, HAS_BASE } from './helpers/base-profile.ts'
const doc: Doc = {
  version: 1,
  meta: {},
  parts: [
    {
      kind: 'acknowledgements',
      id: 'ack',
      footnotes: [],
      blocks: [
        { kind: 'paragraph', id: 's-name', role: 'signature', content: [{ t: 'text', text: '张三' }] },
        { kind: 'paragraph', id: 's-date', role: 'signature', content: [{ t: 'text', text: '2026 年 11 月 16 日' }] },
      ],
    },
  ],
}

describe('Word 签名段落', () => {
  it.skipIf(!HAS_BASE)(baseTitle('保留签名和日期，并使用档案中的签名样式'), () => {
    const plan = planWord(BASE, doc)
    expect(plan.styles.find((x) => x.id === SID.signature)?.look).toMatchObject({ align: 'right', size: 12, line: { value: 1.5 } })
    const { docx } = exportDocx(doc, BASE)
    const xml = readZip(docx).get('word/document.xml')!.read().toString('utf8')
    expect(xml).toContain('>张三<')
    expect(xml).toContain('>2026 年 11 月 16 日<')
    expect(xml.match(/w:pStyle w:val="Signature"/g)).toHaveLength(2)
  })
})
