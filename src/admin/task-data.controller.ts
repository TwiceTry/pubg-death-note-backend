// src/pubg/pubg-task.controller.ts
import {
  Controller,
  Get,
  Param,
  Post,
  Query,
  HttpException,
  HttpStatus,
  UseGuards,
  Body,
} from '@nestjs/common';
import { MatchService } from '../match/match.service';
import { DeathNoteGeneratorService } from '../death-note/generation/generation.service';
import { UserService } from '../user/user.service';
import { UserMatchService } from '../match/user-match.service';
import { SnipingService } from '../analysis/plugins/sniping/sniping.service';
import { PipelineService } from '../match/pipeline.service';
import { StagePrefService } from '../analysis/stage-pref.service';
import { TaskService } from '../task/task.service';
import { TaskRunner } from '../task/task-runner.service';
import { TaskScheduler } from '../task/task-scheduler.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { validateNickname, validateUserId } from '../common/validation.utils';

/**
 * 任务的**数据查询**：玩家、场次、嫌疑人、死亡笔记列表。
 *
 * ⚠️ 这里全是多段路径（`player/:nickname/matches` 这类），
 * 不会被 `TaskController` 的 `@Get(':taskId')` 匹配到 ——
 * 段数不同，Express 不会混淆。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/tasks')
export class TaskDataController {
  constructor(
    private readonly pubgMatchService: MatchService,
    private readonly pubgDeathNoteService: DeathNoteGeneratorService,
    private readonly pubgUserService: UserService,
    private readonly userMatchService: UserMatchService,
    private readonly taskService: TaskService,
    private readonly pipeline: PipelineService,
    private readonly snipingService: SnipingService,
    private readonly scheduler: TaskScheduler,
    private readonly taskRunner: TaskRunner,
    private readonly logger: DualOutputLoggerService,
    // 插件开关：玩家详情页要知道「这个玩家启用了哪些列」
    private readonly stagePref: StagePrefService,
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

  @Get('local-matches/:date')
  async localMatchDetail(@Param('date') date: string) {
    const rows = await this.pubgMatchService.getLocalMatchDetail(date);
    return this.successResponse({ date, items: rows });
  }

  /**
   * 玩家名册：id ↔ 昵称对应 + 曾用名数量。
   *
   * 数据源是 nickname_history（13 万）而不是 users（只有已生成死亡笔记的那几个）：
   * 前者覆盖所有在比赛里出现过的账号。
   */
  /**
   * 重建狙击分析（清空重算）。
   * 算法改动后必须用它——「重解析全部」会被 already-ingested 挡掉。
   */
  /**
   * 新建玩家死亡笔记（只建记录，不调 API、不拉数据）。
   *
   * 用途：复制了 game-data 之后先建好笔记，再用「同步本地数据」补齐，
   * 全程零 API 消耗。昵称到 accountId 的解析只查本地库。
   */

  @Get('nicknames/:pubgId/history')
  async nicknameHistory(
    @Param('pubgId') pubgId: string,
  ): Promise<Record<string, any>> {
    const prisma = (this.pubgMatchService as any).prisma;
    const [rows, user] = await Promise.all([
      prisma.client.nicknameHistory.findMany({
        where: { pubgId },
        select: { nickname: true, firstSeenAt: true, lastSeenAt: true },
        orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
      }),
      prisma.client.user.findUnique({
        where: { pubgId },
        select: { nickname: true },
      }),
    ]);
    // isCurrent 不再是表上的列：和 users.nickname 比一下就成了
    const current = user?.nickname ?? null;
    return this.successResponse({
      pubgId,
      items: rows.map((r) => ({
        nickname: r.nickname,
        isCurrent: r.nickname === current,
        firstSeenAt: toIsoString(r.firstSeenAt),
        lastSeenAt: toIsoString(r.lastSeenAt),
      })),
    });
  }

  @Get('player/:nickname/suspects')
  async playerSuspects(
    @Param('nickname') nickname: string,
    @Query('level') level?: string,
    @Query('limit') limit = '20',
  ): Promise<Record<string, any>> {
    const target = await this.snipingService.findTargetByNickname(nickname);
    if (!target) {
      return this.successResponse({
        nickname,
        targetId: null,
        items: [],
        total: 0,
      });
    }
    const prisma = (this.pubgMatchService as any).prisma;
    const where =
      level && level !== 'all'
        ? { targetId: target.id, level }
        : { targetId: target.id, level: { in: ['alarm', 'watch', 'prelim'] } };

    const [rows, total] = await Promise.all([
      this.snipingService.board(target.id, {
        level: level && level !== 'all' ? level : undefined,
        limit: Math.min(200, Math.max(1, Number(limit) || 20)),
        sort: 'llr',
      }),
      // `board` 返回的是截断后的数组，不能用它的 length 当总数
      prisma.sniperSuspect.count({ where }),
    ]);

    return this.successResponse({
      nickname: target.nickname,
      targetId: target.id,
      items: rows,
      total,
    });
  }

  /**
   * 嫌疑人下钻列表。
   *
   * 每行都带 `targetNickname` —— 因为这个列表是**跨 target** 的汇总，
   * 不标明归属的话，「某个账号为什么是高度可疑」就没有答案。
   */

  @Get('user/:userId')
  async getUserTasks(
    @Param('userId') userId: string,
  ): Promise<Record<string, any>> {
    validateUserId(userId);

    const tasks = await this.taskService.getTasksByUserId(userId);

    return this.successResponse({ tasks });
  }

  /**
   * 获取用户最新任务状态
   * GET /api/v1/pubg/tasks/user/:userId/latest
   */

  @Get('user/:userId/latest')
  async getUserLatestTask(
    @Param('userId') userId: string,
  ): Promise<Record<string, any>> {
    validateUserId(userId);

    const task = await this.taskService.getLatestTaskByUserId(userId);

    if (!task) {
      return this.successResponse(
        { task: null },
        'No task found for this user',
      );
    }

    return this.successResponse({ task });
  }

  /**
   * 通过用户昵称获取最新任务状态
   * GET /api/v1/pubg/tasks/users/nickname/:nickname/task-status
   */

  @Get('users/nickname/:nickname/task-status')
  async getLatestTaskByNickname(
    @Param('nickname') nickname: string,
  ): Promise<Record<string, any>> {
    validateNickname(nickname);

    try {
      const user = await this.pubgUserService.getUserByNickname(nickname);

      if (!user) {
        throw new HttpException('User not found', HttpStatus.NOT_FOUND);
      }

      const task = await this.taskService.getLatestTaskByUserId(user.id);

      if (!task) {
        return this.successResponse(
          { task: null },
          'No task found for this user',
        );
      }

      return this.successResponse({ task });
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }
      this.logger.error(
        `Error getting task status for nickname ${nickname}:`,
        error,
      );
      throw new HttpException(
        'Internal server error',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  // ============================================================
  // 死亡笔记
  // ============================================================

  /**
   * 创建死亡笔记生成任务（仅初次生成）
   * POST /api/v1/pubg/tasks/death-note/generate/:nickname
   */

  @Get('player/:nickname/matches')
  async playerMatches(
    @Param('nickname') nickname: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('filter') filter?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('team') team?: string,
    @Query('view') view?: string,
    @Query('type') type?: string,
    @Query('wins') wins?: string,
  ) {
    const user = await this.pubgUserService
      .getUserByNickname(nickname)
      .catch(() => null);
    if (!user) throw new HttpException('找不到该玩家', HttpStatus.NOT_FOUND);

    const prisma = (this.pubgMatchService as any).prisma;
    const target = await prisma.sniperTarget.findUnique({
      where: { userId: user.id },
      select: { id: true },
    });
    const gen = await prisma.deathNoteGeneration.findUnique({
      where: { userId: user.id },
    });

    const p = Math.max(Number(page) || 1, 1);
    const l = Math.min(Number(limit) || 30, 100);
    const { rows, total, counts, facets } =
      await this.userMatchService.listMatchesWithModules(
        user.id,
        target?.id ?? null,
        p,
        l,
        filter || 'all',
        {
          from: from || undefined,
          to: to || undefined,
          team: team || undefined,
          view: view || undefined,
          type: type || undefined,
          onlyWins: wins === '1',
        },
      );

    return this.successResponse({
      nickname: user.name,
      userId: user.id,
      // 统一列表/分页字段
      items: rows,
      page: p,
      pageSize: l,
      total,
      totalPages: Math.ceil(total / l) || 0,
      facets,
      hasSnipingTarget: !!target,
      isGenerated: !!gen?.isGenerated,
      counts: counts || {},
      // 这个玩家启用的插件（全局默认 − 他关掉的）。
      // 前端据此渲染「分析」列 —— 关掉 sniping 的人就少一列。
      stages: await this.stagePref.resolveWithMeta(user.id),
    });
  }

  /** 删除某个玩家的死亡笔记（共享的比赛与狙击数据保留） */

  @Get('death-note/list')
  async getDeathNoteList(): Promise<Record<string, any>> {
    const deathNotes = await this.pubgDeathNoteService.getAllDeathNotes();
    // 统一列表字段名 items（原 data）
    return this.successResponse({
      items: deathNotes,
      total: deathNotes.length,
    });
  }

  /**
   * 首页推荐位：把某个玩家挂到客户端落地页（`/n/`）/ 取消。
   *
   * POST /api/v1/pubg/tasks/death-note/:nickname/featured
   * body: { featured: boolean, order?: number }
   *
   * 只改 `death_note_generations` 上的标记 —— 推荐位不是独立概念，
   * 它是「这个玩家的死亡笔记」的一个展示属性。
   */
  @Post('death-note/:nickname/featured')
  async setFeaturedPlayer(
    @Param('nickname') nickname: string,
    @Body() body: { featured?: boolean; order?: number },
  ): Promise<Record<string, any>> {
    validateNickname(nickname);
    // localOnly：管理端在操作已有玩家，本地查不到就是查不到，不必去打 PUBG API
    const user = await this.pubgUserService.getUserByNickname(nickname, {
      localOnly: true,
    });
    const featured = body?.featured !== false;
    const r = await this.pubgDeathNoteService.setFeatured(
      user.id,
      featured,
      typeof body?.order === 'number' ? body.order : undefined,
    );
    return this.successResponse(
      r,
      featured ? '已加入首页推荐' : '已从首页推荐移除',
    );
  }

  // ============================================================
  // 本地数据同步
  // ============================================================

  /**
   * 创建本地比赛数据同步任务
   * 读取本地 game-data，同步 match、userMatch、killEvent 到数据库
   * POST /api/v1/pubg/tasks/sync-local-matches
   */
  /**
   * GET /api/v1/pubg/tasks/pipeline/stages
   *
   * 当前注册了哪些管线阶段。前端据此渲染「跑哪些」的多选框 ——
   * 新增一个 analyzer 后这里会自动多一项，前端不用改。
   */
  @Get('pipeline/stages')
  async listPipelineStages() {
    return this.successResponse({ stages: this.pipeline.stages() });
  }
}

/**
 * rawQuery 的时间字段有两种形态：
 *   - Prisma 能识别的行 → Date 对象
 *   - 聚合函数（MAX/COUNT 等）产出的值 → 原始字符串，Number() 会得到 NaN
 * 统一转成 ISO 字符串。
 */
function toIsoString(v: any): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date)
    return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === 'number') return new Date(v).toISOString();
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
