<script setup lang="ts">
/**
 * 管理端外壳。
 *
 * ## 设计取舍
 *
 * **① 深色侧边栏，浅色内容区**
 *
 * Sentry 的招牌结构就是「夜色导航 + 白画布」：
 *   · 侧边栏是 #150f23（夜色），不是纯黑，和白色内容区之间有紫调过渡
 *   · 导航项选中的线索是左侧 2px 青柠竖条 —— 全屏唯一的青柠，
 *     所以在任何页面上一眼就能找到「我在哪」
 *
 * 之前试过浅色侧边栏（靠 1px 右边框分隔），干净但丢失了品牌识别：
 * 管理端和普通后台长得一样。深色侧边栏反而是最省成本的身份标记。
 *
 * **② 不用图标**
 *
 * 导航项都是两字词，文字本身就是最好的图标。8 个 Unicode 符号
 * （◱ ◉ ▤ ☰）在不同字体下粗细和基线都不同，看起来像拼凑的。
 *
 * **③ 导航分组**
 *
 * 分两组：主流程（概览 / 玩家 / 任务）与工具（数据 / 名册 / 定时 / API / 日志）。
 * 组名用大写眉标 —— 它只是路标，不该和导航项抢字号。
 */
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import { useI18nStore } from '@/stores/i18n';
import { useTasksStore } from '@/stores/tasks';
import { fetchTaskList, setAdminToken, getAdminToken } from '@/api/admin';
import AdActivityBar from '@/components/admin/ui/AdActivityBar.vue';
import AdConfirm from '@/components/admin/ui/AdConfirm.vue';
import AdToaster from '@/components/admin/ui/AdToaster.vue';
import '@/styles/admin-tokens.css';
import '@/styles/admin-base.css';

const route = useRoute();

const token = ref(getAdminToken());
const reveal = ref(false);
const showToken = ref(false);
const saved = ref(false);

const groups = [
  {
    label: '主流程',
    items: [
      { to: '/admin', label: '概览', name: 'admin-overview' },
      { to: '/admin/players', label: '玩家', name: 'admin-players' },
      { to: '/admin/tasks', label: '任务', name: 'admin-tasks' },
    ],
  },
  {
    // 「数据」= 一插件一页（插件自己的展示页 + 该插件自己的操作，如词表编辑/总览重解析）：
    //   core 插件页在前：比赛（match_ingest）→ 玩家档案（player_profile）→ 词表（glossary）
    //   可插拔插件页在后：狙击（sniping）→ 地图死亡（map_deaths）
    // 比赛 → Match / KillEvent（match_ingest 总览 + 入库对账）
    // 玩家档案 → 昵称/区服/封禁 + 战队（player_profile 插件，页内两个 tab）
    // 词表 → game_glossary（glossary 插件，可编辑保存）
    // 狙击 → sniper_*（sniping 插件产出）
    // 地图死亡 → map_death_events（map_deaths 可选插件，高清地图标注死亡点）
    //
    // 跨插件批量编排与系统运维（同步与重跑、定时、插件开关/清空、API、日志）放「工具」。
    label: '数据',
    items: [
      { to: '/admin/data/matches', label: '比赛', name: 'admin-data-matches' },
      {
        to: '/admin/data/players',
        label: '玩家档案',
        name: 'admin-data-players',
      },
      { to: '/admin/data/glossary', label: '词表', name: 'admin-data-glossary' },
      { to: '/admin/data/sniping', label: '狙击', name: 'admin-data-sniping' },
      { to: '/admin/data/map-deaths', label: '地图死亡', name: 'admin-data-map-deaths' },
      { to: '/admin/data/player-stats', label: '官方战绩', name: 'admin-data-player-stats' },
    ],
  },
  {
    label: '工具',
    items: [
      { to: '/admin/sync', label: '同步', name: 'admin-sync' },
      { to: '/admin/scheduled', label: '定时', name: 'admin-scheduled' },
      { to: '/admin/plugins', label: '插件', name: 'admin-plugins' },
      { to: '/admin/api', label: 'API', name: 'admin-api' },
      { to: '/admin/logs', label: '日志', name: 'admin-logs' },
    ],
  },
];

/** 概览是 /admin 本身，用路径精确匹配；其余按路由名 */
const activeName = computed(() => {
  if (route.path === '/admin' || route.path === '/admin/')
    return 'admin-overview';
  // 玩家详情挂在玩家列表下面，导航项应该保持高亮
  if (route.name === 'admin-player-detail') return 'admin-players';
  return route.name as string;
});

const i18nStore = useI18nStore();
const tasks = useTasksStore();

/** 连接状态：none 未配置 / checking 校验中 / ok 有效 / bad 无效（UX-01） */
const tokenState = ref<'none' | 'checking' | 'ok' | 'bad'>(
  getAdminToken() ? 'checking' : 'none',
);

/** 「已保存」提示的定时器：卸载时清（审计 A3） */
let savedTimer: ReturnType<typeof setTimeout> | null = null;

/** 用轻量受保护接口校验 Token（和业务请求同一个 AdminAuthGuard） */
async function verifyToken(): Promise<boolean> {
  try {
    await fetchTaskList(1, 1);
    return true;
  } catch {
    return false;
  }
}

/**
 * 校验当前 Token 并更新连接状态。
 *
 * UX-01：原来的「已连接」只看 Token 字符串非空 —— 错的 Token 也会显示已连接；
 * 现在必须真调一次受保护接口，成功才算已连接。
 */
async function refreshConnection(previousToken: string) {
  const v = token.value.trim();
  if (!v) {
    tokenState.value = 'none';
    showToken.value = true;
    tasks.stop();
    return;
  }
  tokenState.value = 'checking';
  const ok = await verifyToken();
  tokenState.value = ok ? 'ok' : 'bad';
  if (!ok) {
    // 无效 Token：把输入框打开让用户重填
    showToken.value = true;
    tasks.stop();
    return;
  }
  void i18nStore.load();
  tasks.start();
  // 首次连上 / 换了 Token：受保护页面是在没数据的状态渲染的 → 刷新一次重新加载
  if (previousToken !== v) window.location.reload();
}

function saveToken() {
  const prev = getAdminToken();
  const v = token.value.trim();
  setAdminToken(v);
  saved.value = true;
  if (savedTimer) clearTimeout(savedTimer);
  savedTimer = setTimeout(() => (saved.value = false), 1600);
  void refreshConnection(prev);
}

onMounted(async () => {
  const t = getAdminToken();
  if (t) token.value = t;
  if (!t) {
    showToken.value = true;
    tokenState.value = 'none';
    return; // 没有 Token：不拉 i18n、不启动轮询、不渲染受保护页面（避免 6 个 401）
  }
  await refreshConnection(t);
});

onUnmounted(() => {
  tasks.stop();
  if (savedTimer) clearTimeout(savedTimer);
});
</script>

<template>
  <div class="admin">
    <aside class="nav">
      <div class="brand">
        <span class="brand__mark" aria-hidden="true" />
        <span class="brand__text">
          <span class="brand__name">PUBG 死亡笔记</span>
          <span class="brand__sub">Admin Console</span>
        </span>
      </div>

      <nav>
        <div v-for="(g, gi) in groups" :key="gi" class="nav-group">
          <div class="group-label">{{ g.label }}</div>
          <router-link
            v-for="item in g.items"
            :key="item.to"
            :to="item.to"
            class="nav-item"
            :class="{ on: activeName === item.name }"
            :aria-current="activeName === item.name ? 'page' : undefined"
          >
            {{ item.label }}
          </router-link>
        </div>
      </nav>

      <div class="foot">
        <button
          class="conn"
          :class="{ ok: tokenState === 'ok' }"
          @click="showToken = !showToken"
        >
          <span class="dot" aria-hidden="true" />
          <span>{{
            tokenState === 'ok'
              ? '已连接'
              : tokenState === 'bad'
                ? 'Token 无效'
                : '未连接'
          }}</span>
          <span class="conn__hint">{{ showToken ? '收起' : 'Token' }}</span>
        </button>

        <div v-if="showToken" class="token-box">
          <input
            v-model="token"
            :type="reveal ? 'text' : 'password'"
            placeholder="Admin Token"
            aria-label="Admin Token"
            spellcheck="false"
            @change="saveToken"
            @keyup.enter="saveToken"
          />
          <div class="token-actions">
            <button class="link" type="button" @click="reveal = !reveal">
              {{ reveal ? '隐藏' : '显示' }}
            </button>
            <span v-if="saved" class="saved">已保存</span>
          </div>
        </div>
      </div>
    </aside>

    <main class="main">
      <div v-if="tokenState === 'checking'" class="need-token">正在连接…</div>
      <div v-else-if="tokenState !== 'ok'" class="need-token">
        {{
          tokenState === 'bad'
            ? 'Token 无效或已过期，请在左下角重新填写后继续。'
            : '还没有配置 Token，在左下角填写后即可使用。'
        }}
      </div>
      <template v-else>
        <div v-if="tasks.lastError" class="need-token" role="status">
          任务轮询失败：{{ tasks.lastError }}
        </div>
        <div class="view">
          <router-view />
        </div>
      </template>
    </main>

    <!-- 全局反馈层：任务活动条（持续性状态）+ toast（一次性事件）+ 确认框 -->
    <AdActivityBar />
    <AdToaster />
    <AdConfirm />
  </div>
</template>

<style scoped>
.admin {
  display: flex;
  min-height: 100vh;
  background: var(--canvas);
}

/* ---------- 侧边栏：夜色 ---------- */
.nav {
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  flex: none;
  width: var(--nav-w);
  height: 100vh;
  padding: var(--s-4) var(--s-3) var(--s-3);
  background: var(--night);
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 2px var(--s-2) var(--s-6);
}

/* 招牌色只在这里出现一次：一枚 10px 的青柠方块 */
.brand__mark {
  flex: none;
  width: 10px;
  height: 10px;
  border-radius: 3px;
  background: var(--lime);
}

.brand__text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.brand__name {
  font-size: var(--t-sm);
  font-weight: var(--w-semi);
  color: var(--ink-inverse);
  line-height: 1.3;
}

.brand__sub {
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-inverse-3);
}

nav {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--s-5);
  min-height: 0;
  overflow-y: auto;
}

.nav-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.group-label {
  padding: 0 var(--s-2) var(--s-2);
  font-size: var(--t-micro);
  font-weight: var(--w-semi);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  color: var(--ink-inverse-3);
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  height: 32px;
  padding: 0 var(--s-2);
  border-radius: var(--r-sm);
  color: var(--ink-inverse-2);
  font-size: var(--t-sm);
  transition:
    background var(--ease),
    color var(--ease);
}

.nav-item:hover {
  background: rgba(255, 255, 255, 0.06);
  color: var(--ink-inverse);
}

.nav-item.on {
  background: rgba(255, 255, 255, 0.09);
  color: var(--ink-inverse);
  font-weight: var(--w-semi);
}

/* 选中竖条：左侧 2px 青柠 */
.nav-item.on::before {
  content: '';
  position: absolute;
  left: -12px;
  top: 8px;
  bottom: 8px;
  width: 2px;
  border-radius: 0 2px 2px 0;
  background: var(--lime);
}

/* ---------- 底部：连接状态 ---------- */
.foot {
  padding-top: var(--s-3);
  border-top: 1px solid var(--hairline-night);
}

.conn {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  width: 100%;
  height: 30px;
  padding: 0 var(--s-2);
  border-radius: var(--r-sm);
  color: var(--ink-inverse-2);
  font-family: inherit;
  font-size: var(--t-xs);
  text-align: left;
  transition: background var(--ease);
}

.conn:hover {
  background: rgba(255, 255, 255, 0.06);
}

.conn__hint {
  margin-left: auto;
  color: var(--ink-inverse-3);
  font-size: var(--t-micro);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
}

.dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.28);
}

/* 已连接 = 青柠点（唯一一处青柠的例外：状态灯必须是亮的） */
.conn.ok {
  color: var(--ink-inverse);
}
.conn.ok .dot {
  background: var(--lime);
  box-shadow: 0 0 0 3px rgba(194, 239, 78, 0.16);
}

/* 表单要覆盖 base 的白底输入框，选择器特异性必须高于
   `.admin input:not([type=checkbox]):not([type=radio])` */
.admin .foot .token-box input {
  width: 100%;
  height: var(--ctl-h-sm);
  padding: 0 var(--s-2);
  border: 1px solid var(--hairline-night);
  border-radius: var(--r-sm);
  background: rgba(255, 255, 255, 0.06);
  color: var(--ink-inverse);
  font-family: var(--font-mono);
  font-size: var(--t-xs);
}

.admin .foot .token-box input::placeholder {
  color: var(--ink-inverse-3);
}

.admin .foot .token-box input:focus {
  border-color: var(--violet);
  box-shadow: 0 0 0 3px rgba(106, 95, 193, 0.3);
}

.token-box {
  margin-top: var(--s-2);
}

.token-actions {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  padding: var(--s-1) var(--s-2) 0;
}

.link {
  border: none;
  background: none;
  padding: 0;
  color: var(--ink-inverse-3);
  font-family: inherit;
  font-size: var(--t-micro);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
  cursor: pointer;
}

.link:hover {
  color: var(--ink-inverse);
}

.saved {
  color: var(--lime);
  font-size: var(--t-micro);
  letter-spacing: var(--track-micro);
  text-transform: uppercase;
}

/* ---------- 内容区 ---------- */
.main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.need-token {
  padding: var(--s-2) var(--s-7);
  border-bottom: 1px solid var(--bad-line);
  background: var(--bad-wash);
  color: #a02a40;
  font-size: var(--t-xs);
}

.view {
  flex: 1;
  padding: var(--s-6) var(--s-7) var(--s-8);
}

@media (max-width: 1100px) {
  .nav {
    width: 200px;
  }
  .view {
    padding: var(--s-5) var(--s-5) var(--s-7);
  }
}
</style>
