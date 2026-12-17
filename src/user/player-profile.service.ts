import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { PubgPlayerInfo } from '../api-client/types';
import { chunkIdsIn } from '../common/query-shape.util';
import { PUBG_DEFAULT_SHARD_FALLBACK } from '../api-client/constants';
import { planClanWrites, type ClanHistoryRow } from './clan-write.util';

/** 记录没写 shard 时（P2 之前的存量）按默认区服处理 */
const DEFAULT_SHARD = PUBG_DEFAULT_SHARD_FALLBACK;

/**
 * 玩家档案（当前战队 / 封禁状态）写入。
 *
 * ## 数据从哪来、代价多大
 *
 * | 字段 | 来源 | 额外请求 |
 * |---|---|---|
 * | `users.ban_type` / `users.clan_id` | **昵称巡检已经在调的** `players` 接口 | **0**（顺带字段） |
 * | `clans` 的名称/tag/等级/人数 | `GET /shards/{shard}/clans/{clanId}` | 由 **`clan_refresh` 独立巡检**补，不在本文件发 |
 *
 * 2026-12-16（P4）把「玩家档案」与「战队资料」拆开：
 * - 本服务只写**玩家侧**：当前战队（`users.clan_id`）+ 成员历史（`player_clan_history`）+ 封禁状态。
 * - 发现新 clanId 时只往 `clans` **插占位行**（`next_check_at = now`），不发请求；
 *   名称/tag/等级/人数由 `ClanService.refreshDue()` 慢慢补。
 *
 * 战队资料因此与玩家数量解耦：同一战队几百个玩家，只存一份、只查一次。
 *
 * ## 边界
 *
 * - **只更新已存在的 `users` 行**（`Monster.*` / 未入库账号不凭空建行）。
 * - **不碰昵称**：`nickname` / `nickname_history` 的唯一写入口仍是 `planNicknameWrites()`。
 * - 当前战队与昵称同构：`users.clan_id` == 成员历史里 `lastSeenAt` 最大（并列取 id 更大）。
 * - 退队（本次观测没有 clanId）→ `users.clan_id = NULL`，历史行保留。
 * - 字段没变化不写库。
 */
@Injectable()
export class PlayerProfileService {
  private readonly logger = new Logger(PlayerProfileService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * 把一批 `players` 接口结果落库（玩家侧）。
   *
   * @returns `updated` 实际有变化的用户行数；`clans` 本轮涉及的战队数（去重后）
   */
  async applyPlayers(
    players: readonly PubgPlayerInfo[],
  ): Promise<{ updated: number; clans: number }> {
    const clean = players.filter((p) => p?.id);
    if (!clean.length) return { updated: 0, clans: 0 };

    // 1) 现状：只关心要写的三列
    const existing = new Map<
      string,
      { shardId: string | null; clanId: string | null; banType: string | null }
    >();
    const ids = [...new Set(clean.map((p) => p.id))];
    for (const chunk of chunkIdsIn(ids)) {
      const rows = await this.prisma.client.user.findMany({
        where: { pubgId: { in: chunk } },
        select: { pubgId: true, shardId: true, clanId: true, banType: true },
      });
      for (const r of rows) {
        existing.set(r.pubgId, {
          shardId: r.shardId,
          clanId: r.clanId,
          banType: r.banType,
        });
      }
    }
    if (!existing.size) return { updated: 0, clans: 0 };

    const now = new Date();
    const known = clean.filter((p) => existing.has(p.id));

    // 2) 封禁状态（与战队无关，先写）
    // 用 Set 按「行」去重：同一个玩家 banType + clanId 都变只算 1 行
    const changed = new Set<string>();
    for (const p of known) {
      const prev = existing.get(p.id)!;
      const banType = p.banType || null;
      if (prev.banType === banType) continue;
      await this.prisma.client.user.updateMany({
        where: { pubgId: p.id },
        data: { banType },
      });
      changed.add(p.id);
    }

    // 3) 成员历史（与昵称共用内核）
    const history: ClanHistoryRow[] = [];
    for (const chunk of chunkIdsIn(known.map((p) => p.id))) {
      const rows = await this.prisma.client.playerClanHistory.findMany({
        where: { pubgId: { in: chunk } },
      });
      history.push(...rows);
    }

    const observations = known
      .filter((p) => (p.clanId ?? '').trim())
      .map((p) => ({ pubgId: p.id, clanId: p.clanId as string, at: now }));

    const plan = planClanWrites(history, observations);

    if (plan.toCreate.length) {
      await this.prisma.client.playerClanHistory.createMany({
        data: plan.toCreate,
      });
    }
    for (const b of plan.toBump) {
      await this.prisma.client.playerClanHistory.updateMany({
        where: {
          pubgId: b.pubgId,
          clanId: b.clanId,
          firstSeenAt: { gt: b.firstSeenAt },
        },
        data: { firstSeenAt: b.firstSeenAt },
      });
      await this.prisma.client.playerClanHistory.updateMany({
        where: {
          pubgId: b.pubgId,
          clanId: b.clanId,
          lastSeenAt: { lt: b.lastSeenAt },
        },
        data: { lastSeenAt: b.lastSeenAt },
      });
    }
    if (plan.toEnsure.length) {
      await this.prisma.client.playerClanHistory.createMany({
        data: plan.toEnsure.map((e) => ({
          pubgId: e.pubgId,
          clanId: e.clanId,
          firstSeenAt: e.at,
          lastSeenAt: e.at,
        })),
      });
    }

    // 4) 当前战队：有观测按裁决结果，没观测（退队）置 NULL
    const observedOwners = new Set(observations.map((o) => o.pubgId));
    for (const p of known) {
      const prev = existing.get(p.id)!;
      const desired = observedOwners.has(p.id)
        ? (plan.currentClanId.get(p.id) ?? null)
        : null;
      if (prev.clanId === desired) continue;
      await this.prisma.client.user.updateMany({
        where: { pubgId: p.id },
        data: { clanId: desired, profileUpdatedAt: now },
      });
      changed.add(p.id);
    }

    // 5) 战队占位：新 clanId 插行（不发请求），已有行只纠正 shard
    const clanRows = new Map<string, string>();
    for (const p of known) {
      const clanId = (p.clanId ?? '').trim();
      if (!clanId) continue;
      clanRows.set(clanId, existing.get(p.id)?.shardId || DEFAULT_SHARD);
    }

    if (clanRows.size) {
      // SQLite 不支持 createMany 的 skipDuplicates，先查已存在的再插
      const knownClans = new Set(
        (
          await this.prisma.client.clan.findMany({
            where: { clanId: { in: [...clanRows.keys()] } },
            select: { clanId: true },
          })
        ).map((c) => c.clanId),
      );
      const toInsert = [...clanRows]
        .filter(([clanId]) => !knownClans.has(clanId))
        .map(([clanId, shardId]) => ({
          clanId,
          shardId,
          nextCheckAt: now,
        }));
      if (toInsert.length) {
        await this.prisma.client.clan.createMany({ data: toInsert });
      }

      // shard 纠正（用户在新建时被同族纠正过的情况）
      for (const [clanId, shardId] of clanRows) {
        await this.prisma.client.clan.updateMany({
          where: { clanId, shardId: { not: shardId } },
          data: { shardId },
        });
      }
    }

    const updated = changed.size;
    if (updated > 0) {
      this.logger.log(
        `Player profile updated: ${updated}/${known.length} rows（clans=${clanRows.size}）`,
      );
    }
    return { updated, clans: clanRows.size };
  }

  /** 单玩家版本（按需查询时用） */
  async applyPlayer(player: PubgPlayerInfo): Promise<void> {
    await this.applyPlayers([player]);
  }
}