import {
  BadRequestException,
  Controller,
  Get,
  NotFoundException,
  Param,
  Query,
} from '@nestjs/common';
import { SnipingService } from './sniping.service';

/**
 * 狙击分析：**按 pubgId 访问**的接口（P2b）。
 *
 * 与 `SnipingController`（`/sniping/nickname/:nickname/*`）共享同一个
 * `SnipingService` —— 业务逻辑只有一份，这里只换「标识符」：
 * `sniper_targets.user_id` 就是 accountId。
 *
 * 空态时 `nickname` 回填 `pubgId`（前端 P3 之前仍按字符串渲染，不会崩）；
 * P3 改成 ID 请求后，前端应优先用 `pubgId` 去 `/players/names` 换名。
 */
@Controller('sniping/id')
export class SnipingIdController {
  constructor(private readonly sniping: SnipingService) {}

  /** 分析是否就绪 + 榜单规模概况 */
  @Get(':pubgId/status')
  async status(
    @Param('pubgId') pubgId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) {
      const ctx = await this.sniping.diagnoseMissingTarget(pubgId);
      return { ready: false, nickname: pubgId, pubgId, ...ctx };
    }

    if (from || to) {
      const counts = await this.sniping.rangeLevelCounts(target.id, from, to);
      return {
        ready: true,
        nickname: target.nickname,
        pubgId,
        lastIngestAt: target.lastIngestAt,
        counts,
        matches: 0,
        range: { from: from || null, to: to || null },
      };
    }

    const counts = await this.sniping.levelCounts(target.id);
    const matches = await this.sniping.analyzedMatchCount(target.id);
    return {
      ready: matches > 0,
      nickname: target.nickname,
      pubgId,
      lastIngestAt: target.lastIngestAt,
      counts,
      matches,
    };
  }

  /** 每日比例（日历图） */
  @Get(':pubgId/daily-ratio')
  async dailyRatio(@Param('pubgId') pubgId: string) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) return { nickname: pubgId, pubgId, days: [] };
    const days = await this.sniping.dailyRatio(target.id);
    return { nickname: target.nickname, pubgId, days };
  }

  /** 按昵称片段找嫌疑人（输入联想） */
  @Get(':pubgId/find')
  async find(@Param('pubgId') pubgId: string, @Query('q') q?: string) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target || !q) return { items: [] };
    const rows = await this.sniping.findSuspectsByName(target.id, q);
    return { items: rows };
  }

  /** 只取可疑 id 列表（死亡笔记列表打标用） */
  /**
   * 逐场摘要（最近 N 场，每场信号数/击杀数）—— 按场查看用。
   *
   * ⚠️ 2026-12-18 补：第一版漏了这个路由，客户端 `/sniping/id/:id/matches`
   * 直接 404，整个「按场查看」标签页空白。
   */
  @Get(':pubgId/matches')
  async matchList(
    @Param('pubgId') pubgId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('offset') offset?: string,
  ) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) return { nickname: pubgId, pubgId, items: [], total: 0 };
    const pageSize = Math.min(Number(limit) || 50, 200);
    const pageNum = Number(page);
    const offsetNum =
      pageNum > 0 ? (pageNum - 1) * pageSize : Math.max(Number(offset) || 0, 0);
    const [rows, total] = await Promise.all([
      this.sniping.matchSummaries(
        target.id,
        pageSize,
        from || undefined,
        to || undefined,
        offsetNum,
      ),
      this.sniping.matchSummaryCount(
        target.id,
        from || undefined,
        to || undefined,
      ),
    ]);
    return { nickname: target.nickname, pubgId, items: rows, total };
  }

  @Get(':pubgId/flagged-ids')
  async flaggedIds(@Param('pubgId') pubgId: string) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) return { ids: [] };
    return { ids: await this.sniping.flaggedIds(target.id) };
  }

  /** 批量取每场的信号计数（列表徽章） */
  @Get(':pubgId/match-badges')
  async matchBadges(
    @Param('pubgId') pubgId: string,
    @Query('ids') ids?: string,
  ): Promise<Record<string, any>> {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) return { badges: {} };
    const list = (ids || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    return { badges: await this.sniping.matchBadges(target.id, list) };
  }

  /** 单场明细 */
  @Get(':pubgId/match/:matchId')
  async matchDetail(
    @Param('pubgId') pubgId: string,
    @Param('matchId') matchId: string,
  ) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) return { found: false };
    const detail = await this.sniping.matchDetail(target.id, matchId);
    return detail ? { found: true, ...detail } : { found: false, matchId };
  }

  /** 榜单 */
  @Get(':pubgId/board')
  async board(
    @Param('pubgId') pubgId: string,
    @Query('level') level?: string,
    @Query('limit') limit?: string,
    @Query('sort') sort?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) return { nickname: pubgId, pubgId, items: [] };
    const rows = await this.sniping.board(target.id, {
      level: level || undefined,
      limit: Math.min(Number(limit) || 50, 200),
      sort: sort || 'llr',
      from: from || undefined,
      to: to || undefined,
    });
    return { nickname: target.nickname, pubgId, items: rows };
  }

  /** 单个嫌疑人详情 */
  @Get(':pubgId/suspect/:suspect')
  async suspect(
    @Param('pubgId') pubgId: string,
    @Param('suspect') suspect: string,
  ) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) throw new NotFoundException('该玩家还没有狙击分析数据');
    const row = await this.sniping.findSuspect(target.id, suspect);
    if (!row) throw new NotFoundException('未找到该嫌疑人');
    return row;
  }

  /** 逐场证据 */
  @Get(':pubgId/suspect/:suspect/evidence')
  async evidence(
    @Param('pubgId') pubgId: string,
    @Param('suspect') suspect: string,
    @Query('limit') limit?: string,
  ) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) throw new NotFoundException('该玩家还没有狙击分析数据');
    const row = await this.sniping.findSuspect(target.id, suspect);
    if (!row) throw new NotFoundException('未找到该嫌疑人');
    const rows = await this.sniping.evidence(
      target.id,
      row.suspectUserId,
      Math.min(Number(limit) || 200, 500),
    );
    return { suspect: row.nickname, items: rows };
  }

  /** 档位变更流 */
  @Get(':pubgId/transitions')
  async transitions(
    @Param('pubgId') pubgId: string,
    @Query('days') days?: string,
  ) {
    const target = await this.sniping.findTargetByUserId(pubgId);
    if (!target) return { nickname: pubgId, pubgId, items: [] };
    const d = Number(days);
    if (days && (Number.isNaN(d) || d <= 0 || d > 90)) {
      throw new BadRequestException('days 需为 1~90');
    }
    const rows = await this.sniping.transitions(target.id, d || 7);
    return { nickname: target.nickname, pubgId, items: rows };
  }
}
