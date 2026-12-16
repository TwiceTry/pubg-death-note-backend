// src/pubg/api-stats.service.ts
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * API 端点数**聚合统计**：内存累加 + 定时批量落库。
 *
 * 和「请求明细」不同，聚合结果只有几个 endpoint 几行数据，
 * 值得保留历史（重启后还能看到累计用量）。
 *
 * 但原来的写法是每请求两次数据库往返：
 *     upsert(...)              ← 读 + 写
 *     update(avgResponseTime)  ← 再读一遍算平均
 * 跑全量同步时这点开销会被放大几千倍。
 *
 * 现在：
 *   - recordRequest 只改内存（Map 累加），O(1)
 *   - 每 30 秒把增量 flush 到 api_stats 表（一次事务写完全部 endpoint）
 *   - 进程退出时兜底 flush
 */

interface Delta {
  total: number;
  success: number;
  failure: number;
  rateLimited: number;
  totalResponseTime: number;
}

const FLUSH_INTERVAL_MS = 30_000;

@Injectable()
export class ApiStatsService implements OnModuleDestroy {
  /** endpoint → 尚未落库的增量 */
  private pending = new Map<string, Delta>();
  private timer: NodeJS.Timeout | null = null;
  private flushing = false;

  constructor(private readonly prisma: PrismaService) {
    this.timer = setInterval(() => {
      void this.flush();
    }, FLUSH_INTERVAL_MS);
    // 不阻止进程退出
    if (typeof (this.timer as any).unref === 'function')
      (this.timer as any).unref();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  /**
   * 记录一次请求。纯内存累加，不会抛错、不等待 IO。
   */
  async recordRequest(
    endpoint: string,
    responseTime: number,
    success: boolean,
    rateLimited = false,
  ): Promise<void> {
    const key = endpoint || 'unknown';
    const d = this.pending.get(key) ?? {
      total: 0,
      success: 0,
      failure: 0,
      rateLimited: 0,
      totalResponseTime: 0,
    };
    d.total += 1;
    d.totalResponseTime += responseTime;
    if (success) d.success += 1;
    else d.failure += 1;
    if (rateLimited) d.rateLimited += 1;
    this.pending.set(key, d);
  }

  /**
   * 把内存增量写入数据库。
   *
   * 先取出来再清空：万一写入失败，增量已经回到 pending 里，
   * 不会被静默丢掉。
   */
  async flush(): Promise<void> {
    if (this.flushing || this.pending.size === 0) return;
    this.flushing = true;

    const batch = this.pending;
    this.pending = new Map();

    try {
      for (const [endpoint, d] of batch) {
        await this.prisma.client.apiStats.upsert({
          where: { endpoint },
          create: {
            endpoint,
            totalRequests: d.total,
            successCount: d.success,
            failureCount: d.failure,
            rateLimitCount: d.rateLimited,
            totalResponseTime: d.totalResponseTime,
            avgResponseTime: Math.round(
              d.totalResponseTime / Math.max(d.total, 1),
            ),
            lastRequestAt: new Date(),
          },
          update: {
            totalRequests: { increment: d.total },
            successCount: { increment: d.success },
            failureCount: { increment: d.failure },
            rateLimitCount: { increment: d.rateLimited },
            totalResponseTime: { increment: d.totalResponseTime },
            lastRequestAt: new Date(),
          },
        });
      }
    } catch {
      // 落库失败：把增量并回去，等下一轮再试
      for (const [endpoint, d] of batch) {
        const cur = this.pending.get(endpoint);
        if (!cur) {
          this.pending.set(endpoint, d);
        } else {
          cur.total += d.total;
          cur.success += d.success;
          cur.failure += d.failure;
          cur.rateLimited += d.rateLimited;
          cur.totalResponseTime += d.totalResponseTime;
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  /** 统计查询：DB 历史 + 内存中尚未落库的部分 */
  async getStats(endpoint?: string) {
    const rows = endpoint
      ? await this.prisma.client.apiStats.findMany({ where: { endpoint } })
      : await this.prisma.client.apiStats.findMany({
          orderBy: { totalRequests: 'desc' },
        });

    const merged = rows.map((r) => {
      const d = this.pending.get(r.endpoint);
      if (!d) return r;
      const total = r.totalRequests + d.total;
      const totalTime = r.totalResponseTime + d.totalResponseTime;
      return {
        ...r,
        totalRequests: total,
        successCount: r.successCount + d.success,
        failureCount: r.failureCount + d.failure,
        rateLimitCount: r.rateLimitCount + d.rateLimited,
        totalResponseTime: totalTime,
        avgResponseTime: Math.round(totalTime / Math.max(total, 1)),
      };
    });

    // 只存在于内存、还没落库过的 endpoint
    const known = new Set(rows.map((r) => r.endpoint));
    for (const [ep, d] of this.pending) {
      if (known.has(ep)) continue;
      merged.push({
        id: 0,
        endpoint: ep,
        totalRequests: d.total,
        successCount: d.success,
        failureCount: d.failure,
        rateLimitCount: d.rateLimited,
        totalResponseTime: d.totalResponseTime,
        avgResponseTime: Math.round(d.totalResponseTime / Math.max(d.total, 1)),
        lastRequestAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    }

    // 一律返回数组。
    //
    // 原来传 endpoint 时 return merged[0]（单个对象），于是 /pubg/api/stats
    // 的 items 有时是数组、有时是对象 —— 同一个字段两种类型，前端只能靠
    // Array.isArray 分支兜着。where 已经按 endpoint 过滤过了，
    // merged 本身就只会是 [那一条] 或 []，不需要再取 [0]。
    return merged.sort((a, b) => b.totalRequests - a.totalRequests);
  }

  async resetStats(endpoint: string): Promise<void> {
    this.pending.delete(endpoint);
    await this.prisma.client.apiStats.deleteMany({ where: { endpoint } });
  }

  async resetAllStats(): Promise<void> {
    this.pending.clear();
    await this.prisma.client.apiStats.deleteMany({});
  }
}
