import { Module } from '@nestjs/common';
import { ScheduledTaskService } from './scheduled-task.service';
import { ScheduledTaskController } from './scheduled-task.controller';
import { DeathNoteGenerationModule } from '../death-note/generation/generation.module';
import { ApiClientModule } from '../api-client/api-client.module';
import { TaskModule } from '../task/task.module';

@Module({
  imports: [DeathNoteGenerationModule, ApiClientModule, TaskModule],
  controllers: [ScheduledTaskController],
  providers: [ScheduledTaskService],
  exports: [ScheduledTaskService],
})
export class ScheduledTaskModule {}
