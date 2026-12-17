import { Module } from '@nestjs/common';
import { ApiClientModule } from '../api-client/api-client.module';
import { HistoryModule } from './history.module';
import { PlayerProfileService } from './player-profile.service';
import { ClanService } from './clan.service';
import { UserService } from './user.service';
import { PlayerIdentityService } from './player-identity.service';
import { PlayerIdentityController } from './player-identity.controller';

/**
 * 玩家域：昵称 / ID 解析、改名追踪。
 *
 * ## 依赖方向
 *
 * ```
 * ApiClientModule ← [本模块]
 * ```
 *
 * 整个依赖链的最底端之一 —— 只依赖外部 API 客户端，不认识任何业务。
 *
 * ## 为什么单独成模块
 *
 * 它被三个域用：比赛（入库要玩家信息）、生成（拿玩家清单）、管理端。
 * 原来和 `DeathNoteGenerationService` 挤在 `shared/`，是因为两者都要
 * 绕开 `match ↔ death-note` 的循环。
 *
 * 把「玩家」和「生成记录」分开后，循环自然解开：
 *
 * ```
 * ApiClient ← User ← Record ← Match ← Generation
 * ```
 *
 * `Record` 只依赖 `User`（不知道比赛），所以 `Match` 依赖它也不会成环。
 */
@Module({
  imports: [ApiClientModule, HistoryModule],
  // 昵称 ↔ pubgId 的翻译层（URL 入口解析 / 展示换名）
  controllers: [PlayerIdentityController],
  providers: [
    UserService,
    PlayerProfileService,
    ClanService,
    PlayerIdentityService,
  ],
  // 昵称服务由 HistoryModule 提供，这里转发导出，既有调用方不用改
  exports: [
    UserService,
    HistoryModule,
    PlayerProfileService,
    ClanService,
    PlayerIdentityService,
  ],
})
export class UserModule {}
