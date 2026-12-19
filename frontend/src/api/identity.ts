import { apiFetch } from './http';

/**
 * 玩家标识：昵称 ↔ pubgId（见 `docs/player-identity.md`）。
 *
 * ## 为什么要这一层
 *
 * 页面 URL 是**昵称**（可读、可分享），但所有请求参数必须用 **pubgId**
 * （稳定、唯一）。以前每个 api 函数都直接拿昵称去请求，改名后就会查不到人。
 *
 * 所以在 api 层做一次转换：
 *
 * ```
 * 页面传 nickname → resolvePubgId()（带缓存）→ 请求 /id/:pubgId/...
 * ```
 *
 * 调用点（视图）不需要改：它们继续传昵称，转换在这里完成。
 */

export interface ResolvedIdentity {
  pubgId: string;
  /** 当前昵称（可能和传入的旧名不同 —— 说明改过名） */
  nickname: string;
  shardId: string | null;
  /** current = 命中当前名；history = 命中曾用名（改名了） */
  matchedBy: 'current' | 'history';
}

/** 同名候选（跨区同名 / 当前名与曾用名重名） */
export interface PlayerCandidate {
  pubgId: string;
  nickname: string;
  shardId: string | null;
  matchedBy: 'current' | 'history';
}

/** 当前地址栏的 ?shard=（管理端用它在跨区同名里选一个） */
function urlShard(): string {
  try {
    return new URLSearchParams(window.location.search).get('shard') ?? '';
  } catch {
    return '';
  }
}

const API_BASE = '/api/v1';
const CACHE_TTL_MS = 5 * 60_000;

/** 昵称 → 身份（key 用小写，昵称大小写不敏感） */
const cache = new Map<string, { value: ResolvedIdentity; at: number }>();
/** 进行中的 resolve（并发去重）：一页并发多个接口时只发一次请求 */
const inflight = new Map<string, Promise<ResolvedIdentity>>();

/** 测试/切换账号时清空 */
export function clearIdentityCache(): void {
  cache.clear();
  inflight.clear();
}

/**
 * 昵称 → pubgId（带缓存）。
 *
 * - 命中曾用名时返回 `matchedBy: 'history'` 与**当前**昵称，
 *   调用方可据此 `router.replace` 修正 URL（老分享链接不会 404）。
 * - 未找到抛错，message 里是昵称（用户可见）。
 */
export type PlayerScene = 'death-note' | 'sniping';

export async function resolvePubgId(
  nickname: string,
  scene?: PlayerScene,
): Promise<ResolvedIdentity> {
  const raw = (nickname ?? '').trim();
  if (!raw) throw new Error('昵称不能为空');

  const shard = urlShard();
  const key = `${raw.toLowerCase()}|${shard}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;
  const pending = inflight.get(key);
  if (pending) return pending;

  const task = (async (): Promise<ResolvedIdentity> => {
    const qs =
      (scene ? `&scene=${encodeURIComponent(scene)}` : '') +
      (shard ? `&shard=${encodeURIComponent(shard)}` : '');
    const res = await apiFetch(
      `${API_BASE}/players/resolve?nickname=${encodeURIComponent(raw)}${qs}`,
    );
    const body = await res.json();
    const d = body?.data ?? {};

    if (d?.ambiguous) {
      // 同名多人（跨区 / 当前名与曾用名重名）：抛出的错误带上候选，
      // 调用方可以据此让用户选（见 docs/player-identity.md §6.7）
      const candidates = (d.candidates ?? []) as PlayerCandidate[];
      const err = new Error(
        `「${raw}」有 ${candidates.length} 个同名玩家，请选择是哪一个`,
      ) as Error & { candidates?: PlayerCandidate[] };
      err.candidates = candidates;
      throw err;
    }
    if (!d?.pubgId) {
      throw new Error(body?.message || `找不到玩家「${raw}」`);
    }

    const value: ResolvedIdentity = {
      pubgId: d.pubgId,
      nickname: d.nickname ?? raw,
      shardId: d.shardId ?? null,
      matchedBy: d.matchedBy === 'history' ? 'history' : 'current',
    };
    cache.set(key, { value, at: Date.now() });
    // 同时用「当前名」也能命中，避免改名后同一人查两次
    cache.set(`${value.nickname.toLowerCase()}|${shard}`, { value, at: Date.now() });
    return value;
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

/** 批量 pubgId → 昵称（单次 ≤200） */
export async function fetchNames(
  pubgIds: string[],
): Promise<Record<string, { nickname: string; shardId: string | null }>> {
  const ids = [...new Set(pubgIds.filter(Boolean))].slice(0, 200);
  if (!ids.length) return {};

  const res = await apiFetch(`${API_BASE}/players/names`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ids }),
  });
  const body = await res.json();
  return body?.data?.items ?? {};
}

/** 展示用：拿不到昵称时截断 accountId，而不是显示一长串 */
export function displayName(
  pubgId: string,
  names: Record<string, { nickname: string }>,
): string {
  const n = names[pubgId]?.nickname;
  if (n) return n;
  return pubgId.length > 18 ? `${pubgId.slice(0, 10)}…${pubgId.slice(-6)}` : pubgId;
}