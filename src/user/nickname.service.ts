import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { loadCurrentNicknames } from './nickname-history.util';

/**
 * 昵称的唯一读写入口。
 *
 * ## 两张表的分工（2026-12 定稿）
 *
 * | 表 | 角色 | 内容 |
 * |---|---|---|
 * | `users.nickname` | **当前昵称权威** | 一个账号一行，永远是最新名字 |
 * | `nickname_history` | **历史** | `(pubgId, nickname)` 多行 + 首次/最近出现时间 |
 *
 * 原来历史表还有 `isCurrent` 标记，和 `users.nickname` 重复 —— 已经删掉：
 * 当前昵称只存在 users 里，历史表只追加、不裁决。
 *
 * `users` 表**不能删**：`user_matches.user_id`、`death_note_generations.user_id`、
 * `tasks.user_id` 都指向它（前两个 Cascade、tasks 是 SetNull）。
 *
 * ## 写入规则
 *
 * `record()` 做三件事，顺序不能反：
 * 1. upsert 历史行（唯一键 `pubgId + nickname`），把 `lastSeenAt` 推到这次见到的时间
 *    （`firstSeenAt` 只前移、`lastSeenAt` 只后移 —— 重放老比赛不会把时间轴拉回去）
 * 2. 取该 id 历史里 `lastSeenAt` 最大的那行作为「当前昵称」
 * 3. 写进 `users.nickname`（**不用入参**：解析老比赛时入参可能是旧名）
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
      create: { pubgId: id, nickname: name, firstSeenAt: at, lastSeenAt: at },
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
    }
  }

  /**
   * 批量取「当前昵称」。
   *
   * 权威是 `users.nickname`；users 里没有的 id 回退到历史表最新一行
   * （见 `loadCurrentNicknames`）。返回的 Map 里没有 = 真没见过。
   */
  async currentNames(pubgIds: string[]): Promise<Map<string, string>> {
    return loadCurrentNicknames(this.prisma.client, pubgIds);
  }

  /** 单个账号的当前昵称；查不到返回 null（调用方自己兜底） */
  async currentName(pubgId: string): Promise<string | null> {
    const map = await this.currentNames([pubgId]);
    return map.get(pubgId) ?? null;
  }
}
