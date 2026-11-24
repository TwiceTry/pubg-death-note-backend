import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DeathNoteGenerationService } from '../death-note/generation/record.service';
import { UserMatchService } from './user-match.service';
import { SnipingService } from '../sniping/sniping.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TimeUtil } from '../common/time.util';
import { TaskRunner } from '../task/task-runner.service';
import { TaskService } from '../task/task.service';
import { ExecutableTask } from '../task/task.decorator';
import { MatchPathService } from './match-path.service';
import { MatchQueryService } from './match-query.service';
import { MatchIngestService } from './match-ingest.service';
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
@Injectable()
export class MatchTaskService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly generationService: DeathNoteGenerationService,
    private readonly userMatchService: UserMatchService,
    private readonly sniping: SnipingService,
    private readonly taskService: TaskService,
    private readonly logger: DualOutputLoggerService,
    private readonly time: TimeUtil,
    private readonly taskRunner: TaskRunner,
    private readonly paths: MatchPathService,
    private readonly query: MatchQueryService,
    private readonly ingest: MatchIngestService,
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
    const localMatchIds = this.query.getLocalMatchFiles();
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
    await this.ingest.invalidateDeathNoteCache();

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

      // 分析与击杀的顺序由 finalizeMatchProcessing 保证，调用方不再自己拼
      await this.ingest.finalizeMatchProcessing(matchId, matchData);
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
      await this.reparseMatchesBatch(matchIds);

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
            const data = await this.ingest.getMatchOriginalData(item.key);
            if (data.telemetryEvents?.length) {
              await this.ingest.finalizeMatchProcessing(item.key, data);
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

    this.ingest.releaseSnipingCaches();
    await this.ingest.invalidateDeathNoteCache();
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
    //     const playersMatches = await this.query.getPlayersMatchesBatch(userIds);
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
      await this.reparseMatchesBatch(matchIds);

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
          const data = await this.ingest.getMatchOriginalData(item.key);
          const events = data.telemetryEvents ?? [];

          if (events.length) {
            // 只做一件事：击杀入库。不调 analyzeMatch。
            await this.ingest.parseAndSaveKillEvents(item.key, events, {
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

    await this.ingest.invalidateDeathNoteCache();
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
    const matchData = await this.ingest.getMatchOriginalData(matchId);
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
