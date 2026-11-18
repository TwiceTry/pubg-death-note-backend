// src/pubg/api-monitor.controller.ts
import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { PubgApiService } from './pubg-api.service';
import { ApiStatsService } from './api-stats.service';
import { ApiRequestDetailService } from './api-request-detail.service';

/**
 * PUBG API 监控。
 *
 * 数据来源分两类：
 *   - key 池状态：纯内存（配额窗口、冷却、禁用、错误计数）
 *   - 请求明细：内存环形缓冲（最近 500 条，重启清空）
 *   - 聚合统计：内存 + 每 30 秒落库的历史
 *
 * 这里**不写任何库**，全是读内存。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/api')
export class ApiMonitorController {
  constructor(
    private readonly pubgApi: PubgApiService,
    private readonly statsService: ApiStatsService,
    private readonly detailService: ApiRequestDetailService,
  ) {}

  /** 每个 key 的实时状态 */
  @Get('keys')
  keys(): Record<string, any> {
    const keys = this.pubgApi.getKeySnapshot();
    return {
      success: true,
      total: keys.length,
      available: keys.filter((k) => !k.disabled && k.cooldownMs === 0 && k.remaining > 0).length,
      keys,
    };
  }

  /** 最近请求（内存缓冲） */
  @Get('requests')
  async requests(
    @Query('limit') limit?: string,
    @Query('endpoint') endpoint?: string,
    @Query('failed') failed?: string,
  ): Promise<Record<string, any>> {
    const n = Math.min(Number(limit) || 100, 500);
    let rows;
    if (failed === '1') rows = await this.detailService.getFailedRequests(n);
    else if (endpoint) rows = await this.detailService.getRequestsByEndpoint(endpoint, n);
    else rows = await this.detailService.getRecentRequests(n);

    // 统一列表字段名 items（原 rows）；success 由全局中间件统一加
    return {
      items: rows,
      capacity: this.detailService.capacitySize,
      size: this.detailService.size,
      memoryBytes: this.detailService.memoryUsageBytes,
    };
  }

  /** 端点聚合统计（DB 历史 + 内存未落库部分） */
  @Get('stats')
  async stats(@Query('endpoint') endpoint?: string): Promise<Record<string, any>> {
    const data = await this.statsService.getStats(endpoint);
    // 原来是 { success, data: [...] }（data 是裸数组），改为 items
    return { items: data };
  }
}
