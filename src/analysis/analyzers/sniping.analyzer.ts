import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { SnipingService } from '../../sniping/sniping.service';
import { DualOutputLoggerService } from '../../common/dual-output-logger.service';
import { MatchAnalysisContext, MatchAnalyzer } from '../analyzer.interface';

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
    return rs.reduce((a, b) => a + b.count, 0);
  }
  // 街机模式没有战术含义（地图小、无限复活）—— 和 analyze() 里的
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
  /** 必须同步：要读遥测，而遥测在主流程结束后就被清空了 */
  readonly mode = 'sync' as const;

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

  async analyze(ctx: MatchAnalysisContext): Promise<void> {
    // 只对常规战术竞技做狙击分析。
    // 街机（tdm / sdm / war / zulu 等）地图小、复活无限、落点和贴近都没有战术含义，
    // 混进来会污染嫌疑人的长期行为统计。
    // 注意：比赛数据下载、击杀事件解析**仍然包含**街机模式，只有这个模块跳过。
    const mode = this.getGameMode(ctx.matchData);
    const type = this.getMatchType(ctx.matchData);
    // matchType 缺失时放行（老数据 / API 未返回），只在明确是特殊类型时跳过
    const typeOk = !type || RANKED_TYPE.test(type);
    if (!RANKED_MODE.test(mode) || !typeOk) {
      this.logger.log(
        `[狙击] 跳过非战术竞技对局 mode=${mode || '?'} type=${type || '?'} @ ${ctx.matchId.slice(0, 8)}`,
      );
      return;
    }

    const participants: Array<{ userId: string; nickname: string }> = [];
    for (const inc of ctx.matchData?.included ?? []) {
      if (inc?.type !== 'participant') continue;
      const pid = inc?.attributes?.stats?.playerId;
      const name = inc?.attributes?.stats?.name;
      if (pid && name) participants.push({ userId: pid, nickname: name });
    }
    if (!participants.length) return;

    // 只有被监控的目标玩家才需要分析（其余人是嫌疑人，跟着目标走）。
    //
    // ⚠️ 这里不能只查已存在的 target——那会形成死锁：
    //   分析需要 target 存在，而 target 只在 ingestMatch 里创建（= 分析内部）。
    //   新环境从来没跑过分析 → sniper_targets 空 → 每场都跳过 → 永远空。
    //   实测：生产环境死亡笔记有 17 场，狙击分析却始终 ready=false。
    //
    // 正确语义：参与本场、且已建立死亡笔记的用户，就是要监控的目标。
    // 缺 target 就地创建（ensureTarget 是幂等的）。
    const participantIds = participants.map((x) => x.userId);
    const nicknameById = new Map(
      participants.map((x) => [x.userId, x.nickname]),
    );

    const existing = await this.prisma.sniperTarget.findMany({
      where: { userId: { in: participantIds } },
      select: { userId: true, nickname: true },
    });
    const known = new Set(existing.map((t) => t.userId));

    const generated = await this.prisma.deathNoteGeneration.findMany({
      where: { userId: { in: participantIds } },
      select: { userId: true },
    });
    for (const g of generated) {
      if (known.has(g.userId)) continue;
      const nick = nicknameById.get(g.userId);
      if (!nick) continue;
      await this.sniping.ensureTarget(g.userId, nick);
      existing.push({ userId: g.userId, nickname: nick });
      known.add(g.userId);
      this.logger.log(`[狙击] 为 ${nick} 建立分析目标（首次）`);
    }

    const targets = existing;
    if (!targets.length) return;

    for (const t of targets) {
      let r;
      try {
        r = await this.sniping.ingestMatch({
          userId: t.userId,
          nickname: t.nickname,
          matchId: ctx.matchId,
          telemetryEvents: ctx.telemetryEvents,
          playedAt: ctx.playedAt,
        });
      } catch (e) {
        // 把「哪个 target / 哪一场 / 完整错误」打出来。
        // Prisma 的 raw query 参数错误只给 Code/Message = N/A，
        // 不在这层补上下文就完全无法定位。
        this.logger.error(
          `[狙击] ingest 失败 match=${ctx.matchId.slice(0, 8)} target=${t.nickname}(${t.userId}) ` +
            `events=${ctx.telemetryEvents?.length ?? 0} :: ${(e as Error)?.message} ` +
            `|| stack=${((e as Error)?.stack ?? '').split('\n').slice(1, 3).join(' | ')}`,
        );
        throw e;
      }
      if (r.transitions.length) {
        this.logger.log(
          `[狙击] ${t.nickname} 分析后档位变化：` +
            r.transitions
              .map(
                (x) =>
                  `${x.nickname} ${x.from}→${x.to}(LLR ${x.llr.toFixed(1)})`,
              )
              .join('，'),
        );
      }
    }
  }
}
