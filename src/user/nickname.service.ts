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
   * 记录一次「这个 id 现在叫这个名字」。
   *
   * 幂等：重复调用只会推进 `lastSeenAt`；重放老数据不会把 current 顶回去
   * （重算看的是时间，不是调用顺序）。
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

    // 1) 历史行：已存在就只推进 lastSeenAt
    await db.nicknameHistory.upsert({
      where: { pubgId_nickname: { pubgId: id, nickname: name } },
      update: { lastSeenAt: at },
      create: {
        pubgId: id,
        nickname: name,
        isCurrent: false, // 2) 里统一重算，不在这里猜
        firstSeenAt: at,
        lastSeenAt: at,
      },
    });

    // 2) 按时间重算 isCurrent（同一个 pubgId 只留一行 true）
    const ops = await refreshCurrentNicknameOps(db, id);
    await db.$transaction(ops);

    // 3) 过渡期双写：users 是 user_matches 的外键锚点，老代码还在读它的 nickname
    await db.user.upsert({
      where: { pubgId: id },
      update: { nickname: name },
      create: { pubgId: id, nickname: name },
    });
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
