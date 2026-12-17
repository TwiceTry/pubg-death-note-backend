/**
 * 玩家 / 战队「快照式历史」的唯一内核（纯函数，不碰数据库）。
 *
 * ## 模型
 *
 * ```
 * users  / clans             当前值（权威，一行一个实体）
 * user_info_history          每次「有字段变了」之后的完整快照 + 变化明细
 * clan_info_history          同上（战队资料）
 * ```
 *
 * ## 规则（唯一权威定义）
 *
 * | 项 | 规则 |
 * |---|---|
 * | 写不写 | **任何被跟踪字段发生变化**才写；没变化不写（不是每轮都留痕） |
 * | 首次 | `prev === null` → 写基线行，`changes = '{}'` |
 * | 变化明细 | `{"nickname":{"from":"A","to":"B"}}`，可含多个字段 |
 * | 空值归一 | `''` 一律当作 `null`（避免 `''` 与 `null` 反复判成变化） |
 * | 时间 | `observedAt` 是**观测时刻**，不是真实改名时刻（官方不提供） |
 *
 * 之所以快照而不是「字段级一行一字段」：
 * - 一次巡检可能同时改昵称 + 战队 + 封禁 → 快照 1 行，字段级 3 行；
 * - `nickname` 要支持 `LIKE`（狙击用曾用名查人），必须是独立列，放 JSON 里查不了。
 *
 * 调用方（`nickname.service` / `player-profile.service` / `clan.service`）
 * 只负责「读当前值 → 调这里 → 按结果写库」，**不要复制规则**。
 */

/** 玩家被跟踪的字段 */
export interface PlayerSnapshot {
  nickname: string;
  clanId: string | null;
  banType: string | null;
  shardId: string | null;
}

/** 战队被跟踪的字段 */
export interface ClanSnapshot {
  name: string | null;
  tag: string | null;
  level: number | null;
  memberCount: number | null;
}

export interface FieldChange {
  from: string | number | null;
  to: string | number | null;
}

export type ChangeMap = Record<string, FieldChange>;

export interface HistoryPlan {
  /** 变化后的完整快照（写库用） */
  changes: string;
  /** 变了哪些字段（便于日志/统计） */
  changedFields: string[];
  /** 是否基线行（首次入库） */
  isBaseline: boolean;
}

/** 空串归一成 null；数字原样 */
function norm(v: string | number | null | undefined): string | number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') {
    const t = v.trim();
    return t === '' ? null : t;
  }
  return v;
}

function diffMap<T extends object>(prev: T, next: T): ChangeMap {
  const out: ChangeMap = {};
  const p = prev as Record<string, string | number | null>;
  const n = next as Record<string, string | number | null>;
  for (const key of Object.keys(n)) {
    const a = norm(p[key]);
    const b = norm(n[key]);
    if (a === b) continue;
    out[key] = { from: a, to: b };
  }
  return out;
}

/**
 * 玩家信息变化计划。
 *
 * @param prev 库里的当前快照；`null` = 该玩家还没有任何历史（首次入库）
 * @param next 刚观测到的快照
 * @returns `null` 表示没有变化（调用方只更新巡检时间，不写历史）
 */
export function planPlayerHistory(
  prev: PlayerSnapshot | null,
  next: PlayerSnapshot,
): HistoryPlan | null {
  const normalized: PlayerSnapshot = {
    nickname: (next.nickname ?? '').trim(),
    clanId: (norm(next.clanId) as string | null) ?? null,
    banType: (norm(next.banType) as string | null) ?? null,
    shardId: (norm(next.shardId) as string | null) ?? null,
  };

  if (!prev) {
    return { changes: '{}', changedFields: [], isBaseline: true };
  }

  const diff = diffMap<PlayerSnapshot>(
    {
      nickname: prev.nickname,
      clanId: prev.clanId,
      banType: prev.banType,
      shardId: prev.shardId,
    },
    normalized,
  );
  const changedFields = Object.keys(diff);
  if (!changedFields.length) return null;

  return {
    changes: JSON.stringify(diff),
    changedFields,
    isBaseline: false,
  };
}

/** 战队资料变化计划（与玩家侧同一套规则） */
export function planClanHistory(
  prev: ClanSnapshot | null,
  next: ClanSnapshot,
): HistoryPlan | null {
  const normalized: ClanSnapshot = {
    name: (norm(next.name) as string | null) ?? null,
    tag: (norm(next.tag) as string | null) ?? null,
    level: (norm(next.level) as number | null) ?? null,
    memberCount: (norm(next.memberCount) as number | null) ?? null,
  };

  if (!prev) {
    return { changes: '{}', changedFields: [], isBaseline: true };
  }

  const diff = diffMap<ClanSnapshot>(
    {
      name: prev.name,
      tag: prev.tag,
      level: prev.level,
      memberCount: prev.memberCount,
    },
    normalized,
  );
  const changedFields = Object.keys(diff);
  if (!changedFields.length) return null;

  return {
    changes: JSON.stringify(diff),
    changedFields,
    isBaseline: false,
  };
}

/**
 * 把 change 明细渲染成一句人话（日志/接口 message 用）。
 *
 * ```
 * renderChanges({"nickname":{"from":"A","to":"B"},"clanId":{"from":null,"to":"clan.x"}})
 * → "nickname A→B；clanId ∅→clan.x"
 * ```
 */
export function renderChanges(changes: string): string {
  let parsed: ChangeMap;
  try {
    parsed = JSON.parse(changes) as ChangeMap;
  } catch {
    return changes;
  }
  const label = (v: string | number | null) =>
    v === null ? '∅' : String(v);
  return Object.entries(parsed)
    .map(([k, v]) => `${k} ${label(v.from)}→${label(v.to)}`)
    .join('；');
}