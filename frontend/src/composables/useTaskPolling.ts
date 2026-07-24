import { ref, onUnmounted } from 'vue'
import { fetchTaskStatus } from '@/api/admin'

export function useTaskPolling() {
  const progress = ref(0)
  const running = ref(false)
  const result = ref('')
  const error = ref('')

  let intervalId: ReturnType<typeof setInterval> | null = null

  function stop() {
    if (intervalId) {
      clearInterval(intervalId)
      intervalId = null
    }
    running.value = false
  }

  function start(taskId: string, onSuccess?: (result: any) => void) {
    stop()
    running.value = true
    progress.value = 0
    result.value = ''
    error.value = ''

    intervalId = setInterval(async () => {
      try {
        const data = await fetchTaskStatus(taskId)
        if (!data.success || !data.task) {
          stop()
          return
        }

        const task = data.task
        progress.value = task.progress

        if (task.status === 'completed') {
          stop()
          result.value = task.result?.message || '完成'
          if (onSuccess) onSuccess(task.result)
        } else if (task.status === 'failed') {
          stop()
          error.value = task.result?.message || '未知错误'
        } else if (task.status === 'cancelled') {
          stop()
          error.value = '任务已取消'
        }
      } catch (e: any) {
        stop()
        error.value = e.message
      }
    }, 1000)
  }

  onUnmounted(() => stop())

  return { progress, running, result, error, start, stop }
}
