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

/**
 * 地图死亡记录的展示查询（管理端数据页用）。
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
        select: {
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
        },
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
      deaths: list.map((r) => ({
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
      })),
    };
  }
}
