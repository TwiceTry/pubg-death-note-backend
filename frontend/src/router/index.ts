import { createRouter, createWebHistory } from 'vue-router'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/',
      redirect: '/n/',
    },
    {
      path: '/n/:nickname?',
      name: 'client',
      component: () => import('@/views/client/ClientLayout.vue'),
      children: [
        {
          path: '',
          name: 'deathnote',
          component: () => import('@/views/client/DeathNoteView.vue'),
        },
        {
          path: 'victim',
          name: 'victim',
          component: () => import('@/views/client/VictimQueryView.vue'),
        },
        {
          path: 'sniping',
          name: 'sniping',
          component: () => import('@/views/client/SnipingView.vue'),
        },
        {
          // 「按场」现在是狙击分析页的一个视图，旧链接重定向过去，保持兼容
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
          component: () => import('@/views/client/SnipingSuspectView.vue'),
        },
      ],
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
        {
          path: 'data',
          name: 'admin-data',
          component: () => import('@/views/admin/DataSyncView.vue'),
        },
        {
          path: 'roster',
          name: 'admin-roster',
          component: () => import('@/views/admin/RosterView.vue'),
        },
        {
          path: 'scheduled',
          name: 'admin-scheduled',
          component: () => import('@/views/admin/ScheduledTaskView.vue'),
        },
          {
            // 分析插件的注册与开关（全局）。玩家级的在「玩家」页逐行设置。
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
        // 「队列」已并入「任务」页，旧链接重定向
        { path: 'jobs', redirect: '/admin/tasks' },
        // 旧链接保持可用
        { path: 'sync', redirect: '/admin/data' },
        { path: 'deathnote', redirect: '/admin/players' },
      ],
    },
    // 兜底：任何未匹配的路径都走 404 页。
    // 之前没有这条，路径不对时 <router-view> 渲染空 → 整页白屏（连头部都没有）。
    {
      path: '/:pathMatch(.*)*',
      name: 'not-found',
      component: () => import('@/views/NotFoundView.vue'),
    },
  ],
})

/**
 * 给 body 打上「当前属于哪个端」的标记。
 *
 * client.css 里的 body 是客户端专用的（padding:15px + 深色渐变背景 +
 * Roboto Condensed），但 body 是全局的 —— 管理端也吃到了，
 * 结果每个管理端页面都被多撑出 30px（上下各 15px padding），
 * 内容很少的页面也出现滚动条，页面边缘还露出一圈深色。
 *
 * 用 area-client / area-admin 把两套 body 样式分开。
 */
router.afterEach((to) => {
  const isAdmin = to.path.startsWith('/admin')
  document.body.dataset.area = isAdmin ? 'admin' : 'client'
})

export default router
