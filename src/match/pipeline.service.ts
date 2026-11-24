import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import { TaskRunner } from '../task/task-runner.service';
import { TaskService } from '../task/task.service';
import { ExecutableTask, getCurrentTaskContext } from '../task/task.decorator';
import { MatchIngestService } from './match-ingest.service';
import { SnipingService } from '../sniping/sniping.service';

/**
 * 管线任务的范围。三选一，决定了「跑哪些场次」。
 */
export type PipelineScope = 'all' | 'user' | 'match';

/**
 * 重建档位。
 *
 * | 值 | 清什么 | 用途 |
 * |---|---|---|
 * | `none` | 不清 | 增量重跑（已分析过的会被跳过） |
 * | `analysis` | 证据 / 嫌疑人 / 状态 / ingested | **真重算分析**，保留档位变更历史 |
 * | `all` | 上面 + 档位变更 | 完全从零重建 |
 */
export type PipelineRebuild = 'none' | 'analysis' | 'all';

export interface PipelineParams {
  scope: PipelineScope;
  /**
   * scope=user 时，`targetId` 和 `nickname` 二选一。
   *
   * 前端通常只有 nickname（路由参数），所以两种都支持 ——
   * 让调用方不必为了拿 id 多查一次接口。
   */
  targetId?: number;
  /** scope=user 时与 targetId 二选一 */
  nickname?: string;
  /** scope=match 时必填（可传多个） */
  matchIds?: string[];
  /**
   * 只跑这些 stage（名字见 `GET /pubg/tasks/pipeline/stages`）。
   * 省略 = 全部启用的。
   *
   * 依赖会被**自动补齐**：只传 `['sniping']` 时，runner 会自动加上 `kills`。
   */
  stages?: string[];
  /** 跳过这些。与 stages 互斥，stages 优先 */
  skip?: string[];
  /** 默认 'none' */
  rebuild?: PipelineRebuild;
}

/**
 * 比赛解析管线的**唯一入口**。
 *
 * ## 为什么需要它
 *
 * 原来有 5 个语义相近的接口做同一件事（只是范围和阶段不同）：
 *
 * ```
 * reparse/all          全部场次，但只重算击杀（分析被 ingested 跳过）
 * reparse/user/:id     单个玩家的场次
 * reparse/match/:id    单场
 * rebuild-sniping      全部场次 + 清空重建（连档位历史一起删）
 * kill-events/reparse  只击杀
 * ```
 *
 * 现在收敛成 `scope × stages × rebuild` 三个正交维度。
 *
 * ## 管线本身是插件式的
 *
 * 各阶段由 `AnalysisRunner` 里注册的 `MatchAnalyzer` 提供：
 *
 * ```
 * 1.  kills     KillEventAnalyzer    写 kill_events
 * 10. sniping   SnipingAnalyzer      写 suspects / evidence
 * ```
 *
 * 新增一个分析维度：写一个 `implements MatchAnalyzer` + 在 AnalysisModule 注册，
 * **这个接口和前端都不用改** —— `GET /stages` 会自动多出一项。
 */
@Injectable()
export class PipelineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: DualOutputLoggerService,
    private readonly analysisRunner: AnalysisRunnerService,
    private readonly taskRunner: TaskRunner,
    // @ExecutableTask 运行时要求类上有 taskService（用于取消/进度），
    // 这个契约没有类型表达，tsc 查不出，只有运行时报
    private readonly taskService: TaskService,
    private readonly ingest: MatchIngestService,
    private readonly sniping: SnipingService,
  ) {}

  /** 当前注册了哪些 stage（供前端渲染多选框） */
  stages(): Array<{
    name: string;
    order: number;
    enabled: boolean;
    requires?: string[];
  }> {
    return this.analysisRunner.list();
  }

  /**
   * 同步校验参数（在建任务**之前**跑，所以问题能变成 400/404 而不是「任务失败」）。
   *
   * ## 为什么必须校验
   *
   * 之前 `scope='user'` 但没传 targetId 时，`resolveMatches` 返回空数组，
   * 任务以「处理 0 场」的状态**成功结束** —— 界面显示完成，实际什么都没干。
   * 这类「静默成功」比报错难发现得多。
   */
  async validate(params: PipelineParams): Promise<void> {
    if (!params || typeof params !== 'object') {
      throw new BadRequestException('缺少请求体');
    }

    if (!['all', 'user', 'match'].includes(params.scope)) {
      throw new BadRequestException(
        `scope 必须是 all / user / match，收到「${params.scope}」`,
      );
    }

    if (params.scope === 'user') {
      const hasTargetId = Number.isFinite(params.targetId);
      const hasNickname = !!params.nickname?.trim();
      if (!hasTargetId && !hasNickname) {
        throw new BadRequestException(
          'scope=user 时必须传 targetId 或 nickname',
        );
      }
      const target = hasTargetId
        ? await this.prisma.client.sniperTarget.findUnique({
            where: { id: params.targetId },
            select: { id: true },
          })
        : await this.prisma.client.sniperTarget.findFirst({
            where: { nickname: params.nickname!.trim() },
            select: { id: true },
          });
      if (!target) {
        throw new NotFoundException(
          hasTargetId
            ? `target ${params.targetId} 不存在`
            : `找不到昵称为「${params.nickname}」的分析目标`,
        );
      }
    }

    if (params.scope === 'match') {
      const ids = (params.matchIds ?? []).filter(Boolean);
      if (!ids.length) {
        throw new BadRequestException('scope=match 时必须传 matchIds');
      }
    }

    // 单场重解析**不能**清空重建。
    //
    // `rebuild` 清的是「某个 target 的全局分析状态」（证据 / 嫌疑人 /
    // ingested 集合），和「这一场」没有对应关系 —— 之前 `scope='match'`
    // 会走到 `findMany()` 清掉**全部 target**，然后只重算 1 场，
    // 结果就是「任务显示完成 1/1，实际数据全没了」。
    //
    // 要重算某一场，正确做法是 `stages` 里点明阶段（分析管线会重跑，
    // 幂等 upsert 不会重复写）。
    if (
      params.scope === 'match' &&
      params.rebuild &&
      params.rebuild !== 'none'
    ) {
      throw new BadRequestException(
        'scope=match 不支持 rebuild：单场重解析不该清空全局分析结果。' +
          '要全量重算请用 scope=all（可按 target 用 scope=user）',
      );
    }

    if (params.stages && params.skip) {
      throw new BadRequestException('stages 与 skip 不能同时传');
    }
  }

  /**
   * 建一个管线任务并异步执行。
   *
   * `@ExecutableTask` 负责建 Task 行 + setRunning，方法内部通过
   * `getCurrentTaskContext()` 拿到 taskId，再把参数回写到 `Task.params`
   * （方便事后在任务详情里看到「这次跑了什么」）。
   */
  @ExecutableTask({
    type: 'pipeline_analyze',
    async: true,
    buildResult: (r) => ({
      success: true,
      message: (r as { message?: string })?.message || 'Pipeline finished',
      ...(r as Record<string, unknown>),
    }),
  })
  async run(params: PipelineParams): Promise<{
    success: boolean;
    message: string;
    scope: PipelineScope;
    stages: string[];
    totalMatches: number;
    processedMatches: number;
    failedMatches: number;
  }> {
    const taskId = getCurrentTaskContext()?.taskId ?? 'no-task';
    const rebuild = params.rebuild ?? 'none';

    // 把参数落到 Task.params —— 任务详情页能看到「这次到底跑了什么」
    if (taskId !== 'no-task') {
      await this.prisma.client.task
        .update({
          where: { id: taskId },
          data: { params: JSON.stringify(params) },
        })
        .catch(() => undefined);
    }

    const matchIds = await this.resolveMatches(params);
    if (!matchIds.length) {
      return {
        success: true,
        message: '没有匹配的场次',
        scope: params.scope,
        stages: params.stages ?? [],
        totalMatches: 0,
        processedMatches: 0,
        failedMatches: 0,
      };
    }

    if (rebuild !== 'none') {
      const cleared = await this.rebuildAnalysis(params, rebuild);
      this.logger.log(
        `[管线] 重建(${rebuild})：清空 ${cleared.evidence} 条证据 / ${cleared.suspects} 个嫌疑人`,
      );
    }

    this.logger.log(
      `[管线] scope=${params.scope} 共 ${matchIds.length} 场，` +
        `阶段=${(params.stages ?? ['全部']).join(',')}`,
    );

    await this.taskRunner.enqueue(
      taskId,
      matchIds.map((matchId) => ({ key: matchId })),
    );

    let processed = 0;
    let failed = 0;
    let sinceFlush = 0;

    await this.taskRunner.drain(taskId, async (item) => {
      try {
        const data = await this.ingest.getMatchOriginalData(item.key);
        if (data.telemetryEvents?.length) {
          await this.ingest.finalizeMatchProcessing(item.key, data, {
            only: params.stages,
            skip: params.skip,
          });
        }
        processed++;
        sinceFlush++;

        // 每 200 场落盘一次进度，并释放 detector + 强制 GC。
        //
        // **不加这段内存会一路涨**：实测 1,100 场把 RSS 顶到 2.3GB，
        // 而机器只有 5.9GB（swap 已吃 2GB）。原因是每场的遥测（30MB）
        // 和中间对象把 V8 堆撑大后不会自己缩回来。
        //
        // detector 是无状态的（suspect 明细逐场写 DB），清掉不影响正确性。
        if (sinceFlush % 200 === 0) {
          await this.sniping.flushAllStates().catch(() => undefined);
          this.sniping.releaseDetector();
          this.logger.log(
            `[管线] 已处理 ${processed} 场，释放 detector 并 GC（RSS ${Math.round(
              process.memoryUsage().rss / 1024 / 1024,
            )}MB）`,
          );
        }

        return { status: 'done' as const };
      } catch (e) {
        failed++;
        this.logger.warn(
          `[管线] ${item.key} 失败：${(e as Error)?.message ?? e}`,
        );
        return { status: 'failed' as const };
      }
    });

    return {
      success: failed === 0,
      message: `管线完成：${processed}/${matchIds.length} 场${failed ? `，失败 ${failed}` : ''}`,
      scope: params.scope,
      stages: params.stages ?? [],
      totalMatches: matchIds.length,
      processedMatches: processed,
      failedMatches: failed,
    };
  }

  /**
   * 按 scope 解析出要处理的场次。
   *
   * 场次一律**从数据库取**，不走 PUBG API —— `players/{id}.matches`
   * 只含最近 14 天，用它会让结果悄悄少掉 90%（历史踩过）。
   */
  private async resolveMatches(params: PipelineParams): Promise<string[]> {
    if (params.scope === 'match') {
      return (params.matchIds ?? []).filter(Boolean);
    }

    const where =
      params.scope === 'user' && params.targetId
        ? { user: { sniperTargets: { some: { id: params.targetId } } } }
        : {};

    // user 维度：targetId 或 nickname 都能定位（validate 已经保证至少有一个）
    if (params.scope === 'user') {
      const target = Number.isFinite(params.targetId)
        ? await this.prisma.client.sniperTarget.findUnique({
            where: { id: params.targetId },
            select: { userId: true },
          })
        : await this.prisma.client.sniperTarget.findFirst({
            where: { nickname: params.nickname!.trim() },
            select: { userId: true },
          });
      if (!target) return [];
      const rows = await this.prisma.client.userMatch.findMany({
        where: { userId: target.userId },
        select: { matchId: true, match: { select: { playedAt: true } } },
        distinct: ['matchId'],
      });
      rows.sort(
        (a, b) => a.match.playedAt.getTime() - b.match.playedAt.getTime(),
      );
      return rows.map((r) => r.matchId);
    }

    // scope=all
    const rows = await this.prisma.client.userMatch.findMany({
      where,
      select: { matchId: true, match: { select: { playedAt: true } } },
      distinct: ['matchId'],
    });
    // 分析是累积的，顺序会影响落盘边界 —— 必须按 playedAt 排
    rows.sort(
      (a, b) => a.match.playedAt.getTime() - b.match.playedAt.getTime(),
    );
    return rows.map((r) => r.matchId);
  }

  /** 清空分析结果（不动击杀事件） */
  private async rebuildAnalysis(
    params: PipelineParams,
    level: PipelineRebuild,
  ): Promise<{ evidence: number; suspects: number }> {
    this.sniping.clearRangeCache();

    if (level === 'all') {
      const r = await this.sniping.resetAllTargets();
      return { evidence: r.evidence, suspects: r.suspects };
    }

    // level === 'analysis'：只清与「分析结果」直接相关的，
    // 档位变更历史（transitions）保留 —— 那是给人看的时间线，
    // 重建一次不该把它抹掉。
    const targets =
      params.scope === 'user' && params.targetId
        ? await this.prisma.client.sniperTarget.findMany({
            where: { id: params.targetId },
            select: { id: true },
          })
        : await this.prisma.client.sniperTarget.findMany({
            select: { id: true },
          });

    let evidence = 0;
    let suspects = 0;
    for (const t of targets) {
      const before = await this.prisma.client.sniperMatchEvidence.count({
        where: { suspect: { targetId: t.id } },
      });
      const su = await this.prisma.client.sniperSuspect.count({
        where: { targetId: t.id },
      });
      await this.sniping.resetTargetState(t.id, { keepTransitions: true });
      evidence += before;
      suspects += su;
    }
    return { evidence, suspects };
  }
}
