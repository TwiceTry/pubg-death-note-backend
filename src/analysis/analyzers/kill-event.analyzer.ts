import { Injectable } from '@nestjs/common';
import { KillEventWriterService } from '../../match/kill-event-writer.service';
import { MatchAnalysisContext, MatchAnalyzer } from '../analyzer.interface';

/**
 * 遥测 → `kill_events` 表。
 *
 * ## 为什么它是管线里的一个 stage 而不是硬编码
 *
 * 击杀解析是**所有下游分析的基础**（狙击证据来自击杀、未来的弹道/组队
 * 分析也依赖它）。原来它硬编码在 `finalizeMatchProcessing` 的第一行 ——
 * 意味着：
 *
 * · 无法单独跳过（想只重算分析时，只能连击杀一起重算）
 * · 无法单独运行（想只重算击杀时，得写一个专门的入口）
 * · 新增 stage 时，没人知道「击杀是不是已经跑过了」
 *
 * 变成 stage 之后它和其他分析器一视同仁：`order = 1` 排在最前，
 * 下游用 `requires: ['kills']` 声明依赖。
 *
 * ## keepTelemetry: true
 *
 * 后面还有 stage 要读遥测，所以这里**不能清空**。
 * 清空由 `finalizeMatchProcessing` 在所有 stage 跑完后统一做。
 */
@Injectable()
export class KillEventAnalyzer implements MatchAnalyzer {
  readonly name = 'kills';
  readonly label = '击杀事件';
  readonly summary = 'count' as const;
  /** 必须最先 —— 后面所有分析都依赖击杀事件 */
  readonly order = 1;
  readonly needsTelemetry = true;
  /** 同步：要在遥测还在内存里的时候跑 */
  readonly mode = 'sync' as const;

  constructor(private readonly writer: KillEventWriterService) {}

  async analyze(ctx: MatchAnalysisContext): Promise<void> {
    await this.writer.parseAndSaveKillEvents(ctx.matchId, ctx.telemetryEvents, {
      keepTelemetry: true,
    });
  }
}
