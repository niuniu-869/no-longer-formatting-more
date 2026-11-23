/**
 * 无界面入口把论文、规范、范文复制进会话工作目录时用的文件名（P14 第 7 项）。
 * 论文保留原名（交付的文件名从它来）；规范叫 spec.<扩展名>、范文叫 sample.<扩展名>，和别的输入同名（不分大小写）时依次加 -2、-3……，
 * 三个文件绝不互相覆盖。以前范文直接复制成 sample.<扩展名>：一步步来的论文就叫 sample.docx，学校范文又是 Word 时，范文把论文盖掉了
 * （v3-dev30-20261119-0516 里四个一步步来排的其实是学校模板；dev30c 里这四个在 1 分钟内报“交来当范文的文件就是论文本身”）。
 */
import { extname } from 'node:path'

/** @param {{ paper: string; spec?: string; sample?: string }} files 原始路径或文件名（只看名字和扩展名） */
export function inputNames(files) {
  const taken = new Set()
  const claim = (name) => { taken.add(name.toLowerCase()); return name }
  const paper = claim(files.paper.split(/[\\/]/).pop())
  const pick = (stem, file) => {
    if (!file) return undefined
    const ext = extname(file).toLowerCase()
    for (let n = 1; ; n += 1) {
      const name = `${stem}${n === 1 ? '' : `-${n}`}${ext}`
      if (!taken.has(name.toLowerCase())) return claim(name)
    }
  }
  const spec = pick('spec', files.spec)
  const sample = pick('sample', files.sample)
  return { paper, ...(spec ? { spec } : {}), ...(sample ? { sample } : {}) }
}
