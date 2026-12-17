// src/pubg/kill-event.service.ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  DeathNoteDataResult,
  KillHistoryResult,
  SniperStatsResult,
  DeathNoteDataGroupedResult,
} from '../death-note/generation/types';
import type { MatchGroup, DayMatchGroup } from './types';
import { UserMatchService } from './user-match.service';
import { TimeUtil } from '../common/time.util';
import { chunkIdsIn } from '../common/query-shape.util';
import { isTeamKill } from './team-kill.util';

@Injectable()
export class KillEventService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly userMatchService: UserMatchService,
    private readonly time: TimeUtil,
  ) {}

  // ============================================================
  // 公开 API - 击杀事件查询（基础）
  // ============================================================

  /**
   * 查询用户所有击杀事件（带比赛信息）
   *
   * 功能说明：
   * - 查询用户作为击杀者或被击杀者的所有事件
   * - 包含关联的比赛信息（时间、地图、模式）
   * - 按时间倒序排列
   *
   * @param userId - 用户 ID
   * @returns 击杀事件列表
   */
  async findByUserId(userId: string) {
    return this.prisma.client.killEvent.findMany({
      where: {
        OR: [{ killerId: userId }, { victimId: userId }],
      },
      orderBy: { timestamp: 'desc' },
      include: {
        match: {
          select: {
            playedAt: true,
            mapName: true,
            gameMode: true,
            matchType: true,
          },
        },
      },
    });
  }

  /**
   * 按用户 ID 和日期范围查询击杀事件
   *
   * 功能说明：
   * - 查询指定日期范围内的击杀事件
   * - 包含关联的比赛信息
   * - 按时间倒序排列
   * - 使用 UNION ALL 方式查询，提高索引利用率
   *
   * @param userId - 用户 ID
   * @param startDate - 开始日期
   * @param endDate - 结束日期
   * @returns 击杀事件列表
   */
  async findByUserIdAndDateRange(
    userId: string,
    startDate: Date,
    endDate: Date,
  ) {
    // 分别查询击杀事件和死亡事件，避免 OR 条件导致全表扫描
    const killerEvents = await this.prisma.client.killEvent.findMany({
      where: {
        killerId: userId,
        match: {
          playedAt: {
            gte: startDate,
            lte: endDate,
          },
        },
      },
      include: {
        match: {
          select: {
            playedAt: true,
            mapName: true,
            gameMode: true,
            matchType: true,
          },
        },
      },
      orderBy: { timestamp: 'desc' },
    });

    const victimEvents = await this.prisma.client.killEvent.findMany({
      where: {
        victimId: userId,
        match: {
          playedAt: {
            gte: startDate,
            lte: endDate,
          },
        },
      },
      include: {
        match: {
          select: {
            playedAt: true,
            mapName: true,
            gameMode: true,
            matchType: true,
          },
        },
      },
      orderBy: { timestamp: 'desc' },
    });

    // 合并并去重（处理同一事件既是击杀者又是受害者的情况）
    const allEvents = [...killerEvents, ...victimEvents];
    const seen = new Set<string>();

    return allEvents
      .filter((event) => {
        // 使用事件唯一标识去重
        const key = `${event.matchId}-${event.victimId}-${event.timestamp.getTime()}`;
        if (seen.has(key)) {
          return false;
        }
        seen.add(key);
        return true;
      })
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime());
  }

  /**
   * 查询特定击杀者对特定受害者的击杀记录
   *
   * 功能说明：
   * - 查询两个玩家之间的单向击杀记录
   * - 包含关联的比赛信息
   * - 按时间倒序排列
   *
   * @param killerId - 击杀者 ID
   * @param victimId - 受害者 ID
   * @returns 击杀事件列表
   */
  async findByKillerAndVictim(killerId: string, victimId: string) {
    return this.prisma.client.killEvent.findMany({
      where: {
        killerId,
        victimId,
      },
      include: {
        match: {
          select: {
            playedAt: true,
            mapName: true,
            gameMode: true,
            matchType: true,
          },
        },
      },
      orderBy: { timestamp: 'desc' },
    });
  }

  /**
   * 按击杀者/受害者 ID 或昵称查询击杀记录（支持混合查询）
   *
   * 功能说明：
   * - 支持 ID 和昵称混合查询
   * - 优先使用 ID，ID 为空时使用昵称
   * - 包含关联的比赛信息
   *
   * @param killerId - 击杀者 ID（可选）
   * @param killerName - 击杀者昵称（可选）
   * @param victimId - 受害者 ID（可选）
   * @param victimName - 受害者昵称（可选）
   * @returns 击杀事件列表
   */
  async findByKillerOrName(
    killerId: string | null,
    killerName: string | null,
    victimId: string | null,
    victimName: string | null,
  ) {
    const where: any = {};

    if (killerId) {
      where.killerId = killerId;
    } else if (killerName) {
      where.killerName = killerName;
    }

    if (victimId) {
      where.victimId = victimId;
    } else if (victimName) {
      where.victimName = victimName;
    }

    return this.prisma.client.killEvent.findMany({
      where,
      include: {
        match: {
          select: {
            playedAt: true,
            mapName: true,
            gameMode: true,
            matchType: true,
          },
        },
      },
      orderBy: { timestamp: 'desc' },
    });
  }

  /**
   * 查询指定日期的击杀事件
   *
   * 功能说明：
   * - 查询用户在某一天（00:00:00 - 23:59:59）的击杀事件
   *
   * @param userId - 用户 ID
   * @param date - 日期字符串（YYYY-MM-DD）
   * @returns 击杀事件列表
   */
  async getKillEventsByDate(userId: string, date: string) {
    // 按**请求时区**切天（原写法是 UTC 边界，跨天比赛会归错组）
    const { start: startDateTime, end: endDateTime } =
      this.time.dayBounds(date);

    return this.findByUserIdAndDateRange(userId, startDateTime, endDateTime);
  }

  // ============================================================
  // 公开 API - 击杀事件查询（筛选）
  // ============================================================

  /**
   * 查询用户被击杀记录（排除 TDM 模式）
   *
   * 功能说明：
   * - 查询用户作为受害者的记录
   * - 排除 TDM（团队死斗）模式
   * - 可选择指定击杀者
   *
   * @param userId - 用户 ID
   * @param targetKillerId - 指定击杀者 ID（可选）
   * @returns 被击杀记录列表（包含击杀者信息）
   */
  async findKilledByUser(userId: string, targetKillerId?: string) {
    const where: any = {
      victimId: userId,
      killerId: { not: null },
      match: {
        gameMode: {
          not: { contains: 'tdm' },
        },
      },
    };

    if (targetKillerId) {
      where.killerId = targetKillerId;
    }

    return this.prisma.client.killEvent.findMany({
      where,
      select: {
        killerId: true,
        killerName: true,
      },
    });
  }

  /**
   * 查询用户击杀记录（排除 TDM 模式）
   *
   * 功能说明：
   * - 查询用户作为击杀者的记录
   * - 排除 TDM（团队死斗）模式
   * - 可选择指定受害者
   *
   * @param userId - 用户 ID
   * @param targetVictimId - 指定受害者 ID（可选）
   * @returns 击杀记录列表（包含受害者信息）
   */
  async findKillsByUser(userId: string, targetVictimId?: string) {
    const where: any = {
      killerId: userId,
      match: {
        gameMode: {
          not: { contains: 'tdm' },
        },
      },
    };

    if (targetVictimId) {
      where.victimId = targetVictimId;
    }

    return this.prisma.client.killEvent.findMany({
      where,
      select: {
        victimId: true,
        victimName: true,
      },
    });
  }

  // ============================================================
  // 公开 API - 击杀统计
  // ============================================================

  /**
   * 统计用户击杀数
   *
   * 功能说明：
   * - 统计用户作为击杀者的事件数量
   * - 可选择日期范围
   *
   * @param userId - 用户 ID
   * @param startDate - 开始日期（可选）
   * @param endDate - 结束日期（可选）
   * @returns 击杀数量
   */
  async countKillsByUserId(
    userId: string,
    startDate?: Date,
    endDate?: Date,
  ): Promise<number> {
    const where: any = { killerId: userId };

    if (startDate && endDate) {
      where.match = {
        playedAt: {
          gte: startDate,
          lte: endDate,
        },
      };
    }

    return this.prisma.client.killEvent.count({ where });
  }

  /**
   * 统计用户死亡数
   *
   * 功能说明：
   * - 统计用户作为受害者的事件数量
   * - 可选择日期范围
   *
   * @param userId - 用户 ID
   * @param startDate - 开始日期（可选）
   * @param endDate - 结束日期（可选）
   * @returns 死亡数量
   */
  async countDeathsByUserId(
    userId: string,
    startDate?: Date,
    endDate?: Date,
  ): Promise<number> {
    const where: any = { victimId: userId };

    if (startDate && endDate) {
      where.match = {
        playedAt: {
          gte: startDate,
          lte: endDate,
        },
      };
    }

    return this.prisma.client.killEvent.count({ where });
  }

  // ============================================================
  // 公开 API - 日期查询
  // ============================================================

  /**
   * 获取用户所有有击杀/死亡数据的比赛日期
   *
   * 功能说明：
   * - 查询用户参与过的所有有击杀事件的日期
   * - 按日期去重并降序排列
   *
   * @param userId - 用户 ID
   * @returns 比赛日期列表（YYYY-MM-DD 格式，降序）
   */
  async getMatchDates(userId: string): Promise<string[]> {
    // 直接用 KillEvent JOIN Match，不走 `Match.killEvents.some(...)` 相关子查询。
    //
    // 后者会让 SQLite 对 22 万场 Match 逐个去 KillEvent（39 万行）里探一次，
    // 实测 53ms；改成从 KillEvent 侧驱动（killerId/victimId 都有 timestamp 索引）
    // 再 JOIN Match 取 playedAt，20ms。
    //
    // ⚠️ 日期口径：SQL 里刻意**不加** '+8 hours'，与本项目其它分天逻辑一致
    //    （kill-event.service 的 groupMatchesByDay、user-match.service 都用
    //    `new Date(x).toISOString().split('T')[0]`，即 UTC 分天）。
    //    加时区会让日历标记的日期与列表里的日期错开一天。
    // SQLite 专有写法 `date(m.playedAt/1000, 'unixepoch')`，PostgreSQL 不支持。
    // 改成两步查询 + JS 去重：
    //   ① 取该用户涉及的 matchId（distinct）
    //   ② 查这些场的 playedAt，转 UTC 日期后去重排序
    //
    // 注意口径：这里**按 UTC 分天**（不加 +8 小时），与 groupMatchesByDay、
    // user-match 列表里的日期口径一致。加时区会让日历标记与列表错开一天。
    const myMatches = await this.prisma.client.killEvent.findMany({
      where: { OR: [{ killerId: userId }, { victimId: userId }] },
      select: { matchId: true },
      distinct: ['matchId'],
    });
    const matchIds = myMatches.map((r) => r.matchId);
    if (!matchIds.length) return [];

    // 分块：这个玩家所有击杀过的场次可能有几千条
    const matches: Array<{ playedAt: Date }> = [];
    for (const chunk of chunkIdsIn(matchIds)) {
      matches.push(
        ...(await this.prisma.client.match.findMany({
          where: { id: { in: chunk } },
          select: { playedAt: true },
        })),
      );
    }
    const daySet = new Set<string>();
    for (const m of matches) {
      // 按配置时区分天。原来用 toISOString 是 UTC 口径，与其它按天统计不一致
      // —— 同一场比赛在不同口径下可能落在不同的天（实测 35.7% 受影响）。
      daySet.add(this.time.dayKey(m.playedAt));
    }
    return [...daySet].sort().reverse();
  }

  // ============================================================
  // 公开 API - 事件分组
  // ============================================================

  /**
   * 将击杀事件按比赛分组
   *
   * 功能说明：
   * - 将击杀事件列表按比赛 ID 分组
   * - 包含每场比赛的击杀/死亡统计
   * - 包含比赛排名和是否吃鸡信息
   *
   * @param killEvents - 击杀事件列表
   * @param userId - 用户 ID
   * @returns 按比赛分组的 Map
   */
  async groupEventsByMatch(
    killEvents: Array<{
      matchId: string;
      killerId: string | null;
      killerName: string | null;
      victimId: string;
      victimName: string;
      weaponId: string;
      distance: number;
      isHeadshot: boolean;
      killerTeamId?: number | null;
      victimTeamId?: number | null;
      timestamp: Date;
      match?: {
        playedAt: Date;
        mapName: string | null;
        gameMode: string | null;
        matchType: string | null;
      } | null;
    }>,
    userId: string,
  ): Promise<Map<string, MatchGroup>> {
    const matchMap = new Map<string, MatchGroup>();
    const matchIds = [...new Set(killEvents.map((e) => e.matchId))];

    const userMatches =
      await this.userMatchService.findMatchesByUserIdAndMatchIds(
        userId,
        matchIds,
      );

    const rankingMap = new Map<string, number | null>();
    const wonMap = new Map<string, boolean>();
    userMatches.forEach((um) => {
      rankingMap.set(um.matchId, um.ranking);
      wonMap.set(um.matchId, um.won);
    });

    killEvents.forEach((event) => {
      const matchId = event.matchId;

      if (!matchMap.has(matchId)) {
        matchMap.set(matchId, {
          matchId,
          matchTime: event.match?.playedAt ?? null,
          mapName: event.match?.mapName ?? null,
          gameMode: event.match?.gameMode ?? null,
          matchType: event.match?.matchType ?? null,
          ranking: rankingMap.get(matchId) ?? null,
          won: wonMap.get(matchId) ?? false,
          kills: 0,
          deaths: 0,
          killDetails: [],
          deathDetails: [],
        });
      }

      const matchGroup = matchMap.get(matchId)!;

      if (event.killerId === userId) {
        matchGroup.kills++;
        matchGroup.killDetails.push({
          matchId,
          matchTime: event.match?.playedAt ?? null,
          mapName: event.match?.mapName ?? null,
          gameMode: event.match?.gameMode ?? null,
          weaponId: event.weaponId,
          victimName: event.victimName,
          victimId: event.victimId,
          killerName: event.killerName ?? 'Unknown',
          killerId: event.killerId,
          distance: event.distance,
          isHeadshot: event.isHeadshot,
          isTeamKill: isTeamKill(event.killerTeamId, event.victimTeamId),
          timestamp: event.timestamp,
        });
      } else if (event.victimId === userId) {
        matchGroup.deaths++;
        matchGroup.deathDetails.push({
          matchId,
          matchTime: event.match?.playedAt ?? null,
          mapName: event.match?.mapName ?? null,
          gameMode: event.match?.gameMode ?? null,
          weaponId: event.weaponId,
          victimName: event.victimName,
          victimId: event.victimId,
          killerName: event.killerName ?? 'Unknown',
          killerId: event.killerId,
          distance: event.distance,
          isHeadshot: event.isHeadshot,
          isTeamKill: isTeamKill(event.killerTeamId, event.victimTeamId),
          timestamp: event.timestamp,
        });
      }
    });

    return matchMap;
  }

  /**
   * 将比赛按天分组
   *
   * 功能说明：
   * - 将比赛列表按日期分组
   * - 统计每天的击杀/死亡总数
   * - 按日期降序排列
   *
   * @param matches - 比赛列表
   * @returns 按天分组的列表
   */
  groupMatchesByDay(matches: MatchGroup[]): DayMatchGroup[] {
    const dayMap = new Map<string, DayMatchGroup>();

    matches.forEach((match) => {
      // 按配置时区分天（原来 toISOString 是 UTC）
      const matchDate = match.matchTime
        ? this.time.dayKey(new Date(match.matchTime))
        : 'unknown';

      if (!dayMap.has(matchDate)) {
        dayMap.set(matchDate, {
          date: matchDate,
          matches: [],
          kills: 0,
          deaths: 0,
        });
      }

      const dayGroup = dayMap.get(matchDate)!;
      dayGroup.matches.push(match);
      dayGroup.kills += match.kills;
      dayGroup.deaths += match.deaths;
    });

    return Array.from(dayMap.values()).sort((a, b) => {
      if (a.date === 'unknown') return 1;
      if (b.date === 'unknown') return -1;
      return b.date.localeCompare(a.date);
    });
  }

  /**
   * 计算数据起止日期
   *
   * 功能说明：
   * - 从按天分组的列表中提取最早和最晚日期
   *
   * @param allDays - 所有天的列表
   * @returns 起止日期
   */
  calculateDateRange(allDays: DayMatchGroup[]): {
    startDate: string | null;
    endDate: string | null;
  } {
    if (allDays.length === 0) {
      return { startDate: null, endDate: null };
    }

    const endDate = allDays[0].date === 'unknown' ? null : allDays[0].date;
    const startDate =
      allDays[allDays.length - 1].date === 'unknown'
        ? null
        : allDays[allDays.length - 1].date;

    return { startDate, endDate };
  }

  // ============================================================
  // 公开 API - 业务查询（死亡笔记）
  // ============================================================

  /**
   * 获取死亡笔记数据
   *
   * 功能说明：
   * - 获取用户完整的死亡笔记数据
   * - 包含击杀/死亡统计和详细事件列表
   * - 包含生成时间戳
   *
   * @param userId - 用户 ID
   * @param generationCreatedAt - 生成时间
   * @returns 死亡笔记数据结果
   */
  async getDeathNoteData(
    userId: string,
    generationCreatedAt: Date,
  ): Promise<DeathNoteDataResult> {
    const user = await this.prisma.client.user.findFirst({
      where: { pubgId: userId },
    });

    if (!user) {
      throw new Error(`User not found for ID ${userId}`);
    }

    const killEvents = await this.findByUserId(userId);

    const totalKills = killEvents.filter((e) => e.killerId === userId).length;
    const totalDeaths = killEvents.filter((e) => e.victimId === userId).length;

    return {
      userId,
      nickname: user.nickname,
      totalKills,
      totalDeaths,
      killEvents,
      lastUpdated: generationCreatedAt,
    };
  }

  /**
   * 获取按比赛分组的死亡笔记数据
   *
   * 功能说明：
   * - 获取用户完整的死亡笔记数据
   * - 按比赛分组，包含每场比赛的击杀/死亡统计
   * - 包含详细的击杀和死亡事件列表
   * - 一次查询完成分组，避免二次处理
   * - 包含比赛排名和是否吃鸡信息
   *
   * @param userId - 用户 ID
   * @param generationCreatedAt - 生成时间
   * @returns 按比赛分组的死亡笔记数据结果
   */
  async getDeathNoteDataGroupedByMatch(
    userId: string,
    generationCreatedAt: Date,
  ): Promise<DeathNoteDataGroupedResult> {
    const user = await this.prisma.client.user.findFirst({
      where: { pubgId: userId },
    });

    if (!user) {
      throw new Error(`User not found for ID ${userId}`);
    }

    const killEvents = await this.findByUserId(userId);

    const matchIds = [...new Set(killEvents.map((e) => e.matchId))];
    const userMatches =
      await this.userMatchService.findMatchesByUserIdAndMatchIds(
        userId,
        matchIds,
      );

    const rankingMap = new Map<string, number | null>();
    const wonMap = new Map<string, boolean>();
    userMatches.forEach((um) => {
      rankingMap.set(um.matchId, um.ranking);
      wonMap.set(um.matchId, um.won);
    });

    const matchMap = await this.groupEventsByMatch(killEvents, userId);

    const totalKills = killEvents.filter((e) => e.killerId === userId).length;
    const totalDeaths = killEvents.filter((e) => e.victimId === userId).length;

    const matches = Array.from(matchMap.values()).map((group) => ({
      matchId: group.matchId,
      matchTime: group.matchTime,
      mapName: group.mapName,
      gameMode: group.gameMode,
      matchType: group.matchType ?? null,
      ranking: group.ranking,
      won: group.won,
      kills: group.kills,
      deaths: group.deaths,
      killDetails: group.killDetails,
      deathDetails: group.deathDetails,
    }));

    return {
      userId,
      nickname: user.nickname,
      totalKills,
      totalDeaths,
      matches,
      lastUpdated: generationCreatedAt,
    };
  }

  /**
   * 查询两个玩家间的击杀历史
   *
   * 功能说明：
   * - 并行查询两个方向的击杀记录
   * - 返回详细的击杀信息（武器、距离、爆头等）
   * - 包含双方击杀/死亡统计
   *
   * @param killerId - 击杀者 ID
   * @param killerNickname - 击杀者昵称
   * @param victimId - 受害者 ID
   * @param victimNickname - 受害者昵称
   * @returns 击杀历史结果
   */
  async getKillHistoryBetweenPlayers(
    killerId: string,
    killerNickname: string,
    victimId: string,
    victimNickname: string,
  ): Promise<KillHistoryResult> {
    const [killEvents, deathEvents] = await Promise.all([
      this.findByKillerAndVictim(killerId, victimId),
      this.findByKillerAndVictim(victimId, killerId),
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
    }));

    return {
      killerId,
      killerNickname,
      victimId,
      victimNickname,
      totalKills: killEvents.length,
      totalDeaths: deathEvents.length,
      killDetails,
    };
  }

  /**
   * 获取狙击统计（互动次数 2 次及以上的玩家榜单）
   *
   * 功能说明：
   * - 统计与当前玩家互动次数达到 2 次及以上的所有玩家
   * - 互动包括：对方击杀当前玩家、当前玩家击杀对方
   * - 按总互动次数降序排列，返回全部结果
   *
   * @param userId - 用户 ID
   * @param targetUserId - 指定目标玩家 ID（可选）
   * @returns 狙击统计结果
   */
  async getSniperStats(
    userId: string,
    targetUserId?: string,
  ): Promise<SniperStatsResult> {
    const killedByEvents = await this.findKilledByUser(userId, targetUserId);
    const myKillEvents = await this.findKillsByUser(userId, targetUserId);

    const killsByThemMap = new Map<string, { name: string; count: number }>();
    killedByEvents.forEach((event) => {
      if (event.killerId) {
        const existing = killsByThemMap.get(event.killerId);
        if (existing) {
          existing.count++;
        } else {
          killsByThemMap.set(event.killerId, {
            name: event.killerName ?? 'Unknown',
            count: 1,
          });
        }
      }
    });

    const killsByMeMap = new Map<string, { name: string; count: number }>();
    myKillEvents.forEach((event) => {
      if (event.victimId) {
        const existing = killsByMeMap.get(event.victimId);
        if (existing) {
          existing.count++;
        } else {
          killsByMeMap.set(event.victimId, {
            name: event.victimName ?? 'Unknown',
            count: 1,
          });
        }
      }
    });

    const allPlayerIds = new Set([
      ...killsByThemMap.keys(),
      ...killsByMeMap.keys(),
    ]);

    const snipers = Array.from(allPlayerIds)
      .filter((playerId) => !playerId.toLowerCase().startsWith('ai'))
      .map((playerId) => {
        const themData = killsByThemMap.get(playerId);
        const meData = killsByMeMap.get(playerId);
        const killsByThem = themData?.count ?? 0;
        const killsByMe = meData?.count ?? 0;
        return {
          killerId: playerId,
          killerName: themData?.name ?? meData?.name ?? 'Unknown',
          killsByThem,
          killsByMe,
          totalInteractions: killsByThem + killsByMe,
        };
      })
      .filter((s) => s.totalInteractions >= 2)
      .sort((a, b) => b.totalInteractions - a.totalInteractions);

    return {
      totalSnipers: snipers.length,
      snipers,
    };
  }
}
