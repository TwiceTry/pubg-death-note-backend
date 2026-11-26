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

  async function loadTasks(
    page = 1,
    limit = 30,
    status = 'all',
    types?: string[],
    includeArchived = false,
  ) {
    loading.value = true
    error.value = ''
    try {
      const data = await fetchTaskList(page, limit, status, types, includeArchived)
      if (data.success) {
        tasks.value = data.items
        taskTotal.value = data.total
        taskPage.value = data.page
        taskTotalPages.value = data.totalPages
        if (data.counts) taskCounts.value = data.counts
      }
    } catch (e: any) {
      error.value = e.message
    } finally {
      loading.value = false
    }
  }

  async function loadDeathNoteRecords() {
    try {
      const data = await fetchDeathNoteList()
      if (data.success) {
        deathNoteRecords.value = data.items
      }
    } catch (e: any) {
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
