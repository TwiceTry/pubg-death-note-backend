import { Module } from '@nestjs/common';
import { SnipingModule } from '../sniping/sniping.module';
import { AnalysisModule } from '../analysis/analysis.module';
import { TaskModule } from '../task/task.module';
import { PubgApiModule } from '../api-client/api-client.module';
import { UserModule } from '../user/user.module';
import { DeathNoteRecordModule } from '../death-note/generation/record.module';
import { PubgMatchService } from './match.service';
import { MatchPathService } from './match-path.service';
import { MatchQueryService } from './match-query.service';
import { MatchIngestService } from './match-ingest.service';
import { MatchTaskService } from './match-task.service';
import { KillEventService } from './kill-event.service';
import { UserMatchService } from './user-match.service';
import { PubgSeasonService } from './season.service';

/**
 * 比赛域：比赛入库、重解析、击杀事件、用户对局、赛季。
 *
 * ## 依赖方向
 *
 * ```
 * ApiClient ← User ← Record ← [本模块] ← 生成编辑
 * ```
 *
 * 它依赖 sniping / analysis / task，但**这三个都不反向依赖 pubg** ——
 * 方向是干净的：业务域依赖基础设施，基础设施不认识业务。
 */
@Module({
  imports: [
    PubgApiModule,
    UserModule,
    DeathNoteRecordModule,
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
