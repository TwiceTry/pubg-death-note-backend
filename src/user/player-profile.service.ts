import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { PubgPlayerInfo } from '../api-client/types';
import { chunkIdsIn } from '../common/query-shape.util';
import { PUBG_DEFAULT_SHARD_FALLBACK } from '../api-client/constants';
import { planPlayerHistory, type PlayerSnapshot } from './info-history.util';

/** 记录没写 shard 时（P2 之前的存量）按默认区服处理 */
const DEFAULT_SHARD = PUBG_DEFAULT_SHARD_FALLBACK;

/**
 * 玩家档案（当前战队 / 封禁状态）写入。
 *
 * ## 数据从哪来、代价多大
 *
 * | 字段 | 来源 | 额外请求 |
 * |---|---|---|
 * | `users.clan_id` / `users.ban_type` | **昵称巡检已经在调的** `players` 接口 | **0**（顺带字段） |
 * | `clans` 的名称/tag/等级/人数 | `GET /shards/{shard}/clans/{clanId}` | 由 **`clan_refresh` 独立巡检**补，不在本文件发 |
 *
 * ## 写什么
 *
 * 只写玩家侧，且**只在值真的变了时**写一行 `user_info_history`：
 *
 * ```
 * users.clan_id / ban_type      当前值（权威）
 * user_info_history             变化历史（snapshot + changes），与昵称共用内核
 * ```
 *
 * 2026-12-17 起不再有 `player_clan_history` —— 它和昵称历史是同构的「值 + 区间」模型，
 * 而区间在 A→B→A 时会被合并成错的区间；统一到快照式历史后，
 * 「何时换的队」由 `changes.clanId` 精确表达。
 *
 * ## 边界
 *
 * - **只更新已存在的 `users` 行**（`Monster.*` / 未入库账号不凭空建行）。
 * - **不碰昵称**：`users.nickname` 的唯一写入口是 `NicknameService`。
 * - 退队（本次观测没有 clanId）→ `users.clan_id = NULL`，并记一条 `clanId: X→∅` 的历史。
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

    const ids = [...new Set(clean.map((p) => p.id))];
    const db = this.prisma.client;

    // ① 当前快照（昵称也要读出来：快照行必须完整，不能把 nickname 写成空）
    const existing = new Map<string, PlayerSnapshot>();
    for (const chunk of chunkIdsIn(ids)) {
      const rows = await db.user.findMany({
        where: { pubgId: { in: chunk } },
        select: {
          pubgId: true,
          nickname: true,
          clanId: true,
          banType: true,
          shardId: true,
        },
      });
      for (const r of rows) {
        existing.set(r.pubgId, {
          nickname: r.nickname,
          clanId: r.clanId,
          banType: r.banType,
          shardId: r.shardId,
        });
      }
    }
    if (!existing.size) return { updated: 0, clans: 0 };

    const now = new Date();
    const known = clean.filter((p) => existing.has(p.id));

    // ② 逐个 diff（昵称沿用当前值，本服务不改昵称）
    const historyRows: Array<{
      pubgId: string;
      nickname: string;
      clanId: string | null;
      banType: string | null;
      shardId: string | null;
      observedAt: Date;
      source: string;
    }> = [];
    const toUpdate: Array<{
      pubgId: string;
      clanId: string | null;
      banType: string | null;
    }> = [];

    for (const p of known) {
      const prev = existing.get(p.id)!;
      const next: PlayerSnapshot = {
        nickname: prev.nickname,
        // 退队 = 观测里没有 clanId → NULL（会记一条 X→∅）
        clanId: (p.clanId ?? '').trim() || null,
        banType: (p.banType ?? '').trim() || null,
        shardId: prev.shardId,
      };

      // players 接口同时返回 name/clanId/banType —— 一次全量核对
      const plan = planPlayerHistory(prev, next, 'scan');
      if (!plan) continue;

      historyRows.push({
        pubgId: p.id,
        nickname: next.nickname,
        clanId: next.clanId,
        banType: next.banType,
        shardId: null, // players 返回的 shardId 是「回声值」，不记
        observedAt: now,
        source: 'scan',
      });
      toUpdate.push({
        pubgId: p.id,
        clanId: next.clanId,
        banType: next.banType,
      });
    }

    if (historyRows.length) {
      await db.$transaction(async (tx) => {
        await tx.userInfoHistory.createMany({ data: historyRows });
        for (const u of toUpdate) {
          await tx.user.update({
            where: { pubgId: u.pubgId },
            data: {
              clanId: u.clanId,
              banType: u.banType,
              profileUpdatedAt: now,
            },
          });
        }
      });
    } else {
      // 没有变化也要推进「上次取档案时间」，否则它会一直排在队列最前面。
      // 放进一个事务：800 条 update 各自开事务会非常慢。
      await db.$transaction(
        known.map((p) =>
          db.user.updateMany({
            where: { pubgId: p.id },
            data: { profileUpdatedAt: now },
          }),
        ),
      );
    }

    // ③ 战队占位：新 clanId 插行（不发请求），已有行只纠正 shard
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
          await db.clan.findMany({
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
        await db.clan.createMany({ data: toInsert });
      }

      // shard 纠正（用户在新建时被同族纠正过的情况）
      for (const [clanId, shardId] of clanRows) {
        await db.clan.updateMany({
          where: { clanId, shardId: { not: shardId } },
          data: { shardId },
        });
      }
    }

    const updated = historyRows.length;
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
