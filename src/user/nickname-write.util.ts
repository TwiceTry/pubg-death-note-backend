/**
 * 昵称写入的**共享内核**（纯函数，不碰数据库）。
 *
 * ## 为什么需要它
 *
 * 2026-12-16 之前的并存审计（`docs/coexistence-audit.md` H1）发现同一套规则
 * 被独立实现了三遍：
 *
 * ```
 * NicknameService.record()        单条：upsert + 条件 updateMany + 取最新 + upsert users
 * RosterWriterService             批量：createMany + 2×updateMany + 按名字分组 updateMany
 * ScheduledTask.nickname_refresh  巡检：交互事务里再写一遍
 * ```
 *
 * 三份都在维护「firstSeen 只前移 / lastSeen 只后移 / 当前名取 lastSeenAt 最大」，
 * 任何一次规则微调都可能只改一处。现在规则只在这里，三处都调它。
 *
 * ## 规则（唯一权威定义）
 *
 * | 项 | 规则 |
 * |---|---|
 * | `nickname_history.firstSeenAt` | 只**前移**（取更早） |
 * | `nickname_history.lastSeenAt` | 只**后移**（取更晚） |
 * | `users.nickname` | 该 pubgId 历史里 `lastSeenAt` 最大的那行的名字；**并列取 id 更大的** |
 *
 * 「并列取 id 更大」是刻意的：这样 `users.nickname` 与「按 (lastSeenAt desc, id desc)
 * 排序取第一行」的 SQL 结果**恒等**，可以用一条查询校验全库一致性
 * （`tools/check-nickname-invariant.mjs`）。新建的行 id 最大，所以「本次新见到的名字」
 * 在同时间戳下会赢 —— 与直觉一致。
 *
 * ## 不做的事
 *
 * 不判断机器人（`Monster.*`）。那是 roster 的业务规则，调用方自己过滤。
 */

/** 库里已有的一行历史 */
export interface HistoryRow {
  id: number;
  pubgId: string;
  nickname: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

/** 一次「这个 id 在 at 时刻叫这个名字」的观测 */
export interface NicknameObservation {
  pubgId: string;
  nickname: string;
  at: Date;
}

export interface NicknameWritePlan {
  /** 库里还没有的 (id, name) 对，需要 create */
  toCreate: Array<{
    pubgId: string;
    nickname: string;
    firstSeenAt: Date;
    lastSeenAt: Date;
  }>;
  /**
   * 已存在、但时间窗需要推进的 (id, name) 对。
   *
   * `firstSeenAt` / `lastSeenAt` 是**本次观测**的时间窗；写库时仍要带
   * `where ... gt/lt` 条件，因为并发/乱序下库里可能已被别人推得更远。
   */
  toBump: Array<{
    pubgId: string;
    nickname: string;
    firstSeenAt: Date;
    lastSeenAt: Date;
  }>;
  /**
   * 只「确保存在」、**不推进时间**的 (id, name) 对。
   *
   * 用途：昵称巡检发现改名时，要把**旧名**归档进历史，但它的
   * `lastSeenAt` 语义是「最后一次用这个名字打比赛的时间」，不能被巡检时刻刷掉
   * （否则新旧名时间戳相同，当前名裁决只能靠 id 兜底 —— 2026-11 踩过）。
   *
   * 这些条目**不参与**当前名裁决。
   */
  toEnsure: Array<{
    pubgId: string;
    nickname: string;
    at: Date;
  }>;
  /**
   * 每个 pubgId 的「当前昵称」。
   *
   * 只包含**本次涉及的** pubgId；调用方据此决定 `users.nickname` 写什么。
   */
  currentName: Map<string, string>;
}

/** 新建行的 id 视为 +∞（自增主键，一定比已有行大） */
const NEW_ROW_ID = Number.POSITIVE_INFINITY;

const pairKey = (pubgId: string, nickname: string) =>
  `${pubgId}\u0000${nickname}`;

/**
 * 计算写入计划。
 *
 * @param existing 这些 pubgId 在 `nickname_history` 里的**全部**已有行
 *                 （调用方按 pubgId 范围查好传进来；不要只传本场的）
 * @param observations 本次观测到的 (id, name, at)，可重复
 * @param opts.archiveOnly 只归档、不推进时间、不参与当前名裁决的 (id, name)
 *                         （昵称巡检归档旧名用，见 `NicknameWritePlan.toEnsure`）
 */
export function planNicknameWrites(
  existing: readonly HistoryRow[],
  observations: readonly NicknameObservation[],
  opts: { archiveOnly?: readonly { pubgId: string; nickname: string; at: Date }[] } = {},
): NicknameWritePlan {
  // ── 1. 观测去重：同一 (id, name) 多次出现时取时间窗的并集 ──────────
  const agg = new Map<
    string,
    { pubgId: string; nickname: string; first: Date; last: Date }
  >();
  for (const o of observations) {
    const pubgId = (o.pubgId ?? '').trim();
    const nickname = (o.nickname ?? '').trim();
    if (!pubgId || !nickname) continue; // 空值直接丢弃（与原实现一致）

    const k = pairKey(pubgId, nickname);
    const cur = agg.get(k);
    if (!cur) {
      agg.set(k, { pubgId, nickname, first: o.at, last: o.at });
    } else {
      if (o.at < cur.first) cur.first = o.at;
      if (o.at > cur.last) cur.last = o.at;
    }
  }

  // ── 2. 已有行索引 ────────────────────────────────────────────────
  const rowByKey = new Map<string, HistoryRow>();
  /** pubgId -> 该 id 当前最优候选（名字 + 排序键） */
  const best = new Map<string, { name: string; last: number; id: number }>();
  const consider = (pubgId: string, name: string, last: number, id: number) => {
    const cur = best.get(pubgId);
    if (!cur || last > cur.last || (last === cur.last && id > cur.id)) {
      best.set(pubgId, { name, last, id });
    }
  };

  for (const r of existing) {
    rowByKey.set(pairKey(r.pubgId, r.nickname), r);
    consider(r.pubgId, r.nickname, r.lastSeenAt.getTime(), r.id);
  }

  // ── 3. 逐对判定 create / bump，并更新当前名候选 ──────────────────
  const toCreate: NicknameWritePlan['toCreate'] = [];
  const toBump: NicknameWritePlan['toBump'] = [];

  for (const [k, o] of agg) {
    const row = rowByKey.get(k);

    if (!row) {
      toCreate.push({
        pubgId: o.pubgId,
        nickname: o.nickname,
        firstSeenAt: o.first,
        lastSeenAt: o.last,
      });
      // 新行的 id 最大 → 同时间戳下胜出
      consider(o.pubgId, o.nickname, o.last.getTime(), NEW_ROW_ID);
      continue;
    }

    const first = o.first < row.firstSeenAt ? o.first : row.firstSeenAt;
    const last = o.last > row.lastSeenAt ? o.last : row.lastSeenAt;
    if (first !== row.firstSeenAt || last !== row.lastSeenAt) {
      toBump.push({
        pubgId: o.pubgId,
        nickname: o.nickname,
        firstSeenAt: o.first,
        lastSeenAt: o.last,
      });
    }
    // 推进后的时间参与当前名裁决（id 不变）
    consider(o.pubgId, o.nickname, last.getTime(), row.id);
  }

  const currentName = new Map<string, string>();
  for (const [pubgId, b] of best) currentName.set(pubgId, b.name);

  // ── 4. 只归档不推进（巡检发现改名时的旧名）──────────────────────
  const toEnsure: NicknameWritePlan['toEnsure'] = [];
  for (const a of opts.archiveOnly ?? []) {
    const pubgId = (a.pubgId ?? '').trim();
    const nickname = (a.nickname ?? '').trim();
    if (!pubgId || !nickname) continue;
    if (rowByKey.has(pairKey(pubgId, nickname))) continue; // 已存在，什么都不做
    if (toCreate.some((c) => c.pubgId === pubgId && c.nickname === nickname)) {
      continue;
    }
    toEnsure.push({ pubgId, nickname, at: a.at });
  }

  return { toCreate, toBump, toEnsure, currentName };
}

/**
 * 从一组历史行里挑出「当前昵称」。
 *
 * 与 SQL 的 `ORDER BY last_seen_at DESC, id DESC LIMIT 1` 等价 —— 校验脚本
 * （`tools/check-nickname-invariant.mjs`）用它做离线比对。
 */
export function pickCurrentName(rows: readonly HistoryRow[]): string | null {
  let win: HistoryRow | null = null;
  for (const r of rows) {
    if (
      !win ||
      r.lastSeenAt.getTime() > win.lastSeenAt.getTime() ||
      (r.lastSeenAt.getTime() === win.lastSeenAt.getTime() && r.id > win.id)
    ) {
      win = r;
    }
  }
  return win?.nickname ?? null;
}
