import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PubgApiService } from '../api-client/pubg-api.service';
import { UserService } from '../user/user.service';
import { DeathNoteGenerationService } from '../death-note/generation/record.service';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TimeUtil } from '../common/time.util';
import { TaskService } from '../task/task.service';
import { MatchPathService } from './match-path.service';
import { KillEventWriterService } from '../analysis/plugins/kills/kill-event-writer.service';
import { cache } from '../common/cache.utils';
import type { TelemetryEvent } from '../telemetry/types';
import type { MatchDataResult } from './types';
import { chunkIdsIn } from '../common/query-shape.util';
import { ReplayService } from '../replay/replay.service';
import { computeMatchExclusion } from './match-exclusion.util';
import * as path from 'path';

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
/**
 * `finalizeMatchProcessing` 的选项。
 *
 * 放在这里导出，`MatchService`（转发层）与调用方共用同一个类型 ——
 * 之前三处各写一份，加一个字段要改三个地方，漏一个就编译不过。
 */
export interface FinalizeMatchOpts {
  only?: string[];
  skip?: string[];
  markAnalyzed?: boolean;
  /**
   * **本次任务的目标玩家**，无条件并入关注名单。
   *
   * 为什么需要：`resolveFocusUsers()` 的 JOIN 条件要求
   * `death_note_generations.isGenerated = 1`，而新玩家的这条记录在
   * 「首次生成/首次增量」跑完之前一直是 0（`finalizeAndCleanup` 才置 1）。
   * 于是 `match` 级插件（sniping）拿到空的 `focusUserIds` ——
   * 一场都不分析，表现为「生成完了但没有遭遇分析数据」，而且要等到
   * 下一批新对局才会有数据，历史那批永远不会补。
   */
  focusUserId?: string;
}

@Injectable()
export class MatchIngestService {
  /** 本进程内「从 API 下载过」的 matchId（= 数据是新的，分析要做） */
  private apiFetchCache = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly pubgApi: PubgApiService,
    private readonly userService: UserService,
    private readonly generationService: DeathNoteGenerationService,
    private readonly analysisRunner: AnalysisRunnerService,
    private readonly taskService: TaskService,
    private readonly logger: DualOutputLoggerService,
    private readonly killEventWriter: KillEventWriterService,
    private readonly time: TimeUtil,
    private readonly paths: MatchPathService,
    private readonly replays: ReplayService,
  ) {}

  /** 最近一次 getMatchOriginalData 是否触发了 API 下载（= 分析已做过） */
  wasFetchedFromApi(matchId: string): boolean {
    return this.apiFetchCache.has(matchId);
  }

  async getMatchOriginalData(
    matchId: string,
    opts?: { withTelemetry?: boolean },
  ): Promise<MatchDataResult> {
    const paths = this.paths.getMatchPaths(matchId);

    // 管线里所有选中阶段都不需要遥测（如只跑 map_deaths）：
    // 只读 ~150KB 的比赛元数据，跳过 30MB 遥测的解压 + JSON.parse。
    if (opts?.withTelemetry === false) {
      const meta = await this.paths.readLocalMatchMeta(matchId, paths);
      if (meta) {
        this.apiFetchCache.delete(matchId);
        return meta;
      }
    }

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
   * 取「比赛元数据」—— 只要 `attributes` + `included`，**不读遥测**。
   *
   * 入库（`saveMatch` + `extractParticipants`）只需要这两个字段。
   * 本地没有这个文件时才退回 API（那条路本来就整场下载，无法更省）。
   */
  async getMatchMeta(matchId: string): Promise<MatchDataResult> {
    const paths = this.paths.getMatchPaths(matchId);
    const meta = await this.paths.readLocalMatchMeta(matchId, paths);
    if (meta) {
      this.apiFetchCache.delete(matchId);
      return meta;
    }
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
    const result: MatchDataResult = {
      attributes: matchData.data.attributes,
      included: matchData.included,
      telemetryEvents,
      dataPath: datedPaths.matchFilePath,
    };

    // 回放状态写在 matches 行上 → 先把这一行落下来（调用方之后还会再调 saveMatch，
    // 两次 upsert 幂等）。
    await this.saveMatch(matchId, result);

    // 2D 回放（PUBG Bridge）与遥测同批抓取：增量 / 首次生成 / 重解析都走这一条路，
    // 所以行为一致；抓不到只记状态（matches.replay_status），绝不影响这场入库。
    try {
      await this.replays.ensureReplay({ matchId, dateStr, telemetryEvents });
    } catch (e: any) {
      this.logger.warn(`[replay] ${matchId} 抓取异常：${e?.message ?? e}`);
    }

    return result;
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
  /** 把所有分析插件的内存状态 flush 到库（批量内存清理 helper 用） */
  async flushAnalysisStates(): Promise<void> {
    await this.analysisRunner.flushAllStates();
  }

  releaseSnipingCaches(): void {
    try {
      this.analysisRunner.releaseAllResources();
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
  /**
   * 只跑分析阶段（不含击杀）。
   *
   * 内部就是 `finalizeMatchProcessing` 的一个特例 —— 保留它是为了让
   * 「语义」显式：调用方看到方法名就知道不碰击杀。
   *
   * 注意：**不会**标记 `analyzedAt`（分析结果依赖的击杀可能已经变了）。
   */
  async analyzeMatch(
    matchId: string,
    matchData: MatchDataResult,
    opts?: { only?: string[]; skip?: string[] },
  ): Promise<void> {
    return this.finalizeMatchProcessing(matchId, matchData, {
      only: opts?.only ?? undefined,
      skip: opts?.skip ?? (opts?.only ? undefined : ['kills']),
    });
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
      // 分块：一场最多 100 名参赛者，但大小队/自定义房间可能更多
      let count = 0;
      for (const chunk of chunkIdsIn(uids)) {
        const r = await this.prisma.client.userMatch.updateMany({
          where: { matchId, userId: { in: chunk } },
          data: { analyzedAt: new Date() },
        });
        count += r.count;
      }
      const r = { count };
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
    opts?: FinalizeMatchOpts,
  ): Promise<void> {
    const events = matchData.telemetryEvents;

    // 遥测数组在异常路径也要清空：单场 30MB、几万个事件对象，
    // 原来 `events.length = 0` 只在成功末尾执行，中途抛错就要等外层引用消失。
    try {
      const created =
        (matchData as any)?.attributes?.createdAt ??
        (matchData as any)?.data?.attributes?.createdAt;
      const playedAt = created ? Date.parse(created) : null;

      // 击杀不再硬编码在这里 —— 它是管线里 order=1 的一个 stage
      // （KillEventAnalyzer）。这样「只跑击杀」「只跑分析」「跑部分插件」
      // 都是同一个入口 + 不同参数，不用为每种组合写一条分支。
      // 「本场的关注玩家」：参与这场比赛、且已生成死亡笔记的人。
      //
      // **无条件算**：`match` 级插件也可能用（sniping 就是靠它一次扫描多视角），
      // `match_user` 级插件则靠它决定「对谁调 analyzeForUser」。
      //
      // 一条 JOIN 约 1ms —— 为省它加判断反而埋坑：第一版按 hasMatchUserScope
      // 判断，sniping 从 match_user 改成 match 之后拿到空数组，静默 0ms 跳过。
      const focus = await this.analysisRunner.resolveFocusUsers(matchId);

      // 任务目标玩家无条件并入（见 opts.focusUserId 的注释）。
      // 只在他确实参与本场时加：靠 user_matches 判定，避免把别人算进来。
      if (
        opts?.focusUserId &&
        !focus.some((f) => f.userId === opts.focusUserId)
      ) {
        const uid = opts.focusUserId;
        const joined = await this.prisma.client.userMatch.findUnique({
          where: { userId_matchId: { userId: uid, matchId } },
          select: { userId: true },
        });
        if (joined) {
          const u = await this.prisma.client.user.findUnique({
            where: { pubgId: uid },
            select: { nickname: true },
          });
          if (u) focus.push({ userId: uid, nickname: u.nickname });
        }
      }

      const ctx = {
        matchId,
        matchData,
        telemetryEvents: events || [],
        playedAt: Number.isNaN(playedAt) ? null : playedAt,
        dataPath: (matchData as any)?.dataPath ?? null,
        focusUserIds: focus,
        // 满足类型：runAll 内部会换成「上游插件的输出」
        deps: {},
      };

      // 全场事实（击杀、落点、武器……）：一场一次
      const { outputs } = await this.analysisRunner.runAll(ctx, opts);

      // 按玩家拆的结论（对手是否针对我……）：一场 × 每个关注玩家一次
      //
      // 传的是同一份遥测 —— 插件按 ctx.userId 自己过滤，不要重复读盘。
      for (const u of focus) {
        await this.analysisRunner.runForMatchUser(
          {
            matchId,
            userId: u.userId,
            nickname: u.nickname,
            matchData,
            telemetryEvents: events || [],
            playedAt: ctx.playedAt,
            deps: outputs,
          },
          opts,
          outputs,
        );
      }

      // 「已分析」只在跑完整条管线时标记。
      //
      // 只跑 kills（比如「只重算击杀事件」）不该标记 —— 分析其实没跑，
      // 标了之后管理端的「已解析 / 未解析」筛选就失真了。
      //
      // 默认按「有没有传 only/skip」判断。但「跑这个玩家启用的全部插件」
      // 也是完整执行 —— 那时 only 有值，却不该被当成「只跑了一部分」。
      // 所以允许调用方用 `markAnalyzed: true` 显式覆盖。
      if (opts?.markAnalyzed ?? (!opts?.only && !opts?.skip)) {
        await this.markAnalyzed(matchId, matchData);
      }
    } finally {
      // 遥测统一在最后释放（每个 stage 都可能读它）；异常路径也执行
      if (events) events.length = 0;
    }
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
    // 比赛的真实归属（来自 match 响应）。matchId 全局唯一、任意 shard 都能取，
    // 所以这个字段只用于展示/筛选，不影响拉取。
    const shardId =
      ((matchData.attributes as any).shardId as string | undefined) ||
      undefined;

    // 三种原始数据的「落盘状态」（2026-12-19 并入 matches）：
    // 以磁盘文件是否真实存在为准（match-data JSON / telemetry-data 遥测）。
    const dataFileName = `${matchId}.json`;
    const matchFile = this.paths.findMatchFile(
      this.paths.matchDir,
      dataFileName,
    );
    const telemetryFile = this.paths.findMatchFile(
      this.paths.telemetryDir,
      dataFileName,
    );
    const fileState = {
      dataPath: matchFile
        ? path
            .relative(this.paths.matchDir, matchFile)
            .split(path.sep)
            .join('/')
        : null,
      dataStatus: matchFile ? 'ok' : 'missing',
      telemetryStatus: telemetryFile ? 'ok' : 'missing',
    };
    const matchType = (matchData.attributes as any).matchType ?? null;
    // 数据不全/模式无回放的场次默认标「剔除」（记录保留，只是不计入缺失统计）
    const exclusion = computeMatchExclusion({
      matchType,
      dataStatus: fileState.dataStatus,
      telemetryStatus: fileState.telemetryStatus,
    });

    return this.prisma.client.match.upsert({
      where: { id: matchId },
      update: {
        gameMode: matchData.attributes.gameMode,
        mapName: matchData.attributes.mapName,
        matchType,
        playedAt: new Date(matchData.attributes.createdAt),
        ...(shardId ? { shardId } : {}),
        ...fileState,
        excluded: exclusion.excluded,
        excludeReason: exclusion.excludeReason,
        updatedAt: new Date(),
      },
      create: {
        id: matchId,
        gameMode: matchData.attributes.gameMode,
        mapName: matchData.attributes.mapName,
        matchType,
        excluded: exclusion.excluded,
        excludeReason: exclusion.excludeReason,
        shardId: shardId ?? 'steam',
        playedAt: new Date(matchData.attributes.createdAt),
        ...fileState,
      },
    });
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

  /**
   * 遥测 → kill_events。
   *
   * 实现已搬到 `KillEventWriterService`（原因见那个类的注释：避免
   * KillEventAnalyzer → MatchIngest → AnalysisRunner 的循环依赖）。
   * 这里保留同名转发，调用方不用改。
   */
  async parseAndSaveKillEvents(
    matchId: string,
    telemetryEvents: TelemetryEvent[],
    opts: {
      keepTelemetry?: boolean;
      targetIds?: ReadonlySet<string>;
    } = {},
  ): Promise<{ total: number; stored: number }> {
    return this.killEventWriter.parseAndSaveKillEvents(
      matchId,
      telemetryEvents,
      opts,
    );
  }
}
