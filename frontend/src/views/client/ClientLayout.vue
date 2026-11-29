<template>
  <div class="container">
    <!-- 顶部栏：品牌 + 常驻操作（换人 / 分享） -->
    <header class="site-head">
      <h1>PUBG DEATH NOTE</h1>
      <div class="head-sub" v-if="store.pageNickname">
        <span class="subtitle"
          ><span>{{ store.pageNickname }}</span> 的死亡笔记</span
        >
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
      内置一个 tab（死亡笔记）+ 插件声明的 tab。
      「交手记录」不是 tab —— 它是死亡笔记的子页，入口在笔记页内。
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
import { ref, computed, onMounted } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useDeathNoteStore } from '@/stores/death-note';
import { useI18nStore } from '@/stores/i18n';
import { useToast } from '@/composables/useToast';
import ToastContainer from '@/components/ToastContainer.vue';
import AppButton from '@/components/ui/AppButton.vue';
import { CLIENT_PLUGINS, PLUGIN_BY_KEY } from '@/plugins/registry';

const route = useRoute();
const router = useRouter();
const store = useDeathNoteStore();
const i18nStore = useI18nStore();
const toast = useToast();

/**
 * 当前 tab —— 从路由推导，而不是「上次点了谁」。
 *
 * 用 computed 而不是 ref + watch：直接访问 `/n/xxx/sniping`（分享链接、刷新、
 * 旧书签重定向）时，ref 的初始值会先渲染成「死亡笔记」，等 watch 触发才纠正
 * —— 那一帧是错的。computed 没有这个中间态。
 */
const currentTab = computed(() => {
  const name = route.name as string | undefined;
  if (!name) return 'deathnote';
  // 「交手记录」是死亡笔记的子页：路由不同，但高亮仍应是死亡笔记
  if (name === 'victim') return 'deathnote';
  const plugin = CLIENT_PLUGINS.find((p) => p.routeNames.includes(name));
  return plugin?.key ?? name;
});

const routeNickname = computed(() => {
  return (route.params.nickname as string) || '';
});

interface TabItem {
  key: string;
  label: string;
}

/** 内置 tab —— 它不是插件，固定在左端 */
const TAB_DEATHNOTE: TabItem = { key: 'deathnote', label: '死亡笔记' };

/** 从接口拿到的插件 tab（已按 order 排好） */
const pluginTabs = ref<TabItem[]>([]);

const tabs = computed<TabItem[]>(() => [TAB_DEATHNOTE, ...pluginTabs.value]);

function switchTab(key: string) {
  const routeName = PLUGIN_BY_KEY.get(key)?.entryName ?? key;
  router.replace({
    name: routeName,
    params: { nickname: routeNickname.value },
  });
}

/**
 * 拉插件 tab 列表。
 *
 * 失败就只显示两个内置 tab —— 用户端不该因为「插件元信息拉不到」整页白掉。
 */
async function loadPluginTabs() {
  try {
    const res = await fetch(
      `${window.location.origin}/api/v1/plugins/client-tabs`,
    );
    const body = await res.json();
    const list: Array<{ key: string; label: string }> = body?.data?.tabs ?? [];
    pluginTabs.value = list
      // 只保留前端注册了路由的 —— 后端声明了但前端没实现的，点了会 404
      .filter((t) => PLUGIN_BY_KEY.has(t.key))
      .map((t) => ({ key: t.key, label: t.label }));
  } catch {
    pluginTabs.value = [];
  }
}

function onQueryDone(nickname: string) {
  if (routeNickname.value !== nickname) {
    router.replace({ name: 'deathnote', params: { nickname } });
  }
}

function copyShareLink() {
  if (navigator.clipboard) {
    navigator.clipboard
      .writeText(store.shareLink)
      .then(() => toast.success('链接已复制'));
  }
}

onMounted(async () => {
  void loadPluginTabs();
  await i18nStore.load();

  if (routeNickname.value) {
    store.pageNickname = routeNickname.value;
    await store.loadAvailableDates(routeNickname.value);
  }
});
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

.tabs {
  display: flex;
  gap: 5px;
  margin-bottom: 15px;
  flex-wrap: wrap;
}

.tab {
  flex: 1;
  min-width: 120px;
  padding: 10px 15px;
  background: var(--c-surface-2);
  border: 1px solid var(--c-brand-border);
  color: var(--c-text-1);
  cursor: pointer;
  font-family: 'Roboto Condensed', sans-serif;
  font-size: var(--fs-body-sm);
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 1px;
  transition: all 0.3s;
  clip-path: polygon(10px 0, 100% 0, calc(100% - 10px) 100%, 0 100%);
}

.tab:hover {
  background: var(--c-brand-hover);
}

.tab.active {
  background: linear-gradient(
    135deg,
    var(--c-brand) 0%,
    var(--c-brand-strong) 100%
  );
  color: #000;
  border-color: var(--c-brand);
}

/*
 * `.panel` 不加作用域前缀（其他的同名类都加了，唯独这个不行）。
 *
 * 原因：`.panel` 和 `.panel.active` 是一对开关 ——
 * `.panel { display: none }` 隐藏，`.panel.active { display: block }` 显示。
 *
 * 只给前者加 `body[data-area='client']` 前缀会让特异性从 (0,1,0) 升到 (0,2,1)，
 * 反而压过 `.panel.active` 的 (0,2,0) —— 于是**两个 tab 的内容永远 display:none**。
 *
 * 管理端没有 `.panel` 这个类（它用 AdCard），所以不需要前缀。
 */
body[data-area='client'] .panel {
  display: none;
  background: rgba(20, 20, 20, 0.9);
  border: 1px solid var(--c-brand-hover);
  border-radius: 4px;
  padding: 20px;
}

body[data-area='client'] .panel.active {
  display: block;
}
</style>
