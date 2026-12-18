import { getApi } from '../runtime';
import { resolvePubgId } from './identity';
import type {
  AvailableDatesResponse,
  DeathNoteResponse,
  GameDataI18nResponse,
  OpponentRow,
  SnipersResponse,
  VictimHistoryResponse,
} from '../types';

/**
 * 死亡笔记相关接口。
 *
 * 和 web 端 `frontend/src/api/death-note.ts` 是同一批路径 —— 只是把
 * `fetch(window.location.origin + ...)` 换成了 `getApi()`：
 * 具体走 fetch / uni.request / 云函数由中间层决定，这里不感知。
 *
 * ⚠️ 这里**不做** try/catch：错误已经收敛成 ApiError，交给 store 处理
 * （store 里要区分「网络错」和「业务错」，在这里吞掉就没法区分了）。
 */

/**
 * 路径前缀：**先按 pubgId**（`/death-note/id/:pubgId`）。
 *
 * 入参仍是昵称（来自 URL / session），在 api 层翻译一次并缓存 ——
 * 见 `docs/player-identity.md`。这样改名后老链接也能落到同一个人。
 */
const base = async (nickname: string) => {
  const { pubgId } = await resolvePubgId(nickname, 'death-note');
  return `/death-note/id/${encodeURIComponent(pubgId)}`;
};

export interface FetchMatchesParams {
  page?: number;
  pageSize?: number;
  date?: string;
  startDate?: string;
  endDate?: string;
  /** 按天查询时，KPI 是否按全部历史统计 */
  lifetime?: boolean;
}

export async function fetchMatches(
  nickname: string,
  params: FetchMatchesParams = {},
): Promise<DeathNoteResponse> {
  return getApi().get<DeathNoteResponse>(`${await base(nickname)}/matches`, {
    page: params.page,
    limit: params.pageSize,
    date: params.date,
    startDate: params.startDate,
    endDate: params.endDate,
    lifetime: params.lifetime ? 1 : undefined,
  });
}

export async function fetchAvailableDates(nickname: string): Promise<AvailableDatesResponse> {
  return getApi().get<AvailableDatesResponse>(`${await base(nickname)}/available-dates`);
}

/** 「和我交过手的人」—— 对手查询页的输入联想 */
export async function fetchOpponents(nickname: string, q: string): Promise<{ items: OpponentRow[] }> {
  return getApi().get<{ items: OpponentRow[] }>(`${await base(nickname)}/opponents`, { q });
}

export async function fetchSnipers(nickname: string): Promise<SnipersResponse> {
  return getApi().get<SnipersResponse>(`${await base(nickname)}/snipers`);
}

/** 我击败过这个人多少次 */
export async function fetchVictimHistory(
  nickname: string,
  victimNickname: string,
): Promise<VictimHistoryResponse> {
  return getApi().get<VictimHistoryResponse>(
    `${await base(nickname)}/victim/${encodeURIComponent(victimNickname)}`,
  );
}

/** 这个人击败过我多少次 */
export async function fetchKilledBy(
  nickname: string,
  killerNickname: string,
): Promise<VictimHistoryResponse> {
  return getApi().get<VictimHistoryResponse>(
    `${await base(nickname)}/killed-by/${encodeURIComponent(killerNickname)}`,
  );
}

/**
 * 单场击败/阵亡明细（按需加载）。
 *
 * 区间查询只返回每场摘要 —— 一次区间可能几千场，全带上响应体到几 MB，
 * 而用户只会点开其中一两张卡片。小程序流量更贵，这条更重要。
 */
export async function fetchMatchKillDetails(
  nickname: string,
  matchId: string,
): Promise<{ kills: any[]; deaths: any[] }> {
  return getApi().get<{ kills: any[]; deaths: any[] }>(
    `${await base(nickname)}/match/${encodeURIComponent(matchId)}/kill-details`,
  );
}

/** 落地页推荐位上的玩家（管理端打星控制） */
export interface FeaturedPlayer {
  nickname: string;
  totalMatches: number;
  featuredOrder?: number;
  lastUpdateTime?: string | null;
}

/**
 * 落地页推荐位：管理端在「玩家」页打星的已生成玩家。
 * 拿不到就返回空数组 —— 落地页不能因为这个接口挂了整页白掉。
 */
export async function fetchFeaturedPlayers(limit = 8): Promise<FeaturedPlayer[]> {
  try {
    const res = await getApi().get<{ items?: FeaturedPlayer[] }>('/death-note/featured', {
      limit,
    });
    return res?.items ?? [];
  } catch {
    return [];
  }
}

export function fetchGameDataI18n(): Promise<GameDataI18nResponse> {
  return getApi().get<GameDataI18nResponse>('/death-note/i18n/game-data');
}
