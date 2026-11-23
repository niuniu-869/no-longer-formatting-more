/** 成品 PDF：pdf.js 按需加载，同一个地址只下载、解析一次；附带安全下载链接拼装与开排前模型预检请求。 */
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { ModelPreflightResult } from '../shared.ts'
import { pdfjs } from './chunks.ts'

/** 相对 document.baseURI 解析，挂在子路径下也能用；SSR 测试环境无 document 时返回相对路径。 */
export const api = (path: string): string =>
  typeof document !== 'undefined' && document.baseURI
    ? new URL(`api/nlfm/${path}`, document.baseURI).href
    : `api/nlfm/${path}`

/** 拼装本会话交付物的安全下载地址（走 /api/nlfm/download，复用 dsh 登录鉴权）。 */
export const downloadUrl = (sessionId: string, fileOrAlias: string): string =>
  api(`download?session=${encodeURIComponent(sessionId)}&file=${encodeURIComponent(fileOrAlias)}`)

/** 按交付卡片的序号拼装下载地址。 */
export const downloadIndexUrl = (sessionId: string, index: number): string =>
  api(`download?session=${encodeURIComponent(sessionId)}&index=${index}`)

const docs = new Map<string, Promise<PDFDocumentProxy>>()

/** @param url - 相对 document.baseURI 的地址（会话状态里 output.pdf 的写法）。 */
export function loadPdf(url: string): Promise<PDFDocumentProxy> {
  let doc = docs.get(url)
  if (!doc) {
    doc = pdfjs().then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = api('pdf-worker.mjs')
      return lib.getDocument({ url: new URL(url, document.baseURI).href }).promise
    })
    // 失败不缓存，下次打开重试
    doc.catch(() => docs.delete(url))
    docs.set(url, doc)
  }
  return doc
}

/** 开排或重试前向宿主实测当前模型连通性；404（旧单测桩未挂该路由）默认放行，真实失败返回 `{ ok: false, error }` 供插件层当场拦截。 */
export async function checkModelPreflight(
  sessionId: string | undefined,
  opts: { adoptRoute?: { provider: string; model: string } } = {},
): Promise<ModelPreflightResult> {
  if (typeof fetch !== 'function') return { ok: true }
  try {
    const q = sessionId ? `?session=${encodeURIComponent(sessionId)}` : ''
    const r = await fetch(api(`preflight${q}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    })
    if (r.status === 404) return { ok: true }
    const json = (await r.json()) as ModelPreflightResult
    if (typeof json?.ok === 'boolean') return json
    return { ok: false, error: `模型检测返回异常（HTTP ${r.status}）` }
  } catch (err) {
    return { ok: false, error: `无法检测模型连通性：${err instanceof Error ? err.message : String(err)}` }
  }
}
