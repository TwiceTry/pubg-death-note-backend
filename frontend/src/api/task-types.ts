/**
 * 任务类型的中文名 —— **由后端生成，不要手改**。
 *
 * 源：后端 `src/task/task.meta.ts` 的 `TASK_META`
 * 生成：`node tools/gen-task-meta.mjs`
 * 校验：`node tools/gen-task-meta.mjs --check`（`check-i18n-terms.mjs` 会调它）
 *
 * ## 为什么还要本地表（而不是全靠 `/tasks/types` 接口）
 *
 * `taskTypeLabel()` 在同步上下文里用（toast、确认框、轮询文案），拿不到异步结果；
 * 而且首帧渲染时接口还没回来 —— 不兜底就会闪一下 `pipeline_analyze`。
 * 所以：**先用这份生成的本地表，接口返回后再覆盖**（`useFormat.formatTaskType`）。
 *
 * 历史教训（`coexistence-audit.md` H4）：这份表原来是手抄的，改名字要同时改
 * 后端 meta + 这里 + terms-fallback + 视图，漏一处就出现同一个任务两个名字。
 */
import { TASK_TYPE_LABELS } from '@/i18n/task-meta.generated'

export { TASK_TYPE_LABELS }

/**
 * 历史类型：已经不再创建，但库里还有旧任务记录。
 *
 * 不兜底的话，任务列表里会出现 `reparse_all` 这种英文 key —— 而这些恰恰是
 * 排障时最需要看懂的那批（「当时到底点了什么」）。
 */
export const LEGACY_TASK_TYPE_LABELS: Record<string, string> = {
  reparse_match: '单场重解析',
  reparse_user: '玩家重解析',
  reparse_all: '全量重解析',
  reparse_kill_events: '重解析击杀',
  sniping_rebuild: '重建狙击分析',
  /** 2026-12-16 更名前的标识（历史任务行仍会出现） */
  death_note_force_generate: '刷新最新场次（旧标识）',
}

/**
 * 运行时覆盖表（由 `stores/terms.ts` 从后端术语表灌进来）。
 *
 * 为什么要有这一层而不是让 `taskTypeLabel` 直接读 store：
 * toast / 确认框 / 轮询文案都是**同步上下文**，那里拿不到异步的接口结果；
 * 而 store 又依赖 `api/admin` —— 直接互相 import 会成环。所以用这个纯模块变量
 * 做「单向注入」：store 写入、`taskTypeLabel` 读取。
 */
let runtimeLabels: Record<string, string> | null = null

/** 由术语表 store 调用；传空对象等于退回本地表 */
export function applyRuntimeTaskLabels(labels: Record<string, string> | null): void {
  runtimeLabels = labels && Object.keys(labels).length ? labels : null
}

/** type → 中文名（未知/未登记的类型原样返回，便于发现漏登记） */
export function taskTypeLabel(type?: string | null): string {
  if (!type) return '-'
  return (
    runtimeLabels?.[type] ??
    TASK_TYPE_LABELS[type] ??
    LEGACY_TASK_TYPE_LABELS[type] ??
    type
  )
}
