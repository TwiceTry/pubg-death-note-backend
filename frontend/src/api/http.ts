/**
 * 统一的请求入口 —— 现在只做一件事：给每个请求带上浏览器时区。
 *
 * ## 为什么用请求头而不是 query 参数
 *
 * | 方式 | 问题 |
 * |---|---|
 * | query（`?tz=Asia/Shanghai`） | 污染 URL；进浏览器历史；分享链接会把别人的时区带给第三方；CDN/代理按 URL 缓存会串 |
 * | cookie | 语义不对（时区是「这次请求的上下文」不是「会话状态」），还会跨子域共享 |
 * | **请求头 `X-Timezone`** | 语义正确、不进历史、不影响缓存键、不污染日志里的路径 |
 *
 * ## 为什么值只算一次
 *
 * `Intl.DateTimeFormat().resolvedOptions().timeZone` 每次调用都要构造 formatter，
 * 而且结果在一次会话里不会变（用户改系统时区会触发页面重载的场景极少）。
 * 所以模块加载时算一次，之后直接复用。
 *
 * ## 后端怎么用
 *
 * 后端中间件解析这个头 → 校验（非法值抛 RangeError 就丢弃）→ 放进
 * AsyncLocalStorage，`TimeUtil` 按它算「哪一天」。
 *
 * 取不到时后端回退到 `TZ` 配置（默认 Asia/Shanghai）——
 * 也就是说这个头是**可选增强**，不带也能正常工作。
 */
const BROWSER_TZ: string =
  (typeof Intl !== 'undefined' && Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC';

/** 浏览器时区（IANA 名，如 `Asia/Shanghai`）。供调试/展示用 */
export function getBrowserTimezone(): string {
  return BROWSER_TZ;
}

/**
 * 带时区头的 fetch。
 *
 * 用法与原生 fetch 完全一致，只是多注入一个头。
 * **所有走向后端的请求都应该走这里** —— 绕过它就会让那个请求按服务器默认时区算，
 * 和其他页面的日期分组对不上。
 */
/** 默认超时：慢请求 / 断网时不能把页面 loading 永远挂着（审计 A6） */
const API_TIMEOUT_MS = 30_000;

export function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set('X-Timezone', BROWSER_TZ);
  // 超时用 AbortController；调用方自己传了 signal 也接上
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), API_TIMEOUT_MS);
  const caller = init?.signal;
  if (caller) {
    if (caller.aborted) ctrl.abort();
    else caller.addEventListener('abort', () => ctrl.abort(), { once: true });
  }
  return fetch(input, { ...init, headers, signal: ctrl.signal }).finally(() => {
    clearTimeout(timer);
  });
}

/** 带时区头的请求并直接解包 JSON（不校验 success，调用方自己判断） */
export async function apiJson<T = any>(input: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(input, init);
  return (await res.json()) as T;
}
