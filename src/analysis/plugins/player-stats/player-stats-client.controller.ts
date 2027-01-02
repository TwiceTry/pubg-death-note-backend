import { BadRequestException, Controller, Get, Param, Query } from '@nestjs/common';
import { successResponse } from '../../../common/api-response';
import { PlayerStatsService } from './player-stats.service';

/**
 * 官方战绩 · 客户端公开接口（无需鉴权）。
 *
 * `GET /api/v1/player-stats/id/:pubgId/overview?seasonId=`
 *
 * 只返回该玩家自己的官方战绩快照（赛季数据卡 + 生涯总览 + 最近赛季列表），不包含任何
 * 全服榜单或其他玩家数据。接口本身**只读本地快照**；若该玩家是已生成死亡
 * 笔记用户且快照缺失/过期，服务会在后台触发一次单飞刷新（不阻塞本次响应，
 * 响应里 `refreshing: true`，客户端短轮询即可拿到新数据）。
 */
@Controller('player-stats/id')
export class PlayerStatsClientController {
  constructor(private readonly service: PlayerStatsService) {}

  @Get(':pubgId/overview')
  async overview(
    @Param('pubgId') pubgId: string,
    @Query('seasonId') seasonId?: string,
  ): Promise<Record<string, any>> {
    const uid = (pubgId ?? '').trim();
    if (!uid) throw new BadRequestException('缺少 pubgId');
    return successResponse(
      await this.service.getOverview(uid, {
        triggerRefresh: true,
        seasonId: (seasonId ?? '').trim() || undefined,
      }),
    );
  }
}
