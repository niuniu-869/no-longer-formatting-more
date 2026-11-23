import { clientBundle } from './build/tsdown.client.ts'

// 宿主端两个入口：宿主插件（路由、进度总线、会话状态）和排版员 agent（工具）。@deepseek-ai/* 由 dsh 提供，其余依赖打进 lib。
export default clientBundle('dsh-plugin-no-longer-formatting-more', ['src/index.ts', 'src/agent.ts'], {
  libExternal: [/^@deepseek-ai\//],
  lib: {
    // 运行时按仓库相对路径解析；发布包不携带本机绝对路径。
    define: { __NLFM_ENGINE__: JSON.stringify('') },
    // 面板显示 PDF 用的 pdf.js worker，由宿主路由 /api/nlfm/pdf-worker.mjs 送给浏览器
    copy: [{ from: 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs', to: 'lib' }],
  },
  // 浏览器端按需加载的 pdf.js（见 src/client/chunks.ts）
  lazyChunks: {
    pdfjs: 'src/client/pdfjs.ts',
  },
})
