import { Body, Controller, Get, Put, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { TelemetryWorkerPool } from '../telemetry/worker-pool.service';
import { TelemetryReaderService } from '../telemetry/reader.service';
import { RuntimeSettingService } from '../system/runtime-setting.service';

/**
 * 运行期开关（管理端「数据」页的「解析性能」卡片）。
 *
 * 现在只有一项：**遥测解析走不走 worker 线程**。
 *
 * ## 为什么做成开关而不是写死/env
 *
 * 实测结论是「重负载下开 worker 更差、轻负载下也谈不上更好」，
 * 但两个数字都依赖机器：核数、磁盘、批量任务的形状。写死一个默认值，
 * 换台机器就可能是错的；放 .env 又要重启才能改。所以做成**运行期开关**：
 * 管理端点一下立刻生效，重启后保留（存在 `app_settings`）。
 *
 * 改动会写一条日志，便于事后对账「当时为什么这个任务是慢的」。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/settings')
export class SettingsController {
  constructor(
    private readonly pool: TelemetryWorkerPool,
    private readonly reader: TelemetryReaderService,
    private readonly runtime: RuntimeSettingService,
  ) {}

  /** 当前状态：开关值 + 池的实时统计 + 降级次数 */
  @Get('telemetry')
  telemetry() {
    return {
      workerEnabled: this.pool.enabled,
      /** worker 池实时状态（size=0 表示没启用） */
      pool: this.pool.stats,
      /** 降级到主线程的次数（worker 启用后如果一直涨，说明 worker 在失败） */
      fallbacks: this.reader.stats.fallbacks,
      /** 库里存的所有运行期开关，便于排查 */
      settings: this.runtime.snapshot(),
    };
  }

  /**
   * 切换开关。
   *
   * 立即生效：关闭会杀掉空闲 worker 并拒绝排队请求（正在跑的那场照常跑完）；
   * 打开则按需起池（第一次解析时才 spawn）。
   */
  @Put('telemetry')
  async setTelemetry(@Body() body: { workerEnabled?: boolean; by?: string }) {
    if (typeof body?.workerEnabled !== 'boolean') {
      return { ok: false, message: 'workerEnabled 必须是布尔值' };
    }
    this.pool.applyEnabled(body.workerEnabled, body.by || 'admin-ui');
    await this.runtime.setBool(
      'telemetry.worker.enabled',
      body.workerEnabled,
      body.by || 'admin-ui',
    );
    return {
      ok: true,
      workerEnabled: this.pool.enabled,
      pool: this.pool.stats,
      fallbacks: this.reader.stats.fallbacks,
    };
  }
}
