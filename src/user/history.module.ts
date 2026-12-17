import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { NicknameService } from './nickname.service';

/**
 * 信息历史的最小模块（只提供 `NicknameService`）。
 *
 * ## 为什么要单独一个模块
 *
 * `NicknameService` 只依赖 `PrismaService`，但它的使用方跨了两个环：
 *
 * ```
 * ApiClientModule → AnalysisModule → UserModule → ApiClientModule   （既有环）
 * ```
 *
 * `RosterWriterService`（在 AnalysisModule）要写昵称历史，如果直接 import
 * `UserModule` 就多绕一圈并触发 ESM 的 "Cannot access before initialization"。
 *
 * 把 `NicknameService` 下沉到只依赖 `PrismaModule` 的小模块，
 * `UserModule` 与 `AnalysisModule` 都 import 它，环自然断开：
 *
 * ```
 * PrismaModule ← HistoryModule ← { UserModule, AnalysisModule }
 * ```
 */
@Module({
  imports: [PrismaModule],
  providers: [NicknameService],
  exports: [NicknameService],
})
export class HistoryModule {}
