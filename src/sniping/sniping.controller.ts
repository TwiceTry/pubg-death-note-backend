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
  async status(
    @Param('nickname') nickname: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) {
      // 空态要能自证原因，否则只显示「还没有分析数据」用户无从下手。
      // 两种情况：有对局但分析没跑过（可修复）/ 根本没生成过死亡笔记。
      const ctx = await this.sniping.diagnoseMissingTarget(nickname);
      return { ready: false, nickname, ...ctx };
    }

    // 指定时间段：从逐场证据重算，档位是「这段时间内」的，不是累计值
    if (from || to) {
      // 档位用累计值，只统计"这段时间出现过"的人
      const rows = await this.sniping.listInRange(target.id, from, to);
      const counts: Record<string, number> = { alarm: 0, watch: 0, prelim: 0, normal: 0 };
      for (const r of rows) counts[r.level as string] = (counts[r.level as string] || 0) + 1;
      return {
        ready: true,
        nickname: target.nickname,
        lastIngestAt: target.lastIngestAt,
        counts,
        matches: 0,
        range: { from: from || null, to: to || null },
      };
    }

    const counts = await this.sniping.levelCounts(target.id);
    const matches = await this.sniping.analyzedMatchCount(target.id);

    // target 记录存在 ≠ 分析跑过。
    //
    // 「新建玩家」只写 sniper_targets 一行，processedMatches 还是 0；
    // 这时如果报 ready: true，前端会渲染出空页面：
    // 高度可疑 0 / 中度可疑 0 / 轻度可疑 0，列表全空，
    // 但没有任何提示告诉用户「分析还没跑」—— 实际表现就是「接口返回空数据」。
    //
    // 前端 emptyTitle/emptySub 已按 matchCount / hasDeathNote 分三种文案，
    // 这里只要把 ready 判对，引导就出来了。
    if (matches === 0) {
      const ctx = await this.sniping.diagnoseMissingTarget(nickname);
      return { ready: false, nickname: target.nickname, ...ctx };
    }

    return {
      ready: true,
      nickname: target.nickname,
      lastIngestAt: target.lastIngestAt,
      counts,
      matches,
      range: null,
    };
  }

  /**
   * 每日狙击场次占比（日历热力用）
   * GET /api/v1/sniping/nickname/:nickname/daily-ratio
   */
  @Get('nickname/:nickname/daily-ratio')
  async dailyRatio(@Param('nickname') nickname: string) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { nickname, days: [] };
    const days = await this.sniping.dailyRatio(target.id);
    return { nickname: target.nickname, days };
  }

  /** 按昵称查嫌疑人（对手查询页用） */
  @Get('nickname/:nickname/find')
  async find(@Param('nickname') nickname: string, @Query('q') q?: string) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target || !q) return { items: [] };
    const rows = await this.sniping.findSuspectsByName(target.id, q);
    return { items: rows };
  }

  /** 逐场摘要（最近 N 场，每场信号数/击杀数） */
  @Get('nickname/:nickname/matches')
  async matchList(
    @Param('nickname') nickname: string,
    @Query('limit') limit?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('offset') offset?: string,
  ) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { nickname, items: [], total: 0 };
    const pageSize = Math.min(Number(limit) || 50, 200);
    const [rows, total] = await Promise.all([
      this.sniping.matchSummaries(
        target.id,
        pageSize,
        from || undefined,
        to || undefined,
        Math.max(Number(offset) || 0, 0),
      ),
      // 范围内总场次：前端要靠它显示「共 N 场」，
      // 只用 rows.length 的话每页固定 100 条，切范围看不出变化。
      this.sniping.matchSummaryCount(target.id, from || undefined, to || undefined),
    ]);
    return { nickname: target.nickname, items: rows, total };
  }

  /** 只取可疑 id 列表（死亡笔记列表打标用，比 board 轻得多） */
  @Get('nickname/:nickname/flagged-ids')
  async flaggedIds(@Param('nickname') nickname: string): Promise<Record<string, any>> {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { ids: [] };
    return { ids: await this.sniping.flaggedIds(target.id) };
  }

  /** 批量取每场的信号计数（死亡笔记列表徽章用，只返回计数，不返回地图/排名等） */
  @Get('nickname/:nickname/match-badges')
  async matchBadges(
    @Param('nickname') nickname: string,
    @Query('ids') ids?: string,
  ): Promise<Record<string, any>> {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { badges: {} };
    const list = (ids || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    const badges = await this.sniping.matchBadges(target.id, list);
    return { badges };
  }

  /** 单场明细：这一场谁盯你、谁跳同点、谁击杀（含距离/武器） */
  @Get('nickname/:nickname/match/:matchId')
  async matchDetail(@Param('nickname') nickname: string, @Param('matchId') matchId: string) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { found: false };
    const detail = await this.sniping.matchDetail(target.id, matchId);
    return detail ? { found: true, ...detail } : { found: false, matchId };
  }

  /** 榜单：默认只返回非 normal 的（alarm/watch/prelim），按 LLR 降序 */
  @Get('nickname/:nickname/board')
  async board(
    @Param('nickname') nickname: string,
    @Query('level') level?: string,
    @Query('limit') limit?: string,
    @Query('sort') sort?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { nickname, items: [] };
    const rows = await this.sniping.board(target.id, {
      level: level || undefined,
      limit: Math.min(Number(limit) || 50, 200),
      sort: sort || 'llr',
      from: from || undefined,
      to: to || undefined,
    });
    return { nickname: target.nickname, items: rows };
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
    return { suspect: row.nickname, items: rows };
  }

  /** 档位变更流 */
  @Get('nickname/:nickname/transitions')
  async transitions(@Param('nickname') nickname: string, @Query('days') days?: string) {
    const target = await this.sniping.findTargetByNickname(nickname);
    if (!target) return { nickname, items: [] };
    const d = Number(days);
    if (days && (Number.isNaN(d) || d <= 0 || d > 90)) throw new BadRequestException('days 需为 1~90');
    const rows = await this.sniping.transitions(target.id, d || 7);
    return { nickname: target.nickname, items: rows };
  }
}
