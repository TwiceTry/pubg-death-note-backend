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
 *   GET /api/v1/map-deaths/id/:pubgId/points?mapName=&scope=me|all&from=&to=&limit=
 *
 * 权限边界：scope=all 只统计「该 pubgId 参与过的对局」（user_matches 关系过滤），
 * 不是全库死亡数据。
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
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
  ): Promise<Record<string, any>> {
    const uid = (pubgId ?? '').trim();
    if (!uid) throw new BadRequestException('缺少 pubgId');
    if (!mapName?.trim()) throw new BadRequestException('必须提供 mapName');
    if (scope && scope !== 'me' && scope !== 'all') {
      throw new BadRequestException('scope 只能是 me / all');
    }
    if (from && !Number.isFinite(Date.parse(from))) {
      throw new BadRequestException('from 不是合法时间');
    }
    if (to && !Number.isFinite(Date.parse(to))) {
      throw new BadRequestException('to 不是合法时间');
    }
    let take = 1000;
    if (limit != null && limit !== '') {
      const n = Number(limit);
      if (Number.isFinite(n) && n > 0) take = Math.min(2000, Math.floor(n));
    }
    return successResponse(
      await this.query.pointsForUser(uid, {
        mapName: mapName.trim(),
        scope: scope === 'all' ? 'all' : 'me',
        from: from || undefined,
        to: to || undefined,
        limit: take,
      }),
    );
  }
}
