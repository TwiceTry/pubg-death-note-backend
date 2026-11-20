import { Body, Controller, Get, Param, Post, Put, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { ScheduledTaskService } from './scheduled-task.service';

/**
 * 定时任务的在线配置（管理端）。
 *
 * 放在 ScheduledTaskModule 里而不是 PubgModule：
 * 后者被本模块 import，反向依赖会形成循环。
 */
@Controller('admin/scheduled')
@UseGuards(AdminAuthGuard)
export class ScheduledTaskController {
  constructor(private readonly scheduled: ScheduledTaskService) {}

  /** 列出所有定时任务配置 + 可选用户 */
  @Get('tasks')
  async list() {
    return this.scheduled.listConfigs();
  }

  /** 更新 cron / 启停 / 执行范围 */
  @Put('tasks/:type')
  async update(
    @Param('type') type: string,
    @Body()
    body: {
      cron?: string;
      enabled?: boolean;
      scopeType?: 'all' | 'selected';
      scopeUsers?: string[];
    },
  ) {
    try {
      const cfg = await this.scheduled.updateConfig(type, body);
      return { success: true, config: cfg };
    } catch (e) {
      return { success: false, message: (e as Error)?.message ?? String(e) };
    }
  }

  /** 立即执行一次（不等待完成） */
  @Post('tasks/:type/run')
  async run(@Param('type') type: string) {
    const r = await this.scheduled.runNow(type);
    return {
      success: r.started,
      message: r.started ? '已开始执行' : `未启动：${(r as any).reason ?? '未知原因'}`,
    };
  }

  /** 兼容旧入口 */
  @Post('daily-incremental/run')
  async runDailyIncremental() {
    const r = await this.scheduled.runNow('daily_incremental');
    return {
      success: r.started,
      started: r.started,
      message: r.started ? '每日增量已启动' : '已有增量任务在运行，本次触发被忽略',
    };
  }
}
