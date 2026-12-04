import { Injectable, Logger } from '@nestjs/common';
import { resolveTelemetryFile, readTelemetryFileAsync } from './io';
import { TelemetryWorkerPool } from './worker-pool.service';

/** 一次读取的结果与元信息 */
export interface TelemetryReadResult {
  events: unknown[];
  /** 谁实际读的：worker（正常） / main（降级） */
  via: 'worker' | 'main';
  /** 从发起到拿到数据的墙钟耗时 */
  ms: number;
}

/**
 * 遥测读取的唯一入口（异步）。
 *
 * ## 为什么要有这一层
 *
 * 之前的写法是「工具函数 + 模块级单例注册」：
 *
 * ```ts
 * // telemetry-io.ts
 * let workerPool = null;
 * export function setTelemetryWorkerPool(p) { workerPool = p }
 * export async function readTelemetryFileAsync(path) {
 *   if (workerPool) { ... }   // 全局可变状态
 * }
 * ```
 *
 * 问题：
 *
 * · **全局可变状态** —— 谁都能改，测试之间会串味
 * · **职责混杂** —— 一个工具函数里塞了「路径解析 + worker 调度 + 降级 + 主线程兜底」
 * · **无法观察** —— 降级发生时除了 console.warn 没有任何途径知道
 *
 * 现在收成一个注入式服务，对外只有三个方法，语义清晰：
 *
 * | 方法 | 行为 | 用在哪 |
 * |---|---|---|
 * | `read()` | **主线程直读（默认）**；开关打开时才走 worker，worker 失败再降级 | **业务默认** |
 * | `readStrict()` | 只走 worker，失败抛异常（worker 关闭时直接抛） | 排查「为什么这么慢」 |
 * | `readStream()` | 批量读取 + 预取，保持输入顺序 | 几千场的批处理 |
 *
 * ## 为什么 `readStream` 重要
 *
 * `for (const id of ids) { const d = await read(id); ... }` 是「串行等待」：
 *
 * ```
 * [解析 610ms][处理 42ms][解析 610ms][处理 42ms]
 * ```
 *
 * worker 在解析第二场时，主线程其实在摸鱼（已处理完第一场）。
 * `readStream` 用滑动窗口预取，把两段重叠起来：
 *
 * ```
 * [解析 N  ][解析 N+1][解析 N+2]
 *       [处理 N  ][处理 N+1]
 * ```
 *
 * ## 预取的前提（2026-12 补）
 *
 * 上面那张重叠图只在「主线程的处理工作」与「worker 的解析」真正并行时才成立。
 * 而回传那一步（30MB 对象图的结构化克隆，实测 300~450ms）是**钉住主线程**的：
 * 预取到的那一刻，worker 已经解析完了，但主线程要先把上一场克隆完才腾得出手。
 *
 * 实测窗口 = 池大小 × 2 与串行几乎无差（640ms vs 653ms/场）—— 所以别指望预取
 * 能把这段消化掉；要真提速，得让回传不再是「整块克隆」（见 parser.worker.ts 的头部讨论）。
 *
 * 单 worker 时提速有限（解析占 94%），但 worker 池有多个时收益明显 ——
 * 解析 N、N+1、N+2 可以真正并行。
 *
 * 窗口大小取 `池大小 × 2`：既能让 worker 不空转，又不会把太多
 * 30MB 的事件数组同时留在内存里。
 */
@Injectable()
export class TelemetryReaderService {
  private readonly logger = new Logger(TelemetryReaderService.name);

  /** 降级次数 —— 用来观察「worker 是不是在偷偷失败」 */
  private fallbackCount = 0;

  constructor(private readonly pool: TelemetryWorkerPool) {}

  /** 池状态 + 降级计数，给管理端/健康检查用 */
  get stats(): {
    pool: {
      size: number;
      alive: number;
      idle: number;
      waiting: number;
      inflight: number;
    };
    fallbacks: number;
  } {
    return { pool: this.pool.stats, fallbacks: this.fallbackCount };
  }

  /**
   * 读取遥测（**业务默认入口**）。
   *
   * **默认主线程直读**；只有运行期开关打开（`telemetry.worker.enabled`）时才走 worker，
   * worker 不可用或解析失败再降级回主线程，保证功能不中断。
   * 降级会记 warn 并累加计数 —— 「偶尔卡一下」必须有迹可循。
   */
  async read(filePath: string): Promise<TelemetryReadResult> {
    const target = resolveTelemetryFile(filePath) ?? filePath;
    const started = Date.now();

    /**
     * 应急/对照开关：`TELEMETRY_WORKERS=0` → 完全不走 worker，直接主线程异步读。
     *
     * 存在的理由：worker 的收益一直是「阻塞形状」而不是「吞吐」——实测 worker 全链路
     * 比主线程直读慢 2.3 倍（见 `docs/architecture.md` §8.5 与
     * `tools/bench-telemetry-io.mjs`）。夜间批量任务没人访问时，直读的总时长更短。
     * 另外 worker 自身出问题时，这个开关也是最快的止血手段。
     */
    // 池大小为 0 = 未启用 worker（默认）。`TELEMETRY_WORKERS=1` 才走 worker。
    if (this.pool.stats.size === 0) {
      const events = await readTelemetryFileAsync(target);
      return { events, via: 'main', ms: Date.now() - started };
    }

    try {
      const events = await this.pool.parse(target);
      return { events, via: 'worker', ms: Date.now() - started };
    } catch (error) {
      this.fallbackCount++;
      this.logger.warn(
        `worker 解析失败，降级主线程：${target} —— ${(error as Error)?.message ?? error}`,
      );

      const events = await readTelemetryFileAsync(target);
      return { events, via: 'main', ms: Date.now() - started };
    }
  }

  /**
   * 读取遥测（**严格模式**）。
   *
   * 只走 worker，任何失败直接抛。用于：
   * · 排查「为什么这个任务这么慢」（是不是一直在降级）
   * · 压测 worker 池
   */
  async readStrict(filePath: string): Promise<TelemetryReadResult> {
    const target = resolveTelemetryFile(filePath) ?? filePath;
    const started = Date.now();
    const events = await this.pool.parse(target);
    return { events, via: 'worker', ms: Date.now() - started };
  }

  /**
   * 批量读取（**滑动窗口预取**）。
   *
   * 保持输入顺序产出，但内部最多同时有 `池大小 × 2` 个读取在飞 ——
   * 这样 worker 不会因为「主线程正在处理上一场」而空转。
   *
   * 用法（替代 for-await 的串行写法）：
   *
   * ```ts
   * for await (const { filePath, result } of reader.readStream(paths)) {
   *   await handle(filePath, result.events);   // 这期间下一场已经在解析了
   * }
   * ```
   *
   * **注意内存**：窗口越大，同时驻留的 30MB 事件数组越多。
   * 默认 `池大小 × 2`，单 worker 时最多 2 份。
   */
  async *readStream(
    filePaths: string[],
  ): AsyncGenerator<{ filePath: string; result: TelemetryReadResult }> {
    const windowSize = Math.max(1, this.pool.stats.size * 2);

    // 在飞的任务：(索引, Promise)
    const inflight: Array<
      Promise<{ filePath: string; result: TelemetryReadResult }>
    > = [];
    let next = 0;

    const launch = (index: number) => {
      const p = filePaths[index];
      return this.read(p).then((result) => ({ filePath: p, result }));
    };

    // 预填窗口
    while (next < filePaths.length && inflight.length < windowSize) {
      inflight.push(launch(next++));
    }

    while (inflight.length > 0) {
      // 按顺序消费最早发出的那个（保证顺序与输入一致）
      const settled = await inflight.shift()!;

      // 消费的同时补一个新任务，让 worker 始终有活干
      if (next < filePaths.length) {
        inflight.push(launch(next++));
      }

      yield settled;
    }
  }
}
