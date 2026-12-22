/**
 * PUBG API 请求 hook 契约。
 *
 * 目的：把「发请求 → 收响应」的生命周期做成可插拔 hook，
 * 记录（api-request-detail.service）只是其中一个内置 hook；
 * 以后要做告警、指标、审计都可以 `registerRequestHook` 挂上去，无需改请求方法。
 *
 * 约定：
 *   - 每次**实际 HTTP 尝试**（含重试）触发一次 onRequest → onResponse/onError；
 *   - 同一逻辑请求的多次重试共享 traceId，单次尝试用 requestId（attempt 区分）；
 *   - tokenUsed 必须是脱敏后的标签（如 `key#1(...)`），**禁止**放 token 原文；
 *   - hook 抛错不影响主请求（由发送侧隔离捕获）。
 */

export interface ApiRequestStartContext {
  /** 单次 HTTP 尝试的唯一 id */
  requestId: string;
  /** 同一逻辑请求的追踪 id（重试共享） */
  traceId: string;
  requestTime: Date;
  endpoint: string;
  url: string;
  method: string;
  /** 脱敏后的 key 标签（非原始 token） */
  tokenUsed: string;
  /** 第几次尝试（从 1 开始，含重试） */
  attempt: number;
  /** 最多尝试次数 */
  maxAttempts: number;
  /** URL 查询参数 */
  params?: Record<string, string>;
  /** 请求体（GET 为空） */
  requestBody?: unknown;
}

export interface ApiRequestEndContext extends ApiRequestStartContext {
  responseTime: number;
  success: boolean;
  rateLimited: boolean;
  responseStatus?: number;
  /** 响应体（原始对象；大数组由记录侧只取元信息/样本） */
  response?: unknown;
  error?: string;
  /** 响应头里只保留安全子集（content-type / rate-limit 相关） */
  responseHeaders?: Record<string, string>;
}

export interface ApiRequestHook {
  name?: string;
  onRequest?: (ctx: ApiRequestStartContext) => void;
  onResponse?: (ctx: ApiRequestEndContext) => void;
  onError?: (ctx: ApiRequestEndContext) => void;
}

/** 解析 URL 查询参数（失败返回空对象，不影响请求） */
export function parseUrlParams(url: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const u = new URL(url);
    u.searchParams.forEach((v, k) => {
      out[k] = v;
    });
  } catch {
    /* 非法 URL：忽略 */
  }
  return out;
}

const SAFE_HEADER_RE =
  /^(content-type|content-length|content-encoding|x-ratelimit-.*|retry-after|date)$/i;

/** 响应头脱敏：仅保留 content-* / rate-limit / retry-after / date */
export function pickSafeHeaders(
  headers: unknown,
): Record<string, string> | undefined {
  if (!headers || typeof headers !== 'object') return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (!SAFE_HEADER_RE.test(k)) continue;
    if (v === undefined || v === null) continue;
    out[k.toLowerCase()] =
      typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
        ? String(v)
        : (JSON.stringify(v) ?? '');
  }
  return Object.keys(out).length ? out : undefined;
}

/** Axios/请求错误 → { status, message } */
export function describeRequestError(error: unknown): {
  status?: number;
  message: string;
} {
  const e = error as {
    response?: { status?: number; statusText?: string; data?: unknown };
    message?: string;
  };
  if (e?.response) {
    const status = e.response.status;
    const message = [status ?? '', e.response.statusText ?? '']
      .join(' ')
      .trim();
    return { status, message: message || 'request failed' };
  }
  return { message: e?.message ?? String(error) };
}
