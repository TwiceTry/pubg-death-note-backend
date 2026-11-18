import { Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import { AnalysisRunnerService } from './analysis-runner.service';

/**
 * 分析队列监控（管理后台）。
 *
 * 队列落库后运营无法直接看到状态，这里提供列表、统计和手动重试。
 */
@Controller('admin/analysis')
@UseGuards(AdminAuthGuard)
export class AnalysisController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runner: AnalysisRunnerService,
  ) {}

  /** 队列统计 + 内存队列实时状态 */
  @Get('stats')
  async stats() {
    const rows = await this.prisma.analysisJob.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const counts: Record<string, number> = { pending: 0, running: 0, done: 0, failed: 0 };
    for (const r of rows) counts[r.status] = r._count._all;

    // 按模块拆分（看哪个分析器在堆积）
    const byAnalyzer = await this.prisma.analysisJob.groupBy({
      by: ['analyzer', 'status'],
      _count: { _all: true },
    });

    return {
      counts,
      total: Object.values(counts).reduce((a, b) => a + b, 0),
      queue: this.runner.queueStatus(),
      analyzers: this.runner.list(),
      byAnalyzer: byAnalyzer.map((x) => ({
        analyzer: x.analyzer,
        status: x.status,
        count: x._count._all,
      })),
    };
  }

  /** 任务列表（可按状态筛选） */
  @Get('jobs')
  async list(
    @Query('status') status?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const p = Math.max(Number(page) || 1, 1);
    const l = Math.min(Number(limit) || 30, 100);
    const where = status && status !== 'all' ? { status } : {};

    const [rows, total] = await Promise.all([
      this.prisma.analysisJob.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }],
        skip: (p - 1) * l,
        take: l,
      }),
      this.prisma.analysisJob.count({ where }),
    ]);

    // 统一列表形状：items + page/pageSize/total/totalPages
    return {
      items: rows,
      page: p,
      pageSize: l,
      total,
      totalPages: Math.ceil(total / l) || 0,
    };
  }

  /** 手动重试单条 */
  @Post('jobs/:id/retry')
  async retry(@Param('id') id: string) {
    const ok = await this.runner.retryJob(id);
    return { success: ok, message: ok ? '已重新排队' : '任务不存在' };
  }

  /** 批量重试所有失败任务 */
  @Post('retry-failed')
  async retryFailed() {
    const count = await this.runner.retryAllFailed();
    return { success: true, count, message: `已重新排队 ${count} 个任务` };
  }
}
