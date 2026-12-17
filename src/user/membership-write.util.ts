/**
 * 「当前值 + 追加式历史」的共享内核（纯函数，不碰数据库）。
 *
 * 昵称（`nickname_history`）与战队（`player_clan_history`）是同一套结构：
 *
 * ```
 * users.nickname  / users.clan_id     当前值（权威）
 * xxx_history                         每次观测的 (owner, value, 时间窗)
 * ```
 *
 * 规则（唯一权威定义）：
 *
 * | 项 | 规则 |
 * |---|---|
 * | `firstSeenAt` | 只**前移**（取更早） |
 * | `lastSeenAt`  | 只**后移**（取更晚） |
 * | 当前值 | 历史里 `lastSeenAt` 最大的那行；**并列取 id 更大的** |
 *
 * 「并列取 id 更大」让 JS 结果与 SQL 的
 * `ORDER BY last_seen_at DESC, id DESC LIMIT 1` 恒等，可用一条查询校验全库。
 *
 * 调用方（`nickname-write.util.ts` / `clan-write.util.ts`）只做字段名映射，
 * 规则本身不要复制 —— 2026-12-16 之前昵称有三套独立实现，改一处漏两处。
 */

/** 库里已有的一行历史（id 用于并列裁决） */
export interface MembershipRow {
  id: number;
  ownerId: string;
  value: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

/** 一次「owner 在 at 时刻的 value」的观测 */
export interface MembershipObservation {
  ownerId: string;
  value: string;
  at: Date;
}

export interface MembershipWritePlan {
  /** 库里还没有的 (owner, value) 对 */
  toCreate: Array<{
    ownerId: string;
    value: string;
    firstSeenAt: Date;
    lastSeenAt: Date;
  }>;
  /**
   * 已存在、但时间窗需要推进的 (owner, value) 对。
   *
   * 写库时仍要带 `where ... gt/lt` 条件：并发/乱序下库里可能已被推得更远。
   */
  toBump: Array<{
    ownerId: string;
    value: string;
    firstSeenAt: Date;
    lastSeenAt: Date;
  }>;
  /**
   * 只「确保存在」、**不推进时间**的 (owner, value) 对。
   *
   * 用途：巡检发现改名/换战队时，把**旧值**归档，但旧值的 `lastSeenAt`
   * 语义是「最后一次真正观测到它的时间」，不能被巡检时刻刷掉
   * （否则新旧值时间戳相同，当前值只能靠 id 兜底）。
   *
   * 这些条目**不参与**当前值裁决。
   */
  toEnsure: Array<{ ownerId: string; value: string; at: Date }>;
  /** 每个 owner 的当前值（只含本次涉及的 owner） */
  currentValue: Map<string, string>;
}

/** 新建行的 id 视为 +∞（自增主键，一定比已有行大） */
const NEW_ROW_ID = Number.POSITIVE_INFINITY;

const pairKey = (ownerId: string, value: string) => `${ownerId}\u0000${value}`;

export function planMembershipWrites(
  existing: readonly MembershipRow[],
  observations: readonly MembershipObservation[],
  opts: {
    archiveOnly?: readonly { ownerId: string; value: string; at: Date }[];
  } = {},
): MembershipWritePlan {
  // ── 1. 观测去重：同一 (owner, value) 多次出现时取时间窗的并集 ──────
  const agg = new Map<
    string,
    { ownerId: string; value: string; first: Date; last: Date }
  >();
  for (const o of observations) {
    const ownerId = (o.ownerId ?? '').trim();
    const value = (o.value ?? '').trim();
    if (!ownerId || !value) continue;

    const k = pairKey(ownerId, value);
    const cur = agg.get(k);
    if (!cur) {
      agg.set(k, { ownerId, value, first: o.at, last: o.at });
    } else {
      if (o.at < cur.first) cur.first = o.at;
      if (o.at > cur.last) cur.last = o.at;
    }
  }

  // ── 2. 已有行索引 ────────────────────────────────────────────────
  const rowByKey = new Map<string, MembershipRow>();
  const best = new Map<string, { value: string; last: number; id: number }>();
  const consider = (ownerId: string, value: string, last: number, id: number) => {
    const cur = best.get(ownerId);
    if (!cur || last > cur.last || (last === cur.last && id > cur.id)) {
      best.set(ownerId, { value, last, id });
    }
  };

  for (const r of existing) {
    rowByKey.set(pairKey(r.ownerId, r.value), r);
    consider(r.ownerId, r.value, r.lastSeenAt.getTime(), r.id);
  }

  // ── 3. 逐对判定 create / bump，并更新当前值候选 ──────────────────
  const toCreate: MembershipWritePlan['toCreate'] = [];
  const toBump: MembershipWritePlan['toBump'] = [];

  for (const [k, o] of agg) {
    const row = rowByKey.get(k);

    if (!row) {
      toCreate.push({
        ownerId: o.ownerId,
        value: o.value,
        firstSeenAt: o.first,
        lastSeenAt: o.last,
      });
      // 新行的 id 最大 → 同时间戳下胜出
      consider(o.ownerId, o.value, o.last.getTime(), NEW_ROW_ID);
      continue;
    }

    const first = o.first < row.firstSeenAt ? o.first : row.firstSeenAt;
    const last = o.last > row.lastSeenAt ? o.last : row.lastSeenAt;
    if (first !== row.firstSeenAt || last !== row.lastSeenAt) {
      toBump.push({
        ownerId: o.ownerId,
        value: o.value,
        firstSeenAt: o.first,
        lastSeenAt: o.last,
      });
    }
    consider(o.ownerId, o.value, last.getTime(), row.id);
  }

  const currentValue = new Map<string, string>();
  for (const [ownerId, b] of best) currentValue.set(ownerId, b.value);

  // ── 4. 只归档不推进（巡检发现变化时的旧值）──────────────────────
  const toEnsure: MembershipWritePlan['toEnsure'] = [];
  for (const a of opts.archiveOnly ?? []) {
    const ownerId = (a.ownerId ?? '').trim();
    const value = (a.value ?? '').trim();
    if (!ownerId || !value) continue;
    if (rowByKey.has(pairKey(ownerId, value))) continue;
    if (toCreate.some((c) => c.ownerId === ownerId && c.value === value)) {
      continue;
    }
    toEnsure.push({ ownerId, value, at: a.at });
  }

  return { toCreate, toBump, toEnsure, currentValue };
}

/** 从一组历史行里挑出当前值（与 SQL 的 `ORDER BY last_seen_at DESC, id DESC LIMIT 1` 等价） */
export function pickCurrentValue(rows: readonly MembershipRow[]): string | null {
  let win: MembershipRow | null = null;
  for (const r of rows) {
    if (
      !win ||
      r.lastSeenAt.getTime() > win.lastSeenAt.getTime() ||
      (r.lastSeenAt.getTime() === win.lastSeenAt.getTime() && r.id > win.id)
    ) {
      win = r;
    }
  }
  return win?.value ?? null;
}