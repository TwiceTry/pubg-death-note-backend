import { Module } from '@nestjs/common';
import { TaskModule } from '../../task/task.module';
import { ApiClientModule } from '../../api-client/api-client.module';
import { UserModule } from '../../user/user.module';
import { DeathNoteRecordModule } from './record.module';
import { MatchModule } from '../../match/match.module';
import { DeathNoteGeneratorService } from './generation.service';
import { DeathNoteProgressService } from './progress.service';

/**
 * 死亡笔记**生成**域（不是展示层）。
 *
 * ## 与 `src/death-note/` 的区别
 *
 * | 目录 | 职责 |
 * |---|---|
 * | `death-note/query/` | 面向客户端的**查询/展示**（`/n/:nickname` 那套） |
 * | 本模块（`death-note/generation/`） | 面向任务的**生成编排**（遍历比赛 → 逐场分析 → 写记录） |
 *
 * 两者都叫 death-note，但一个读、一个写，没有互相依赖。
 *
 * ## 依赖方向：最上层
 *
 * ```
 * ApiClient ← User ← Record ← Match ← [本模块]
 * ```
 *
 * 它依赖 `MatchModule` 拉比赛数据、依赖 `TaskModule` 做队列与进度，
 * 而没有人反向依赖它。
 */
@Module({
  imports: [
    ApiClientModule,
    UserModule,
    DeathNoteRecordModule,
    MatchModule,
    TaskModule,
  ],
  providers: [DeathNoteGeneratorService, DeathNoteProgressService],
  exports: [DeathNoteGeneratorService, DeathNoteProgressService],
})
export class DeathNoteGenerationModule {}
