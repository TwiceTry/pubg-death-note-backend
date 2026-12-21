/**
 * 玩家 / 战队「快照式历史」的唯一内核（纯函数，不碰数据库）。
 *
 * ## 模型
 *
 * ```
 * users  / clans             当前值（权威，一行一个实体）
 * user_info_history          每次「观测到变化」写一行快照（只含观测到的字段）
 * clan_info_history          同上（战队资料）
 * ```
 *
 * ## 三条口径（不要改）
 *
 * 1. **`source` 决定这次观测了哪些字段**（见 `OBSERVED_FIELDS`）。
 *    数据源能证明的东西是固定的：比赛遥测只有昵称，players 接口才有战队/封禁。
 * 2. **未观测字段写 `NULL`**，**不继承当前值**。
 *    否则重放 2024 年的比赛会写出「那时他属于现在的战队」这种假事实。
 * 3. **不存 `changes`**：变化明细在读取时用「上一行 vs 这一行」重算
 *    （`computeChanges()`），省一列空间，且不会与快照不一致。
 *
 * ## 为什么「未观测」必须靠 source 而不是「非 null 即观测」
 *
 * `null` 是二义的：
 *
 * ```
 * players 接口明确没有战队  → clanId = null   ← 「确实没有」
 * 重放旧比赛，根本没查战队  → clanId = null   ← 「不知道」
 * ```
 *
 * 两行数据一样、语义相反。只有 `source` 能区分（`scan` 是全量观测，`match` 只观测昵称）。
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

export type FieldChange = {
  from: string | number | null;
  to: string | number | null;
};

export type ChangeMap = Record<string, FieldChange>;

/** 历史行来源 */
export type HistorySource = 'match' | 'scan' | 'manual' | 'migrated';

/**
 * **来源 → 这次观测了哪些字段**（唯一权威定义）。
 *
 * | 来源 | 能证明什么 | 为什么 |
 * |---|---|---|
 * | `match` | 昵称 | 比赛遥测/比赛 JSON 只有 `name`（实测：只有 accountId/name/teamId/type） |
 * | `scan` | 昵称 + 战队 + 封禁 | `players?filter[...]` 返回 name/clanId/banType |
 * | `manual` | 区服 | `redetect` 只按 accountId 核对 shard |
 * | `migrated` | 昵称 | 迁移只能还原昵称序列，战队/封禁历史从未落库 |
 */
export const OBSERVED_FIELDS: Record<HistorySource, readonly string[]> = {
  match: ['nickname'],
  scan: ['nickname', 'clanId', 'banType'],
  manual: ['shardId'],
  migrated: ['nickname'],
};

/** 战队：目前所有来源都是全量观测 */
export const CLAN_OBSERVED_FIELDS: Record<HistorySource, readonly string[]> = {
  match: ['name', 'tag', 'level', 'memberCount'],
  scan: ['name', 'tag', 'level', 'memberCount'],
  manual: ['name', 'tag', 'level', 'memberCount'],
  migrated: ['name', 'tag', 'level', 'memberCount'],
};

export interface HistoryPlan {
  /** 变了哪些字段 */
  changedFields: string[];
  /** 变化明细（**只用于日志/接口返回，不落库**） */
  diff: ChangeMap;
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

/** 只比较「这次观测到的字段」，未观测字段不参与（也不会被写进历史行） */
function diffObserved<T extends object>(
  prev: T,
  next: T,
  observed: readonly string[],
): ChangeMap {
  const out: ChangeMap = {};
  const p = prev as Record<string, string | number | null>;
  const n = next as Record<string, string | number | null>;
  for (const key of observed) {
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
 * @param prev 库里的当前快照；`null` = 首次（还没有任何历史）
 * @param next 本次观测到的值（**未观测字段请传 null**）
 * @param source 数据来源，决定比较哪些字段
 * @returns `null` 表示观测到的字段没有变化（调用方只更新巡检时间，不写历史）
 */
export function planPlayerHistory(
  prev: PlayerSnapshot | null,
  next: PlayerSnapshot,
  source: HistorySource,
): HistoryPlan | null {
  const observed = OBSERVED_FIELDS[source];
  const normalized: PlayerSnapshot = {
    nickname: (next.nickname ?? '').trim(),
    clanId: (norm(next.clanId) as string | null) ?? null,
    banType: (norm(next.banType) as string | null) ?? null,
    shardId: (norm(next.shardId) as string | null) ?? null,
  };

  if (!prev) {
    return { changedFields: [], diff: {}, isBaseline: true };
  }

  const diff = diffObserved(
    {
      nickname: prev.nickname,
      clanId: prev.clanId,
      banType: prev.banType,
      shardId: prev.shardId,
    },
    normalized,
    observed,
  );
  const changedFields = Object.keys(diff);
  if (!changedFields.length) return null;
  return { changedFields, diff, isBaseline: false };
}

/** 战队资料变化计划（与玩家侧同一套规则） */
export function planClanHistory(
  prev: ClanSnapshot | null,
  next: ClanSnapshot,
  source: HistorySource = 'scan',
): HistoryPlan | null {
  const observed = CLAN_OBSERVED_FIELDS[source];
  const normalized: ClanSnapshot = {
    name: (norm(next.name) as string | null) ?? null,
    tag: (norm(next.tag) as string | null) ?? null,
    level: (norm(next.level) as number | null) ?? null,
    memberCount: (norm(next.memberCount) as number | null) ?? null,
  };

  if (!prev) {
    return { changedFields: [], diff: {}, isBaseline: true };
  }

  const diff = diffObserved(
    {
      name: prev.name,
      tag: prev.tag,
      level: prev.level,
      memberCount: prev.memberCount,
    },
    normalized,
    observed,
  );
  const changedFields = Object.keys(diff);
  if (!changedFields.length) return null;
  return { changedFields, diff, isBaseline: false };
}

/** 一行历史（读接口用） */
export interface HistoryRowLike {
  nickname?: string | null;
  clanId?: string | null;
  banType?: string | null;
  shardId?: string | null;
  name?: string | null;
  tag?: string | null;
  level?: number | null;
  memberCount?: number | null;
  source: string;
}

/**
 * **读取时重算变化明细**（不落库）。
 *
 * 输入必须按时间**正序**（旧 → 新）：变化 = 「上一条观测过该字段的行」→「本行」。
 * 之所以要求正序而不是倒序：`from` 必须来自**更早**的那一行，从新往旧扫会把
 * from/to 弄反（2026-12-17 实测：退队行显示成 `null→clan.x`）。
 *
 * 未观测该字段的行（如 `source='match'` 的 clan_id）不参与比较，
 * 也不会被写入结果 —— 避免拿旧比赛的 NULL 比出一个假变化。
 *
 * @returns 与输入等长的数组，每项 `{字段:{from,to}}`；基线/无变化为 `{}`
 */
export function computeChanges<T extends HistoryRowLike>(
  rowsOldestFirst: T[],
  opts: { kind: 'player' | 'clan' } = { kind: 'player' },
): ChangeMap[] {
  const tracked =
    opts.kind === 'clan'
      ? ['name', 'tag', 'level', 'memberCount']
      : ['nickname', 'clanId', 'banType', 'shardId'];
  const fieldMap =
    opts.kind === 'clan' ? CLAN_OBSERVED_FIELDS : OBSERVED_FIELDS;

  /** 每个字段「上一条观测过它的行」上的值 */
  const known: Record<string, string | number | null> = {};
  const hasKnown: Record<string, boolean> = {};

  const out: ChangeMap[] = [];

  for (const row of rowsOldestFirst) {
    const observed =
      fieldMap[(row.source as HistorySource) ?? 'scan'] ?? tracked;
    const changes: ChangeMap = {};

    for (const f of tracked) {
      if (!observed.includes(f)) continue; // 这一行没观测这个字段
      const cur = norm(
        (row as Record<string, unknown>)[f] as string | number | null,
      );
      if (hasKnown[f] && known[f] !== cur) {
        changes[f] = { from: known[f], to: cur };
      }
      known[f] = cur;
      hasKnown[f] = true;
    }
    out.push(changes);
  }
  return out;
}

/** `{nickname:{from,to}}` → `昵称 A→B`（日志/接口 message 用） */
export function renderChanges(changes: ChangeMap): string {
  const label: Record<string, string> = {
    nickname: '昵称',
    clanId: '战队',
    banType: '封禁',
    shardId: '区服',
    name: '名称',
    tag: 'tag',
    level: '等级',
    memberCount: '人数',
  };
  const val = (v: string | number | null) => (v === null ? '∅' : String(v));
  return Object.entries(changes)
    .map(([k, v]) => `${label[k] ?? k} ${val(v.from)}→${val(v.to)}`)
    .join('；');
}
