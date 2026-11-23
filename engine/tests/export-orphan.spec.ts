// 导出 Word：旁边没有表或图的表名、图名单独成段（SPEC 3.14 第 4 条），导出时不丢字，用表名、图名的样式。
// 装配后正文流的每一段（取全文顺序的文字单位）都要在导出的 Word 里找得到：pandoc -t plain 取文字、去掉空白后比。文字都是自己编的。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { exportDocx } from '../src/export/index.ts'
import { SID } from '../src/export/styles.ts'
import { readZip } from '../src/ingest/zip.ts'
import { assemble, normText, type RawBlock, textUnits } from '../src/model.ts'

import { hasPandoc, pandocPlain } from './helpers/pandoc-text.ts'

import { BASE } from './helpers/base-profile.ts'
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-export-orphan-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

let seq = 0
const P = (text: string): RawBlock => ({ id: `o${++seq}`, content: [{ t: 'text', text }], clues: { shape: 'paragraph' } })
const T = (): RawBlock => ({ id: `o${++seq}`, content: [], clues: { shape: 'table' }, table: { rows: [[{ content: [{ t: 'text', text: '项目' }] }, { content: [{ t: 'text', text: '数量' }] }], [{ content: [{ t: 'text', text: '甲' }] }, { content: [{ t: 'text', text: '3' }] }]] } })

describe('导出 Word：单独成段的表名、图名', () => {
  const blocks = [
    P('第一章 绪论'),
    P('这是编出来的一段正文，后面跟着一个没有表的表名。'),
    P('表 1.1 没有表的表名'),
    P('又一段编出来的正文，后面跟着一个没有图的图名。'),
    P('图 1.1 没有图的图名'),
    P('表 1.2 中文表名'),
    P('Table 1.2 English caption'),
    T(),
    P('资料来源：编的来源，前面不是表。'),
  ]
  const labels = Object.fromEntries(
    blocks.map((b, k) => [b.id, ['heading1', 'body', 'table-caption', 'body', 'figure-caption', 'table-caption', 'table-caption', 'table', 'body'][k]!]),
  )
  labels[blocks[8]!.id] = 'figure-source'
  const doc = assemble(blocks, labels)

  it('装配：三个单独成段的表名、图名保留角色，资料来源按正文段落，各有一句提醒', () => {
    const roles = doc.parts[0]!.blocks.map((b) => (b.kind === 'paragraph' ? b.role : b.kind))
    expect(roles).toEqual(['heading', 'body', 'table-caption', 'body', 'figure-caption', 'table-caption', 'table', 'body'])
    expect(doc.warnings).toHaveLength(4)
  })

  it('docx：单独成段的表名、图名用表名、图名的样式，文字都在', () => {
    const { docx } = exportDocx(doc, BASE)
    const xml = readZip(docx).get('word/document.xml')!.read().toString('utf8')
    const styleOf = (text: string) => {
      const k = xml.indexOf(`>${text}<`)
      expect(k, text).toBeGreaterThan(0)
      const p = Math.max(xml.lastIndexOf('<w:p>', k), xml.lastIndexOf('<w:p ', k))
      return /<w:pStyle w:val="([^"]+)"/.exec(xml.slice(p, k))?.[1]
    }
    expect(styleOf('表 1.1 没有表的表名')).toBe(SID.tableCaption)
    expect(styleOf('图 1.1 没有图的图名')).toBe(SID.figureCaption)
    expect(styleOf('表 1.2 中文表名')).toBe(SID.tableCaption)
    // 紧挨着表的那行表名归表
    expect(xml).toContain('>Table 1.2 English caption<')
  })

  it.skipIf(!hasPandoc)('pandoc 取出的文字里，装配后正文流的每一段都找得到（去掉空白比）', () => {
    const { docx } = exportDocx(doc, BASE)
    const file = path.join(tmp, 'orphan.docx')
    fs.writeFileSync(file, docx)
    const plain = normText(pandocPlain(file)).replace(/[|+\-=:]/g, '')
    const missing = textUnits(doc)
      .map((u) => normText(u.text).replace(/[|+\-=:]/g, ''))
      .filter((t) => t && !plain.includes(t))
    expect(missing).toEqual([])
  })
})

describe('导出 Word：不在目录部分里的目录条目（插图清单这类）', () => {
  it('照普通段落导出，报告里列出条数和部分；目录部分里的照旧换成生成的目录', () => {
    const doc = {
      version: 1 as const,
      meta: {},
      parts: [
        { kind: 'toc' as const, id: 't', footnotes: [], blocks: [{ kind: 'paragraph' as const, id: 't1', role: 'toc-entry' as const, content: [{ t: 'text' as const, text: '1 绪论\t1' }] }] },
        {
          kind: 'chapter' as const,
          id: 'c',
          footnotes: [],
          blocks: [
            { kind: 'heading' as const, id: 'h', level: 1 as const, content: [{ t: 'text' as const, text: '插图清单' }] },
            { kind: 'paragraph' as const, id: 'e1', role: 'toc-entry' as const, content: [{ t: 'text' as const, text: '图 1.1 编的图名\t3' }] },
            { kind: 'paragraph' as const, id: 'e2', role: 'toc-entry' as const, content: [{ t: 'text' as const, text: '图 1.2 另一张图\t5' }] },
          ],
        },
      ],
    }
    const { docx, report } = exportDocx(doc, BASE)
    expect(report.tocOutside).toEqual([{ part: 'chapter', partId: 'c', count: 2 }])
    expect(report.warnings.join('\n')).toMatch(/有 2 条目录条目不在目录部分里/)
    const xml = readZip(docx).get('word/document.xml')!.read().toString('utf8')
    expect(xml).toContain('图 1.1 编的图名')
    expect(xml).toContain('图 1.2 另一张图')
    expect(xml).not.toContain('>1 绪论<')
  })
})
