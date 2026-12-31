import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { GameDataI18nService } from '../../../game-data-i18n/game-data-i18n.service';
import { TimeUtil } from '../../../common/time.util';
import { chunkIdsIn } from '../../../common/query-shape.util';
import { mapImageUrl, mapThumbUrl, resolveMapMeta } from './map-meta';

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

export interface MapDeathPlayerSummary {
  userId: string;
  nickname: string;
  deaths: number;
}

export interface ClientMapDeathMapSummary {
  mapName: string;
  label: string;
  imageUrl: string | null;
  /** 地图卡缩略图（256×256），避免列表加载 8K 大图 */
  thumbUrl: string | null;
  worldSize: number;
  hasImage: boolean;
  /** 我在这张地图的死亡次数（victimId = 用户） */
  myDeaths: number;
}

export interface ClientMapDeathsOverview {
  /** 是否有可展示的对局（没有死亡记录 / 未参与对局为 false） */
  ready: boolean;
  pubgId: string;
  maps: ClientMapDeathMapSummary[];
  totalMyDeaths: number;
  totalMyDeathMatches: number;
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
 * 展示口径（2026-12-31 调整）：
 * - 管理端只展示「已生成死亡笔记的玩家」（death_note_generations.is_generated = true）
 *   自己的死亡位置，不再展示同场其他玩家的死亡；可按已生成玩家页签切换；
 * - 客户端只能看到当前玩家自己的死亡位置（不再提供「同场全部」）。
 *
 * 数据表 `map_death_events` 仍然记录全场死亡事件（遥测/2D 回放），仅查询侧收口。
 * 所有 `victimId IN (生成玩家列表)` 都走 chunkIdsIn 固定形状分块（见 conventions §10.1）。
 */
@Injectable()
export class MapDeathsQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly gameI18n: GameDataI18nService,
    private readonly time: TimeUtil,
  ) {}

  /**
   * 日期范围（`YYYY-MM-DD`，按请求时区的自然日）→ 死亡时间过滤条件。
   * `from` 取当天 00:00:00.000，`to` 取当天 23:59:59.999；
   * 与死亡笔记按用户时区分组的口径一致（X-Timezone 由中间件写入请求上下文）。
   */
  private rangeWhere(
    from?: string,
    to?: string,
  ): Pick<Prisma.MapDeathEventWhereInput, 'timestamp'> {
    if (!from && !to) return {};
    const timestamp: Prisma.DateTimeFilter = {};
    if (from) timestamp.gte = this.time.dayBounds(from).start;
    if (to) timestamp.lte = this.time.dayBounds(to).end;
    return { timestamp };
  }

  private labelOf(mapName: string | null | undefined): string {
    if (!mapName) return '';
    return this.gameI18n.translateMap(mapName);
  }

  /** 已生成死亡笔记的玩家（去重，按 userId） */
  private async generatedPlayers(): Promise<
    Array<{ userId: string; nickname: string }>
  > {
    const rows = await this.prisma.client.deathNoteGeneration.findMany({
      where: { isGenerated: true },
      select: {
        userId: true,
        user: { select: { nickname: true } },
      },
    });
    return rows.map((r) => ({
      userId: r.userId,
      nickname: r.user.nickname || r.userId,
    }));
  }

  /** 已生成玩家 id 列表（用于管理端概览统计与保护） */
  async generatedUserIds(): Promise<string[]> {
    const rows = await this.prisma.client.deathNoteGeneration.findMany({
      where: { isGenerated: true },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /**
   * 管理端查询的受害者范围：
   * - playerId 为空：全部已生成死亡笔记的玩家；
   * - playerId 指定：仅当该玩家已生成死亡笔记时生效，否则返回空范围（不会越权查到未生成玩家）。
   */
  private async resolveVictimIds(playerId?: string): Promise<string[]> {
    const ids = await this.generatedUserIds();
    const pid = playerId?.trim();
    if (pid) return ids.includes(pid) ? [pid] : [];
    return ids;
  }

  private emptyPoints(mapName: string): {
    mapName: string;
    mapLabel: string;
    imageUrl: string | null;
    worldSize: number;
    hasImage: boolean;
    total: number;
    returned: number;
    truncated: boolean;
    deaths: MapDeathPointRow[];
  } {
    const meta = resolveMapMeta(mapName);
    return {
      mapName: mapName || meta.name,
      mapLabel: this.labelOf(mapName || meta.name),
      imageUrl: mapImageUrl(mapName || meta.name),
      worldSize: meta.worldSize,
      hasImage: !!meta.image,
      total: 0,
      returned: 0,
      truncated: false,
      deaths: [],
    };
  }

  /** 管理端玩家页签：已生成死亡笔记玩家 + 各自死亡标注数 */
  async listPlayers(): Promise<{
    players: MapDeathPlayerSummary[];
    totalDeaths: number;
  }> {
    const gens = await this.generatedPlayers();
    if (!gens.length) return { players: [], totalDeaths: 0 };

    const ids = gens.map((g) => g.userId);
    const deathByUser = new Map<string, number>();
    for (const chunk of chunkIdsIn(ids)) {
      const groups = await this.prisma.client.mapDeathEvent.groupBy({
        by: ['victimId'],
        where: { victimId: { in: chunk } },
        _count: { _all: true },
      });
      for (const g of groups) {
        deathByUser.set(
          g.victimId,
          (deathByUser.get(g.victimId) ?? 0) + g._count._all,
        );
      }
    }

    const players = gens
      .map((g) => ({
        userId: g.userId,
        nickname: g.nickname,
        deaths: deathByUser.get(g.userId) ?? 0,
      }))
      .sort((a, b) => {
        if (b.deaths !== a.deaths) return b.deaths - a.deaths;
        return a.nickname.localeCompare(b.nickname);
      });

    const totalDeaths = [...deathByUser.values()].reduce((s, n) => s + n, 0);
    return { players, totalDeaths };
  }

  /** 地图列表：只统计已生成死亡笔记玩家（或指定已生成玩家）的死亡标注 */
  async listMaps(params: { playerId?: string } = {}): Promise<{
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
    const victimIds = await this.resolveVictimIds(params.playerId);
    if (!victimIds.length) {
      return { maps: [], totalDeaths: 0, totalMatches: 0 };
    }

    const deathByMap = new Map<string, number>();
    const matchIdsByMap = new Map<string, Set<string>>();
    const allMatchIds = new Set<string>();

    for (const chunk of chunkIdsIn(victimIds)) {
      const [groups, rows] = await Promise.all([
        this.prisma.client.mapDeathEvent.groupBy({
          by: ['mapName'],
          where: { victimId: { in: chunk } },
          _count: { _all: true },
        }),
        this.prisma.client.match.findMany({
          where: { mapDeaths: { some: { victimId: { in: chunk } } } },
          select: { id: true, mapName: true },
        }),
      ]);
      for (const g of groups) {
        deathByMap.set(
          g.mapName,
          (deathByMap.get(g.mapName) ?? 0) + g._count._all,
        );
      }
      for (const r of rows) {
        allMatchIds.add(r.id);
        if (!r.mapName) continue;
        let set = matchIdsByMap.get(r.mapName);
        if (!set) {
          set = new Set<string>();
          matchIdsByMap.set(r.mapName, set);
        }
        set.add(r.id);
      }
    }

    const names = [...deathByMap.keys()].sort((a, b) => {
      const da = deathByMap.get(a) ?? 0;
      const db = deathByMap.get(b) ?? 0;
      if (db !== da) return db - da;
      return a.localeCompare(b);
    });

    const maps = names.map((name) => ({
      mapName: name,
      label: this.labelOf(name),
      imageUrl: mapImageUrl(name),
      worldSize: resolveMapMeta(name).worldSize,
      deaths: deathByMap.get(name) ?? 0,
      matches: matchIdsByMap.get(name)?.size ?? 0,
    }));

    const totalDeaths = [...deathByMap.values()].reduce((s, n) => s + n, 0);
    return { maps, totalDeaths, totalMatches: allMatchIds.size };
  }

  /** 某张地图下有（已生成玩家）死亡记录的对局（最近 N 场） */
  async listMatches(params: {
    mapName?: string;
    playerId?: string;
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
    const victimIds = await this.resolveVictimIds(params.playerId);
    if (!victimIds.length) return { matches: [], total: 0 };

    const mapName = params.mapName?.trim() || undefined;
    const search = params.search?.trim() || undefined;
    const take = Math.min(200, Math.max(1, params.limit ?? 60));

    // 跨已生成玩家分块查询，同一场含多个已生成玩家时按 matchId 去重
    const rowById = new Map<
      string,
      {
        id: string;
        mapName: string | null;
        gameMode: string | null;
        matchType: string | null;
        playedAt: Date | null;
      }
    >();
    for (const chunk of chunkIdsIn(victimIds)) {
      const rows = await this.prisma.client.match.findMany({
        where: {
          mapDeaths: { some: { victimId: { in: chunk } } },
          ...(mapName ? { mapName } : {}),
          ...(search ? { id: { contains: search } } : {}),
        },
        orderBy: { playedAt: 'desc' },
        select: {
          id: true,
          mapName: true,
          gameMode: true,
          matchType: true,
          playedAt: true,
        },
      });
      for (const r of rows) {
        if (!rowById.has(r.id)) rowById.set(r.id, r);
      }
    }

    const allRows = [...rowById.values()].sort(
      (a, b) => (b.playedAt?.getTime() ?? 0) - (a.playedAt?.getTime() ?? 0),
    );
    const total = allRows.length;
    const rows = allRows.slice(0, take);
    if (!rows.length) return { matches: [], total };

    // 每场只统计已生成玩家的死亡数（用于场次下拉展示）
    const countByMatch = new Map<string, number>();
    const matchChunks = chunkIdsIn(rows.map((r) => r.id));
    for (const chunk of chunkIdsIn(victimIds)) {
      for (const matchChunk of matchChunks) {
        const counts = await this.prisma.client.mapDeathEvent.groupBy({
          by: ['matchId'],
          where: {
            victimId: { in: chunk },
            matchId: { in: matchChunk },
          },
          _count: { _all: true },
        });
        for (const c of counts) {
          countByMatch.set(
            c.matchId,
            (countByMatch.get(c.matchId) ?? 0) + c._count._all,
          );
        }
      }
    }

    return {
      total,
      matches: rows.map((r) => ({
        id: r.id,
        mapName: r.mapName ?? '',
        mapLabel: this.labelOf(r.mapName),
        playedAt: r.playedAt ? r.playedAt.toISOString() : null,
        gameMode: r.gameMode,
        matchType: r.matchType,
        deathCount: countByMatch.get(r.id) ?? 0,
      })),
    };
  }

  /** 死亡点：只返回已生成死亡笔记玩家（或指定已生成玩家）的死亡位置 */
  async listPoints(params: {
    mapName?: string;
    matchId?: string;
    playerId?: string;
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
    const take = Math.min(10000, Math.max(1, params.limit ?? 5000));

    if (!mapName && matchId) {
      const match = await this.prisma.client.match.findUnique({
        where: { id: matchId },
        select: { mapName: true },
      });
      mapName = match?.mapName ?? '';
    }

    const empty = this.emptyPoints(mapName);
    const victimIds = await this.resolveVictimIds(params.playerId);
    if (!victimIds.length) return empty;

    const baseWhere: Prisma.MapDeathEventWhereInput = {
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

    let total = 0;
    const collected: PointRecord[] = [];
    for (const chunk of chunkIdsIn(victimIds)) {
      const where: Prisma.MapDeathEventWhereInput = {
        ...baseWhere,
        victimId: { in: chunk },
      };
      const [count, rows] = await Promise.all([
        this.prisma.client.mapDeathEvent.count({ where }),
        this.prisma.client.mapDeathEvent.findMany({
          where,
          orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
          take: take + 1,
          select: POINT_SELECT,
        }),
      ]);
      total += count;
      collected.push(...rows);
    }

    collected.sort(
      (a, b) => b.timestamp.getTime() - a.timestamp.getTime() || b.id - a.id,
    );
    const truncated = total > take;
    const list = collected.slice(0, take);

    return {
      ...empty,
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
   * 客户端「死亡地图」概览：只汇总当前玩家（pubgId）自己的死亡位置。
   * 不再提供「同场全部」——客户端不展示其他玩家的死亡。
   */
  async overviewForUser(
    pubgId: string,
    params: { from?: string; to?: string } = {},
  ): Promise<ClientMapDeathsOverview> {
    const uid = pubgId.trim();
    if (!uid) {
      return {
        ready: false,
        pubgId: '',
        maps: [],
        totalMyDeaths: 0,
        totalMyDeathMatches: 0,
        totalMaps: 0,
      };
    }

    const victimWhere: Prisma.MapDeathEventWhereInput = {
      victimId: uid,
      ...this.rangeWhere(params.from, params.to),
    };
    const [myByMap, myDeathMatches] = await Promise.all([
      this.prisma.client.mapDeathEvent.groupBy({
        by: ['mapName'],
        where: victimWhere,
        _count: { _all: true },
      }),
      this.prisma.client.mapDeathEvent.findMany({
        where: victimWhere,
        distinct: ['matchId'],
        select: { matchId: true },
      }),
    ]);

    const maps: ClientMapDeathMapSummary[] = myByMap
      .map((g) => {
        const meta = resolveMapMeta(g.mapName);
        return {
          mapName: g.mapName,
          label: this.labelOf(g.mapName),
          imageUrl: mapImageUrl(g.mapName),
          thumbUrl: mapThumbUrl(g.mapName),
          worldSize: meta.worldSize,
          hasImage: !!meta.image,
          myDeaths: g._count._all,
        };
      })
      .sort((a, b) => {
        if (b.myDeaths !== a.myDeaths) return b.myDeaths - a.myDeaths;
        return a.mapName.localeCompare(b.mapName);
      });

    const totalMyDeaths = myByMap.reduce((s, g) => s + g._count._all, 0);

    return {
      ready: maps.length > 0,
      pubgId: uid,
      maps,
      totalMyDeaths,
      totalMyDeathMatches: myDeathMatches.length,
      totalMaps: maps.length,
    };
  }

  /**
   * 客户端死亡点查询：固定返回当前玩家自己的死亡标注（victimId = pubgId）。
   * 支持按地图 + 可选日期范围（`from/to` 为 YYYY-MM-DD，缺省全部历史）；
   * 上限 10000（客户端默认 5000），保证全量历史不被截断。
   */
  async pointsForUser(
    pubgId: string,
    params: {
      mapName: string;
      from?: string;
      to?: string;
      limit?: number;
    },
  ): Promise<ClientMapDeathPoints> {
    const uid = pubgId.trim();
    const mapName = params.mapName.trim();
    const take = Math.min(10000, Math.max(1, params.limit ?? 5000));

    const where: Prisma.MapDeathEventWhereInput = {
      mapName,
      victimId: uid,
      ...this.rangeWhere(params.from, params.to),
    };

    const [total, rows] = await Promise.all([
      this.prisma.client.mapDeathEvent.count({ where }),
      this.prisma.client.mapDeathEvent.findMany({
        where,
        orderBy: [{ timestamp: 'desc' }, { id: 'desc' }],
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
