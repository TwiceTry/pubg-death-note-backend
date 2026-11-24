import { Module } from '@nestjs/common';
import { UserModule } from '../../user/user.module';
import { DeathNoteGenerationService } from './record.service';

/**
 * 「某个玩家有没有生成过死亡笔记」的记录维护。
 *
 * ## 为什么单独一个模块
 *
 * 只有 247 行，但它处在**依赖链的中间**：
 *
 * ```
 * 写入侧  MatchIngestService   → 记一笔「这场算过了，更新生成进度」
 * 读取侧  DeathNoteGeneratorService → 拿玩家清单决定下一批生成谁
 * ```
 *
 * 如果放进 `DeathNoteGenerationModule`（那个模块依赖 Match），
 * `MatchModule` 再反过来依赖它就成环了 —— 原来只能靠 `shared/` 目录
 * 物理隔离来绕，现在用独立模块表达同一件事，而且依赖方向显式可见。
 *
 * ⚠️ 这个模块**不能** import MatchModule。它只认 `UserModule`。
 */
@Module({
  imports: [UserModule],
  providers: [DeathNoteGenerationService],
  exports: [DeathNoteGenerationService],
})
export class DeathNoteRecordModule {}
