/**
 * 请求中间层的「契约」。
 *
 * ## 为什么要有中间层
 *
 * 客户端有三种活法：
 *
 * | 场景 | 数据通路 |
 * |---|---|
 * | 电脑/手机浏览器（H5） | `fetch` 直连后端 `/api/v1/*` |
 * | 抖音/微信小程序 | 后端域名**不在**小程序 request 合法域名里时，只能走云函数 |
 * | 小程序 + 后端已备案白名单 | `uni.request` 直连后端 |
 *
 * 业务代码（`api/*.ts`）不该关心这些差别 —— 它只说「我要 GET 这个路径」。
 * 至于是 `fetch`、`uni.request` 还是 `cloud.callFunction`，由 `Transport` 决定。
 *
 * ```
 * api/death-note.ts     ← 业务：路径 + 参数
 *        ↓ ApiClient（解包 / 时区头 / 重试 / 错误收敛）
 * Transport（http | uni | cloud）
 *        ↓
 * 后端 /api/v1/*  或  云函数 api-proxy
 * ```
 *
 * 换通路 = 换一个 Transport 实现，业务代码零改动。
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type QueryValue = string | number | boolean | null | undefined;

/** 查询参数。数组按后端约定用逗号拼接（`?ids=a,b,c`） */
export type QueryParams = Record<string, QueryValue | QueryValue[]>;

/** 通路类型 */
export type TransportKind = 'http' | 'uni' | 'cloud';

/**
 * 一次逻辑请求。
 *
 * `path` 不含 `/api/v1` 前缀 —— 前缀属于「通路配置」，放在各个 Transport 里，
 * 这样云函数也能自己决定要不要带前缀（云函数内部转发时用得上）。
 */
export interface ApiRequest {
  path: string;
  method: HttpMethod;
  query?: QueryParams;
  body?: unknown;
  headers?: Record<string, string>;
  /** 单次请求超时（毫秒）。不传用 Transport 默认值 */
  timeoutMs?: number;
}

/** 一次原始响应（**未解包** —— 解包是 ApiClient 的事） */
export interface ApiResponse<T = unknown> {
  /** HTTP 语义的状态码；云函数返回里同样带 */
  status: number;
  data: T;
  headers?: Record<string, string>;
}

/** 通路实现 */
export interface Transport {
  readonly kind: TransportKind;
  /** 人读的名字，用于调试面板 / 日志 */
  readonly label: string;
  send(request: ApiRequest): Promise<ApiResponse>;
}

/**
 * 是否属于「请求没能到达后端」的失败。
 *
 * 只有这类失败才值得换通路重试：业务错误（404/409/500 带 JSON 体）说明
 * 后端已经答复了，换云函数也是同一个答案，重试只是把延迟翻倍。
 */
export function isTransportFailure(result: ApiResponse | unknown): boolean {
  if (!result || typeof result !== 'object') return false;
  if (result instanceof Error) return true;
  const status = (result as ApiResponse).status;
  // 0 = 根本没连上；5xx = 网关/后端挂了（云函数可能绕过去）
  return status === 0 || (typeof status === 'number' && status >= 500);
}

/** 把查询参数拼成 `a=1&b=x,y`（数组按逗号连接，与后端 `ids=a,b,c` 的约定一致） */
export function buildQueryString(query?: QueryParams): string {
  if (!query) return '';
  const parts: string[] = [];
  for (const [key, raw] of Object.entries(query)) {
    if (raw === undefined || raw === null) continue;
    if (Array.isArray(raw)) {
      const list = raw.filter((v) => v !== undefined && v !== null);
      if (!list.length) continue;
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(list.join(','))}`);
      continue;
    }
    if (raw === '' && key === 'q') {
      // 空搜索词没有意义，但也不能变成 `q=undefined`
      parts.push(`${encodeURIComponent(key)}=`);
      continue;
    }
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(raw))}`);
  }
  return parts.join('&');
}

/** 拼 URL：`joinUrl('https://a.com', '/api/v1', '/x', 'k=1')` */
export function joinUrl(baseUrl: string, prefix: string, path: string, queryString = ''): string {
  const base = (baseUrl || '').replace(/\/+$/, '');
  const pre = prefix && !prefix.startsWith('/') ? `/${prefix}` : prefix || '';
  const tail = path.startsWith('/') ? path : `/${path}`;
  const url = `${base}${pre}${tail}`;
  return queryString ? `${url}${url.includes('?') ? '&' : '?'}${queryString}` : url;
}
