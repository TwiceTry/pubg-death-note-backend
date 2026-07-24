import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { Task, DeathNoteRecord } from '@/api/types'
import {
  fetchTaskList,
  fetchTaskStatus,
  syncLocalMatches,
  reparseMatch,
  reparseAll,
  generateDeathNote,
  incrementalUpdate,
  forceGenerate,
  fetchDeathNoteList,
} from '@/api/admin'

export const useAdminStore = defineStore('admin', () => {
  const tasks = ref<Task[]>([])
  const taskTotal = ref(0)
  const taskPage = ref(1)
  const taskTotalPages = ref(0)
  const deathNoteRecords = ref<DeathNoteRecord[]>([])
  const loading = ref(false)
  const error = ref('')

  // 任务轮询状态
  const activeTaskId = ref<string | null>(null)
  const taskProgress = ref(0)
  const taskRunning = ref(false)
  const taskResult = ref('')

  async function loadTasks(page = 1) {
    loading.value = true
    error.value = ''
    try {
      const data = await fetchTaskList(page)
      if (data.success) {
        tasks.value = data.tasks
        taskTotal.value = data.total
        taskPage.value = data.page
        taskTotalPages.value = data.totalPages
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
        deathNoteRecords.value = data.data
      }
    } catch (e: any) {
      error.value = e.message
    }
  }

  function pollTask(taskId: string, onSuccess?: (result: any) => void) {
    activeTaskId.value = taskId
    taskRunning.value = true
    taskProgress.value = 0
    taskResult.value = ''

    const interval = setInterval(async () => {
      try {
        const data = await fetchTaskStatus(taskId)
        if (!data.success || !data.task) {
          clearInterval(interval)
          taskRunning.value = false
          return
        }

        const task = data.task
        taskProgress.value = task.progress

        if (task.status === 'completed') {
          clearInterval(interval)
          taskRunning.value = false
          taskResult.value = formatTaskResult(task)
          if (onSuccess) onSuccess(task.result)
          loadTasks(taskPage.value)
        } else if (task.status === 'failed') {
          clearInterval(interval)
          taskRunning.value = false
          taskResult.value = '失败: ' + (task.result?.message || '未知错误')
        } else if (task.status === 'cancelled') {
          clearInterval(interval)
          taskRunning.value = false
          taskResult.value = '任务已取消'
        }
      } catch (e: any) {
        clearInterval(interval)
        taskRunning.value = false
        taskResult.value = '查询状态失败: ' + e.message
      }
    }, 1000)
  }

  function formatTaskResult(task: Task): string {
    const r = task.result || {}
    switch (task.type) {
      case 'sync_local_matches':
        return `同步完成！比赛数: ${r.totalMatches}, 新增: ${r.newMatches}, 更新: ${r.updatedMatches}`
      case 'death_note_generate':
      case 'death_note_force_generate':
      case 'death_note_resume':
        return `生成完成！用户: ${r.nickname}, 比赛数: ${r.totalMatches}, 处理: ${r.processedMatches}`
      case 'death_note_incremental_update':
        return `增量更新完成！用户: ${r.nickname}, API获取: ${r.totalMatches}, 处理: ${r.processedMatches}`
      default:
        return r.message || '完成'
    }
  }

  // 操作封装
  async function doSyncLocalMatches() {
    taskResult.value = ''
    const data = await syncLocalMatches()
    if (!data.success) throw new Error(data.message || '创建任务失败')
    pollTask(data.taskId)
  }

  async function doReparseMatch(matchId: string) {
    taskResult.value = ''
    const data = await reparseMatch(matchId)
    if (!data.success) throw new Error('创建任务失败')
    pollTask(data.taskId)
  }

  async function doReparseAll() {
    taskResult.value = ''
    const data = await reparseAll()
    if (!data.success) throw new Error('创建任务失败')
    pollTask(data.taskId)
  }

  async function doGenerateDeathNote(nickname: string) {
    taskResult.value = ''
    const data = await generateDeathNote(nickname)
    if (!data.success) throw new Error('创建任务失败')
    pollTask(data.taskId)
  }

  async function doIncrementalUpdate(nickname: string) {
    taskResult.value = ''
    const data = await incrementalUpdate(nickname)
    if (!data.success) throw new Error('创建任务失败')
    pollTask(data.taskId)
  }

  async function doForceGenerate(nickname: string) {
    taskResult.value = ''
    const data = await forceGenerate(nickname)
    if (!data.success) throw new Error('创建任务失败')
    pollTask(data.taskId)
  }

  return {
    tasks,
    taskTotal,
    taskPage,
    taskTotalPages,
    deathNoteRecords,
    loading,
    error,
    activeTaskId,
    taskProgress,
    taskRunning,
    taskResult,
    loadTasks,
    loadDeathNoteRecords,
    pollTask,
    doSyncLocalMatches,
    doReparseMatch,
    doReparseAll,
    doGenerateDeathNote,
    doIncrementalUpdate,
    doForceGenerate,
  }
})
