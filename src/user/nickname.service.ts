import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { chunkIdsIn } from '../common/query-shape.util';
import {
  planPlayerHistory,
  type HistorySource,
  type PlayerSnapshot,
} from './info-history.util';

/** 一次「这个 id 在 at 时刻叫这个名字」的观测 */
export interface NicknameObservation {
  pubgId: string;
  nickname: string;
  at: Date;
}

export type { HistorySource };

/**
 * 玩家信息的唯一写入入口（昵称部分）。
 *
 * ## 表分工（2026-12-17 起）
 *
 * | 表 | 角色 |
 * |---|---|
 * | `users` | **当前值权威**（nickname / clan_id / ban_type / shard_id） |
 * | `user_info_history` | **历史**：任何一项变化写一行快照 + 变化明细 |
 *
 * 原来还有 `nickname_history`（值 + 观测区间），已删除 —— 它的区间语义是错的
 * （A→B→A 会合并成 `[A: 最早..最晚]`），也无法表达「何时变的」。
 *
 * ## 写入规则
 *
 * 1. 取这些 pubgId 在 `users` 里的当前快照（一次分块查询）
 * 2. 逐个调 `planPlayerHistory()`：**只有昵称真的变了才写历史**（首次 = 基线行）
 * 3. 写历史 + 更新 `users.nickname`（同一事务）
 *
 * 昵称以外的字段（战队/封禁）由 `PlayerProfileService` 写，两边共用同一内核。
 */
@Injectable()
export class NicknameService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 记录一次观测。
   *
   * @param source 历史行来源（`match` = 比赛遥测、`scan` = 巡检、`manual` = 手工）
   */
  async record(
    pubgId: string,
    nickname: string,
    at: Date = new Date(),
    source: HistorySource = 'match',
  ): Promise<void> {
    await this.recordMany([{ pubgId, nickname, at }], { source });
  }

  /**
   * 批量记录（一场比赛 98 人、巡检一批 10 人）。
   *
   * 性能要点：**昵称没变的人不写任何历史行**，只做内存 diff；
   * 一场比赛通常只有 0~2 个人改名。
   */
  async recordMany(
    observations: NicknameObservation[],
    opts: { source?: HistorySource } = {},
  ): Promise<{
    /** 写了几行历史（首次 + 改名 + 重放补记） */
    historyRows: number;
    /** 更新了当前值的账号数 */
    updated: number;
    /** 新建的 users 行 */
    created: number;
  }> {
    const source = opts.source ?? 'match';
    const stat = { historyRows: 0, updated: 0, created: 0 };

    // 同一 pubgId 在一批里出现多次（一场比赛同一人多条事件）→ 取 at 最大的
    const latest = new Map<string, NicknameObservation>();
    for (const o of observations) {
      const id = (o.pubgId ?? '').trim();
      const name = (o.nickname ?? '').trim();
      if (!id || !name) continue;
      const prev = latest.get(id);
      if (!prev || o.at.getTime() >= prev.at.getTime()) {
        latest.set(id, { pubgId: id, nickname: name, at: o.at });
      }
    }
    if (!latest.size) return stat;

    const ids = [...latest.keys()];
    const db = this.prisma.client;

    // ① 当前快照（分块查，避免 SQLite 参数上限）
    const current = new Map<string, PlayerSnapshot>();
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
        current.set(r.pubgId, {
          nickname: r.nickname,
          clanId: r.clanId,
          banType: r.banType,
          shardId: r.shardId,
        });
      }
    }

    // ② 每个 pubgId 的「最新观测时刻」+ 已有历史昵称（用于重放保护）
    //
    // 重放老比赛（reparse）时 at 可能早于已有历史：这种观测只能作为「过去的事实」
    // 补一行历史，**不能改 users.nickname**，否则一场 2024 年的比赛会把玩家的
    // 当前名顶成旧名。
    const latestAt = new Map<string, number>();
    const knownNames = new Map<string, Set<string>>();
    for (const chunk of chunkIdsIn(ids)) {
      const rows = await db.userInfoHistory.findMany({
        where: { pubgId: { in: chunk } },
        select: { pubgId: true, nickname: true, observedAt: true },
      });
      for (const r of rows) {
        const t = r.observedAt.getTime();
        if ((latestAt.get(r.pubgId) ?? -Infinity) < t)
          latestAt.set(r.pubgId, t);
        const set = knownNames.get(r.pubgId) ?? new Set<string>();
        set.add(r.nickname);
        knownNames.set(r.pubgId, set);
      }
    }

    // ③ 逐个 diff
    // 未观测字段一律 NULL：`source='match'` 只证明昵称，不能拿当前战队顶替
    const historyRows: Array<{
      pubgId: string;
      nickname: string;
      clanId: string | null;
      banType: string | null;
      shardId: string | null;
      observedAt: Date;
      source: string;
    }> = [];
    const toCreate: Array<{ pubgId: string; nickname: string }> = [];
    const toUpdate: Array<{ pubgId: string; nickname: string }> = [];

    for (const [id, o] of latest) {
      const prev = current.get(id) ?? null;
      const atMs = o.at.getTime();
      const newest = latestAt.get(id) ?? null;

      // 重放保护：比已有历史更早的观测 → 只补事实，不动当前值
      if (prev && newest !== null && atMs < newest) {
        if (knownNames.get(id)?.has(o.nickname)) continue; // 这个名字记过
        historyRows.push({
          pubgId: id,
          nickname: o.nickname,
          clanId: null,
          banType: null,
          shardId: null,
          observedAt: o.at,
          source,
        });
        continue;
      }

      // 本服务只观测昵称 —— 其余字段传 null，内核按 source 只比较 nickname
      const next: PlayerSnapshot = {
        nickname: o.nickname,
        clanId: null,
        banType: null,
        shardId: null,
      };
      const plan = planPlayerHistory(prev, next, source);
      if (!plan) continue; // 昵称没变 → 不写历史

      historyRows.push({
        pubgId: id,
        nickname: next.nickname,
        clanId: null,
        banType: null,
        shardId: null,
        observedAt: o.at,
        source,
      });
      if (prev) toUpdate.push({ pubgId: id, nickname: next.nickname });
      else toCreate.push({ pubgId: id, nickname: next.nickname });
    }

    if (!historyRows.length) return stat;

    stat.historyRows = historyRows.length;
    stat.updated = toUpdate.length;
    stat.created = toCreate.length;

    // ④ 历史 + 当前值，同一事务
    await db.$transaction(async (tx) => {
      await tx.userInfoHistory.createMany({ data: historyRows });
      if (toCreate.length) {
        await tx.user.createMany({ data: toCreate });
      }
      for (const u of toUpdate) {
        await tx.user.update({
          where: { pubgId: u.pubgId },
          data: {
            nickname: u.nickname,
            // 物化「改名次数」：名册页用它做筛选与「昵称数」展示，
            // 避免 COUNT(DISTINCT nickname) 这种 ORM 表达不了的查询
            nicknameChanges: { increment: 1 },
          },
        });
      }
    });

    return stat;
  }

  /**
   * 批量取「当前昵称」。
   *
   * 权威是 `users.nickname`（`record()` 保证任何见过的账号都有一行）。
   * 返回的 Map 里没有 = 真没见过。
   */
  async currentNames(pubgIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!pubgIds.length) return out;
    for (const chunk of chunkIdsIn([...new Set(pubgIds)])) {
      const rows = await this.prisma.client.user.findMany({
        where: { pubgId: { in: chunk } },
        select: { pubgId: true, nickname: true },
      });
      for (const r of rows) out.set(r.pubgId, r.nickname);
    }
    return out;
  }

  /** 单个账号的当前昵称；查不到返回 null（调用方自己兜底） */
  async currentName(pubgId: string): Promise<string | null> {
    const map = await this.currentNames([pubgId]);
    return map.get(pubgId) ?? null;
  }
}
