import { defineConfig } from 'vite';
import uni from '@dcloudio/vite-plugin-uni';
import { resolve } from 'path';

/**
 * uni-app 工程配置（H5 / 抖音小程序 / 微信小程序 共用一份）。
 *
 * 关键点：`@core` 指向仓库根目录的 `client-core/src` —— 平台无关层
 * （请求中间层 + store + 格式化）不复制进来，只有一份源码。
 *
 * `resolve.dedupe` 是**必须**的：`client-core` 在 node_modules 之外，
 * 它 `import { ref } from 'vue'` 时 Node 解析会走到仓库根的 node_modules
 * 而不是本工程的。两份 Vue 同时存在会出现「ref 更新了但视图不刷新」的
 * 诡异问题，所以强制 vue / pinia 只解析到本工程这一份。
 */
const rootDir = import.meta.dirname;

export default defineConfig({
  plugins: [uni()],
  resolve: {
    alias: {
      '@': resolve(rootDir, 'src'),
      '@core': resolve(rootDir, '../client-core/src'),
    },
    dedupe: ['vue', 'pinia'],
  },
  server: {
    port: 5180,
    // dev 时的接口代理。
    //
    // 后端没有开 CORS（`CORS_ORIGINS` 只在 env 校验里声明过，中间件没启用），
    // 浏览器里 5180 → 3000 的跨域请求会被拦。所以 dev 走同源代理，
    // 和 `frontend/vite.config.ts` 的做法一致。
    //
    //   VITE_API_PROXY=http://localhost:3000 npm run dev:h5
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY || 'http://localhost:3000',
        changeOrigin: true,
        secure: false,
      },
      // 地图底图由后端 `/maps/*` 提供（H5 生产环境同源；dev 代理到后端）
      '/maps': {
        target: process.env.VITE_API_PROXY || 'http://localhost:3000',
        changeOrigin: true,
        secure: false,
      },
    },
    fs: {
      // 允许 dev server 读取工程目录之外的 client-core
      allow: [rootDir, resolve(rootDir, '..')],
    },
  },
});
