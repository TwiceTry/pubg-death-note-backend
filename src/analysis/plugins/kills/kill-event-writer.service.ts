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
    opts: { keepTelemetry?: boolean } = {},
  ): Promise<number> {
    const killEvents = telemetryEvents.filter(
      (event) => event._T === 'LogPlayerKillV2' || event._T === 'LogPlayerKill',
    ) as TelemetryKillEventV2[];

    // ⚠️ 默认就地清空调用方传入的数组（遥测可达几十 MB）。
    // 但把击杀提到分析之前时，分析还要用遥测，所以 allowKeep 时由调用方
    // 在分析之后再清。无论哪种，清空的责任方都是明确的。
    if (!opts.keepTelemetry) telemetryEvents.length = 0;

    if (killEvents.length === 0) {
      this.logger.log(`No kill events found in telemetry for match ${matchId}`);
      return 0;
    }

    const parsedEvents = killEvents
      .map((event) => this.parseKillEvent(event))
      .filter(
        (parsed): parsed is NonNullable<typeof parsed> => parsed !== null,
      );

    if (parsedEvents.length === 0) {
      this.logger.log(`No valid kill events found for match ${matchId}`);
      return 0;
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

    await this.prisma.$transaction(async (tx) => {
      await tx.killEvent.deleteMany({
        where: { matchId },
      });

      await tx.killEvent.createMany({
        data: uniqueEvents.map((parsed) => ({
          matchId,
          killerId: parsed.killerId,
          killerName: parsed.killerName,
          victimId: parsed.victimId,
          victimName: parsed.victimName,
          weaponId: parsed.weaponId,
          distance: parsed.distance,
          isHeadshot: parsed.isHeadshot,
          timestamp: parsed.timestamp,
        })),
      });
    });

    this.logger.log(
      `Successfully saved ${uniqueEvents.length} kill events for match ${matchId}`,
    );

    // 返回条数给下游：`kills` 插件把它作为 analyze() 的返回值，
    // 后面的插件可以从 ctx.deps.kills.killCount 拿到。
    return uniqueEvents.length;
  }

  private parseKillEvent(event: TelemetryKillEventV2): {
    killerId: string | null;
    killerName: string | null;
    victimId: string;
    victimName: string;
    weaponId: string;
    distance: number;
    isHeadshot: boolean;
    timestamp: Date;
  } | null {
    let killerId: string | null;
    let killerName: string | null;
    let victimId: string;
    let victimName: string;
    let weaponId: string;
    let distance: number;
    let isHeadshot: boolean;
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
      timestamp,
    };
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
