import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Worker } from 'worker_threads';
import { cpus } from 'os';
import { existsSync } from 'fs';
import * as path from 'path';
import { RuntimeSettingService } from '../system/runtime-setting.service';
import { isBunRuntime } from '../common/runtime.util';

/**
 * 遥测解析 worker 池。
 *
 * ## 默认关闭（保留观察期至 2027-01-04）
 *
 * 实测（`architecture §8.5`）：全量重建时 worker 开 / 关的接口 p50 是 82ms vs 201ms、
 * 页面中位 595ms vs 986ms，但任务总时长 57 分钟 vs 35 分钟。也就是说它是
 * 「页面跟手 vs 任务更快」的取舍，没有一边倒的答案，所以做成运行期开关
 * （管理端「数据 → 比赛 → 解析性能」），**默认关闭**。
 *
 * 到期复盘：若届时仍无人开启，删掉这一整套 worker（约 600 行 + 池/降级逻辑）。
 * 详见 `docs/telemetry-io.md` 的决策记录。
 *
 * 把「读文件 + 解压 + JSON.parse」这三步同步 CPU 操作挪到独立线程，
 * 主线程只等服务结果。
 *
 * ## 为什么要池而不是每次 new Worker
 *
 * 创建一个 worker 约 30~50ms（加载 V8 隔离上下文 + 编译脚本）。
 * 几千场 × 40ms = 2 分钟纯浪费。池化后 worker 常驻，复用到进程退出。
 *
 * ## 并发度怎么定
 *
 * 默认 `min(2, cpus-1)`。
 *
 * 不取满核的原因是：worker 只负责「读 + 解压 + parse」，后续的写库和分析
 * 仍在主线程串行执行 —— worker 再多也堵在同一个出口。而每个 worker 处理
 * 30MB 事件数组时约占 100~150MB 堆，开太多会重演 OOM（之前崩在 1.5GB）。
 *
 * 可用环境变量覆盖：
 *
 * ```
 * TELEMETRY_WORKERS=4                 # 并发度
 * TELEMETRY_WORKER_TIMEOUT_MS=120000  # 单场超时（防止某个 worker 卡死）
 * ```
 *
 * ## 失败策略
 *
 * 任何异常（worker 崩溃、文件损坏、超时）都 reject 给调用方，
 * 由调用方决定降级 —— 不在这里静默回退到主线程，
 * 否则「偶尔卡一下」会变得难以定位。
 */
@Injectable()
export class TelemetryWorkerPool implements OnModuleDestroy, OnModuleInit {
  private readonly logger = new Logger(TelemetryWorkerPool.name);

  /** 当前并发度；0 = 不启用 worker（运行期可改，所以不是 readonly） */
  private size: number;
  private readonly timeoutMs: number;

  /** 存活的所有 worker */
  private readonly workers = new Set<Worker>();
  /** 空闲可用的 */
  private idle: Worker[] = [];
  /** worker 异常退出计数（堆超限 / 崩溃） */
  private crashes = 0;
  /**
   * 正在被主动回收的 worker。
   *
   * 运行期关闭开关 / 池收缩时会 `terminate()`，那也是 `exit` 事件 —— 不加这层标记
   * 就会被算进 `crashes`，把「我们自己关的」误报成「worker 崩了」。
   */
  private readonly retiring = new Set<Worker>();
  /** 池满时排队等 worker 的请求 */
  private waiting: Array<{
    filePath: string;
    resolve: (v: unknown[]) => void;
    reject: (e: Error) => void;
  }> = [];
  /** 进行中的请求，按 id 索引 */
  private readonly pending = new Map<
    number,
    {
      resolve: (v: unknown[]) => void;
      reject: (e: Error) => void;
      worker: Worker;
    }
  >();

  private seq = 0;
  private destroying = false;

  /** env 显式指定的并发度（0 = 未指定）。运行期开关打开时按它或 1 起池 */
  private readonly envWorkers: number;
  private readonly cpusCount = cpus().length;

  constructor(private readonly runtime: RuntimeSettingService) {
    const cpusCount = this.cpusCount;
    const configured = Number(process.env.TELEMETRY_WORKERS ?? 0);
    this.envWorkers = configured > 0 ? Math.max(1, Math.min(configured, 8)) : 0;
    /**
     * **默认 0 = 不启用 worker**（2026-12-04 起）。
     *
     * 实测（`tools/bench-telemetry-io.mjs` + `tools/latency-probe.mjs`）：
     *
     * | | 单场 | HTTP p99（批量跑的时候） |
     * |---|---:|---:|
     * | worker 开 | 697ms | 305ms |
     * | worker 关（主线程直读） | **273ms** | **252ms** |
     *
     * 跨线程回传 30MB / 4.8 万个事件对象要 300~450ms，比主线程读+解压+parse 的 273ms
     * 还长，还多一次 IPC —— worker 两头都不占优。要开回来：`TELEMETRY_WORKERS=1`。
     *
     * 真要同时改善两个指标，得让 worker 只回传裁剪后的数据（2~3MB），那是另一件事。
     */
    const auto = 0;

    // ## 显式指定时尊重调用方，但**不要对带分析的任务调大**
    //
    // 原来一律 `Math.min(configured||2, cpus-1)`，2 核机器上永远只有 1 个。
    // 现在允许显式覆盖，只做一个硬上限（防止误设成 100 把内存打爆）。
    //
    // ### ⚠️ 实测：2 个 worker 对「跑分析的全量重解析」是有害的
    // （下表是 2026-11 的实验记录，当时的临时任务类型叫 `reparse_all`，
    //   现在是 `pipeline_analyze` + `{ scope:"all" }`）
    //
    // | 任务 | 1 worker | 2 workers |
    // |---|---|---|
    // | reparse_kill_events（不跑分析） | 1.0 场/秒 | **1.45 场/秒**（快 45%） |
    // | reparse_all（跑分析） | 1.0 场/秒 | **1.0 场/秒**（无提升） |
    // | reparse_all 的内存 | ~900MB | **1418MB 且持续涨**（20 秒 +150MB） |
    //
    // 原因：`TaskRunner.drain` 是**串行**的 —— 一次只发一个解析请求，
    // 第二个 worker 根本没有活干。而它持有的一份 30MB 事件数组不会释放，
    // 于是纯亏内存，最终会撞上 1.5GB 的 OOM 线。
    //
    // `reparse_kill_events` 能快，是因为它的 handler 更轻（不跑分析），
    // worker 周转快，多一个 worker 可以掩盖池里 `release` 的延迟。
    //
    // **结论：带分析的任务保持默认（1 个）**。要真正提速得让 drain 支持
    // 预取（解析 N+1 时主线程处理 N），那是另一处改动。
    //
    // 代价参考：每个 worker 处理 30MB 数组时约占 100~150MB 堆。
    const HARD_LIMIT = 8;
    this.size =
      configured > 0 ? Math.max(1, Math.min(configured, HARD_LIMIT)) : auto;

    this.timeoutMs = Number(process.env.TELEMETRY_WORKER_TIMEOUT_MS ?? 120_000);

    this.logState();
  }

  /**
   * 启动时按**运行期开关**决定要不要起 worker。
   *
   * 优先级：库里的 `telemetry.worker.enabled`（管理端可改）> 默认关闭。
   * `.env` 的 `TELEMETRY_WORKERS` 只用于指定并发度，不再决定开关。
   */
  async onModuleInit(): Promise<void> {
    const on = this.runtime.getBool('telemetry.worker.enabled', false);
    this.applyEnabled(on, 'startup');
  }

  /** 当前是否启用 worker（reader 用它决定走哪条读路径） */
  get enabled(): boolean {
    return this.size > 0;
  }

  /**
   * 运行期开关（管理端 PUT /pubg/settings/telemetry）。
   *
   * 打开：按 env 指定值或 1 起池，**worker 仍按需创建**（首次 parse 时才 spawn）。
   * 关闭：size 归零，杀掉空闲 worker、拒绝排队请求；正在跑的 worker 会把手上的
   * 那场跑完，release 时因为 size=0 被回收。
   */
  applyEnabled(on: boolean, by = 'runtime'): void {
    if (on) {
      if (this.size === 0) {
        this.size =
          this.envWorkers || Math.min(2, Math.max(1, this.cpusCount - 1));
      }
    } else {
      this.size = 0;
      for (const w of this.idle) {
        this.retiring.add(w);
        w.terminate().catch(() => undefined);
      }
      this.idle = [];
      for (const waiter of this.waiting) {
        waiter.reject(new Error('worker 已被关闭（运行期开关）'));
      }
      this.waiting = [];
    }
    this.logState(by);
  }

  private logState(by = ''): void {
    if (this.size === 0) {
      this.logger.log(
        `遥测解析：worker 关闭${by ? `（${by}）` : ''} → 走主线程直读` +
          `（管理端「数据」页可切换）`,
      );
    } else {
      const isBun = isBunRuntime();
      const maxOldMb = Number(process.env.TELEMETRY_WORKER_MAX_OLD_MB ?? 256);
      if (isBun) {
        this.logger.warn(
          'Bun 运行时忽略 worker_threads.resourceLimits：TELEMETRY_WORKER_MAX_OLD_MB ' +
            '不会限制 worker 堆；启用 worker 时请用容器内存限制并监控 RSS 兜底',
        );
      }
      this.logger.log(
        `遥测解析 worker 池：并发 ${this.size}（CPU ${this.cpusCount} 核）${by ? `（${by}）` : ''}，` +
          `单场上限 ${this.timeoutMs}ms，` +
          (isBun
            ? '堆上限不生效（Bun 忽略 resourceLimits）'
            : `堆上限 ${maxOldMb}MB`),
      );
    }
  }

  /** 给监控/日志用 */
  get stats(): {
    size: number;
    alive: number;
    idle: number;
    waiting: number;
    inflight: number;
    /** worker 异常退出次数（Node 下多为堆超限；Bun 下不是 resourceLimits 触发） */
    crashes: number;
    maxOldMb: number;
    /** 运行时是否执行 worker resourceLimits（Bun 为 false） */
    limitsEnforced: boolean;
  } {
    return {
      size: this.size,
      alive: this.workers.size,
      idle: this.idle.length,
      waiting: this.waiting.length,
      inflight: this.pending.size,
      crashes: this.crashes,
      maxOldMb: Number(process.env.TELEMETRY_WORKER_MAX_OLD_MB ?? 256),
      limitsEnforced: !isBunRuntime(),
    };
  }

  /**
   * 解析一个遥测文件，返回事件数组。
   *
   * 返回的对象与「主线程直接 `JSON.parse` 出来」完全一致 ——
   * worker 不过滤、不加工，零信息损失。
   */
  async parse(filePath: string): Promise<unknown[]> {
    if (this.destroying) throw new Error('worker 池正在关闭');
    // size=0 时 `waiting` 队列永远没人消费，直接抛比挂死好排查
    if (this.size === 0) {
      throw new Error(
        'worker 已禁用（TELEMETRY_WORKERS 未设置或为 0）：请用 TelemetryReaderService.read()（主线程直读）',
      );
    }

    // ① 有现成空闲的，直接用
    const ready = this.idle.pop();
    if (ready) return this.runOn(ready, filePath);

    // ② 还没到并发上限，新建一个
    if (this.workers.size < this.size)
      return this.runOn(this.create(), filePath);

    // ③ 都在忙 —— 排队
    return new Promise<unknown[]>((resolve, reject) => {
      this.waiting.push({ filePath, resolve, reject });
    });
  }

  async onModuleDestroy(): Promise<void> {
    this.destroying = true;

    for (const waiter of this.waiting) {
      waiter.reject(new Error('worker 池已关闭'));
    }
    this.waiting = [];

    for (const req of this.pending.values()) {
      req.reject(new Error('worker 池已关闭'));
    }
    this.pending.clear();

    await Promise.all(
      [...this.workers].map((w) => w.terminate().catch(() => undefined)),
    );
    this.workers.clear();
    this.idle = [];
  }

  // ============================================================
  // 内部
  // ============================================================

  private create(): Worker {
    // ⚠️ 文件名必须和 src/telemetry/parser.worker.ts 一致。
    //
    // 这里是个字符串路径，`tsc` 查不出拼写错误 —— 目录重构时文件从
    // `telemetry-parser.worker.ts` 改名成 `parser.worker.ts`，这行没跟着改，
    // 结果整个 worker 池静默失效：每次解析都 `Cannot find module` →
    // 降级到主线程 gunzip + JSON.parse（阻塞 600ms/场），而功能看起来完全正常。
    //
    // 所以加一层启动自检（见下方 existsSync），路径错了直接抛出来。
    // 2026-12 Bun 迁移后生产直跑 src/main.ts（不构建 dist）：
    // Bun 的 worker_threads 可直接加载 .ts worker，优先找同目录 parser.worker.ts，
    // 运行 tsc 产物（dist/telemetry）时回退 parser.worker.js。
    const workerTs = path.join(__dirname, 'parser.worker.ts');
    const workerJs = path.join(__dirname, 'parser.worker.js');
    const workerPath = existsSync(workerTs) ? workerTs : workerJs;
    if (!existsSync(workerPath)) {
      throw new Error(
        `遥测 worker 脚本不存在：${workerPath}。` +
          `检查 src/telemetry/parser.worker.ts 是否被改名 —— ` +
          `这里的文件名是字符串，tsc 不会帮你查。`,
      );
    }
    /**
     * worker 的堆上限（**仅 Node/V8 生效**）。
     *
     * 不加限制时 worker 的 V8 堆只增不减（它和主 isolate 各算各的），
     * 处理 30MB 数组时实测 100~150MB 起步，异常情况下能涨到几百 MB，
     * 而这部分**不体现在主线程的 `heapTotal` 里**，排查时很容易漏掉。
     *
     * 256MB 是「够用 + 一旦失控立刻暴露」的折中：超限时 worker 以
     * ERR_WORKER_OUT_OF_MEMORY 退出，`TelemetryReaderService` 有降级主线程的兜底，
     * 不会让整场解析失败（但会慢，所以 `stats.crashes` 要盯）。
     *
     * **Bun 会忽略 `resourceLimits`**（实测分配 200MB+ 不退出），
     * 因此生产 Bun 下该上限不生效，只能依赖容器 cgroup 与 RSS 监控；
     * `stats.limitsEnforced` 会明确返回 false，worker 默认关闭。
     */
    const maxOldMb = Number(process.env.TELEMETRY_WORKER_MAX_OLD_MB ?? 256);
    const worker = new Worker(workerPath, {
      resourceLimits: {
        maxOldGenerationSizeMb: maxOldMb,
        // 新生代给小一点：worker 里几乎全是「解析完立刻返回」的短命对象
        maxYoungGenerationSizeMb: Number(
          process.env.TELEMETRY_WORKER_MAX_YOUNG_MB ?? 32,
        ),
      },
    });

    this.workers.add(worker);

    worker.on(
      'message',
      (msg: {
        id: number;
        ok: boolean;
        events?: unknown[];
        error?: string;
        detail?: string;
      }) => {
        const req = this.pending.get(msg.id);
        if (!req) return; // 超时后迟到的响应，忽略
        this.pending.delete(msg.id);

        // detail 只在 READ_PROFILE=1 时由 worker 填，平时是 undefined
        if (msg.detail) this.logger.log(`[worker 分段] ${msg.detail}`);

        if (msg.ok) req.resolve(msg.events ?? []);
        else req.reject(new Error(msg.error || '未知解析错误'));

        // 延后释放，避免「release → 立刻处理下一个 → 同步递归」把栈打深
        setImmediate(() => this.release(worker));
      },
    );

    worker.on('error', (err) => {
      this.logger.error(`worker 运行时错误：${err.message}`);
      this.failWorker(worker, err);
    });

    worker.on('exit', (code) => {
      // 异常退出（含 ERR_WORKER_OUT_OF_MEMORY）计数，供监控判断上限是否过紧
      if (this.retiring.has(worker)) {
        this.retiring.delete(worker);
      } else if (!this.destroying) {
        this.crashes += 1;
        const limitNote = isBunRuntime()
          ? '（Bun 忽略 worker resourceLimits，本次异常退出不是堆上限触发）'
          : `，堆上限 ${process.env.TELEMETRY_WORKER_MAX_OLD_MB ?? 256}MB —— ` +
            `若非 0 且持续增长，说明上限给小了，用 TELEMETRY_WORKER_MAX_OLD_MB 调大`;
        this.logger.warn(
          `[worker 池] 解析 worker 异常退出（第 ${this.crashes} 次）${limitNote}`,
        );
      }
      // 正常退出（terminate）时 already removed
      if (!this.workers.has(worker)) return;
      this.failWorker(worker, new Error(`worker 退出（code=${code}）`));
    });

    return worker;
  }

  /** worker 挂了：清掉它的请求，从池里移除，必要时补位 */
  private failWorker(worker: Worker, err: Error): void {
    this.workers.delete(worker);
    this.idle = this.idle.filter((w) => w !== worker);

    for (const [id, req] of this.pending) {
      if (req.worker === worker) {
        this.pending.delete(id);
        req.reject(err);
      }
    }

    worker.terminate().catch(() => undefined);

    // 还有人在排队、且池没满 → 补一个继续干活
    if (
      !this.destroying &&
      this.waiting.length > 0 &&
      this.workers.size < this.size
    ) {
      const next = this.waiting.shift()!;
      this.runOn(this.create(), next.filePath).then(next.resolve, next.reject);
    }
  }

  /** 归还 worker：优先直接交给排队者，否则放回空闲表 */
  private release(worker: Worker): void {
    if (this.destroying || !this.workers.has(worker)) return;

    // 运行期被关掉了：手上的活干完就回收，不再复用
    if (this.size === 0) {
      this.retiring.add(worker);
      worker.terminate().catch(() => undefined);
      return;
    }

    const next = this.waiting.shift();
    if (next) {
      this.runOn(worker, next.filePath).then(next.resolve, next.reject);
      return;
    }
    this.idle.push(worker);
  }

  private runOn(worker: Worker, filePath: string): Promise<unknown[]> {
    const id = ++this.seq;

    return new Promise<unknown[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        // 超时的 worker 状态不可信，直接杀掉重建
        this.failWorker(
          worker,
          new Error(`解析超时（>${this.timeoutMs}ms）：${filePath}`),
        );
      }, this.timeoutMs);

      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
        worker,
      });

      worker.postMessage({ id, filePath });
    });
  }
}
