import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import {
  createBatchMemoryCleanup,
  readHeavyTelemetryEvents,
  readTelemetryCleanupEvery,
} from '../analysis/batch-memory-cleanup';
import { TaskRunner } from '../task/task-runner.service';
import { TaskService } from '../task/task.service';
import { ExecutableTask, getCurrentTaskContext } from '../task/task.decorator';
import { MatchIngestService } from './match-ingest.service';
import { StagePrefService } from '../analysis/stage-pref.service';

/**
 * 管线任务的范围。三选一，决定了「跑哪些场次」。
 */
export type PipelineScope = 'all' | 'user' | 'match';

/**
 * 重跑档位。
 *
 * | 值 | 清什么 | 用途 |
 * |---|---|---|
 * | `none` | 不清 | 增量解析（已分析过的会被跳过） |
 * | `all` | 证据 / 嫌疑人 / 状态 / ingested / 档位变更历史 | **重跑**：全部从零重算 |
 *
 * 历史参数里的 `'analysis'`（只清证据/嫌疑人、保留档位历史）已并入 `'all'`：
 * 不再保留旧算法档位变更历史；为兼容旧客户端仍接受该别名，但按 `'all'` 执行。
 */
export type PipelineRebuild = 'none' | 'all';

/** 兼容旧参数值：`analysis` 一律按 `all` 处理 */
export function normalizePipelineRebuild(
  value?: string | null,
): PipelineRebuild {
  return value === 'all' || value === 'analysis' ? 'all' : 'none';
}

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
  /** 默认 'none'；'analysis' 为旧别名，执行时等同 'all' */
  rebuild?: PipelineRebuild | 'analysis';
  /**
   * 来源插件名（仅用于任务展示：单个插件重跑时告诉任务列表「是谁触发的」）。
   * 不参与执行选择；`stages` 已经包含该插件（及自动补齐的依赖）。
   */
  plugin?: string;
}
/**
 * 一次管线执行的**影响预览**（`POST /tasks/pipeline/preview` 的响应）。
 *
 * 用途：`rebuild` 不可逆，前端确认框得能说清「要清掉多少」。
 */
export interface PipelinePreview {
  scope: PipelineScope;
  rebuild: PipelineRebuild;
  stages: string[] | null;
  skip: string[] | null;
  /** 会被波及的 target（rebuild=none 时为空） */
  targets: Array<{ id: number; nickname: string }>;
  /** 本次要处理的场次数 */
  matchCount: number;
  /** 将被清空的行数 */
  willClear: { suspects: number; evidence: number; transitions: number };
  /** 会被保留的行数（analysis 档的 transitions） */
  willKeep: { transitions: number };
  /** 粗估耗时（秒），按各 stage 的 `costPerMatch` 累加 */
  estimatedSeconds: number;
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
/** 没声明 `costPerMatch` 的插件按这个算（中等成本） */
const DEFAULT_STAGE_COST = 0.2;

/**
 * 单场耗时超过这个值就算「贵 stage」，值得做跳过快筛。
 *
 * 0.2 秒：kills(0.1) 不算、sniping(0.45) 算。
 */
const COSTLY_STAGE_SECONDS = 0.2;

/**
 * 管线批量内存清理间隔（条 / 场）：默认 5，可用 `PIPELINE_CLEANUP_EVERY` 调（1-20）。
 * 单场事件数 ≥ `HEAVY_TELEMETRY_EVENTS`（默认 60000）时处理完立即清一次，不等批量边界。
 */
// 见 src/analysis/batch-memory-cleanup.ts 的 readTelemetryCleanupEvery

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
    // 「这个玩家启用了哪些插件」—— 没显式传 stages 时按它决定
    private readonly stagePref: StagePrefService,
  ) {}

  /**
   * 这次执行**真正**要跑的 stage，以及跑完算不算「完整分析」。
   *
   * ## 两条路径
   *
   * - **显式传了 `stages`**（管理端点「只跑击杀」之类）→ 原样用，
   *   并且**不标记已解析** —— 那确实不是一次完整分析。
   * - **没传** → 按作用域解析：`scope: 'user'` 用那个玩家关掉插件后的集合，
   *   其余用全局默认。这时对**那个玩家**来说就是完整执行，所以标记已解析。
   *
   * 不解析会出现：玩家关掉了 sniping，但每小时的任务还在跑它 ——
   * 白烧 CPU，而且 `analyzedAt` 也不准。
   */
  /**
   * 一个 stage 的单场耗时估算（秒）。
   *
   * 用插件声明的 `costPerMatch`；没声明的用 `DEFAULT_STAGE_COST`。
   *
   * 默认值取 0.2 —— 比 kills（0.1）大、比 sniping（0.45）小。这样
   * 「新插件忘了声明」会被当成中等成本：快筛偏保守（多做一次检查），
   * 但不会因为「默认 0」导致该快筛的不快筛（3800 场 × 430ms 解压）。
   */
  private stageCost(name: string): number {
    const meta = this.stagePref.all().find((s) => s.name === name);
    return meta?.costPerMatch ?? DEFAULT_STAGE_COST;
  }

  private async resolveStages(params: PipelineParams): Promise<{
    stages: string[];
    markAnalyzed: boolean;
  }> {
    if (params.stages?.length) {
      // 显式选择的插件要补齐依赖闭包（sniping → kills），按管线 order 排好；
      // runner 内部还会再补一次，两处用同一份声明，保证结果/日志/任务详情一致。
      return {
        stages: this.stagePref.resolveStageClosure(params.stages),
        markAnalyzed: false,
      };
    }

    const userId = await this.resolveOwnerUserId(params);
    // 用 defaultPipelineStages：排除 autoRun: false 的插件。
    // 直接用 resolveFor 的话，那些插件会被当成「显式指定」放行。
    const stages = await this.stagePref.defaultPipelineStages(userId);
    // 有 skip 说明用户只要了一部分，不算完整执行
    return { stages, markAnalyzed: !params.skip?.length };
  }

  /** `scope: 'user'` 时，这个 target 对应的 userId（查插件开关用） */
  private async resolveOwnerUserId(
    params: PipelineParams,
  ): Promise<string | undefined> {
    if (params.scope !== 'user') return undefined;
    if (!params.targetId && !params.nickname) return undefined;

    const t = await this.prisma.client.sniperTarget
      .findFirst({
        where: params.targetId
          ? { id: params.targetId }
          : { nickname: params.nickname! },
        select: { userId: true },
      })
      .catch(() => null);
    return t?.userId ?? undefined;
  }

  /** 当前注册了哪些 stage（供前端渲染多选框） */
  stages(): Array<{
    name: string;
    label: string;
    description?: string;
    order: number;
    enabled: boolean;
    requires?: string[];
    summary: 'count' | 'flag' | 'none';
    skipIn?: string[];
    skipReason?: string;
    clientTab?: { key: string; label: string; order?: number };
    schedulable: boolean;
    /** 是否自动进入每场管线 */
    autoRun: boolean;
    costPerMatch?: number;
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

    if (
      params.rebuild != null &&
      !['none', 'analysis', 'all'].includes(String(params.rebuild))
    ) {
      throw new BadRequestException('rebuild 只能是 none / all');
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

    // 显式传入的插件名必须存在（旧名 roster 由 normalize 兼容）；
    // 否则 runner 会静默忽略未知名字，跑出「成功但什么都没做」的假象。
    if (params.stages?.length) {
      const { unknown } = this.stagePref.normalizeRequestedStages(
        params.stages,
      );
      if (unknown.length) {
        throw new BadRequestException(`未知的插件：${unknown.join(' / ')}`);
      }
    }
    if (params.skip?.length) {
      const { unknown } = this.stagePref.normalizeRequestedStages(params.skip);
      if (unknown.length) {
        throw new BadRequestException(`未知的插件：${unknown.join(' / ')}`);
      }
    }
    if (params.plugin) {
      const { unknown } = this.stagePref.normalizeRequestedStages([
        params.plugin,
      ]);
      if (unknown.length) {
        throw new BadRequestException(`未知的插件：${unknown.join(' / ')}`);
      }
    }
  }

  /**
   * 解析「重建会影响哪些 target」。
   *
   * `rebuildAnalysis` 和 `preview` 必须用**同一套**解析逻辑，否则会出现
   * 「预览说影响 1 个 target，实际清了 3 个」这种最坏的组合。
   *
   * ## 历史坑（和 scope=match 那个是同一类）
   *
   * 原来 `rebuildAnalysis` 只判断 `params.targetId`：
   *
   * ```ts
   * params.scope === 'user' && params.targetId
   *   ? findMany({ where: { id: params.targetId } })
   *   : findMany()        // ← {scope:'user', nickname} 走这里
   * ```
   *
   * 而 `validate` 是允许用 `nickname` 的 —— 玩家详情页的「重算全部对局」
   * 传的正是 `{scope:'user', nickname, rebuild:'analysis'}`。
   * 也就是说：**从玩家页点一下「重算」，会清掉全部 target 的分析结果，
   * 然后只重跑那一个玩家的场次。** 另外两个 target 直接空掉。
   */
  private async resolveTargetsForRebuild(
    params: PipelineParams,
  ): Promise<Array<{ id: number; nickname: string }>> {
    const select = { id: true, nickname: true } as const;

    if (params.scope === 'all') {
      return this.prisma.client.sniperTarget.findMany({ select });
    }

    // scope === 'user'：targetId 或 nickname 二选一（validate 已保证）
    // scope === 'match' 走不到这里 —— validate 拒绝带 rebuild 的单场请求。
    const where = Number.isFinite(params.targetId)
      ? { id: params.targetId }
      : { nickname: params.nickname!.trim() };
    return this.prisma.client.sniperTarget.findMany({ where, select });
  }

  /**
   * 预览一次管线执行的影响范围（不写库、不建任务）。
   *
   * 存在理由：`rebuild` 是**不可逆**操作，而前端确认框原来只有一句
   * 「该模式会先清空已有分析结果」—— 清多少、剩多少，用户完全不知道。
   *
   * 实测代价：一次误操作把 139,015 条证据清成 307 条，事后跑了 40 分钟才恢复。
   */
  async preview(params: PipelineParams): Promise<PipelinePreview> {
    // 复用 validate：参数不合法时直接 400/404，不用重复写一遍判断
    await this.validate(params);

    const rebuild: PipelineRebuild = normalizePipelineRebuild(params.rebuild);
    // 本次实际要跑哪些 stage —— 和 run() 用同一套解析，
    // 避免「preview 说跑 2 个、实际跑 3 个」这种不一致
    const { stages: previewStages } = await this.resolveStages(params);
    // rebuild 只清「本次参与重跑的插件」中实现了 resetState 的数据；
    // 目前只有 sniping 会清证据/嫌疑人，因此没选 sniping 时不应吓唬用户「会清空」。
    const clearsSniping = previewStages.includes('sniping');
    const clearsAny = rebuild !== 'none' && clearsSniping;
    const targets = clearsAny
      ? await this.resolveTargetsForRebuild(params)
      : [];
    const targetIds = targets.map((t) => t.id);

    let suspects = 0;
    let evidence = 0;
    let transitions = 0;
    if (targetIds.length) {
      // qs-allow: sniper targets，量级小
      const inTargets = { in: targetIds };
      [suspects, evidence, transitions] = await Promise.all([
        this.prisma.client.sniperSuspect.count({
          where: { targetId: inTargets },
        }),
        this.prisma.client.sniperMatchEvidence.count({
          where: { suspect: { targetId: inTargets } },
        }),
        this.prisma.client.sniperTransition.count({
          where: { targetId: inTargets },
        }),
      ]);
    }

    const matchCount = (await this.resolveMatches(params)).length;
    const perMatchSeconds = previewStages.reduce(
      (sum, n) => sum + this.stageCost(n),
      0,
    );

    return {
      scope: params.scope,
      rebuild,
      stages: previewStages,
      skip: params.skip ?? null,
      targets,
      matchCount,
      willClear: {
        suspects,
        evidence,
        // 统一重跑：档位变更历史也一起清（不再保留旧算法档位）
        transitions: rebuild === 'all' ? transitions : 0,
      },
      willKeep: {
        transitions: 0,
      },
      // 按本次实际要跑的 stage 累加（每个插件的 costPerMatch）
      estimatedSeconds: Math.round(matchCount * perMatchSeconds),
    };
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
    skippedMatches: number;
    failedMatches: number;
  }> {
    const taskId = getCurrentTaskContext()?.taskId ?? 'no-task';
    const rebuild = normalizePipelineRebuild(params.rebuild);
    const { stages: effectiveStages, markAnalyzed } =
      await this.resolveStages(params);

    // 把参数落到 Task.params —— 任务详情页能看到「这次到底跑了什么」
    // 同时写上解析依赖后的 effectiveStages（如 sniping → kills + sniping），
    // 任务列表/详情就能显示实际要跑的插件，而不只是用户点名的那一个。
    if (taskId !== 'no-task') {
      await this.prisma.client.task
        .update({
          where: { id: taskId },
          data: {
            params: JSON.stringify({
              ...params,
              rebuild,
              effectiveStages,
            }),
          },
        })
        .catch(() => undefined);
    }

    const matchIds = await this.resolveMatches(params);
    if (!matchIds.length) {
      return {
        success: true,
        message: '没有匹配的场次',
        scope: params.scope,
        stages: effectiveStages,
        totalMatches: 0,
        processedMatches: 0,
        skippedMatches: 0,
        failedMatches: 0,
      };
    }

    if (rebuild !== 'none') {
      const cleared = await this.rebuildAnalysis(params, effectiveStages);
      this.logger.log(
        `[管线] 重跑（清空旧结果，含档位历史）：清空 ${cleared.evidence} 条证据 / ${cleared.suspects} 个嫌疑人`,
      );
    }

    this.logger.log(
      `[管线] scope=${params.scope} 共 ${matchIds.length} 场，` +
        `阶段=${effectiveStages.join(',') || '全部'}`,
    );

    await this.taskRunner.enqueue(
      taskId,
      matchIds.map((matchId) => ({ key: matchId })),
    );

    return this.drainQueue(taskId, params, {
      totalMatches: matchIds.length,
      effectiveStages,
      markAnalyzed,
    });
  }

  /**
   * 这场是不是**所有相关 target 都分析过了**？
   *
   * ## 为什么要有这个方法
   *
   * 原来的判断藏在 `finalizeMatchProcessing` → `analyzeMatch` → `ingestMatch`
   * 深处，而 `drain` 的第一行就已经把遥测读完了：
   *
   * ```ts
   * const data = await this.ingest.getMatchOriginalData(item.key);  // 595ms
   * if (data.telemetryEvents?.length) {
   *   await this.ingest.finalizeMatchProcessing(...);  // 这里面才检查 ingested
   * }
   * ```
   *
   * 结果「跳过」一场仍然要付完整的读取 + gunzip + JSON.parse 成本 ——
   * 实测 0.43 秒/场，1595 场浪费 11 分钟。
   *
   * 现在提前查一次（两个索引子查询，<1ms），命中就直接返回。
   *
   * ## 判据
   *
   * 「这场涉及的 target 数」== 「sniper_ingested 里这场的记录数」。
   *
   * 用 `user_matches JOIN sniper_targets` 数出**应该有**几个 target 分析过
   * （只算真正参与这场比赛的 target），再和实际记录数比。
   * 不能简单地用「有没有记录」—— 一场可能只有 1 个 target 参与。
   */
  private async isFullyIngested(matchId: string): Promise<boolean> {
    const rows = await this.prisma.client.$queryRawUnsafe<
      Array<{ should: bigint | number; done: bigint | number }>
    >(
      `SELECT
         (SELECT COUNT(DISTINCT um.user_id)
            FROM user_matches um
            JOIN sniper_targets st ON st.user_id = um.user_id
           WHERE um.match_id = ?) AS should,
         (SELECT COUNT(*) FROM sniper_ingested WHERE match_id = ?) AS done`,
      matchId,
      matchId,
    );
    const should = Number(rows[0]?.should ?? 0);
    const done = Number(rows[0]?.done ?? 0);
    return should > 0 && done >= should;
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

  /**
   * 消费工作项队列，返回汇总。
   *
   * 从 `run()` 里抽出来是为了**续跑**：`continueTask()` 不重新入队、不重新清空，
   * 直接对「已存在的 pending 行」跑同一套循环 —— 两处必须完全一致，否则
   * 「正常跑」和「续跑」的统计口径会不一样。
   */
  private async drainQueue(
    taskId: string,
    params: PipelineParams,
    ctx: {
      totalMatches: number;
      effectiveStages: string[];
      markAnalyzed: boolean;
    },
  ): Promise<{
    success: boolean;
    /** 机器可读结果码（前端按语言拼显示文案） */
    code?: string;
    params?: Record<string, string | number>;
    message: string;
    scope: PipelineScope;
    stages: string[];
    totalMatches: number;
    processedMatches: number;
    skippedMatches: number;
    failedMatches: number;
  }> {
    let processed = 0;
    let failed = 0;
    let skipped = 0;

    /**
     * 批量内存清理：每 20 条工作项一次 `flush → release → forceGc → 采样日志`，
     * 结束时（含异常/取消）在 finally 里再做一次兜底。
     *
     * 以前这里的注释写「每 50 场」，实际是 `% 20`，而且采样在 `forceGc()` **之前**
     * —— 日志写「GC 后」但打印的是 GC 前的数。现在统一在 helper 里做。
     */
    const cleanup = createBatchMemoryCleanup(this.analysisRunner, this.logger, {
      every: readTelemetryCleanupEvery(),
      label: '管线',
    });
    const heavyTelemetryEvents = readHeavyTelemetryEvents();
    // 本次阶段是否真的需要遥测：只跑 map_deaths 等 needsTelemetry=false
    // 的插件时跳过 30MB 遥测解压，直接读元数据 + 2D 回放。
    const needTelemetry = this.analysisRunner.needsTelemetryFor(
      ctx.effectiveStages,
    );

    // 只有「跑分析 + 不重建」时才值得做跳过快筛。
    // rebuild 会清空 sniper_ingested，查询自然不命中，不需要特判。
    // 只有真会跑 sniping 才需要「都分析过了吗」的快筛 ——
    // 只跑 kills 时跳过反而会让击杀不更新。
    //
    // 「贵」由插件声明的 `costPerMatch` 判断：
    //   kills 0.1s < 0.2 → 不快筛（快筛会让击杀漏更新）
    //   sniping 0.45s ≥ 0.2 → 快筛（跳过已分析过的场次，省 430ms/场解压）
    const canFastSkip =
      (params.rebuild ?? 'none') === 'none' &&
      ctx.effectiveStages.some(
        (n) => this.stageCost(n) >= COSTLY_STAGE_SECONDS,
      );

    let lastClean = -1;
    try {
      await this.taskRunner.drain(
        taskId,
        async (item) => {
          try {
            // ⚡ 先做一次廉价检查（<1ms），命中就**不读遥测**。
            // 不做这一步的话，跳过一场仍要解压 30MB（实测 430ms）。
            if (canFastSkip && (await this.isFullyIngested(item.key))) {
              skipped++;
              return { status: 'skipped' as const };
            }

            const data = await this.ingest.getMatchOriginalData(item.key, {
              withTelemetry: needTelemetry,
            });
            // finalize 的 finally 会把 telemetryEvents.length 置 0，必须在之前取
            const eventCount = data?.telemetryEvents?.length ?? 0;
            // 需要遥测时保持原逻辑（没有遥测就跳过）；不需要遥测时即使遥测为空
            // 也要跑 finalize，让 needsTelemetry=false 的插件能读回放/元数据。
            if (data.telemetryEvents?.length || !needTelemetry) {
              await this.ingest.finalizeMatchProcessing(item.key, data, {
                only: ctx.effectiveStages.length
                  ? ctx.effectiveStages
                  : undefined,
                skip: params.skip,
                markAnalyzed: ctx.markAnalyzed,
              });
            }
            processed++;

            return {
              status: 'done' as const,
              memoryHeavy: eventCount >= heavyTelemetryEvents,
            };
          } catch (e) {
            failed++;
            this.logger.warn(
              `[管线] ${item.key} 失败：${(e as Error)?.message ?? e}`,
            );
            return { status: 'failed' as const };
          }
        },
        {
          // 每 N 条由 TaskRunner 统一回调（不再在这里手写 % 20）。
          // 全是被快筛跳过的场次时不做清理（没分配过遥测，催 GC 只是白花时间）。
          batchBoundary: {
            every: cleanup.every,
            triggerOnHeavy: true,
            onBoundary: (info) => {
              if (processed === lastClean) return;
              lastClean = processed;
              return cleanup.hook({
                processed,
                skipped,
                failed,
                reason: info.reason,
              });
            },
          },
        },
      );
    } finally {
      /**
       * **收尾清理**：循环里只每 20 条清一次，最后不足 20 条的尾巴会丢。
       *
       * 实测踩到：跑 5 场任务，`glossary` 的计数一条没进库（buffered 到内存里就结束了）。
       * 凡是「先攒内存再批量落库」的插件都受影响（狙击的 detector 状态同理），
       * 所以这里统一在 drain 结束后再 flush 一次。
       *
       * 放在 finally 里：失败/取消也要 flush + release + GC（原来只 flush，且不兜底）。
       * 如果最后一条刚好是边界、已经清过，就不再重复做（`lastClean` 记录）。
       */
      if (lastClean !== processed) {
        await cleanup.hook({ processed, skipped, failed });
      }
    }

    return {
      success: failed === 0,
      code: 'pipeline.done',
      params: {
        processed,
        skipped,
        failed,
        total: ctx.totalMatches,
      },
      message:
        `管线完成：处理 ${processed} 场` +
        (skipped ? `，跳过 ${skipped} 场（已分析过）` : '') +
        (failed ? `，失败 ${failed} 场` : ''),
      scope: params.scope,
      stages: ctx.effectiveStages,
      totalMatches: ctx.totalMatches,
      processedMatches: processed,
      skippedMatches: skipped,
      failedMatches: failed,
    };
  }

  /**
   * 续跑：接着消费这个任务**剩下的 pending 工作项**。
   *
   * 典型场景：进程重启把一条全量重建打断 —— `failInterruptedTasks` 把任务标成
   * failed、把 running 项标成 failed，但 pending 全部保留。重新 `run()` 是新建任务
   * （新 id、新队列），几千场要重头扫；这里直接复用原队列，从断点继续。
   *
   * ## 三条硬约束
   *
   * 1. **不重建**：`rebuild: all` 会先清空已有证据 —— 续跑再清一次等于把已经算好的
   *    全扔掉，还会再撞一次几十秒的写锁。所以续跑一律按 `rebuild: 'none'` 跑。
   * 2. **不入队**：`enqueue()` 会 `deleteMany({taskId})`，一进来就把 pending 冲掉。
   * 3. **类型限定**：只有 `pipeline_analyze` 有工作项队列，别的任务没有「断点」可言。
   */
  async continueTask(taskId: string): Promise<{
    success: boolean;
    code?: string;
    params?: Record<string, string | number>;
    message: string;
    scope: PipelineScope;
    stages: string[];
    totalMatches: number;
    processedMatches: number;
    skippedMatches: number;
    failedMatches: number;
  }> {
    const task = await this.prisma.client.task.findUnique({
      where: { id: taskId },
      select: { id: true, type: true, status: true, params: true },
    });
    if (!task) throw new Error('任务不存在');
    if (task.type !== 'pipeline_analyze') {
      throw new Error(`只有管线任务支持续跑（当前类型 ${task.type}）`);
    }
    if (task.status === 'completed') {
      throw new Error('任务已完成，没有可续跑的工作项');
    }
    if (!task.params) {
      throw new Error('任务没有记录参数（可能是旧版本创建），无法续跑');
    }

    const parsed = JSON.parse(task.params) as PipelineParams;
    // 续跑绝不重建、不重新入队
    const params: PipelineParams = { ...parsed, rebuild: 'none' };

    /**
     * 先把「因进程中断而失败」的那一条放回队列。
     *
     * 崩溃那一刻正在跑的工作项会被 `failInterruptedTasks` 标成 failed（错误信息含
     * 「中断」）—— 它其实**没跑完**，续跑时应该重来一次。而真正解析失败的场次
     * （坏文件）错误信息不同，不在此列，避免无限重试。
     */
    const revived = await this.prisma.client.taskItem.updateMany({
      where: {
        taskId,
        status: 'failed',
        OR: [{ error: { contains: '中断' } }, { error: { contains: '进程' } }],
      },
      data: {
        status: 'pending',
        error: null,
        startedAt: null,
        finishedAt: null,
      },
    });
    if (revived.count > 0) {
      this.logger.log(
        `[管线] 续跑前把 ${revived.count} 个中断的工作项放回队列`,
      );
    }

    const stats = await this.taskRunner.stats(taskId);
    if (stats.pending === 0) {
      throw new Error(
        `没有可续跑的工作项（已完成 ${stats.done}、跳过 ${stats.skipped}、失败 ${stats.failed}）`,
      );
    }

    const { stages: effectiveStages, markAnalyzed } =
      await this.resolveStages(params);

    this.logger.log(
      `[管线] 续跑任务 ${taskId}：剩余 ${stats.pending} 场 ` +
        `（已完成 ${stats.done} / 跳过 ${stats.skipped} / 失败 ${stats.failed}，共 ${stats.total}）`,
    );

    /**
     * ⚠️ `summary` 必须**就是**写进 `tasks.result` 的那一份。
     *
     * 之前这里返回的是 `drainQueue()` 的原始结果（`code: 'pipeline.done'`），
     * 而落库的是外面包了一层的 `pipeline.continued` —— 于是接口响应说
     * 「管线完成：处理 44 场」，任务列表（读库）说「续跑完成…」，同一件事两句话。
     */
    let summary:
      | {
          success: boolean;
          code: string;
          params: Record<string, number>;
          message: string;
          scope: PipelineScope;
          stages: string[];
          totalMatches: number;
          processedMatches: number;
          skippedMatches: number;
          failedMatches: number;
        }
      | undefined;

    await this.taskService.executeWithContext(taskId, async () => {
      const out = await this.drainQueue(taskId, params, {
        totalMatches: stats.total,
        effectiveStages,
        markAnalyzed,
      });
      summary = {
        success: out.failedMatches === 0,
        code: 'pipeline.continued',
        params: {
          processed: out.processedMatches,
          skipped: out.skippedMatches,
          failed: out.failedMatches,
          total: out.totalMatches,
        },
        message:
          `续跑完成：本次处理 ${out.processedMatches} 场` +
          `（跳过 ${out.skippedMatches}、失败 ${out.failedMatches}）`,
        scope: out.scope,
        stages: out.stages,
        totalMatches: out.totalMatches,
        processedMatches: out.processedMatches,
        skippedMatches: out.skippedMatches,
        failedMatches: out.failedMatches,
      };
      return summary;
    });

    if (!summary) throw new Error('续跑没有产生结果（执行被中断？）');
    return summary;
  }

  /**
   * 清空分析结果（不动击杀事件）。
   *
   * 统一按「重跑」语义：清掉所选插件在作用域 target 上的全部旧结果
   * （证据 / 嫌疑人 / 算法状态 / ingested / 档位变更历史），不再区分
   * analysis 与 all 两级。目标范围按 scope 解析（all=全部 target，user=该玩家）。
   */
  private async rebuildAnalysis(
    params: PipelineParams,
    stages: string[],
  ): Promise<{ evidence: number; suspects: number }> {
    const targets = await this.resolveTargetsForRebuild(params);

    let evidence = 0;
    let suspects = 0;
    for (const t of targets) {
      // 行数由插件自己数 —— 它的表，它清楚
      const r = await this.analysisRunner.resetAllStates({
        targetId: t.id,
        stages,
      });
      evidence += r.evidence;
      suspects += r.suspects;
    }
    return { evidence, suspects };
  }
}
