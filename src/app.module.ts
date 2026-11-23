import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { envSchema } from './config/env.validation';
import { PrismaModule } from './prisma/prisma.module';
import { DeathNoteModule } from './death-note/death-note.module';
import { PubgModule } from './pubg/pubg.module';
import { PubgSharedModule } from './pubg/pubg-shared.module';
import { PubgDeathNoteModule } from './pubg/death-note/pubg-death-note.module';
import { LoggerModule } from './common/logger.module';
import { TimeModule } from './common/time.module';
import { ScheduledTaskModule } from './scheduled-task/scheduled-task.module';
import { TaskModule } from './task/task.module';
import { AppBootstrapService } from './common/app-bootstrap.service';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validationSchema: envSchema,
      validationOptions: {
        allowUnknown: true,
        abortEarly: true,
      },
    }),
    PrismaModule,
    LoggerModule,
    TimeModule,
    TaskModule,
    DeathNoteModule,
    // PubgModule 只负责注册 controllers；
    // AppBootstrapService 需要的 service 显式从子模块拿
    PubgModule,
    PubgSharedModule,
    PubgDeathNoteModule,
    ScheduledTaskModule,
  ],
  providers: [AppBootstrapService],
})
export class AppModule {}
