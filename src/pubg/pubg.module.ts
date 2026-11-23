import { Module } from '@nestjs/common';
import { SnipingModule } from '../sniping/sniping.module';
import { AnalysisModule } from '../analysis/analysis.module';
import { TaskModule } from '../task/task.module';
import { LogViewerController } from '../common/log-viewer.controller';

import { PubgApiModule } from './api-client/pubg-api.module';
import { PubgSharedModule } from './pubg-shared.module';
import { PubgMatchModule } from './match/pubg-match.module';
import { PubgDeathNoteModule } from './death-note/pubg-death-note.module';
import { PubgTaskController } from './task/pubg-task.controller';

/**
 * PUBG 业务域的**组合根**。
 *
 * ## 改造前
 *
 * 一个模块 11 个 providers + 4 个 controllers，`exports` 把 11 个
 * **全部**导出 —— 等于没有边界：任何模块都能注入任何 service，
 * 依赖方向完全不受约束。
 *
 * ## 现在
 *
 * 拆成四个子模块，每个只管自己那个域：
 *
 * ```
 * PubgApiModule        api-client/   外部 API 客户端（最底层）
 * PubgSharedModule     根            跨域共用（玩家 / 生成记录）
 * PubgMatchModule      match/        比赛入库 / 重解析 / 击杀事件
 * PubgDeathNoteModule  death-note/   死亡笔记生成编排（最上层）
 * ```
 *
 * 依赖严格单向：
 *
 * ```
 * Api ← Shared ← Match ← DeathNote
 * ```
 *
 * ## 这个文件现在只做两件事
 *
 * 1. 把四个子模块**组装**起来（并 re-export，让外部模块照旧能拿到 service）
 * 2. 挂 `PubgTaskController` —— 它横跨比赛、死亡笔记、狙击、任务四个域，
 *    放在任何一个子模块里都会造成不该有的依赖，所以留在组合根
 *
 * `LogViewerController` 也在这儿，因为它是运维工具，不属于任何业务域。
 * （严格说它该有自己的模块，但它只读日志文件、零依赖，先放着。）
 */
@Module({
  imports: [
    PubgApiModule,
    PubgSharedModule,
    PubgMatchModule,
    PubgDeathNoteModule,
    // 这三个是基础设施，`PubgTaskController` 直接用得到
    SnipingModule,
    AnalysisModule,
    TaskModule,
  ],
  controllers: [PubgTaskController, LogViewerController],
  // re-export 子模块：外部（death-note / scheduled-task / app）继续
  // 通过 `imports: [PubgModule]` 拿到它们导出的 service，不用改。
  exports: [PubgApiModule, PubgSharedModule, PubgMatchModule, PubgDeathNoteModule],
})
export class PubgModule {}
