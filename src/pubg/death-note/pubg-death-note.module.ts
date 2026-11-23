import { Module } from '@nestjs/common';
import { TaskModule } from '../../task/task.module';
import { PubgApiModule } from '../api-client/pubg-api.module';
import { PubgSharedModule } from '../pubg-shared.module';
import { PubgMatchModule } from '../match/pubg-match.module';
import { PubgDeathNoteService } from './pubg-death-note.service';
import { DeathNoteProgressService } from './pubg-death-note-progress.service';

/**
 * 死亡笔记**生成**域（不是展示层）。
 *
 * ## 与 `src/death-note/` 的区别
 *
 * | 目录 | 职责 |
 * |---|---|
 * | `src/death-note/` | 面向客户端的**查询/展示**（`/n/:nickname` 那套） |
 * | 本模块 | 面向任务的**生成编排**（遍历比赛 → 逐场分析 → 写记录） |
 *
 * 两者都叫 death-note，但一个读、一个写，没有互相依赖。
 *
 * ## 依赖方向：最上层
 *
 * ```
 * PubgApiModule ← PubgSharedModule ← PubgMatchModule ← [本模块]
 * ```
 *
 * 它依赖 `PubgMatchModule` 拉比赛数据、依赖 `TaskModule` 做队列与进度，
 * 而没有人反向依赖它。
 */
@Module({
  imports: [PubgApiModule, PubgSharedModule, PubgMatchModule, TaskModule],
  providers: [PubgDeathNoteService, DeathNoteProgressService],
  exports: [PubgDeathNoteService, DeathNoteProgressService],
})
export class PubgDeathNoteModule {}
