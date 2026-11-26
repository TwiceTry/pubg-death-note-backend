import { Module } from '@nestjs/common';
import { ScheduledTaskService } from './scheduled-task.service';
import { ScheduledTaskController } from './scheduled-task.controller';
import { DeathNoteGenerationModule } from '../death-note/generation/generation.module';
import { ApiClientModule } from '../api-client/api-client.module';
import { TaskModule } from '../task/task.module';
import { MatchModule } from '../match/match.module';
import { AnalysisModule } from '../analysis/analysis.module';

@Module({
  imports: [
    DeathNoteGenerationModule,
    ApiClientModule,
    TaskModule,
    // 批量取对局列表（getPlayersMatchesBatch）—— `ScheduledTaskService`
    // 在跑每日增量前先一次性把所有 target 的对局列表拉回来
    MatchModule,
    // 插件开关（StagePrefService）：每个玩家跑哪些 stage
    AnalysisModule,
  ],
  controllers: [ScheduledTaskController],
  providers: [ScheduledTaskService],
  exports: [ScheduledTaskService],
})
export class ScheduledTaskModule {}
