import { Inject, Injectable, Optional, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import {
  AnalyzerRunResult,
  MatchAnalysisContext,
  MatchAnalyzer,
  MATCH_ANALYZERS,
} from './analyzer.interface';

/** 落库的轻量上下文（不含遥测 / matchData，那些太大） */
interface JobPayload {
  playedAt?: number | null;
  dataPath?: string | null;
}

/**
 * 赛后分析管线（同步模块 + 异步模块队列）。
 *
 * 异步任务会落库到 `analysis_jobs`：
 * - 进程重启时把上次残留的 running 重置为 pending，然后续跑
 * - 每 30s 从库里补捞 pending，防止内存队列丢失任务
 * - `(matchId, analyzer)` 唯一，重复解析不会产生重复任务
 */
@Injectable()
export class AnalysisRunnerService implements OnModuleInit, OnModuleDestroy {
  private readonly analyzers: MatchAnalyzer[] = [];

  /** 待执行的任务 id（只是数据库的缓存窗口，真身都在库里） */
  private readonly queue: string[] = [];
  private readonly queued = new Set<string>();
  private runningAsync = 0;

  /**
   * 异步模块的并发数。
   *
   * 从 2 降到 1：状态存储从「每场写一个 gz 文件」改成「每场写 DB 行」之后，
   * 每场的事务里多了 sniper_suspect_state 的多行 UPSERT 和 detector_stats，
   * 事务变长、持锁更久。SQLite 是单写者，两个 ingest 并发时
   * parseAndSaveKillEvents 的大事务会开始报 P1008（数据库超时），
   * 最终把进程带崩。
   *
   * 重建本来就是顺序的（3606 场无失败），串行化不影响正确性，
   * 只是并发收益本来就不大（单场主要成本是遥测解压，不是写库）。
   */
  private readonly MAX_ASYNC_CONCURRENCY = 1;
  private readonly MAX_QUEUE_SIZE = 120;
  private readonly SWEEP_INTERVAL_MS = 30_000;
  private readonly MAX_ATTEMPTS = 3;

  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(MATCH_ANALYZERS) analyzers: MatchAnalyzer[] = [],
    private readonly logger: DualOutputLoggerService,
  ) {
    this.analyzers = [...(analyzers || [])].sort((a, b) => a.order - b.order);
    if (this.analyzers.length) {
      this.logger.log(
        `[分析管线] 已注册 ${this.analyzers.length} 个模块：` +
          this.analyzers.map((a) => `${a.order}.${a.name}${a.mode === 'async' ? '(异步)' : ''}`).join(' → '),
      );
    }
  }

  async onModuleInit(): Promise<void> {
    // 上次进程退出时正在跑的任务：状态停在 running，永远没人管了，重置回 pending
    try {
      const reset = await this.prisma.analysisJob.updateMany({
        where: { status: 'running' },
        data: { status: 'pending' },
      });
      if (reset.count) {
        this.logger.log(`[分析管线] 恢复 ${reset.count} 个中断的异步任务`);
      }
    } catch (e) {
      this.logger.warn(`[分析管线] 恢复中断任务失败：${(e as Error)?.message ?? e}`);
    }

    await this.loadPending();

    this.sweepTimer = setInterval(() => {
      void this.loadPending();
    }, this.SWEEP_INTERVAL_MS);
    if (typeof (this.sweepTimer as any).unref === 'function') {
      (this.sweepTimer as any).unref();
    }
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  /** 运行时追加模块（例如按配置动态启用） */
  register(analyzer: MatchAnalyzer): void {
    this.analyzers.push(analyzer);
    this.analyzers.sort((a, b) => a.order - b.order);
    this.logger.log(`[分析管线] 动态注册 ${analyzer.name}（order=${analyzer.order}）`);
  }

  list(): Array<{ name: string; order: number; enabled: boolean; mode: string }> {
    return this.analyzers.map((a) => ({
      name: a.name,
      order: a.order,
      enabled: a.enabled !== false,
      mode: a.mode ?? 'sync',
    }));
  }

  queueStatus(): { pending: number; running: number } {
    return { pending: this.queue.length, running: this.runningAsync };
  }

  /**
   * 依次执行：同步模块当场跑完，异步模块写入队列后立即返回。
   */
  async runAll(ctx: MatchAnalysisContext): Promise<AnalyzerRunResult[]> {
    const results: AnalyzerRunResult[] = [];
    const hasTelemetry = !!ctx.telemetryEvents?.length;

    for (const a of this.analyzers) {
      if (a.enabled === false) continue;

      // ---- 异步模块：落库排队，不阻塞主流程 ----
      if (a.mode === 'async') {
        const ok = await this.enqueue(a, ctx);
        results.push({ name: a.name, ok, ms: 0, queued: ok });
        continue;
      }

      // ---- 同步模块：串行执行 ----
      if (a.needsTelemetry !== false && !hasTelemetry) continue;

      const t0 = Date.now();
      try {
        await a.analyze(ctx);
        results.push({ name: a.name, ok: true, ms: Date.now() - t0 });
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e);
        results.push({ name: a.name, ok: false, ms: Date.now() - t0, error: msg });
        // 带上调用栈：Prisma 的参数错误常常只有 "Code: N/A / Message: N/A"，
        // 不打印栈就不知道是哪条查询炸的。
        const stack = ((e as Error)?.stack ?? '').split('\n').slice(1, 5).join(' | ');
        this.logger.warn(`[分析管线] ${a.name} 失败（不影响主流程）：${msg}${stack ? ' @ ' + stack : ''}`);
      }
    }

    if (results.length) {
      const brief = results
        .map((r) => `${r.name}${r.queued ? '⏳' : r.ok ? '' : '✗'}(${r.queued ? '入队' : r.ms + 'ms'})`)
        .join(' ');
      this.logger.log(`[分析管线] ${ctx.matchId.slice(0, 8)} 完成：${brief}`);
    }
    return results;
  }

  /**
   * 入队：先落库（幂等），再放进内存队列。
   *
   * 只保留轻量上下文——telemetryEvents 会被主流程清空，
   * 带引用进来等于给模块一个空数组。需要遥测的模块用 dataPath 自己读。
   */
  private async enqueue(analyzer: MatchAnalyzer, ctx: MatchAnalysisContext): Promise<boolean> {
    const payload: JobPayload = {
      playedAt: ctx.playedAt ?? null,
      dataPath: ctx.dataPath ?? null,
    };

    try {
      const job = await this.prisma.analysisJob.upsert({
        where: { matchId_analyzer: { matchId: ctx.matchId, analyzer: analyzer.name } },
        create: {
          matchId: ctx.matchId,
          analyzer: analyzer.name,
          status: 'pending',
          payload: JSON.stringify(payload),
        },
        // 之前失败过或已完成的任务，重新解析时再次排队
        update: {
          status: 'pending',
          payload: JSON.stringify(payload),
          lastError: null,
        },
        select: { id: true },
      });
      this.pushQueue(job.id);
      return true;
    } catch (e) {
      // 落库失败不影响功能：退回纯内存执行
      this.logger.warn(
        `[分析管线] 任务落库失败，改为内存执行：${(e as Error)?.message ?? e}`,
      );
      return false;
    }
  }

  /** 手动重试单条（管理后台用）：failed/pending → 重新排队 */
  async retryJob(id: string): Promise<boolean> {
    const job = await this.prisma.analysisJob.findUnique({ where: { id }, select: { id: true } });
    if (!job) return false;
    await this.prisma.analysisJob.update({
      where: { id },
      data: { status: 'pending', attempts: 0, lastError: null },
    });
    this.pushQueue(id);
    return true;
  }

  /** 批量重试所有失败任务 */
  async retryAllFailed(): Promise<number> {
    const r = await this.prisma.analysisJob.updateMany({
      where: { status: 'failed' },
      data: { status: 'pending', attempts: 0, lastError: null },
    });
    if (r.count) await this.loadPending();
    return r.count;
  }

  private pushQueue(id: string): void {
    if (this.queued.has(id)) return;
    if (this.queue.length >= this.MAX_QUEUE_SIZE) return; // 等 sweep 补捞
    this.queue.push(id);
    this.queued.add(id);
    this.drain();
  }

  /** 从库里补捞 pending（启动时 + 每 30s） */
  private async loadPending(): Promise<void> {
    if (this.queue.length >= this.MAX_QUEUE_SIZE) return;
    try {
      const rows = await this.prisma.analysisJob.findMany({
        where: { status: 'pending' },
        orderBy: { createdAt: 'asc' },
        take: this.MAX_QUEUE_SIZE - this.queue.length,
        select: { id: true },
      });
      for (const r of rows) {
        if (this.queued.has(r.id)) continue;
        this.queue.push(r.id);
        this.queued.add(r.id);
      }
      if (rows.length) this.drain();
    } catch (e) {
      this.logger.warn(`[分析管线] 补捞任务失败：${(e as Error)?.message ?? e}`);
    }
  }

  private drain(): void {
    while (this.runningAsync < this.MAX_ASYNC_CONCURRENCY && this.queue.length) {
      const id = this.queue.shift()!;
      this.queued.delete(id);
      this.runningAsync++;
      void this.runJob(id);
    }
  }

  private async runJob(id: string): Promise<void> {
    const t0 = Date.now();
    let jobName = '';
    try {
      const job = await this.prisma.analysisJob.findUnique({ where: { id } });
      if (!job) return;
      jobName = job.analyzer;

      if (job.status === 'done') return;
      if (job.attempts >= this.MAX_ATTEMPTS) {
        await this.prisma.analysisJob.update({
          where: { id },
          data: { status: 'failed', lastError: '超过最大重试次数' },
        });
        return;
      }

      const analyzer = this.analyzers.find((a) => a.name === job.analyzer);
      if (!analyzer) {
        await this.prisma.analysisJob.update({
          where: { id },
          data: { status: 'failed', lastError: `模块未注册：${job.analyzer}` },
        });
        return;
      }
      // 队列只服务异步模块。同步模块在入库时就不该出现，
      // 万一出现（手工改状态/模块被改成 sync），这里直接判失败——
      // 否则会用空遥测跑一遍，结果看似成功实则什么都没算。
      if (analyzer.mode !== 'async') {
        await this.prisma.analysisJob.update({
          where: { id },
          data: { status: 'failed', lastError: `${analyzer.name} 不是异步模块，不应进入队列` },
        });
        return;
      }

      await this.prisma.analysisJob.update({
        where: { id },
        data: { status: 'running', startedAt: new Date(), attempts: { increment: 1 } },
      });

      const payload: JobPayload = job.payload ? JSON.parse(job.payload) : {};
      await analyzer.analyze({
        matchId: job.matchId,
        matchData: null,
        telemetryEvents: [],
        playedAt: payload.playedAt ?? null,
        dataPath: payload.dataPath ?? null,
      });

      await this.prisma.analysisJob.update({
        where: { id },
        data: { status: 'done', finishedAt: new Date(), lastError: null },
      });
      this.logger.log(
        `[分析管线·异步] ${job.analyzer} @ ${job.matchId.slice(0, 8)} 完成 (${Date.now() - t0}ms)`,
      );
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      try {
        const cur = await this.prisma.analysisJob.findUnique({
          where: { id },
          select: { attempts: true },
        });
        const attempts = cur?.attempts ?? this.MAX_ATTEMPTS;
        const retry = attempts < this.MAX_ATTEMPTS;
        await this.prisma.analysisJob.update({
          where: { id },
          data: {
            status: retry ? 'pending' : 'failed',
            lastError: msg.slice(0, 500),
            finishedAt: new Date(),
          },
        });
        if (retry) this.queue.push(id); // 稍后重试
      } catch {
        /* 更新失败就算了，下次 sweep 会重新捞 pending */
      }
      this.logger.warn(`[分析管线·异步] ${jobName || id} 失败：${msg}`);
    } finally {
      this.runningAsync--;
      this.drain();
    }
  }
}
