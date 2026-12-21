/**
 * 同队击杀判定（**唯一实现**）。
 *
 * ## 语义
 *
 * 遥测 `LogPlayerKillV2` 的 `killer` / `victim` 都带 `teamId`（实测确认），
 * 它是**本局临时队伍编号**（每局重排），与长期战队（clan）无关 ——
 * 比赛 JSON 与遥测里都没有 clanId（见 `docs/telemetry-io.md §8`）。
 *
 * ```
 * isTeamKill = killerTeamId != null && victimTeamId != null && 两者相等
 * ```
 *
 * ## 为什么不用 `participant.stats.teamKills`
 *
 * 那个字段是**整场汇总的一个计数**，回答不了「这一枪打的是不是队友」。
 * 我们落库 `kill_events.killer_team_id / victim_team_id` 之后，可以逐条判定。
 *
 * ## NULL 的处理
 *
 * 老数据（本次迁移之前入库的击杀）没有 teamId → 一律 `false`。
 * 这是「无法判断」而不是「确定不是队友」，所以不做任何推断 ——
 * 需要准确值就重解析该场（`POST /pubg/tasks/pipeline` scope=match, stages=kills）。
 */
export function isTeamKill(
  killerTeamId: number | null | undefined,
  victimTeamId: number | null | undefined,
): boolean {
  return (
    killerTeamId != null &&
    victimTeamId != null &&
    killerTeamId === victimTeamId
  );
}
