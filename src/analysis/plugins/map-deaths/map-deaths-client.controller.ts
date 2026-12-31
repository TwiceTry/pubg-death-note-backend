import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Query,
} from '@nestjs/common';
import { successResponse } from '../../../common/api-response';
import { MapDeathsQueryService } from './map-deaths-query.service';

/**
 * 地图死亡记录 · 客户端公开接口（无需鉴权）。
 *
 * 客户端使用 `/map-deaths/id/:pubgId/...`（与 `/sniping/id/:pubgId/...` 一致，
 * 昵称在客户端由 resolvePubgId 翻译成稳定 pubgId）：
 *   GET /api/v1/map-deaths/id/:pubgId/overview
 *   GET /api/v1/map-deaths/id/:pubgId/points?mapName=&limit=
 *
 * 权限边界：客户端只返回当前 pubgId 玩家自己的死亡位置，不提供「同场全部」，
 * 也不会展示同场其他玩家的死亡；显式传 scope=all 会返回 400。
 * 地图页不按时间筛选，客户端点位固定返回该地图下全部历史数据。
 */
@Controller('map-deaths/id')
export class MapDeathsClientController {
  constructor(private readonly query: MapDeathsQueryService) {}

  @Get(':pubgId/overview')
  async overview(
    @Param('pubgId') pubgId: string,
  ): Promise<Record<string, any>> {
    const uid = (pubgId ?? '').trim();
    if (!uid) throw new BadRequestException('缺少 pubgId');
    return successResponse(await this.query.overviewForUser(uid));
  }

  @Get(':pubgId/points')
  async points(
    @Param('pubgId') pubgId: string,
    @Query('mapName') mapName?: string,
    @Query('scope') scope?: string,
    @Query('limit') limit?: string,
  ): Promise<Record<string, any>> {
    const uid = (pubgId ?? '').trim();
    if (!uid) throw new BadRequestException('缺少 pubgId');
    if (!mapName?.trim()) throw new BadRequestException('必须提供 mapName');
    if (scope && scope !== 'me') {
      throw new BadRequestException('客户端只能查看当前玩家自己的死亡位置');
    }
    let take = 5000;
    if (limit != null && limit !== '') {
      const n = Number(limit);
      if (Number.isFinite(n) && n > 0) take = Math.min(10000, Math.floor(n));
    }
    return successResponse(
      await this.query.pointsForUser(uid, {
        mapName: mapName.trim(),
        limit: take,
      }),
    );
  }
}
