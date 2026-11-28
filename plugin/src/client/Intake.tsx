/**
 * 新会话页的交件区：两个位置分开交两种文件，三个功能共用。
 * - “论文”（只帮我查叫“要查的论文”）：必交。一键排完、一步步来收Word或Markdown原稿；只帮我查收PDF或Word（docx）。
 * - “格式要求”（二选一）：可同时上传学校的规范文档、格式模板和一篇范文（各自显示、可单独删，绝不静默覆盖），或者选一所内置的学校。
 * - 论文和格式要求传同一个文件时（无论同名同大小还是改名后字节相同），在交件区当场拦截并说清原因。
 */
import { type DragEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import {
  acceptOf, canBe, cleanSearchQuery, duplicateIntakeProblem, extOf, type FormatKind, FORMAT_EXTS, formatPhrase, formatProblem, guessFormatKind, isWordExt, missingFor, PAPER_EXTS, paperProblem, SAMPLE_EXTS, sameFileLike, START_LABEL, startText,
} from '../intake.ts'
import type { IntakeFile, Mode, ModelPreflightResult } from '../shared.ts'
import css from './Hero.module.css'
import { type FileUploadLike, type SessionsLike, triggerHostOpenSettings } from './host.ts'
import { api, checkModelPreflight } from './pdf.ts'
import { UpdateBar } from './UpdateBar.tsx'

/** 交件区里的一个文件：浏览器拿着文件本身，界面用名字、大小和可选的内容哈希。 */
export interface Picked {
  name: string
  bytes: number
  sha256?: string
}

export interface Draft<F extends Picked = Picked> {
  paper?: F
  spec?: F
  template?: F
  sample?: F
  /** 没交格式文件时选的内置学校。 */
  profile?: string
  /** 没交格式文件也没选内置学校时，输入学校或期刊名让排版员检索并交用户确认。 */
  searchQuery?: string
}

export interface SchoolProfile {
  id: string
  name: string
}

type Slot = 'paper' | 'format'

export interface IntakeHandlers {
  /** 往一个位置交文件（点选或拖进来）；replace 是点了某个文件的“换”。 */
  add(slot: Slot, files: File[], replace?: 'paper' | FormatKind): void
  remove(which: 'paper' | FormatKind): void
  /** 在规范、模板、范文之间换角色。 */
  setKind(from: FormatKind, to: FormatKind): void
  setProfile(id: string | undefined): void
  setSearchQuery?(query: string): void
  start(): void
}

export const PAPER_TITLE: Record<Mode, string> = { auto: '论文', step: '论文', check: '要查的论文' }
const PAPER_HINT: Record<Mode, string> = {
  auto: 'Word（docx、doc）或Markdown原稿，正文一个字不改',
  step: 'Word（docx、doc）或Markdown原稿，正文一个字不改',
  check: '排好的PDF或Word（docx、doc）文档，只做检查，不改你的文件',
}
const FORMAT_HINT = '学校或期刊的规范/模板（docx、doc、pdf、txt、md、html）或范文；没有文件可选内置学校，或让排版员上网搜给你确认'
const KIND_TEXT: Record<FormatKind, string> = { spec: '规范', template: '模板', sample: '范文' }
const ALL_KINDS: readonly FormatKind[] = ['spec', 'template', 'sample']

export const sizeText = (bytes: number): string =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(bytes / 1024))}KB`

const extTag = (name: string): string => (/\.([^.]+)$/.exec(name)?.[1] ?? '').slice(0, 4).toUpperCase()

/** 交件区本身（无状态，方便测试）。 */
export function IntakeView({ mode, draft, profiles, profilesError, errors, busy, error, preflightBlock, on, onOpenSettings, onUseAlternativeRoute, onSkipPreflight }: {
  mode: Mode
  draft: Draft
  /** 内置的学校；还没取到是 undefined。 */
  profiles: readonly SchoolProfile[] | undefined
  profilesError?: string
  errors: { paper?: string; format?: string }
  /** 在上传、在发：一句进度。 */
  busy?: string
  error?: string
  /** 开排前模型连通性预检拦截信息（不可用时直接在交件区提供打开模型设置 / 一键切已登录账号 / 超时直通按钮）。 */
  preflightBlock?: ModelPreflightResult
  on: IntakeHandlers
  onOpenSettings?: () => void
  onUseAlternativeRoute?: (route: { provider: string; model: string }) => void
  onSkipPreflight?: () => void
}) {
  const dupError = duplicateIntakeProblem(draft)
  const missing = missingFor(mode, draft)
  const hasFormat = !!(draft.spec || draft.template || draft.sample)
  const formatCount = [draft.spec, draft.template, draft.sample].filter(Boolean).length
  const profileName = profiles?.find((p) => p.id === draft.profile)?.name
  const ready = !missing && !busy
  const formatError = errors.format || dupError || undefined
  return (
    <section className={css.intake} aria-label="交文件" data-nlfm-intake="" data-nlfm-intake-mode={mode}>
      <div className={css.slots}>
        <DropSlot
          slot="paper" title={PAPER_TITLE[mode]} badge="必交" hint={PAPER_HINT[mode]} accept={acceptOf(PAPER_EXTS[mode])}
          empty={!draft.paper} error={errors.paper} disabled={!!busy} onFiles={(fs) => on.add('paper', fs)}
          emptyText={mode === 'check' ? '把PDF、docx或doc拖到这里，或点这里选' : '把docx、doc或md拖到这里，或点这里选'}
        >
          {draft.paper && <FileRow file={draft.paper} which="paper" accept={acceptOf(PAPER_EXTS[mode])} disabled={!!busy} on={on} />}
        </DropSlot>
        <DropSlot
          slot="format" title="格式要求" badge="三选一" hint={FORMAT_HINT} accept={acceptOf(FORMAT_EXTS)}
          empty={!hasFormat} error={formatError} disabled={!!busy} onFiles={(fs) => on.add('format', fs)}
          emptyText="规范、模板、范文拖到这里，或点这里选"
          more={hasFormat && formatCount < 3 ? '再加一份规范、模板或范文' : undefined}
        >
          {ALL_KINDS.map((k) => {
            const f = draft[k]
            if (!f) return null
            // PDF 与 Word（docx/doc）均可在「规范 / 模板 / 范文」间一键切换角色；其余文本格式支持在「规范 / 模板」间切换
            const ext = extOf(f.name)
            const roleCandidates: readonly FormatKind[] = ext === '.pdf' || isWordExt(ext) ? ALL_KINDS : ['spec', 'template']
            const switchTargets = roleCandidates.filter((t) => t === k || (canUseFormatRole(f.name, t) && (!draft[t] || canUseFormatRole(draft[t]!.name, k))))
            const canSwitch = switchTargets.length > 1 && switchTargets.includes(k)
            return (
              <FileRow key={k} file={f} which={k} accept={acceptOf(k === 'sample' ? SAMPLE_EXTS : FORMAT_EXTS)} disabled={!!busy} on={on}>
                {canSwitch ? (
                  <span className={css.kinds} role="group" aria-label={`《${f.name}》是`}>
                    {switchTargets.map((x) => (
                      <button key={x} type="button" aria-pressed={x === k} data-nlfm-role-btn={x} disabled={!!busy} onClick={() => x !== k && on.setKind(k, x)}>{KIND_TEXT[x]}</button>
                    ))}
                  </span>
                ) : (
                  <span className={css.kindTag}>{KIND_TEXT[k]}</span>
                )}
              </FileRow>
            )
          })}
          {!hasFormat && (
            <>
              <div className={css.schools} data-nlfm-schools="">
                <span className={css.schoolsHead}>不传格式文件，可选内置学校：</span>
                {profiles === undefined ? (
                  <span className={css.dim}>{profilesError ? `内置格式没取到：${profilesError}` : '正在读内置格式…'}</span>
                ) : profiles.length === 0 ? (
                  <span className={css.dim}>还没有内置的学校格式，请上传规范或输入学校名搜索</span>
                ) : (
                  <span className={css.chips} role="radiogroup" aria-label="内置的学校格式">
                    {profiles.map((p) => (
                      <button
                        key={p.id} type="button" role="radio" aria-checked={draft.profile === p.id} data-nlfm-profile={p.id} disabled={!!busy}
                        className={draft.profile === p.id ? css.chipOn : css.chip}
                        onClick={() => on.setProfile(draft.profile === p.id ? undefined : p.id)}
                      >
                        {p.name}
                      </button>
                    ))}
                  </span>
                )}
              </div>
              <div className={css.searchSpec} data-nlfm-search-spec="">
                <label className={css.schoolsHead} htmlFor="nlfm-search-spec-input">
                  没有文件也没在上面？让排版员搜规范给你确认：
                </label>
                <div className={css.searchRow}>
                  <input
                    id="nlfm-search-spec-input"
                    type="text"
                    className={css.searchInput}
                    data-nlfm-search-input=""
                    disabled={!!busy}
                    maxLength={120}
                    placeholder="输入学校或期刊名，如：示例大学硕士学位论文、某期刊投稿"
                    value={draft.searchQuery ?? ''}
                    onChange={(e) => on.setSearchQuery?.(e.currentTarget.value)}
                  />
                  {draft.searchQuery && (
                    <button type="button" className={css.searchClear} disabled={!!busy} onClick={() => on.setSearchQuery?.('')}>
                      清空
                    </button>
                  )}
                </div>
              </div>
            </>
          )}
        </DropSlot>
      </div>
      <div className={css.go}>
        <p className={css.goText} aria-live="polite">
          {busy ?? (missing || `${mode === 'check' ? '查' : '排'}《${draft.paper!.name}》，格式按${formatPhrase({ ...draft, ...(profileName ? { profileName } : {}) })}`)}
        </p>
        <button type="button" className={css.start} disabled={!ready} data-nlfm-start="" onClick={() => on.start()}>
          {START_LABEL[mode]}
        </button>
      </div>
      {error && (
        <div role="alert" className={css.preflightAlert} data-nlfm-intake-error="">
          <p className={css.error}>{error}</p>
          {(preflightBlock || /密钥|模型|登录|额度/.test(error)) && preflightBlock?.code !== 'WORKFLOW_SANDBOX_UNSUPPORTED' && (onOpenSettings || (preflightBlock?.alternativeRoute && onUseAlternativeRoute) || (preflightBlock?.code === 'TIMEOUT' && onSkipPreflight)) && (
            <div className={css.preflightActs}>
              {preflightBlock?.code === 'TIMEOUT' && onSkipPreflight && (
                <button
                  type="button"
                  className={css.retryBtn}
                  disabled={!!busy}
                  data-nlfm-intake-skip-preflight=""
                  onClick={onSkipPreflight}
                >
                  模型较慢，跳过检测直接开始
                </button>
              )}
              {preflightBlock?.alternativeRoute && onUseAlternativeRoute && (
                <button
                  type="button"
                  className={css.retryBtn}
                  disabled={!!busy}
                  data-nlfm-intake-use-account=""
                  onClick={() => onUseAlternativeRoute(preflightBlock.alternativeRoute!)}
                >
                  改用{preflightBlock.alternativeRoute.label}开始
                </button>
              )}
              {onOpenSettings && (
                <button
                  type="button"
                  className={css.retryGhost}
                  disabled={!!busy}
                  data-nlfm-intake-open-settings=""
                  onClick={onOpenSettings}
                >
                  打开模型设置
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}

/** 一个位置：标题、说明、拖放区（空的时候整块能点）、交了的文件。 */
function DropSlot({ slot, title, badge, hint, accept, empty, emptyText, error, disabled, more, onFiles, children }: {
  slot: Slot
  title: string
  badge: string
  hint: string
  accept: string
  empty: boolean
  emptyText: string
  error?: string
  disabled: boolean
  more?: string
  onFiles: (files: File[]) => void
  children?: ReactNode
}) {
  const input = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  const files = (e: DragEvent) => e.dataTransfer?.types?.includes('Files')
  const stop = (e: DragEvent) => {
    if (!files(e)) return false
    e.preventDefault()
    e.stopPropagation()
    return true
  }
  return (
    <div
      className={[css.slot, over ? css.over : '', error ? css.slotBad : ''].filter(Boolean).join(' ')}
      data-nlfm-slot={slot}
      onDragEnter={(e) => stop(e) && !disabled && setOver(true)}
      onDragOver={(e) => {
        if (!stop(e)) return
        e.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
      }}
      onDragLeave={(e) => {
        if (!stop(e)) return
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
      }}
      onDrop={(e) => {
        if (!stop(e)) return
        setOver(false)
        if (!disabled) onFiles([...e.dataTransfer.files])
      }}
    >
      <div className={css.slotHead}>
        <b>{title}</b>
        <i className={badge === '必交' ? css.must : css.may}>{badge}</i>
      </div>
      <p className={css.slotHint}>{hint}</p>
      <input
        ref={input} type="file" accept={accept} multiple={slot === 'format'} hidden data-nlfm-file={slot}
        onChange={(e) => {
          const list = [...(e.currentTarget.files ?? [])]
          e.currentTarget.value = ''
          if (list.length) onFiles(list)
        }}
      />
      {empty ? (
        <button type="button" className={css.drop} disabled={disabled} onClick={() => input.current?.click()}>
          {emptyText}
        </button>
      ) : (
        <div className={css.picked}>{children}</div>
      )}
      {empty && slot === 'format' && children}
      {more && (
        <button type="button" className={css.more} disabled={disabled} data-nlfm-add-more="" onClick={() => input.current?.click()}>+ {more}</button>
      )}
      {error && <p className={css.slotError} role="alert" data-nlfm-slot-error={slot}>{error}</p>}
    </div>
  )
}

/** 交了的一个文件：类型、名字、大小、角色标记、换、删。 */
function FileRow({ file, which, accept, disabled, on, children }: { file: Picked; which: 'paper' | FormatKind; accept: string; disabled: boolean; on: IntakeHandlers; children?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null)
  const slot: Slot = which === 'paper' ? 'paper' : 'format'
  return (
    <div className={css.file} data-nlfm-picked={which}>
      <span className={css.ext} aria-hidden="true">{extTag(file.name)}</span>
      <span className={css.fileName} title={file.name}>{file.name}</span>
      <span className={css.fileSize}>{sizeText(file.bytes)}</span>
      {children}
      <span className={css.fileActs}>
        <input
          ref={input} type="file" accept={accept} hidden
          onChange={(e) => {
            const list = [...(e.currentTarget.files ?? [])]
            e.currentTarget.value = ''
            if (list.length) on.add(slot, list.slice(0, 1), which)
          }}
        />
        <button type="button" disabled={disabled} onClick={() => input.current?.click()} aria-label={`换掉《${file.name}》`}>换</button>
        <button type="button" disabled={disabled} onClick={() => on.remove(which)} aria-label={`删掉《${file.name}》`}>删</button>
      </span>
    </div>
  )
}

// ---------------------------------------------------------------- 交文件的规则（纯函数）

/**
 * 往“格式要求”里放文件：
 * - 不静默覆盖已上传的文件！当没点“换”（replace 为空）时，如果猜出的槽位已被占用，自动放入空的模板槽或范文槽；
 *   若三个槽位都满了，保留原文件并提示用户点“换”或先“删”。
 * - 严格拦截与论文相同的文件，或重复上传已在格式要求里的同一份文件。
 */
export function addFormat<F extends Picked>(d: Draft<F>, files: readonly F[], replace?: FormatKind): { draft: Draft<F>; error?: string } {
  let next: Draft<F> = { ...d }
  const bad: string[] = []
  for (const f of files) {
    const problem = formatProblem(f.name)
    if (problem) {
      bad.push(`《${f.name}》：${problem}`)
      continue
    }
    if (sameFileLike(f, next.paper)) {
      bad.push(`《${f.name}》已经放在“论文”里了：格式要求请放学校的规范、模板或范文，不能放论文本身`)
      continue
    }
    const existingDup = ALL_KINDS.find((k) => k !== replace && sameFileLike(f, next[k]))
    if (existingDup) {
      bad.push(`《${f.name}》已经在“格式要求”里了，不用重复传`)
      continue
    }

    if (replace) {
      const kind: FormatKind = canBe(f.name, replace) ? replace : 'spec'
      // 若 replace 目标是 sample 但文件当不了 sample（如普通 txt），不悄悄盖掉已有的 spec，而是放到空的 template 或报错
      if (kind !== replace && next[kind]) {
        if (!next.template && canBe(f.name, 'template')) {
          next = { ...next, template: f }
        } else {
          bad.push(`《${f.name}》不能作为${KIND_TEXT[replace]}，已保留你原来上传的《${next[kind]!.name}》`)
        }
      } else {
        next = { ...next, [kind]: f }
      }
      replace = undefined
      continue
    }

    let target: FormatKind | undefined
    const guessed = guessFormatKind(f.name)
    if (!next[guessed] && canBe(f.name, guessed)) {
      target = guessed
    } else if (extOf(f.name) === '.pdf' && !next.sample && canBe(f.name, 'sample')) {
      // 两份 PDF 一起放进来：一份规范、一份范文
      target = 'sample'
    } else if (extOf(f.name) === '.pdf' && !next.spec && canBe(f.name, 'spec')) {
      target = 'spec'
    } else if (!next.template && canBe(f.name, 'template')) {
      // 已经有了一份规范（例如编写规范.docx），再传第二份规范或模板（例如基本格式.docx）放进“模板”，绝不静默盖掉第一份！
      target = 'template'
    } else if (!next.spec && canBe(f.name, 'spec')) {
      target = 'spec'
    } else if (!next.sample && canBe(f.name, 'sample')) {
      target = 'sample'
    }

    if (!target) {
      bad.push(`规范、模板、范文三个位置都已放满，《${f.name}》没有覆盖已有文件；如需替换请点对应文件右侧的“换”或先“删”`)
      continue
    }
    next = { ...next, [target]: f }
  }
  if (next.spec || next.template || next.sample) {
    const { profile: _p, searchQuery: _sq, ...rest } = next
    next = rest
  }
  return { draft: next, ...(bad.length ? { error: bad.join('；') } : {}) }
}

/** 往“论文”位置放文件：只收一份，类型不对或和格式要求撞同一份文件就不收、说清楚。 */
export function addPaper<F extends Picked>(mode: Mode, d: Draft<F>, files: readonly F[]): { draft: Draft<F>; error?: string } {
  const f = files[0]
  if (!f) return { draft: d }
  const problem = paperProblem(mode, f.name)
  if (problem) return { draft: d, error: problem }
  const collide = ALL_KINDS.find((k) => sameFileLike(f, d[k]))
  if (collide) {
    return { draft: d, error: `《${f.name}》已经放在“格式要求”里了：不能把同一个文件同时当论文和格式要求` }
  }
  return { draft: { ...d, paper: f }, ...(files.length > 1 ? { error: `只收一份论文，用了《${f.name}》` } : {}) }
}

/** 在两种角色之间对调（严格按文件名特征判断）。 */
export function flipKind<F extends Picked>(d: Draft<F>, from: FormatKind, to: FormatKind): Draft<F> {
  const a = d[from]
  if (!a || from === to || !canBe(a.name, to)) return d
  const b = d[to]
  if (b && !canBe(b.name, from)) return d
  const next: Draft<F> = { ...d, [to]: a }
  if (b) next[from] = b
  else delete next[from]
  return next
}

/** 界面显式点击切换格式角色时：PDF 与任意 Word（docx/doc）都可担任规范、模板或范文。 */
export function canUseFormatRole(name: string, kind: FormatKind): boolean {
  const ext = extOf(name)
  if (kind === 'spec' || kind === 'template') return FORMAT_EXTS.includes(ext)
  return ext === '.pdf' || isWordExt(ext)
}

export function flipFormatRole<F extends Picked>(d: Draft<F>, from: FormatKind, to: FormatKind): Draft<F> {
  const a = d[from]
  if (!a || from === to || !canUseFormatRole(a.name, to)) return d
  const b = d[to]
  if (b && !canUseFormatRole(b.name, from)) return d
  const next: Draft<F> = { ...d, [to]: a }
  if (b) next[from] = b
  else delete next[from]
  return next
}

// ---------------------------------------------------------------- 接上 dsh：浏览器端计算哈希、上传、记交件、替用户发话

interface UploadedRef { receiptId: string; file: IntakeFile }

async function browserFileSha256(file: Blob): Promise<string | undefined> {
  try {
    if (typeof crypto === 'undefined' || !crypto.subtle) return undefined
    const buf = await file.arrayBuffer()
    const hash = await crypto.subtle.digest('SHA-256', buf)
    return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return undefined
  }
}

/** 交件区（有状态）：拿着文件，计算哈希防改名同文件碰撞，点开始时上传、记到宿主、替用户发话。 */
export function IntakeDock({ mode, sessionId, fileUpload, sessions, ensurePreset, onStarted }: {
  mode: Mode
  sessionId: string
  fileUpload: () => FileUploadLike | undefined
  sessions: () => SessionsLike | undefined
  ensurePreset?: (mode: Mode) => Promise<void>
  onStarted?: () => void
}) {
  const [draft, setDraft] = useState<Draft<File & Picked>>({})
  const [errors, setErrors] = useState<{ paper?: string; format?: string }>({})
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState('')
  const [preflightBlock, setPreflightBlock] = useState<ModelPreflightResult>()
  const [profiles, setProfiles] = useState<SchoolProfile[]>()
  const [profilesError, setProfilesError] = useState<string>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    fetch(api('profiles'))
      .then(async (r) => {
        const json = (await r.json()) as { ok: boolean; profiles?: SchoolProfile[]; error?: string }
        if (!alive) return
        if (json.ok && json.profiles) setProfiles(json.profiles)
        else setProfilesError(json.error ?? `HTTP ${r.status}`)
      })
      .catch((err: unknown) => alive && setProfilesError(err instanceof Error ? err.message : String(err)))
    return () => {
      alive = false
    }
  }, [attempt])

  // 换了功能（论文位置收的类型跟着变）：交错了的论文提示一句，不悄悄删
  useEffect(() => {
    setErrors((e) => {
      const { paper: _p, ...rest } = e
      return draft.paper && paperProblem(mode, draft.paper.name) ? { ...rest, paper: paperProblem(mode, draft.paper.name) } : rest
    })
  }, [mode])

  const attachHashes = (items: readonly (File & Picked)[]) => {
    for (const item of items) {
      void browserFileSha256(item).then((sha) => {
        if (!sha) return
        item.sha256 = sha
        // 触发一次状态刷新，让改名但内容相同的论文与规范立刻被 duplicateIntakeProblem 拦下
        setDraft((cur) => ({ ...cur }))
      })
    }
  }

  const asPicked = (fs: File[]) => {
    const list = fs.map((f) => Object.assign(f, { bytes: f.size }) as File & Picked)
    attachHashes(list)
    return list
  }

  const on: IntakeHandlers = {
    add(slot, files, replace) {
      setError('')
      if (slot === 'paper') {
        const r = addPaper(mode, draft, asPicked(files))
        setDraft(r.draft)
        setErrors((e) => ({ ...e, paper: r.error }))
      } else {
        const r = addFormat(draft, asPicked(files), replace === 'paper' ? undefined : replace)
        setDraft(r.draft)
        setErrors((e) => ({ ...e, format: r.error }))
      }
    },
    remove(which) {
      const next = { ...draft }
      delete next[which]
      setDraft(next)
      // 跨槽重复校验报错可能挂在另一槽（如删论文后，格式要求槽上的“已放在论文里”报错应同步清掉）
      setErrors({})
    },
    setKind(from, to) {
      setDraft((d) => flipFormatRole(d, from, to))
    },
    setProfile(id) {
      setDraft((d) => {
        const { profile: _p, searchQuery: _sq, ...rest } = d
        return id ? { ...rest, profile: id } : rest
      })
      if (profilesError) setAttempt((n) => n + 1)
    },
    setSearchQuery(query) {
      setDraft((d) => {
        const { profile: _p, searchQuery: _sq, ...rest } = d
        return query ? { ...rest, searchQuery: query } : rest
      })
    },
    start() {
      void begin()
    },
  }

  const startSeqRef = useRef(0)

  async function begin(opts?: { adoptRoute?: { provider: string; model: string }; skipPreflight?: boolean }): Promise<void> {
    if (missingFor(mode, draft) || busy) return
    const uploader = fileUpload()
    const svc = sessions()
    if (!uploader || !svc) {
      setError('现在交不了文件（上传服务未就绪），请刷新页面再试；也可以把文件作为附件直接发给排版员')
      return
    }
    const seq = ++startSeqRef.current
    setError('')
    setPreflightBlock(undefined)
    try {
      await ensurePreset?.(mode)
      if (startSeqRef.current !== seq) return
      if (!opts?.skipPreflight) {
        setBusy('正在检测模型连接…')
        const pre = await checkModelPreflight(sessionId, opts?.adoptRoute ? { adoptRoute: opts.adoptRoute } : {})
        if (startSeqRef.current !== seq) return
        if (!pre.ok) {
          setBusy(undefined)
          setPreflightBlock(pre)
          setError(
            pre.code === 'TIMEOUT'
              ? (pre.error ?? '模型响应偏慢（可能正在深度思考中）。若确认模型配置正常，可直接跳过检测开始排版。')
              : (pre.error ?? '当前模型不可用，请先在「设置 → 模型」配置有效密钥或登录DeepSeek账号后再点开始。'),
          )
          return
        }
      }
      const up = async (f: File & Picked, what: string): Promise<UploadedRef> => {
        setBusy(`正在上传${what}《${f.name}》…`)
        const r = await uploader.upload(sessionId, f, f.name, undefined, (p) => {
          if (p.total) setBusy(`正在上传${what}《${f.name}》…${Math.round((100 * p.loaded) / p.total)}%`)
        })
        if (!r.ok) throw new Error(`《${f.name}》没传上去：${r.error.message}`)
        return { receiptId: String(r.value.receiptId), file: { attachmentId: String(r.value.file.attachmentId), name: r.value.file.name, bytes: r.value.file.bytes } }
      }
      const paper = await up(draft.paper!, mode === 'check' ? '要查的论文' : '论文')
      const spec = draft.spec ? await up(draft.spec, '规范') : undefined
      const template = draft.template ? await up(draft.template, '格式模板') : undefined
      let sample = draft.sample ? await up(draft.sample, '范文') : undefined
      const sampleExt = sample ? extOf(sample.file.name) : ''
      if (sample && isWordExt(sampleExt) && !canBe(sample.file.name, 'sample')) {
        const stem = sample.file.name.replace(/\.(docx|doc)$/i, '')
        sample = { ...sample, file: { ...sample.file, name: `${stem}（范文）${sampleExt}` } }
      }
      const hasFmt = !!(spec || template || sample)
      const sq = cleanSearchQuery(draft.searchQuery)
      setBusy('正在交给排版员…')
      const r = await fetch(api(`intake?session=${encodeURIComponent(sessionId)}&mode=${mode}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paper: paper.file,
          ...(spec ? { spec: spec.file } : {}),
          ...(template ? { template: template.file } : {}),
          ...(sample ? { sample: sample.file } : {}),
          ...(!hasFmt && draft.profile ? { profile: draft.profile } : {}),
          ...(!hasFmt && !draft.profile && sq.length >= 2 ? { searchQuery: sq } : {}),
        }),
      })
      const json = (await r.json()) as { ok: boolean; error?: string }
      if (!json.ok) throw new Error(json.error ?? `HTTP ${r.status}`)
      const profileName = profiles?.find((p) => p.id === draft.profile)?.name
      const text = startText(mode, {
        paper: paper.file,
        ...(spec ? { spec: spec.file } : {}),
        ...(template ? { template: template.file } : {}),
        ...(sample ? { sample: sample.file } : {}),
        ...(!hasFmt && draft.profile ? { profile: draft.profile, ...(profileName ? { profileName } : {}) } : {}),
        ...(!hasFmt && !draft.profile && sq.length >= 2 ? { searchQuery: sq } : {}),
      })
      const content = [
        { type: 'text' as const, text },
        ...[paper, spec, template, sample].filter((x): x is UploadedRef => !!x).map((x) => ({ type: 'file' as const, receiptId: x.receiptId })),
      ]
      const sent = await svc.using(sessionId, { source: 'controllerOperation' }, async (ref) => (await ref.ready).session.prompt(content, 'queue'))
      if (!sent.ok) throw new Error(`没发出去：${sent.error.message}`)
      setBusy('已经交给排版员了')
      onStarted?.()
    } catch (err) {
      setBusy(undefined)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  return (
    <>
      <IntakeView
        mode={mode}
        draft={draft}
        profiles={profiles}
        {...(profilesError ? { profilesError } : {})}
        errors={errors}
        {...(busy ? { busy } : {})}
        error={error}
        {...(preflightBlock ? { preflightBlock } : {})}
        on={on}
        onOpenSettings={() => {
          triggerHostOpenSettings(typeof document !== 'undefined' ? document : undefined, { preferModels: true })
        }}
        onUseAlternativeRoute={(route) => {
          void begin({ adoptRoute: route })
        }}
        onSkipPreflight={() => {
          void begin({ skipPreflight: true })
        }}
      />
      <UpdateBar />
    </>
  )
}
