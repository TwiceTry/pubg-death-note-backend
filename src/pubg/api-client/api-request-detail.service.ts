// src/pubg/api-request-detail.service.ts
import { Injectable } from '@nestjs/common';
import { DualOutputLoggerService } from '../../common/dual-output-logger.service';

/**
 * API 请求明细：**只存在内存里，不落库**。
 *
 * 原来每条请求都 `prisma.apiRequestDetail.create()`，字段包含 url、
 * tokenUsed、responseData（最多 1000 字符）。跑一次全量同步就是几千行、
 * 单次写库还要两次往返，对一条已经 3 秒/场的流水线来说是纯损耗。
 *
 * 现在改成固定容量的环形缓冲：
 *   - 写入是 O(1) 内存操作，零 IO
 *   - 只保留最近 N 条，内存占用恒定（默认 500 条 ≈ 几百 KB）
 *   - 重启即清空 —— 明细本来就是"看看最近发生了什么"的调试信息，
 *     需要长期归档的话应该走日志文件，不该压在业务库里
 *
 * 方法签名保持不变，调用方（pubg-api.service）无需改动。
 */

export interface ApiRequestRecord {
  id: number;
  requestTime: Date;
  url: string;
  method: string;
  tokenUsed: string;
  responseTime: number;
  success: boolean;
  error?: string;
  responseData?: string;
  endpoint: string;
}

@Injectable()
export class ApiRequestDetailService {
  /** 内存里保留最近 500 条，供管理端「最近请求」实时展示 */
  private readonly capacity = 500;

  constructor(private readonly logger: DualOutputLoggerService) {}

  private readonly ring: ApiRequestRecord[] = [];
  private nextId = 1;

  /**
   * 记录一次请求（纯内存，不返回 Promise 也不会失败）。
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
    // 归档到 logs/api-YYYY-MM-DD.log（JSONL），内存只留最近若干条供页面浏览
    this.logger.apiRequest({
      endpoint,
      url,
      method,
      key: tokenUsed,
      responseTime,
      success,
      error: error ? String(error) : undefined,
      responseData: responseData
        ? String(responseData).slice(0, 200)
        : undefined,
    });
    this.push({
      id: this.nextId++,
      requestTime: new Date(),
      // URL 里可能带 filter 参数，截断防止单条过长
      url: url.length > 300 ? `${url.slice(0, 300)}...` : url,
      method,
      tokenUsed,
      responseTime,
      success,
      error: error ? String(error).slice(0, 500) : undefined,
      // 明细只需要「大概是哪类数据」，200 字符足够辨认
      responseData: responseData
        ? String(responseData).slice(0, 200)
        : undefined,
      endpoint,
    });
  }

  /** 最近 N 条，按时间倒序 */
  async getRecentRequests(limit = 50): Promise<ApiRequestRecord[]> {
    return this.slice(Math.min(limit, this.ring.length));
  }

  /** 按端点筛选 */
  async getRequestsByEndpoint(
    endpoint: string,
    limit = 50,
  ): Promise<ApiRequestRecord[]> {
    return this.reverse()
      .filter((r) => r.endpoint === endpoint)
      .slice(0, limit);
  }

  /** 失败请求 */
  async getFailedRequests(limit = 50): Promise<ApiRequestRecord[]> {
    return this.reverse()
      .filter((r) => !r.success)
      .slice(0, limit);
  }

  /**
   * 清理：内存缓冲无需按时间清理（容量自限）。
   * 保留方法是为了兼容既有调用（定时任务里可能会调）。
   */
  async clearOldRequests(_daysToKeep = 30): Promise<void> {
    // no-op
  }

  async clearAllRequests(): Promise<void> {
    this.ring.length = 0;
  }

  /** 内存占用粗估（字节），管理端展示用 */
  get memoryUsageBytes(): number {
    let n = 0;
    for (const r of this.ring) {
      n +=
        r.url.length +
        (r.error?.length ?? 0) +
        (r.responseData?.length ?? 0) +
        240;
    }
    return n;
  }

  get size(): number {
    return this.ring.length;
  }

  get capacitySize(): number {
    return this.capacity;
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
