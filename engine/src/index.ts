// nlfm-engine 的库接口。命令行（cli.ts）的每个子命令都对应这里的一个函数。

export * from './units.ts'
export * from './model.ts'
export * from './profile.ts'
export * from './placement.ts'
export * from './runhead.ts'
export * from './citations.ts'
export * from './unify-numbering.ts'
export * from './manuscript-fix.ts'
export * from './fonts.ts'
export { BUILTIN_PROFILES, genericCn, LOCAL_PROFILES, loadProfile } from './profiles/index.ts'
export * from './render/index.ts'
export { PdfPrinter, withPrinter, type ChromeOptions } from './render/chrome.ts'
export type { NumberingChange } from './render/numbering.ts'
export { applyRefContainerItalics, findEnglishRefContainerSpan, isRefContainerItalicItem, italicizeInlineSpan, wantsRefContainerItalic } from './render/ref-italic.ts'
export * from './ingest/index.ts'
export { extractLines, groupLines, pagesText, layoutStats } from './measure/index.ts'
export type { ExtractOptions } from './measure/index.ts'
export type { Line, Run, PageLines, LayoutStats, FlowEntry } from './measure/index.ts'
export type { FlowSegment } from './measure/stats.ts'
export type { Rule, ImageBox } from './measure/index.ts'
// P14 量具：量一页（measure-page）、按交来的格式项试排（try-page）
export { measurePage, measurePdfPage, measuredPageText, pdfPageCount, pageColumn, lineAlign, fontFamily, type MeasuredPage, type MeasuredLine, type LineAlign } from './measure/page.ts'
export { tryPage, tryPageText, fillFromGeneric, TRY_PARTS, TRY_DEFAULT_PARTS, type TryPageOptions, type TryPageResult, type TriedPart } from './render/trypage.ts'
export {
  checkPdf,
  checkPages,
  labelPages,
  titleKind,
  resolveCheck,
  DEFAULT_TOL,
  DEFAULT_INDENT_TOL,
  type CheckFrom,
  type ResolvedCheck,
  type CheckOptions,
  type CheckReport,
  type CheckResult,
  type CheckWhere,
  type PageIssue,
} from './check/index.ts'
export { presentOn, readPresenceText, resolveFurniture, type Furniture, type Presence } from './render/page/style.ts'
export { resolvePlaceholders } from './render/parts/form.ts'
export { isTitleOnlyCover, splitCustomDeclarationPages } from './render/parts/cover-group.ts'
export { docxFormat, extractDocxComments, type DocxComment, type DocxFormatOptions } from './docx-format.ts'
export { renderPages, parsePageList, type PagesOptions, type PagesResult } from './pages.ts'
export { components, type ComponentInfo } from './components.ts'
// 导出 Word（export/）
export { exportDocx, planWord, type ExportOptions, type ExportReport, type ExportResult } from './export/index.ts'
export { mathmlToOmml, normalizeOmmlInline, resolveEquationOmml, serializeOmmlNode, texToOmml } from './export/omml.ts'
