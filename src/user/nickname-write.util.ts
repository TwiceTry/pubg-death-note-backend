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

import {
  pickCurrentValue,
  planMembershipWrites,
  type MembershipRow,
  type MembershipWritePlan,
} from './membership-write.util';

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
  toCreate: Array<{
    pubgId: string;
    nickname: string;
    firstSeenAt: Date;
    lastSeenAt: Date;
  }>;
  toBump: Array<{
    pubgId: string;
    nickname: string;
    firstSeenAt: Date;
    lastSeenAt: Date;
  }>;
  /** 只归档、不推进时间、不参与当前名裁决（巡检发现改名时的旧名） */
  toEnsure: Array<{ pubgId: string; nickname: string; at: Date }>;
  /** 当前昵称（每个 pubgId 一条） */
  currentName: Map<string, string>;
}

function toMembershipRows(rows: readonly HistoryRow[]): MembershipRow[] {
  return rows.map((r) => ({
    id: r.id,
    ownerId: r.pubgId,
    value: r.nickname,
    firstSeenAt: r.firstSeenAt,
    lastSeenAt: r.lastSeenAt,
  }));
}

function fromPlan(plan: MembershipWritePlan): NicknameWritePlan {
  return {
    toCreate: plan.toCreate.map((x) => ({
      pubgId: x.ownerId,
      nickname: x.value,
      firstSeenAt: x.firstSeenAt,
      lastSeenAt: x.lastSeenAt,
    })),
    toBump: plan.toBump.map((x) => ({
      pubgId: x.ownerId,
      nickname: x.value,
      firstSeenAt: x.firstSeenAt,
      lastSeenAt: x.lastSeenAt,
    })),
    toEnsure: plan.toEnsure.map((x) => ({
      pubgId: x.ownerId,
      nickname: x.value,
      at: x.at,
    })),
    currentName: plan.currentValue,
  };
}

/**
 * 计算昵称写入计划。
 *
 * 规则实现在 `membership-write.util.ts`（昵称与战队共用），这里只做字段映射。
 *
 * @param existing 这些 pubgId 在 `nickname_history` 里的**全部**已有行
 * @param observations 本次观测到的 (id, name, at)，可重复
 * @param opts.archiveOnly 只归档、不推进时间、不参与当前名裁决的 (id, name)
 */
export function planNicknameWrites(
  existing: readonly HistoryRow[],
  observations: readonly NicknameObservation[],
  opts: { archiveOnly?: readonly NicknameObservation[] } = {},
): NicknameWritePlan {
  const plan = planMembershipWrites(
    toMembershipRows(existing),
    observations.map((o) => ({
      ownerId: o.pubgId,
      value: o.nickname,
      at: o.at,
    })),
    {
      archiveOnly: opts.archiveOnly?.map((o) => ({
        ownerId: o.pubgId,
        value: o.nickname,
        at: o.at,
      })),
    },
  );
  return fromPlan(plan);
}

/** 从历史行里挑当前名（离线校验用；与 SQL 排序等价） */
export function pickCurrentName(rows: readonly HistoryRow[]): string | null {
  return pickCurrentValue(toMembershipRows(rows));
}
