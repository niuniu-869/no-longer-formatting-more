// P16（SPEC 5.4.6）：插件的行为不依赖开发机另登记的本机档案（engine/local-profiles）在不在。
// 位置表、认行的参照档案，登记和不登记本机档案都一样；排版器读的、本机档案里有的位置，位置表一个不少。
import fs from 'node:fs'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type PageLines, type Profile } from '../src/engine.ts'
import { typesetKeyTable } from '../src/normalize.ts'
import { formatUnits, REFERENCE_PROFILE, referenceProfile } from '../src/stages.ts'
import { baseTitle, HAS_BASE } from './base.ts'

const SAMPLE = path.resolve(import.meta.dirname, '../../engine/fixtures/sample')
const FONTS = process.env.NLFM_FONTS

let e: Engine
/** 同一个引擎，只是不登记本机档案（发布包的样子）。 */
let shipped: Engine
beforeAll(async () => {
  e = await engine()
  const local = new Set(e.LOCAL_PROFILES.ids)
  shipped = { ...e, BUILTIN_PROFILES: Object.fromEntries(Object.entries(e.BUILTIN_PROFILES).filter(([id]) => !local.has(id))), LOCAL_PROFILES: { ids: [] } } as Engine
})

/** 合成的三页：页眉、居中的章标题、编号的节标题、正文、版心下部的小字（表注、脚注）、页码。 */
function pages(): PageLines[] {
  const W = 595.276, H = 841.89
  const line = (page: number, baseline: number, x0: number, x1: number, size: number, text: string, bold = false): PageLines['lines'][number] => {
    const font = bold ? 'SimHei' : 'SimSun'
    return { page, baseline, x0, x1, size, font, text, bold, runs: [{ text, x0, x1, baseline, size, font }] }
  }
  const body = (p: number, y: number, text = '这是一段合成的正文，用来认行，没有任何论文的文字，每一行都排满版心的宽度。') => line(p, y, 90, 505.3, 12, text)
  const out: PageLines[] = []
  for (let p = 1; p <= 3; p++) {
    const ls = [line(p, 52.1, 260, 335, 9, '示例大学硕士学位论文')]
    let y = 117
    if (p === 1) { ls.push(line(p, y, 252.65, 342.65, 15, '第一章 绪论', true)); y += 54.8 }
    ls.push(line(p, y, 90, 200, 14, `1.${p} 合成的节标题`, true)); y += 32.6
    for (; y < 690; y += 23.4) ls.push(body(p, y))
    ls.push(line(p, 712, 90, 300, 9, '资料来源：合成的数据。'), line(p, 735, 90, 400, 9, '①合成的脚注，字比正文小。'), line(p, 778.5, 293, 302, 9, String(p)))
    out.push({ page: p, width: W, height: H, lines: ls, rules: [], images: [] })
  }
  return out
}

describe('插件的行为不依赖本机档案（P16）', () => {
  it('位置表：登记和不登记本机档案，每一份拆格式任务拿到的都一模一样', () => {
    for (const u of formatUnits()) expect(typesetKeyTable(e, u.parts), u.key).toBe(typesetKeyTable(shipped, u.parts))
  })

  it('认行的参照档案是随包的那一份；登记和不登记本机档案，认出来的每一行都一样', () => {
    expect(shipped.BUILTIN_PROFILES[REFERENCE_PROFILE]).toBeDefined()
    expect(referenceProfile(e)).toEqual(referenceProfile(shipped))
    // 参照档案不带上下边距：页眉区、页脚区按纸张估，版心下部的小字不当成页脚
    expect(referenceProfile(e).items.some((it) => it.part === '页边距' && (it.prop === '上边距' || it.prop === '下边距'))).toBe(false)
    const a = e.labelPages(pages(), referenceProfile(e))
    const b = shipped.labelPages(pages(), referenceProfile(shipped))
    expect(JSON.stringify(a.pages)).toBe(JSON.stringify(b.pages))
    const parts = a.pages.flatMap((p) => p.lines.map((l) => l.part))
    expect(parts).toContain('页眉')
    expect(parts).toContain('页码')
    expect(parts).toContain('一级标题')
    expect(parts).toContain('正文')
    expect(a.pages[0]!.lines.find((l) => l.text.startsWith('资料来源'))!.furniture).toBeFalsy()
  })

  it.skipIf(!HAS_BASE || !FONTS)(baseTitle('位置表：本机档案里排版器真读的位置（排版、导出、检查记账记下的）一个不少'), async () => {
    const raw = e.ingestFile(path.join(SAMPLE, 'sample.docx'), {}).blocks
    const answer: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
    const r = e.labelBlocks(raw)
    const roles = new Map(raw.map((x, i) => [x.id, answer[i]!.role]))
    const doc = e.assemble(raw, { ...r.sure, ...Object.fromEntries(r.pending.map((x) => [x.id, roles.get(x.id)!])) }, { title: '合成样例' })
    const fonts = e.fontTableFromDir(FONTS!)
    const table = new Set(typesetKeyTable(e, e.PARTS).split('；').map((x) => x.replace(/（如“.*$/, '')))
    const STRUCTURAL = new Set(['封面', '书脊', '题名页', '声明页', '作者信息'])
    for (const id of e.LOCAL_PROFILES.ids) {
      const p: Profile = e.BUILTIN_PROFILES[id]!
      const t = await e.trackItemUse(() => e.typeset(doc, p, { fonts }))
      const keys = new Set(t.use.keys)
      for (const k of (await e.trackItemUse(() => e.exportDocx(doc, p, { baseDir: SAMPLE }))).use.keys) keys.add(k)
      for (const k of (await e.trackItemUse(() => e.checkPdf(t.result.pdf, p, { map: t.result.map }))).use.keys) keys.add(k)
      const missing = p.items
        .filter((it) => it.prop !== '其他' && !(STRUCTURAL.has(it.part) && it.slot && it.part !== '声明页') && keys.has(e.itemKeyOf(it)))
        .map((it) => `${it.part}/${it.prop}${it.level !== undefined ? ` level=${it.level}` : ''}${it.slot ? ` slot=${it.slot}` : ''}${it.pair ? ` pair=${it.pair.from}>${it.pair.to}` : ''}`)
        .filter((k) => !table.has(k))
      expect([...new Set(missing)], id).toEqual([])
    }
  }, 180_000)
})
