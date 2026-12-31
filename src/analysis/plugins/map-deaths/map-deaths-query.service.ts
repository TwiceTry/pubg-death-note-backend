import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { GameDataI18nService } from '../../../game-data-i18n/game-data-i18n.service';
import { allMapMetas, mapImageUrl, resolveMapMeta } from './map-meta';

export interface MapDeathPointRow {
  id: number;
  matchId: string;
  mapName: string;
  mapLabel: string;
  victimId: string;
  victimName: string;
  killerId: string | null;
  killerName: string | null;
  weaponId: string | null;
  damageReason: string | null;
  distance: number | null;
  distanceM: number | null;
  x: number;
  y: number;
  z: number | null;
  xNorm: number;
  yNorm: number;
  isSuicide: boolean;
  isTeamKill: boolean;
  isHeadshot: boolean;
  timestamp: string;
  source: string;
}

export interface ClientMapDeathMapSummary {
  mapName: string;
  label: string;
  imageUrl: string | null;
  worldSize: number;
  hasImage: boolean;
  /** 我在这张地图的死亡次数（victimId = 用户） */
  myDeaths: number;
  /** 我参与过的对局里，这张地图上所有人的死亡次数 */
  allDeaths: number;
  /** 我在这张地图参与的对局数 */
  matches: number;
}

export interface ClientMapDeathsOverview {
  /** 是否有可展示的对局（没有生成记录 / 未参与对局为 false） */
  ready: boolean;
  pubgId: string;
  maps: ClientMapDeathMapSummary[];
  totalMyDeaths: number;
  totalMyDeathMatches: number;
  totalAllDeaths: number;
  totalMatches: number;
  totalMaps: number;
}

export interface ClientMapDeathPointRow extends MapDeathPointRow {
  isMine: boolean;
}

export interface ClientMapDeathPoints {
  mapName: string;
  mapLabel: string;
  imageUrl: string | null;
  worldSize: number;
  hasImage: boolean;
  scope: 'me' | 'all';
  total: number;
  returned: number;
  truncated: boolean;
  deaths: ClientMapDeathPointRow[];
}

const POINT_SELECT = {
  id: true,
  matchId: true,
  mapName: true,
  victimId: true,
  victimName: true,
  killerId: true,
  killerName: true,
  weaponId: true,
  damageReason: true,
  distance: true,
  x: true,
  y: true,
  z: true,
  xNorm: true,
  yNorm: true,
  isSuicide: true,
  isTeamKill: true,
  isHeadshot: true,
  timestamp: true,
  source: true,
} satisfies Prisma.MapDeathEventSelect;

type PointRecord = Prisma.MapDeathEventGetPayload<{
  select: typeof POINT_SELECT;
}>;

/**
 * 地图死亡记录的展示查询（管理端数据页 + 客户端公开接口）。
 *
 * 所有接口都只读 `map_death_events`；地图底图 / 世界尺寸来自 map-meta，
 * 中文名走 GameDataI18nService（可在「数据 → 词表」里改）。
 */
@Injectable()
export class MapDeathsQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gameI18n: GameDataI18nService,
  ) {}

  private labelOf(mapName: string | null | undefined): string {
    if (!mapName) return '';
    return this.gameI18n.translateMap(mapName);
  }

  /** 地图列表：带底图/覆盖统计（用于地图选择器） */
  async listMaps(): Promise<{
    maps: Array<{
      mapName: string;
      label: string;
      imageUrl: string | null;
      worldSize: number;
      deaths: number;
      matches: number;
    }>;
    totalDeaths: number;
    totalMatches: number;
  }> {
    const groups = await this.prisma.client.mapDeathEvent.groupBy({
      by: ['mapName'],
      _count: { _all: true },
    });
    const deathByMap = new Map<string, number>(
      groups.map((g) => [g.mapName, g._count._all]),
    );

    const knownOrder = allMapMetas().map((m) => m.name);
    const extraNames = groups
      .map((g) => g.mapName)
      .filter((n) => !knownOrder.includes(n));
    const names = [...knownOrder, ...extraNames];

    const matchCounts = await Promise.all(
      names.map((name) =>
        this.prisma.client.match.count({
          where: { mapName: name, mapDeaths: { some: {} } },
        }),
      ),
    );

    const maps = names
      .map((name, i) => ({
        mapName: name,
        label: this.labelOf(name),
        imageUrl: mapImageUrl(name),
        worldSize: resolveMapMeta(name).worldSize,
        deaths: deathByMap.get(name) ?? 0,
        matches: matchCounts[i],
      }))
      .sort((a, b) => {
        if (b.deaths !== a.deaths) return b.deaths - a.deaths;
        return a.mapName.localeCompare(b.mapName);
      });

    const totalDeaths = groups.reduce((s, g) => s + g._count._all, 0);
    const totalMatches = await this.prisma.client.match.count({
      where: { mapDeaths: { some: {} } },
    });
    return { maps, totalDeaths, totalMatches };
  }

  /** 某张地图下有死亡记录的对局（最近 N 场） */
  async listMatches(params: {
    mapName?: string;
    search?: string;
    limit?: number;
  }): Promise<{
    matches: Array<{
      id: string;
      mapName: string;
      mapLabel: string;
      playedAt: string | null;
      gameMode: string | null;
      matchType: string | null;
      deathCount: number;
    }>;
    total: number;
  }> {
    const mapName = params.mapName?.trim() || undefined;
    const search = params.search?.trim() || undefined;
    const take = Math.min(200, Math.max(1, params.limit ?? 60));

    const where: Prisma.MatchWhereInput = {
      mapDeaths: { some: {} },
      ...(mapName ? { mapName } : {}),
      ...(search ? { id: { contains: search } } : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.client.match.findMany({
        where,
        orderBy: { playedAt: 'desc' },
        take,
        select: {
          id: true,
          mapName: true,
          gameMode: true,
          matchType: true,
          playedAt: true,
          _count: { select: { mapDeaths: true } },
        },
      }),
      this.prisma.client.match.count({ where }),
    ]);

    return {
      total,
      matches: rows.map((r) => ({
        id: r.id,
        mapName: r.mapName ?? '',
        mapLabel: this.labelOf(r.mapName),
        playedAt: r.playedAt ? r.playedAt.toISOString() : null,
        gameMode: r.gameMode,
        matchType: r.matchType,
        deathCount: r._count.mapDeaths,
      })),
    };
  }

  /** 死亡点：按地图 / 对局 / 关键词过滤，最多返回 limit 个 */
  async listPoints(params: {
    mapName?: string;
    matchId?: string;
    search?: string;
    from?: string;
    to?: string;
    limit?: number;
  }): Promise<{
    mapName: string;
    mapLabel: string;
    imageUrl: string | null;
    worldSize: number;
    hasImage: boolean;
    total: number;
    returned: number;
    truncated: boolean;
    deaths: MapDeathPointRow[];
  }> {
    let mapName = params.mapName?.trim() || '';
    const matchId = params.matchId?.trim() || undefined;
    const search = params.search?.trim() || undefined;
    const take = Math.min(3000, Math.max(1, params.limit ?? 1000));

    if (!mapName && matchId) {
      const match = await this.prisma.client.match.findUnique({
        where: { id: matchId },
        select: { mapName: true },
      });
      mapName = match?.mapName ?? '';
    }

    const where: Prisma.MapDeathEventWhereInput = {
      ...(mapName ? { mapName } : {}),
      ...(matchId ? { matchId } : {}),
      ...(search
        ? {
            OR: [
              { victimName: { contains: search } },
              { victimId: { contains: search } },
              { killerName: { contains: search } },
              { killerId: { contains: search } },
            ],
          }
        : {}),
      ...(params.from || params.to
        ? {
            timestamp: {
              ...(params.from ? { gte: new Date(params.from) } : {}),
              ...(params.to ? { lte: new Date(params.to) } : {}),
            },
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.client.mapDeathEvent.count({ where }),
      this.prisma.client.mapDeathEvent.findMany({
        where,
        orderBy: { timestamp: 'desc' },
        take: take + 1,
        select: POINT_SELECT,
      }),
    ]);

    const truncated = rows.length > take;
    const list = truncated ? rows.slice(0, take) : rows;
    const meta = resolveMapMeta(mapName);
    const label = this.labelOf(mapName || meta.name);

    return {
      mapName: mapName || meta.name,
      mapLabel: label,
      imageUrl: mapImageUrl(mapName || meta.name),
      worldSize: meta.worldSize,
      hasImage: !!meta.image,
      total,
      returned: list.length,
      truncated,
      deaths: list.map((r) => this.toPointRow(r)),
    };
  }

  // ------------------------------------------------------------------
  // 客户端公开接口（按 pubgId，只读，无需鉴权）
  // ------------------------------------------------------------------

  /**
   * 客户端「死亡地图」概览：按当前玩家（pubgId）汇总地图与死亡数。
   *
   * - 我的死亡：victimId = pubgId
   * - 同场死亡：只统计该玩家参与的对局（通过 user_matches 关系过滤），
   *   避免把全库其他玩家的死亡暴露给任意访客
   * - 两个数字都按地图聚合，且不依赖分析插件是否开启（关闭后历史标注仍可看）
   */
  async overviewForUser(pubgId: string): Promise<ClientMapDeathsOverview> {
    const uid = pubgId.trim();
    if (!uid) {
      return {
        ready: false,
        pubgId: '',
        maps: [],
        totalMyDeaths: 0,
        totalMyDeathMatches: 0,
        totalAllDeaths: 0,
        totalMatches: 0,
        totalMaps: 0,
      };
    }

    const [myByMap, allByMap, myDeathMatches, matchMaps] = await Promise.all([
      this.prisma.client.mapDeathEvent.groupBy({
        by: ['mapName'],
        where: { victimId: uid },
        _count: { _all: true },
      }),
      this.prisma.client.mapDeathEvent.groupBy({
        by: ['mapName'],
        where: {
          match: { userMatches: { some: { userId: uid } } },
        },
        _count: { _all: true },
      }),
      this.prisma.client.mapDeathEvent.findMany({
        where: { victimId: uid },
        distinct: ['matchId'],
        select: { matchId: true },
      }),
      this.prisma.client.match.groupBy({
        by: ['mapName'],
        where: { userMatches: { some: { userId: uid } } },
        _count: { _all: true },
      }),
    ]);

    const myDeathByMap = new Map(
      myByMap.map((g) => [g.mapName, g._count._all]),
    );
    const allDeathByMap = new Map(
      allByMap.map((g) => [g.mapName, g._count._all]),
    );
    const matchByMap = new Map<string, number>();
    for (const g of matchMaps) {
      const name = g.mapName || 'Unknown';
      matchByMap.set(name, (matchByMap.get(name) ?? 0) + g._count._all);
    }

    const names = new Set<string>([
      ...myDeathByMap.keys(),
      ...allDeathByMap.keys(),
      ...matchByMap.keys(),
    ]);

    const maps: ClientMapDeathMapSummary[] = [...names]
      .map((name) => {
        const meta = resolveMapMeta(name);
        return {
          mapName: name,
          label: this.labelOf(name),
          imageUrl: mapImageUrl(name),
          worldSize: meta.worldSize,
          hasImage: !!meta.image,
          myDeaths: myDeathByMap.get(name) ?? 0,
          allDeaths: allDeathByMap.get(name) ?? 0,
          matches: matchByMap.get(name) ?? 0,
        };
      })
      .filter((m) => m.myDeaths > 0 || m.allDeaths > 0)
      .sort((a, b) => {
        if (b.myDeaths !== a.myDeaths) return b.myDeaths - a.myDeaths;
        if (b.matches !== a.matches) return b.matches - a.matches;
        return a.mapName.localeCompare(b.mapName);
      });

    const totalMyDeaths = myByMap.reduce((s, g) => s + g._count._all, 0);
    const totalAllDeaths = allByMap.reduce((s, g) => s + g._count._all, 0);
    const totalMatches = [...matchByMap.values()].reduce((s, n) => s + n, 0);

    return {
      ready: maps.length > 0,
      pubgId: uid,
      maps,
      totalMyDeaths,
      totalMyDeathMatches: myDeathMatches.length,
      totalAllDeaths,
      totalMatches,
      totalMaps: maps.length,
    };
  }

  /**
   * 客户端死亡点查询。
   *
   * - scope = 'me'：只返回该玩家的死亡标注；
   * - scope = 'all'：返回该玩家参与过的对局里所有玩家的死亡标注（按 user_matches 关系过滤）；
   * - 通过 mapName + 时间范围筛选；上限 2000（客户端默认 1000）。
   */
  async pointsForUser(
    pubgId: string,
    params: {
      mapName: string;
      scope?: 'me' | 'all';
      from?: string;
      to?: string;
      limit?: number;
    },
  ): Promise<ClientMapDeathPoints> {
    const uid = pubgId.trim();
    const scope: 'me' | 'all' = params.scope === 'all' ? 'all' : 'me';
    const mapName = params.mapName.trim();
    const take = Math.min(2000, Math.max(1, params.limit ?? 1000));

    const where: Prisma.MapDeathEventWhereInput = {
      mapName,
      ...(scope === 'all'
        ? { match: { userMatches: { some: { userId: uid } } } }
        : { victimId: uid }),
      ...(params.from || params.to
        ? {
            timestamp: {
              ...(params.from ? { gte: new Date(params.from) } : {}),
              ...(params.to ? { lte: new Date(params.to) } : {}),
            },
          }
        : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.client.mapDeathEvent.count({ where }),
      this.prisma.client.mapDeathEvent.findMany({
        where,
        orderBy: { timestamp: 'desc' },
        take: take + 1,
        select: POINT_SELECT,
      }),
    ]);

    const truncated = rows.length > take;
    const list = truncated ? rows.slice(0, take) : rows;
    const meta = resolveMapMeta(mapName);
    const label = this.labelOf(mapName);

    return {
      mapName,
      mapLabel: label,
      imageUrl: mapImageUrl(mapName),
      worldSize: meta.worldSize,
      hasImage: !!meta.image,
      scope,
      total,
      returned: list.length,
      truncated,
      deaths: list.map((r) => ({
        ...this.toPointRow(r),
        isMine: r.victimId === uid,
      })),
    };
  }

  private toPointRow(r: PointRecord): MapDeathPointRow {
    return {
      id: r.id,
      matchId: r.matchId,
      mapName: r.mapName,
      mapLabel: this.labelOf(r.mapName),
      victimId: r.victimId,
      victimName: r.victimName,
      killerId: r.killerId,
      killerName: r.killerName,
      weaponId: r.weaponId,
      damageReason: r.damageReason,
      distance: r.distance,
      distanceM: r.distance != null ? Math.round(r.distance / 100) : null,
      x: r.x,
      y: r.y,
      z: r.z,
      xNorm: r.xNorm,
      yNorm: r.yNorm,
      isSuicide: r.isSuicide,
      isTeamKill: r.isTeamKill,
      isHeadshot: r.isHeadshot,
      timestamp: r.timestamp.toISOString(),
      source: r.source,
    };
  }
}
