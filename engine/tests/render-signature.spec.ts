import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Doc } from '../src/model.ts'
import { fontTableFromDir } from '../src/fonts.ts'

import { RENDERERS } from '../src/render/blocks/index.ts'
import { buildFlow } from '../src/render/flow.ts'
import { inlineHtml } from '../src/render/inline.ts'
import { partsUsed, render } from '../src/render/index.ts'
import { resolveLayout } from '../src/render/layout.ts'
import { mutoolChars, mutoolRows } from './helpers/mutool.ts'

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

describe('正文签名段落', () => {
  it.skipIf(!HAS_BASE)(baseTitle('档案用 sign.* 项承载默认版式'), () => {
    for (const id of ['sign.font', 'sign.latin', 'sign.size', 'sign.align', 'sign.pitch', 'sign.indent', 'sign.before']) {
      const item = BASE.items.find((x) => x.id === id)
      expect(item, id).toBeTruthy()
      expect(item!.source).toEqual({ kind: 'default', why: '规范和范文都没有规定，按正文的字号行距靠右排' })
    }
  })

  it.skipIf(!HAS_BASE)(baseTitle('生成靠右的正文流项，保留每一段文字'), () => {
    const spec = resolveLayout(BASE, partsUsed(doc))
    const items = buildFlow(doc, spec, RENDERERS, inlineHtml)
    expect(items.map((x) => [x.id, x.part, x.cls, x.texts[0]?.text])).toEqual([
      ['s-name', '正文', 'signature', '张三'],
      ['s-date', '正文', 'signature', '2026 年 11 月 16 日'],
    ])
    expect(spec.signature).toMatchObject({ align: 'right', size: spec.styles.get('正文')!.size, pitch: spec.styles.get('正文')!.pitch })
    expect(spec.signatureGap).toBe(23.4)
  })

  const fonts = process.env.NLFM_FONTS
  it.skipIf(!HAS_BASE || !fonts)(baseTitle('PDF 中文字不丢、签名两行靠右且按正文行距'), async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-signature-'))
    const full: Doc = {
      ...doc,
      parts: [{ ...doc.parts[0]!, blocks: [{ kind: 'paragraph', id: 'body', role: 'body', content: [{ t: 'text', text: '上文正文。' }] }, ...doc.parts[0]!.blocks] }],
    }
    const r = await render(full, BASE, { fonts: fontTableFromDir(fonts!), workDir: work })
    const pdf = path.join(work, 'signature.pdf')
    fs.writeFileSync(pdf, r.pdf)
    expect(r.text.same).toBe(true)
    const rows = mutoolRows(mutoolChars(pdf), 11).flat()
    const sign = rows.filter((x) => x.text === '张三' || x.text === '2026年11月16日')
    expect(sign).toHaveLength(2)
    const right = r.spec.paper.width - r.spec.right
    expect(Math.abs(sign[0]!.chars.at(-1)!.x1 - right)).toBeLessThanOrEqual(0.05)
    expect(Math.abs(sign[1]!.chars.at(-1)!.x1 - right)).toBeLessThanOrEqual(0.05)
    expect(Math.abs(sign[1]!.y - sign[0]!.y - 23.4)).toBeLessThanOrEqual(0.05)
    expect(Math.abs(sign[0]!.y - 111.5)).toBeLessThanOrEqual(0.05)
  }, 600_000)
})
