// 测试用：把用户论文的 LaTeX 临时转成 docx（只在系统临时目录里，不落盘进项目）。
//
// pandoc 3.1.3 读 LaTeX 有两处会让转出来的 docx 不像学生交的 Word：thebibliography 整段丢掉，\cite 变成空。
// 所以转之前在临时副本里做两件事（论文项目本身只读）：
//   - 把 \input 的文件内联进来；
//   - thebibliography 换成“参考文献”一章，每条 \bibitem 换成手打的“[n] ……”段落；\cite{a,b} 换成上标的 [n,m]。
// 其余交给 pandoc。

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export function thesisToDocx(thesisDir: string, workDir: string): string {
  const read = (name: string) => fs.readFileSync(path.join(thesisDir, name.endsWith('.tex') ? name : `${name}.tex`), 'utf8')
  const inline = (s: string, depth = 0): string =>
    depth > 5
      ? s
      : s.replace(/^([^%\n]*?)\\(input|include)\{([^}]+)\}/gm, (all, pre: string, _k, name: string) => {
          const file = path.join(thesisDir, name.endsWith('.tex') ? name : `${name}.tex`)
          return fs.existsSync(file) ? pre + inline(read(name), depth + 1) : all
        })
  let tex = inline(read('main.tex'))
  const keys: string[] = []
  tex = tex.replace(/\\begin\{thebibliography\}\{[^}]*\}([\s\S]*?)\\end\{thebibliography\}/, (_all, body: string) => {
    const items = body.split(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/)
    const paras: string[] = []
    for (let k = 1; k < items.length; k += 2) {
      keys.push(items[k]!.trim())
      paras.push(`{}[${keys.length}] ${items[k + 1]!.replace(/%.*$/gm, '').trim()}`)
    }
    return `\\chapter*{参考文献}\n\n${paras.join('\n\n')}\n\n`
  })
  tex = tex.replace(/\\cite[pt]?\*?(?:\[[^\]]*\])?\{([^}]+)\}/g, (all, list: string) => {
    const nums = list.split(',').map((k) => keys.indexOf(k.trim()) + 1)
    return nums.every((n) => n > 0) ? `\\textsuperscript{[${nums.join(',')}]}` : all
  })
  const src = path.join(workDir, 'thesis.tex')
  const out = path.join(workDir, 'thesis.docx')
  fs.writeFileSync(src, tex)
  execFileSync('pandoc', ['-f', 'latex', '-t', 'docx', `--resource-path=${thesisDir}`, src, '-o', out], { cwd: thesisDir, stdio: ['ignore', 'ignore', 'pipe'] })
  return out
}
