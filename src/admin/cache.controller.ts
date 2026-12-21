import { Controller, Delete, Get, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { cache } from '../common/cache.utils';

/**
 * 客户端接口缓存（`SimpleCache`）的查看与清理。
 *
 * 这里缓存的是**死亡笔记按天/按区间的查询结果**（一条 1~4MB）。它只在
 * 「任务跑完」时按用户失效，日常不会主动清。运维场景里需要它的原因：
 *
 * - 换了算法或修了数据后想看**真实的当前结果**，不想被 5 分钟内的旧缓存挡住
 * - 缓存占着几十 MB，想在做重活前腾出来
 *
 * 只做两件事：看统计、清空。**不提供「按 key 删」** —— key 里带昵称和日期区间，
 * 让运维去拼 key 只会拼错，全清最省事（代价是下一次查询回源，几秒钟）。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/cache')
export class CacheAdminController {
  /** 当前缓存占用（管理端卡片上显示「N 条 / X MB」） */
  @Get('client')
  stats() {
    return cache.stats();
  }

  /** 清空客户端接口缓存，返回清了多少 */
  @Delete('client')
  clear() {
    const before = cache.stats();
    cache.clear();
    return {
      cleared: before.entries,
      clearedBytes: before.bytes,
      after: cache.stats(),
    };
  }
}
