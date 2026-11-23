import { defineConfig } from 'tsdown'

// 库入口和命令行入口；依赖不打包，由使用方安装。
export default defineConfig({
  entry: ['src/index.ts', 'src/cli.ts'],
  format: 'esm',
  platform: 'node',
  target: 'node22',
  dts: true,
  clean: true,
  outDir: 'dist',
  // 输出 .js / .d.ts（包是 type: module），和 package.json 的 exports、bin 对上
  fixedExtension: false,
})
