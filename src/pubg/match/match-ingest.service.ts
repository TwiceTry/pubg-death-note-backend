import { Injectable } from '@nestjs/common';
import { existsSync } from 'fs';
import * as path from 'path';
import { PrismaService } from '../../prisma/prisma.service';
import { PubgApiService } from '../api-client/pubg-api.service';
import { PubgUserService } from '../user/pubg-user.service';
import { DeathNoteGenerationService } from '../shared/death-note-generation.service';
import { SnipingService } from '../../sniping/sniping.service';
import { AnalysisRunnerService } from '../../analysis/analysis-runner.service';
import { DualOutputLoggerService } from '../../common/dual-output-logger.service';
import { TimeUtil } from '../../common/time.util';
import { TaskService } from '../../task/task.service';
import { MatchPathService } from './match-path.service';
import { cache } from '../../common/cache.utils';
import type { TelemetryEvent, TelemetryKillEventV2 } from '../telemetry.types';
import { ExecutableTask } from '../../task/task.decorator';
import type { MatchDataResult } from './types';

/**
 * 比赛域的**写入侧**：读取原始数据 → 入库 → 触发分析。
 *
 * ## 一条比赛数据要走的路
 *
 * ```
 * getMatchOriginalData   本地有就读本地，没有才调 API（省配额）
 *   ↓
 * finalizeMatchProcessing  写 Match / userMatch / KillEvent
 *   ↓
 * analyzeMatch           交给 AnalysisRunner 跑各 analyzer（目前只有 sniping）
 * markAnalyzed           打上「解析完成」标记
 * ```
 *
 * ## 状态
 *
 * 只有 `apiFetchCache`：本次进程内「哪几场是从 API 拿的」，
 * 用于 `wasFetchedFromApi()` 判断「这场是否已经分析过」。
 * 纯内存集合，重启即丢，不影响正确性。
 */
@Injectable()
export class MatchIngestService {
  /** 本进程内「从 API 下载过」的 matchId（= 数据是新的，分析要做） */
  private apiFetchCache = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly pubgApi: PubgApiService,
    private readonly userService: PubgUserService,
    private readonly generationService: DeathNoteGenerationService,
    private readonly sniping: SnipingService,
    private readonly analysisRunner: AnalysisRunnerService,
    private readonly taskService: TaskService,
    private readonly logger: DualOutputLoggerService,
    private readonly time: TimeUtil,
    private readonly paths: MatchPathService,
  ) {}

  /** 最近一次 getMatchOriginalData 是否触发了 API 下载（= 分析已做过） */
  wasFetchedFromApi(matchId: string): boolean {
    return this.apiFetchCache.has(matchId);
  }

  async getMatchOriginalData(matchId: string): Promise<MatchDataResult> {
    const paths = this.paths.getMatchPaths(matchId);
    this.paths.ensureDirectoriesExist(paths);

    const localData = await this.paths.readLocalMatchData(matchId, paths);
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

    const dateStr = this.paths.extractDateFromMatchData(matchData);
    const datedPaths = this.paths.getMatchPaths(matchId, dateStr);
    this.paths.ensureDirectoriesExist(datedPaths);
    await this.paths.saveMatchData(matchData, telemetryEvents, datedPaths);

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




  // ============================================================
  // 公开 API - 比赛查询
  // ============================================================



  // ============================================================
  // 公开 API - 比赛同步（带任务装饰器）
  // ============================================================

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
      weaponId = MatchIngestService.getFirstDefined(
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
      weaponId = MatchIngestService.getFirstDefined(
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
      weaponId = MatchIngestService.getFirstDefined(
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

  async invalidateDeathNoteCache(): Promise<void> {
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


  // ============================================================
  // 私有方法 - 遥测重解析
  // ============================================================

}
