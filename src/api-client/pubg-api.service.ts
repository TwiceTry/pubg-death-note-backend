// src/pubg/pubg-api.service.ts
import { Injectable, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios, { AxiosInstance } from 'axios';
import * as http from 'http';
import * as https from 'https';
import Bottleneck from 'bottleneck';
import { PrismaService } from '../prisma/prisma.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { ApiStatsService } from './api-stats.service';
import { ApiKeyPool } from './api-key-pool';
import { ApiRequestDetailService } from './api-request-detail.service';
import {
  describeRequestError,
  parseUrlParams,
  pickSafeHeaders,
  type ApiRequestEndContext,
  type ApiRequestHook,
  type ApiRequestStartContext,
} from './api-request-hooks';
import {
  PubgClanInfo,
  PubgGameModeStatsMap,
  PubgMatchResponse,
  PubgPlayerInfo,
  PubgSeason,
} from './types';
import type { TelemetryEvent } from '../telemetry/types';
import {
  PUBG_API_MAX_BATCH_SIZE,
  PUBG_DEFAULT_SHARD_FALLBACK,
  PUBG_SHARDS,
  type PubgShard,
} from './constants';

// 旧的 ApiTokenConfig（token + 独立 limiter + 未使用的 lastUsed）已由 ApiKeyPool 取代

export interface AxiosInstanceOptions {
  timeout?: number;
  proxy?: {
    host: string;
    port: number;
    auth?: { username: string; password: string };
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

@Injectable()
export class PubgApiService implements OnModuleInit {
  /** key 池：按「剩余配额 + 冷却」调度，不再是纯轮询 */
  private keyPool: ApiKeyPool | null = null;
  /** 每个 key 一个限流器，只负责「同 key 的请求间隔」，配额由 keyPool 控制 */
  private keyLimiters = new Map<number, Bottleneck>();

  private readonly MAX_BATCH_SIZE = PUBG_API_MAX_BATCH_SIZE;
  private cachedAxiosInstance: AxiosInstance | null = null;
  private cachedAxiosOptions: AxiosInstanceOptions | null = null;
  /** API 请求 hook 列表（每次实际 HTTP 尝试触发 onRequest → onResponse/onError） */
  private readonly requestHooks = new Set<ApiRequestHook>();
  private requestSeq = 0;
  private traceSeq = 0;

  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
    private logger: DualOutputLoggerService,
    private apiStatsService: ApiStatsService,
    private apiRequestDetailService: ApiRequestDetailService,
  ) {
    this.initializeApiTokens();
    // 内置 recorder hook：记录每次请求/响应并归档 JSONL（详见 api-request-detail.service）
    this.registerRequestHook(this.apiRequestDetailService.createRecorderHook());
  }

  /**
   * 注册 API 请求 hook。返回注销函数。
   * hook 抛错会被隔离，不影响实际请求。
   */
  registerRequestHook(hook: ApiRequestHook): () => void {
    this.requestHooks.add(hook);
    return () => {
      this.requestHooks.delete(hook);
    };
  }

  private nextTraceId(): string {
    this.traceSeq += 1;
    return `api-${Date.now()}-${this.traceSeq}`;
  }

  private nextRequestId(): string {
    this.requestSeq += 1;
    return `req-${Date.now()}-${this.requestSeq}`;
  }

  private buildStartContext(
    traceId: string,
    endpoint: string,
    url: string,
    config: any,
    tokenUsed: string,
    attempt: number,
    maxAttempts: number,
  ): ApiRequestStartContext {
    const params = parseUrlParams(url);
    return {
      requestId: this.nextRequestId(),
      traceId,
      requestTime: new Date(),
      endpoint,
      url,
      method: 'GET',
      tokenUsed,
      attempt,
      maxAttempts,
      params: Object.keys(params).length ? params : undefined,
      requestBody: config?.data,
    };
  }

  private emitRequest(ctx: ApiRequestStartContext): void {
    for (const hook of this.requestHooks) {
      try {
        hook.onRequest?.(ctx);
      } catch (e) {
        this.logger.warn(
          `[API hook] ${hook.name ?? 'hook'}.onRequest 失败：${(e as Error)?.message ?? e}`,
        );
      }
    }
  }

  private emitResponse(ctx: ApiRequestEndContext): void {
    for (const hook of this.requestHooks) {
      try {
        hook.onResponse?.(ctx);
      } catch (e) {
        this.logger.warn(
          `[API hook] ${hook.name ?? 'hook'}.onResponse 失败：${(e as Error)?.message ?? e}`,
        );
      }
    }
  }

  private emitError(ctx: ApiRequestEndContext): void {
    for (const hook of this.requestHooks) {
      try {
        hook.onError?.(ctx);
      } catch (e) {
        this.logger.warn(
          `[API hook] ${hook.name ?? 'hook'}.onError 失败：${(e as Error)?.message ?? e}`,
        );
      }
    }
  }

  async onModuleInit() {
    // 不再从数据库恢复 lastRequest：多 key 时那是全局单值，
    // 语义本来就是错的；现在每个 key 的冷却/配额都在内存里。

    // 把管理端添加的 key 追加进池子（env 的已经在构造函数里装好了）。
    // env 的 key 不落库：它们由部署配置决定，重启就会出现，删了也没意义。
    await this.loadDbKeys();
  }

  /** 从 api_keys 表加载所有启用的 key，追加到内存池 */
  private async loadDbKeys(): Promise<void> {
    try {
      const rows = await this.prisma.client.apiKey.findMany({
        where: { enabled: true },
      });
      for (const r of rows) {
        this.keyPool?.addKey(`db:${r.id}`, r.token, r.label);
      }
      if (rows.length) {
        this.logger.log(`[API Key] 从数据库加载 ${rows.length} 个 key`);
      }
    } catch (e: any) {
      // 表还不存在（迁移未跑）时不要让整个服务起不来
      this.logger.warn(`[API Key] 加载数据库 key 失败：${e.message}`);
    }
  }

  /**
   * 运行时添加 key：写库 + 立刻进池子。
   *
   * 只写库不更新池子的话，要等下次重启才生效 —— 管理端点了「添加」
   * 却没有任何变化，用户会以为没成功。
   */
  async addRuntimeKey(
    token: string,
    label: string | null,
  ): Promise<{ id: number }> {
    const row = await this.prisma.client.apiKey.create({
      data: {
        token: token.trim(),
        label: label?.trim() || null,
        enabled: true,
      },
    });
    this.keyPool?.addKey(`db:${row.id}`, row.token, row.label);
    this.logger.log(`[API Key] 新增 key db:${row.id}（${label || '无备注'}）`);
    return { id: row.id };
  }

  /** 启用/停用数据库里的 key，并同步到内存池 */
  async setRuntimeKeyEnabled(id: number, enabled: boolean): Promise<boolean> {
    const row = await this.prisma.client.apiKey.findUnique({ where: { id } });
    if (!row) return false;
    await this.prisma.client.apiKey.update({
      where: { id },
      data: { enabled },
    });
    const keyId = `db:${id}`;
    if (enabled) {
      // 停用后再启用：池子里可能已经没有它（被 removeKey 摘掉了），补回来
      this.keyPool?.addKey(keyId, row.token, row.label);
      this.keyPool?.setEnabled(keyId, true);
    } else {
      this.keyPool?.setEnabled(keyId, false);
    }
    return true;
  }

  /** 删除数据库里的 key，并从内存池摘掉 */
  async removeRuntimeKey(id: number): Promise<boolean> {
    const row = await this.prisma.client.apiKey.findUnique({ where: { id } });
    if (!row) return false;
    await this.prisma.client.apiKey.delete({ where: { id } });
    this.keyPool?.removeKey(`db:${id}`);
    this.logger.log(`[API Key] 删除 key db:${id}`);
    return true;
  }

  /**
   * 获取或创建 Axios 实例
   *
   * 功能说明：
   * - 如果已存在缓存实例且配置相同，则返回缓存实例
   * - 如果配置变化或不存在缓存，则创建新实例并缓存
   * - 支持自定义配置（超时、代理等）
   *
   * @param options - 可选的实例配置
   * @returns Axios 实例
   */
  getOrCreateAxiosInstance(options?: AxiosInstanceOptions): AxiosInstance {
    if (
      this.cachedAxiosInstance &&
      this.cachedAxiosOptions &&
      this.isOptionsEqual(options, this.cachedAxiosOptions)
    ) {
      return this.cachedAxiosInstance;
    }

    const instanceOptions: any = {
      maxContentLength: Infinity,
      maxBodyLength: Infinity,
      headers: {
        'Accept-Encoding': 'gzip,deflate',
      },
      decompress: true,
      timeout:
        options?.timeout ||
        this.configService.get<number>('PUBG_TELEMETRY_TIMEOUT', 120000),
      httpAgent: new http.Agent({ keepAlive: true, maxSockets: 10 }),
      httpsAgent: new https.Agent({ keepAlive: true, maxSockets: 10 }),
    };

    if (options?.proxy) {
      instanceOptions.proxy = options.proxy;
    }

    this.cachedAxiosInstance = axios.create(instanceOptions);
    this.cachedAxiosOptions = options || {};

    return this.cachedAxiosInstance;
  }

  /**
   * 比较两个配置对象是否相等
   */
  private isOptionsEqual(
    options1?: AxiosInstanceOptions,
    options2?: AxiosInstanceOptions,
  ): boolean {
    if (!options1 && !options2) return true;
    if (!options1 || !options2) return false;

    const timeoutEqual = options1.timeout === options2.timeout;
    const proxyEqual =
      JSON.stringify(options1.proxy) === JSON.stringify(options2.proxy);

    return timeoutEqual && proxyEqual;
  }

  // ============================================================
  // 私有方法 - Token 管理
  // ============================================================

  /**
   * 初始化 API Token 列表
   *
   * 功能说明：
   * - 按优先级读取配置：PUBG_API_KEY_N > PUBG_API_KEYS > PUBG_API_KEY
   * - 为每个 Token 创建独立的限流器
   * - 使用轮询方式分配请求
   */
  private initializeApiTokens() {
    const tokens: string[] = [];

    // 方式 1：PUBG_API_KEY_1, PUBG_API_KEY_2, ...
    let index = 1;
    while (true) {
      const token = this.configService.get<string>(`PUBG_API_KEY_${index}`);
      if (token && token.trim().length > 0) {
        tokens.push(token.trim());
        index++;
      } else {
        break;
      }
    }

    // 方式 2：PUBG_API_KEYS（逗号分隔）
    if (tokens.length === 0) {
      const apiKeys = this.configService.get<string>('PUBG_API_KEYS');
      if (apiKeys) {
        tokens.push(
          ...apiKeys
            .split(',')
            .map((t) => t.trim())
            .filter((t) => t.length > 0),
        );
      }
    }

    // 方式 3：单个 PUBG_API_KEY
    if (tokens.length === 0) {
      const single = this.configService.get<string>('PUBG_API_KEY');
      if (single && single.trim().length > 0) tokens.push(single.trim());
    }

    if (tokens.length === 0) {
      this.logger.error('No PUBG API keys configured');
      throw new Error('No PUBG API keys configured');
    }

    const quota =
      Number(
        this.configService.get<string>('PUBG_API_QUOTA_PER_MINUTE') ?? 10,
      ) || 10;
    this.keyPool = new ApiKeyPool(tokens, quota);

    // 每个 key 一个 limiter：只保证「同一个 key 的请求不会太密集」，
    // 真正的总量控制交给 keyPool 的滑窗配额。
    const minInterval =
      Number(
        this.configService.get<string>('PUBG_API_MIN_INTERVAL_MS') ?? 1000,
      ) || 1000;
    tokens.forEach((_, i) => {
      this.keyLimiters.set(
        i,
        new Bottleneck({ maxConcurrent: 1, minTime: minInterval }),
      );
    });

    this.logger.log(
      `Initializing ${tokens.length} API tokens (quota ${quota}/min each, minInterval ${minInterval}ms)`,
    );
  }

  /** 管理端用：当前 key 池快照 */
  getKeySnapshot() {
    return this.keyPool?.snapshot() ?? [];
  }

  // ============================================================
  // 私有方法 - 请求时间管理
  // ============================================================

  // ============================================================
  // 私有方法 - HTTP 请求
  // ============================================================

  /**
   * 执行带限流的 API 请求。
   *
   * 每次实际 HTTP 尝试（含重试）都会按 hook 生命周期触发：
   *   onRequest → onResponse / onError
   * 内置 recorder hook 负责记录请求/返回值与元信息，apiStats 同步记统计。
   */
  private async makeApiRequest<T>(
    url: string,
    config: any,
    retryCount: number,
    endpoint: string,
  ): Promise<any> {
    const pool = this.keyPool;
    if (!pool) throw new Error('API key pool not initialized');

    let lastError: any = null;
    let rateLimited = false;
    const traceId = this.nextTraceId();

    for (let attempt = 1; attempt <= retryCount; attempt++) {
      const lease = pool.acquire();

      // 全部 key 都在冷却或配额用尽：等最早可用的那个
      if (!lease) {
        const wait = pool.waitMs();
        this.logger.warn(
          `No API key available, waiting ${Math.round(wait / 1000)}s (${attempt}/${retryCount})`,
        );
        await sleep(wait);
        continue;
      }

      const limiter = this.keyLimiters.get(lease.index);
      const reqConfig = {
        ...config,
        headers: {
          ...(config.headers || {}),
          Authorization: `Bearer ${lease.token}`,
        },
      };
      const base = this.buildStartContext(
        traceId,
        endpoint,
        url,
        config,
        lease.masked,
        attempt,
        retryCount,
      );
      this.emitRequest(base);
      const startTime = Date.now();

      try {
        const response = limiter
          ? await limiter.schedule(() => axios.get<T>(url, reqConfig))
          : await axios.get<T>(url, reqConfig);

        const responseTime = Date.now() - startTime;
        pool.reportOk(lease.index);
        this.emitResponse({
          ...base,
          responseTime,
          success: true,
          rateLimited,
          responseStatus: response?.status,
          response: response?.data,
          responseHeaders: pickSafeHeaders(response?.headers),
        });
        void this.apiStatsService.recordRequest(
          endpoint,
          responseTime,
          true,
          rateLimited,
        );
        return response;
      } catch (error) {
        const responseTime = Date.now() - startTime;
        const { status, message: errorMessage } = describeRequestError(error);
        lastError = error;
        const errResponse: ApiRequestEndContext = {
          ...base,
          responseTime,
          success: false,
          rateLimited,
          responseStatus: status,
          response: error?.response?.data,
          responseHeaders: pickSafeHeaders(error?.response?.headers),
          error: errorMessage,
        };

        // 429：给这个 key 打冷却，立刻换下一个，不在这里睡
        if (status === 429) {
          rateLimited = true;
          errResponse.rateLimited = true;
          const retryAfter = Number(error?.response?.headers?.['retry-after']);
          pool.reportRateLimited(lease.index, retryAfter);
          this.logger.warn(
            `API rate limited on key #${lease.index} ${lease.masked}, switching key (${attempt}/${retryCount})`,
          );
          this.emitError(errResponse);
          void this.apiStatsService.recordRequest(
            endpoint,
            responseTime,
            false,
            true,
          );
          continue;
        }

        // 401/403：key 本身无效，永久踢出轮询
        if (status === 401 || status === 403) {
          pool.reportAuthFail(lease.index, `${status} ${errorMessage}`);
          this.logger.error(
            `API key #${lease.index} ${lease.masked} rejected (${status}), disabled`,
          );
          this.emitError(errResponse);
          void this.apiStatsService.recordRequest(
            endpoint,
            responseTime,
            false,
            rateLimited,
          );
          continue;
        }

        // 404 / 400 / 422 这类是确定性失败：重试不会变，只浪费请求和等待。
        if (
          typeof status === 'number' &&
          status >= 400 &&
          status < 500 &&
          status !== 408 &&
          status !== 429
        ) {
          this.emitError(errResponse);
          void this.apiStatsService.recordRequest(
            endpoint,
            responseTime,
            false,
            rateLimited,
          );
          throw error;
        }

        pool.reportFail(lease.index, errorMessage);
        this.emitError(errResponse);
        void this.apiStatsService.recordRequest(
          endpoint,
          responseTime,
          false,
          rateLimited,
        );

        if (attempt >= retryCount) break;

        this.logger.warn(
          `API request failed, retrying (${attempt}/${retryCount})...`,
        );
        await sleep(1000 * attempt);
      }
    }

    throw lastError || new Error('Max retries exceeded');
  }

  /**
   * 执行直接请求（不限流）
   *
   * 支持自动重试；每次尝试同样触发请求 hook（每次尝试都落一条，含重试）。
   */
  private async makeDirectRequest<T>(
    url: string,
    config: any,
    retryCount: number,
    endpoint: string,
    axiosInstance: AxiosInstance = axios,
  ): Promise<any> {
    let attempts = 0;
    const isTelemetry = endpoint === 'telemetry';
    const traceId = this.nextTraceId();

    while (attempts < retryCount) {
      attempts += 1;
      const base = this.buildStartContext(
        traceId,
        endpoint,
        url,
        config,
        'direct',
        attempts,
        retryCount,
      );
      this.emitRequest(base);
      const startTime = Date.now();

      try {
        const response = await axiosInstance.get<T>(url, config);
        const responseTime = Date.now() - startTime;
        this.emitResponse({
          ...base,
          responseTime,
          success: true,
          rateLimited: false,
          responseStatus: response?.status,
          response: response?.data,
          responseHeaders: pickSafeHeaders(response?.headers),
        });
        void this.apiStatsService.recordRequest(
          endpoint,
          responseTime,
          true,
          false,
        );

        if (isTelemetry) {
          const eventCount = Array.isArray(response.data)
            ? response.data.length
            : 0;
          this.logger.log(
            `Telemetry downloaded in ${responseTime}ms: ${eventCount} events`,
          );
        }

        return response;
      } catch (error) {
        const responseTime = Date.now() - startTime;
        const { status, message: errorMessage } = describeRequestError(error);
        this.emitError({
          ...base,
          responseTime,
          success: false,
          rateLimited: false,
          responseStatus: status,
          response: error?.response?.data,
          responseHeaders: pickSafeHeaders(error?.response?.headers),
          error: errorMessage,
        });
        void this.apiStatsService.recordRequest(
          endpoint,
          responseTime,
          false,
          false,
        );

        if (attempts >= retryCount) throw error;
        const delay = isTelemetry
          ? Math.min(5000 * attempts, 30000)
          : 1000 * attempts;
        this.logger.warn(
          `Direct request failed, retrying (${attempts}/${retryCount})...`,
        );
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
    throw new Error('Max retries exceeded');
  }

  // ============================================================
  // 公开 API - 比赛数据
  // ============================================================

  /**
   * 获取比赛数据
   *
   * 功能说明：
   * - 从 PUBG API 获取指定比赛的详细信息
   * - 返回完整的 API 响应数据
   *
   * @param matchId - 比赛 ID
   * @param axiosInstance - 可选的自定义 axios 实例（用于代理共享等场景）
   * @returns 完整的 match API 响应
   */
  /**
   * 解析区服：显式参数 > `PUBG_DEFAULT_SHARD` > 旧 `PUBG_API_REGION` > steam。
   * 非法值直接抛，避免「查得到人但 0 场对局」这种静默错误。
   */
  private resolveShard(shard?: string): PubgShard {
    if (shard) {
      const s = shard.trim().toLowerCase();
      if ((PUBG_SHARDS as readonly string[]).includes(s)) return s as PubgShard;
      throw new Error(
        `未知区服「${shard}」（可选：${PUBG_SHARDS.join(' / ')}）`,
      );
    }
    const configured =
      this.configService.get<string>('PUBG_DEFAULT_SHARD') ??
      this.configService.get<string>('PUBG_API_REGION');
    const s = (configured ?? '').trim().toLowerCase();
    if ((PUBG_SHARDS as readonly string[]).includes(s)) return s as PubgShard;
    return PUBG_DEFAULT_SHARD_FALLBACK;
  }

  async getMatch(
    matchId: string,
    axiosInstance?: AxiosInstance,
  ): Promise<PubgMatchResponse> {
    const region = this.resolveShard();
    const timeout = this.configService.get<number>('PUBG_API_TIMEOUT', 30000);
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );

    const matchUrl = `https://api.pubg.com/shards/${region}/matches/${matchId}`;

    const response = await this.makeDirectRequest<PubgMatchResponse>(
      matchUrl,
      {
        headers: { Accept: 'application/vnd.api+json' },
        timeout,
      },
      retryCount,
      'match',
      axiosInstance,
    );

    return response.data;
  }

  /**
   * 获取比赛遥测数据
   *
   * 功能说明：
   * - 从遥测 URL 获取比赛事件数据
   * - 独立超时配置（默认 120 秒）
   *
   * @param telemetryUrl - 遥测数据 URL
   * @param axiosInstance - 可选的自定义 axios 实例（用于代理共享等场景）
   * @returns 遥测事件列表
   */
  async getMatchTelemetry(
    telemetryUrl: string,
    axiosInstance?: AxiosInstance,
  ): Promise<TelemetryEvent[]> {
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );

    const response = await this.makeDirectRequest<TelemetryEvent[]>(
      telemetryUrl,
      {
        maxContentLength: Infinity,
        maxBodyLength: Infinity,
        headers: { 'Accept-Encoding': 'gzip,deflate' },
      },
      retryCount,
      'telemetry',
      axiosInstance,
    );

    return response.data;
  }

  /**
   * 获取比赛数据及遥测数据（原子操作）
   *
   * 功能说明：
   * - 严格按照 PUBG API 规范，先获取 match 数据，再获取遥测数据
   * - 保证同一比赛的 match 与 telemetry 按顺序连续请求
   * - 遥测 URL 从 match 数据的 included assets 中提取
   * - 内部使用同一个 axios 实例（便于网络代理共享）
   *
   * @param matchId - 比赛 ID
   * @returns 包含完整 match 数据和遥测事件的结果
   */
  async getMatchWithTelemetry(matchId: string): Promise<{
    matchData: PubgMatchResponse;
    telemetryEvents: TelemetryEvent[];
  }> {
    const axiosInstance = this.getOrCreateAxiosInstance();

    const matchData = await this.getMatch(matchId, axiosInstance);

    const telemetryUrl = (matchData.included || []).find(
      (item) => item.type === 'asset' && item.attributes?.name === 'telemetry',
    )?.attributes?.URL;

    const telemetryEvents = telemetryUrl
      ? await this.getMatchTelemetry(telemetryUrl, axiosInstance)
      : [];

    return {
      matchData,
      telemetryEvents,
    };
  }

  // ============================================================
  // 公开 API - 玩家查询
  // ============================================================

  /**
   * 通过昵称查询玩家（支持批量查询，最多 10 个）
   *
   * 功能说明：
   * - 支持单个昵称或昵称数组
   * - 自动分批处理（每批最多 10 个）
   * - 返回所有匹配的玩家信息
   *
   * @param nicknames - 用户昵称（单个字符串或字符串数组）
   * @returns 玩家信息列表
   */
  /**
   * 官方 player 对象 → `PubgPlayerInfo`。
   *
   * 2026-12-16 之前这段映射在 4 个地方各抄一遍（`getPlayersByNicknames` /
   * `getPlayersByAccountIds` / 单玩家 / 另一处批量），每加一个字段要改 4 处 ——
   * `banType` / `titleId` / `patchVersion` 就是因此一直没被带出来。
   */
  private mapPlayer(user: any): PubgPlayerInfo {
    const a = user?.attributes ?? {};
    return {
      id: user.id,
      name: a.name,
      clanId: a.clanId || undefined,
      shardId: a.shardId || undefined,
      titleId: a.titleId || undefined,
      patchVersion: a.patchVersion || undefined,
      banType: a.banType || undefined,
      matches: user?.relationships?.matches?.data?.map((m: any) => m.id) || [],
    };
  }

  /** clanId → 战队信息；命中缓存直接返回（含「查不到」的负缓存） */
  private readonly clanCache = new Map<
    string,
    { at: number; info: PubgClanInfo | null }
  >();

  /** 战队信息缓存 TTL：改名/人数变化以天计，24h 足够 */
  private static readonly CLAN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
  /** 查不到（404 / 战队解散）的负缓存 TTL，避免每轮都重试 */
  private static readonly CLAN_NEGATIVE_TTL_MS = 6 * 60 * 60 * 1000;

  /**
   * 查战队信息（名称 / tag / 等级 / 人数）。
   *
   * 走同一个限流器与重试；结果按 clanId 缓存 24h（查不到缓存 6h）。
   * 巡检时调用方应先按 clanId 去重，避免同一战队重复请求。
   */
  async getClanById(
    clanId: string,
    shard?: string,
  ): Promise<PubgClanInfo | null> {
    if (!clanId) return null;

    const region = this.resolveShard(shard);
    const cacheKey = `${region}:${clanId}`;
    const hit = this.clanCache.get(cacheKey);
    if (hit) {
      const ttl =
        hit.info !== null
          ? PubgApiService.CLAN_CACHE_TTL_MS
          : PubgApiService.CLAN_NEGATIVE_TTL_MS;
      if (Date.now() - hit.at < ttl) return hit.info;
    }

    const timeout = this.configService.get<number>('PUBG_API_TIMEOUT', 30000);
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );

    try {
      const res = await this.makeApiRequest<any>(
        `https://api.pubg.com/shards/${region}/clans/${encodeURIComponent(clanId)}`,
        {
          headers: { Accept: 'application/vnd.api+json' },
          timeout,
        },
        retryCount,
        'clan',
      );
      const d = res?.data?.data;
      const info: PubgClanInfo | null = d
        ? {
            id: d.id,
            name: d.attributes?.clanName ?? '',
            tag: d.attributes?.clanTag || undefined,
            level: d.attributes?.clanLevel ?? undefined,
            memberCount: d.attributes?.clanMemberCount ?? undefined,
          }
        : null;
      this.clanCache.set(cacheKey, { at: Date.now(), info });
      return info;
    } catch (e) {
      // 404 = 战队不存在/已解散（正常情况），按负缓存处理；其它错误不缓存
      const status = e?.response?.status;
      if (status === 404) {
        this.clanCache.set(cacheKey, { at: Date.now(), info: null });
        return null;
      }
      this.logger.warn(
        `Clan lookup failed for ${clanId}: ${(e as Error)?.message ?? e}`,
      );
      return null;
    }
  }

  async getPlayersByNicknames(
    nicknames: string | string[],
    shard?: string,
  ): Promise<PubgPlayerInfo[]> {
    const region = this.resolveShard(shard);
    const timeout = this.configService.get<number>('PUBG_API_TIMEOUT', 30000);
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );

    const userSearchUrl = `https://api.pubg.com/shards/${region}/players`;

    const nicknameList = Array.isArray(nicknames) ? nicknames : [nicknames];

    const batches: string[][] = [];
    for (let i = 0; i < nicknameList.length; i += this.MAX_BATCH_SIZE) {
      batches.push(nicknameList.slice(i, i + this.MAX_BATCH_SIZE));
    }

    const allResults: PubgPlayerInfo[] = [];

    for (const batch of batches) {
      const response = await this.makeApiRequest<any>(
        userSearchUrl,
        {
          headers: { Accept: 'application/vnd.api+json' },
          params: { 'filter[playerNames]': batch.join(',') },
          timeout,
        },
        retryCount,
        'player',
      );

      if (response.data.data && response.data.data.length > 0) {
        const players = response.data.data.map((user: any) =>
          this.mapPlayer(user),
        );
        allResults.push(...players);
      }
    }

    return allResults;
  }

  /**
   * 按 accountId 批量查玩家（昵称以这里的返回为准）。
   *
   * 为什么需要它：`filter[playerNames]` 是按"名字"查，玩家一旦改名就查不到了，
   * 而 accountId 改名不变。要检测改名只能用 ID 反查当前昵称。
   *
   * 每批最多 10 个（PUBG API 限制），走同一个限流器。
   */
  async getPlayersByAccountIds(
    ids: string[],
    shard?: string,
  ): Promise<PubgPlayerInfo[]> {
    const region = this.resolveShard(shard);
    const timeout = this.configService.get<number>('PUBG_API_TIMEOUT', 30000);
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );
    const url = `https://api.pubg.com/shards/${region}/players`;

    const list = [...new Set(ids.filter(Boolean))];
    const out: PubgPlayerInfo[] = [];

    for (let i = 0; i < list.length; i += 10) {
      const batch = list.slice(i, i + 10);
      try {
        const response = await this.makeApiRequest<any>(
          url,
          {
            headers: { Accept: 'application/vnd.api+json' },
            params: { 'filter[playerIds]': batch.join(',') },
            timeout,
          },
          retryCount,
          'player',
        );
        const arr = response?.data?.data || [];
        for (const u of arr) {
          out.push({
            id: u.id,
            name: u.attributes.name,
            clanId: u.attributes.clanId,
            shardId: u.attributes.shardId,
            matches:
              u.relationships?.matches?.data?.map((m: any) => m.id) || [],
          });
        }
      } catch (e) {
        // 单批失败不影响其他批
        this.logger?.warn?.(
          `getPlayersByAccountIds batch failed: ${(e as Error)?.message ?? e}`,
        );
      }
    }
    return out;
  }

  /**
   * 通过昵称查询单个玩家（兼容旧接口）
   *
   * @param nickname - 用户昵称
   * @returns 玩家信息
   */
  async getPlayerByNickname(
    nickname: string,
    shard?: string,
  ): Promise<PubgPlayerInfo> {
    const players = await this.getPlayersByNicknames(nickname, shard);

    if (players.length === 0) {
      throw new Error(`User with nickname "${nickname}" not found`);
    }

    return players[0];
  }

  /**
   * 通过玩家 ID 查询单个玩家
   *
   * 功能说明：
   * - 返回单个玩家对象，不是数组
   *
   * @param playerId - 玩家 ID
   * @returns 玩家信息
   */
  async getPlayerById(
    playerId: string,
    shard?: string,
  ): Promise<PubgPlayerInfo> {
    const region = this.resolveShard(shard);
    const timeout = this.configService.get<number>('PUBG_API_TIMEOUT', 30000);
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );

    const userUrl = `https://api.pubg.com/shards/${region}/players/${playerId}`;

    const response = await this.makeApiRequest<any>(
      userUrl,
      {
        headers: { Accept: 'application/vnd.api+json' },
        timeout,
      },
      retryCount,
      'player',
    );

    const user = response.data.data;

    return this.mapPlayer(user);
  }

  /**
   * 通过玩家 ID 批量查询玩家信息（支持批量查询，最多 10 个）
   *
   * 功能说明：
   * - 支持单个 ID 或 ID 数组
   * - 自动分批处理（每批最多 10 个）
   * - 返回所有匹配的玩家信息
   *
   * @param playerIds - 玩家 ID 列表（支持单个或多个）
   * @returns 玩家信息列表
   */
  async getPlayersByIds(
    playerIds: string | string[],
    shard?: string,
  ): Promise<PubgPlayerInfo[]> {
    const region = this.resolveShard(shard);
    const timeout = this.configService.get<number>('PUBG_API_TIMEOUT', 30000);
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );

    const userSearchUrl = `https://api.pubg.com/shards/${region}/players`;

    const playerIdList = Array.isArray(playerIds) ? playerIds : [playerIds];

    const batches: string[][] = [];
    for (let i = 0; i < playerIdList.length; i += this.MAX_BATCH_SIZE) {
      batches.push(playerIdList.slice(i, i + this.MAX_BATCH_SIZE));
    }

    const allResults: PubgPlayerInfo[] = [];

    for (const batch of batches) {
      const response = await this.makeApiRequest<any>(
        userSearchUrl,
        {
          headers: { Accept: 'application/vnd.api+json' },
          params: { 'filter[playerIds]': batch.join(',') },
          timeout,
        },
        retryCount,
        'player',
      );

      if (response.data.data && response.data.data.length > 0) {
        const players = response.data.data.map((user: any) =>
          this.mapPlayer(user),
        );
        allResults.push(...players);
      }
    }

    return allResults;
  }

  // ============================================================
  // 公开 API - 赛季查询
  // ============================================================

  /**
   * 获取所有赛季列表
   *
   * 功能说明：
   * - 从 PUBG API 获取指定区域的所有赛季
   * - 返回赛季 ID、是否当前赛季、开始/结束时间
   *
   * @returns 赛季列表
   */
  async getAllSeasons(shard?: string): Promise<PubgSeason[]> {
    const region = this.resolveShard(shard);
    const timeout = this.configService.get<number>('PUBG_API_TIMEOUT', 30000);
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );

    const seasonsUrl = `https://api.pubg.com/shards/${region}/seasons`;

    const response = await this.makeApiRequest<any>(
      seasonsUrl,
      {
        headers: { Accept: 'application/vnd.api+json' },
        timeout,
      },
      retryCount,
      'season',
    );

    const seasons = response.data.data.map((s: any) => ({
      id: s.id,
      // 官方字段是 isCurrentSeason（不是 isCurrent）；兼容旧字段名
      isCurrent: !!(s.attributes.isCurrentSeason ?? s.attributes.isCurrent),
      startDate: s.attributes.startDate,
      endDate: s.attributes.endDate,
    }));

    this.logger.log(`Found ${seasons.length} seasons`);
    return seasons;
  }

  /**
   * 玩家赛季统计（官方 `players/{id}/seasons/{seasonId}`）。
   *
   * 返回 `attributes.gameModeStats`（按模式分组）；没有数据时官方 404，
   * 由调用方按 `not_found` 负缓存处理。请求走统一限流/重试/统计。
   */
  async getPlayerSeasonStats(
    playerId: string,
    seasonId: string,
    shard?: string,
  ): Promise<PubgGameModeStatsMap> {
    const region = this.resolveShard(shard);
    const timeout = this.configService.get<number>('PUBG_API_TIMEOUT', 30000);
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );
    const url =
      `https://api.pubg.com/shards/${region}/players/` +
      `${encodeURIComponent(playerId)}/seasons/${encodeURIComponent(seasonId)}`;
    const response = await this.makeApiRequest<any>(
      url,
      {
        headers: { Accept: 'application/vnd.api+json' },
        timeout,
      },
      retryCount,
      'player-season',
    );
    return this.extractGameModeStats(response);
  }

  /**
   * 玩家生涯统计（官方 `players/{id}/seasons/lifetime`）。
   *
   * 官方只支持 PC（steam）；其它区服由调用方直接标记 unsupported，不请求。
   */
  async getPlayerLifetimeStats(
    playerId: string,
    shard?: string,
  ): Promise<PubgGameModeStatsMap> {
    const region = this.resolveShard(shard);
    const timeout = this.configService.get<number>('PUBG_API_TIMEOUT', 30000);
    const retryCount = this.configService.get<number>(
      'PUBG_API_RETRY_COUNT',
      3,
    );
    const url =
      `https://api.pubg.com/shards/${region}/players/` +
      `${encodeURIComponent(playerId)}/seasons/lifetime`;
    const response = await this.makeApiRequest<any>(
      url,
      {
        headers: { Accept: 'application/vnd.api+json' },
        timeout,
      },
      retryCount,
      'player-lifetime',
    );
    return this.extractGameModeStats(response);
  }

  /** 从 JSON:API 响应里取 `data.attributes.gameModeStats`（非对象按空处理） */
  private extractGameModeStats(response: any): PubgGameModeStatsMap {
    const raw = response?.data?.data?.attributes?.gameModeStats;
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as PubgGameModeStatsMap)
      : {};
  }
}
