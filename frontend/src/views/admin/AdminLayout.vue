<template>
  <div class="admin-layout">
    <aside class="sidebar">
      <div class="brand">
        <span class="brand-mark">DN</span>
        <div class="brand-text">
          <b>死亡笔记</b>
          <em>控制台</em>
        </div>
      </div>

      <nav class="sidebar-nav">
        <router-link
          v-for="item in navItems"
          :key="item.to"
          :to="item.to"
          class="nav-item"
          :class="{ 'router-link-active': isActive(item) }"
          exact-active-class="router-link-exact-active"
        >
          <span class="nav-icon">{{ item.icon }}</span>
          <span class="nav-label">{{ item.label }}</span>
        </router-link>
      </nav>

      <div class="side-foot">
        <!-- Token 从 topbar 收进来：它是一次性配置，不该常年占着首屏 -->
        <button class="token-btn" :class="{ ok: !!token }" @click="showToken = !showToken">
          <span class="dot"></span>
          {{ token ? '已连接' : '未配置 Token' }}
        </button>

        <div v-if="showToken" class="token-panel">
          <label>Admin Token</label>
          <div class="token-row">
            <input
              :type="reveal ? 'text' : 'password'"
              v-model="token"
              placeholder="粘贴 admin token"
              @change="saveToken"
              @keyup.enter="saveToken"
            />
            <button class="mini" @click="reveal = !reveal">{{ reveal ? '隐藏' : '显示' }}</button>
          </div>
          <p class="tip">
            保存在浏览器本地，不会上传。填完按回车或失焦即生效。
            <span v-if="saved" class="saved">已保存</span>
          </p>
        </div>
      </div>
    </aside>

    <main class="main-content">
      <div v-if="!token" class="warn-bar">
        还没有配置 Admin Token，下面所有请求都会 401。点左下角「未配置 Token」填写。
      </div>
      <div class="content-area">
        <router-view />
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { useI18nStore } from '@/stores/i18n'
import { setAdminToken, getAdminToken } from '@/api/admin'
import '@/styles/admin-tokens.css'
import '@/assets/admin.css'

const route = useRoute()
const token = ref(getAdminToken())
const reveal = ref(false)
const showToken = ref(false)
const saved = ref(false)

const navItems = [
  { to: '/admin', label: '概览', icon: '◱', match: ['admin', 'admin-overview'] },
  { to: '/admin/players', label: '玩家', icon: '◉', match: ['admin-players'] },
  { to: '/admin/data', label: '数据', icon: '▤', match: ['admin-data'] },
  { to: '/admin/roster', label: '名册', icon: '☰', match: ['admin-roster'] },
  { to: '/admin/scheduled', label: '定时', icon: '◷', match: ['admin-scheduled'] },
  { to: '/admin/tasks', label: '任务', icon: '≡', match: ['admin-tasks'] },
  { to: '/admin/api', label: 'API', icon: '⇄', match: ['admin-api'] },
  { to: '/admin/logs', label: '日志', icon: '▦', match: ['admin-logs'] },
]

function isActive(item: { to: string; match: string[] }) {
  // 概览是 /admin 本身，用精确匹配；其余按路由名
  if (item.to === '/admin') return route.path === '/admin' || route.path === '/admin/'
  return item.match.includes(route.name as string)
}

function saveToken() {
  setAdminToken(token.value.trim())
  saved.value = true
  setTimeout(() => (saved.value = false), 1800)
}

const i18nStore = useI18nStore()

onMounted(() => {
  // 地图 / 模式 / 武器的中文名都在这份字典里，管理端也要加载
  void i18nStore.load()
  const t = getAdminToken()
  if (t) token.value = t
  // 没配 token 时直接把面板打开，省得用户找不到
  if (!t) showToken.value = true
})
</script>

<style scoped>
.admin-layout {
  display: flex;
  min-height: 100vh;
  background: #f7f8fa;
}

/* ---------- 侧边栏 ---------- */
.sidebar {
  width: 196px;
  flex: none;
  background: #111827;
  display: flex;
  flex-direction: column;
  position: sticky;
  top: 0;
  height: 100vh;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 18px 16px 16px;
}
.brand-mark {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: 7px;
  background: linear-gradient(135deg, #3b82f6, #1d4ed8);
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.5px;
}
.brand-text {
  display: flex;
  flex-direction: column;
  line-height: 1.25;
}
.brand-text b {
  font-size: 13.5px;
  color: #f9fafb;
  font-weight: 600;
}
.brand-text em {
  font-style: normal;
  font-size: 11px;
  color: #6b7280;
}

.sidebar-nav {
  flex: 1;
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 10px;
  border-radius: 7px;
  color: #9ca3af;
  text-decoration: none;
  font-size: 13.5px;
  transition: all 0.15s;
}
.nav-item:hover {
  background: #1f2937;
  color: #e5e7eb;
}
.nav-item.router-link-active {
  background: #1f2937;
  color: #f9fafb;
  font-weight: 500;
}
.nav-icon {
  width: 14px;
  text-align: center;
  font-size: 12px;
  opacity: 0.7;
}
.nav-item.router-link-active .nav-icon {
  opacity: 1;
  color: #60a5fa;
}

/* ---------- Token ---------- */
.side-foot {
  padding: 10px;
  border-top: 1px solid #1f2937;
  position: relative;
}
.token-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  background: transparent;
  border: 1px solid #1f2937;
  border-radius: 7px;
  color: #9ca3af;
  font-size: 12px;
  padding: 7px 9px;
  cursor: pointer;
  transition: all 0.15s;
}
.token-btn:hover {
  border-color: #374151;
  color: #e5e7eb;
}
.token-btn .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #b91c1c;
  box-shadow: 0 0 5px rgba(185, 28, 28, 0.6);
}
.token-btn.ok .dot {
  background: #10b981;
  box-shadow: 0 0 5px rgba(16, 185, 129, 0.6);
}
.token-panel {
  position: absolute;
  bottom: calc(100% - 4px);
  left: 10px;
  right: 10px;
  background: #1f2937;
  border: 1px solid #374151;
  border-radius: 8px;
  padding: 10px;
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.4);
}
.token-panel label {
  display: block;
  font-size: 11px;
  color: #9ca3af;
  margin-bottom: 6px;
}
.token-row {
  display: flex;
  gap: 5px;
}
.token-panel input {
  flex: 1;
  min-width: 0;
  background: #111827;
  border: 1px solid #374151;
  border-radius: 6px;
  color: #f3f4f6;
  font-size: 12px;
  padding: 5px 8px;
  outline: none;
}
.token-panel input:focus {
  border-color: #3b82f6;
}
.token-panel .mini {
  background: #374151;
  border: none;
  border-radius: 6px;
  color: #d1d5db;
  font-size: 11px;
  padding: 0 8px;
  cursor: pointer;
}
.token-panel .tip {
  margin: 7px 0 0;
  font-size: 10.5px;
  line-height: 1.6;
  color: #6b7280;
}
.token-panel .saved {
  color: #34d399;
  margin-left: 4px;
}

/* ---------- 主区 ---------- */
.main-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.warn-bar {
  padding: 9px 28px;
  background: #fffbeb;
  border-bottom: 1px solid #fde68a;
  color: #92400e;
  font-size: 12.5px;
}
.content-area {
  flex: 1;
  padding: 22px 28px 40px;
  max-width: 1180px;
  width: 100%;
}

@media (max-width: 720px) {
  .sidebar {
    width: 60px;
  }
  .brand-text,
  .nav-label,
  .token-btn {
    display: none;
  }
  .nav-item {
    justify-content: center;
  }
  .content-area {
    padding: 16px 14px 32px;
  }
}
</style>
