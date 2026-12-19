import { defineStore } from 'pinia'
import { reactive, ref } from 'vue'
import { cancelTask, fetchActiveTasks, fetchTaskStatus } from '@/api/admin'
import { errorText } from '@/api/errors'
import type { Task } from '@/api/types'

/**
 * 全局任务中心。
 *
 * ## 为什么要有这个 store
 *
 * 管理端的每个写操作都是长任务：同步 40 分钟、重建 20 分钟、增量几分钟。
 * 之前进度是**页面局部状态**（`useTaskPolling` 里的 setInterval）：
 *
 *   · 切到日志页看一眼 → 组件卸载 → 轮询停了 → 回来进度回到 0
 *   · 任务其实已经跑完了，但那个页面永远收不到结果
 *   · 40 分钟的任务点错了没有取消入口
 *
 * 现在只有一个轮询器，在 AdminLayout 挂载时启动：
 *
 *   /tasks/active（未结束的任务）
 *        ↓ 某个 id 从列表里消失 = 已终态
 *   /tasks/:id（取一次最终记录：成功？失败？取消？）
 *        ↓
 *   通知等这个任务的页面（awaiters）→ 页面自己刷新数据
 *
 * ## 三个刻意的取舍
 *
 * 1. **有任务时 4s、空闲时 15s**：空闲也要轮询，否则别的标签页/定时任务
 *    触发的任务不会出现在界面上。
 * 2. **`document.hidden` 时不请求**：后台标签页每秒打一次后端，除了烧 CPU
 *    没有任何意义。
 * 3. **终态记录保留 60s**：让「任务完成」这件事能被看见（活动条上闪一下），
 *    而不是从列表里悄悄消失。
 */

const POLL_ACTIVE_MS = 4000
const POLL_IDLE_MS = 15000
const FINISHED_TTL_MS = 60_000
/** 终态缓存 finals 的保留时间 / 条数上限（只增不减会慢性吃内存，审计 A4） */
const FINALS_TTL_MS = 10 * 60_000
const FINALS_MAX = 200

export const useTasksStore = defineStore('tasks', () => {
  /** 未结束的任务（pending + running），按创建时间正序 */
  const active = ref<Task[]>([])
  /** 最近结束的任务，用于活动条上的「✓ 已完成」提示 */
  const recentlyFinished = ref<Array<{ task: Task; at: number }>>([])
  /** 已取到终态的任务（页面据此判断自己的任务跑完没） */
  const finals = reactive(new Map<string, Task>())
  const lastError = ref('')

  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight = false
  let started = false

  /** 等某个任务结束的回调（页面注册，终态到达时触发一次） */
  const waiters = new Map<string, (task: Task) => void>()

  /** finals 各条的写入时间（用于 TTL/上限清理） */
  const finalsAt = new Map<string, number>()

  /** 清掉过期终态缓存（TTL 10 分钟，最多 200 条）—— 原来只增不减（审计 A4） */
  function pruneFinals() {
    const now = Date.now()
    for (const [id, at] of finalsAt) {
      if (now - at > FINALS_TTL_MS) {
        finals.delete(id)
        finalsAt.delete(id)
      }
    }
    if (finalsAt.size > FINALS_MAX) {
      const oldest = [...finalsAt.entries()]
        .sort((a, b) => a[1] - b[1])
        .slice(0, finalsAt.size - FINALS_MAX)
      for (const [id] of oldest) {
        finals.delete(id)
        finalsAt.delete(id)
      }
    }
  }

  function isActive(id: string): boolean {
    return !!id && active.value.some((t) => t.id === id)
  }

  function getTask(id: string): Task | null {
    const live = active.value.find((t) => t.id === id)
    if (live) return live
    return finals.get(id) ?? null
  }

  function getFinal(id: string): Task | null {
    return finals.get(id) ?? null
  }

  /**
   * 任务从「进行中」掉出来的那一刻，取一次终态。
   *
   * 只靠 `/tasks/active` 无法区分「完成 / 失败 / 取消」——
   * 对用户来说这三件事的下一步完全不同（刷新数据 / 看错误 / 重新发起）。
   */
  async function settle(id: string, task?: Task) {
    let final = task
    if (!final) {
      const r = await fetchTaskStatus(id).catch(() => null)
      final = r?.task ?? undefined
    }
    if (!final) return
    // 刚创建的任务可能还没来得及进 /tasks/active，此时单查会拿到 pending/running，
    // 那不是终态 —— 什么都不做，下一轮轮询自然会看到它。
    if (final.status === 'pending' || final.status === 'running') return

    finals.set(id, final)
    finalsAt.set(id, Date.now())
    pruneFinals()
    recentlyFinished.value = [{ task: final, at: Date.now() }, ...recentlyFinished.value].slice(0, 5)

    const cb = waiters.get(id)
    if (cb) {
      waiters.delete(id)
      cb(final)
    }
  }

  async function poll() {
    if (inFlight) return
    if (typeof document !== 'undefined' && document.hidden) {
      schedule()
      return
    }

    inFlight = true
    try {
      const r = await fetchActiveTasks()
      const items = (r.items || []) as Task[]
      const prev = new Map(active.value.map((t) => [t.id, t]))
      active.value = items
      lastError.value = ''

      // 从列表里消失的 = 已终态
      for (const id of prev.keys()) {
        if (!items.some((t) => t.id === id)) void settle(id)
      }
      // 恢复场景：页面刷新后带着 taskId 回来，任务可能早就结束了
      for (const id of [...waiters.keys()]) {
        const done = finals.get(id)
        if (done) {
          const cb = waiters.get(id)!
          waiters.delete(id)
          cb(done)
        } else if (!items.some((t) => t.id === id)) {
          void settle(id)
        }
      }

      // 清理过期提示
      const now = Date.now()
      recentlyFinished.value = recentlyFinished.value.filter((x) => now - x.at < FINISHED_TTL_MS)
    } catch (e) {
      lastError.value = errorText(e)
    } finally {
      inFlight = false
      schedule()
    }
  }

  function schedule() {
    if (!started) return
    if (timer) clearTimeout(timer)
    const delay = active.value.length ? POLL_ACTIVE_MS : POLL_IDLE_MS
    timer = setTimeout(() => void poll(), delay)
  }

  function start() {
    if (started) return
    started = true
    void poll()
    document.addEventListener('visibilitychange', onVisible)
  }

  function stop() {
    started = false
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    document.removeEventListener('visibilitychange', onVisible)
  }

  function onVisible() {
    // 切回来立刻拉一次，别等下一个 15s
    if (!document.hidden) void poll()
  }

  /** 等这个任务结束（已结束则立刻回调） */
  function awaitTask(id: string, cb: (task: Task) => void) {
    const done = finals.get(id)
    if (done) {
      cb(done)
      return
    }
    waiters.set(id, cb)
  }

  /** 页面卸载时解除等待（避免 cb 一直挂在 Map 里） */
  function unwatch(id: string) {
    waiters.delete(id)
  }

  /** 取消；任务其实已经结束时不报错，而是直接取终态 */
  async function cancel(id: string): Promise<void> {
    try {
      await cancelTask(id)
    } catch (e: any) {
      if (e?.code === 'TASK_ALREADY_FINISHED') {
        await settle(id)
        return
      }
      throw e
    }
    // 立刻反映到活动条上（把状态改成 cancelled，等下一轮 settle 拿最终记录）
    active.value = active.value.filter((t) => t.id !== id)
    void settle(id)
  }

  /** 主动刷新（新建任务后调用，别等下一轮 4s） */
  async function refresh() {
    if (timer) clearTimeout(timer)
    await poll()
  }

  return {
    active,
    recentlyFinished,
    lastError,
    isActive,
    getTask,
    getFinal,
    awaitTask,
    unwatch,
    cancel,
    refresh,
    start,
    stop,
  }
})
