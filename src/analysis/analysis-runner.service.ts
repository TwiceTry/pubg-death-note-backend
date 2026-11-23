import { Inject, Injectable, Optional } from '@nestjs/common';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import {
  AnalyzerRunResult,
  MatchAnalysisContext,
  MatchAnalyzer,
  MATCH_ANALYZERS,
} from './analyzer.interface';

/**
 * 赛后分析管线。
 *
 * ## 只有同步执行
 *
 * 这里曾经有一套异步队列（`analysis_jobs` 表 + 内存队列 + 30 秒补捞 +
 * 心跳清扫 + 重试），设计是给「耗时几秒以上」的分析模块用的。
 *
 * 但实际注册的模块只有 `SnipingAnalyzer`（`mode = 'sync'`），于是：
 *   · `analysis_jobs` 永远是 0 行
 *   · 进程启动时那句「恢复 N 个中断的异步任务」从来没打印过
 *   · 管理端的任务监控页面永远是空的
 *
 * 既然没有 async 模块，整套队列逻辑就是纯负担：它带来了一张空表、
 * 一个定时器、一套重试机制，以及「重启时把 running 改回 pending」这种
 * 只在有任务时才有意义的分支。
 *
 * 所以删掉了。**如果将来真的需要异步模块**，正确做法不是恢复这套代码，
 * 而是先想清楚：分析结果要不要可重放、失败要重试几次、并发多少——
 * 这些当时都是拍脑袋定的值（MAX_ASYNC_CONCURRENCY=1 是因为 SQLite 单写者
 * 报过 P1008，不是设计出来的）。
 *
 * ## 现在做的事
 *
 * 按 `order` 顺序遍历模块，逐个 `await`。某个模块抛错只记录不中断，
 * 因为分析失败不应该影响对局入库本身。
 */
@Injectable()
export class AnalysisRunnerService {
  private readonly analyzers: MatchAnalyzer[] = [];

  constructor(
    @Optional() @Inject(MATCH_ANALYZERS) analyzers: MatchAnalyzer[] = [],
    private readonly logger: DualOutputLoggerService,
  ) {
    this.analyzers = [...(analyzers || [])].sort((a, b) => a.order - b.order);
    if (this.analyzers.length) {
      this.logger.log(
        `[分析管线] 已注册 ${this.analyzers.length} 个模块：` +
          this.analyzers.map((a) => `${a.order}.${a.name}`).join(' → '),
      );
    }
  }

  /** 运行时追加模块（例如按配置动态启用） */
  register(analyzer: MatchAnalyzer): void {
    this.analyzers.push(analyzer);
    this.analyzers.sort((a, b) => a.order - b.order);
    this.logger.log(
      `[分析管线] 动态注册 ${analyzer.name}（order=${analyzer.order}）`,
    );
  }

  list(): Array<{ name: string; order: number; enabled: boolean }> {
    return this.analyzers.map((a) => ({
      name: a.name,
      order: a.order,
      enabled: a.enabled !== false,
    }));
  }

  /**
   * 依次执行所有模块。
   *
   * 没有遥测的场次会跳过 `needsTelemetry !== false` 的模块
   * （`needsTelemetry: false` 表示只依赖 matchData / 数据库，不读遥测）。
   */
  async runAll(ctx: MatchAnalysisContext): Promise<AnalyzerRunResult[]> {
    const results: AnalyzerRunResult[] = [];
    const hasTelemetry = !!ctx.telemetryEvents?.length;

    for (const a of this.analyzers) {
      if (a.enabled === false) continue;
      if (a.needsTelemetry !== false && !hasTelemetry) continue;

      const t0 = Date.now();
      try {
        await a.analyze(ctx);
        results.push({ name: a.name, ok: true, ms: Date.now() - t0 });
      } catch (e) {
        const msg = (e as Error)?.message ?? String(e);
        results.push({
          name: a.name,
          ok: false,
          ms: Date.now() - t0,
          error: msg,
        });
        // 带上调用栈：Prisma 的参数错误常常只有 "Code: N/A / Message: N/A"，
        // 不打印栈就不知道是哪条查询炸的。
        const stack = ((e as Error)?.stack ?? '')
          .split('\n')
          .slice(1, 5)
          .join(' | ');
        this.logger.warn(
          `[分析管线] ${a.name} 失败（不影响主流程）：${msg}${stack ? ' @ ' + stack : ''}`,
        );
      }
    }

    if (results.length) {
      const brief = results
        .map((r) => `${r.name}${r.ok ? '' : '✗'}(${r.ms}ms)`)
        .join(' ');
      this.logger.log(`[分析管线] ${ctx.matchId.slice(0, 8)} 完成：${brief}`);
    }
    return results;
  }
}
