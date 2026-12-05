import { Injectable } from '@nestjs/common';
import { Analyzer } from '../../analyzer.registry';
import { KillEventQueryService } from './kill-event-query.service';
import { KillEventWriterService } from './kill-event-writer.service';
import { PrismaService } from '../../../prisma/prisma.service';
import { MatchAnalysisContext, MatchAnalyzer } from '../../analyzer.interface';

/**
 * 遥测 → `kill_events` 表。
 *
 * ## 为什么它是管线里的一个 stage 而不是硬编码
 *
 * 击杀解析是**所有下游分析的基础**（狙击证据来自击杀、未来的弹道/组队
 * 分析也依赖它）。原来它硬编码在 `finalizeMatchProcessing` 的第一行 ——
 * 意味着：
 *
 * · 无法单独跳过（想只重算分析时，只能连击杀一起重算）
 * · 无法单独运行（想只重算击杀时，得写一个专门的入口）
 * · 新增 stage 时，没人知道「击杀是不是已经跑过了」
 *
 * 变成 stage 之后它和其他分析器一视同仁：`order = 1` 排在最前，
 * 下游用 `requires: ['kills']` 声明依赖。
 *
 * ## keepTelemetry: true
 *
 * 后面还有 stage 要读遥测，所以这里**不能清空**。
 * 清空由 `finalizeMatchProcessing` 在所有 stage 跑完后统一做。
 */
/**
 * 声明这个插件给下游提供什么。
 *
 * `declare module` 是 TS 的声明合并 —— 任何插件写 `ctx.deps.kills` 都会有类型，
 * 不需要手动 `as`，拼错名字 TS 直接报。
 */
declare module '../../analyzer.interface' {
  interface AnalyzerOutputs {
    /**
     * 这场解析出多少条击杀事件（去重后）。
     *
     * `killCount` 是**全场**击杀数（不是「和我有关的」）—— `sniping` 用它
     * 判断「这场到底有没有人死」做早退，语义必须是整场。
     * `storedKillCount` 才是真正落库的条数。
     */
    kills: { killCount: number; storedKillCount: number };
  }
}

@Analyzer()
@Injectable()
export class KillEventAnalyzer implements MatchAnalyzer {
  readonly name = 'kills';
  readonly label = '击杀事件';
  readonly description =
    '解析击杀/死亡事件 —— 死亡笔记的明细来源，也是所有分析的基础';
  readonly summary = 'count' as const;
  // 可以单独重跑（比如「只重算击杀事件」）—— 幂等，同一场跑两次结果一样
  readonly schedulable = true;
  /** 必须最先 —— 后面所有分析都依赖击杀事件 */
  /**
   * 核心插件，**不可关闭**。
   *
   * 所有分析都以击杀事件为基础（`sniping` 的 `requires: ['kills']`）——
   * 关掉它不会「少一个功能」，而是整条分析链静默瘫掉：
   *
   * ```
   * kills 关 → outputs.kills 不存在
   *          → sniping 被 dependency-failed 跳过
   *          → 所有依赖击杀的分析全部消失
   * ```
   *
   * 和死亡笔记的 `core: true` 同一个语义：可以改、可以重跑，
   * 但「关掉整个能力」这件事没有意义 —— 用户会说「我的死亡笔记怎么不动了」。
   */
  readonly core = true;

  readonly order = 1;
  readonly needsTelemetry = true;
  /**
   * 单场耗时估算（秒）。
   *
   * 实测 51~154ms（取决于该场死亡事件数）。取 0.1 做保守估计 ——
   * 它被 `preview` 累加估时，也决定「要不要做跳过快筛」（见
   * `PipelineService.canFastSkip`）：0.1 < 阈值 0.2，所以只跑 kills
   * 时不做快筛（快筛会让击杀漏更新）。
   */
  readonly costPerMatch = 0.1;

  /**
   * 只写这一张表。
   *
   * 表名没有 `@@map`，SQLite 里就是 `KillEvent`（带引号，大小写敏感）。
   */
  /**
   * 产出也能**按用户看**：`kill_events` 有 `killer_id` / `victim_id`，
   * 「这个玩家杀过谁、被谁杀、涉及多少场」就是一次 group by。
   * 所以插件页给他一个「按用户查看」的切换器（不跳页，就地切换）。
   */
  readonly outputScope = 'target' as const;

  /**
   * ⚠️ 这里必须是 **SQL 表名**（契约要求），不是 Prisma model 名。
   * 原来写的是 `KillEvent` —— 按名字去查表会 404（实际表是 `kill_events`），
   * 插件总览那一页就显示成「表不存在」。
   */
  readonly tables = ['kill_events'];

  constructor(
    private readonly writer: KillEventWriterService,
    private readonly prisma: PrismaService,
    /** 自己的对外查询口 —— summarize() 复用它，不另写 SQL */
    private readonly killQuery: KillEventQueryService,
  ) {}

  /**
   * 清空击杀事件。
   *
   * ⚠️ 删完这些数据，`user_matches.analyzedAt` 不会自动重置 ——
   * 「已解析」的标记还在，只是明细没了。要重建就再跑一次管线。
   */
  async purge(): Promise<number> {
    const r = await this.prisma.client.killEvent.deleteMany({});
    return r.count;
  }

  /**
   * 玩家详情「分析」列：这一场产生了多少条击杀事件（击杀 + 死亡）。
   *
   * 复用 `myKillDeathByMatch` —— 那个方法比赛列表也在用，两边口径必须一致。
   */
  async summarize(ctx: {
    userId: string;
    matchIds: string[];
  }): Promise<Map<string, { count: number }>> {
    const byMatch = await this.killQuery.myKillDeathByMatch(
      ctx.userId,
      ctx.matchIds,
    );
    const out = new Map<string, { count: number }>();
    for (const [matchId, { kills, deaths }] of byMatch) {
      out.set(matchId, { count: kills + deaths });
    }
    return out;
  }

  async analyze(
    ctx: MatchAnalysisContext,
  ): Promise<{ killCount: number; storedKillCount: number }> {
    const targets = await this.resolveTargetIds(ctx.matchId);

    const r = await this.writer.parseAndSaveKillEvents(
      ctx.matchId,
      ctx.telemetryEvents,
      { keepTelemetry: true, targetIds: targets },
    );

    // 日志由 writer 打（它知道 total/stored 和去重数），这里不重复

    // 返回值进 ctx.deps.kills —— 后面的插件不用重复解析击杀
    return { killCount: r.total, storedKillCount: r.stored };
  }

  /**
   * 本场「我们追踪的玩家」。
   *
   * 判据是 `user_matches` 有行 —— **不是** `focusUserIds`
   * （那个口径是「参与本场 + 已生成笔记」，带 `isGenerated=1` 条件）。
   *
   * 为什么不能用 focusUserIds：新玩家第一次入库时 `isGenerated` 还是 0，
   * 用它算出空集 → 这场一条都不存 → 等笔记生成完再跑，场次已经「已同步」
   * 被跳过 → 他的击杀永远补不回来。
   * 而 `user_matches` 在分析之前就写好了（见 `finalizeMatchProcessing`）。
   */
  private async resolveTargetIds(matchId: string): Promise<Set<string>> {
    const rows = await this.prisma.client.userMatch.findMany({
      where: { matchId },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  }
}
