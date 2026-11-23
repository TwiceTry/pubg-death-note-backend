import { Module } from '@nestjs/common';
import { ScheduledTaskService } from './scheduled-task.service';
import { ScheduledTaskController } from './scheduled-task.controller';
import { PubgDeathNoteModule } from '../pubg/death-note/pubg-death-note.module';
import { PubgApiModule } from '../pubg/api-client/pubg-api.module';
import { TaskModule } from '../task/task.module';

@Module({
  imports: [PubgDeathNoteModule, PubgApiModule, TaskModule],
  controllers: [ScheduledTaskController],
  providers: [ScheduledTaskService],
  exports: [ScheduledTaskService],
})
export class ScheduledTaskModule {}
