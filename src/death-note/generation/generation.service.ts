// src/pubg/pubg-death-note.service.ts
import { BadRequestException, Injectable } from '@nestjs/common';
import { MatchService } from '../../match/match.service';
import { UserService } from '../../user/user.service';
import { TaskService } from '../../task/task.service';
import { TaskRunner } from '../../task/task-runner.service';
import {
  ExecutableTask,
  getCurrentTaskContext,
  isTaskCancelled,
} from '../../task/task.decorator';
import { DualOutputLoggerService } from '../../common/dual-output-logger.service';
import { createBatchMemoryCleanup } from '../../analysis/batch-memory-cleanup';
import { DEATH_NOTE } from '../../constants';
import { cache } from '../../common/cache.utils';
import { DeathNoteGenerationResult, FailedMatch } from './types';
import type { MatchDataResult } from '../../match/types';
import { DeathNoteProgressService } from './progress.service';
import { DeathNoteGenerationService } from './record.service';
import { UserMatchService } from '../../match/user-match.service';
import { KillEventService } from '../../match/kill-event.service';
import { PrismaService } from '../../prisma/prisma.service';

// ============================================================
// 类型定义
// ============================================================

/** 任务结果中解析出的比赛数量信息 */
interface TaskResultMatchInfo {
  matchCount?: number;
}

// ============================================================
// 服务实现
// ============================================================

@Injectable()
export class DeathNoteGeneratorService {
  constructor(
    private readonly matchService: MatchService,
    private readonly userService: UserService,
    private readonly taskService: TaskService,
    private readonly progressService: DeathNoteProgressService,
    private readonly generationService: DeathNoteGenerationService,
    private readonly userMatchService: UserMatchService,
    private readonly prisma: PrismaService,
    private readonly killEventService: KillEventService,
    private readonly logger: DualOutputLoggerService,
    private readonly taskRunner: TaskRunner,
  ) {}

  // ============================================================
  // 公开 API - 任务方法（带装饰器）
  // ============================================================

  /**
   * 请求生成死亡笔记（通过用户 ID）
   *
   * 功能说明：
   * - 仅用于初次生成死亡笔记，已生成则抛出冲突异常
   * - 通过 PUBG API 获取用户所有比赛历史
   * - 逐场解析比赛遥测数据，提取击杀事件
   * - 支持失败重试机制
   *
   * 执行流程：
   * 1. 检查生成记录状态，防止重复生成
   * 2. 创建或重置生成记录（标记为生成中）
   * 3. 获取用户比赛历史
   * 4. 计算预估耗时
   * 5. 处理所有比赛（解析遥测数据）
   * 6. 重试失败的比赛
   * 7. 完成生成标记
   * 8. 清理进度记录
   * 9. 清除缓存
   *
   * @param userId - PUBG 玩家 ID
   * @returns 生成结果，包含用户信息和处理统计
   * @throws Error 当死亡笔记已生成时抛出冲突异常
   */
  @ExecutableTask({
    type: 'death_note_generate',
    getUserId: (args) => args[0] as string,
    async: true,
    buildResult: (result) => ({
      success: true,
      message: 'Death note generation completed',
      ...(result as Record<string, unknown>),
    }),
  })
  async requestDeathNoteGenerationByUserId(
    userId: string,
  ): Promise<DeathNoteGenerationResult> {
    // 步骤 1：检查生成记录状态
    const generation = await this.generationService.findByUserId(userId);

    // 已生成则抛出冲突异常
    if (generation?.isGenerated) {
      throw new Error(`Death note already generated for user ${userId}`);
    }

    // 步骤 2：创建或重置生成记录
    if (!generation) {
      await this.generationService.create(userId, { isGenerated: false });
    } else {
      await this.generationService.reset(userId);
    }

    // 步骤 3：获取用户比赛历史
    const matchIds = await this.matchService.getUserMatchHistory(userId);
    this.logger.log(`Found ${matchIds.length} matches for user ${userId}`);

    // 步骤 4：计算预估耗时
    const estimatedDuration = await this.calculateEstimatedDuration(
      matchIds.length,
    );

    // 步骤 5-6：处理所有比赛并重试失败
    const { processedCount } = await this.processMatchesWithRetry(
      userId,
      matchIds,
    );

    // 步骤 7-9：完成生成、清理进度、清除缓存
    const nickname = await this.finalizeAndCleanup(userId);

    this.logger.log(
      `Death note generation completed for user ${userId}. Processed ${processedCount} matches.`,
    );

    return {
      userId,
      nickname,
      isGenerated: true,
      estimatedDuration,
      totalMatches: matchIds.length,
      processedMatches: processedCount,
    };
  }

  /**
   * 强制重新生成死亡笔记
   *
   * 设计说明：
   * PUBG API 仅返回最近 14 天的比赛数据。如果直接删除所有旧数据再重新生成，
   * 会导致 14 天之前的历史比赛永久丢失。
   *
   * 因此"强制"的定义为：重新从 API 拉取并重新解析所有能获取到的数据，
   * 但保留 API 已无法提供的历史比赛数据。
   *
   * 流程：
   * 1. 记录当前用户所有比赛 ID，区分"API 可能仍能提供"和"API 已无法提供"的
   * 2. 删除 deathNoteGeneration 和 userMatch（重置状态和关联）
   * 3. 从 API 获取最近比赛列表
   * 4. 对 API 返回的比赛：强制重新拉取 telemetry 并重新解析 killEvent
   * 5. 恢复"API 已无法提供"的老比赛的 userMatch 关联
   * 6. 更新生成状态
   */
  /**
   * 删除某个玩家的死亡笔记。
   *
   * 只删「这个玩家的视图」：生成记录、参赛关联、进度。
   * 不删 Match / KillEvent / 狙击分析数据——那些是全局共享的，
   * 删了要重下几千场、重算 40 分钟，而且别的玩家也在用同一批比赛。
   */
  async deleteDeathNote(userId: string): Promise<{ generations: number }> {
    // userMatch 删除返回 void，数量在删除前先数
    const userMatchCount = await this.userMatchService
      .countByUserId(userId)
      .catch(() => 0);
    await this.userMatchService.deleteByUserId(userId);
    const generations = await this.generationService.deleteByUserId(userId);
    this.logger.log(
      `Deleted death note for ${userId}: ${generations.count} generation, ${userMatchCount} user matches`,
    );
    return { generations: generations.count };
  }

  @ExecutableTask({
    type: 'death_note_refresh_latest',
    getUserId: (args) => args[0] as string,
    forceCancelRunningTask: true,
    async: true,
    buildResult: (result) => ({
      success: true,
      message: `Refresh latest matches completed. Total: ${(result as DeathNoteGenerationResult)?.totalMatches ?? 0} matches.`,
      ...(result as Record<string, unknown>),
    }),
  })
  async refreshLatestMatches(
    userId: string,
  ): Promise<DeathNoteGenerationResult> {
    // ⚠️ 语义已变更：不再"推倒重建"，改为「只刷新 API 返回的那些比赛」。
    // 原实现会先 delete generation + 全部 userMatch，一旦中途失败用户就卡在"生成中"，
    // 而且会把 API 已经不返回的老比赛一起抹掉（还得再靠 restoreOldMatchAssociations 补回来）。
    // 现在完全不删除，只对 API 列表里的比赛强制作一次重新下载 + 解析。

    const existingMatches = await this.userMatchService.findAllByUserId(userId);
    const existingMatchIds = new Set(existingMatches.map((m) => m.matchId));
    this.logger.log(
      `User ${userId} has ${existingMatchIds.size} existing matches`,
    );

    // 从 API 获取最近比赛列表
    const apiMatchIds = await this.matchService.getUserMatchHistory(userId);
    this.logger.log(
      `API returned ${apiMatchIds.length} matches for user ${userId}`,
    );

    const apiMatchIdSet = new Set(apiMatchIds);
    // API 已不再返回的老比赛：数据库里保留，不动
    const keptMatches = existingMatches.filter(
      (m) => !apiMatchIdSet.has(m.matchId),
    );
    if (keptMatches.length) {
      this.logger.log(
        `Keeping ${keptMatches.length} old matches that API no longer returns`,
      );
    }

    // 生成记录：没有才建，已有则保持原状态（不重置 isGenerated）
    const gen = await this.generationService.findByUserId(userId);
    if (!gen) {
      await this.generationService.create(userId, { isGenerated: false });
    }

    // 强制重新处理 API 返回的比赛（forceReparse=true → 从 API 重新下载遥测）
    const { processedCount: apiProcessedCount } =
      await this.processMatchesWithRetry(userId, apiMatchIds, true);

    // 收尾
    const nickname = await this.finalizeAndCleanup(userId);

    const totalMatches = apiMatchIds.length + keptMatches.length;
    const processedCount = apiProcessedCount + keptMatches.length;

    this.logger.log(
      `Force refresh completed for user ${userId}. Refreshed ${apiProcessedCount}/${apiMatchIds.length} from API, kept ${keptMatches.length} old.`,
    );

    return {
      userId,
      nickname,
      isGenerated: true,
      totalMatches,
      processedMatches: processedCount,
    };
  }

  /**
   * 增量更新（用户手动或定时任务）
   *
   * 功能说明：
   * - 仅用于已生成死亡笔记的用户，未生成则抛出异常
   * - 从 PUBG API 获取最新比赛列表
   * - 仅处理本地不存在的新比赛
   * - 支持失败重试机制
   *
   * 执行流程：
   * 1. 检查用户是否已生成死亡笔记
   * 2. 获取 API 最新比赛列表
   * 3. 过滤出未处理的新比赛
   * 4. 处理新比赛（解析遥测数据）
   * 5. 重试失败的比赛
   * 6. 更新生成状态
   * 7. 清理进度记录
   * 8. 清除缓存
   *
   * @param userId - PUBG 玩家 ID
   * @returns 更新结果，包含用户信息和处理统计
   * @throws Error 当用户未生成死亡笔记时抛出异常
   */
  @ExecutableTask({
    type: 'death_note_incremental_update',
    getUserId: (args) => args[0] as string,
    // 批量场景（定时增量）会传 { parentId }，把自己挂到分组任务下面
    getParentId: (args) =>
      (args[1] as { parentId?: string } | undefined)?.parentId,
    async: true,
    buildResult: (result) => ({
      success: true,
      message: 'Incremental update completed',
      ...(result as Record<string, unknown>),
    }),
  })
  /**
   * 增量更新一个玩家的死亡笔记。
   *
   * @param prefetchedMatchIds 已经拿到的对局 id 列表。
   *
   *   批量场景下由调用方预先用 `getPlayersByIds`（一次最多 10 个玩家）
   *   把所有 target 的对局列表一次查回来，避免每个用户各调一次。
   *
   *   为什么要省这个：`/players` 是这个项目里**唯一真正受限流**的端点
   *   （10 req/min；`/matches` 和 telemetry 都是 exempt）。原来 3 个 target
   *   就是 3 次调用，10 个 target 直接把配额打满。
   *
   *   不传（或传 undefined）时回退到单个查询 —— 管理端单用户触发走这条。
   */
  async incrementalUpdate(
    userId: string,
    opts?: {
      prefetchedMatchIds?: string[];
      parentId?: string;
      /**
       * 这个玩家启用的 stage（见 `StagePrefService.resolveFor`）。
       * 不传 = 跑全部注册的插件（管理端单用户手动触发走这条）。
       */
      stages?: string[];
    },
  ): Promise<DeathNoteGenerationResult> {
    // 步骤 1：检查用户是否已生成死亡笔记
    const generation = await this.generationService.findByUserId(userId);
    if (!generation) {
      throw new Error(
        `Death note not generated for user ${userId}. Please generate first before incremental update.`,
      );
    }

    // 步骤 2：获取 API 最新比赛列表（优先用调用方预取的）
    const matchIds =
      opts?.prefetchedMatchIds ??
      (await this.matchService.getUserMatchHistory(userId));

    // 步骤 3：过滤出未处理的新比赛
    const existingMatchIds = new Set(
      await this.userMatchService.findMatchIdsByUserId(userId),
    );
    const matchesToProcess = matchIds.filter((id) => !existingMatchIds.has(id));

    this.logger.log(
      `Incremental update: ${matchesToProcess.length} new matches to process (out of ${matchIds.length} total)`,
    );

    // 步骤 4-5：处理新比赛并重试失败
    const { processedCount } = await this.processMatchesWithRetry(
      userId,
      matchesToProcess,
      false,
      undefined,
      undefined,
      [],
      opts?.stages,
    );

    // 步骤 6-8：完成生成、清理进度、清除缓存
    const nickname = await this.finalizeAndCleanup(userId);

    // 释放狙击分析的状态缓存并触发 GC：
    // 实测增量 27 场后 RSS 从 158MB 涨到 1281MB 且 5 分钟内不回落，
    // 其中 249MB 是检测器状态，870MB 是 V8 未归还的堆。
    // 走统一清理助手（flush → release → forceGc）：原来只 release，
    // GC 是 releaseDetector 里隐式触发的，F2 去掉隐式 GC 后必须显式做。
    await this.memoryCleanup().hook({ processed: processedCount });

    this.logger.log(
      `Incremental update completed for user ${userId}. Processed ${processedCount} matches.`,
    );

    return {
      userId,
      nickname,
      isGenerated: true,
      totalMatches: matchIds.length,
      processedMatches: processedCount,
    };
  }

  /**
   * 断点续传（服务启动时自动调用）
   *
   * 功能说明：
   * - 服务重启时自动恢复未完成的死亡笔记生成任务
   * - 从进度记录中恢复已处理的比赛列表
   * - 继续处理剩余的比赛
   * - 支持失败重试机制
   *
   * 执行流程：
   * 1. 获取进度记录
   * 2. 获取用户最新比赛列表
   * 3. 计算剩余未处理的比赛
   * 4. 处理剩余比赛
   * 5. 重试失败的比赛
   * 6. 更新生成状态
   * 7. 清理进度记录
   * 8. 清除缓存
   *
   * @param userId - PUBG 玩家 ID
   * @returns 生成结果，包含用户信息和处理统计
   * @throws Error 当没有进度记录时抛出异常
   */
  @ExecutableTask({
    type: 'death_note_resume',
    getUserId: (args) => args[0] as string,
    buildResult: (result, args) => ({
      success: true,
      message: `Death note generation resumed and completed for user ${args[0] as string}. Processed ${(result as DeathNoteGenerationResult)?.processedMatches ?? 0} matches.`,
      ...(result as Record<string, unknown>),
    }),
  })
  async resumeGeneration(userId: string): Promise<DeathNoteGenerationResult> {
    // 步骤 1：获取进度记录
    const progress = await this.progressService.getProgress(userId);

    if (!progress) {
      throw new Error(`No progress record for user ${userId}`);
    }

    // 步骤 2：获取用户最新比赛列表
    const allMatches = await this.matchService.getUserMatchHistory(userId);
    const processedIds = new Set<string>(progress.processedMatches);
    const remainingMatches = allMatches.filter((id) => !processedIds.has(id));

    this.logger.log(
      `Resuming user ${userId}: ${remainingMatches.length} matches remaining (out of ${allMatches.length} total)`,
    );

    // 步骤 3-4：处理剩余比赛并重试失败（从断点恢复）
    const { processedCount } = await this.processMatchesWithRetry(
      userId,
      remainingMatches,
      false,
      processedIds,
      progress.processedCount,
      progress.failedMatches,
    );

    // 步骤 5-8：完成生成、清理进度、清除缓存
    const generation = await this.generationService.findByUserId(userId);

    if (!generation) {
      this.logger.warn(
        `DeathNoteGeneration record for user ${userId} was deleted during processing, skipping final update`,
      );
      return {
        userId,
        nickname: '',
        isGenerated: false,
        totalMatches: allMatches.length,
        processedMatches: 0,
      };
    }

    const nickname = await this.finalizeAndCleanup(userId);

    this.logger.log(
      `Death note generation resumed and completed for user ${userId}. Processed ${processedCount} matches.`,
    );

    return {
      userId,
      nickname,
      isGenerated: true,
      totalMatches: allMatches.length,
      processedMatches: processedCount,
    };
  }

  // ============================================================
  // 公开 API - 查询方法
  // ============================================================

  /**
   * 根据昵称获取用户 ID（仅查询数据库）
   */
  /**
   * 昵称 → accountId（**只查本地**）。
   *
   * 给「删除 / 重建」这类**操作已有玩家**的接口用：对象一定已经在库里，
   * 不该为了一个可能已改名的昵称去打官方接口。
   * 录入新玩家走 `initDeathNotePlayer`（那边强制走官方接口）。
   */
  async getUserIdByNickname(nickname: string): Promise<string | null> {
    return this.userService.getUserIdByNickname(nickname);
  }

  /**
   * 新建一个玩家的死亡笔记记录（**不拉比赛数据**）。
   *
   * ## 昵称 → accountId 必须走官方接口
   *
   * 这是一次**录入**：昵称是管理端手打的，可能是旧名，可能正好是别人
   * 改名后腾出来的名字。所以这里**不允许**用本地 `users` / `nickname_history`
   * 兜底：
   *
   * - 本地表里的映射来自历史分析，可能已经过期（改名后 accountId 还是旧的）
   * - 一旦挂错，后续所有数据都会静默地记到另一个账号名下 ——
   *   列表里只显示一个昵称，看不出错，等发现时数据已经脏了
   *
   * 代价是每次新建多 1 次 API 请求；换来的是「记录一定属于当前叫这个名字的人」。
   *
   * 昵称查不到（404，多半是改名或注销）就**直接报错、不建记录**，让用户
   * 去确认昵称，而不是在库里留一条指向 accountId、却没有昵称的孤儿记录
   * （那正是管理端显示 `Unknown` 的来源）。
   */
  async initDeathNotePlayer(
    nickname: string,
  ): Promise<{ userId: string; nickname: string; source: 'api' }> {
    const name = (nickname || '').trim();
    if (!name) throw new Error('昵称不能为空');

    // ① 官方接口反查（唯一来源）
    let info: { id: string; name: string };
    try {
      info = await this.userService.resolveFreshByNickname(name);
    } catch (e: any) {
      const status = e?.response?.status;
      const reason =
        status === 404
          ? '官方接口查不到这个昵称（可能已改名或注销）'
          : `官方接口请求失败（${status || e?.message || 'unknown'}）`;
      throw new BadRequestException(
        `「${name}」${reason}，未创建记录。请确认昵称后重试。`,
      );
    }

    const userId = info.id;
    if (info.name !== name) {
      // 大小写/全角差异、或对方刚改过名：记一笔，便于排查
      this.logger.log(`[新建] 输入昵称「${name}」经官方接口规范为「${info.name}」`);
    }

    // ② 建/复用 generation 记录（不碰任何比赛数据）
    const gen = await this.generationService.findByUserId(userId);
    if (gen?.isGenerated) {
      throw new Error(`「${info.name}」已生成死亡笔记，请直接做增量更新`);
    }
    if (!gen) {
      await this.generationService.create(userId, { isGenerated: false });
    }

    this.logger.log(
      `[新建] ${info.name} → ${userId}（来源 api 校验，仅建记录，未拉数据）`,
    );
    return { userId, nickname: info.name, source: 'api' };
  }

  /**
   * 检查用户是否已生成死亡笔记
   */
  async hasDeathNoteGeneration(userId: string): Promise<boolean> {
    return this.generationService.exists(userId);
  }

  /**
   * 获取死亡笔记生成状态
   */
  async getDeathNoteGenerationStatus(userId: string) {
    return this.generationService.getGenerationStatus(userId);
  }

  /**
   * 获取死亡笔记数据
   */
  async getDeathNoteData(userId: string) {
    const generation = await this.generationService.findByUserId(userId);

    if (!generation?.isGenerated) {
      throw new Error(`Death note not generated for user ${userId}`);
    }

    return this.killEventService.getDeathNoteData(userId, generation.createdAt);
  }

  /**
   * 获取所有死亡笔记概览
   */
  async getAllDeathNotes() {
    return this.generationService.getAllOverviews();
  }

  /** 管理端：设置首页推荐位 */
  async setFeatured(userId: string, featured: boolean, order?: number) {
    return this.generationService.setFeaturedByUserId(userId, featured, order);
  }

  /** 客户端：落地页推荐的玩家 */
  async getFeaturedPlayers(limit?: number) {
    return this.generationService.getFeaturedPlayers(limit);
  }

  // ============================================================
  // 私有方法 - 比赛处理
  // ============================================================

  /**
   * 处理比赛列表并重试失败的比赛
   *
   * 功能说明：
   * - 封装 processMatchList + retryFailedMatches 的通用流程
   * - 返回处理结果统计
   *
   * @param userId - 用户 ID
   * @param matchIds - 待处理的比赛 ID 列表
   * @param forceReparse - 是否强制重新解析
   * @param initialProcessedIds - 初始已处理 ID 集合（断点续传时使用）
   * @param initialProcessedCount - 初始已处理数量（断点续传时使用）
   * @param initialFailedMatches - 初始失败列表（断点续传时使用）
   * @returns 处理结果，包含成功处理数量
   */
  private async processMatchesWithRetry(
    userId: string,
    matchIds: string[],
    forceReparse = false,
    initialProcessedIds?: Set<string>,
    initialProcessedCount?: number,
    initialFailedMatches: FailedMatch[] = [],
    /** 这个玩家实际要跑的 stage（不传 = 全部）；见 StagePrefService */
    stages?: string[],
  ): Promise<{ processedCount: number }> {
    const failedMatches: FailedMatch[] = [...initialFailedMatches];

    // 处理比赛列表
    await this.processMatchList(
      userId,
      matchIds,
      failedMatches,
      initialProcessedIds,
      initialProcessedCount,
      forceReparse,
      stages,
    );

    // 重试失败的比赛
    getCurrentTaskContext()?.checkCancelled();

    if (failedMatches.length > 0) {
      this.logger.log(`Retrying ${failedMatches.length} failed matches...`);
      await this.retryFailedMatches(userId, failedMatches, stages);
    }

    // 计算成功处理数量
    const successfullyProcessed =
      matchIds.length +
      (initialProcessedCount ?? 0) -
      failedMatches.filter((m) => m.retryCount >= DEATH_NOTE.MAX_RETRY_COUNT)
        .length;

    return { processedCount: successfullyProcessed };
  }

  /**
   * 完成生成并清理
   *
   * 功能说明：
   * - 封装 finalizeGeneration + cleanupProgress + invalidateDeathNoteCache 的通用流程
   * - 返回用户昵称
   *
   * @param userId - 用户 ID
   * @returns 用户昵称
   */
  private async finalizeAndCleanup(userId: string): Promise<string> {
    await this.finalizeGeneration(userId);
    await this.progressService.cleanupProgress(userId);
    return this.invalidateDeathNoteCache(userId);
  }

  /**
   * 处理比赛列表
   *
   * 功能说明：
   * - 遍历比赛 ID 列表，逐个处理比赛
   * - 实时更新任务进度（百分比）
   * - 定期保存进度记录（用于断点续传）
   * - 收集失败的比赛信息（用于后续重试）
   *
   * 进度计算逻辑：
   * - processedCount 记录已尝试处理的比赛数量（无论成功或失败）
   * - 进度百分比 = (已尝试数 / 总数) × 100%
   * - 这样确保即使所有比赛都失败，进度也能达到 100%
   *
   * 参数说明：
   * @param userId - 用户 ID
   * @param matchIds - 待处理的比赛 ID 列表
   * @param failedMatches - 失败比赛收集数组（会被修改）
   * @param initialProcessedIds - 初始已处理 ID 集合（断点续传时使用）
   * @param initialProcessedCount - 初始已处理数量（断点续传时使用）
   * @param forceReparse - 是否强制重新解析（忽略本地缓存）
   */
  private async processMatchList(
    userId: string,
    matchIds: string[],
    failedMatches: FailedMatch[],
    initialProcessedIds?: Set<string>,
    initialProcessedCount?: number,
    forceReparse = false,
    stages?: string[],
  ): Promise<void> {
    const context = getCurrentTaskContext();
    const taskId = context?.taskId;
    let processedCount = initialProcessedCount ?? 0;
    const totalMatches = matchIds.length;
    const processedIds = initialProcessedIds ?? new Set<string>();

    // 批处理计数器：每 BATCH_SIZE 场做一次内存回收 + 冷却
    let sinceBatch = 0;

    // 入队 → 逐条消费（TaskRunner 统一负责暂停/取消/进度/重启续跑）
    //
    // 保留原有的三件额外逻辑：
    //   · 每 BATCH_SIZE 场释缓内存 + 冷却（实测 27 场后 RSS 达 2214MB）
    //   · 每 HEARTBEAT_INTERVAL 场存一次断点（death_note_resume 靠它恢复）
    //   · 失败项收集后交给 retryFailedMatches 重试
    const queueOwner = taskId ?? `dn:${userId}`;
    await this.taskRunner.enqueue(
      queueOwner,
      matchIds.map((matchId) => ({ key: matchId })),
    );

    try {
      await this.taskRunner.drain(
        queueOwner,
        async (item) => {
          try {
            await this.processSingleMatch(
              userId,
              item.key,
              forceReparse,
              stages,
            );
            processedIds.add(item.key);

            sinceBatch++;
            if (sinceBatch >= DEATH_NOTE.BATCH_SIZE) {
              sinceBatch = 0;
              await this.onBatchBoundary(processedCount, totalMatches);
            }

            processedCount++;
            if (processedCount % DEATH_NOTE.HEARTBEAT_INTERVAL === 0) {
              await this.progressService.saveProgress(
                userId,
                taskId,
                processedIds,
                processedCount,
                failedMatches,
                totalMatches,
              );
            }
            return { status: 'done' as const };
          } catch (error) {
            // 取消异常必须抛出（TaskRunner 会中断），其余计入失败
            if (isTaskCancelled(error)) throw error;

            const errorMessage =
              error instanceof Error ? error.message : String(error);
            this.logger.error(`Error processing match ${item.key}:`, error);
            failedMatches.push({
              matchId: item.key,
              error: errorMessage,
              retryCount: 0,
            });
            processedCount++;
            return { status: 'failed' as const, error: errorMessage };
          }
        },
        { phase: '生成死亡笔记' },
      );

      // 收尾：最后不足一批的也要清理一次
      if (sinceBatch > 0)
        await this.onBatchBoundary(processedCount, totalMatches);
    } finally {
      // 无论成功 / 失败 / 取消都要 flush + release + GC（原来没有兜底）
      try {
        await this.memoryCleanup().hook({ processed: processedCount });
      } catch (e) {
        this.logger.warn(
          `收尾清理失败（不影响任务）：${(e as Error)?.message ?? e}`,
        );
      }
    }

    // 存一次最终进度（无论成功失败，续跑时都能知道停在哪）
    await this.progressService.saveProgress(
      userId,
      taskId,
      processedIds,
      processedCount,
      failedMatches,
      totalMatches,
    );
  }

  /**
   * 统一的内存清理助手：flush 所有插件状态 → release 资源 → forceGc → 采样日志。
   *
   * 拆分出这个方法是为了让「批处理边界」和「任务结束」用同一套动作。
   */
  private memoryCleanup() {
    return createBatchMemoryCleanup(
      {
        flushAllStates: () => this.matchService.flushAnalysisStates(),
        releaseAllResources: () => this.matchService.releaseSnipingCaches(),
      },
      this.logger,
      { every: DEATH_NOTE.BATCH_SIZE, label: '生成' },
    );
  }

  /**
   * 批处理边界：释放算法状态缓存、触发 GC、冷却。
   *
   * 连续处理时每场都会把「遥测 JSON + 算法状态」同时驻留，
   * 实测 27 场后 RSS 达 2214MB；每 10 场回收可把峰值压到单批规模，
   * 顺带降低 PUBG API 限流（60 次/分钟，每场 2 个请求）的风险。
   */
  private async onBatchBoundary(
    processedCount: number,
    totalMatches: number,
  ): Promise<void> {
    // 说明：清理与日志在 memoryCleanup() 里；下面保留原有的冷却与提示
    try {
      await this.memoryCleanup().hook({ processed: processedCount });
    } catch (e) {
      this.logger.warn(
        `批处理释放缓存失败（不影响任务）：${(e as Error)?.message ?? e}`,
      );
    }
    this.logger.log(
      `[批处理] 已完成 ${processedCount}/${totalMatches} 场，释放内存并暂停 ${DEATH_NOTE.BATCH_COOLDOWN_MS / 1000}s`,
    );
    await new Promise((r) => setTimeout(r, DEATH_NOTE.BATCH_COOLDOWN_MS));
  }

  /**
   * 处理单个比赛
   * @param userId 用户 ID
   * @param matchId 比赛 ID
   * @param forceReparse 是否强制重新拉取并解析（忽略本地缓存）
   */
  private async processSingleMatch(
    userId: string,
    matchId: string,
    forceReparse = false,
    stages?: string[],
  ): Promise<void> {
    const matchExists = await this.matchService.existsInDatabase(matchId);
    let matchData: MatchDataResult;

    if (!matchExists || forceReparse) {
      if (forceReparse) {
        this.logger.log(
          `Force reprocessing match ${matchId}, fetching fresh data from API...`,
        );
      } else {
        this.logger.log(`Match ${matchId} not found, fetching from API...`);
      }
      // 这两条路都只负责「拿到数据 + 落盘」，不再内部跑分析
      matchData = forceReparse
        ? await this.matchService.fetchMatchDataFromApi(matchId)
        : await this.matchService.getMatchOriginalData(matchId);
      await this.matchService.saveMatch(matchId, matchData);
    } else {
      matchData = await this.matchService.getMatchOriginalData(matchId);
    }

    // ⚠️ userMatch 必须在分析之前建好：
    //    markAnalyzed 靠它定位行，建晚了标记会落空（前端永远显示"未解析"）
    const participants = this.matchService.extractParticipants(matchData);
    const participantInfo = participants.get(userId) || {
      ranking: 0,
      won: false,
    };
    await this.userMatchService.upsert(
      userId,
      matchId,
      participantInfo.ranking,
      participantInfo.won,
    );

    // 统一收尾：击杀先落库，再跑分析（顺序由 finalizeMatchProcessing 保证）
    //
    // 传了 `stages` 就是「这个玩家启用的全部插件」—— 对**这个玩家**而言
    // 这就是完整执行，所以要 markAnalyzed（否则「已解析」筛选会失真）。
    await this.matchService.finalizeMatchProcessing(matchId, matchData, {
      ...(stages?.length ? { only: stages, markAnalyzed: true } : {}),
      // 首次生成/首次增量时 isGenerated 还是 0，必须显式把这个玩家并入关注名单，
      // 否则 sniping 拿不到 focus、一场都不分析（详见 finalizeMatchProcessing 的注释）
      focusUserId: userId,
    });
  }

  /**
   * 重试失败的比赛
   */
  private async retryFailedMatches(
    userId: string,
    failedMatches: FailedMatch[],
    stages?: string[],
  ): Promise<void> {
    const matchesToRetry = failedMatches.filter(
      (m) => m.retryCount < DEATH_NOTE.MAX_RETRY_COUNT,
    );

    if (matchesToRetry.length === 0) {
      this.logger.log(`No failed matches to retry (all exceeded max retries)`);
      return;
    }

    const currentAttempt = (matchesToRetry[0]?.retryCount ?? 0) + 1;
    this.logger.log(
      `Retrying ${matchesToRetry.length} failed matches (attempt ${currentAttempt}/${DEATH_NOTE.MAX_RETRY_COUNT})`,
    );

    for (const failedMatch of matchesToRetry) {
      getCurrentTaskContext()?.checkCancelled();

      try {
        this.logger.log(`Retrying match ${failedMatch.matchId}...`);
        await this.processSingleMatch(
          userId,
          failedMatch.matchId,
          true,
          stages,
        );
        this.logger.log(`Successfully retried match ${failedMatch.matchId}`);
      } catch (error) {
        if (isTaskCancelled(error)) throw error;

        const errorMessage =
          error instanceof Error ? error.message : String(error);
        this.logger.error(
          `Retry failed for match ${failedMatch.matchId}:`,
          error,
        );
        failedMatch.retryCount++;
        failedMatch.error = errorMessage;
      }
    }

    const stillFailed = failedMatches.filter(
      (m) => m.retryCount < DEATH_NOTE.MAX_RETRY_COUNT && m.error,
    );
    if (stillFailed.length > 0) {
      this.logger.warn(
        `${stillFailed.length} matches still failed after retry: ${stillFailed.map((m) => m.matchId).join(', ')}`,
      );
    }
  }

  // ============================================================
  // 私有方法 - 缓存管理
  // ============================================================

  /**
   * 清除用户的死亡笔记缓存
   * @param userId - PUBG 玩家 ID
   * @returns 用户昵称
   */
  private async invalidateDeathNoteCache(userId: string): Promise<string> {
    const user = await this.userService.getUserById(userId);
    await cache.invalidatePattern(`deathnote:${user.name}:`);
    return user.name;
  }

  // ============================================================
  // 私有方法 - 进度管理
  // ============================================================

  /**
   * 更新任务进度
   *
   * @param detail 阶段明细（`解析比赛 120/3917`），只进进程内注册表，不落库
   */
  private async updateProgress(
    taskId: string | undefined,
    progress: number,
    detail?: { phase: string; done?: number; total?: number },
  ): Promise<void> {
    if (!taskId) return;

    try {
      await this.taskService.updateProgress(taskId, progress, detail);
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      this.logger.error(
        `Error updating task progress for ${taskId}: ${errorMessage}`,
      );
    }
  }

  // ============================================================
  // 私有方法 - 辅助工具
  // ============================================================

  /**
   * 完成生成记录
   */
  private async finalizeGeneration(userId: string): Promise<void> {
    try {
      await this.generationService.updateIsGenerated(userId, true);
    } catch (error) {
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `DeathNoteGeneration record for user ${userId} was deleted during processing, skipping final update: ${errorMessage}`,
      );
    }
  }

  /**
   * 计算预估用时
   * @param matchCount 比赛数量
   * @returns 预估用时（毫秒）
   */
  private async calculateEstimatedDuration(
    matchCount: number,
  ): Promise<number> {
    const tasks = await this.taskService.getCompletedDeathNoteTasks();

    if (tasks.length === 0) {
      return 5000 * matchCount;
    }

    let totalDuration = 0;
    let totalMatches = 0;

    for (const task of tasks) {
      if (!task.startedAt || !task.completedAt) continue;

      totalDuration += task.completedAt.getTime() - task.startedAt.getTime();

      const matchInfo = this.parseTaskResult(task.result);
      if (matchInfo?.matchCount) {
        totalMatches += matchInfo.matchCount;
      }
    }

    const avgTimePerMatch =
      totalMatches > 0 ? totalDuration / totalMatches : 5000;
    return avgTimePerMatch * matchCount;
  }

  /**
   * 解析任务结果中的比赛数量
   */
  private parseTaskResult(result: string | null): TaskResultMatchInfo | null {
    if (!result) return null;

    try {
      return JSON.parse(result) as TaskResultMatchInfo;
    } catch {
      return null;
    }
  }
}
