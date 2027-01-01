// src/pubg/pubg-task.controller.ts
import {
  Controller,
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
import { loadCurrentNicknames } from '../user/nickname-history.util';
import { MatchService } from '../match/match.service';
import { SnipingService } from '../analysis/plugins/sniping/sniping.service';
import { DeathNoteGeneratorService } from '../death-note/generation/generation.service';
import { UserMatchService } from '../match/user-match.service';
import { TaskService } from '../task/task.service';
import { isTaskTrigger } from '../task/task.types';
import { listTaskMeta } from '../task/task.meta';
import { TaskRunner } from '../task/task-runner.service';
import { TaskScheduler } from '../task/task-scheduler.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { AdminAuthGuard } from '../common/admin-auth.guard';
import { successResponse } from '../common/api-response';
import { computeChanges } from '../user/info-history.util';

const nicknamesCache = new Map<string, { at: number; value: any }>();

/**
 * 任务**状态管理**：列表、详情、取消/暂停/恢复，以及单段查询。
 *
 * ⚠️ `@Get(':taskId')` 是单段通配，会匹配任何单段路径。
 * 同文件里 `list` / `active` / `types` / `overview` /
 * `suspects` / `local-matches` / `nicknames` 都排在它**前面**，
 * 靠源码顺序保证静态路由先命中 —— 调整顺序会让它们全部 404。
 */
@UseGuards(AdminAuthGuard)
@Controller('pubg/tasks')
export class TaskController {
  constructor(
    private readonly pubgMatchService: MatchService,
    private readonly pubgDeathNoteService: DeathNoteGeneratorService,
    private readonly userMatchService: UserMatchService,
    private readonly taskService: TaskService,

    private readonly scheduler: TaskScheduler,
    private readonly taskRunner: TaskRunner,
    private readonly logger: DualOutputLoggerService,
    private readonly sniping: SnipingService,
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

  @Get('local-matches')
  async localMatches(@Query('userId') userId?: string) {
    const uid = userId?.trim() || undefined;
    const rows = await this.pubgMatchService.getLocalMatchStats(uid);
    const sum = (k: string) =>
      rows.reduce((a: number, r: any) => a + Number(r[k] || 0), 0);
    return successResponse({
      items: rows,
      totalDates: rows.length,
      totalFiles: sum('matchFiles'),
      totalInDb: sum('inDb'),
      totalTelemetry: sum('telemetryFiles'),
      totalReplay: sum('replayFiles'),
      totalExcluded: sum('excluded'),
      totalBytes:
        sum('matchBytes') + sum('telemetryBytes') + sum('replayBytes'),
      // 异常日：入库数少于文件数（缺入库），或遥测/回放数少于比赛数（缺文件）。
      // 默认「剔除」的场次（非 BR 模式无回放等）不计入缺口。
      missingDb: rows.filter((r: any) => r.inDb < r.matchFiles).length,
      missingTelemetry: rows.filter(
        (r: any) => (r.telemetryFiles || 0) + (r.excluded || 0) < r.matchFiles,
      ).length,
      missingReplay: rows.filter(
        (r: any) => (r.replayFiles || 0) + (r.excluded || 0) < r.matchFiles,
      ).length,
      range: rows.length
        ? { from: rows[rows.length - 1].date, to: rows[0].date }
        : null,
    });
  }

  /** 某天本地比赛明细（数据页展开用） */

  @Get('nicknames')
  async nicknames(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('changedOnly') changedOnly?: string,
  ): Promise<Record<string, any>> {
    // PrismaService 的 model getter 已删（H7）：这里直接用 PrismaClient
    const prisma = (this.pubgMatchService as any).prisma.client;
    const p = Math.max(Number(page) || 1, 1);
    const l = Math.min(Number(limit) || 50, 200);
    const offset = (p - 1) * l;
    const kw = (search || '').trim();

    // 排除 AI 怪物（Monster.Zombie-1 / Monster.Bear-1 之类），
    // 它们也在遥测里被记进 nickname_history，但不是玩家。
    // 排除 AI 怪物（Monster.Zombie-1 / Monster.Bear-1 之类），
    // 它们也在遥测里被记进 nickname_history，但不是玩家。
    // 当前昵称在 users（一行一个账号）；AI 怪物不进 users，过滤保留作双保险
    const conditions: any[] = [{ pubgId: { not: { startsWith: 'Monster.' } } }];
    if (kw) {
      conditions.push({
        OR: [{ pubgId: { contains: kw } }, { nickname: { contains: kw } }],
      });
    }
    // 改过名的 = 历史快照里出现过 ≥2 个不同昵称。
    //
    // 用物化列 `users.nickname_changes`（由 NicknameService 维护）而不是
    // `COUNT(DISTINCT nickname)` 子查询：
    // 1) 那种子查询在 Prisma ORM 里表达不出来，而项目约定业务代码不写 raw SQL；
    // 2) 3 万个 id 塞进 `in` 还会撞 SQLite 参数上限（999）。
    if (changedOnly === 'true') {
      conditions.push({ nicknameChanges: { gt: 0 } });
    }
    const where = { AND: conditions };

    const cacheKey = `nicknames:${kw}:${changedOnly}:${p}:${l}`;
    const cached = nicknamesCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 60_000)
      return successResponse(cached.value);

    const t0 = Date.now();
    // 主查询直接走 users（一行一个账号）。
    //
    // 排序按 pubgId：翻页稳定、且走主键。
    let rows: Array<{
      pubgId: string;
      nickname: string;
      clanId: string | null;
      banType: string | null;
      shardId: string | null;
      profileUpdatedAt: Date | null;
    }>;
    let total: number;

    // 走 ORM（`changedOnly` 已翻译成 `nicknameChanges > 0` 条件，
    // 不需要把 id 列表塞进 in，也不需要 IN(子查询)）
    {
      const [prismaRows, prismaTotal] = await Promise.all([
        prisma.user.findMany({
          where,
          select: {
            pubgId: true,
            nickname: true,
            // 玩家侧档案（P4）：战队资料已拆到 clans 表，下面单独 join
            clanId: true,
            banType: true,
            shardId: true,
            profileUpdatedAt: true,
            nicknameChanges: true,
          },
          orderBy: { pubgId: 'asc' },
          skip: offset,
          take: l,
        }),
        prisma.user.count({ where }),
      ]);
      rows = prismaRows as typeof rows;
      total = prismaTotal;
    }
    // 昵称数 = 改名次数 + 1（每个账号必然有一条基线历史），直接读物化列，
    // 不再回查 user_info_history（原来还要 COUNT(DISTINCT nickname)）
    const countMap = new Map<string, number>(
      rows.map((r: any) => [r.pubgId, Number(r.nicknameChanges ?? 0) + 1]),
    );

    // 战队资料（P4 拆表）：只对当前页的 clanId 查一次
    const clanIds = [
      ...new Set(rows.map((r: any) => r.clanId).filter(Boolean)),
    ];
    const clanRows = clanIds.length
      ? await prisma.clan.findMany({
          // qs-allow: 当前页 clanId（≤50 条）
          where: { clanId: { in: clanIds } },
          select: {
            clanId: true,
            name: true,
            tag: true,
            level: true,
            memberCount: true,
          },
        })
      : [];
    const clanMap = new Map<string, any>(
      clanRows.map((c: any) => [c.clanId as string, c]),
    );

    const ids = rows.map((r: any) => r.pubgId);
    const checks = ids.length
      ? await prisma.playerCheckState.findMany({
          // qs-allow: 当前页 ids（≤50 条）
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
        lastCheckedAt: c?.lastCheckedAt ?? null,
        // 改名次数直接用物化列（与 countMap 同源，避免两处口径漂移）
        changeCount: Number((r as any).nicknameChanges ?? 0),
        // ---- 档案（官方接口顺带字段；NULL = 还没巡检到）----
        clanId: r.clanId ?? null,
        clanName: r.clanId ? (clanMap.get(r.clanId)?.name ?? null) : null,
        clanTag: r.clanId ? (clanMap.get(r.clanId)?.tag ?? null) : null,
        clanLevel: r.clanId ? (clanMap.get(r.clanId)?.level ?? null) : null,
        clanMemberCount: r.clanId
          ? (clanMap.get(r.clanId)?.memberCount ?? null)
          : null,
        banType: r.banType ?? null,
        shardId: r.shardId ?? null,
        profileUpdatedAt: r.profileUpdatedAt ?? null,
      };
    });
    const payload = {
      ...this.paged(items, p, l, total),
      /** 查询耗时，供页面显示性能，不属于分页语义 */
      ms,
    };
    nicknamesCache.set(cacheKey, { at: Date.now(), value: payload });
    if (nicknamesCache.size > 200) nicknamesCache.clear();
    return successResponse(payload);
  }

  /** 某个 id 的全部昵称（含当前） */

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
    // PrismaService 的 model getter 已删（H7）：这里直接用 PrismaClient
    const prisma = (this.pubgMatchService as any).prisma.client;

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

    return successResponse({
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

  @Get('suspects')
  async listSuspects(
    @Query('level') level?: string,
    @Query('page') page = '1',
    @Query('limit') limit = '50',
    /** 按死亡笔记用户过滤（昵称）。不传 = 跨 target 汇总 */
    @Query('target') target?: string,
    /** 关键词：嫌疑人昵称 / 账号 ID / 在盯谁（target 昵称），不区分大小写 */
    @Query('search') search?: string,
  ): Promise<Record<string, any>> {
    // PrismaService 的 model getter 已删（H7）：这里直接用 PrismaClient
    const prisma = (this.pubgMatchService as any).prisma.client;
    const p = Math.max(1, Number(page) || 1);
    const l = Math.min(200, Math.max(1, Number(limit) || 50));
    const requestedLevel = level && level !== 'all' ? level : null;
    if (
      requestedLevel &&
      !['alarm', 'watch', 'prelim'].includes(requestedLevel)
    ) {
      throw new HttpException(
        {
          success: false,
          error: 'BAD_LEVEL',
          code: 'BAD_LEVEL',
          message: 'level 只能是 alarm / watch / prelim / all',
        },
        HttpStatus.BAD_REQUEST,
      );
    }

    /**
     * 昵称解析不到时返回空列表 + `target: null`，让前端能显示「这个玩家还没
     * 分析过」，而不是把全库名单当成他的。
     */
    let targetId: number | null = null;
    if (target) {
      const t = await prisma.sniperTarget.findFirst({
        where: { nickname: target },
        select: { id: true },
      });
      if (!t) {
        return successResponse({
          items: [],
          page: p,
          pageSize: l,
          total: 0,
          totalPages: 0,
          totalAccounts: 0,
          totalPairs: 0,
          target: null,
        });
      }
      targetId = t.id;
    }

    /**
     * 一个狙击仔可能同时盯多个死亡笔记玩家：`sniper_suspects` 的唯一键是
     * `(targetId, suspectUserId)`，同一账号在不同 target 下会有多行。
     *
     * 管理端列表按 **账号** 展示：先取三个可疑档位的全部关系（量级几百~几千条），
     * 在内存里按 `suspectUserId` 合并 —— 档位取最严重（alarm > watch > prelim），
     * LLR 取最严重关系里的最高值，同场/击杀/远杀按关系合计，最近同场取最大。
     * `level` 过滤按账号的「最严重档位」分桶，保证同一个账号只在其中一个档位出现；
     * `targets[]` 仍保留每条关系的明细，供前端展示「在盯谁」与下钻切换。
     */
    const rows = await prisma.sniperSuspect.findMany({
      where: targetId
        ? { targetId, level: { in: ['alarm', 'watch', 'prelim'] } }
        : { level: { in: ['alarm', 'watch', 'prelim'] } },
      select: {
        id: true,
        targetId: true,
        suspectUserId: true,
        // 不选 nickname —— 那张表已经不存名字了，下面按 id 批量取当前名
        level: true,
        llr: true,
        matches: true,
        kills: true,
        farKills: true,
        lastSeenAt: true,
        target: { select: { nickname: true } },
      },
    });

    const rank: Record<string, number> = { alarm: 0, watch: 1, prelim: 2 };
    const groups = new Map<string, any[]>();
    for (const r of rows) {
      const arr = groups.get(r.suspectUserId);
      if (arr) arr.push(r);
      else groups.set(r.suspectUserId, [r]);
    }

    const ts = (d: any): number => (d ? new Date(d).getTime() : 0);
    const grouped = [...groups.entries()]
      .map(([suspectUserId, list]) => {
        const targets = list
          .map((r: any) => ({
            suspectId: r.id,
            targetId: r.targetId,
            targetNickname: r.target?.nickname ?? '',
            level: r.level,
            llr: Number(r.llr ?? 0),
            matches: r.matches ?? 0,
            kills: r.kills ?? 0,
            farKills: r.farKills ?? 0,
            lastSeenAt: r.lastSeenAt ?? null,
          }))
          .sort(
            (a: any, b: any) =>
              (rank[a.level] ?? 9) - (rank[b.level] ?? 9) ||
              b.llr - a.llr ||
              a.targetId - b.targetId,
          );
        const primary = targets[0];
        const lastSeenAt = targets.reduce(
          (max: any, t: any) =>
            ts(t.lastSeenAt) > ts(max) ? t.lastSeenAt : max,
          null,
        );
        return {
          suspectUserId,
          level: primary.level,
          llr: primary.llr,
          matches: targets.reduce(
            (n: number, t: any) => n + Number(t.matches ?? 0),
            0,
          ),
          kills: targets.reduce(
            (n: number, t: any) => n + Number(t.kills ?? 0),
            0,
          ),
          farKills: targets.reduce(
            (n: number, t: any) => n + Number(t.farKills ?? 0),
            0,
          ),
          lastSeenAt,
          targetCount: targets.length,
          targets,
          // 兼容旧字段（取最严重关系）
          id: primary.suspectId,
          targetId: primary.targetId,
          targetNickname: primary.targetNickname,
        };
      })
      .filter((g) => !requestedLevel || g.level === requestedLevel)
      .sort(
        (a, b) =>
          (rank[a.level] ?? 9) - (rank[b.level] ?? 9) ||
          b.llr - a.llr ||
          b.targetCount - a.targetCount ||
          a.suspectUserId.localeCompare(b.suspectUserId),
      );

    // 昵称不在 `sniper_suspects` 里了：按 suspectUserId 批量取当前名
    const nameMap = await loadCurrentNicknames(
      prisma,
      grouped.map((g) => g.suspectUserId),
    );
    // 关键词过滤：嫌疑人当前昵称 / 账号 ID / 在盯谁（target 昵称），不区分大小写
    const kw = (search || '').trim().toLowerCase();
    const items = grouped
      .map((g) => ({
        ...g,
        nickname: nameMap.get(g.suspectUserId) ?? '',
      }))
      .filter((g) => {
        if (!kw) return true;
        if (g.suspectUserId.toLowerCase().includes(kw)) return true;
        if (g.nickname.toLowerCase().includes(kw)) return true;
        return g.targets.some((tg: any) =>
          String(tg.targetNickname || '')
            .toLowerCase()
            .includes(kw),
        );
      });
    const total = items.length;
    const totalPairs = items.reduce((n, g) => n + g.targets.length, 0);

    return successResponse({
      items: items.slice((p - 1) * l, (p - 1) * l + l),
      page: p,
      pageSize: l,
      total,
      totalPages: Math.ceil(total / l),
      totalAccounts: total,
      totalPairs,
      target: target ?? null,
    });
  }

  /**
   * 单个嫌疑人（账号）详情 + 其盯的全部死亡笔记玩家 + 当前对象的逐场证据。
   *
   * `GET /pubg/tasks/suspects/account/:suspectUserId?targetId=1&limit=200`
   *
   * - 一个狙击仔可能同时盯多个死亡笔记玩家：`targets` 返回全部关系及各维度字段，
   *   以便切换查看；`summary` 给跨 target 汇总（合计口径见 `suspectAccountDetail`）；
   * - `targetId` 可选：指定返回哪个对象的逐场证据；不传取最严重档位（alarm→watch→prelim）
   *   里 LLR 最高的那条关系；
   * - `limit` 默认 200、上限 500（按最近 playedAt 倒序）。
   */
  @Get('suspects/account/:suspectUserId')
  async getSuspectDetail(
    @Param('suspectUserId') suspectUserId: string,
    @Query('targetId') targetId?: string,
    @Query('limit') limit = '200',
  ): Promise<Record<string, any>> {
    const tid =
      targetId !== undefined && targetId !== '' ? Number(targetId) : undefined;
    if (tid !== undefined && (!Number.isInteger(tid) || tid <= 0)) {
      throw new HttpException(
        {
          success: false,
          error: 'BAD_TARGET_ID',
          code: 'BAD_TARGET_ID',
          message: 'targetId 不合法',
        },
        HttpStatus.BAD_REQUEST,
      );
    }
    const res = await this.sniping.suspectAccountDetail(suspectUserId, {
      targetId: tid,
      evidenceLimit: Number(limit) || 200,
    });
    if (!res.ok) {
      const isTarget = res.reason === 'target';
      throw new HttpException(
        {
          success: false,
          error: isTarget ? 'TARGET_NOT_FOUND' : 'SUSPECT_NOT_FOUND',
          code: isTarget ? 'TARGET_NOT_FOUND' : 'SUSPECT_NOT_FOUND',
          message: isTarget
            ? '该嫌疑人没有针对该分析对象的记录'
            : '未找到该嫌疑人',
        },
        HttpStatus.NOT_FOUND,
      );
    }
    return successResponse(res.data);
  }

  @Get('list')
  async getAllTasks(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('status') status?: string,
    /** 逗号分隔的任务类型，如 `pipeline_analyze` 或 `death_note_generate,death_note_resume` */
    @Query('type') type?: string,
    /** 传 1 时连已归档的一起返回（默认只看未归档） */
    @Query('archived') archived?: string,
    /** 触发来源：manual / scheduled / auto / resume（all 或不传 = 全部） */
    @Query('trigger') trigger?: string,
    /** 定时配置 id（定时页点「最近一次执行」跳过来时筛这个配置的任务） */
    @Query('configId') configId?: string,
  ): Promise<Record<string, any>> {
    const pageNum = Math.max(Number(page) || 1, 1);
    // 夹紧上限：原来 limit 直接透传，?limit=99999 会把整张表拉出来。
    // nicknames 有 Math.min(...,200)、analysis/jobs 有 Math.min(...,100)，
    // 只有这里漏了。
    const pageSize = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const types = type
      ? type
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : undefined;
    const triggerFilter =
      trigger && trigger !== 'all' ? trigger.trim() : undefined;
    if (triggerFilter && !isTaskTrigger(triggerFilter)) {
      this.fail(
        HttpStatus.BAD_REQUEST,
        'BAD_TRIGGER',
        'trigger 只能是 manual / scheduled / auto / resume / all',
        { trigger },
      );
    }
    const result = await this.taskService.getAllTasks(
      pageNum,
      pageSize,
      types,
      status,
      true,
      archived === '1' || archived === 'true',
      triggerFilter,
      configId?.trim() || undefined,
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

    return successResponse({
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
    return successResponse({ items, count: items.length });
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
    return successResponse(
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
    return successResponse({ task: r.task }, '已暂停，当前这一项跑完后停止');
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
    return successResponse({ task: r.task }, '已继续');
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
    return successResponse({
      // 直接从 TASK_META 派生 —— 那是「有哪些任务类型」的唯一来源
      types: listTaskMeta(),
      scheduler: this.scheduler.snapshot(),
      globalPaused: this.scheduler.isGlobalPaused(),
    });
  }

  /**
   * 战队资料列表（数据 → 战队信息页）。
   *
   * `GET /api/v1/pubg/tasks/clans?page=1&limit=20&search=&filter=all|synced|pending|failed`
   *
   * 数据来自 `clans`（战队权威）；`players` 是「库里当前属于该战队的账号数」
   * （`users.clan_id` 分组），与官方 `memberCount`（战队总人数）不是一回事：
   * 官方是全战队人数，我们只统计自己库里的玩家。
   *
   * ⚠️ 路由必须排在 `@Get(':taskId')` 之前（`:taskId` 是单段通配）。
   */
  @Get('clans')
  async clans(
    @Query('page') page?: string,
    @Query('limit') limit?: string,
    @Query('search') search?: string,
    @Query('filter') filter?: string,
  ): Promise<Record<string, any>> {
    const prisma = (this.pubgMatchService as any).prisma.client;
    const p = Math.max(Number(page) || 1, 1);
    const l = Math.min(Math.max(Number(limit) || 20, 1), 200);
    const kw = (search || '').trim();

    const conditions: any[] = [];
    if (kw) {
      conditions.push({
        OR: [
          { clanId: { contains: kw } },
          { name: { contains: kw } },
          { tag: { contains: kw } },
        ],
      });
    }
    if (filter === 'synced') conditions.push({ lastCheckedAt: { not: null } });
    else if (filter === 'pending') conditions.push({ lastCheckedAt: null });
    else if (filter === 'failed') conditions.push({ failCount: { gt: 0 } });
    const where = conditions.length ? { AND: conditions } : {};

    // 战队表是按「玩家见过的战队」建的，量级 = 玩家数/战队平均人数（当前几十）。
    // 为了按「库内玩家数」排序，这里整表取回再内存分页；如果将来上万再加 SQL 排序。
    const [rows, all, synced, failed] = await Promise.all([
      prisma.clan.findMany({
        where,
        orderBy: [{ memberCount: 'desc' }, { clanId: 'asc' }],
      }),
      prisma.clan.count(),
      prisma.clan.count({
        where: { lastCheckedAt: { not: null }, failCount: 0 },
      }),
      prisma.clan.count({ where: { failCount: { gt: 0 } } }),
    ]);

    const ids = rows.map((r: any) => r.clanId);
    const playerCounts = ids.length
      ? await prisma.user.groupBy({
          by: ['clanId'],
          // qs-allow: 战队列表整表（量级几十~几千）
          where: { clanId: { in: ids } },
          _count: { _all: true },
        })
      : [];
    const countMap = new Map<string, number>(
      playerCounts.map((c: any) => [c.clanId, Number(c._count?._all ?? 0)]),
    );

    const items = rows
      .map((r: any) => ({
        clanId: r.clanId,
        name: r.name,
        tag: r.tag,
        level: r.level,
        memberCount: r.memberCount,
        shardId: r.shardId,
        players: countMap.get(r.clanId) ?? 0,
        lastCheckedAt: r.lastCheckedAt
          ? new Date(r.lastCheckedAt).toISOString()
          : null,
        nextCheckAt: r.nextCheckAt
          ? new Date(r.nextCheckAt).toISOString()
          : null,
        failCount: r.failCount,
        lastError: r.lastError,
      }))
      .sort(
        (a: any, b: any) =>
          b.players - a.players || a.clanId.localeCompare(b.clanId),
      );

    const total = items.length;
    const pageItems = items.slice((p - 1) * l, p * l);
    return successResponse({
      ...this.paged(pageItems, p, l, total),
      counts: { all, synced, pending: all - synced, failed },
    });
  }

  /**
   * 某个战队的资料变更历史（名称/tag/等级/人数）。
   *
   * `GET /api/v1/pubg/tasks/clans/:clanId/history?limit=20`
   *
   * 数据来自 `clan_info_history`（每次资料变化一行快照），没有变化就没有行 ——
   * 所以「空列表」= 从第一次查到至今资料没变过。
   */
  @Get('clans/:clanId/history')
  async clanHistory(
    @Param('clanId') clanId: string,
    @Query('limit') limit?: string,
  ): Promise<Record<string, any>> {
    const prisma = (this.pubgMatchService as any).prisma.client;
    const l = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const rows = await prisma.clanInfoHistory.findMany({
      where: { clanId },
      orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
      take: l,
    });
    // rows 是倒序（新→旧）；重算需要正序，结果再翻回来对齐
    const changes = computeChanges([...rows].reverse(), {
      kind: 'clan',
    }).reverse();
    return successResponse({
      clanId,
      items: rows.map((r: any, i: number) => ({
        name: r.name,
        tag: r.tag,
        level: r.level,
        memberCount: r.memberCount,
        changes: changes[i],
        observedAt: r.observedAt ? new Date(r.observedAt).toISOString() : null,
        source: r.source,
      })),
    });
  }

  /**
   * 某个战队在库里的玩家（数据页展开行）。
   *
   * `GET /api/v1/pubg/tasks/clans/:clanId/players`
   */
  @Get('clans/:clanId/players')
  async clanPlayers(
    @Param('clanId') clanId: string,
    @Query('limit') limit?: string,
  ): Promise<Record<string, any>> {
    const prisma = (this.pubgMatchService as any).prisma.client;
    const l = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const [rows, total] = await Promise.all([
      prisma.user.findMany({
        where: { clanId },
        select: {
          pubgId: true,
          nickname: true,
          shardId: true,
          banType: true,
          profileUpdatedAt: true,
        },
        orderBy: { nickname: 'asc' },
        take: l,
      }),
      prisma.user.count({ where: { clanId } }),
    ]);
    return successResponse({
      items: rows.map((r: any) => ({
        pubgId: r.pubgId,
        nickname: r.nickname,
        shardId: r.shardId,
        banType: r.banType,
        profileUpdatedAt: r.profileUpdatedAt
          ? new Date(r.profileUpdatedAt).toISOString()
          : null,
      })),
      total,
      limit: l,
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
    return successResponse(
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

    // 分组任务的子任务清单（普通任务返回空数组）
    const children =
      task.childCount > 0 ? await this.taskService.listChildren(taskId) : [];

    return successResponse({
      task: {
        ...task,
        phase: phase?.phase,
        done: phase?.done ?? queue?.done,
        total: phase?.total ?? queue?.total,
        queue: queue && queue.total > 0 ? queue : undefined,
        children,
      },
    });
  }

  /**
   * 获取用户的任务列表
   * GET /api/v1/pubg/tasks/user/:userId
   */
}
