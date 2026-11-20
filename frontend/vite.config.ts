import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'path';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
    },
  },
  build: {
    outDir: resolve(__dirname, '../public'),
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
