import { TransportError } from '../errors';
import {
  buildQueryString,
  type ApiRequest,
  type ApiResponse,
  type Transport,
} from './types';

/**
 * 云函数通路 —— 「后端域名不能被小程序访问」时的唯一出路。
 *
 * ## 为什么需要
 *
 * 小程序的网络请求只能打**已备案 + 已加白名单**的域名。域名没有备案、
 * 或者后端挂在非 80/443 端口（本项目线上就是 `:55510` 自签证书），
 * 小程序里 `uni.request` 直接失败，连 CORS 都不会给你报错信息。
 *
 * 云函数（抖音/微信都提供）跑在平台自己的服务器上，没有域名限制，
 * 于是让它当一次「代理」：
 *
 * ```
 * 小程序 --callFunction--> 云函数 api-proxy --https--> 后端 /api/v1/*
 * ```
 *
 * ## 协议（云函数 ↔ 中间层）
 *
 * 入参（本文件构造）：
 * ```json
 * { "path": "/api/v1/death-note/nickname/xxx/matches",
 *   "method": "GET",
 *   "query": { "limit": 30 },
 *   "body": null,
 *   "headers": { "X-Timezone": "Asia/Shanghai", "X-Client-Platform": "mp-toutiao" } }
 * ```
 *
 * 出参（云函数必须原样返回）：
 * ```json
 * { "status": 200, "data": { "success": true, "data": { ... } } }
 * ```
 *
 * `data` 保持后端原始响应体（**不解包**），这样 ApiClient 里那套
 * `{success,data}` 解包逻辑对三种通路都适用。
 */

/** 云函数调用器：由壳按平台实现（tt.cloud / wx.cloud / 测试桩） */
export type CloudCaller = (name: string, data: unknown) => Promise<unknown>;

export interface CloudTransportOptions {
  callFunction: CloudCaller;
  /** 云函数名，默认 `api-proxy` */
  functionName?: string;
  /** 路径前缀，默认 `/api/v1`（云函数按完整路径转发） */
  prefix?: string;
  timeoutMs?: number;
}

export function createCloudTransport(opts: CloudTransportOptions): Transport {
  const functionName = opts.functionName ?? 'api-proxy';
  const prefix = opts.prefix ?? '/api/v1';

  return {
    kind: 'cloud',
    label: `cloud(${functionName})`,
    async send(request: ApiRequest): Promise<ApiResponse> {
      // 云函数自己会拼 `https://<后端>/api/v1/...`，所以这里把前缀带上，
      // 但把查询串留给云函数拼（云函数能拿到结构化 query，日志更好看）。
      const payload = {
        path: `${prefix}${request.path.startsWith('/') ? request.path : `/${request.path}`}`,
        query: request.query ?? {},
        method: request.method,
        body: request.body ?? null,
        headers: request.headers ?? {},
      };

      let result: unknown;
      try {
        result = await opts.callFunction(functionName, payload);
      } catch (e: any) {
        throw new TransportError('NETWORK', e?.message || '云函数调用失败', e);
      }

      // 抖音云函数可能把结果包一层（errMsg / result），壳里已经归一化成直接返回 result。
      if (!result || typeof result !== 'object') {
        throw new TransportError(
          'UNKNOWN',
          `云函数 ${functionName} 返回体不是对象：${String(result).slice(0, 80)}`,
        );
      }

      const body = result as Partial<ApiResponse> & { error?: string };
      if (typeof body.status !== 'number') {
        throw new TransportError(
          'UNKNOWN',
          `云函数 ${functionName} 未按协议返回 { status, data }`,
        );
      }

      return {
        status: body.status,
        data: 'data' in body ? body.data : null,
        headers: body.headers,
      };
    },
  };
}

/** 给壳用的辅助：把 uni 的调用风格包成 Promise 形态的 CloudCaller */
export const CLOUD_PROTOCOL_VERSION = 1;

/** 生成一个空查询串（供日志/调试打印用，避免各处重复实现） */
export function describeCloudCall(request: ApiRequest, prefix = '/api/v1'): string {
  const qs = buildQueryString(request.query);
  return `${request.method} ${prefix}${request.path}${qs ? `?${qs}` : ''}`;
}
