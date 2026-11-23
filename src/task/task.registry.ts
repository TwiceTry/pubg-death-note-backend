import { Injectable } from '@nestjs/common';
import type { TaskType } from './task.types';
import type { TaskResource } from './task-scheduler.service';

/**
 * 一种任务的「能力声明」。
 *
 * 这是生产者与消费者之间的契约：生产者只需要知道「有这种任务、要传什么参数」，
 * 消费者只需要知道「怎么跑它、占哪个资源池」。
 */
export interface TaskCapability {
  type: TaskType;
  /** 中文名，前端直接展示 */
  label: string;
  /** 一句话说明，用于按钮 title */
  hint?: string;
  /** 占哪个资源池 —— 决定它能和谁并发 */
  resource: TaskResource;
  /**
   * 是否有工作项队列。
   *
   * true  = 任务会拆成 N 个工作项逐条消费（进度 = 已完成/总数，可暂停、可续跑）
   * false = 一次性任务，跑完就结束
   */
  chunked: boolean;
  /** 同一类型是否互斥（两个「重解析全部」同时跑没有意义） */
  exclusive?: boolean;
  /** 需要哪些参数（前端据此渲染输入框；目前只有 reparse_match 需要 matchId） */
  params?: Array<{
    name: string;
    label: string;
    required: boolean;
    placeholder?: string;
  }>;
}

/**
 * 任务能力注册表。
 *
 * ## 为什么要有它
 *
 * 改造前，「有哪些任务类型」散在三处：`TASK_TYPES` 数组、装饰器的 `type` 字面量、
 * 前端 `useFormat.ts` 的中文名映射。加一种任务要改三遍，漏一处就显示原始值。
 *
 * 现在集中到这里：
 *
 *   · `GET /tasks/types` 直接从这读，前端不用再写死一份
 *   · 调度器按 `resource` 分池
 *   · 互斥判断按 `exclusive`
 *
 * ## 与装饰器的关系
 *
 * `@ExecutableTask({ type })` 仍然是「生产者入口」（负责建任务记录、注入上下文）。
 * 这里描述的是「这种任务长什么样」，两者用 `TaskType` 联合类型对齐，写错会编译报错。
 */
@Injectable()
export class TaskRegistry {
  private readonly caps = new Map<TaskType, TaskCapability>();

  constructor() {
    for (const cap of DEFAULT_CAPABILITIES) {
      this.caps.set(cap.type, cap);
    }
  }

  get(type: TaskType): TaskCapability | undefined {
    return this.caps.get(type);
  }

  list(): TaskCapability[] {
    return [...this.caps.values()];
  }

  /** 给调度器用：这种任务占哪个池 */
  resourceOf(type: TaskType): TaskResource {
    return this.caps.get(type)?.resource ?? 'cpu';
  }
}

/**
 * 所有任务类型的声明。
 *
 * `resource` 的划分依据：
 *
 *   cpu —— 卡在 `JSON.parse` 30MB 遥测 / 跑分析管线。**限 1**，
 *          因为两个同时跑只会互相拖慢，还会让内存翻倍（实测 1.5GB 触发 OOM）
 *   db  —— 写密集（几万行 upsert）。SQLite 单写者，限 1
 *   io  —— 主要在等 PUBG API，并发有实际收益
 */
const DEFAULT_CAPABILITIES: TaskCapability[] = [
  {
    type: 'sync_local_matches',
    label: '同步本地数据',
    hint: '把本地 game-data 的比赛文件入库（不解析）',
    resource: 'db',
    chunked: true,
    exclusive: true,
  },
  {
    type: 'reparse_all',
    label: '重解析全部',
    hint: '所有比赛：击杀入库 + 跑分析',
    resource: 'cpu',
    chunked: true,
    exclusive: true,
  },
  {
    type: 'reparse_user',
    label: '玩家重解析',
    hint: '某个玩家的全部对局重新解析',
    resource: 'cpu',
    chunked: true,
  },
  {
    type: 'reparse_match',
    label: '单场重解析',
    hint: '重跑一场比赛的遥测',
    resource: 'cpu',
    chunked: false,
    params: [
      {
        name: 'matchId',
        label: 'Match ID',
        required: true,
        placeholder: '输入 Match ID',
      },
    ],
  },
  {
    type: 'reparse_kill_events',
    label: '解析击杀事件',
    hint: '只重写击杀事件，不跑分析（快）',
    resource: 'cpu',
    chunked: true,
    exclusive: true,
  },
  {
    type: 'sniping_rebuild',
    label: '重建狙击分析',
    hint: '清空证据后只重跑分析（最慢）',
    resource: 'cpu',
    chunked: true,
    exclusive: true,
  },
  {
    type: 'nickname_refresh',
    label: '昵称巡检',
    hint: '拉最新昵称，更新历史记录',
    resource: 'io',
    chunked: true,
  },
  {
    type: 'death_note_generate',
    label: '初次生成',
    // 内部按「一场比赛 = 一个工作项」入队，所以有真实队列（可暂停、可续跑）
    hint: '为玩家生成死亡笔记',
    resource: 'cpu',
    chunked: true,
  },
  {
    type: 'death_note_force_generate',
    label: '强制生成',
    // 内部按「一场比赛 = 一个工作项」入队，所以有真实队列（可暂停、可续跑）
    hint: '忽略缓存与增量，重新生成',
    resource: 'cpu',
    chunked: true,
  },
  {
    type: 'death_note_incremental_update',
    label: '增量更新',
    // 内部按「一场比赛 = 一个工作项」入队，所以有真实队列（可暂停、可续跑）
    hint: '只处理新对局',
    resource: 'cpu',
    chunked: true,
  },
  {
    type: 'death_note_resume',
    label: '断点续传',
    // 内部按「一场比赛 = 一个工作项」入队，所以有真实队列（可暂停、可续跑）
    hint: '接着上次中断的生成继续',
    resource: 'cpu',
    chunked: true,
  },
];
