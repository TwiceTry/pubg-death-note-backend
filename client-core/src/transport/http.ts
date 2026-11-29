import { TransportError } from '../errors';
import {
  buildQueryString,
  joinUrl,
  type ApiRequest,
  type ApiResponse,
  type Transport,
} from './types';

/**
 * 浏览器 / H5 通路：原生 `fetch`。
 *
 * 用于电脑、手机浏览器（uni-app 编译出的 H5 也跑在 fetch 上）。
 * 相比 `uni.request`，这里保留 `credentials` 等浏览器语义，
 * 后端将来要加同源 cookie 鉴权时不用改代码。
 */

export interface HttpTransportOptions {
  /** 后端基地址（结尾不带斜杠），通常是 `location.origin` */
  getBaseUrl(): string;
  /** 接口前缀，默认 `/api/v1` */
  prefix?: string;
  /** 默认超时（毫秒），默认 20s —— 区间查询偶尔要几秒，别设太小 */
  timeoutMs?: number;
  /** 支持注入（单测 / 非标准环境） */
  fetchImpl?: typeof fetch;
}

export function createHttpTransport(opts: HttpTransportOptions): Transport {
  const prefix = opts.prefix ?? '/api/v1';
  const defaultTimeout = opts.timeoutMs ?? 20_000;

  return {
    kind: 'http',
    label: 'http(fetch)',
    async send(request: ApiRequest): Promise<ApiResponse> {
      const fetchImpl = opts.fetchImpl ?? (globalThis as any).fetch;
      if (!fetchImpl) {
        throw new TransportError('UNKNOWN', '当前环境没有 fetch，请改用 uni/cloud 通路');
      }

      const qs = buildQueryString(request.query);
      const url = joinUrl(opts.getBaseUrl(), prefix, request.path, qs);
      const method = request.method;
      const hasBody = request.body !== undefined && method !== 'GET';

      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timeoutMs = request.timeoutMs ?? defaultTimeout;
      const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

      let res: Response;
      try {
        res = await (fetchImpl as typeof fetch)(url, {
          method,
          headers: {
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
            ...request.headers,
          },
          body: hasBody ? JSON.stringify(request.body) : undefined,
          signal: controller ? controller.signal : undefined,
          credentials: 'same-origin',
        });
      } catch (e: any) {
        if (e?.name === 'AbortError') {
          throw new TransportError('TIMEOUT', `请求超时（${timeoutMs}ms）：${request.path}`);
        }
        throw new TransportError('NETWORK', e?.message || '网络请求失败', e);
      } finally {
        if (timer) clearTimeout(timer);
      }

      // 先取文本再解析：非 JSON（网关 HTML 错误页 / 空体）时不会抛 SyntaxError，
      // 交给 ApiClient 统一按状态码报错。
      const text = await res.text();
      let data: unknown = null;
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { success: false, message: text.slice(0, 200) };
        }
      }

      return {
        status: res.status,
        data,
        headers: Object.fromEntries(res.headers.entries?.() ?? []),
      };
    },
  };
}
