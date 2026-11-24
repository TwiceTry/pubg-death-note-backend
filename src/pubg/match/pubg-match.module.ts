import { Module } from '@nestjs/common';
import { SnipingModule } from '../../sniping/sniping.module';
import { AnalysisModule } from '../../analysis/analysis.module';
import { TaskModule } from '../../task/task.module';
import { PubgApiModule } from '../api-client/pubg-api.module';
import { PubgSharedModule } from '../pubg-shared.module';
import { PubgMatchService } from './pubg-match.service';
import { MatchPathService } from './match-path.service';
import { MatchQueryService } from './match-query.service';
import { MatchIngestService } from './match-ingest.service';
import { MatchTaskService } from './match-task.service';
import { KillEventService } from './kill-event.service';
import { UserMatchService } from './user-match.service';
import { PubgSeasonService } from './pubg-season.service';

/**
 * 比赛域：比赛入库、重解析、击杀事件、用户对局、赛季。
 *
 * ## 依赖方向
 *
 * ```
 * PubgApiModule ← PubgSharedModule ← [本模块] ← PubgDeathNoteModule
 * ```
 *
 * 它依赖 sniping / analysis / task，但**这三个都不反向依赖 pubg** ——
 * 方向是干净的：业务域依赖基础设施，基础设施不认识业务。
 */
@Module({
  imports: [
    PubgApiModule,
    PubgSharedModule,
    SnipingModule,
    AnalysisModule,
    TaskModule,
  ],
  providers: [
    PubgMatchService,
    MatchPathService,
    MatchQueryService,
    MatchIngestService,
    MatchTaskService,
    KillEventService,
    UserMatchService,
    PubgSeasonService,
  ],
  exports: [
    PubgMatchService,
    MatchPathService,
    MatchQueryService,
    KillEventService,
    UserMatchService,
    PubgSeasonService,
  ],
})
export class PubgMatchModule {}
