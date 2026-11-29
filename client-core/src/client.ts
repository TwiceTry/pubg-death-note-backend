import { ApiError, TransportError } from './errors';
import type { ApiRequest, ApiResponse, HttpMethod, QueryParams, Transport } from './transport/types';
import { isTransportFailure } from './transport/types';

/**
 * ApiClient —— 通路上方的那一层，做四件事：
 *
 * 1. **注入公共请求头**：`X-Timezone`（后端按它算「哪一天」）、
 *    `X-Client-Platform`（出问题时一眼看出是哪个端在打）
 * 2. **解包 `{ success, data }`**（保持 web 端老语义：解包后仍带 `success:true`）
 * 3. **错误收敛**：HTTP 状态 + 后端 `code` → `ApiError`
 * 4. **网络重试**：只重试「没到达后端」的失败，且指数退避
 *
 * 业务代码（`api/*.ts`）只写路径和参数，不碰 fetch / uni.request / 云函数。
 */

export interface ApiClientOptions {
  transport: Transport;
  /** 接口前缀（默认 `/api/v1`，由 Transport 自己拼，这里只用于日志） */
  prefix?: string;
  /** 取时区（每次请求现取，用户改时区后新请求即生效） */
  getTimezone?: () => string;
  /** 额外请求头（鉴权、灰度标记等） */
  getHeaders?: () => Record<string, string>;
  /** 默认超时（毫秒） */
  timeoutMs?: number;
  /** 网络层重试次数（不含首次）。默认 1 */
  retries?: number;
  /** 重试基础间隔（毫秒），按 2^n 退避。默认 400 */
  retryDelayMs?: number;
  /** 日志钩子（调试面板 / 控制台） */
  log?: (message: string, payload?: unknown) => void;
}

export interface ApiClient {
  readonly transport: Transport;
  /** 拿原始响应（不解包），极少用 */
  raw(request: ApiRequest): Promise<ApiResponse>;
  /** 主入口：发请求并解包业务数据 */
  request<T = any>(
    request: ApiRequest & {
      /** 是否解包 `{success,data}`，默认 true */
      unwrap?: boolean;
      /** 是否在失败时抛错，默认 true */
      throwOnError?: boolean;
    },
  ): Promise<T>;
  get<T = any>(path: string, query?: QueryParams): Promise<T>;
  post<T = any>(path: string, body?: unknown, query?: QueryParams): Promise<T>;
  del<T = any>(path: string, query?: QueryParams): Promise<T>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 把后端 `{ success:false, code, message }` 翻成 ApiError */
function toApiError(body: any, status: number): ApiError {
  const message =
    body?.error?.message ||
    body?.message ||
    (status ? `请求失败（HTTP ${status}）` : '请求失败');
  const code = body?.error?.code || body?.code || (status ? `HTTP_${status}` : 'UNKNOWN');
  const detail = body?.error?.detail ?? body?.detail ?? null;
  return new ApiError(String(message), { status, code: String(code), detail });
}

/**
 * 解包后端统一包装。
 *
 * ```json
 * { "success": true, "data": { ... } }   →  { ...data, success: true }
 * { "success": false, "message": "..." } →  throw ApiError
 * ```
 *
 * **为什么要保留 `success: true`**：原 web 端 store 里到处是 `if (data.success)`
 * 判断，把字段抹掉会让这些分支永远为 false（白屏）。行为必须与 web 端一致，
 * 否则同一份 store 在两个壳里表现不同。
 */
function unwrapBody<T>(body: any): T {
  if (body && typeof body === 'object' && typeof body.success === 'boolean') {
    const inner = ('data' in body ? body.data : body) ?? body;
    if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
      return { ...inner, success: true } as T;
    }
    return inner as T;
  }
  return body as T;
}

export function createApiClient(opts: ApiClientOptions): ApiClient {
  const retries = opts.retries ?? 1;
  const retryDelayMs = opts.retryDelayMs ?? 400;

  function baseHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    const tz = opts.getTimezone?.();
    if (tz) headers['X-Timezone'] = tz;
    const extra = opts.getHeaders?.() || {};
    return { ...headers, ...extra };
  }

  async function sendWithRetry(request: ApiRequest): Promise<ApiResponse> {
    const attempt = async (n: number): Promise<ApiResponse> => {
      const res = await opts.transport.send({
        ...request,
        headers: { ...baseHeaders(), ...request.headers },
        timeoutMs: request.timeoutMs ?? opts.timeoutMs,
      });
      // 5xx 且还有重试次数 → 重试一次（抖动 / 网关瞬时错误很常见）
      if (isTransportFailure(res) && n < retries) {
        await sleep(retryDelayMs * 2 ** n);
        return attempt(n + 1);
      }
      return res;
    };

    try {
      return await attempt(0);
    } catch (e) {
      // 网络层异常也重试
      if (e instanceof TransportError && retries > 0) {
        await sleep(retryDelayMs);
        return await attempt(1);
      }
      throw e;
    }
  }

  const client: ApiClient = {
    transport: opts.transport,

    async raw(request: ApiRequest) {
      const res = await sendWithRetry(request);
      if (res.status >= 400 || res.status === 0) {
        throw toApiError(res.data, res.status);
      }
      return res;
    },

    async request<T = any>(
      request: ApiRequest & { unwrap?: boolean; throwOnError?: boolean },
    ): Promise<T> {
      const res = await sendWithRetry(request);
      const body: any = res.data;

      if (res.status >= 400 || res.status === 0) {
        const err = toApiError(body, res.status);
        opts.log?.('api:error', { path: request.path, status: res.status, code: err.code });
        if (request.throwOnError === false) return body as T;
        throw err;
      }

      // 后端成功但仍标 success:false（部分接口会在 200 里回业务失败）
      if (body && typeof body === 'object' && body.success === false) {
        const err = toApiError(body, res.status);
        if (request.throwOnError === false) return unwrapBody<T>(body);
        throw err;
      }

      opts.log?.('api:ok', { path: request.path, status: res.status });
      return request.unwrap === false ? (body as T) : unwrapBody<T>(body);
    },

    get<T = any>(path: string, query?: QueryParams) {
      return client.request<T>({ path, method: 'GET' as HttpMethod, query });
    },

    post<T = any>(path: string, body?: unknown, query?: QueryParams) {
      return client.request<T>({ path, method: 'POST' as HttpMethod, body, query });
    },

    del<T = any>(path: string, query?: QueryParams) {
      return client.request<T>({ path, method: 'DELETE' as HttpMethod, query });
    },
  };

  return client;
}
