import {
  BadRequestException,
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '../../../common/admin-auth.guard';
import { successResponse } from '../../../common/api-response';
import { MapDeathsQueryService } from './map-deaths-query.service';

/**
 * 地图死亡记录数据页接口（管理端，需 token）。
 *
 * 只返回「已生成死亡笔记玩家」的死亡位置（可按 playerId 筛选某个已生成玩家）：
 * GET /api/v1/pubg/map-deaths/players
 * GET /api/v1/pubg/map-deaths/maps?playerId=
 * GET /api/v1/pubg/map-deaths/matches?mapName=&playerId=&search=&limit=
 * GET /api/v1/pubg/map-deaths/points?mapName=&matchId=&playerId=&search=&from=&to=&limit=
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/map-deaths')
export class MapDeathsController {
  constructor(private readonly query: MapDeathsQueryService) {}

  @Get('players')
  async players(): Promise<Record<string, any>> {
    return successResponse(await this.query.listPlayers());
  }

  @Get('maps')
  async maps(
    @Query('playerId') playerId?: string,
  ): Promise<Record<string, any>> {
    return successResponse(
      await this.query.listMaps({ playerId: playerId?.trim() || undefined }),
    );
  }

  @Get('matches')
  async matches(
    @Query('mapName') mapName?: string,
    @Query('playerId') playerId?: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
  ): Promise<Record<string, any>> {
    const parsedLimit = this.parseLimit(limit, 60, 200);
    return successResponse(
      await this.query.listMatches({
        mapName,
        playerId: playerId?.trim() || undefined,
        search,
        limit: parsedLimit,
      }),
    );
  }

  @Get('points')
  async points(
    @Query('mapName') mapName?: string,
    @Query('matchId') matchId?: string,
    @Query('playerId') playerId?: string,
    @Query('search') search?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
  ): Promise<Record<string, any>> {
    if (!mapName?.trim() && !matchId?.trim()) {
      throw new BadRequestException('必须提供 mapName 或 matchId');
    }
    if (from) {
      const t = Date.parse(from);
      if (!Number.isFinite(t))
        throw new BadRequestException('from 不是合法时间');
    }
    if (to) {
      const t = Date.parse(to);
      if (!Number.isFinite(t)) throw new BadRequestException('to 不是合法时间');
    }
    const parsedLimit = this.parseLimit(limit, 5000, 10000);
    return successResponse(
      await this.query.listPoints({
        mapName,
        matchId,
        playerId: playerId?.trim() || undefined,
        search,
        from,
        to,
        limit: parsedLimit,
      }),
    );
  }

  private parseLimit(
    raw: string | undefined,
    fallback: number,
    max: number,
  ): number {
    if (raw == null || raw === '') return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return Math.min(max, Math.floor(n));
  }
}
