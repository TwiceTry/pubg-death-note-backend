import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DeathNoteGenerationService } from '../death-note/generation/record.service';
import { UserMatchService } from './user-match.service';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import {
  createBatchMemoryCleanup,
  readHeavyTelemetryEvents,
  readTelemetryCleanupEvery,
} from '../analysis/batch-memory-cleanup';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TimeUtil } from '../common/time.util';
import { TaskRunner, TaskQueueStats } from '../task/task-runner.service';
import { TaskService } from '../task/task.service';
import { runWithTaskOrigin } from '../task/task-origin';
import { ExecutableTask } from '../task/task.decorator';
import { MatchPathService } from './match-path.service';
import { MatchQueryService } from './match-query.service';
import { MatchIngestService } from './match-ingest.service';
import { PipelineService } from './pipeline.service';
import { StagePrefService } from '../analysis/stage-pref.service';
import { getCurrentTaskContext } from '../task/task.decorator';
import * as fs from 'fs';

/**
 * 比赛域的**批量任务**：全量同步、重解析、重建分析。
 *
 * ## 方法都带 @ExecutableTask
 *
 * 这些方法不是被 controller 直接调的，而是被 `TaskRunner` 按 `type` 找到的：
 *
 * ```
 * 用户点「重新解析」→ TaskService 建 task 行
 *   → TaskRunner.drain 消费 → 按 type 查注册表 → 调这里的方法
 * ```
 *
 * 所以搬这个类不会影响任务注册 —— 装饰器是**在类定义时**执行的，
 * 只要这个 provider 被实例化，注册就在。
 *
 * ## 依赖
 *
 * ```
 * Task → Ingest   单场入库（重解析时逐场调）
 * Task → Query    本地文件统计
 * Task → Path     找文件
 * ```
 *
 * 全单向，Ingest 不回调 Task。
 */
/** 同步完成后是否接力管线，以及用哪种重跑方式 */
export type SyncRebuild = 'none' | 'all';
export type SyncRerunOption =
  | false
  | {
      /** 只跑这些插件（省略 = 当前全局启用且 autoRun 的全部插件）；依赖会自动补齐 */
      stages?: string[];
      rebuild?: SyncRebuild;
      /** 来源插件名（仅任务展示用） */
      plugin?: string;
    };

@Injectable()
export class MatchTaskService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly generationService: DeathNoteGenerationService,
    private readonly userMatchService: UserMatchService,
    private readonly analysisRunner: AnalysisRunnerService,
    private readonly taskService: TaskService,
    private readonly logger: DualOutputLoggerService,
    private readonly time: TimeUtil,
    private readonly taskRunner: TaskRunner,
    private readonly paths: MatchPathService,
    private readonly query: MatchQueryService,
    private readonly ingest: MatchIngestService,
    /**
     * 同步完成后要接力一次解析（见 `syncLocalMatches` 末尾）。
     *
     * 用 `forwardRef` 不必要：PipelineService 只依赖 TaskService / MatchIngestService /
     * StagePrefService，不反向依赖本服务，注入方向是单向的。
     */
    private readonly pipeline: PipelineService,
    /**
     * 「默认管线要跑哪些插件」—— 签名时不能只写死 kills+sniping。
     *
     * 第一版写死了，结果名册插件（`roster`，昵称写入）被漏掉：
     * 3874 场解析完，`users` 里还只有 1 行，名册页全空的。
     * 现在跟「每日增量」用同一个来源（`defaultPipelineStages`）。
     */
    private readonly stagePref: StagePrefService,
  ) {}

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
    buildResult: (result) => {
      const r = result as Record<string, any>;
      return {
        success: true,
        message: r?.message || 'Local match sync completed',
        code: 'sync.done',
        params: {
          total: Number(r?.totalMatches ?? 0),
          processed: Number(r?.processedMatches ?? 0),
          newMatches: Number(r?.newMatches ?? 0),
          updatedMatches: Number(r?.updatedMatches ?? 0),
          newUserMatches: Number(r?.newUserMatches ?? 0),
          promoted: Number(r?.promoted ?? 0),
          relayed: r?.relayTaskId ? 1 : 0,
        },
        ...r,
      };
    },
  })
  async syncLocalMatches(
    userIds?: string[],
    rerun?: SyncRerunOption,
  ): Promise<{
    success: boolean;
    message: string;
    totalMatches: number;
    processedMatches: number;
    newMatches: number;
    updatedMatches: number;
    newUserMatches: number;
    promoted: number;
    pendingKillEvents: number;
    awaitingParse: number;
    relayTaskId: string | null;
    relayStages: string[];
    relayRebuild: SyncRebuild | null;
    relayError: string | null;
  }> {
    const localMatchIds = this.query.getLocalMatchFiles();
    const totalMatches = localMatchIds.length;

    if (totalMatches === 0) {
      // 即使本地没有文件，用户显式要求「同步并重跑」时也要把重跑跑起来
      const relay = await this.relayPipelineAfterSync(rerun, false);
      return {
        success: true,
        message: 'No local match files found',
        totalMatches: 0,
        processedMatches: 0,
        newMatches: 0,
        updatedMatches: 0,
        newUserMatches: 0,
        promoted: 0,
        pendingKillEvents: 0,
        awaitingParse: 0,
        ...relay,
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

    let syncedCount = 0;
    let lastClean = -1;
    // 同步路径原来每 100 场只 flush（不 release / 不 GC）。
    // 现在统一走批量清理助手：flush → release → forceGc → 采样。
    const cleanup = createBatchMemoryCleanup(this.analysisRunner, this.logger, {
      every: 100,
      label: '同步',
    });

    try {
      await this.taskRunner.drain(
        getCurrentTaskContext()?.taskId ?? 'no-task',
        async (item) => {
          if (alreadyDone.has(item.key)) return { status: 'skipped' as const };

          try {
            const result = await this.processSingleMatchSync(
              item.key,
              deathNoteUserIds,
            );
            syncedCount++;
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
        {
          phase: '同步比赛文件',
          batchBoundary: {
            every: cleanup.every,
            onBoundary: () => {
              if (syncedCount === lastClean) return;
              lastClean = syncedCount;
              return cleanup.hook({ processed: syncedCount });
            },
          },
        },
      );
    } finally {
      // 收尾：退出批量模式并最后落一次状态（失败/取消也要做）
      this.analysisRunner.setBatchModeAll(false);
      await cleanup.hook({ processed: syncedCount });
    }

    // 补齐了数据的待生成玩家 → 标记为已生成
    let promoted = 0;
    for (const uid of pendingUsers) {
      const n = await this.prisma.client.userMatch.count({
        where: { userId: uid },
      });
      if (!n) continue;
      await this.prisma.client.deathNoteGeneration.updateMany({
        where: { userId: uid },
        data: { isGenerated: true },
      });
      promoted++;
      this.logger.log(
        `[同步] ${uid.slice(0, 18)} 本地数据补齐 ${n} 场，标记为已生成`,
      );
    }

    // 清除所有受影响用户的死亡笔记缓存
    await this.ingest.invalidateDeathNoteCache();

    /**
     * 入库完接力解析：
     * - 未传 rerun（定时增量 / 旧调用方）：只有新增/变更场次时才接力一次增量解析
     *   （`rebuild: 'none'`，已解析过的场次会被快筛跳过）；
     * - `rerun: false`：只同步，不自动接力；
     * - `rerun: { stages?, rebuild? }`：无论有没有新增场次，都按指定插件与重跑方式
     *   启动管线任务（页面「同步并重跑」= 同步 + 显式 rerun，一次提交）。
     *
     * 解析始终作为独立的 `pipeline_analyze` 任务执行，不在同步任务里串行跑：
     * 两件事在任务列表里各占一行，各自可取消；结果里带 `relay*` 字段可追溯到它。
     */
    const relay = await this.relayPipelineAfterSync(
      rerun,
      newMatches > 0 || updatedMatches > 0,
    );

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
      promoted,
      pendingKillEvents,
      // 入库了但还没解析的场次数 —— 提示用户「该点解析了」
      awaitingParse: newMatches + updatedMatches,
      ...relay,
    };
  }

  /**
   * 同步结束后的解析接力（见 syncLocalMatches 注释）。
   * 失败不把同步判失败：数据已入库，用户可手动重跑；错误记入 relayError。
   */
  private async relayPipelineAfterSync(
    rerun: SyncRerunOption | undefined,
    hasChanges: boolean,
  ): Promise<{
    relayTaskId: string | null;
    relayStages: string[];
    relayRebuild: SyncRebuild | null;
    relayError: string | null;
  }> {
    const explicit = rerun && typeof rerun === 'object' ? rerun : null;
    const disabled = rerun === false;
    if (!explicit && (disabled || !hasChanges)) {
      return {
        relayTaskId: null,
        relayStages: [],
        relayRebuild: null,
        relayError: null,
      };
    }
    try {
      const requestedStages = explicit?.stages?.length
        ? explicit.stages
        : await this.stagePref.defaultPipelineStages();
      const effectiveStages =
        this.stagePref.resolveStageClosure(requestedStages);
      const rebuild: SyncRebuild = explicit?.rebuild ?? 'none';
      const ret = (await runWithTaskOrigin({ trigger: 'auto' }, () =>
        this.pipeline.run({
          scope: 'all',
          stages: requestedStages,
          rebuild,
          ...(explicit?.plugin ? { plugin: explicit.plugin } : {}),
        }),
      )) as unknown as { taskId?: string };
      const taskId = ret?.taskId ?? null;
      this.logger.log(
        `[同步] 已接力解析任务 ${taskId ?? '(未返回 taskId)'}（${effectiveStages.join(' + ') || '默认全部'}，rebuild=${rebuild}）`,
      );
      return {
        relayTaskId: taskId,
        relayStages: effectiveStages,
        relayRebuild: rebuild,
        relayError: null,
      };
    } catch (error) {
      this.logger.error(
        '[同步] 接力解析失败（数据已入库，可手动重跑分析）',
        error as Error,
      );
      return {
        relayTaskId: null,
        relayStages: [],
        relayRebuild: null,
        relayError: (error as Error)?.message ?? String(error),
      };
    }
  }

  // ============================================================
  // 公开 API - 遥测重解析（带任务装饰器）
  // ============================================================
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
  ): Promise<{
    success: boolean;
    matchId: string;
    message: string;
    /** 本场遥测事件数（finalize 会清空数组，需在之前取），用于判断重负载场次 */
    eventCount?: number;
  }> {
    try {
      const dataFileName = `${matchId}.json`;

      const matchFile = this.paths.findMatchFile(
        this.paths.matchDir,
        dataFileName,
      );
      const telemetryFile = this.paths.findMatchFile(
        this.paths.telemetryDir,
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
      const matchData = await this.ingest.getMatchOriginalData(matchId);
      const tRead1 = Date.now();
      // finalize 的 finally 会把 telemetryEvents.length 置 0，必须在之前取
      const eventCount = matchData?.telemetryEvents?.length ?? 0;

      // 分析与击杀的顺序由 finalizeMatchProcessing 保证，调用方不再自己拼
      await this.ingest.finalizeMatchProcessing(matchId, matchData);
      const tDone = Date.now();

      // 分段计时：读取（含 gunzip + JSON.parse）vs 入库+分析。
      // 单场 1.5 秒里这两者各占多少，决定了该优化哪一段 ——
      // 读取部分可以把 parse 挪进 worker，入库+分析则依赖 SQLite 同步写入。
      this.logger.log(
        `[reparse][计时] ${matchId.slice(0, 8)} 读取 ${tRead1 - tRead0}ms | 入库+分析 ${tDone - tRead1}ms | 合计 ${tDone - tRead0}ms`,
      );

      return {
        success: true,
        matchId,
        message: '单场重解析完成',
        eventCount,
      };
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
  // ============================================================
  // 私有方法 - 本地文件操作
  // ============================================================

  // ============================================================
  // 私有方法 - 数据读写（本地缓存）
  // ============================================================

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
            // qs-allow: 已生成笔记的玩家，量级小且由配置决定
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
    // ⚡ 只读元数据（150KB），**不读遥测**（30MB）。
    //
    // 入库只需要 attributes + included；遥测是分析阶段的事。
    // 原来这里调 `getMatchOriginalData()`，等于每场都解压 30MB 遥测 ——
    // 4676 场 ≈ 9GB，占「同步」总耗时的 95%，只为算一个没人用的
    // `pendingKillEvents`。
    const matchData = await this.ingest.getMatchMeta(matchId);
    const existingMatch = await this.query.existsInDatabase(matchId);

    await this.ingest.saveMatch(matchId, matchData);

    const participants = this.ingest.extractParticipants(matchData);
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
    // 不再统计「待解析击杀数」—— 那需要解析遥测，而它只是返回体里的一个
    // 数字（界面没在用）。真正的「待解析场次」由 `awaitingParse` 表达。
    const pendingKillEvents = 0;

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
   * ## 续跑
   *
   * 只跳过**本任务**已完成的工作项（按 taskId 判断）。
   *
   * | 场景 | taskId | 行为 |
   * |---|---|---|
   * | 任务 paused → resumed | 同一个 | 跳过已 done，继续剩下的 |
   * | 用户重新点「重解析全部」 | 新建的 | **全部重跑** |
   *
   * ⚠️ 判断依据必须是 taskId。曾经按「最近 24h 内同类型任务里 done 的」
   * 跳过 —— 那会让「重解析全部」变成增量：改了算法后点重解析，
   * 最近跑过的场次全被当成已完成，结果还是旧算法算的。
   * 界面显示「已完成」，数据是旧的，比不跑更糟。
   */
  private async reparseMatchesBatch(matchIds: string[]): Promise<{
    totalMatches: number;
    processedMatches: number;
    successMatches: number;
    failedMatches: number;
  }> {
    const ctx = getCurrentTaskContext();
    const taskId = ctx?.taskId ?? 'no-task';

    // 续跑：只跳过**本任务**已完成的工作项。
    //
    // ## 为什么不能按「最近 24h 同类型任务」跳
    //
    // 原来这里是 `recentlyDoneKeys(type)` —— 查所有同类型任务里 24h 内 done 的
    // key，然后跳过。后果是「重解析全部」变成了增量：
    //
    //   改完算法 → 点「重解析全部」→ 24h 内跑过的场次全被当成已完成
    //   → 实际只跑了几百场，其余还是**用旧算法算的结果**
    //
    // 这比「没跑」更糟：界面显示已完成，数据却是旧的。
    //
    // ## 正确的语义
    //
    // | 场景 | taskId | 行为 |
    // |---|---|---|
    // | 任务 paused → resumed | 同一个 | 跳过已 done，继续剩下的 ✓ |
    // | 用户重新点「重解析全部」 | 新建的 | 全部重跑 ✓ |
    //
    // 所以判断依据是 **taskId**，不是 type + 时间窗。
    let todo = matchIds;
    {
      const done = await this.doneKeysInTask(taskId);
      if (done.size) {
        const before = todo.length;
        todo = todo.filter((id) => !done.has(id));
        const skipped = before - todo.length;
        if (skipped > 0) {
          this.logger.log(
            `[重解析] 续跑：跳过 ${skipped} 场（本任务已完成），本次处理 ${todo.length}/${before} 场`,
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

    // 重解析是几千场的长任务，原来**完全没有**周期 flush / release / GC
    // （只有 pipeline 和 generation 有）。现在统一走批量清理助手。
    const cleanup = createBatchMemoryCleanup(this.analysisRunner, this.logger, {
      every: readTelemetryCleanupEvery(),
      label: '重解析',
    });
    const heavyTelemetryEvents = readHeavyTelemetryEvents();
    let reparsedCount = 0;

    let stats: TaskQueueStats;
    try {
      stats = await this.taskRunner.drain(
        taskId,
        async (item) => {
          const result = await this.reparseMatchTelemetryDirect(item.key);
          if (result.success) reparsedCount++;
          return result.success
            ? {
                status: 'done' as const,
                memoryHeavy: (result.eventCount ?? 0) >= heavyTelemetryEvents,
              }
            : { status: 'failed' as const, error: result.message };
        },
        {
          phase: '重解析遥测',
          batchBoundary: {
            every: cleanup.every,
            triggerOnHeavy: true,
            onBoundary: (info) =>
              cleanup.hook({ processed: reparsedCount, reason: info.reason }),
          },
        },
      );
    } finally {
      await cleanup.hook({ processed: reparsedCount });
    }

    return {
      totalMatches: stats.total,
      processedMatches: stats.done + stats.failed + stats.skipped,
      successMatches: stats.done,
      failedMatches: stats.failed,
    };
  }

  /**
   * **本任务内**已经 done 的工作项 key。
   *
   * 只用于续跑（paused → resumed）：跳过这个任务里已经处理完的，继续剩下的。
   *
   * ⚠️ **不要**改成「按类型 + 时间窗」查全库 —— 那会让「重解析全部」
   * 变成增量：改了算法后点重解析，最近跑过的场次全被跳过，结果还是旧算法的。
   * 详见 `reparseMatchesBatch` 里的说明。
   */
  private async doneKeysInTask(taskId: string): Promise<Set<string>> {
    if (!taskId || taskId === 'no-task') return new Set();
    const rows = await this.prisma.client.taskItem.findMany({
      where: { taskId, status: 'done' },
      select: { key: true },
    });
    return new Set(rows.map((r) => r.key));
  }
  // ══ 路径 / 本地查询：已拆到独立服务 ══════════════════════
  //
  // 路径解析 → MatchPathService（文件系统）
  // 本地统计 → MatchQueryService（只读）
  // 保留同名转发，controller / 其他服务不用改。
}
