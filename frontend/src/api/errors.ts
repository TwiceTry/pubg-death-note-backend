/**
 * 后端错误 → 前端可判断的对象。
 *
 * ## 为什么需要 code
 *
 * 后端 409 原来只说一句英文 `User already has a running task`。
 * 前端拿到这句话只能原样弹出来，用户知道「错了」，但不知道**该做什么**。
 *
 * 现在后端会给 `{ success:false, code, message, detail }`：
 *   code=TASK_RUNNING         detail.taskId / type / progress
 *   code=ALREADY_GENERATED    可以直接引导去点「增量」
 *   code=TASK_ALREADY_FINISHED 任务已经跑完了，取消按钮该消失
 *
 * UI 就能把「错误」翻译成「下一步」：跳去任务中心、或改成增量。
 */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly detail: Record<string, any> | null

  constructor(
    message: string,
    opts: { status?: number; code?: string; detail?: Record<string, any> | null } = {},
  ) {
    super(message)
    this.name = 'ApiError'
    this.status = opts.status ?? 0
    this.code = opts.code ?? 'UNKNOWN'
    this.detail = opts.detail ?? null
  }
}

/** 把任意异常收敛成一句话（toast / 行内提示都用它） */
export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message
  if (e instanceof Error) return e.message
  return String(e)
}

/**
 * 把「已有任务在跑」这类冲突翻译成可读的一句话。
 *
 * 主标题保留后端原文（便于排障），括号里补上「是谁在跑、跑到哪」——
 * 否则用户看到「该玩家已有任务在进行中」会去反复点按钮。
 */
const TYPE_LABEL: Record<string, string> = {
  sync_local_matches: '同步本地数据',
  reparse_match: '单场重解析',
  reparse_user: '玩家重解析',
  reparse_all: '全量重解析',
  sniping_rebuild: '重建狙击分析',
  nickname_refresh: '昵称巡检',
  death_note_generate: '生成死亡笔记',
  death_note_force_generate: '强制重生成',
  death_note_incremental_update: '增量更新',
  death_note_resume: '续跑生成',
}

export function taskTypeLabel(type: string): string {
  return TYPE_LABEL[type] || type
}

export function conflictHint(e: unknown): string | null {
  if (!(e instanceof ApiError)) return null
  if (e.code === 'TASK_RUNNING') {
    const t = e.detail?.type ? taskTypeLabel(String(e.detail.type)) : '任务'
    const p = typeof e.detail?.progress === 'number' ? `（${e.detail.progress}%）` : ''
    return `正在跑「${t}」${p}，等它结束或先去任务中心取消`
  }
  if (e.code === 'ALREADY_GENERATED') {
    return '已经生成过了，可以直接用「增量」更新'
  }
  if (e.code === 'TASK_ALREADY_FINISHED') {
    return '任务已经结束，不需要取消'
  }
  return null
}
