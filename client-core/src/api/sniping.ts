import { getApi } from '../runtime';

/**
 * 狙击分析插件接口。
 *
 * 路径与 web 端 `frontend/src/api/sniping.ts` 完全一致 —— 插件是「后端声明
 * tab、前端声明路由」的两半结构（见 `docs/plugin-contract.md`），
 * 小程序端只是同一份契约的第三个消费方。
 */

function base(nickname: string) {
  return `/sniping/nickname/${encodeURIComponent(nickname)}`;
}

export interface SnipingStatus {
  ready: boolean;
  nickname: string;
  lastIngestAt?: string | null;
  counts?: { alarm: number; watch: number; prelim: number; normal: number };
  matches?: number;
  range?: { from: string | null; to: string | null } | null;
}

export interface SnipingSuspect {
  id: number;
  suspectUserId: string;
  nickname: string;
  level: 'alarm' | 'watch' | 'prelim' | 'normal';
  llr: number;
  llrTop1: number;
  llrJoint: number;
  llrDrop: number;
  specMatches: number;
  top1Count: number;
  jointCount: number;
  dropHits: number;
  matches?: number;
  kills?: number;
  farKills?: number;
  outOfZoneKills?: number;
  suicideAfterTargets?: number;
  logoutAfterTargets?: number;
  encounter3Matches?: number;
  followLandings?: number;
  landingSamples?: number;
  deaths?: number;
  formerNames?: string[];
  firstSeenAt: string | null;
  lastSeenAt: string | null;
  rangeMatches?: number;
  rangeTop1?: number;
  rangeDrop?: number;
  rangeKills?: number;
  rangeDeaths?: number;
  rangeDamage?: number;
  rangeLast?: string | null;
}

export interface SnipingMatchSummary {
  matchId: string;
  playedAt: string;
  mapName?: string | null;
  gameMode?: string | null;
  matchType?: string | null;
  ranking?: number | null;
  won?: boolean;
  myKills?: number;
  myDeaths?: number;
  total: number;
  signals: number;
  top1Count: number;
  dropCount: number;
  killCount: number;
  damage: number;
  alarmCount: number;
  watchCount: number;
  prelimCount?: number;
  normalCount?: number;
}

export interface SnipingMatchSuspect {
  suspectUserId: string;
  nickname: string;
  level: string;
  llr: number;
  specMatches: number;
  matches?: number;
  targetSec: number;
  medianDist: number | null;
  encounters?: number;
  landDelayS?: number | null;
  landDistM?: number | null;
  damage: number;
  kill: boolean;
  dropOverlap: boolean;
  top1: boolean;
  joint: boolean;
  killInfo: { weapon: string; distM: number; headshot: boolean } | null;
}

export interface SnipingEvidence {
  id: number;
  matchId: string;
  playedAt: string;
  targetSec: number;
  medianDist: number | null;
  encounters?: number;
  landDelayS?: number | null;
  landDistM?: number | null;
  damage: number;
  kill: boolean;
  dropOverlap: boolean;
  top1: boolean;
  joint: boolean;
}

export interface SnipingTransition {
  id: number;
  nickname: string;
  at: string;
  from: string;
  to: string;
  llr: number;
  matches: number;
}

export interface SnipingDailyRatio {
  date: string;
  total: number;
  alarmMatches: number;
  watchMatches: number;
}

export function fetchSnipingStatus(
  nickname: string,
  params: { from?: string; to?: string } = {},
): Promise<SnipingStatus> {
  return getApi().get<SnipingStatus>(`${base(nickname)}/status`, {
    from: params.from,
    to: params.to,
  });
}

export function fetchSnipingBoard(
  nickname: string,
  params: { level?: string; limit?: number; sort?: string; from?: string; to?: string } = {},
): Promise<{ nickname: string; items: SnipingSuspect[]; total?: number }> {
  return getApi().get<{ nickname: string; items: SnipingSuspect[]; total?: number }>(
    `${base(nickname)}/board`,
    {
      level: params.level,
      limit: params.limit,
      sort: params.sort,
      from: params.from,
      to: params.to,
    },
  );
}

/** 只取可疑 id 列表（打标用，比 board 轻 100 倍） */
export function fetchFlaggedIds(nickname: string): Promise<{ ids: string[] }> {
  return getApi().get<{ ids: string[] }>(`${base(nickname)}/flagged-ids`);
}

export function fetchSnipingMatches(
  nickname: string,
  limit = 50,
  from?: string,
  to?: string,
  offset = 0,
): Promise<{ nickname: string; items: SnipingMatchSummary[]; total: number }> {
  return getApi().get<{ nickname: string; items: SnipingMatchSummary[]; total: number }>(
    `${base(nickname)}/matches`,
    { limit, offset, from, to },
  );
}

export function fetchSnipingMatchDetail(
  nickname: string,
  matchId: string,
): Promise<{
  found: boolean;
  matchId: string;
  playedAt?: string;
  total?: number;
  suspects?: SnipingMatchSuspect[];
}> {
  return getApi().get(`${base(nickname)}/match/${encodeURIComponent(matchId)}`);
}

export function fetchSnipingDailyRatio(nickname: string): Promise<{
  nickname: string;
  days: SnipingDailyRatio[];
}> {
  return getApi().get(`${base(nickname)}/daily-ratio`);
}

export function fetchSnipingSuspect(nickname: string, suspect: string): Promise<SnipingSuspect> {
  return getApi().get<SnipingSuspect>(`${base(nickname)}/suspect/${encodeURIComponent(suspect)}`);
}

export function fetchSnipingEvidence(
  nickname: string,
  suspect: string,
  limit = 200,
): Promise<{ suspect: string; items: SnipingEvidence[] }> {
  return getApi().get(`${base(nickname)}/suspect/${encodeURIComponent(suspect)}/evidence`, {
    limit,
  });
}

export function fetchSnipingTransitions(
  nickname: string,
  days = 7,
): Promise<{ nickname: string; items: SnipingTransition[] }> {
  return getApi().get(`${base(nickname)}/transitions`, { days });
}

/** LLR → 该强度区间的历史命中率（人工标签实测标定） */
export function calibBand(llr: number): string {
  if (llr >= 30) return '~73%';
  if (llr >= 20) return '~50%';
  if (llr >= 15) return '~40%';
  if (llr >= 5) return '~17%';
  return '<1%';
}

/** 档位 → 展示文案与色 token（web 端写作 `level-alarm` 等类名） */
export const LEVEL_META: Record<string, { label: string; tone: string }> = {
  alarm: { label: '重点监控', tone: 'alarm' },
  watch: { label: '关注', tone: 'watch' },
  prelim: { label: '落点预警', tone: 'prelim' },
  normal: { label: '正常', tone: 'normal' },
};

export function levelMeta(level: string) {
  return LEVEL_META[level] || { label: level || '未知', tone: 'normal' };
}
