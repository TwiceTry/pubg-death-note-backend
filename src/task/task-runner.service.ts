import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { getCurrentTaskContext } from './task.decorator';
import { TaskScheduler } from './task-scheduler.service';

/** 入队时给一条工作项的最小信息 */
export interface TaskItemSeed {
  /** 工作项标识：matchId / userId / 文件名，含义由任务类型决定 */
  key: string;
  /** 处理顺序。不传则按入队顺序 */
  seq?: number;
}

/** 单个工作项的处理结果 */
export interface TaskItemOutcome {
  status: 'done' | 'failed' | 'skipped';
  error?: string;
  /** 该工作项本身是内存重负载（如大遥测），需要在返回后立即触发一次批次清理 */
  memoryHeavy?: boolean;
}

/** 队列处理的汇总 */
export interface TaskQueueStats {
  total: number;
  done: number;
  failed: number;
  skipped: number;
  pending: number;
  running: number;
}

/**
 * 任务工作项队列的执行器。
 *
 * ## 它解决的问题
 *
 * 「重解析全部」这类任务要处理几千个工作项。原来的写法是：
 *
 * ```ts
 * const ids = await findMany(...)          // 全部读进内存
 * for (const id of ids) { await work(id) } // 一条一条跑
 * ```
 *
 * 四个问题：
 *
 * · **重启即丢**：进程崩了/重启了，只能从第一个重新开始
 * · **看不见剩什么**：内存里只有 processed/total 两个数
 * · **不能只补跑失败的**：只能全量再来一遍
 * · **不能暂停**：只有「取消」，而取消是不可逆的
 *
 * 现在工作项落在 `task_items` 表里，`drain()` **严格按 seq 顺序一次取一条**，
 * 跑完立刻写回状态。于是上面四条都不成立：
 *
 * · 重启后 `pending` 还在，能接着跑
 * · 任意时刻可以 SQL 查「还剩哪些、哪些失败了」
 * · 失败的行可以直接重跑
 * · 暂停只是「不再取下一个」，随时能继续
 *
 * ## 暂停的语义
 *
 * 暂停**不中断当前工作项**，只是不再取下一条。这是有意的：
 * 单个工作项（例如一场比赛的解压+解析）是同步原子操作，中途中断得不到
 * 任何好处，反而可能留下半写状态。
 */
@Injectable()
export class TaskRunner {
  private readonly logger = new Logger(TaskRunner.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly scheduler: TaskScheduler,
  ) {}

  /**
   * 把工作项写入队列。
   *
   * 先删掉本任务的旧记录（同一任务重跑不该残留上次的进度），
   * 再分批插入 —— 几千行用一次 createMany 会拼出过长的 SQL。
   */
  async enqueue(taskId: string, seeds: TaskItemSeed[]): Promise<number> {
    await this.prisma.client.taskItem.deleteMany({ where: { taskId } });

    const CHUNK = 500;
    let written = 0;
    for (let i = 0; i < seeds.length; i += CHUNK) {
      const batch = seeds.slice(i, i + CHUNK).map((seed, idx) => ({
        taskId,
        seq: seed.seq ?? i + idx,
        key: seed.key,
      }));
      await this.prisma.client.taskItem.createMany({ data: batch });
      written += batch.length;
    }
    return written;
  }

  /** 队列统计（进度从这里算，不依赖内存计数器） */
  async stats(taskId: string): Promise<TaskQueueStats> {
    const rows = await this.prisma.client.taskItem.groupBy({
      by: ['status'],
      where: { taskId },
      _count: { _all: true },
    });
    const out: TaskQueueStats = {
      total: 0,
      done: 0,
      failed: 0,
      skipped: 0,
      pending: 0,
      running: 0,
    };
    for (const r of rows) {
      const n = Number(r._count?._all ?? 0);
      out.total += n;
      if (r.status === 'done') out.done = n;
      else if (r.status === 'failed') out.failed = n;
      else if (r.status === 'skipped') out.skipped = n;
      else if (r.status === 'pending') out.pending = n;
      else if (r.status === 'running') out.running = n;
    }
    return out;
  }

  /**
   * 是否应当暂停消费。
   *
   * 两个来源：
   *   · 全局暂停（内存，调度器持有）—— 一次停掉所有任务
   *   · 单任务暂停（DB 的 `tasks.paused`）—— 重启后仍然有效
   */
  async isPaused(taskId: string): Promise<boolean> {
    if (this.scheduler.isGlobalPaused()) return true;
    const t = await this.prisma.client.task.findUnique({
      where: { id: taskId },
      select: { paused: true },
    });
    return !!t?.paused;
  }

  /**
   * 消费队列：**一次取一条，处理完再取下一条**。
   *
   * @param taskId  所属任务
   * @param handler 处理单个工作项，返回 done/failed/skipped
   * @param opts.phase      进度里显示的中文阶段名
   * @param opts.progressEvery 每多少个工作项汇报一次进度（同时刷心跳）
   */
  async drain(
    taskId: string,
    handler: (item: {
      id: number;
      key: string;
      seq: number;
    }) => Promise<TaskItemOutcome>,
    opts: {
      phase?: string;
      progressEvery?: number;
      /**
       * 每处理 N 个工作项调用一次（批量内存清理 / 限流冷却等）。
       *
       * 只做「第 N 条之后回调」，**不关心**回调里做什么 —— TaskRunner 不认识
       * 分析插件，具体动作由调用方用 `createBatchMemoryCleanup` 构造。
       * 回调抛错不中断任务（打 warn 继续），内存清理失败不该让几千场的任务失败。
       */
      batchBoundary?: {
        every: number;
        /** 为 true 时，handler 返回 `memoryHeavy: true` 的工作项也会立即触发一次边界 */
        triggerOnHeavy?: boolean;
        onBoundary: (info: {
          processed: number;
          total: number;
          /** `count` = 每 N 条；`heavy` = 重负载工作项即时触发 */
          reason?: 'count' | 'heavy';
        }) => Promise<void> | void;
      };
    } = {},
  ): Promise<TaskQueueStats> {
    const phase = opts.phase ?? '处理中';
    const progressEvery = opts.progressEvery ?? 5;
    const boundary = opts.batchBoundary;
    const every = boundary?.every && boundary.every > 0 ? boundary.every : 0;

    const total = await this.prisma.client.taskItem.count({
      where: { taskId },
    });
    let processed = 0;

    while (true) {
      // 取消检查：抛 AbortError 直接中断（不可逆的操作，用户显式点了取消）
      getCurrentTaskContext()?.checkCancelled();

      // 暂停：挂着等，不取下一个。每秒看一次 DB 的 paused 标记。
      // 这里用轮询而不是事件通知，是因为暂停可能来自另一个进程的 API 调用
      // （虽然目前同进程，但 DB 是唯一可靠的共享状态）。
      while (await this.isPaused(taskId)) {
        getCurrentTaskContext()?.checkCancelled();
        await this.sleep(1000);
      }

      const item = await this.prisma.client.taskItem.findFirst({
        where: { taskId, status: 'pending' },
        orderBy: { seq: 'asc' },
        select: { id: true, key: true, seq: true },
      });
      if (!item) break; // 队列空了

      await this.prisma.client.taskItem.update({
        where: { id: item.id },
        data: { status: 'running', startedAt: new Date() },
      });

      let outcome: TaskItemOutcome;
      try {
        outcome = await handler(item);
      } catch (error) {
        outcome = {
          status: 'failed',
          error: (error as Error)?.message ?? String(error),
        };
      }

      await this.prisma.client.taskItem.update({
        where: { id: item.id },
        data: {
          status: outcome.status,
          error: outcome.error ?? null,
          finishedAt: new Date(),
        },
      });

      processed++;

      const countDue = every > 0 && boundary && processed % every === 0;
      const heavyDue =
        !!boundary &&
        boundary.triggerOnHeavy === true &&
        outcome.memoryHeavy === true;
      if (countDue || heavyDue) {
        try {
          await boundary.onBoundary({
            processed,
            total,
            reason: countDue ? 'count' : 'heavy',
          });
        } catch (e) {
          this.logger.warn(
            `[任务] batchBoundary 回调失败（不影响任务）：${(e as Error)?.message ?? e}`,
          );
        }
      }

      if (processed % progressEvery === 0 || processed === total) {
        const s = await this.stats(taskId);
        const settled = s.done + s.failed + s.skipped;
        await getCurrentTaskContext()?.updateProgress(
          Math.round((settled / Math.max(total, 1)) * 100),
          { phase, done: settled, total },
        );
      }

      // 让出事件循环：单个工作项里常有 JSON.parse(30MB) 这类同步重活，
      // 不让出的话轮询和页面请求都排不上队。
      await this.yield();
    }

    return this.stats(taskId);
  }

  /**
   * 把**失败**的工作项重置为 pending，供调用方再 drain 一轮重试。
   *
   * 只重置 `failed`，**不动 `skipped`** —— skipped 是主动跳过的
   * （管线快筛 / 用户取消后收尾），重试时把它们一起重跑既浪费又违背语义。
   * （2026-12-16 前这里同时重置 failed+skipped，但全仓无调用方。）
   *
   * 返回被重置的条数（= 本轮要重试的数量）。
   */
  async retryFailed(taskId: string): Promise<number> {
    const r = await this.prisma.client.taskItem.updateMany({
      where: { taskId, status: 'failed' },
      data: {
        status: 'pending',
        error: null,
        startedAt: null,
        finishedAt: null,
      },
    });
    return r.count;
  }

  /** 进程崩溃后遗留的 running 行：标记为 failed，避免永远卡住 */
  async reapZombies(taskId: string): Promise<number> {
    const r = await this.prisma.client.taskItem.updateMany({
      where: { taskId, status: 'running' },
      data: {
        status: 'failed',
        error: '进程中断（未完成）',
        finishedAt: new Date(),
      },
    });
    return r.count;
  }

  private yield(): Promise<void> {
    return new Promise<void>((resolve) => setImmediate(resolve));
  }

  private sleep(ms: number): Promise<void> {
    return new Promise<void>((resolve) => setTimeout(resolve, ms));
  }
}
