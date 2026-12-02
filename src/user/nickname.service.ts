import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { refreshCurrentNicknameOps } from './nickname-history.util';

/**
 * 昵称的唯一读写入口。
 *
 * ## 为什么要有这个服务
 *
 * 同一个「当前昵称」现在有两份：
 *
 * | 表 | 谁写 | 特点 |
 * |---|---|---|
 * | `users.nickname` | 调官方接口的地方（user.service） | 一行一个 id，最后一次 API 的结果 |
 * | `nickname_history` | 分析管线 / 名册 / 巡检 | 多行历史 + `isCurrent` 标记，按 `lastSeenAt` 重算 |
 *
 * 两份就会不一致：老代码读 `users`、新代码读 `nickname_history`，
 * 于是「管理端显示 Unknown / 和接口不一致」这类问题反复出现。
 *
 * **口径统一为 `nickname_history`**（`isCurrent = 1` 那行）：
 * 它天然表达「最新昵称」，且改名历史都在里面。
 *
 * 注意 `users` 表**不能删**：`user_matches.user_id` 外键指向 `users.pubg_id`。
 * 所以 `users.nickname` 降级为**过渡期的冗余副本**（双写，只为还没迁移的老读者），
 * 新代码一律不要再直接读它 —— 用 `currentNames()`。
 *
 * ## 写入规则
 *
 * `record()` 做三件事，顺序不能反：
 * 1. upsert 历史行（唯一键 `pubgId + nickname`），把 `lastSeenAt` 推到这次见到的时间
 * 2. 按 `lastSeenAt` 重算 `isCurrent`（`refreshCurrentNicknameOps`，幂等）
 * 3. 双写 `users.nickname`（外键锚点 + 老读者）
 */
@Injectable()
export class NicknameService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * 记录一次「这个 id 在 `at` 时刻叫这个名字」。
   *
   * ## 时间语义（重放老比赛时必须成立）
   *
   * 解析比赛数据时**经常会重复遇到** `(pubgId, nickname)` 这同一对：
   * 重放旧比赛、增量补历史场次、同一场被多个目标分析到。
   * 所以两列都不能“覆盖”，只能往两端推：
   *
   * | 列 | 语义 | 写法 |
   * |---|---|---|
   * | `firstSeenAt` | 这个名字**最早**一次出现 | 只在更早时前移（min） |
   * | `lastSeenAt` | 这个名字**最晚**一次出现 | 只在更晚时后移（max） |
   *
   * 这样重放 2024 年的比赛不会把 `lastSeenAt` 拉回去，历史时间轴始终单调。
   *
   * ## `users.nickname` 该写谁
   *
   * 写完历史后**不直接用入参**更新 `users`，而是取该 pubgId 历史里
   * `lastSeenAt` 最大的那行 —— 因为：
   *
   * - 解析老比赛（昵称还是旧的）时，`users` 不该被改回旧名
   * - 并发/乱序写入时，只有「时间上最新」的那次能决定当前昵称
   *
   * 也就是说：`users.nickname` 恒等于「该 id 历史中 lastSeenAt 最大的昵称」，
   * 两条写入路径不会打架。
   */
  async record(
    pubgId: string,
    nickname: string,
    at: Date = new Date(),
  ): Promise<void> {
    const id = (pubgId || '').trim();
    const name = (nickname || '').trim();
    if (!id || !name) return;

    const db = this.prisma.client;

    // 1) 历史行：先保证存在（更新用空 payload，时间在下面按 min/max 推）
    await db.nicknameHistory.upsert({
      where: { pubgId_nickname: { pubgId: id, nickname: name } },
      update: {},
      create: {
        pubgId: id,
        nickname: name,
        isCurrent: false, // 这个标记马上会被移除，见 docs/database.md
        firstSeenAt: at,
        lastSeenAt: at,
      },
    });

    // 2) 只前移 firstSeenAt、只后移 lastSeenAt —— 带条件更新，天然幂等
    await db.nicknameHistory.updateMany({
      where: { pubgId: id, nickname: name, firstSeenAt: { gt: at } },
      data: { firstSeenAt: at },
    });
    await db.nicknameHistory.updateMany({
      where: { pubgId: id, nickname: name, lastSeenAt: { lt: at } },
      data: { lastSeenAt: at },
    });

    // 3) 当前昵称 = 历史里 lastSeenAt 最大的那行（并列取后插入的）
    const newest = await db.nicknameHistory.findFirst({
      where: { pubgId: id },
      orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
      select: { id: true, nickname: true },
    });
    if (newest) {
      // `users` 是「最新昵称」的权威表：任何见过的账号都该有一行
      await db.user.upsert({
        where: { pubgId: id },
        update: { nickname: newest.nickname },
        create: { pubgId: id, nickname: newest.nickname },
      });
      // 过渡期：isCurrent 还没从 schema 里删掉，先保持一致
      const ops = await refreshCurrentNicknameOps(db, id);
      await db.$transaction(ops);
    }
  }

  /**
   * 批量取「当前昵称」。
   *
   * 优先级：`nickname_history.isCurrent` → `users.nickname`（迁移期兜底）。
   * 都没有就**不放进 Map**，由调用方决定兜底显示（通常是 accountId 短码）。
   */
  async currentNames(pubgIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set((pubgIds || []).filter(Boolean))];
    const out = new Map<string, string>();
    if (ids.length === 0) return out;

    const db = this.prisma.client;

    const rows = await db.nicknameHistory.findMany({
      where: { pubgId: { in: ids }, isCurrent: true },
      select: { pubgId: true, nickname: true },
    });
    for (const r of rows) out.set(r.pubgId, r.nickname);

    // 迁移期兜底：历史表里还没有这个人的记录（比如刚建、还没分析过）
    const missing = ids.filter((id) => !out.has(id));
    if (missing.length > 0) {
      const users = await db.user.findMany({
        where: { pubgId: { in: missing } },
        select: { pubgId: true, nickname: true },
      });
      for (const u of users) if (u.nickname) out.set(u.pubgId, u.nickname);
    }

    return out;
  }

  /** 单个账号的当前昵称；查不到返回 null（调用方自己兜底） */
  async currentName(pubgId: string): Promise<string | null> {
    const map = await this.currentNames([pubgId]);
    return map.get(pubgId) ?? null;
  }
}
