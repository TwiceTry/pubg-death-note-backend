import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import * as fs from 'fs';
import * as path from 'path';
import { TimeUtil } from '../common/time.util';
import { chunkIdsIn } from '../common/query-shape.util';
import { PubgApiService } from '../api-client/pubg-api.service';
import { MatchPathService } from './match-path.service';
import { ReplayPathService } from '../replay/replay-path.service';

/**
 * 本地文件的**统计与明细查询**（只读）。
 *
 * 回答「本地存了多少场 / 某天存了什么 / 某个玩家有哪些场」。
 * 数据源是文件系统 + `Match` 表，不涉及入库。
 */
@Injectable()
export class MatchQueryService {
  private readonly localDetailCache = new Map<
    string,
    { at: number; rows: any[] }
  >();

  private localStatsCache: { at: number; rows: any[] } | null = null;

  /** 按死亡笔记用户过滤的本地统计缓存（key = pubgId，60 秒） */
  private localUserStatsCache = new Map<string, { at: number; rows: any[] }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly pubgApi: PubgApiService,
    private readonly time: TimeUtil,
    private readonly paths: MatchPathService,
    private readonly replayPaths: ReplayPathService,
  ) {}

  async getLocalMatchStats(userId?: string): Promise<
    Array<{
      date: string;
      matchFiles: number;
      telemetryFiles: number;
      replayFiles: number;
      inDb: number;
      excluded: number;
      matchBytes: number;
      telemetryBytes: number;
      replayBytes: number;
    }>
  > {
    // 指定死亡笔记用户：只看 user_matches 里他参与的对局
    if (userId) return this.getLocalMatchStatsForUser(userId);

    // 加了体积统计后要 stat 每个文件（3800+ 次），给个 60 秒缓存
    if (this.localStatsCache && Date.now() - this.localStatsCache.at < 60_000) {
      return this.localStatsCache.rows;
    }
    if (!fs.existsSync(this.paths.matchDir)) return [];

    const dates = fs
      .readdirSync(this.paths.matchDir)
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort()
      .reverse();

    // 数据库里每天入库多少场（一次聚合，避免逐天查）
    // 数据库里每天入库多少场（一次取回再分组，避免逐天查）。
    //
    // 这一段是「磁盘上每天有多少个文件」vs「库里每天入库多少场」的对账，
    // 两边必须同口径。现在都用 **UTC 日期**（与目录名一致，且与 TZ 配置无关）：
    //   · 目录名 → extractDateFromMatchData → time.utcDayKey(createdAt)
    //   · 这里   → time.utcDayKey(playedAt)
    //
    // 历史包袱：最早用过 SQLite 专有的
    //   date(playedAt / 1000, 'unixepoch', '+8 hours')
    // 后来改成 JS 里按 UTC+8 分组，再后来统一到 TimeUtil。现在固定 UTC。
    //
    // Match 表只有几千行，拉回内存比保留方言 SQL 更值得。
    const allMatches = await this.prisma.client.match.findMany({
      select: { playedAt: true, excluded: true },
    });
    const dbByDate = new Map<string, number>();
    const excludedByDate = new Map<string, number>();
    for (const m of allMatches) {
      const d = this.time.utcDayKey(m.playedAt);
      dbByDate.set(d, (dbByDate.get(d) ?? 0) + 1);
      if (m.excluded) excludedByDate.set(d, (excludedByDate.get(d) ?? 0) + 1);
    }

    const rows2 = dates.map((date) => {
      // 一次 readdir + stat，同时拿到数量和体积（分两次扫目录会慢一倍）
      const scan = (dir: string, exts: string[]) => {
        let count = 0;
        let bytes = 0;
        try {
          const full = path.join(dir, date);
          for (const f of fs.readdirSync(full)) {
            if (!exts.some((e) => f.endsWith(e))) continue;
            count++;
            try {
              bytes += fs.statSync(path.join(full, f)).size;
            } catch {
              /* 文件刚被删，忽略 */
            }
          }
        } catch {
          /* 目录不存在 */
        }
        return { count, bytes };
      };

      const m = scan(this.paths.matchDir, ['.json']);
      // 遥测 2026-12 起是 .json.zst —— 之前只扫 .json.gz/.json，zst 文件全漏统计
      const t = scan(this.paths.telemetryDir, [
        '.json.zst',
        '.json.gz',
        '.json',
      ]);
      const r = scan(this.replayPaths.replayDir, [
        '.json.zst',
        '.json.gz',
        '.json',
      ]);
      return {
        date,
        matchFiles: m.count,
        telemetryFiles: t.count,
        replayFiles: r.count,
        inDb: dbByDate.get(date) || 0,
        excluded: excludedByDate.get(date) || 0,
        matchBytes: m.bytes,
        telemetryBytes: t.bytes,
        replayBytes: r.bytes,
      };
    });

    this.localStatsCache = { at: Date.now(), rows: rows2 };
    return rows2;
  }

  /**
   * 某个死亡笔记用户的本地统计（按天）：只看 `user_matches` 里他的对局。
   *
   * 口径与全局一致（磁盘文件 vs 数据库）：`matchFiles` / `telemetryFiles` /
   * `replayFiles` 是该用户的对局文件是否落盘，`inDb` 是他库里的对局数，
   * `excluded` / 字节数同样只算他的对局。
   */
  private async getLocalMatchStatsForUser(userId: string): Promise<
    Array<{
      date: string;
      matchFiles: number;
      telemetryFiles: number;
      replayFiles: number;
      inDb: number;
      excluded: number;
      matchBytes: number;
      telemetryBytes: number;
      replayBytes: number;
    }>
  > {
    const hit = this.localUserStatsCache.get(userId);
    if (hit && Date.now() - hit.at < 60_000) return hit.rows;
    if (hit) this.localUserStatsCache.delete(userId);

    const ums = await this.prisma.client.userMatch.findMany({
      where: { userId },
      select: {
        matchId: true,
        match: { select: { playedAt: true, excluded: true, dataPath: true } },
      },
    });

    const sizeOf = (p: string | null | undefined): number | null => {
      if (!p) return null;
      try {
        return fs.statSync(p).size;
      } catch {
        return null;
      }
    };

    type DayAcc = {
      date: string;
      matchFiles: number;
      telemetryFiles: number;
      replayFiles: number;
      inDb: number;
      excluded: number;
      matchBytes: number;
      telemetryBytes: number;
      replayBytes: number;
    };
    const days = new Map<string, DayAcc>();
    for (const um of ums) {
      const rel = um.match?.dataPath;
      // 与磁盘目录口径一致：优先用 data_path 的日期目录，退回 playedAt 的 UTC 日
      const date =
        rel && rel.includes('/')
          ? rel.split('/')[0]
          : um.match?.playedAt
            ? this.time.utcDayKey(um.match.playedAt)
            : null;
      if (!date) continue;

      let acc = days.get(date);
      if (!acc) {
        acc = {
          date,
          matchFiles: 0,
          telemetryFiles: 0,
          replayFiles: 0,
          inDb: 0,
          excluded: 0,
          matchBytes: 0,
          telemetryBytes: 0,
          replayBytes: 0,
        };
        days.set(date, acc);
      }
      acc.inDb++;
      if (um.match?.excluded) acc.excluded++;

      const id = um.matchId;
      const mSize = sizeOf(
        this.paths.findMatchFile(this.paths.matchDir, `${id}.json`),
      );
      if (mSize !== null) {
        acc.matchFiles++;
        acc.matchBytes += mSize;
      }
      const tSize = sizeOf(
        this.paths.findMatchFile(this.paths.telemetryDir, `${id}.json`),
      );
      if (tSize !== null) {
        acc.telemetryFiles++;
        acc.telemetryBytes += tSize;
      }
      const rSize = sizeOf(this.replayPaths.resolveReplayFile(id, date));
      if (rSize !== null) {
        acc.replayFiles++;
        acc.replayBytes += rSize;
      }
    }

    const rows = [...days.values()]
      // 与全局日列表对齐：只列有对局文件的日子（展开后能列出对局）
      .filter((d) => d.matchFiles > 0)
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));

    if (this.localUserStatsCache.size >= 50) {
      const oldest = this.localUserStatsCache.keys().next().value;
      if (oldest !== undefined) this.localUserStatsCache.delete(oldest);
    }
    this.localUserStatsCache.set(userId, { at: Date.now(), rows });
    return rows;
  }

  /**
   * 某一天的本地比赛明细（管理端展开用）。
   *
   * 每天 10~20 个文件，逐个解析约几十毫秒，加 5 分钟缓存避免反复展开时重读。
   */
  async getLocalMatchDetail(
    date: string,
    userId?: string,
  ): Promise<
    Array<{
      matchId: string;
      playedAt: string | null;
      mapName: string | null;
      gameMode: string | null;
      matchType: string | null;
      playerCount: number;
      inDb: boolean;
      hasData: boolean;
      hasTelemetry: boolean;
      hasReplay: boolean;
      excluded: boolean;
      excludeReason: string | null;
    }>
  > {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];

    const cacheKey = `localdetail|${date}`;
    const hit = this.localDetailCache.get(cacheKey);
    if (hit && Date.now() - hit.at < 300000) {
      return userId ? this.filterLocalDetailByUser(hit.rows, userId) : hit.rows;
    }
    if (hit) this.localDetailCache.delete(cacheKey); // 过期即删

    const dir = path.join(this.paths.matchDir, date);
    if (!fs.existsSync(dir)) return [];

    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    const ids = files.map((f) => f.replace(/\.json$/, ''));

    // 库里的状态（已入库 / 剔除标记 / matchType）
    const dbById = new Map<
      string,
      {
        excluded: boolean;
        excludeReason: string | null;
        matchType: string | null;
      }
    >();
    if (ids.length) {
      const rows = await this.prisma.client.match.findMany({
        // qs-allow: 单个日期目录内的文件数
        where: { id: { in: ids } },
        select: {
          id: true,
          excluded: true,
          excludeReason: true,
          matchType: true,
        },
      });
      for (const r of rows) dbById.set(r.id, r);
    }

    const out = files.map((f, i) => {
      const filePath = path.join(dir, f);
      let playedAt: string | null = null;
      let mapName: string | null = null;
      let gameMode: string | null = null;
      let matchType: string | null = null;
      let playerCount = 0;
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        playedAt = raw?.data?.attributes?.createdAt ?? null;
        mapName = raw?.data?.attributes?.mapName ?? null;
        gameMode = raw?.data?.attributes?.gameMode ?? null;
        matchType = raw?.data?.attributes?.matchType ?? null;
        // 参与人数 = participant 数量（included 里 type === 'participant'）
        playerCount = Array.isArray(raw?.included)
          ? raw.included.filter((x: any) => x?.type === 'participant').length
          : 0;
      } catch {
        /* 文件损坏：仍列出来，字段留空 */
      }
      const dbRow = dbById.get(ids[i]);
      return {
        matchId: ids[i],
        playedAt,
        mapName,
        gameMode,
        matchType: matchType ?? dbRow?.matchType ?? null,
        playerCount,
        inDb: !!dbRow,
        // 三种原始数据的落盘情况（数据页「三项展示」用）
        hasData: true,
        hasTelemetry: !!this.paths.findMatchFile(
          this.paths.telemetryDir,
          `${ids[i]}.json`,
        ),
        hasReplay: !!this.replayPaths.resolveReplayFile(ids[i], date),
        excluded: !!dbRow?.excluded,
        excludeReason: dbRow?.excludeReason ?? null,
      };
    });

    // 按比赛时间倒序（readdir 是文件名字典序，和实际时间无关）
    out.sort((a, b) => {
      const ta = a.playedAt ? Date.parse(a.playedAt) : 0;
      const tb = b.playedAt ? Date.parse(b.playedAt) : 0;
      return tb - ta;
    });

    // 日期 key 天然有界（最多 179 个），但仍给个硬上限：超过就先淘汰最旧的
    if (this.localDetailCache.size >= 300) {
      const oldest = this.localDetailCache.keys().next().value;
      if (oldest !== undefined) this.localDetailCache.delete(oldest);
    }
    this.localDetailCache.set(cacheKey, { at: Date.now(), rows: out });
    return userId ? this.filterLocalDetailByUser(out, userId) : out;
  }

  /** 从某天的磁盘文件列表里只留下该死亡笔记用户参与的对局 */
  private async filterLocalDetailByUser<T extends { matchId: string }>(
    rows: T[],
    userId: string,
  ): Promise<T[]> {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.matchId);
    const ums = (
      await Promise.all(
        chunkIdsIn(ids).map((chunk) =>
          this.prisma.client.userMatch.findMany({
            where: { userId, matchId: { in: chunk } },
            select: { matchId: true },
          }),
        ),
      )
    ).flat();
    const keep = new Set(ums.map((u) => u.matchId));
    return rows.filter((r) => keep.has(r.matchId));
  }

  getLocalMatchFiles(): string[] {
    if (!fs.existsSync(this.paths.matchDir)) {
      return [];
    }

    const matchIds: string[] = [];
    const entries = fs.readdirSync(this.paths.matchDir);

    for (const entry of entries) {
      const fullPath = path.join(this.paths.matchDir, entry);
      const stat = fs.statSync(fullPath);

      if (stat.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry)) {
        const files = fs.readdirSync(fullPath);
        files
          .filter((file) => file.endsWith('.json'))
          .forEach((file) => matchIds.push(file.replace('.json', '')));
      } else if (stat.isFile() && entry.endsWith('.json')) {
        matchIds.push(entry.replace('.json', ''));
      }
    }

    return matchIds;
  }

  /**
   * 检查比赛是否存在
   *
   * @param matchId - 比赛 ID
   * @returns 是否存在
   */
  async existsInDatabase(matchId: string): Promise<boolean> {
    const match = await this.prisma.client.match.findUnique({
      where: { id: matchId },
      select: { id: true },
    });
    return !!match;
  }

  /**
   * 获取用户历史比赛 ID 列表（最近 14 天）
   *
   * 功能说明：
   * - 通过 PUBG API 查询玩家信息
   * - 返回玩家最近 14 天的比赛 ID 列表
   *
   * @param userId - 玩家 ID
   * @returns 比赛 ID 列表
   */
  async getUserMatchHistory(userId: string): Promise<string[]> {
    const players = await this.pubgApi.getPlayersByIds(userId);
    return players[0]?.matches || [];
  }

  /**
   * 批量获取多个用户的比赛ID列表
   *
   * 功能说明：
   * - 复用 getPlayersByIds 的批量查询能力
   * - 每批最多 10 个用户
   *
   * @param playerIds - 玩家 ID 列表
   * @returns 玩家 ID 到比赛 ID 列表的映射
   */
  /**
   * 批量拿多个玩家的对局列表（`/players?filter[playerIds]=`，10 个/批）。
   *
   * `/players` 是这个项目里唯一真正受限流的端点（10 req/min；
   * `/matches` 和 telemetry 都 exempt）。所以「N 个 target 各查一次」
   * 和「一次批量查 N 个」的差别不只是速度，是**分钟配额**。
   */
  async getPlayersMatchesBatch(
    playerIds: string[],
  ): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();

    for (let i = 0; i < playerIds.length; i += 10) {
      const batch = playerIds.slice(i, i + 10);
      const players = await this.pubgApi.getPlayersByIds(batch);

      for (const player of players) {
        result.set(player.id, player.matches || []);
      }
    }

    return result;
  }
}
