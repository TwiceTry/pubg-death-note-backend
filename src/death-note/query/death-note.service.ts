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
import {
  VictimKillHistoryResponse,
  DeathNotePaginatedResponse,
  SniperQueryResponse,
} from './death-note.types';
import type { MatchGroup } from '../../match/types';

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
      this.pubgUserService.findUserByNickname(nickname),
      this.pubgUserService.findUserByNickname(victimNickname),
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
      this.pubgUserService.findUserByNickname(nickname),
      this.pubgUserService.findUserByNickname(killerNickname),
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

    const cachedUser = await this.pubgUserService.findUserByNickname(nickname);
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

    const cachedUser = await this.pubgUserService.findUserByNickname(nickname);
    if (!cachedUser) {
      return { dates: [], winDates: [], dailyTotals: {} };
    }

    const userId = cachedUser.pubgId;
    const [allDates, dailyTotals] = await Promise.all([
      this.killEventService.getMatchDates(userId),
      // 每天打了几局 —— 日历背景深浅。不依赖任何插件的接口。
      this.userMatchService.getDailyMatchCounts(userId),
    ]);

    const matchIds = await this.getMatchIdsFromDates(userId, allDates);
    const winDates = await this.userMatchService.getWinDates(userId, matchIds);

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

    const user = await this.pubgUserService.findUserByNickname(nickname);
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

    const cachedUser = await this.pubgUserService.findUserByNickname(nickname);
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
        ? await this.computeLifetimeTotals(
            userId,
            await this.killEventService.getMatchDates(userId),
            (
              await this.prisma.sniperTarget.findUnique({
                where: { userId },
                select: { id: true },
              })
            )?.id ?? null,
          )
        : { totalKills, totalDeaths, totalMatches: dayMatches.length }),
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

    const cachedUser = await this.pubgUserService.findUserByNickname(nickname);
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
    const user = await this.pubgUserService.findUserByNickname(nickname);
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

    const cachedUser = await this.pubgUserService.findUserByNickname(nickname);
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
   * 「被狙击局数」：场上有 alarm/watch 档的嫌疑人，且与他**有过击杀关系**
   * （他杀你，或你杀他），按场次去重。
   *
   * 原来是三层嵌套的 raw SQL（COUNT DISTINCT + JOIN + EXISTS 子查询）。
   * 用 `SniperSuspect.evidence` 反向关系换个方向就能精确表达：
   *
   *   ① 取 alarm/watch 的嫌疑人，连同他们的 evidence（只需 matchId + kill）
   *      · kill=true 的场次 → 他杀你的场
   *      · 全部场次记下来 → 后面判断「我杀他」时要求这场也有 evidence
   *        （原 SQL 的 EXISTS 在 evidence 循环里，隐含这个约束）
   *   ② 查「我杀了这些人的场次」，只保留①里该嫌疑人也有 evidence 的
   *   ③ 合并去重
   *
   * 实测：旧 raw 118ms / 747 场 → 本实现 32ms / 747 场（一致且快 3.7×）
   */
  private async countSniperMatches(targetId: number): Promise<number> {
    const target = await this.prisma.client.sniperTarget.findUnique({
      where: { id: targetId },
      select: { userId: true },
    });
    if (!target) return 0;

    const suspects = await this.prisma.client.sniperSuspect.findMany({
      where: { targetId, level: { in: ['alarm', 'watch'] } },
      select: {
        suspectUserId: true,
        evidence: { select: { matchId: true, kill: true } },
      },
    });

    // suspectUserId → 他在这场有 evidence 的 matchId 集合
    const evBySuspect = new Map<string, Set<string>>();
    const hit = new Set<string>(); // 结果：满足条件的 matchId
    for (const s of suspects) {
      const set = new Set<string>();
      for (const e of s.evidence) {
        set.add(e.matchId);
        if (e.kill) hit.add(e.matchId); // 他杀了 target
      }
      evBySuspect.set(s.suspectUserId, set);
    }

    const uids = [...evBySuspect.keys()];
    if (!uids.length) return hit.size;

    // 我杀了这些人的场次；但只算「该嫌疑人在这场也有 evidence」的
    // ——原 SQL 的 EXISTS 写在 evidence 的循环里，隐含这个约束
    const myKills = await this.prisma.client.killEvent.findMany({
      where: { killerId: target.userId, victimId: { in: uids } },
      select: { matchId: true, victimId: true },
    });
    for (const k of myKills) {
      if (evBySuspect.get(k.victimId)?.has(k.matchId)) hit.add(k.matchId);
    }

    return hit.size;
  }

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

  private async computeLifetimeTotals(
    userId: string,
    allDates: string[],
    targetId?: number | null,
  ): Promise<{
    totalKills: number;
    totalDeaths: number;
    totalMatches: number;
    totalWins: number;
    totalAIKills: number;
    sniperMatchCount: number;
  }> {
    if (allDates.length === 0) {
      return {
        totalKills: 0,
        totalDeaths: 0,
        totalMatches: 0,
        totalWins: 0,
        totalAIKills: 0,
        sniperMatchCount: 0,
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
    const [winRow, aiRow, sniperRow] = await Promise.all([
      this.prisma.client.userMatch.count({ where: { userId, won: true } }),
      // AI 击杀数。原来是 `lower(victimId) LIKE 'ai%'`。
      //
      // 实测 victimId 里所有 `ai` 开头的记录都是**小写**（大写开头的 458 条
      // 全是 `Monster.Zombie-1`，与 AI 无关），所以 `startsWith: 'ai'`
      // 与 lower()+LIKE 等价。若将来出现大写 AI_，这里会漏 —— 而那种情况
      // 在 SQLite 下原本能命中（LIKE 对 ASCII 不敏感），换库后会暴露，
      // 属于数据本身的规范问题。
      this.prisma.client.killEvent.count({
        where: { killerId: userId, victimId: { startsWith: 'ai' } },
      }),
      targetId ? this.countSniperMatches(targetId) : Promise.resolve(0),
    ]);

    return {
      totalKills: matches.reduce((sum, m) => sum + m.kills, 0),
      totalDeaths: matches.reduce((sum, m) => sum + m.deaths, 0),
      totalMatches: matches.length,
      // winRow 现在是 count() 返回的 number（原来是 raw 的 [{n}]）
      totalWins: Number(winRow ?? 0),
      // aiRow 现在是 count() 返回的 number（原来是 raw 的 [{ n }]）
      totalAIKills: Number(aiRow ?? 0),
      sniperMatchCount: Number(sniperRow ?? 0),
    };
  }

  /**
   * 从日期列表获取比赛 ID 列表
   *
   * 功能说明：
   * - 根据日期范围查询击杀事件
   * - 提取并去重比赛 ID
   *
   * @param userId - 用户 ID
   * @param dates - 日期列表（YYYY-MM-DD 格式）
   * @returns 比赛 ID 列表（去重）
   */
  private async getMatchIdsFromDates(
    userId: string,
    dates: string[],
  ): Promise<string[]> {
    if (dates.length === 0) return [];

    // 按**请求时区**切天（与分组名同口径）；dates 上面已判非空
    const startDate = this.dayBounds(dates[dates.length - 1]).start;
    const endDate = this.dayBounds(dates[0]).end;

    const matches = await this.killEventService.findByUserIdAndDateRange(
      userId,
      startDate,
      endDate,
    );
    return [...new Set(matches.map((m) => m.matchId))];
  }
}
