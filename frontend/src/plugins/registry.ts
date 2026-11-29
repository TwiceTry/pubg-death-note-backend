import type { RouteRecordRaw } from 'vue-router';
import snipingRoutes from './sniping/routes';

/**
 * 客户端插件的注册表。
 *
 * ## 和后端 `clientTab` 的分工
 *
 * ```
 * 后端 clientTab  { key: 'sniping', label: '狙击分析', order: 20 }
 *                 ↓ 声明「有这么一个 tab」（数据）
 * 前端 registry   key → 路由 + 组件
 *                 ↓ 声明「这个 tab 长什么样」（代码）
 * ```
 *
 * 后端跑在 Node 里，没法给前端塞 Vue 组件 —— 所以两边用 `key` 对齐，
 * 各自声明自己那一半。
 *
 * ## 为什么是同步 import
 *
 * `router/index.ts` 的 `children` 必须是同步数组（vue-router 不允许异步 children）。
 * 所以这里同步 import `routes.ts`，但 `routes.ts` 内部用 `() => import()` 懒加载
 * 真正的组件 —— 首屏不会因为注册插件而多下载代码。
 *
 * ## 加一个新插件要做三件事
 *
 * 1. 建 `plugins/xxx/` 目录（view + components + routes.ts）
 * 2. 在下面数组里加一项
 * 3. 后端 analyzer 声明 `clientTab: { key: 'xxx', ... }`
 *
 * **第 3 步不做的话，tab 不会出现** —— 后端的 `clientTab` 是开关。
 */
export interface ClientPlugin {
  /** 和后端 `clientTab.key` 对齐 */
  key: string;
  /** tab 点击跳到哪个路由（通常是主路由的 name） */
  entryName: string;
  /** 属于这个插件的所有路由 name —— tab 高亮时用 */
  routeNames: string[];
  routes: RouteRecordRaw[];
}

export const CLIENT_PLUGINS: ClientPlugin[] = [
  {
    key: 'sniping',
    entryName: 'sniping',
    routeNames: [
      'sniping',
      'sniping-matches',
      'sniping-ranking',
      'sniping-suspect',
    ],
    routes: snipingRoutes,
  },
];

/** key → 插件（ClientLayout 查 entryName 用） */
export const PLUGIN_BY_KEY = new Map(CLIENT_PLUGINS.map((p) => [p.key, p]));

/** 所有插件的路由，展开给 router 的 children */
export const PLUGIN_ROUTES: RouteRecordRaw[] = CLIENT_PLUGINS.flatMap(
  (p) => p.routes,
);
