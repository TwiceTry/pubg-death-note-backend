import { TransportError } from '../errors';
import {
  buildQueryString,
  joinUrl,
  type ApiRequest,
  type ApiResponse,
  type Transport,
} from './types';

/**
 * 「小程序直连」通路：`uni.request`。
 *
 * 什么时候用得上：后端域名已经加进小程序的**request 合法域名**白名单
 * （抖音/微信后台都能配，需要域名备案 + HTTPS）。这是延迟最低的活法，
 * 比云函数少一跳。
 *
 * 注意：`uni` 是**注入**进来的，core 不 import `@dcloudio/*` ——
 * 这样 core 依然可以被纯 web 工程复用，也不会被 uni 的类型绑死。
 */

/** `uni.request` 的最小结构类型（只声明我们真正用到的部分） */
export interface UniLike {
  request(options: {
    url: string;
    method?: string;
    data?: unknown;
    header?: Record<string, string>;
    timeout?: number;
    dataType?: string;
    success?: (res: any) => void;
    fail?: (err: any) => void;
    complete?: () => void;
  }): unknown;
}

export interface UniTransportOptions {
  uni: UniLike;
  getBaseUrl(): string;
  prefix?: string;
  timeoutMs?: number;
}

export function createUniRequestTransport(opts: UniTransportOptions): Transport {
  const prefix = opts.prefix ?? '/api/v1';
  const defaultTimeout = opts.timeoutMs ?? 20_000;

  return {
    kind: 'uni',
    label: 'uni.request',
    send(request: ApiRequest): Promise<ApiResponse> {
      const qs = buildQueryString(request.query);
      const url = joinUrl(opts.getBaseUrl(), prefix, request.path, qs);
      const method = request.method;
      const hasBody = request.body !== undefined && method !== 'GET';

      return new Promise<ApiResponse>((resolve, reject) => {
        opts.uni.request({
          url,
          method,
          data: hasBody ? request.body : undefined,
          header: {
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
            ...request.headers,
          },
          timeout: request.timeoutMs ?? defaultTimeout,
          dataType: 'json',
          success: (res: any) => {
            let data = res?.data;
            if (typeof data === 'string') {
              try {
                data = JSON.parse(data);
              } catch {
                data = { success: false, message: String(data).slice(0, 200) };
              }
            }
            resolve({
              status: Number(res?.statusCode ?? 0),
              data,
              headers: res?.header,
            });
          },
          fail: (err: any) => {
            const msg = String(err?.errMsg || err?.message || '网络请求失败');
            const code = /timeout/i.test(msg) ? 'TIMEOUT' : 'NETWORK';
            reject(new TransportError(code, msg, err));
          },
        });
      });
    },
  };
}
