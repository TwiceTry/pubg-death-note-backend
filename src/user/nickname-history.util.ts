/**
 * 当前昵称的读取工具。
 *
 * ## 口径（2026-12 起）
 *
 * | 表 | 角色 |
 * |---|---|
 * | `users.nickname` | **当前昵称的权威来源**（一个账号一行） |
 * | `nickname_history` | **历史**：某个名字在什么时间出现过（追加式，无 isCurrent） |
 *
 * 所以「取当前昵称」= 读 `users`，读不到才回退到历史表里 `lastSeenAt` 最大的那行。
 *
 * ## 为什么不再有 isCurrent
 *
 * 原来历史表用 `isCurrent = 1` 标记「当前那行」，和 `users.nickname` 形成**两份可写副本**：
 * 老方法只更新 users、新方法只更新 history，于是管理端读一边、接口读另一边，
 * 出现「新建的玩家显示 Unknown」「接口昵称和页面不一致」。
 * 而且 isCurrent 需要「每次写入后按时间重算一遍」，本身就是 bug 温床
 * （历史上出现过 7000+ 个 pubgId 没有 current 行、以及 31 个 pubgId 有两行 current）。
 *
 * 现在 current 只在 `users` 里维护（写入统一走 `NicknameService.record()`），
 * 历史表只管追加，不再参与裁决。
 */

/**
 * 按 pubgId 批量取「当前昵称」。
 *
 * 1. 先查 `users`（权威）
 * 2. 对 users 里没有的 id，回退到 `nickname_history` 里 `lastSeenAt` 最大的那行
 *    （正常情况很少：写入路径会同时维护 users，这里只是兜底）
 *
 * 返回的 Map 里没有这个 id = 真的一次都没见过，调用方自己降级显示。
 */
import { chunkIdsIn } from '../common/query-shape.util';

export async function loadCurrentNicknames(
  client: any,
  pubgIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(pubgIds.filter(Boolean))];
  if (!ids.length) return out;

  // `in` 固定分块（不足补哨兵）：调用方给的 id 数量随页面/批次变化，
  // 不分块会让 Prisma 的 query plan cache key 跟着长度抖动。
  for (const chunk of chunkIdsIn(ids)) {
    const users = (await client.user.findMany({
      where: { pubgId: { in: chunk } },
      select: { pubgId: true, nickname: true },
    })) as Array<{ pubgId: string; nickname: string }>;
    for (const u of users) if (u.nickname) out.set(u.pubgId, u.nickname);
  }

  const missing = ids.filter((id) => !out.has(id));
  if (missing.length > 0) {
    // 按 lastSeenAt 倒序取，同一个 id 先到的那行就是最新的
    for (const chunk of chunkIdsIn(missing)) {
      const rows = (await client.nicknameHistory.findMany({
        where: { pubgId: { in: chunk } },
        orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
        select: { pubgId: true, nickname: true },
      })) as Array<{ pubgId: string; nickname: string }>;
      for (const r of rows) if (!out.has(r.pubgId)) out.set(r.pubgId, r.nickname);
    }
  }

  return out;
}
