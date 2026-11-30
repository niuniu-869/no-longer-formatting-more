/**
 * 右侧「排版」面板的正文：三个功能各一套排列，共用同一套组件和样式。
 * - 一键排完：一整列。没排好时是实时进度条与三轮进度墙；排好后顶部一键下载PDF/Word/复核清单，接着是要你定的事、需要你复核清单、四样过目、进度墙、成品页面、格式清单。
 * - 一步步来：上面是步骤条、停顿处继续按钮和成品页面，下面是需要你复核清单、要你定的事、四样过目和可点击“改”的完整格式清单。
 * - 只帮我查：查PDF时上面是你的PDF（红字标不符），查Word时全高展示逐项可读报告（规范要求、Word实测值、所在节/段），绝不留空白面板。
 */
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist'
import { groupItems, partName } from '../groups.ts'
import { pageEntries, type Spot } from '../locate.ts'
import {
  type Ask, type CheckResult, type CoverField, type CoverState, type FormatItem, type HonestReviewItem, type LeftOutBlock, type MissedNote, MODE_LABELS, type Mode, type Output, type QuickFixState, type ReviewNote, type Round, type SessionState, type Slip,
} from '../shared.ts'
import { EDITABLE_PROPS, presetsForProp } from '../useredit.ts'
import { dismissSubagentPopovers, syncPanelRootTopOffset, triggerHostNewSession, triggerHostOpenSettings } from './host.ts'
import css from './Panel.module.css'
import { checkModelPreflight, clearPdfCache, downloadUrl, loadPdf } from './pdf.ts'
import {
  badDimKeys, checkTally, extractWordWhere, headline, honestClauseBadge, humanizeCheckWhy, humanizeHonestSay, humanizeHonestWhy, humanizePartName, humanizeReviewWhere,
  humanizeRoundAbout, humanizeSlipText, humanizeWordText, isStoppedMidway, isVerifyRoundDone, isWordCheckState, locateItem, numbersLine, pageDims, pageMarks,
  partSize, pendingAsks, plainWords, resultIndex, retryBannerOf, sourceLegend, sourceTag, spread, STATUS_TEXT, STATUS_TONE, STEP_BAR, tightenCjkSpacing, whereText,
} from './view.ts'

export const cx = (...names: (string | false | undefined | null)[]): string => names.filter(Boolean).join(' ')

/** 面板外面接进来的动作。 */
export interface WorkbenchActions {
  answer(ask: string, option: string | null): void
  /** 存改过的封面栏目值，再请排版员重排；返回替你在对话里说了没有。 */
  cover?(values: Record<string, string>, labels: string[]): Promise<boolean>
  /** 存补录的缺失提交项或非正式表情清理指令，再请排版员重排。 */
  quickFix?(
    patch: { titleEn?: string; abstractEn?: string; keywordsEn?: string; keywordsZh?: string; stripEmoji?: boolean },
    labels: string[],
  ): Promise<boolean>
  /** 面板上点改一条格式项；rebuildAfter 为 true 时同时通知排版员按新格式重排。 */
  editFormat?(
    edit: { id: string; partLabel: string; prop: string; value: string },
    rebuildAfter: boolean,
  ): Promise<{ ok: true; relayed?: boolean } | { ok: false; error: string }>
  /** 停止后恢复继续，或一步步来点按钮进下一段。 */
  continueRun?(text: string): Promise<boolean>
  /** 点击“换功能请新建会话”；返回 true 表示已通过宿主 SPA 创建新会话，无需走链接默认跳转。 */
  newSession?(): boolean
  /** 窄屏全屏打开右侧面板时，一键收起面板回到左侧对话。 */
  closePanel?(): void
  /** 点了选项以后：auto 面板会替你在对话里发一句话；manual 要你自己在对话里跟排版员说一声。 */
  relay?: 'auto' | 'manual'
}

interface Located {
  id: string
  spot: Spot
  seq: number
  bad: boolean
  /** 只翻到那一页，不画框（要你看的事或需要你复核里只知道页码的）。 */
  pageOnly?: boolean
}

export function Workbench({
  state,
  actions,
  sessionRunning,
  mobileOpen,
  panelRef,
}: {
  state: SessionState
  actions: WorkbenchActions
  sessionRunning?: boolean
  mobileOpen?: boolean
  panelRef?: { current: HTMLDivElement | null }
}) {
  const rootRef = useRef<HTMLDivElement>(null)
  const [numbers, setNumbers] = useState(false)
  const [located, setLocated] = useState<Located>()
  const [now, setNow] = useState(() => Date.now())
  const isLive = sessionRunning === true || !!state.activeStage

  // 桌面端精确测量 .root 的视口 top 写入 --nlfm-top，确保内部滚动容器拥有真实可滚高度
  useEffect(() => {
    if (panelRef) panelRef.current = rootRef.current
    const sync = () => syncPanelRootTopOffset(rootRef.current)
    sync()
    if (typeof window === 'undefined') return undefined
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [state.mode, state.step, panelRef])

  // 会话正在运行时每秒刷新一次已用时间，消除“进度长时间停在0%像卡死”的焦虑
  useEffect(() => {
    if (!isLive) return undefined
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [isLive])

  const results = useMemo(() => resultIndex(state.output?.report), [state.output?.report])
  const items = state.profile.items
  const map = state.output?.map
  const spots = useMemo(() => new Map(items.map((it) => [it.id, map ? locateItem(it, results.get(it.id), map) : undefined])), [items, results, map])
  const pick = (id: string) => {
    const spot = spots.get(id)
    if (spot) setLocated((l) => ({ id, spot, seq: (l?.seq ?? 0) + 1, bad: results.get(id)?.status === 'fail' }))
  }
  const jump = (n: ReviewNote, key: string) => {
    const seg = n.block ? map?.find((e) => e.id === n.block)?.segments[0] : undefined
    const y = seg?.baselines[0]
    if (seg && y !== undefined) setLocated((l) => ({ id: key, spot: { page: seg.page, y, yEnd: seg.baselines.at(-1) ?? y, x0: seg.x0, x1: seg.x1 }, seq: (l?.seq ?? 0) + 1, bad: false }))
    else if (n.page) setLocated((l) => ({ id: key, spot: { page: n.page!, y: 0, yEnd: 0, x0: 0, x1: 0 }, seq: (l?.seq ?? 0) + 1, bad: false, pageOnly: true }))
  }
  const ctx: ViewContext = {
    state,
    results,
    numbers,
    setNumbers,
    located,
    pick,
    jump,
    canPick: (id) => spots.get(id) !== undefined,
    actions,
    sessionRunning,
    now,
  }
  return (
    <div
      ref={rootRef}
      className={css.root}
      data-nlfm-panel=""
      data-nlfm-mode={state.mode}
      data-nlfm-session={state.session}
      data-nlfm-mobile-open={mobileOpen ? 'true' : undefined}
      onPointerDown={() => dismissSubagentPopovers()}
    >
      {state.mode === 'auto' ? <AutoView {...ctx} /> : state.mode === 'step' ? <StepView {...ctx} /> : <CheckView {...ctx} />}
    </div>
  )
}

interface ViewContext {
  state: SessionState
  results: Map<string, CheckResult>
  numbers: boolean
  setNumbers: (v: boolean) => void
  located: Located | undefined
  pick: (id: string) => void
  jump: (n: ReviewNote, key: string) => void
  canPick: (id: string) => boolean
  actions: WorkbenchActions
  sessionRunning: boolean | undefined
  now: number
}

// ---------------------------------------------------------------- 三个功能的排列

function AutoView(c: ViewContext) {
  const { state, sessionRunning } = c
  const running = sessionRunning === true || !!state.activeStage
  const stopped = isStoppedMidway(state, sessionRunning)
  const retry = !running ? retryBannerOf(state, sessionRunning !== undefined ? { sessionRunning } : {}) : undefined
  const verifyDone = isVerifyRoundDone(state)
  // 只有真正不在运行且有了检查结果（进入 deliver 或全部轮次结束），才算排完；重排运行期间展示运行态与上一版预览
  const finished = state.output?.report !== undefined && !running && (state.step === 'deliver' || state.rounds.every((r) => r.status === 'done' || r.status === 'skipped'))
  const hasSearchConfirmAsk = state.asks.some((a) => a.id === 'confirm-searched-spec')
  const runningCaption = verifyDone ? '上一版预览（正在重排）' : '初稿预览（正在复核）'
  return (
    <div className={css.column}>
      <Head c={c} />
      {(finished || (!running && hasSearchConfirmAsk)) && <Asks asks={state.asks} c={c} />}
      {finished && state.output?.honest && state.output.honest.review.length > 0 && <HonestReview list={state.output.honest.review} c={c} />}
      {finished && <AfterBuild c={c} />}
      {finished && <Notes state={state} />}
      {finished && state.output?.selftest && <Selftest results={state.output.selftest} />}
      <RoundsWall rounds={state.rounds} mode={state.mode} step={state.step} hasIntake={!!state.intake} sessionRunning={sessionRunning} activeStage={state.activeStage} turnError={state.turnError} now={c.now} />
      {(finished || (running && state.output && state.output.pages > 0)) && state.output && (
        <PagePreview output={state.output} c={c} caption={finished ? '成品' : runningCaption} />
      )}
      {finished && state.output && (
        <>
          <ListHead c={c}>格式清单</ListHead>
          <FormatList c={c} open={(st) => st.fail > 0} />
        </>
      )}
      {!finished && (
        <p className={css.foot} data-nlfm-foot={retry && retry.kind !== 'paused' ? 'retry' : stopped ? 'paused' : 'live'}>
          {retry && retry.kind !== 'paused'
            ? '当前未跑通；点击上方「一键重试」即可直接继续，不用重传文件。'
            : stopped
              ? '当前已暂停；点击上方「继续往下走」即可接着排版。'
              : state.step === 'intake' && !running && !state.intake
                ? '把论文（Word或Markdown）作为附件发给排版员，说一句“排吧”。'
                : '正在后台自动排版，你可以先忙别的，排好后这里就能直接下载PDF和Word。'}
        </p>
      )}
    </div>
  )
}

function StepView(c: ViewContext) {
  const { state } = c
  const running = c.sessionRunning === true || !!state.activeStage
  const verifyDone = isVerifyRoundDone(state)
  const hasPdfPreview = !!state.output && state.output.pages > 0
  const previewCaption = running ? (verifyDone ? '上一版预览（正在重排）' : '初稿预览（正在复核）') : '成品'
  return (
    <div className={hasPdfPreview ? css.split : css.column}>
      <Head c={c}>
        <ol className={css.steps} aria-label="步骤">
          {STEP_BAR.map((s, i) => {
            const visibleStep = state.step === 'content' ? 'verify' : state.step
            const at = STEP_BAR.findIndex((x) => x.id === visibleStep)
            const done = at > i || state.step === 'deliver'
            return (
              <li key={s.id} className={cx(done && css.done, at === i && state.step !== 'deliver' && css.now)} aria-current={at === i ? 'step' : undefined}>
                <span className={css.n}>{done ? '✓' : i + 1}</span>{s.label}
              </li>
            )
          })}
        </ol>
      </Head>
      {hasPdfPreview && state.output && <PagePreview output={state.output} c={c} caption={previewCaption} />}
      <div className={hasPdfPreview ? css.listScroll : undefined}>
        {(c.sessionRunning === true || !!state.activeStage) && !hasPdfPreview && (
          <RoundsWall rounds={state.rounds} mode={state.mode} step={state.step} hasIntake={!!state.intake} sessionRunning={c.sessionRunning} activeStage={state.activeStage} now={c.now} />
        )}
        <Asks asks={state.asks} c={c} />
        {state.output?.honest && state.output.honest.review.length > 0 && <HonestReview list={state.output.honest.review} c={c} />}
        <AfterBuild c={c} />
        <Notes state={state} />
        {state.output?.selftest && <Selftest results={state.output.selftest} />}
        {state.step === 'content' && <Structure state={state} open />}
        {state.profile.items.length > 0 && (
          <>
            <ListHead c={c}>逐项对照：规范怎么说、出处、过没过{c.actions.editFormat ? '（点「改」可调）' : ''}</ListHead>
            <FormatList c={c} open={(st, i) => st.fail > 0 || (i === 0 && state.step !== 'content')} />
          </>
        )}
        {state.step !== 'content' && <Structure state={state} open={false} />}
      </div>
    </div>
  )
}

function Notes({ state }: { state: SessionState }) {
  const notes = [...(state.timeouts ?? []).map((t) => humanizeSlipText(t) ?? t), ...(state.output?.warnings ?? [])]
  if (!notes.length) return null
  return (
    <Group title={`排版与导出提醒${notes.length}条`} right="点开看" initiallyOpen={false}>
      <ul className={css.notes} data-nlfm-notes="">
        {notes.map((n, i) => <li key={i}>{n}</li>)}
      </ul>
    </Group>
  )
}

function Selftest({ results }: { results: NonNullable<Output['selftest']> }) {
  return (
    <Group title="按部位复核记录" right={`${results.length}个部位`} initiallyOpen={false}>
      <ul className={css.notes} data-nlfm-selftest="">
        {results.map((r) => (
          <li key={r.part}>
            <b>{humanizePartName(r.label ?? r.part)}</b>：查了{r.checked}项，发现{r.found}项，改了{r.changed}项{r.report ? `；${humanizeWordText(r.report)}` : ''}
          </li>
        ))}
      </ul>
    </Group>
  )
}

function Structure({ state, open }: { state: SessionState; open: boolean }) {
  if (!state.paper.parts.length) return null
  return (
    <Group title="论文的结构" right={`${state.paper.parts.length}部分`} initiallyOpen={open}>
      <ul className={css.parts}>
        {state.paper.parts.map((p) => (
          <li key={p.id}>{p.title}<em className={p.note ? css.warn : undefined}>{p.note ?? `${p.blocks}块`}</em></li>
        ))}
      </ul>
    </Group>
  )
}

function CheckView(c: ViewContext) {
  const { state, results } = c
  const items = state.profile.items
  const fails = items.filter((it) => results.get(it.id)?.status === 'fail')
  const count = (s: CheckResult['status']) => items.filter((it) => (results.get(it.id)?.status ?? 'unmeasured') === s).length
  const working = state.step !== 'intake' && !state.output?.report
  const wordMode = isWordCheckState(state)
  const showPdfPreview = !wordMode && !!state.output && state.output.pages > 0

  const listBody = (
    <>
      {working && <RoundsWall rounds={state.rounds} mode={state.mode} step={state.step} sessionRunning={c.sessionRunning} activeStage={state.activeStage} now={c.now} />}
      {state.output?.report && fails.length === 0 && (
        <div className={css.item} data-nlfm-all-pass="">
          <div className={css.tags}><span className={cx(css.tag, css.ok)}>核对完成</span></div>
          <h3>可测量的项目里没有查出不符</h3>
          <p>{wordMode ? '已逐节逐样式比对你的Word文档；下方列出了需要在Word打印预览里人工过一眼的项目。' : '已逐页测量你的PDF；下方列出了无法用尺子自动量的项目，请人工过一眼。'}</p>
        </div>
      )}
      {fails.map((it) => {
        const r = results.get(it.id)!
        const where = whereText(r.where) || (wordMode ? extractWordWhere(r) : '')
        const src = sourceTag(it)
        const measuredText = wordMode && r.measured !== undefined ? humanizeWordText(String(r.measured)) : ''
        const whyText = r.why ? humanizeCheckWhy(r.why) : ''
        return (
          <div key={it.id} className={cx(css.item, css.fail, c.located?.id === it.id && css.sel)} data-nlfm-fail={it.id}>
            <div className={css.tags}>
              <span className={cx(css.tag, css.fail)}>不符</span>
              {where && <span className={cx(css.tag, css.plain)}>{where}</span>}
              <span className={cx(css.tag, css[src.tone])} title={src.title}>{src.text}</span>
            </div>
            <h3>
              {c.canPick(it.id) ? <button type="button" onClick={() => c.pick(it.id)}>{partName(it.part)}　{it.say}</button> : <>{partName(it.part)}　{it.say}</>}
            </h3>
            {measuredText && <p className={css.wordMeasured}><b>Word实测：</b>{measuredText}</p>}
            {whyText && <p>{whyText}</p>}
            {c.numbers && !wordMode && <p className={css.rowNums}>{numbersLine(it, r)}</p>}
          </div>
        )
      })}
      {state.output?.honest && state.output.honest.review.length > 0 && <HonestReview list={state.output.honest.review} c={c} />}
      <Asks asks={state.asks} c={c} />
      {state.output?.selftest && wordMode && <Selftest results={state.output.selftest} />}
      {state.output?.report && <ListHead c={c}>其余各项</ListHead>}
      {state.output?.report && (
        <>
          <Group title={`没量的${count('unmeasured')}项`} right={wordMode ? 'Word源文件看不出分页，请看打印预览' : '不算通过，要你自己看一眼'} initiallyOpen={false}>
            <FormatList c={c} only="unmeasured" flat />
          </Group>
          <Group title={`通过的${count('pass')}项`} right="点开看" initiallyOpen={false}>
            <FormatList c={c} only="pass" flat />
          </Group>
        </>
      )}
    </>
  )

  if (!showPdfPreview) {
    return (
      <div className={css.column} data-nlfm-word-check={wordMode ? 'true' : undefined}>
        <Head c={c} />
        {listBody}
      </div>
    )
  }

  return (
    <div className={css.split}>
      <Head c={c} />
      {state.output && <PagePreview output={state.output} c={c} caption="你的PDF" />}
      <div className={css.listScroll}>{listBody}</div>
    </div>
  )
}

// ---------------------------------------------------------------- 顶部（含下载栏、实时耗时、暂停恢复、一步步来推进）

function formatDuration(ms: number): string {
  const s = Math.max(1, Math.floor(ms / 1000))
  if (s < 60) return `${s}秒`
  const m = Math.floor(s / 60)
  const rem = s % 60
  return rem ? `${m}分${rem}秒` : `${m}分`
}

function Head({ c, children }: { c: ViewContext; children?: ReactNode }) {
  const { state, sessionRunning, now } = c
  const { title, sub } = headline(state, sessionRunning !== undefined ? { sessionRunning } : {})
  const report = state.output?.report
  const honest = state.output?.honest
  const waiting = pendingAsks(state.asks).length
  const check = state.mode === 'check'
  const running = sessionRunning === true || !!state.activeStage
  const stopped = isStoppedMidway(state, sessionRunning)
  const retryBanner = !running ? retryBannerOf(state, sessionRunning !== undefined ? { sessionRunning } : {}) : undefined
  const [resuming, setResuming] = useState(false)
  const [manualTip, setManualTip] = useState('')

  useEffect(() => {
    if (running) {
      setResuming(false)
      setManualTip('')
    }
  }, [running])

  const earliestRoundStart = useMemo(() => {
    const starts = state.rounds.map((r) => r.startedAt).filter((x): x is number => typeof x === 'number')
    return starts.length ? Math.min(...starts) : undefined
  }, [state.rounds])
  const runStart = state.currentRunStartedAt ?? state.startedAt ?? state.activeStage?.startedAt ?? earliestRoundStart
  const isFollowUpRun = Boolean(state.currentRunStartedAt && state.startedAt && state.currentRunStartedAt > state.startedAt)
  const elapsedText = running && runStart && now >= runStart ? `${isFollowUpRun ? '本次重排已用' : '已用'}${formatDuration(now - runStart)}` : ''
  const stageText = state.activeStage?.label ?? (running ? (state.step === 'format' ? '正在准备：读取论文与拆解格式' : state.step === 'deliver' ? '正在导出交付文件' : '正在运行排版与核对') : '')

  const verifyRoundDone = isVerifyRoundDone(state)
  // 一步步来停顿处的下一步快捷指令（严格区分第二站初稿确认与第三站最终交付）
  const stepPause = (() => {
    if (state.mode !== 'step' || running || stopped || Boolean(retryBanner) || !c.actions.continueRun) return undefined
    if (state.step === 'format' && state.profile.items.length > 0) {
      return { label: '确认格式，开始排第一遍', prompt: '格式看过了，请继续运行排版循环排第一遍。' }
    }
    if ((state.step === 'content' || state.step === 'verify') && state.output && !verifyRoundDone) {
      return { label: '确认初稿，继续复核微调', prompt: '第一遍初稿看过了，请继续做按部位查证和复核微调。' }
    }
    if ((state.step === 'content' || state.step === 'verify') && state.output && verifyRoundDone) {
      return { label: '确认无误，导出PDF和Word', prompt: '复核后的页面看过了，确认无误，请导出最终PDF和Word交付物。' }
    }
    return undefined
  })()

  const triggerContinue = async (prompt: string) => {
    if (!c.actions.continueRun) return
    setResuming(true)
    setManualTip('')
    const pre = await checkModelPreflight(state.session)
    if (!pre.ok) {
      setResuming(false)
      setManualTip(pre.error ?? '当前模型不可用，请先在「设置 → 模型」检查API密钥或登录状态后再试。')
      return
    }
    const ok = await c.actions.continueRun(prompt)
    if (!ok) {
      setResuming(false)
      setManualTip('请在左侧输入框发一句“继续”，排版员就会接着往下做。')
    }
  }

  const handleNewSession = (e: { button?: number; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean; preventDefault: () => void }) => {
    if ((e.button !== undefined && e.button !== 0) || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    const handled = c.actions.newSession ? c.actions.newSession() : triggerHostNewSession()
    if (handled) e.preventDefault()
  }

  const hasPdfDownload = !check && !!state.output && state.output.pages > 0
  const hasWordDownload = !check && !!(state.output?.word || state.step === 'deliver')
  const hasCheckDownload = check && !!state.output?.report
  const hasHonestDownload = !check && !!honest
  const rebuildingOutput = running && !check && (hasPdfDownload || hasWordDownload || hasHonestDownload)
  const checkCounts = check ? checkTally(state) : undefined

  return (
    <header className={css.head}>
      <div className={css.headTop}>
        <span className={css.func}>{MODE_LABELS[state.mode]}</span>
        {state.paper.name && <span className={css.paperName} title={state.paper.name}>{state.paper.name}</span>}
        <a href="/" className={css.switchHint} data-nlfm-mode-hint="" data-nlfm-new-session="" onClick={handleNewSession}>
          换功能请新建会话
        </a>
        {c.actions.closePanel && (
          <button type="button" className={css.mobileBackBtn} data-nlfm-close-panel="" onClick={() => c.actions.closePanel!()}>
            ← 回对话
          </button>
        )}
      </div>
      {children}
      <h2 className={css.title}>{title}</h2>
      {sub && <p className={css.sub}>{sub}</p>}
      {running && (stageText || elapsedText) && (
        <div className={css.liveBar} data-nlfm-live="">
          <span className={css.pulse} aria-hidden="true" />
          <span className={css.liveStage}>{stageText}</span>
          {elapsedText && <span className={css.liveTime} data-nlfm-elapsed="">{elapsedText}</span>}
        </div>
      )}
      {state.error && <p className={css.trouble} role="alert" data-nlfm-error="">{state.error}</p>}
      {rebuildingOutput ? (
        <div className={css.rebuildingBar} role="status" data-nlfm-rebuilding-downloads="">
          正在按新设置重新排版，完成后更新PDF和Word下载…
        </div>
      ) : (hasPdfDownload || hasCheckDownload) ? (
        <div className={css.downloads} data-nlfm-downloads="">
          {hasPdfDownload && (
            <a className={cx(css.dlBtn, css.dlPrimary)} href={downloadUrl(state.session, 'pdf')} download data-nlfm-download="pdf">
              下载PDF
            </a>
          )}
          {hasWordDownload && (
            <a className={css.dlBtn} href={downloadUrl(state.session, 'word')} download data-nlfm-download="word">
              下载Word
            </a>
          )}
          {hasCheckDownload && (
            <a className={cx(css.dlBtn, css.dlPrimary)} href={downloadUrl(state.session, 'check')} download data-nlfm-download="check">
              下载检查报告
            </a>
          )}
          {hasHonestDownload && (
            <a className={cx(css.dlBtn, css.dlGhost)} href={downloadUrl(state.session, 'honest')} download data-nlfm-download="honest">
              下载复核清单（{honest!.review.length}项）
            </a>
          )}
        </div>
      ) : null}
      {retryBanner && c.actions.continueRun && (
        <div className={css.resumeBar} data-nlfm-stopped="" data-nlfm-retry-kind={retryBanner.kind}>
          <button
            type="button"
            className={cx(css.btn, css.primary)}
            disabled={resuming}
            data-nlfm-resume=""
            data-nlfm-retry-btn={retryBanner.kind !== 'paused' ? '' : undefined}
            onClick={() => void triggerContinue(retryBanner.prompt)}
          >
            {resuming
              ? retryBanner.kind === 'paused' ? '已通知排版员继续…' : '正在重新发起…'
              : retryBanner.buttonLabel}
          </button>
          {retryBanner.showOpenSettings && (
            <button
              type="button"
              className={cx(css.btn, css.ghost)}
              disabled={resuming}
              data-nlfm-open-settings=""
              onClick={() => {
                if (!triggerHostOpenSettings(typeof document !== 'undefined' ? document : undefined, { preferModels: true })) {
                  setManualTip('请点左下角「设置 → 模型」检查或填写API密钥。')
                }
              }}
            >
              打开模型设置
            </button>
          )}
          <span>
            {retryBanner.kind === 'paused'
              ? '直接点这里接着做，无需从历史消息分支'
              : '已上传的文件都留着，不用重建会话或重传'}
          </span>
        </div>
      )}
      {stepPause && (
        <div className={css.stepNextBar} data-nlfm-step-next="">
          <button
            type="button"
            className={cx(css.btn, css.primary)}
            disabled={resuming}
            data-nlfm-step-continue=""
            onClick={() => void triggerContinue(stepPause.prompt)}
          >
            {resuming ? '正在进入下一步…' : stepPause.label}
          </button>
        </div>
      )}
      {manualTip && <p className={css.relay}>{manualTip}</p>}
      {checkCounts ? (
        <>
          <div className={css.tally} aria-hidden="true">
            {checkCounts.segments.map((seg) =>
              seg.count > 0 ? <i key={seg.key} className={css[seg.bar]} style={{ flex: seg.count }} data-nlfm-bar={seg.key} /> : null,
            )}
          </div>
          <ul className={css.counts} data-nlfm-counts="check" data-nlfm-counts-total={checkCounts.total}>
            {checkCounts.segments.map((seg) => (
              <li key={seg.key} data-nlfm-count-key={seg.key}>
                <b>{seg.count}</b>{seg.label}
              </li>
            ))}
            {waiting > 0 && <li><b>{waiting}</b>等你定</li>}
          </ul>
        </>
      ) : honest ? (
        <>
          <div className={css.tally} aria-hidden="true">
            {honest.pass > 0 && <i className={css.ok} style={{ flex: honest.pass }} />}
            {honest.default > 0 && <i className={css.plain} style={{ flex: honest.default }} />}
            {honest.review.length > 0 && <i className={css.waitBar} style={{ flex: honest.review.length }} />}
          </div>
          <ul className={css.counts} data-nlfm-counts="honest">
            <li><b>{honest.pass}</b>按规范通过</li>
            <li><b>{honest.default}</b>{honest.failedAreas?.length ? '按通行做法补（含未拆解部位）' : '规范没写·按通行做法排'}</li>
            <li><b>{honest.review.length}</b>需要你复核</li>
            {waiting > 0 && <li><b>{waiting}</b>等你定</li>}
          </ul>
          {((honest.notApplicableCount ?? 0) > 0 || (honest.referenceNotesCount ?? 0) > 0) && (
            <p className={css.foldedHint} data-nlfm-folded-hint="">
              已自动收起：
              {[
                (honest.notApplicableCount ?? 0) > 0
                  ? `本稿未涉及的${honest.notApplicableCount}项规范要求${honest.omittedParts?.length ? `（如${honest.omittedParts.slice(0, 4).join('、')}${honest.omittedParts.length > 4 ? '等' : ''}）` : ''}`
                  : '',
                (honest.referenceNotesCount ?? 0) > 0 ? `${honest.referenceNotesCount}条写作体例/印装参考` : '',
              ].filter(Boolean).join('；')}
              （完整明细见「下载复核清单」）。
            </p>
          )}
        </>
      ) : report ? (
        <>
          <div className={css.tally} aria-hidden="true">
            <i className={css.ok} style={{ flex: report.summary.pass }} />
            {report.summary.fail > 0 && <i className={css.fail} style={{ flex: report.summary.fail }} />}
            {report.summary.unmeasured > 0 && <i className={css.plain} style={{ flex: report.summary.unmeasured }} />}
          </div>
          <ul className={css.counts} data-nlfm-counts="report">
            <li><b>{report.summary.pass}</b>通过</li>
            <li><b>{report.summary.fail}</b>不通过</li>
            <li><b>{report.summary.unmeasured}</b>没量</li>
            {waiting > 0 && <li><b>{waiting}</b>等你定</li>}
            {(state.output?.review?.length ?? 0) > 0 && <li><b>{state.output!.review!.length}</b>处要你看</li>}
          </ul>
        </>
      ) : null}
    </header>
  )
}

function ListHead({ c, children }: { c: ViewContext; children: ReactNode }) {
  return (
    <p className={css.hSub}>
      {children}
      <label className={css.numsToggle}>
        <input type="checkbox" checked={c.numbers} onChange={(e) => c.setNumbers(e.target.checked)} data-nlfm-numbers="list" />
        看数值
      </label>
    </p>
  )
}

function Group({ title, right, bad, initiallyOpen, children }: { title: ReactNode; right?: ReactNode; bad?: ReactNode; initiallyOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <details className={css.group} open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {title}
        {bad && <span className={css.bad}>{bad}</span>}
        {right !== undefined && <small>{right}</small>}
      </summary>
      {open && children}
    </details>
  )
}

// ---------------------------------------------------------------- 需要你复核（honest.json 逐项可视化，点击页码跳转预览）

export function HonestReview({ list, c }: { list: readonly HonestReviewItem[]; c: ViewContext }) {
  const hasPreview = !isWordCheckState(c.state) && (c.state.output?.pages ?? 0) > 0
  return (
    <Group
      title={`需要你复核${list.length}项`}
      right={hasPreview ? '点页码直接翻过去看' : '人工对照看一眼'}
      initiallyOpen={list.length <= 8}
    >
      <div className={css.honestList} data-nlfm-honest-review={list.length}>
        <p className={css.honestIntro}>
          下面这{list.length}项无法由尺子100%自动盖章（例如文字体例要求、封面分栏或实测有细微偏差），诚实列在这里请你交稿前过一眼：
        </p>
        {list.map((item, i) => {
          const say = humanizeHonestSay(item.say, item.part)
          const why = humanizeHonestWhy(item.why, c.numbers)
          const badge = honestClauseBadge(item)
          const firstPage = item.pages[0]
          const key = `honest-${i}`
          return (
            <div key={key} className={cx(css.honestRow, c.located?.id.startsWith(`${key}-`) && css.sel)} data-nlfm-honest-item={i}>
              <div className={css.honestTop}>
                <span className={cx(css.tag, css.wait)}>{badge}</span>
                {hasPreview && firstPage !== undefined ? (
                  <button
                    type="button"
                    className={css.honestSayBtn}
                    onClick={() => c.jump({ page: firstPage, where: say, what: why }, `${key}-${firstPage}`)}
                    title={`翻到第${firstPage}页`}
                  >
                    {say}
                  </button>
                ) : (
                  <b className={css.honestSay}>{say}</b>
                )}
              </div>
              <p className={css.honestWhy}>{why}</p>
              {item.pages.length > 0 && (
                <div className={css.pagePills}>
                  {item.pages.slice(0, 8).map((p) =>
                    hasPreview ? (
                      <button
                        key={p}
                        type="button"
                        className={css.pagePill}
                        data-nlfm-jump-page={p}
                        onClick={() => c.jump({ page: p, where: say, what: why }, `${key}-${p}`)}
                      >
                        第{p}页
                      </button>
                    ) : (
                      <span key={p} className={cx(css.tag, css.plain)}>第{p}页</span>
                    ),
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </Group>
  )
}

// ---------------------------------------------------------------- 排完要你过一眼的四样

function AfterBuild({ c }: { c: ViewContext }) {
  const { state } = c
  const missed = state.paper.missed ?? []
  const review = state.output?.review ?? []
  const left = state.output?.leftOut ?? []
  return (
    <>
      {missed.length > 0 && <Missed list={missed} />}
      {review.length > 0 && <Review list={review} c={c} />}
      {state.cover && state.output && <Cover cover={state.cover} c={c} />}
      {state.mode !== 'check' && state.quickFix && state.output && <QuickFixPanel quickFix={state.quickFix} c={c} />}
      {left.length > 0 && <LeftOut list={left} />}
    </>
  )
}

function Missed({ list }: { list: readonly MissedNote[] }) {
  const [open, setOpen] = useState(false)
  const kinds = [...new Set(list.map((m) => m.what.replace(/（.*$/, '')))]
  return (
    <div className={cx(css.item, css.wait)} data-nlfm-missed={list.length}>
      <div className={css.tags}><span className={cx(css.tag, css.wait)}>没读进来</span></div>
      <h3>原稿里有{list.length}处没读进来</h3>
      <p>
        {list.length === 1 ? '这一处' : '这几处'}的东西不在成品里（{kinds.slice(0, 3).join('、')}{kinds.length > 3 ? '等' : ''}）。要的话，在原稿里改成普通的图片或文字再交，或者在排好的Word里补上。
      </p>
      <button type="button" className={css.more} aria-expanded={open} onClick={() => setOpen(!open)} data-nlfm-missed-toggle="">
        {open ? '收起' : list.length === 1 ? '看是哪一处' : `看是哪${list.length}处`}
      </button>
      {open && (
        <ul className={css.spots}>
          {list.map((m, i) => (
            <li key={i}><b>{m.where}</b><span>{m.what}</span></li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Review({ list, c }: { list: readonly ReviewNote[]; c: ViewContext }) {
  return (
    <section aria-label="要你看的事" data-nlfm-review={list.length}>
      <p className={css.hSub}>要你看的事{list.length}件<small className={css.hNote}>排出来了，这几处要你过一眼</small></p>
      {list.map((n, i) => {
        const key = `review-${i}`
        const whereLabel = humanizeReviewWhere(n.where)
        const what = c.numbers ? `${n.what}${n.over !== undefined ? `（超出${n.over}磅）` : ''}` : plainWords(n.what)
        return (
          <div key={key} className={cx(css.item, css.wait, c.located?.id === key && css.sel)} data-nlfm-review-item={i}>
            <div className={css.tags}>
              <span className={cx(css.tag, css.wait)}>要你看</span>
              {n.page !== undefined && <span className={cx(css.tag, css.plain)}>第{n.page}页</span>}
            </div>
            <h3>{n.page !== undefined || n.block ? <button type="button" onClick={() => c.jump(n, key)} title="翻到这一页">{whereLabel}</button> : whereLabel}</h3>
            <p>{what}</p>
          </div>
        )
      })}
    </section>
  )
}

const FROM_NOTE: Record<CoverField['from'], string> = { user: '你填的', paper: '从原稿封面上认的', file: '原稿上没认出题目，暂用文件名', empty: '' }

function Cover({ cover, c }: { cover: CoverState; c: ViewContext }) {
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [sent, setSent] = useState<'auto' | 'manual'>()
  const [busy, setBusy] = useState(false)
  const id = useId()
  useEffect(() => setDraft({}), [cover])
  useEffect(() => setSent(undefined), [c.state.output?.pdf])
  if (cover.how === 'asIs') {
    return (
      <div className={css.item} data-nlfm-cover="asIs">
        <div className={css.tags}><span className={cx(css.tag, css.plain)}>封面</span></div>
        <h3>封面照你原稿的封面排</h3>
        <p>这份格式的封面照原稿排，封面上的字和原稿一样；要改封面上的字，改原稿再交。</p>
      </div>
    )
  }
  const changed = cover.fields.filter((f) => Object.hasOwn(draft, f.key) && draft[f.key] !== f.value)
  const guessed = cover.fields.filter((f) => f.from === 'paper' || f.from === 'file')
  const empty = cover.fields.filter((f) => !f.value.trim() && f.fallback === undefined)
  const main = cover.fields.filter((f) => f.pages.includes('封面'))
  const rest = cover.fields.filter((f) => !f.pages.includes('封面'))
  const restPages = [...new Set(rest.flatMap((f) => f.pages))].join('、')
  const send = async () => {
    if (!c.actions.cover || !changed.length) return
    setBusy(true)
    const ok = await c.actions.cover(Object.fromEntries(changed.map((f) => [f.key, draft[f.key]!.trim()])), changed.map((f) => f.label))
    setBusy(false)
    setSent(ok ? 'auto' : 'manual')
  }
  const field = (f: CoverField) => {
    const v = Object.hasOwn(draft, f.key) ? draft[f.key]! : f.value
    const edited = Object.hasOwn(draft, f.key) && draft[f.key] !== f.value
    const guess = !edited && (f.from === 'paper' || f.from === 'file')
    const fid = `${id}-${f.key}`
    const placeholder = f.fallback !== undefined ? `空着时印“${f.fallback}”` : f.hint ? `没找到，可以填（${f.hint}）` : '没找到，可以填'
    const seenDiff = f.seen && f.seen.replace(/\s+/g, '') !== f.value.replace(/\s+/g, '')
    const note = edited ? '改了，还没重排' : f.from === 'paper' && seenDiff ? `原稿上：${f.seen}` : FROM_NOTE[f.from]
    const props = {
      id: fid, value: v, placeholder, className: cx(guess && css.guess, edited && css.edited),
      onChange: (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [f.key]: e.target.value })),
      'data-nlfm-cover-field': f.key, 'data-from': f.from,
    }
    return (
      <div key={f.key} className={css.field}>
        <label htmlFor={fid}>{f.label}</label>
        <div>
          {f.lines ? <textarea rows={Math.max(2, v.split('\n').length)} {...props} /> : <input type="text" {...props} />}
          {note && <small className={cx(css.fieldNote, f.from === 'file' && !edited && css.warnText)} title={f.from === 'paper' && f.seen ? `从原稿封面的这一处认出来的：${f.seen}` : undefined}>{note}</small>}
        </div>
      </div>
    )
  }
  const tone = guessed.length || empty.length ? css.wait : undefined
  return (
    <div className={cx(css.item, tone)} data-nlfm-cover={cover.how}>
      <div className={css.tags}>
        <span className={cx(css.tag, tone ? css.wait : css.ok)}>{tone ? '过目' : '填好了'}</span>
        {guessed.length > 0 && <span className={cx(css.tag, css.plain)}>{guessed.length}栏从原稿认的</span>}
        {empty.length > 0 && <span className={cx(css.tag, css.plain)}>{empty.length}栏空着</span>}
      </div>
      <h3>封面上的{cover.fields.length}栏</h3>
      <p>
        {cover.how === 'form' ? '这份格式的封面按栏目重新生成，你原稿上的封面不照排。' : '原稿里没有封面，按学校模板和这些栏排。'}
        {guessed.length ? '虚线框里是从你原稿封面上认出来的，看一眼对不对，不对直接改。' : ''}
        空着的栏可以现在填，也可以先空着（成品上这一栏留空）。
      </p>
      <div className={css.fields}>{main.map(field)}</div>
      {rest.length > 0 && (
        <details className={css.fieldMore}>
          <summary>{restPages}上的{rest.length}栏{rest.some((f) => f.value.trim()) ? '' : '（都空着）'}</summary>
          <div className={css.fields}>{rest.map(field)}</div>
        </details>
      )}
      {sent ? (
        <p className={css.chosen} data-nlfm-cover-sent={sent}>
          {sent === 'auto' ? '记下了，已经请排版员按新的封面重排。' : '记下了。在对话里跟排版员说一声“按新的封面重排”。'}
        </p>
      ) : (
        <div className={css.acts}>
          <button type="button" className={cx(css.btn, css.primary)} disabled={!changed.length || busy || !c.actions.cover} onClick={() => void send()} data-nlfm-cover-send="">
            {changed.length ? `按新的封面重排（改了${changed.length}栏）` : '按新的封面重排'}
          </button>
          {changed.length > 0 && <button type="button" className={cx(css.btn, css.ghost)} onClick={() => setDraft({})}>不改了</button>}
        </div>
      )}
    </div>
  )
}

function QuickFixPanel({ quickFix, c }: { quickFix: QuickFixState; c: ViewContext }) {
  const id = useId()
  const [titleEn, setTitleEn] = useState(quickFix.titleEn ?? '')
  const [abstractEn, setAbstractEn] = useState(quickFix.abstractEn ?? '')
  const [keywordsEn, setKeywordsEn] = useState(quickFix.keywordsEn ?? '')
  const [keywordsZh, setKeywordsZh] = useState(quickFix.keywordsZh?.suggested ?? quickFix.keywordsZh?.current ?? '')
  const [stripEmoji, setStripEmoji] = useState(Boolean(quickFix.emoji?.cleaned))
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState<'auto' | 'manual'>()

  useEffect(() => {
    setTitleEn(quickFix.titleEn ?? '')
    setAbstractEn(quickFix.abstractEn ?? '')
    setKeywordsEn(quickFix.keywordsEn ?? '')
    setKeywordsZh(quickFix.keywordsZh?.suggested ?? quickFix.keywordsZh?.current ?? '')
    setStripEmoji(Boolean(quickFix.emoji?.cleaned))
  }, [quickFix])
  useEffect(() => setSent(undefined), [c.state.output?.pdf])

  const showTitleEn = Boolean(quickFix.missingTitleEn || quickFix.titleEn)
  const showAbstractEn = Boolean(quickFix.missingAbstractEn || quickFix.abstractEn)
  const showKeywordsZh = Boolean(quickFix.keywordsZh)
  const showEmoji = Boolean(quickFix.emoji && (quickFix.emoji.count > 0 || quickFix.emoji.cleaned))
  if (!showTitleEn && !showAbstractEn && !showKeywordsZh && !showEmoji) return null

  const patch: { titleEn?: string; abstractEn?: string; keywordsEn?: string; keywordsZh?: string; stripEmoji?: boolean } = {}
  const labels: string[] = []
  if (showTitleEn && titleEn.trim() && titleEn.trim() !== (quickFix.titleEn ?? '').trim()) {
    patch.titleEn = titleEn.trim()
    labels.push('英文题目')
  }
  if (showAbstractEn && abstractEn.trim() && abstractEn.trim() !== (quickFix.abstractEn ?? '').trim()) {
    patch.abstractEn = abstractEn.trim()
    labels.push('英文摘要')
  }
  if (showAbstractEn && keywordsEn.trim() && keywordsEn.trim() !== (quickFix.keywordsEn ?? '').trim()) {
    patch.keywordsEn = keywordsEn.trim()
    labels.push('英文关键词')
  }
  if (showKeywordsZh && keywordsZh.trim() && keywordsZh.trim() !== quickFix.keywordsZh!.current.trim()) {
    patch.keywordsZh = keywordsZh.trim()
    labels.push('中文关键词精简')
  }
  if (showEmoji && stripEmoji && !quickFix.emoji?.cleaned) {
    patch.stripEmoji = true
    labels.push('清理非正式表情符号')
  }

  const missingCount =
    (quickFix.missingTitleEn ? 1 : 0) +
    (quickFix.missingAbstractEn ? 1 : 0) +
    (quickFix.keywordsZh ? 1 : 0) +
    (quickFix.emoji && quickFix.emoji.count > 0 && !quickFix.emoji.cleaned ? 1 : 0)

  const submit = async () => {
    if (!c.actions.quickFix || !labels.length) return
    setBusy(true)
    const ok = await c.actions.quickFix(patch, labels)
    setBusy(false)
    setSent(ok ? 'auto' : 'manual')
  }

  return (
    <div className={cx(css.item, missingCount > 0 && css.wait)} data-nlfm-quickfix="">
      <div className={css.tags}>
        <span className={cx(css.tag, missingCount > 0 ? css.wait : css.ok)}>{missingCount > 0 ? '可补录' : '已处理'}</span>
        {missingCount > 0 && <span className={css.tag}>{missingCount}项待确认</span>}
      </div>
      <h3>交稿前顺手补齐与清理</h3>
      <p>下面几项不拦着导出，也可以直接在这里补全或勾选清理后一键重排；自己的文章交稿前顺手核对一遍更踏实。</p>
      <div className={css.fields}>
        {showTitleEn && (
          <div className={css.field}>
            <label htmlFor={`${id}-titleEn`}>英文题目</label>
            <div>
              <input
                id={`${id}-titleEn`}
                type="text"
                value={titleEn}
                placeholder="补充论文英文题目（同步填入英文题名页与封面）"
                data-nlfm-quickfix-field="titleEn"
                onChange={(e) => setTitleEn(e.target.value)}
              />
            </div>
          </div>
        )}
        {showAbstractEn && (
          <>
            <div className={css.field}>
              <label htmlFor={`${id}-abstractEn`}>英文摘要</label>
              <div>
                <textarea
                  id={`${id}-abstractEn`}
                  rows={3}
                  value={abstractEn}
                  placeholder="粘贴英文摘要正文（按换行分段，自动按规范排进ABSTRACT页）"
                  data-nlfm-quickfix-field="abstractEn"
                  onChange={(e) => setAbstractEn(e.target.value)}
                />
              </div>
            </div>
            <div className={css.field}>
              <label htmlFor={`${id}-keywordsEn`}>英文关键词</label>
              <div>
                <input
                  id={`${id}-keywordsEn`}
                  type="text"
                  value={keywordsEn}
                  placeholder="如：Large Language Models; Empirical Analysis（可选）"
                  data-nlfm-quickfix-field="keywordsEn"
                  onChange={(e) => setKeywordsEn(e.target.value)}
                />
              </div>
            </div>
          </>
        )}
        {showKeywordsZh && quickFix.keywordsZh && (
          <div className={css.field}>
            <label htmlFor={`${id}-keywordsZh`}>中文关键词</label>
            <div>
              <input
                id={`${id}-keywordsZh`}
                type="text"
                value={keywordsZh}
                data-nlfm-quickfix-field="keywordsZh"
                onChange={(e) => setKeywordsZh(e.target.value)}
              />
              <small className={css.fieldNote}>
                原稿有{quickFix.keywordsZh.count}个关键词（规范上限{quickFix.keywordsZh.max}个），已给出精简建议，可直接编辑确认。
              </small>
            </div>
          </div>
        )}
        {showEmoji && quickFix.emoji && (
          <div className={css.field}>
            <label htmlFor={`${id}-emoji`}>非正式符号</label>
            <div>
              <label className={css.matToggle}>
                <input
                  id={`${id}-emoji`}
                  type="checkbox"
                  checked={stripEmoji}
                  disabled={Boolean(quickFix.emoji.cleaned)}
                  data-nlfm-quickfix-field="stripEmoji"
                  onChange={(e) => setStripEmoji(e.target.checked)}
                />
                {quickFix.emoji.cleaned
                  ? '已勾选清理正文与表格中的非正式表情符号'
                  : `一键清理正文与表格中残留的${quickFix.emoji.count}处表情符号（${quickFix.emoji.symbols.join('')}）`}
              </label>
            </div>
          </div>
        )}
      </div>
      {sent ? (
        <p className={css.chosen} data-nlfm-quickfix-sent={sent}>
          {sent === 'auto' ? '已保存，正在请排版员按更新后的文稿重排。' : '已保存，请在对话里跟排版员说一声“按补录后的内容重排”。'}
        </p>
      ) : (
        <div className={css.acts}>
          <button
            type="button"
            className={cx(css.btn, css.primary)}
            disabled={!labels.length || busy || !c.actions.quickFix}
            data-nlfm-quickfix-send=""
            onClick={() => void submit()}
          >
            {labels.length ? `保存补录并重排（${labels.length}项）` : '保存补录并重排'}
          </button>
        </div>
      )}
    </div>
  )
}

function LeftOut({ list }: { list: readonly LeftOutBlock[] }) {
  const [open, setOpen] = useState(false)
  const lost = list.filter((x) => x.lost)
  const regen = list.filter((x) => !x.lost && /重新生成/.test(x.why))
  const tally = (xs: readonly LeftOutBlock[]) => {
    const n = new Map<string, number>()
    for (const x of xs) n.set(x.section || '其他', (n.get(x.section || '其他') ?? 0) + 1)
    return [...n].map(([s, k]) => `${s}${k}块`).join('、')
  }
  const gist = regen.length === list.length
    ? `${tally(list)}：${[...new Set(list.map((x) => x.section))].join('和')}按学校模板重新生成`
    : `${tally(list)}${regen.length ? `；${[...new Set(regen.map((x) => x.section))].join('和')}按学校模板重新生成` : ''}`
  const byWhy = new Map<string, LeftOutBlock[]>()
  for (const x of list) byWhy.set(x.why, [...(byWhy.get(x.why) ?? []), x])
  return (
    <details className={cx(css.group, css.leftOut)} open={open} onToggle={(e) => setOpen(e.currentTarget.open)} data-nlfm-leftout={list.length}>
      <summary>
        <span className={css.sumMain}>
          原稿里有{list.length}块没有照排
          {lost.length > 0 && <span className={css.bad}>其中{lost.length}块成品里没有</span>}
        </span>
        <small className={css.sumGist}>{gist}</small>
      </summary>
      {open && (
        <div className={css.leftList}>
          {[...byWhy].map(([why, xs]) => {
            const mixed = new Set(xs.map((x) => x.section)).size > 1 || !!xs[0]!.lost
            return (
              <div key={why}>
                <p className={cx(css.partHead, xs[0]!.lost && css.badText)}>{why}（{xs.length}块）</p>
                <ul>
                  {xs.map((x) => (
                    <li key={x.id}>{mixed && <em>{x.section}</em>}<span>{x.text || '（没有文字）'}</span></li>
                  ))}
                </ul>
              </div>
            )
          })}
        </div>
      )}
    </details>
  )
}

// ---------------------------------------------------------------- 要你定的事

const MAX_VISIBLE_PENDING_ASKS = 2

export function Asks({
  asks,
  c,
  initialExpanded = false,
}: {
  asks: readonly Ask[]
  c: Pick<ViewContext, 'pick' | 'canPick' | 'actions'>
  initialExpanded?: boolean
}) {
  const [expanded, setExpanded] = useState(initialExpanded)
  if (!asks.length) return null
  const unanswered = asks.filter((a) => !a.chosen || a.outcome?.status === 'failed')
  const answered = asks.filter((a) => !!a.chosen && a.outcome?.status !== 'failed')
  const hiddenCount = !expanded && unanswered.length > MAX_VISIBLE_PENDING_ASKS ? unanswered.length - MAX_VISIBLE_PENDING_ASKS : 0
  const visible = hiddenCount > 0 ? [...unanswered.slice(0, MAX_VISIBLE_PENDING_ASKS), ...answered] : [...unanswered, ...answered]
  const open = unanswered.length > 0
  return (
    <section aria-label="要你定的事" data-nlfm-asks="">
      {open && (
        <p className={css.relay} data-nlfm-relay={c.actions.relay ?? 'manual'}>
          {c.actions.relay === 'auto' ? '点一个选项，面板会替你在对话里告诉排版员，它接着做。' : '点完选项，在对话里跟排版员说一声“定好了”，它接着做。'}
        </p>
      )}
      {visible.map((a) => {
        const target = a.items?.find((id) => c.canPick(id))
        const outcome = a.outcome
        const isFailed = outcome?.status === 'failed'
        const isPending = outcome?.status === 'pending'
        const chosen = !isFailed ? a.options.find((o) => o.id === a.chosen) : undefined
        const badgeTone = isFailed ? css.fail : isPending ? css.blue : chosen ? css.ok : css.wait
        const badgeText = isFailed ? '执行失败' : isPending ? '处理中' : chosen ? '已定' : '等你定'
        return (
          <div key={a.id} className={cx(css.item, isFailed ? css.fail : !chosen && css.wait)} data-nlfm-ask={a.id}>
            <div className={css.tags}><span className={cx(css.tag, badgeTone)}>{badgeText}</span></div>
            <h3>{target ? <button type="button" onClick={() => c.pick(target)}>{tightenCjkSpacing(a.title)}</button> : tightenCjkSpacing(a.title)}</h3>
            <p>{tightenCjkSpacing(a.detail)}</p>
            {isFailed && outcome?.message && (
              <p className={css.trouble} role="alert" data-nlfm-ask-failed={a.id}>{tightenCjkSpacing(outcome.message)}</p>
            )}
            {chosen ? (
              <div className={css.chosen} data-nlfm-ask-pending={isPending ? a.id : undefined}>
                {isPending ? (
                  <span>{tightenCjkSpacing(outcome?.message ?? `正在执行：${chosen.label}`)}</span>
                ) : (
                  <>你选了：<b>{chosen.label}</b></>
                )}
                <button type="button" className={cx(css.btn, css.ghost)} onClick={() => c.actions.answer(a.id, null)}>重新选</button>
              </div>
            ) : (
              <div className={css.acts}>
                {a.options.map((o, i) => (
                  <button key={o.id} type="button" className={cx(css.btn, i === 0 && css.primary)} onClick={() => c.actions.answer(a.id, o.id)}>{o.label}</button>
                ))}
              </div>
            )}
          </div>
        )
      })}
      {hiddenCount > 0 && (
        <div className={css.asksMoreWrap}>
          <button
            type="button"
            className={css.asksMoreBtn}
            data-nlfm-asks-more={hiddenCount}
            aria-expanded={false}
            onClick={() => setExpanded(true)}
          >
            展开其余{hiddenCount}项待定事项
          </button>
        </div>
      )}
    </section>
  )
}

// ---------------------------------------------------------------- 格式清单（含面板就地改格式项）

interface GroupStats { pass: number; fail: number; unmeasured: number }

const hideNumbers = (s: string): string => s.replace(/（[^（）]*\d[^（）]*磅[^（）]*）/g, '')

export function FormatList({
  c,
  only,
  flat,
  open,
}: {
  c: Pick<ViewContext, 'state' | 'results' | 'numbers' | 'located' | 'pick' | 'canPick'> & { actions?: WorkbenchActions }
  only?: CheckResult['status']
  flat?: boolean
  open?: (st: GroupStats, index: number) => boolean
}) {
  const canEdit = c.state.mode !== 'check' && !!c.actions?.editFormat
  const alreadyBuilt = !!c.state.output
  const status = (it: FormatItem) => c.results.get(it.id)?.status ?? 'unmeasured'
  const list = only ? c.state.profile.items.filter((it) => status(it) === only) : c.state.profile.items
  const failedAreas = c.state.output?.honest?.failedAreas
  const rows = (items: FormatItem[]) => {
    const order = new Map<string, number>()
    for (const it of items) if (!order.has(it.part)) order.set(it.part, order.size)
    let last = ''
    return [...items].sort((a, b) => order.get(a.part)! - order.get(b.part)!).map((it) => {
      const head = it.part !== last ? <p key={`h-${it.id}`} className={css.partHead}>{partName(it.part)}</p> : null
      last = it.part
      const editable = canEdit && EDITABLE_PROPS.has(it.prop) && !it.slot
      return [
        head,
        <Row
          key={it.id}
          item={it}
          r={c.results.get(it.id)}
          numbers={c.numbers}
          selected={c.located?.id === it.id}
          {...(failedAreas?.length ? { failedAreas } : {})}
          {...(c.canPick(it.id) ? { onPick: () => c.pick(it.id) } : {})}
          {...(editable ? {
            alreadyBuilt,
            onEdit: (value: string, rebuild: boolean) => c.actions!.editFormat!({ id: it.id, partLabel: partName(it.part), prop: it.prop, value }, rebuild),
          } : {})}
        />,
      ]
    })
  }
  const groups = groupItems(list)
  if (flat) return <div data-nlfm-list={only ?? 'all'}>{groups.map((g) => <div key={g.id}>{rows(g.items)}</div>)}</div>
  return (
    <div data-nlfm-list={only ?? 'all'}>
      {!only && <p className={css.legend} data-nlfm-legend>{sourceLegend(list, failedAreas)}</p>}
      {groups.map((g, i) => {
        const st: GroupStats = { pass: 0, fail: 0, unmeasured: 0 }
        for (const it of g.items) st[status(it)] += 1
        return (
          <Group key={g.id} title={g.label} bad={st.fail ? `${st.fail}项不通过` : undefined} right={`通过${st.pass}/${g.items.length}`} initiallyOpen={open?.(st, i) ?? false}>
            {rows(g.items)}
          </Group>
        )
      })}
    </div>
  )
}

export function Row({
  item,
  r,
  numbers,
  selected,
  failedAreas,
  onPick,
  alreadyBuilt,
  onEdit,
}: {
  item: FormatItem
  r: CheckResult | undefined
  numbers: boolean
  selected: boolean
  failedAreas?: readonly string[]
  onPick?: () => void
  alreadyBuilt?: boolean
  onEdit?: (value: string, rebuild: boolean) => Promise<{ ok: true; relayed?: boolean } | { ok: false; error: string }>
}) {
  const [editing, setEditing] = useState(false)
  const [draftVal, setDraftVal] = useState(item.say)
  const [saving, setSaving] = useState(false)
  const [editMsg, setEditMsg] = useState('')
  const [editErr, setEditErr] = useState('')

  useEffect(() => {
    setDraftVal(item.say)
  }, [item.say])

  const tag = sourceTag(item, failedAreas)
  const st = r?.status ?? 'unmeasured'
  const failNote = st === 'fail' ? [whereText(r?.where), humanizeCheckWhy(r?.why)].filter(Boolean).join('：') : ''
  const presets = editing ? presetsForProp(item.prop, item.part) : []

  const submitEdit = async (val: string, rebuild: boolean) => {
    if (!onEdit) return
    setSaving(true)
    setEditErr('')
    setEditMsg('')
    const res = await onEdit(val, rebuild)
    setSaving(false)
    if (!res.ok) {
      setEditErr(res.error)
      return
    }
    setEditing(false)
    setEditMsg(rebuild ? (res.relayed ? '已保存，正在请排版员按新格式重排' : '已保存，请在对话里说一声“重排”') : '已改为你定的格式，排下一遍时生效')
  }

  // 没有挂 onEdit 时保持原来的纯净结构（兼容静态单测）
  if (!onEdit) {
    const body = (
      <>
        <span className={css.say}>
          {item.say}
          <span className={cx(css.tag, css[tag.tone])} title={tag.title} data-nlfm-source={item.source.kind}>{tag.text}</span>
        </span>
        <span className={cx(css.status, css[STATUS_TONE[st]])}>{STATUS_TEXT[st]}</span>
        {tag.note && <span className={css.rowNote}>{numbers ? tag.note : hideNumbers(tag.note)}</span>}
        {failNote && <span className={cx(css.rowNote, css.bad)}>{failNote}</span>}
        {numbers && <span className={css.rowNums}>{numbersLine(item, r)}</span>}
      </>
    )
    return onPick ? (
      <button type="button" className={cx(css.row, selected && css.sel)} aria-pressed={selected} onClick={onPick} data-nlfm-item={item.id} title="在页面上找到它">
        {body}
      </button>
    ) : (
      <div className={css.row} data-nlfm-item={item.id}>{body}</div>
    )
  }

  return (
    <div className={cx(css.rowWrap, selected && css.sel)} data-nlfm-item={item.id}>
      <div className={css.rowMain}>
        {onPick ? (
          <button type="button" className={css.rowPickBtn} aria-pressed={selected} onClick={onPick} title="在页面上找到它">
            <span className={css.say}>
              {item.say}
              <span className={cx(css.tag, css[tag.tone])} title={tag.title} data-nlfm-source={item.source.kind}>{tag.text}</span>
            </span>
          </button>
        ) : (
          <span className={css.say}>
            {item.say}
            <span className={cx(css.tag, css[tag.tone])} title={tag.title} data-nlfm-source={item.source.kind}>{tag.text}</span>
          </span>
        )}
        <span className={css.rowRight}>
          <span className={cx(css.status, css[STATUS_TONE[st]])}>{STATUS_TEXT[st]}</span>
          <button
            type="button"
            className={css.editBtn}
            aria-expanded={editing}
            data-nlfm-edit-btn={item.id}
            onClick={() => {
              setEditing((v) => !v)
              setEditErr('')
              setEditMsg('')
            }}
          >
            {editing ? '收起' : '改'}
          </button>
        </span>
      </div>
      {tag.note && <span className={css.rowNote}>{numbers ? tag.note : hideNumbers(tag.note)}</span>}
      {failNote && <span className={cx(css.rowNote, css.bad)}>{failNote}</span>}
      {editMsg && <span className={css.rowSaved} data-nlfm-edit-saved={item.id}>{editMsg}</span>}
      {numbers && <span className={css.rowNums}>{numbersLine(item, r)}</span>}
      {editing && (
        <div className={css.editor} data-nlfm-editor={item.id}>
          <span className={css.editorLabel}>改「{partName(item.part)}·{item.prop}」：</span>
          {presets.length > 0 && (
            <div className={css.presetChips}>
              {presets.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={cx(css.presetChip, draftVal === p && css.presetOn)}
                  disabled={saving}
                  onClick={() => setDraftVal(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          )}
          <div className={css.editorInputRow}>
            <input
              type="text"
              value={draftVal}
              disabled={saving}
              data-nlfm-edit-input={item.id}
              placeholder={`输入${item.prop}（如：${presets[0] ?? item.say}）`}
              onChange={(e) => setDraftVal(e.target.value)}
            />
            {alreadyBuilt ? (
              <>
                <button type="button" className={cx(css.btn, css.primary)} disabled={saving || !draftVal.trim()} data-nlfm-edit-save-rebuild={item.id} onClick={() => void submitEdit(draftVal, true)}>
                  {saving ? '保存中…' : '保存并重排'}
                </button>
                <button type="button" className={css.btn} disabled={saving || !draftVal.trim()} data-nlfm-edit-save={item.id} onClick={() => void submitEdit(draftVal, false)}>
                  仅保存
                </button>
              </>
            ) : (
              <button type="button" className={cx(css.btn, css.primary)} disabled={saving || !draftVal.trim()} data-nlfm-edit-save={item.id} onClick={() => void submitEdit(draftVal, false)}>
                {saving ? '保存中…' : '保存'}
              </button>
            )}
          </div>
          {editErr && <p className={css.editorErr} role="alert">{editErr}</p>}
        </div>
      )}
    </div>
  )
}

// ---------------------------------------------------------------- 进度墙

const ROUND_NO = ['一', '二', '三', '四']
const SLIP_TEXT: Record<Slip['status'], string> = { waiting: '等着', running: '在做', done: '做完了', rework: '返工', failed: '没做成' }

function seconds(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  return s < 60 ? `${s}秒` : `${Math.floor(s / 60)}分${s % 60}秒`
}

function counter(r: Round, now?: number, sessionRunning?: boolean): string {
  const liveEnd = r.endedAt ?? (r.status === 'running' && sessionRunning !== false && now ? now : undefined)
  const time = r.startedAt && liveEnd && liveEnd >= r.startedAt ? ` · ${seconds(liveEnd - r.startedAt)}` : ''
  if (r.status === 'skipped') return '跳过'
  if (r.slips.length) return `${r.slips.filter((s) => s.status === 'done').length}/${r.slips.length}${time}`
  if (r.progress && r.status !== 'waiting') return `${r.progress.done}/${r.progress.total}项${time}`
  return time ? time.slice(3) : ''
}

export function RoundsWall({
  rounds,
  mode,
  step,
  hasIntake,
  sessionRunning,
  activeStage,
  turnError,
  now,
}: {
  rounds: readonly Round[]
  mode?: Mode
  step?: SessionState['step']
  hasIntake?: boolean
  sessionRunning?: boolean
  activeStage?: SessionState['activeStage']
  turnError?: SessionState['turnError']
  now?: number
}) {
  const runningRounds = rounds.filter((r) => r.status === 'running')
  // 一键排完后台拆格式并发时，若有更靠后的轮次也在做（或已做完），标题优先准确反映实际并发进度
  const primaryRunning = runningRounds.at(-1)
  const done = rounds.every((r) => r.status === 'done' || r.status === 'skipped')
  const stopped = sessionRunning === false && !activeStage && !done && step !== undefined && step !== 'intake' && step !== 'deliver'

  let wallTitle: string
  if (done) {
    wallTitle = mode === 'check' ? '格式拆解与逐项核对已完成' : (rounds.length > 2 ? '三轮都做完了' : rounds.length === 2 ? '两轮都做完了' : '量完了')
  } else if (turnError && sessionRunning !== true && !activeStage) {
    wallTitle = turnError.code === 'ABORTED' && stopped ? '已暂停（点上方「继续往下走」可接着排）' : '刚才未跑通（点上方「一键重试」即可继续）'
  } else if (stopped) {
    wallTitle = '已暂停（点上方「继续往下走」可接着排）'
  } else if (runningRounds.length > 1) {
    wallTitle = `正在并行推进：${runningRounds.map((r) => r.title).join(' + ')}`
  } else if (primaryRunning) {
    // 若第一轮仍在后台收尾而第二轮已经做完，直接说清“第二轮做完，正在收尾第一轮拆格式与排版”
    const idx = rounds.indexOf(primaryRunning)
    const laterDone = rounds.slice(idx + 1).some((r) => r.status === 'done')
    wallTitle = laterDone
      ? `正在收尾${primaryRunning.title}并合入版式`
      : `正在做第${ROUND_NO[idx]}轮：${primaryRunning.title}`
  } else if (rounds.some((r) => r.status === 'failed')) {
    wallTitle = '有一轮没做成'
  } else if (activeStage) {
    wallTitle = activeStage.label
  } else if (step && step !== 'intake') {
    wallTitle = mode === 'check' ? '正在整理核对结果…' : '正在衔接下一步…'
  } else if (sessionRunning) {
    wallTitle = '已收到材料，正在启动准备段…'
  } else if (hasIntake) {
    wallTitle = sessionRunning === false ? '材料已收到，等待启动' : '已收到材料，正在启动准备段…'
  } else {
    wallTitle = '等你交材料'
  }

  return (
    <section className={cx(css.mat, css.wall)} aria-label="排版过程" data-nlfm-wall={done ? 'done' : stopped ? 'paused' : 'running'}>
      <div className={css.wallTools}>
        <span>{wallTitle}</span>
      </div>
      {rounds.map((r, i) => {
        const roundPaused = stopped && r.status === 'running'
        return (
          <section key={r.id} className={cx(css.round, r.status === 'waiting' && css.idle)} data-nlfm-round={r.id} data-status={roundPaused ? 'paused' : r.status}>
            <h3>第{ROUND_NO[i]}轮　{r.title}<small>{counter(r, now, sessionRunning)}</small></h3>
            <p>{humanizeRoundAbout(r)}</p>
            {r.slips.length > 0 ? (
              <ul className={css.slips}>
                {r.slips.map((s) => {
                  const slipPaused = roundPaused && s.status === 'running'
                  const rawRes = s.status === 'done' || s.status === 'rework' || s.status === 'failed' ? s.result ?? SLIP_TEXT[s.status] : (slipPaused ? '已暂停' : SLIP_TEXT[s.status])
                  const slipText = humanizeSlipText(rawRes)
                  return (
                    <li key={s.id} className={cx(css.slip, css[s.status], s.warn && css.warn)} data-status={s.status}>
                      <b title={s.label}>{s.label}</b>
                      <span title={slipText}>{slipText}</span>
                    </li>
                  )
                })}
              </ul>
            ) : r.progress && r.status !== 'waiting' ? (
              <div className={css.meter} role="progressbar" aria-valuemin={0} aria-valuemax={r.progress.total} aria-valuenow={r.progress.done}>
                <i style={{ width: `${r.progress.total ? (100 * r.progress.done) / r.progress.total : 0}%` }} />
              </div>
            ) : null}
          </section>
        )
      })}
    </section>
  )
}

// ---------------------------------------------------------------- 成品页面预览（支持单页 / 范文对照 / 双页并排核对）

const MAX_DPR = 2
const NARROW_SHEET = 480
export const SPREAD_MIN_WIDTH = 640
const SPREAD_GAP = 16
const labelWidth = (text: string, size: number) => [...text].reduce((w, ch) => w + (/[\u2e80-\uffef]/.test(ch) ? size : size * 0.55), 0) + 14
const A4 = { width: 595.276, height: 841.89 }

export type SpreadMode = 'single' | 'sample' | 'dual'

function SheetOverlay({
  pageNum,
  sheetWidth,
  paper,
  output,
  c,
}: {
  pageNum: number
  sheetWidth: number
  paper: { width: number; height: number }
  output: Output
  c: ViewContext
}) {
  const { located, numbers, state, results } = c
  const items = state.profile.items
  const k = sheetWidth / paper.width
  const narrow = sheetWidth > 0 && sheetWidth < NARROW_SHEET
  const marks = useMemo(() => {
    const segs = output.map.flatMap((e) => e.segments.filter((g) => g.page === pageNum))
    return spread(pageMarks(items, output.map, results, pageNum), (narrow ? 16 : 22) / (k || 1)).map((m) => {
      const right = Math.max(0, ...segs.filter((g) => g.baselines[0]! - 16 <= m.at + 6 && g.baselines.at(-1)! + 6 >= m.at - 16).map((g) => g.x1))
      const room = Math.max(28, (paper.width - right) * k - 10)
      const full = labelWidth(m.text, narrow ? 9.5 : 11) <= room
      return { ...m, room, show: full ? m.text : m.short, cut: !full }
    })
  }, [items, output.map, results, pageNum, k, narrow, paper.width])
  const dims = useMemo(() => pageDims(output.map, pageNum, paper.width, badDimKeys(items, results)), [output.map, pageNum, paper.width, items, results])
  const band = located && !located.pageOnly && located.spot.page === pageNum ? bandRect(located, items, output.map, k) : undefined

  if (k <= 0) return null
  return (
    <div className={css.over}>
      {numbers
        ? dims.map((d, i) =>
            d.kind === 'v' ? (
              <i key={i} className={cx(css.dim, css.v, d.bad && css.bad, d.at > paper.width / 2 && css.right)} style={{ left: d.at * k, top: d.from * k, height: (d.to - d.from) * k }}><b>{d.text}</b></i>
            ) : (
              <i key={i} className={cx(css.dim, css.h, d.bad && css.bad)} style={{ top: d.at * k, left: d.from * k, width: (d.to - d.from) * k }}><b>{d.text}</b></i>
            ))
        : marks.map((m, i) => (
            <i key={i} className={cx(css.cal, m.tone === 'fail' && css.bad, narrow && css.calNarrow)} style={{ top: m.at * k, maxWidth: m.room }} title={m.cut ? m.text : undefined}>
              {m.show}
            </i>
          ))}
      {band && <i className={cx(css.band, located?.bad && css.bad)} style={band} data-nlfm-band="" />}
    </div>
  )
}

export function PagePreview({
  output,
  c,
  caption,
  initialSpread = 'single',
  containerWidth,
}: {
  output: Output
  c: ViewContext
  caption: string
  initialSpread?: SpreadMode
  containerWidth?: number
}) {
  const pages = Math.max(1, output.pages)
  const [page, setPage] = useState(1)
  const [spreadMode, setSpreadMode] = useState<SpreadMode>(initialSpread)
  const [doc, setDoc] = useState<PDFDocumentProxy>()
  const [paper, setPaper] = useState(A4)
  const [failed, setFailed] = useState<string>()
  const [reloadKey, setReloadKey] = useState(0)
  const [sampleDoc, setSampleDoc] = useState<PDFDocumentProxy>()
  const [samplePaper, setSamplePaper] = useState(A4)
  const [samplePages, setSamplePages] = useState(1)
  const [samplePage, setSamplePage] = useState(1)
  const [sampleFailed, setSampleFailed] = useState<string>()
  const [stageWidth, setStageWidth] = useState(0)
  const [scrollerWidth, setScrollerWidth] = useState(0)
  const stage = useRef<HTMLElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const { located, numbers, state } = c

  const hasSample = Boolean(output.samplePdf)
  const canDual = pages >= 2
  const effStageW = containerWidth ?? (stageWidth > 0 ? stageWidth : typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 0)
  const canSpread = effStageW === 0 ? true : effStageW >= SPREAD_MIN_WIDTH
  const resolvedMode: SpreadMode =
    spreadMode === 'sample' && !hasSample
      ? canDual
        ? 'dual'
        : 'single'
      : spreadMode === 'dual' && !canDual
        ? 'single'
        : spreadMode
  const effectiveSpread: SpreadMode = canSpread ? resolvedMode : 'single'

  useEffect(() => {
    if (!output.pdf) return undefined
    let alive = true
    setFailed(undefined)
    loadPdf(output.pdf)
      .then(async (d) => {
        const vp = (await d.getPage(1)).getViewport({ scale: 1 })
        if (!alive) return
        setPaper({ width: vp.width, height: vp.height })
        setDoc(d)
      })
      .catch((err: unknown) => alive && setFailed(err instanceof Error ? err.message : String(err)))
    return () => {
      alive = false
    }
  }, [output.pdf, reloadKey])

  useEffect(() => {
    if (effectiveSpread !== 'sample' || !output.samplePdf) return undefined
    let alive = true
    setSampleFailed(undefined)
    loadPdf(output.samplePdf)
      .then(async (d) => {
        const vp = (await d.getPage(1)).getViewport({ scale: 1 })
        if (!alive) return
        setSamplePaper({ width: vp.width, height: vp.height })
        setSamplePages(Math.max(1, d.numPages))
        setSamplePage((prev) => Math.min(Math.max(1, prev), Math.max(1, d.numPages)))
        setSampleDoc(d)
      })
      .catch((err: unknown) => alive && setSampleFailed(err instanceof Error ? err.message : String(err)))
    return () => {
      alive = false
    }
  }, [effectiveSpread, output.samplePdf])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const measure = () => {
      setScrollerWidth(el.clientWidth)
      setStageWidth(stage.current?.clientWidth || el.clientWidth)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    if (stage.current && stage.current !== el) ro.observe(stage.current)
    return () => ro.disconnect()
  }, [])

  const effScrollW = containerWidth ?? scrollerWidth
  const availW = Math.max(0, effScrollW - 24)
  const width = effectiveSpread === 'single' ? Math.floor(availW / 4) * 4 : Math.max(0, Math.floor((availW - SPREAD_GAP) / 2))
  const k = width / paper.width
  const height = paper.height * k
  const sampleHeight = samplePaper.height * (width / samplePaper.width)

  useEffect(() => {
    if (!located) return
    setPage(Math.min(pages, Math.max(1, located.spot.page)))
    stage.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }, [located?.seq, pages])
  useEffect(() => {
    const el = scroller.current
    if (!located || !el || !k) return
    el.scrollTo({ top: Math.max(0, located.spot.y * k - el.clientHeight * 0.35) })
  }, [located?.seq, k, page])

  const leftPage = effectiveSpread === 'dual' && pages >= 2 ? Math.min(page, pages - 1) : page
  const rightPage = effectiveSpread === 'dual' ? Math.min(pages, leftPage + 1) : page
  const mineLabel = state.mode === 'check' ? '你的PDF' : '我的成品'
  const sPage = Math.min(Math.max(1, samplePage), samplePages)

  const retryLoad = () => {
    clearPdfCache(output.pdf)
    setDoc(undefined)
    setFailed(undefined)
    setReloadKey((k) => k + 1)
  }

  const renderFallback = (pageNum: number) => {
    const rawHref = output.pdf
      ? (typeof document !== 'undefined' && document.baseURI ? new URL(output.pdf, document.baseURI).href : output.pdf)
      : undefined
    return (
      <div className={css.pdfFallback} data-nlfm-preview-fallback="">
        <div className={css.pdfFallbackBar}>
          <span>页面没有打开：{failed}（已切换浏览器内置预览）</span>
          <span className={css.pdfFallbackActs}>
            <button type="button" className={css.btn} onClick={retryLoad}>重试</button>
            {rawHref && (
              <a className={css.btn} href={`${rawHref}#page=${pageNum}`} target="_blank" rel="noreferrer">新窗口打开</a>
            )}
            <a className={css.btn} href={downloadUrl(state.session, 'pdf')} download>下载PDF</a>
          </span>
        </div>
        {rawHref && (
          <iframe
            key={`${rawHref}-${pageNum}`}
            src={`${rawHref}#page=${pageNum}&view=FitH`}
            title={`成品PDF第${pageNum}页`}
            className={css.pdfFallbackFrame}
          />
        )}
      </div>
    )
  }

  return (
    <section
      ref={stage}
      className={cx(css.stage, css.mat)}
      aria-label="页面预览"
      data-nlfm-preview=""
      data-nlfm-spread-mode={effectiveSpread}
      style={height ? { maxHeight: height + (effectiveSpread === 'single' ? 64 : 96) } : undefined}
    >
      <div className={css.tools}>
        <span className={css.caption}>{caption}</span>
        <span className={css.pager}>
          <button
            type="button"
            aria-label="上一页"
            disabled={effectiveSpread === 'dual' ? leftPage <= 1 : page <= 1}
            onClick={() => setPage((p) => (effectiveSpread === 'dual' ? Math.max(1, Math.min(p, pages - 1) - 1) : Math.max(1, p - 1)))}
          >
            ‹
          </button>
          <span data-nlfm-page={effectiveSpread === 'dual' ? leftPage : page}>
            {effectiveSpread === 'dual' ? `第${leftPage}–${rightPage}/${pages}页` : `第${page}/${pages}页`}
          </span>
          <button
            type="button"
            aria-label="下一页"
            disabled={effectiveSpread === 'dual' ? rightPage >= pages : page >= pages}
            onClick={() => setPage((p) => (effectiveSpread === 'dual' ? Math.min(Math.max(1, pages - 1), leftPage + 1) : Math.min(pages, p + 1)))}
          >
            ›
          </button>
        </span>
        {canSpread && (hasSample || canDual) && (
          <div className={css.spreadGroup} role="group" aria-label="页面核对方式" data-nlfm-spread-toggle="">
            <button
              type="button"
              aria-pressed={effectiveSpread === 'single'}
              data-nlfm-spread="single"
              onClick={() => setSpreadMode('single')}
            >
              单页
            </button>
            {hasSample && (
              <button
                type="button"
                aria-pressed={effectiveSpread === 'sample'}
                data-nlfm-spread="sample"
                onClick={() => setSpreadMode('sample')}
              >
                范文对照
              </button>
            )}
            {canDual && (
              <button
                type="button"
                aria-pressed={effectiveSpread === 'dual'}
                data-nlfm-spread="dual"
                onClick={() => setSpreadMode('dual')}
              >
                双页并排
              </button>
            )}
          </div>
        )}
        {state.mode !== 'check' && !(c.sessionRunning === true || !!state.activeStage) && (
          <span className={css.previewDl}>
            <a href={downloadUrl(state.session, 'pdf')} download>存PDF</a>
            {(output.word || state.step === 'deliver') && <a href={downloadUrl(state.session, 'word')} download>存Word</a>}
          </span>
        )}
        <label className={css.matToggle}>
          <input type="checkbox" checked={numbers} onChange={(e) => c.setNumbers(e.target.checked)} data-nlfm-numbers="page" />
          看数值（磅）
        </label>
      </div>
      <div ref={scroller} className={css.sheetScroll}>
        {effectiveSpread === 'single' ? (
          <div className={css.sheet} style={{ width, height: height || 200 }}>
            {failed ? (
              renderFallback(page)
            ) : !doc ? (
              <div className={css.sheetMsg}>正在打开…</div>
            ) : (
              <PageCanvas doc={doc} n={page} width={width} />
            )}
            {doc && k > 0 && <SheetOverlay pageNum={page} sheetWidth={width} paper={paper} output={output} c={c} />}
          </div>
        ) : effectiveSpread === 'sample' ? (
          <div className={css.sheetsRow} data-nlfm-spread-view="sample">
            <figure className={css.unit} data-nlfm-sheet="sample">
              <figcaption className={css.unitCap}>
                <b>范文</b>
                <span className={css.miniPager} data-nlfm-sample-pager="">
                  <button
                    type="button"
                    aria-label="范文上一页"
                    disabled={sPage <= 1}
                    onClick={() => setSamplePage((p) => Math.max(1, p - 1))}
                  >
                    ‹
                  </button>
                  <span data-nlfm-sample-page={sPage}>第{sPage}/{samplePages}页</span>
                  <button
                    type="button"
                    aria-label="范文下一页"
                    disabled={sPage >= samplePages}
                    onClick={() => setSamplePage((p) => Math.min(samplePages, p + 1))}
                  >
                    ›
                  </button>
                </span>
              </figcaption>
              <div className={css.sheet} style={{ width, height: sampleHeight || 200 }}>
                {sampleFailed ? (
                  <div className={css.sheetMsg}>范文没有打开：{sampleFailed}</div>
                ) : !sampleDoc ? (
                  <div className={css.sheetMsg}>正在打开范文…</div>
                ) : (
                  <PageCanvas doc={sampleDoc} n={sPage} width={width} label={`范文第${sPage}页`} />
                )}
              </div>
            </figure>
            <figure className={css.unit} data-nlfm-sheet="mine" data-nlfm-sheet-page={page}>
              <figcaption className={css.unitCap}>
                <b>{mineLabel}</b>
                <span>第{page}/{pages}页</span>
              </figcaption>
              <div className={css.sheet} style={{ width, height: height || 200 }}>
                {failed ? (
                  renderFallback(page)
                ) : !doc ? (
                  <div className={css.sheetMsg}>正在打开…</div>
                ) : (
                  <PageCanvas doc={doc} n={page} width={width} />
                )}
                {doc && k > 0 && <SheetOverlay pageNum={page} sheetWidth={width} paper={paper} output={output} c={c} />}
              </div>
            </figure>
          </div>
        ) : (
          <div className={css.sheetsRow} data-nlfm-spread-view="dual">
            <figure className={css.unit} data-nlfm-sheet="left" data-nlfm-sheet-page={leftPage}>
              <figcaption className={css.unitCap}>
                <b>左页</b>
                <span>第{leftPage}/{pages}页</span>
              </figcaption>
              <div className={css.sheet} style={{ width, height: height || 200 }}>
                {failed ? (
                  renderFallback(leftPage)
                ) : !doc ? (
                  <div className={css.sheetMsg}>正在打开…</div>
                ) : (
                  <PageCanvas doc={doc} n={leftPage} width={width} />
                )}
                {doc && k > 0 && <SheetOverlay pageNum={leftPage} sheetWidth={width} paper={paper} output={output} c={c} />}
              </div>
            </figure>
            <figure className={css.unit} data-nlfm-sheet="right" data-nlfm-sheet-page={rightPage}>
              <figcaption className={css.unitCap}>
                <b>右页</b>
                <span>第{rightPage}/{pages}页</span>
              </figcaption>
              <div className={css.sheet} style={{ width, height: height || 200 }}>
                {failed ? (
                  renderFallback(rightPage)
                ) : !doc ? (
                  <div className={css.sheetMsg}>正在打开…</div>
                ) : (
                  <PageCanvas doc={doc} n={rightPage} width={width} />
                )}
                {doc && k > 0 && <SheetOverlay pageNum={rightPage} sheetWidth={width} paper={paper} output={output} c={c} />}
              </div>
            </figure>
          </div>
        )}
      </div>
    </section>
  )
}

function bandRect(l: Located, items: readonly FormatItem[], map: Output['map'], k: number): { left: number; top: number; width: number; height: number } {
  const s = l.spot
  const it = items.find((x) => x.id === l.id)
  let { x0, x1 } = s
  let top: number
  let bottom: number
  if (s.gap && it?.pair) {
    const es = pageEntries(map, s.page)
    if (es.length) {
      x0 = Math.min(...es.map((e) => e.x0))
      x1 = Math.max(...es.map((e) => e.x1))
    }
    top = s.y + partSize(items, it.pair.from) * 0.3
    bottom = s.yEnd - partSize(items, it.pair.to) * 0.95
  } else {
    const fs = partSize(items, it?.part ?? '正文')
    top = s.y - fs * 0.95
    bottom = s.yEnd + fs * 0.3
  }
  return { left: (x0 - 4) * k, top: top * k, width: (x1 - x0 + 8) * k, height: Math.max(4, (bottom - top) * k) }
}

function PageCanvas({ doc, n, width, label }: { doc: PDFDocumentProxy; n: number; width: number; label?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    let task: RenderTask | undefined
    let alive = true
    void doc.getPage(n).then((page) => {
      const el = canvas.current
      if (!alive || !el || width <= 0) return
      const base = page.getViewport({ scale: 1 })
      const vp = page.getViewport({ scale: (width / base.width) * Math.min(window.devicePixelRatio || 1, MAX_DPR) })
      el.width = Math.floor(vp.width)
      el.height = Math.floor(vp.height)
      task = page.render({ canvas: el, viewport: vp })
      return task.promise
    }).catch(() => undefined)
    return () => {
      alive = false
      task?.cancel()
    }
  }, [doc, n, width])
  return <canvas ref={canvas} role="img" aria-label={label ?? `第${n}页`} />
}
