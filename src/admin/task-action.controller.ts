// src/pubg/pubg-task.controller.ts
import {
  Controller,
  Delete,
  Param,
  Query,
  Post,
  HttpException,
  HttpCode,
  HttpStatus,
  UseGuards,
  Body,
} from '@nestjs/common';
import { MatchService } from '../match/match.service';
import { DeathNoteGeneratorService } from '../death-note/generation/generation.service';
import { UserService } from '../user/user.service';
import { UserMatchService } from '../match/user-match.service';
import { SnipingService } from '../sniping/sniping.service';
import { TaskService } from '../task/task.service';
import type { PipelineParams } from '../match/pipeline.service';
import { PipelineService } from '../match/pipeline.service';
import { TaskRegistry } from '../task/task.registry';
import { TaskRunner } from '../task/task-runner.service';
import { TaskScheduler } from '../task/task-scheduler.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import {
  validateNickname,
  validateUserId,
  validateMatchId,
} from '../common/validation.utils';
import type { AsyncTaskResult } from './task.types';

/**
 * 任务**触发入口**：重解析、同步、重建、死亡笔记生成。
 *
 * 这些路由都是「启动一个异步任务，立刻返回 taskId」——真正的执行在
 * TaskRunner 里，调用方靠 `/tasks/:taskId` 轮询进度。
 *
 * 拆出来的理由：这里是「校验参数 + 建任务」的薄层，
 * 和任务状态管理（分页、取消、缓存）不是一类事。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/tasks')
export class TaskActionController {
  constructor(
    private readonly pubgMatchService: MatchService,
    private readonly pubgDeathNoteService: DeathNoteGeneratorService,
    private readonly pubgUserService: UserService,
    private readonly userMatchService: UserMatchService,
    private readonly taskService: TaskService,
    private readonly pipeline: PipelineService,
    private readonly snipingService: SnipingService,
    private readonly taskRegistry: TaskRegistry,
    private readonly scheduler: TaskScheduler,
    private readonly taskRunner: TaskRunner,
    private readonly logger: DualOutputLoggerService,
  ) {}

  /**
   * 构建成功响应
   * @param data 响应数据
   * @param message 可选的成功消息
   * @returns 标准成功响应对象
   */
  private successResponse(
    data: Record<string, any>,
    message?: string,
  ): Record<string, any> {
    return {
      success: true,
      ...(message && { message }),
      ...data,
    };
  }

  /**
   * 统一分页返回形状。
   *
   * 改前各接口各写各的：
   *   tasks/list    { tasks, page, limit, total, totalPages }
   *   nicknames     { rows,  page, limit, total }          ← 缺 totalPages
   *   前端只能逐个记住字段名，分页组件也没法复用
   *
   * 现在统一为 { items, page, pageSize, total, totalPages }。
   */
  private paged<T>(items: T[], page: number, pageSize: number, total: number) {
    return {
      items,
      page,
      pageSize,
      total,
      totalPages: pageSize > 0 ? Math.ceil(total / pageSize) : 0,
    };
  }

  /**
   * 构建任务创建成功响应
   * @param taskId 任务 ID
   * @param message 成功消息
   * @returns 包含任务 ID 和状态查询 URL 的响应对象
   */
  /**
   * 结构化错误。
   *
   * ## 为什么要有 code
   *
   * 原来 409 只回一句英文 `User already has a running task`。
   * 前端没法把它变成「小王正在跑增量更新，进度 42%，要看进度还是先取消？」——
   * 只能原样甩给用户。有了 `code` + `detail`（挡住的那个 taskId），
   * UI 才能给出**可操作**的下一步。
   *
   * ## 为什么带 error 字段
   *
   * `main.ts` 里的响应包装只看 `success` + `data/error`：
   * 带 `error` 的响应不会被再包一层，能原样透出 `code`/`detail`。
   */
  private fail(
    status: HttpStatus,
    code: string,
    message: string,
    detail?: Record<string, any>,
  ): never {
    throw new HttpException(
      { success: false, error: code, code, message, detail: detail ?? null },
      status,
    );
  }

  /** 该玩家已有未结束的任务？有就抛 409（带上挡住的那个任务，供前端跳转/取消） */
  private async throwIfRunning(userId: string): Promise<void> {
    const existing = await this.taskService.getRunningTask(userId);
    if (!existing) return;
    this.fail(HttpStatus.CONFLICT, 'TASK_RUNNING', '该玩家已有任务在进行中', {
      taskId: existing.id,
      type: existing.type,
      status: existing.status,
      progress: existing.progress,
    });
  }

  private taskCreatedResponse(
    taskId: string,
    message: string = 'Task created successfully',
  ): Record<string, any> {
    this.logger.log(`Created task: ${taskId} ${message}`);
    return {
      success: true,
      message,
      taskId,
      statusUrl: `/api/v1/pubg/tasks/${taskId}`,
    };
  }

  // ============================================================
  // 比赛重解析
  // ============================================================

  /**
   * 创建用户比赛重解析任务
   * POST /api/v1/pubg/tasks/reparse/user/:userId
   */

  @Post('reparse/user/:userId')
  async createUserReparseTask(
    @Param('userId') userId: string,
  ): Promise<Record<string, any>> {
    validateUserId(userId);

    await this.throwIfRunning(userId);

    const result =
      (await this.pubgMatchService.reparseUserTelemetryWithProgress(
        userId,
      )) as unknown as AsyncTaskResult;

    return this.taskCreatedResponse(
      result.taskId,
      'User telemetry reparse task created',
    );
  }

  /**
   * 创建全局比赛重解析任务
   * POST /api/v1/pubg/tasks/reparse/all
   */

  /**
   * POST /api/v1/pubg/tasks/pipeline
   *
   * 通用赛事管线。取代 reparse/all、reparse/user、reparse/match、
   * rebuild-sniping、kill-events/reparse —— 那五个只是「范围 × 阶段」的不同组合。
   */
  @Post('pipeline')
  @HttpCode(HttpStatus.CREATED)
  async createPipelineTask(@Body() body: PipelineParams) {
    const result = (await this.pipeline.run(
      body,
    )) as unknown as AsyncTaskResult;
    return this.taskCreatedResponse(
      result.taskId,
      `管线任务已创建（scope=${body?.scope ?? 'all'}）`,
    );
  }

  @Post('reparse/all')
  async createGlobalReparseTask(): Promise<Record<string, any>> {
    const result =
      (await this.pubgMatchService.reparseAllTelemetryWithProgress()) as unknown as AsyncTaskResult;

    return this.taskCreatedResponse(
      result.taskId,
      'All match telemetry reparse task created',
    );
  }

  /**
   * 只重算击杀事件（遥测 → KillEvent），不跑狙击分析。
   *
   * 与 `reparse/all` 的分工：
   *
   * | 场景 | 用哪个 |
   * |---|---|
   * | 击杀判定逻辑改了（武器归属、队伍过滤、时间窗） | **本接口** |
   * | 狙击分析算法改了 | `rebuild-sniping` |
   * | 遥测重新拉了一遍，击杀和分析都要重算 | `reparse/all` |
   *
   * 分析是重活（每场几百毫秒到几秒），击杀只是写库（几十毫秒）。
   * 只想修击杀时用这个，能省掉绝大部分时间。
   */

  @Post('kill-events/reparse')
  async createKillEventsReparseTask(): Promise<Record<string, any>> {
    const result =
      (await this.pubgMatchService.reparseKillEventsAll()) as unknown as AsyncTaskResult;

    return this.taskCreatedResponse(result.taskId, '击杀事件重算任务已创建');
  }

  /**
   * 重新解析单个比赛的遥测数据
   * POST /api/v1/pubg/tasks/telemetry/reparse/match/:matchId
   */

  @Post('telemetry/reparse/match/:matchId')
  async reparseMatchTelemetry(
    @Param('matchId') matchId: string,
    @Query('forceRefresh') forceRefresh?: string,
  ): Promise<Record<string, any>> {
    validateMatchId(matchId);

    // 默认用本地缓存重解析；传 forceRefresh=true 才备份旧文件并从 API 重新下载
    const refresh = forceRefresh === 'true' || forceRefresh === '1';
    const result = (await this.pubgMatchService.reparseMatchTelemetry(
      matchId,
      refresh,
    )) as unknown as AsyncTaskResult;

    return this.taskCreatedResponse(
      result.taskId,
      refresh
        ? 'Match telemetry re-download task created'
        : 'Match telemetry reparse task created',
    );
  }

  // ============================================================
  // 任务查询
  // ============================================================

  /**
   * 获取全局最新任务状态
   * GET /api/v1/pubg/tasks/latest
   */
  /** 本地比赛文件按天统计（管理端「数据」页） */

  @Post('death-note/:nickname/init')
  async initDeathNote(
    @Param('nickname') nickname: string,
  ): Promise<Record<string, any>> {
    try {
      const r = await this.pubgDeathNoteService.initDeathNotePlayer(nickname);
      return this.successResponse(
        r,
        `已新建「${nickname}」，接下来去「数据」页同步本地数据即可`,
      );
    } catch (e) {
      // 原来这里 return { success:false } —— HTTP 200 的"失败"，
      // 前端必须同时判 res.ok 和 body.success。失败就该是失败的状态码。
      this.fail(
        HttpStatus.BAD_REQUEST,
        'INIT_FAILED',
        (e as Error)?.message ?? String(e),
      );
    }
  }

  @Post('rebuild-sniping')
  async rebuildSniping(): Promise<Record<string, any>> {
    const result =
      (await this.pubgMatchService.rebuildSnipingAnalysis()) as unknown as AsyncTaskResult;
    return this.successResponse(result, '狙击分析重建任务已创建');
  }

  @Post('death-note/generate/:nickname')
  async createDeathNoteGenerateTask(
    @Param('nickname') nickname: string,
  ): Promise<Record<string, any>> {
    validateNickname(nickname);

    let userInfo;
    try {
      userInfo = await this.pubgUserService.getUserByNickname(nickname);
    } catch (error) {
      if (error.response?.status === 404 || error.message?.includes('404')) {
        throw new HttpException(
          `Player "${nickname}" not found in PUBG API`,
          HttpStatus.BAD_REQUEST,
        );
      }
      throw error;
    }

    await this.throwIfRunning(userInfo.id);

    const generation = await this.pubgDeathNoteService
      .getDeathNoteGenerationStatus(userInfo.id)
      .catch(() => null);
    if (generation?.isGenerated) {
      this.fail(
        HttpStatus.CONFLICT,
        'ALREADY_GENERATED',
        '该玩家的死亡笔记已生成，请用「增量」或「强制重生成」',
        { nickname },
      );
    }

    const result =
      (await this.pubgDeathNoteService.requestDeathNoteGenerationByUserId(
        userInfo.id,
      )) as unknown as AsyncTaskResult;

    return this.taskCreatedResponse(
      result.taskId,
      'Death note generation task created',
    );
  }

  /**
   * 创建死亡笔记增量更新任务
   * POST /api/v1/pubg/tasks/death-note/incremental/:nickname
   */

  @Post('death-note/incremental/:nickname')
  async createDeathNoteIncrementalTask(
    @Param('nickname') nickname: string,
  ): Promise<Record<string, any>> {
    validateNickname(nickname);

    const userId =
      await this.pubgDeathNoteService.getUserIdByNickname(nickname);

    if (!userId) {
      throw new HttpException(
        `Player "${nickname}" not found in database, please generate death note first`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const hasGeneration =
      await this.pubgDeathNoteService.hasDeathNoteGeneration(userId);

    if (!hasGeneration) {
      throw new HttpException(
        `Death note not yet generated for player "${nickname}", please generate first`,
        HttpStatus.BAD_REQUEST,
      );
    }

    await this.throwIfRunning(userId);

    const result = (await this.pubgDeathNoteService.incrementalUpdate(
      userId,
    )) as unknown as AsyncTaskResult;

    return this.taskCreatedResponse(
      result.taskId,
      'Death note incremental update task created',
    );
  }

  /**
   * 创建死亡笔记强制生成任务
   * 如果用户有正在运行的任务，先终止再开始
   * POST /api/v1/pubg/tasks/death-note/force-generate/:nickname
   */

  @Post('death-note/force-generate/:nickname')
  async createDeathNoteForceGenerateTask(
    @Param('nickname') nickname: string,
  ): Promise<Record<string, any>> {
    validateNickname(nickname);

    const userId =
      await this.pubgDeathNoteService.getUserIdByNickname(nickname);

    if (!userId) {
      throw new HttpException(
        `Player "${nickname}" not found in database`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const result = (await this.pubgDeathNoteService.forceGenerateDeathNote(
      userId,
    )) as unknown as AsyncTaskResult;

    return this.taskCreatedResponse(
      result.taskId,
      'Death note force generation task created',
    );
  }

  /**
   * 获取所有死亡笔记列表
   * GET /api/v1/pubg/tasks/death-note/list
   */
  /** 某个玩家的对局列表 + 每场各分析模块的产出（管理端二级页） */

  @Delete('death-note/:nickname')
  async deleteDeathNote(@Param('nickname') nickname: string) {
    // localOnly：删除是本地的管理操作，只认本地记录。
    //
    // 不加这个参数时，`getUserByNickname` 在本地查不到会去调 PUBG API，
    // 而对一个不存在的昵称要等 ~18 秒（重试 3 次）才返回 404 ——
    // 实测「删一个不存在的玩家」这条路由直接超时。
    //
    // 语义上也该如此：删的是本地的分析结果，不是 PUBG 的账号。
    const user = await this.pubgUserService
      .getUserByNickname(nickname, { localOnly: true })
      .catch(() => null);
    if (!user) throw new HttpException('找不到该玩家', HttpStatus.NOT_FOUND);
    const result = await this.pubgDeathNoteService.deleteDeathNote(user.id);
    return this.successResponse({ ...result, nickname });
  }

  @Post('sync-local-matches')
  async createSyncLocalMatchesTask(
    @Body() body?: { userIds?: string[] },
  ): Promise<Record<string, any>> {
    const userIds = Array.isArray(body?.userIds)
      ? body.userIds.filter(Boolean)
      : undefined;
    const result = (await this.pubgMatchService.syncLocalMatches(
      userIds?.length ? userIds : undefined,
    )) as unknown as AsyncTaskResult;

    const msg = userIds?.length
      ? `已开始同步 ${userIds.length} 个玩家的本地数据`
      : '本地数据同步任务已创建';
    return this.taskCreatedResponse(result.taskId, msg);
  }
}
