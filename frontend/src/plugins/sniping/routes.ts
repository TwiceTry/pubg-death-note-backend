import type { RouteRecordRaw } from 'vue-router';

/**
 * 狙击分析的所有子路由。
 *
 * 挂在 `/n/:nickname` 下面（ClientLayout 的 children）—— 所以 `path` 不带前导斜杠。
 *
 * 三条路由对应两个组件：
 *
 * ```
 * sniping            按场 / 排行榜（默认「按场」）
 * sniping/matches    同上，带 ?view=match&match=xxx（从死亡笔记点「狙击分析」跳过来）
 * sniping/:suspect   某个嫌疑人的详情
 * ```
 *
 * 前两条是同一个组件 —— `sniping/matches` 只是历史入口，靠 query 区分初始视图。
 */
const routes: RouteRecordRaw[] = [
  {
    path: 'sniping',
    name: 'sniping',
    component: () => import('./SnipingView.vue'),
  },
  {
    // 旧链接：原来「按场」是独立页面，现在并进了 sniping 的视图切换。
    // 保留成 redirect，带 `view=match` 过去 —— 老书签不会失效。
    path: 'sniping/matches',
    redirect: (to) => ({
      name: 'sniping',
      params: to.params,
      query: { ...to.query, view: 'match' },
    }),
  },
  {
    path: 'sniping/:suspect',
    name: 'sniping-suspect',
    component: () => import('./SnipingSuspectView.vue'),
  },
];

export default routes;
