import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { envSchema } from './config/env.validation';
import { PrismaModule } from './prisma/prisma.module';
import { SystemModule } from './system/system.module';
import { DeathNoteModule } from './death-note/query/query.module';
import { AdminModule } from './admin/admin.module';
import { UserModule } from './user/user.module';
import { DeathNoteRecordModule } from './death-note/generation/record.module';
import { DeathNoteGenerationModule } from './death-note/generation/generation.module';
import { LoggerModule } from './common/logger.module';
import { TimeModule } from './common/time.module';
import { ScheduledTaskModule } from './scheduled-task/scheduled-task.module';
import { TaskModule } from './task/task.module';
import { AppBootstrapService } from './bootstrap/app-bootstrap.service';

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
    SystemModule,
    TimeModule,
    TaskModule,
    DeathNoteModule,
    // AdminModule 只负责注册 controllers；
    // AppBootstrapService 需要的 service 显式从子模块拿
    AdminModule,
    UserModule,
    DeathNoteRecordModule,
    DeathNoteGenerationModule,
    ScheduledTaskModule,
  ],
  providers: [AppBootstrapService],
})
export class AppModule {}
