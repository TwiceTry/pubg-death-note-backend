/**
 * 比赛记录「默认剔除」规则（2026-12-20）。
 *
 * 有些场次的数据天生不全，再怎么重试也拿不到：
 *   · 非大逃杀模式（arcade=TDM / event=SDM / tutorialatoz）→ Bridge 不提供 2D 回放；
 *   · 缺对局数据（data_status 不是 ok）；
 *   · 缺遥测（telemetry_status 不是 ok）。
 *
 * 这些场次在 matches 上默认标 `excluded=true` + `exclude_reason`（记录保留、可查、可标注），
 * 但不再计入数据页的「缺失」统计。数据页的每个条目都会显示「已剔除」及原因。
 */
export const UNSUPPORTED_REPLAY_MATCH_TYPES = new Set([
  'arcade',
  'event',
  'tutorialatoz',
]);

export interface MatchExclusionInput {
  matchType?: string | null;
  dataStatus?: string | null;
  telemetryStatus?: string | null;
  replayStatus?: string | null;
}

/** 返回默认剔除结论；excluded=false 时 excludeReason 为 null */
export function computeMatchExclusion(input: MatchExclusionInput): {
  excluded: boolean;
  excludeReason: string | null;
} {
  const matchType = (input.matchType ?? '').trim();
  if (matchType && UNSUPPORTED_REPLAY_MATCH_TYPES.has(matchType)) {
    return {
      excluded: true,
      excludeReason: `模式 ${matchType} 无 2D 回放（Bridge 不提供）`,
    };
  }
  if (input.dataStatus && input.dataStatus !== 'ok') {
    return { excluded: true, excludeReason: '缺对局数据' };
  }
  if (input.telemetryStatus && input.telemetryStatus !== 'ok') {
    return { excluded: true, excludeReason: '缺遥测数据' };
  }
  if (input.replayStatus === 'unavailable') {
    return { excluded: true, excludeReason: '无 2D 回放（Bridge 404）' };
  }
  return { excluded: false, excludeReason: null };
}
