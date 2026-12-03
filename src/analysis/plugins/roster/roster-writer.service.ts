import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { DualOutputLoggerService } from '../../../common/dual-output-logger.service';

export interface RosterPlayer {
  pubgId: string;
  nickname: string;
}

export interface RosterSaveResult {
  /** 本场采到的玩家数 */
  total: number;
  /** 新写入的历史行 */
  created: number;
  /** 时间戳被推进的历史行 */
  updated: number;
  /** 同步了 `users.nickname` 的账号数 */
  users: number;
  /** 实际写了几条 SQL，排查性能用 */
  ops: number;
}

/** AI 怪物（`Monster.Bear-1` 之类）不是玩家，不进 `users` */
const BOT_PREFIX = 'Monster.';

const isBot = (pubgId: string) => pubgId.startsWith(BOT_PREFIX);
const keyOf = (pubgId: string, nickname: string) => `${pubgId}\u0000${nickname}`;

/**
 * 遥测 → 昵称表（`nickname_history` + `users.nickname`）。
 *
 * ## 数据从哪来
 *
 * `LogMatchStart.characters` —— 一场比赛的全场玩家（`accountId` + `name`）。
 * 这是**唯一完整**的来源：其他事件（位置/击杀）只覆盖「出现过的」，漏掉挂机、
 * 中途掉线、以及没和任何人交火的。
 *
 * ## 两张表各写什么
 *
 * | 表 | 写什么 |
 * |---|---|
 * | `nickname_history` | 追加 `(pubgId, nickname)` 行；`firstSeenAt` 只前移、`lastSeenAt` 只后移 |
 * | `users` | `users.nickname` = 该 id 历史里 `lastSeenAt` 最大的名字（**只有变化时才写**） |
 *
 * 这是「`users` 是所有见过账号的最新昵称」这条口径的**主要写入点** ——
 * 以前这里只写历史表，于是 `users` 只有 4 行（只有被 API 查过的人），
 * 按昵称找 id、名册页之类的地方就得退回扫 16 万行历史表。
 *
 * 跳过 AI 怪物：它们也在遥测里，但不是玩家，写进 `users` 会让「玩家数」失真。
 *
 * ## 单调时间戳
 *
 * 重放老比赛不能把时间戳改回去（否则「最新昵称」会被历史数据顶回旧名）。
 */
@Injectable()
export class RosterWriterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  /**
   * 把一场比赛的全场玩家写进昵称表。
   *
   * @param playedAt 比赛开始时间（毫秒）。用它而不是 `now()` ——
   *                 否则重放老比赛会给老昵称打上今天的时间，「最新昵称」就错了。
   */
  async save(
    players: RosterPlayer[],
    playedAt: number | null,
  ): Promise<RosterSaveResult> {
    if (!players.length) return { total: 0, created: 0, updated: 0, users: 0, ops: 0 };

    const seen = playedAt ? new Date(playedAt) : new Date();
    const db = this.prisma.client;
    const ids = [...new Set(players.map((p) => p.pubgId))];

    // 一次查完这些人的历史行（通常每人 1~3 行）与 users 现状，避免 N 次单查
    const [existing, userRows] = await Promise.all([
      db.nicknameHistory.findMany({
        where: { pubgId: { in: ids } },
        select: {
          id: true,
          pubgId: true,
          nickname: true,
          firstSeenAt: true,
          lastSeenAt: true,
        },
      }),
      db.user.findMany({
        where: { pubgId: { in: ids } },
        select: { pubgId: true, nickname: true },
      }),
    ]);
    const byKey = new Map(existing.map((e) => [keyOf(e.pubgId, e.nickname), e]));
    const userNick = new Map(userRows.map((u) => [u.pubgId, u.nickname]));

    /**
     * 每个 id 的「最新昵称」候选。
     *
     * 从历史行起算，本场写入再覆盖一次 —— 这样重放老比赛时，
     * 旧名字不会盖掉更新的名字（比的是 `lastSeenAt`，不是写入顺序）。
     */
    const newest = new Map<string, { name: string; at: number }>();
    const bump = (pubgId: string, name: string, at: number) => {
      const cur = newest.get(pubgId);
      if (!cur || at >= cur.at) newest.set(pubgId, { name, at });
    };
    for (const e of existing) bump(e.pubgId, e.nickname, e.lastSeenAt.getTime());

    /**
     * 写入策略：**批量，而不是逐人一条**。
     *
     * ## 为什么改
     *
     * 原来每人一条 `create/update`（一场 30–70 条）+ 每人一条 `user.upsert`，
     * 一场比赛 ~140 条 Prisma 语句。每条要过一遍查询编译器、驻留 8–9KB 产物，
     * 实测存活堆 +1003KB/场（`docs/architecture.md §8.5`）。
     *
     * ## 单调性交给 SQL 的 where 条件
     *
     * 逐行比较 min/max 可以完全写进谓词：
     *
     * ```sql
     * UPDATE ... SET first_seen_at = ? WHERE (每对 id+name) AND first_seen_at > ?   -- 只前移
     * UPDATE ... SET last_seen_at  = ? WHERE (每对 id+name) AND last_seen_at  < ?   -- 只后移
     * ```
     *
     * 语义与逐行 `Math.min/Math.max` 完全一致，且重复执行/乱序执行仍然幂等。
     *
     * ## 语句数
     *
     * `createMany` + 2 条 `updateMany` + `users` 的 `createMany` + 按名字分组的
     * `updateMany`（通常 0~2 条）≈ **4~5 条/场**。
     */
    const toCreate: Array<{
      pubgId: string;
      nickname: string;
      firstSeenAt: Date;
      lastSeenAt: Date;
    }> = [];
    /** 需要在库里推进时间戳的 (id, name) 对；实际改不改由 where 条件裁决 */
    const toBump: Array<{ pubgId: string; nickname: string }> = [];
    const handled = new Set<string>();

    for (const p of players) {
      const k = keyOf(p.pubgId, p.nickname);
      if (handled.has(k)) continue; // 同一场重复出现（罕见）时保持幂等
      handled.add(k);

      const prev = byKey.get(k);
      if (!prev) {
        toCreate.push({
          pubgId: p.pubgId,
          nickname: p.nickname,
          firstSeenAt: seen,
          lastSeenAt: seen,
        });
        bump(p.pubgId, p.nickname, seen.getTime());
        continue;
      }

      // JS 侧只判断「要不要把它放进待更新名单」，真正的单调裁决在 where 里
      if (
        prev.firstSeenAt.getTime() > seen.getTime() ||
        prev.lastSeenAt.getTime() < seen.getTime()
      ) {
        toBump.push({ pubgId: p.pubgId, nickname: p.nickname });
      }
      bump(
        p.pubgId,
        p.nickname,
        Math.max(prev.lastSeenAt.getTime(), seen.getTime()),
      );
    }

    const ops: any[] = [];
    let created = toCreate.length;
    let updated = toBump.length;

    if (toCreate.length) {
      ops.push(db.nicknameHistory.createMany({ data: toCreate }));
    }
    if (toBump.length) {
      // 两条 updateMany 分别负责「first 只前移」「last 只后移」。
      // 不用 `$transaction([...])` 逐条：这里每条本身就是一条语句。
      ops.push(
        db.nicknameHistory.updateMany({
          where: { OR: toBump, firstSeenAt: { gt: seen } },
          data: { firstSeenAt: seen },
        }),
      );
      ops.push(
        db.nicknameHistory.updateMany({
          where: { OR: toBump, lastSeenAt: { lt: seen } },
          data: { lastSeenAt: seen },
        }),
      );
    }

    // `users.nickname`：缺行的批量插入；已存在但昵称变了的按「新名字」分组，
    // 一组一条 updateMany（同名的账号极少，通常 0~2 条语句）。
    const userCreates: Array<{ pubgId: string; nickname: string }> = [];
    const byNewName = new Map<string, string[]>();
    for (const [pubgId, cur] of newest) {
      if (isBot(pubgId)) continue;
      const prev = userNick.get(pubgId);
      if (prev === cur.name) continue;
      if (prev === undefined) {
        userCreates.push({ pubgId, nickname: cur.name });
      } else {
        const bucket = byNewName.get(cur.name) ?? [];
        bucket.push(pubgId);
        byNewName.set(cur.name, bucket);
      }
    }

    if (userCreates.length) {
      ops.push(db.user.createMany({ data: userCreates }));
    }
    for (const [name, idsWithName] of byNewName) {
      ops.push(
        db.user.updateMany({
          where: { pubgId: { in: idsWithName } },
          data: { nickname: name },
        }),
      );
    }

    const usersTouched = userCreates.length +
      [...byNewName.values()].reduce((n, arr) => n + arr.length, 0);

    // 几条语句一起提交（顺序无关：history 先写，users 的取值已在内存里算好）
    await db.$transaction(ops);

    return {
      total: players.length,
      created,
      updated,
      users: usersTouched,
      ops: ops.length,
    };
  }
}
