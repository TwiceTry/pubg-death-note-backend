import type { TaskType } from './task.types';
import type { TaskResource } from './task-scheduler.service';

/**
 * 任务类型的元信息。
 *
 * ## 为什么集中在这一个文件
 *
 * 改造前同一件事散在三处，而且三处都不一致：
 *
 * ```
 * task.registry.ts   label / hint / resource   ← 缺 pipeline_analyze
 * task.resources.ts  resource                  ← 装饰器读的是这份
 * useFormat.ts       label（前端硬编码）        ← 停留在已删的 reparse_*
 * ```
 *
 * 加一种任务要改三遍，漏一处就显示原始 type 字符串。
 *
 * ## 为什么是 `Record<TaskType, ...>` 而不是数组
 *
 * 用 Record 而不是数组：**漏一个类型会编译报错**（`Record` 要求键齐全）。
 * 原来 registry 用数组 + Map，漏了也不报 —— `pipeline_analyze` 就是这么丢的。
 *
 * ## `resource` 的划分依据
 *
 * ```
 * cpu —— 卡在 `JSON.parse` 30MB 遥测 / 跑分析管线。**限 1 并发**：
 *        两个同时跑只会互相拖慢，还会让内存翻倍（实测 1.5GB 触发 OOM）
 * db  —— 写密集（几万行 upsert）。SQLite 是单写者，并发没有收益
 * io  —— 主要在等 PUBG API，并发有实际收益
 * ```
 */
export interface TaskMeta {
  /** 中文名，前端直接展示 */
  label: string;
  /** 一句话说明，用于按钮 title / 任务列表的提示 */
  hint?: string;
  /** 占哪个资源池 —— 决定它能和谁并发 */
  resource: TaskResource;
}

export const TASK_META: Record<TaskType, TaskMeta> = {
  sync_local_matches: {
    // 界面（数据页卡片 / 概览快捷操作 / 玩家页提示）一直叫「同步本地数据」，
    // 任务列表原来叫「同步本地对局」—— 同一个动作两个名字，统一成前者。
    label: '同步本地数据',
    hint: '扫描服务器上的对局文件，把新场次入库（不做分析）',
    resource: 'db',
  },

  daily_incremental_batch: {
    label: '定时增量（总）',
    hint: '按 cron 触发：为每个玩家建一条增量任务；自己只做汇总，不跑数据',
    resource: 'db', // 自己不跑解析，只写聚合状态
  },
  pipeline_analyze: {
    label: '重跑分析',
    hint: '按范围重跑分析环节：可只跑某几项，也可先清空再算',
    resource: 'cpu',
  },

  clan_refresh: {
    label: '战队巡检',
    hint: '向官方接口核对战队资料（名称/tag/等级/人数），新战队优先',
    resource: 'io',
  },
  nickname_refresh: {
    label: '昵称巡检',
    hint: '向官方接口核对昵称：更新当前昵称与改名历史',
    resource: 'io',
  },

  death_note_generate: {
    // 「初次生成」脱离上下文难懂，界面说的是「生成死亡笔记」
    label: '生成死亡笔记',
    hint: '下载全部对局并生成笔记（首次最慢）',
    resource: 'cpu',
  },
  death_note_refresh_latest: {
    label: '刷新最新场次',
    hint: '只刷新官方接口最新返回的场次并重算，保留本地旧场次（不重新下载全部遥测）',
    resource: 'cpu',
  },
  death_note_incremental_update: {
    label: '增量更新',
    hint: '只处理新出现的对局（已有场次不重算）',
    resource: 'cpu',
  },
  death_note_resume: {
    label: '断点续传',
    hint: '服务重启后接着上次中断的生成继续',
    resource: 'cpu',
  },

  replay_backfill: {
    label: '补充 2D 回放',
    hint: '为历史对局补抓 PUBG Bridge 的 2D 回放（已有文件跳过，不重抓对局/遥测）',
    resource: 'io',
  },
};

/**
 * 这种任务占哪个池。
 *
 * 装饰器要用它（`@ExecutableTask` 在建任务时就把 resource 记下来），
 * 而装饰器是纯函数、拿不到 Nest 容器，所以这里是普通导出的函数而不是方法。
 */
export function resourceOf(type: TaskType): TaskResource {
  return TASK_META[type]?.resource ?? 'cpu';
}

/** 给 `GET /tasks/types` 用：展开成前端好消费的数组 */
export function listTaskMeta(): Array<{ type: TaskType } & TaskMeta> {
  return (Object.keys(TASK_META) as TaskType[]).map((type) => ({
    type,
    ...TASK_META[type],
  }));
}
