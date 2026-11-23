/**
 * 第二轮“认结构”的纯函数：怎么把论文拆成几段、给每段的子 agent 什么输入、交上来以后怎么校验（SPEC 3.6、4.1）。
 * 拆法写死在这里，不让模型临场决定；子 agent 只交“块 id → 角色”，不回传文字，所以没有机会改正文。
 * 不碰引擎的运行时代码（引擎的角色表由调用方传进来）。
 */
import type { LabelResult, RawBlock, Role } from './engine.ts'

// ---------------------------------------------------------------- 拆成几段

/** 一段：一个子 agent 管的论文的一部分。 */
export interface Section {
  /** s1、s2……按原文顺序。 */
  id: string
  /** 封面和声明、摘要、目录、各章、参考文献、附录、致谢（和成果）、开头。 */
  kind: 'cover' | 'abstract' | 'toc' | 'chapter' | 'references' | 'appendix' | 'back' | 'front'
  /** 条子上的名字：“封面和声明”“第二章　文献综述”。 */
  title: string
  /** 这一段的原始块 id，按原文顺序。 */
  blocks: string[]
}

/** 角色开启的部分（和引擎 model.ts 的 PART_START 一致），以及它归到哪一段。 */
const START: Partial<Record<Role, Section['kind']>> = {
  'declaration-title': 'cover',
  'abstract-title': 'abstract',
  'abstract-en-title': 'abstract',
  'toc-title': 'toc',
  'toc-en-title': 'toc',
  heading1: 'chapter',
  'references-title': 'references',
  'appendix-title': 'appendix',
  'acknowledgements-title': 'back',
  'achievements-title': 'back',
}

const KIND_TITLE: Record<Section['kind'], string> = {
  cover: '封面和声明', abstract: '摘要', toc: '目录', chapter: '一章', references: '参考文献', appendix: '附录', back: '致谢', front: '开头',
}

/** 原始块的文字（行内片段里的文字和引用标注；脚注标记、换行不算）。 */
export function rawText(b: RawBlock): string {
  let s = ''
  for (const x of b.content) if (x.t === 'text' || x.t === 'cite') s += x.text
  return s
}

/** 规则给的暂定角色：有把握的用它，拿不准的取第一个候选。 */
export function provisional(rules: LabelResult): Map<string, Role> {
  const m = new Map<string, Role>(Object.entries(rules.sure) as [string, Role][])
  for (const p of rules.pending) if (p.candidates[0]) m.set(p.id, p.candidates[0])
  return m
}

/**
 * 按规则的暂定角色把论文拆成几段：遇到开启部分的角色就另起一段；封面和声明、中英文摘要、中英文目录、致谢和成果
 * 挨着的并成一段（一个子 agent 管），每章一段。第一个开头角色之前的内容，像封面的归封面，否则叫“开头”。
 */
export function splitSections(raw: readonly RawBlock[], rules: LabelResult): Section[] {
  const roles = provisional(rules)
  const out: Section[] = []
  let cur: Section | undefined
  const open = (kind: Section['kind'], title: string) => {
    cur = { id: `s${out.length + 1}`, kind, title, blocks: [] }
    out.push(cur)
  }
  for (const b of raw) {
    const r = roles.get(b.id)
    const kind = r ? START[r] : undefined
    const inAppendix = cur?.kind === 'appendix'
    if (kind && !(r === 'heading1' && inAppendix)) {
      // 挨着的同类并成一段（两份声明、中英文摘要……）；章每章一段
      if (!cur || cur.kind !== kind || kind === 'chapter') open(kind, kind === 'chapter' ? chapterTitle(b) : KIND_TITLE[kind])
    } else if (!cur) open(r === 'cover' ? 'cover' : 'front', r === 'cover' ? KIND_TITLE.cover : KIND_TITLE.front)
    cur!.blocks.push(b.id)
  }
  // 同名的段（比如摘要被目录隔开出现两次）加序号
  const seen = new Map<string, number>()
  for (const s of out) {
    const n = (seen.get(s.title) ?? 0) + 1
    seen.set(s.title, n)
    if (n > 1) s.title = `${s.title}（${n}）`
  }
  return out
}

function chapterTitle(b: RawBlock): string {
  const t = `${b.clues.numbering ? `${b.clues.numbering} ` : ''}${rawText(b)}`.replace(/\s+/g, ' ').trim()
  return t.length > 18 ? `${t.slice(0, 17)}…` : t || KIND_TITLE.chapter
}

// ---------------------------------------------------------------- 给子 agent 的输入

/** 每块给子 agent 看多少字（认角色看开头就够了；返回的只有 id → 角色，不回传文字）。 */
export const EXCERPT = 80

/** 一块的线索，写成一行短说明。 */
export function clueLine(b: RawBlock): string {
  const c = b.clues
  const bits: string[] = []
  const shape = { paragraph: '段落', table: '表格', image: '图片', equation: '公式' }[c.shape ?? 'paragraph']
  if (b.table) bits.push(`${shape} ${b.table.rows.length} 行×${Math.max(0, ...b.table.rows.map((r) => r.length))} 列`)
  else if (b.image) bits.push(`${shape}${b.image.width && b.image.height ? ` ${Math.round(b.image.width)}×${Math.round(b.image.height)} 磅` : ''}`)
  else bits.push(shape)
  if (c.style) bits.push(`样式 ${c.style}`)
  if (c.outline) bits.push(`大纲 ${c.outline} 级`)
  if (c.size) bits.push(`${c.size} 磅`)
  if (c.bold) bits.push('加粗')
  if (c.align && c.align !== 'left' && c.align !== 'justify') bits.push(c.align === 'center' ? '居中' : '居右')
  if (c.numbering) bits.push(`自动编号 ${c.numbering}`)
  if (c.indent) bits.push(`首行缩进 ${Math.round(c.indent)} 磅`)
  if (c.pageBreak) bits.push('另起一页')
  if (c.fields?.length) bits.push(`域 ${c.fields.join('、')}`)
  return bits.join('｜')
}

/** 一块的文字开头（表格取首行，图片没有文字）。 */
export function excerpt(b: RawBlock, max = EXCERPT): string {
  let t = b.table ? b.table.rows[0]?.map((cell) => cell.content.map((x) => (x.t === 'text' || x.t === 'cite' ? x.text : '')).join('')).join(' | ') ?? '' : rawText(b)
  if (!t && b.math?.tex) t = b.math.tex
  t = t.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…（共 ${t.length} 字）` : t
}

export interface PromptInput {
  section: Section
  blocks: ReadonlyMap<string, RawBlock>
  rules: LabelResult
  /** 引擎的角色表：键 → 给人看的名字。 */
  roles: Readonly<Record<string, string>>
  /** 文件里一共几段、这是第几段（让子 agent 知道上下文）。 */
  of: { index: number; total: number; titles: string[] }
}

/** 第二轮子 agent 的任务说明。 */
export function sectionPrompt(p: PromptInput): string {
  const pending = new Map(p.rules.pending.map((x) => [x.id, x]))
  const lines = p.section.blocks.map((id) => {
    const b = p.blocks.get(id)!
    const sure = p.rules.sure[id] as Role | undefined
    const hint = sure
      ? `规则：${sure}（有把握${p.rules.why[id] ? `，依据：${p.rules.why[id]}` : ''}）`
      : pending.has(id)
        ? `规则拿不准：可能是 ${pending.get(id)!.candidates.join('、')}；原因：${pending.get(id)!.why}`
        : '规则：没有建议'
    return `${id}｜${clueLine(b)}｜${excerpt(b) || '（没有文字）'}\n    ${hint}`
  })
  const cover = p.section.kind === 'cover'
  return [
    `你在帮排版员认一篇学位论文的结构。论文按原文顺序分成 ${p.of.total} 段：${p.of.titles.join('、')}。你管第 ${p.of.index} 段「${p.section.title}」，共 ${p.section.blocks.length} 个块。`,
    '给这一段的每个块定一个角色，只能从下面的角色表里选键名。你只交“块 id → 角色”，不改写、不复述任何文字。',
    '',
    '角色表（键：说明）：',
    ...Object.entries(p.roles).map(([k, v]) => `- ${k}：${v}`),
    '',
    '块（id｜线索｜文字开头），每块下面一行是代码规则的建议：',
    ...lines,
    '',
    '要求：',
    `1. 这 ${p.section.blocks.length} 个块每个恰好一个角色，id 照抄，不多不少，按上面的顺序排。`,
    '2. 规则“有把握”的，除非你确定它错了，就照它；“拿不准”的由你定，可以不在候选里。',
    '3. 表名、单位、资料来源、表注要紧挨着它们的表格；图名、图的资料来源要紧挨着它们的图。目录页里原有的条目用 toc-entry。',
    ...(cover ? ['4. 另外：封面上哪一块是论文的中文题目（主标题，不含副标题），把它的 id 填进 title；没有就不填。'] : []),
    '最后调用 structured_output 提交，参数严格符合它的 schema。',
  ].join('\n')
}

/** 第二轮子 agent 交结果的 schema：labels 是 [{id, role}]，id 只能是这一段的块，role 只能是角色表里的键。 */
export function sectionSchema(section: Section, roleKeys: readonly string[]): Record<string, unknown> {
  return {
    type: 'object',
    additionalProperties: false,
    properties: {
      labels: {
        type: 'array',
        description: '这一段每个块的角色，按原文顺序',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', enum: [...section.blocks], description: '块 id' },
            role: { type: 'string', enum: [...roleKeys], description: '角色表里的键' },
          },
          required: ['id', 'role'],
        },
      },
      ...(section.kind === 'cover' ? { title: { type: 'string', enum: [...section.blocks], description: '论文中文题目所在的块 id' } } : {}),
    },
    required: ['labels'],
  }
}

// ---------------------------------------------------------------- 校验

export interface Checked {
  /** 交上来的、合格的标签（这一段的块 → 角色）。 */
  labels: Record<string, Role>
  /** 不合格的地方（缺块、多块、重复、角色不在表里），一条一句。空数组 = 合格。 */
  problems: string[]
  /** 封面那一段交的题目块 id。 */
  title?: string
}

const short = (ids: readonly string[], n = 8) => (ids.length > n ? `${ids.slice(0, n).join('、')} 等 ${ids.length} 块` : ids.join('、'))

/** 代码校验一段的结果：每个块恰好一个标签，角色在取值表里，不多出别的块。 */
export function checkSection(section: Section, value: unknown, isRole: (s: string) => boolean): Checked {
  const labels: Record<string, Role> = {}
  const problems: string[] = []
  const list = (value as { labels?: unknown } | null)?.labels
  if (!Array.isArray(list)) return { labels, problems: ['没有交结果（labels 不是数组）'] }
  const mine = new Set(section.blocks)
  const dup: string[] = []
  const alien: string[] = []
  const badRole: string[] = []
  for (const x of list as { id?: unknown; role?: unknown }[]) {
    const id = typeof x?.id === 'string' ? x.id : ''
    const role = typeof x?.role === 'string' ? x.role : ''
    if (!mine.has(id)) alien.push(id || '（空）')
    else if (!isRole(role)) badRole.push(`${id}「${role}」`)
    else if (id in labels) dup.push(id)
    else labels[id] = role as Role
  }
  const missing = section.blocks.filter((id) => !(id in labels) && !badRole.some((s) => s.startsWith(`${id}「`)))
  if (missing.length) problems.push(`这些块没有角色：${short(missing)}`)
  if (alien.length) problems.push(`这些不是这一段的块：${short(alien)}`)
  if (dup.length) problems.push(`这些块给了不止一次：${short(dup)}`)
  if (badRole.length) problems.push(`这些块的角色不在角色表里：${short(badRole)}`)
  const title = (value as { title?: unknown }).title
  return { labels, problems, ...(typeof title === 'string' && mine.has(title) ? { title } : {}) }
}

/** 规则有把握、子 agent 给的不一样的块。 */
export interface Disagreement {
  id: string
  rule: Role
  agent: Role
}

export function disagreements(labels: Readonly<Record<string, Role>>, rules: LabelResult): Disagreement[] {
  const out: Disagreement[] = []
  for (const [id, agent] of Object.entries(labels)) {
    const rule = rules.sure[id] as Role | undefined
    if (rule && rule !== agent) out.push({ id, rule, agent })
  }
  return out
}

/** 返工的说明：接在原任务后面，写清上次交了什么、哪里不对、哪些块要再看一次。 */
export function reworkPrompt(base: string, last: Readonly<Record<string, Role>>, problems: readonly string[], disputed: readonly Disagreement[], roles: Readonly<Record<string, string>>, extra: readonly string[] = []): string {
  const lastLine = Object.entries(last).map(([id, r]) => `${id}=${r}`).join('，')
  return [
    base,
    '',
    '—— 返工 ——',
    `你上次交的：${lastLine || '（什么也没交）'}`,
    ...(problems.length ? ['代码校验没通过，请整份重交：', ...problems.map((p) => `- ${p}`)] : []),
    ...(extra.length ? ['排版员装配时发现的问题（和这一段的块有关）：', ...extra.map((p) => `- ${p}`)] : []),
    ...(disputed.length
      ? [
          '下面这些块，规则有把握，你给的不一样。再看一次：确实是规则错了就坚持你的，否则改成规则的：',
          ...disputed.map((d) => `- ${d.id}：规则 ${d.rule}（${roles[d.rule] ?? d.rule}），你 ${d.agent}（${roles[d.agent] ?? d.agent}）`),
        ]
      : []),
    '还是这一段的全部块，每块一个角色，调用 structured_output 提交。',
  ].join('\n')
}

/** 装配报错里提到的块 id（“块 b23（表名）后面紧挨着的不是表格”）。 */
export function idsInProblems(problems: readonly string[], known: ReadonlySet<string>): string[] {
  const out = new Set<string>()
  for (const p of problems) for (const w of p.match(/[A-Za-z][\w.-]*/g) ?? []) if (known.has(w)) out.add(w)
  return [...out]
}
