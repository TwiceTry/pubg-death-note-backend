import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { DualOutputLoggerService } from '../../../common/dual-output-logger.service';
import type {
  TelemetryEvent,
  TelemetryKillEventV2,
} from '../../../telemetry/types';

/**
 * 遥测 → `kill_events` 表。
 *
 * ## 为什么单独一个 service（原来在 MatchIngestService 里）
 *
 * 它要被两处用：
 *
 * ```
 * KillEventAnalyzer（分析管线的第一个 stage）  → 写击杀
 * MatchIngestService                          → 单场重解析时直接调
 * ```
 *
 * 留在 `MatchIngestService` 里的话，`KillEventAnalyzer` 就得反向依赖它，
 * 而 `MatchIngestService` 又依赖 `AnalysisRunner` —— 直接成环。
 *
 * 抽出来之后是单向的：
 *
 * ```
 * AnalysisRunner → KillEventAnalyzer → KillEventWriter
 * MatchIngest ─────────────────────────────↑
 * ```
 *
 * ## 为什么它能被随便注入
 *
 * 只依赖 `prisma` + `logger`，没有任何业务依赖，所以不存在循环风险。
 */
@Injectable()
export class KillEventWriterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: DualOutputLoggerService,
  ) {}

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
    opts: {
      keepTelemetry?: boolean;
      /**
       * 只落库「与这些玩家相关」的击杀（killer 或 victim 在其中）。
       *
       * ```
       * undefined   全存（向后兼容，历史行为）
       * 空 Set      一条不存 —— 这场没有我们追踪的玩家
       * ```
       *
       * 为什么不是全存：一场 100 人的对局平均 98 条击杀，而我们只关心自己的
       * 那 1~3 个人，命中率不到 2%。42 万行里 98% 是永远不会被读的。
       */
      targetIds?: ReadonlySet<string>;
    } = {},
  ): Promise<{ total: number; stored: number }> {
    const killEvents = telemetryEvents.filter(
      (event) => event._T === 'LogPlayerKillV2' || event._T === 'LogPlayerKill',
    ) as TelemetryKillEventV2[];

    // ⚠️ 默认就地清空调用方传入的数组（遥测可达几十 MB）。
    // 但把击杀提到分析之前时，分析还要用遥测，所以 allowKeep 时由调用方
    // 在分析之后再清。无论哪种，清空的责任方都是明确的。
    if (!opts.keepTelemetry) telemetryEvents.length = 0;

    if (killEvents.length === 0) {
      this.logger.log(`No kill events found in telemetry for match ${matchId}`);
      return { total: 0, stored: 0 };
    }

    const parsedEvents = killEvents
      .map((event) => this.parseKillEvent(event))
      .filter(
        (parsed): parsed is NonNullable<typeof parsed> => parsed !== null,
      );

    if (parsedEvents.length === 0) {
      this.logger.log(`No valid kill events found for match ${matchId}`);
      return { total: 0, stored: 0 };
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

    // 只留「与目标相关」的：killer 或 victim 是我们的玩家
    const storedEvents = opts.targetIds
      ? uniqueEvents.filter(
          (p) =>
            opts.targetIds!.has(p.victimId) ||
            (p.killerId != null && opts.targetIds!.has(p.killerId)),
        )
      : uniqueEvents;

    await this.prisma.client.$transaction(async (tx) => {
      // 先清后写：重跑一场必须得到一样的结果（幂等由这里保证，
      // 而不是靠「以前写过就不写」）
      await tx.killEvent.deleteMany({
        where: { matchId },
      });

      if (storedEvents.length === 0) return;

      await tx.killEvent.createMany({
        data: storedEvents.map((parsed) => ({
          matchId,
          killerId: parsed.killerId,
          killerName: parsed.killerName,
          victimId: parsed.victimId,
          victimName: parsed.victimName,
          weaponId: parsed.weaponId,
          distance: parsed.distance,
          isHeadshot: parsed.isHeadshot,
          killerTeamId: parsed.killerTeamId,
          victimTeamId: parsed.victimTeamId,
          timestamp: parsed.timestamp,
        })),
      });
    });

    this.logger.log(
      `Successfully saved ${storedEvents.length}/${uniqueEvents.length} kill events for match ${matchId}` +
        (storedEvents.length < uniqueEvents.length ? '（只存与目标相关）' : ''),
    );

    // `total` 是**全场**击杀数（去重后），`stored` 是实际落库条数。
    //
    // 两者必须分开：`sniping` 用 `killCount` 判断「这场有没有击杀」做早退，
    // 那个语义是「整场」，不是「和我有关的」。过滤后如果返回 stored，
    // 「我没杀人也没被杀」的场次就会被误判成「这场没有击杀」而跳过分析。
    return { total: uniqueEvents.length, stored: storedEvents.length };
  }

  private parseKillEvent(event: TelemetryKillEventV2): {
    killerId: string | null;
    killerName: string | null;
    victimId: string;
    victimName: string;
    weaponId: string;
    distance: number;
    isHeadshot: boolean;
    /**
     * 本局队伍（`killer.teamId` / `victim.teamId`）。
     *
     * 用来判定「击杀队友」：`killerTeamId === victimTeamId`。
     * 与长期战队无关 —— 比赛和遥测里都没有 clanId（见 docs/telemetry-io.md §8）。
     */
    killerTeamId: number | null;
    victimTeamId: number | null;
    timestamp: Date;
  } | null {
    let killerId: string | null;
    let killerName: string | null;
    let victimId: string;
    let victimName: string;
    let weaponId: string;
    let distance: number;
    let isHeadshot: boolean;
    let killerTeamId: number | null;
    let victimTeamId: number | null;
    let timestamp: Date;

    if (event._T === 'LogPlayerKillV2') {
      killerId = event.killer?.accountId || null;
      killerName = event.killer?.name || null;
      victimId = event.victim?.accountId || '';
      victimName = event.victim?.name || '';
      weaponId = this.getFirstDefined(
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
      killerTeamId = this.toTeamId(event.killer?.teamId);
      victimTeamId = this.toTeamId(event.victim?.teamId);
      timestamp = new Date(event._D);
    } else {
      killerId = event.character?.accountId || null;
      killerName = event.character?.name || null;
      victimId = event.victim?.accountId || '';
      victimName = event.victim?.name || '';
      weaponId = this.getFirstDefined(
        event.weapon?.weaponId,
        event.weapon?.weaponClass,
      );
      distance = event.distance || 0;
      isHeadshot = event.isHeadshot || false;
      killerTeamId = this.toTeamId(event.character?.teamId);
      victimTeamId = this.toTeamId(event.victim?.teamId);
      timestamp = new Date(event.timestamp || event._D);
    }

    if (!victimId) {
      return null;
    }

    if (!killerId) {
      weaponId = this.getFirstDefined(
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
      killerTeamId,
      victimTeamId,
      timestamp,
    };
  }

  /** 遥测里的 teamId 是数字，但缺失/非法时要落 NULL 而不是 0 */
  private toTeamId(v: unknown): number | null {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  }

  /**
   * 返回第一个非空字符串
   *
   * @param values - 待检查的字符串列表
   * @returns 第一个非空字符串，都为空时返回 'Unknown'
   */
  private getFirstDefined(...values: (string | undefined)[]): string {
    return values.find((v) => v !== undefined && v !== '') || 'Unknown';
  }
}
