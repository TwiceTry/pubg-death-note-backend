import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../prisma/prisma.service';
import { DualOutputLoggerService } from '../../../common/dual-output-logger.service';
import { refreshCurrentNicknameOps } from '../../../user/nickname-history.util';

export interface RosterPlayer {
  pubgId: string;
  nickname: string;
}

export interface RosterSaveResult {
  /** 本场采到的玩家数 */
  total: number;
  created: number;
  updated: number;
  /** 实际写了几条 SQL（含 refresh），排查性能用 */
  ops: number;
}

/**
 * `nickname_history` 的写入层。
 *
 * ## 数据从哪来
 *
 * `LogMatchStart.characters` —— 一场比赛的全场玩家（`accountId` + `name`）。
 * 这是**唯一完整**的来源：其他事件（位置/击杀）只覆盖「出现过的」，漏掉挂机、
 * 中途掉线、以及没和任何人交火的。
 *
 * ## 为什么从 sniping 搬出来
 *
 * 原来这段在 `sniping-ingest.service.ts` 里，有四个问题：
 *
 * ```
 * 覆盖    只记「接触过的人」—— 100 人的场可能只记 10 个
 * 依附    关掉 sniping，昵称历史就永久停更
 * 时机    昵称是基础事实，不该由「怀疑别人是不是挂」的分析顺手记
 * 职责    采集归采集，分析归分析
 * ```
 *
 * ## 单调时间戳
 *
 * `firstSeenAt` 取更早的、`lastSeenAt` 取更晚的 —— **重放老比赛不能把时间戳改回去**。
 * 两个都没变就不写（重放整场时大部分是这种情况）。
 */
@Injectable()
export class RosterWriterService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  /**
   * 把一场比赛的全场玩家写进 `nickname_history`。
   *
   * @param playedAt 比赛开始时间（毫秒）。用它而不是 `now()` ——
   *                 否则重放老比赛会给老昵称打上今天的时间，`isCurrent` 就裁决错了。
   */
  async save(
    players: RosterPlayer[],
    playedAt: number | null,
  ): Promise<RosterSaveResult> {
    if (!players.length) return { total: 0, created: 0, updated: 0, ops: 0 };

    const seen = playedAt ? new Date(playedAt) : new Date();
    const db = this.prisma.client;
    const ids = [...new Set(players.map((p) => p.pubgId))];

    // 一次查完这些人的所有历史昵称（通常每人 1~3 行），避免 N 次 findUnique
    const existing = await db.nicknameHistory.findMany({
      where: { pubgId: { in: ids } },
      select: {
        id: true,
        pubgId: true,
        nickname: true,
        isCurrent: true,
        firstSeenAt: true,
        lastSeenAt: true,
      },
    });
    const byKey = new Map(
      existing.map((e) => [`${e.pubgId}\u0000${e.nickname}`, e]),
    );

    /**
     * 已经有 current 行的人。
     *
     * 没有的那些**必须**重算 —— 否则这个 pubgId 在任何「按当前昵称查」的地方
     * 都不存在（管理端搜不到、名册页显示旧名）。
     *
     * 这类脏数据历史上攒了 7000+ 条（早期 `isCurrent` 没统一裁决时留下的），
     * 「只刷变化过的人」会把它们永久留着。顺手自愈的成本几乎为零 ——
     * `existing` 本来就已经查出来了。
     */
    const hasCurrent = new Set(
      existing.filter((e) => e.isCurrent).map((e) => e.pubgId),
    );

    const ops: unknown[] = [];
    /** 需要重算 isCurrent 的人：有新行、时间戳变了、或者压根没有 current 行 */
    const dirty = new Set<string>(ids.filter((id) => !hasCurrent.has(id)));
    let created = 0;
    let updated = 0;

    for (const p of players) {
      const prev = byKey.get(`${p.pubgId}\u0000${p.nickname}`);

      if (!prev) {
        // 新行先按 false 写，紧接着由 refreshCurrentNicknameOps 统一裁决
        ops.push(
          db.nicknameHistory.create({
            data: {
              pubgId: p.pubgId,
              nickname: p.nickname,
              isCurrent: false,
              firstSeenAt: seen,
              lastSeenAt: seen,
            },
          }),
        );
        created += 1;
        dirty.add(p.pubgId);
      } else {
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
          dirty.add(p.pubgId);
        }
      }
    }

    // 只对**变化过的人**重算当前昵称（每人两条 UPDATE）。
    //
    // 全量算的话，98 人一场要 196 条 SQL —— 实测 240ms；
    // 只算变化的，热路径（0 新 0 改）降到 ~10ms。
    // `isCurrent` 本来就只在「有新昵称 / 时间戳变了」时需要重算。
    for (const id of dirty) {
      ops.push(...(await refreshCurrentNicknameOps(db, id)));
    }

    // 数组式事务：一次性提交，比逐条 await 快一个数量级
    await db.$transaction(ops as never[]);

    return { total: players.length, created, updated, ops: ops.length };
  }
}
