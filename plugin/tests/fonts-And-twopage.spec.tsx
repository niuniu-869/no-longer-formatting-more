// 本机字体自动发现（含 find-fonts 子 agent 兜底、二进制校验与 0600 缓存）+ 右侧工作台左右两页核对（双页并排 & 范文对照 & 窄屏自适应）单测。
// 全程使用合成测试字库与「示例大学」占位数据，不硬编码任何开发机私有路径或真实校名。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, describe, expect, it } from 'vitest'
import { PagePreview, SPREAD_MIN_WIDTH, Workbench } from '../src/client/Workbench.tsx'
import { resultIndex } from '../src/client/view.ts'
import { engine, ensureSessionFonts, readFontsCache } from '../src/engine.ts'
import type { Fanout } from '../src/fanout.ts'
import { hydrateStateFromDir, resolveSessionPreviewFile } from '../src/index.ts'
import type { SessionState } from '../src/shared.ts'
import { autoDone, checkDone } from './fixtures.ts'

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nlfm-plugin-fonts-twopage-'))
afterAll(() => fs.rmSync(tmpRoot, { recursive: true, force: true }))

const stripTags = (h: string) => h.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

function encodeUtf16BE(str: string): Buffer {
  const buf = Buffer.alloc(str.length * 2)
  for (let i = 0; i < str.length; i++) buf.writeUInt16BE(str.charCodeAt(i), i * 2)
  return buf
}

/** 生成最小合法 SFNT 测试字体文件（含 OS/2、head、name 表）。 */
function makeMinimalSfnt(familyEn: string, familyZh?: string, magic: 'ttf' | 'otf' = 'ttf'): Buffer {
  const recs: { pid: number; eid: number; lid: number; nid: number; bytes: Buffer }[] = [
    { pid: 1, eid: 0, lid: 0, nid: 1, bytes: Buffer.from(familyEn, 'ascii') },
    { pid: 1, eid: 0, lid: 0, nid: 2, bytes: Buffer.from('Regular', 'ascii') },
    { pid: 3, eid: 1, lid: 0x0409, nid: 1, bytes: encodeUtf16BE(familyEn) },
    { pid: 3, eid: 1, lid: 0x0409, nid: 2, bytes: encodeUtf16BE('Regular') },
  ]
  if (familyZh) recs.push({ pid: 3, eid: 1, lid: 0x0804, nid: 1, bytes: encodeUtf16BE(familyZh) })

  const nameHeaderLen = 6 + recs.length * 12
  const nameHeader = Buffer.alloc(nameHeaderLen)
  nameHeader.writeUInt16BE(0, 0)
  nameHeader.writeUInt16BE(recs.length, 2)
  nameHeader.writeUInt16BE(nameHeaderLen, 4)
  const chunks: Buffer[] = []
  let strOff = 0
  recs.forEach((r, i) => {
    const p = 6 + i * 12
    nameHeader.writeUInt16BE(r.pid, p)
    nameHeader.writeUInt16BE(r.eid, p + 2)
    nameHeader.writeUInt16BE(r.lid, p + 4)
    nameHeader.writeUInt16BE(r.nid, p + 6)
    nameHeader.writeUInt16BE(r.bytes.length, p + 8)
    nameHeader.writeUInt16BE(strOff, p + 10)
    chunks.push(r.bytes)
    strOff += r.bytes.length
  })
  const pad4 = (b: Buffer) => (b.length % 4 === 0 ? b : Buffer.concat([b, Buffer.alloc(4 - (b.length % 4))]))
  const os2 = pad4(Buffer.alloc(78))
  os2.writeUInt16BE(0x40, 62)
  const head = pad4(Buffer.alloc(54))
  const name = pad4(Buffer.concat([nameHeader, ...chunks]))

  const sfnt = Buffer.alloc(12 + 3 * 16)
  sfnt.writeUInt32BE(magic === 'otf' ? 0x4f54544f : 0x00010000, 0)
  sfnt.writeUInt16BE(3, 4)
  const tables: [string, Buffer][] = [
    ['OS/2', os2],
    ['head', head],
    ['name', name],
  ]
  let off = sfnt.length
  tables.forEach(([tag, buf], i) => {
    const p = 12 + i * 16
    sfnt.write(tag, p, 4, 'latin1')
    sfnt.writeUInt32BE(off, p + 8)
    sfnt.writeUInt32BE(buf.length, p + 12)
    off += buf.length
  })
  return Buffer.concat([sfnt, ...tables.map(([, b]) => b)])
}

describe('1. 未设 NLFM_FONTS 时 ensureSessionFonts 自动寻字、二进制验真与缓存闭环', () => {
  it('缺少核心字体或仅有兼容替代时触发 find-fonts 子 agent，用 inspectFontFile 过滤假路径并缓存真路径（0600），下次直接命中缓存', async () => {
    const e = await engine()
    const sysDir = path.join(tmpRoot, 'mock-system')
    const hiddenDir = path.join(tmpRoot, 'hidden-office-fonts')
    const work1 = path.join(tmpRoot, 'session-1')
    const work2 = path.join(tmpRoot, 'session-2')
    const cacheFile = path.join(tmpRoot, 'dsh-home', 'nlfm-fonts-cache.json')
    fs.mkdirSync(sysDir, { recursive: true })
    fs.mkdirSync(hiddenDir, { recursive: true })

    // 系统目录里只有开源替代的 Noto Serif CJK SC，缺少黑体、楷体、仿宋、Times New Roman
    fs.writeFileSync(path.join(sysDir, 'NotoSerifCJKsc.otf'), makeMinimalSfnt('Noto Serif CJK SC', undefined, 'otf'))

    // 隐藏目录里存放真实的 5 项核心字库 + 1 份伪造损坏的 .ttf + 1 份无关字体
    const realSong = path.join(hiddenDir, 'SimSun.ttf')
    const realHei = path.join(hiddenDir, 'SimHei.ttf')
    const realKai = path.join(hiddenDir, 'KaiTi.ttf')
    const realFang = path.join(hiddenDir, 'FangSong.ttf')
    const realTnr = path.join(hiddenDir, 'TimesNewRoman.ttf')
    const corruptTtf = path.join(hiddenDir, 'corrupt-fake.ttf')
    const unrelatedTtf = path.join(hiddenDir, 'UnrelatedDecorative.ttf')

    fs.writeFileSync(realSong, makeMinimalSfnt('SimSun', '宋体'))
    fs.writeFileSync(realHei, makeMinimalSfnt('SimHei', '黑体'))
    fs.writeFileSync(realKai, makeMinimalSfnt('KaiTi', '楷体'))
    fs.writeFileSync(realFang, makeMinimalSfnt('FangSong', '仿宋'))
    fs.writeFileSync(realTnr, makeMinimalSfnt('Times New Roman'))
    fs.writeFileSync(corruptTtf, 'THIS IS NOT A REAL FONT FILE')
    fs.writeFileSync(unrelatedTtf, makeMinimalSfnt('Unrelated Decorative'))

    const prevEnv = process.env.NLFM_FONTS
    delete process.env.NLFM_FONTS
    try {
      let agentCalls = 0
      let capturedBudget = 0
      const fanout: Fanout = {
        async run(round, tasks, _hooks, opts) {
          agentCalls += 1
          expect(round).toBe('fonts')
          expect(tasks).toHaveLength(1)
          expect(tasks[0]!.id).toBe('find-fonts')
          capturedBudget = opts?.budgetMs ?? 0
          return {
            results: [
              {
                files: [
                  path.join(tmpRoot, 'does-not-exist', 'SimSun.ttc'),
                  corruptTtf,
                  unrelatedTtf,
                  realSong,
                  realHei,
                  realKai,
                  realFang,
                  realTnr,
                ],
                note: 'found fonts in office dir',
              },
            ],
            stopReason: 'completed',
            runs: [],
            ms: 12,
          }
        },
      }

      const w1: { dir: string; fonts?: string; fanout?: Fanout } = { dir: work1, fanout }
      const r1 = await ensureSessionFonts(e, w1, {
        cachePath: cacheFile,
        systemDirs: [sysDir],
        extraDirs: [],
        useFcList: false,
      })

      expect(agentCalls).toBe(1)
      expect(capturedBudget).toBe(60_000)
      expect(r1.autoDiscovered).toBe(true)
      expect(r1.missing).toEqual([])
      expect(r1.substitutes).toEqual([])
      expect(r1.warnings).toEqual([])
      // 编造的不存在路径、损坏的伪造文件、非目标槽位字体全部被 inspectFontFile 拦截
      expect(r1.agentFound).toHaveLength(5)
      expect(r1.agentFound).not.toContain(corruptTtf)
      expect(r1.agentFound).not.toContain(unrelatedTtf)
      expect(w1.fonts).toBe(path.join(work1, 'auto-fonts'))

      const stagedTable = e.fontTableFromDir(r1.dir)
      expect(Object.keys(stagedTable)).toEqual(expect.arrayContaining(['宋体', '黑体', '楷体', '仿宋', 'Times New Roman']))

      // 校验缓存文件已落盘且权限为 0o600
      const cacheStat = fs.statSync(cacheFile)
      if (process.platform !== 'win32') {
        expect(cacheStat.mode & 0o777).toBe(0o600)
      }
      const cached = readFontsCache(cacheFile)
      expect(cached).toHaveLength(5)

      // 第二次新会话：直接命中 nlfm-fonts-cache.json，0 次派发子 agent 即可秒开齐备核心字体
      let secondCalls = 0
      const w2: { dir: string; fonts?: string; fanout?: Fanout } = {
        dir: work2,
        fanout: {
          async run() {
            secondCalls += 1
            return { results: [{ files: [] }], stopReason: 'completed', runs: [], ms: 1 }
          },
        },
      }
      const r2 = await ensureSessionFonts(e, w2, {
        cachePath: cacheFile,
        systemDirs: [sysDir],
        extraDirs: [],
        useFcList: false,
      })
      expect(secondCalls).toBe(0)
      expect(r2.missing).toEqual([])
      expect(r2.substitutes).toEqual([])
      expect(Object.keys(e.fontTableFromDir(r2.dir))).toEqual(
        expect.arrayContaining(['宋体', '黑体', '楷体', '仿宋', 'Times New Roman']),
      )
    } finally {
      if (prevEnv !== undefined) process.env.NLFM_FONTS = prevEnv
    }
  })

  it('当子 agent 也未找到传统字库时，诚实输出兼容替代与缺失字体提醒', async () => {
    const e = await engine()
    const sysDir = path.join(tmpRoot, 'fallback-only-sys')
    const workDir = path.join(tmpRoot, 'session-fallback')
    const emptyCache = path.join(tmpRoot, 'dsh-home', 'empty-cache.json')
    fs.mkdirSync(sysDir, { recursive: true })
    fs.writeFileSync(path.join(sysDir, 'NotoSerifCJKsc.otf'), makeMinimalSfnt('Noto Serif CJK SC', undefined, 'otf'))
    fs.writeFileSync(path.join(sysDir, 'LiberationSerif.ttf'), makeMinimalSfnt('Liberation Serif'))

    const prevEnv = process.env.NLFM_FONTS
    delete process.env.NLFM_FONTS
    try {
      const res = await ensureSessionFonts(
        e,
        {
          dir: workDir,
          fanout: { async run() { return { results: [{ files: [] }], stopReason: 'completed', runs: [], ms: 1 } } },
        },
        { cachePath: emptyCache, systemDirs: [sysDir], extraDirs: [], useFcList: false },
      )
      expect(res.substitutes.some((s) => s.includes('宋体') && s.includes('Noto Serif CJK SC'))).toBe(true)
      expect(res.missing).toEqual(['黑体', '楷体', '仿宋'])
      expect(res.warnings.join('；')).toContain('开源兼容字库')
      expect(res.warnings.join('；')).toContain('黑体、楷体、仿宋')
    } finally {
      if (prevEnv !== undefined) process.env.NLFM_FONTS = prevEnv
    }
  })
})

describe('2. 范文 PDF 安全路由校验、hydrateStateFromDir 补齐与 PagePreview 左右两页核对交互', () => {
  it('resolveSessionPreviewFile 与 hydrateStateFromDir 支持会话内普通文件 sample.pdf 并拦截越界符号链接', async () => {
    const sDir = path.join(tmpRoot, 'preview-session')
    const outsidePdf = path.join(tmpRoot, 'outside-secret.pdf')
    fs.mkdirSync(path.join(sDir, 'format-src'), { recursive: true })
    fs.writeFileSync(outsidePdf, '%PDF-outside')

    // 符号链接越界必须拒绝
    fs.symlinkSync(outsidePdf, path.join(sDir, 'sample.pdf'))
    expect(await resolveSessionPreviewFile(sDir, 'sample.pdf')).toBeUndefined()
    expect(await resolveSessionPreviewFile(sDir, '../outside-secret.pdf')).toBeUndefined()
    fs.rmSync(path.join(sDir, 'sample.pdf'))

    // format-src/sample.pdf 为普通文件时放行并自动补齐 output.samplePdf
    const validSample = path.join(sDir, 'format-src', 'sample.pdf')
    fs.writeFileSync(validSample, '%PDF-1.4-sample')
    const resolved = await resolveSessionPreviewFile(sDir, 'sample.pdf')
    expect(resolved).toBe(fs.realpathSync(validSample))

    const baseState: SessionState = {
      ...autoDone(),
      session: 's-demo',
      profile: { ...autoDone().profile, id: 'generic-cn', name: '示例大学硕士学位论文' },
    }
    const hydrated = await hydrateStateFromDir(sDir, baseState)
    expect(hydrated.changed).toBe(true)
    expect(hydrated.state.output?.samplePdf).toBe('api/nlfm/file?session=s-demo&name=sample.pdf')
  })

  it('PagePreview 支持单页 / 双页并排 / 范文对照切换，并在 <640px 手机窄屏自动回退单页零溢出', () => {
    const baseAuto: SessionState = {
      ...autoDone(),
      profile: { ...autoDone().profile, id: 'generic-cn', name: '示例大学硕士学位论文' },
      output: {
        ...autoDone().output!,
        pages: 12,
        samplePdf: 'api/nlfm/file?session=s1&name=sample.pdf',
      },
    }
    const viewCtx = {
      state: baseAuto,
      results: resultIndex(baseAuto.output!.report),
      numbers: false,
      setNumbers: () => {},
      located: undefined,
      pick: () => {},
      jump: () => {},
      canPick: () => false,
      actions: { answer: () => {} },
      sessionRunning: false,
      now: 0,
    }

    // 1) 桌面宽屏（920px >= 640px）默认单页：渲染核对方式胶囊组（单页 / 范文对照 / 双页并排）
    const singleHtml = renderToStaticMarkup(
      <PagePreview output={baseAuto.output!} c={viewCtx} caption="成品" containerWidth={920} />,
    )
    expect(singleHtml).toContain('data-nlfm-spread-toggle=""')
    expect(singleHtml).toContain('role="group" aria-label="页面核对方式"')
    expect(singleHtml).toContain('data-nlfm-spread="single"')
    expect(singleHtml).toContain('data-nlfm-spread="sample"')
    expect(singleHtml).toContain('data-nlfm-spread="dual"')
    expect(singleHtml).toContain('data-nlfm-spread-mode="single"')
    expect(stripTags(singleHtml)).toContain('单页')
    expect(stripTags(singleHtml)).toContain('范文对照')
    expect(stripTags(singleHtml)).toContain('双页并排')

    // 2) 双页并排模式（920px）：左页第1/12页 + 右页第2/12页，单张纸宽 ((920-24)-16)/2 = 440px，总宽严格不超容器
    const dualHtml = renderToStaticMarkup(
      <PagePreview output={baseAuto.output!} c={viewCtx} caption="成品" initialSpread="dual" containerWidth={920} />,
    )
    expect(dualHtml).toContain('data-nlfm-spread-mode="dual"')
    expect(dualHtml).toContain('data-nlfm-spread-view="dual"')
    expect(dualHtml).toContain('data-nlfm-sheet="left" data-nlfm-sheet-page="1"')
    expect(dualHtml).toContain('data-nlfm-sheet="right" data-nlfm-sheet-page="2"')
    expect(dualHtml).toContain('width:440px')
    expect(stripTags(dualHtml)).toContain('第1–2/12页')
    expect(stripTags(dualHtml)).toContain('左页 第1/12页')
    expect(stripTags(dualHtml)).toContain('右页 第2/12页')

    // 3) 范文对照模式（auto 模式显示「范文」+「我的成品」，check 模式显示「范文」+「你的PDF」，含独立迷你翻页器）
    const sampleCompareHtml = renderToStaticMarkup(
      <PagePreview output={baseAuto.output!} c={viewCtx} caption="成品" initialSpread="sample" containerWidth={920} />,
    )
    expect(sampleCompareHtml).toContain('data-nlfm-spread-mode="sample"')
    expect(sampleCompareHtml).toContain('data-nlfm-spread-view="sample"')
    expect(sampleCompareHtml).toContain('data-nlfm-sheet="sample"')
    expect(sampleCompareHtml).toContain('data-nlfm-sample-pager=""')
    expect(sampleCompareHtml).toContain('data-nlfm-sheet="mine"')
    expect(stripTags(sampleCompareHtml)).toContain('范文')
    expect(stripTags(sampleCompareHtml)).toContain('我的成品 第1/12页')

    const checkState: SessionState = {
      ...checkDone(),
      profile: { ...checkDone().profile, id: 'generic-cn', name: '示例大学硕士学位论文' },
      output: { ...checkDone().output!, samplePdf: 'api/nlfm/file?session=sc&name=sample.pdf' },
    }
    const checkSampleHtml = renderToStaticMarkup(
      <PagePreview
        output={checkState.output!}
        c={{ ...viewCtx, state: checkState, results: resultIndex(checkState.output!.report) }}
        caption="你的PDF"
        initialSpread="sample"
        containerWidth={920}
      />,
    )
    expect(stripTags(checkSampleHtml)).toContain('你的PDF')

    // 4) 窄屏手机（390px < 640px）：即使原处于 dual / sample，也自动回退单页并收起双页切换组，确保 390×844 零溢出
    expect(390).toBeLessThan(SPREAD_MIN_WIDTH)
    const mobileHtml = renderToStaticMarkup(
      <PagePreview output={baseAuto.output!} c={viewCtx} caption="成品" initialSpread="dual" containerWidth={390} />,
    )
    expect(mobileHtml).toContain('data-nlfm-spread-mode="single"')
    expect(mobileHtml).not.toContain('data-nlfm-spread-toggle')
    expect(mobileHtml).not.toContain('data-nlfm-spread-view')
    expect(mobileHtml).toContain('width:364px')

    // 5) 整套 Workbench 渲染兼容性检查
    const wbHtml = renderToStaticMarkup(<Workbench state={baseAuto} actions={{ answer: () => {} }} />)
    expect(wbHtml).toContain('data-nlfm-preview=""')
    expect(wbHtml).toContain('data-nlfm-spread-toggle=""')
  })
})
