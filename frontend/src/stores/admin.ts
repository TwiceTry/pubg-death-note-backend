import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { Task, DeathNoteRecord } from '@/api/types'
import { fetchTaskList, fetchDeathNoteList } from '@/api/admin'

export const useAdminStore = defineStore('admin', () => {
  const tasks = ref<Task[]>([])
  const taskTotal = ref(0)
  const taskPage = ref(1)
  const taskTotalPages = ref(0)
  const deathNoteRecords = ref<DeathNoteRecord[]>([])
  const loading = ref(false)
  const error = ref('')

  /** 各状态的条数，供页签显示数字 */
  const taskCounts = ref<Record<string, number>>({})

  /** 请求序号：切页/筛选 + 5s 轮询可能并发，只让最后一次响应落地（审计 A2） */
  let taskSeq = 0
  let deathNoteSeq = 0

  async function loadTasks(
    page = 1,
    limit = 30,
    status = 'all',
    types?: string[],
    includeArchived = false,
    trigger?: string,
    configId?: string,
  ) {
    const my = ++taskSeq
    loading.value = true
    error.value = ''
    try {
      const data = await fetchTaskList(
        page,
        limit,
        status,
        types,
        includeArchived,
        trigger,
        configId,
      )
      // 过期响应（更新的一次请求已发出）→ 丢弃，不改列表/loading
      if (my !== taskSeq) return
      if (data.success) {
        tasks.value = data.items
        taskTotal.value = data.total
        taskPage.value = data.page
        taskTotalPages.value = data.totalPages
        if (data.counts) taskCounts.value = data.counts
      }
    } catch (e: any) {
      if (my !== taskSeq) return
      error.value = e.message
    } finally {
      if (my === taskSeq) loading.value = false
    }
  }

  async function loadDeathNoteRecords() {
    const my = ++deathNoteSeq
    error.value = ''
    try {
      const data = await fetchDeathNoteList()
      if (my !== deathNoteSeq) return
      if (data.success) {
        deathNoteRecords.value = data.items
      }
    } catch (e: any) {
      if (my !== deathNoteSeq) return
      error.value = e.message
    }
  }

  return {
    tasks,
    taskTotal,
    taskPage,
    taskTotalPages,
    deathNoteRecords,
    loading,
    error,
    loadTasks,
    taskCounts,
    loadDeathNoteRecords,
  }
})
