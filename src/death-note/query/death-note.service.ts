// src/death-note/death-note.service.ts
import { Injectable } from '@nestjs/common';
import { UserService } from '../../user/user.service';
import { KillEventService } from '../../match/kill-event.service';
import { UserMatchService } from '../../match/user-match.service';
import { DualOutputLoggerService } from '../../common/dual-output-logger.service';
import { TimeUtil } from '../../common/time.util';
import { PrismaService } from '../../prisma/prisma.service';
import { DEATH_NOTE } from '../../constants';
import { cache } from '../../common/cache.utils';
import { chunkIdsIn } from '../../common/query-shape.util';
import {
  VictimKillHistoryResponse,
  DeathNotePaginatedResponse,
  SniperQueryResponse,
} from './death-note.types';
import type { MatchGroup } from '../../match/types';
import { isTeamKill } from '../../match/team-kill.util';

/** 共享的空明细数组：每场都新建两个 [] 的话，几千场下来光是数组对象就很可观 */
const EMPTY_DETAILS = Object.freeze([]) as unknown as any[];

@Injectable()
export class DeathNoteService {
  private readonly CACHE_TTL = DEATH_NOTE.CACHE_TTL_SECONDS;

  constructor(
    private readonly pubgUserService: UserService,
    private readonly killEventService: KillEventService,
    private readonly userMatchService: UserMatchService,
    private readonly prisma: PrismaService,
    private readonly logger: DualOutputLoggerService,
    private readonly time: TimeUtil,
  ) {}

  // ============================================================
  // 公开 API - 落地页推荐位
  // ============================================================

  /**
   * 客户端落地页（`/n/`）推荐展示的玩家。
   *
   * 由管理端在「玩家」页打星标控制；这里只读，且只返回「点进去能看」需要的字段。
   * 一次最多 8 个 —— 落地页是介绍页，不是排行榜。
   */
  /**
   * 把「玩家标识」解析成 users 行。
   *
   * 入参约定（见 `docs/player-identity.md`）：
   * - **新调用一律传 `pubgId`**（`account.xxx`）—— 稳定、唯一
   * - 传昵称仅用于兼容旧路由 / 老分享链接，内部会按当前名查
   *
   * 判断只此一处：`account.` 前缀走 ID 查询，否则按昵称查。
   * 等 P4 把旧路由全部摘掉后，这个分支即可删掉，只留 ID 查询。
   */
  private async loadUser(identifier: string) {
    const id = (identifier ?? '').trim();
    if (!id) return null;
    return id.startsWith('account.')
      ? this.pubgUserService.findUserById(id)
      : this.pubgUserService.findUserByNickname(id);
  }

  async getFeaturedPlayers(limit = 8) {
    const gens = await this.prisma.client.deathNoteGeneration.findMany({
      where: { featured: true, isGenerated: true },
      orderBy: [{ featuredOrder: 'asc' }, { updatedAt: 'desc' }],
      take: Math.min(Math.max(limit, 1), 24),
    });
    if (gens.length === 0) return [];

    const userIds = gens.map((g) => g.userId);
    // `in` 固定分块（不足补哨兵）：避免 query plan cache 随人数抖动
    const users: Array<{ pubgId: string; nickname: string | null }> = [];
    const counts: Array<{ userId: string; _count: { _all: number } }> = [];
    for (const chunk of chunkIdsIn(userIds)) {
      const [u, c] = await Promise.all([
        this.prisma.client.user.findMany({
          where: { pubgId: { in: chunk } },
          select: { pubgId: true, nickname: true },
        }),
        this.prisma.client.userMatch.groupBy({
          by: ['userId'],
          where: { userId: { in: chunk } },
          _count: { _all: true },
        }),
      ]);
      users.push(...u);
      counts.push(...c);
    }

    const nickMap = new Map(users.map((u) => [u.pubgId, u.nickname]));
    const countMap = new Map(counts.map((c) => [c.userId, c._count._all]));

    return gens
      .filter((g) => nickMap.has(g.userId))
      .map((g) => ({
        nickname: nickMap.get(g.userId) as string,
        totalMatches: countMap.get(g.userId) ?? 0,
        featuredOrder: g.featuredOrder,
        lastUpdateTime: g.updatedAt,
      }));
  }

  // ============================================================
  // 公开 API - 击杀历史查询
  // ============================================================

  /**
   * 查询当前用户是否击杀过指定昵称的玩家，返回击杀详情
   *
   * 功能说明：
   * - 查询两个玩家之间的击杀记录
   * - 同时查询反向死亡记录
   * - 仅查询本地数据库，不调用 PUBG API
   *
   * @param nickname - 当前用户昵称
   * @param victimNickname - 目标玩家昵称
   * @returns 击杀历史记录，包含击杀详情和统计数据
   */
  async getVictimKillHistory(
    nickname: string,
    victimNickname: string,
  ): Promise<VictimKillHistoryResponse> {
    const [cachedKiller, cachedVictim] = await Promise.all([
      this.loadUser(nickname),
      this.loadUser(victimNickname),
    ]);

    const [killEvents] = await Promise.all([
      this.killEventService.findByKillerOrName(
        cachedKiller?.pubgId ?? null,
        cachedKiller ? null : nickname,
        cachedVictim?.pubgId ?? null,
        cachedVictim ? null : victimNickname,
      ),
      this.killEventService.findByKillerOrName(
        cachedVictim?.pubgId ?? null,
        cachedVictim ? null : victimNickname,
        cachedKiller?.pubgId ?? null,
        cachedKiller ? null : nickname,
      ),
    ]);

    const killDetails = killEvents.map((event) => ({
      matchId: event.matchId,
      matchTime: event.match?.playedAt ?? null,
      mapName: event.match?.mapName ?? null,
      gameMode: event.match?.gameMode ?? null,
      weaponId: event.weaponId,
      distance: event.distance,
      isHeadshot: event.isHeadshot,
      timestamp: event.timestamp,
      killerId: event.killerId,
      killerName: event.killerName,
      victimId: event.victimId,
      victimName: event.victimName,
      // 同队击杀（打自己人）：两队都有值且相等。老数据 teamId 为 NULL → false
      isTeamKill: isTeamKill(event.killerTeamId, event.victimTeamId),
    }));

    return {
      userId: cachedKiller?.pubgId || 'unknown',
      nickname: cachedKiller?.nickname || nickname,
      targetId:
        cachedVictim?.pubgId ||
        (killEvents.length > 0 ? killEvents[0].victimId : 'unknown'),
      targetNickname: cachedVictim?.nickname || victimNickname,
      killDetails,
    };
  }

  /**
   * 查询指定昵称的玩家是否击杀过当前用户，返回死亡详情
   *
   * 功能说明：
   * - 查询两个玩家之间的反向击杀记录
   * - 同时查询正向击杀记录
   * - 仅查询本地数据库，不调用 PUBG API
   *
   * @param nickname - 当前用户昵称
   * @param killerNickname - 击杀者昵称
   * @returns 被击杀历史记录，包含死亡详情和统计数据
   */
  async getKilledByHistory(
    nickname: string,
    killerNickname: string,
  ): Promise<VictimKillHistoryResponse> {
    const [cachedVictim, cachedKiller] = await Promise.all([
      this.loadUser(nickname),
      this.loadUser(killerNickname),
    ]);

    const [deathEvents] = await Promise.all([
      this.killEventService.findByKillerOrName(
        cachedKiller?.pubgId ?? null,
        cachedKiller ? null : killerNickname,
        cachedVictim?.pubgId ?? null,
        cachedVictim ? null : nickname,
      ),
      this.killEventService.findByKillerOrName(
        cachedVictim?.pubgId ?? null,
        cachedVictim ? null : nickname,
        cachedKiller?.pubgId ?? null,
        cachedKiller ? null : killerNickname,
      ),
    ]);

    const killDetails = deathEvents.map((event) => ({
      matchId: event.matchId,
      matchTime: event.match?.playedAt ?? null,
      mapName: event.match?.mapName ?? null,
      gameMode: event.match?.gameMode ?? null,
      weaponId: event.weaponId,
      distance: event.distance,
      isHeadshot: event.isHeadshot,
      timestamp: event.timestamp,
      killerId: event.killerId,
      killerName: event.killerName,
      victimId: event.victimId,
      victimName: event.victimName,
      // 同队击杀（打自己人）：两队都有值且相等。老数据 teamId 为 NULL → false
      isTeamKill: isTeamKill(event.killerTeamId, event.victimTeamId),
    }));

    return {
      userId: cachedVictim?.pubgId || 'unknown',
      nickname: cachedVictim?.nickname || nickname,
      targetId:
        cachedKiller?.pubgId ||
        (deathEvents.length > 0
          ? (deathEvents[0].killerId ?? 'unknown')
          : 'unknown'),
      targetNickname: cachedKiller?.nickname || killerNickname,
      killDetails,
    };
  }

  // ============================================================
  // 公开 API - 死亡笔记分页查询
  // ============================================================

  /**
   * 分页查询死亡笔记数据，按天分组
   *
   * 功能说明：
   * - 数据库层面分页：先获取日期列表分页，再只查询对应日期的数据
   * - 按天分组展示比赛数据
   * - 包含缓存机制提高查询性能
   *
   * @param nickname - 用户昵称
   * @param page - 页码（从 1 开始）
   * @param pageSize - 每页天数
   * @returns 分页的死亡笔记数据，包含比赛分组和统计信息
   */
  async getDeathNotePaginated(
    nickname: string,
    page: number = 1,
    pageSize: number = 10,
  ): Promise<DeathNotePaginatedResponse> {
    const cacheKey = `deathnote:${this.time.timezone}:${nickname}:${page}:${pageSize}`;
    const cached = await cache.get<DeathNotePaginatedResponse>(cacheKey);
    if (cached) {
      return cached;
    }

    const cachedUser = await this.loadUser(nickname);
    if (!cachedUser) {
      return this.createEmptyPaginatedResponse(nickname, page, pageSize);
    }

    const userId = cachedUser.pubgId;
    const allDates = await this.killEventService.getMatchDates(userId);

    const totalDays = allDates.length;
    const totalPages = Math.ceil(totalDays / pageSize);
    const validPage = Math.max(1, Math.min(page, totalPages || 1));

    const startIndex = (validPage - 1) * pageSize;
    const paginatedDates = allDates.slice(startIndex, startIndex + pageSize);

    if (paginatedDates.length === 0) {
      return this.createEmptyPaginatedResponse(
        cachedUser.nickname,
        validPage,
        pageSize,
        totalDays,
        totalPages,
      );
    }

    const startDate = paginatedDates[paginatedDates.length - 1];
    const endDate = paginatedDates[0];
    // 按**请求时区**切天（不是 UTC）—— 与 day.date 的口径一致
    const startDateTime = this.dayBounds(startDate).start;
    const endDateTime = this.dayBounds(endDate).end;

    const killEvents = await this.killEventService.findByUserIdAndDateRange(
      userId,
      startDateTime,
      endDateTime,
    );
    const matchMap = await this.killEventService.groupEventsByMatch(
      killEvents,
      userId,
    );

    const pageMatches = Array.from(matchMap.values())
      .filter((match) => match.kills > 0 || match.deaths > 0)
      .sort((a, b) => {
        const timeA = a.matchTime?.getTime() || 0;
        const timeB = b.matchTime?.getTime() || 0;
        return timeB - timeA;
      });

    const pageDays = this.killEventService.groupMatchesByDay(pageMatches);
    const { startDate: globalStartDate, endDate: globalEndDate } =
      this.killEventService.calculateDateRange(
        allDates.map((date) => ({ date, matches: [], kills: 0, deaths: 0 })),
      );

    const lifetime = await this.computeLifetimeTotals(userId, allDates);

    const result: DeathNotePaginatedResponse = {
      userId,
      nickname: cachedUser.nickname,
      totalDays,
      startDate: globalStartDate,
      endDate: globalEndDate,
      page: validPage,
      pageSize,
      // total 与 totalDays 同值：totalDays 是业务语义（总天数），
      // total 是分页语义（分页基准），前端分页组件统一读 total
      total: totalDays,
      totalPages,
      days: pageDays,
      ...lifetime,
    };

    await cache.set(cacheKey, result, this.CACHE_TTL);
    return result;
  }

  /**
   * 获取有数据的日期列表（用于日历绿点显示）
   *
   * 功能说明：
   * - 获取用户所有有击杀/死亡数据的日期
   * - 获取用户吃鸡的日期列表
   * - 包含缓存机制提高查询性能
   *
   * @param nickname - 用户昵称
   * @returns 有数据的日期列表和吃鸡日期列表
   */
  async getAvailableDates(nickname: string): Promise<{
    dates: string[];
    winDates: string[];
    /** 日期 → 当天对局数（日历背景深浅用） */
    dailyTotals: Record<string, number>;
  }> {
    // 缓存 key 带 v2：结构变了（加了 dailyTotals），旧缓存会让前端拿到 undefined
    const cacheKey = `deathnote:${this.time.timezone}:${nickname}:dates:v2`;
    const cached = await cache.get<{
      dates: string[];
      winDates: string[];
      dailyTotals: Record<string, number>;
    }>(cacheKey);
    if (cached) {
      return cached;
    }

    const cachedUser = await this.loadUser(nickname);
    if (!cachedUser) {
      return { dates: [], winDates: [], dailyTotals: {} };
    }

    const userId = cachedUser.pubgId;

    // 日期口径：**以 user_matches 为准**（打过就算一天），不再用「有击杀事件的日子」。
    //
    // 后者只在「解析过」的场次上有数据 —— 同步入库但还没解析时，日历会只剩零星几天，
    // 明明库里有 3800 场却显示「只有 5 天有数据」，非常误导。
    // 而且 `getMatchDates` 是按 UTC 切天、按天查询（`dayBounds`）是按业务时区，
    // 两者本来就差一天；改成 `getDailyMatchCounts` 的 key 之后口径统一。
    const [dailyTotals, winDates] = await Promise.all([
      // 每天打了几局 —— 同时也是「有哪些天」的来源
      this.userMatchService.getDailyMatchCounts(userId),
      this.userMatchService.getWinDays(userId),
    ]);

    const allDates = Object.keys(dailyTotals).sort().reverse();
    const result = { dates: allDates, winDates, dailyTotals };
    await cache.set(cacheKey, result, this.CACHE_TTL);
    return result;
  }

  /**
   * 找「和我交过手的人」（昵称模糊匹配 q）。
   *
   * ## 数据源：`kill_events`，不依赖任何插件
   *
   * 我杀过的人 + 杀过我的人 —— 这两个方向合起来就是「交手记录」。
   * `KillEvent` 自带 `killerName` / `victimName`，不用 JOIN `users`。
   *
   * **为什么不用 `sniper_suspects`**：那是狙击分析的产物（带 level / llr 档位），
   * 关掉插件就没了。而「我和谁交过手」是基础事实，应该由基础数据回答。
   *
   * ## 和 sniper 版的语义差异
   *
   * sniper 版返回「所有接触过的人」（含只是靠近过、没交火的）；
   * 这里只返回「有击杀关系的人」——对「对手查询」够用，
   * 因为那个页面的核心就是对比击杀/被杀次数。
   */
  async findOpponents(
    nickname: string,
    q: string,
  ): Promise<Array<{ userId: string; nickname: string }>> {
    const qq = (q || '').trim();
    if (!qq) return [];

    const user = await this.loadUser(nickname);
    if (!user) return [];
    const me = user.pubgId;

    const [killed, killedBy] = await Promise.all([
      // 我杀的
      this.prisma.client.killEvent.findMany({
        where: { killerId: me, victimName: { contains: qq } },
        select: { victimId: true, victimName: true },
        distinct: ['victimId'],
        take: 10,
      }),
      // 杀我的
      this.prisma.client.killEvent.findMany({
        where: {
          victimId: me,
          killerId: { not: null },
          killerName: { contains: qq },
        },
        select: { killerId: true, killerName: true },
        distinct: ['killerId'],
        take: 10,
      }),
    ]);

    const out = new Map<string, string>();
    for (const r of killed) {
      if (r.victimId) out.set(r.victimId, r.victimName);
    }
    for (const r of killedBy) {
      if (r.killerId && r.killerName) out.set(r.killerId, r.killerName);
    }

    return [...out]
      .slice(0, 10)
      .map(([userId, nickname]) => ({ userId, nickname }));
  }

  /**
   * 按日期查询死亡笔记数据
   *
   * 功能说明：
   * - 数据库层面过滤：只查询指定日期的数据
   * - 按天分组展示比赛数据
   * - 包含缓存机制提高查询性能
   *
   * @param nickname - 用户昵称
   * @param date - 日期字符串（YYYY-MM-DD）
   * @returns 指定日期的死亡笔记数据，包含比赛分组和统计信息
   */
  async getDeathNoteByDate(
    nickname: string,
    date: string,
    includeLifetime = false,
  ): Promise<DeathNotePaginatedResponse> {
    const cacheKey = `deathnote:${this.time.timezone}:${nickname}:date:${date}${includeLifetime ? ':life' : ''}`;
    const cached = await cache.get<DeathNotePaginatedResponse>(cacheKey);
    if (cached) {
      return cached;
    }

    const cachedUser = await this.loadUser(nickname);
    if (!cachedUser) {
      return this.createEmptyPaginatedResponse(nickname, 1, 1);
    }

    const userId = cachedUser.pubgId;
    // 按**请求时区**切天，与分组名 day.date 同口径
    const startDateTime = this.dayBounds(date).start;
    const endDateTime = this.dayBounds(date).end;

    const killEvents = await this.killEventService.findByUserIdAndDateRange(
      userId,
      startDateTime,
      endDateTime,
    );
    const matchMap = await this.killEventService.groupEventsByMatch(
      killEvents,
      userId,
    );

    const dayMatches = Array.from(matchMap.values())
      .filter((match) => match.kills > 0 || match.deaths > 0)
      .sort((a, b) => {
        const timeA = a.matchTime?.getTime() || 0;
        const timeB = b.matchTime?.getTime() || 0;
        return timeB - timeA;
      });

    const totalKills = dayMatches.reduce((sum, m) => sum + m.kills, 0);
    const totalDeaths = dayMatches.reduce((sum, m) => sum + m.deaths, 0);

    /**
     * 当天口径的吃鸡数与 AI 击杀数。
     *
     * 这两个字段以前只在 `includeLifetime` 分支里出现 —— 于是客户端按天查时
     * 拿到的是 `undefined`，KPI 面板上的「AI 击杀」只能退回「数当前列表里的
     * killDetails」，而 AI 击杀分散在 150 多个不同日期里，**当天往往一个都没有**，
     * 于是常年显示 0（这就是那个「击杀 AI 数常为 0」的 bug）。
     *
     * 现在两处都给：当天口径从这里算（零额外查询，killEvents 已经在手上），
     * 累计口径仍由 `computeLifetimeTotals` 覆盖。
     */
    const dayWins = dayMatches.filter((m) => m.won).length;
    const dayAIKills = killEvents.filter(
      (e) =>
        e.killerId === userId &&
        typeof e.victimId === 'string' &&
        e.victimId.startsWith('ai'),
    ).length;

    const dayData =
      dayMatches.length > 0
        ? { date, matches: dayMatches, kills: totalKills, deaths: totalDeaths }
        : null;

    const allDates = await this.killEventService.getMatchDates(userId);
    const { startDate, endDate } = this.killEventService.calculateDateRange(
      allDates.map((d) => ({ date: d, matches: [], kills: 0, deaths: 0 })),
    );

    const result: DeathNotePaginatedResponse = {
      userId,
      nickname: cachedUser.nickname,
      totalDays: allDates.length,
      startDate,
      endDate,
      page: 1,
      pageSize: allDates.length,
      total: 0,
      totalPages: 1,
      days: dayData ? [dayData] : [],
      // 默认给「当天」的合计；首屏需要 KPI 显示累计（与分页接口一致），
      // 所以传 includeLifetime 时覆盖成全部历史
      ...(includeLifetime
        ? await this.computeLifetimeTotals(userId, allDates)
        : {
            totalKills,
            totalDeaths,
            totalMatches: dayMatches.length,
            totalWins: dayWins,
            totalAIKills: dayAIKills,
          }),
    };

    await cache.set(cacheKey, result, this.CACHE_TTL);
    return result;
  }

  async getDeathNoteByDateRange(
    nickname: string,
    startDate: string,
    endDate: string,
  ): Promise<DeathNotePaginatedResponse> {
    const cacheKey = `deathnote:${this.time.timezone}:${nickname}:range:${startDate}:${endDate}`;
    const cached = await cache.get<DeathNotePaginatedResponse>(cacheKey);
    if (cached) {
      return cached;
    }

    const cachedUser = await this.loadUser(nickname);
    if (!cachedUser) {
      return this.createEmptyPaginatedResponse(nickname, 1, 1);
    }

    const userId = cachedUser.pubgId;
    // 按**请求时区**切天，与分组名 day.date 同口径
    const startDateTime = this.dayBounds(startDate).start;
    const endDateTime = this.dayBounds(endDate).end;

    // 两条 SQL 出全部数据：摘要 + 明细。
    //
    // 原来走 killEvent.findMany({ include: { match } })，把每条击杀明细
    // 连同 Match 一起拉进内存（156 天 = 5850 行 × 9 字段 + JOIN 后的 Match），
    // 再用 groupEventsByMatch 在 JS 里合并成 3450 场 —— 实测 354ms，且随范围线性。
    //
    // 现在：
    //   ① 摘要让 SQLite 直接 GROUP BY 出「每场击杀/死亡数」，只回 3450 行
    //   ② 明细用裸 SQL 取（Prisma 反序列化 5850 个对象要 134ms，裸 SQL 68ms）
    //   ③ JS 只做一次索引组装，不再逐条判归属
    // 原来是一条 JOIN + 两个 SUM(CASE WHEN) 的裸 SQL。
    //
    // 换成「从 Match 出发 + 两次 groupBy」：
    //   ① Match.findMany({ where: { killEvents: { some: {...} } } })
    //      —— `some` 就是 SQL 里「这场有我的击杀/死亡」那个 EXISTS
    //   ② 两次 groupBy 分别数「我杀了几次」和「我死了几次」
    //   ③ JS 合并
    //
    // 实测 3489 场 → 完全一致（0 差异场次），75ms → 147ms（2×）。
    // 慢的部分是 Prisma 反序列化 3489 个对象 + userMatches 关联，
    // 这段本来就是「序列化 5850 条明细要 134ms」注释里提过的同一类开销。
    const [matchedMatches, killGroups, deathGroups] = await Promise.all([
      this.prisma.client.match.findMany({
        where: {
          killEvents: {
            some: {
              OR: [{ killerId: userId }, { victimId: userId }],
              timestamp: { gte: startDateTime, lte: endDateTime },
            },
          },
        },
        select: {
          id: true,
          playedAt: true,
          mapName: true,
          gameMode: true,
          matchType: true,
          userMatches: {
            where: { userId },
            select: { ranking: true, won: true },
          },
        },
      }),
      this.prisma.client.killEvent.groupBy({
        by: ['matchId'],
        where: {
          killerId: userId,
          timestamp: { gte: startDateTime, lte: endDateTime },
        },
        _count: { _all: true },
      }),
      this.prisma.client.killEvent.groupBy({
        by: ['matchId'],
        where: {
          victimId: userId,
          timestamp: { gte: startDateTime, lte: endDateTime },
        },
        _count: { _all: true },
      }),
    ]);

    const killsByMatch = new Map(
      killGroups.map((g) => [g.matchId, g._count._all]),
    );
    const deathsByMatch = new Map(
      deathGroups.map((g) => [g.matchId, g._count._all]),
    );
    const summaryRows = matchedMatches.map((m) => {
      const um = m.userMatches[0];
      return {
        matchId: m.id,
        playedAt: m.playedAt.getTime(),
        mapName: m.mapName,
        gameMode: m.gameMode,
        matchType: m.matchType,
        ranking: um?.ranking ?? null,
        won: um ? (um.won ? 1 : 0) : null,
        kills: killsByMatch.get(m.id) ?? 0,
        deaths: deathsByMatch.get(m.id) ?? 0,
      };
    });

    // 击杀/死亡明细**不在这里查**。
    //
    // 156 天有 5850 条明细，光查询 70ms、序列化进响应体又是几十毫秒，
    // 而前端只在用户点开某一场时才需要（KillItem 只渲染武器/对手/距离/爆头）。
    // 现在只返回每场摘要（1448 天 → 3450 行），明细走
    // GET /death-note/nickname/:nickname/match/:matchId/kill-details 按场取。

    const dayMatches: MatchGroup[] = [];
    for (const r of summaryRows || []) {
      const matchId = String(r.matchId);
      const kills = Number(r.kills) || 0;
      const deaths = Number(r.deaths) || 0;
      // 与旧实现一致：只保留有击杀或死亡的对局
      if (kills === 0 && deaths === 0) continue;

      const matchTime =
        r.playedAt === null || r.playedAt === undefined
          ? null
          : new Date(Number(r.playedAt));
      const base = {
        matchId,
        matchTime,
        mapName: r.mapName ?? null,
        gameMode: r.gameMode ?? null,
        matchType: r.matchType ?? null,
        ranking:
          r.ranking === null || r.ranking === undefined
            ? null
            : Number(r.ranking),
        won: Number(r.won) === 1,
        kills,
        deaths,
      };

      // 明细留空，由前端按需拉取（见 getMatchKillDetails）。
      //
      // 共享同一个冻结的空数组，而不是每场各建两个 []：
      // 3450 场就是 6900 个空数组对象，V8 每个至少占 32 字节，
      // 光这一项就 200KB+；共享后是 2 个。

      dayMatches.push({
        ...base,
        killDetails: EMPTY_DETAILS,
        deathDetails: EMPTY_DETAILS,
      });
    }

    dayMatches.sort((a, b) => {
      const timeA = a.matchTime?.getTime() || 0;
      const timeB = b.matchTime?.getTime() || 0;
      return timeB - timeA;
    });

    const totalKills = dayMatches.reduce((sum, m) => sum + m.kills, 0);
    const totalDeaths = dayMatches.reduce((sum, m) => sum + m.deaths, 0);

    const dayGroups = this.killEventService.groupMatchesByDay(dayMatches);

    const allDates = await this.killEventService.getMatchDates(userId);
    const { startDate: globalStartDate, endDate: globalEndDate } =
      this.killEventService.calculateDateRange(
        allDates.map((d) => ({ date: d, matches: [], kills: 0, deaths: 0 })),
      );

    const result: DeathNotePaginatedResponse = {
      userId,
      nickname: cachedUser.nickname,
      totalDays: allDates.length,
      startDate: globalStartDate,
      endDate: globalEndDate,
      page: 1,
      pageSize: allDates.length,
      total: 0,
      totalPages: 1,
      days: dayGroups,
      totalKills,
      totalDeaths,
      totalMatches: dayMatches.length,
      /**
       * 区间查询原来**完全没有**这两个字段 —— 客户端 KPI 的「吃鸡 / AI 击杀」
       * 一进区间视图就是空，只能靠兜底数列表，而区间明细里 killDetails 是共享空数组
       * （见 `EMPTY_DETAILS`），兜底也数不出东西，于是稳定显示 0。
       *
       * 口径与上面的 `totalKills` 一致：**只算这个区间**。
       */
      totalWins: dayMatches.filter((m) => m.won).length,
      totalAIKills: await this.countAIKills(userId, startDateTime, endDateTime),
    };

    await cache.set(cacheKey, result, this.CACHE_TTL);
    return result;
  }

  /**
   * 单场的击杀/死亡明细（按需加载）。
   *
   * 从 getDeathNoteByDateRange 里拆出来的：区间查询一次可能涉及几千场、
   * 上万条明细，全塞进响应体既拖慢接口也拖慢序列化，而前端只在
   * 用户展开某一张卡片时才需要。
   */
  async getMatchKillDetails(
    nickname: string,
    matchId: string,
  ): Promise<{ kills: any[]; deaths: any[] }> {
    const user = await this.loadUser(nickname);
    if (!user) return { kills: [], deaths: [] };
    const userId = user.pubgId;

    const rows = await this.prisma.client.killEvent.findMany({
      where: { matchId, OR: [{ killerId: userId }, { victimId: userId }] },
      select: {
        killerId: true,
        killerName: true,
        victimId: true,
        victimName: true,
        weaponId: true,
        distance: true,
        isHeadshot: true,
        killerTeamId: true,
        victimTeamId: true,
        timestamp: true,
      },
    });

    const kills: any[] = [];
    const deaths: any[] = [];
    for (const d of rows || []) {
      const item = {
        matchId,
        weaponId: d.weaponId,
        victimName: d.victimName,
        victimId: d.victimId,
        killerName: d.killerName ?? 'Unknown',
        killerId: d.killerId,
        distance: Number(d.distance) || 0,
        isHeadshot: Number(d.isHeadshot) === 1,
        isTeamKill: isTeamKill(d.killerTeamId, d.victimTeamId),
        timestamp: new Date(Number(d.timestamp)),
      };
      if (d.killerId === userId) kills.push(item);
      else if (d.victimId === userId) deaths.push(item);
    }
    return { kills, deaths };
  }

  // ============================================================
  // 公开 API - 狙击查询
  // ============================================================

  /**
   * 狙击查询：统计与指定目标玩家的相互击杀互动次数
   *
   * 功能说明：
   * - 统计击杀当前玩家 2 次以上的玩家
   * - 按击杀次数排名，返回前 5 名
   * - 支持指定目标玩家进行精确查询
   * - 包含缓存机制提高查询性能
   *
   * @param nickname - 用户昵称
   * @param targetNickname - 目标玩家昵称（可选）
   * @returns 狙击手列表，包含相互击杀统计数据
   */
  async getSniperList(
    nickname: string,
    targetNickname?: string,
  ): Promise<SniperQueryResponse> {
    const cacheKey = `deathnote:${this.time.timezone}:${nickname}:snipers:${targetNickname || 'all'}`;
    const cached = await cache.get<SniperQueryResponse>(cacheKey);
    if (cached) {
      return cached;
    }

    const cachedUser = await this.loadUser(nickname);
    if (!cachedUser) {
      return { userId: '', nickname, totalSnipers: 0, snipers: [] };
    }

    const userId = cachedUser.pubgId;
    const result = await this.killEventService.getSniperStats(userId);

    const response: SniperQueryResponse = {
      userId,
      nickname: cachedUser.nickname,
      totalSnipers: result.totalSnipers,
      snipers: result.snipers.map((s) => ({
        killerName: s.killerName,
        killerId: s.killerId,
        killsByThem: s.killsByThem,
        killsByMe: s.killsByMe,
        totalInteractions: s.totalInteractions,
      })),
    };

    await cache.set(cacheKey, response, this.CACHE_TTL);
    return response;
  }

  // ============================================================
  // 私有方法 - 辅助函数
  // ============================================================

  /**
   * 创建空的分页响应
   *
   * 功能说明：
   * - 当用户不存在或无数据时返回空响应
   * - 保持响应格式一致性
   *
   * @param nickname - 用户昵称
   * @param page - 页码
   * @param pageSize - 每页大小
   * @param totalDays - 总天数（默认 0）
   * @param totalPages - 总页数（默认 0）
   * @returns 空的分页响应对象
   */
  private createEmptyPaginatedResponse(
    nickname: string,
    page: number,
    pageSize: number,
    totalDays = 0,
    totalPages = 0,
  ): DeathNotePaginatedResponse {
    return {
      userId: '',
      nickname,
      totalDays,
      startDate: null,
      endDate: null,
      page,
      pageSize,
      total: totalDays,
      totalPages,
      days: [],
      totalKills: 0,
      totalDeaths: 0,
      totalMatches: 0,
    };
  }

  /**
   * 按用户全部有数据的日期汇总终身击杀/死亡/比赛场次统计
   * 用于补全响应中缺失的 totalKills/totalDeaths/totalMatches（前端面板依赖这些字段）
   */
  /**
   * 某一天（请求时区下的那一天）的闭区间 [起, 止]。
   *
   * 下游 `findByUserIdAndDateRange` / KillEvent 查询用的是 `gte` + `lte`，
   * 所以把 `dayRange` 的半开区间 `lt` 退 1ms，得到 `23:59:59.999` —— 语义等价。
   *
   * **为什么必须走 dayRange**：原来这里直接写
   *   `new Date(date + 'T00:00:00.000Z')` / `'...T23:59:59.999Z'`
   * 即「按 UTC 切天」。但分组名（day.date）是按请求时区算的，
   * 于是出现「分组标 11-18，实际按 UTC 11-17 查」——
   * `2026-11-17T17:59:10Z`（上海 11-18 01:59）会被归到 11-17 那一组。
   *
   * 实测：改前上海时区下 0 场跨天比赛归错，改后正确。
   */
  private dayBounds(dateStr: string): { start: Date; end: Date } {
    return this.time.dayBounds(dateStr);
  }

  /**
   * AI 击杀数（`victimId` 以 `ai` 开头）。
   *
   * 带时间窗时只数这个区间 —— 区间查询的 KPI 要和它的 `totalKills` 同口径，
   * 否则「击杀 300 / AI 击杀 277」会让人以为一半都是打 AI。
   */
  private async countAIKills(
    userId: string,
    from?: Date,
    to?: Date,
  ): Promise<number> {
    const where: Record<string, unknown> = {
      killerId: userId,
      victimId: { startsWith: 'ai' },
    };
    if (from && to) where.match = { playedAt: { gte: from, lte: to } };
    const n = await this.prisma.client.killEvent.count({ where: where as any });
    return Number(n ?? 0);
  }

  private async computeLifetimeTotals(
    userId: string,
    allDates: string[],
  ): Promise<{
    totalKills: number;
    totalDeaths: number;
    totalMatches: number;
    totalWins: number;
    totalAIKills: number;
  }> {
    if (allDates.length === 0) {
      return {
        totalKills: 0,
        totalDeaths: 0,
        totalMatches: 0,
        totalWins: 0,
        totalAIKills: 0,
      };
    }
    // 按**请求时区**切天（与分组名同口径）；allDates 上面已判非空
    const startDateTime = this.dayBounds(allDates[allDates.length - 1]).start;
    const endDateTime = this.dayBounds(allDates[0]).end;
    const killEvents = await this.killEventService.findByUserIdAndDateRange(
      userId,
      startDateTime,
      endDateTime,
    );
    const matchMap = await this.killEventService.groupEventsByMatch(
      killEvents,
      userId,
    );
    const matches = Array.from(matchMap.values()).filter(
      (m) => m.kills > 0 || m.deaths > 0,
    );
    // 吃鸡 / AI 击杀 / 被狙击局数也一并按全量算。
    // KPI 面板是并排展示的，三项累计三项当天会让人以为数据错了
    // （之前就是：击杀 2302、吃鸡 0，因为吃鸡是按当前列表算的）。
    const [winRow, aiRow] = await Promise.all([
      this.prisma.client.userMatch.count({ where: { userId, won: true } }),
      // AI 击杀数，口径统一走 countAIKills
      this.countAIKills(userId),
    ]);

    return {
      totalKills: matches.reduce((sum, m) => sum + m.kills, 0),
      totalDeaths: matches.reduce((sum, m) => sum + m.deaths, 0),
      totalMatches: matches.length,
      // winRow 现在是 count() 返回的 number（原来是 raw 的 [{n}]）
      totalWins: Number(winRow ?? 0),
      // aiRow 现在是 count() 返回的 number（原来是 raw 的 [{ n }]）
      totalAIKills: Number(aiRow ?? 0),
    };
  }

}
