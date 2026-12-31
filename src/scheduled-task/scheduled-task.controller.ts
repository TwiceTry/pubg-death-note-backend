import {
  Body,
  Controller,
  Delete,
  Get,
  HttpException,
  HttpStatus,
  Param,
  Post,
  Put,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { ScheduledTaskService } from './scheduled-task.service';
import { successResponse } from '../common/api-response';

/**
 * 定时任务的在线配置（管理端）。
 *
 * 放在 ScheduledTaskModule 里而不是 AdminModule：
 * 后者被本模块 import，反向依赖会形成循环。
 *
 * ## 错误也用 HTTP 状态码
 *
 * 原来 `update` / `run` 失败时返回 `{ success: false, message }` + **HTTP 200**。
 * 前端于是必须同时判 `res.ok` 和 `body.success`，而 `fetch` 的 `.then` 里
 * 一旦忘了判 success，失败就被当成成功（"已保存"的 toast 配着旧数据）。
 * 失败就该是失败的状态码 —— 这也是 `docs/conventions.md §2` 定的规矩。
 */
@Controller('admin/scheduled')
@UseGuards(AdminAuthGuard)
export class ScheduledTaskController {
  constructor(private readonly scheduled: ScheduledTaskService) {}

  /** 列出所有定时任务配置 + 可选用户（已生成死亡笔记的玩家，量级几千） */
  @Get('tasks')
  async list() {
    return this.scheduled.listConfigs();
  }

  /**
   * 新建一条定时任务。
   *
   * **同一 type 可以建多条** —— 差异在作用范围和 cron：
   *   { type:'daily_incremental', scopeCategories:['death_note'], cron:'0 * * * *' } 每小时
   *   { type:'nickname_refresh',  scopeCategories:['sniper_leveled'], cron:'30 3 * * *' } 每天 03:30
   *   { type:'clan_refresh',      scopeType:'all', cron:'0 * * * *' } 到期战队分批刷新
   *   { type:'stage_run',         stage:'sniping', scopeType:'all', cron:'0 2 * * *' } 补跑插件
   *
   * 注意 daily_incremental 只支持 death_note（增量要求已有生成记录）。
   */
  @Post('tasks')
  async create(
    @Body()
    body: {
      type: string;
      cron: string;
      name?: string;
      enabled?: boolean;
      scopeType?: 'all' | 'category';
      /** 多选：类别数组（scopeType=category 时至少一个） */
      scopeCategories?: string[] | null;
      /** @deprecated 旧的单选字段，等价于 scopeCategories: [x] */
      scopeCategory?: string;
      /** type=stage_run 时必须指定；只接受声明了 schedulable 的插件 */
      stage?: string | null;
      /** 只分析最近 N 天（null/不传 = 全部）；仅 user 级插件阶段任务有效 */
      recentDays?: number | null;
    },
  ) {
    try {
      const cfg = await this.scheduled.createConfig(body);
      return successResponse({ config: cfg });
    } catch (e) {
      throw this.badConfig(e, { type: body.type });
    }
  }

  /** 更新名称 / 类型 / cron / 启停 / 执行范围 */
  @Put('tasks/:id')
  async update(
    @Param('id') id: string,
    @Body()
    body: {
      name?: string | null;
      type?: string;
      cron?: string;
      enabled?: boolean;
      scopeType?: 'all' | 'category';
      /** 多选：类别数组（scopeType=category 时至少一个） */
      scopeCategories?: string[] | null;
      /** @deprecated 旧的单选字段，等价于 scopeCategories: [x] */
      scopeCategory?: string | null;
      /** type=stage_run 时指定跑哪个插件；切回其它类型传 null（或不传） */
      stage?: string | null;
      /** 时间窗（天）；null = 全部对局，仅 user 级插件阶段任务有效 */
      recentDays?: number | null;
    },
  ) {
    try {
      const cfg = await this.scheduled.updateConfig(id, body);
      return successResponse({ config: cfg });
    } catch (e) {
      throw this.badConfig(e, { id });
    }
  }

  /** 删除一条定时任务（连带停掉它的 cron） */
  @Delete('tasks/:id')
  async remove(@Param('id') id: string) {
    try {
      const cfg = await this.scheduled.deleteConfig(id);
      return successResponse({ deleted: cfg.id });
    } catch (e) {
      throw this.badConfig(e, { id });
    }
  }

  /** 立即执行一次（不等待完成）。`:id` 也接受旧的 type（兼容外部 cron 脚本） */
  @Post('tasks/:id/run')
  async run(@Param('id') id: string) {
    const r = await this.scheduled.runNow(id);
    if (!r.started) {
      const reason = (r as { reason?: string }).reason ?? 'unknown';
      if (reason === 'unknown-config') {
        throw new HttpException(
          {
            success: false,
            error: 'CONFIG_NOT_FOUND',
            code: 'CONFIG_NOT_FOUND',
            message: `找不到定时任务配置：${id}`,
            detail: { id },
          },
          HttpStatus.NOT_FOUND,
        );
      }
      // 「已有任务在跑」不是失败，是冲突：前端据此提示"等它跑完"而不是"出错了"
      throw new HttpException(
        {
          success: false,
          error: 'TASK_RUNNING',
          code: 'TASK_RUNNING',
          message:
            reason === 'already-running'
              ? '已有同名任务在运行，等它跑完再试'
              : `未启动：${reason}`,
          detail: { id },
        },
        HttpStatus.CONFLICT,
      );
    }
    return successResponse({}, '已开始执行');
  }

  /** 配置校验失败 → 400，带上原始原因 */
  private badConfig(e: unknown, detail: Record<string, unknown>) {
    return new HttpException(
      {
        success: false,
        error: 'INVALID_CONFIG',
        code: 'INVALID_CONFIG',
        message: (e as Error)?.message ?? String(e),
        detail,
      },
      HttpStatus.BAD_REQUEST,
    );
  }

  /**
   * 兼容旧入口（外部 cron 脚本仍可能调）。
   *
   * @deprecated 用 `POST /admin/scheduled/tasks/:id/run`（传配置 id，
   * 或仍可传 `daily_incremental` 这个 type）。旧路径保留一版，响应带
   * `Deprecation` 头；退场条件见 `docs/admin/api.md`。
   */
  @Post('daily-incremental/run')
  async runDailyIncremental(@Res({ passthrough: true }) res: Response) {
    res.setHeader('Deprecation', 'true');
    res.setHeader(
      'Link',
      '</api/v1/pubg/admin/scheduled/tasks>; rel="successor-version"',
    );
    const r = await this.scheduled.runNow('daily_incremental');
    return {
      success: r.started,
      started: r.started,
      deprecated: true,
      successor: '/api/v1/pubg/admin/scheduled/tasks/:id/run',
      message: r.started
        ? '定时增量已启动'
        : `未启动：${(r as any).reason ?? '已有增量任务在运行'}`,
    };
  }
}
