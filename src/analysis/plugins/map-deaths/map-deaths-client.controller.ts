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
 *   GET /api/v1/map-deaths/id/:pubgId/overview?from=&to=
 *   GET /api/v1/map-deaths/id/:pubgId/points?mapName=&from=&to=&limit=
 *
 * 权限边界：客户端只返回当前 pubgId 玩家自己的死亡位置，不提供「同场全部」，
 * 也不会展示同场其他玩家的死亡；显式传 scope=all 会返回 400。
 * 时间范围：`from/to` 为 YYYY-MM-DD（按请求时区 X-Timezone 的自然日切分），
 * 两者都可省略（默认全部历史）；用于「近一周 / 近一月 / 近一年」与日历选日期。
 */
@Controller('map-deaths/id')
export class MapDeathsClientController {
  constructor(private readonly query: MapDeathsQueryService) {}

  @Get(':pubgId/overview')
  async overview(
    @Param('pubgId') pubgId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ): Promise<Record<string, any>> {
    const uid = (pubgId ?? '').trim();
    if (!uid) throw new BadRequestException('缺少 pubgId');
    const range = this.parseDateRange(from, to);
    return successResponse(await this.query.overviewForUser(uid, range));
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
    if (scope && scope !== 'me') {
      throw new BadRequestException('客户端只能查看当前玩家自己的死亡位置');
    }
    const range = this.parseDateRange(from, to);
    let take = 5000;
    if (limit != null && limit !== '') {
      const n = Number(limit);
      if (Number.isFinite(n) && n > 0) take = Math.min(10000, Math.floor(n));
    }
    return successResponse(
      await this.query.pointsForUser(uid, {
        mapName: mapName.trim(),
        ...range,
        limit: take,
      }),
    );
  }

  /** 校验 YYYY-MM-DD 日期范围（按用户时区的自然日） */
  private parseDateRange(
    from?: string,
    to?: string,
  ): { from?: string; to?: string } {
    const f = this.parseDate(from, 'from');
    const t = this.parseDate(to, 'to');
    if (f && t && f > t) {
      throw new BadRequestException('from 不能晚于 to');
    }
    return { from: f, to: t };
  }

  private parseDate(
    value: string | undefined,
    name: string,
  ): string | undefined {
    const v = value?.trim();
    if (!v) return undefined;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) {
      throw new BadRequestException(`${name} 必须是 YYYY-MM-DD`);
    }
    const d = new Date(`${v}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) {
      throw new BadRequestException(`${name} 不是合法日期`);
    }
    return v;
  }
}
