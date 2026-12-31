import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { readFile } from 'fs/promises';
import * as path from 'path';
import { PrismaService } from '../../../prisma/prisma.service';
import { ReplayPathService } from '../../../replay/replay-path.service';
import { decompressSync } from '../../../telemetry/codec';
import { readTelemetryFileAsync } from '../../../telemetry/io';
import type { MatchAnalysisContext } from '../../analyzer.interface';
import {
  DEFAULT_WORLD_SIZE,
  normalizeMapCoord,
  worldSizeForMap,
} from './map-meta';

export type MapDeathSource = 'telemetry' | 'replay';

export interface MapDeathRecord {
  matchId: string;
  mapName: string;
  victimId: string;
  victimName: string;
  killerId: string | null;
  killerName: string | null;
  victimTeamId: number | null;
  killerTeamId: number | null;
  weaponId: string | null;
  damageReason: string | null;
  distance: number | null;
  x: number;
  y: number;
  z: number | null;
  xNorm: number;
  yNorm: number;
  isSuicide: boolean;
  isTeamKill: boolean;
  isHeadshot: boolean;
  timestamp: Date;
  source: MapDeathSource;
}

interface ParseResult {
  source: MapDeathSource;
  mapName: string | null;
  records: MapDeathRecord[];
}

/**
 * 地图死亡记录：把一场比赛的死亡事件解析成带坐标的点并落库。
 *
 * 数据来源两条，优先顺序：
 *   1. 遥测 `LogPlayerKillV2` / 旧版 `LogPlayerKill` 的 `victim.location`
 *      （精确死亡坐标 + 击杀者/武器/爆头/队伍/距离）。正常每场管线里遥测已在内存中，
 *      直接用 `ctx.telemetryEvents`，没有额外 IO。
 *   2. 2D 回放（PUBG Bridge web-replay）：`f` 是「击倒+击杀」事件流，`p[].h` 是
 *      血量序列，`p[].p` 是轨迹（单位米，×100 转回厘米）。对每个受害者取最后一条
 *      `f`，若其最终血量为 0 则是真正的死亡（被扶起过的击倒不算），位置取该时刻
 *      受害者轨迹。回放坐标与遥测一致，误差 < 1m，可在没有遥测时兜底。
 *
 * 幂等：按 `(matchId, victimId, timestamp)` 唯一。每场先删后写，重跑同一场结果一致。
 */
@Injectable()
export class MapDeathsService {
  private readonly logger = new Logger(MapDeathsService.name);
  private readonly telemetryBaseDir: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly replayPaths: ReplayPathService,
    configService: ConfigService,
  ) {
    const gameDataDir = configService.get<string>(
      'GAME_DATA_DIR',
      './game-data',
    );
    this.telemetryBaseDir = path.join(gameDataDir, 'telemetry-data');
  }

  async analyzeMatch(ctx: MatchAnalysisContext): Promise<{
    deaths: number;
    source: MapDeathSource | 'none';
  }> {
    const parsed = await this.parseMatch(ctx);
    if (!parsed.records.length) {
      // 即使 0 条也清掉旧数据（幂等覆盖，比如回放内容变了）
      await this.prisma.client.mapDeathEvent.deleteMany({
        where: { matchId: ctx.matchId },
      });
      return { deaths: 0, source: parsed.source };
    }

    const unique = this.dedupeByVictimTimestamp(parsed.records);

    await this.prisma.client.$transaction(async (tx) => {
      await tx.mapDeathEvent.deleteMany({ where: { matchId: ctx.matchId } });
      // 单场死亡数通常 < 100；createMany 一次写完即可
      await tx.mapDeathEvent.createMany({
        data: unique.map((r) => ({
          matchId: r.matchId,
          mapName: r.mapName,
          victimId: r.victimId,
          victimName: r.victimName,
          killerId: r.killerId,
          killerName: r.killerName,
          victimTeamId: r.victimTeamId,
          killerTeamId: r.killerTeamId,
          weaponId: r.weaponId,
          damageReason: r.damageReason,
          distance: r.distance,
          x: r.x,
          y: r.y,
          z: r.z,
          xNorm: r.xNorm,
          yNorm: r.yNorm,
          isSuicide: r.isSuicide,
          isTeamKill: r.isTeamKill,
          isHeadshot: r.isHeadshot,
          timestamp: r.timestamp,
          source: r.source,
        })),
      });
    });

    return { deaths: unique.length, source: parsed.source };
  }

  async purge(): Promise<number> {
    const res = await this.prisma.client.mapDeathEvent.deleteMany({});
    return res.count;
  }

  async deleteForMatch(matchId: string): Promise<number> {
    const res = await this.prisma.client.mapDeathEvent.deleteMany({
      where: { matchId },
    });
    return res.count;
  }

  private dedupeByVictimTimestamp(records: MapDeathRecord[]): MapDeathRecord[] {
    const seen = new Set<string>();
    const out: MapDeathRecord[] = [];
    for (const r of records) {
      const key = `${r.victimId}|${r.timestamp.getTime()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
    }
    return out;
  }

  private async parseMatch(ctx: MatchAnalysisContext): Promise<ParseResult> {
    const events = Array.isArray(ctx.telemetryEvents)
      ? ctx.telemetryEvents
      : [];
    const hasTelemetryKills = events.some(
      (e) => e && (e._T === 'LogPlayerKillV2' || e._T === 'LogPlayerKill'),
    );

    // 遥测已在内存（正常每场管线）：直接用遥测，零额外 IO
    if (hasTelemetryKills) {
      const mapName = this.pickTelemetryMapName(events);
      const records = this.extractTelemetryDeaths(ctx.matchId, events, mapName);
      return { source: 'telemetry', mapName, records };
    }

    // 否则尝试 2D 回放（插件独立重跑 / 缺遥测场次）
    const replay = await this.tryReadReplay(ctx);
    if (replay) {
      const mapName = this.pickReplayMapName(replay);
      const records = this.extractReplayDeaths(ctx, replay, mapName);
      if (records.length || !events.length) {
        return { source: 'replay', mapName, records };
      }
    }

    // 遥测事件已在内存但没有击杀：可能确实 0 死亡，直接返回空
    if (events.length) {
      const mapName = this.pickTelemetryMapName(events);
      return { source: 'telemetry', mapName, records: [] };
    }

    // 最后兜底：按 match-data 同目录结构找到磁盘遥测再解析一次
    const diskEvents = await this.readTelemetryFromDisk(ctx.dataPath);
    if (
      diskEvents.some(
        (e) => e && (e._T === 'LogPlayerKillV2' || e._T === 'LogPlayerKill'),
      )
    ) {
      const mapName = this.pickTelemetryMapName(diskEvents);
      const records = this.extractTelemetryDeaths(
        ctx.matchId,
        diskEvents,
        mapName,
      );
      return { source: 'telemetry', mapName, records };
    }

    const mapName = this.pickFallbackMapName(ctx);
    return { source: 'telemetry', mapName, records: [] };
  }

  private pickTelemetryMapName(events: any[]): string | null {
    for (const e of events) {
      if (
        e?._T === 'LogMatchStart' &&
        typeof e.mapName === 'string' &&
        e.mapName
      ) {
        return e.mapName;
      }
    }
    for (const e of events) {
      if (typeof e?.mapName === 'string' && e.mapName) return e.mapName;
    }
    return null;
  }

  private pickReplayMapName(replay: any): string | null {
    const n = replay?.t?.m ?? replay?.m?.n;
    return typeof n === 'string' && n ? n : null;
  }

  private pickFallbackMapName(ctx: MatchAnalysisContext): string | null {
    const m = ctx.matchData;
    const name =
      m?.attributes?.mapName ??
      m?.data?.attributes?.mapName ??
      m?.mapName ??
      null;
    return typeof name === 'string' && name ? name : null;
  }

  private playedAtOf(ctx: MatchAnalysisContext): number | null {
    if (typeof ctx.playedAt === 'number' && Number.isFinite(ctx.playedAt)) {
      return ctx.playedAt;
    }
    const created =
      ctx.matchData?.attributes?.createdAt ??
      ctx.matchData?.data?.attributes?.createdAt;
    if (created) {
      const ms = Date.parse(created);
      if (Number.isFinite(ms)) return ms;
    }
    return null;
  }

  private utcDayKey(ms: number | null): string | null {
    if (ms == null) return null;
    return new Date(ms).toISOString().slice(0, 10);
  }

  private dateFromDataPath(dataPath: string | null | undefined): string | null {
    if (!dataPath) return null;
    const m = /[\\/](\d{4}-\d{2}-\d{2})[\\/]/.exec(dataPath);
    return m ? m[1] : null;
  }

  private async tryReadReplay(ctx: MatchAnalysisContext): Promise<any> {
    const playedAt = this.playedAtOf(ctx);
    const dateStr =
      this.utcDayKey(playedAt) ?? this.dateFromDataPath(ctx.dataPath);
    let file: string | null = null;
    try {
      file = this.replayPaths.resolveReplayFile(
        ctx.matchId,
        dateStr ?? undefined,
      );
    } catch {
      file = null;
    }
    if (!file) return null;
    try {
      const buf = await readFile(file);
      const text = decompressSync(buf).toString('utf-8');
      return JSON.parse(text);
    } catch (e) {
      this.logger.warn(
        `[map_deaths] 读取 2D 回放失败 ${ctx.matchId.slice(0, 8)}: ${(e as Error)?.message ?? e}`,
      );
      return null;
    }
  }

  /**
   * 没有 2D 回放时，从磁盘读取遥测补算死亡位置（如训练场 / Zulu / Range 等
   * 无回放的场次）。
   *
   * `ctx.dataPath` 可能是：
   *   - 绝对路径 `/.../game-data/match-data/2026-12-27/uuid.json`
   *   - 相对路径 `2026-12-27/uuid.json`（matches.data_path 的口径）
   * 旧实现只做 `/match-data/` 字符串替换，遇到相对路径时原样返回 → `readTelemetryFileAsync`
   * 找不到文件、静默返回 []，导致这些场次被记成 0 个死亡点。这里统一换算成
   * `{GAME_DATA_DIR}/telemetry-data/<相对 match-data 的路径>`。
   */
  private async readTelemetryFromDisk(
    dataPath: string | null | undefined,
  ): Promise<any[]> {
    if (!dataPath) return [];
    let rel = dataPath.trim().replace(/\\/g, '/');
    if (!rel) return [];
    const marker = '/match-data/';
    const idx = rel.lastIndexOf(marker);
    if (idx >= 0) {
      rel = rel.slice(idx + marker.length);
    } else if (rel.startsWith('match-data/')) {
      rel = rel.slice('match-data/'.length);
    }
    rel = rel.replace(/^\/+/, '');
    if (!rel) return [];
    const teleBase = path.join(this.telemetryBaseDir, rel);
    try {
      return (await readTelemetryFileAsync(teleBase)) as any[];
    } catch (e) {
      this.logger.warn(
        `[map_deaths] 读取磁盘遥测失败 ${teleBase}: ${(e as Error)?.message ?? e}`,
      );
      return [];
    }
  }

  // ─────────────────────────────────────────────────────────────
  // 遥测来源
  // ─────────────────────────────────────────────────────────────

  private extractTelemetryDeaths(
    matchId: string,
    events: any[],
    mapNameFromEvents: string | null,
  ): MapDeathRecord[] {
    const mapName =
      mapNameFromEvents ?? this.pickTelemetryMapName(events) ?? 'Unknown';
    const worldSize = worldSizeForMap(mapName);
    const out: MapDeathRecord[] = [];

    for (const event of events) {
      if (!event || typeof event._T !== 'string') continue;
      let victimId = '';
      let victimName = '';
      let killerId: string | null = null;
      let killerName: string | null = null;
      let victimTeamId: number | null = null;
      let killerTeamId: number | null = null;
      let weaponId: string | null = null;
      let damageReason: string | null = null;
      let distance: number | null = null;
      let isHeadshot = false;
      let isSuicide = false;
      let location: any = null;
      let timestampMs: number | null = null;

      if (event._T === 'LogPlayerKillV2') {
        const victim = event.victim;
        location = victim?.location;
        victimId = this.str(victim?.accountId);
        victimName = this.str(victim?.name);
        killerId = this.strOrNull(event.killer?.accountId);
        killerName = this.strOrNull(event.killer?.name);
        victimTeamId = this.teamId(victim?.teamId);
        killerTeamId = this.teamId(event.killer?.teamId);
        const kd = event.killerDamageInfo ?? {};
        const fd = event.finishDamageInfo ?? {};
        weaponId =
          this.strOrNull(kd.damageCauserName) ??
          this.strOrNull(fd.damageCauserName) ??
          null;
        damageReason =
          this.strOrNull(fd.damageReason) ??
          this.strOrNull(kd.damageReason) ??
          null;
        distance =
          this.finiteNum(kd.distance) ?? this.finiteNum(fd.distance) ?? null;
        isHeadshot =
          kd.damageReason === 'HeadShot' || fd.damageReason === 'HeadShot';
        isSuicide = event.isSuicide === true;
        const ts = Date.parse(String(event._D ?? event.timestamp ?? ''));
        timestampMs = Number.isFinite(ts) ? ts : null;
      } else if (event._T === 'LogPlayerKill') {
        const victim = event.victim;
        location = victim?.location;
        victimId = this.str(victim?.accountId);
        victimName = this.str(victim?.name);
        killerId = this.strOrNull(event.killer?.accountId);
        killerName = this.strOrNull(event.killer?.name);
        victimTeamId = this.teamId(victim?.teamId);
        killerTeamId = this.teamId(event.killer?.teamId);
        weaponId =
          this.strOrNull(event.damageCauserName) ??
          this.strOrNull(event.damageTypeCategory) ??
          null;
        damageReason = this.strOrNull(event.damageReason) ?? null;
        distance = this.finiteNum(event.distance) ?? null;
        isHeadshot = event.damageReason === 'HeadShot';
        isSuicide = event.isSuicide === true;
        const ts = Date.parse(String(event._D ?? event.timestamp ?? ''));
        timestampMs = Number.isFinite(ts) ? ts : null;
      } else {
        continue;
      }

      if (!victimId || !location) continue;
      const x = this.finiteNum(location.x);
      const y = this.finiteNum(location.y);
      if (x == null || y == null) continue;
      if (timestampMs == null) continue;
      const z = this.finiteNum(location.z) ?? null;

      if (killerId && killerId === victimId) {
        isSuicide = true;
      }
      const isTeamKill =
        !isSuicide &&
        !!killerId &&
        killerId !== victimId &&
        victimTeamId != null &&
        killerTeamId != null &&
        victimTeamId === killerTeamId;

      out.push({
        matchId,
        mapName,
        victimId,
        victimName: victimName || victimId,
        killerId,
        killerName,
        victimTeamId,
        killerTeamId,
        weaponId,
        damageReason,
        distance,
        x,
        y,
        z,
        xNorm: normalizeMapCoord(x, worldSize),
        yNorm: normalizeMapCoord(y, worldSize),
        isSuicide,
        isTeamKill,
        isHeadshot,
        timestamp: new Date(timestampMs),
        source: 'telemetry',
      });
    }
    return out;
  }

  // ─────────────────────────────────────────────────────────────
  // 2D 回放来源
  // ─────────────────────────────────────────────────────────────

  private extractReplayDeaths(
    ctx: MatchAnalysisContext,
    replay: any,
    mapNameFromReplay: string | null,
  ): MapDeathRecord[] {
    const mapName =
      mapNameFromReplay ??
      this.pickReplayMapName(replay) ??
      this.pickFallbackMapName(ctx) ??
      'Unknown';
    const replayWidth = this.finiteNum(replay?.t?.w);
    const replayHeight = this.finiteNum(replay?.t?.h);
    const worldSize =
      replayWidth && replayWidth > 0
        ? replayWidth
        : replayHeight && replayHeight > 0
          ? replayHeight
          : worldSizeForMap(mapName) || DEFAULT_WORLD_SIZE;

    const players: any[] = Array.isArray(replay?.p) ? replay.p : [];
    const fEvents: any[] = Array.isArray(replay?.f) ? replay.f : [];
    if (!players.length || !fEvents.length) return [];

    const playedAt = this.playedAtOf(ctx);

    // f 同时包含击倒（y=1）和击杀（y=0）事件；只有 y=0 是真正的死亡记录。
    // 同一玩家在同一场里可能死多次（例如被救起/复活后再死），所以不能按
    // 受害者去重成一条，必须保留每一个 y=0 的死亡事件——唯一键是
    // (matchId, victimId, timestamp)，不同时刻的多次死亡都能落库。
    const hasY = fEvents.some((f) => f && f.y !== undefined);
    let deathEvents: any[];
    if (hasY) {
      deathEvents = fEvents.filter(
        (f) => f && (f.y === 0 || f.y === false || f.y === '0'),
      );
    } else {
      // 极早期回放没有 y 字段时退回旧口径：每个受害者最后一条 f，且最终血量为 0
      const sortedF = [...fEvents].sort(
        (a, b) => (this.finiteNum(a?.t) ?? 0) - (this.finiteNum(b?.t) ?? 0),
      );
      const lastByVictim = new Map<number, any>();
      for (const f of sortedF) {
        const b = this.finiteNum(f?.b);
        if (b == null || !Number.isInteger(b) || b < 0 || b >= players.length) {
          continue;
        }
        lastByVictim.set(b, f);
      }
      deathEvents = [];
      for (const [victimIndex, f] of lastByVictim) {
        const finalHealth = this.lastHealth(players[victimIndex]);
        if (finalHealth != null && finalHealth > 0) continue;
        deathEvents.push(f);
      }
    }
    deathEvents.sort(
      (a, b) => (this.finiteNum(a?.t) ?? 0) - (this.finiteNum(b?.t) ?? 0),
    );

    const out: MapDeathRecord[] = [];
    for (const f of deathEvents) {
      const victimIndex = this.finiteNum(f?.b);
      if (
        victimIndex == null ||
        !Number.isInteger(victimIndex) ||
        victimIndex < 0 ||
        victimIndex >= players.length
      ) {
        continue;
      }
      const victimPlayer = players[victimIndex];
      const victimInfo = victimPlayer?.i;
      const victimId = this.str(victimInfo?.a);
      if (!victimId) continue;

      const tSec = this.finiteNum(f?.t);
      if (tSec == null) continue;
      const pos = this.positionAt(victimPlayer, tSec);
      if (!pos) continue;

      // 回放坐标单位是米；×100 转成与遥测一致的厘米
      const x = pos.x * 100;
      const y = pos.y * 100;

      const killerIndex = this.finiteNum(f?.a);
      const killerPlayer =
        killerIndex != null &&
        Number.isInteger(killerIndex) &&
        killerIndex >= 0 &&
        killerIndex < players.length
          ? players[killerIndex]
          : null;
      const killerInfo = killerPlayer?.i;
      const rawKillerId = this.strOrNull(killerInfo?.a);
      const isSuicide = killerIndex === victimIndex || rawKillerId === victimId;
      const killerId = isSuicide ? null : rawKillerId;
      const killerName = isSuicide ? null : this.strOrNull(killerInfo?.n);
      const victimTeamId = this.teamId(victimInfo?.t);
      const killerTeamId = isSuicide ? null : this.teamId(killerInfo?.t);
      const victimName = this.strOrNull(victimInfo?.n) ?? victimId;
      const isTeamKill =
        !isSuicide &&
        !!killerId &&
        killerId !== victimId &&
        victimTeamId != null &&
        killerTeamId != null &&
        victimTeamId === killerTeamId;

      const timestampMs =
        playedAt != null ? playedAt + Math.round(tSec * 1000) : null;
      if (timestampMs == null) continue;

      out.push({
        matchId: ctx.matchId,
        mapName,
        victimId,
        victimName,
        killerId,
        killerName,
        victimTeamId,
        killerTeamId,
        weaponId: null,
        damageReason: null,
        distance: null,
        x,
        y,
        z: null,
        xNorm: normalizeMapCoord(x, worldSize),
        yNorm: normalizeMapCoord(y, worldSize),
        isSuicide,
        isTeamKill,
        isHeadshot: f?.h === true,
        timestamp: new Date(timestampMs),
        source: 'replay',
      });
    }
    return out;
  }

  private lastHealth(player: any): number | null {
    const h = player?.h;
    const values = h?.h;
    if (!Array.isArray(values) || !values.length) return null;
    return this.finiteNum(values[values.length - 1]);
  }

  private positionAt(
    player: any,
    tSec: number,
  ): { x: number; y: number } | null {
    const ts = player?.p?.t;
    const xs = player?.p?.x;
    const ys = player?.p?.y;
    if (
      !Array.isArray(ts) ||
      !Array.isArray(xs) ||
      !Array.isArray(ys) ||
      !ts.length
    ) {
      return null;
    }
    let idx = 0;
    for (let i = 0; i < ts.length; i++) {
      if ((this.finiteNum(ts[i]) ?? Infinity) <= tSec) idx = i;
      else break;
    }
    const x = this.finiteNum(xs[idx]);
    const y = this.finiteNum(ys[idx]);
    if (x == null || y == null) return null;
    return { x, y };
  }

  private str(v: unknown): string {
    return typeof v === 'string' ? v : '';
  }

  private strOrNull(v: unknown): string | null {
    return typeof v === 'string' && v ? v : null;
  }

  private finiteNum(v: unknown): number | null {
    const n = typeof v === 'number' ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  }

  private teamId(v: unknown): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }
}
