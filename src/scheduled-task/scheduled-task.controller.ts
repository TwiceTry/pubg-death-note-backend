import { Controller, Post, UseGuards } from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { ScheduledTaskService } from './scheduled-task.service';

/**
 * 定时任务的手动入口（运维用）。
 *
 * 放在 ScheduledTaskModule 里而不是 PubgModule：
 * 后者被本模块 import，反向依赖会形成循环。
 */
@Controller('admin/scheduled')
@UseGuards(AdminAuthGuard)
export class ScheduledTaskController {
  constructor(private readonly scheduled: ScheduledTaskService) {}

  /**
   * 立即执行每日增量。
   * 不等待——完整跑一遍可能要几十分钟，前端只关心"已启动"。
   */
  @Post('daily-incremental/run')
  async runDailyIncremental() {
    const alreadyRunning = (this.scheduled as any).dailyIncrementalRunning;
    void this.scheduled.executeDailyIncremental();
    return {
      success: true,
      started: !alreadyRunning,
      message: alreadyRunning ? '已有增量任务在运行，本次触发被忽略' : '每日增量已启动',
    };
  }
}
