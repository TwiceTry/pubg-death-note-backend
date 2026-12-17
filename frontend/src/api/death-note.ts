import { apiFetch } from './http';
import { resolvePubgId } from './identity';
import type {
  DeathNoteResponse,
  AvailableDatesResponse,
  SnipersResponse,
  VictimHistoryResponse,
  GameDataI18nResponse,
} from './types';

function getApiBase(): string {
  return window.location.origin + '/api/v1';
}

/**
 * 统一解包 { success, data }（后端中间件统一包装）。
 */
async function unwrap<T = any>(res: Response): Promise<T> {
  const body = await res.json();
  if (body && typeof body === 'object' && typeof body.success === 'boolean') {
    if (!body.success) {
      throw new Error(body.error?.message || body.message || '请求失败');
    }
    // 保留 success 字段：store / 视图里还有 `if (data.success)` 这类判断，
    // 去掉会让它们永远为 false（解包后 data 里就没有 success 了）。
    const inner = ('data' in body ? body.data : body) ?? body;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      return { ...inner, success: true } as T;
    }
    return inner as T;
  }
  return body as T;
}

export async function fetchMatches(
  nickname: string,
  params: {
    page?: number;
    pageSize?: number;
    date?: string;
    startDate?: string;
    endDate?: string;
    /** 按天查询时，KPI 是否按全部历史统计（首屏用，避免切换日期时数字乱跳） */
    lifetime?: boolean;
  } = {},
): Promise<DeathNoteResponse> {
  const query = new URLSearchParams();
  if (params.page) query.set('page', String(params.page));
  if (params.pageSize) query.set('limit', String(params.pageSize));
  if (params.date) query.set('date', params.date);
  if (params.startDate) query.set('startDate', params.startDate);
  if (params.endDate) query.set('endDate', params.endDate);
  if (params.lifetime) query.set('lifetime', '1');

  const qs = query.toString();
  const { pubgId } = await resolvePubgId(nickname);
  const url = `${getApiBase()}/death-note/id/${pubgId}/matches${qs ? '?' + qs : ''}`;
  const res = await apiFetch(url);
  return unwrap(res);
}

export async function fetchAvailableDates(
  nickname: string,
): Promise<AvailableDatesResponse> {
  const { pubgId } = await resolvePubgId(nickname);
  const url = `${getApiBase()}/death-note/id/${pubgId}/available-dates`;
  const res = await apiFetch(url);
  return unwrap(res);
}

/** 「和我交过手的人」—— 对手查询页的输入联想用 */
export interface OpponentRow {
  userId: string;
  nickname: string;
}

/**
 * 找「和我交过手的人」（昵称模糊匹配）。
 *
 * 数据来自 `kill_events`（我杀的 + 杀我的），**不依赖狙击分析插件**。
 */
export async function fetchOpponents(
  nickname: string,
  q: string,
): Promise<{ items: OpponentRow[] }> {
  const { pubgId } = await resolvePubgId(nickname);
  const url = `${getApiBase()}/death-note/id/${pubgId}/opponents?q=${encodeURIComponent(q)}`;
  const res = await apiFetch(url);
  return unwrap(res);
}

export async function fetchSnipers(nickname: string): Promise<SnipersResponse> {
  const { pubgId } = await resolvePubgId(nickname);
  const url = `${getApiBase()}/death-note/id/${pubgId}/snipers`;
  const res = await apiFetch(url);
  return unwrap(res);
}

export async function fetchVictimHistory(
  nickname: string,
  victimNickname: string,
): Promise<VictimHistoryResponse> {
  const [me, other] = await Promise.all([
    resolvePubgId(nickname),
    resolvePubgId(victimNickname),
  ]);
  const url = `${getApiBase()}/death-note/id/${me.pubgId}/victim/${other.pubgId}`;
  const res = await apiFetch(url);
  return unwrap(res);
}

export async function fetchKilledBy(
  nickname: string,
  killerNickname: string,
): Promise<VictimHistoryResponse> {
  const [me, other] = await Promise.all([
    resolvePubgId(nickname),
    resolvePubgId(killerNickname),
  ]);
  const url = `${getApiBase()}/death-note/id/${me.pubgId}/killed-by/${other.pubgId}`;
  const res = await apiFetch(url);
  return unwrap(res);
}

/**
 * 单场击杀/死亡明细（按需加载）。
 *
 * 区间查询只返回每场摘要，明细在这里取 —— 一次区间可能几千场，
 * 全带上会让响应体到几 MB，而用户只会展开其中一两张卡片。
 */
export async function fetchMatchKillDetails(
  nickname: string,
  matchId: string,
): Promise<{ kills: any[]; deaths: any[] }> {
  const { pubgId } = await resolvePubgId(nickname);
  const url = `${getApiBase()}/death-note/id/${pubgId}/match/${encodeURIComponent(matchId)}/kill-details`;
  const res = await apiFetch(url);
  return unwrap(res);
}

export async function fetchGameDataI18n(): Promise<GameDataI18nResponse> {
  const url = `${getApiBase()}/death-note/i18n/game-data`;
  const res = await apiFetch(url);
  return unwrap(res);
}
