// src/pubg/pubg-match.service.ts
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService } from '../prisma/prisma.service';
import { PubgApiService } from './pubg-api.service';
import { PubgUserService } from './pubg-user.service';
import {
  MatchDataResult,
  TelemetryKillEventV2,
  TelemetryEvent,
} from './pubg.interfaces';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TimeUtil } from '../common/time.util';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import { readTelemetryFile, writeTelemetryFile } from '../common/telemetry-io';
import { readFile } from 'fs/promises';
import { SnipingService } from '../sniping/sniping.service';
import { TaskService } from '../task/task.service';
import { TaskRunner } from '../task/task-runner.service';
import { TaskScheduler } from '../task/task-scheduler.service';
import { TelemetryReaderService } from '../task/telemetry-reader.service';
import { cache } from '../common/cache.utils';
import { ExecutableTask, getCurrentTaskContext } from '../task/task.decorator';
import { DeathNoteGenerationService } from './death-note-generation.service';
import { UserMatchService } from './user-match.service';

interface MatchPaths {
  matchDir: string;
  telemetryDir: string;
  matchFilePath: string;
  telemetryFilePath: string;
  dataFileName: string;
}

@Injectable()
export class PubgMatchService {
  /** 某天本地文件明细的短期缓存（展开/收起会反复请求） */
  private readonly localDetailCache = new Map<
    string,
    { at: number; rows: any[] }
  >();
  private readonly matchBaseDir: string;
  private readonly telemetryBaseDir: string;

  constructor(
    private prisma: PrismaService,
    private pubgApi: PubgApiService,
    private userService: PubgUserService,
    private configService: ConfigService,
    private taskService: TaskService,
    private generationService: DeathNoteGenerationService,
    private userMatchService: UserMatchService,
    private sniping: SnipingService,
    private logger: DualOutputLoggerService,
    private analysisRunner: AnalysisRunnerService,
    private time: TimeUtil,
    private taskRunner: TaskRunner,
    private scheduler: TaskScheduler,
    private telemetryReader: TelemetryReaderService,
  ) {
    const gameDataDir = this.configService.get<string>(
      'GAME_DATA_DIR',
      './game-data',
    );
    this.matchBaseDir = path.join(gameDataDir, 'match-data');
    this.telemetryBaseDir = path.join(gameDataDir, 'telemetry-data');
  }

  // ============================================================
  // 公开 API - 数据获取（主入口）
  // ============================================================

  /**
   * 获取比赛原始数据
   *
   * 功能说明：
   * - 优先从本地缓存读取
   * - 本地不存在则调用 PUBG API 获取并缓存
   *
   * @param matchId - 比赛 ID
   * @returns 比赛原始数据
   */
  /** 本地记录：这次 getMatchOriginalData 是否走了 API（走过则分析已完成） */
  private apiFetchCache = new Set<string>();

  /** 最近一次 getMatchOriginalData 是否触发了 API 下载（= 分析已做过） */
  wasFetchedFromApi(matchId: string): boolean {
    return this.apiFetchCache.has(matchId);
  }

  async getMatchOriginalData(matchId: string): Promise<MatchDataResult> {
    const paths = this.getMatchPaths(matchId);
    this.ensureDirectoriesExist(paths);

    const localData = await this.readLocalMatchData(matchId, paths);
    if (localData) {
      this.apiFetchCache.delete(matchId);
      return localData;
    }

    // 本地没有 → 走 API。这条路内部已经跑过分析管线。
    this.apiFetchCache.add(matchId);
    if (this.apiFetchCache.size > 2000) this.apiFetchCache.clear();
    return this.fetchMatchDataFromApi(matchId);
  }

  /**
   * 强制从 API 获取比赛原始数据（跳过本地缓存）
   *
   * 功能说明：
   * - 从 PUBG API 获取比赛数据
   * - 提取遥测 URL 并获取遥测事件
   * - 按日期分目录缓存到本地
   *
   * @param matchId - 比赛 ID
   * @returns 比赛原始数据
   */
  async fetchMatchDataFromApi(matchId: string): Promise<MatchDataResult> {
    const { matchData, telemetryEvents } =
      await this.pubgApi.getMatchWithTelemetry(matchId);

    const dateStr = this.extractDateFromMatchData(matchData);
    const datedPaths = this.getMatchPaths(matchId, dateStr);
    this.ensureDirectoriesExist(datedPaths);
    await this.saveMatchData(matchData, telemetryEvents, datedPaths);

    // 只负责下载 + 落盘，不跑分析。
    // 分析统一由 finalizeMatchProcessing 做——那里 userMatch 已经建好，
    // 而且能保证「击杀先落库、分析后跑」的顺序。

    return {
      attributes: matchData.data.attributes,
      included: matchData.included,
      telemetryEvents,
      dataPath: datedPaths.matchFilePath,
    };
  }

  // ============================================================
  // 狙击行为分析（算法在 src/sniping/core）
  // ============================================================

  /**
   * 对本场所有"已在狙击分析名单里"的玩家（= 生成过死亡笔记的人）各更新一次嫌疑状态。
   *
   * 注意：
   *  - 只有 SniperTarget 里存在的玩家才处理，普通对局不做任何事；
   *  - 整段用 try/catch 包住，**分析失败绝不能影响比赛数据的下载与落库**。
   */
  /**
   * 任务结束时释放狙击分析的内存缓存（检测器持有 238MB 的状态对象）。
   * 增量任务跑完 27 场后 RSS 会从 158MB 涨到 1.3GB，且不会自动回落。
   */
  releaseSnipingCaches(): void {
    try {
      (this.sniping as any)?.releaseDetector?.();
    } catch {
      /* 缓存释放失败不影响任务结果 */
    }
  }

  /**
   * 跑一遍赛后分析管线（不清空遥测）。
   *
   * 所有"衍生分析"（狙击、未来的弹道/物资等）都从这里统一触发，
   * 具体有哪些模块、什么顺序，由 AnalysisModule 注册决定。
   */
  async analyzeMatch(
    matchId: string,
    matchData: MatchDataResult,
  ): Promise<void> {
    const created =
      (matchData as any)?.attributes?.createdAt ??
      (matchData as any)?.data?.attributes?.createdAt;
    const playedAt = created ? Date.parse(created) : null;
    await this.analysisRunner.runAll({
      matchId,
      matchData,
      telemetryEvents: matchData.telemetryEvents || [],
      playedAt: Number.isNaN(playedAt) ? null : playedAt,
      // 给 async 模块用：它们执行时遥测已清空，只能按路径自己读盘
      dataPath: (matchData as any)?.dataPath ?? null,
    });

    await this.markAnalyzed(matchId, matchData);
  }

  /**
   * 标记「这场跑过分析管线」。
   *
   * 存在 user_matches.analyzedAt 上，而不是单开一张流水表——
   * 一个字段就能区分「没解析」和「解析过但这局没证据」，这是之前做不到的。
   * 只更新本场参与者中已建 userMatch 的行，没建就静默跳过（0 行）。
   */
  async markAnalyzed(matchId: string, matchData: any): Promise<void> {
    try {
      const uids: string[] = [];
      for (const inc of matchData?.included ?? []) {
        if (inc?.type !== 'participant') continue;
        const pid = inc?.attributes?.stats?.playerId;
        if (pid) uids.push(pid);
      }
      if (!uids.length) return;
      const r = await this.prisma.userMatch.updateMany({
        where: { matchId, userId: { in: uids } },
        data: { analyzedAt: new Date() },
      });
      // 0 行在「API 下载路径」上是正常的：那时 userMatch 还没建，
      // 调用方随后会再标记一次。这里只在 debug 级别留痕，避免刷屏。
      void r;
    } catch {
      /* 标记失败不影响解析结果 */
    }
  }

  /**
   * 赛事处理收尾：**先分析、后写击杀**。
   *
   * 顺序是硬约束不是偏好——`parseAndSaveKillEvents` 会把 telemetryEvents 清空
   * 来释放内存，反过来调的话所有分析模块都会收到空数组并且静默返回。
   * 之前 syncLocalMatches / processSingleMatch 就是因为各自拼顺序漏掉了分析，
   * 所以现在只暴露这一个入口，调用方不许自己组合。
   */
  /**
   * 收尾：先落击杀，再跑分析。
   *
   * 顺序为什么这样：
   * - 击杀事件是**原始事实**，不依赖任何算法，应该最先保证落库
   * - 狙击分析是派生结果，失败可以重跑；放在后面，它出错不会连累击杀数据
   * - markAnalyzed 也才有意义：调用方此时已建好 userMatch（原来分析跑在
   *   userMatch 之前，标记落空，前端一直显示"未解析"）
   *
   * 代价是遥测要在内存里多留一会儿（分析完才清），单场 30MB，可接受。
   */
  async finalizeMatchProcessing(
    matchId: string,
    matchData: MatchDataResult,
  ): Promise<void> {
    const events = matchData.telemetryEvents;

    // ① 击杀入库（保留遥测给下一步分析用）
    if (events?.length) {
      await this.parseAndSaveKillEvents(matchId, events, {
        keepTelemetry: true,
      });
    }

    // ② 分析（此时 userMatch 已就绪，markAnalyzed 能生效）
    await this.analyzeMatch(matchId, matchData);

    // ③ 收尾：释放遥测内存
    if (events) events.length = 0;
  }

  /**
   * 让出事件循环。
   *
   * ## 为什么必须有这个
   *
   * Node 是单线程的。批量处理几千场时，每场要做：
   *
   * ```
   * 读 1.9MB 文件 → gzip 解压 → JSON.parse(30MB) → 分析
   * ```
   *
   * **全是同步 CPU 操作**。如果循环里不主动让出，事件循环一直被占着 ——
   * HTTP 请求连进来都解析不了，页面表现为「整个服务卡死」。
   *
   * 实测症状：点「重解析全部」后，进度条不动（轮询请求排不上队）、
   * 其他页面全部超时。
   *
   * `setImmediate` 让出到 I/O 阶段，比 `setTimeout(0)` 更快（不经过定时器堆）。
   * 代价是每场多一次事件循环往返（微秒级），可以忽略。
   */
  private async yieldToEventLoop(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  // ============================================================
  // 公开 API - 数据解析
  // ============================================================

  /**
   * 从比赛数据中提取所有参与者信息
   *
   * 功能说明：
   * - 解析 roster 获取队伍排名和胜利信息
   * - 通过 participant 映射到玩家 ID
   *
   * @param matchData - 比赛原始数据
   * @returns 玩家 ID 到排名和胜利信息的映射
   */
  extractParticipants(
    matchData: MatchDataResult,
  ): Map<string, { ranking: number; won: boolean }> {
    const participants = new Map<string, { ranking: number; won: boolean }>();

    const included = (matchData as any).included;
    if (!included || !Array.isArray(included)) {
      return participants;
    }

    // 步骤 1：建立 participantId -> { rank, won } 的映射
    const participantInfoMap = new Map<
      string,
      { rank: number; won: boolean }
    >();
    for (const item of included) {
      if (item.type === 'roster' && item.id) {
        const rank = item.attributes?.stats?.rank;
        const won =
          item.attributes?.won === 'true' || item.attributes?.won === true;

        // 获取该 roster 下的所有 participant id
        const participantIds = item.relationships?.participants?.data;
        if (Array.isArray(participantIds)) {
          for (const p of participantIds) {
            if (p?.type === 'participant' && p?.id) {
              participantInfoMap.set(p.id, { rank: rank || 0, won });
            }
          }
        }
      }
    }

    // 步骤 2：遍历 participant，通过 participant.id 匹配到对应的 roster 信息
    for (const item of included) {
      if (item.type === 'participant' && item.attributes?.stats?.playerId) {
        const playerId = item.attributes.stats.playerId;
        const participantId = item.id;
        const info = participantInfoMap.get(participantId);

        participants.set(playerId, {
          ranking: info?.rank || 0,
          won: info?.won ?? false,
        });
      }
    }

    return participants;
  }

  // ============================================================
  // 公开 API - 数据库操作
  // ============================================================

  /**
   * 保存/更新比赛信息到 Match 表
   *
   * @param matchId - 比赛 ID
   * @param matchData - 比赛原始数据
   * @returns 保存后的比赛记录
   */
  async saveMatch(matchId: string, matchData: MatchDataResult): Promise<any> {
    return this.prisma.match.upsert({
      where: { id: matchId },
      update: {
        gameMode: matchData.attributes.gameMode,
        mapName: matchData.attributes.mapName,
        matchType: (matchData.attributes as any).matchType ?? null,
        playedAt: new Date(matchData.attributes.createdAt),
        updatedAt: new Date(),
      },
      create: {
        id: matchId,
        gameMode: matchData.attributes.gameMode,
        mapName: matchData.attributes.mapName,
        matchType: (matchData.attributes as any).matchType ?? null,
        playedAt: new Date(matchData.attributes.createdAt),
      },
    });
  }

  /**
   * 解析遥测数据中的击杀事件并保存到 KillEvent 表
   *
   * 功能说明：
   * - 过滤击杀事件（LogPlayerKillV2 / LogPlayerKill）
   * - 解析后清空 telemetryEvents 数组释放内存
   * - 使用事务批量 upsert，避免重复数据
   *
   * @param matchId - 比赛 ID
   * @param telemetryEvents - 遥测事件数组（会被清空）
   */
  async parseAndSaveKillEvents(
    matchId: string,
    telemetryEvents: TelemetryEvent[],
    opts: { keepTelemetry?: boolean } = {},
  ): Promise<void> {
    const killEvents = telemetryEvents.filter(
      (event) => event._T === 'LogPlayerKillV2' || event._T === 'LogPlayerKill',
    ) as TelemetryKillEventV2[];

    // ⚠️ 默认就地清空调用方传入的数组（遥测可达几十 MB）。
    // 但把击杀提到分析之前时，分析还要用遥测，所以 allowKeep 时由调用方
    // 在分析之后再清。无论哪种，清空的责任方都是明确的。
    if (!opts.keepTelemetry) telemetryEvents.length = 0;

    if (killEvents.length === 0) {
      this.logger.log(`No kill events found in telemetry for match ${matchId}`);
      return;
    }

    const parsedEvents = killEvents
      .map((event) => this.parseKillEvent(event))
      .filter(
        (parsed): parsed is NonNullable<typeof parsed> => parsed !== null,
      );

    if (parsedEvents.length === 0) {
      this.logger.log(`No valid kill events found for match ${matchId}`);
      return;
    }

    // 按 (victimId, timestamp) 去重。
    //
    // PUBG 遥测里确实存在完全重复的击杀事件——僵尸模式最典型：
    // 同一毫秒同一玩家击杀 Monster.Zombie-1，会原样上报两次。
    // 而唯一约束是 (matchId, victimId, timestamp)，不含 killerId，
    // 两条一模一样的数据必然撞车 → createMany 直接抛 P2002，整场写入回滚。
    //
    // 不能靠 createMany({ skipDuplicates })：Prisma 的 SQLite 连接器不支持这个选项。
    const seen = new Set<string>();
    const uniqueEvents = parsedEvents.filter((p) => {
      const key = `${p.victimId}|${p.timestamp.getTime()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const dupCount = parsedEvents.length - uniqueEvents.length;
    if (dupCount > 0) {
      this.logger.log(
        `Dropped ${dupCount} duplicated kill events for match ${matchId} (same victim at same ms)`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.killEvent.deleteMany({
        where: { matchId },
      });

      await tx.killEvent.createMany({
        data: uniqueEvents.map((parsed) => ({
          matchId,
          killerId: parsed.killerId,
          killerName: parsed.killerName,
          victimId: parsed.victimId,
          victimName: parsed.victimName,
          weaponId: parsed.weaponId,
          distance: parsed.distance,
          isHeadshot: parsed.isHeadshot,
          timestamp: parsed.timestamp,
        })),
      });
    });

    this.logger.log(
      `Successfully saved ${uniqueEvents.length} kill events for match ${matchId}`,
    );
  }

  // ============================================================
  // 公开 API - 本地文件操作
  // ============================================================

  /**
   * 获取本地所有 matchId
   *
   * 功能说明：
   * - 支持日期子目录（YYYY-MM-DD）和根目录
   * - 返回所有 .json 文件名（不含扩展名）
   *
   * @returns 比赛 ID 列表
   */
  /**
   * 本地比赛文件按天的统计（管理端「数据」页用）。
   *
   * 只返回文件数量 + 该日已入库场次，不算体积——
   * 3787 个文件逐个 stat 要几百毫秒，对"今天下载了几场"没有帮助。
   */
  private localStatsCache: { at: number; rows: any[] } | null = null;

  async getLocalMatchStats(): Promise<
    Array<{
      date: string;
      matchFiles: number;
      telemetryFiles: number;
      inDb: number;
      matchBytes: number;
      telemetryBytes: number;
    }>
  > {
    // 加了体积统计后要 stat 每个文件（3800+ 次），给个 60 秒缓存
    if (this.localStatsCache && Date.now() - this.localStatsCache.at < 60_000) {
      return this.localStatsCache.rows;
    }
    if (!fs.existsSync(this.matchBaseDir)) return [];

    const dates = fs
      .readdirSync(this.matchBaseDir)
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
      select: { playedAt: true },
    });
    const dbByDate = new Map<string, number>();
    for (const m of allMatches) {
      const d = this.time.utcDayKey(m.playedAt);
      dbByDate.set(d, (dbByDate.get(d) ?? 0) + 1);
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

      const m = scan(this.matchBaseDir, ['.json']);
      const t = scan(this.telemetryBaseDir, ['.json.gz', '.json']);
      return {
        date,
        matchFiles: m.count,
        telemetryFiles: t.count,
        inDb: dbByDate.get(date) || 0,
        matchBytes: m.bytes,
        telemetryBytes: t.bytes,
      };
    });

    this.localStatsCache = { at: Date.now(), rows: rows2 };
    return rows2;
  }

  /**
   * 某一天的本地比赛明细（管理端展开用）。
   *
   * 每天 10~20 个文件，逐个解析约几十毫秒，加 5 分钟缓存避免反复展开时重读。
   */
  async getLocalMatchDetail(date: string): Promise<
    Array<{
      matchId: string;
      playedAt: string | null;
      mapName: string | null;
      gameMode: string | null;
      playerCount: number;
      inDb: boolean;
    }>
  > {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];

    const cacheKey = `localdetail|${date}`;
    const hit = this.localDetailCache.get(cacheKey);
    if (hit && Date.now() - hit.at < 300000) return hit.rows;

    const dir = path.join(this.matchBaseDir, date);
    if (!fs.existsSync(dir)) return [];

    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
    const ids = files.map((f) => f.replace(/\.json$/, ''));

    // 哪些已入库
    const dbSet = new Set<string>();
    if (ids.length) {
      const rows = await this.prisma.client.match.findMany({
        where: { id: { in: ids } },
        select: { id: true },
      });
      for (const r of rows) dbSet.add(r.id);
    }

    const out = files.map((f, i) => {
      const filePath = path.join(dir, f);
      let playedAt: string | null = null;
      let mapName: string | null = null;
      let gameMode: string | null = null;
      let playerCount = 0;
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
        playedAt = raw?.data?.attributes?.createdAt ?? null;
        mapName = raw?.data?.attributes?.mapName ?? null;
        gameMode = raw?.data?.attributes?.gameMode ?? null;
        // 参与人数 = participant 数量（included 里 type === 'participant'）
        playerCount = Array.isArray(raw?.included)
          ? raw.included.filter((x: any) => x?.type === 'participant').length
          : 0;
      } catch {
        /* 文件损坏：仍列出来，字段留空 */
      }
      return {
        matchId: ids[i],
        playedAt,
        mapName,
        gameMode,
        playerCount,
        inDb: dbSet.has(ids[i]),
      };
    });

    // 按比赛时间倒序（readdir 是文件名字典序，和实际时间无关）
    out.sort((a, b) => {
      const ta = a.playedAt ? Date.parse(a.playedAt) : 0;
      const tb = b.playedAt ? Date.parse(b.playedAt) : 0;
      return tb - ta;
    });

    this.localDetailCache.set(cacheKey, { at: Date.now(), rows: out });
    return out;
  }

  getLocalMatchFiles(): string[] {
    if (!fs.existsSync(this.matchBaseDir)) {
      return [];
    }

    const matchIds: string[] = [];
    const entries = fs.readdirSync(this.matchBaseDir);

    for (const entry of entries) {
      const fullPath = path.join(this.matchBaseDir, entry);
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

  // ============================================================
  // 公开 API - 比赛查询
  // ============================================================

  /**
   * 检查比赛是否存在
   *
   * @param matchId - 比赛 ID
   * @returns 是否存在
   */
  async existsInDatabase(matchId: string): Promise<boolean> {
    const match = await this.prisma.match.findUnique({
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

  // ============================================================
  // 公开 API - 比赛同步（带任务装饰器）
  // ============================================================

  /**
   * 同步本地所有 match 数据到数据库
   *
   * 功能说明：
   * - 遍历本地 game-data 目录
   * - 将 match/userMatch/killEvent 同步到数据库
   * - 所有操作使用 upsert，重复数据不会重复添加
   * - 同步完成后清除受影响用户的缓存
   *
   * @returns 同步结果统计
   */
  @ExecutableTask({
    type: 'sync_local_matches',
    async: true,
    buildResult: (result) => ({
      success: true,
      message:
        (result as { message?: string })?.message ||
        'Local match sync completed',
      ...(result as Record<string, unknown>),
    }),
  })
  async syncLocalMatches(userIds?: string[]): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    newMatches: number;
    updatedMatches: number;
    newUserMatches: number;
    pendingKillEvents: number;
    awaitingParse: number;
  }> {
    const localMatchIds = this.getLocalMatchFiles();
    const totalMatches = localMatchIds.length;

    if (totalMatches === 0) {
      return {
        success: true,
        message: 'No local match files found',
        totalMatches: 0,
        processedMatches: 0,
        newMatches: 0,
        updatedMatches: 0,
        newUserMatches: 0,
        pendingKillEvents: 0,
        awaitingParse: 0,
      };
    }

    // 不筛 isGenerated：新建的玩家（只有记录、还没数据）也要能用本地文件补齐。
    // 之前只处理 isGenerated=true，导致「先新建再同步」永远同步不了——
    // 而 isGenerated 恰恰要等同步出数据后才置位，是同一个死锁模式。
    const deathNoteUsers = await this.generationService.findAll();
    const pendingUsers = deathNoteUsers
      .filter((u) => !u.isGenerated)
      .map((u) => u.userId);

    // 指定了玩家就只同步他们（行内「同步本地」用这个路径）；
    // 没指定则是全局同步（数据页的「同步本地数据」按钮）。
    const onlyUsers = userIds?.filter(Boolean) ?? [];
    const scoped = onlyUsers.length > 0;
    const deathNoteUserIds = new Set(
      scoped
        ? onlyUsers.filter((u) => deathNoteUsers.some((g) => g.userId === u))
        : deathNoteUsers.map((u) => u.userId),
    );
    if (scoped) {
      this.logger.log(
        `[同步] 限定玩家 ${deathNoteUserIds.size} 人：${onlyUsers.map((x) => x.slice(0, 14)).join(', ')}`,
      );
    }

    const processedMatches = 0;
    let newMatches = 0;
    let updatedMatches = 0;
    let newUserMatches = 0;
    let pendingKillEvents = 0;

    // 已经「入库 + 有击杀事件 + 关联用户都分析过」的场次直接跳过。
    //
    // 之前每一场都要读 1.9MB 遥测 + 解压 + JSON.parse(30MB) + 跑分析 + 写 22MB 状态，
    // 3796 场全走一遍要 2 小时 44 分。而绝大多数场次在数据库里早就完整了，
    // 同步的目的只是把「本地新增的文件」补进来。
    // 限定玩家时换个判据：只跳过「这些玩家在该场已各自有 userMatch」的场次。
    // 用全局判据会把新玩家的场次全跳过——那些场次在库里确实"完整"，
    // 但不包含新玩家，同步就永远建不出他的记录。
    const alreadyDone = scoped
      ? await this.findAlreadySyncedForUsers(localMatchIds, [
          ...deathNoteUserIds,
        ])
      : await this.findAlreadySynced(localMatchIds);
    if (alreadyDone.size) {
      this.logger.log(
        `Skip ${alreadyDone.size}/${totalMatches} matches already synced for target users`,
      );
    }

    // 入队 → 逐条消费。跳过项标 skipped，不计入「已完成」的语义混乱
    await this.taskRunner.enqueue(
      getCurrentTaskContext()?.taskId ?? 'no-task',
      localMatchIds.map((matchId) => ({ key: matchId })),
    );

    let processedSinceFlush = 0;

    await this.taskRunner.drain(
      getCurrentTaskContext()?.taskId ?? 'no-task',
      async (item) => {
        if (alreadyDone.has(item.key)) return { status: 'skipped' as const };

        try {
          const result = await this.processSingleMatchSync(
            item.key,
            deathNoteUserIds,
          );
          processedSinceFlush++;
          if (processedSinceFlush % 100 === 0) {
            await this.sniping.flushAllStates().catch(() => undefined);
          }
          newMatches += result.newMatches;
          updatedMatches += result.updatedMatches;
          newUserMatches += result.newUserMatches;
          pendingKillEvents += result.pendingKillEvents;
          return { status: 'done' as const };
        } catch (error) {
          return {
            status: 'failed' as const,
            error: (error as Error)?.message ?? String(error),
          };
        }
      },
      { phase: '同步比赛文件' },
    );

    // 收尾：退出批量模式并最后落一次状态
    this.sniping.setBatchMode(false);
    await this.sniping.flushAllStates().catch(() => undefined);

    // 补齐了数据的待生成玩家 → 标记为已生成
    let promoted = 0;
    for (const uid of pendingUsers) {
      const n = await this.prisma.userMatch.count({ where: { userId: uid } });
      if (!n) continue;
      await this.prisma.deathNoteGeneration.updateMany({
        where: { userId: uid },
        data: { isGenerated: true },
      });
      promoted++;
      this.logger.log(
        `[同步] ${uid.slice(0, 18)} 本地数据补齐 ${n} 场，标记为已生成`,
      );
    }

    // 清除所有受影响用户的死亡笔记缓存
    await this.invalidateDeathNoteCache();

    return {
      success: true,
      message:
        `Local match sync completed: ${processedMatches}/${totalMatches} matches` +
        (promoted ? `，${promoted} 个新玩家已补齐数据` : ''),
      totalMatches,
      processedMatches,
      newMatches,
      updatedMatches,
      newUserMatches,
      pendingKillEvents,
      // 入库了但还没解析的场次数 —— 提示用户「该点解析了」
      awaitingParse: newMatches + updatedMatches,
    };
  }

  // ============================================================
  // 公开 API - 遥测重解析（带任务装饰器）
  // ============================================================

  /**
   * 重解析单场比赛遥测数据
   *
   * 功能说明：
   * - **默认保留本地缓存**：有本地文件就用本地重解析（不联网）
   * - 仅当 forceRefresh=true 时，把旧文件改名备份后从 API 重新下载
   * - 遥测是官方只保留 14~30 天的唯一长期证据，删了补不回来
   * - 重新解析击杀事件
   *
   * @param matchId - 比赛 ID
   * @returns 重解析结果
   */
  @ExecutableTask({
    type: 'reparse_match',
    async: true,
    buildResult: (result, args) => ({
      success: true,
      message: `单场重解析完成：${(args[0] as string).slice(0, 8)}`,
      ...(result as Record<string, unknown>),
    }),
  })
  async reparseMatchTelemetry(
    matchId: string,
    forceRefresh = false,
  ): Promise<{ success: boolean; matchId: string; message: string }> {
    return this.reparseMatchTelemetryDirect(matchId, forceRefresh);
  }

  /**
   * 单场重解析的**实际实现**（不带 `@ExecutableTask`）。
   *
   * ## 为什么要拆出来
   *
   * `reparseMatchTelemetry` 带 `@ExecutableTask({ async: true })` —— 它返回的
   * Promise 在「任务创建完成」时就 resolve 了，**不等真正执行**。
   *
   * 批量重解析原来是这么写的：
   *
   * ```ts
   * for (const matchId of matchIds) {
   *   await this.reparseMatchTelemetry(matchId);   // 只是创建任务，立刻返回
   * }
   * ```
   *
   * 后果：4000 场 → 瞬间创建 4000 个后台任务 → 全部并发跑 →
   * 每个加载 40-50MB 遥测 JSON → **1.5GB 堆打满，进程 OOM**。
   *
   * 实测崩溃现场：每秒一条 `Task ... started` + `[reparse] ... 本地缓存`，
   * 连续 22 秒后 `FATAL ERROR: Reached heap limit`。
   *
   * 现在批量走这个 direct 版本：不创建子任务，在**外层任务**的上下文里
   * 顺序执行（`checkCancelled` / `updateProgress` 依然生效）。
   */
  async reparseMatchTelemetryDirect(
    matchId: string,
    forceRefresh = false,
  ): Promise<{ success: boolean; matchId: string; message: string }> {
    try {
      const dataFileName = `${matchId}.json`;

      const matchFile = this.findMatchFile(this.matchBaseDir, dataFileName);
      const telemetryFile = this.findMatchFile(
        this.telemetryBaseDir,
        dataFileName,
      );

      // 默认**不删除**本地缓存：有本地文件就本地重解析（不联网、不破坏历史数据）。
      // 只有显式 forceRefresh 时，才把旧文件**改名备份**（而非删除），再从 API 重新下载。
      if (forceRefresh) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        for (const f of [matchFile, telemetryFile]) {
          if (f) fs.renameSync(f, `${f}.bak.${stamp}`);
        }
        this.logger.log(
          `[reparse] ${matchId} 强制刷新：本地缓存已备份为 .bak.${stamp}（未删除）`,
        );
      }
      const useLocal = !!matchFile && !!telemetryFile && !forceRefresh;
      this.logger.log(
        `[reparse] ${matchId} 数据来源：${useLocal ? '本地缓存' : 'PUBG API'}`,
      );

      const tRead0 = Date.now();
      const matchData = await this.getMatchOriginalData(matchId);
      const tRead1 = Date.now();

      // 分析与击杀的顺序由 finalizeMatchProcessing 保证，调用方不再自己拼
      await this.finalizeMatchProcessing(matchId, matchData);
      const tDone = Date.now();

      // 分段计时：读取（含 gunzip + JSON.parse）vs 入库+分析。
      // 单场 1.5 秒里这两者各占多少，决定了该优化哪一段 ——
      // 读取部分可以把 parse 挪进 worker，入库+分析则依赖 SQLite 同步写入。
      this.logger.log(
        `[reparse][计时] ${matchId.slice(0, 8)} 读取 ${tRead1 - tRead0}ms | 入库+分析 ${tDone - tRead1}ms | 合计 ${tDone - tRead0}ms`,
      );

      return { success: true, matchId, message: '单场重解析完成' };
    } catch (error) {
      this.logger.error(
        `Error reparsing match telemetry for ${matchId}:`,
        error,
      );
      return {
        success: false,
        matchId,
        message: error.message || 'Unknown error',
      };
    }
  }

  /**
   * 重解析用户所有比赛遥测数据（带进度回调）
   *
   * 功能说明：
   * - 获取用户所有比赛 ID
   * - 批量重解析遥测数据
   * - 支持任务取消和进度更新
   *
   * @param userId - 玩家 ID
   * @returns 重解析结果统计
   */
  @ExecutableTask({
    type: 'reparse_user',
    getUserId: (args) => args[0] as string,
    async: true,
    buildResult: (result) => ({
      success: true,
      message:
        (result as { message?: string })?.message || '该玩家遥测重解析完成',
      ...(result as Record<string, unknown>),
    }),
  })
  async reparseUserTelemetryWithProgress(userId: string): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    successMatches: number;
    failedMatches: number;
    userId: string;
  }> {
    // 同 `reparseAllTelemetryWithProgress`：场次从数据库取，不走 API。
    // `getUserMatchHistory()` 调的是 `players/{id}`，其 `matches` 关系只含
    // 最近 14 天 —— 用它会让「重解析该玩家全部对局」只跑最近十几天的。
    const userMatchRows = await this.prisma.client.userMatch.findMany({
      where: { userId },
      select: { matchId: true, match: { select: { playedAt: true } } },
      distinct: ['matchId'],
    });
    userMatchRows.sort(
      (a, b) => a.match.playedAt.getTime() - b.match.playedAt.getTime(),
    );
    const matchIds = userMatchRows.map((r) => r.matchId);

    this.logger.log(
      `[重解析玩家] ${userId.slice(0, 18)} 从数据库取到 ${matchIds.length} 场`,
    );

    const { totalMatches, processedMatches, successMatches, failedMatches } =
      await this.reparseMatchesBatch(matchIds, { type: 'reparse_user' });

    return {
      success: true,
      message: `该玩家遥测重解析完成：${successMatches}/${totalMatches} 场`,
      totalMatches,
      processedMatches,
      successMatches,
      failedMatches,
      userId,
    };
  }

  /**
   * 重建狙击分析：清空全部结果，按当前算法重新分析每一场。
   *
   * 和「重解析全部」的区别：
   *   重解析走 ingestMatch，已分析的场次会被 already-ingested 挡掉，
   *   所以算法改动后用它**不会**生效。
   *   重建先把状态和结果删干净，再逐场重算，这样新逻辑才会真正跑一遍。
   *
   * 纯本地操作（读 game-data 的 gz），不调 API。
   */
  @ExecutableTask({
    type: 'sniping_rebuild',
    async: true,
    buildResult: (r) => ({
      success: true,
      message: `狙击分析重建完成：${(r as any)?.processed ?? 0} 场`,
      ...(r as any),
    }),
  })
  async rebuildSnipingAnalysis(): Promise<{
    targets: number;
    totalMatches: number;
    processed: number;
    failed: number;
  }> {
    // 先让榜单缓存失效：重建期间如果还返回旧结果，页面会显示
    // 已经不该存在的嫌疑人。
    this.sniping.clearRangeCache();

    const reset = await this.sniping.resetAllTargets();
    this.logger.log(
      `[重建] 已清空 ${reset.targets} 个目标：证据 ${reset.evidence} 条 / 嫌疑人 ${reset.suspects}`,
    );

    // ⚠️ 必须用数据库里的参赛记录，不能用 getPlayersMatchesBatch——
    // 后者调的是 PUBG API，`players/{id}` 的 `matches` 关系**只含最近 14 天**
    // （官方原文：The `matches` relationship contains the last 14 days of
    // matches. There is no limit to the number of matches returned.）
    //
    // 注意：**没有场次数量上限**，只有 14 天的时间窗口。所以活跃玩家的
    // 列表可以很长（实测某玩家 14 天内 434 场）。之前这里写「最近的 100 场」
    // 是把「14 天」误记成了「100 场」。
    //
    // 实测只拿到 167 场（实际库里有 3375 场），重建完证据会掉 96%。
    // 必须按时间排序：分析是累积的，顺序不同会导致落盘边界不同，
    // 同一份数据两次重建出来的 LLR 会有微小差异（实测三次结果不一致）。
    //
    // Prisma 的 distinct 不支持按关联字段排序，所以取回来后在 JS 里排。
    const userMatchRows = await this.prisma.client.userMatch.findMany({
      select: { matchId: true, match: { select: { playedAt: true } } },
      distinct: ['matchId'],
    });
    userMatchRows.sort(
      (a, b) => a.match.playedAt.getTime() - b.match.playedAt.getTime(),
    );
    const matchIds = userMatchRows.map((r) => r.matchId);

    // 只分析有玩家参与的场次：其余场次的 target-absent 分支虽然快，
    // 但仍要解压 2MB 遥测，3800 场白烧十分钟

    this.logger.log(`[重建] 需要重新分析 ${matchIds.length} 场`);

    // 入队 → 逐条消费（可暂停、可续跑）
    const taskId = getCurrentTaskContext()?.taskId ?? 'no-task';
    await this.taskRunner.enqueue(
      taskId,
      matchIds.map((matchId) => ({ key: matchId })),
    );

    let processed = 0;
    let failed = 0;
    let sinceFlush = 0;

    try {
      await this.taskRunner.drain(
        taskId,
        async (item) => {
          try {
            const data = await this.getMatchOriginalData(item.key);
            if (data.telemetryEvents?.length) {
              await this.finalizeMatchProcessing(item.key, data);
            }
            processed++;
            sinceFlush++;
            if (sinceFlush % 500 === 0) {
              await this.sniping.flushAllStates().catch(() => undefined);
              this.logger.log(`[重建] 已落盘状态（累计 ${processed} 场）`);
            }
            return { status: 'done' as const };
          } catch (e) {
            failed++;
            return {
              status: 'failed' as const,
              error: (e as Error)?.message ?? String(e),
            };
          }
        },
        { phase: '重建狙击分析' },
      );
    } finally {
      await this.sniping.flushAllStates().catch(() => undefined);
    }

    this.releaseSnipingCaches();
    await this.invalidateDeathNoteCache();
    this.logger.log(
      `[重建] 完成：${processed}/${matchIds.length} 场，失败 ${failed}`,
    );

    // 重建是写密集操作（3600 场 × 每场几十行 UPSERT），WAL 会涨到几百 MB。
    // 这里顺手截断，理由有三个，按重要性排：
    //   ① 备份安全：WAL 非空时只 copy dev.db 会丢掉未合并的修改
    //   ② 磁盘：实测重建后 WAL 399MB，截断即归零
    //   ③ 启动：下次启动要重放 WAL，399MB 要几秒
    //
    // 用 PASSIVE 再 TRUNCATE：PASSIVE 不阻塞任何读者，能合多少合多少；
    // TRUNCATE 才真正把文件截到 0，但它可能因为其他连接正在读而 busy。
    // 两者都失败也不影响重建结果（数据已经提交），所以只 warning。
    try {
      await this.prisma.rawQuery('PRAGMA wal_checkpoint(PASSIVE)');
      const r = await this.prisma.rawQuery<
        Array<{ busy: number; log: number; checkpointed: number }>
      >('PRAGMA wal_checkpoint(TRUNCATE)');
      const st = r?.[0];
      if (st && Number(st.busy) === 0) {
        this.logger.log(
          `[重建] WAL 已截断（合并 ${Number(st.checkpointed)} 帧）`,
        );
      } else {
        this.logger.warn(
          `[重建] WAL 截断被占用（busy=${Number(st?.busy ?? -1)}），数据已提交，可稍后手动 checkpoint`,
        );
      }
    } catch (e) {
      this.logger.warn(
        `[重建] WAL checkpoint 失败（不影响结果）：${(e as Error)?.message}`,
      );
    }

    return {
      targets: reset.targets,
      totalMatches: matchIds.length,
      processed,
      failed,
    };
  }

  /**
   * 重解析全部比赛遥测（击杀 + 分析）。
   *
   * ⚠️ **这个装饰器不能掉**。掉了之后它就是一个普通 async 方法：
   * controller 里 `await` 它会一直等到 4000 场跑完，
   * 请求挂起几十分钟直到客户端超时，而且**不会创建任务记录**
   * （进度条、取消、心跳全部失效）。
   *
   * 这正是 2026-11-23 那次「点重解析全部，后端卡死」的原因 ——
   * 拆分 `reparseMatchTelemetryDirect` 时把它误删了。
   */
  @ExecutableTask({
    type: 'reparse_all',
    async: true,
    buildResult: (result) => ({
      success: true,
      message:
        (result as { message?: string })?.message || '全部遥测重解析完成',
      ...(result as Record<string, unknown>),
    }),
  })
  async reparseAllTelemetryWithProgress(): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    successMatches: number;
    failedMatches: number;
  }> {
    // ## 场次必须从数据库取，不能用 PUBG API
    //
    // 原来写的是：
    //
    //     const playersMatches = await this.getPlayersMatchesBatch(userIds);
    //     // 从 players/{id}.matches 里收集场次
    //
    // 而 PUBG API 的 `players/{id}` 的 `matches` 关系**只含最近 14 天**
    // （官方原文：The `matches` relationship contains the last 14 days of
    // matches. There is no limit to the number of matches returned.）
    //
    // 后果（实测）：
    //   库里 user_matches 去重后有 3716 场
    //   reparse_all 只跑了 300 多场 —— 少了 90%
    //
    // 而且「重解析全部」这个按钮的语义就是「把库里已有的全部重跑一遍」，
    // 用 API 重新拉列表本身就绕远了（还要多花几次 API 配额）。
    //
    // 必须按 playedAt 排序：分析是累积的，顺序会影响落盘边界和最终 LLR。
    const userMatchRows = await this.prisma.client.userMatch.findMany({
      select: { matchId: true, match: { select: { playedAt: true } } },
      distinct: ['matchId'],
    });
    userMatchRows.sort(
      (a, b) => a.match.playedAt.getTime() - b.match.playedAt.getTime(),
    );
    const matchIds = userMatchRows.map((r) => r.matchId);

    this.logger.log(`[重解析全部] 从数据库取到 ${matchIds.length} 场`);

    const { totalMatches, processedMatches, successMatches, failedMatches } =
      await this.reparseMatchesBatch(matchIds, { type: 'reparse_all' });

    return {
      success: true,
      message: `全部遥测重解析完成：${successMatches}/${totalMatches} 场`,
      totalMatches,
      processedMatches,
      successMatches,
      failedMatches,
    };
  }

  /**
   * 只重算击杀事件（遥测 → KillEvent），**不跑分析管线**。
   *
   * ## 什么时候用
   *
   * 击杀的判定逻辑改了（武器归属、队伍过滤、时间窗），但狙击分析算法没变。
   * 这时没必要陪着跑一遍分析 —— 分析是重活（每场几百毫秒到几秒）。
   *
   * ## 与 `reparseAllTelemetryWithProgress` 的区别
   *
   * | | 击杀入库 | 跑分析 |
   * |---|---|---|
   * | `reparseAllTelemetryWithProgress` | ✓ | ✓ |
   * | 本方法 | ✓ | ✗ |
   *
   * ## 顺手做的事
   *
   * 击杀变了，狙击证据其实也该跟着变（证据来自击杀）。所以这里**不会**
   * 更新 `analyzedAt` —— 让它保持旧值，管理端就能通过
   * 「已解析 / 未解析」筛出「击杀变了但分析还没跟上」的场次。
   */
  @ExecutableTask({
    type: 'reparse_kill_events',
    async: true,
    buildResult: (result) => ({
      success: true,
      message: (result as { message?: string })?.message || '击杀事件重算完成',
      ...(result as Record<string, unknown>),
    }),
  })
  async reparseKillEventsAll(): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    successMatches: number;
    failedMatches: number;
    totalKillEvents: number;
  }> {
    // 场次来源同重建：走数据库，不走 PUBG API。
    // API 的 `matches` 关系只含最近 14 天，用它会让结果悄悄少掉 96%。
    const userMatchRows = await this.prisma.client.userMatch.findMany({
      select: { matchId: true },
      distinct: ['matchId'],
    });
    const matchIds = userMatchRows.map((r) => r.matchId);

    // 入队后由 TaskRunner 逐条消费（可暂停、可续跑、进度从表统计）
    await this.taskRunner.enqueue(
      getCurrentTaskContext()?.taskId ?? 'no-task',
      matchIds.map((matchId) => ({ key: matchId })),
    );
    const totalMatches = matchIds.length;

    let successMatches = 0;
    let failedMatches = 0;
    let totalKillEvents = 0;

    const stats = await this.taskRunner.drain(
      getCurrentTaskContext()?.taskId ?? 'no-task',
      async (item) => {
        try {
          const data = await this.getMatchOriginalData(item.key);
          const events = data.telemetryEvents ?? [];

          if (events.length) {
            // 只做一件事：击杀入库。不调 analyzeMatch。
            await this.parseAndSaveKillEvents(item.key, events, {
              keepTelemetry: true,
            });
            totalKillEvents += events.filter(
              (e) => e._T === 'LogPlayerKillV2' || e._T === 'LogPlayerKill',
            ).length;
            // parseAndSaveKillEvents 默认会清空数组，这里 keepTelemetry 了，手动释放
            events.length = 0;
          }
          successMatches++;
          return { status: 'done' as const };
        } catch (e) {
          failedMatches++;
          return {
            status: 'failed' as const,
            error: (e as Error)?.message ?? String(e),
          };
        }
      },
      { phase: '解析击杀事件' },
    );

    await this.invalidateDeathNoteCache();
    this.logger.log(
      `[解析击杀] 完成：${successMatches}/${totalMatches} 场，失败 ${failedMatches}，共 ${totalKillEvents} 条击杀`,
    );

    return {
      success: true,
      message: `击杀事件重算完成：${successMatches}/${totalMatches} 场，${totalKillEvents} 条击杀`,
      totalMatches,
      processedMatches: stats.done + stats.failed + stats.skipped,
      successMatches,
      failedMatches,
      totalKillEvents,
    };
  }

  // ============================================================
  // 私有方法 - 本地文件操作
  // ============================================================

  /**
   * 构建比赛文件路径
   *
   * @param matchId - 比赛 ID
   * @param dateStr - 可选，格式 YYYY-MM-DD，用于按日期分目录存储
   * @returns 文件路径对象
   */
  private getMatchPaths(matchId: string, dateStr?: string): MatchPaths {
    const dataFileName = `${matchId}.json`;

    if (dateStr) {
      const matchDir = path.join(this.matchBaseDir, dateStr);
      const telemetryDir = path.join(this.telemetryBaseDir, dateStr);
      return {
        matchDir,
        telemetryDir,
        matchFilePath: path.join(matchDir, dataFileName),
        telemetryFilePath: path.join(telemetryDir, dataFileName),
        dataFileName,
      };
    }

    return {
      matchDir: this.matchBaseDir,
      telemetryDir: this.telemetryBaseDir,
      matchFilePath: path.join(this.matchBaseDir, dataFileName),
      telemetryFilePath: path.join(this.telemetryBaseDir, dataFileName),
      dataFileName,
    };
  }

  /**
   * 查找比赛文件
   *
   * 功能说明：
   * - 优先在根目录查找
   * - 再遍历日期子目录查找
   *
   * @param baseDir - 基础目录
   * @param fileName - 文件名
   * @returns 文件路径，不存在返回 null
   */
  private findMatchFile(baseDir: string, fileName: string): string | null {
    // 遥测压缩后是 <matchId>.json.gz；比赛元数据仍是 <matchId>.json。
    // 两种后缀都找，兼容历史明文文件。
    const names = [fileName, `${fileName}.gz`];

    for (const n of names) {
      const directPath = path.join(baseDir, n);
      if (fs.existsSync(directPath)) {
        return directPath;
      }
    }

    if (!fs.existsSync(baseDir)) {
      return null;
    }

    const dateDirs = fs.readdirSync(baseDir).filter((f) => {
      const fullPath = path.join(baseDir, f);
      return (
        fs.statSync(fullPath).isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(f)
      );
    });

    for (const dateDir of dateDirs) {
      for (const n of names) {
        const filePath = path.join(baseDir, dateDir, n);
        if (fs.existsSync(filePath)) {
          return filePath;
        }
      }
    }

    return null;
  }

  /**
   * 确保 match 和 telemetry 目录存在
   *
   * @param paths - 包含 matchDir 和 telemetryDir 的路径对象
   */
  private ensureDirectoriesExist(paths: {
    matchDir: string;
    telemetryDir: string;
  }): void {
    if (!fs.existsSync(paths.matchDir)) {
      fs.mkdirSync(paths.matchDir, { recursive: true });
    }
    if (!fs.existsSync(paths.telemetryDir)) {
      fs.mkdirSync(paths.telemetryDir, { recursive: true });
    }
  }

  /**
   * 从比赛数据中提取日期字符串 (YYYY-MM-DD)
   *
   * @param matchData - 比赛原始数据
   * @returns 日期字符串，失败返回空字符串
   */
  private extractDateFromMatchData(matchData: any): string {
    try {
      const createdAt = matchData.data?.attributes?.createdAt;
      if (createdAt) {
        // 目录名用 **UTC 日期**，与 `TZ` 配置无关。
        //
        // 曾经用的是「按 TZ 配置的日期」（原 `configService.get('TZ')`，
        // 后来统一到 `TimeUtil.dayKey`）。问题在于：目录名一旦落盘就是
        // 物理事实，而 TZ 是可变配置 —— 改了 TZ，新下载的进新日期目录，
        // 历史目录不会重命名，两边永久对不上；而且「当初用的什么口径」
        // 会变成需要记住的隐性知识。
        //
        // UTC 是唯一不需要记忆的口径：任何机器、任何 TZ 配置下算出来都一样。
        return this.time.utcDayKey(new Date(createdAt));
      }
    } catch (error) {
      this.logger.warn(`Failed to extract date from match data:`, error);
    }
    return '';
  }

  // ============================================================
  // 私有方法 - 数据读写（本地缓存）
  // ============================================================

  /**
   * 读取本地缓存的比赛数据
   *
   * @param matchId - 比赛 ID
   * @param paths - 文件路径对象
   * @returns 存在则返回 MatchDataResult，不存在返回 null
   */
  private async readLocalMatchData(
    matchId: string,
    paths: MatchPaths,
  ): Promise<MatchDataResult | null> {
    try {
      const matchFile = this.findMatchFile(
        this.matchBaseDir,
        paths.dataFileName,
      );
      const telemetryFile = this.findMatchFile(
        this.telemetryBaseDir,
        paths.dataFileName,
      );

      if (matchFile && telemetryFile) {
        // 异步读取：`gunzip` 走 libuv 线程池，不占主线程。
        // 遥测解压 + JSON.parse 挪进 worker：主线程阻塞从 611ms 降到 10ms
        // （详见 TelemetryReaderService 的注释）。
        const prof = process.env.READ_PROFILE === '1';
        const p0 = Date.now();
        const matchData = JSON.parse(await readFile(matchFile, 'utf-8'));
        const p1 = Date.now();
        const tele = await this.telemetryReader.read(telemetryFile);
        const p2 = Date.now();
        const telemetryEvents = tele.events as any[];
        if (prof) {
          this.logger.log(
            `[读取计时] ${matchId.slice(0, 8)} 元数据 ${p1 - p0}ms | 遥测 ${p2 - p1}ms（via=${tele.via}, 内部 ${tele.ms}ms）| 合计 ${p2 - p0}ms`,
          );
        }

        return {
          attributes: matchData.data.attributes,
          included: matchData.included,
          telemetryEvents,
          dataPath: matchFile,
        };
      }
      return null;
    } catch (error) {
      this.logger.warn(
        `Failed to read local match data for ${matchId}:`,
        error,
      );
      return null;
    }
  }

  /**
   * 保存比赛数据和遥测数据到本地 JSON 文件
   *
   * @param matchData - 比赛原始数据
   * @param telemetryEvents - 遥测事件数组
   * @param paths - 文件路径对象
   */
  private async saveMatchData(
    matchData: any,
    telemetryEvents: any[],
    paths: MatchPaths,
  ): Promise<void> {
    // 比赛元数据很小（约 150KB），保持可读的缩进格式便于排查
    // 原子写（tmp + rename）：与遥测同理，避免中途被 kill 留下半截 JSON
    const tmpMatch = `${paths.matchFilePath}.tmp`;
    fs.writeFileSync(tmpMatch, JSON.stringify(matchData, null, 2));
    fs.renameSync(tmpMatch, paths.matchFilePath);

    // 遥测是唯一的长期证据（官方只保留 14~30 天），必须永久保存。
    // 转为「紧凑 JSON + gzip」：实测体积约为原来的 1/8~1/10，文件名不变。
    const {
      raw,
      stored,
      path: writtenPath,
    } = writeTelemetryFile(paths.telemetryFilePath, telemetryEvents);
    this.logger.debug(
      `遥测已压缩落盘 ${writtenPath}: ${(raw / 1048576).toFixed(1)}MB → ${(stored / 1048576).toFixed(1)}MB（${((stored / Math.max(raw, 1)) * 100).toFixed(1)}%）`,
    );
  }

  // ============================================================
  // 私有方法 - 数据解析
  // ============================================================

  /**
   * 解析单个击杀事件
   *
   * 功能说明：
   * - 兼容 LogPlayerKillV2 和 LogPlayerKill 两种格式
   *
   * @param event - 遥测击杀事件
   * @returns 解析后的击杀事件，victimId 为空时返回 null
   */
  private parseKillEvent(event: TelemetryKillEventV2): {
    killerId: string | null;
    killerName: string | null;
    victimId: string;
    victimName: string;
    weaponId: string;
    distance: number;
    isHeadshot: boolean;
    timestamp: Date;
  } | null {
    let killerId: string | null;
    let killerName: string | null;
    let victimId: string;
    let victimName: string;
    let weaponId: string;
    let distance: number;
    let isHeadshot: boolean;
    let timestamp: Date;

    if (event._T === 'LogPlayerKillV2') {
      killerId = event.killer?.accountId || null;
      killerName = event.killer?.name || null;
      victimId = event.victim?.accountId || '';
      victimName = event.victim?.name || '';
      weaponId = PubgMatchService.getFirstDefined(
        event.killerDamageInfo?.damageCauserName,
        event.finishDamageInfo?.damageCauserName,
      );
      distance =
        event.killerDamageInfo?.distance ||
        event.finishDamageInfo?.distance ||
        0;
      isHeadshot =
        event.killerDamageInfo?.damageReason === 'HeadShot' ||
        event.finishDamageInfo?.damageReason === 'HeadShot';
      timestamp = new Date(event._D);
    } else {
      killerId = event.character?.accountId || null;
      killerName = event.character?.name || null;
      victimId = event.victim?.accountId || '';
      victimName = event.victim?.name || '';
      weaponId = PubgMatchService.getFirstDefined(
        event.weapon?.weaponId,
        event.weapon?.weaponClass,
      );
      distance = event.distance || 0;
      isHeadshot = event.isHeadshot || false;
      timestamp = new Date(event.timestamp || event._D);
    }

    if (!victimId) {
      return null;
    }

    if (!killerId) {
      weaponId = PubgMatchService.getFirstDefined(
        event.finishDamageInfo?.damageTypeCategory,
        event.killerDamageInfo?.damageTypeCategory,
        weaponId,
      );
    }

    return {
      killerId,
      killerName,
      victimId,
      victimName,
      weaponId,
      distance,
      isHeadshot,
      timestamp,
    };
  }

  /**
   * 返回第一个非空字符串
   *
   * @param values - 待检查的字符串列表
   * @returns 第一个非空字符串，都为空时返回 'Unknown'
   */
  private static getFirstDefined(...values: (string | undefined)[]): string {
    return values.find((v) => v !== undefined && v !== '') || 'Unknown';
  }

  // ============================================================
  // 私有方法 - 比赛同步
  // ============================================================

  /**
   * 处理单场比赛同步
   *
   * 功能说明：
   * - 获取比赛数据（本地缓存或 API）
   * - 保存到 Match 表
   * - 关联已生成死亡笔记的用户到 UserMatch 表
   * - 解析击杀事件到 KillEvent 表
   *
   * @param matchId - 比赛 ID
   * @param deathNoteUserIds - 已生成死亡笔记的用户 ID 集合
   * @returns 同步结果统计
   */
  /**
   * 找出「已经完整处理过」的场次。
   *
   * 三个条件同时满足才算完成：
   *   1. Match 行存在
   *   2. 有击杀事件（说明遥测解析过）
   *   3. 该场没有 analyzedAt 为空的 userMatch（说明分析跑过）
   */
  /**
   * 限定玩家时的跳过判据：该场在库里是完整的，且这些玩家都已有关联记录。
   *
   * 与全局版（findAlreadySynced）的区别：全局版只要求"这场没有未分析的 userMatch"，
   * 新玩家还没建立任何 userMatch，会被判定为已完成而永久跳过。
   */
  private async findAlreadySyncedForUsers(
    matchIds: string[],
    userIds: string[],
  ): Promise<Set<string>> {
    const done = new Set<string>();
    if (!userIds.length) return done;
    const CHUNK = 500;
    for (let i = 0; i < matchIds.length; i += CHUNK) {
      const batch = matchIds.slice(i, i + CHUNK);
      const ph = batch.map(() => '?').join(',');
      const uph = userIds.map(() => '?').join(',');
      try {
        // ## 判据从「已解析完」改成「已入库」
        //
        // 原来的判据是三个条件的交集：有 KillEvent、这批玩家都有关联、
        // 这些关联都 `analyzedAt` 非空。
        //
        // 那是「同步顺带解析」时代的判据。现在同步只入库，KillEvent 和
        // analyzedAt 都不会被写 —— 沿用旧判据会导致**每一场都被判定为
        // 「未完成」，每次同步都从头扫一遍**。
        //
        // 新判据：这场已在库里，且这些玩家都有 userMatch 记录。
        const rows = await this.prisma.client.match.findMany({
          where: {
            id: { in: batch },
            userMatches: { some: { userId: { in: userIds } } },
          },
          select: { id: true },
        });
        for (const r of rows) done.add(r.id);
      } catch (e) {
        this.logger.warn(
          `findAlreadySyncedForUsers failed: ${(e as Error)?.message ?? e}`,
        );
      }
    }
    return done;
  }

  private async findAlreadySynced(matchIds: string[]): Promise<Set<string>> {
    const done = new Set<string>();
    const CHUNK = 500;
    for (let i = 0; i < matchIds.length; i += CHUNK) {
      const batch = matchIds.slice(i, i + CHUNK);
      const ph = batch.map(() => '?').join(',');
      try {
        // ## 全局同步的判据：Match 存在 = 已入库
        //
        // 这里**不能**加 `userMatches: { some: {} }`。
        //
        // 实测 4114 个本地文件里有 410 场的参赛者不包含任何「已建死亡笔记」的
        // 玩家 —— 它们入库了但永远不会有 userMatch。加上那个条件后，这 410 场
        // 每次同步都会被判为「未完成」并重新处理一遍（无害但纯浪费时间）。
        //
        // 全局同步的目的就是「把磁盘上的文件补进库」，判断依据自然是 Match
        // 是否存在。要不要建 userMatch 是 `processSingleMatchSync` 内部的
        // 事（按 deathNoteUserIds 过滤），和「是否已入库」无关。
        const rows = await this.prisma.client.match.findMany({
          where: { id: { in: batch } },
          select: { id: true },
        });
        for (const r of rows) done.add(r.id);
      } catch (e) {
        this.logger.warn(
          `findAlreadySynced chunk failed: ${(e as Error)?.message ?? e}`,
        );
      }
    }
    return done;
  }

  private async processSingleMatchSync(
    matchId: string,
    deathNoteUserIds: Set<string>,
  ): Promise<{
    newMatches: number;
    updatedMatches: number;
    newUserMatches: number;
    pendingKillEvents: number;
  }> {
    const matchData = await this.getMatchOriginalData(matchId);
    const existingMatch = await this.existsInDatabase(matchId);

    await this.saveMatch(matchId, matchData);

    const participants = this.extractParticipants(matchData);
    const matchedUsers = Array.from(participants.entries()).filter(([userId]) =>
      deathNoteUserIds.has(userId),
    );

    let newUserMatches = 0;
    for (const [userId, { ranking, won }] of matchedUsers) {
      await this.userMatchService.upsert(userId, matchId, ranking, won);
      newUserMatches++;
    }

    // ## 同步只入库，不解析
    //
    // 这里原来是 `finalizeMatchProcessing()` —— 它做三件事：
    //   ① KillEvent 入库  ② 跑狙击分析  ③ 释放遥测
    //
    // 其中 ② 是最重的一步（每场几百毫秒到几秒）。放在「同步」里意味着：
    //   · 只想把新文件补进库，也要陪着跑一遍分析
    //   · 几千场下来要几小时，期间事件循环被占满、服务像卡死
    //
    // 现在拆开：同步只负责 Match / UserMatch 入库，
    // 击杀与分析由「解析击杀」「解析分析」两个独立操作触发。
    //
    // 代价：同步完成后，客户端「我杀谁」和狙击页面还是空数据 ——
    // 需要再点一次解析。这个取舍是有意的：**先让数据进库，再决定解析什么**。
    const pendingKillEvents = (matchData.telemetryEvents ?? []).filter(
      (event) => event._T === 'LogPlayerKillV2' || event._T === 'LogPlayerKill',
    ).length;

    // 遥测可能有几十 MB，入完库立刻释放，别让它挂到下一场
    if (matchData.telemetryEvents) matchData.telemetryEvents.length = 0;

    return {
      newMatches: existingMatch ? 0 : 1,
      updatedMatches: existingMatch ? 1 : 0,
      newUserMatches,
      pendingKillEvents,
    };
  }

  // ============================================================
  // 私有方法 - 缓存管理
  // ============================================================

  /**
   * 清除所有已生成死亡笔记的用户的缓存
   *
   * 功能说明：
   * - 遍历所有已生成死亡笔记的用户
   * - 获取用户昵称
   * - 清除对应的死亡笔记缓存
   */
  private async invalidateDeathNoteCache(): Promise<void> {
    const deathNoteUsers = await this.generationService.findAll();
    for (const user of deathNoteUsers) {
      if (!user.isGenerated) continue;
      const userNickname = await this.userService.getUserById(user.userId);
      if (userNickname) {
        await cache.invalidatePattern(`deathnote:${userNickname.name}:`);
      }
    }
  }

  // ============================================================
  // 私有方法 - 比赛查询
  // ============================================================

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
  private async getPlayersMatchesBatch(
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

  // ============================================================
  // 私有方法 - 遥测重解析
  // ============================================================

  /**
   * 批量重解析比赛遥测数据
   *
   * 功能说明：
   * - 遍历比赛 ID 列表，逐个重解析遥测数据
   * - 支持任务取消检查
   * - 实时更新进度
   *
   * @param matchIds - 待重解析的比赛 ID 列表
   * @returns 重解析结果统计
   */
  /**
   * 批量重解析：**入队 → 逐条消费**，由 `TaskRunner` 统一实现。
   *
   * 原来这里是内存里的 for 循环，四个问题（重启丢进度、看不见剩什么、
   * 不能只补跑失败的、不能暂停）都由队列解决 —— 见 `TaskRunner` 的注释。
   *
   * 消费顺序按 `seq` 升序，也就是 matchIds 数组的顺序（调用方已按
   * playedAt 排好序，保证「按时间先后分析」的可重现性）。
   */
  /**
   * 批量重解析：入队 → 逐条消费，由 `TaskRunner` 统一实现。
   *
   * ## 续跑（resume）
   *
   * 传了 `type` 且 `resume !== false` 时，会跳过「最近 24 小时内、
   * 同类型任务里已经 done 的场次」。
   *
   * 为什么需要：一条任务被重启打断后，队列里还剩几千个 pending。
   * 用户重新点「重解析全部」，如果从头开始，那已完成的几千场就白跑了。
   *
   * 想强制全量重跑：调用方传 `{ resume: false }`。
   */
  private async reparseMatchesBatch(
    matchIds: string[],
    opts: { type?: string; resume?: boolean } = {},
  ): Promise<{
    totalMatches: number;
    processedMatches: number;
    successMatches: number;
    failedMatches: number;
  }> {
    const ctx = getCurrentTaskContext();
    const taskId = ctx?.taskId ?? 'no-task';

    // 续跑：剔除最近已完成的工作项
    let todo = matchIds;
    if (opts.type && opts.resume !== false) {
      const done = await this.recentlyDoneKeys(opts.type);
      if (done.size) {
        const before = todo.length;
        todo = todo.filter((id) => !done.has(id));
        const skipped = before - todo.length;
        if (skipped > 0) {
          this.logger.log(
            `[重解析] 续跑：跳过 ${skipped} 场（最近 24h 内已完成），本次处理 ${todo.length}/${before} 场`,
          );
        }
      }
    }

    if (!todo.length) {
      this.logger.log('[重解析] 没有需要处理的场次');
      return {
        totalMatches: 0,
        processedMatches: 0,
        successMatches: 0,
        failedMatches: 0,
      };
    }

    // 进程崩溃后遗留的 running 行先标成 failed，否则会永远卡在「运行中」
    const zombies = await this.taskRunner.reapZombies(taskId);
    if (zombies > 0) {
      this.logger.warn(`[重解析] 清理 ${zombies} 个上次中断遗留的工作项`);
    }

    const written = await this.taskRunner.enqueue(
      taskId,
      todo.map((matchId) => ({ key: matchId })),
    );
    this.logger.log(`[重解析] 入队 ${written} 场`);

    const stats = await this.taskRunner.drain(
      taskId,
      async (item) => {
        const result = await this.reparseMatchTelemetryDirect(item.key);
        return result.success
          ? { status: 'done' as const }
          : { status: 'failed' as const, error: result.message };
      },
      { phase: '重解析遥测' },
    );

    return {
      totalMatches: stats.total,
      processedMatches: stats.done + stats.failed + stats.skipped,
      successMatches: stats.done,
      failedMatches: stats.failed,
    };
  }

  /**
   * 最近 24 小时内、指定任务类型里已经 done 的工作项 key。
   *
   * 用于续跑时跳过已完成的场次。24 小时是个经验值：
   * 更久之前的「完成」可能是用旧算法跑的，不该当作已完成。
   */
  private async recentlyDoneKeys(type: string): Promise<Set<string>> {
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const rows = await this.prisma.client.taskItem.findMany({
      where: { status: 'done', finishedAt: { gte: since }, task: { type } },
      select: { key: true },
      take: 20000,
    });
    return new Set(rows.map((r) => r.key));
  }
}
