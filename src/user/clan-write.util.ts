/**
 * 战队成员写入 —— 与昵称共用同一套内核（`membership-write.util.ts`）。
 *
 * 规则：
 * - `player_clan_history.firstSeenAt` 只前移、`lastSeenAt` 只后移
 * - `users.clan_id` = 历史里 `lastSeenAt` 最大（并列取 id 更大）的 clanId
 * - 巡检发现换战队时，旧战队只**归档**（不推进时间、不参与裁决）
 */
import {
  planMembershipWrites,
  type MembershipRow,
  type MembershipWritePlan,
} from './membership-write.util';

export interface ClanHistoryRow {
  id: number;
  pubgId: string;
  clanId: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
}

export interface ClanObservation {
  pubgId: string;
  clanId: string;
  at: Date;
}

export interface ClanWritePlan {
  toCreate: Array<{
    pubgId: string;
    clanId: string;
    firstSeenAt: Date;
    lastSeenAt: Date;
  }>;
  toBump: Array<{
    pubgId: string;
    clanId: string;
    firstSeenAt: Date;
    lastSeenAt: Date;
  }>;
  toEnsure: Array<{ pubgId: string; clanId: string; at: Date }>;
  /** 每个 pubgId 的当前 clanId */
  currentClanId: Map<string, string>;
}

function toMembershipRows(rows: readonly ClanHistoryRow[]): MembershipRow[] {
  return rows.map((r) => ({
    id: r.id,
    ownerId: r.pubgId,
    value: r.clanId,
    firstSeenAt: r.firstSeenAt,
    lastSeenAt: r.lastSeenAt,
  }));
}

function fromPlan(plan: MembershipWritePlan): ClanWritePlan {
  return {
    toCreate: plan.toCreate.map((x) => ({
      pubgId: x.ownerId,
      clanId: x.value,
      firstSeenAt: x.firstSeenAt,
      lastSeenAt: x.lastSeenAt,
    })),
    toBump: plan.toBump.map((x) => ({
      pubgId: x.ownerId,
      clanId: x.value,
      firstSeenAt: x.firstSeenAt,
      lastSeenAt: x.lastSeenAt,
    })),
    toEnsure: plan.toEnsure.map((x) => ({
      pubgId: x.ownerId,
      clanId: x.value,
      at: x.at,
    })),
    currentClanId: plan.currentValue,
  };
}

export function planClanWrites(
  existing: readonly ClanHistoryRow[],
  observations: readonly ClanObservation[],
  opts: { archiveOnly?: readonly ClanObservation[] } = {},
): ClanWritePlan {
  const plan = planMembershipWrites(
    toMembershipRows(existing),
    observations.map((o) => ({ ownerId: o.pubgId, value: o.clanId, at: o.at })),
    {
      archiveOnly: opts.archiveOnly?.map((o) => ({
        ownerId: o.pubgId,
        value: o.clanId,
        at: o.at,
      })),
    },
  );
  return fromPlan(plan);
}