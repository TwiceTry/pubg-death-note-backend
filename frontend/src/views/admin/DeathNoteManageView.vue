<template>
  <div class="tab-panel active">
    <!-- 生成/更新 -->
    <div class="card">
      <div class="card-header">
        <h3>生成/更新死亡笔记</h3>
      </div>
      <div class="card-body">
        <div class="form-group">
          <label>玩家昵称</label>
          <input type="text" v-model="nickname" placeholder="输入 PUBG 昵称">
        </div>
        <button class="btn btn-primary" :disabled="polling.running.value" @click="doGenerate">初次生成</button>
        <button class="btn btn-success" :disabled="polling.running.value" @click="doIncremental">增量更新</button>
        <button class="btn btn-danger" :disabled="polling.running.value" @click="doForce">强制重新生成</button>
        <ProgressBar :percent="polling.progress.value" :visible="polling.running.value" />
        <div class="result-box" :class="resultClass" v-if="message">{{ message }}</div>
      </div>
    </div>

    <!-- 已生成列表 -->
    <div class="card">
      <div class="card-header">
        <h3>已生成死亡笔记列表</h3>
        <button class="btn btn-primary" @click="store.loadDeathNoteRecords()">刷新</button>
      </div>
      <div class="card-body">
        <div class="empty-state" v-if="store.deathNoteRecords.length === 0">暂无死亡笔记记录</div>
        <table class="death-note-table" v-else>
          <thead>
            <tr>
              <th>昵称</th>
              <th>生成状态</th>
              <th>最近任务</th>
              <th>进度</th>
              <th>每日增量</th>
              <th>首次请求时间</th>
              <th>上次更新时间</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="record in store.deathNoteRecords" :key="record.nickname">
              <td class="nickname-cell">
                <a :href="'/n/' + encodeURIComponent(record.nickname)" target="_blank" class="nickname-link">
                  {{ record.nickname }}
                </a>
              </td>
              <td>
                <span class="status-badge" :class="record.isGenerated ? 'completed' : 'pending'">
                  {{ record.isGenerated ? '已生成' : '生成中' }}
                </span>
              </td>
              <td>{{ formatTaskType(record.latestTaskType) }}</td>
              <td>
                <div class="mini-progress">
                  <div class="mini-progress-bar" :style="{ width: record.latestTaskProgress + '%' }"></div>
                  <span>{{ record.latestTaskProgress }}%</span>
                </div>
              </td>
              <td>
                <span class="incremental-badge" :class="record.dailyIncrementalEnabled ? 'enabled' : 'disabled'">
                  {{ record.dailyIncrementalEnabled ? '启用' : '禁用' }}
                </span>
              </td>
              <td>{{ formatDateTime(record.firstRequestTime) }}</td>
              <td>{{ record.lastUpdateTime ? formatDateTime(record.lastUpdateTime) : '-' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useAdminStore } from '@/stores/admin'
import { useTaskPolling } from '@/composables/useTaskPolling'
import { useFormat } from '@/composables/useFormat'
import ProgressBar from '@/components/ProgressBar.vue'

const store = useAdminStore()
const polling = useTaskPolling()
const { formatTaskType, formatDateTime } = useFormat()

const nickname = ref('')

const message = computed(() => {
  if (polling.error.value) return polling.error.value
  if (polling.result.value) return polling.result.value
  if (polling.running.value) return '任务已创建，正在处理...'
  return ''
})

const resultClass = computed(() => {
  if (polling.error.value) return 'error'
  if (polling.result.value) return 'success'
  return 'info'
})

function validateNickname(): boolean {
  if (!nickname.value.trim()) {
    polling.error.value = '请输入玩家昵称'
    return false
  }
  return true
}

async function doGenerate() {
  if (!validateNickname()) return
  try {
    await store.doGenerateDeathNote(nickname.value.trim())
    polling.start(store.activeTaskId!)
  } catch (e: any) {
    polling.error.value = e.message
  }
}

async function doIncremental() {
  if (!validateNickname()) return
  try {
    await store.doIncrementalUpdate(nickname.value.trim())
    polling.start(store.activeTaskId!)
  } catch (e: any) {
    polling.error.value = e.message
  }
}

async function doForce() {
  if (!validateNickname()) return
  if (!confirm('确定要强制重新生成吗？这将清除已有进度重新开始。')) return
  try {
    await store.doForceGenerate(nickname.value.trim())
    polling.start(store.activeTaskId!)
  } catch (e: any) {
    polling.error.value = e.message
  }
}

onMounted(() => {
  store.loadDeathNoteRecords()
})
</script>
