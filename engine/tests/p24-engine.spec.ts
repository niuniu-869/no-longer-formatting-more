import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  buildSyntheticBoldSfnt,
  BUILTIN_PROFILES,
  checkPdf,
  exportDocx,
  extractLines,
  fontTableFromDir,
  mathmlToOmml,
  readDocx,
  SYNTH_BOLD_SUFFIX,
  texToOmml,
  typeset,
  type Doc,
  type Profile,
} from '../src/index.ts'
import { readZip } from '../src/ingest/zip.ts'
import { autoWidths } from '../src/render/blocks/table.ts'

const FONTS_DIR = process.env.NLFM_FONTS
const genericProfile: Profile = BUILTIN_PROFILES['generic-cn']!

function sampleP24Doc(): Doc {
  return {
    version: 1,
    meta: { title: '大语言模型实证方法与公式排版测试' },
    parts: [
      {
        kind: 'abstract-zh',
        id: 'abs1',
        blocks: [
          { id: 'abs1-h', kind: 'heading', level: 1, content: [{ t: 'text', text: '摘要' }] },
          { id: 'abs1-p', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '本文测试原生公式、三线表边框、奇数页分节与无Type3字体瘦身效果。' }] },
          { id: 'abs1-kw', kind: 'keywords', lang: 'zh', content: [{ t: 'text', text: '关键词：', b: true }, { t: 'text', text: '原生公式；三线表；字体子集' }] },
        ],
        footnotes: [],
      },
      {
        kind: 'toc',
        id: 'toc1',
        blocks: [{ id: 'toc1-h', kind: 'heading', level: 1, content: [{ t: 'text', text: '目录' }] }],
        footnotes: [],
      },
      {
        kind: 'chapter',
        id: 'ch1',
        blocks: [
          { id: 'h1', kind: 'heading', level: 1, label: '第一章', content: [{ t: 'text', text: '引言与理论模型构建分析' }] },
          { id: 'h11', kind: 'heading', level: 2, label: '1.1', content: [{ t: 'text', text: '核心计量回归方程设定' }] },
          { id: 'h111', kind: 'heading', level: 3, label: '1.1.1', content: [{ t: 'text', text: '主要变量与统计指标说明' }] },
          {
            id: 'p1',
            kind: 'paragraph',
            role: 'body',
            content: [
              { t: 'text', text: '我们在正文中使用' },
              { t: 'text', text: '宋体加粗重点提示与方法论强调语句', b: true },
              { t: 'text', text: '，并给出核心计量回归模型如式（3.1）所示。' },
            ],
          },
          {
            id: 'eq1',
            kind: 'equation',
            math: { tex: 'Y_{i,t} = \\alpha + \\beta \\frac{X_{i,t}}{\\sqrt{N}} + \\sum_{k=1}^{K} \\gamma_k Z_{k,i,t} + \\varepsilon_{i,t}' },
            content: [{ t: 'text', text: 'Y_{i,t} = α + β X_{i,t}/√N + ∑γ_k Z_{k,i,t} + ε_{i,t}\t(3.1)' }],
          },
          {
            id: 'eq2',
            kind: 'equation',
            math: { tex: '\\hat{\\theta} = \\arg\\min_{\\theta} (y - X\\theta)^2' },
            content: [{ t: 'text', text: 'θ̂ = arg min (y - Xθ)^2' }],
          },
          {
            id: 't1',
            kind: 'table',
            caption: { id: 't1c', content: [{ t: 'text', text: '表 1.1 不同处理组样本均值与标准误对比' }] },
            headerRows: 1,
            rows: [
              [
                { content: [{ t: 'text', text: '组别' }] },
                { content: [{ t: 'text', text: '净收益差值' }] },
                { content: [{ t: 'text', text: '补贴标准' }] },
                { content: [{ t: 'text', text: '实验条件与样本筛选详细说明' }] },
              ],
              [
                { content: [{ t: 'text', text: '处理组A' }] },
                { content: [{ t: 'text', text: '−1 355.8 ± 126' }] },
                { content: [{ t: 'text', text: '1000 元/月/人' }] },
                { content: [{ t: 'text', text: '该组包含全部连续三年披露完整财务指标且通过稳健性筛选的上市公司年度观测样本。' }] },
              ],
            ],
            notes: [{ id: 't1n', role: 'note', content: [{ t: 'text', text: '资料来源：作者根据公开财务数据整理计算。' }] }],
          },
        ],
        footnotes: [],
      },
      {
        kind: 'chapter',
        id: 'ch2',
        blocks: [
          { id: 'h2', kind: 'heading', level: 1, label: '第二章', content: [{ t: 'text', text: '实证结果与稳健性检验' }] },
          { id: 'p2', kind: 'paragraph', role: 'body', content: [{ t: 'text', text: '本章报告基准回归及多维稳健性检验结果。' }] },
        ],
        footnotes: [],
      },
    ],
  }
}

describe('P24-A: 原生 Word OMML 公式转换与往返', () => {
  it('texToOmml 与 mathmlToOmml 生成标准 ECMA-376 <m:oMath> 含分式、根号、上下标与大运算符', () => {
    const omml = texToOmml('Y_{i,t} = \\frac{a+b}{\\sqrt{c}} + \\sum_{k=1}^{n} x_k^2')
    expect(omml).toBeDefined()
    expect(omml).toContain('<m:oMath>')
    expect(omml).toContain('<m:f>')
    expect(omml).toContain('<m:rad>')
    expect(omml).toContain('<m:nary>')
    expect(omml).toContain('<m:sSub>')

    const fromMml = mathmlToOmml('<math xmlns="http://www.w3.org/1998/Math/MathML"><mfrac><mi>x</mi><mi>y</mi></mfrac></math>')
    expect(fromMml).toContain('<m:f>')
    expect(fromMml).toContain('<m:num>')
    expect(fromMml).toContain('<m:den>')
  })

  it('exportDocx 写出原生 <m:oMath> / <m:oMathPara>、居中公式+右对齐编号、不再报旧警告，并可经 readDocx 无损往返', () => {
    const doc = sampleP24Doc()
    const { docx, report } = exportDocx(doc, genericProfile)
    expect(report.warnings.some((w) => w.includes('这一批不做'))).toBe(false)

    const zip = readZip(docx)
    const docXml = zip.get('word/document.xml')!.read().toString('utf8')
    const stylesXml = zip.get('word/styles.xml')!.read().toString('utf8')

    expect(docXml).toContain('xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"')
    // 带编号公式：居中 tab + <m:oMath> + 右对齐 tab + (3.1)
    expect(docXml).toContain('<w:tab/></w:r><m:oMath>')
    expect(docXml).toContain('(3.1)</w:t>')
    // 无编号公式：原生展示块 <m:oMathPara>
    expect(docXml).toContain('<m:oMathPara><m:oMath>')
    // Equation 样式含 center 与 right 制表位
    expect(stylesXml).toMatch(/w:styleId="Equation"[\s\S]*?<w:tab w:val="center"[\s\S]*?<w:tab w:val="right"/)

    // 往返读入：readDocx 能够识别并保留原生 math.omml
    const roundtrip = readDocx(docx)
    const eqBlocks = roundtrip.blocks.filter((b) => b.math?.omml)
    expect(eqBlocks.length).toBeGreaterThanOrEqual(1)
    expect(eqBlocks[0]!.math!.omml).toContain('<m:oMath')
  })
})

describe('P24-B: Word 奇数页分节、目录深度、显式三线表边框与窄列宽度保护', () => {
  it('双面档案写入 <w:type w:val="oddPage"/>、动态 TOC \\o "1-3" 与显式 <w:tblBorders>', () => {
    const duplexProfile: Profile = {
      ...genericProfile,
      items: [
        ...genericProfile.items.filter((it) => !(it.part === '全文' && it.prop === '单双面')),
        { id: 'doc.duplex', part: '全文', prop: '单双面', say: '双面打印', value: '双面', unit: '无', source: { kind: 'default', why: '测试双面打印' } },
      ],
    }
    const { docx } = exportDocx(sampleP24Doc(), duplexProfile)
    const zip = readZip(docx)
    const docXml = zip.get('word/document.xml')!.read().toString('utf8')

    // 至少在正文首节写出 oddPage
    expect(docXml).toContain('<w:type w:val="oddPage"/>')
    // 目录域深度 1-3
    expect(docXml).toContain('TOC \\o "1-3"')
    // 显式三线表边框 + 行防拆
    expect(docXml).toContain('<w:tblBorders><w:top w:val="single"')
    expect(docXml).toContain('<w:left w:val="nil"/>')
    expect(docXml).toContain('<w:insideV w:val="nil"/>')
    expect(docXml).toContain('<w:cantSplit/>')
  })

  it('窄数值列与单位列在长说明列共存时获保护，不被挤压成单字折行', () => {
    const table = sampleP24Doc().parts[2]!.blocks.find((b) => b.kind === 'table')!
    expect(table.kind).toBe('table')
    if (table.kind === 'table') {
      const avail = 415 // A4 常规版心宽 pt
      const widths = autoWidths(table, 10.5, avail)!
      expect(widths.length).toBe(4)
      // 第 2 列（−1 355.8 ± 126）与第 3 列（1000 元/月/人）均拿到 >= 85pt 的充足单行宽度
      expect(widths[1]!).toBeGreaterThanOrEqual(85)
      expect(widths[2]!).toBeGreaterThanOrEqual(85)
      expect(widths.reduce((a, b) => a + b, 0)).toBeCloseTo(avail, 1)
    }
  })
})

describe('P24-C: 消除 PDF 中 CJK 合成粗体 Type 3 字体子集爆炸', () => {
  it.skipIf(!FONTS_DIR)('buildSyntheticBoldSfnt 正确处理 TTC/TTF 并标记 Bold 元数据', () => {
    const simsun = path.join(FONTS_DIR!, 'SimSun.ttc')
    if (fs.existsSync(simsun)) {
      const built = buildSyntheticBoldSfnt(fs.readFileSync(simsun), 'SimSun')
      expect(built).toBeDefined()
      expect(built!.toString('latin1', 0, 4)).not.toBe('ttcf')
      expect(built!.toString('latin1')).toContain(SYNTH_BOLD_SUFFIX)
    }
  })

  it.skipIf(!FONTS_DIR)('真 Chrome typeset()：含黑体/宋体加粗标题、加粗表头与加粗正文的 PDF 0 个 Type 3 字体、文字只提取一遍且粗体检测全通过', async () => {
    const fonts = fontTableFromDir(path.resolve(FONTS_DIR!))
    const doc = sampleP24Doc()
    const res = await typeset(doc, genericProfile, { fonts })
    expect(res.text.same).toBe(true)

    const tmpPdf = path.join(os.tmpdir(), `nlfm-p24-type3-${process.pid}-${Date.now()}.pdf`)
    fs.writeFileSync(tmpPdf, res.pdf)
    try {
      // 1) pdffonts 核查：全部 CJK 与正文/标题字体 0 个 Type 3（仅 MathML 数学字体伸缩符号可能存在极少量 Type 3）
      const pfOut = execFileSync('pdffonts', [tmpPdf], { encoding: 'utf8' })
      const cjkType3Lines = pfOut
        .split('\n')
        .filter((l) => /\bType 3\b/.test(l) && !/Math/i.test(l))
      expect(cjkType3Lines).toEqual([])
      expect(pfOut).toContain(SYNTH_BOLD_SUFFIX)

      // 2) mutool 文字层核查：加粗标题与正文加粗词只出现一遍（无双层重字，无康熙部首）
      const txtOut = execFileSync('mutool', ['draw', '-F', 'txt', tmpPdf], { encoding: 'utf8' })
      expect(txtOut).toContain('引言与理论模型构建分析')
      expect(txtOut).not.toContain('引引言言')
      expect(txtOut).toContain('宋体加粗重点提示与方法论强调语句')
      expect(txtOut).not.toMatch(/[\u2e80-\u2fd5]/u)

      // 3) extractLines 量具核查：加粗标题和加粗正文 run 均识别为 bold === true 且带 Word 同款描边 stroke > 0
      const pages = await extractLines(res.pdf)
      const h1Line = pages.flatMap((p) => p.lines).find((l) => l.text.includes('引言与理论模型构建分析'))
      expect(h1Line).toBeDefined()
      expect(h1Line!.bold).toBe(true)
      expect(h1Line!.runs.some((r) => r.bold && (r.stroke ?? 0) > 0)).toBe(true)

      const boldBodyRun = pages
        .flatMap((p) => p.lines)
        .flatMap((l) => l.runs)
        .find((r) => r.text.includes('宋体加粗重点提示'))
      expect(boldBodyRun).toBeDefined()
      expect(boldBodyRun!.bold).toBe(true)
      expect((boldBodyRun!.stroke ?? 0)).toBeGreaterThan(0)

      // 4) checkPdf 逐项验收 0 fail
      const report = await checkPdf(res.pdf, genericProfile, { map: res.map })
      expect(report.summary.fail).toBe(0)
    } finally {
      fs.rmSync(tmpPdf, { force: true })
    }
  }, 60_000)
})
