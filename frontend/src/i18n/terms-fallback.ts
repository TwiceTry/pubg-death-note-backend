/**
 * 术语表的**内置兜底**（等价于后端 `I18nTermsService.build()` 的输出）。
 *
 * 为什么要这份：接口挂了、或者首屏还没等到响应时，界面必须照常渲染。
 * 代价是「两份定义」—— 用两件事把它压住：
 *
 * 1. `tools/check-i18n-terms.mjs` 比对后端返回的键集合与这份兜底，缺键就红
 * 2. 后端给 `version` 哈希，前端发现版本变了才重新拉，平时走 localStorage 缓存
 *
 * 改术语的顺位：**先改后端** → 跑对账脚本 → 提示补这份兜底。
 *
 * 例外：**任务段（`task`）不手抄**，由 `tools/gen-task-meta.mjs` 从后端
 * `TASK_META` 生成（`./task-meta.generated`）。历史类型展示兜底见
 * `api/task-types.ts` 的 `LEGACY_TASK_TYPE_LABELS`。
 */
import { TASK_TERMS } from './task-meta.generated'

export interface TermItem {
  label: string
  hint?: string
}

export interface TermsShape {
  task: Record<string, TermItem>
  stage: Record<string, TermItem>
  status: Record<string, TermItem>
  level: Record<string, TermItem>
}

export const TERMS_FALLBACK: TermsShape = {
  // 任务段由后端 TASK_META 生成（`node tools/gen-task-meta.mjs`），
  // 不再手抄 —— 手抄副本是 2026-12-16 并存审计 H4 的漂移来源。
  task: TASK_TERMS,
  stage: {
    kills: { label: '击杀事件' },
    sniping: { label: '狙击分析' },
    map_deaths: { label: '地图死亡记录' },
    player_profile: { label: '玩家档案' },
    player_stats: { label: '官方战绩' },
    glossary: { label: '游戏词表' },
  },
  status: {
    pending: { label: '等待中' },
    running: { label: '进行中' },
    completed: { label: '已完成' },
    failed: { label: '失败' },
    cancelled: { label: '已取消' },
  },
  level: {
    alarm: { label: '高度可疑' },
    watch: { label: '中度可疑' },
    prelim: { label: '轻度可疑' },
    normal: { label: '正常' },
  },
}
