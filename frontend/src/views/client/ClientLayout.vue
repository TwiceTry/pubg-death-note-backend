<template>
  <div class="container">
    <h1>PUBG DEATH NOTE</h1>
    <div class="subtitle" v-if="store.pageNickname">
      <span>{{ store.pageNickname }}</span> 的死亡笔记
    </div>

    <div class="share-link" v-if="store.shareLink">
      <div class="share-link-text">专属链接（点击复制）</div>
      <div class="share-link-url" @click="copyShareLink">{{ store.shareLink }}</div>
    </div>

    <ToastContainer />

    <div class="tabs">
      <button class="tab" :class="{ active: currentTab === 'deathnote' }" @click="switchTab('deathnote')">死亡笔记</button>
      <button class="tab" :class="{ active: currentTab === 'sniping' }" @click="switchTab('sniping')">狙击分析</button>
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

const route = useRoute()
const router = useRouter()
const store = useDeathNoteStore()
const i18nStore = useI18nStore()
const toast = useToast()

const currentTab = ref('deathnote')

const routeNickname = computed(() => {
  return (route.params.nickname as string) || ''
})

function switchTab(tab: string) {
  currentTab.value = tab
  const name = tab === 'deathnote' ? 'deathnote' : 'sniping'
  router.replace({ name, params: { nickname: routeNickname.value } })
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

watch(() => route.name, (name) => {
  if (name === 'victim') currentTab.value = 'victim'
  else if (name === 'sniping' || name === 'sniping-suspect') currentTab.value = 'sniping'
  else currentTab.value = 'deathnote'
}, { immediate: true })
</script>
