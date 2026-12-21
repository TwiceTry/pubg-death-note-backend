import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { chunkIdsIn } from '../../../common/query-shape.util';

/**
 * `kill_events` 的**对外查询口**。
 *
 * ## 为什么要有这个 service
 *
 * 别的插件不该直接 `prisma.client.killEvent.findMany(...)` —— 那是读
 * 击杀事件这个插件的数据表。数据所有权在 `kills`，别人只能拿「结论」。
 *
 * 比如狙击分析的展示层要显示「谁用什么武器在多远杀了我」，它原来直接查表。
 * 现在改成调这里的方法：
 *
 * ```ts
 * // ✗ 之前：跨插件读表
 * const kills = await this.prisma.client.killEvent.findMany({ where: { matchId, victimId } })
 *
 * // ✓ 现在：调 kills 暴露的查询
 * const byKiller = await this.killsQuery.killersOfVictimInMatch(matchId, userId)
 * ```
 *
 * 好处不是性能，是**只改一处**：击杀表加字段、换存储方式、拆分逻辑，
 * 只要这几个方法签名不变，调用方一行都不用动。
 *
 * ## 为什么放在 `KillEventModule`
 *
 * 那个模块的注释写了原因：它不含业务依赖，`AnalysisModule` 和
 * `MatchModule` 都只依赖它。`SnipingModule` 现在也依赖它 —— 如果走
 * `MatchModule` 就成环了（`Match → Sniping → Match`）。
 *
 * ## 这几个方法的边界
 *
 * 都是「按玩家 / 按场 / 按对手」的**事实查询**，不含任何判定逻辑。
 * 判定（谁是嫌疑人、什么档位）属于各自插件的领域，不该出现在这里。
 */
@Injectable()
export class KillEventQueryService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * ① 按场统计「我杀了几次 / 死了几次」。
   *
   * @public-api 狙击页的比赛列表（`SnipingMatchViewService`）用它填 K/D 列
   */
  async myKillDeathByMatch(
    userId: string,
    matchIds: string[],
  ): Promise<Map<string, { kills: number; deaths: number }>> {
    const out = new Map<string, { kills: number; deaths: number }>();
    if (!matchIds.length) return out;

    // 拆成两次 groupBy 而不是一次 OR 查询：各自都能吃 (killerId, timestamp)
    // / (victimId, timestamp) 索引。实测拆分慢约 3 倍，但绝对值只差几毫秒。
    // `in` 固定分块（不足补哨兵）：场次数随页面变化，避免 plan cache 抖动
    const killGroups: Array<{ matchId: string; _count: { _all: number } }> = [];
    const deathGroups: Array<{ matchId: string; _count: { _all: number } }> =
      [];
    for (const chunk of chunkIdsIn(matchIds)) {
      const [k, d] = await Promise.all([
        this.prisma.client.killEvent.groupBy({
          by: ['matchId'],
          where: { matchId: { in: chunk }, killerId: userId },
          _count: { _all: true },
        }),
        this.prisma.client.killEvent.groupBy({
          by: ['matchId'],
          where: { matchId: { in: chunk }, victimId: userId },
          _count: { _all: true },
        }),
      ]);
      killGroups.push(...k);
      deathGroups.push(...d);
    }

    for (const g of killGroups) {
      out.set(g.matchId, { kills: g._count._all, deaths: 0 });
    }
    for (const g of deathGroups) {
      const cur = out.get(g.matchId);
      if (cur) cur.deaths = g._count._all;
      else out.set(g.matchId, { kills: 0, deaths: g._count._all });
    }
    return out;
  }

  /**
   * ② 某一场里「谁杀了我」，带武器 / 距离 / 是否爆头。
   *
   * @public-api 狙击页的单场详情（`SnipingMatchViewService`）
   */
  async killersOfVictimInMatch(
    matchId: string,
    victimId: string,
  ): Promise<
    Map<string, { weapon: string; distM: number; headshot: boolean }>
  > {
    const out = new Map<
      string,
      { weapon: string; distM: number; headshot: boolean }
    >();

    const kills = await this.prisma.client.killEvent.findMany({
      where: { matchId, victimId },
      select: {
        killerId: true,
        weaponId: true,
        distance: true,
        isHeadshot: true,
      },
    });

    for (const k of kills) {
      if (!k.killerId) continue;
      // 同一把里被同一个人杀多次时，保留最后一条（数组按插入顺序，后者覆盖）
      out.set(k.killerId, {
        // 原样返回 weaponId，翻译交给前端（i18n store 有完整字典）。
        // 这里不裁剪：replace(/^Weap/).replace(/_C$/) 会把
        // BP_ZU_WeapM249_C 切成 BP_ZU_WeapM249，反而更难对账。
        weapon: k.weaponId || '',
        // 遥测里 distance 是厘米，统一转米
        distM: Math.round((k.distance || 0) / 100),
        headshot: !!k.isHeadshot,
      });
    }
    return out;
  }

  /**
   * ③ 「谁杀我最多」—— 按次数降序的击杀者聚合。
   *
   * @public-api 狙击页的榜单（`SnipingMatchViewService`）
   */
  async topKillersOf(
    victimId: string,
  ): Promise<
    Map<string, { name: string; kills: number; lastAt: Date | null }>
  > {
    const out = new Map<
      string,
      { name: string; kills: number; lastAt: Date | null }
    >();

    // 用 groupBy 而不是手写 SQL：实测两者结果完全一致（2845 组，0 差异），
    // 手写 SQL 快 17ms 但一致性更重要 —— 这条只在榜单刷新时跑一次。
    const rows = await this.prisma.client.killEvent.groupBy({
      by: ['killerId'],
      where: { victimId, killerId: { not: null } },
      _max: { killerName: true, timestamp: true },
      _count: { _all: true },
    });

    for (const r of rows) {
      if (!r.killerId) continue;
      out.set(r.killerId, {
        name: r._max.killerName || '',
        kills: r._count._all,
        lastAt: r._max.timestamp ?? null,
      });
    }
    return out;
  }

  /**
   * ④ 我杀了这些对手各几次（可选时间窗）。
   *
   * @public-api 狙击页的嫌疑人卡片（`SnipingQueryService`）算「我反杀过他几次」
   */
  async killsByKillerAgainst(
    killerId: string,
    victimIds: string[],
    range?: { from?: string | null; to?: string | null },
  ): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (!victimIds.length) return out;

    const tsWhere =
      range?.from || range?.to
        ? {
            ...(range.from ? { gte: new Date(range.from) } : {}),
            ...(range.to ? { lte: new Date(range.to) } : {}),
          }
        : undefined;

    const rows: Array<{ victimId: string | null; _count: { _all: number } }> =
      [];
    for (const chunk of chunkIdsIn(victimIds)) {
      rows.push(
        ...(await this.prisma.client.killEvent.groupBy({
          by: ['victimId'],
          where: {
            killerId,
            victimId: { in: chunk },
            ...(tsWhere ? { timestamp: tsWhere } : {}),
          },
          _count: { _all: true },
        })),
      );
    }

    for (const r of rows) {
      if (r.victimId) out.set(r.victimId, r._count._all);
    }
    return out;
  }
}
