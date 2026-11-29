import { createRouter, createWebHistory } from 'vue-router';

/**
 * 管理后台路由。
 *
 * 客户端（`/n/:nickname`、`/victim`、`/sniping/*`）已经搬到 `client-uni/`
 * （uni-app：H5 + 抖音/微信小程序），本工程只保留管理端 —— 两份客户端
 * 实现会让接口契约的每次改动都要改两遍，那才是真正的重复。
 *
 * `/n/:nickname` 这类老链接由后端重定向到 H5 客户端（见 `src/main.ts`）。
 */
const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      // 根路径直接进后台：这个构建产物里没有别的页面了
      path: '/',
      redirect: '/admin',
    },
    {
      path: '/admin',
      name: 'admin',
      component: () => import('@/views/admin/AdminLayout.vue'),
      children: [
        {
          path: '',
          name: 'admin-overview',
          component: () => import('@/views/admin/OverviewView.vue'),
        },
        {
          path: 'players',
          name: 'admin-players',
          component: () => import('@/views/admin/DeathNoteManageView.vue'),
        },
        {
          // 二级页：某个玩家的对局 + 每场各模块解析情况
          path: 'players/:nickname',
          name: 'admin-player-detail',
          component: () => import('@/views/admin/PlayerDetailView.vue'),
        },
        // ── 数据（二级菜单：昵称 / 比赛 / 狙击）──
        {
          path: 'data',
          name: 'admin-data',
          redirect: '/admin/data/nicknames',
        },
        {
          path: 'data/nicknames',
          name: 'admin-data-nicknames',
          component: () => import('@/views/admin/RosterView.vue'),
        },
        {
          path: 'data/matches',
          name: 'admin-data-matches',
          component: () => import('@/views/admin/DataSyncView.vue'),
        },
        {
          path: 'data/sniping',
          name: 'admin-data-sniping',
          component: () => import('@/views/admin/SnipingDataView.vue'),
        },
        // 旧链接保持可用
        { path: 'roster', redirect: '/admin/data/nicknames' },
        {
          path: 'scheduled',
          name: 'admin-scheduled',
          component: () => import('@/views/admin/ScheduledTaskView.vue'),
        },
        {
          path: 'plugins',
          name: 'admin-plugins',
          component: () => import('@/views/admin/PluginsView.vue'),
        },
        {
          path: 'tasks',
          name: 'admin-tasks',
          component: () => import('@/views/admin/TaskListView.vue'),
        },
        {
          path: 'api',
          name: 'admin-api',
          component: () => import('@/views/admin/ApiMonitorView.vue'),
        },
        {
          path: 'logs',
          name: 'admin-logs',
          component: () => import('@/views/admin/LogViewerView.vue'),
        },
        { path: 'jobs', redirect: '/admin/tasks' },
        { path: 'sync', redirect: '/admin/data/matches' },
        { path: 'deathnote', redirect: '/admin/players' },
      ],
    },
    // 兜底：未匹配的路径走 404 页（否则 <router-view> 渲染空 → 整页白屏）
    {
      path: '/:pathMatch(.*)*',
      name: 'not-found',
      component: () => import('@/views/NotFoundView.vue'),
    },
  ],
});

/**
 * body 上的区域标记。
 *
 * 这个构建里只有管理端，但 `admin-base.css` 里有 `body[data-area='admin']`
 * 的规则 —— 标签必须打，否则那批样式失效（404 页也走同一套）。
 */
router.afterEach(() => {
  document.body.dataset.area = 'admin';
});

export default router;
