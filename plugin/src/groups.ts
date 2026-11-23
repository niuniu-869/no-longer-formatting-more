/**
 * 格式项按部位分组（宿主端和浏览器端共用，不 import 运行时代码）。
 * 八组就是第一轮拆格式的八个部位（SPEC 4.1），清单也按这八组列。
 */
import type { FormatItem } from './shared.ts'

export const GROUPS = [
  { id: 'page', label: '页面和正文', parts: ['纸张', '页边距', '装订', '全文', '正文', '脚注', '公式', '附录', '致谢', '成果清单', '符号说明', '其他'] },
  { id: 'heading', label: '各级标题', parts: ['一级标题', '二级标题', '三级标题', '四级标题'] },
  { id: 'figure', label: '表和图', parts: ['表题', '表格', '表内文字', '表注', '图题', '图', '图注'] },
  { id: 'header', label: '页眉和页码', parts: ['页眉', '页脚', '页码'] },
  { id: 'toc', label: '目录', parts: ['目录', '英文目录', '图表清单'] },
  { id: 'refs', label: '参考文献', parts: ['参考文献', '引用标注'] },
  { id: 'abstract', label: '摘要和关键词', parts: ['中文摘要', '英文摘要', '关键词'] },
  { id: 'cover', label: '封面和声明', parts: ['封面', '书脊', '题名页', '声明页', '题目', '作者信息'] },
] as const

export type GroupId = (typeof GROUPS)[number]['id']

/** 部位在界面上的叫法（学校规范的说法）。没列的照引擎的部位名。 */
const PART_NAMES: Record<string, string> = {
  一级标题: '章标题',
  二级标题: '节标题',
  三级标题: '目标题',
  四级标题: '子目标题',
  表题: '表名',
  图题: '图名',
}

export const partName = (part: string): string => PART_NAMES[part] ?? part

/** 部位属于哪一组；认不出的归“页面和正文”。 */
export function groupOf(part: string): GroupId {
  return GROUPS.find((g) => (g.parts as readonly string[]).includes(part))?.id ?? 'page'
}

export const groupLabel = (id: GroupId): string => GROUPS.find((g) => g.id === id)?.label ?? id

/** 按组归拢，组的顺序固定，组内保持档案顺序。空组不出现。 */
export function groupItems(items: readonly FormatItem[]): { id: GroupId; label: string; items: FormatItem[] }[] {
  return GROUPS.map((g) => ({ id: g.id as GroupId, label: g.label as string, items: items.filter((it) => groupOf(it.part) === g.id) })).filter((g) => g.items.length > 0)
}
