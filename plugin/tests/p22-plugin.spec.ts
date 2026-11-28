import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Engine, engine } from '../src/engine.ts'
import { initialState } from '../src/rounds.ts'
import {
  buildSearchedSpecAsk,
  detectDanglingSpecReferences,
  loadSearchedCandidate,
  markSearchedCandidateConfirmed,
  resolveSearchedSpecForPrepare,
  SEARCH_ASK_ID,
  searchFormatSpec,
  SPEC_SUPPLEMENT_ASK_ID,
  unpackSafeZipBundle,
} from '../src/search-format.ts'
import {
  draftFormat,
  type Fanout,
  FILES,
  type FormatInput,
  formatNotes,
  type FormatRecord,
  load,
  startCoverDesign,
  type Work,
} from '../src/stages.ts'
import { applyPatch } from '../src/state.ts'
import { readWordTemplate } from '../src/template.ts'

let e: Engine
const tmpDirs: string[] = []

beforeAll(async () => {
  e = await engine()
})

afterAll(() => {
  for (const d of tmpDirs) {
    fs.rmSync(d, { recursive: true, force: true })
  }
})

function mkTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nlfm-p22-${prefix}-`))
  tmpDirs.push(dir)
  return dir
}

function mkWork(name: string, fanout: Fanout): Work {
  const dir = mkTmpDir(name)
  const cacheDir = mkTmpDir(`${name}-fmt-cache`)
  let state = initialState(name, 'step')
  return {
    session: name,
    mode: 'step',
    dir,
    cacheDir,
    fanout,
    agentic: true,
    state: {
      get: () => state,
      apply: (patch) => (state = applyPatch(state, patch, state.rev + 1)),
    },
    url: (f) => f,
  }
}

interface RawZipSpecEntry {
  /** UTF-8 string or raw GBK/GB18030 filename bytes */
  name: string | Buffer
  data: Buffer
  method?: 0 | 8
  flags?: number
  extAttr?: number
  /** Optional spoofed uncompressed size in header to simulate zip bomb */
  declaredUsize?: number
}

function buildCustomZip(entries: readonly RawZipSpecEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const isUtf8Name = typeof entry.name === 'string'
    const nameBuf = isUtf8Name ? Buffer.from(entry.name as string, 'utf8') : (entry.name as Buffer)
    const flags = entry.flags ?? (isUtf8Name ? 0x800 : 0)
    const method = entry.method ?? 8
    const compData = method === 8 ? zlib.deflateRawSync(entry.data) : Buffer.from(entry.data)
    const crc = zlib.crc32(entry.data)
    const usize = entry.declaredUsize ?? entry.data.length
    const extAttr = entry.extAttr ?? 0

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compData.length, 18)
    local.writeUInt32LE(usize, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x0314, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(flags, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compData.length, 20)
    central.writeUInt32LE(usize, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt32LE(extAttr >>> 0, 38)
    central.writeUInt32LE(offset, 42)

    locals.push(local, nameBuf, compData)
    centrals.push(central, nameBuf)
    offset += 30 + nameBuf.length + compData.length
  }

  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

/** 构造一份合法最小 OOXML 论文模板 docx Buffer（含章节标题、正文样式与节页边距）。 */
function buildMinimalTemplateDocxBuffer(headerLabel = '华南示例大学硕士学位论文'): Buffer {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
  const filler = '这里是正文内容的占位文字，排版时换成论文自己的段落，长度足够认出来。'
  const run = (t: string, rPr = '') => `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`
  const para = (b: string, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${b}</w:p>`
  const styles = `<?xml version="1.0" encoding="UTF-8"?><w:styles ${ns}>
    <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>
    <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:spacing w:line="400" w:lineRule="exact"/><w:ind w:firstLineChars="200"/><w:jc w:val="both"/></w:pPr><w:rPr><w:sz w:val="24"/></w:rPr></w:style>
    <w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:before="240" w:after="120"/><w:ind w:firstLineChars="0"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="32"/></w:rPr></w:style>
  </w:styles>`
  const rels = `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
    <Relationship Id="rIdS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
    <Relationship Id="rIdH1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/>
  </Relationships>`
  const sect = `<w:sectPr><w:headerReference w:type="default" r:id="rIdH1"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1701" w:bottom="1701" w:left="1814" w:right="1417" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr>`
  const docBody = [
    para(run('第一章  绪论'), '<w:pStyle w:val="H1"/>'),
    para(run(filler)),
    para(run(filler)),
    para(run('1.1  研究问题', '<w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="28"/>'), '<w:outlineLvl w:val="1"/><w:ind w:firstLineChars="0"/>'),
    para(run(filler)),
    para(run('第二章  研究设计'), '<w:pStyle w:val="H1"/>'),
    para(run(filler)),
    sect,
  ].join('')
  const files: Record<string, string> = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'word/styles.xml': styles,
    'word/_rels/document.xml.rels': rels,
    'word/header1.xml': `<?xml version="1.0" encoding="UTF-8"?><w:hdr ${ns}>${para(run(headerLabel))}</w:hdr>`,
    'word/document.xml': `<?xml version="1.0" encoding="UTF-8"?><w:document ${ns}><w:body>${docBody}</w:body></w:document>`,
    'word/settings.xml': `<?xml version="1.0" encoding="UTF-8"?><w:settings ${ns}/>`,
  }
  return buildCustomZip(
    Object.entries(files).map(([name, xml]) => ({
      name,
      data: Buffer.from(xml, 'utf8'),
      method: 0,
    })),
  )
}

// GBK 编码字节：「学位论文封面格式.doc」与「原创声明.doc」
const GBK_COVER_DOC_NAME = Buffer.concat([
  Buffer.from([0xd1, 0xa7, 0xce, 0xbb, 0xc2, 0xdb, 0xce, 0xc4, 0xb7, 0xe2, 0xc3, 0xe6, 0xb8, 0xf1, 0xca, 0xbd]),
  Buffer.from('.doc', 'ascii'),
])
const GBK_DECL_DOC_NAME = Buffer.concat([
  Buffer.from([0xd4, 0xad, 0xb4, 0xb4, 0xc9, 0xf9, 0xc3, 0xf7]),
  Buffer.from('.doc', 'ascii'),
])

describe('1. unpackSafeZipBundle 纯Node安全解包与GB18030编码兼容', () => {
  it('正常提取多附件、GB18030中文文件名无乱码、重名自动加-2并跳过系统垃圾与非白名单文件', async () => {
    const dir = mkTmpDir('zip-ok')
    const zipPath = path.join(dir, 'bundle.zip')
    const outDir = path.join(dir, 'unpacked')

    const zipBuf = buildCustomZip([
      { name: '附件包/', data: Buffer.alloc(0), method: 0, extAttr: (0o040755 << 16) >>> 0 },
      { name: '__MACOSX/._cover.doc', data: Buffer.from('junk'), method: 0 },
      { name: '附件包/.DS_Store', data: Buffer.from('junk'), method: 0 },
      { name: '附件包/Thumbs.db', data: Buffer.from('junk'), method: 0 },
      { name: '附件包/~$学位论文封面格式.doc', data: Buffer.from('lock'), method: 0 },
      { name: '附件包/macro.exe', data: Buffer.from('nope'), method: 0 },
      { name: GBK_COVER_DOC_NAME, data: Buffer.from('<html><body><p>论文题目：</p></body></html>', 'utf8'), flags: 0 },
      { name: GBK_DECL_DOC_NAME, data: Buffer.from('<html><body><p>本人郑重声明</p></body></html>', 'utf8'), flags: 0 },
      { name: 'subdir1/spec-note.txt', data: Buffer.from('页面设置说明A', 'utf8') },
      { name: 'subdir2/spec-note.txt', data: Buffer.from('页面设置说明B', 'utf8') },
    ])
    fs.writeFileSync(zipPath, zipBuf)

    const extracted = await unpackSafeZipBundle(zipPath, outDir)
    expect(extracted).toEqual([
      '学位论文封面格式.doc',
      '原创声明.doc',
      'spec-note.txt',
      'spec-note-2.txt',
    ])
    expect(fs.readFileSync(path.join(outDir, '学位论文封面格式.doc'), 'utf8')).toContain('论文题目')
    expect(fs.readFileSync(path.join(outDir, 'spec-note-2.txt'), 'utf8')).toBe('页面设置说明B')
    expect(fs.existsSync(path.join(outDir, 'macro.exe'))).toBe(false)
  })

  it('严格拦截路径穿越、符号链接、加密条目与伪造头部的解压炸弹', async () => {
    const dir = mkTmpDir('zip-sec')
    const outDir = path.join(dir, 'out')

    // 1) 路径穿越 ../evil.doc
    const traversalZip = path.join(dir, 'traversal.zip')
    fs.writeFileSync(
      traversalZip,
      buildCustomZip([{ name: '../evil.doc', data: Buffer.from('evil') }]),
    )
    await expect(unpackSafeZipBundle(traversalZip, outDir)).rejects.toThrow(/路径穿越/)
    expect(fs.existsSync(path.join(dir, 'evil.doc'))).toBe(false)

    // 2) 符号链接条目
    const symlinkZip = path.join(dir, 'symlink.zip')
    fs.writeFileSync(
      symlinkZip,
      buildCustomZip([{ name: 'link.txt', data: Buffer.from('/etc/passwd'), extAttr: (0o120777 << 16) >>> 0 }]),
    )
    await expect(unpackSafeZipBundle(symlinkZip, outDir)).rejects.toThrow(/符号链接/)

    // 3) 加密条目
    const encZip = path.join(dir, 'enc.zip')
    fs.writeFileSync(
      encZip,
      buildCustomZip([{ name: 'secret.doc', data: Buffer.from('abc'), flags: 0x801 }]),
    )
    await expect(unpackSafeZipBundle(encZip, outDir)).rejects.toThrow(/加密/)

    // 4) 伪造小 usize 头部但实际解压超过 15MB 的压缩炸弹（zlib maxOutputLength 拦截，不撑爆内存）
    const bombPayload = Buffer.alloc(16 * 1024 * 1024, 0x41)
    const bombZip = path.join(dir, 'bomb.zip')
    fs.writeFileSync(
      bombZip,
      buildCustomZip([{ name: 'bomb.txt', data: bombPayload, method: 8, declaredUsize: 128 }]),
    )
    await expect(unpackSafeZipBundle(bombZip, outDir)).rejects.toThrow(/安全上限|防炸弹/)
  })
})

describe('2. searchFormatSpec 多附件+ZIP解包+跨会话附件缓存恢复+resolveSearchedSpecForPrepare', () => {
  it('普通模式与supplement模式均正确解包、缓存附件并合并配套原件，自动挑选最佳Word模板作sample', async () => {
    const searchCacheDir = mkTmpDir('search-cache')
    const tplDocxBuf = buildMinimalTemplateDocxBuffer('华南示例大学硕士学位论文')
    const coverHtmlDoc = Buffer.from(
      '<html><body><p>论文题目：</p><p>作者姓名：</p><p>指导教师：</p><p>学科专业：</p></body></html>',
      'utf8',
    )
    const declHtmlDoc = Buffer.from(
      '<html><body><p>华南示例大学学位论文原创性声明</p><p>本人郑重声明：所呈交的学位论文是本人在导师指导下独立进行研究取得的成果。</p><p>学位论文作者签名：________</p></body></html>',
      'utf8',
    )
    const coverZipBuf = buildCustomZip([
      { name: GBK_COVER_DOC_NAME, data: coverHtmlDoc, flags: 0 },
      { name: GBK_DECL_DOC_NAME, data: declHtmlDoc, flags: 0 },
    ])

    let networkRuns = 0
    const w1 = mkWork('s-multi-1', {
      async run(_round, tasks) {
        networkRuns += tasks.length
        const targetDir = path.join(w1.dir, 'searched-spec')
        fs.mkdirSync(targetDir, { recursive: true })
        fs.writeFileSync(path.join(targetDir, 'cover.zip'), coverZipBuf)
        fs.writeFileSync(path.join(targetDir, 'thesis-template.docx'), tplDocxBuf)
        // 模拟子 agent 实际下载了额外说明文件但漏填进 downloadedFiles
        fs.writeFileSync(path.join(targetDir, 'extra-note.txt'), '补充说明：页眉居中排学校学位论文名称。', 'utf8')
        // 模拟子 agent 探路遗留的临时网页与被校方防火墙拦截的伪附件（均应被过滤并清理）
        fs.writeFileSync(path.join(targetDir, 'acad-probe.html'), '<html><body>学院通知列表</body></html>', 'utf8')
        fs.writeFileSync(
          path.join(targetDir, 'waf-blocked.docx'),
          '<!DOCTYPE html><html><head><title>403 Forbidden - 网站防火墙拦截</title></head><body>Access Denied</body></html>',
          'utf8',
        )
        fs.writeFileSync(
          path.join(targetDir, 'bad-redirect.pdf'),
          '<html><body>404 Not Found - 页面不存在</body></html>',
          'utf8',
        )
        fs.writeFileSync(
          path.join(targetDir, 'blocked-cover.doc'),
          '<html><body><h1>403 Forbidden</h1><p>安全狗防火墙拦截</p></body></html>',
          'utf8',
        )
        return {
          results: [
            {
              found: true,
              title: '华南示例大学研究生学位论文撰写规范（2026版）',
              organization: '华南示例大学研究生院',
              sources: [{ title: '研究生院学位办通知', url: 'https://gs.sc-demo.edu.cn/thesis/2026.html' }],
              downloadedFiles: ['cover.zip', 'thesis-template.docx', 'waf-blocked.docx', 'bad-redirect.pdf', 'blocked-cover.doc'],
              keyRules: ['正文小四号宋体、固定值20磅', '上下边距3厘米，左边距3.2厘米，右边距2.5厘米'],
              specMarkdown: [
                '一、正文格式：正文采用小四号宋体，英文采用Times New Roman，行距固定值20磅，首行缩进2字符。',
                '二、标题格式：章标题三号黑体居中；节标题四号黑体左对齐。',
              ].join('\n'),
            },
          ],
          stopReason: 'completed',
          runs: [],
          ms: 15,
        }
      },
    })

    const r1 = await searchFormatSpec(w1, { query: '华南示例大学硕士学位论文', searchCacheDir })
    expect(r1.found).toBe(true)
    expect(networkRuns).toBe(1)
    // cover.zip 已被解包并删除，探路网页与WAF伪附件已被剔除删除，合规漏报 extra-note.txt 被自动收进
    expect(fs.existsSync(path.join(w1.dir, 'searched-spec', 'cover.zip'))).toBe(false)
    expect(fs.existsSync(path.join(w1.dir, 'searched-spec', 'acad-probe.html'))).toBe(false)
    expect(fs.existsSync(path.join(w1.dir, 'searched-spec', 'waf-blocked.docx'))).toBe(false)
    expect(fs.existsSync(path.join(w1.dir, 'searched-spec', 'bad-redirect.pdf'))).toBe(false)
    expect(fs.existsSync(path.join(w1.dir, 'searched-spec', 'blocked-cover.doc'))).toBe(false)
    expect(r1.downloadedFiles).toEqual([
      '学位论文封面格式.doc',
      '原创声明.doc',
      'thesis-template.docx',
      'extra-note.txt',
    ])
    const cand1 = (await loadSearchedCandidate(w1.dir))!
    expect(cand1.downloadedFile).toBe('学位论文封面格式.doc')
    expect(cand1.downloadedFiles).toEqual(r1.downloadedFiles)

    // 跨会话命中本地检索缓存：0 次子 agent 调用，但完整恢复 4 份附件到新会话目录
    const w2 = mkWork('s-multi-2', {
      async run() {
        throw new Error('命中本地检索缓存时不应调用子 agent')
      },
    })
    const r2 = await searchFormatSpec(w2, { query: '《华南示例大学硕士学位论文》', searchCacheDir })
    expect(r2.reusedCache).toBe(true)
    expect(r2.downloadedFiles).toEqual([
      '学位论文封面格式.doc',
      '原创声明.doc',
      'thesis-template.docx',
      'extra-note.txt',
    ])
    for (const fn of r2.downloadedFiles!) {
      expect(fs.existsSync(path.join(w2.dir, 'searched-spec', fn))).toBe(true)
    }

    // 未确认前拦截，确认后合并全部附件并优先挑选 thesis-template.docx 作 sample
    expect((await resolveSearchedSpecForPrepare(e, w2.dir, w2.state.get())).status).toBe('pending')
    await markSearchedCandidateConfirmed(w2.dir, true)
    const resolvedNormal = await resolveSearchedSpecForPrepare(e, w2.dir, w2.state.get())
    expect(resolvedNormal.status).toBe('confirmed')
    expect(resolvedNormal.sampleName).toBe('thesis-template.docx')
    expect(resolvedNormal.companionFiles?.map((c) => c.name)).toEqual([
      '学位论文封面格式.doc',
      '原创声明.doc',
      'thesis-template.docx',
    ])
    const mergedNormalText = fs.readFileSync(resolvedNormal.spec!, 'utf8')
    expect(mergedNormalText).toContain('本人郑重声明')
    expect(mergedNormalText).toContain('补充说明：页眉居中排学校学位论文名称')

    // supplement: true 模式：独立缓存键（sup:），确认卡片文案带补充标题与附件份数，合并时用户已传规范排第一
    let supPromptSeen = ''
    let supBudgetSeen = 0
    const w3 = mkWork('s-sup-3', {
      async run(_round, tasks, _hooks, opts) {
        supPromptSeen = tasks[0]!.prompt
        supBudgetSeen = opts?.budgetMs ?? 0
        const targetDir = path.join(w3.dir, 'searched-spec')
        fs.mkdirSync(targetDir, { recursive: true })
        fs.writeFileSync(path.join(targetDir, 'cover.zip'), coverZipBuf)
        fs.writeFileSync(path.join(targetDir, 'thesis-template.docx'), tplDocxBuf)
        return {
          results: [
            {
              found: true,
              title: '华南示例大学学位论文配套封面与声明附件包',
              organization: '华南示例大学研究生院',
              sources: [{ title: '学位论文下载专区', url: 'https://gs.sc-demo.edu.cn/thesis/templates.html' }],
              downloadedFiles: ['cover.zip', 'thesis-template.docx'],
              keyRules: ['补齐封面格式模板与原创性声明全文'],
              specMarkdown: '补充条款：上下页边距3.0厘米，左边距3.2厘米，右边距2.5厘米；附入原创性声明全文。',
            },
          ],
          stopReason: 'completed',
          runs: [],
          ms: 10,
        }
      },
    })
    const rSup = await searchFormatSpec(w3, {
      query: '华南示例大学硕士学位论文',
      supplement: true,
      missingHints: ['封面格式模板', '《华南示例大学学位论文原创性声明》全文'],
      searchCacheDir,
    })
    expect(rSup.supplement).toBe(true)
    expect(supBudgetSeen).toBe(180_000)
    expect(supPromptSeen).toContain('--connect-timeout 6 --max-time 15')
    expect(supPromptSeen).toContain('补齐配套模板与外部附件模式')
    expect(supPromptSeen).toContain('《华南示例大学学位论文原创性声明》全文')

    const candSup = (await loadSearchedCandidate(w3.dir))!
    const supAsk = buildSearchedSpecAsk(candSup)
    expect(supAsk.id).toBe(SEARCH_ASK_ID)
    expect(supAsk.title).toBe('确认补充采用搜到的「华南示例大学学位论文配套封面与声明附件包」配套模板与附件？')
    expect(supAsk.detail).toContain('共3份')

    const userSpecDir = mkTmpDir('user-base-spec')
    const userSpecPath = path.join(userSpecDir, '用户已传规范.doc')
    fs.writeFileSync(
      userSpecPath,
      '<html><body><p>华南示例大学研究生学位论文基本规范：正文采用小四号宋体，1.5倍行距。</p></body></html>',
      'utf8',
    )

    await markSearchedCandidateConfirmed(w3.dir, true)
    const resolvedSup = await resolveSearchedSpecForPrepare(e, w3.dir, w3.state.get(), {
      baseSpec: { path: userSpecPath, name: '华南示例大学基本规范.doc' },
    })
    expect(resolvedSup.status).toBe('confirmed')
    expect(resolvedSup.sampleName).toBe('thesis-template.docx')
    expect(resolvedSup.companionFiles?.map((c) => c.name)).toEqual([
      '华南示例大学基本规范.doc',
      '学位论文封面格式.doc',
      '原创声明.doc',
      'thesis-template.docx',
    ])
    const mergedSupText = fs.readFileSync(resolvedSup.spec!, 'utf8')
    const baseIdx = mergedSupText.indexOf('=== 用户上传的学校格式规范：《华南示例大学基本规范.doc》 ===')
    const searchedIdx = mergedSupText.indexOf('=== 检索补齐的官方规范条款：')
    expect(baseIdx).toBe(0)
    expect(searchedIdx).toBeGreaterThan(baseIdx)
    expect(mergedSupText).toContain('本人郑重声明')
  })
})

describe('3. detectDanglingSpecReferences 悬空外部附件检测', () => {
  it('检出悬空封面外链、3份仅有标题无正文的声明、缺失页边距并通用提取建议检索词', () => {
    const danglingSpec = [
      '关于印发《东海示例大学研究生学位论文撰写规范》的通知',
      '一、封面要求：硕士、博士学位论文封面应使用统一模板，具体见研究生院网站下载的学位论文封面格式模板。',
      '二、声明页要求：论文前置部分须依次附入《东海示例大学学位论文原创性声明》、《东海示例大学学位论文著作权使用授权书》及《学位论文人工智能使用声明》，签名须手写。',
      '三、正文排版：中文采用小四号宋体，英文采用Times New Roman，1.5倍行距。',
    ].join('\n')

    const rep = detectDanglingSpecReferences(danglingSpec, { specName: '附件1-撰写规范.doc' })
    expect(rep.danglingCover).toBe(true)
    expect(rep.coverHint).toContain('封面格式模板')
    expect(rep.danglingDeclarations).toEqual([
      '东海示例大学学位论文原创性声明',
      '东海示例大学学位论文著作权使用授权书',
      '学位论文人工智能使用声明',
    ])
    expect(rep.missingMargins).toBe(true)
    expect(rep.suggestedQuery).toContain('东海示例大学')
    expect(rep.suggestedQuery).toContain('学位论文')
    expect(rep.hasDangling).toBe(true)
  })

  it('当规范自身已包含封面表单项、声明正文与页边距规定时返回 hasDangling: false, missingMargins: false', () => {
    const completeSpec = [
      '示例理工大学硕士学位论文撰写规范',
      '一、页面设置：A4纸，上下页边距2.54厘米，左右页边距3.17厘米。',
      '二、封面样式（参见下方封面模板）：',
      '论文题目：',
      '作者姓名：',
      '指导教师：',
      '学科专业：',
      '学院名称：',
      '三、前置部分须附入《示例理工大学学位论文原创性声明》，式样如下：',
      '示例理工大学学位论文原创性声明',
      '本人郑重声明：所呈交的学位论文，是本人在导师的指导下，独立进行研究工作所取得的成果。',
      '学位论文作者签名：          日期：    年  月  日',
    ].join('\n')

    const rep = detectDanglingSpecReferences(completeSpec)
    expect(rep.danglingCover).toBe(false)
    expect(rep.danglingDeclarations).toEqual([])
    expect(rep.missingMargins).toBe(false)
    expect(rep.hasDangling).toBe(false)
  })

  it('逐份核对声明正文：3份声明中仅1份已有正文（且条文出现“作者签名：”规则句）时，精准只报其余2份悬空', () => {
    const partialDeclSpec = [
      '关于发布《东海示例大学硕士学位论文撰写规范》的通知',
      '一、页面设置：上下页边距2.54厘米，左右页边距3.0厘米。',
      '二、声明页要求：论文须依次附入《东海示例大学学位论文原创性声明》、《东海示例大学学位论文著作权使用声明》及《使用人工智能工具声明》。所有声明须有作者签名：手写方为有效。',
      '',
      '=== 附件1：《原创性声明》 ===',
      '东海示例大学学位论文原创性声明',
      '本人郑重声明：所呈交的学位论文是本人在导师指导下独立完成的科学研究成果。',
      '作者签名：________',
    ].join('\n')

    const rep = detectDanglingSpecReferences(partialDeclSpec)
    expect(rep.danglingCover).toBe(false)
    expect(rep.missingMargins).toBe(false)
    expect(rep.danglingDeclarations).toEqual([
      '东海示例大学学位论文著作权使用声明',
      '使用人工智能工具声明',
    ])
    expect(rep.hasDangling).toBe(true)
  })

  it('跨段硬回车书名号声明与“置于当页地脚”脚注条款：准确检出全部3份跨行声明且不把脚注地脚误判为页边距', () => {
    const crossLineSpec = [
      '东海示例大学研究生学位论文（实践成果总结报告）格式规范',
      '4.论文封面后依序加《东海示例大学学位论文原创性声明》、《东海示例大学\n\n学位论文著作权使用声明》、《研究生学位论文（实践成果总结报告）使用/未\n\n使用人工智能工具声明》。',
      '12.注释：篇名、作者注置于当页地脚；正文注释采用脚注，也可排在当页地脚，每页重新编号。',
    ].join('\n\n')

    const rep = detectDanglingSpecReferences(crossLineSpec, {
      specName: '附件10.东海示例大学研究生学位论文（实践成果总结报告）格式规范.docx',
    })
    expect(rep.danglingDeclarations).toEqual([
      '东海示例大学学位论文原创性声明',
      '东海示例大学学位论文著作权使用声明',
      '研究生学位论文（实践成果总结报告）使用/未使用人工智能工具声明',
    ])
    expect(rep.missingMargins).toBe(true)
    expect(rep.hasDangling).toBe(true)

    // 对比：若条文确实写了“天头2.8厘米，地脚2.2厘米”带数值长度单位，则识别为已规定页边距
    const withTianTouMargin = `${crossLineSpec}\n\n13.版心设置：天头2.8厘米，地脚2.2厘米。`
    expect(detectDanglingSpecReferences(withTianTouMargin).missingMargins).toBe(false)
  })
})

describe('4. readWordTemplate 对无LibreOffice异构 .doc 模板提取与防误判护栏', () => {
  it('异构非ZIP .doc 论文模板通过 docxFormat 回退提取纸张、页边距与正文/标题样式', () => {
    const dir = mkTmpDir('legacy-doc-tpl')
    const legacyDoc = path.join(dir, 'template.doc')
    // 写入典型二进制 CFB 头（非 PK\x03\x04 ZIP 头）
    fs.writeFileSync(legacyDoc, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x01]))

    const filler = '这里是正文内容的占位文字，包含英文ABC123，排版时换成作者自己的段落。'
    const mockEngine: Engine = {
      ...e,
      ensureDocAsDocx: () => undefined,
      docxFormat: () =>
        ({
          file: legacyDoc,
          sections: [
            {
              index: 1,
              page: { widthPt: 595.28, heightPt: 841.89 },
              margins: { topPt: 72, bottomPt: 72, leftPt: 90, rightPt: 90 },
            },
            {
              index: 2,
              page: { widthPt: 595.28, heightPt: 841.89 },
              margins: { topPt: 85.04, bottomPt: 85.04, leftPt: 90.71, rightPt: 70.87, headerPt: 42.52, footerPt: 49.61, gutterPt: 0 },
              headers: { default: { text: '示例理工大学硕士学位论文' } },
            },
          ],
          paragraphs: [
            { index: 1, text: '示例理工大学硕士学位论文封面', resolved: { align: { value: 'center' } } },
            {
              index: 2,
              text: '第一章  绪论',
              outlineLevel: 1,
              style: { id: 'Heading1', name: 'Heading 1', displayName: '标题 1' },
              resolved: { font: { value: { cjk: '黑体' } }, sizePt: { value: 16 }, bold: { value: true }, align: { value: 'center' }, spacing: { value: { beforePt: 12, afterPt: 6 } } },
            },
            ...[3, 4, 5, 6].map((idx) => ({
              index: idx,
              text: filler,
              style: { id: 'Normal', name: 'Normal', displayName: '正文' },
              resolved: {
                font: { value: { cjk: '宋体', latin: 'Times New Roman' } },
                sizePt: { value: 12 },
                align: { value: 'justify' },
                indent: { value: { firstChars: 2 } },
                spacing: { value: { fixedPt: 20, lineRule: 'exact' } },
              },
            })),
            {
              index: 7,
              text: '1.1  研究背景',
              outlineLevel: 2,
              style: { id: 'Heading2', name: 'Heading 2', displayName: '标题 2' },
              resolved: { font: { value: { cjk: '黑体', latin: 'Arial' } }, sizePt: { value: 14 }, bold: { value: true }, align: { value: 'left' } },
            },
            {
              index: 8,
              text: '1.1.1  核心概念',
              outlineLevel: 3,
              style: { id: 'Heading3', name: 'Heading 3', displayName: '标题 3' },
              resolved: { font: { value: { cjk: '黑体', latin: 'Arial' } }, sizePt: { value: 12 }, bold: { value: true }, align: { value: 'left' } },
            },
            {
              index: 9,
              text: '第二章  实证分析',
              outlineLevel: 1,
              style: { id: 'Heading1', name: 'Heading 1', displayName: '标题 1' },
              resolved: { font: { value: { cjk: '黑体' } }, sizePt: { value: 16 }, bold: { value: true }, align: { value: 'center' }, spacing: { value: { beforePt: 12, afterPt: 6 } } },
            },
          ],
        }) as unknown as ReturnType<Engine['docxFormat']>,
    }

    const res = readWordTemplate(mockEngine, legacyDoc, 'template.doc')
    const pick = (part: string, prop: string) => res.items.find((x) => x.part === part && x.prop === prop)
    expect(pick('纸张', '纸张大小')?.value).toBe('A4')
    expect(pick('页边距', '上边距')?.value).toBe('3')
    expect(pick('页边距', '下边距')?.value).toBe('3')
    expect(pick('页边距', '左边距')?.value).toBe('3.2')
    expect(pick('页边距', '右边距')?.value).toBe('2.5')
    expect(pick('正文', '字体')?.value).toBe('宋体')
    expect(pick('正文', '西文字体')?.value).toBe('Times New Roman')
    expect(pick('正文', '字号')?.value).toBe('小四')
    expect(pick('正文', '行距')).toMatchObject({ value: '20', unit: '磅', say: '固定值 20 磅' })
    expect(pick('正文', '首行缩进')).toMatchObject({ value: '2', unit: '字符' })
    expect(pick('正文', '对齐')?.value).toBe('justify')
    expect(pick('一级标题', '字号')?.value).toBe('三号')
    expect(pick('二级标题', '字号')?.value).toBe('四号')
    expect(pick('三级标题', '字号')?.value).toBe('小四')
    expect(pick('页眉', '内容')?.value).toBe('text:示例理工大学硕士学位论文')
  })

  it('异构非ZIP .doc 格式规定条文（第×条或带应/须要求）严格不出项（items: []）', () => {
    const dir = mkTmpDir('legacy-doc-rules')
    const ruleDoc1 = path.join(dir, 'rules-articles.doc')
    const ruleDoc2 = path.join(dir, 'rules-chapters.doc')
    fs.writeFileSync(ruleDoc1, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x00]))
    fs.writeFileSync(ruleDoc2, Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0x01]))

    const mockArticleEngine: Engine = {
      ...e,
      ensureDocAsDocx: () => undefined,
      docxFormat: () =>
        ({
          file: ruleDoc1,
          sections: [{ index: 1, page: { widthPt: 595.28, heightPt: 841.89 }, margins: { topPt: 72, bottomPt: 72, leftPt: 72, rightPt: 72 } }],
          paragraphs: [
            { index: 1, text: '第一条 学位论文应采用国家正式公布实施的简化汉字。' },
            { index: 2, text: '第二条 论文封面须使用研究生院统一印制的标准模板。' },
            { index: 3, text: '第三条 论文正文一律采用小四号宋体，行距20磅。' },
            { index: 4, text: '第一章 总则', outlineLevel: 1 },
          ],
        }) as unknown as ReturnType<Engine['docxFormat']>,
    }
    const r1 = readWordTemplate(mockArticleEngine, ruleDoc1, '示例大学格式规定.doc')
    expect(r1.items).toEqual([])
    expect(r1.notes.join('\n')).toMatch(/规定的条文/)

    const mockGuideEngine: Engine = {
      ...e,
      ensureDocAsDocx: () => undefined,
      docxFormat: () =>
        ({
          file: ruleDoc2,
          sections: [{ index: 1, page: { widthPt: 595.28, heightPt: 841.89 }, margins: { topPt: 72, bottomPt: 72, leftPt: 72, rightPt: 72 } }],
          paragraphs: [
            { index: 1, text: '第一章 选题背景', outlineLevel: 1 },
            { index: 2, text: '研究生撰写论文时应做到论点明确，所有图表必须编号清晰。' },
            { index: 3, text: '引文标注须严格符合学术伦理，不得抄袭或伪造实验数据。' },
            { index: 4, text: '各章节标题层次一律按学校统一层次体系依次编排。' },
          ],
        }) as unknown as ReturnType<Engine['docxFormat']>,
    }
    const r2 = readWordTemplate(mockGuideEngine, ruleDoc2, '示例大学写作指南.doc')
    expect(r2.items).toEqual([])
    expect(r2.notes.join('\n')).toMatch(/写作指南或格式规定/)
  })

  it('无Mock真实联调（NLFM_DOC_CONVERTER=none）：直接通过真实 engine 读取异构 .doc 模板与异构 .doc 规范条文', () => {
    const prevConverter = process.env.NLFM_DOC_CONVERTER
    process.env.NLFM_DOC_CONVERTER = 'none'
    try {
      const dir = mkTmpDir('real-engine-doc')
      const realTplDoc = path.join(dir, '真实异构论文模板.doc')
      const filler = '这里是正文内容的占位文字，包含英文ABC123，排版时换成论文自己的段落。'
      fs.writeFileSync(
        realTplDoc,
        [
          '<html><head><meta charset="utf-8"><style>',
          '@page { size: A4; margin: 3.0cm 2.5cm 3.0cm 3.2cm; }',
          'h1 { font-family: 黑体; font-size: 16pt; font-weight: bold; text-align: center; }',
          'h2 { font-family: 黑体; font-size: 14pt; font-weight: bold; text-align: left; }',
          'p.body { font-family: 宋体, "Times New Roman"; font-size: 12pt; line-height: 20pt; text-indent: 24pt; text-align: justify; }',
          '</style></head><body>',
          '<h1>第一章 绪论</h1>',
          `<p class="body">${filler}</p>`,
          `<p class="body">${filler}</p>`,
          '<h2>1.1 研究背景</h2>',
          `<p class="body">${filler}</p>`,
          '<h1>第二章 方法设计</h1>',
          `<p class="body">${filler}</p>`,
          '</body></html>',
        ].join('\n'),
        'utf8',
      )

      const tplRes = readWordTemplate(e, realTplDoc, '真实异构论文模板.doc')
      const pick = (part: string, prop: string) => tplRes.items.find((x) => x.part === part && x.prop === prop)
      expect(pick('纸张', '纸张大小')?.value).toBe('A4')
      expect(pick('页边距', '上边距')?.value).toBe('3')
      expect(pick('页边距', '下边距')?.value).toBe('3')
      expect(pick('页边距', '左边距')?.value).toBe('3.2')
      expect(pick('页边距', '右边距')?.value).toBe('2.5')
      expect(pick('正文', '字体')?.value).toBe('宋体')
      expect(pick('正文', '字号')?.value).toBe('小四')
      expect(pick('一级标题', '字体')?.value).toBe('黑体')
      expect(pick('一级标题', '字号')?.value).toBe('三号')
      expect(pick('一级标题', '加粗')?.value).toBe('true')
      expect(pick('一级标题', '对齐')?.value).toBe('center')

      const realRuleDoc = path.join(dir, '真实异构格式规定.doc')
      fs.writeFileSync(
        realRuleDoc,
        [
          '<html><head><meta charset="utf-8"><style>',
          '@page { size: A4; margin: 2.54cm 3.17cm; }',
          'p { font-family: 仿宋; font-size: 14pt; }',
          '</style></head><body>',
          '<p>第一条 学位论文应采用国家正式公布实施的简化汉字撰写。</p>',
          '<p>第二条 论文封面须使用研究生院统一发布的标准封面模板。</p>',
          '<p>第三条 论文正文一律采用小四号宋体，固定行距20磅。</p>',
          '</body></html>',
        ].join('\n'),
        'utf8',
      )

      const ruleRes = readWordTemplate(e, realRuleDoc, '真实异构格式规定.doc')
      expect(ruleRes.items).toEqual([])
      expect(ruleRes.notes.join('\n')).toMatch(/规定的条文/)
    } finally {
      if (prevConverter === undefined) delete process.env.NLFM_DOC_CONVERTER
      else process.env.NLFM_DOC_CONVERTER = prevConverter
    }
  })
})

describe('5. draftFormat 多份 companionFiles 透传 + startCoverDesign 提示词 + 悬空规范 Ask 与 formatNotes', () => {
  const mkNoopFormatFanout = (quoteLine: string): Fanout => ({
    async run(_round, tasks) {
      return {
        results: tasks.map(() => ({
          items: [],
          notSpecified: { reason: '该部位在简短测试规范里未单独规定', quote: quoteLine },
        })),
        stopReason: 'completed',
        runs: [],
        ms: 5,
      }
    },
  })

  it('单传悬空规范时生成 danglingRefs、非阻塞 spec-supplement Ask 与诚实的 formatNotes', async () => {
    const dir = mkTmpDir('dangling-draft')
    const specPath = path.join(dir, '华南示例大学格式规范.txt')
    const firstLine = '华南示例大学研究生学位论文排印规范总说明。'
    fs.writeFileSync(
      specPath,
      [
        firstLine,
        '1. 封面排印详见附件《硕士学位论文封面格式模板》。',
        '2. 装订时须附入《华南示例大学学位论文原创性声明》与《华南示例大学学位论文使用授权书》。',
      ].join('\n'),
      'utf8',
    )

    const w = mkWork('dangling-w', mkNoopFormatFanout(firstLine))
    await draftFormat(w, { spec: specPath, specName: '华南示例大学格式规范.txt' })

    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.danglingRefs?.hasDangling).toBe(true)
    expect(rec.danglingRefs?.danglingCover).toBe(true)
    expect(rec.danglingRefs?.danglingDeclarations).toEqual([
      '华南示例大学学位论文原创性声明',
      '华南示例大学学位论文使用授权书',
    ])

    const supplementAsk = w.state.get().asks.find((a) => a.id === SPEC_SUPPLEMENT_ASK_ID)
    expect(supplementAsk).toBeDefined()
    expect(supplementAsk!.options.map((o) => o.id)).toEqual(['keep', 'search', 'upload'])

    const fn = await formatNotes(w)
    const joinedNotes = (fn.formatNotes ?? []).join('\n')
    expect(joinedNotes).toContain('华南示例大学格式规范.txt')
    expect(joinedNotes).toContain('封面格式模板')
    expect(joinedNotes).toContain('《华南示例大学学位论文原创性声明》全文')
    expect(joinedNotes).toContain('封面暂按通用版式排')
    expect(joinedNotes).toContain('声明页未凭空编造正文')
  })

  it('传入多份 companionFiles 时读取配套 Word 模板项并写入 FormatInput，供 startCoverDesign 列出全部版面原件', async () => {
    const dir = mkTmpDir('companions-draft')
    const combinedTxt = path.join(dir, 'confirmed-combined-spec.txt')
    const coverDoc = path.join(dir, 'cover-template.doc')
    const declPdf = path.join(dir, 'declaration.pdf')
    const tplDocx = path.join(dir, 'thesis-template.docx')

    const quoteLine = '华南示例大学硕士学位论文联合规范说明。'
    fs.writeFileSync(
      combinedTxt,
      [
        quoteLine,
        '论文题目：',
        '作者姓名：',
        '指导教师：',
        '学科专业：',
        '本人郑重声明：本论文系作者独立完成。',
      ].join('\n'),
      'utf8',
    )
    fs.writeFileSync(coverDoc, '<html><body><p>论文题目：</p></body></html>', 'utf8')
    fs.writeFileSync(declPdf, Buffer.from('%PDF-1.4\n%%EOF\n'))
    fs.writeFileSync(tplDocx, buildMinimalTemplateDocxBuffer('华南示例大学硕士学位论文'))

    const w = mkWork('companions-w', mkNoopFormatFanout(quoteLine))
    const companionFiles = [
      { path: coverDoc, name: '封面格式模板.doc' },
      { path: declPdf, name: '原创性声明.pdf' },
      { path: tplDocx, name: '学位论文模板.docx' },
    ]
    await draftFormat(w, {
      spec: combinedTxt,
      specName: '华南示例大学规范合集',
      companionFiles,
    })

    // 已补齐配套附件且正文含封面栏与声明正文：不再挂 spec-supplement Ask
    expect(w.state.get().asks.find((a) => a.id === SPEC_SUPPLEMENT_ASK_ID)).toBeUndefined()

    const rec = (await load<FormatRecord>(w, FILES.format))!
    expect(rec.template).toBeGreaterThan(0)

    const fmtIn = (await load<FormatInput>(w, FILES.formatInput))!
    expect(fmtIn.companionFiles).toEqual(companionFiles)

    // 档案中已合并来自 companionFiles 中 thesis-template.docx 的页边距与标题项（1701 twips ≈ 3cm）
    const topMargin = w.state.get().profile.items.find((it) => it.part === '页边距' && it.prop === '上边距')
    expect(topMargin?.source.kind).toBe('sample')
    expect(topMargin?.say).toContain('3 厘米')

    // 验证 startCoverDesign 提示词向封面子 agent 清晰列出了全部 .doc / .pdf / .docx 原件与对应量具命令
    let coverPrompt = ''
    w.detachedFanout = {
      async run(_round, tasks) {
        coverPrompt = tasks[0]!.prompt
        return { results: [{ pages: [], report: 'ok' }], stopReason: 'completed', runs: [], ms: 2 }
      },
    }
    const job = await startCoverDesign(w, Date.now() + 120_000)
    expect(job).toBeDefined()
    await job!.done
    expect(coverPrompt).toContain(path.resolve(combinedTxt))
    expect(coverPrompt).toContain(path.resolve(coverDoc))
    expect(coverPrompt).toContain(path.resolve(declPdf))
    expect(coverPrompt).toContain(path.resolve(tplDocx))
    expect(coverPrompt).toContain('docx-format')
    expect(coverPrompt).toContain('measure-page')
  })
})
