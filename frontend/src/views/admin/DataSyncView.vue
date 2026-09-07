<template>
  <div class="tab-panel active">
    <!-- 同步本地数据 -->
    <div class="card">
      <div class="card-header">
        <h3>同步本地比赛数据</h3>
      </div>
      <div class="card-body">
        <p class="desc">从 game-data 目录读取本地比赛数据，同步到数据库（Match、UserMatch、KillEvent）</p>
        <button class="btn btn-primary" :disabled="syncRunning" @click="doSync">开始同步</button>
        <ProgressBar :percent="syncProgress" :visible="syncRunning" />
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
        <button class="btn btn-primary" :disabled="reparseRunning" @click="doReparseMatch">重解析单场</button>
        <button class="btn btn-secondary" :disabled="reparseRunning" @click="doReparseAll">重解析全部</button>
        <ProgressBar :percent="reparseProgress" :visible="reparseRunning" />
        <div class="result-box" :class="reparseResultClass" v-if="reparseMessage">{{ reparseMessage }}</div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed } from 'vue'
import { useTaskPolling } from '@/composables/useTaskPolling'
import { syncLocalMatches, reparseMatch, reparseAll } from '@/api/admin'
import ProgressBar from '@/components/ProgressBar.vue'

const {
  progress: syncProgress,
  running: syncRunning,
  result: syncResult,
  error: syncError,
  start: syncStart,
} = useTaskPolling()

const {
  progress: reparseProgress,
  running: reparseRunning,
  result: reparseResult,
  error: reparseError,
  start: reparseStart,
} = useTaskPolling()

const matchId = ref('')

const syncMessage = computed(() => {
  if (syncError.value) return syncError.value
  if (syncResult.value) return syncResult.value
  if (syncRunning.value) return '任务已创建，正在同步...'
  return ''
})

const syncResultClass = computed(() => {
  if (syncError.value) return 'error'
  if (syncResult.value) return 'success'
  return 'info'
})

const reparseMessage = computed(() => {
  if (reparseError.value) return reparseError.value
  if (reparseResult.value) return reparseResult.value
  if (reparseRunning.value) return '任务已创建，正在处理...'
  return ''
})

const reparseResultClass = computed(() => {
  if (reparseError.value) return 'error'
  if (reparseResult.value) return 'success'
  return 'info'
})

async function doSync() {
  try {
    const data = await syncLocalMatches()
    if (!data.success) throw new Error(data.message || '创建任务失败')
    syncStart(data.taskId)
  } catch (e: any) {
    syncError.value = e.message
  }
}

async function doReparseMatch() {
  if (!matchId.value.trim()) {
    reparseError.value = '请输入 Match ID'
    return
  }
  try {
    const data = await reparseMatch(matchId.value.trim())
    if (!data.success) throw new Error('创建任务失败')
    reparseStart(data.taskId)
  } catch (e: any) {
    reparseError.value = e.message
  }
}

async function doReparseAll() {
  try {
    const data = await reparseAll()
    if (!data.success) throw new Error('创建任务失败')
    reparseStart(data.taskId)
  } catch (e: any) {
    reparseError.value = e.message
  }
}
</script>
