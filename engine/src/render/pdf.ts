// PDF 后处理：把放大 10 倍排出的 PDF 整页缩回纸张大小（SPEC 3.2）。
// 浏览器给的页面框和 CSS 的纸张大小差零点几 pt（Chrome 148：A4 出来是 595.328 × 841.856），
// 这里缩放后再按纸张上沿对齐、把页面框设成档案的纸张大小，让坐标从纸张左上角量起。

import { PDFDocument } from 'pdf-lib'
import { U } from './css.ts'

/** CSS px 在 PDF 里是 0.75pt；放大 U 倍排，缩回要乘 1 / (0.75 U)。U = 10 时是 2/15。 */
export const SHRINK = 1 / (0.75 * U)

export async function shrinkToPaper(big: Uint8Array, paper: { width: number; height: number }): Promise<Uint8Array> {
  const doc = await PDFDocument.load(big)
  for (const page of doc.getPages()) {
    const { height } = page.getSize()
    page.scale(SHRINK, SHRINK)
    // 缩放后的页面高和纸张高的差，往上挪，保持内容相对纸张上沿的位置
    page.translateContent(0, paper.height - height * SHRINK)
    page.setMediaBox(0, 0, paper.width, paper.height)
    page.setCropBox(0, 0, paper.width, paper.height)
  }
  doc.setProducer('nlfm-engine')
  doc.setCreator('nlfm-engine')
  return doc.save()
}
