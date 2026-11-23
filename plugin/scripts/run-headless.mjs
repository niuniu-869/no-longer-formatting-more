#!/usr/bin/env node
/**
 * 无界面入口：把固定任务交给 NLFM_DSH_HEADLESS_PROFILE 指定的无界面 profile，跑完按 qa/agentic-1/CONTRACT.md 写 <out>/result.json。
 * 用法：run-headless.mjs --mode <auto|step|check> --paper <文件> [--spec <文件>] [--sample <文件>] [--profile <id>] --out <目录> [--reuse-format <目录>]
 * 在项目根目录运行（NLFM_ENGINE 默认指向 ./engine/src/index.ts）。密钥和端点由调用方的环境提供，这里不读不写。
 * 环境变量：NLFM_DSH_HEADLESS_PROFILE（必填：装好本插件的无界面 dsh profile）。
 */
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, extname, join, relative, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { performance } from 'node:perf_hooks'
import { inputNames } from './input-names.mjs'

const args = process.argv.slice(2)
const get = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
const mode = get('--mode') ?? 'auto'
const paper = get('--paper')
let spec = get('--spec')
let sample = get('--sample')
const profile = get('--profile')
const outArg = get('--out')
const reuse = get('--reuse-format') ? resolve(get('--reuse-format')) : undefined
const dshProfile = process.env.NLFM_DSH_HEADLESS_PROFILE
if (!['auto', 'step', 'check'].includes(mode) || !paper || !outArg) {
  console.error('用法：run-headless.mjs --mode <auto|step|check> --paper <文件> [--spec <文件>] [--sample <文件>] [--profile <id>] --out <目录> [--reuse-format <目录>]')
  process.exit(2)
}
if (!dshProfile) {
  console.error('请用 NLFM_DSH_HEADLESS_PROFILE 指定装好本插件的无界面 dsh profile')
  process.exit(2)
}
const out = resolve(outArg)
const started = performance.now()
// 墙钟起点：和插件在 stage-timing.json 里记的各段起止（Date.now()）是同一把尺子
const startedWall = Date.now()
await mkdir(out, { recursive: true })
const runCwd = join(out, 'work')
await mkdir(runCwd, { recursive: true })
const readJson = async (file) => { try { return JSON.parse(await readFile(file, 'utf8')) } catch { return undefined } }

// 复用格式：缓存放在产出它的那次运行的 out/format-cache；没给规范时用那次运行留下的规范副本（内容相同就命中缓存）
const prior = reuse ? await readJson(join(reuse, 'result.json')) : undefined
// 规范的原名（P13：format.json 记下原名和哈希，收尾时和这里核对）；用上次运行留下的副本时取那次记的原名
const specGiven = spec
if (reuse && !spec && prior?.format?.specFile && existsSync(join(reuse, prior.format.specFile))) spec = join(reuse, prior.format.specFile)
const specOrig = spec ? (specGiven ? basename(specGiven) : (prior?.format?.specName ?? basename(spec))) : undefined
const sampleOrig = sample ? basename(sample) : undefined
const sha256 = async (f) => createHash('sha256').update(await readFile(f)).digest('hex')
const specSha = spec ? await sha256(resolve(spec)) : undefined
if (reuse && !sample && prior?.format?.sampleFile && existsSync(join(reuse, prior.format.sampleFile))) sample = join(reuse, prior.format.sampleFile)
const cacheDir = join(reuse ?? out, 'format-cache')
const paperCacheDir = join(reuse ?? out, 'paper-cache')
// 规范、范文留一份副本在本次 out 里（公开的学校文件），下一次 --reuse-format 指向这里时照用
await mkdir(join(out, 'format-src'), { recursive: true })
const specFile = spec ? `format-src/spec${extname(spec).toLowerCase()}` : undefined
const sampleFile = sample ? `format-src/sample${extname(sample).toLowerCase()}` : undefined
if (spec && resolve(spec) !== join(out, specFile)) await copyFile(resolve(spec), join(out, specFile))
if (sample && resolve(sample) !== join(out, sampleFile)) await copyFile(resolve(sample), join(out, sampleFile))

// 论文、规范、范文复制进会话工作目录，任务里只写短文件名（模型抄长路径容易出错，所以统一用短文件名）；
// 三个文件名互不相同（P14 第 7 项：论文叫 sample.docx、范文又是 Word 时，以前范文把论文覆盖了）
const names = inputNames({ paper, ...(spec ? { spec } : {}), ...(sample ? { sample } : {}) })
const paperName = names.paper
await copyFile(resolve(paper), join(runCwd, paperName))
const specName = names.spec
const sampleName = names.sample
if (spec) await copyFile(resolve(spec), join(runCwd, specName))
if (sample) await copyFile(resolve(sample), join(runCwd, sampleName))
const fmtArgs = [specName ? `spec=${specName}` : '', sampleName ? `sample=${sampleName}` : '', profile ? `profile=${profile}` : ''].filter(Boolean).join('，')
const common = [
  '这是无界面验收，没有真人在看：用户已经事先同意所有步骤都继续，要用户定的事一律按推荐的默认选项（现在这样），不用调用 nlfm_decide。',
  '工具报错时不要换别的工具或别的参数反复重试：同一个工具最多再调一次，还错就停下，用一句话报告卡在哪一步。',
  '全部做完后只回一行 JSON 摘要（页数、通过/不通过/没量的项数），不复述论文正文，然后结束。',
]
const task = (mode === 'check'
  ? [
      `只帮我查：要查的论文是 ${paperName}。`,
      `依次调用 nlfm_prepare（file=${paperName}${fmtArgs ? `，${fmtArgs}` : ''}）→ nlfm_loop → nlfm_deliver。准备段会并发认 PDF 每行和拆格式；循环段逐项量并按部位复核；交付段交检查报告。每个工具只调一次。`,
      ...common,
    ]
  : mode === 'auto'
    ? [
        `一键排完：论文是 ${paperName}。`,
        `依次调用 nlfm_prepare（file=${paperName}${fmtArgs ? `，${fmtArgs}` : ''}）→ nlfm_loop → nlfm_deliver。三段会自动连续执行，最后交付最后一轮重排的 PDF 和 Word。`,
        ...common,
      ]
    : [
        `一步步来：论文是 ${paperName}。`,
        `依次调用 nlfm_prepare（file=${paperName}${fmtArgs ? `，${fmtArgs}` : ''}）→ nlfm_loop → nlfm_loop → nlfm_deliver，每段之后用一句话说结果；无界面验收直接继续，不要停下来问用户。`,
        '一步步来的 nlfm_loop 第一次排完第一遍就停下（结果里 paused 为 true），这时直接再调一次 nlfm_loop 接着查证并改；第二次不再停。',
        ...common,
      ]).join('\n')

const spawnedWall = Date.now()
const run = await new Promise((resolveRun) => {
  const child = spawn('dsh', ['--profile', dshProfile, '--json', task], {
    cwd: runCwd,
    env: {
      ...process.env,
      NLFM_ENGINE: process.env.NLFM_ENGINE ?? resolve(process.cwd(), 'engine/src/index.ts'),
      NLFM_MODE: mode,
      NLFM_FORMAT_CACHE: cacheDir,
      NLFM_PAPER_CACHE: process.env.NLFM_PAPER_CACHE ?? paperCacheDir,
      ...(reuse ? { NLFM_REUSE_FORMAT_DIR: reuse } : {}),
      ...(profile ? { NLFM_PROFILE: profile } : {}),
      // 调用方绑定的输入（P13 第 1 类）：论文、规范、范文就是这几个文件，模型传的参数换不掉
      NLFM_BOUND_INPUTS: JSON.stringify({
        paper: { path: join(runCwd, paperName), name: paperName },
        ...(specName ? { spec: { path: join(runCwd, specName), name: specOrig } } : {}),
        ...(sampleName ? { sample: { path: join(runCwd, sampleName), name: sampleOrig } } : {}),
        ...(profile ? { profile } : {}),
      }),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''; let stderr = ''
  child.stdout.on('data', (x) => { stdout += x })
  child.stderr.on('data', (x) => { stderr += x })
  child.on('close', (code) => resolveRun({ code: code ?? 1, stdout, stderr }))
})
const endedWall = Date.now()
await writeFile(join(out, 'events.jsonl'), run.stdout)
await writeFile(join(out, 'stderr.txt'), run.stderr.split('\n').slice(-200).join('\n'))

const events = run.stdout.trim().split('\n').filter(Boolean).flatMap((line) => { try { return [JSON.parse(line)] } catch { return [] } })
const session = events.find((e) => e.type === 'session')?.sessionId
const calls = events.filter((e) => e.type === 'tool_call')
const resultsOf = new Map(events.filter((e) => e.type === 'tool_result').map((e) => [e.callId, e]))

// 会话目录：<work>/.nlfm/<会话 id>/（没拿到会话 id 时取最新的一个）
let dir = session ? join(runCwd, '.nlfm', session) : undefined
if (!dir || !existsSync(dir)) {
  const base = join(runCwd, '.nlfm')
  const subs = existsSync(base) ? await readdir(base, { withFileTypes: true }) : []
  const dated = await Promise.all(subs.filter((d) => d.isDirectory()).map(async (d) => ({ p: join(base, d.name), t: (await stat(join(base, d.name))).mtimeMs })))
  dir = dated.sort((a, b) => b.t - a.t)[0]?.p
}
const inDir = async (name) => (dir ? readJson(join(dir, name)) : undefined)
const rel = (name) => (dir && existsSync(join(dir, name)) ? relative(out, join(dir, name)) : null)

const agents = (await inDir('agents.json')) ?? {}
const build = await inDir('build.json')
const checkRec = await inDir('check.json')
const selftestRec = await inDir('selftest.json')
const formatRec = await inDir('format.json')
const profileRec = await inDir('profile.json')
const state = await inDir('state.json')
const stageTiming = (await inDir('stage-timing.json')) ?? {}
const honestRec = await inDir('honest.json')
const preflightRec = await inDir('preflight.json')

// 主工具最后一次调用成功没有
const mainTool = 'nlfm_deliver'
const lastMain = calls.filter((c) => c.tool === mainTool).at(-1)
const mainOk = lastMain ? resultsOf.get(lastMain.callId)?.status === 'completed' : false
const need = mode === 'check' ? ['check.json'] : ['out.pdf', 'out.docx', 'check.json', 'selftest.json']
const missing = need.filter((f) => !rel(f))
const formatOk = formatRec?.ok !== false
// 交付物必须是排版循环最后一次用上的那次排版（build.json：out.pdf 是第 typesetRound 次排的，循环用上的是第 finalRound 次）
const finalOk = mode === 'check' || build?.finalRound === undefined || build?.typesetRound === build?.finalRound
// 一键排完、一步步来：正文要和原稿对得上（P13 第 3 类）
const textOk = mode === 'check' || build?.textSame === true
// 拆格式读的就是调用方交的规范（P13 第 1 类）：format.json 记的原名和哈希要和这里交的一致；用内置档案（没有规范）时不查
const bindWhy = !spec || !formatRec ? '' : formatRec.specSha256 !== specSha ? `拆格式读的规范不是调用方交的那个（哈希 ${String(formatRec.specSha256 ?? '没记').slice(0, 12)}，应为 ${specSha.slice(0, 12)}）` : formatRec.spec !== specOrig ? `拆格式记的规范名“${formatRec.spec}”不是调用方交的“${specOrig}”` : ''
const bindOk = !bindWhy
// 交付前代码核对（P14 第 6 项）：编号、文字层没过的（排版造成的）不算成功；只帮我查不排版，不查
const preflightOk = mode === 'check' || (preflightRec ? preflightRec.ok === true && !(preflightRec.notChecked?.length) : false)
// 会话实际跑的功能要和要求的一致：profile 的插件配置把功能写死了的（冒烟真跑：DeepSeek profile 写死 mode: auto，一步步来、只帮我查都按一键排完跑了），整次不算
const modeOk = !state?.mode || state.mode === mode
const ok = run.code === 0 && mainOk && missing.length === 0 && formatOk && finalOk && textOk && bindOk && preflightOk && modeOk


/** 拆格式的每一份（拆成几份的部位组按份，否则按部位组）。 */
function unitsOf(rec) {
  return (rec?.areas ?? []).flatMap((a) => (a.chunks?.length ? a.chunks : [a]))
}
/** 代码退回子 agent 的次数：一次派回来的问题里有不是“没交”的。 */
function returnsOf(rec) {
  let n = 0
  for (const u of unitsOf(rec)) for (const ps of u.problems ?? []) if (ps.some((p) => !/没交|没有调用 structured_output|撤下/.test(p))) n += 1
  return n
}
function countBy(xs, f) { const o = {}; for (const x of xs) { const k = f(x); o[k] = (o[k] ?? 0) + 1 } return o }

const steps = ['prepare', 'loop', 'deliver']
const stepDone = (s) => (s === 'prepare' ? !!rel('profile.json') && (mode === 'check' ? !!rel('recognize.json') || /\.docx$/i.test(paper) : !!rel('raw.json')) : s === 'loop' ? !!rel('check.json') && (mode === 'check' || !!rel('out.pdf')) : s === 'deliver' ? (mode === 'check' ? !!rel('check.json') : !!rel('out.pdf')) : false)
const stage = ok ? 'done' : (steps.find((s) => !stepDone(s)) ?? (run.code === 0 ? 'deliver' : 'failed'))
const toolError = calls.map((c) => resultsOf.get(c.callId)).find((r) => r && r.status === 'error')
const error = ok ? null : {
  stage,
  message: String(
    !modeOk ? `会话跑的功能是 ${state.mode}，要求的是 ${mode}：dsh profile 的插件配置要读 NLFM_MODE`
      : !mainOk && toolError ? toolError.result ?? '工具调用失败'
      : missing.length ? `缺产物：${missing.join('、')}`
      : !formatOk ? `拆格式未完成：${(formatRec?.unprovidedAreas ?? []).join('、') || '规范来源格式项为 0'}`
      : !finalOk ? `交付的不是最后一轮的排版（out.pdf 第 ${build?.typesetRound} 轮，循环用上第 ${build?.finalRound} 轮）`
      : !bindOk ? bindWhy
      : !textOk ? `正文和原稿对不上${build?.textDiff?.where?.length ? `：${build.textDiff.where.slice(0, 5).join('；')}` : ''}`
      : !preflightOk ? `交付前核对没过：${preflightRec ? [...(preflightRec.issues ?? []).filter((x) => x.owner === 'typeset').slice(0, 4).map((x) => x.what), ...(preflightRec.notChecked ?? [])].join('；') : '没做'}`
        : run.code !== 0 ? (run.stderr.trim().split('\n').at(-1) || 'dsh 非 0 退出') : '主工具没有调用或没有成功',
  ).slice(0, 400),
}

// 子 agent：每步起了几个、交了几个、超时几个（谁）、没起来几个、返工几次。agents.json 的顶层是各步的总账，rounds 是排版循环每一轮的账，slots 是名额池
const STEP_KEYS = ['read', 'format', 'recognize', 'label', 'build', 'selftest', 'check']
const stepSummary = (v) => (v ? { started: v.started, delivered: v.delivered, timedOut: v.timedOut.length, timedOutWho: v.timedOut, failed: v.failed.length, failedWho: v.failed, notStarted: (v.notStarted ?? []).length, notStartedWho: v.notStarted ?? [], rework: v.rework, ...(v.errorRetries ? { errorRetries: v.errorRetries } : {}), ...(v.redispatched ? { redispatched: v.redispatched } : {}), ...(v.cancelled?.length ? { cancelledWho: v.cancelled } : {}), budgetMs: v.budgetMs, agentMs: v.agentMs, ...(v.queuedMs === undefined ? {} : { queuedMs: v.queuedMs }), ...(v.ms === undefined ? {} : { ms: v.ms }) } : null)
let total = 0; let rework = 0; let timedOut = 0; let notStarted = 0
for (const k of STEP_KEYS) {
  const v = agents[k]
  if (!v) continue
  total += v.started; rework += v.rework; timedOut += v.timedOut.length; notStarted += (v.notStarted ?? []).length
}
// 各段用时：stage-timing.json 记每段工具的起止；旧格式只有毫秒数
const stageOf = (k) => { const v = stageTiming[k]; return typeof v === "number" ? { ms: v } : (v ?? null) }
const prepT = stageOf("prepare"); const loopT = stageOf("loop"); const delivT = stageOf("deliver")
const loopRec = build?.loop?.rounds ?? []
const roundTiming = loopT?.rounds ?? []
const roundAgents = agents.rounds ?? []
const roundNos = [...new Set([...loopRec.map((r) => r.round), ...roundTiming.map((r) => r.round), ...roundAgents.map((r) => r.round)])].sort((a, b) => a - b)
const rounds = mode === 'check'
  ? [{ round: 1, ms: loopT?.ms ?? null, subagents: { ...(agents.selftest ? { selftest: stepSummary(agents.selftest) } : {}), ...(agents.check ? { check: stepSummary(agents.check) } : {}) } }]
  : roundNos.map((n) => {
      const rec = loopRec.find((r) => r.round === n)
      const t = roundTiming.find((r) => r.round === n)
      const a = roundAgents.find((r) => r.round === n)
      return {
        round: n,
        ms: t?.ms ?? null,
        parts: t?.parts ?? null,
        typeset: rec?.typeset ?? null,
        reviewed: rec?.reviewed ?? [],
        changes: rec?.changes ? { applied: rec.changes.applied.length, custom: rec.changes.custom.length, rejected: rec.changes.rejected.length, list: [...rec.changes.applied, ...rec.changes.custom], ...(rec.changes.kept ? { kept: rec.changes.kept, dropped: rec.changes.dropped ?? [] } : {}), ...(rec.changes.adopted ? { adopted: rec.changes.adopted } : {}) } : null,
        unresolved: rec?.unresolved ?? null,
        ...(rec?.stop ? { stop: rec.stop } : {}),
        subagents: Object.fromEntries(Object.entries(a?.steps ?? {}).map(([k, v]) => [k, stepSummary(v)])),
      }
    })
const byStep = {
  prepare: { read: stepSummary(agents.read), format: stepSummary(agents.format), recognize: stepSummary(agents.recognize), ms: prepT?.ms ?? null },
  loop: { label: stepSummary(agents.label), build: stepSummary(agents.build), selftest: stepSummary(agents.selftest), ...(agents.check ? { check: stepSummary(agents.check) } : {}), rounds, ms: loopT?.ms ?? null, ...(build?.loop?.stopText ? { stop: build.loop.stopText } : {}) },
  deliver: { ms: delivT?.ms ?? null },
}
// ms.steps：按墙钟把总用时切成三段（准备段的工具结束为界、循环段的工具结束为界），三段相加就是总用时；
// 段里含排版员模型决定调下一个工具的时间。ms.tools 是插件量的三段工具本身的用时，ms.overhead 是总用时减去三段工具（dsh 启动、模型几轮）。
const totalWall = endedWall - startedWall
const cut = (t) => (t?.endedAt ? Math.min(endedWall, Math.max(startedWall, t.endedAt)) : undefined)
const bPrep = cut(prepT); const bLoop = cut(loopT)
const msSteps = {
  prepare: bPrep !== undefined ? bPrep - startedWall : null,
  loop: bLoop !== undefined ? bLoop - (bPrep ?? startedWall) : null,
  deliver: bLoop !== undefined || bPrep !== undefined ? endedWall - (bLoop ?? bPrep) : null,
}
const msTools = { prepare: prepT?.totalMs ?? prepT?.ms ?? null, loop: loopT?.totalMs ?? loopT?.ms ?? null, deliver: delivT?.totalMs ?? delivT?.ms ?? null }
const toolSum = Object.values(msTools).reduce((n, x) => n + (x ?? 0), 0)

const summary = checkRec?.summary
const check = summary
  ? { status: summary.fail > 0 ? 'fail' : summary.unmeasured > 0 ? 'unmeasured' : 'pass', pass: summary.pass, fail: summary.fail, unmeasured: summary.unmeasured, measured: summary.pass + summary.fail }
  : null

const selftest = Array.isArray(selftestRec)
  ? Object.fromEntries(selftestRec.map((x) => [x.part, { checked: x.checked, issues: x.found, fixed: x.changed, remaining: x.remaining ?? [], mentions: x.mentions ?? [], ...(x.fallback ? { fallback: true } : {}) }]))
  : null

const asks = (state?.asks ?? []).map((a) => ({ id: a.id, question: a.title, options: (a.options ?? []).map((o) => o.label), chosen: a.chosen ?? a.options?.[0]?.id ?? null, auto: !a.chosen }))

const sourceKinds = { spec: 0, sample: 0, default: 0, user: 0 }
for (const it of profileRec?.items ?? []) sourceKinds[it.source?.kind] = (sourceKinds[it.source?.kind] ?? 0) + 1
const format = profileRec
  ? {
      items: profileRec.items?.length ?? 0,
      sourceKinds,
      reused: formatRec?.reused === true,
      ok: formatRec?.ok !== false,
      ...(formatRec?.unprovidedAreas?.length ? { unprovidedAreas: formatRec.unprovidedAreas } : {}),
      cacheKey: formatRec?.cacheKey ? `sha256:${formatRec.cacheKey}` : null,
      profile: profileRec.id,
      ...(specFile ? { specFile, specName: specOrig, specSha256: specSha, specBound: bindOk } : {}),
      ...(sampleFile ? { sampleFile } : {}),
      ...(reuse ? { reuseFrom: relative(out, reuse) || '.' } : {}),
      // P14：代码归一了几处写法、拿掉（没拆出来）几项、退回子 agent 几次（只有红线）、带 ref 的项复量结果、后台拆格式并进循环的
      normalized: formatRec?.normalized?.length ?? 0,
      notExtracted: formatRec?.droppedItems?.length ?? 0,
      returned: returnsOf(formatRec),
      remeasured: countBy(formatRec?.remeasured ?? [], (x) => x.status),
      // 模型服务拒收了规范里的文字（P15）：哪些部位、拿掉了哪几段、拒收了几次、排查派了几个小子 agent
      ...(formatRec?.rejected ? { rejected: formatRec.rejected } : {}),
      ...(formatRec?.background ? { background: true, unitsDelivered: unitsOf(formatRec).filter((u) => u.delivered).length, unitsTotal: unitsOf(formatRec).length, deliveredAfterPrepare: unitsOf(formatRec).filter((u) => u.deliveredAt && formatRec.returnedAt && u.deliveredAt > formatRec.returnedAt).length, mergesInLoop: (build?.loop?.formatMerges ?? []).filter((m) => m.accepted).length,
        // 后交的格式（P15 续）：并进来的改动几处、没并进去的规范项几项和为什么（整批没收的、退回的、按部位分开试没收的）
        lateChanged: (build?.loop?.formatMerges ?? []).reduce((n, m) => n + (m.items ?? 0), 0),
        notMergedItems: (build?.loop?.formatMerges ?? []).reduce((n, m) => n + (m.rejectedItems?.length ?? 0), 0),
        notMergedWhy: [...new Set((build?.loop?.formatMerges ?? []).flatMap((m) => (m.rejectedItems ?? []).map((x) => String(x.why ?? m.why ?? '').slice(0, 120))))].slice(0, 5),
        isolated: (build?.loop?.formatMerges ?? []).filter((m) => m.isolated).map((m) => ({ accepted: m.isolated.accepted, rejected: m.isolated.rejected.map((x) => x.areas), tries: m.isolated.tries })),
        layoutFixed: (build?.loop?.formatMerges ?? []).flatMap((m) => m.layoutFixed ?? []).slice(0, 10) } : {}),
      ...(formatRec?.template ? { template: formatRec.template } : {}),
    }
  : null

const usageEvent = events.filter((e) => e.type === 'usage').at(-1)?.usage
// 实际用的模型：从这次运行的 dsh 会话日志里读（P14：以前写死了模型名，换了 profile 也记成同一个）。
// 会话日志在 <DSH_HOME>/profiles/<profile>/data/sessions/<工作目录编码>/<会话>/session.v4.jsonl.zstd；只取 provider 和 model 两个字段。
function modelsUsed() {
  const root = join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'profiles', dshProfile, 'data', 'sessions')
  const tag = `${runCwd.replace(/[^A-Za-z0-9_]+/g, '-')}`
  const out = { main: null, children: {} }
  let dirs = []
  try { dirs = existsSync(root) ? spawnSync('ls', [root], { encoding: 'utf8' }).stdout.split('\n').filter((d) => d && d.includes(tag.replace(/^-+|-+$/g, ''))) : [] } catch { dirs = [] }
  for (const d of dirs) {
    let subs = []
    try { subs = spawnSync('ls', [join(root, d)], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean) } catch { subs = [] }
    for (const sub of subs) {
      const f = join(root, d, sub, 'session.v4.jsonl.zstd')
      if (!existsSync(f)) continue
      const text = spawnSync('zstd', ['-dc', f], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 }).stdout ?? ''
      const m = /"provider":"([^"]+)","model":"([^"]+)"/.exec(text) ?? /"model":"([^"]+)"/.exec(text)
      if (!m) continue
      const effort = /"reasoningEffort":"([^"]+)"/.exec(text)?.[1]
      const name = `${m.length > 2 ? `${m[1]}/${m[2]}` : m[1]}${effort ? `/${effort}` : ''}`
      if (sub === session) out.main = name
      else out.children[name] = (out.children[name] ?? 0) + 1
    }
  }
  return out
}
const models = modelsUsed()
const result = {
  ok,
  mode,
  stage,
  error,
  ms: { total: totalWall, steps: msSteps, tools: msTools, overhead: totalWall - toolSum, spawnMs: spawnedWall - startedWall },
  model: models.main ?? null,
  models: { dshProfile, ...models },
  session: session ?? null,
  subagents: { byStep, total, rework, timedOut, notStarted, ...(agents.slots ? { slots: agents.slots } : {}) },
  files: {
    pdf: mode === 'check' ? rel('input.pdf') : rel('out.pdf'),
    word: mode === 'check' ? rel('input.docx') : rel('out.docx'),
    selftest: rel('selftest.json'),
    format: rel('profile.json'),
    formatRecord: rel('format.json'),
    map: rel('out.map.json'),
    check: rel('check.json'),
    agents: rel('agents.json'),
    ...(mode === 'check' ? { recognize: rel('recognize.json') } : {}),
    // P14：自查三类、交付前核对、排版器用到了哪些格式项、退回旧做法的记录、封面核对
    honest: rel('honest.json'),
    preflight: rel('preflight.json'),
    itemUse: rel('item-use.json'),
    fallbacks: rel('fallbacks.json'),
    coverGuard: rel('build/cover-guard.json'),
  },
  pages: build?.pages ?? checkRec?.pages ?? null,
  textSame: mode === 'check' ? null : (build?.textSame ?? null),
  finalRound: mode === 'check' ? null : (build?.finalRound ?? build?.loopRound ?? 1),
  check,
  selftest,
  asks,
  format,
  timeouts: state?.timeouts ?? [],
  // 自查分三类（P14 第 8 项）：按规范或模板核对通过、规范没写按通行做法排、需要你复核（逐项）
  selfCheck: honestRec ? { pass: honestRec.pass, default: honestRec.default, review: honestRec.review?.length ?? 0, reviewItems: (honestRec.review ?? []).slice(0, 80).map((x) => ({ id: x.id ?? null, part: x.part, prop: x.prop, say: x.say, why: x.why, pages: x.pages })) } : null,
  // 交付前代码核对（P14 第 6 项）：编号（PDF、Word）、文字层（康熙部首、看不见的字）
  preflight: preflightRec ? { ok: preflightRec.ok === true, typesetIssues: (preflightRec.issues ?? []).filter((x) => x.owner === 'typeset').length, sourceIssues: (preflightRec.issues ?? []).filter((x) => x.owner === 'source').length, issues: (preflightRec.issues ?? []).slice(0, 20), counted: preflightRec.counted ?? null, notChecked: preflightRec.notChecked ?? [] } : null,
  // 排版报错后的处置（SPEC 5.4“排版报错进返工环”）：排之前代码规整了什么、每次的报错、谁改的、改了什么；没报错时为 null
  typesetRework: (await inDir('build/typeset-rework.json')) ?? null,
  // 总用时目标 30 分钟（SPEC 5.1）；排版、自测按剩下的时间给预算，超了的如实记
  budget: { targetMs: 30 * 60_000, totalMs: totalWall, over: totalWall > 30 * 60_000, overMs: Math.max(0, totalWall - 30 * 60_000), loopBudgetMs: build?.loop?.budgetMs ?? null, formatBudgetMs: formatRec?.budgetMs ?? null },
  usage: { calls: calls.length, inputTokens: usageEvent?.inputTokens ?? usageEvent?.input ?? null, outputTokens: usageEvent?.outputTokens ?? usageEvent?.output ?? null },
  toolCalls: calls.map((c) => ({ tool: c.tool, status: resultsOf.get(c.callId)?.status ?? null })),
}
await writeFile(join(out, 'result.json'), `${JSON.stringify(result, null, 2)}\n`)
process.stdout.write(`${JSON.stringify({ ok, mode, stage, ms: result.ms, pages: result.pages, textSame: result.textSame, check, subagents: result.subagents, error }, null, 1)}\n`)
process.exit(ok ? 0 : 1)
