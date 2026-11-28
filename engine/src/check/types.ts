// 检查结果的形状（SPEC 3.7，量测模块和界面都按这个来；字段可以加，不要改名）。
// 结果里不带 PDF 里的文字，只带数值、字体名、位置。

export interface CheckWhere {
  /** 页码，从 1 起。 */
  page: number
  /** 基线（或横线上沿、图片上沿），pt，从纸张上沿往下。 */
  y: number
  x?: number
}

export interface CheckResult {
  /** 格式项 id。 */
  id: string
  part: string
  prop: string
  say: string
  status: 'pass' | 'fail' | 'unmeasured'
  /** 目标值。 */
  target?: number | string | boolean
  /** 量出的值（多处时取偏差最大的一处）。 */
  measured?: number | string | boolean
  /** 量了几处。 */
  samples?: number
  /** 不通过的位置（最多列 MAX_WHERE 处，总数见 failed）。 */
  where?: CheckWhere[]
  /** 没量的原因，或不通过的补充说明。 */
  why?: string
  // ---- 以下是增补的字段
  /** 不通过的有几处。 */
  failed?: number
  /** 实际用的容差：自己排的 PDF（带对照表）是档案里的容差；别人交来的不小于 FOREIGN_TOL。 */
  tol?: number
  /** 复合量法（横线、纸张）的各分量：目标和偏差最大一处的量值。 */
  components?: Record<string, { target: number; measured: number }>
  /** 量法是按部位和属性推出来的（档案里这一项没写 check）。档案里写了的不带这个字段。 */
  checkFrom?: 'default'
}

export interface CheckReport {
  /** 档案 id。 */
  profile: string
  pages: number
  summary: { pass: number; fail: number; unmeasured: number }
  /** 档案里每条格式项一条，顺序同档案。 */
  items: CheckResult[]
  // ---- 以下是增补的字段
  /** 认块的方式：用了对照表（map）还是按档案特征认（features）。 */
  labeling: 'map' | 'features' | 'agent'
  /** 每个部位认出了几行。 */
  parts: Record<string, number>
  /** 认不出部位的行数（不参与检查）。 */
  unlabeled: number
  /** 用时，毫秒。 */
  ms?: number
  /** 文档一级的提示：整份没有文字层（扫描件）、有整页旋转的页。有它时，大批“没量”的原因看这里。 */
  notices?: ReportNotice[]
  /** 页面级的版式问题（缺页码、多出页码、页眉占位符、多余空白页、声明重复、部分顺序颠倒）。 */
  pageIssues?: PageIssue[]
}

export interface PageIssue {
  kind:
    | 'missing-pagenum'
    | 'extra-pagenum'
    | 'pagenum-format'
    | 'pagenum-order'
    | 'missing-header'
    | 'extra-header'
    | 'header-placeholder'
    | 'blank-page'
    | 'duplicate-declaration'
    | 'part-order'
    | 'run-in-heading'
  part: string
  prop: string
  pages: number[]
  message: string
}

export interface ReportNotice {
  /** no-text：整份 PDF 没有文字层；rotated：这些页整页旋转了（或文字不是横排），文字没量。 */
  kind: 'no-text' | 'rotated'
  /** 涉及的页，页码从 1 起。 */
  pages: number[]
  /** 给人看的一句话。 */
  message: string
}

/** 每条结果最多列出几处不通过的位置。 */
export const MAX_WHERE = 50
