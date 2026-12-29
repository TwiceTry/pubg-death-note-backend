/**
 * 任务类型的**唯一权威清单**。
 *
 * ## 为什么需要这个文件
 *
 * `Task.type` 在 schema 里是自由 `String`（SQLite 没有 enum），
 * 所以写错一个字符既不报错也不回滚 —— 任务照样入库，只是：
 *   · 管理端的类型筛选筛不到它
 *   · `getLatestGlobalTask(['reparse_all'])` 这类查询永远漏掉它
 *
 * 更糟的是**注释已经和实际脱节**：schema 原来写着
 * `death_note_daily_incremental`，而代码里实际用的是
 * `death_note_incremental_update`。查历史任务时按注释的类型去查，一条都查不到。
 *
 * 所以：类型清单放这里，`createTask(type: TaskType)` 用联合类型卡住，
 * 新增类型时 TS 会在所有该改的地方报错。
 *
 * ## 加新类型时
 *
 * 1. 往下面数组里加一项
 * 2. 创建任务的地方传字面量（TS 会检查）
 * 3. 如果管理端要展示中文名，在 `frontend/src/views/admin/TaskListView.vue`
 *    的 `typeLabel` 映射里加一条（漏了会显示原始值，不会报错）
 */
export const TASK_TYPES = [
  /** 把磁盘上的比赛文件入库 */
  'sync_local_matches',
  /** 重解析单场比赛（遥测 → 击杀事件 + 分析管线） */
  /** 重解析某个玩家的全部比赛 */
  /** 重解析全部比赛（全量重建） */
  /**
   * 只重算击杀事件（遥测 → KillEvent），**不跑分析管线**。
   *
   * | 任务 | 击杀入库 | 跑分析 |
   * |---|---|---|
   * | `reparse_all` | ✓ | ✓ |
   * | `reparse_kill_events` | ✓ | ✗ |
   *
   * 用于「击杀判定逻辑改了，但狙击算法没变」——分析是耗时的那一步，
   * 没必要跟着重跑。
   */
  /** 重建狙击分析（重新跑 detector，重写 suspects / evidence） */
  /** 昵称巡检（拉最新昵称，更新 nickname_history） */
  'nickname_refresh',
  /** 战队资料巡检（clans：名称/tag/等级/人数；1 战队 1 请求） */
  'clan_refresh',
  /** 生成死亡笔记 */
  'death_note_generate',
  /**
   * 刷新「API 最新返回的场次」并重算（**不**全量重下载）。
   *
   * 2026-12-16 从 `death_note_force_generate` 更名 —— 原名与旧文案
   * （「重新下载全部对局遥测再重算」）和实现相反：实现只对 API 列表里的场次
   * 强制重下载 + 重解析，本地已有但 API 不再返回的旧场次**保留不动**。
   *
   * 旧标识仍可能出现在历史任务行里，展示兜底见
   * `frontend/src/api/task-types.ts` 的 legacy 映射。
   */
  'death_note_refresh_latest',
  /** 死亡笔记增量更新（定时任务，每小时） */
  'death_note_incremental_update',
  /** 续跑中断的死亡笔记生成 */
  'death_note_resume',
  /**
   * 通用比赛解析管线。
   *
   * 参数在 `Task.params` 里：{ scope, targetId, matchId, stages, skip, rebuild }。
   * 取代原来的 reparse_match / reparse_user / reparse_all / sniping_rebuild /
   * reparse_kill_events —— 那五个只是「范围 × 阶段」的不同组合。
   */
  'pipeline_analyze',
  /**
   * 定时增量的**分组任务**（不自己跑数据，只聚合子任务）。
   *
   * 每次定时触发建 1 条，下面挂 N 条 `death_note_incremental_update`。
   * 作用是让「3 个玩家各跑一次」在任务列表里呈现为一行，
   * 而不是 3 条看不出关系的平级任务。
   */
  'daily_incremental_batch',
  /** 历史场次补充 2D 回放（PUBG Bridge web-replay，只补缺失/失败，不重抓对局与遥测） */
  'replay_backfill',
] as const;

export type TaskType = (typeof TASK_TYPES)[number];

/** 运行时校验（用于从数据库/HTTP 读进来的不可信字符串） */
export function isTaskType(v: unknown): v is TaskType {
  return typeof v === 'string' && (TASK_TYPES as readonly string[]).includes(v);
}
