import { Module } from '@nestjs/common';
import { SnipingModule } from '../analysis/plugins/sniping/sniping.module';
import { AnalysisModule } from '../analysis/analysis.module';
import { TaskModule } from '../task/task.module';
import { LogViewerController } from './log-viewer.controller';

import { ApiClientModule } from '../api-client/api-client.module';
import { UserModule } from '../user/user.module';
import { DeathNoteRecordModule } from '../death-note/generation/record.module';
import { MatchModule } from '../match/match.module';
import { DeathNoteGenerationModule } from '../death-note/generation/generation.module';
import { TaskController } from './task.controller';
import { SettingsController } from './settings.controller';
import { I18nTermsController } from '../i18n/i18n-terms.controller';
import { I18nTermsService } from '../i18n/i18n-terms.service';
import { GameDataI18nModule } from '../game-data-i18n/game-data-i18n.module';
import { CacheAdminController } from './cache.controller';
import { PluginAdminController } from './plugin-admin.controller';
import { TaskActionController } from './task-action.controller';
import { TaskDataController } from './task-data.controller';
import { ReplayBackfillController } from './replay-backfill.controller';

/**
 * 管理端 HTTP 入口。
 *
 * ## 为什么这里能算「一个单元」
 *
 * 三个 task controller 注入的依赖**完全相同**（10 个，横跨 match /
 * death-note / user / sniping / task 五个域）—— 它们不是一个业务域，
 * 而是「管理端这个消费者」看到的全部接口。
 *
 * 按**消费者**分组（而不是硬塞进某个业务域），才能如实表达这一点：
 * 放进 `match/` 会让人以为这是比赛域的东西，而它其实也在管死亡笔记和狙击。
 *
 * `LogViewerController` 同理：运维工具，零依赖，不属于任何业务域。
 *
 * ## 依赖方向
 *
 * ```
 * ApiClient ← User ← Record ← Match ← Generation
 *                                  ↑
 *                             [本模块] 只 import，不 export
 * ```
 *
 * ## 刻意不导出任何东西
 *
 * 本模块存在的唯一理由是**把 controller 注册进依赖树**。外部要用
 * service 就显式 import 对应的域模块 —— 依赖看得见，也才收得住。
 */
@Module({
  imports: [
    GameDataI18nModule,
    ApiClientModule,
    UserModule,
    DeathNoteRecordModule,
    MatchModule,
    DeathNoteGenerationModule,
    // 这三个是基础设施，`TaskController` 直接用得到
    SnipingModule,
    AnalysisModule,
    TaskModule,
  ],
  // ⚠️ 注册顺序有语义：`TaskController` 里有 `@Get(':taskId')`（单段通配），
  // 会匹配任何单段路径。所以它必须排在所有含静态单段路由的 controller 之后 ——
  // 现在单段路由都在 TaskController 内部（靠源码顺序保证），
  // 另外两个 controller 只挂多段路径，放前面即可。
  /**
   * 术语表服务。放在这里而不是单独的 i18n 模块：它只被这一个 controller 用，
   * 而 `AnalysisRunnerService`（环节名来源）由 `AnalysisModule` 导出、已在 imports 里。
   */
  providers: [I18nTermsService],
  controllers: [
    I18nTermsController,
    SettingsController,
    CacheAdminController,
    PluginAdminController,
    TaskActionController,
    TaskDataController,
    ReplayBackfillController,
    TaskController,
    LogViewerController,
  ],
  // 刻意**不导出任何东西**。
  //
  // 改造前这里 exports 11 个 service，任何模块都能注入任何东西。
  // 现在外部要用谁，就显式 import 对应的子模块 —— 依赖看得见，也才收得住。
  //
  // 本模块存在的唯一理由是：把 controllers 注册进依赖树。
})
export class AdminModule {}
