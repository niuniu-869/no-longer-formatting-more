// 导出 Word（SPEC 3.9）：Doc + 档案 → docx。PDF 是量过的定稿，Word 是同格式的可编辑副本，分页不保证一致。

export { exportDocx, type ExportOptions, type ExportReport, type ExportResult } from './docx.ts'
export { planWord, type WordPlan, type WStyle, type Look } from './styles.ts'
export {
  BASELINE_SHIFT,
  LINE_FACTOR_CJK,
  LINE_FACTOR_LATIN,
  imageMetrics,
  lineFor,
  lineFromSay,
  lineHeight,
  lineMetrics,
  singleLine,
  solvePage,
  solveSpacing,
  startBefore,
  type GapNeed,
  type LineBox,
  type LineMetrics,
  type LineSpec,
  type PageSolution,
  type SpacingSolution,
} from './spacing.ts'
export { writeZip, type ZipFile } from './zip.ts'
