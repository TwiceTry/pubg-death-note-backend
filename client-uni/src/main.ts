import { createSSRApp } from 'vue';
import * as Pinia from 'pinia';
import App from './App.vue';
import { bootstrap } from './bootstrap';
import { applyEntryFromPath } from './entry-path';

/**
 * uni-app（Vue 3）入口。
 *
 * 和普通 Vue 应用的差别：必须导出 `createApp` 工厂而不是直接 mount ——
 * 小程序端会在每个页面调用它来复用运行时。
 *
 * `Pinia` 也要一起返回：uni-app 会把 pinia 实例挂到
 * `getApp().$pinia`，小程序多页面之间才能共享同一个 store。
 */
export function createApp() {
  const app = createSSRApp(App);
  app.use(Pinia.createPinia());

  // 安装中间层（平台能力 + 请求通路），必须在任何请求之前
  bootstrap();

  // H5：老的 `/n/:昵称`、`/n/:昵称/victim` 这类链接在挂载前解析成对应页面
  applyEntryFromPath();

  return { app, Pinia };
}
