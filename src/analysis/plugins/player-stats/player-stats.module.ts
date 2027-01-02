import { Module } from '@nestjs/common';
import { ApiClientModule } from '../../../api-client/api-client.module';
import { MatchModule } from '../../../match/match.module';
import { PlayerStatsAnalyzer } from './player-stats.analyzer';
import { PlayerStatsService } from './player-stats.service';
import { PlayerStatsController } from './player-stats.controller';
import { PlayerStatsClientController } from './player-stats-client.controller';

/**
 * 官方战绩插件模块。
 *
 * 独立成模块而不是塞进 AnalysisModule：PlayerStatsService 需要注入
 * `PubgApiService`（ApiClientModule）和 `SeasonService`（MatchModule），而
 * ApiClientModule / MatchModule 都 import 了 AnalysisModule —— 塞进
 * AnalysisModule 会成环。独立模块 + `@Analyzer()` 自动发现即可：
 * AnalysisRunner 通过 DiscoveryService 收集全应用的 analyzer provider。
 */
@Module({
  imports: [ApiClientModule, MatchModule],
  controllers: [PlayerStatsController, PlayerStatsClientController],
  providers: [PlayerStatsAnalyzer, PlayerStatsService],
  exports: [PlayerStatsService],
})
export class PlayerStatsModule {}
