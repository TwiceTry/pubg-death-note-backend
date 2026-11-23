import { Injectable, Logger } from '@nestjs/common';

/** 任务的资源类别 —— 调度器按它分池 */
export type TaskResource = 'cpu' | 'db' | 'io';

/**
 * 全局单例。
 *
 * `@ExecutableTask` 是装饰器（纯函数），拿不到 Nest 容器里的实例，
 * 所以这里留一个模块级引用：TaskScheduler 构造时把自己登记进来，
 * 装饰器运行时用它申请槽位。
 */
let globalScheduler: TaskScheduler | null = null;

/** 装饰器用：取全局调度器（未初始化时返回 null，调用方应容错） */
export function getGlobalScheduler(): TaskScheduler | null {
  return globalScheduler;
}

/**
 * 并发闸门。
 *
 * ## 为什么需要
 *
 * 改造前没有任何全局并发控制（`MAX_CONCURRENT_GLOBAL` 定义了但零引用），
 * 于是「重解析全部」「重建狙击分析」「同步本地数据」可以同时跑：
 *
 * · 三个任务都在 `JSON.parse` 30MB 的遥测 → CPU 打满，页面全卡
 * · 都在写 SQLite → 抢写锁，`busy_timeout` 打满后随机报错
 * · 各自持有一份遥测 + 检测器状态 → 内存翻倍（实测 1.5GB 触发 OOM）
 *
 * ## 分池策略
 *
 * | 池 | 上限 | 谁在里面 | 理由 |
 * |---|---:|---|---|
 * | `cpu` | **1** | reparse_all / reparse_user / reparse_kill_events / sniping_rebuild | 全都卡在 `JSON.parse`，两个同时跑只会互相拖慢 |
 * | `db` | **1** | sync_local_matches | 写密集，SQLite 单写者，并发没有收益 |
 * | `io` | 3 | nickname_refresh | 主要是等 PUBG API，并发有实际收益 |
 *
 * `cpu` 限 1 是这张表里最重要的一条：它保证**无论用户点多少个按钮，
 * 同一时刻只有一个重任务在跑**。
 *
 * ## 注意
 *
 * 这是「进程内」的闸门。多进程部署时每个进程各有一份计数 ——
 * 需要跨进程互斥的话，得靠 DB 层的 `exclusive` 标记（未实现，
 * 当前是单进程部署，暂不需要）。
 */
@Injectable()
export class TaskScheduler {
  private readonly logger = new Logger(TaskScheduler.name);

  /** 每个池当前占用数 */
  private readonly running = new Map<TaskResource, number>();

  /** 在池满时排队的等待者 */
  private readonly waiters = new Map<TaskResource, Array<() => void>>();

  private globalPaused = false;

  constructor() {
    // 注册为模块级单例：装饰器（@ExecutableTask）拿不到 Nest 容器，
    // 只能通过这个入口取调度器。this 别名是刻意的。
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    globalScheduler = this;
  }

  /** 各池上限。改这里就是改「调控策略」 */
  private readonly limits: Record<TaskResource, number> = {
    cpu: 1,
    db: 1,
    io: 3,
  };

  /**
   * 申请一个槽位。池满时会挂起等待，直到有人释放。
   *
   * @returns 释放函数（**必须调用**，建议用 try/finally）
   */
  async acquire(resource: TaskResource): Promise<() => void> {
    const limit = this.limits[resource] ?? 1;
    const current = this.running.get(resource) ?? 0;

    if (current < limit) {
      this.running.set(resource, current + 1);
      return this.makeReleaser(resource);
    }

    // 池满：登记等待，等前一个释放时把槽位直接转交给我
    this.logger.log(
      `[调度] ${resource} 池已满（${current}/${limit}），排队等待`,
    );
    return new Promise<() => void>((resolve) => {
      const queue = this.waiters.get(resource) ?? [];
      queue.push(() => resolve(this.makeReleaser(resource)));
      this.waiters.set(resource, queue);
    });
  }

  /** 某个池当前占用数（给管理端看） */
  snapshot(): Record<
    TaskResource,
    { running: number; limit: number; waiting: number }
  > {
    const out = {} as Record<
      TaskResource,
      { running: number; limit: number; waiting: number }
    >;
    for (const r of Object.keys(this.limits) as TaskResource[]) {
      out[r] = {
        running: this.running.get(r) ?? 0,
        limit: this.limits[r],
        waiting: this.waiters.get(r)?.length ?? 0,
      };
    }
    return out;
  }

  /**
   * 全局暂停：所有消费循环都不再取下一个工作项。
   *
   * 只放内存，不落库 —— 重启后任务本来就已经停了，不需要「记住全局暂停」。
   * 单任务暂停是落库的（`Task.paused`），两者语义不同。
   */
  setGlobalPaused(v: boolean): void {
    this.globalPaused = v;
    this.logger.log(`[调度] 全局${v ? '暂停' : '恢复'}`);
  }

  isGlobalPaused(): boolean {
    return this.globalPaused;
  }

  /**
   * 释放函数的实现。
   *
   * 关键点：**如果有人在排队，直接把槽位转交给它**（不先减再加），
   * 否则会出现「减到 0 → 别人抢到 → 我再抢」的竞争。
   */
  private makeReleaser(resource: TaskResource): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;

      const queue = this.waiters.get(resource) ?? [];
      const next = queue.shift();
      if (next) {
        next(); // 槽位所有权转移，计数保持不变
        return;
      }
      this.running.set(
        resource,
        Math.max(0, (this.running.get(resource) ?? 1) - 1),
      );
    };
  }
}
