/**
 * 管理端接口类型。
 *
 * 客户端（死亡笔记 / 狙击 / 交手记录）的返回体类型已经跟着页面搬到
 * `client-core/src/types.ts` —— 那里才是这些契约的唯一来源。
 * 这里只留管理端自己用的（任务、玩家列表）。
 */

// ==================== 管理接口类型 ====================

export interface Task {
  id: string
  type: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  progress: number
  createdAt: string
  updatedAt: string
  result?: Record<string, any>
  /**
   * 任务参数（后端已解析成对象）。
   *
   * 目前只有 `pipeline_analyze` 会用：`{ scope, targetId, matchIds, stages,
   * skip, rebuild }`。任务列表靠它区分「这个解析管线跑了什么」——
   * 否则一排「解析管线」完全看不出差别。
   */
  params?: {
    scope?: 'all' | 'user' | 'match'
    targetId?: number
    nickname?: string
    matchIds?: string[]
    stages?: string[]
    skip?: string[]
    rebuild?: 'none' | 'analysis' | 'all'
  } | null
  /** 失败原因（后端 Task.error 原样透出） */
  error?: string | null
  /** 是否被暂停（暂停后不再取下一个工作项，队列保留） */
  paused?: boolean
  /** 关联用户 id（用户相关任务才有） */
  userId?: string | null
  /** 父任务 id。null = 顶层任务 */
  parentId?: string | null
  /** 子任务总数。>0 表示这是个「分组任务」，自己不跑数据 */
  childCount?: number
  /** 已完成的子任务数 */
  childDone?: number
  /** 失败的子任务数（父任务此时仍是 completed，只是有黄标） */
  childFailed?: number
  /** 队列统计：这类任务每个工作项一行，比内存进度更可靠（重启后仍准确） */
  queue?: {
    total: number
    done: number
    failed: number
    skipped: number
    pending: number
    running: number
  }
  /**
   * 阶段明细：`phase` 是「在做什么」，`done/total` 是「到第几个」。
   *
   * 这三个字段**不落库**，来自后端进程内的进度表（见
   * `src/task/task-progress.registry.ts`）。所以：
   *   · 只有 pending/running 的任务有值
   *   · 重启后为空（此时任务本来也会被判失败）
   */
  phase?: string
  done?: number
  total?: number
  /** 仅 /tasks/active 返回：已运行时长与心跳年龄（毫秒） */
  elapsedMs?: number
  heartbeatAgeMs?: number | null
}

export interface TaskListResponse {
  success: boolean
  /** 统一列表字段（原来是 tasks，各接口叫法不一：rows / data / channels…） */
  items: Task[]
  total: number
  page: number
  pageSize: number
  totalPages: number
  /** 各状态条数，供页签显示数字 */
  counts?: Record<string, number>
}

export interface TaskStatusResponse {
  success: boolean
  task: Task
}

export interface CreateTaskResponse {
  success: boolean
  taskId: string
  message?: string
}

export interface DeathNoteRecord {
  /** account.xxx，批量操作要用 */
  userId: string
  nickname: string
  isGenerated: boolean
  latestTaskType: string
  latestTaskProgress: number
  dailyIncrementalEnabled: boolean
  firstRequestTime: string
  lastUpdateTime: string | null
}

export interface DeathNoteListResponse {
  success: boolean
  /** 统一列表字段名（原 data） */
  items: DeathNoteRecord[]
  total: number
}
