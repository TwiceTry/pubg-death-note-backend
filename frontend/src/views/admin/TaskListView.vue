<template>
  <div class="tab-panel active">
    <div class="card">
      <div class="card-header">
        <h3>任务列表</h3>
        <button class="btn btn-primary" @click="store.loadTasks(store.taskPage)">刷新</button>
      </div>
      <div class="card-body">
        <div class="task-list">
          <div class="empty-state" v-if="store.tasks.length === 0">暂无任务记录</div>
          <div class="task-item" v-for="task in store.tasks" :key="task.id">
            <div class="task-info">
              <div class="task-type">{{ formatTaskType(task.type) }}</div>
              <div class="task-time">创建时间: {{ formatDateTime(task.createdAt) }} | 进度: {{ task.progress }}%</div>
            </div>
            <span class="task-status" :class="task.status">{{ task.status }}</span>
          </div>

          <div class="pagination" v-if="store.taskTotalPages > 1">
            <button class="btn btn-secondary" :disabled="store.taskPage <= 1" @click="changePage(-1)">上一页</button>
            <span class="page-info">{{ store.taskPage }} / {{ store.taskTotalPages }} (共 {{ store.taskTotal }} 条)</span>
            <button class="btn btn-secondary" :disabled="store.taskPage >= store.taskTotalPages" @click="changePage(1)">下一页</button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted } from 'vue'
import { useAdminStore } from '@/stores/admin'
import { useFormat } from '@/composables/useFormat'

const store = useAdminStore()
const { formatTaskType, formatDateTime } = useFormat()

function changePage(delta: number) {
  store.loadTasks(store.taskPage + delta)
}

onMounted(() => {
  store.loadTasks()
})
</script>
