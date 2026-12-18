import { getApi } from '../runtime';
import { resolvePubgId } from './identity';
import { levelLabel, levelTone } from '../utils/sniping';

/**
 * 遭遇分析插件接口。
 *
 * 路径与 web 端 `frontend/src/api/sniping.ts` 完全一致 —— 插件是「后端声明
 * tab、前端声明路由」的两半结构（见 `docs/plugin-contract.md`），
 * 小程序端只是同一份契约的第三个消费方。
 */

/** 路径前缀：按 pubgId（昵称在 api 层翻译一次并缓存） */
async function base(nickname: string) {
  const { pubgId } = await resolvePubgId(nickname, 'sniping');
  return `/sniping/id/${encodeURIComponent(pubgId)}`;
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
  /** 只用「本段」证据算的 LLR —— 榜单按「本段证据度」排序时用这个 */
  rangeLlr?: number;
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

export async function fetchSnipingStatus(
  nickname: string,
  params: { from?: string; to?: string } = {},
): Promise<SnipingStatus> {
  return getApi().get<SnipingStatus>(`${await base(nickname)}/status`, {
    from: params.from,
    to: params.to,
  });
}

export async function fetchSnipingBoard(
  nickname: string,
  params: { level?: string; limit?: number; sort?: string; from?: string; to?: string } = {},
): Promise<{ nickname: string; items: SnipingSuspect[]; total?: number }> {
  return getApi().get<{ nickname: string; items: SnipingSuspect[]; total?: number }>(
    `${await base(nickname)}/board`,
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
export async function fetchFlaggedIds(nickname: string): Promise<{ ids: string[] }> {
  return getApi().get<{ ids: string[] }>(`${await base(nickname)}/flagged-ids`);
}

export async function fetchSnipingMatches(
  nickname: string,
  limit = 50,
  from?: string,
  to?: string,
  offset = 0,
): Promise<{ nickname: string; items: SnipingMatchSummary[]; total: number }> {
  return getApi().get<{ nickname: string; items: SnipingMatchSummary[]; total: number }>(
    `${await base(nickname)}/matches`,
    { limit, offset, from, to },
  );
}

export async function fetchSnipingMatchDetail(
  nickname: string,
  matchId: string,
): Promise<{
  found: boolean;
  matchId: string;
  playedAt?: string;
  total?: number;
  suspects?: SnipingMatchSuspect[];
}> {
  return getApi().get(`${await base(nickname)}/match/${encodeURIComponent(matchId)}`);
}

export async function fetchSnipingDailyRatio(nickname: string): Promise<{
  nickname: string;
  days: SnipingDailyRatio[];
}> {
  return getApi().get(`${await base(nickname)}/daily-ratio`);
}

export async function fetchSnipingSuspect(nickname: string, suspect: string): Promise<SnipingSuspect> {
  return getApi().get<SnipingSuspect>(`${await base(nickname)}/suspect/${encodeURIComponent(suspect)}`);
}

export async function fetchSnipingEvidence(
  nickname: string,
  suspect: string,
  limit = 200,
): Promise<{ suspect: string; items: SnipingEvidence[] }> {
  return getApi().get(`${await base(nickname)}/suspect/${encodeURIComponent(suspect)}/evidence`, {
    limit,
  });
}

export async function fetchSnipingTransitions(
  nickname: string,
  days = 7,
): Promise<{ nickname: string; items: SnipingTransition[] }> {
  return getApi().get(`${await base(nickname)}/transitions`, { days });
}

/** LLR → 该强度区间的历史命中率（人工标签实测标定） */
export function calibBand(llr: number): string {
  if (llr >= 30) return '~73%';
  if (llr >= 20) return '~50%';
  if (llr >= 15) return '~40%';
  if (llr >= 5) return '~17%';
  return '<1%';
}

/**
 * 档位 → 展示文案与色带名。
 *
 * 文案统一由 `utils/sniping.ts` 的 levelLabel 提供（高度/中度/轻度可疑），
 * 页面只把 `tone` 映射成色带 —— 不要在这里另起一套说法。
 */
export function levelMeta(level: string) {
  return { label: levelLabel(level), tone: levelTone(level) };
}
