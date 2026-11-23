/**
 * “规范没写这个部位”要过代码的证据检查（P13 第 2 类）。
 *
 * 开发集全跑里，子 agent 说“规范没写这几个部位”只要抄一句规范里有的话就算交了，有的抄的是别的部位的条款（页眉和页码抄了脚注那一条），
 * 有的规范明明写了（一份英文规范写了 single-spaced、页码离纸边 ¾ 英寸）。所以由代码在规范文字里找这个部位的证据：
 * 部位的名字（关键词）和格式用语（字号、字体、行距、厘米、point、margin……）出现在同一句或相邻一句里，就算规范写了这个部位；
 * 找到了就不接受“规范没写”，把这几句原话退回给子 agent 重拆；找不到才接受。
 *
 * 关键词按部位写成一张表，所有学校共用，中英文都有；不按学校加词。格式用语是一张共用的表。
 * “其他”是兜底的部位，不设关键词。
 */

/** 每个部位的关键词（正则源码，中英文）。同一个词能指几个部位时只放在最确定的那个部位，或者加前后文限制。 */
export const PART_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  纸张: ['纸张', '纸型', '用纸', '幅面', '开本', 'A4', '\\bpaper\\b', 'letter[- ]size', '8\\.5\\s*(x|×|by)\\s*11'],
  页边距: ['页边距', '边距', '天头', '地脚', '版心', '页面设置', '\\bmargins?\\b'],
  装订: ['装订', '\\bbinding\\b', '\\bbound\\b'],
  全文: ['全文', '通篇', '双面', '单面', '\\bthroughout\\b', 'double-sided', 'single-sided', 'both sides'],
  正文: ['正文', '\\bbody text\\b', '\\bmain text\\b', '\\btext of the (thesis|dissertation)\\b'],
  脚注: ['脚注', '页下注', '页末注', '\\bfootnotes?\\b'],
  公式: ['公式', '\\bequations?\\b', '\\bformulae?s?\\b'],
  附录: ['附录', '\\bappendix\\b', '\\bappendices\\b'],
  致谢: ['致谢', '谢辞', '致　谢', '\\backnowledge?ments?\\b'],
  成果清单: ['期间(取得|发表)', '(科研|学术|研究)成果', '发表的(学术)?论文', '\\blist of publications\\b', '\\bpublications\\b'],
  符号说明: ['符号说明', '符号表', '主要符号', '缩略语', '缩写词', '术语表', '\\bnomenclature\\b', '\\babbreviations\\b', '\\blist of symbols\\b', '\\bglossary\\b'],
  一级标题: ['一级标题', '章标题', '章名', '章题', '各级标题', '章节标题', '第一级', '\\bchapter (titles?|headings?)\\b', '\\bfirst-level heading', '\\bheadings?\\b'],
  二级标题: ['二级标题', '节标题', '各级标题', '章节标题', '第二级', '\\bsection headings?\\b', '\\bsecond-level heading', '\\bsubheadings?\\b'],
  三级标题: ['三级标题', '各级标题', '第三级', '\\bthird-level heading', '\\bsubsection headings?\\b'],
  四级标题: ['四级标题', '各级标题', '第四级', '\\bfourth-level heading'],
  表题: ['表题', '表名', '表序', '表标题', '表格标题', '\\btable (titles?|captions?)\\b'],
  表格: ['表格', '三线表', '表头', '图表', '(?<![目])表[应的中]', '\\btables?\\b', '\\bcharts?\\b'],
  表内文字: ['表内', '表中文字'],
  表注: ['表注', '资料来源', '数据来源', '\\btable notes?\\b'],
  图题: ['图题', '图名', '图序', '图标题', '\\bfigure (titles?|captions?)\\b', '\\bcaptions?\\b'],
  图: ['插图', '图片', '图形', '图[应的中]', '\\bfigures?\\b', '\\billustrations?\\b', '\\bgraphs?\\b'],
  图注: ['图注'],
  页眉: ['页眉', '\\bheaders?\\b', '\\brunning heads?\\b'],
  页脚: ['页脚', '\\bfooters?\\b'],
  页码: ['页码', '编页', '页号', '\\bpage numbers?\\b', '\\bpaginat', '\\bnumbered\\b'],
  目录: ['(?<![图表插成果文献论])目录', '目次', '\\btable of contents\\b', '\\bcontents\\b'],
  英文目录: ['英文目录'],
  图表清单: ['图表目录', '插图目录', '图目录', '表目录', '插图清单', '图表清单', '\\blist of (figures|tables)\\b'],
  参考文献: ['参考文献', '\\breferences\\b', '\\bbibliography\\b', '\\bworks cited\\b'],
  引用标注: ['引文', '引用标注', '文献引用', '引用文献', '\\bcitations?\\b', '\\bin-text\\b'],
  中文摘要: ['摘要', '提要', '\\babstract\\b'],
  英文摘要: ['英文摘要', 'Abstract', 'ABSTRACT', '\\babstract\\b'],
  关键词: ['关键词', '关键字', '主题词', '\\bkey ?words?\\b'],
  封面: ['封面', '封皮', '\\bcover\\b'],
  书脊: ['书脊', '\\bspine\\b'],
  题名页: ['题名页', '扉页', '\\btitle page\\b'],
  声明页: ['声明', '授权书', '独创性', '\\bdeclaration\\b', '\\bcopyright page\\b', '\\bstatement of originality\\b'],
  题目: ['论文题目', '题名', '\\btitle of the (thesis|dissertation)\\b'],
  作者信息: ['作者姓名', '导师', '学号', '\\bauthor\\b'],
  其他: [],
}

/** 格式用语：字号、字体、对齐、行距、间距、缩进、长度、编号、另起一页、线（中英文）。 */
export const FORMAT_TERMS: readonly string[] = [
  '(小)?[初一二三四五六七八]号',
  'A4', 'B5', 'A3', '16\\s*开', '单双面', '双面(打印|印刷)', '单面(打印|印刷)', 'double-sided', 'single-sided', 'both sides',
  '\\d+(\\.\\d+)?\\s*(磅|pt\\b|厘米|毫米|cm\\b|mm\\b|英寸|号字|-?\\s*points?\\b|-?\\s*inch(es)?\\b|")',
  '[¼½¾]\\s*(of an )?inch',
  '宋体', '黑体', '楷体', '仿宋', '隶书', '华文', '方正', '字体', '加粗', '粗体', '斜体',
  '居中', '居左', '居右', '左对齐', '右对齐', '两端对齐', '顶格', '左起',
  '行距', '倍行距', '行间距', '固定值', '单倍', '双倍',
  '段前', '段后', '空[一二两三12]?\\s*行', '间距', '间隔',
  '缩进', '首行', '悬挂', '空[两二2]\\s*格',
  '编号', '序号', '阿拉伯数字', '罗马数字', '带圈',
  '另起一页', '另页', '奇数页', '右页', '分页',
  '横线', '细线', '粗线', '双线', '文武线', '三线表', '线宽',
  '\\bfont', '\\btypeface', '\\bbold', '\\bitalic', '\\bunderlin', '\\bcent(er|re)d?\\b', '\\bjustified\\b', '\\bflush\\b', '\\baligned\\b',
  '\\b(single|double|1\\.5)[- ]spaced?\\b', '\\bspacing\\b', '\\bindent', '\\bmargins?\\b', 'Times New Roman', '\\bArial\\b', '\\bHelvetica\\b',
  '\\b(upper|lower) (right|left) corner\\b', '\\bbottom cent(er|re)\\b', '\\broman numerals?\\b', '\\barabic numerals?\\b', '\\ball caps\\b', '\\bcapital letters\\b', '\\buppercase\\b',
]

/** 只对某个部位算数的格式用语（“著录”只说明参考文献的格式，出现在“附录 A 参考文献著录示例”里不算附录的证据）。 */
export const PART_FORMAT_TERMS: Readonly<Record<string, readonly string[]>> = {
  参考文献: ['GB/?T\\s*7714', '著录'],
}

const FORMAT_RE = new RegExp(FORMAT_TERMS.join('|'), 'i')
const partFormatRe = new Map(Object.entries(PART_FORMAT_TERMS).map(([p, ts]) => [p, new RegExp(ts.join('|'), 'i')]))
const partRe = new Map(Object.entries(PART_KEYWORDS).filter(([, ks]) => ks.length).map(([p, ks]) => [p, new RegExp(ks.join('|'))]))
// 英文关键词不分大小写，中文没有大小写；英文摘要的 “Abstract/ABSTRACT” 两种都写了
const partReI = new Map(Object.entries(PART_KEYWORDS).filter(([, ks]) => ks.some((k) => /[a-z]/.test(k))).map(([p, ks]) => [p, new RegExp(ks.filter((k) => /[a-z]/.test(k)).join('|'), 'i')]))

/** 规范文字切成句：中文句末标点、分号、换行；英文句点后跟空白和大写字母。 */
export function sentences(text: string): string[] {
  return text
    .replace(/\r/g, '')
    .split(/\n+|(?<=[。！？；;])|(?<=[.!?])\s+(?=[A-Z(“"])/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 0)
}

/** 部位关键词表里的所有部位。 */
export const ALL_PARTS: readonly string[] = Object.keys(PART_KEYWORDS)

/** 这句话里有没有这些部位里某一个的名字。 */
export function mentionsPart(s: string, parts: readonly string[]): string[] {
  return parts.filter((p) => partRe.get(p)?.test(s) || partReI.get(p)?.test(s))
}

/** 一句话里有没有格式用语（给了部位时，连这个部位专用的格式用语一起算）。 */
export const hasFormatTerm = (s: string, part?: string): boolean => FORMAT_RE.test(s) || (!!part && !!partFormatRe.get(part)?.test(s))

/**
 * 一句“话”长于这个数时多半是 PDF 里几行并起来的（参考文献示例、公式），只认部位名前后 NEAR_CHARS 个字以内的格式用语，
 * 不认相邻的句子。
 */
export const LONG_SENTENCE = 160
export const NEAR_CHARS = 60

/** 部位名在这句话里出现的位置（中文关键词区分大小写，英文不分）。 */
function partPositions(s: string, part: string): number[] {
  const out: number[] = []
  for (const re of [partRe.get(part), partReI.get(part)]) {
    if (!re) continue
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
    for (const m of s.matchAll(g)) out.push(m.index ?? 0)
  }
  return out
}

/** 这句话（含相邻句）给这个部位作证据吗。 */
function evidenceFor(ss: readonly string[], i: number, part: string): boolean {
  const s = ss[i]!
  if (s.length <= LONG_SENTENCE) {
    return [ss[i - 1], s, ss[i + 1]].some((x) => x !== undefined && (x === s || x.length <= LONG_SENTENCE * 2) && hasFormatTerm(x, part))
  }
  return partPositions(s, part).some((at) => hasFormatTerm(s.slice(Math.max(0, at - NEAR_CHARS), at + NEAR_CHARS), part))
}

export interface PartEvidence {
  /** 这句话（规范原文里的一句，空白压成一个）。 */
  sentence: string
  /** 提到的部位。 */
  parts: string[]
}

/**
 * 在规范文字里找这几个部位的证据：部位名在第 i 句，格式用语在第 i−1、i、i+1 句之一（很长的“句”只看部位名前后几十个字）。
 * 返回有部位名的那几句（相邻句里的格式用语一起带上，给子 agent 看上下文），最多 limit 条。
 */
export function partEvidence(specText: string, parts: readonly string[], limit = 8): PartEvidence[] {
  const ss = sentences(specText)
  const out: PartEvidence[] = []
  const seen = new Set<string>()
  for (let i = 0; i < ss.length && out.length < limit; i += 1) {
    const s = ss[i]!
    const hit = mentionsPart(s, parts).filter((p) => evidenceFor(ss, i, p))
    if (!hit.length) continue
    // 格式用语在相邻句的，把两句并起来给子 agent（原话照抄时能抄到格式那一句）
    const fmt = [ss[i - 1], ss[i + 1]].filter((x): x is string => x !== undefined && hit.some((p) => hasFormatTerm(x, p)))
    const text = hit.some((p) => hasFormatTerm(s, p)) ? s : [s, ...fmt].join(' ')
    const key = text.slice(0, 200)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ sentence: text.length > 300 ? `${text.slice(0, 300)}…` : text, parts: hit })
  }
  return out
}

/** 退回给子 agent 的话：规范里这几句写了这几个部位的格式，不能报“规范没写”。 */
export function evidenceProblem(ev: readonly PartEvidence[]): string {
  return [
    `规范里有 ${ev.length} 处写了这几个部位的格式，不能报“规范没写”（notSpecified 不接受）。把下面每一处拆成格式项（quote 逐字抄规范原话）：`,
    '能落到具体属性的按 schema 交（字号、字体、行距、对齐、页边距……）；只是文字说明、落不到一个数的，prop 写“其他”，unit 写“无”，value 照抄原话。',
    ...ev.map((x, i) => `${i + 1}.（${x.parts.join('、')}）“${x.sentence}”`),
  ].join('\n')
}

/**
 * 编好号的规范（formatting.ts 的 numberSpec：一段一行“[n] …”）里和这几个部位有关的段（P15）：提到部位名的段，加上它前后一段里有格式用语的。
 * 模型服务拒收整份规范（内容审核）时，拆格式只把这几段交给子 agent；段号照原样，引用的原话照样在规范里找得到。
 * 一段都没挑出来时返回全部（交给分段再试）。
 */
export function relevantParagraphs(numbered: string, parts: readonly string[]): string[] {
  const paras = numbered.split('\n').filter((x) => x.trim())
  const hit = paras.map((p) => mentionsPart(p, parts).length > 0)
  // 相邻的段只收没提别的部位、带格式用语的（“参考文献”下一段接着写“五号宋体”）；提了别的部位的是别的部位的要求
  const keep = paras.filter((p, i) => hit[i] || ((hit[i - 1] || hit[i + 1]) && !mentionsPart(p, ALL_PARTS).length && parts.some((x) => hasFormatTerm(p, x))))
  if (keep.length) return keep
  // 一段都没提这几个部位：交带格式用语的段；也没有就交全部
  const formatted = paras.filter((p) => parts.some((x) => hasFormatTerm(p, x)))
  return formatted.length ? formatted : paras
}
