// src/pubg/pubg-task.controller.ts
import { computeChanges } from '../user/info-history.util';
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
import { validateNickname } from '../common/validation.utils';
import { successResponse } from '../common/api-response';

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
    return successResponse(
      { taskId, statusUrl: `/api/v1/pubg/tasks/${taskId}` },
      message,
    );
  }

  // ============================================================
  // 比赛重解析
  // ============================================================

  /**
   * 创建用户比赛重解析任务
   * POST /api/v1/pubg/tasks/reparse/user/:userId
   */

  @Get('local-matches/:date')
  async localMatchDetail(
    @Param('date') date: string,
    @Query('userId') userId?: string,
  ) {
    const uid = userId?.trim() || undefined;
    const rows = await this.pubgMatchService.getLocalMatchDetail(date, uid);
    return successResponse({ date, items: rows });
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
    // PrismaService 的 model getter 已删（H7）：这里直接用 PrismaClient
    const prisma = (this.pubgMatchService as any).prisma.client;
    const [rows, user] = await Promise.all([
      prisma.userInfoHistory.findMany({
        where: { pubgId },
        select: {
          nickname: true,
          clanId: true,
          banType: true,
          shardId: true,
          observedAt: true,
          source: true,
        },
        orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
      }),
      prisma.user.findUnique({
        where: { pubgId },
        select: { nickname: true },
      }),
    ]);
    // 变化明细**不存库**，读取时用「上一行 vs 这一行」重算（省空间）
    // rows 是倒序（新→旧）；重算需要正序，结果再翻回来对齐
    const changes = computeChanges([...rows].reverse(), {
      kind: 'player',
    }).reverse();
    const current = user?.nickname ?? null;
    return successResponse({
      pubgId,
      items: rows.map((r, i) => ({
        nickname: r.nickname,
        clanId: r.clanId,
        banType: r.banType,
        shardId: r.shardId,
        /** 计算出来的变化明细；基线/无变化为 {} */
        changes: changes[i],
        isCurrent: r.nickname === current,
        observedAt: toIsoString(r.observedAt),
        source: r.source,
      })),
    });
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
    @Query('search') search?: string,
  ) {
    // 旧入口：昵称（URL 可读 / 老分享链接兜底）
    const user = await this.pubgUserService
      .getUserByNickname(nickname)
      .catch(() => null);
    if (!user) throw new HttpException('找不到该玩家', HttpStatus.NOT_FOUND);
    return this.doPlayerMatches(user.id, {
      page,
      limit,
      filter,
      from,
      to,
      team,
      view,
      type,
      wins,
      search,
    });
  }

  /**
   * 同上，但**按 pubgId**（`/pubg/tasks/players/:pubgId/matches`）。
   *
   * 新前端用它：ID 稳定，改名不影响。
   */
  @Get('players/:pubgId/matches')
  async playerMatchesById(
    @Param('pubgId') pubgId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('filter') filter?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('team') team?: string,
    @Query('view') view?: string,
    @Query('type') type?: string,
    @Query('wins') wins?: string,
    @Query('search') search?: string,
  ) {
    return this.doPlayerMatches(pubgId, {
      page,
      limit,
      filter,
      from,
      to,
      team,
      view,
      type,
      wins,
      search,
    });
  }

  /** 两个入口共用的实现（昵称只用于展示） */
  private async doPlayerMatches(
    userId: string,
    query: {
      page?: string;
      limit?: string;
      filter?: string;
      from?: string;
      to?: string;
      team?: string;
      view?: string;
      type?: string;
      wins?: string;
      search?: string;
    },
  ) {
    const { page, limit, filter, from, to, team, view, type, wins, search } =
      query;
    // PrismaService 的 model getter 已删（H7）：这里直接用 PrismaClient
    const prisma = (this.pubgMatchService as any).prisma.client;
    const user = await prisma.user.findUnique({
      where: { pubgId: userId },
      select: { pubgId: true, nickname: true },
    });
    if (!user) throw new HttpException('找不到该玩家', HttpStatus.NOT_FOUND);

    const target = await prisma.sniperTarget.findUnique({
      where: { userId },
      select: { id: true },
    });
    const gen = await prisma.deathNoteGeneration.findUnique({
      where: { userId },
    });

    const p = Math.max(Number(page) || 1, 1);
    const l = Math.min(Number(limit) || 30, 100);
    const { rows, total, counts, facets } =
      await this.userMatchService.listMatchesWithModules(
        userId,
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
          search: search || undefined,
        },
      );

    return successResponse({
      nickname: user.nickname,
      pubgId: user.pubgId,
      userId: user.pubgId,
      items: rows,
      page: p,
      pageSize: l,
      total,
      totalPages: Math.ceil(total / l) || 0,
      facets,
      hasSnipingTarget: !!target,
      isGenerated: !!gen?.isGenerated,
      counts: counts || {},
      stages: await this.stagePref.resolveWithMeta(user.pubgId),
    });
  }

  /** 删除某个玩家的死亡笔记（共享的比赛与狙击数据保留） */

  @Get('death-note/list')
  async getDeathNoteList(): Promise<Record<string, any>> {
    const deathNotes = await this.pubgDeathNoteService.getAllDeathNotes();
    // 统一列表字段名 items（原 data）
    return successResponse({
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
    return successResponse(r, featured ? '已加入首页推荐' : '已从首页推荐移除');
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
    return successResponse({ stages: this.pipeline.stages() });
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
