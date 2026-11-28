import { Module } from '@nestjs/common';
import { KillEventQueryService } from './kill-event-query.service';
import { KillEventWriterService } from './kill-event-writer.service';

/**
 * 只提供 `KillEventWriterService` 的最小模块。
 *
 * ## 为什么它必须自己一个模块
 *
 * 这个 service 要被两处用：
 *
 * ```
 * AnalysisModule（KillEventAnalyzer）  → 写击杀
 * MatchModule（MatchIngestService）    → 单场重解析时直接调
 * ```
 *
 * 而 `MatchModule` 已经 import 了 `AnalysisModule`。如果 `AnalysisModule`
 * 反过来 import `MatchModule` 拿这个 service，就成环了。
 *
 * 单独抽一个不含任何业务依赖的模块，两边都只依赖它：
 *
 * ```
 *            KillEventWriterModule
 *              ↑              ↑
 *      AnalysisModule    MatchModule
 * ```
 */
@Module({
  providers: [KillEventWriterService, KillEventQueryService],
  exports: [KillEventWriterService, KillEventQueryService],
})
export class KillEventWriterModule {}
