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

    <div class="tabs">
      <button
        class="tab"
        :class="{ active: currentTab === 'deathnote' }"
        @click="switchTab('deathnote')"
      >
        死亡笔记
      </button>
      <button
        class="tab"
        :class="{ active: currentTab === 'sniping' }"
        @click="switchTab('sniping')"
      >
        狙击分析
      </button>
      <button
        class="tab"
        :class="{ active: currentTab === 'victim' }"
        @click="switchTab('victim')"
      >
        对手查询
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

const TAB_ROUTE: Record<string, string> = {
  deathnote: 'deathnote',
  sniping: 'sniping',
  victim: 'victim',
}

function switchTab(tab: string) {
  currentTab.value = tab
  router.replace({ name: TAB_ROUTE[tab] || 'deathnote', params: { nickname: routeNickname.value } })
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
  await i18nStore.load()

  if (routeNickname.value) {
    store.pageNickname = routeNickname.value
    await store.loadAvailableDates(routeNickname.value)
  }
})

watch(
  () => route.name,
  (name) => {
    if (name === 'victim') currentTab.value = 'victim'
    else if (name === 'sniping' || name === 'sniping-suspect' || name === 'sniping-matches')
      currentTab.value = 'sniping'
    else currentTab.value = 'deathnote'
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
