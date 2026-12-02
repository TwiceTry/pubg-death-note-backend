/**
 * 昵称历史表（nickname_history）的「当前昵称」一致性工具。
 *
 * ## 背景
 *
 * 这张表是**全局**的：一个 pubgId 有多行历史昵称，但**有且只有一行**
 * `isCurrent = 1`。名册页靠 `WHERE isCurrent = 1` 直接取当前名，
 * 不再对 13 万行做「按时间排序取第一行」的子查询。
 *
 * ## 踩过的两个坑
 *
 * ① 清零的条件用了**局部作用域**
 *
 *    原来在分析管线里写：
 *      if (before !== undefined) { 清零所有 isCurrent }   // before 来自本 target 的 suspects
 *      INSERT ... isCurrent = 1
 *
 *    `before === undefined` 表达的是「**这个 target** 之前没见过他」，
 *    而不是「数据库里没有他的记录」。于是同一个人被两个 target 分析到时，
 *    两边都认为「首次接触」，都不清零 —— 结果两行 isCurrent 同时为 1。
 *    实测 31 个 pubgId 中招，且它们**全部**同时出现在两个 target 里。
 *
 * ② 写入不在事务内
 *
 *    `prisma.rawExecute()` 返回普通 Promise，塞进 `$transaction([...])`
 *    会**立即执行**而不参与事务，与同批次里的 updateMany 没有先后保证。
 *
 * ## 现在的规则
 *
 * 不再「置我刚写的那行为 1」，而是**按时间重算**：
 *    `lastSeenAt` 最大的那行是当前昵称，相同则 `id` 大的（后插入的）胜出。
 *
 * 这样是**幂等 + 声明式**的：
 *   · 多 target 先后写入 → 最后一个重算，结果正确
 *   · 重放老比赛 → 老昵称的 lastSeenAt 更早，current 不会倒退
 *   · 重复执行 → 结果不变
 *
 *   （实测原有 32 行的 `isCurrent=1` 指向了同 id 里更早的昵称 ——
 *     就是重放老比赛把 current 顶回去导致的。）
 */

/**
 * 返回「按时间重算某个 pubgId 当前昵称」所需的两条 SQL 操作。
 *
 * 返回数组可以直接展开进 `$transaction([...])`：
 * 用的是 `client.$executeRawUnsafe`（返回 PrismaPromise），
 * 而不是 `prisma.rawExecute`（普通 Promise，会脱离事务）。
 *
 * @param client PrismaService 实例或事务内的 tx
 * @param pubgId 要重算的账号 id
 */
export async function refreshCurrentNicknameOps(
  client: any,
  pubgId: string,
): Promise<any[]> {
  // 原来是两条手写 SQL：
  //   ① UPDATE ... SET isCurrent = 0 WHERE pubgId = ? AND isCurrent = 1
  //   ② UPDATE ... SET isCurrent = 1 WHERE id = (SELECT id ... ORDER BY lastSeenAt DESC, id DESC LIMIT 1)
  //
  // ② 用了子查询，Prisma 无法表达「UPDATE ... WHERE id = (SELECT ...)」，
  // 只能先查再改。这带来一个理论上的竞态：查询在事务外，拿到的 top.id 可能
  // 已被并发写入改掉。本项目 connection_limit=1、ingest 串行，风险很低；
  // 且 REFRESH_ALL_CURRENT_SQL 可随时全量重算修复。
  const top = await client.nicknameHistory.findFirst({
    where: { pubgId },
    orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });

  const ops: any[] = [
    // 不排除任何行：哪怕上一次写错了留下两行 1，这一步也会全部归零
    client.nicknameHistory.updateMany({
      where: { pubgId, isCurrent: true },
      data: { isCurrent: false },
    }),
  ];
  if (top) {
    ops.push(
      client.nicknameHistory.update({
        where: { id: top.id },
        data: { isCurrent: true },
      }),
    );
  }
  return ops;
}

/**
 * 全量重算（运维用）：把所有 pubgId 的 `isCurrent` 按时间规则重新标记一遍。
 *
 * 13.9 万行的窗口函数大约 1~2 秒，只在数据修复时手动跑。
 *
 * ```bash
 * sqlite3 prisma/dev.db "<下面的 SQL>"   # 或包进 node 脚本
 * ```
 *
 * **2026-11-29 跑过一次**：修了 7,532 个「有昵称历史但没有 current 行」的 pubgId
 * （它们导致管理端按当前名查不到人）。之后再出现同类脏数据，直接重跑。
 */
export const REFRESH_ALL_CURRENT_SQL = `
  UPDATE nickname_history
  SET is_current = CASE
    WHEN id = (
      SELECT id FROM nickname_history h2
      WHERE h2.pubg_id = nickname_history.pubg_id
      ORDER BY h2.last_seen_at DESC, h2.id DESC
      LIMIT 1
    ) THEN 1 ELSE 0
  END
`;

/**
 * 按 pubgId 批量取「当前昵称」。
 *
 * ## 为什么要有这个
 *
 * 昵称只有一个权威源：`nickname_history` 里 `isCurrent=1` 的那行。
 * 各处业务表**不该再存名字副本** —— 存了就会过时（实测 `sniper_suspects`
 * 有 143 条显示的是改名前的旧名）。
 *
 * 一次查一批（页面级 10~50 个 id），比每行各查一次快一个数量级。
 *
 * ## 取不到怎么办
 *
 * 返回的 Map 里没有这个 id —— 调用方自己决定降级（现在统一显示 `''`，
 * 前端会退化成「未知玩家」）。真正「一次都没采集过」的极少（4 个），
 * 大部分是 `isCurrent` 没裁决，跑一次 `REFRESH_ALL_CURRENT_SQL` 就好。
 */
export async function loadCurrentNicknames(
  client: any,
  pubgIds: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(pubgIds.filter(Boolean))];
  if (!ids.length) return out;

  const rows = (await client.nicknameHistory.findMany({
    where: { pubgId: { in: ids }, isCurrent: true },
    select: { pubgId: true, nickname: true },
  })) as Array<{ pubgId: string; nickname: string }>;

  for (const r of rows) out.set(r.pubgId, r.nickname);
  return out;
}
