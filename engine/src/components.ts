import { PART_CLASS } from './render/flow.ts'
import { RENDERERS, sampleBlock } from './render/blocks/index.ts'
import { PARTS, PROPS, type PartName, type Profile } from './profile.ts'

const TAGS: Partial<Record<string, string[]>> = { heading: ['h1', 'h2', 'h3', 'h4'], paragraph: ['p'], table: ['table', 'caption', 'thead', 'tbody', 'tr', 'th', 'td'], figure: ['div', 'img', 'p'], list: ['ol', 'ul', 'li'], ref: ['p'], keywords: ['p'], equation: ['div', 'math'] }
function blocksFor(part: PartName): string[] {
  const out = new Set<string>()
  try {
    const b = sampleBlock(part, `component-${part}`, false)
    const r = RENDERERS[b.kind]
    if (r) for (const x of r.parts(b as never)) if (x === part) out.add(b.kind)
  } catch {
    // 固定页没有流块渲染器，下面仍给出它的定版页结构。
  }
  return [...out]
}

export interface ComponentInfo { part: PartName; cssClass: string; html: string[]; blocks: string[]; controlledBy: { prop: string; ids: string[] }[]; replaceablePages: string[]; columns: string[] }

export function components(profile?: Profile, opts?: { all?: boolean }): ComponentInfo[] {
  const p = profile
  return PARTS.map((part) => {
    const blocks = blocksFor(part)
    const html = [...new Set(blocks.flatMap((b) => TAGS[b] ?? []).concat(['封面', '题名页', '声明页'].includes(part) ? ['section', 'div'] : []))]
    const allProps = PROPS.map((prop) => ({ part, prop, ids: (p?.items ?? []).filter((i) => i.part === part && i.prop === prop).map((i) => i.id) }))
    // 默认仅保留实际挂有格式项的属性，避免空 profile 时输出 1,330 项（~144KB）空壳笛卡尔积污染子智能体上下文
    const controlledBy = opts?.all ? allProps : allProps.filter((x) => x.ids.length > 0)
    const replaceablePages = part === '封面' ? ['cover', '封面'] : part === '题名页' ? ['title-zh', 'title-en', '题名页', '英文题名页'] : part === '声明页' ? ['declaration', '声明页'] : []
    const columns = part === '封面' || part === '题名页' ? ['title', 'titleEn', 'author', 'schoolCode', 'studentId', 'degreeLevel', 'degreeType', 'advisor', 'major', 'submitDate', 'defenseDate', 'conferDate', 'coverDate'] : part === '声明页' ? ['title', 'author', 'studentId', 'date'] : []
    return { part, cssClass: PART_CLASS[part] ? `p-${PART_CLASS[part]}` : ['封面', '题名页', '声明页'].includes(part) ? 'fx' : '', html, blocks, controlledBy, replaceablePages, columns }
  })
}

