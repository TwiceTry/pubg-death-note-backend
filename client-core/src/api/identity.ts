import { getApi } from '../runtime';
import { useSessionStore } from '../stores/session';
import type { PlayerScene } from '../types';

/**
 * 玩家标识：昵称 ↔ pubgId（见 `docs/player-identity.md`）。
 *
 * 页面 URL / 会话里存的是**昵称**（可读、可分享），但请求参数必须是
 * **pubgId**（稳定、唯一）。这一层做一次性翻译并缓存：
 *
 * ```
 * session.nickname → resolvePubgId() → /death-note/id/:pubgId/...
 * ```
 *
 * 与 web 端 `frontend/src/api/identity.ts` 同一套语义，只是请求走 `getApi()`
 * （fetch / uni.request / 云函数由中间层决定）。
 */

export interface ResolvedIdentity {
  pubgId: string;
  /** 当前昵称（可能和传入的旧名不同 —— 说明改过名） */
  nickname: string;
  shardId: string | null;
  matchedBy: 'current' | 'history';
}

const CACHE_TTL_MS = 5 * 60_000;
const cache = new Map<string, { value: ResolvedIdentity; at: number }>();
/** pubgId → 昵称（同步反查用：生成分享 URL 时不能 await） */
const byId = new Map<string, string>();

export function clearIdentityCache(): void {
  cache.clear();
  byId.clear();
}

/**
 * pubgId → 昵称（**同步**，仅用于拼 URL / 文案）。
 *
 * 没解析过就返回 `null`，调用方降级用 ID —— 不能在渲染路径上 await，
 * 所以这里只读缓存。URL 生成允许「降级成 ID」，因为解析一次之后就会补上。
 */
export function cachedNicknameOf(pubgId: string): string | null {
  return byId.get(pubgId) ?? null;
}

export async function resolvePubgId(
  nickname: string,
  scene?: PlayerScene,
): Promise<ResolvedIdentity> {
  const raw = (nickname ?? '').trim();
  if (!raw) throw new Error('昵称不能为空');

  const key = raw.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.value;

  // 带上当前会话的区服：跨区同名时服务端能直接命中，不返回 candidates
  let shard = '';
  try {
    shard = useSessionStore().shard;
  } catch {
    /* 未初始化（测试/工具）时按未指定处理 */
  }
  const d = await getApi().get<any>('/players/resolve', {
    nickname: raw,
    ...(shard ? { shard } : {}),
    ...(scene ? { scene } : {}),
  });

  if (d?.ambiguous) {
    const err = new Error(
      `「${raw}」有 ${d.candidates?.length ?? 0} 个同名玩家，请选择是哪一个`,
    ) as Error & { candidates?: unknown[] };
    err.candidates = d.candidates ?? [];
    throw err;
  }
  if (!d?.pubgId) throw new Error(`找不到玩家「${raw}」`);

  const value: ResolvedIdentity = {
    pubgId: d.pubgId,
    nickname: d.nickname ?? raw,
    shardId: d.shardId ?? null,
    matchedBy: d.matchedBy === 'history' ? 'history' : 'current',
  };
  cache.set(key, { value, at: Date.now() });
  cache.set(value.nickname.toLowerCase(), { value, at: Date.now() });
  byId.set(value.pubgId, value.nickname);
  return value;
}

/** 批量 pubgId → 昵称（≤200） */
export async function fetchNames(
  pubgIds: string[],
): Promise<Record<string, { nickname: string; shardId: string | null }>> {
  const ids = [...new Set(pubgIds.filter(Boolean))].slice(0, 200);
  if (!ids.length) return {};
  const d = await getApi().post<any>('/players/names', { ids });
  return d?.items ?? {};
}