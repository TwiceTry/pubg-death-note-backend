import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Worker } from 'worker_threads';
import { cpus } from 'os';
import * as path from 'path';
import { setTelemetryWorkerPool } from '../common/telemetry-io';

/**
 * 遥测解析 worker 池。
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
export class TelemetryWorkerPool implements OnModuleDestroy {
  private readonly logger = new Logger(TelemetryWorkerPool.name);

  private readonly size: number;
  private readonly timeoutMs: number;

  /** 存活的所有 worker */
  private readonly workers = new Set<Worker>();
  /** 空闲可用的 */
  private idle: Worker[] = [];
  /** 池满时排队等 worker 的请求 */
  private waiting: Array<{
    filePath: string;
    resolve: (v: unknown[]) => void;
    reject: (e: Error) => void;
  }> = [];
  /** 进行中的请求，按 id 索引 */
  private readonly pending = new Map<
    number,
    { resolve: (v: unknown[]) => void; reject: (e: Error) => void; worker: Worker }
  >();

  private seq = 0;
  private destroying = false;

  constructor() {
    const cpusCount = cpus().length;
    const configured = Number(process.env.TELEMETRY_WORKERS ?? 0);
    const upper = Math.max(1, cpusCount - 1);
    this.size = Math.max(1, Math.min(configured || 2, upper));

    this.timeoutMs = Number(process.env.TELEMETRY_WORKER_TIMEOUT_MS ?? 120_000);

    this.logger.log(
      `遥测解析 worker 池：并发 ${this.size}（CPU ${cpusCount} 核），单场上限 ${this.timeoutMs}ms`,
    );

    // 注册到 telemetry-io，让 readTelemetryFileAsync 自动走 worker。
    // 用结构化类型注册而不是被 io 反向 import，避免循环依赖。
    setTelemetryWorkerPool(this);
  }

  /** 给监控/日志用 */
  get stats(): { size: number; alive: number; idle: number; waiting: number; inflight: number } {
    return {
      size: this.size,
      alive: this.workers.size,
      idle: this.idle.length,
      waiting: this.waiting.length,
      inflight: this.pending.size,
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

    // ① 有现成空闲的，直接用
    const ready = this.idle.pop();
    if (ready) return this.runOn(ready, filePath);

    // ② 还没到并发上限，新建一个
    if (this.workers.size < this.size) return this.runOn(this.create(), filePath);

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

    await Promise.all([...this.workers].map((w) => w.terminate().catch(() => undefined)));
    this.workers.clear();
    this.idle = [];
  }

  // ============================================================
  // 内部
  // ============================================================

  private create(): Worker {
    const workerPath = path.join(__dirname, 'telemetry-parser.worker.js');
    const worker = new Worker(workerPath);

    this.workers.add(worker);

    worker.on('message', (msg: { id: number; ok: boolean; events?: unknown[]; error?: string }) => {
      const req = this.pending.get(msg.id);
      if (!req) return; // 超时后迟到的响应，忽略
      this.pending.delete(msg.id);

      if (msg.ok) req.resolve(msg.events ?? []);
      else req.reject(new Error(msg.error || '未知解析错误'));

      // 延后释放，避免「release → 立刻处理下一个 → 同步递归」把栈打深
      setImmediate(() => this.release(worker));
    });

    worker.on('error', (err) => {
      this.logger.error(`worker 运行时错误：${err.message}`);
      this.failWorker(worker, err);
    });

    worker.on('exit', (code) => {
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
    if (!this.destroying && this.waiting.length > 0 && this.workers.size < this.size) {
      const next = this.waiting.shift()!;
      this.runOn(this.create(), next.filePath).then(next.resolve, next.reject);
    }
  }

  /** 归还 worker：优先直接交给排队者，否则放回空闲表 */
  private release(worker: Worker): void {
    if (this.destroying || !this.workers.has(worker)) return;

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
        this.failWorker(worker, new Error(`解析超时（>${this.timeoutMs}ms）：${filePath}`));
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
