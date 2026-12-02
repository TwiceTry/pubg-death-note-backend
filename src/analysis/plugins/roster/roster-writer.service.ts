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

    const ops: any[] = [];
    let created = 0;
    let updated = 0;

    for (const p of players) {
      const prev = byKey.get(keyOf(p.pubgId, p.nickname));

      if (!prev) {
        ops.push(
          db.nicknameHistory.create({
            data: {
              pubgId: p.pubgId,
              nickname: p.nickname,
              firstSeenAt: seen,
              lastSeenAt: seen,
            },
          }),
        );
        created += 1;
        bump(p.pubgId, p.nickname, seen.getTime());
        continue;
      }

      // 单调：重放老比赛不能把时间戳改回去
      const first =
        prev.firstSeenAt.getTime() < seen.getTime() ? prev.firstSeenAt : seen;
      const last =
        prev.lastSeenAt.getTime() > seen.getTime() ? prev.lastSeenAt : seen;

      if (
        first.getTime() !== prev.firstSeenAt.getTime() ||
        last.getTime() !== prev.lastSeenAt.getTime()
      ) {
        ops.push(
          db.nicknameHistory.update({
            where: { id: prev.id },
            data: { firstSeenAt: first, lastSeenAt: last },
          }),
        );
        updated += 1;
      }
      bump(p.pubgId, p.nickname, last.getTime());
    }

    // `users.nickname` 只在「最新昵称变了」或「还没有这行」时写
    let usersTouched = 0;
    for (const [pubgId, cur] of newest) {
      if (isBot(pubgId)) continue;
      if (userNick.get(pubgId) === cur.name) continue;
      ops.push(
        db.user.upsert({
          where: { pubgId },
          update: { nickname: cur.name },
          create: { pubgId, nickname: cur.name },
        }),
      );
      usersTouched += 1;
    }

    // 数组式事务：一次性提交，比逐条 await 快一个数量级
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
