import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'path';

// Vite 8 的原生 config loader 不再提供 `__dirname`（CJS 变量）。
// `import.meta.dirname` 是 ESM 标准，Node 20.11+ / Vite 8 都支持。
const rootDir = import.meta.dirname;

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(rootDir, 'src'),
    },
  },
  build: {
    outDir: resolve(rootDir, '../public'),
    // ⚠️ 会**清空** public/ —— 而客户端 H5 产物在 public/m/ 里（client-uni 打的）。
    // 所以构建顺序必须是「管理端 → 客户端 H5」：
    //   npm run build:all（根目录）= 后端 → 本工程 → client-uni build:h5:server
    // 单独跑本工程之后，记得补一次 `npm run build:client:h5`。
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    // dev 时的接口代理目标。
    //
    // 默认指向线上那台，方便「只想改样式、连真实数据」的调试；
    // 要连本地后端（改后端代码后联调、测性能）就用环境变量覆盖：
    //   VITE_API_PROXY=http://localhost:3000 npm run dev
    proxy: {
      '/api': {
        target: process.env.VITE_API_PROXY || 'https://forum-1.r85269122.nyat.app:55510',
        changeOrigin: true,
        // 代理目标是 https 自签证书时需要
        secure: false,
      },
    },
  },
});
