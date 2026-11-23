/**
 * 交件（新会话页的两个位置）：哪个位置收什么文件、文件交错了怎么说、什么时候能开始、开始时替用户发的那句话、
 * 宿主收到的交件记录怎么校验。浏览器端、宿主端、agent 端共用，不 import 运行时代码。
 *
 * - “论文”位置：一键排完、一步步来收 Word（docx、doc）或 Markdown 原稿；只帮我查收 PDF 或 Word（docx、doc）。
 * - “格式要求”位置：可同时放学校的规范文档（docx、doc、pdf、txt、md、html）、格式模板（docx、doc、pdf、txt、md、html）和一篇范文（PDF 或带范文/模板字样的 Word），
 *   各自显示、可单独删；都不给时可选一所内置学校，或输入学校/期刊名让排版员先检索官方格式规范给用户确认。
 * - 论文和格式要求严禁传同一个文件（按附件哈希或文件名+字节数拦截）。
 */
import type { Intake, IntakeFile, Mode } from './shared.ts'

export type FormatKind = 'spec' | 'template' | 'sample'

/** 文件名的扩展名（小写，带点）。 */
export const extOf = (name: string): string => /\.[^./\\]+$/.exec(name)?.[0]?.toLowerCase() ?? ''

export const isWordExt = (ext: string): boolean => ext === '.docx' || ext === '.doc'

/** “论文”位置收的扩展名（全面支持 .docx 与老式 .doc）。 */
export const PAPER_EXTS: Record<Mode, readonly string[]> = {
  auto: ['.docx', '.doc', '.md', '.markdown'],
  step: ['.docx', '.doc', '.md', '.markdown'],
  check: ['.pdf', '.docx', '.doc'],
}
/**
 * “格式要求”位置收的扩展名：规范、模板可以是 docx、doc、pdf、txt、md、markdown、html、htm；范文可以是 PDF 或 Word（docx、doc）。
 */
export const SPEC_EXTS = ['.docx', '.doc', '.pdf', '.txt', '.md', '.markdown', '.html', '.htm'] as const
export const SAMPLE_EXTS = ['.pdf', '.docx', '.doc'] as const
export const FORMAT_EXTS: readonly string[] = SPEC_EXTS

/** 文件选择框的 accept。 */
export const acceptOf = (exts: readonly string[]): string => exts.join(',')

/** “论文”位置交错了文件：返回一句给人看的话；交对了返回空串。 */
export function paperProblem(mode: Mode, name: string): string {
  const ext = extOf(name)
  if (PAPER_EXTS[mode].includes(ext)) return ''
  if (mode === 'check') {
    return '这里放要查的论文：PDF或Word（docx、doc）。'
  }
  if (ext === '.pdf') return '排版要用原稿（Word的docx/doc或Markdown），PDF排不了；只想检查排好的PDF，请新建会话选“只帮我查”。'
  return '这里放论文原稿：Word（docx、doc）或Markdown。'
}

/** “格式要求”位置交错了文件：返回一句话；交对了返回空串。 */
export function formatProblem(name: string): string {
  const ext = extOf(name)
  if (FORMAT_EXTS.includes(ext)) return ''
  return '格式要求收学校或期刊的规范/模板（docx、doc、pdf、txt、md、html），或一篇范文（PDF或Word）。'
}

/** 交进“格式要求”的文件先猜是规范、模板还是范文。 */
export function guessFormatKind(name: string): FormatKind {
  const stem = name.replace(/\.[^.]+$/, '')
  const ext = extOf(name)
  if (isWordExt(ext)) {
    if (/范文|样文/.test(stem)) return 'sample'
    if (/模板/.test(stem) && !/规范|细则|规定|要求/.test(stem)) return 'template'
    return 'spec'
  }
  if (ext !== '.pdf') return 'spec'
  if (/规范|要求|规定|细则|标准|办法|格式|说明|指南|撰写|编写/.test(stem)) return 'spec'
  if (/模板/.test(stem)) return 'template'
  return 'sample'
}

/** 这个文件能不能当这一种。 */
export const canBe = (name: string, kind: FormatKind): boolean => {
  const ext = extOf(name)
  if (kind === 'spec' || kind === 'template') return FORMAT_EXTS.includes(ext)
  if (ext === '.pdf') return true
  return isWordExt(ext) && /范文|样文|模板/.test(name)
}

export interface DraftFileLike {
  name: string
  bytes?: number
  sha256?: string
  attachmentId?: string
}

/** 两份文件是不是同一份（优先比内容哈希/attachmentId，还没有哈希时比对象引用或同名同字节）。 */
export function sameFileLike(a: DraftFileLike | undefined, b: DraftFileLike | undefined): boolean {
  if (!a || !b) return false
  if (a === b) return true
  const ha = a.attachmentId || a.sha256
  const hb = b.attachmentId || b.sha256
  if (ha && hb) return ha === hb
  if (a.name === b.name && a.bytes !== undefined && b.bytes !== undefined && a.bytes === b.bytes) return true
  return false
}

/** 交件区当前的样子（浏览器端的草稿）。 */
export interface IntakeDraft {
  paper?: DraftFileLike
  spec?: DraftFileLike
  template?: DraftFileLike
  sample?: DraftFileLike
  profile?: string
  searchQuery?: string
}

/** 检查论文与格式文件是否撞了同一份文件；有冲突返回给人看的报错，无冲突返回空串。 */
export function duplicateIntakeProblem(d: IntakeDraft): string {
  if (!d.paper) return ''
  if (sameFileLike(d.paper, d.spec)) return `论文和格式规范传了同一个文件《${d.paper.name}》：请在“格式要求”里换放学校的格式规范，不要放论文本身。`
  if (sameFileLike(d.paper, d.template)) return `论文和格式模板传了同一个文件《${d.paper.name}》：请在“格式要求”里换放学校的空白模板或规范，不要放论文本身。`
  if (sameFileLike(d.paper, d.sample)) return `论文和范文传了同一个文件《${d.paper.name}》：范文请放另一篇已通过的学长学姐论文，不要放你自己的原稿。`
  return ''
}

export const cleanSearchQuery = (q: string | undefined): string =>
  typeof q === 'string' ? q.replace(/[\r\n\t]+/g, ' ').trim() : ''

/** 能不能开始：论文交了且是对的；格式文件给了、选了学校或填了要搜的学校/期刊名；没有同文件冲突。返回还差什么（空串 = 可以开始）。 */
export function missingFor(mode: Mode, d: IntakeDraft): string {
  const paper = mode === 'check' ? '要查的论文（PDF或Word）' : '论文（Word或Markdown）'
  if (!d.paper) return `还差${paper}`
  if (paperProblem(mode, d.paper.name)) return `${paper}的文件类型不对`
  const dup = duplicateIntakeProblem(d)
  if (dup) return dup
  const sq = cleanSearchQuery(d.searchQuery)
  if (sq.length === 1) return '要搜索的学校或期刊名至少写2个字'
  if (!d.spec && !d.template && !d.sample && !d.profile && sq.length < 2) {
    return '还差格式：传规范/模板/范文、选内置学校，或输入学校/期刊名让排版员搜规范给你确认'
  }
  return ''
}

/** 开始按钮上的字。 */
export const START_LABEL: Record<Mode, string> = { auto: '开始排', step: '开始', check: '开始检查' }

/** 格式那一半说成一句话：“学校规范《x》、格式模板《y》和范文《z》”、“内置的「××」”或“先搜索「××」规范给你确认”。 */
export function formatPhrase(x: { spec?: { name: string }; template?: { name: string }; sample?: { name: string }; profile?: string; profileName?: string; searchQuery?: string }): string {
  const files = [
    x.spec ? `学校规范《${x.spec.name}》` : '',
    x.template ? `格式模板《${x.template.name}》` : '',
    x.sample ? `范文《${x.sample.name}》` : '',
  ].filter(Boolean)
  if (files.length === 1) return files[0]!
  if (files.length === 2) return `${files[0]}和${files[1]}`
  if (files.length >= 3) return `${files.slice(0, -1).join('、')}和${files.at(-1)}`
  if (x.profile) return `内置的「${x.profileName || x.profile}」`
  const sq = cleanSearchQuery(x.searchQuery)
  if (sq.length >= 2) return `先搜索「${sq}」官方规范给你确认`
  return ''
}

/** 点了开始，替用户在对话里发的那句话：说清哪个文件是干什么的（排版员看得懂，用户也看得懂）。 */
export function startText(mode: Mode, x: { paper: { name: string }; spec?: { name: string }; template?: { name: string }; sample?: { name: string }; profile?: string; profileName?: string; searchQuery?: string }): string {
  const hasFilesOrProfile = !!(x.spec || x.template || x.sample || x.profile)
  const sq = cleanSearchQuery(x.searchQuery)
  if (!hasFilesOrProfile && sq.length >= 2) {
    if (mode === 'check') return `开始检查。要查的论文是《${x.paper.name}》，请先帮我搜索「${sq}」的官方格式规范，列出规范来源和主要要求给我确认，我确认后再开始检查。`
    if (mode === 'step') return `开始。论文是《${x.paper.name}》，请先帮我搜索「${sq}」的官方格式规范，列出规范来源和主要要求给我确认，一步步来。`
    return `开始排。论文是《${x.paper.name}》，请先帮我搜索「${sq}」的官方格式规范，列出规范来源和主要要求给我确认，我确认后再开始排。`
  }
  const fmt = formatPhrase(x)
  if (mode === 'check') return `开始检查。要查的论文是《${x.paper.name}》，格式按${fmt}。`
  if (mode === 'step') return `开始。论文是《${x.paper.name}》，格式按${fmt}。一步步来。`
  return `开始排。论文是《${x.paper.name}》，格式按${fmt}。`
}

const isFile = (v: unknown): v is IntakeFile => {
  const f = v as IntakeFile | undefined
  // dsh 的附件 id 形如 sha256:<64位十六进制>（本机实测）；只收这种字符，不收路径
  return !!f && typeof f.attachmentId === 'string' && /^[\w:.-]{8,160}$/.test(f.attachmentId) && !f.attachmentId.includes('..') && typeof f.name === 'string' && f.name.length > 0 && f.name.length < 300 && typeof f.bytes === 'number' && f.bytes >= 0
}
const pickFile = (f: IntakeFile): IntakeFile => ({ attachmentId: f.attachmentId, name: f.name, bytes: f.bytes })

/**
 * 宿主收到的交件记录（POST /api/nlfm/intake 的 body）：形状和文件类型都对才收。
 * profiles 是内置学校的清单（id → 名字），选的学校要在里面；没传文件也没选内置学校时允许给 searchQuery。
 */
export function parseIntake(mode: Mode, body: unknown, profiles: ReadonlyMap<string, string>, now = Date.now()): { intake: Intake } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>
  if (!isFile(b.paper)) return { error: '缺少论文，或者论文的记录不对' }
  const bad = paperProblem(mode, b.paper.name)
  if (bad) return { error: bad }
  if (b.spec !== undefined && (!isFile(b.spec) || !canBe(b.spec.name, 'spec'))) return { error: '规范文档要是docx、doc、pdf、txt、md或html' }
  if (b.template !== undefined && (!isFile(b.template) || !canBe(b.template.name, 'template'))) return { error: '格式模板要是docx、doc、pdf、txt、md或html' }
  if (b.sample !== undefined && (!isFile(b.sample) || !canBe(b.sample.name, 'sample'))) return { error: '范文要是PDF（或带范文/模板字样的Word）' }
  // 规范、模板、范文都不能是论文本身（同一份字节就是同一个附件 id）
  if (b.spec !== undefined && (b.spec as IntakeFile).attachmentId === b.paper.attachmentId) {
    return { error: '规范文档和论文是同一个文件：格式要求里请放学校的规范，不要放论文本身' }
  }
  if (b.template !== undefined && (b.template as IntakeFile).attachmentId === b.paper.attachmentId) {
    return { error: '格式模板和论文是同一个文件：格式要求里请放学校的模板或规范，不要放论文本身' }
  }
  if (b.sample !== undefined && isFile(b.sample) && b.sample.attachmentId === b.paper.attachmentId) {
    return { error: '范文和论文是同一个文件：范文请放一篇已排好的论文，不要放你自己的原稿' }
  }
  const fmtFiles = [b.spec, b.template, b.sample].filter(isFile)
  for (let i = 0; i < fmtFiles.length; i += 1) {
    for (let j = i + 1; j < fmtFiles.length; j += 1) {
      if (fmtFiles[i]!.attachmentId === fmtFiles[j]!.attachmentId) {
        return { error: `格式要求里重复传了同一个文件《${fmtFiles[i]!.name}》` }
      }
    }
  }
  const profile = typeof b.profile === 'string' && b.profile ? b.profile : undefined
  if (profile !== undefined && !profiles.has(profile)) return { error: `没有叫${profile}的内置格式` }
  const rawQuery = typeof b.searchQuery === 'string' ? cleanSearchQuery(b.searchQuery) : ''
  if (rawQuery && (rawQuery.length < 2 || rawQuery.length > 120)) {
    return { error: '要搜索的学校或期刊名长度应在2到120个字之间' }
  }
  const searchQuery = rawQuery.length >= 2 ? rawQuery : undefined
  const withFormat = b.spec !== undefined || b.template !== undefined || b.sample !== undefined
  if (!withFormat && !profile && !searchQuery) {
    return { error: '格式要求没给：交学校的规范/模板/范文、选一所内置学校，或填写要让排版员搜索的学校/期刊名' }
  }
  return {
    intake: {
      paper: pickFile(b.paper),
      ...(b.spec ? { spec: pickFile(b.spec as IntakeFile) } : {}),
      ...(b.template ? { template: pickFile(b.template as IntakeFile) } : {}),
      ...(b.sample ? { sample: pickFile(b.sample as IntakeFile) } : {}),
      // 交了格式文件就按文件拆，不再用内置格式或待搜索词
      ...(profile && !withFormat ? { profile, profileName: profiles.get(profile)! } : {}),
      ...(searchQuery && !withFormat && !profile ? { searchQuery } : {}),
      at: now,
    },
  }
}

/** 内置格式里哪些是学校的（名字以“××大学”开头）；通用默认档案不给用户选。 */
export const schoolOf = (name: string): string | undefined => /^(\S+?大学)/.exec(name)?.[1]
