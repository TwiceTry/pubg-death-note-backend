/**
 * ⚠️ 自动生成，**不要手改**。
 *
 * 源：src/task/task.meta.ts 的 TASK_META
 * 生成：node tools/gen-task-meta.mjs（--check 只校验不写）
 *
 * 为什么要有生成产物：任务 label/hint 曾经有 4 份手抄副本
 * （后端 meta / 前端 task-types / terms-fallback / 视图硬编码），
 * 改一个名字要改好几处。现在前端只读这份，后端 meta 是唯一权威。
 */
export const TASK_TYPE_LABELS: Record<string, string> = {
  sync_local_matches: '同步本地数据',
  daily_incremental_batch: '定时增量（总）',
  pipeline_analyze: '重跑分析',
  clan_refresh: '战队巡检',
  nickname_refresh: '昵称巡检',
  death_note_generate: '生成死亡笔记',
  death_note_refresh_latest: '刷新最新场次',
  death_note_incremental_update: '增量更新',
  death_note_resume: '断点续传',
  replay_backfill: '补充 2D 回放',
}

/** 一句话说明（按钮 title / 任务列表提示）；没写 hint 的类型是空串 */
export const TASK_TYPE_HINTS: Record<string, string> = {
  sync_local_matches: '扫描服务器上的对局文件，把新场次入库（不做分析）',
  daily_incremental_batch: '按 cron 触发：为每个玩家建一条增量任务；自己只做汇总，不跑数据',
  pipeline_analyze: '按范围重跑分析环节：可只跑某几项，也可先清空再算',
  clan_refresh: '向官方接口核对战队资料（名称/tag/等级/人数），新战队优先',
  nickname_refresh: '向官方接口核对昵称：更新当前昵称与改名历史',
  death_note_generate: '下载全部对局并生成笔记（首次最慢）',
  death_note_refresh_latest: '只刷新官方接口最新返回的场次并重算，保留本地旧场次（不重新下载全部遥测）',
  death_note_incremental_update: '只处理新出现的对局（已有场次不重算）',
  death_note_resume: '服务重启后接着上次中断的生成继续',
  replay_backfill: '为历史对局补抓 PUBG Bridge 的 2D 回放（已有文件跳过，不重抓对局/遥测）',
}

/** 与术语表的 task 段对齐的词条结构（terms-fallback 直接用） */
export const TASK_TERMS: Record<string, { label: string; hint?: string }> = {
  sync_local_matches: { label: '同步本地数据', hint: '扫描服务器上的对局文件，把新场次入库（不做分析）' },
  daily_incremental_batch: { label: '定时增量（总）', hint: '按 cron 触发：为每个玩家建一条增量任务；自己只做汇总，不跑数据' },
  pipeline_analyze: { label: '重跑分析', hint: '按范围重跑分析环节：可只跑某几项，也可先清空再算' },
  clan_refresh: { label: '战队巡检', hint: '向官方接口核对战队资料（名称/tag/等级/人数），新战队优先' },
  nickname_refresh: { label: '昵称巡检', hint: '向官方接口核对昵称：更新当前昵称与改名历史' },
  death_note_generate: { label: '生成死亡笔记', hint: '下载全部对局并生成笔记（首次最慢）' },
  death_note_refresh_latest: { label: '刷新最新场次', hint: '只刷新官方接口最新返回的场次并重算，保留本地旧场次（不重新下载全部遥测）' },
  death_note_incremental_update: { label: '增量更新', hint: '只处理新出现的对局（已有场次不重算）' },
  death_note_resume: { label: '断点续传', hint: '服务重启后接着上次中断的生成继续' },
  replay_backfill: { label: '补充 2D 回放', hint: '为历史对局补抓 PUBG Bridge 的 2D 回放（已有文件跳过，不重抓对局/遥测）' },
}
