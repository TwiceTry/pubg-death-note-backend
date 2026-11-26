<template>
  <div class="container">
    <!-- 顶部栏：品牌 + 常驻操作（换人 / 分享） -->
    <header class="site-head">
      <h1>PUBG DEATH NOTE</h1>
      <div class="head-sub" v-if="store.pageNickname">
        <span class="subtitle"><span>{{ store.pageNickname }}</span> 的死亡笔记</span>
        <AppButton
          v-if="store.shareLink"
          variant="ghost"
          size="sm"
          title="复制专属链接"
          @click="copyShareLink"
        >
          分享专属链接
        </AppButton>
      </div>
    </header>

    <ToastContainer />

    <!--
      内置两个 tab（死亡笔记 / 对手查询）+ 插件声明的 tab（插到中间）。
      插件 tab 的元信息来自 GET /api/v1/plugins/client-tabs。
    -->
    <div class="tabs">
      <button
        v-for="t in tabs"
        :key="t.key"
        class="tab"
        :class="{ active: currentTab === t.key }"
        @click="switchTab(t.key)"
      >
        {{ t.label }}
      </button>
    </div>

    <router-view :nickname="routeNickname" @query-done="onQueryDone" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useDeathNoteStore } from '@/stores/death-note'
import { useI18nStore } from '@/stores/i18n'
import { useToast } from '@/composables/useToast'
import ToastContainer from '@/components/ToastContainer.vue'
import AppButton from '@/components/ui/AppButton.vue'

const route = useRoute()
const router = useRouter()
const store = useDeathNoteStore()
const i18nStore = useI18nStore()
const toast = useToast()

const currentTab = ref('deathnote')

const routeNickname = computed(() => {
  return (route.params.nickname as string) || ''
})

interface TabItem {
  key: string
  label: string
}

/** 内置 tab —— 它们不是插件，固定在两端 */
const TAB_DEATHNOTE: TabItem = { key: 'deathnote', label: '死亡笔记' }
const TAB_VICTIM: TabItem = { key: 'victim', label: '对手查询' }

/**
 * 插件 tab 的 `key → 路由名`。
 *
 * **这是插件化在客户端的边界**：插件能声明「我有一个叫『狙击分析』的 tab」，
 * 但没法跨进程给前端塞 Vue 组件 —— 组件映射必须手写。
 *
 * 没写映射的 key 会被跳过（宁可少一个 tab，也不要让用户点进去 404）。
 */
const PLUGIN_ROUTES: Record<string, string> = {
  sniping: 'sniping',
}

/** 从接口拿到的插件 tab（已按 order 排好） */
const pluginTabs = ref<TabItem[]>([])

const tabs = computed<TabItem[]>(() => [
  TAB_DEATHNOTE,
  ...pluginTabs.value,
  TAB_VICTIM,
])

function switchTab(key: string) {
  currentTab.value = key
  const routeName = PLUGIN_ROUTES[key] ?? key
  router.replace({ name: routeName, params: { nickname: routeNickname.value } })
}

/**
 * 拉插件 tab 列表。
 *
 * 失败就只显示两个内置 tab —— 用户端不该因为「插件元信息拉不到」整页白掉。
 */
async function loadPluginTabs() {
  try {
    const res = await fetch(`${window.location.origin}/api/v1/plugins/client-tabs`)
    const body = await res.json()
    const list: Array<{ key: string; label: string }> = body?.data?.tabs ?? []
    pluginTabs.value = list
      .filter((t) => PLUGIN_ROUTES[t.key])
      .map((t) => ({ key: t.key, label: t.label }))
  } catch {
    pluginTabs.value = []
  }
}

function onQueryDone(nickname: string) {
  if (routeNickname.value !== nickname) {
    router.replace({ name: 'deathnote', params: { nickname } })
  }
}

function copyShareLink() {
  if (navigator.clipboard) {
    navigator.clipboard.writeText(store.shareLink).then(() => toast.success('链接已复制'))
  }
}

onMounted(async () => {
  void loadPluginTabs()
  await i18nStore.load()

  if (routeNickname.value) {
    store.pageNickname = routeNickname.value
    await store.loadAvailableDates(routeNickname.value)
  }
})

watch(
  () => route.name,
  (name) => {
    const n = String(name ?? '')
    // 插件的子路由（sniping-suspect / sniping-matches）归到父 tab。
    // 用前缀匹配而不是逐个列名字 —— 插件加子路由时不用改这里。
    const hit = pluginTabs.value.find(
      (t) => n === t.key || n.startsWith(t.key + '-'),
    )
    if (hit) currentTab.value = hit.key
    else currentTab.value = n === 'victim' ? 'victim' : 'deathnote'
  },
  { immediate: true },
)
</script>

<style scoped>
.site-head {
  text-align: center;
  margin-bottom: var(--sp-3);
}
/* 标题与副标题贴紧，操作按钮与副标题同行 */
.site-head h1 {
  margin-bottom: 2px;
}
.head-sub {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
}
.head-sub .subtitle {
  margin-bottom: 0;
}
.head-actions {
  display: flex;
  justify-content: center;
  gap: var(--sp-2);
  margin-top: var(--sp-2);
}
.site-head .subtitle {
  margin-bottom: var(--sp-1);
}
.hbtn {
  background: transparent;
  border: 1px solid var(--c-line-2);
  color: var(--c-text-2);
  border-radius: var(--r-sm);
  padding: var(--sp-1) 10px;
  font-size: var(--fs-sm);
  cursor: pointer;
  transition: all 0.15s;
  white-space: nowrap;
}
.hbtn:hover {
  border-color: var(--c-line-3);
  color: var(--c-text-1);
}
.hbtn.primary {
  border-color: var(--c-link);
  color: var(--c-link);
}
.hbtn.primary:hover {
  background: rgba(106, 176, 255, 0.12);
}


@media (max-width: 560px) {
  .site-head h1 {
    font-size: 1.5em;
  }
}
</style>
