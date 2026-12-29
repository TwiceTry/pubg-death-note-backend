import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { successResponse } from '../common/api-response';
import { ReplayBackfillService } from '../match/replay-backfill.service';

/**
 * 历史对局补充 2D 回放（PUBG Bridge web-replay）。
 *
 * 管理端「数据 → 比赛」页的「补充 2D 回放」按钮使用：
 *   · GET  preview  统计 missing / pending，并附带正在运行的任务
 *   · POST run      创建后台任务（已有任务在跑时返回已有 taskId，不重复创建）
 *
 * 只读/写入范围都限定在 `matches.replay_*` + `game-data/replay-data/`：
 * 不消耗 PUBG API Key，不重抓对局/遥测，不改分析结果。
 */
interface ReplayBackfillRunBody {
  retryUnavailable?: boolean;
  limit?: number;
}

@UseGuards(AdminAuthGuard)
@Controller('pubg/replay-backfill')
export class ReplayBackfillController {
  constructor(private readonly backfill: ReplayBackfillService) {}

  @Get('preview')
  async preview(): Promise<Record<string, any>> {
    return successResponse(await this.backfill.preview());
  }

  @Post('run')
  @HttpCode(HttpStatus.OK)
  async run(
    @Body() body: ReplayBackfillRunBody = {},
  ): Promise<Record<string, any>> {
    const active = await this.backfill.getActiveTask();
    if (active) {
      return successResponse({
        taskId: active.id,
        alreadyRunning: true,
        message: '补充 2D 回放任务正在进行',
      });
    }

    const retryUnavailable = body?.retryUnavailable === true;
    const rawLimit = Number(body?.limit);
    const limit =
      Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.floor(rawLimit)
        : undefined;

    const ret = (await this.backfill.runBackfill({
      retryUnavailable,
      limit,
    })) as unknown as { taskId?: string };
    return successResponse({
      taskId: ret?.taskId ?? null,
      message: '已创建补充 2D 回放任务',
    });
  }
}
