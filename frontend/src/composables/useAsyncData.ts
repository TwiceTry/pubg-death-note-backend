import { ref } from 'vue';
import { errorText } from '@/api/errors';

export interface UseAsyncDataOptions<T> {
  /** 异常 → 展示文案（默认 `errorText`） */
  toError?: (e: unknown) => string;
  /** 成功、且仍是最新一次请求时调用 */
  onSuccess?: (data: T) => void;
  /** 失败、且仍是最新一次请求时调用（比如清空列表） */
  onError?: (e: unknown) => void;
}

/**
 * 管理端各视图 `load()` / `reload()` 的共用骨架：
 *
 * ```
 * loading = true; error = ''
 * try { data = await fetcher(); onSuccess(data) }
 * catch (e) { error = toError(e); onError(e) }
 * finally { loading = false }
 * ```
 *
 * 带「请求序号」竞态保护：翻页 / 切筛选很快时，旧请求可能后到并覆盖新数据，
 * 这里丢弃过期响应（同时也避免它把 loading 关掉）。
 *
 * 用法：
 * ```ts
 * const { loading, error, run: load } = useAsyncData(
 *   () => fetchRoster({ page: page.value }),
 *   {
 *     onSuccess: (d) => { rows.value = d.items; total.value = d.total },
 *     onError: () => { rows.value = [] },
 *   },
 * );
 * ```
 */
export function useAsyncData<T>(
  fetcher: () => Promise<T>,
  opts: UseAsyncDataOptions<T> = {},
) {
  const loading = ref(false);
  const error = ref('');
  /** 最近一次请求的序号：只有它自己的响应才会被采纳 */
  let seq = 0;

  async function run(): Promise<T | undefined> {
    const my = ++seq;
    loading.value = true;
    error.value = '';
    try {
      const data = await fetcher();
      if (my !== seq) return undefined; // 过期响应：丢弃
      opts.onSuccess?.(data);
      return data;
    } catch (e) {
      if (my !== seq) return undefined;
      error.value = (opts.toError ?? errorText)(e);
      opts.onError?.(e);
      return undefined;
    } finally {
      if (my === seq) loading.value = false;
    }
  }

  return { loading, error, run };
}