import { defineConfig } from 'vitest/config'

// 排版测试要起 Chrome。本机资源紧，测试文件一律串行，保证同一时间只有一个浏览器。
export default defineConfig({
  test: {
    // local-profiles/ 是开发机的本机档案和只测它们的用例，不随发布包（SPEC 3.4）。
    // 设了 NLFM_LOCAL_PROFILES（空串是照发布包的样子跑）时引擎不登记这个目录，这些用例也不跑。
    include: ['tests/**/*.spec.ts', ...(process.env.NLFM_LOCAL_PROFILES === undefined ? ['local-profiles/**/*.spec.ts'] : [])],
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 180_000,
  },
})
