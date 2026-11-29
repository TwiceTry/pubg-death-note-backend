import { createApiClient, type ApiClient } from './client';
import type { ClientPlatform } from './platform';
import { createCloudTransport, type CloudCaller } from './transport/cloud';
import { createFallbackTransport } from './transport/fallback';
import { createHttpTransport } from './transport/http';
import { createUniRequestTransport, type UniLike } from './transport/uni';
import type { Transport } from './transport/types';

/**
 * 运行时装配 —— 壳（H5 / 抖音 / 微信）初始化时调一次 `installClientRuntime()`，
 * 之后业务代码通过 `getApi()` / `getPlatform()` 取用。
 *
 * ## 通路模式
 *
 * | mode | 行为 | 典型用途 |
 * |---|---|---|
 * | `http` | 只直连后端 | 电脑/手机浏览器 |
 * | `cloud` | 只走云函数 | 小程序（后端域名不能直连） |
 * | `http-then-cloud` | 先直连，失败自动切云函数 | 小程序里两种能力都有的情况 |
 * | `cloud-then-http` | 先云函数，失败切直连 | 云函数额度有限、平时想省 |
 *
 * 默认 `http`。小程序壳自己会按配置传 `http-then-cloud`。
 *
 * 注意 `http` 在这里的意思是「**直连后端**」，不是「用 fetch」：
 * 浏览器用 `fetch`，小程序用 `uni.request`（如果提供了 `uniRequest`）。
 */

export type TransportMode = 'http' | 'cloud' | 'http-then-cloud' | 'cloud-then-http';

export interface ClientRuntimeOptions {
  platform: ClientPlatform;
  /** 通路模式，默认 `http` */
  mode?: TransportMode;
  /** 小程序直连能力（传了就说明这个壳能用 uni.request 打后端） */
  uniRequest?: UniLike;
  /** 云函数能力（mode 含 cloud 时必传） */
  cloud?: {
    callFunction: CloudCaller;
    functionName?: string;
  };
  /** 接口前缀，默认 `/api/v1` */
  prefix?: string;
  /** 默认超时（毫秒），默认 20s */
  timeoutMs?: number;
  /** 网络重试次数，默认 1 */
  retries?: number;
  log?: (message: string, payload?: unknown) => void;
}

export interface ClientRuntime {
  readonly platform: ClientPlatform;
  readonly api: ApiClient;
  readonly transport: Transport;
  readonly mode: TransportMode;
  /** 人读的通路描述，用于「我的」页 / 调试面板 */
  readonly modeLabel: string;
  /** 分享用的 web 链接（`/n/:nickname`），小程序里复制这条给好友 */
  shareUrl(nickname: string): string;
}

let current: ClientRuntime | null = null;

function createDirectTransport(opts: ClientRuntimeOptions, prefix: string): Transport {
  if (opts.uniRequest) {
    // 小程序：uni.request 打后端（要求后端域名在小程序 request 白名单里）
    return createUniRequestTransport({
      uni: opts.uniRequest,
      getBaseUrl: () => opts.platform.baseUrl,
      prefix,
      timeoutMs: opts.timeoutMs,
    });
  }
  // 浏览器 / H5
  return createHttpTransport({
    getBaseUrl: () => opts.platform.baseUrl,
    prefix,
    timeoutMs: opts.timeoutMs,
  });
}

function createCloud(opts: ClientRuntimeOptions, prefix: string): Transport {
  if (!opts.cloud) {
    throw new Error(
      '[client-core] mode 含 cloud，但没提供 cloud.callFunction —— 壳必须注入云函数调用能力（tt.cloud / wx.cloud）',
    );
  }
  return createCloudTransport({
    callFunction: opts.cloud.callFunction,
    functionName: opts.cloud.functionName,
    prefix,
  });
}

export function installClientRuntime(opts: ClientRuntimeOptions): ClientRuntime {
  const prefix = opts.prefix ?? '/api/v1';
  const mode = opts.mode ?? 'http';

  const direct = mode === 'cloud' ? null : createDirectTransport(opts, prefix);
  const cloud = mode === 'http' ? null : createCloud(opts, prefix);

  let transport: Transport;
  switch (mode) {
    case 'http':
      transport = direct as Transport;
      break;
    case 'cloud':
      transport = cloud as Transport;
      break;
    case 'http-then-cloud':
      transport = createFallbackTransport(direct as Transport, cloud as Transport, {
        onEvent: (e) =>
          opts.log?.(`transport:${e.type}`, `切到 ${e.to}（${e.reason}）`),
      });
      break;
    case 'cloud-then-http':
      transport = createFallbackTransport(cloud as Transport, direct as Transport, {
        onEvent: (e) =>
          opts.log?.(`transport:${e.type}`, `切到 ${e.to}（${e.reason}）`),
      });
      break;
    default:
      throw new Error(`[client-core] 未知的 transport mode: ${mode}`);
  }

  const runtime: ClientRuntime = {
    platform: opts.platform,
    transport,
    mode,
    modeLabel: `${mode} · ${transport.label}`,
    api: createApiClient({
      transport,
      prefix,
      getTimezone: () => opts.platform.timezone(),
      getHeaders: () => ({
        'X-Client-Platform': opts.platform.name,
      }),
      timeoutMs: opts.timeoutMs,
      retries: opts.retries,
      log: opts.log,
    }),
    shareUrl(nickname: string) {
      // H5 客户端是 hash 路由，深链形如 /m/#/?n=<昵称>
      return `${opts.platform.baseUrl.replace(/\/+$/, '')}/m/#/?n=${encodeURIComponent(nickname)}`;
    },
  };

  current = runtime;
  opts.log?.('runtime:ready', runtime.modeLabel);
  return runtime;
}

/** 取运行时；没装就报一个能直接照做的错 */
export function getRuntime(): ClientRuntime {
  if (!current) {
    throw new Error(
      '[client-core] 运行时未初始化：请在 app 入口调用 installClientRuntime({ platform, mode, ... })',
    );
  }
  return current;
}

export function getApi(): ApiClient {
  return getRuntime().api;
}

export function getPlatform(): ClientPlatform {
  return getRuntime().platform;
}

/** 测试用：清掉已安装的运行时 */
export function resetClientRuntime(): void {
  current = null;
}
