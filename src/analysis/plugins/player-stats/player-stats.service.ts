import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { PubgApiService } from '../../../api-client/pubg-api.service';
import { SeasonService } from '../../../match/season.service';
import { chunkIdsIn } from '../../../common/query-shape.util';
import type {
  PubgGameModeStats,
  PubgGameModeStatsMap,
} from '../../../api-client/types';

/**
 * 官方战绩快照的 TTL（API 节约的核心）：
 * - 赛季：6 小时；生涯：24 小时（变化慢，没必要频繁拉）
 * - 失败 / 404：1 小时后再试（避免连续请求打爆配额）
 */
export const PLAYER_STATS_TTL = {
  seasonMs: 6 * 60 * 60 * 1000,
  lifetimeMs: 24 * 60 * 60 * 1000,
  errorMs: 60 * 60 * 1000,
} as const;

/** 官方生涯接口只支持 PC（steam），其它区服直接标记 unsupported，不浪费请求 */
const LIFETIME_SUPPORTED_SHARDS = new Set(['steam']);

export type PlayerStatsSnapshotStatus =
  | 'ok'
  | 'error'
  | 'not_found'
  | 'unsupported';

export interface PlayerStatsSnapshotView {
  status: string;
  error: string | null;
  fetchedAt: string | null;
  checkedAt: string | null;
  expiresAt: string | null;
  stale: boolean;
  hasData: boolean;
  /** 赛季快照才有 */
  seasonId?: string | null;
  gameModeStats: PubgGameModeStatsMap;
}

export interface PlayerStatsOverviewView {
  ready: boolean;
  pubgId: string;
  nickname: string | null;
  shardId: string | null;
  hasNote: boolean;
  seasonId: string | null;
  season: PlayerStatsSnapshotView | null;
  lifetime: PlayerStatsSnapshotView | null;
  refreshing: boolean;
  serverTime: string;
}

export interface PlayerStatsSnapshotMeta {
  status: string;
  error: string | null;
  fetchedAt: string | null;
  checkedAt: string | null;
  expiresAt: string | null;
  stale: boolean;
  hasData: boolean;
  seasonId?: string | null;
}

export interface PlayerStatsPlayerRow {
  userId: string;
  nickname: string;
  shardId: string | null;
  season: PlayerStatsSnapshotMeta | null;
  lifetime: PlayerStatsSnapshotMeta | null;
  refreshing: boolean;
}

export interface PlayerStatsPlayersView {
  seasonId: string | null;
  ttl: {
    seasonMinutes: number;
    lifetimeMinutes: number;
    errorRetryMinutes: number;
  };
  players: PlayerStatsPlayerRow[];
  generatedAt: string;
}

export interface PlayerKindRefreshResult {
  action: 'fetched' | 'skipped' | 'not_found' | 'error' | 'unsupported';
  status: string;
  error?: string | null;
}

export interface PlayerRefreshResult {
  pubgId: string;
  nickname: string;
  seasonId: string | null;
  season: PlayerKindRefreshResult;
  lifetime: PlayerKindRefreshResult;
}

interface InflightEntry {
  promise: Promise<PlayerRefreshResult>;
  force: boolean;
}

interface SeasonSnapshotRow {
  status: string;
  error: string | null;
  fetchedAt: Date | null;
  checkedAt: Date;
  expiresAt: Date;
  seasonId: string;
  gameModeStats: string;
}

interface LifetimeSnapshotRow {
  status: string;
  error: string | null;
  fetchedAt: Date | null;
  checkedAt: Date;
  expiresAt: Date;
  gameModeStats: string;
}

@Injectable()
export class PlayerStatsService {
  private readonly logger = new Logger(PlayerStatsService.name);

  /**
   * 单飞：同一个玩家的刷新请求只发一次。
   * key = pubgId；value 记录是否强制刷新，用于让后续强制刷新不被普通刷新吞掉。
   */
  private readonly inflight = new Map<string, InflightEntry>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly pubgApi: PubgApiService,
    private readonly seasonService: SeasonService,
  ) {}

  // ============================================================
  // 读：客户端 / 管理端都只读本地快照（不直接打 API）
  // ============================================================

  /**
   * 玩家官方战绩概览（客户端与管理端共用）。
   *
   * `triggerRefresh` 只给客户端 GET 用：如果该玩家是「已生成死亡笔记」的
   * 用户且快照缺失/过期，会在**后台**触发一次单飞刷新并立刻返回旧数据
   * （`refreshing: true`），客户端不会因为等 PUBG API 而卡住。
   */
  async getOverview(
    pubgId: string,
    opts: { triggerRefresh?: boolean } = {},
  ): Promise<PlayerStatsOverviewView> {
    const uid = (pubgId ?? '').trim();
    const now = new Date();
    if (!uid) {
      return {
        ready: false,
        pubgId: '',
        nickname: null,
        shardId: null,
        hasNote: false,
        seasonId: null,
        season: null,
        lifetime: null,
        refreshing: false,
        serverTime: now.toISOString(),
      };
    }

    const [user, generation, seasonRow, lifetimeRow, currentSeason] =
      await Promise.all([
        this.prisma.client.user.findUnique({
          where: { pubgId: uid },
          select: { pubgId: true, nickname: true, shardId: true },
        }),
        this.prisma.client.deathNoteGeneration.findUnique({
          where: { userId: uid },
          select: { isGenerated: true },
        }),
        this.prisma.client.playerSeasonStats.findUnique({
          where: { pubgId: uid },
        }),
        this.prisma.client.playerLifetimeStats.findUnique({
          where: { pubgId: uid },
        }),
        this.prisma.client.season.findFirst({
          where: { isCurrent: true },
          select: { id: true },
        }),
      ]);

    const currentSeasonId = currentSeason?.id ?? null;
    const season = seasonRow
      ? this.seasonView(seasonRow, currentSeasonId, now)
      : null;
    const lifetime = lifetimeRow
      ? this.lifetimeView(lifetimeRow, now)
      : null;
    const hasNote = generation?.isGenerated === true;

    const seasonNeedsRefresh =
      !seasonRow ||
      seasonRow.expiresAt.getTime() <= now.getTime() ||
      (!!currentSeasonId && seasonRow.seasonId !== currentSeasonId);
    const lifetimeNeedsRefresh =
      !lifetimeRow || lifetimeRow.expiresAt.getTime() <= now.getTime();

    let refreshing = this.inflight.has(uid);
    if (
      opts.triggerRefresh &&
      hasNote &&
      (seasonNeedsRefresh || lifetimeNeedsRefresh)
    ) {
      // 后台单飞刷新：不 await，避免客户端请求被 PUBG API 阻塞
      void this.refreshPlayer(uid, { force: false }).catch((e) => {
        this.logger.warn(
          `后台刷新官方战绩失败 ${uid.slice(0, 14)}: ${this.errorText(e)}`,
        );
      });
      refreshing = true;
    }

    return {
      ready: !!(season?.hasData || lifetime?.hasData),
      pubgId: uid,
      nickname: user?.nickname ?? null,
      shardId: user?.shardId ?? null,
      hasNote,
      seasonId: currentSeasonId ?? seasonRow?.seasonId ?? null,
      season,
      lifetime,
      refreshing,
      serverTime: now.toISOString(),
    };
  }

  /** 管理端：已生成死亡笔记玩家的快照列表 */
  async getAdminPlayers(): Promise<PlayerStatsPlayersView> {
    const now = new Date();
    const gens = await this.prisma.client.deathNoteGeneration.findMany({
      where: { isGenerated: true },
      select: { userId: true },
    });
    const ids = [...new Set(gens.map((g) => g.userId))];

    const users: Array<{
      pubgId: string;
      nickname: string;
      shardId: string | null;
    }> = [];
    const seasonBy = new Map<string, SeasonSnapshotRow>();
    const lifetimeBy = new Map<string, LifetimeSnapshotRow>();

    for (const chunk of chunkIdsIn(ids)) {
      const [userRows, seasonRows, lifetimeRows] = await Promise.all([
        this.prisma.client.user.findMany({
          where: { pubgId: { in: chunk } },
          select: { pubgId: true, nickname: true, shardId: true },
        }),
        this.prisma.client.playerSeasonStats.findMany({
          where: { pubgId: { in: chunk } },
        }),
        this.prisma.client.playerLifetimeStats.findMany({
          where: { pubgId: { in: chunk } },
        }),
      ]);
      users.push(...userRows);
      for (const r of seasonRows) seasonBy.set(r.pubgId, r);
      for (const r of lifetimeRows) lifetimeBy.set(r.pubgId, r);
    }
    users.sort((a, b) => a.nickname.localeCompare(b.nickname));

    const currentSeason = await this.prisma.client.season.findFirst({
      where: { isCurrent: true },
      select: { id: true },
    });
    const currentSeasonId = currentSeason?.id ?? null;

    return {
      seasonId: currentSeasonId,
      ttl: {
        seasonMinutes: Math.round(PLAYER_STATS_TTL.seasonMs / 60000),
        lifetimeMinutes: Math.round(PLAYER_STATS_TTL.lifetimeMs / 60000),
        errorRetryMinutes: Math.round(PLAYER_STATS_TTL.errorMs / 60000),
      },
      players: users.map((u) => {
        const s = seasonBy.get(u.pubgId) ?? null;
        const l = lifetimeBy.get(u.pubgId) ?? null;
        return {
          userId: u.pubgId,
          nickname: u.nickname,
          shardId: u.shardId,
          season: s ? this.seasonMeta(s, currentSeasonId, now) : null,
          lifetime: l ? this.lifetimeMeta(l, now) : null,
          refreshing: this.inflight.has(u.pubgId),
        };
      }),
      generatedAt: now.toISOString(),
    };
  }

  // ============================================================
  // 写：刷新（TTL / 单飞 / 错误负缓存）
  // ============================================================

  /**
   * 刷新一个玩家的官方战绩。
   *
   * 普通调用遵守 TTL（过期才请求）；`force: true` 跳过 TTL（管理端手动刷新）。
   * 同一玩家的并发调用共享同一个 promise（单飞）。
   */
  async refreshPlayer(
    pubgId: string,
    opts: { force?: boolean } = {},
  ): Promise<PlayerRefreshResult> {
    const uid = (pubgId ?? '').trim();
    if (!uid) throw new Error('缺少 pubgId');
    const force = opts.force === true;

    const existing = this.inflight.get(uid);
    if (existing) {
      const res = await existing.promise;
      if (!force || existing.force) return res;
    }

    const task = this.doRefresh(uid, force);
    this.inflight.set(uid, { promise: task, force });
    try {
      return await task;
    } finally {
      if (this.inflight.get(uid)?.promise === task) {
        this.inflight.delete(uid);
      }
    }
  }

  /** 刷新全部已生成死亡笔记玩家（顺序执行，避免打爆限流器） */
  async refreshTrackedPlayers(force: boolean): Promise<{
    total: number;
    results: Array<
      | (PlayerRefreshResult & { ok: true })
      | { pubgId: string; nickname: string; ok: false; error: string }
    >;
  }> {
    const gens = await this.prisma.client.deathNoteGeneration.findMany({
      where: { isGenerated: true },
      select: { userId: true },
    });
    const ids = [...new Set(gens.map((g) => g.userId))];
    const users: Array<{ pubgId: string; nickname: string }> = [];
    for (const chunk of chunkIdsIn(ids)) {
      const rows = await this.prisma.client.user.findMany({
        where: { pubgId: { in: chunk } },
        select: { pubgId: true, nickname: true },
      });
      users.push(...rows);
    }
    users.sort((a, b) => a.nickname.localeCompare(b.nickname));

    const results: Array<
      | (PlayerRefreshResult & { ok: true })
      | { pubgId: string; nickname: string; ok: false; error: string }
    > = [];
    for (const u of users) {
      try {
        const r = await this.refreshPlayer(u.pubgId, { force });
        results.push({ ...r, ok: true });
      } catch (e) {
        results.push({
          pubgId: u.pubgId,
          nickname: u.nickname,
          ok: false,
          error: this.errorText(e),
        });
      }
    }
    return { total: users.length, results };
  }

  async purge(): Promise<number> {
    const [a, b] = await Promise.all([
      this.prisma.client.playerSeasonStats.deleteMany(),
      this.prisma.client.playerLifetimeStats.deleteMany(),
    ]);
    return a.count + b.count;
  }

  // ============================================================
  // 内部：一次刷新
  // ============================================================

  private async doRefresh(
    uid: string,
    force: boolean,
  ): Promise<PlayerRefreshResult> {
    const user = await this.prisma.client.user.findUnique({
      where: { pubgId: uid },
      select: { pubgId: true, nickname: true, shardId: true },
    });
    if (!user) throw new Error(`玩家不存在：${uid}`);

    const shard = (user.shardId || 'steam').trim() || 'steam';

    let seasonId: string | null = null;
    try {
      seasonId = await this.resolveCurrentSeasonId();
    } catch (e) {
      this.logger.warn(`获取当前赛季失败: ${this.errorText(e)}`);
    }

    const [season, lifetime] = await Promise.all([
      seasonId
        ? this.ensureSeason(uid, shard, seasonId, force)
        : Promise.resolve<PlayerKindRefreshResult>({
            action: 'error',
            status: 'error',
            error: '无法获取当前赛季',
          }),
      this.ensureLifetime(uid, shard, force),
    ]);

    const brief = (r: PlayerKindRefreshResult) =>
      `${r.action}${r.error ? `(${r.error})` : ''}`;
    this.logger.log(
      `官方战绩 ${uid.slice(0, 14)} shard=${shard} season=${seasonId ?? '-'} ` +
        `赛季=${brief(season)} 生涯=${brief(lifetime)}`,
    );

    return {
      pubgId: uid,
      nickname: user.nickname,
      seasonId,
      season,
      lifetime,
    };
  }

  private async resolveCurrentSeasonId(): Promise<string> {
    const cached = await this.prisma.client.season.findFirst({
      where: { isCurrent: true },
      select: { id: true },
    });
    if (cached?.id) return cached.id;
    const current = await this.seasonService.getCurrentSeason();
    if (!current?.id) throw new Error('官方未返回当前赛季');
    return current.id;
  }

  private async ensureSeason(
    uid: string,
    shard: string,
    seasonId: string,
    force: boolean,
  ): Promise<PlayerKindRefreshResult> {
    const now = new Date();
    const row = await this.prisma.client.playerSeasonStats.findUnique({
      where: { pubgId: uid },
    });
    if (
      !force &&
      row &&
      row.expiresAt.getTime() > now.getTime() &&
      row.seasonId === seasonId
    ) {
      return { action: 'skipped', status: row.status, error: row.error };
    }

    try {
      const raw = await this.pubgApi.getPlayerSeasonStats(
        uid,
        seasonId,
        shard,
      );
      const stats = this.sanitizeModes(raw);
      const expiresAt = new Date(now.getTime() + PLAYER_STATS_TTL.seasonMs);
      const data = {
        shardId: shard,
        seasonId,
        gameModeStats: JSON.stringify(stats),
        status: 'ok',
        error: null as string | null,
        fetchedAt: now,
        checkedAt: now,
        expiresAt,
      };
      await this.prisma.client.playerSeasonStats.upsert({
        where: { pubgId: uid },
        create: { pubgId: uid, ...data },
        update: data,
      });
      return { action: 'fetched', status: 'ok', error: null };
    } catch (e) {
      const status = this.classifyError(e);
      const error = this.errorText(e);
      const expiresAt = new Date(now.getTime() + PLAYER_STATS_TTL.errorMs);
      if (row) {
        // 保留上次成功的数据与 fetchedAt，只记录本次失败和下次重试时间
        await this.prisma.client.playerSeasonStats.update({
          where: { pubgId: uid },
          data: { shardId: shard, checkedAt: now, expiresAt, status, error },
        });
      } else {
        await this.prisma.client.playerSeasonStats.create({
          data: {
            pubgId: uid,
            shardId: shard,
            seasonId,
            gameModeStats: '{}',
            status,
            error,
            fetchedAt: null,
            checkedAt: now,
            expiresAt,
          },
        });
      }
      return {
        action: status === 'not_found' ? 'not_found' : 'error',
        status,
        error,
      };
    }
  }

  private async ensureLifetime(
    uid: string,
    shard: string,
    force: boolean,
  ): Promise<PlayerKindRefreshResult> {
    const now = new Date();
    const row = await this.prisma.client.playerLifetimeStats.findUnique({
      where: { pubgId: uid },
    });

    if (!LIFETIME_SUPPORTED_SHARDS.has(shard)) {
      const error = '官方生涯数据仅支持 PC（steam）账号';
      if (
        force ||
        !row ||
        row.status !== 'unsupported' ||
        row.expiresAt.getTime() <= now.getTime()
      ) {
        const expiresAt = new Date(
          now.getTime() + PLAYER_STATS_TTL.lifetimeMs,
        );
        if (row) {
          await this.prisma.client.playerLifetimeStats.update({
            where: { pubgId: uid },
            data: {
              shardId: shard,
              checkedAt: now,
              expiresAt,
              status: 'unsupported',
              error,
            },
          });
        } else {
          await this.prisma.client.playerLifetimeStats.create({
            data: {
              pubgId: uid,
              shardId: shard,
              gameModeStats: '{}',
              status: 'unsupported',
              error,
              fetchedAt: null,
              checkedAt: now,
              expiresAt,
            },
          });
        }
      }
      return { action: 'unsupported', status: 'unsupported', error };
    }

    if (!force && row && row.expiresAt.getTime() > now.getTime()) {
      return { action: 'skipped', status: row.status, error: row.error };
    }

    try {
      const raw = await this.pubgApi.getPlayerLifetimeStats(uid, shard);
      const stats = this.sanitizeModes(raw);
      const expiresAt = new Date(now.getTime() + PLAYER_STATS_TTL.lifetimeMs);
      const data = {
        shardId: shard,
        gameModeStats: JSON.stringify(stats),
        status: 'ok',
        error: null as string | null,
        fetchedAt: now,
        checkedAt: now,
        expiresAt,
      };
      await this.prisma.client.playerLifetimeStats.upsert({
        where: { pubgId: uid },
        create: { pubgId: uid, ...data },
        update: data,
      });
      return { action: 'fetched', status: 'ok', error: null };
    } catch (e) {
      const status = this.classifyError(e);
      const error = this.errorText(e);
      const expiresAt = new Date(now.getTime() + PLAYER_STATS_TTL.errorMs);
      if (row) {
        await this.prisma.client.playerLifetimeStats.update({
          where: { pubgId: uid },
          data: { shardId: shard, checkedAt: now, expiresAt, status, error },
        });
      } else {
        await this.prisma.client.playerLifetimeStats.create({
          data: {
            pubgId: uid,
            shardId: shard,
            gameModeStats: '{}',
            status,
            error,
            fetchedAt: null,
            checkedAt: now,
            expiresAt,
          },
        });
      }
      return {
        action: status === 'not_found' ? 'not_found' : 'error',
        status,
        error,
      };
    }
  }

  // ============================================================
  // 内部：视图映射 / 清洗
  // ============================================================

  private seasonView(
    row: SeasonSnapshotRow,
    currentSeasonId: string | null,
    now: Date,
  ): PlayerStatsSnapshotView {
    const modes = this.parseModes(row.gameModeStats);
    return {
      status: row.status,
      error: row.error,
      fetchedAt: row.fetchedAt ? row.fetchedAt.toISOString() : null,
      checkedAt: row.checkedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      stale:
        row.expiresAt.getTime() <= now.getTime() ||
        (!!currentSeasonId && row.seasonId !== currentSeasonId),
      hasData: !!row.fetchedAt && Object.keys(modes).length > 0,
      seasonId: row.seasonId,
      gameModeStats: modes,
    };
  }

  private lifetimeView(
    row: LifetimeSnapshotRow,
    now: Date,
  ): PlayerStatsSnapshotView {
    const modes = this.parseModes(row.gameModeStats);
    return {
      status: row.status,
      error: row.error,
      fetchedAt: row.fetchedAt ? row.fetchedAt.toISOString() : null,
      checkedAt: row.checkedAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      stale: row.expiresAt.getTime() <= now.getTime(),
      hasData: !!row.fetchedAt && Object.keys(modes).length > 0,
      gameModeStats: modes,
    };
  }

  private seasonMeta(
    row: SeasonSnapshotRow,
    currentSeasonId: string | null,
    now: Date,
  ): PlayerStatsSnapshotMeta {
    const v = this.seasonView(row, currentSeasonId, now);
    return {
      status: v.status,
      error: v.error,
      fetchedAt: v.fetchedAt,
      checkedAt: v.checkedAt,
      expiresAt: v.expiresAt,
      stale: v.stale,
      hasData: v.hasData,
      seasonId: v.seasonId ?? null,
    };
  }

  private lifetimeMeta(
    row: LifetimeSnapshotRow,
    now: Date,
  ): PlayerStatsSnapshotMeta {
    const v = this.lifetimeView(row, now);
    return {
      status: v.status,
      error: v.error,
      fetchedAt: v.fetchedAt,
      checkedAt: v.checkedAt,
      expiresAt: v.expiresAt,
      stale: v.stale,
      hasData: v.hasData,
    };
  }

  private parseModes(json: string): PubgGameModeStatsMap {
    try {
      const v = JSON.parse(json);
      return v && typeof v === 'object' && !Array.isArray(v)
        ? (v as PubgGameModeStatsMap)
        : {};
    } catch {
      return {};
    }
  }

  /** 只保留可展示的标量（数字 + rankPointsTitle 字符串），避免存脏数据 */
  private sanitizeModes(raw: PubgGameModeStatsMap): PubgGameModeStatsMap {
    const out: PubgGameModeStatsMap = {};
    if (!raw || typeof raw !== 'object') return out;
    for (const [mode, stats] of Object.entries(raw)) {
      if (!stats || typeof stats !== 'object' || Array.isArray(stats)) continue;
      const clean: PubgGameModeStats = {};
      for (const [k, v] of Object.entries(stats)) {
        if (typeof v === 'number' && Number.isFinite(v)) clean[k] = v;
        else if (k === 'rankPointsTitle' && typeof v === 'string' && v.length <= 64)
          clean[k] = v;
      }
      if (Object.keys(clean).length) out[mode] = clean;
    }
    return out;
  }

  private classifyError(e: unknown): PlayerStatsSnapshotStatus {
    const status =
      (e as any)?.response?.status ?? (e as any)?.status ?? undefined;
    if (status === 404) return 'not_found';
    return 'error';
  }

  private errorText(e: unknown): string {
    const anyErr = e as any;
    const detail =
      anyErr?.response?.data?.errors?.[0]?.detail ??
      anyErr?.response?.data?.errors?.[0]?.title ??
      anyErr?.message ??
      String(e);
    return String(detail).replace(/\s+/g, ' ').slice(0, 300);
  }
}
