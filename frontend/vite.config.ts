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
  /**
   * 输出到 `public/`（后端用 `useStaticAssets` 提供）。
   *
   * ⚠️ **不能开 `emptyOutDir`**：`public/` 里还有客户端产物 `public/n/`
   * （client-uni 的 H5 构建输出），管理端一构建就把它整个删掉 ——
   * 表现是「管理端正常、客户端 404」，排查很久才发现是构建产物被清了。
   *
   * 所以改成「构建前只清自己的产物」：见 package.json 的 prebuild。
   */
  build: {
    outDir: resolve(rootDir, '../public'),
    emptyOutDir: false,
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
