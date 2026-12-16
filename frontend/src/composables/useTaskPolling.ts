import { computed, onUnmounted, ref } from 'vue'
import { useTasksStore } from '@/stores/tasks'
import { errorText } from '@/api/errors'
import { taskTypeLabel } from '@/api/errors'
import { formatTaskResult as composeResultText } from '@/api/task-result'
import { t as i18n } from '@/i18n'
import type { Task } from '@/api/types'

/**
 * 任务轮询（页面视角）。
 *
 * 原来这里是一个页面私有的 `setInterval(1000)`：组件一卸载，轮询连同
 * 结果一起消失。现在轮询收敛到 `stores/tasks.ts` 的全局任务中心，
 * 这个 composable 只是「订阅某个 taskId 的快照」：
 *
 *   · 进度 / 阶段直接读 store（任务中心 4s 一轮，全站共用）
 *   · 结束（成功 / 失败 / 取消）由 store 通知，不会再丢
 *   · 卸载页面不会中断任务，回来还能接着看
 *
 * 页面拿 `finalTask` 决定「完成后要不要刷新自己的数据」，
 * 拿 `cancel()` 给用户一个止损按钮。
 */
export function useTaskPolling() {
  const store = useTasksStore()
  const taskId = ref('')
  /** 本地错误（创建任务失败等），任务自身的失败看 taskError */
  const error = ref('')

  const liveTask = computed<Task | null>(() => (taskId.value ? store.getTask(taskId.value) : null))
  const finalTask = computed<Task | null>(() =>
    taskId.value ? store.getFinal(taskId.value) : null,
  )

  const running = computed(() => !!taskId.value && store.isActive(taskId.value))
  const progress = computed(() => liveTask.value?.progress ?? 0)
  const phase = computed(() => liveTask.value?.phase ?? '')
  const done = computed(() => liveTask.value?.done)
  const total = computed(() => liveTask.value?.total)

  /** 一句人话：「生成死亡笔记 · 120/3917」 */
  const progressText = computed(() => {
    const t = liveTask.value
    if (!t) return ''
    const name = taskTypeLabel(t.type)
    if (t.phase && t.done != null && t.total != null) return `${t.phase} ${t.done}/${t.total}`
    if (t.phase) return `${t.phase} · ${t.progress}%`
    return `${name} · ${t.progress}%`
  })

  const result = computed(() => {
    const t = finalTask.value
    if (!t || t.status !== 'completed') return ''
    return formatTaskResult(t)
  })

  const taskError = computed(() => {
    const t = finalTask.value
    if (!t) return ''
    if (t.status === 'failed')
      return t.error || (t.result?.message as string) || i18n('tasks.error.failed')
    if (t.status === 'cancelled') return i18n('tasks.error.cancelled')
    return ''
  })

  function start(id: string, onDone?: (task: Task) => void) {
    taskId.value = id
    error.value = ''
    // 让活动条立刻出现，不用等下一轮轮询
    void store.refresh()
    if (onDone) store.awaitTask(id, onDone)
  }

  function stop() {
    if (taskId.value) store.unwatch(taskId.value)
    taskId.value = ''
  }

  onUnmounted(() => {
    if (taskId.value) store.unwatch(taskId.value)
  })

  /** 取消这个任务（协作式：当前这一场会跑完） */
  async function cancel() {
    if (!taskId.value) return
    try {
      await store.cancel(taskId.value)
    } catch (e) {
      error.value = errorText(e)
    }
  }

  return {
    taskId,
    progress,
    progressText,
    phase,
    done,
    total,
    running,
    result,
    error,
    taskError,
    finalTask,
    start,
    stop,
    cancel,
  }
}

/** 把任务结果翻译成一句话（各任务类型字段不同，这里只挑最有信息量的） */
export function formatTaskResult(task: Task): string {
  const r = task.result || {}
  /**
   * 优先走后端给的 `code + params`（`api/task-result.ts` 按语言拼），
   * 历史任务没有 code 时它会退回 `message`；两边都没有才落到下面的老分支。
   */
  const composed = composeResultText(r as any, { max: 0 })
  if (composed) return localize(composed)
  const msg = typeof r.message === 'string' ? localize(r.message) : ''
  switch (task.type) {
    case 'sync_local_matches':
      return msg || `同步完成：${r.processedMatches ?? '?'} 场`
    case 'death_note_generate':
    case 'death_note_refresh_latest':
    case 'death_note_resume':
    case 'death_note_incremental_update':
      return msg || `生成完成：${r.processedMatches ?? '?'} 场`
    // 历史类型：`sniping_rebuild` 已被 `pipeline_analyze` 取代，不再产生；
    // 旧任务行仍可能走到这里，保留文案兜底
    case 'sniping_rebuild':
      return msg || `重建完成：${r.processed ?? '?'} 场`
    default:
      return msg || '已完成'
  }
}

/**
 * 历史任务的 result 里存的是当时的英文消息（已落库，改不回来）。
 * 展示层兜一层，避免新旧任务一半中文一半英文。
 */
function localize(msg: string): string {
  const map: Array<[RegExp, string]> = [
    [/^Match (\S+) telemetry reparse completed$/i, '单场重解析完成'],
    [/^Match telemetry reparse completed$/i, '单场重解析完成'],
    [/^User telemetry reparse completed: (\S+)$/i, '该玩家遥测重解析完成：$1'],
    [/^User telemetry reparse completed$/i, '该玩家遥测重解析完成'],
    [/^All telemetry reparse completed: (\S+)$/i, '全部遥测重解析完成：$1'],
    [/^All telemetry reparse completed$/i, '全部遥测重解析完成'],
    [/^Local match sync completed: (\S+)$/i, '本地数据同步完成：$1'],
    [/^No local match files found$/i, '没有可同步的本地文件'],
    // 新文案（2026-12-16 更名后）与旧文案都认：旧任务行的 message 已落库
    [/^Refresh latest matches completed\. Total: (\d+) matches?\.$/i, '刷新最新场次完成，共 $1 场'],
    [/^Force generation completed\. Total: (\d+) matches?\.$/i, '刷新最新场次完成，共 $1 场'],
    [/^Incremental update completed.*$/i, '增量更新完成'],
  ]
  for (const [re, rep] of map) {
    if (re.test(msg)) return msg.replace(re, rep)
  }
  return msg
}
