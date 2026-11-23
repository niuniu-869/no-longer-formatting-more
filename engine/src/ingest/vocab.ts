// 通用的叫法和编号写法：贴标签（ingest/label.ts）和认块（check/classify.ts）共用，排版器认封面栏目、声明种类也可以用。
//
// 同义词表：不编号的部分标题、声明、封面栏目的常见叫法。来自语料库 research/format-corpus/cn/ 各校的规范原文和 items.jsonl
// （2026-11-17 统计，147 所学校；注释里的数字是这种叫法出现在几所学校的材料里，统计方法见本文件末尾）。
// 只收通用的叫法，不收只有某一所学校才用的词；校名不进表（“某某大学学位论文原创性声明”按后半截认）。
//
// 编号写法：章节编号的各种写法分成两类。
//   定级的：本身就说明了级别——第一章、第 1 章、Chapter 1（一级）；第一节、1.1（二级）；1.1.1（三级）；1.1.1.1（四级）。
//   相对的：一、（一）、1.、1、（1）、1)、①……各校用法不同（有的“一、”是节，有的是目），级别要看档案写的编号格式，
//          档案没写就看上下文：它跟在几级标题下面、全文里它通常排在哪一级（见 relativeLevels）。
// 单独一个数字（“1 绪论”）是十进制编号体系的一级标题，只在后面跟着空白时才算编号（“2025 年”不算）。

/** 去掉空白（含全角空格）和末尾的冒号，用来比叫法。 */
export const squeeze = (s: string) => s.replace(/[\s　]+/g, '').replace(/[:：]+$/, '')

// ---------------------------------------------------------------- 不编号的部分标题

export type PartTitleKind =
  | 'abstract' // 中文摘要
  | 'abstract-en'
  | 'toc'
  | 'toc-en'
  | 'references'
  | 'appendix'
  | 'acknowledgements'
  | 'achievements' // 在学期间的成果、作者简历
  | 'lists' // 插图和附表清单、图目录、表目录
  | 'symbols' // 符号说明、缩略语表、术语表
  | 'preface' // 序言、前言（在摘要前面的那种，不是正文第一章）
  | 'index'
  | 'errata'
  | 'dataset' // 学位论文数据集

/**
 * 部分标题的叫法（去掉空白以后整句匹配）。注释里“叫法 数字”是出现这种叫法的学校数（147 所学校的语料，含学校发的模板源文件；
 * 一校多份文件只算一次）。
 */
export const PART_TITLES: readonly [RegExp, PartTitleKind][] = [
  // 中文摘要 131、摘要 120、论文摘要 16、内容摘要 4、提要 2、内容提要、中文内容摘要
  [/^((中文|论文|内容|中文内容)?摘要|摘要[（(]中文[)）]|(内容|中文)?提要)$/, 'abstract'],
  // 英文摘要 119、Abstract 85、ABSTRACT 53、外文摘要 13、英文内容摘要
  [/^(abstract|英文摘要|英文内容摘要|摘要[（(]英文[)）]|外文摘要)$/i, 'abstract-en'],
  // 目录 137、目次 18、论文目录 5
  [/^(论文)?(目录|目次)$/, 'toc'],
  // Contents 20、CONTENTS 6、Table of Contents 5
  [/^(contents|tableofcontents)$/i, 'toc-en'],
  // 参考文献 137、Bibliography 16、References 16、参考文献表 11、引用文献 6、参考书目 5、参考资料 2、主要参考文献
  [/^(参考文献表?|主要参考文献|参考资料|参考书目|引用文献|references|bibliography)$/i, 'references'],
  // 附录 127、Appendix 22（附录 A、附录一……另见 APPENDIX_HEAD）
  [/^(附录|附件|appendix|appendices)$/i, 'appendix'],
  // 致谢 127、后记 23、Acknowledgements 21、鸣谢 3、致谢辞 / 致谢词 2、谢辞 2
  [/^(致谢|致谢辞|致谢词|谢辞|鸣谢|后记|acknowledge?ments?)$/i, 'acknowledgements'],
  // 攻读学位期间取得的研究成果 14、攻读学位期间发表的学术论文 12、在学期间参加的研究项目 8……
  // （时段：攻读期间 71、在学期间 31、在读期间 11；对象：研究成果、发表的学术论文、科研成果、学术成果、项目、专利）
  [/^(攻读|在学|在读|在校|读研|读博).{0,24}(成果|论文|科研|专利|获奖|项目|课程)/, 'achievements'],
  [/^(博士|硕士|研究生).{0,8}期间.{0,24}(成果|论文|科研|专利|获奖|项目)/, 'achievements'],
  // 个人简历 27、作者简历及……成果 25、作者简历 14、作者简介 14、简历 11、个人简介 2
  [/^((作者|个人)(简历|简介)|简历)/, 'achievements'],
  // 研究成果、科研成果、学术成果、成果清单 6、发表论文目录（单独成行的标题）
  [/^(研究|科研|学术)?成果(清单|目录)?$|^发表的?(学术)?论文(目录|清单)?$/, 'achievements'],
  // 附表清单 30、插图和附表清单 24、图表清单 23、表目录 16、图目录 14、插图清单 12、List of Figures / Tables 11、
  // 插图目录 11、表格目录 11、图表目录 9、表格索引 8、插图索引 7、表清单 6、表格清单 4、图清单 4、附表目录 2、插图与附表清单
  [/^(插图|附图|附表|图表?|表格?)([和与及](附表|表格))?(清单|目录|索引)$/, 'lists'],
  [/^listof(figures|tables|figuresandtables|illustrations)$/i, 'lists'],
  // 缩略语 29、符号说明 26、符号表 17、主要符号表 12、符号对照表 9、符号和缩略语说明 8、主要符号对照表 8、注释表 7、
  // 物理量名称及符号表 5、缩略语表 5、符号列表 5、符号和缩略词说明 4、缩略词说明 4、符号清单 4、术语表 4、缩略语对照表 3、
  // 缩略词表 3、缩写和符号清单 2、主要符号说明、Nomenclature
  [/^(主要)?(物理量名称及)?(符号|缩略语|缩略词|缩写词?|术语|注释)([和与及、](符号|缩略语|缩略词|缩写词?|术语))?(说明|对照表|一览表|清单|列表|表)?$/, 'symbols'],
  [/^(缩写、?符号清单、?术语表|nomenclature|abbreviations?|listofsymbols)$/i, 'symbols'],
  [/^(序言|前言|引言[（(]前言[)）]|序)$/, 'preface'],
  // 索引 40、关键词索引 9、Index 8、名词索引 / 主题索引 2
  [/^((关键词|名词|主题|分类)?索引|index)$/i, 'index'],
  [/^勘误表?$/, 'errata'],
  // 学位论文数据集 4、数据集 11
  [/^(学位论文)?数据集$/, 'dataset'],
]

/** “附录 A”“附录一”“附录 1 问卷”这样带编号的附录标题。 */
export const APPENDIX_HEAD = /^(附录|附件)\s*([A-Z\d一二三四五六七八九十]+|[（(][A-Z\d一二三四五六七八九十]+[)）])/
export const APPENDIX_HEAD_EN = /^appendix\s*[A-Z\d]+\b/i

/** 一行文字是哪一种不编号的部分标题（太长的不算：30 个字以内）。 */
export function partTitleOf(text: string): PartTitleKind | undefined {
  const t = squeeze(text)
  if (!t || t.length > 30) return undefined
  return PART_TITLES.find(([re]) => re.test(t))?.[1]
}

// ---------------------------------------------------------------- 声明

export type DeclarationKind = 'original' | 'copyright' | 'ai' | 'combined'

/**
 * 声明的标题：后半截是这些叫法（前面可以有校名、“研究生”“学位论文”）。学校数：
 * 原创性声明 77、独创性声明 63、原创声明 7、作者声明 6、独创性说明 3、诚信承诺书 3、学术规范声明 2、学术诚信声明；
 * 版权使用授权书 47、使用授权书 29、使用授权声明 28、使用授权说明 21、（关于……）使用授权的说明 19、授权使用声明 15、
 * 授权声明 13、版权声明 9、使用授权的声明 8、授权使用说明 6、版权使用授权声明 5、著作权……声明 5、知识产权（权属）声明 4、
 * 出版授权书 3、版权授权书 3；原创性和使用授权合一的 10；使用人工智能工具声明（AI、AIGC、生成式）6。
 */
const DECL_ORIGINAL = /(原创性|独创性|学术诚信|学术规范|诚信|原创|作者)(声明|承诺书?|保证书?|说明)/
const DECL_COPYRIGHT = /(版权|著作权|知识产权|使用授权|授权使用|出版授权|授权)(使用|权属)?.{0,2}(声明|说明|授权书|承诺书|协议书?)|授权书$|(论文)?使用(声明|说明)$/
const DECL_AI = /人工智能|生成式|AI(工具)?(使用)?声明|AIGC/i
/** 声明标题整句的样子：以“声明”“授权书”“承诺书”“说明”“协议”结尾，不长，不成句。 */
const DECL_END = /(声明|授权书|承诺书|保证书|说明书?|协议书?)$/

/** 这一句是哪一份声明的标题；不是声明标题返回 undefined。 */
export function declarationOf(text: string): DeclarationKind | undefined {
  const t = squeeze(text)
  if (!t || t.length > 40 || !DECL_END.test(t)) return undefined
  if (t === '承诺书') return 'original'
  const o = DECL_ORIGINAL.test(t)
  const c = DECL_COPYRIGHT.test(t.replace(DECL_ORIGINAL, ''))
  const a = DECL_AI.test(t)
  if (a) return 'ai'
  if (o && c) return 'combined'
  if (o) return 'original'
  if (c) return 'copyright'
  return undefined
}

/** 声明、题名页上的签名和日期栏：“作者签名：”“导师签名”“签字日期：  年  月  日”“日期：”“Author's signature”。 */
export const SIGNATURE = /签\s*名|签\s*字|签\s*章|盖\s*章|日\s*期|年\s*月\s*日|^\s*年\s|signature|date\s*[:：]/i

// ---------------------------------------------------------------- 封面栏目

/** 封面、题名页的栏目：栏目名 → Doc.meta 的键（COVER_META_KEYS 里有的用同一个键，没有的新起，排版器不认的就不排）。 */
export const COVER_FIELDS: readonly [RegExp, string][] = [
  // 分类号 52、中图分类号 13、图书分类号 / 国内图书分类号 3
  [/^(中图|国内图书|图书)?分类号/, 'classNumber'],
  // 密级 68、论文密级 2
  [/^(论文)?(密级|保密级别)/, 'secretLevel'],
  // UDC 20（含 U D C、U.D.C.、UDC 号）、国际十进分类号 2
  [/^U\.?D\.?C|^国际(十进|图书)分类号/i, 'udc'],
  // 学校代码 38、单位代码 17、代码 12、单位代号、学校代号（放在“单位”前面）
  [/^(单位|学校|院校)?(代码|编码|代号)/, 'schoolCode'],
  // 学号 73、研究生学号 6、作者学号 4、学生学号 4、申请号 3（放在“研究生”前面）
  [/^(研究生|作者|学生)?(学号|申请号|学生证号)/, 'studentId'],
  // 编号 24、论文编号 6
  [/^(论文)?编号/, 'serial'],
  // 作者 56、作者姓名 55、姓名 38、研究生 22、论文作者 12、学生姓名 11、研究生姓名 10、博士 / 硕士研究生 9、学位申请人 8、
  // 申请人姓名 5、博士生 / 硕士生 4、答辩人 2、申请者
  [/^(作者姓名|申请人姓名|研究生姓名|学生姓名|论文作者姓名|论文作者|学位申请人姓名|学位申请人|(博士|硕士)?研究生|博士生|硕士生|答辩人|申请者|申请人|作者|姓名|学生)(?!签名|单位|学号)/, 'author'],
  // 副指导教师 / 副导师 8、企业 / 行业 / 实践导师 8、合作导师 5、校外导师 4、联合导师 4、第二导师 2（放在“导师”前面）
  [/^(合作导师|副导师|第二导师|校外导师|企业导师|行业导师|实践导师|联合导师|联合指导教师|副指导教师|合作指导教师)/, 'coAdvisor'],
  // 指导教师 68、导师 38、导师姓名 36、指导教师姓名 17、指导老师 5、校内导师 2
  [/^(指导教师|校内导师|导师|指导老师)(?!签名)/, 'advisor'],
  // 专业学位类别 17（放在“学位类别”“专业”前面）
  [/^专业学位(类别|名称|类型)/, 'degreeCategory'],
  // 学位类别 15、申请学位级别 12、学位类型 12、申请学位 9、学位级别 7、论文类型 6、申请学位类别 5、论文级别 3
  [/^(学位类别|学位类型|学位级别|学位名称|申请学位(类别|级别|类型)?|论文(类型|级别))/, 'degreeType'],
  // 专业领域 10、领域名称 7、类别 7、领域 6、专业学位领域 6、工程领域 4、专业类别 3
  [/^(专业学位领域|工程领域|专业领域|专业类别|领域名称|领域|类别)/, 'field'],
  // 年级与专业（有的本科封面，值如“2022 级 法学”）
  [/^年级[与和及、]?专业/, 'major'],
  // 学科专业 49、专业 48、专业名称 27、学科 14、一级学科 12、学科专业名称 11、二级学科 7、学科和专业名称 5、学科名称 5、
  // 学科（专业）3、学科门类 3
  [/^(专业名称|学科专业(名称)?|学科[、和及(（]?专业[)）]?(名称)?|一级学科(名称)?|二级学科(名称)?|学科名称|学科门类|学科|专业)/, 'major'],
  // 研究方向 55、方向 4、研究领域 2
  [/^(研究方向|研究领域|方向)/, 'researchField'],
  // 学院 27、培养单位 22、单位 17、学位授予单位 12、所在学院 11、院系 10、所在院系 5、学院名称 5、授予学位单位 4、
  // 培养学院 3、培养院系 3、所在单位 3、院（系）2、学院（系）2、系别 2、学部
  [/^(申请人单位|工作单位|申请人工作单位)/, 'applicantUnit'],
  // 学位授予单位是学校，不是学院（封面上写的是校名），另起一个键，排版器不认就不排
  [/^(学位授予单位|授予学位单位)/, 'degreeGrantor'],
  [/^(所在学院|培养学院|学院(名称)?|学院[(（]系|院系|培养单位|培养院系|院[(（]系|所在院系|所在单位|系别|学部|单位)/, 'college'],
  // 论文提交日期 19、完成日期 13、提交时间 8、完成时间 8、提交日期 8、论文完成时间 6、论文提交时间 2、论文日期 2、完成年月、递交日期
  [/^(论文)?(提交|递交|完成|定稿)(日期|时间|年月)|^论文日期/, 'submitDate'],
  // 答辩日期 20、论文答辩日期 18、答辩时间 6、论文答辩时间 4
  [/^(论文)?答辩(日期|时间)/, 'defenseDate'],
  // 学位授予日期 8、学位授予时间 3、授予学位日期 3
  [/^(学位授予|授予学位|授予)(日期|时间)/, 'conferDate'],
  [/^(答辩委员会主席)/, 'committeeChair'],
  [/^(评阅人|论文评阅人)/, 'reviewers'],
  [/^(答辩委员会委员|答辩委员|委员)/, 'committee'],
  // 英文题名页的栏目
  [/^(studentname|author|candidate)\b/i, 'author'],
  [/^(supervisor|advisor)\b/i, 'advisor'],
  [/^(co-?supervisor|practicesupervisor|associatesupervisor)/i, 'coAdvisor'],
  [/^(school\/department|department|faculty)\b/i, 'college'],
  [/^(discipline|speciality|specialty)/i, 'major'],
  [/^research(direction|field|area)/i, 'researchField'],
  [/^(dissertation|thesis)?submissiondate|^dateofsubmission/i, 'submitDate'],
  [/^dateof(oral)?defen[cs]e/i, 'defenseDate'],
  [/^studentid/i, 'studentId'],
]

/** 封面上这一行是哪一栏（按栏目名认，认不出返回 undefined）。 */
export function coverFieldOf(text: string): string | undefined {
  const t = squeeze(text)
  // 栏目是短行，或者栏目名后面紧跟冒号（“专业学位研究生教育……”这样以“专业”开头的长句不是栏目）
  if (t.length > 40 && !/^[^：:，,。]{1,14}[：:]/.test(t)) return undefined
  return COVER_FIELDS.find(([re]) => re.test(t))?.[1]
}

// ---------------------------------------------------------------- 编号写法

export type NumStyle =
  | 'chapter' // 第一章、第 1 章、Chapter 1
  | 'appendix' // 附录 A、附录一
  | 'section' // 第一节、第 1 节
  | 'd1' // 1 绪论（后面跟空白）
  | 'd2' // 1.1
  | 'd3' // 1.1.1
  | 'd4' // 1.1.1.1
  | 'a-sec' // A.1（附录里的节）
  | 'cn' // 一、
  | 'cn-paren' // （一）
  | 'ar-dot' // 1.  1．
  | 'ar-comma' // 1、
  | 'ar-paren' // （1）
  | 'ar-half' // 1)  1）
  | 'circled' // ①

const NUM_STYLES: readonly [RegExp, NumStyle][] = [
  [/^第[\s　]*[一二三四五六七八九十百零〇两\d]+[\s　]*章/, 'chapter'],
  [/^chapter\s*\d+/i, 'chapter'],
  [/^(附录|附件)\s*([A-Z\d一二三四五六七八九十]+|[（(][A-Z\d一二三四五六七八九十]+[)）])/, 'appendix'],
  [/^第[\s　]*[一二三四五六七八九十百零〇\d]+[\s　]*节/, 'section'],
  [/^\d{1,2}[.．]\d{1,2}[.．]\d{1,2}[.．]\d{1,2}(?![\d.．%])/, 'd4'],
  [/^\d{1,2}[.．]\d{1,2}[.．]\d{1,2}(?![\d.．%])/, 'd3'],
  [/^\d{1,2}[.．]\d{1,2}(?![\d.．%])/, 'd2'],
  [/^[A-Z][.．]\d+(?![\d])/, 'a-sec'],
  [/^[一二三四五六七八九十]+[、．.]/, 'cn'],
  [/^[（(][一二三四五六七八九十]+[)）]/, 'cn-paren'],
  [/^[（(]\d{1,2}[)）]/, 'ar-paren'],
  [/^\d{1,2}[)）](?!\d)/, 'ar-half'],
  [/^\d{1,2}、/, 'ar-comma'],
  [/^\d{1,2}[.．](?![\d.．])/, 'ar-dot'],
  [/^[①-⑳]/, 'circled'],
  [/^\d{1,2}[\s　]+\S/, 'd1'],
]

/** 一行开头的编号是哪种写法（text 是原文，留着空白：“1 绪论”的空白有意义）。 */
export function numStyleOf(text: string): NumStyle | undefined {
  const t = text.trimStart()
  return NUM_STYLES.find(([re]) => re.test(t))?.[1]
}

/** 本身就定了级别的写法。 */
export const FIXED_LEVEL: Partial<Record<NumStyle, 1 | 2 | 3 | 4>> = { chapter: 1, appendix: 1, d1: 1, section: 2, d2: 2, 'a-sec': 2, d3: 3, d4: 4 }

/** 常当作标题编号的相对写法（“1.”“①”更常是列表，档案的编号格式写了才当标题）。 */
export const HEADING_RELATIVE: ReadonlySet<NumStyle> = new Set(['cn', 'cn-paren', 'ar-paren', 'ar-half', 'ar-comma'])

/**
 * 相对写法在全文里排在哪一级：按阅读顺序走一遍标题（章标题处重来），每种写法第一次出现在一串标题里时，
 * 级别是它前面那个标题的下一级（同一串里再出现就是同级）；全文里每种写法取票数最多的那一级（同票取较深的一级）。
 * heads：按阅读顺序的标题，level 是定级写法的级别（相对写法给 undefined），chapter 为 true 的是章标题。
 * fixed：档案写明了级别的写法（编号格式），直接用。返回每种相对写法的级别。
 */
export function relativeLevels(
  heads: readonly { style?: NumStyle; level?: number; chapter?: boolean }[],
  fixed: ReadonlyMap<NumStyle, number> = new Map(),
): Map<NumStyle, number> {
  const votes = new Map<NumStyle, Map<number, number>>()
  const vote = (s: NumStyle, lv: number) => {
    const m = votes.get(s) ?? votes.set(s, new Map()).get(s)!
    m.set(lv, (m.get(lv) ?? 0) + 1)
  }
  let stack: { style?: NumStyle; level: number }[] = []
  for (const h of heads) {
    if (h.chapter) {
      stack = [{ level: 1 }]
      continue
    }
    const known = h.style ? fixed.get(h.style) : undefined
    let level = h.level ?? known
    if (level === undefined && h.style) {
      const same = stack.find((x) => x.style === h.style)
      if (same) level = same.level
      else {
        level = Math.min(4, (stack.at(-1)?.level ?? 1) + 1)
        vote(h.style, level)
      }
    }
    if (level === undefined) continue
    stack = stack.filter((x) => x.level < level!)
    stack.push({ style: h.style, level })
  }
  const out = new Map<NumStyle, number>(fixed)
  for (const [s, m] of votes) {
    if (out.has(s)) continue
    const best = [...m.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]
    if (best) out.set(s, best[0])
  }
  return out
}

// 统计方法（PART_TITLES、声明、封面栏目的数字，2026-11-17）：扫 research/format-corpus/cn/ 下 147 所学校的 spec.md、items.jsonl 的
// raw 和 quote、raw/ 里转出的文本和模板源文件（.txt、.md、.tex、.cls、.typ），每种叫法按“有几所学校出现过”计，一校多份文件只算一次。
// 字间留空的（“摘　要”“学　号”）先并起来再数。声明的叫法按子串数；部分标题按前后是空白或标点的独立词数；
// 封面栏目只数当栏目名用的（后面跟冒号），所以比全文出现过的学校少（如“指导教师”全文出现 120 所，当栏目名 68 所）。
// 偏差：模板源文件里的写法也算进去了（不只是规范条文）；叫法出现在句子里也算（“应附原创性声明”）；OCR 错字没有校正。
// 各级标题编号（同一次统计）：一级 第一章 52、第 1 章 37、1 22、一、11；二级 1.1 89、第一节 20、（一）10、一、3；
// 三级 1.1.1 81、一、13、1. 9、（一）4；四级 1.1.1.1 34、（1）9、（一）6。最常见的组合：第 1 章 / 1.1 / 1.1.1 29 校、
// 第一章 / 1.1 / 1.1.1 23 校、1 / 1.1 / 1.1.1 17 校、第一章 / 第一节 / 一、12 校、一、/（一）/ 1. 9 校。
// 同一种写法在不同学校排在不同的级别（“一、”是一级、二级、三级的都有），所以相对写法的级别只能看档案和上下文。
