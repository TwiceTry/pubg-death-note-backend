import type { RouteRecordRaw } from 'vue-router';

/**
 * 狙击分析的所有子路由。
 *
 * 挂在 `/n/:nickname` 下面（ClientLayout 的 children）—— 所以 `path` 不带前导斜杠。
 *
 * 四条路由对应两个组件：
 *
 * ```
 * sniping            按场查看（默认页）
 * sniping/ranking    排行榜 —— 从按场页的入口进去，不占 tab
 * sniping/matches    历史链接，redirect 到 sniping
 * sniping/:suspect   某个嫌疑人的详情
 * ```
 *
 * 排行榜和按场是**同一个组件的两种视图**，但入口方式不同：
 * 不做成并列 tab 或切换器，而是「按场页 → 看谁在盯着你 →」。
 * 理由和死亡笔记的「交手记录」一样 —— 这两个视角是主次关系，
 * 并列会让人以为它们同等重要。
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
      // 不再附加 `view=match` —— 「按场」就是默认视图，带上只是噪音
      query: to.query,
    }),
  },
  {
    // 必须排在 `sniping/:suspect` 前面 —— 否则 "ranking" 会被当成嫌疑人 id
    path: 'sniping/ranking',
    name: 'sniping-ranking',
    component: () => import('./SnipingView.vue'),
  },
  {
    path: 'sniping/:suspect',
    name: 'sniping-suspect',
    component: () => import('./SnipingSuspectView.vue'),
  },
];

export default routes;
