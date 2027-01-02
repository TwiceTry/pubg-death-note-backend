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
import { PlayerStatsModule } from './analysis/plugins/player-stats/player-stats.module';
import { AppBootstrapService } from './bootstrap/app-bootstrap.service';

@Module({
  imports: [
    /**
     * 只认根目录 `.env` 一份（2026-12-16 统一）。
     *
     * 为什么显式写 `envFilePath`：不写时 `@nestjs/config` 的默认值虽然是 `.env`，
     * 但**生产运行时是 Bun**，Bun 自己还会自动加载 `.env.local` / `.env.<NODE_ENV>` /
     * `.env.<NODE_ENV>.local`。同一份配置在 Bun 直跑和 Node/Jest 下就会不一致
     * （实测：有 `.env.production.local` 时 Bun 读到它，Node 完全看不到）。
     *
     * 现在启动脚本统一加 `bun --env-file=.env`（实测会**屏蔽**其余层），
     * 这里再显式声明一次，保证即便有人直接 `bun src/main.ts` 也不会多读。
     * 详见 `docs/conventions.md` §11 与 `docs/coexistence-audit.md` H13。
     */
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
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
    PlayerStatsModule,
  ],
  providers: [AppBootstrapService],
})
export class AppModule {}
