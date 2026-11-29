// src/pubg/api-monitor.controller.ts
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { PubgApiService } from './pubg-api.service';
import { ApiStatsService } from './api-stats.service';
import { ApiRequestDetailService } from './api-request-detail.service';
import { cache } from '../common/cache.utils';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';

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
    private readonly analysisRunner: AnalysisRunnerService,
  ) {}

  /**
   * 每个 key 的实时状态。
   *
   * 列表字段统一叫 items（原来是 keys）。返回的是**脱敏快照**：
   * 只有 `masked`（前 8 位 + ...），token 原文永远不出后端。
   */
  @Get('keys')
  listKeys(): Record<string, any> {
    const items = this.pubgApi.getKeySnapshot();
    return {
      total: items.length,
      available: items.filter(
        (k) => !k.disabled && k.cooldownMs === 0 && k.remaining > 0,
      ).length,
      items,
    };
  }

  /**
   * 添加一个 key。
   *
   * 写库 + 立刻进内存池，不用重启。env 里的 key 不经过这里，
   * 它们由部署配置决定（重启就会出现），所以从接口加的只会是 manual 来源。
   */
  @Post('keys')
  async addKey(
    @Body() body: { token?: string; label?: string },
  ): Promise<Record<string, any>> {
    const token = (body?.token || '').trim();
    if (!token) {
      throw new BadRequestException('token 不能为空');
    }
    // PUBG API key 是 JWT，形如 eyJ0eXAiOiJKV1Qi....；这里只做最基本的形式检查，
    // 真正的有效性由「能不能调通 API」决定（添加后第一次请求就会反映在 stats 里）。
    if (token.length < 20 || !token.startsWith('eyJ')) {
      throw new BadRequestException(
        'token 格式不对，PUBG API key 是以 eyJ 开头的 JWT',
      );
    }
    const r = await this.pubgApi.addRuntimeKey(token, body?.label ?? null);
    return { id: r.id, message: '已添加' };
  }

  /** 启用 / 停用（停用保留统计，便于事后判断这个 key 是不是被限流了） */
  @Patch('keys/:id')
  async updateKey(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { enabled?: boolean },
  ): Promise<Record<string, any>> {
    if (typeof body?.enabled !== 'boolean') {
      throw new BadRequestException('enabled 必须是布尔值');
    }
    const ok = await this.pubgApi.setRuntimeKeyEnabled(id, body.enabled);
    if (!ok) throw new NotFoundException('key 不存在');
    return { id, enabled: body.enabled };
  }

  /** 删除（只能删管理端添加的；env 的 key 不在库里） */
  @Delete('keys/:id')
  async deleteKey(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<Record<string, any>> {
    const ok = await this.pubgApi.removeRuntimeKey(id);
    if (!ok) throw new NotFoundException('key 不存在');
    return { id, deleted: true };
  }

  /**
   * 内存诊断。
   *
   * RSS 受 GC 与操作系统归还策略影响，看不出到底是谁占的；
   * 这里直接给 V8 堆与各缓存的实际占用，排查泄漏时看这个。
   */
  @Get('memory')
  memory(): Record<string, any> {
    const m = process.memoryUsage();
    const mb = (n: number) => Math.round((n / 1024 / 1024) * 10) / 10;
    return {
      process: {
        rss: mb(m.rss),
        heapTotal: mb(m.heapTotal),
        heapUsed: mb(m.heapUsed),
        external: mb(m.external),
        arrayBuffers: mb(m.arrayBuffers),
      },
      cache: {
        entries: cache.stats().entries,
        bytesMB: mb(cache.stats().bytes),
        maxEntries: cache.stats().maxEntries,
        maxBytesMB: mb(cache.stats().maxBytes),
      },
      plugins: this.analysisRunner.memoryStatsAll(),
      limits: { detectors: 8, rangeCache: 16 },
      uptimeSec: Math.round(process.uptime()),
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
    else if (endpoint)
      rows = await this.detailService.getRequestsByEndpoint(endpoint, n);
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
  async stats(
    @Query('endpoint') endpoint?: string,
  ): Promise<Record<string, any>> {
    const data = await this.statsService.getStats(endpoint);
    // 原来是 { success, data: [...] }（data 是裸数组），改为 items
    return { items: data };
  }
}
