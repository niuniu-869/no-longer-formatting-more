// 自动查找本机字体与 OpenType/TrueType/TTC name 表二进制校验单测（全部合成测试字节，不硬编码任何开发机路径或真实校名）。

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { discoverLocalFonts, FONT_SLOTS, fontFileForPdf, fontTableFromDir, inspectFontFile, stageFontDir, stripDuplicateKangxiCmap } from '../src/fonts.ts'
import { normText } from '../src/model.ts'
import { fontCoverage } from '../src/render/glyphs.ts'
import { strayFonts } from '../src/render/index.ts'

const BIN = path.resolve(import.meta.dirname, '../bin/nlfm')
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-fonts-auto-'))
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

interface SyntheticFaceSpec {
  magic?: 'ttf' | 'otf'
  familyEn: string
  familyZh?: string
  subfamily?: string
  postScriptName?: string
  bold?: boolean
  italic?: boolean
}

function encodeUtf16BE(str: string): Buffer {
  const buf = Buffer.alloc(str.length * 2)
  for (let i = 0; i < str.length; i++) {
    buf.writeUInt16BE(str.charCodeAt(i), i * 2)
  }
  return buf
}

/** 构造最小合法 SFNT（.ttf/.otf）字库二进制，含 head、OS/2 与 name 表（Platform 1 ASCII + Platform 3 UTF-16BE）。 */
function makeSyntheticFont(spec: SyntheticFaceSpec): Buffer {
  const sub = spec.subfamily ?? (spec.bold && spec.italic ? 'Bold Italic' : spec.bold ? 'Bold' : spec.italic ? 'Italic' : 'Regular')
  const ps = spec.postScriptName ?? `${spec.familyEn.replace(/\s+/g, '')}-${sub.replace(/\s+/g, '')}`

  const recs: { pid: number; eid: number; lid: number; nid: number; bytes: Buffer }[] = [
    { pid: 1, eid: 0, lid: 0, nid: 1, bytes: Buffer.from(spec.familyEn, 'ascii') },
    { pid: 1, eid: 0, lid: 0, nid: 2, bytes: Buffer.from(sub, 'ascii') },
    { pid: 1, eid: 0, lid: 0, nid: 6, bytes: Buffer.from(ps, 'ascii') },
    { pid: 3, eid: 1, lid: 0x0409, nid: 1, bytes: encodeUtf16BE(spec.familyEn) },
    { pid: 3, eid: 1, lid: 0x0409, nid: 2, bytes: encodeUtf16BE(sub) },
    { pid: 3, eid: 1, lid: 0x0409, nid: 4, bytes: encodeUtf16BE(`${spec.familyEn} ${sub}`) },
    { pid: 3, eid: 1, lid: 0x0409, nid: 6, bytes: encodeUtf16BE(ps) },
  ]
  if (spec.familyZh) {
    recs.push({ pid: 3, eid: 1, lid: 0x0804, nid: 1, bytes: encodeUtf16BE(spec.familyZh) })
    recs.push({ pid: 3, eid: 1, lid: 0x0804, nid: 16, bytes: encodeUtf16BE(spec.familyZh) })
  }

  const nameHeaderLen = 6 + recs.length * 12
  const strChunks: Buffer[] = []
  let curStrOff = 0
  const nameHeader = Buffer.alloc(nameHeaderLen)
  nameHeader.writeUInt16BE(0, 0)
  nameHeader.writeUInt16BE(recs.length, 2)
  nameHeader.writeUInt16BE(nameHeaderLen, 4)
  recs.forEach((r, idx) => {
    const pos = 6 + idx * 12
    nameHeader.writeUInt16BE(r.pid, pos)
    nameHeader.writeUInt16BE(r.eid, pos + 2)
    nameHeader.writeUInt16BE(r.lid, pos + 4)
    nameHeader.writeUInt16BE(r.nid, pos + 6)
    nameHeader.writeUInt16BE(r.bytes.length, pos + 8)
    nameHeader.writeUInt16BE(curStrOff, pos + 10)
    strChunks.push(r.bytes)
    curStrOff += r.bytes.length
  })
  const nameTable = Buffer.concat([nameHeader, ...strChunks])

  const headTable = Buffer.alloc(54)
  headTable.writeUInt16BE((spec.bold ? 1 : 0) | (spec.italic ? 2 : 0), 44)

  const os2Table = Buffer.alloc(78)
  os2Table.writeUInt16BE((spec.italic ? 1 : 0) | (spec.bold ? 0x20 : 0x40), 62)

  const numTables = 3
  const sfntHeader = Buffer.alloc(12 + numTables * 16)
  sfntHeader.writeUInt32BE(spec.magic === 'otf' ? 0x4f54544f : 0x00010000, 0)
  sfntHeader.writeUInt16BE(numTables, 4)

  const pad4 = (b: Buffer) => (b.length % 4 === 0 ? b : Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]))
  const tables: [string, Buffer][] = [
    ['OS/2', pad4(os2Table)],
    ['head', pad4(headTable)],
    ['name', pad4(nameTable)],
  ]
  let tableOff = sfntHeader.length
  tables.forEach(([tag, data], i) => {
    const pos = 12 + i * 16
    sfntHeader.write(tag, pos, 4, 'latin1')
    sfntHeader.writeUInt32BE(0, pos + 4)
    sfntHeader.writeUInt32BE(tableOff, pos + 8)
    sfntHeader.writeUInt32BE(data.length, pos + 12)
    tableOff += data.length
  })

  return Buffer.concat([sfntHeader, ...tables.map(([, d]) => d)])
}

/** 构造合法 TTC（ttcf）合集，重定位各成员表目录的绝对文件偏移。 */
function makeSyntheticTtc(specs: readonly SyntheticFaceSpec[]): Buffer {
  const singles = specs.map((s) => makeSyntheticFont(s))
  const headerLen = 12 + singles.length * 4
  const header = Buffer.alloc(headerLen)
  header.write('ttcf', 0, 4, 'latin1')
  header.writeUInt16BE(1, 4)
  header.writeUInt16BE(0, 6)
  header.writeUInt32BE(singles.length, 8)

  let offset = headerLen
  const adjustedSingles = singles.map((buf, idx) => {
    const copy = Buffer.from(buf)
    header.writeUInt32BE(offset, 12 + idx * 4)
    const numTables = copy.readUInt16BE(4)
    for (let t = 0; t < numTables; t++) {
      const p = 12 + t * 16 + 8
      copy.writeUInt32BE(copy.readUInt32BE(p) + offset, p)
    }
    offset += copy.length
    return copy
  })

  return Buffer.concat([header, ...adjustedSingles])
}

describe('inspectFontFile：纯 Buffer 解析 TTF / OTF / TTC 的 name 表与槽位映射', () => {
  it('准确识别传统精确字库（exact: true）、粗斜体变体、TTC 合集与开源兼容替代字库（exact: false）', () => {
    const dir = path.join(tmpRoot, 'inspect')
    fs.mkdirSync(dir, { recursive: true })

    // 1. TTC 合集（SimSun + NSimSun）
    const simsunTtc = path.join(dir, 'custom-song.ttc')
    fs.writeFileSync(
      simsunTtc,
      makeSyntheticTtc([
        { familyEn: 'SimSun', familyZh: '宋体' },
        { familyEn: 'NSimSun', familyZh: '新宋体' },
      ]),
    )
    const infoSong = inspectFontFile(simsunTtc)
    expect(infoSong).toBeDefined()
    expect(infoSong!.isCollection).toBe(true)
    expect(infoSong!.slot).toBe('宋体')
    expect(infoSong!.exact).toBe(true)
    expect(infoSong!.primaryFace).toBe(true)
    expect(infoSong!.families).toEqual(expect.arrayContaining(['SimSun', '宋体', 'NSimSun']))

    // 2. SimSun-ExtB 扩展字集不能误认为基础宋体
    const extbFile = path.join(dir, 'simsunb.ttf')
    fs.writeFileSync(extbFile, makeSyntheticFont({ familyEn: 'SimSun-ExtB' }))
    expect(inspectFontFile(extbFile)?.slot).toBeUndefined()

    // 3. Times New Roman Bold Italic
    const tnrBi = path.join(dir, 'tnr-bi.ttf')
    fs.writeFileSync(tnrBi, makeSyntheticFont({ familyEn: 'Times New Roman', bold: true, italic: true }))
    const infoTnrBi = inspectFontFile(tnrBi)
    expect(infoTnrBi).toMatchObject({ slot: 'Times New Roman', exact: true, bold: true, italic: true })

    // 4. OTF 数学字体（STIX Two Math 精确 vs TeX Gyre Termes Math 兼容替代，不能误归入 Times New Roman）
    const stixOtf = path.join(dir, 'math-exact.otf')
    fs.writeFileSync(stixOtf, makeSyntheticFont({ magic: 'otf', familyEn: 'STIX Two Math' }))
    expect(inspectFontFile(stixOtf)).toMatchObject({ slot: 'STIX Two Math', exact: true, format: 'otf' })

    const termesMath = path.join(dir, 'termes-math.otf')
    fs.writeFileSync(termesMath, makeSyntheticFont({ magic: 'otf', familyEn: 'TeX Gyre Termes Math' }))
    expect(inspectFontFile(termesMath)).toMatchObject({ slot: 'STIX Two Math', exact: false })

    // 5. DejaVu Sans Mono 归入 Courier New（exact: false），不误入 Arial
    const monoFile = path.join(dir, 'dejavu-mono.ttf')
    fs.writeFileSync(monoFile, makeSyntheticFont({ familyEn: 'DejaVu Sans Mono' }))
    expect(inspectFontFile(monoFile)).toMatchObject({ slot: 'Courier New', exact: false })

    // 6. Type1 (.pfb) 与损坏文件返回 undefined
    const pfb = path.join(dir, 'legacy.pfb')
    fs.writeFileSync(pfb, '%!PS-AdobeFont-1.0: NimbusRomNo9L-Regu')
    expect(inspectFontFile(pfb)).toBeUndefined()
    const broken = path.join(dir, 'broken.ttf')
    fs.writeFileSync(broken, 'not-a-valid-sfnt-font')
    expect(inspectFontFile(broken)).toBeUndefined()
  })

  it.skipIf(!process.env.NLFM_FONTS)('能正确读取环境变量目录里的真实字库文件', () => {
    const table = fontTableFromDir(process.env.NLFM_FONTS!)
    expect(table['宋体']).toBeDefined()
    const song = inspectFontFile(table['宋体']!.regular)
    expect(song?.slot).toBe('宋体')
    expect(song?.exact).toBe(true)
    if (table['Times New Roman']?.bold) {
      const tnrB = inspectFontFile(table['Times New Roman']!.bold!)
      expect(tnrB?.slot).toBe('Times New Roman')
      expect(tnrB?.bold).toBe(true)
    }
  })
})

describe('discoverLocalFonts、stageFontDir 与 nlfm fonts --json CLI', () => {
  it('同一槽位 exact: true 始终优先于 exact: false，缺失核心字体准确统计，stageFontDir 物化后可被 fontTableFromDir 完整读回', () => {
    const sysDir = path.join(tmpRoot, 'sys-fonts')
    const extraDir = path.join(tmpRoot, 'extra-fonts')
    const stagedDir = path.join(tmpRoot, 'staged-fonts')
    fs.mkdirSync(path.join(sysDir, 'sub'), { recursive: true })
    fs.mkdirSync(extraDir, { recursive: true })

    // 系统目录里只有开源替代字库（Noto Serif CJK SC、Liberation Serif、Liberation Sans、Liberation Mono、Latin Modern Math）
    fs.writeFileSync(path.join(sysDir, 'sub', 'NotoSerifCJKsc-Regular.otf'), makeSyntheticFont({ magic: 'otf', familyEn: 'Noto Serif CJK SC' }))
    fs.writeFileSync(path.join(sysDir, 'LiberationSerif-Regular.ttf'), makeSyntheticFont({ familyEn: 'Liberation Serif' }))
    fs.writeFileSync(path.join(sysDir, 'LiberationSerif-Bold.ttf'), makeSyntheticFont({ familyEn: 'Liberation Serif', bold: true }))
    fs.writeFileSync(path.join(sysDir, 'LiberationSans-Regular.ttf'), makeSyntheticFont({ familyEn: 'Liberation Sans' }))
    fs.writeFileSync(path.join(sysDir, 'LiberationMono-Regular.ttf'), makeSyntheticFont({ familyEn: 'Liberation Mono' }))
    fs.writeFileSync(path.join(sysDir, 'latinmodern-math.otf'), makeSyntheticFont({ magic: 'otf', familyEn: 'Latin Modern Math' }))

    // 仅扫 sysDir 时：宋体、Times New Roman 为 exact: false，还缺黑体、楷体、仿宋 3 项核心字体
    const subOnly = discoverLocalFonts({ explicitDir: '', systemDirs: [sysDir], useFcList: false })
    expect(subOnly.details['宋体']?.exact).toBe(false)
    expect(subOnly.details['Times New Roman']?.exact).toBe(false)
    expect(subOnly.details['Times New Roman']?.bold).toContain('LiberationSerif-Bold.ttf')
    expect(subOnly.missingCore).toEqual(['黑体', '楷体', '仿宋'])

    // 通过 extraDirs 补充传统精确字库（且文件名带空格或任意命名）
    fs.writeFileSync(path.join(extraDir, 'my-simsun.ttc'), makeSyntheticTtc([{ familyEn: 'SimSun', familyZh: '宋体' }]))
    fs.writeFileSync(path.join(extraDir, 'my-simhei.ttf'), makeSyntheticFont({ familyEn: 'SimHei', familyZh: '黑体' }))
    fs.writeFileSync(path.join(extraDir, 'my-kaiti.ttf'), makeSyntheticFont({ familyEn: 'KaiTi', familyZh: '楷体' }))
    fs.writeFileSync(path.join(extraDir, 'my-fangsong.ttf'), makeSyntheticFont({ familyEn: 'FangSong', familyZh: '仿宋' }))
    fs.writeFileSync(path.join(extraDir, 'Times New Roman.ttf'), makeSyntheticFont({ familyEn: 'Times New Roman' }))
    fs.writeFileSync(path.join(extraDir, 'Times New Roman Bold.ttf'), makeSyntheticFont({ familyEn: 'Times New Roman', bold: true }))

    // fontTableFromDir 也原生识别带空格的 Times New Roman.ttf / Times New Roman Bold.ttf
    const spaceTable = fontTableFromDir(extraDir)
    expect(spaceTable['Times New Roman']?.regular).toContain('Times New Roman.ttf')
    expect(spaceTable['Times New Roman']?.bold).toContain('Times New Roman Bold.ttf')

    const full = discoverLocalFonts({ explicitDir: '', extraDirs: [extraDir], systemDirs: [sysDir], useFcList: false })
    expect(full.missingCore).toEqual([])
    expect(full.details['宋体']?.exact).toBe(true)
    expect(full.details['Times New Roman']?.exact).toBe(true)
    // exact: true 的 Times New Roman 不会混挂 Liberation Serif 的 Bold，而是配对自己的 Times New Roman Bold
    expect(full.details['Times New Roman']?.bold).toContain('Times New Roman Bold.ttf')
    expect(Object.keys(full.table)).toEqual([...FONT_SLOTS])

    // stageFontDir 物化后，fontTableFromDir 能 100% 原样读回全部 8 个槽位
    const outPath = stageFontDir(full.table, stagedDir)
    expect(outPath).toBe(path.resolve(stagedDir))
    const readBack = fontTableFromDir(stagedDir)
    expect(Object.keys(readBack).sort()).toEqual([...FONT_SLOTS].sort())
    expect(readBack['Times New Roman']?.bold).toBeDefined()
    if (process.platform === 'win32') {
      for (const name of fs.readdirSync(stagedDir)) {
        const stat = fs.lstatSync(path.join(stagedDir, name))
        expect(stat.isSymbolicLink()).toBe(false)
        expect(stat.isFile()).toBe(true)
        expect(stat.size).toBeGreaterThan(0)
      }
    }
  })

  it('命令行 nlfm fonts --fonts <目录> --stage <目录> --json 输出完整字库诊断', () => {
    const cliSrcDir = path.join(tmpRoot, 'cli-src')
    const cliStageDir = path.join(tmpRoot, 'cli-stage')
    fs.mkdirSync(cliSrcDir, { recursive: true })
    fs.writeFileSync(path.join(cliSrcDir, 'SimSun.ttc'), makeSyntheticTtc([{ familyEn: 'SimSun', familyZh: '宋体' }]))
    fs.writeFileSync(path.join(cliSrcDir, 'TimesNewRoman.ttf'), makeSyntheticFont({ familyEn: 'Times New Roman' }))

    const env = { ...process.env }
    delete env.NLFM_FONTS
    const r = spawnSync(process.execPath, [BIN, 'fonts', '--fonts', cliSrcDir, '--stage', cliStageDir, '--json'], {
      encoding: 'utf8',
      env,
      timeout: 30_000,
    })
    expect(r.status, r.stderr).toBe(0)
    const parsed = JSON.parse(r.stdout) as {
      found: string[]
      details: Record<string, { exact: boolean; regular: string }>
      missingCore: string[]
      staged?: string
    }
    expect(parsed.found).toEqual(expect.arrayContaining(['宋体', 'Times New Roman']))
    expect(parsed.details['宋体']?.exact).toBe(true)
    expect(parsed.details['Times New Roman']?.exact).toBe(true)
    expect(parsed.staged).toBe(path.resolve(cliStageDir))
    expect(fontTableFromDir(cliStageDir)['宋体']).toBeDefined()
  })

  it('兼容开源替代字库的 PDF 核对：康熙部首同形码位折回汉字，且已配置的替代字库不误报为浏览器补字', () => {
    expect(normText('排版校准⽤的正⽂段落，⾏内位置')).toBe('排版校准用的正文段落，行内位置')
    const subDir = path.join(tmpRoot, 'stray-sub')
    fs.mkdirSync(subDir, { recursive: true })
    const songSub = path.join(subDir, 'FandolSong-Regular.otf')
    const tnrSub = path.join(subDir, 'TeXGyreTermes-Regular.otf')
    fs.writeFileSync(songSub, makeSyntheticFont({ magic: 'otf', familyEn: 'FandolSong', postScriptName: 'FandolSong-Regular' }))
    fs.writeFileSync(tnrSub, makeSyntheticFont({ magic: 'otf', familyEn: 'TeX Gyre Termes', postScriptName: 'TeXGyreTermes-Regular' }))

    const pages = [
      {
        page: 1,
        width: 595,
        height: 842,
        lines: [
          {
            page: 1,
            baseline: 88,
            x0: 90,
            x1: 300,
            size: 12,
            font: 'FandolSong-Regular',
            text: '正文abc',
            runs: [
              { text: '正文', x0: 90, x1: 114, baseline: 88, size: 12, font: 'AAAAAA+FandolSong-Regular' },
              { text: 'abc', x0: 114, x1: 140, baseline: 88, size: 12, font: 'BBBBBB+TeXGyreTermes-Regular' },
              { text: '☺', x0: 140, x1: 152, baseline: 88, size: 12, font: 'CCCCCC+NotoColorEmoji' },
            ],
          },
        ],
      },
    ]
    const stray = strayFonts(pages, { 宋体: { regular: songSub }, 'Times New Roman': { regular: tnrSub } })
    expect(stray).toEqual([{ font: 'CCCCCC+NotoColorEmoji', text: '☺' }])
  })

  it('stripDuplicateKangxiCmap 与 fontFileForPdf：剥离与正字共用 GID 的康熙部首码位，保留独立部首与常规汉字', () => {
    // 构造含 Format 4 cmap 的合成字库：
    //   U+2F42 (⽂, 康熙部首) -> GID 12（与 U+6587 文 共用 GID，应被剥离）
    //   U+2F43 (⽃, 康熙部首) -> GID 99（独立 GID，不应被误删）
    //   U+6587 (文, 常规汉字) -> GID 12（正字，必须保留）
    const base = makeSyntheticFont({ magic: 'otf', familyEn: 'FandolSong', postScriptName: 'FandolSong-Regular' })
    // 3 segments: [0x2f42..0x2f43] via glyphIdArray, [0x6587..0x6587] via idDelta, [0xffff..0xffff]
    const segCount = 3
    const subLen = 14 + segCount * 2 + 2 + segCount * 2 + segCount * 2 + segCount * 2 + 4
    const cmapSub = Buffer.alloc(subLen)
    cmapSub.writeUInt16BE(4, 0)
    cmapSub.writeUInt16BE(subLen, 2)
    cmapSub.writeUInt16BE(0, 4)
    cmapSub.writeUInt16BE(segCount * 2, 6)
    const ends = 14
    const starts = ends + segCount * 2 + 2
    const deltas = starts + segCount * 2
    const ranges = deltas + segCount * 2
    const glyphs = ranges + segCount * 2
    // seg 0: 0x2F42..0x2F43 -> glyphIdArray [12, 99]
    cmapSub.writeUInt16BE(0x2f43, ends + 0)
    cmapSub.writeUInt16BE(0x2f42, starts + 0)
    cmapSub.writeInt16BE(0, deltas + 0)
    cmapSub.writeUInt16BE(glyphs - (ranges + 0), ranges + 0)
    cmapSub.writeUInt16BE(12, glyphs + 0)
    cmapSub.writeUInt16BE(99, glyphs + 2)
    // seg 1: 0x6587..0x6587 -> GID 12 via idDelta
    cmapSub.writeUInt16BE(0x6587, ends + 2)
    cmapSub.writeUInt16BE(0x6587, starts + 2)
    cmapSub.writeUInt16BE((12 - 0x6587) & 0xffff, deltas + 2)
    cmapSub.writeUInt16BE(0, ranges + 2)
    // seg 2: 0xFFFF..0xFFFF
    cmapSub.writeUInt16BE(0xffff, ends + 4)
    cmapSub.writeUInt16BE(0xffff, starts + 4)
    cmapSub.writeInt16BE(1, deltas + 4)
    cmapSub.writeUInt16BE(0, ranges + 4)

    const cmapHeader = Buffer.alloc(4 + 2 * 8)
    cmapHeader.writeUInt16BE(0, 0)
    cmapHeader.writeUInt16BE(2, 2)
    // (0, 3) & (3, 1) 共用同一个 subtable 偏移（复刻 Fandol*.otf 结构）
    cmapHeader.writeUInt16BE(0, 4)
    cmapHeader.writeUInt16BE(3, 6)
    cmapHeader.writeUInt32BE(cmapHeader.length, 8)
    cmapHeader.writeUInt16BE(3, 12)
    cmapHeader.writeUInt16BE(1, 14)
    cmapHeader.writeUInt32BE(cmapHeader.length, 16)
    const cmapRaw = Buffer.concat([cmapHeader, cmapSub])
    const cmapPadded = cmapRaw.length % 4 === 0 ? cmapRaw : Buffer.concat([cmapRaw, Buffer.alloc(4 - (cmapRaw.length % 4))])

    // 将 cmap 追加进 base SFNT
    const oldNum = base.readUInt16BE(4)
    const newNum = oldNum + 1
    const oldHdrLen = 12 + oldNum * 16
    const newHdrLen = 12 + newNum * 16
    const bodyOld = base.subarray(oldHdrLen)
    const sfnt = Buffer.alloc(newHdrLen + bodyOld.length + cmapPadded.length)
    sfnt.writeUInt32BE(base.readUInt32BE(0), 0)
    sfnt.writeUInt16BE(newNum, 4)
    for (let i = 0; i < oldNum; i++) {
      const srcPos = 12 + i * 16
      const dstPos = 12 + i * 16
      base.copy(sfnt, dstPos, srcPos, srcPos + 16)
      sfnt.writeUInt32BE(base.readUInt32BE(srcPos + 8) + 16, dstPos + 8)
    }
    const cmapDirPos = 12 + oldNum * 16
    sfnt.write('cmap', cmapDirPos, 4, 'latin1')
    sfnt.writeUInt32BE(0, cmapDirPos + 4)
    sfnt.writeUInt32BE(newHdrLen + bodyOld.length, cmapDirPos + 8)
    sfnt.writeUInt32BE(cmapRaw.length, cmapDirPos + 12)
    bodyOld.copy(sfnt, newHdrLen)
    cmapPadded.copy(sfnt, newHdrLen + bodyOld.length)

    const kangxiDir = path.join(tmpRoot, 'kangxi-strip')
    fs.mkdirSync(kangxiDir, { recursive: true })
    const dirtyFont = path.join(kangxiDir, 'DirtySong.otf')
    fs.writeFileSync(dirtyFont, sfnt)

    const beforeCov = fontCoverage(dirtyFont)!
    expect(beforeCov.has(0x2f42)).toBe(true)
    expect(beforeCov.has(0x2f43)).toBe(true)
    expect(beforeCov.has(0x6587)).toBe(true)

    const cleaned = stripDuplicateKangxiCmap(sfnt)
    expect(cleaned).toBeDefined()
    expect(cleaned!.length).toBe(sfnt.length)
    // 再次对已剥离的字库调用应返回 undefined（幂等）
    expect(stripDuplicateKangxiCmap(cleaned!)).toBeUndefined()

    const pdfReadyPath = fontFileForPdf(dirtyFont)
    expect(pdfReadyPath).not.toBe(dirtyFont)
    const afterCov = fontCoverage(pdfReadyPath)!
    expect(afterCov.has(0x2f42)).toBe(false)
    expect(afterCov.has(0x2f43)).toBe(true)
    expect(afterCov.has(0x6587)).toBe(true)
  })
})
