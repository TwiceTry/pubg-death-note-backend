import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '../../../common/admin-auth.guard';
import { successResponse } from '../../../common/api-response';
import { PlayerStatsService } from './player-stats.service';

/**
 * 官方战绩 · 管理端接口（需 admin token）。
 *
 * - `GET  /api/v1/pubg/player-stats/players`：已生成死亡笔记玩家的快照列表
 * - `GET  /api/v1/pubg/player-stats/data?pubgId=`：某个玩家的缓存详情
 * - `POST /api/v1/pubg/player-stats/refresh`：刷新（`{ pubgId?, force? }`）
 *
 * 刷新策略（API 节约）：
 * - 传 `pubgId` 可只刷一个人；`force: true` 才跳过 TTL 强制请求官方接口；
 * - 不传 `pubgId` 时遍历已生成死亡笔记玩家，默认遵守 TTL（只补缺失/过期）；
 * - 同一玩家的并发请求由 PlayerStatsService 单飞合并。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/player-stats')
export class PlayerStatsController {
  constructor(private readonly service: PlayerStatsService) {}

  @Get('players')
  async players(): Promise<Record<string, any>> {
    return successResponse(await this.service.getAdminPlayers());
  }

  @Get('data')
  async data(@Query('pubgId') pubgId?: string): Promise<Record<string, any>> {
    const uid = (pubgId ?? '').trim();
    if (!uid) throw new BadRequestException('必须提供 pubgId');
    return successResponse(await this.service.getOverview(uid));
  }

  @Post('refresh')
  async refresh(
    @Body() body: { pubgId?: string; force?: boolean } = {},
  ): Promise<Record<string, any>> {
    const uid = (body?.pubgId ?? '').trim();
    const force = body?.force === true;
    try {
      if (uid) {
        const result = await this.service.refreshPlayer(uid, { force });
        return successResponse(
          { total: 1, results: [{ ...result, ok: true }] },
          `已刷新 ${result.nickname} 的官方战绩`,
        );
      }
      const result = await this.service.refreshTrackedPlayers(force);
      const okCount = result.results.filter((r) => r.ok).length;
      return successResponse(
        result,
        `已刷新 ${okCount}/${result.total} 位玩家的官方战绩`,
      );
    } catch (e) {
      throw new BadRequestException((e as Error)?.message ?? String(e));
    }
  }
}
