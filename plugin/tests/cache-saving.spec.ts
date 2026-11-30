import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine, type Profile } from '../src/engine.ts'
import { AREAS, areaPrompt } from '../src/formatting.ts'
import { classify } from '../src/honest.ts'
import { initialState } from '../src/rounds.ts'
import { areasToReview, type Fanout, FILES, labelParts, readPaper, selfTest, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'

const SAMPLE_DOCX = path.resolve(import.meta.dirname, '../../engine/fixtures/sample/sample.docx')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-cache-saving-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

let e: Engine
beforeAll(async () => {
  e = await engine()
})

describe('前缀缓存对齐、跨会话论文缓存与 selftest 精准裁剪', () => {
  it('areaPrompt 将共用规则、规范全文与模板说明放在所有部位共享前缀中，大幅提升 KV 前缀缓存命中率', () => {
    const vocab = { parts: e.PARTS, props: e.PROPS, units: e.UNITS }
    const spec = Array.from({ length: 40 }, (_, i) => `[${i + 1}] 第${i + 1}条学校统一排版规范示例条款。`).join('\n')
    const p0 = areaPrompt({ area: AREAS[0]!, spec, stats: '正文：字号 10.5', vocab, template: '正文：五号宋体', how: '做法：直接提取' })
    const p5 = areaPrompt({ area: AREAS[5]!, spec, stats: '参考文献：字号 10.5', vocab, template: '正文：五号宋体', how: '做法：直接提取' })

    // 找到两条不同部位 prompt 第一个字符分叉的位置：应当跨过完整规范全文与模板摘要
    let commonLen = 0
    while (commonLen < p0.length && commonLen < p5.length && p0[commonLen] === p5[commonLen]) commonLen += 1
    expect(commonLen).toBeGreaterThan(spec.length + 800)
  })

  it('areasToReview 结合 profile 过滤默认未量项与纯定性文字项，只对真有版面异常的部位派发子 agent', () => {
    const profile: Profile = {
      id: 'p',
      name: 'p',
      version: '1',
      basis: 'test',
      items: [
        { id: 'eq.pos', part: '公式', prop: '位置', say: '居中', value: 'center', unit: '无', source: { kind: 'default', why: '通用默认' } },
        { id: 'refs.std', part: '参考文献', prop: '著录标准', say: 'APA', value: 'APA', unit: '无', source: { kind: 'spec', ref: { clause: '[1]', quote: 'APA' } } },
        { id: 'toc-en.latin', part: '英文目录', prop: '西文字体', say: 'TNR', value: 'Times New Roman', unit: '无', source: { kind: 'spec', ref: { clause: '[2]', quote: 'TNR' } } },
        { id: 'h1.size', part: '一级标题', prop: '字号', say: '三号', value: 16, unit: '磅', source: { kind: 'spec', ref: { clause: '[3]', quote: '三号' } } },
      ],
    }
    const report = {
      items: [
        { id: 'eq.pos', part: '公式', prop: '位置', say: '居中', status: 'unmeasured', why: '这份 PDF 里没有认出“公式”' },
        { id: 'refs.std', part: '参考文献', prop: '著录标准', say: 'APA', status: 'unmeasured', why: '文字要求' },
        { id: 'toc-en.latin', part: '英文目录', prop: '西文字体', say: 'TNR', status: 'unmeasured', why: '这份 PDF 里没有认出“英文目录”' },
        { id: 'h1.size', part: '一级标题', prop: '字号', say: '三号', status: 'fail' },
      ],
      summary: { pass: 0, fail: 1, unmeasured: 3 },
    } as any

    expect(areasToReview(report, { textSame: true }, { first: true, profile })).toEqual(['headings'])
  })

  it('honest.classify 对已由排版器执行且量具实测 pass 的“其他”属性项（如英文文献刊名斜体）如实计入 pass', () => {
    const profile: Profile = {
      id: 'p',
      name: 'p',
      version: '1',
      basis: 'test',
      items: [
        {
          id: 'refs.italic',
          part: '参考文献',
          prop: '其他',
          say: '英文文献期刊名斜体',
          value: '英文文献期刊名斜体',
          unit: '无',
          source: { kind: 'spec', ref: { clause: '[8]', quote: '英文文献期刊名斜体' } },
        },
      ],
    }
    const report = {
      items: [{ id: 'refs.italic', part: '参考文献', prop: '其他', say: '英文文献期刊名斜体', status: 'pass', measured: '刊名/书名斜体，其余正体', samples: 8 }],
      summary: { pass: 1, fail: 0, unmeasured: 0 },
    } as any
    const h = classify({ profile, report, use: { typeset: { ids: ['refs.italic'] } } })
    expect(h.pass).toBe(1)
    expect(h.review).toHaveLength(0)
  })

  it('paperCacheDir 跨会话复用 read、label 与无改动的 selftest，第二次零子 agent 秒级返回', async () => {
    const paperCacheDir = path.join(tmp, 'paper-cache')
    let calls1 = 0
    const fan1: Fanout = {
      async run(round, tasks) {
        calls1 += tasks.length
        if (round === 'read') {
          return { results: tasks.map(() => ({ missing: [], notes: [], summary: 'ok' })), stopReason: 'completed', runs: [], ms: 1 }
        }
        if (round === 'label') {
          const raw = JSON.parse(fs.readFileSync(path.join(tmp, 's1', FILES.raw), 'utf8')) as { id: string }[]
          const answer = JSON.parse(fs.readFileSync(path.join(path.dirname(SAMPLE_DOCX), 'answer-docx.json'), 'utf8')) as { role: string }[]
          const roleMap = new Map(raw.map((b, i) => [b.id, answer[i]!.role]))
          const sections = JSON.parse(fs.readFileSync(path.join(tmp, 's1', FILES.sections), 'utf8')) as { id: string; blocks: string[] }[]
          return {
            results: tasks.map((t) => {
              const sec = sections.find((s) => s.id === t.id)!
              return { labels: sec.blocks.map((id) => ({ id, role: roleMap.get(id)! })), ...(t.id === 's1' ? { title: 'b4' } : {}) }
            }),
            stopReason: 'completed',
            runs: [],
            ms: 1,
          }
        }
        return {
          results: tasks.map(() => ({ checked: 2, issues: 0, fixed: 0, remaining: [], mentions: ['ok'], report: 'ok', edits: [], labels: [] })),
          stopReason: 'completed',
          runs: [],
          ms: 1,
        }
      },
    }

    const mkWork = (name: string, fanout: Fanout): Work => {
      let st = initialState(name, 'auto')
      const dir = path.join(tmp, name)
      fs.mkdirSync(dir, { recursive: true })
      return {
        session: name,
        mode: 'auto',
        dir,
        fanout,
        agentic: true,
        paperCacheDir,
        state: { get: () => st, apply: (p) => (st = applyPatch(st, p, st.rev + 1)) },
        url: (f) => f,
      }
    }

    const w1 = mkWork('s1', fan1)
    await readPaper(w1, { path: SAMPLE_DOCX, name: 'sample.docx' })
    await labelParts(w1)
    fs.writeFileSync(path.join(w1.dir, FILES.check), JSON.stringify({ items: [{ id: 'h1.size', part: '一级标题', prop: '字号', say: '三号', status: 'fail' }], summary: { pass: 0, fail: 1, unmeasured: 0 } }))
    await selfTest(w1, { parts: ['headings'], loop: { round: 1, until: Date.now() + 60_000 } })
    expect(calls1).toBeGreaterThanOrEqual(5)

    let calls2 = 0
    const fan2: Fanout = {
      async run(_r, tasks) {
        calls2 += tasks.length
        throw new Error('命中缓存时不应再起任何子 agent')
      },
    }
    const w2 = mkWork('s2', fan2)
    await readPaper(w2, { path: SAMPLE_DOCX, name: 'sample.docx' })
    const lr2 = await labelParts(w2)
    expect((lr2 as { reusedCache?: boolean }).reusedCache).toBe(true)
    fs.writeFileSync(path.join(w2.dir, FILES.check), JSON.stringify({ items: [{ id: 'h1.size', part: '一级标题', prop: '字号', say: '三号', status: 'fail' }], summary: { pass: 0, fail: 1, unmeasured: 0 } }))
    const st2 = await selfTest(w2, { parts: ['headings'], loop: { round: 1, until: Date.now() + 60_000 } })
    expect(calls2).toBe(0)
    expect(st2.results).toHaveLength(8)
  })
})
