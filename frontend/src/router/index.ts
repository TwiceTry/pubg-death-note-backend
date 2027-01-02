import { createRouter, createWebHistory } from 'vue-router';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      // 老 web 客户端已删除（客户端是 client-uni 编译的 H5，由后端在 /n/ 提供），
      // 管理端成为唯一的 SPA 入口。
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
        //
        // 三页都是「看库里存了什么」，但各自属于不同的数据来源：
        //
        //   昵称   nickname_history（roster 插件的产出）
        //   比赛   Match / KillEvent（入库 + 对账）
        //   狙击   sniper_*（sniping 插件的产出）
        //
        // 之所以不并列成顶层菜单，是因为它们性质相同（只读浏览），
        // 混在「定时 / 插件 / API / 日志」这些运维动作里会显得零碎。
        {
          path: 'data',
          name: 'admin-data',
          // 数据菜单按「core 在前、可插拔在后」排序，首个是比赛
          redirect: '/admin/data/matches',
        },
        {
          // 一个插件（player_profile）一页；玩家/战队是页内两个顶级 tab
          path: 'data/players',
          name: 'admin-data-players',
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
        {
          path: 'data/map-deaths',
          name: 'admin-data-map-deaths',
          component: () => import('@/views/admin/MapDeathsView.vue'),
        },
        {
          // 官方战绩：赛季数据卡 / 生涯总览的本地快照（player_stats 插件）
          path: 'data/player-stats',
          name: 'admin-data-player-stats',
          component: () => import('@/views/admin/PlayerStatsView.vue'),
        },
        {
          // 游戏词表：地图/模式/武器的中文名。**是数据不是代码** —— 赛季一更新就要改，
          // 改它不该走发版流程。词表属于 glossary 插件，按「一插件一页」留在「数据」分组
          // （插件数据页允许该插件自己的编辑/重跑操作；跨插件批量编排在工具 → 同步）。
          path: 'data/glossary',
          name: 'admin-data-glossary',
          component: () => import('@/views/admin/GlossaryView.vue'),
        },
        {
          // 临时地址兼容：曾把词表挪到工具，现回到数据分组
          path: 'glossary',
          redirect: '/admin/data/glossary',
        },
        {
          // 同步与重跑：本地同步 + 跨插件批量重跑（含依赖闭包/清空旧结果）
          path: 'sync',
          name: 'admin-sync',
          component: () => import('@/views/admin/SyncRerunView.vue'),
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
});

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
/** 每个路由的页面标题（多标签页可区分，UX-13） */
const PAGE_TITLES: Record<string, string> = {
  'admin-overview': '概览',
  'admin-players': '玩家',
  'admin-player-detail': '玩家详情',
  'admin-data': '数据',
  'admin-data-players': '玩家档案',
  'admin-data-matches': '比赛',
  'admin-data-sniping': '狙击',
  'admin-data-map-deaths': '地图死亡记录',
  'admin-data-player-stats': '官方战绩',
  'admin-sync': '同步与重跑',
  'admin-data-glossary': '词表',
  'admin-scheduled': '定时任务',
  'admin-plugins': '插件',
  'admin-tasks': '任务',
  'admin-api': 'API 监控',
  'admin-logs': '日志',
  'not-found': '页面不存在',
};

router.afterEach((to) => {
  const isAdmin = to.path.startsWith('/admin');
  document.body.dataset.area = isAdmin ? 'admin' : 'client';
  const name = typeof to.name === 'string' ? to.name : '';
  const title = PAGE_TITLES[name];
  document.title = title ? `${title} · PUBG Death Note` : 'PUBG Death Note';
});

export default router;
