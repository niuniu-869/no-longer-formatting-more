// 用本机的 Chromium 内核浏览器把 HTML 打成 PDF。一次排版只开一个浏览器，用完就关。

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { chromium, type Browser } from 'playwright-core'

export interface ChromeOptions {
  /** 浏览器路径。不给就读环境变量 NLFM_CHROME，再按常见安装位置查找。 */
  executablePath?: string
  /** 额外的启动参数。root 下会自动加 --no-sandbox。 */
  args?: string[]
}

export function chromePath(opts: ChromeOptions = {}): string {
  const explicit = opts.executablePath ?? process.env.NLFM_CHROME
  if (explicit) return explicit

  const candidates = process.platform === 'darwin'
    ? [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      ]
    : process.platform === 'win32'
      ? [
          path.join(process.env.PROGRAMFILES ?? '', 'Google/Chrome/Application/chrome.exe'),
          path.join(process.env['PROGRAMFILES(X86)'] ?? '', 'Google/Chrome/Application/chrome.exe'),
          path.join(process.env.LOCALAPPDATA ?? '', 'Google/Chrome/Application/chrome.exe'),
          path.join(process.env.PROGRAMFILES ?? '', 'Microsoft/Edge/Application/msedge.exe'),
        ]
      : [
          '/usr/bin/google-chrome',
          '/usr/bin/google-chrome-stable',
          '/usr/bin/chromium',
          '/usr/bin/chromium-browser',
          '/usr/bin/microsoft-edge',
          '/snap/bin/chromium',
        ]
  const found = candidates.find((candidate) => candidate && fs.existsSync(candidate))
  if (found) return found
  throw new Error('找不到 Chromium/Chrome/Edge。请安装可用的 Chromium 内核浏览器，或设置 NLFM_CHROME 为浏览器可执行文件路径。')
}

export class PdfPrinter {
  private readonly browser: Browser
  private readonly proc?: { pid?: number; exitCode?: number | null }
  private readonly pid?: number
  private closed = false
  private readonly onExit?: () => void
  private constructor(browser: Browser) {
    this.browser = browser
    const proc = (browser as unknown as { process?: () => { pid?: number; exitCode?: number | null } | null }).process?.() ?? undefined
    this.proc = proc
    this.pid = proc?.pid
    if (process.platform === 'win32' && this.pid) {
      this.onExit = () => {
        if (this.closed || !this.pid) return
        try {
          execFileSync('taskkill', ['/PID', String(this.pid), '/T', '/F'], { stdio: 'ignore', timeout: 3000 })
        } catch {
          /* 已退出 */
        }
      }
      process.once('exit', this.onExit)
    }
  }

  static async launch(opts: ChromeOptions = {}): Promise<PdfPrinter> {
    const args = [...(opts.args ?? [])]
    if (process.getuid?.() === 0 && !args.includes('--no-sandbox')) args.push('--no-sandbox')
    const browser = await chromium.launch({ executablePath: chromePath(opts), args, headless: true })
    return new PdfPrinter(browser)
  }

  get version(): string {
    return this.browser.version()
  }

  get connected(): boolean {
    return !this.closed && this.browser.isConnected()
  }

  /** 打开一个本地 HTML 文件，等字体加载完，按 CSS 的 @page 出 PDF。字体加载失败直接报错。 */
  async print(htmlFile: string): Promise<Uint8Array> {
    const page = await this.browser.newPage()
    try {
      await page.goto(`file://${htmlFile}`, { waitUntil: 'load' })
      const failed = await page.evaluate(async () => {
        await document.fonts.ready
        return [...document.fonts].filter((f) => f.status === 'error').map((f) => f.family)
      })
      if (failed.length) throw new Error(`字体加载失败：${[...new Set(failed)].join('、')}（检查字体表里的路径）`)
      const buf = await page.pdf({ preferCSSPageSize: true, printBackground: true })
      return new Uint8Array(buf)
    } finally {
      await page.close()
    }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.onExit) process.off('exit', this.onExit)
    let closeErr = false
    try {
      await this.browser.close()
    } catch {
      closeErr = true
    } finally {
      // 仅在优雅关闭失败或子进程仍存活时才强制清理进程树，避免 Windows 下 PID 复用误杀无关进程
      if (process.platform === 'win32' && this.pid && (closeErr || this.proc?.exitCode === null)) {
        try {
          execFileSync('taskkill', ['/PID', String(this.pid), '/T', '/F'], { stdio: 'ignore', timeout: 3000 })
        } catch {
          /* 进程已退出 */
        }
      }
    }
  }
}

/** 开一个浏览器，做完就关（出错也关）；若传入已有连通的 printer 则复用且不关闭它（由调用方管理生命周期）。 */
export async function withPrinter<T>(opts: ChromeOptions | undefined, fn: (p: PdfPrinter) => Promise<T>, shared?: PdfPrinter): Promise<T> {
  if (shared?.connected) return await fn(shared)
  const p = await PdfPrinter.launch(opts)
  try {
    return await fn(p)
  } finally {
    await p.close()
  }
}
