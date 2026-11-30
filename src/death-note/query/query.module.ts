// src/death-note/death-note.module.ts
// 死亡笔记模块
// 负责死亡笔记查询相关功能，包括击杀历史、分页查询、狙击查询等

import { Module } from '@nestjs/common';
import { DeathNoteController } from './death-note.controller';
import { DeathNoteService } from './death-note.service';
import { UserModule } from '../../user/user.module';
import { MatchModule } from '../../match/match.module';
import { PrismaModule } from '../../prisma/prisma.module';
import { TaskModule } from '../../task/task.module';
import { GameDataI18nModule } from '../../game-data-i18n/game-data-i18n.module';
import { DeathNoteCoverService } from '../cover/cover.service';

@Module({
  imports: [
    PrismaModule,
    // 显式依赖：只用到玩家查询 / 击杀事件 / 对局查询，不需要整个 pubg 域
    UserModule,
    MatchModule,
    TaskModule,
    GameDataI18nModule,
  ],
  controllers: [DeathNoteController],
  providers: [DeathNoteService, DeathNoteCoverService],
  exports: [DeathNoteService, DeathNoteCoverService],
})
export class DeathNoteModule {}
