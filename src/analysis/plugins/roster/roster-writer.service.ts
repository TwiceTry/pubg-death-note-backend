import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { DualOutputLoggerService } from '../../../common/dual-output-logger.service';
import { chunkIdsIn, chunkOrPairs } from '../../../common/query-shape.util';
import { planNicknameWrites } from '../../../user/nickname-write.util';

/**
 * `in` / `OR` 的固定分块大小。
 *
 * 必须和 query-shape.util 的约定一致（长度固定 → SQL 形状固定）。
 * 100 对 SQLite 的参数上限（999）也安全：OR 分块是 100×(2 列)=200 个参数。
 */
const ROSTER_IN_CHUNK = 100;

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

    // 一次查完这些人的历史行（通常每人 1~3 行）与 users 现状，避免 N 次单查。
    // `in` 列表固定分块（不足补哨兵）：数组长度进入 Prisma 的 query plan cache key，
    // 每场人数不同 → 每场一个新 key（见 query-shape.util.ts）。
    const existing: Array<{
      id: number;
      pubgId: string;
      nickname: string;
      firstSeenAt: Date;
      lastSeenAt: Date;
    }> = [];
    const userRows: Array<{ pubgId: string; nickname: string | null }> = [];
    for (const chunk of chunkIdsIn(ids)) {
      const [e, u] = await Promise.all([
        db.nicknameHistory.findMany({
          where: { pubgId: { in: chunk } },
          select: {
            id: true,
            pubgId: true,
            nickname: true,
            firstSeenAt: true,
            lastSeenAt: true,
          },
        }),
        db.user.findMany({
          where: { pubgId: { in: chunk } },
          select: { pubgId: true, nickname: true },
        }),
      ]);
      existing.push(...e);
      userRows.push(...u);
    }
    const userNick = new Map(userRows.map((u) => [u.pubgId, u.nickname]));

    /**
     * 写入策略：**批量，而不是逐人一条**。
     *
     * ## 规则不在这里
     *
     * 「firstSeen 只前移 / lastSeen 只后移 / 当前名取 lastSeenAt 最大（并列取 id 更大）」
     * 的唯一实现是 `src/user/nickname-write.util.ts` 的 `planNicknameWrites()` ——
     * `NicknameService.record()`（单条）和 `ScheduledTask` 的昵称巡检共用同一份。
     * 这里只负责把计划**批量**落库（2026-12-16 统一，见 coexistence-audit H1）。
     *
     * ## 为什么必须批量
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
    const plan = planNicknameWrites(
      existing,
      players.map((p) => ({ pubgId: p.pubgId, nickname: p.nickname, at: seen })),
    );
    const { toCreate, toBump } = plan;

    const created = toCreate.length;
    const updated = toBump.length;
    let ops = 0;

    // `users.nickname`：缺行的批量插入；已存在但昵称变了的按「新名字」分组，
    // 一组一条 updateMany（同名的账号极少，通常 0~2 条语句）。
    //
    // ⚠️ 机器人（`Monster.*`）**不写 users**：它们出现在遥测里但不是玩家，
    // 写进 users 会让「玩家数」失真。历史表则保留（那是原始观测）。
    const userCreates: Array<{ pubgId: string; nickname: string }> = [];
    const byNewName = new Map<string, string[]>();
    for (const [pubgId, curName] of plan.currentName) {
      if (isBot(pubgId)) continue;
      const prev = userNick.get(pubgId);
      if (prev === curName) continue;
      if (prev === undefined) {
        userCreates.push({ pubgId, nickname: curName });
      } else {
        const bucket = byNewName.get(curName) ?? [];
        bucket.push(pubgId);
        byNewName.set(curName, bucket);
      }
    }

    const usersTouched = userCreates.length +
      [...byNewName.values()].reduce((n, arr) => n + arr.length, 0);

    /**
     * 交互式事务（**不是** `$transaction([...])`）。
     *
     * ⚠️ 数组式事务会把「batch 里 query 的数量」算进 query plan cache 的 key。
     * `toCreate / toBump / byNewName` 的数量每场都不同（一场 30~70 人），
     * 于是每场新增一批 plan 条目 —— 2026-12-03 的堆快照里实测 ~1.7MB/场
     * （见 docs/architecture.md §8.5；sniper 的 persist 也踩过同一个坑）。
     *
     * 交互式事务里每条都是**单条 createMany / updateMany**，循环次数不进 SQL 形状。
     * 同时 `OR: toBump` / `in: idsWithName` 也按固定大小分块（不足补哨兵）。
     */
    // 注意：这里所有观测的时间都是同一个 `seen`（一场比赛一个时间点），
    // 所以 OR 分块用 `seen` 做谓词边界是对的；若将来改成「跨场批量」，
    // 必须按 pair 各自的时间分桶，不能再用单个 `seen`。
    const bumpChunks = chunkOrPairs(
      toBump.map((b) => ({ pubgId: b.pubgId, nickname: b.nickname })),
      ROSTER_IN_CHUNK,
    );
    await db.$transaction(async (tx) => {
      if (toCreate.length) {
        await tx.nicknameHistory.createMany({ data: toCreate });
        ops++;
      }
      // 每条 updateMany 分别负责「first 只前移」「last 只后移」（顺序无关）
      for (const chunk of bumpChunks) {
        await tx.nicknameHistory.updateMany({
          where: { OR: chunk, firstSeenAt: { gt: seen } },
          data: { firstSeenAt: seen },
        });
        await tx.nicknameHistory.updateMany({
          where: { OR: chunk, lastSeenAt: { lt: seen } },
          data: { lastSeenAt: seen },
        });
        ops += 2;
      }
      if (userCreates.length) {
        await tx.user.createMany({ data: userCreates });
        ops++;
      }
      for (const [name, idsWithName] of byNewName) {
        for (const chunk of chunkIdsIn(idsWithName, ROSTER_IN_CHUNK)) {
          await tx.user.updateMany({
            where: { pubgId: { in: chunk } },
            data: { nickname: name },
          });
          ops++;
        }
      }
    });

    return {
      total: players.length,
      created,
      updated,
      users: usersTouched,
      ops,
    };
  }
}
