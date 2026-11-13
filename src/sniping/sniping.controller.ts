import { BadRequestException, Controller, Get, NotFoundException, Param, Query } from '@nestjs/common';
import { SnipingService } from './sniping.service';

/**
 * 狙击分析接口（公开只读）。
 *
 * 路径前缀与现有业务一致：/api/v1/sniping/nickname/:nickname/...
 * 目标 = 生成过死亡笔记的玩家。
 */
@Controller('sniping')
export class SnipingController {
  constructor(private readonly sniping: SnipingService) {}

  /** 分析是否就绪 + 榜单规模概况 */
  @Get('nickname/:nickname/status')
  async status(@Param('nickname') nickname: string) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { ready: false, nickname };
    const counts = await this.sniping.levelCounts(target.id);
    return {
      ready: true,
      nickname: target.nickname,
      lastIngestAt: target.lastIngestAt,
      counts,
    };
  }

  /** 榜单：默认只返回非 normal 的（alarm/watch/prelim），按 LLR 降序 */
  @Get('nickname/:nickname/board')
  async board(
    @Param('nickname') nickname: string,
    @Query('level') level?: string,
    @Query('limit') limit?: string,
    @Query('sort') sort?: string,
  ) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { nickname, rows: [] };
    const rows = await this.sniping.board(target.id, {
      level: level || undefined,
      limit: Math.min(Number(limit) || 50, 200),
      sort: sort || 'llr',
    });
    return { nickname: target.nickname, rows };
  }

  /** 单个嫌疑人详情 */
  @Get('nickname/:nickname/suspect/:suspect')
  async suspect(@Param('nickname') nickname: string, @Param('suspect') suspect: string) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) throw new NotFoundException('该玩家还没有狙击分析数据');
    const row = await this.sniping.findSuspect(target.id, suspect);
    if (!row) throw new NotFoundException('未找到该嫌疑人');
    return row;
  }

  /** 逐场证据 */
  @Get('nickname/:nickname/suspect/:suspect/evidence')
  async evidence(
    @Param('nickname') nickname: string,
    @Param('suspect') suspect: string,
    @Query('limit') limit?: string,
  ) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) throw new NotFoundException('该玩家还没有狙击分析数据');
    const row = await this.sniping.findSuspect(target.id, suspect);
    if (!row) throw new NotFoundException('未找到该嫌疑人');
    const rows = await this.sniping.evidence(target.id, row.suspectUserId, Math.min(Number(limit) || 200, 500));
    return { suspect: row.nickname, rows };
  }

  /** 档位变更流 */
  @Get('nickname/:nickname/transitions')
  async transitions(@Param('nickname') nickname: string, @Query('days') days?: string) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { nickname, rows: [] };
    const d = Number(days);
    if (days && (Number.isNaN(d) || d <= 0 || d > 90)) throw new BadRequestException('days 需为 1~90');
    const rows = await this.sniping.transitions(target.id, d || 7);
    return { nickname: target.nickname, rows };
  }
}
