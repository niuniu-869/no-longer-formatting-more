// 命令行 nlfm。子命令的输入输出都是文件；--json 时把结果以 JSON 打到标准输出。
//
//   nlfm ingest <论文.docx|论文.doc|论文.md> --out <raw.json> [--images <目录>] [--json]
//   nlfm label <raw.json> --out <labels.json> [--pending <pending.json>] [--json]
//   nlfm render <doc.json> --profile <名字或文件> --out <out.pdf> [--map <map.json>] [--fonts <目录>] [--chrome <路径>] [--whole] [--json]
//   nlfm assemble <raw.json> <labels.json> --out <doc.json> [--json]
//   nlfm measure <file.pdf> [--json]
//   nlfm measure-page <file.pdf> --page <n> [--json]
//   nlfm try-page --items <items.json> [--parts 一级标题,正文,...] [--fonts <目录>] [--out <目录>] [--json]
//   nlfm check <file.pdf> --profile <名字或文件> [--map <map.json>] [--json]
//   nlfm profile <名字或文件> [--json]
//   nlfm roles [--json]
//   nlfm export <doc.json> --profile <名字或文件> --out <out.docx> [--json]
//
// 退出码：0 成功；1 出错；2 用法不对；3 排出来了但文字核对不一致；4 查完了，有不通过的项。

import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { CORE_FONTS, discoverLocalFonts, FONT_SLOTS, type FontTable, fontTableFromDir, stageFontDir } from './fonts.ts'
import { extractLines } from './measure/index.ts'
import { measuredPageText, measurePdfPage } from './measure/page.ts'
import { TRY_PARTS, tryPage, tryPageText } from './render/trypage.ts'
import type { PartName } from './profile.ts'
import { assemble, parseDoc, RawBlockSchema, ROLES } from './model.ts'
import { ingestFile, labelBlocks } from './ingest/index.ts'
import { validateProfile } from './profile.ts'
import { BUILTIN_PROFILES, loadProfile } from './profiles/index.ts'
import { render, typeset } from './render/index.ts'
import { layoutStats } from './measure/stats.ts'
import { checkPdf, resolveCheck } from './check/index.ts'
import { exportDocx } from './export/index.ts'
import { docxFormat } from './docx-format.ts'
import { renderPages, parsePageList } from './pages.ts'
import { components } from './components.ts'

const USAGE = `用法：
  nlfm ingest <论文.docx|论文.doc|论文.md> --out <raw.json> [--images <目录>] [--json]
  nlfm label <raw.json> --out <labels.json> [--pending <pending.json>] [--json]
  nlfm render <doc.json> --profile <名字或文件> --out <out.pdf> [--map <map.json>] [--fonts <目录>] [--chrome <路径>] [--whole] [--json]
  nlfm assemble <raw.json> <labels.json> --out <doc.json> [--json]
  nlfm measure <file.pdf> [--pages <1-4,7>] [--json]
  nlfm measure-page <file.pdf> --page <n> [--json]
  nlfm try-page --items <items.json> [--parts 一级标题,正文,...] [--fonts <目录>] [--out <目录>] [--json]
  nlfm fonts [--fonts <目录>] [--stage <输出目录>] [--json]
  nlfm pages <file.pdf> --pages <1-4,7> --out <目录> [--dpi <n>] [--sheet]
  nlfm docx-format <文件.docx|文件.doc> [--json] [--paras <起-止>]
  nlfm components [--json]
  nlfm check <file.pdf> --profile <名字或文件> [--map <map.json>] [--foreign] [--map-only] [--labeling agent] [--json]
  nlfm profile <名字或文件> [--json]
  nlfm roles [--json]
  nlfm export <doc.json> --profile <名字或文件> --out <out.docx> [--json]
  nlfm update [--check | --auto] [--json]
render 加 --whole 排整本：摘要、目录（自动生成）、正文分段编页码，章另起奇数页，加页眉页码；不加只排正文流。
check 的 --map 是 render 写出的对照表（自己排的 PDF 才有）；不给就按档案的特征认块。
measure-page 量一页：每行带行号（从上往下 1 起）、基线（从页顶起算）、距页底、左右端、字号、字体、加粗、对齐。
try-page 拿交来的格式项（缺的按 generic-cn 补）排一份只含这几个部位的合成文档，按 measure-page 的量法报每个部位量出来的样子。
ingest 的图片默认导出到 <raw.json 去掉扩展名>.images/。label 的 --out 只写规则有把握的标签（块 id → 角色），
待定的块写到 --pending（默认 <labels.json 去掉扩展名>.pending.json），补齐后就能交给 assemble。
字体目录不给时先读环境变量 NLFM_FONTS，再自动扫描本机常见字体目录；浏览器路径不给时读 NLFM_CHROME，再按常见安装位置自动查找。
export 出 Word：同一份 Doc 和档案的可编辑副本（PDF 是量过的定稿，Word 的分页不保证一致）；Doc 里相对路径的图片按 doc.json 所在目录找。`

class UsageError extends Error {}

function resolveCliFonts(explicit?: string): FontTable {
  const dir = explicit ?? process.env.NLFM_FONTS
  if (dir) {
    const direct = fontTableFromDir(dir)
    if (CORE_FONTS.every((k) => Boolean(direct[k])) && Boolean(direct['STIX Two Math'])) return direct
    const discovered = discoverLocalFonts({ explicitDir: dir })
    const merged: FontTable = { ...discovered.table, ...direct }
    if (Object.keys(merged).length > 0) return merged
  }
  const discovered = discoverLocalFonts({ explicitDir: '' })
  const hasCjk = Boolean(discovered.table['宋体'] || discovered.table['黑体'] || discovered.table['楷体'] || discovered.table['仿宋'])
  const hasLatin = Boolean(discovered.table['Times New Roman'] || discovered.table['Arial'] || discovered.table['Courier New'])
  if (!hasCjk && !hasLatin) {
    throw new UsageError('没有找到可用的中英文字体：请安装常见字库，或给 --fonts / 设 NLFM_FONTS')
  }
  return discovered.table
}

const readJson = (f: string): unknown => JSON.parse(fs.readFileSync(f, 'utf8'))
const writeJson = (f: string, v: unknown) => {
  fs.mkdirSync(path.dirname(path.resolve(f)), { recursive: true })
  fs.writeFileSync(f, `${JSON.stringify(v, null, 2)}\n`)
}

export async function main(argv: string[], out: (s: string) => void = (s) => process.stdout.write(s)): Promise<number> {
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') process.exit(0)
  })
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      profile: { type: 'string' },
      out: { type: 'string' },
      map: { type: 'string' },
      fonts: { type: 'string' },
      chrome: { type: 'string' },
      images: { type: 'string' },
      pending: { type: 'string' },
      whole: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      pages: { type: 'string' },
      dpi: { type: 'string' },
      sheet: { type: 'boolean', default: false },
      paras: { type: 'string' },
      foreign: { type: 'boolean', default: false },
      'map-only': { type: 'boolean', default: false },
      labeling: { type: 'string' },
      page: { type: 'string' },
      items: { type: 'string' },
      parts: { type: 'string' },
      stage: { type: 'string' },
    },
  })
  const [cmd, ...args] = positionals
  const print = (human: string, data: unknown) => out(values.json ? `${JSON.stringify(data, null, 2)}\n` : `${human}\n`)
  try {
    if (values.help || !cmd) {
      out(`${USAGE}\n`)
      return cmd || values.help ? 0 : 2
    }
    switch (cmd) {
      case 'ingest': {
        const [file] = args
        if (!file || !values.out) throw new UsageError('ingest 要 <论文.docx|论文.md> 和 --out')
        const images = values.images ?? `${values.out.replace(/\.json$/i, '')}.images`
        const r = ingestFile(file, { imageDir: images })
        writeJson(values.out, r.blocks)
        const shapes: Record<string, number> = {}
        for (const b of r.blocks) shapes[b.clues.shape ?? 'paragraph'] = (shapes[b.clues.shape ?? 'paragraph'] ?? 0) + 1
        const imgCount = r.blocks.filter((b) => b.image).length
        print(
          [
            `已读入 ${values.out}：${r.blocks.length} 块（${Object.entries(shapes).map(([k, v]) => `${k} ${v}`).join('，')}）${imgCount ? `；图片导出到 ${images}` : ''}`,
            ...(r.missed.length ? [`原稿里有 ${r.missed.length} 处没读进来（--json 的 missed）`] : []),
            ...r.warnings.map((w) => `注意：${w}`),
          ].join('\n'),
          // notRead：原稿里没读进来的总处数；missed：逐处的位置和是什么
          { raw: values.out, blocks: r.blocks.length, shapes, images: imgCount ? images : undefined, notRead: r.missed.length, missed: r.missed, warnings: r.warnings },
        )
        return 0
      }
      case 'label': {
        const [rawFile] = args
        if (!rawFile || !values.out) throw new UsageError('label 要 <raw.json> 和 --out')
        const raw = RawBlockSchema.array().parse(readJson(rawFile))
        const r = labelBlocks(raw)
        const pendingFile = values.pending ?? `${values.out.replace(/\.json$/i, '')}.pending.json`
        writeJson(values.out, r.sure)
        writeJson(pendingFile, r.pending)
        const roles: Record<string, number> = {}
        for (const v of Object.values(r.sure)) roles[v] = (roles[v] ?? 0) + 1
        print(
          `已贴标签 ${values.out}：有把握 ${Object.keys(r.sure).length} 块，待定 ${r.pending.length} 块（${pendingFile}）`,
          { labels: values.out, pending: pendingFile, sure: Object.keys(r.sure).length, pendingCount: r.pending.length, roles },
        )
        return 0
      }
      case 'render': {
        const [docFile] = args
        if (!docFile || !values.profile || !values.out) throw new UsageError('render 要 <doc.json>、--profile 和 --out')
        const doc = parseDoc(readJson(docFile))
        const profile = loadProfile(values.profile)
        const fonts = resolveCliFonts(values.fonts)
        const opts = { fonts, ...(values.chrome ? { chrome: { executablePath: values.chrome } } : {}) }
        const whole = values.whole ? await typeset(doc, profile, opts) : undefined
        const r = whole ?? (await render(doc, profile, opts))
        fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true })
        fs.writeFileSync(values.out, r.pdf)
        const mapFile = values.map ?? values.out.replace(/\.pdf$/i, '') + '.map.json'
        writeJson(mapFile, { profile: profile.id, chrome: r.calibration.chrome, entries: r.map, ...(whole ? { pages: whole.pageTable, toc: whole.toc } : {}) })
        const stats = layoutStats(r.map, r.spec.paper.width)
        const worst = Math.max(0, ...r.calibration.residuals.map((x) => Math.abs(x.error)))
        print(
          [
            `已排出 ${values.out}：${r.pages.length} 页；对照表 ${mapFile}`,
            `校准 ${r.calibration.rounds} 遍${r.calibration.converged ? '' : '（未收敛）'}，校准页最大偏差 ${worst.toFixed(3)}pt`,
            `文字核对：${r.text.same ? '一致' : `不一致（多出 ${r.text.unmatched.length} 行，缺 ${r.text.missing.length} 段${r.text.unrendered?.length ? `，排不出来的字 ${r.text.unrendered.length} 个` : ''}）`}`,
            ...r.warnings.map((w) => `注意：${w}`),
            ...(r.leftOut?.length ? [`原稿里没有照排的块 ${r.leftOut.length} 个（--json 的 leftOut）：${r.leftOut.map((x) => x.id).join('、')}`] : []),
            ...(r.review?.length ? [`要人看的事 ${r.review.length} 件（--json 的 review；每件也在上面的“注意”里）`] : []),
          ].join('\n'),
          { pdf: values.out, map: mapFile, pages: r.pages.length, calibration: r.calibration, text: r.text, warnings: r.warnings, leftOut: r.leftOut ?? [], review: r.review ?? [], stats, ...((profile.css || Object.keys(profile.pages ?? {}).length) ? { custom: { css: !!profile.css, pages: Object.keys(profile.pages ?? {}) } } : {}) },
        )
        return r.text.same ? 0 : 3
      }
      case 'assemble': {
        const [rawFile, labelFile] = args
        if (!rawFile || !labelFile || !values.out) throw new UsageError('assemble 要 <raw.json> <labels.json> 和 --out')
        const raw = RawBlockSchema.array().parse(readJson(rawFile))
        const labels = readJson(labelFile) as Record<string, string>
        const doc = assemble(raw, labels)
        writeJson(values.out, doc)
        const got = Object.keys(doc.metaFrom ?? {})
        print(
          [
            `已装配 ${values.out}：${doc.parts.length} 个部分`,
            ...(got.length ? [`从原稿封面认出 ${got.length} 栏：${got.map((k) => `${k}=${doc.meta[k]}`).join('；')}`] : []),
            ...(doc.warnings ?? []).map((w) => `注意：${w}`),
          ].join('\n'),
          { doc: values.out, parts: doc.parts.map((p) => ({ kind: p.kind, id: p.id, blocks: p.blocks.length })), meta: doc.meta, metaFrom: doc.metaFrom ?? {}, warnings: doc.warnings ?? [] },
        )
        return 0
      }
      case 'measure': {
        const [pdfFile] = args
        if (!pdfFile) throw new UsageError('measure 要 <file.pdf>')
        const pages = await extractLines(new Uint8Array(fs.readFileSync(pdfFile)), values.pages ? { pages: parsePageList(values.pages) } : {})
        const human = pages
          .flatMap((p) => [`--- 第 ${p.page} 页`, ...p.lines.map((l) => `y=${l.baseline.toFixed(2)} x=${l.x0.toFixed(2)}-${l.x1.toFixed(2)} ${l.font}@${l.size.toFixed(2)} ${l.text.slice(0, 30)}`)])
          .join('\n')
        print(human, pages)
        return 0
      }
      case 'pages': {
        const [pdfFile] = args
        if (!pdfFile || !values.pages || !values.out) throw new UsageError('pages 要 <file.pdf>、--pages 和 --out')
        const r = renderPages(pdfFile, { pages: values.pages, out: values.out, dpi: values.dpi ? Number(values.dpi) : undefined, sheet: values.sheet })
        print(`已把第 ${r.pages.join('、')} 页渲染到 ${values.out}${r.sheet ? `；总览图 ${r.sheet}` : ''}`, r)
        return 0
      }
      case 'docx-format': {
        const [file] = args
        if (!file) throw new UsageError('docx-format 要 <文件.docx>')
        let paras: { start: number; end: number } | undefined
        if (values.paras) {
          const m = /^(\d+)-(\d+)$/.exec(values.paras)
          if (!m || Number(m[1]) < 1 || Number(m[2]) < Number(m[1])) throw new UsageError('--paras 要写成起-止，例如 1-20')
          paras = { start: Number(m[1]), end: Number(m[2]) }
        }
        const r = docxFormat(file, { paras }) as Record<string, any>
        if (values.out) {
          fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true })
          fs.writeFileSync(values.out, JSON.stringify(r, null, 2), 'utf8')
        }
        const human = [`${file}：${r.sections.length} 节，${r.styles.length} 个样式，${r.paragraphs.length} 段，${r.tables.length} 张表${values.out ? `（已写入 ${values.out}）` : ''}`, ...r.sections.map((s: any) => `第 ${s.index} 节：${s.page.orientation}，页边距上 ${s.margins.topPt ?? '?'}pt / 下 ${s.margins.bottomPt ?? '?'}pt，页眉 ${s.margins.headerPt ?? '?'}pt，页脚 ${s.margins.footerPt ?? '?'}pt`), ...r.paragraphs.slice(0, 20).map((p: any) => `${p.index}. ${p.style?.name ?? '（无样式）'}：${String(p.text).slice(0, 40)}`)].join('\n')
        print(human, values.out ? { file, out: values.out, sections: r.sections.length, styles: r.styles.length, paragraphs: r.paragraphs.length, tables: r.tables.length } : r)
        return 0
      }
      case 'measure-page': {
        const [pdfFile] = args
        const n = Number(values.page)
        if (!pdfFile || !values.page || !Number.isInteger(n) || n < 1) throw new UsageError('measure-page 要 <file.pdf> 和 --page <页码，从 1 起>')
        const m = await measurePdfPage(new Uint8Array(fs.readFileSync(pdfFile)), n)
        print(measuredPageText(m), m)
        return 0
      }
      case 'try-page': {
        if (!values.items) throw new UsageError('try-page 要 --items <items.json>')
        const parts = values.parts ? values.parts.split(/[,，、]/).map((x) => x.trim()).filter(Boolean) : undefined
        const bad = (parts ?? []).filter((x) => !(TRY_PARTS as readonly string[]).includes(x))
        if (bad.length) throw new UsageError(`--parts 里这些部位不能试排：${bad.join('、')}（能试排的：${TRY_PARTS.join('、')}）`)
        const fonts = resolveCliFonts(values.fonts)
        const r = await tryPage(readJson(values.items), {
          fonts,
          ...(parts ? { parts: parts as PartName[] } : {}),
          ...(values.out ? { out: values.out } : {}),
          ...(values.chrome ? { chrome: { executablePath: values.chrome } } : {}),
        })
        print(tryPageText(r), r)
        return r.ok ? 0 : 1
      }
      case 'fonts': {
        const d = discoverLocalFonts(values.fonts !== undefined ? { explicitDir: values.fonts } : undefined)
        const staged = values.stage ? stageFontDir(d.table, values.stage) : undefined
        const lines = FONT_SLOTS.map((slot) => {
          const det = d.details[slot]
          if (!det) return `未找到\t${slot}`
          const kind = det.exact ? '精确匹配' : `兼容替代（${det.sourceFamily}）`
          const extras = [det.bold ? '粗' : '', det.italic ? '斜' : '', det.boldItalic ? '粗斜' : ''].filter(Boolean)
          return `${kind}\t${slot}\t${det.regular}${extras.length ? `（含${extras.join('、')}）` : ''}`
        })
        lines.push(
          `已找到 ${Object.keys(d.table).length}/${FONT_SLOTS.length} 项；${d.missingCore.length ? `还缺核心字体：${d.missingCore.join('、')}` : '核心5项字体齐全'}${staged ? `；已物化到 ${staged}` : ''}`,
        )
        print(lines.join('\n'), {
          found: Object.keys(d.table),
          details: d.details,
          table: d.table,
          missingCore: d.missingCore,
          ...(staged ? { staged } : {}),
        })
        return 0
      }
      case 'components': {
        const p = values.profile ? loadProfile(values.profile) : undefined
        const r = components(p)
        print(r.map((x) => `${x.part}\t.${x.cssClass}\t${x.html.join('、')}`).join('\n'), r)
        return 0
      }
      case 'check': {
        const [pdfFile] = args
        if (!pdfFile || !values.profile) throw new UsageError('check 要 <file.pdf> 和 --profile')
        const profile = loadProfile(values.profile)
        const mapRaw = values.map ? readJson(values.map) : undefined
        const map = mapRaw === undefined ? undefined : Array.isArray(mapRaw) ? mapRaw : (mapRaw as { entries?: unknown }).entries
        if (mapRaw !== undefined && !Array.isArray(map)) throw new Error(`${values.map} 不是对照表（要有 entries 数组）`)
        const labeling = values.labeling === 'agent' ? 'agent' as const : undefined
        const r = await checkPdf(new Uint8Array(fs.readFileSync(pdfFile)), profile, { ...(map ? { map: map as never } : {}), ...(values.foreign ? { foreign: true } : {}), ...((values as any)['map-only'] ? { mapOnly: true } : {}), ...(labeling ? { labeling } : {}) })
        const mark = { pass: '通过', fail: '不通过', unmeasured: '没量' } as const
        const human = [
          `${pdfFile}：${r.pages} 页，按${r.labeling === 'map' ? '对照表' : r.labeling === 'agent' ? '子 agent 对照表' : '档案特征'}认块；通过 ${r.summary.pass}，不通过 ${r.summary.fail}，没量 ${r.summary.unmeasured}（${r.ms}ms）`,
          ...(r.notices ?? []).map((n) => `注意：${n.message}`),
          ...r.items.map((it) => {
            const where = it.where?.length ? ` 位置 ${it.where.slice(0, 3).map((w) => `第${w.page}页 y=${w.y}`).join('、')}${(it.failed ?? 0) > 3 ? ` 等 ${it.failed} 处` : ''}` : ''
            // 不通过的写清多少处里有多少处不符（why）
            const count = it.status === 'fail' && it.why ? it.why : `${it.samples} 处`
            const val = it.status === 'unmeasured' ? `：${it.why ?? ''}` : ` 量得 ${String(it.measured)}，目标 ${String(it.target)}（${count}）${where}`
            return `${mark[it.status]}\t${it.id}\t${it.say}${val}`
          }),
        ].join('\n')
        print(human, r)
        return r.summary.fail ? 4 : 0
      }
      case 'profile': {
        const [name] = args
        if (!name) throw new UsageError(`profile 要档案名或文件。内置：${Object.keys(BUILTIN_PROFILES).join('、')}`)
        const raw = BUILTIN_PROFILES[name] ?? readJson(name)
        const problems = validateProfile(raw)
        if (problems.length) {
          print(problems.map((p) => `${p.id ?? ''} ${p.message}`).join('\n'), { ok: false, problems })
          return 1
        }
        const p = loadProfile(name)
        // 每一项的量法从哪来：explicit 档案里写的，default 按部位和属性推的（defaultCheck），none 没有量法（noCheck 写原因）
        const items = p.items.map((it) => {
          const r = resolveCheck(it, p)
          // 档案里写了“不量”（metric none）的也带 noCheck
          return { ...it, checkFrom: r.from, ...(r.from === 'default' ? { defaultCheck: r.check } : {}), ...(!r.check && r.why ? { noCheck: r.why } : {}) }
        })
        const FROM = { explicit: '量法：档案', default: '量法：默认', none: '量法：无' } as const
        print(items.map((it) => `${it.id}\t${it.part}/${it.prop}\t${it.say}\t[${it.source.kind}]\t[${FROM[it.checkFrom]}${it.checkFrom === 'explicit' && 'noCheck' in it ? '（写明不量）' : ''}]`).join('\n'), { ...p, items })
        return 0
      }
      case 'export': {
        const [docFile] = args
        if (!docFile || !values.profile || !values.out) throw new UsageError('export 要 <doc.json>、--profile 和 --out')
        const doc = parseDoc(readJson(docFile))
        const profile = loadProfile(values.profile)
        const r = exportDocx(doc, profile, { baseDir: path.dirname(path.resolve(docFile)) })
        fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true })
        fs.writeFileSync(values.out, r.docx)
        const c = r.report.counts
        print(
          [
            `已导出 ${values.out}：${(r.report.bytes / 1024).toFixed(1)} KB，${c.sections} 节，${c.paragraphs} 段，${c.tables} 张表，${c.figures} 张图，${c.footnotes} 个脚注（${r.report.ms}ms）`,
            'PDF 是量过的定稿；这份 Word 是同格式的可编辑副本，分页不保证一致。段前段后由基线距离换算，没在 Word 里验证过。',
            ...r.report.warnings.map((w) => `注意：${w}`),
            ...r.report.defaults.map((d) => `默认值：${d}`),
            `档案里没有写进 Word 的格式项 ${r.report.unusedItems.length} 条（--json 里列出）`,
          ].join('\n'),
          { docx: values.out, ...r.report },
        )
        return 0
      }
      case 'roles':
        print(
          Object.entries(ROLES)
            .map(([k, v]) => `${k}\t${v}`)
            .join('\n'),
          ROLES,
        )
        return 0
      default:
        throw new UsageError(`不认识的子命令：${cmd}`)
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    process.stderr.write(`${msg}\n${e instanceof UsageError ? `\n${USAGE}\n` : ''}`)
    return e instanceof UsageError ? 2 : 1
  }
}
