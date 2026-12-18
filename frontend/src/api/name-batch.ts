import { reactive } from 'vue';
import { fetchNames } from './identity';

/**
 * 批量换名（pubgId → 昵称）：「渲染时收集 → 合并请求 → 批量更新」。
 *
 * 只用于**只有 pubgId、没有 nickname** 的字段；响应已带 nickname 的地方直接渲染字段。
 *
 * 第一次渲染返回占位（截断 ID）并登记 id；同一 tick 收集到的 id 合并成一次
 * `POST /api/v1/players/names`，写入响应式缓存后模板自动更新。
 * 想避免占位闪烁：数据到手后先 `void ensureNames(ids)` 预热。
 */

const CACHE_TTL_MS = 5 * 60_000;
const MAX_PER_REQUEST = 200;

const names = reactive(new Map<string, string>());
const fetchedAt = new Map<string, number>();
const pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

function isFresh(id: string): boolean {
  const at = fetchedAt.get(id);
  return at !== undefined && names.has(id) && Date.now() - at < CACHE_TTL_MS;
}

function placeholder(id: string): string {
  return id.length > 18 ? `${id.slice(0, 10)}…${id.slice(-6)}` : id;
}

async function fetchAndStore(ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += MAX_PER_REQUEST) {
    const chunk = ids.slice(i, i + MAX_PER_REQUEST);
    try {
      const map = await fetchNames(chunk);
      const now = Date.now();
      for (const [id, v] of Object.entries(map ?? {})) {
        if (v?.nickname) {
          names.set(id, v.nickname);
          fetchedAt.set(id, now);
        }
      }
    } catch {
      /* 失败不阻塞渲染；下次渲染还会再收集、重试 */
    }
  }
}

function schedule(id: string): void {
  pending.add(id);
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const ids = [...pending];
    pending.clear();
    if (ids.length) void fetchAndStore(ids);
  }, 0);
}

/** 渲染用：已缓存返回昵称，否则登记批量请求并返回占位（截断 ID） */
export function playerName(id: string): string {
  const raw = (id ?? '').trim();
  if (!raw) return '';
  if (isFresh(raw)) return names.get(raw)!;
  schedule(raw);
  return placeholder(raw);
}

/** 程序用：已缓存则返回昵称，否则返回 null（不登记请求） */
export function lookupName(id: string): string | null {
  const raw = (id ?? '').trim();
  if (!raw) return null;
  return isFresh(raw) ? (names.get(raw) ?? null) : null;
}

/** 主动预取（拿到数据后立刻发起，避免首帧占位闪烁） */
export async function ensureNames(ids: string[]): Promise<void> {
  const want = [
    ...new Set(
      (ids ?? [])
        .map((x) => (x ?? '').trim())
        .filter((x) => !!x && !isFresh(x)),
    ),
  ];
  if (!want.length) return;
  await fetchAndStore(want);
}

/** 测试 / 切换账号时清空 */
export function clearNameCache(): void {
  names.clear();
  fetchedAt.clear();
  pending.clear();
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}