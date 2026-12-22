import { Injectable } from '@nestjs/common';
import { Analyzer } from '../../analyzer.registry';
import { PrismaService } from '../../../prisma/prisma.service';
import { SnipingService } from '../sniping/sniping.service';
import { DualOutputLoggerService } from '../../../common/dual-output-logger.service';
import {
  MatchAnalysisContext,
  MatchAnalyzer,
  PluginMemoryStats,
} from '../../analyzer.interface';

/**
 * 狙击行为分析（原 `MatchService.ingestSnipingForMatch`）。
 *
 * 抽成独立模块的目的：让「每场解析都要做狙击分析」这件事由管线保证，
 * 而不是散落在 4 个调用点各写一遍——之前就因为其中 2 处漏写导致数据缺失。
 */
/**
 * 允许做狙击分析的模式白名单。
 *
 * 用白名单而不是黑名单：新模式（比如以后出个 5v5）默认被排除，
 * 不会因为忘了加进黑名单就悄悄污染数据。
 */
const RANKED_MODE = /^(solo|duo|squad)(-fpp)?$/i;

/**
 * 允许分析的对局类型白名单。
 *
 * gameMode 白名单挡不住人机局：`airoyale` 的 gameMode 就是 squad，
 * `tutorialatoz` 是 solo —— 会被当成正常对局。
 * 实测有 4 场（2 场 AI 大逃杀、2 场训练/教学），其中 AI 局还产生了 13 条证据。
 */
const RANKED_TYPE = /^(official|competitive)$/i;

@Analyzer()
@Injectable()
export class SnipingAnalyzer implements MatchAnalyzer {
  readonly name = 'sniping';
  readonly label = '狙击分析';
  readonly description = '检测对手是否在针对你（同落点 / 跟随 / 击杀）';
  // 用户端有独立 tab：/n/:nickname/sniping
  readonly clientTab = {
    key: 'sniping',
    label: '狙击分析',
    order: 20,
  } as const;
  readonly summary = 'count' as const;
  // 可以定期重算（幂等：先清该 target 的证据再插入）
  readonly schedulable = true;

  /**
   * 这个插件写的表。
   *
   * 顺序按语义排：证据 → 嫌疑人 → 档位变更 → 进度 → 目标 → 其余状态。
   */
  /**
   * 产出是**按死亡笔记用户分片**的：`sniper_suspects` 的唯一键是
   * `(targetId, suspectUserId)`，同一个账号在不同玩家的名单里是两条独立记录、
   * 档位也可能不同。所以管理端那页要能「按用户看」。
   */
  readonly outputScope = 'target' as const;

  readonly tables = [
    'sniper_match_evidence',
    'sniper_suspects',
    'sniper_transitions',
    'sniper_ingested',
    'sniper_targets',
    'sniper_suspect_state',
    'sniper_detector_stats',
    'sniper_ingest_runs',
  ];

  /**
   * 清空全部狙击分析数据。
   *
   * ⚠️ 连 `sniper_targets`（「已处理到哪」的游标）一起删 —— 下次分析
   * 从零开始，3-4 分钟起步。想保留游标就别调这个。
   *
   * `sniper_suspect_state` / `sniper_detector_stats` 是算法内部状态
   * （跨场次的 LLR 累积），删了等价于「忘掉所有历史判断」。
   */
  async purge(): Promise<number> {
    const c = this.prisma.client;
    const rs = await Promise.all([
      c.sniperMatchEvidence.deleteMany({}),
      c.sniperSuspect.deleteMany({}),
      c.sniperTransition.deleteMany({}),
      c.sniperIngested.deleteMany({}),
      c.sniperTarget.deleteMany({}),
      c.sniperSuspectState.deleteMany({}),
      c.sniperDetectorStats.deleteMany({}),
      c.sniperIngestRun.deleteMany({}),
    ]);
    // 表清了，内存缓存也要一起丢：否则旧 serializer/detector/matchCache 仍在
    // 持有已删数据的引用（且 targetId 自增后不会再命中旧 key）
    this.sniping.releaseCaches();
    return rs.reduce((a, b) => a + b.count, 0);
  }
  // 街机模式没有战术含义（地图小、无限复活）—— 和 analyzeForUser() 里的
  // RANKED_MODE 判断保持一致，这里只是让前端能显示「不适用」。
  readonly skipIn = ['arcade'];
  readonly skipReason = '地图小、无限复活，落点与贴近没有战术含义';
  readonly order = 10;
  readonly enabled = true;
  /**
   * 证据来自击杀事件，所以击杀必须跑过。
   *
   * 整条管线跑时 order 已保证先后；只有「指定子集」（`stages:['sniping']`）
   * 时才靠这个字段让 runner 自动把 `kills` 补上。
   */
  readonly requires = ['kills'];
  /**
   * 单场耗时估算（秒）。
   *
   * 实测 449ms（2 个关注玩家，一次扫描 + 两人落库）。取 0.45。
   *
   * 它超过 `PipelineService` 的「贵 stage」阈值（0.2），
   * 所以跑 sniping 时才会做「都分析过了吗」的跳过快筛。
   */
  readonly costPerMatch = 0.45;

  /**
   * 一场比赛跑一次，但**同时产出所有关注玩家的结论**。
   *
   * ## 为什么不用 match_user
   *
   * `match_user` 会让框架对每个关注玩家各调一次 —— 每次都要重扫一遍遥测。
   * 3 个关注玩家 = 30MB × 3；涨到 20 个就是 600MB 的扫描。
   *
   * 而 `extractMatchSignals` 的产出里 `attacks` / `vehicles` 本来就是
   * `Map<accountId, ...>`，天然按人分组 —— 一次提取、多人复用完全等价。
   */
  readonly scope = 'match' as const;

  constructor(
    private readonly prisma: PrismaService,
    private readonly sniping: SnipingService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  /** matchData 有两种形状（原始 data.attributes / 已展开的 attributes），都兼容 */
  private getGameMode(matchData: any): string {
    const raw =
      matchData?.attributes?.gameMode ??
      matchData?.data?.attributes?.gameMode ??
      '';
    return String(raw || '');
  }

  private getMatchType(matchData: any): string {
    const raw =
      matchData?.attributes?.matchType ??
      matchData?.data?.attributes?.matchType ??
      '';
    return String(raw || '');
  }

  /**
   * 一场比赛 × 一个关注玩家。
   *
   * 「关注谁」由框架算（参与本场 + 已生成死亡笔记），这里只做两件事：
   * 1. 确保 target 存在（首次分析时创建，幂等）
   * 2. 把这一场的遥测交给 SnipingService 做累积判定
   *
   * ## 和迁移前的区别
   *
   * 原来 `analyze()` 自己要查 `sniper_targets` + `death_note_generations`
   * + 从 matchData 里捞 participants —— 三段查询加一次内存比对。
   * 每个想「按玩家拆」的插件都得重写一遍，还各自错一次（sniping 就踩过
   * 「查已存在的 target 导致新环境永远空转」）。
   *
   * 现在框架传 `ctx.userId` / `ctx.nickname` 进来。
   */
  /**
   * 一场比赛跑一次：提取一次信号，产出**所有关注玩家**的证据。
   *
   * 关注玩家由框架算好（`ctx.focusUserIds` = 参与本场 + 已生成死亡笔记），
   * 这里不查表 —— 那是全站统一的定义，散在插件里会各写一份、各错一次。
   */
  /**
   * 玩家详情「分析」列：这一场有几条证据、其中几条是重点档。
   *
   * 复用 `evidenceStatsByMatch` —— 玩家详情的筛选器也用同一个方法。
   *
   * `userId → targetId` 的转换在这里做：那是本插件自己的表结构，
   * 不该让调用方知道。
   */
  async summarize(ctx: { userId: string; matchIds: string[] }): Promise<
    Map<
      string,
      {
        count: number;
        alert: number;
        detail: Array<{ label: string; n: number }>;
      }
    >
  > {
    const target = await this.prisma.client.sniperTarget.findUnique({
      where: { userId: ctx.userId },
      select: { id: true },
    });
    if (!target) return new Map();

    const ev = await this.sniping.evidenceStatsByMatch(target.id, ctx.matchIds);
    const out = new Map<
      string,
      {
        count: number;
        alert: number;
        detail: Array<{ label: string; n: number }>;
      }
    >();
    for (const [matchId, a] of ev) {
      out.set(matchId, {
        count: a.n,
        alert: a.alarm,
        detail: [
          { label: '跟随', n: a.follow },
          { label: '同落点', n: a.drop },
          { label: '击杀', n: a.kill },
        ],
      });
    }
    return out;
  }

  // ── 生命周期钩子 ──
  //
  // 框架在跑批 / rebuild / 监控时对**所有插件**调这些，逐个转发给
  // `SnipingService`（那边是真正的实现）。

  /** 批量模式：降低落库频率（每 N 场一次） */
  setBatchMode(on: boolean): void {
    this.sniping.setBatchMode(on);
  }

  /** 冲刷档位状态缓存到库 */
  async flushState(): Promise<void> {
    await this.sniping.flushAllStates();
  }

  /**
   * 释放检测器 + rangeCache + matchView 缓存（matchCache / alarmCache）。
   *
   * detector 是无状态的（suspect 明细逐场写 DB），清掉不影响正确性 ——
   * 但不释放的话，1100 场能把 RSS 顶到 2.3GB（实测）。
   * 原来这里只清前两个，matchCache（上限 32MB）和 alarmCache 一直留着。
   */
  releaseResources(): void {
    this.sniping.releaseCaches();
  }

  /**
   * 内存占用（管理端 /api-monitor 用）。
   *
   * 原来只报 rangeCache，于是 `/api/memory` 的 `plugins.sniping` 常年 0，
   * 把 detector / matchCache / alarmCache 全遮住了。`entries`/`mb` 是汇总值
   * （兼容旧读法），细项放 `detail`。
   */
  memoryStats(): PluginMemoryStats {
    const s = this.sniping.memoryStats();
    const entries =
      s.rangeCacheEntries +
      s.matchCacheEntries +
      s.alarmCacheEntries +
      s.detectors;
    const mb =
      Math.round((s.rangeCacheMB + s.matchCacheMB + s.alarmCacheMB) * 10) / 10;
    return {
      entries,
      mb,
      detail: {
        detectors: s.detectors,
        detectorsCap: s.detectorsCap,
        detectorIdleMs: s.detectorIdleMs,
        rangeCacheEntries: s.rangeCacheEntries,
        rangeCacheMB: s.rangeCacheMB,
        rangeCacheCap: s.rangeCacheCap,
        rangeCacheIdleMs: s.rangeCacheIdleMs,
        matchCacheEntries: s.matchCacheEntries,
        matchCacheMB: s.matchCacheMB,
        matchCacheCap: s.matchCacheCap,
        alarmCacheEntries: s.alarmCacheEntries,
        alarmCacheMB: s.alarmCacheMB,
      },
    };
  }

  /**
   * rebuild 时重置。
   *
   * ```
   * { all: true }      清所有 target 的 evidence + suspects
   * { targetId: 123 }  只清一个，保留 transitions（那是给人看的时间线）
   * ```
   */
  async resetState(opts: {
    all?: boolean;
    targetId?: number;
  }): Promise<{ evidence?: number; suspects?: number }> {
    this.sniping.clearRangeCache();

    if (opts.all) {
      const r = await this.sniping.resetAllTargets();
      return { evidence: r.evidence, suspects: r.suspects };
    }

    if (opts.targetId != null) {
      // 行数要在清之前数 —— resetTargetState() 返回 void
      const [evidence, suspects] = await Promise.all([
        this.prisma.client.sniperMatchEvidence.count({
          where: { suspect: { targetId: opts.targetId } },
        }),
        this.prisma.client.sniperSuspect.count({
          where: { targetId: opts.targetId },
        }),
      ]);
      await this.sniping.resetTargetState(opts.targetId, {
        keepTransitions: true,
      });
      return { evidence, suspects };
    }

    return {};
  }

  async analyze(ctx: MatchAnalysisContext): Promise<void> {
    // 只对常规战术竞技做狙击分析。
    // 街机（tdm / sdm / war / zulu 等）地图小、复活无限、落点和贴近都没有
    // 战术含义，混进来会污染嫌疑人的长期行为统计。
    // 注意：比赛数据下载、击杀事件解析**仍然包含**街机模式，只有这个模块跳过。
    // 上游 kills 已经解析完了，直接从 deps 拿条数 —— 这是管线内数据流的最小用法。
    //
    // 一场 0 击杀的比赛（全队掉线 / 压根没打）没有狙击分析的意义，
    // 早退比跑完 449ms 再发现没数据划算。
    const killCount = ctx.deps.kills?.killCount;
    // 有 requires: ['kills'] 时框架不会让这里走到 undefined ——
    // 除非 kills 自己失败了（那 sniping 会被 dependency-failed 跳过）。
    // 兜一层是给「抄这段但没加 requires」的人一个明确错误，而不是静默跑空。
    if (killCount === undefined) {
      this.logger.warn(
        `[狙击] 拿不到上游 kills 的产出，跳过 @ ${ctx.matchId.slice(0, 8)}`,
      );
      return;
    }
    if (killCount === 0) {
      this.logger.log(
        `[狙击] 跳过：这场没有击杀事件 @ ${ctx.matchId.slice(0, 8)}`,
      );
      return;
    }

    const mode = this.getGameMode(ctx.matchData);
    const type = this.getMatchType(ctx.matchData);
    // matchType 缺失时放行（老数据 / API 未返回），只在明确是特殊类型时跳过
    const typeOk = !type || RANKED_TYPE.test(type);
    if (!RANKED_MODE.test(mode) || !typeOk) {
      this.logger.log(
        `[狙击] 跳过非战术竞技 mode=${mode || '?'} type=${type || '?'} @ ${ctx.matchId.slice(0, 8)}`,
      );
      return;
    }

    const targets = ctx.focusUserIds ?? [];
    if (!targets.length) {
      // 本场没有已生成死亡笔记的参与者（新环境 / 全是路人）
      return;
    }

    let results;
    try {
      results = await this.sniping.ingestMatchMulti({
        matchId: ctx.matchId,
        telemetryEvents: ctx.telemetryEvents,
        playedAt: ctx.playedAt,
        // 零假设按 对局类型 × solo/team 分组（ALGO-p0-v3）
        matchType: type,
        gameMode: mode,
        targets,
      });
    } catch (e) {
      // 把「哪一场 / 几个 target / 完整错误」打出来。
      // Prisma 的 raw query 参数错误只给 Code/Message = N/A，
      // 不在这层补上下文就完全无法定位。
      this.logger.error(
        `[狙击] ingest 失败 match=${ctx.matchId.slice(0, 8)} targets=${targets.length} ` +
          `events=${ctx.telemetryEvents?.length ?? 0} :: ${(e as Error)?.message} ` +
          `|| stack=${((e as Error)?.stack ?? '').split('\n').slice(1, 3).join(' | ')}`,
      );
      throw e;
    }

    // 档位变化（每个 target 各自的 transitions）
    for (const [, r] of results) {
      if (!r.transitions.length) continue;
      this.logger.log(
        `[狙击] 分析后档位变化：` +
          r.transitions
            .map(
              (x) => `${x.nickname} ${x.from}→${x.to}(LLR ${x.llr.toFixed(1)})`,
            )
            .join('，'),
      );
    }
  }
}
