import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';

/**
 * 运行期开关：管理端能改、**立即生效**、重启后保留。
 *
 * 与 `.env` 的分工：
 * - `.env` 放部署相关（端口、路径、密钥、限流），改了要重启
 * - 这里放「运维过程中需要现场切换」的开关，改完马上起作用
 *
 * 第一个使用者是 `telemetry.worker.enabled`（遥测解析走不走 worker 线程）。
 *
 * ## 读性能
 *
 * 全表读进内存（`Map`），读操作零 IO；写操作先落库再更新缓存。
 * 这张表只会有个位数行，不可能成为负担。
 */
@Injectable()
export class RuntimeSettingService implements OnModuleInit {
  private readonly cache = new Map<string, string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  async onModuleInit(): Promise<void> {
    await this.reload();
  }

  /** 从库里重新加载（写之后、或外部改动后调用） */
  async reload(): Promise<void> {
    try {
      const rows = await this.prisma.client.appSetting.findMany();
      this.cache.clear();
      for (const r of rows) this.cache.set(r.key, r.value);
      this.logger.log(
        `[运行期开关] 已加载 ${rows.length} 条${
          rows.length
            ? `：${rows.map((r) => `${r.key}=${r.value}`).join(', ')}`
            : ''
        }`,
      );
    } catch (e) {
      // 表还没建 / 迁移没跑时不要让整个服务起不来
      this.logger.warn(
        `[运行期开关] 加载失败（用默认值继续）：${(e as Error)?.message ?? e}`,
      );
    }
  }

  get(key: string): string | undefined {
    return this.cache.get(key);
  }

  /**
   * 取布尔开关。
   * 未设置时返回 `fallback`；`'1' / 'true' / 'on' / 'yes'` 为真。
   */
  getBool(key: string, fallback: boolean): boolean {
    const raw = this.cache.get(key);
    if (raw === undefined) return fallback;
    return ['1', 'true', 'on', 'yes'].includes(raw.trim().toLowerCase());
  }

  /** 写入并更新缓存（立即对读取方生效） */
  async setBool(key: string, value: boolean, by = 'admin'): Promise<void> {
    const raw = value ? '1' : '0';
    await this.prisma.client.appSetting.upsert({
      where: { key },
      update: { value: raw },
      create: { key, value: raw },
    });
    this.cache.set(key, raw);
    this.logger.log(`[运行期开关] ${key} = ${raw}（由 ${by} 修改）`);
  }

  /** 给管理端看的全量快照 */
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.cache.entries());
  }
}
