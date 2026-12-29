// src/pubg/api-request-detail.service.ts
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import type {
  ApiRequestEndContext,
  ApiRequestHook,
  ApiRequestStartContext,
} from './api-request-hooks';

/**
 * API 请求明细：内存环形缓冲（最近 N 条）+ 每日 JSONL 归档（logs/api-*.log）。
 * 管理端只在「API」页以结构化列表/详情抽屉展示；日志页（app/error/task 纯文本）不展示本记录。
 *
 * 模式：
 *   - PubgApiService 每次 HTTP 尝试（含重试）触发 request hook；
 *   - 本服务作为内置 recorder hook 收集「请求开始 + 响应/错误」，合并成一条记录：
 *     requestId / traceId / endpoint / url / params / key(脱敏) / attempt / status /
 *     responseTime / success / rateLimited / error / 返回值预览(responseData) 等；
 *   - 内存只保留最近 N 条（容量/时间双限，供管理端「最近请求」实时看）；
 *   - 持久归档写 logs/api-YYYY-MM-DD.log（JSONL），由日志系统的
 *     定时 + 定量清理（LOG_RETENTION_DAYS / LOG_MAX_FILES_PER_CHANNEL / LOG_MAX_CHANNEL_MB）负责；
 *   - 返回值序列化做了大小/大数组保护（API_RESPONSE_MAX_CHARS，默认 4000 字符），
 *     超过上限标 responseTruncated=true 并记录原始大小；遥测这类超大数组只记长度+样本。
 *
 * 环境变量（均可选，缺省如下）：
 *   API_REQUEST_RING_SIZE=500
 *   API_RESPONSE_MAX_CHARS=4000
 *   API_REQUEST_RETENTION_DAYS=7
 */

export interface ApiRequestRecord {
  id: number;
  requestId: string;
  traceId: string;
  requestTime: Date;
  url: string;
  method: string;
  tokenUsed: string;
  responseTime: number;
  success: boolean;
  error?: string;
  responseData?: string;
  responseSize?: number;
  responseTruncated?: boolean;
  responseStatus?: number;
  rateLimited?: boolean;
  endpoint: string;
  attempt?: number;
  maxAttempts?: number;
  params?: Record<string, string>;
  requestBody?: string;
}

function envNumber(key: string, fallback: number): number {
  const n = Number(process.env[key]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

@Injectable()
export class ApiRequestDetailService implements OnModuleInit, OnModuleDestroy {
  /** 内存里保留最近 N 条，供管理端「最近请求」实时展示 */
  private readonly capacity: number;
  /** 返回值记入日志/环形缓冲的最大字符数（防大响应撑爆内存/日志） */
  private readonly responseMaxChars: number;
  /** 环形缓冲按时间清理：超过 N 天的记录丢弃 */
  private readonly retentionDays: number;
  private readonly cleanupIntervalMs = 60 * 60 * 1000;
  private cleanupTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly logger: DualOutputLoggerService) {
    this.capacity = Math.max(
      50,
      Math.floor(envNumber('API_REQUEST_RING_SIZE', 500)),
    );
    this.responseMaxChars = Math.max(
      200,
      Math.floor(envNumber('API_RESPONSE_MAX_CHARS', 4000)),
    );
    this.retentionDays = envNumber('API_REQUEST_RETENTION_DAYS', 7);
  }

  private readonly ring: ApiRequestRecord[] = [];
  /** 尚未收到响应的请求开始上下文（key=requestId），供 hook 配对 */
  private readonly pendingStarts = new Map<string, ApiRequestStartContext>();
  private nextId = 1;

  onModuleInit(): void {
    this.prune();
    if (!this.cleanupTimer) {
      this.cleanupTimer = setInterval(
        () => this.prune(),
        this.cleanupIntervalMs,
      );
      this.cleanupTimer.unref?.();
    }
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }

  /**
   * 内置 recorder hook：由 PubgApiService 注册到请求生命周期里。
   * onRequest 暂存请求开始信息，onResponse/onError 补齐响应后落一条记录。
   */
  createRecorderHook(): ApiRequestHook {
    return {
      name: 'api-request-recorder',
      onRequest: (ctx) => {
        this.pendingStarts.set(ctx.requestId, ctx);
        // 防止异常路径导致永远不消费：只保留最近 2000 个开始上下文
        if (this.pendingStarts.size > 2000) {
          const oldest = this.pendingStarts.keys().next().value;
          if (oldest) this.pendingStarts.delete(oldest);
        }
      },
      onResponse: (ctx) => this.recordFromHook(ctx, false),
      onError: (ctx) => this.recordFromHook(ctx, true),
    };
  }

  private recordFromHook(ctx: ApiRequestEndContext, failed: boolean): void {
    const started = this.pendingStarts.get(ctx.requestId);
    this.pendingStarts.delete(ctx.requestId);
    const base = started ?? ctx;
    const body = this.serializeResponse(ctx.response);
    const requestBody = this.serializeRequestBody(base.requestBody);
    this.storeRecord({
      requestId: ctx.requestId,
      traceId: ctx.traceId,
      requestTime: base.requestTime ?? ctx.requestTime ?? new Date(),
      url: ctx.url,
      method: ctx.method || 'GET',
      tokenUsed: ctx.tokenUsed,
      responseTime: Math.max(0, Math.round(Number(ctx.responseTime) || 0)),
      success: !!ctx.success && !failed,
      error: ctx.error ? String(ctx.error) : undefined,
      responseData: body.data,
      responseSize: body.size,
      responseTruncated: body.truncated,
      responseStatus: ctx.responseStatus,
      rateLimited: ctx.rateLimited,
      endpoint: ctx.endpoint,
      attempt: ctx.attempt,
      maxAttempts: ctx.maxAttempts,
      params: base.params,
      requestBody,
    });
  }

  /**
   * 兼容旧调用（外部脚本/旧路径）：直接构造一条完整记录。
   * 新代码走 hook 自动记录，不需要手工调用。
   */
  async recordRequest(
    url: string,
    method: string,
    tokenUsed: string,
    responseTime: number,
    success: boolean,
    endpoint: string,
    error?: string,
    responseData?: string,
  ): Promise<void> {
    const now = new Date();
    const id = `legacy-${now.getTime()}-${this.nextId}`;
    const text = responseData ? String(responseData) : undefined;
    this.storeRecord({
      requestId: id,
      traceId: id,
      requestTime: now,
      url,
      method,
      tokenUsed,
      responseTime: Math.max(0, Math.round(Number(responseTime) || 0)),
      success,
      error: error ? String(error) : undefined,
      responseData: text,
      responseSize: text?.length,
      responseTruncated: false,
      endpoint,
      attempt: 1,
      maxAttempts: 1,
    });
  }

  private storeRecord(
    input: Omit<ApiRequestRecord, 'id'> & { id?: number },
  ): void {
    const rec: ApiRequestRecord = {
      id: this.nextId++,
      ...input,
    };
    // 归档到 logs/api-YYYY-MM-DD.log（JSONL），内存只留最近若干条供页面浏览
    this.logger.apiRequest({
      endpoint: rec.endpoint,
      url: rec.url,
      method: rec.method,
      key: rec.tokenUsed,
      tokenUsed: rec.tokenUsed,
      requestId: rec.requestId,
      traceId: rec.traceId,
      attempt: rec.attempt,
      maxAttempts: rec.maxAttempts,
      params: rec.params,
      requestBody: rec.requestBody,
      responseStatus: rec.responseStatus,
      responseTime: rec.responseTime,
      success: rec.success,
      rateLimited: rec.rateLimited,
      error: rec.error,
      responseData: rec.responseData,
      responseSize: rec.responseSize,
      responseTruncated: rec.responseTruncated,
      requestTime: rec.requestTime.toISOString(),
    });
    this.push(rec);
  }

  /** 返回值 → 字符串预览：大数组只留长度+样本，序列化结果按上限截断 */
  private serializeResponse(data: unknown): {
    data?: string;
    size?: number;
    truncated?: boolean;
  } {
    if (data === undefined) return {};
    const max = this.responseMaxChars;

    // 遥测这类超大数组：不 stringify 整个数组（几十 MB），只记录元信息 + 前 2 条样本
    if (Array.isArray(data) && data.length > 100) {
      let sample = '';
      try {
        sample = JSON.stringify({
          kind: 'array',
          length: data.length,
          sample: data.slice(0, 2),
        });
      } catch {
        sample = `[array length=${data.length}]`;
      }
      if (sample === undefined) sample = '';
      const truncated = sample.length > max;
      return {
        data: truncated
          ? `${sample.slice(0, max)}…(truncated, total ${sample.length} chars)`
          : sample,
        size: sample.length,
        truncated,
      };
    }

    let text: string;
    try {
      text = typeof data === 'string' ? data : (JSON.stringify(data) ?? '');
    } catch {
      text = '[unserializable]';
    }
    const truncated = text.length > max;
    return {
      data: truncated
        ? `${text.slice(0, max)}…(truncated, total ${text.length} chars)`
        : text,
      size: text.length,
      truncated,
    };
  }

  private serializeRequestBody(data: unknown): string | undefined {
    if (data === undefined) return undefined;
    try {
      const text =
        typeof data === 'string' ? data : (JSON.stringify(data) ?? '');
      return text.length > 2000
        ? `${text.slice(0, 2000)}…(total ${text.length} chars)`
        : text;
    } catch {
      return '[unserializable]';
    }
  }

  /** 按时间 + 容量清理内存缓冲与滞留的开始上下文 */
  async clearOldRequests(daysToKeep = this.retentionDays): Promise<void> {
    const cutoff = Date.now() - daysToKeep * 24 * 60 * 60 * 1000;
    for (let i = this.ring.length - 1; i >= 0; i--) {
      if (this.ring[i].requestTime.getTime() < cutoff) this.ring.splice(i, 1);
    }
    const staleBefore = Date.now() - 5 * 60 * 1000;
    for (const [id, ctx] of this.pendingStarts) {
      if (ctx.requestTime.getTime() < staleBefore)
        this.pendingStarts.delete(id);
    }
  }

  private prune(): void {
    void this.clearOldRequests();
  }

  async clearAllRequests(): Promise<void> {
    this.ring.length = 0;
    this.pendingStarts.clear();
  }

  /** 内存占用粗估（字节），管理端展示用 */
  get memoryUsageBytes(): number {
    let n = 0;
    for (const r of this.ring) {
      n +=
        r.url.length +
        (r.error?.length ?? 0) +
        (r.responseData?.length ?? 0) +
        (r.requestBody?.length ?? 0) +
        280;
    }
    return n;
  }

  get size(): number {
    return this.ring.length;
  }

  get capacitySize(): number {
    return this.capacity;
  }

  async getRequestsByEndpoint(
    endpoint: string,
    limit = 50,
  ): Promise<ApiRequestRecord[]> {
    return this.reverse()
      .filter((r) => r.endpoint === endpoint)
      .slice(0, limit);
  }

  /** 最近 N 条请求（倒序） */
  async getRecentRequests(limit = 50): Promise<ApiRequestRecord[]> {
    return this.slice(limit);
  }

  /** 失败请求 */
  async getFailedRequests(limit = 50): Promise<ApiRequestRecord[]> {
    return this.reverse()
      .filter((r) => !r.success)
      .slice(0, limit);
  }

  private push(rec: ApiRequestRecord): void {
    this.ring.push(rec);
    // 环形：超出容量就丢弃最旧的
    if (this.ring.length > this.capacity) {
      this.ring.splice(0, this.ring.length - this.capacity);
    }
  }

  private reverse(): ApiRequestRecord[] {
    return [...this.ring].reverse();
  }

  private slice(limit: number): ApiRequestRecord[] {
    return this.reverse().slice(0, limit);
  }
}
