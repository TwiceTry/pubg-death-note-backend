import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PubgApiService } from '../api-client/pubg-api.service';
import { chunkIdsIn } from '../common/query-shape.util';
import { planClanHistory } from './info-history.util';

/** 战队资料复查周期：名称/人数变化以天计，7 天足够 */
const CLAN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** 失败退避：6h 起，逐次翻倍，封顶 7 天 */
const CLAN_BACKOFF_BASE_MS = 6 * 60 * 60 * 1000;
const CLAN_BACKOFF_MAX_MS = CLAN_TTL_MS;

export interface ClanRefreshResult {
  checked: number;
  ok: number;
  notFound: number;
  failed: number;
}

/**
 * 战队资料维护（`clans` 表）。
 *
 * ## 为什么单独一个巡检
 *
 * `GET /shards/{shard}/clans/{clanId}` **只能单个查**（官方无批量接口，实测
 * `?filter[clanIds]` / `/clans` 列表全是 404），1 战队 = 1 请求。
 * 而昵称巡检是「按人」的（10 人/请求），两者成本模型完全不同：
 *
 * ```
 * nickname_refresh   800 人/轮  ≈ 80 请求     每天一次
 * clan_refresh       30~50 队/轮 ≈ 30~50 请求  每小时一次（新队优先）
 * ```
 *
 * 混在一起会让「改名时效」被「战队刷新」拖累，所以拆开。
 *
 * ## 调度策略
 *
 * - 新发现的 clanId 由 `PlayerProfileService` 插占位行（`next_check_at = now`）
 * - 本巡检按 `next_check_at` 升序取到期行：新队 / 失败退避 / 7 天到期
 * - 404（战队解散）按失败处理并退避，不会每小时重试
 *
 * ## 与 `users` 的关系
 *
 * `users.clan_id` 是「当前战队」（权威），本表是「战队是什么样」；
 * 两者通过 clanId 关联，互不写对方。
 */
@Injectable()
export class ClanService {
  private readonly logger = new Logger(ClanService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly pubgApi: PubgApiService,
  ) {}

  /**
   * 刷新一批到期战队。
   *
   * @param limit 本轮最多查多少个（受 API 限流约束，默认 40）
   */
  async refreshDue(limit = 40): Promise<ClanRefreshResult> {
    const now = new Date();
    const due = await this.prisma.client.clan.findMany({
      where: {
        OR: [{ nextCheckAt: null }, { nextCheckAt: { lte: now } }],
      },
      orderBy: [{ nextCheckAt: 'asc' }],
      take: Math.max(1, Math.min(limit, 200)),
    });

    const res: ClanRefreshResult = {
      checked: 0,
      ok: 0,
      notFound: 0,
      failed: 0,
    };
    if (!due.length) return res;

    for (const c of due) {
      res.checked++;
      try {
        const info = await this.pubgApi.getClanById(c.clanId, c.shardId);
        if (!info) {
          // 404：战队不存在/已解散 —— 记失败并退避，别每小时重试
          res.notFound++;
          await this.markFailure(c.clanId, c.failCount, 'not-found');
          continue;
        }

        const next = {
          name: info.name || null,
          tag: info.tag || null,
          level: info.level ?? null,
          memberCount: info.memberCount ?? null,
        };
        // 资料任一项变化 → 写一行强快照历史（与玩家历史同一套规则）
        const plan = planClanHistory(
          {
            name: c.name,
            tag: c.tag,
            level: c.level,
            memberCount: c.memberCount,
          },
          next,
          'scan',
        );

        await this.prisma.client.$transaction(async (tx) => {
          if (plan) {
            await tx.clanInfoHistory.create({
              data: {
                clanId: c.clanId,
                shardId: c.shardId,
                ...next,
                observedAt: now,
                source: 'scan',
              },
            });
          }
          await tx.clan.update({
            where: { clanId: c.clanId },
            data: {
              ...next,
              lastCheckedAt: now,
              nextCheckAt: new Date(now.getTime() + CLAN_TTL_MS),
              failCount: 0,
              lastError: null,
            },
          });
        });
        if (plan) {
          this.logger.log(
            `Clan info changed: ${c.clanId} ${plan.changedFields.join(',')}`,
          );
        }
        res.ok++;
      } catch (e) {
        res.failed++;
        const msg = (e as Error)?.message ?? String(e);
        this.logger.warn(`Clan refresh failed for ${c.clanId}: ${msg}`);
        await this.markFailure(c.clanId, c.failCount, msg);
      }
    }

    this.logger.log(
      `Clan refresh: checked=${res.checked} ok=${res.ok} ` +
        `notFound=${res.notFound} failed=${res.failed}`,
    );
    return res;
  }

  /** 按 clanId 批量取资料（页面展示用；不做任何请求） */
  async findByIds(clanIds: readonly string[]) {
    const ids = [...new Set(clanIds.filter(Boolean))];
    if (!ids.length)
      return new Map<
        string,
        {
          name: string | null;
          tag: string | null;
          level: number | null;
          memberCount: number | null;
        }
      >();

    // 分块：调用方可能是整页的 clanId（数量随分页变化）
    const rows: Array<{
      clanId: string;
      name: string | null;
      tag: string | null;
      level: number | null;
      memberCount: number | null;
    }> = [];
    for (const chunk of chunkIdsIn(ids)) {
      rows.push(
        ...(await this.prisma.client.clan.findMany({
          where: { clanId: { in: chunk } },
          select: {
            clanId: true,
            name: true,
            tag: true,
            level: true,
            memberCount: true,
          },
        })),
      );
    }
    return new Map(
      rows.map((r) => [
        r.clanId,
        {
          name: r.name,
          tag: r.tag,
          level: r.level,
          memberCount: r.memberCount,
        },
      ]),
    );
  }

  private async markFailure(
    clanId: string,
    prevFailCount: number,
    error: string,
  ) {
    const failCount = prevFailCount + 1;
    const backoff = Math.min(
      CLAN_BACKOFF_BASE_MS * 2 ** Math.min(failCount - 1, 5),
      CLAN_BACKOFF_MAX_MS,
    );
    const now = new Date();
    await this.prisma.client.clan.update({
      where: { clanId },
      data: {
        failCount,
        lastError: error.slice(0, 300),
        lastCheckedAt: now,
        nextCheckAt: new Date(now.getTime() + backoff),
      },
    });
  }
}
