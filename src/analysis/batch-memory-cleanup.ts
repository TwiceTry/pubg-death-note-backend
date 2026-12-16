import { forceGc } from '../common/runtime.util';

/** 只要一个 `log(message)` 就够（Nest Logger / DualOutputLoggerService 都满足） */
export interface BatchLogSink {
  log(message: string): void;
}

/**
 * 批量任务的内存清理（do 一次：flush → release → GC → 采样日志）。
 *
 * ## 为什么要有这个类
 *
 * 内存清理的节奏原来散落在 4 个批量入口里（pipeline 每 20 场、
 * generation 每 10 场、reparse 没有、sync 只 flush），而且 GC 还散落在
 * 插件内部（`SnipingIngestService.releaseDetector()` / `sweepDetectors()` 里
 * 各自 `Bun.gc(true)`），于是一个 20 场周期会 full GC 两次。
 *
 * 现在的责任划分：
 *
 * ```
 * 插件（数据层）     只丢自己的引用、flush 落库          —— 不 GC
 * 批量边界（本类）   flush → release → forceGc → 采样    —— 唯一 GC 责任方
 * 定时器 sweep       只清过期项                          —— 不 GC
 * ```
 */
export interface BatchMemoryRunner {
  flushAllStates(): Promise<void>;
  releaseAllResources(): void;
}

export interface BatchMemoryInfo {
  /** 已处理（任务进度）的条数，只用于日志 */
  processed: number;
  skipped?: number;
  failed?: number;
}

export interface BatchMemoryCleanupOptions {
  /** 每多少个工作项执行一次（由 TaskRunner / 调用方计数） */
  every: number;
  /** 日志前缀，如「管线」→ `[管线] ...` */
  label?: string;
  /** 释放后是否强制 GC（默认 true） */
  gc?: boolean;
  /**
   * 清理之后再做的业务动作（例如 generation 的 API 限流冷却）。
   * 异常会向上抛给调用方——内存清理本身不吞异常以外的业务错误。
   */
  after?: (info: BatchMemoryInfo) => Promise<void> | void;
}

/**
 * 创建批量内存清理钩子。
 *
 * 返回值有两部分：
 *   · `every`：建议的清理间隔（调用方传给它自己的 `batchBoundary.every`）
 *   · `hook(info)`：执行一次清理
 */
export function createBatchMemoryCleanup(
  runner: BatchMemoryRunner,
  logger: BatchLogSink,
  opts: BatchMemoryCleanupOptions,
): { every: number; hook: (info: BatchMemoryInfo) => Promise<void> } {
  const label = opts.label ?? '批处理';
  const mb = (x: number) => Math.round(x / 1024 / 1024);

  const hook = async (info: BatchMemoryInfo): Promise<void> => {
    // 先采样（GC 前），再 flush/release，再 GC，最后采「GC 后」的样本。
    // 原来 pipeline 是先取 memoryUsage 再 forceGc，日志却写「GC 后」——
    // 那打印的其实是两次 GC 之间的数据，基准口径因此失真。
    const before = process.memoryUsage();
    await runner.flushAllStates();
    runner.releaseAllResources();
    const gcOk = opts.gc === false ? false : forceGc();
    const after = process.memoryUsage();

    logger.log(
      `[${label}] ${info.processed} 场` +
        (info.skipped ? `（跳过 ${info.skipped}）` : '') +
        (info.failed ? `（失败 ${info.failed}）` : '') +
        `${gcOk ? 'GC 后' : '未 GC（当前运行时无可用 GC）'} ` +
        `RSS ${mb(after.rss)}MB / heap ${mb(after.heapUsed)}MB/${mb(after.heapTotal)}MB / ` +
        `external ${mb(after.external)}MB / arrayBuffers ${mb(after.arrayBuffers)}MB` +
        `（GC 前 RSS ${mb(before.rss)}MB / heap ${mb(before.heapUsed)}MB）`,
    );

    if (opts.after) await opts.after(info);
  };

  return { every: opts.every, hook };
}
