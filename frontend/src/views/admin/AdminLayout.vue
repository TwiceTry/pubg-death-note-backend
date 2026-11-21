<script setup lang="ts">
/**
 * 管理端外壳。
 *
 * ## 设计取舍
 *
 * **① 浅色侧边栏，不是深色**
 *
 * 旧版侧边栏是 `#111827`（近黑），和白色内容区形成硬切。
 * 那套深色还带来一整组额外配色（`--adm-side-*` 四个变量），每个都要维护。
 *
 * 现在侧边栏和内容区同底色，靠一条 1px 右边框分隔 —— 苹果备忘录、
 * Linear 的侧边栏都是这样：**它是页面的一部分，不是另一个区域**。
 *
 * **② 不用图标**
 *
 * 旧版用 Unicode 符号（◱ ◉ ▤ ☰ ◷ ≡ ⇄ ▦）当图标。问题是：
 *   · 不同字体下粗细和基线都不同，看起来像拼凑的
 *   · 无法统一尺寸和对齐
 *   · 8 个符号里有一半表意不清（◱ 是概览？▤ 是数据？）
 *
 * 与其画 8 个 SVG（每个都要维护），不如不用图标 —— 导航项都是两字词，
 * 文字本身就是最好的图标。侧边栏因此也更窄（208px vs 220px）。
 *
 * **③ 导航分组**
 *
 * 8 项平铺会让「每天用的」和「偶尔查的」混在一起。分成两组：
 *   主流程（概览 / 玩家 / 任务）
 *   工具（数据 / 名册 / 定时 / API / 日志）
 */
import { ref, computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { useI18nStore } from '@/stores/i18n'
import { setAdminToken, getAdminToken } from '@/api/admin'
import '@/styles/admin-tokens.css'
import '@/styles/admin-base.css'

const route = useRoute()

const token = ref(getAdminToken())
const reveal = ref(false)
const showToken = ref(false)
const saved = ref(false)

const groups = [
  {
    label: '',
    items: [
      { to: '/admin', label: '概览', name: 'admin' },
      { to: '/admin/players', label: '玩家', name: 'admin-players' },
      { to: '/admin/tasks', label: '任务', name: 'admin-tasks' },
    ],
  },
  {
    label: '工具',
    items: [
      { to: '/admin/data', label: '数据', name: 'admin-data' },
      { to: '/admin/roster', label: '名册', name: 'admin-roster' },
      { to: '/admin/scheduled', label: '定时', name: 'admin-scheduled' },
      { to: '/admin/api', label: 'API', name: 'admin-api' },
      { to: '/admin/logs', label: '日志', name: 'admin-logs' },
    ],
  },
]

/** 概览是 /admin 本身，用路径精确匹配；其余按路由名 */
const activeName = computed(() => {
  if (route.path === '/admin' || route.path === '/admin/') return 'admin'
  return route.name as string
})

function saveToken() {
  setAdminToken(token.value.trim())
  saved.value = true
  setTimeout(() => (saved.value = false), 1600)
}

const i18nStore = useI18nStore()

onMounted(() => {
  void i18nStore.load()
  const t = getAdminToken()
  if (t) token.value = t
  if (!t) showToken.value = true
})
</script>

<template>
  <div class="admin">
    <aside class="nav">
      <div class="brand">PUBG 死亡笔记</div>

      <nav>
        <div v-for="(g, gi) in groups" :key="gi" class="nav-group">
          <div v-if="g.label" class="group-label">{{ g.label }}</div>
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
        <button class="conn" :class="{ ok: !!token }" @click="showToken = !showToken">
          <span class="dot" aria-hidden="true" />
          {{ token ? '已连接' : '未连接' }}
        </button>

        <div v-if="showToken" class="token-box">
          <input
            v-model="token"
            :type="reveal ? 'text' : 'password'"
            placeholder="Admin Token"
            aria-label="Admin Token"
            @change="saveToken"
            @keyup.enter="saveToken"
          />
          <button class="link" @click="reveal = !reveal">
            {{ reveal ? '隐藏' : '显示' }}
          </button>
          <span v-if="saved" class="saved">已保存</span>
        </div>
      </div>
    </aside>

    <main class="main">
      <div v-if="!token" class="need-token">
        未配置 Token，请求会返回 401。在左下角填写。
      </div>
      <div class="view">
        <router-view />
      </div>
    </main>
  </div>
</template>

<style scoped>
.admin {
  display: flex;
  min-height: 100vh;
  background: var(--bg);
}

/* ---------- 侧边栏：与内容区同色，靠右边框分隔 ---------- */
.nav {
  position: sticky;
  top: 0;
  display: flex;
  flex-direction: column;
  width: var(--nav-w);
  height: 100vh;
  padding: var(--s-4) var(--s-3);
  border-right: 1px solid var(--line);
  background: var(--bg);
  flex: none;
}

.brand {
  padding: 0 var(--s-2) var(--s-5);
  font-size: var(--t-xs);
  font-weight: var(--w-medium);
  color: var(--text-3);
  letter-spacing: 0.02em;
}

nav {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: var(--s-5);
}

.nav-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.group-label {
  padding: 0 var(--s-2) var(--s-2);
  font-size: 11px;
  color: var(--text-3);
  letter-spacing: 0.04em;
}

/* 导航项：只有 hover 底色和 active 的深色文字，没有竖条、没有图标 */
.nav-item {
  display: flex;
  align-items: center;
  height: 30px;
  padding: 0 var(--s-2);
  border-radius: var(--r);
  color: var(--text-2);
  font-size: var(--t-sm);
  transition:
    background var(--ease),
    color var(--ease);
}

.nav-item:hover {
  background: var(--bg-hover);
  color: var(--text);
}

.nav-item.on {
  background: var(--bg-sunken);
  color: var(--text);
  font-weight: var(--w-medium);
}

/* ---------- 底部：连接状态 ---------- */
.foot {
  padding-top: var(--s-3);
  border-top: 1px solid var(--line);
}

.conn {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  width: 100%;
  height: 28px;
  padding: 0 var(--s-2);
  border: none;
  border-radius: var(--r);
  background: transparent;
  color: var(--text-3);
  font-family: inherit;
  font-size: var(--t-xs);
  cursor: pointer;
  transition: background var(--ease);
}

.conn:hover {
  background: var(--bg-hover);
}

.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--line-strong);
}
.conn.ok .dot {
  background: var(--success);
}
.conn.ok {
  color: var(--text-2);
}

.token-box {
  display: flex;
  align-items: center;
  gap: var(--s-2);
  margin-top: var(--s-2);
  padding: 0 var(--s-2);
}

.token-box input {
  flex: 1;
  min-width: 0;
  height: var(--ctl-h-sm);
  padding: 0 var(--s-2);
  border: 1px solid var(--line-strong);
  border-radius: var(--r-sm);
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: var(--t-xs);
}

.link {
  flex: none;
  border: none;
  background: none;
  color: var(--text-2);
  font-family: inherit;
  font-size: var(--t-xs);
  cursor: pointer;
  padding: 0;
}
.link:hover {
  color: var(--text);
}

.saved {
  flex: none;
  color: var(--success);
  font-size: 11px;
}

/* ---------- 内容区 ---------- */
.main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.need-token {
  padding: var(--s-2) var(--s-6);
  border-bottom: 1px solid #f0c9c9;
  background: var(--danger-bg);
  color: #991b1b;
  font-size: var(--t-xs);
}

.view {
  flex: 1;
  padding: var(--s-6) var(--s-6) var(--s-7);
}
</style>
