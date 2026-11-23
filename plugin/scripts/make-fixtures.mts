// 测试数据：用引擎对合成样例论文（engine/fixtures/sample/sample.docx）真实跑一遍插件的各阶段，存下会话状态。
// 子 agent 换成按标准答案交标签的假帮手（不调模型）；读入、装配、排版、检查都是真引擎。要 NLFM_FONTS 和本机 Chrome。
//   node scripts/make-fixtures.mts            → tests/fixtures/auto.state.json、check.state.json、auto-zju.state.json
// auto、check 按合成的“示例大学”档案（DEMO：通用档案的数值，封面照原稿排，出处有规范、范文实测、规范和范文不一致照范文几种）；
// auto-zju 按浙大研究生档案（封面按栏目生成：原稿封面上认出的栏、空着的栏、没照排的封面声明块、要你看的事）。
// 只帮我查用的 PDF：拿一份故意改错三个值的档案排出来（见 OFF），再按正确的档案查。
// 合成档案经 NLFM_LOCAL_PROFILES 指到临时目录登记（引擎的本机档案约定，SPEC 3.4），开发机另登记的档案这时不登记。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { engine, type FormatItem, type Profile } from '../src/engine.ts'
import { genericCn } from '../../engine/src/profiles/generic-cn.ts'
import { initialState } from '../src/rounds.ts'
import type { SessionState, StatePatch } from '../src/shared.ts'
import { buildPaper, checkOnly, chooseFormat, labelParts, readPaper, typesetWhatWeCan, type Work } from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import { answerFanout } from '../tests/fake-fanout.ts'

const here = path.dirname(new URL(import.meta.url).pathname)
const SAMPLE = path.resolve(here, '../../engine/fixtures/sample')
const OUT = path.resolve(here, '../tests/fixtures')

/** 合成档案的 id。 */
export const DEMO = 'demo-master'

/**
 * 测试数据用的合成档案“示例大学硕士学位论文”：数值全照通用档案；改写几条的出处和说法，让面板上几种出处都有
 * （规范第几条、照范文、规范和范文不一致已按范文），另加一条没有量法的内容规则（目录的语言）和表名、图名的编号写法（样例论文的写法不合，成品里有要回原稿改的不通过项）。规范条款、原句、范文都是编的。
 */
function demoProfile(g: Profile): Profile {
  const spec = (clause: string, quote: string): FormatItem['source'] => ({ kind: 'spec', ref: { clause, quote } })
  const sample = (measured: string): FormatItem['source'] => ({ kind: 'sample', measured })
  const change: Record<string, Partial<FormatItem>> = {
    'page.paper': { source: spec('第 2 条', '论文用 A4 纸') },
    'body.font': { source: spec('第 5 条', '正文用小四号宋体') },
    'body.size': { source: spec('第 5 条', '正文用小四号宋体') },
    'body.indent': { source: spec('第 5 条', '每段首行缩进两个字') },
    'h1.font': { source: spec('第 6 条', '章标题用三号黑体，居中') },
    'h1.size': { source: spec('第 6 条', '章标题用三号黑体，居中') },
    'h1.align': { source: spec('第 6 条', '章标题用三号黑体，居中') },
    'h2.size': { source: spec('第 6 条', '节标题用四号黑体') },
    'gap.h1-h2': { say: '章标题与紧跟的节标题的距离同范文', source: sample('范文第 9 页：章标题基线到节标题基线') },
    'gap.h2-body': { say: '节标题与正文的距离同范文', source: sample('范文第 9 页：节标题基线到正文首行基线') },
    'gap.body-h3': { say: '正文与目标题的距离同范文', source: sample('范文第 10 页：正文末行基线到目标题基线') },
    'body.pitch': { source: { kind: 'sample', measured: '范文正文相邻两行的基线距离', overrides: { clause: '第 5 条', quote: '行距：单倍', why: '规范写单倍行距，范文是 1.5 倍行距，照范文' } } },
  }
  const items = g.items.map((it) => (change[it.id] ? { ...it, ...change[it.id] } : it))
  items.push(
    { id: 'toc.langs', part: '目录', prop: '语言', say: '中英文目录各一份', value: '中文,英文', unit: '无', source: spec('第 8 条', '目录分中文目录和英文目录') },
    // 表名、图名按章编号：样例论文的写法不合，成品里是要回原稿改的不通过项（要你定的事）
    { id: 'tcap.label', part: '表题', prop: '编号格式', say: '按章编号，写作“表 3.1：表名”', value: '表 3.1：', unit: '无', source: spec('第 10 条', '表按章编号，写作“表 3.1：表名”'), check: { metric: 'text', of: '表题', pattern: '^续?表 ?[\\dA-Z]+\\.\\d+：' } },
    { id: 'fcap.label', part: '图题', prop: '编号格式', say: '按章编号，写作“图 3.1：图名”', value: '图 3.1：', unit: '无', source: spec('第 11 条', '图按章编号，写作“图 3.1：图名”'), check: { metric: 'text', of: '图题', pattern: '^续?图 ?[\\dA-Z]+\\.\\d+：' } },
  )
  return { ...g, id: DEMO, name: '示例大学硕士学位论文', version: 'test', basis: '测试数据用的合成档案：数值同通用档案 generic-cn，出处是编的', items }
}

/** 故意改错的三个值（“只帮我查”的验收：查出来应当正好这三项不通过）。 */
export const OFF: Record<string, number> = { 'gap.h1-h2': 42, 'gap.h2-body': 26, 'gap.body-h3': 30 }

function work(session: string, mode: SessionState['mode'], dir: string, fanout: Work['fanout']): Work {
  let state = initialState(session, mode)
  return {
    session, mode, dir, fanout,
    state: { get: () => state, apply: (p: StatePatch) => (state = applyPatch(state, p, state.rev + 1)) },
    url: (f) => `api/nlfm/file?session=${session}&name=${f}`,
  }
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-fixtures-'))
  // 合成档案登记成本机档案（要在第一次加载引擎之前）
  const local = path.join(tmp, 'local-profiles')
  fs.mkdirSync(local)
  fs.writeFileSync(path.join(local, 'index.mjs'), `export const profiles = [${JSON.stringify(demoProfile(genericCn))}]\n`)
  process.env.NLFM_LOCAL_PROFILES = local
  const e = await engine()
  const raw = e.ingestFile(path.join(SAMPLE, 'sample.docx'), {}).blocks
  const answer: { role: string }[] = JSON.parse(fs.readFileSync(path.join(SAMPLE, 'answer-docx.json'), 'utf8'))
  const roles = new Map(raw.map((b, i) => [b.id, answer[i]!.role]))
  const t0 = Date.now()
  const w = work('fixture-auto', 'auto', path.join(tmp, 'auto'), answerFanout(roles, { title: 'b4' }))
  await readPaper(w, { path: path.join(SAMPLE, 'sample.docx'), name: '合成样例论文.docx' })
  await chooseFormat(w, { profile: DEMO })
  await labelParts(w)
  const built = await buildPaper(w)
  fs.mkdirSync(OUT, { recursive: true })
  fs.writeFileSync(path.join(OUT, 'auto.state.json'), JSON.stringify(w.state.get()))
  console.log('auto', JSON.stringify({ pages: built.pages, check: built.check, fails: built.fails.map((f) => f.id), leftOut: built.leftOut, text: built.text, ms: Date.now() - t0 }))

  // 只帮我查：故意改错三个值排一份，按正确的档案查
  const good = e.BUILTIN_PROFILES[DEMO]!
  const off = structuredClone(good)
  off.id = `${DEMO}-off`
  for (const it of off.items) {
    const v = OFF[it.id]
    if (v === undefined) continue
    it.value = v
    if (it.check && 'target' in it.check && typeof it.check.target === 'number') it.check.target = v
  }
  const doc = JSON.parse(fs.readFileSync(path.join(w.dir, 'doc.json'), 'utf8'))
  const fonts = e.fontTableFromDir(process.env.NLFM_FONTS!)
  const { result } = await typesetWhatWeCan(e, doc, off, { fonts })
  const offPdf = path.join(tmp, 'sample-off.pdf')
  fs.writeFileSync(offPdf, result.pdf)
  fs.copyFileSync(path.join(w.dir, 'out.pdf'), path.join(tmp, 'sample-good.pdf'))
  const c = work('fixture-check', 'check', path.join(tmp, 'check'), answerFanout(roles))
  const checked = await checkOnly(c, { path: offPdf, name: '合成样例论文（改错三处）.pdf' })
  fs.writeFileSync(path.join(OUT, 'check.state.json'), JSON.stringify(c.state.get()))
  console.log('check', JSON.stringify({ check: checked.check, fails: checked.fails.map((f) => f.id) }))

  // 浙大研究生档案：样例的封面是“示例大学”的，封面按浙大的栏目重新生成
  const z = work('fixture-auto-zju', 'auto', path.join(tmp, 'auto-zju'), answerFanout(roles, { title: 'b4' }))
  await readPaper(z, { path: path.join(SAMPLE, 'sample.docx'), name: '合成样例论文.docx' })
  await chooseFormat(z, { profile: 'zju-graduate' })
  await labelParts(z)
  const zb = await buildPaper(z)
  fs.writeFileSync(path.join(OUT, 'auto-zju.state.json'), JSON.stringify(z.state.get()))
  console.log('auto-zju', JSON.stringify({ pages: zb.pages, check: zb.check, review: zb.review, cover: zb.cover, notTypeset: zb.notTypeset }))
  console.log('tmp', tmp)
}

await main()
