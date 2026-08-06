<template>
  <div class="tab-panel active">
    <!-- 同步本地数据 -->
    <div class="card">
      <div class="card-header">
        <h3>同步本地比赛数据</h3>
      </div>
      <div class="card-body">
        <p class="desc">从 game-data 目录读取本地比赛数据，同步到数据库（Match、UserMatch、KillEvent）</p>
        <button class="btn btn-primary" :disabled="syncPolling.running.value" @click="doSync">开始同步</button>
        <ProgressBar :percent="syncPolling.progress.value" :visible="syncPolling.running.value" />
        <div class="result-box" :class="syncResultClass" v-if="syncMessage">{{ syncMessage }}</div>
      </div>
    </div>

    <!-- 重解析 -->
    <div class="card">
      <div class="card-header">
        <h3>重解析比赛遥测数据</h3>
      </div>
      <div class="card-body">
        <div class="form-group">
          <label>Match ID</label>
          <input type="text" v-model="matchId" placeholder="输入 Match ID">
        </div>
        <button class="btn btn-primary" :disabled="reparsePolling.running.value" @click="doReparseMatch">重解析单场</button>
        <button class="btn btn-secondary" :disabled="reparsePolling.running.value" @click="doReparseAll">重解析全部</button>
        <ProgressBar :percent="reparsePolling.progress.value" :visible="reparsePolling.running.value" />
        <div class="result-box" :class="reparseResultClass" v-if="reparseMessage">{{ reparseMessage }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useAdminStore } from '@/stores/admin'
import { useTaskPolling } from '@/composables/useTaskPolling'
import ProgressBar from '@/components/ProgressBar.vue'

const store = useAdminStore()
const syncPolling = useTaskPolling()
const reparsePolling = useTaskPolling()

const matchId = ref('')

const syncMessage = computed(() => {
  if (syncPolling.error.value) return syncPolling.error.value
  if (syncPolling.result.value) return syncPolling.result.value
  if (syncPolling.running.value) return '任务已创建，正在同步...'
  return ''
})

const syncResultClass = computed(() => {
  if (syncPolling.error.value) return 'error'
  if (syncPolling.result.value) return 'success'
  return 'info'
})

const reparseMessage = computed(() => {
  if (reparsePolling.error.value) return reparsePolling.error.value
  if (reparsePolling.result.value) return reparsePolling.result.value
  if (reparsePolling.running.value) return '任务已创建，正在处理...'
  return ''
})

const reparseResultClass = computed(() => {
  if (reparsePolling.error.value) return 'error'
  if (reparsePolling.result.value) return 'success'
  return 'info'
})

async function doSync() {
  try {
    await store.doSyncLocalMatches()
    syncPolling.start(store.activeTaskId!)
  } catch (e: any) {
    syncPolling.error.value = e.message
  }
}

async function doReparseMatch() {
  if (!matchId.value.trim()) {
    reparsePolling.error.value = '请输入 Match ID'
    return
  }
  try {
    await store.doReparseMatch(matchId.value.trim())
    reparsePolling.start(store.activeTaskId!)
  } catch (e: any) {
    reparsePolling.error.value = e.message
  }
}

async function doReparseAll() {
  try {
    await store.doReparseAll()
    reparsePolling.start(store.activeTaskId!)
  } catch (e: any) {
    reparsePolling.error.value = e.message
  }
}
</script>
