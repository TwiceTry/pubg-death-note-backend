import { Module } from '@nestjs/common';
import { PubgApiModule } from './api-client/pubg-api.module';
import { PubgUserService } from './user/pubg-user.service';
import { DeathNoteGenerationService } from './shared/death-note-generation.service';

/**
 * 跨域共用的 service。
 *
 * ## 为什么单独一个模块
 *
 * 这两个 service 同时被「比赛域」和「死亡笔记域」使用：
 *
 * ```
 * PubgMatchService        → DeathNoteGenerationService（生成时写记录）
 * PubgDeathNoteService    → PubgUserService + DeathNoteGenerationService
 * ```
 *
 * 如果把它们放进 `PubgMatchModule`，`PubgDeathNoteModule` 就得反过来依赖
 * `PubgMatchModule` —— 而 `PubgMatchService` 又依赖 death-note 的
 * `DeathNoteGenerationService`，形成**循环依赖**，只能靠 `forwardRef` 兜。
 *
 * 抽到这一层后依赖变成单向：
 *
 * ```
 * PubgApiModule ← PubgSharedModule ← PubgMatchModule ← PubgDeathNoteModule
 * ```
 *
 * ## 注意
 *
 * `death-note-generation.service.ts` 的物理位置在 `shared/`，但它写的是
 * 死亡笔记的表。放在这里的理由是「**被两个域共用**」，不是「属于死亡笔记域」。
 * 不要按名字把它挪回 `death-note/`，那会把循环依赖带回来。
 */
@Module({
  imports: [PubgApiModule],
  providers: [PubgUserService, DeathNoteGenerationService],
  exports: [PubgUserService, DeathNoteGenerationService],
})
export class PubgSharedModule {}
