import type { TaskType } from './task.types';
import type { TaskResource } from './task-scheduler.service';

/**
 * 每种任务占哪个资源池。
 *
 * 单独放在这里（而不是 TaskRegistry 里）是因为**装饰器要用它**，
 * 而装饰器是纯函数，拿不到 Nest 容器里的实例。这张表是静态数据，
 * 用常量最省事。
 *
 * 划分依据：
 *
 *   cpu —— 卡在 `JSON.parse` 30MB 遥测 / 跑分析管线。**限 1 并发**：
 *          两个同时跑只会互相拖慢，还会让内存翻倍（实测 1.5GB 触发 OOM）
 *   db  —— 写密集（几万行 upsert）。SQLite 是单写者，并发没有收益
 *   io  —— 主要在等 PUBG API，并发有实际收益
 */
export const TASK_RESOURCE: Record<TaskType, TaskResource> = {
  sync_local_matches: 'db',

  reparse_all: 'cpu',
  reparse_user: 'cpu',
  reparse_match: 'cpu',
  reparse_kill_events: 'cpu',
  sniping_rebuild: 'cpu',
  // 通用赛事管线：解压 + 解析 + 写库，和 reparse_all 同性质
  pipeline_analyze: 'cpu',

  nickname_refresh: 'io',

  death_note_generate: 'cpu',
  death_note_force_generate: 'cpu',
  death_note_incremental_update: 'cpu',
  death_note_resume: 'cpu',
};

export function resourceOf(type: TaskType): TaskResource {
  return TASK_RESOURCE[type] ?? 'cpu';
}
