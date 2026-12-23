// src/pubg/pubg-task.controller.ts
import {
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  HttpException,
  HttpCode,
  HttpStatus,
  UseGuards,
  Body,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { MatchService } from '../match/match.service';
import { DeathNoteGeneratorService } from '../death-note/generation/generation.service';
import { UserService } from '../user/user.service';
import { UserMatchService } from '../match/user-match.service';
import { TaskService } from '../task/task.service';
import type {
  PipelineParams,
  PipelinePreview,
} from '../match/pipeline.service';
import { StagePrefService } from '../analysis/stage-pref.service';
import { PipelineService } from '../match/pipeline.service';
import { TaskRunner } from '../task/task-runner.service';
import { TaskScheduler } from '../task/task-scheduler.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { validateNickname } from '../common/validation.utils';
import type { SyncRerunOption } from '../match/match-task.service';
import type { AsyncTaskResult } from './task.types';
import { successResponse } from '../common/api-response';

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
    private readonly scheduler: TaskScheduler,
    private readonly taskRunner: TaskRunner,
    private readonly logger: DualOutputLoggerService,
    // 插件开关（全局默认 + 按玩家关闭）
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

  /**
   * 创建全局比赛重解析任务
   * POST /api/v1/pubg/tasks/reparse/all
   */

  /**
   * POST /api/v1/pubg/tasks/pipeline/preview
   *
   * 预览一次管线执行的影响范围（不建任务、不写库）。
   *
   * `rebuild` 是不可逆操作，前端确认框必须能说清「要清掉多少条」——
   * 只写「该模式会先清空已有分析结果」是不够的：实测一次误操作把
   * 139,015 条证据清成 307 条，事后跑了 40 分钟才恢复。
   */
  /**
   * GET /api/v1/pubg/tasks/pipeline/config
   *
   * 全局插件开关：哪些 stage 默认启用。
   *
   * 返回 `stages`（全部注册的，含 label/summary/skipIn）+ `enabledStages`
   * （当前开启的）—— 前端渲染成一组复选框，不需要知道有哪些插件。
   */
  @Get('pipeline/config')
  async getPipelineConfig() {
    const [enabledStages, disabledBy] = await Promise.all([
      this.stagePref.globalEnabled(),
      this.stagePref.disabledCounts(),
    ]);
    return successResponse({
      stages: this.stagePref.all(),
      enabledStages,
      // 每个插件被多少玩家单独关掉了（「插件」页用来显示影响面）
      disabledBy,
    });
  }

  /**
   * PUT /api/v1/pubg/tasks/pipeline/config
   *
   * 保存全局插件开关。
   *
   * **只影响「以后跑哪些」**，不删已有数据 —— 关掉 sniping 之后
   * `sniper_match_evidence` 一条不少，只是不再新增。
   */
  @Put('pipeline/config')
  async setPipelineConfig(@Body() body: { enabledStages: string[] }) {
    const saved = await this.stagePref.setGlobalEnabled(
      Array.isArray(body?.enabledStages) ? body.enabledStages : [],
    );
    return successResponse({ enabledStages: saved });
  }

  /**
   * GET /api/v1/pubg/tasks/player/:nickname/stages
   *
   * 这个玩家的插件开关状态。
   *
   * `stages` 只包含**全局启用**的（关掉的全局插件不该出现在玩家选项里），
   * `disabledStages` 是他自己关掉的那些。
   */
  @Get('player/:nickname/stages')
  async getPlayerStages(@Param('nickname') nickname: string) {
    // 旧入口：昵称（URL 可读 / 老链接兜底）
    const userId = await this.pubgUserService.getUserIdByNickname(nickname);
    if (!userId) {
      throw new HttpException(
        {
          success: false,
          error: 'PLAYER_NOT_FOUND',
          code: 'PLAYER_NOT_FOUND',
          message: `找不到玩家：${nickname}`,
        },
        HttpStatus.NOT_FOUND,
      );
    }

    const enabled = new Set(await this.stagePref.globalEnabled());
    return successResponse({
      stages: this.stagePref.all().filter((s) => enabled.has(s.name)),
      disabledStages: await this.stagePref.disabledFor(userId),
    });
  }

  /** 同上，但**按 pubgId**（`/pubg/tasks/players/:pubgId/stages`） */
  @Get('players/:pubgId/stages')
  async getPlayerStagesById(@Param('pubgId') pubgId: string) {
    const prisma = (this.pubgMatchService as any).prisma.client;
    const user = await prisma.user.findUnique({
      where: { pubgId },
      select: { pubgId: true, nickname: true },
    });
    if (!user) {
      throw new HttpException(
        {
          success: false,
          error: 'PLAYER_NOT_FOUND',
          code: 'PLAYER_NOT_FOUND',
          message: `找不到玩家：${pubgId}`,
        },
        HttpStatus.NOT_FOUND,
      );
    }
    const enabled = new Set(await this.stagePref.globalEnabled());
    return successResponse({
      stages: this.stagePref.all().filter((s) => enabled.has(s.name)),
      disabledStages: await this.stagePref.disabledFor(user.pubgId),
      nickname: user.nickname,
      pubgId: user.pubgId,
    });
  }

  /**
   * PUT /api/v1/pubg/tasks/player/:nickname/stages
   *
   * 单个玩家关掉哪些插件。
   *
   * **只能减不能加** —— 传进来一个全局没开的插件会被忽略。
   * 全局开关代表「系统现在提供哪些能力」，单个玩家不该能打开一个
   * 全站关闭的插件。
   */
  /** 同上，但**按 pubgId**（`/pubg/tasks/players/:pubgId/stages`） */
  @Put('players/:pubgId/stages')
  async setPlayerStagesById(
    @Param('pubgId') pubgId: string,
    @Body() body: { disabledStages: string[] },
  ) {
    const prisma = (this.pubgMatchService as any).prisma.client;
    const user = await prisma.user.findUnique({
      where: { pubgId },
      select: { pubgId: true },
    });
    if (!user) {
      throw new HttpException(
        {
          success: false,
          error: 'PLAYER_NOT_FOUND',
          code: 'PLAYER_NOT_FOUND',
          message: `找不到玩家：${pubgId}`,
        },
        HttpStatus.NOT_FOUND,
      );
    }

    const saved = await this.stagePref.setDisabledFor(
      user.pubgId,
      Array.isArray(body?.disabledStages) ? body.disabledStages : [],
    );
    return successResponse({ disabledStages: saved });
  }

  @Put('player/:nickname/stages')
  async setPlayerStages(
    @Param('nickname') nickname: string,
    @Body() body: { disabledStages: string[] },
  ) {
    const userId = await this.pubgUserService.getUserIdByNickname(nickname);
    if (!userId) {
      throw new HttpException(
        {
          success: false,
          error: 'PLAYER_NOT_FOUND',
          code: 'PLAYER_NOT_FOUND',
          message: `找不到玩家：${nickname}`,
        },
        HttpStatus.NOT_FOUND,
      );
    }

    const saved = await this.stagePref.setDisabledFor(
      userId,
      Array.isArray(body?.disabledStages) ? body.disabledStages : [],
    );
    return successResponse({ disabledStages: saved });
  }

  /**
   * POST /api/v1/pubg/tasks/pipeline/plugins/:name/purge
   *
   * 清空某个插件写的数据。
   *
   * **必须显式 `{ confirm: true }`** —— 不可逆操作，不能靠「前端点了按钮」
   * 当确认（curl 误调、脚本重放都会清库）。
   */
  @Post('pipeline/plugins/:name/purge')
  async purgePlugin(
    @Param('name') name: string,
    @Body() body: { confirm?: boolean },
  ) {
    if (body?.confirm !== true) {
      throw new HttpException(
        {
          success: false,
          error: 'CONFIRM_REQUIRED',
          code: 'CONFIRM_REQUIRED',
          message: '清空插件数据不可逆，请求体必须带 { "confirm": true }',
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    try {
      const deleted = await this.stagePref.purgePlugin(name);
      return successResponse({ plugin: name, deleted });
    } catch (e) {
      throw new HttpException(
        {
          success: false,
          error: 'PURGE_FAILED',
          code: 'PURGE_FAILED',
          message: (e as Error)?.message ?? String(e),
        },
        HttpStatus.BAD_REQUEST,
      );
    }
  }

  @Post('pipeline/preview')
  @HttpCode(HttpStatus.OK)
  async previewPipelineTask(
    @Body() body: PipelineParams,
  ): Promise<PipelinePreview> {
    return this.pipeline.preview(body);
  }

  /**
   * POST /api/v1/pubg/tasks/pipeline
   *
   * 通用赛事管线。取代 reparse/all、reparse/user、reparse/match、
   * rebuild-sniping、kill-events/reparse —— 那五个只是「范围 × 阶段」的不同组合。
   */
  @Post('pipeline')
  @HttpCode(HttpStatus.CREATED)
  async createPipelineTask(@Body() body: PipelineParams) {
    // 先同步校验 —— 参数不对直接 400/404，不留一个「跑 0 场但成功」的任务
    await this.pipeline.validate(body);
    const result = (await this.pipeline.run(
      body,
    )) as unknown as AsyncTaskResult;
    return this.taskCreatedResponse(
      result.taskId,
      `管线任务已创建（scope=${body?.scope ?? 'all'}）`,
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

  /**
   * 重新解析单个比赛的遥测数据
   * POST /api/v1/pubg/tasks/telemetry/reparse/match/:matchId
   */

  // ============================================================
  // 任务查询
  // ============================================================

  /**
   * 获取全局最新任务状态
   * GET /api/v1/pubg/tasks/latest
   */
  /** 本地比赛文件按天统计（管理端「数据」页） */

  /**
   * 重新识别某个玩家的区服（管理端「选错了」的兜底）。
   *
   * `POST /pubg/tasks/players/:pubgId/shard/redetect`
   * body: `{ "shard": "kakao" }`（可选，作为优先候选）
   *
   * 会按 accountId 在同族两个 shard 里各查一次，取最近对局更多的那个。
   */
  @Post('players/:pubgId/shard/redetect')
  async redetectPlayerShard(
    @Param('pubgId') pubgId: string,
    @Body('shard') shard?: string,
  ): Promise<Record<string, any>> {
    const r = await this.pubgUserService.redetectShard(pubgId, shard);
    return successResponse(
      r,
      r.changed
        ? `已把区服识别为 ${r.shard}（最近对局 ${r.matches} 场）`
        : `区服保持 ${r.shard}（最近对局 ${r.matches} 场）`,
    );
  }

  @Post('death-note/:nickname/init')
  async initDeathNote(
    @Param('nickname') nickname: string,
    @Query('shard') shard?: string,
  ): Promise<Record<string, any>> {
    try {
      const r = await this.pubgDeathNoteService.initDeathNotePlayer(
        nickname,
        shard,
      );
      const hint = r.corrected
        ? `已按对局纠正区服为 ${r.shard}`
        : `区服 ${r.shard ?? '默认'}`;
      return successResponse(
        r,
        `已新建「${nickname}」（${hint}），接下来去「数据」页同步本地数据即可`,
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

  @Post('death-note/generate/:nickname')
  async createDeathNoteGenerateTask(
    @Param('nickname') nickname: string,
    @Query('shard') shard?: string,
  ): Promise<Record<string, any>> {
    validateNickname(nickname);

    let userInfo;
    try {
      // 指定 shard 时按区服查（不传则用库里的 / 默认区服）
      userInfo = await this.pubgUserService.getUserByNickname(nickname, {
        shard,
      });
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
   * 刷新「官方接口最新返回的场次」并重算（**不**全量重下载）。
   *
   * `POST /api/v1/pubg/tasks/death-note/refresh-latest/:nickname`
   *
   * 语义（2026-12-16 从 `force-generate` 更名）：只对 PUBG API 当前返回的场次
   * 强制作一次重新下载 + 解析；本地已有但 API 不再返回的旧场次**保留不动**。
   * 旧路径 `death-note/force-generate/:nickname` 仍保留为别名（响应带
   * `Deprecation: true` 头），退场条件见 `docs/admin/api.md`。
   */
  @Post('death-note/refresh-latest/:nickname')
  async createDeathNoteRefreshLatestTask(
    @Param('nickname') nickname: string,
  ): Promise<Record<string, any>> {
    return this.runRefreshLatest(nickname);
  }

  /** @deprecated 用 `refresh-latest`；保留一版供旧调用方过渡 */
  @Post('death-note/force-generate/:nickname')
  async createDeathNoteForceGenerateTask(
    @Param('nickname') nickname: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Record<string, any>> {
    res.setHeader('Deprecation', 'true');
    res.setHeader(
      'Link',
      '</api/v1/pubg/tasks/death-note/refresh-latest/>; rel="successor-version"',
    );
    return this.runRefreshLatest(nickname);
  }

  private async runRefreshLatest(
    nickname: string,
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

    const result = (await this.pubgDeathNoteService.refreshLatestMatches(
      userId,
    )) as unknown as AsyncTaskResult;

    return this.taskCreatedResponse(
      result.taskId,
      'Death note refresh-latest task created',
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
    return successResponse({ ...result, nickname });
  }

  /**
   * 续跑：接着消费这条任务剩下的 pending 工作项。
   *
   * POST /api/v1/pubg/tasks/:taskId/continue
   *
   * 与 `:taskId/resume` 的区别：那个是「解除暂停、让还在跑的循环继续取下一个」，
   * 这个是「任务已经 failed / 进程重启中断了，把剩下的队列接着跑完」。
   */
  @Post(':taskId/continue')
  @HttpCode(HttpStatus.OK)
  async continueTask(
    @Param('taskId') taskId: string,
  ): Promise<Record<string, any>> {
    try {
      const result = await this.pipeline.continueTask(taskId);
      return successResponse({ result }, '已开始续跑剩余工作项');
    } catch (e) {
      this.fail(
        HttpStatus.CONFLICT,
        'TASK_NOT_CONTINUABLE',
        (e as Error)?.message ?? String(e),
        { taskId },
      );
    }
  }

  @Post('sync-local-matches')
  async createSyncLocalMatchesTask(
    @Body()
    body?: {
      userIds?: string[];
      /**
       * 同步完成后的解析接力：
       * - `false`：只同步，不接力；
       * - 省略：旧行为（有新增/变更时自动增量接力）；
       * - `{ stages?, rebuild? }`：同步后按指定插件/重跑方式接力（页面「同步并重跑」）。
       */
      rerun?:
        false | { stages?: string[]; rebuild?: 'none' | 'analysis' | 'all' };
    },
  ): Promise<Record<string, any>> {
    const userIds = Array.isArray(body?.userIds)
      ? body.userIds.filter(Boolean)
      : undefined;
    let rerun: SyncRerunOption | undefined;
    if (body?.rerun === false) {
      rerun = false;
    } else if (body?.rerun && typeof body.rerun === 'object') {
      const raw = body.rerun;
      const rawRebuild = raw.rebuild ?? 'none';
      if (!['none', 'analysis', 'all'].includes(String(rawRebuild))) {
        this.fail(
          HttpStatus.BAD_REQUEST,
          'BAD_REBUILD',
          'rebuild 只能是 none / all',
        );
      }
      // 旧别名 analysis 并入 all（不再保留档位变更历史）
      const rebuild: 'none' | 'all' = rawRebuild === 'none' ? 'none' : 'all';
      const stages = Array.isArray(raw.stages)
        ? raw.stages.map((x) => String(x)).filter(Boolean)
        : undefined;
      const params: PipelineParams = {
        scope: 'all',
        ...(stages?.length ? { stages } : {}),
        rebuild,
      };
      // 提前校验插件名/组合，避免同步跑完才在接力时失败
      await this.pipeline.validate(params);
      rerun = { ...(stages?.length ? { stages } : {}), rebuild };
    }
    const result = (await this.pubgMatchService.syncLocalMatches(
      userIds?.length ? userIds : undefined,
      rerun,
    )) as unknown as AsyncTaskResult;

    const msg = userIds?.length
      ? `已开始同步 ${userIds.length} 个玩家的本地数据`
      : rerun && typeof rerun === 'object'
        ? '本地数据同步与重跑任务已创建'
        : '本地数据同步任务已创建';
    return this.taskCreatedResponse(result.taskId, msg);
  }
}
