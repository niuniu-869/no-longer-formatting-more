// 测试用：把论文项目的 LaTeX 临时转成一份整本的 Doc（只在内存里，不落盘进项目）：
// 中文摘要、英文摘要（abstract.tex），目录、英文目录（main.tex 的 \zhcontents、\encontents，只有标题），
// 第一、二章（tex2doc，英文题名取 \enchap、\ensec、\ensub），参考文献、附录、致谢、成果清单的标题和一小段正文。
// 成果清单故意不给英文名，测“没有英文名的条目留空并给警告”。

import fs from 'node:fs'
import path from 'node:path'
import { type Block, type Doc, type Heading, inlineText, type Inline, type Part, type PartKind } from '../../src/model.ts'
import { tex2doc } from './tex2doc.ts'

const QUAD = '\u3000'

const head = (id: string, text: string, opts: { label?: string; en?: string; level?: Heading['level'] } = {}): Heading => ({
  kind: 'heading',
  id,
  level: opts.level ?? 1,
  ...(opts.label ? { label: opts.label } : {}),
  content: [{ t: 'text', text }],
  ...(opts.en ? { en: opts.en } : {}),
})
const para = (id: string, text: string): Block => ({ kind: 'paragraph', id, role: 'body', content: [{ t: 'text', text }] })
const part = (kind: PartKind, blocks: Block[]): Part => ({ kind, id: blocks[0]!.id, blocks, footnotes: [] })

/** 摘要的一段 LaTeX → 纯文字（去掉排版命令）。 */
const cleanAbs = (s: string) =>
  s
    .replace(/\\vskip[\d.]+bp/g, '')
    .replace(/\\emergencystretch=[\d.]+em/g, '')
    .replace(/\\vphantom\{[^}]*\}/g, '')
    .replace(/\\par\}?/g, '')
    .replace(/\s*\n\s*/g, ' ')
    .trim()

function abstractPart(src: string, kind: 'abstract-zh' | 'abstract-en', prefix: string, title: string): Part {
  const body = src.slice(src.indexOf('\\selectfont') + '\\selectfont'.length)
  const blocks: Block[] = [head(`${prefix}-t`, title)]
  body
    .split(/\n\s*\n/)
    .map(cleanAbs)
    .filter(Boolean)
    .forEach((p, i) => {
      const kw = /^\\textbf\{([^}]*)\}(.*)$/.exec(p)
      const id = `${prefix}-${i}`
      if (kw) {
        const content: Inline[] = [{ t: 'text', text: kw[1]!, b: true }, { t: 'text', text: kw[2]! }]
        blocks.push({ kind: 'keywords', id, lang: kind === 'abstract-zh' ? 'zh' : 'en', content })
      } else blocks.push(para(id, p))
    })
  return part(kind, blocks)
}

/** tex2doc 的一章，标题带上 \enchap、\ensec、\ensub 的英文名。 */
function chapter(dir: string, n: number): Part {
  const file = path.join(dir, `ch${n}.tex`)
  const p = tex2doc(file, n).parts[0]!
  const ens = [...fs.readFileSync(file, 'utf8').matchAll(/\\(?:chapter|section|subsection)\{([^}]*)\}\\(?:enchap|ensec|ensub)\{([^}]*)\}/g)]
  let i = 0
  const blocks = p.blocks.map((b) => {
    if (b.kind !== 'heading') return b
    const m = ens[i++]
    if (!m || m[1] !== inlineText(b.content)) throw new Error(`第 ${n} 章的英文题名对不上：${inlineText(b.content)}`)
    return { ...b, en: m[2]! }
  })
  return { ...p, blocks }
}

/** 整本 Doc。meta.title 取 main.tex 的 \thesistitle。 */
export function thesisDoc(dir: string): Doc {
  const main = fs.readFileSync(path.join(dir, 'main.tex'), 'utf8')
  const title = /\\newcommand\{\\thesistitle\}\{([^}]*)\}/.exec(main)![1]!
  const [zh, en] = fs.readFileSync(path.join(dir, 'abstract.tex'), 'utf8').split('\\cleardoublepage')
  // 附录、致谢、成果清单只取一小段正文。论文还在改（附录小节换过名、致谢删过），
  // 认不出原来的那一段就用合成的句子，不让整组测试跟着论文的内容变。
  const appendix = fs.readFileSync(path.join(dir, 'appendix.tex'), 'utf8')
  const appPara = /\\label\{app:[^}]*\}\s*\n\s*\n([^\n\\%][^\n]*)/.exec(appendix)?.[1]?.trim() ?? '合成的附录段落，用来测附录的排法。'
  const back = fs.readFileSync(path.join(dir, 'back.tex'), 'utf8')
  const ackPara = /（此页[^）]*）/.exec(back)?.[0] ?? '合成的致谢段落，用来测致谢的排法。'
  const achPara = /\[1\][^\n]*?\.(?=\\par)/.exec(back)?.[0] ?? '[1] 合成的成果条目.'
  return {
    version: 1,
    meta: { title },
    parts: [
      abstractPart(zh!, 'abstract-zh', 'abs', `摘${QUAD}要`),
      abstractPart(en!, 'abstract-en', 'absen', 'ABSTRACT'),
      part('toc', [head('toc-t', `目${QUAD}录`)]),
      part('toc-en', [head('tocen-t', 'CONTENTS')]),
      chapter(dir, 1),
      chapter(dir, 2),
      part('references', [head('ref-t', '参考文献', { en: 'References' })]),
      part('appendix', [
        head('app-t', `附${QUAD}录`, { en: 'Appendices' }),
        head('app-a', '附录里的一节（合成）', { label: '附录 A', en: 'A Section in the Appendix (Synthetic)' }),
        para('app-p', appPara),
      ]),
      part('acknowledgements', [head('ack-t', `致${QUAD}谢`, { en: 'Acknowledgements' }), para('ack-p', ackPara)]),
      part('achievements', [head('ach-t', '在学期间完成的相关学术成果'), para('ach-p', achPara)]),
    ],
  }
}
