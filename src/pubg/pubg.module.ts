import { SnipingModule } from '../sniping/sniping.module';
import { Module } from '@nestjs/common';
import { PubgApiService } from './api-client/pubg-api.service';
import { PubgUserService } from './user/pubg-user.service';
import { PubgSeasonService } from './match/pubg-season.service';
import { PubgMatchService } from './match/pubg-match.service';
import { PubgDeathNoteService } from './death-note/pubg-death-note.service';
import { DeathNoteProgressService } from './death-note/pubg-death-note-progress.service';
import { DeathNoteGenerationService } from './death-note/death-note-generation.service';
import { UserMatchService } from './match/user-match.service';
import { KillEventService } from './match/kill-event.service';
import { ApiStatsService } from './api-client/api-stats.service';
import { ApiRequestDetailService } from './api-client/api-request-detail.service';
import { PubgMatchController } from './match/pubg-match.controller';
import { PubgTaskController } from './task/pubg-task.controller';
import { ApiMonitorController } from './api-client/api-monitor.controller';
import { LogViewerController } from '../common/log-viewer.controller';
import { TaskModule } from '../task/task.module';
import { AnalysisModule } from '../analysis/analysis.module';

@Module({
  imports: [TaskModule, SnipingModule, AnalysisModule],
  controllers: [
    PubgMatchController,
    PubgTaskController,
    ApiMonitorController,
    LogViewerController,
  ],
  providers: [
    PubgApiService,
    PubgUserService,
    PubgSeasonService,
    PubgMatchService,
    PubgDeathNoteService,
    DeathNoteProgressService,
    DeathNoteGenerationService,
    UserMatchService,
    KillEventService,
    ApiStatsService,
    ApiRequestDetailService,
  ],
  exports: [
    PubgApiService,
    PubgUserService,
    PubgSeasonService,
    PubgMatchService,
    PubgDeathNoteService,
    DeathNoteProgressService,
    DeathNoteGenerationService,
    UserMatchService,
    KillEventService,
    ApiStatsService,
    ApiRequestDetailService,
  ],
})
export class PubgModule {}
