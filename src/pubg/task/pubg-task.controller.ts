// src/pubg/pubg-task.controller.ts
import {
  Controller,
  Delete,
  Get,
  Param,
  Query,
  Post,
  HttpCode,
  HttpException,
  HttpStatus,
  UseGuards,
  Body,
} from '@nestjs/common';
import { PubgMatchService } from '../match/pubg-match.service';
import { PubgDeathNoteService } from '../death-note/pubg-death-note.service';
import { PubgUserService } from '../user/pubg-user.service';
import { UserMatchService } from '../match/user-match.service';
import { SnipingService } from '../../sniping/sniping.service';
import { TaskService } from '../../task/task.service';
import { TaskRegistry } from '../../task/task.registry';
import { TaskRunner } from '../../task/task-runner.service';
import { TaskScheduler } from '../../task/task-scheduler.service';
import { DualOutputLoggerService } from '../../common/dual-output-logger.service';
import { AdminAuthGuard } from '../../common/admin-auth.guard';
import {
  validateNickname,
  validateUserId,
  validateMatchId,
} from '../../common/validation.utils';

/** 异步任务装饰器返回类型 */
type AsyncTaskResult = { taskId: string };

const nicknamesCache = new Map<string, { at: number; value: any }>();

@UseGuards(AdminAuthGuard)
@Controller('pubg/tasks')
export class PubgTaskController {
  constructor(
    private readonly pubgMatchService: PubgMatchService,
    private readonly pubgDeathNoteService: PubgDeathNoteService,
    private readonly pubgUserService: PubgUserService,
    private readonly userMatchService: UserMatchService,
    private readonly taskService: TaskService,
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
  @Get('local-matches')
  async localMatches() {
    const rows = await this.pubgMatchService.getLocalMatchStats();
    const sum = (k: string) =>
      rows.reduce((a: number, r: any) => a + Number(r[k] || 0), 0);
    return this.successResponse({
      items: rows,
      totalDates: rows.length,
      totalFiles: sum('matchFiles'),
      totalInDb: sum('inDb'),
      totalTelemetry: sum('telemetryFiles'),
      totalBytes: sum('matchBytes') + sum('telemetryBytes'),
      // 异常日：入库数少于文件数（缺入库），或遥测数少于比赛数（缺遥测）
      missingDb: rows.filter((r: any) => r.inDb < r.matchFiles).length,
      missingTelemetry: rows.filter((r: any) => r.telemetryFiles < r.matchFiles)
        .length,
      range: rows.length
        ? { from: rows[rows.length - 1].date, to: rows[0].date }
        : null,
    });
  }

  /** 某天本地比赛明细（数据页展开用） */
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

  @Get('nicknames')
  async nicknames(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('changedOnly') changedOnly?: string,
  ): Promise<Record<string, any>> {
    const prisma = (this.pubgMatchService as any).prisma;
    const p = Math.max(Number(page) || 1, 1);
    const l = Math.min(Number(limit) || 50, 200);
    const offset = (p - 1) * l;
    const kw = (search || '').trim();

    // 排除 AI 怪物（Monster.Zombie-1 / Monster.Bear-1 之类），
    // 它们也在遥测里被记进 nickname_history，但不是玩家。
    // 排除 AI 怪物（Monster.Zombie-1 / Monster.Bear-1 之类），
    // 它们也在遥测里被记进 nickname_history，但不是玩家。
    const conditions: any[] = [
      { isCurrent: true, pubgId: { not: { startsWith: 'Monster.' } } },
    ];
    if (kw) {
      conditions.push({
        OR: [{ pubgId: { contains: kw } }, { nickname: { contains: kw } }],
      });
    }
    if (changedOnly === 'true') {
      // 改过名的 = 该 id 在历史表里有多行。
      //
      // 原来是相关子查询 `(SELECT COUNT(*) ... ) > 1`。Prisma 用
      // groupBy + having 表达（实测 533 组，51ms vs 旧 134ms，结果一致）。
      const dup = await prisma.client.nicknameHistory.groupBy({
        by: ['pubgId'],
        _count: { _all: true },
        having: { pubgId: { _count: { gt: 1 } } },
      });
      conditions.push({ pubgId: { in: dup.map((d) => d.pubgId) } });
    }
    const where = { AND: conditions };

    const cacheKey = `nicknames:${kw}:${changedOnly}:${p}:${l}`;
    const cached = nicknamesCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 60_000)
      return this.successResponse(cached.value);

    const t0 = Date.now();
    // isCurrent 让主查询直接走索引，不再对 13 万行做 GROUP BY（原来 1.1 秒）
    const [rows, total] = await Promise.all([
      prisma.client.nicknameHistory.findMany({
        where,
        select: { pubgId: true, nickname: true, lastSeenAt: true },
        orderBy: { lastSeenAt: 'desc' },
        skip: offset,
        take: l,
      }),
      prisma.client.nicknameHistory.count({ where }),
    ]);
    const totalRow = [{ n: total }];

    // 昵称数只对当前页这 50 条算，不扫全表
    const ids = rows.map((r: any) => r.pubgId);
    const countRows = ids.length
      ? await prisma.client.nicknameHistory.groupBy({
          by: ['pubgId'],
          where: { pubgId: { in: ids } },
          _count: { _all: true },
        })
      : [];
    const countMap = new Map(
      (countRows as any[]).map((r) => [r.pubgId, Number(r._count?._all ?? 0)]),
    );

    const checks = ids.length
      ? await prisma.nicknameCheckState.findMany({
          where: { pubgId: { in: ids } },
        })
      : [];
    const checkMap = new Map(checks.map((c: any) => [c.pubgId, c]));
    const ms = Date.now() - t0;

    const items = rows.map((r) => {
      const c: any = checkMap.get(r.pubgId);
      return {
        pubgId: r.pubgId,
        nickname: r.nickname,
        namesCount: countMap.get(r.pubgId) ?? 1,
        lastSeenAt: toIsoString(r.lastSeenAt),
        lastCheckedAt: c?.lastCheckedAt ?? null,
        changeCount: c?.changeCount ?? 0,
      };
    });
    const payload = {
      ...this.paged(items, p, l, Number(totalRow[0]?.n ?? 0)),
      /** 查询耗时，供页面显示性能，不属于分页语义 */
      ms,
    };
    nicknamesCache.set(cacheKey, { at: Date.now(), value: payload });
    if (nicknamesCache.size > 200) nicknamesCache.clear();
    return this.successResponse(payload);
  }

  /** 某个 id 的全部昵称（含当前） */
  @Get('nicknames/:pubgId/history')
  async nicknameHistory(
    @Param('pubgId') pubgId: string,
  ): Promise<Record<string, any>> {
    const prisma = (this.pubgMatchService as any).prisma;
    const rows = await prisma.client.nicknameHistory.findMany({
      where: { pubgId },
      select: {
        nickname: true,
        firstSeenAt: true,
        lastSeenAt: true,
        isCurrent: true,
      },
      orderBy: [{ isCurrent: 'desc' }, { lastSeenAt: 'desc' }],
    });
    return this.successResponse({
      pubgId,
      items: rows.map((r) => ({
        nickname: r.nickname,
        isCurrent: r.isCurrent === 1 || r.isCurrent === true,
        firstSeenAt: toIsoString(r.firstSeenAt),
        lastSeenAt: toIsoString(r.lastSeenAt),
      })),
    });
  }

  @Get('latest')
  async getLatestTask(): Promise<Record<string, any>> {
    const task = await this.taskService.getLatestGlobalTask();

    if (!task) {
      return this.successResponse({ task: null }, 'No global task found');
    }

    return this.successResponse({ task });
  }

  /**
   * 获取所有任务列表（分页）
   * GET /api/v1/pubg/tasks/list?page=1&limit=20
   */
  /**
   * 控制台概览：一次拿齐首页要显示的所有数字。
   * 分开查要 5 个请求，管理后台首屏没必要这么碎。
   */
  @Get('overview')
  async overview(): Promise<Record<string, any>> {
    const prisma = (this.pubgMatchService as any).prisma;

    const [players, matches, targets, runningTasks] = await Promise.all([
      prisma.deathNoteGeneration.count({ where: { isGenerated: true } }),
      prisma.match.count(),
      prisma.sniperTarget.count(),
      prisma.task.count({ where: { status: { in: ['pending', 'running'] } } }),
    ]);

    // ## 为什么每个档位要返回两个数
    //
    // `sniper_suspects` 的唯一键是 `(targetId, suspectUserId)` —— 同一个人
    // 在不同 target 下是两条记录。所以 `count()` 数的是**判定记录数**，
    // 不是**人数**：
    //
    //     实测 alarm  34 行 / 33 个账号
    //          watch 150 行 / 150 个账号
    //          prelim 375 行 / 368 个账号
    //
    // 「高度可疑 34」到底在说什么？界面上必须交代清楚，否则管理员会
    // 把记录数当人数（target 越多偏差越大）。
    const levels = await this.countSuspectLevels(prisma);

    return this.successResponse({
      players,
      matches,
      targets,
      levels,
      runningTasks,
    });
  }

  /**
   * 每个档位的「判定记录数」与「不同账号数」。
   *
   * ## 为什么不用 raw SQL
   *
   * Prisma 的 `groupBy` 没有 `COUNT(DISTINCT ...)`，最省事的写法是一条
   * raw SQL（1 次往返、返回 3 行）。但**全项目的业务代码已经做到零 raw**
   * （只剩 `PRAGMA wal_checkpoint` 这种 Prisma 确实做不到的基础设施调用），
   * 为了这一点性能重新开一个口子不值得。
   *
   * 两次 `groupBy` 可以达到同样效果：
   *
   *   ① `by: ['level']`            → 每个档位的记录数
   *   ② `by: ['level','suspectUserId']`  → 每个档位的不同账号（去重后逐个数）
   *
   * 实测：raw 37.2ms / 本写法 43.8ms —— 差 6.6ms，换来零 raw。
   */
  private async countSuspectLevels(
    prisma: any,
  ): Promise<Record<string, { rows: number; accounts: number }>> {
    const LEVELS = ['alarm', 'watch', 'prelim'] as const;

    const [rowGroups, distinctPairs] = await Promise.all([
      prisma.sniperSuspect.groupBy({
        by: ['level'],
        where: { level: { in: [...LEVELS] } },
        _count: { _all: true },
      }),
      prisma.sniperSuspect.groupBy({
        by: ['level', 'suspectUserId'],
        where: { level: { in: [...LEVELS] } },
      }),
    ]);

    const out: Record<string, { rows: number; accounts: number }> = {
      alarm: { rows: 0, accounts: 0 },
      watch: { rows: 0, accounts: 0 },
      prelim: { rows: 0, accounts: 0 },
    };

    for (const g of rowGroups) {
      out[g.level] = { ...out[g.level], rows: Number(g._count?._all ?? 0) };
    }
    // 每一对 (level, suspectUserId) 是一条去重后的记录，数个数就是人数
    for (const pair of distinctPairs) {
      out[pair.level].accounts += 1;
    }
    return out;
  }

  /**
   * 某个玩家（target）自己的嫌疑人名单。
   *
   * 与 `listSuspects` 的区别：那个是**跨 target 的汇总**（管理端概览下钻用），
   * 这个是**单个玩家视角**——「针对他，都有谁可疑」。
   *
   * 数据本来就是按 target 隔离的（唯一键 `(targetId, suspectUserId)`），
   * 所以同一个账号在两个玩家的名单里会是两条独立记录、可能档位不同。
   */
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
  @Get('suspects')
  async listSuspects(
    @Query('level') level?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '50',
  ): Promise<Record<string, any>> {
    const prisma = (this.pubgMatchService as any).prisma;
    const p = Math.max(1, Number(page) || 1);
    const l = Math.min(200, Math.max(1, Number(limit) || 50));

    const where =
      level && level !== 'all'
        ? { level }
        : { level: { in: ['alarm', 'watch', 'prelim'] } };

    const [rows, total, accounts] = await Promise.all([
      prisma.sniperSuspect.findMany({
        where,
        orderBy: [{ level: 'asc' }, { llr: 'desc' }],
        skip: (p - 1) * l,
        take: l,
        select: {
          id: true,
          targetId: true,
          suspectUserId: true,
          nickname: true,
          level: true,
          llr: true,
          matches: true,
          kills: true,
          farKills: true,
          lastSeenAt: true,
          target: { select: { nickname: true } },
        },
      }),
      prisma.sniperSuspect.count({ where }),
      // 同上：用 groupBy 代替 COUNT(DISTINCT)
      prisma.sniperSuspect.groupBy({
        by: ['suspectUserId'],
        where: { level: { in: ['alarm', 'watch', 'prelim'] } },
      }),
    ]);

    return this.successResponse({
      items: rows.map((r: any) => ({
        id: r.id,
        targetId: r.targetId,
        targetNickname: r.target?.nickname ?? '',
        suspectUserId: r.suspectUserId,
        nickname: r.nickname,
        level: r.level,
        llr: Number(r.llr ?? 0),
        matches: r.matches,
        kills: r.kills,
        farKills: r.farKills,
        lastSeenAt: r.lastSeenAt,
      })),
      page: p,
      pageSize: l,
      total,
      totalAccounts: (accounts as unknown[]).length,
    });
  }

  @Get('list')
  async getAllTasks(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
  ): Promise<Record<string, any>> {
    const pageNum = Math.max(Number(page) || 1, 1);
    // 夹紧上限：原来 limit 直接透传，?limit=99999 会把整张表拉出来。
    // nicknames 有 Math.min(...,200)、analysis/jobs 有 Math.min(...,100)，
    // 只有这里漏了。
    const pageSize = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const result = await this.taskService.getAllTasks(
      pageNum,
      pageSize,
      undefined,
      status,
    );

    // 给「还在跑」的任务补上队列统计（done/pending/failed）。
    // 只对这些行查：通常 1~2 条，不然每页 20 行各查一次 groupBy 就成 N+1 了。
    const tasks = (result.tasks ?? []).map((t) => ({ ...t })) as Array<
      Record<string, any>
    >;
    await Promise.all(
      tasks
        .filter((t) => t.status === 'running' || t.status === 'pending')
        .map(async (t) => {
          const q = await this.taskRunner.stats(t.id).catch(() => null);
          if (q && q.total > 0) t.queue = q;
        }),
    );

    return this.successResponse({
      ...this.paged(tasks, pageNum, pageSize, result.total ?? 0),
      // 状态计数供页签显示，不属于分页语义
      counts: result.counts,
    });
  }

  /**
   * 未结束的任务（pending + running），供管理端「任务中心」跨页面常驻显示。
   *
   * GET /api/v1/pubg/tasks/active
   *
   * **必须注册在 `:taskId` 之前**：Express 按注册顺序匹配，
   * 否则 `/tasks/active` 会被当成 taskId=active 查一次库然后 404。
   */
  @Get('active')
  async activeTasks(): Promise<Record<string, any>> {
    const items = await this.taskService.getActiveTasks();
    return this.successResponse({ items, count: items.length });
  }

  /**
   * 取消任务（协作式）。
   *
   * POST /api/v1/pubg/tasks/:taskId/cancel
   *
   * 库里状态立刻变 cancelled，执行侧在下一个检查点停下：
   *   · 装饰器每秒轮询 → AbortController.abort()
   *   · 业务循环 checkCancelled() → 抛 AbortError
   * 所以「取消成功」= 已受理，不保证这一场立刻中断。
   */
  @Post(':taskId/cancel')
  @HttpCode(HttpStatus.OK)
  async cancelTask(
    @Param('taskId') taskId: string,
  ): Promise<Record<string, any>> {
    const r = await this.taskService.requestCancel(taskId);
    if (!r.ok) {
      if (r.reason === 'not_found') {
        this.fail(HttpStatus.NOT_FOUND, 'TASK_NOT_FOUND', '任务不存在', {
          taskId,
        });
      }
      this.fail(
        HttpStatus.CONFLICT,
        'TASK_ALREADY_FINISHED',
        '任务已经结束，无法取消',
        {
          taskId,
          status: r.task?.status,
        },
      );
    }
    return this.successResponse(
      { task: r.task },
      '已取消，执行侧会在下一个检查点停止',
    );
  }

  /**
   * 暂停任务（可逆）。
   *
   * 暂停后 `TaskRunner` 不再取下一个工作项，但**当前这一项会跑完** ——
   * 中断 `JSON.parse` 没意义，而且写一半的状态会让数据不一致。
   * 队列里的 pending 全部保留，随时可以继续。
   *
   * POST /api/v1/pubg/tasks/:taskId/pause
   */
  @Post(':taskId/pause')
  @HttpCode(HttpStatus.OK)
  async pauseTask(
    @Param('taskId') taskId: string,
  ): Promise<Record<string, any>> {
    const r = await this.taskService.setPaused(taskId, true);
    if (!r.ok) {
      if (r.reason === 'not_found') {
        this.fail(HttpStatus.NOT_FOUND, 'TASK_NOT_FOUND', '任务不存在', {
          taskId,
        });
      }
      this.fail(
        HttpStatus.CONFLICT,
        'TASK_NOT_RUNNING',
        '任务已结束，无法暂停',
        {
          taskId,
          status: r.task?.status,
        },
      );
    }
    return this.successResponse(
      { task: r.task },
      '已暂停，当前这一项跑完后停止',
    );
  }

  /**
   * 继续任务。
   *
   * POST /api/v1/pubg/tasks/:taskId/resume
   */
  @Post(':taskId/resume')
  @HttpCode(HttpStatus.OK)
  async resumeTask(
    @Param('taskId') taskId: string,
  ): Promise<Record<string, any>> {
    const r = await this.taskService.setPaused(taskId, false);
    if (!r.ok) {
      if (r.reason === 'not_found') {
        this.fail(HttpStatus.NOT_FOUND, 'TASK_NOT_FOUND', '任务不存在', {
          taskId,
        });
      }
      this.fail(
        HttpStatus.CONFLICT,
        'TASK_NOT_RUNNING',
        '任务已结束，无法继续',
        {
          taskId,
          status: r.task?.status,
        },
      );
    }
    return this.successResponse({ task: r.task }, '已继续');
  }

  /**
   * 任务能力清单 —— 生产者与消费者的契约。
   *
   * 前端据此知道「有哪些任务类型、占用哪个资源池、是否需要参数」，
   * 不用再维护一份写死的中文名映射。
   *
   * GET /api/v1/pubg/tasks/types
   */
  @Get('types')
  getTaskTypes(): Record<string, any> {
    return this.successResponse({
      types: this.taskRegistry.list(),
      scheduler: this.scheduler.snapshot(),
      globalPaused: this.scheduler.isGlobalPaused(),
    });
  }

  /**
   * 全局暂停 / 恢复所有任务。
   *
   * POST /api/v1/pubg/tasks/pause-all  { paused: true | false }
   */
  @Post('pause-all')
  @HttpCode(HttpStatus.OK)
  async pauseAll(
    @Body() body: { paused?: boolean },
  ): Promise<Record<string, any>> {
    const paused = body?.paused !== false;
    this.scheduler.setGlobalPaused(paused);
    return this.successResponse(
      { globalPaused: paused },
      paused ? '已全局暂停' : '已全局恢复',
    );
  }

  /**
   * 获取指定任务状态
   * GET /api/v1/pubg/tasks/:taskId
   */
  @Get(':taskId')
  async getTask(@Param('taskId') taskId: string): Promise<Record<string, any>> {
    const task = await this.taskService.getTask(taskId);

    if (!task) {
      this.fail(HttpStatus.NOT_FOUND, 'TASK_NOT_FOUND', '任务不存在', {
        taskId,
      });
    }

    // 阶段明细在进程内，跟任务一起返回：单任务轮询也能显示「解析 120/3917」
    const phase = this.taskService.getProgressDetail(taskId);

    // 队列统计：这类任务每个工作项一行（TaskItem），比内存里的 processed/total
    // 更可靠 —— 重启后依然准确，而且能看到 pending/failed 的分布。
    const queue = await this.taskRunner.stats(taskId).catch(() => null);

    return this.successResponse({
      task: {
        ...task,
        phase: phase?.phase,
        done: phase?.done ?? queue?.done,
        total: phase?.total ?? queue?.total,
        queue: queue && queue.total > 0 ? queue : undefined,
      },
    });
  }

  /**
   * 获取用户的任务列表
   * GET /api/v1/pubg/tasks/user/:userId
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
    });
  }

  /** 删除某个玩家的死亡笔记（共享的比赛与狙击数据保留） */
  @Delete('death-note/:nickname')
  async deleteDeathNote(@Param('nickname') nickname: string) {
    const user = await this.pubgUserService
      .getUserByNickname(nickname)
      .catch(() => null);
    if (!user) throw new HttpException('找不到该玩家', HttpStatus.NOT_FOUND);
    const result = await this.pubgDeathNoteService.deleteDeathNote(user.id);
    return this.successResponse({ ...result, nickname });
  }

  @Get('death-note/list')
  async getDeathNoteList(): Promise<Record<string, any>> {
    const deathNotes = await this.pubgDeathNoteService.getAllDeathNotes();
    // 统一列表字段名 items（原 data）
    return this.successResponse({
      items: deathNotes,
      total: deathNotes.length,
    });
  }

  // ============================================================
  // 本地数据同步
  // ============================================================

  /**
   * 创建本地比赛数据同步任务
   * 读取本地 game-data，同步 match、userMatch、killEvent 到数据库
   * POST /api/v1/pubg/tasks/sync-local-matches
   */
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
