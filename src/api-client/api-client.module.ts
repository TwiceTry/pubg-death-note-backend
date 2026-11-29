import { Module } from '@nestjs/common';
import { AnalysisModule } from '../analysis/analysis.module';
import { PubgApiService } from './pubg-api.service';
import { ApiStatsService } from './api-stats.service';
import { ApiRequestDetailService } from './api-request-detail.service';
import { ApiMonitorController } from './api-monitor.controller';

/**
 * PUBG 外部 API 客户端模块。
 *
 * ## 依赖方向：最底层
 *
 * 这个模块**不依赖任何业务模块**（除了读一下 sniping 的榜单做监控展示）。
 * 上层的 shared / match / death-note 都依赖它，它不反向依赖任何人。
 *
 * ```
 * ApiClient  ←  User  ←  Record  ←  Match  ←  Generation
 * ```
 *
 * ## 只导出一个
 *
 * `PubgApiService` 是唯一对外的东西 —— 其他 service（配额统计、请求明细）
 * 是它的实现细节，外部不该直接注入。`ApiStatsService` 被
 * `ApiMonitorController` 用，只在模块内可见。
 *
 * 注意 `ApiKeyPool` 不在这里：它是普通类，由 `PubgApiService` 内部
 * `new` 出来（见 `pubg-api.service.ts`），不是 Nest provider。
 */
@Module({
  // 监控要看各插件的内存占用 —— 走 AnalysisRunner 的统一入口，不 import 具体插件
  imports: [AnalysisModule],
  controllers: [ApiMonitorController],
  providers: [PubgApiService, ApiStatsService, ApiRequestDetailService],
  exports: [PubgApiService],
})
export class ApiClientModule {}
