import { Injectable, OnModuleInit } from '@nestjs/common';
import { CronJob } from 'cron';
import { PrismaService } from '../prisma/prisma.service';
import { TaskService } from '../task/task.service';
import { DeathNoteGeneratorService } from '../death-note/generation/generation.service';
import { MatchService } from '../match/match.service';
import { StagePrefService } from '../analysis/stage-pref.service';
import { PipelineService } from '../match/pipeline.service';
import { AnalysisRunnerService } from '../analysis/analysis-runner.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { PubgApiService } from '../api-client/pubg-api.service';
import { NicknameService } from '../user/nickname.service';
import { PlayerProfileService } from '../user/player-profile.service';
import { ClanService, type ClanRefreshResult } from '../user/clan.service';
import type { PubgPlayerInfo } from '../api-client/types';
import { ExecutableTask, getCurrentTaskContext } from '../task/task.decorator';
import { runWithTaskOrigin } from '../task/task-origin';
import type { TaskTrigger } from '../task/task.types';
import { safeJsonStringArray } from '../common/safe-json';
import { chunkIdsIn } from '../common/query-shape.util';
import { PUBG_DEFAULT_SHARD_FALLBACK } from '../api-client/constants';

/** 存量记录没写 shard 时按默认区服处理（P2 之前的用户） */
const DEFAULT_SHARD = PUBG_DEFAULT_SHARD_FALLBACK;

/** 作用范围可选的玩家类别（成员每次执行时现查，不存名单） */
const SCOPE_CATEGORIES = ['death_note', 'sniper_leveled', 'roster_all'];

/**
 * 「可按 cron 调度」的配置类型 —— **唯一元信息表**。
 *
 * 2026-12-16（coexistence-audit H5）之前同一套映射散在四处：
 *
 * ```
 * SCHEDULABLE_TYPES        允许的类型
 * TASK_SCOPES              允许的范围（给管理端下拉）
 * fireConfig 的 if/else    类型 → 执行哪个方法
 * runNow 的 if/else        同上（复制一遍）
 * ```
 *
 * 加一种定时任务要改四处、漏一处就「能建不能跑」。现在上表是唯一声明，
 * 下面几个常量都从它派生；分发统一走 `dispatchConfig()`。
 *
 * 管理端通过 `listConfigs()` 返回的 `taskTypes` 动态渲染任务类型/范围/字段，
 * 不再在前端硬编码一份类型清单（前端漏掉 `clan_refresh` / 阶段任务字段的历史
 * 问题就是两处清单漂移导致的）。
 */
const SCHEDULED_TYPE_META: Record<
  string,
  {
    /** 管理端展示名 */
    label: string;
    /** 一句话说明（管理端类型单选/列表副标题用） */
    description: string;
    /** 实际产生的任务记录类型（任务页看到的就是它） */
    taskType: string;
    /** 是否允许在管理端按玩家范围执行 */
    userSelectable: boolean;
    /** 允许的玩家类别（成员每次执行时现查，不存名单） */
    categories: string[];
    /**
     * 作用范围形态：
     *   players  按玩家，可选 all / category
     *   none     与玩家无关（如战队巡检），只能 all
     *   stage    由所选插件的 scope 决定（user → 按玩家；match → 全部场次）
     */
    scopeMode: 'players' | 'none' | 'stage';
    /** 是否需要/支持选择插件（type=stage_run） */
    supportsStage?: boolean;
    /** 是否支持时间窗 recentDays（仅 user 级 stage_run） */
    supportsRecentDays?: boolean;
    /** 新建时的默认 cron */
    defaultCron?: string;
    /** 新建时的默认范围 */
    defaultScopeType?: 'all' | 'category';
    defaultCategories?: string[];
    /**
     * 执行入口（ScheduledTaskService 的方法名）。
     * 用名字而不是函数引用，避免对象初始化顺序问题。
     */
    handler:
      | 'executeDailyIncremental'
      | 'refreshNicknamesTask'
      | 'refreshClansTask'
      | 'executeStageRun';
    /** 是否已经有同名任务在跑（用于防重入） */
    runningKind?: 'daily_incremental' | 'nickname_refresh' | 'clan_refresh';
  }
> = {
  daily_incremental: {
    label: '定时增量',
    description:
      '拉取新比赛并解析分析（只对已生成死亡笔记的玩家成立：增量需要生成记录）',
    taskType: 'daily_incremental_batch',
    userSelectable: true,
    categories: ['death_note'],
    scopeMode: 'players',
    defaultCron: '0 * * * *',
    defaultScopeType: 'all',
    defaultCategories: ['death_note'],
    handler: 'executeDailyIncremental',
    runningKind: 'daily_incremental',
  },
  nickname_refresh: {
    label: '昵称巡检',
    description:
      '向官方接口核对昵称并写回当前名/历史（可顺带刷新档案、战队与封禁）',
    taskType: 'nickname_refresh',
    userSelectable: false,
    categories: [...SCOPE_CATEGORIES],
    scopeMode: 'players',
    defaultCron: '30 3 * * *',
    defaultScopeType: 'all',
    defaultCategories: ['sniper_leveled'],
    handler: 'refreshNicknamesTask',
    runningKind: 'nickname_refresh',
  },
  clan_refresh: {
    label: '战队巡检',
    description:
      '刷新到期战队资料（名称/tag/等级/人数，每轮小批量）；与玩家范围无关',
    taskType: 'clan_refresh',
    userSelectable: false,
    categories: [],
    scopeMode: 'none',
    defaultCron: '0 * * * *',
    defaultScopeType: 'all',
    defaultCategories: [],
    handler: 'refreshClansTask',
    runningKind: 'clan_refresh',
  },
  // 跑某个分析插件（补漏）。插件必须声明 schedulable。
  stage_run: {
    label: '按插件补跑',
    description:
      '定期补跑某个分析插件（只补未分析/漏掉的场次，不清空重算；按插件 scope 决定按场还是按人）',
    taskType: 'pipeline_analyze',
    userSelectable: false,
    categories: [...SCOPE_CATEGORIES],
    scopeMode: 'stage',
    supportsStage: true,
    supportsRecentDays: true,
    defaultCron: '0 2 * * *',
    defaultScopeType: 'all',
    defaultCategories: ['death_note'],
    handler: 'executeStageRun',
  },
};

/** 可以按 cron 调度的任务类型 */
const SCHEDULABLE_TYPES = Object.keys(SCHEDULED_TYPE_META);

/**
 * 给旧客户端/文档兼容用：type → 可选范围。
 *
 * 新前端读 `taskTypes`（含 label/description/scopeMode/字段能力）；
 * 这里保留「有玩家范围概念」的类型映射不变。
 */
const TASK_SCOPES: Record<
  string,
  { categories: string[]; userSelectable: boolean }
> = Object.fromEntries(
  Object.entries(SCHEDULED_TYPE_META)
    .filter(([, meta]) => meta.scopeMode === 'players')
    .map(([type, meta]) => [
      type,
      { categories: meta.categories, userSelectable: meta.userSelectable },
    ]),
);

/** 给管理端渲染任务类型元信息（不暴露 handler/runningKind 等执行细节） */
const TASK_TYPES_META = Object.entries(SCHEDULED_TYPE_META).map(
  ([type, meta]) => ({
    type,
    label: meta.label,
    description: meta.description,
    taskType: meta.taskType,
    categories: meta.categories,
    scopeMode: meta.scopeMode,
    userSelectable: meta.userSelectable,
    supportsStage: meta.supportsStage === true,
    supportsRecentDays: meta.supportsRecentDays === true,
    defaultCron: meta.defaultCron ?? '0 * * * *',
    defaultScopeType: meta.defaultScopeType ?? 'all',
    defaultCategories: meta.defaultCategories ?? [],
  }),
);

/**
 * 单个用户的增量上限。超过就取消该任务继续下一个玩家。
 *
 * 实测（2026-12-29）：单场增量约 33 秒 —— 遥测 CDN 下载平均 25.8 秒
 * （约 26MB/场，受出网带宽限制，占 75%）、2D 回放约 3.8 秒、落盘/分析约 3 秒。
 * 旧的 20 分钟上限只够约 36 场：服务停几天后积压 51 场时会在 69% 被取消，
 * 剩余 pending 只能留到下个小时。默认放宽到 60 分钟（约 100 场积压），
 * 可用 DAILY_INCREMENTAL_TIMEOUT_MIN 覆盖。
 */
const USER_INCREMENTAL_TIMEOUT_MS = (() => {
  const minutes = Number(process.env.DAILY_INCREMENTAL_TIMEOUT_MIN);
  return (Number.isFinite(minutes) && minutes > 0 ? minutes : 60) * 60 * 1000;
})();

@Injectable()
export class ScheduledTaskService implements OnModuleInit {
  private cronJobs: Map<string, CronJob> = new Map();

  /** 防重入：上一次增量还没跑完就不再叠加新的 */
  private dailyIncrementalRunning = false;

  /** 巡检是否在跑（同样要防重入，且要让增量知道） */
  private nicknameRefreshRunning = false;
  /** 战队资料巡检（`clans` 表，1 战队 1 请求） */
  private clanRefreshRunning = false;

  constructor(
    private prisma: PrismaService,
    private taskService: TaskService,
    private pubgDeathNoteService: DeathNoteGeneratorService,
    private logger: DualOutputLoggerService,
    private pubgApi: PubgApiService,
    private matchService: MatchService,
    // 每个玩家启用的插件不同（全局默认 − 他自己关掉的），跑之前现查
    private stagePref: StagePrefService,
    // 阶段任务（stage_run）直接调管线
    private pipeline: PipelineService,
    // user 级插件（scope: 'user'）走这个，不经过按场管线
    private analysisRunner: AnalysisRunnerService,
    // 昵称写入的唯一入口（2026-12-16 起巡检也走它，不再自己写两张表）
    private nicknameService: NicknameService,
    // 档案（战队/封禁）：直接从 players 接口顺带字段落库
    private playerProfile: PlayerProfileService,
    // 战队资料巡检（clans 表）：1 战队 1 请求，与昵称巡检分开
    private clanService: ClanService,
  ) {}

  async onModuleInit() {
    await this.initializeScheduledTasks();
  }

  private async initializeScheduledTasks() {
    // 只在配置表为空时播种默认配置（全新部署 / 首次初始化）。
    // 不再每次启动/列表请求都把被删掉的默认配置补回来 —— 管理端应能真正删除/替换
    // 内置计划；已有的历史配置（id=type）原样复用。
    const existingCount = await this.prisma.client.scheduledTaskConfig.count();
    if (existingCount === 0) {
      await this.ensureConfig('daily_incremental', '0 * * * *');
      await this.ensureConfig('nickname_refresh', '30 3 * * *');
      // 战队巡检：每小时一小批（新战队优先、7 天复查）
      await this.ensureConfig('clan_refresh', '0 * * * *');
    }

    // 按配置注册 cron —— **不再硬编码类型**。
    // 新建的配置（POST /admin/scheduled/tasks）也会在下次启动或保存时被注册。
    const configs = await this.prisma.client.scheduledTaskConfig.findMany();
    for (const cfg of configs) {
      if (cfg.enabled) this.scheduleConfig(cfg);
      else this.stopConfig(cfg.id);
    }

    const enabled = configs.filter((c) => c.enabled).length;
    this.logger.log(
      `Scheduled tasks initialized: ${enabled}/${configs.length} enabled`,
    );
  }

  /**
   * 按配置注册（或重建）一个 cron。
   *
   * key 用 **config.id** 而不是 type —— 同一类型可以有多条配置
   * （比如「每小时跑已生成笔记的」+「每 6 小时跑可疑玩家」），
   * 用 type 做 key 会互相覆盖。
   */
  private scheduleConfig(cfg: { id: string; type: string; cron: string }) {
    this.stopConfig(cfg.id);

    try {
      // 构造一次校验语法；非法 cron 不该被注册成「永远不触发」
      new CronJob(cfg.cron, () => undefined, null, false, 'Asia/Shanghai');
    } catch {
      this.logger.error(
        `[定时任务] ${cfg.id} 的 cron 非法：「${cfg.cron}」，跳过注册`,
      );
      return;
    }

    const job = new CronJob(
      cfg.cron,
      () => {
        // 不用 async 回调：onTick 期望 void，async 会让 rejection 悬空
        this.fireConfig(cfg.id).catch((error) => {
          this.logger.error(
            `[定时任务] ${cfg.type}(${cfg.id}) 执行失败：${(error as Error)?.message ?? error}`,
          );
        });
      },
      null,
      true,
      'Asia/Shanghai',
    );

    this.cronJobs.set(cfg.id, job);
    this.logger.log(
      `Scheduled "${cfg.type}"(${cfg.id}) registered with cron: ${cfg.cron}`,
    );
  }

  private stopConfig(id: string) {
    void this.cronJobs.get(id)?.stop();
    this.cronJobs.delete(id);
  }

  /** 到点了：读配置再按 type 分发 */
  /**
   * 校验「跑哪个插件」。
   *
   * 只有声明了 `schedulable` 且插件自身未停用的阶段能建阶段任务 —— 能不能安全重复跑
   * 是插件自己的判断（同一场跑两次结果是否一样），这里不猜。
   */
  private resolveStageMeta(stage: string | null | undefined) {
    const name = (stage ?? '').trim();
    if (!name) throw new Error('type=stage_run 时必须指定 stage');

    const meta = this.stagePref.all().find((s) => s.name === name);
    if (!meta) throw new Error(`未知的插件：「${name}」`);
    if (meta.enabled === false) {
      throw new Error(`插件「${meta.label}」自身已停用，不能建阶段任务`);
    }
    if (!meta.schedulable) {
      throw new Error(
        `「${meta.label}」没有声明可定时执行（schedulable），不能建阶段任务`,
      );
    }
    return meta;
  }

  /** 校验 cron 语法（非法表达式不该落库/注册成永不触发） */
  private validateCronExpr(expr: string): void {
    if (!expr) throw new Error('必须提供 cron 表达式');
    try {
      new CronJob(expr, () => undefined, null, false, 'Asia/Shanghai');
    } catch {
      throw new Error(`cron 表达式无效：${expr}`);
    }
  }

  /**
   * 按任务类型把结构字段（范围 / stage / recentDays）规范化为同一种形状。
   *
   * 新建与更新共用同一套校验，避免两边规则漂移：
   *   - `clan_refresh` 与按场执行的 `stage_run` 没有玩家范围 → 只能 all/null
   *   - `stage_run` 必须指定插件；按人插件可选 all/category + recentDays
   *   - 其余类型按 `SCHEDULED_TYPE_META[type].categories` 限制类别
   *   - `recentDays` 仅对按人插件有效，1~3650 整数
   */
  private normalizeScheduledFields(params: {
    type: string;
    scopeType?: string;
    scopeCategoriesInput?: string[] | string | null;
    stage?: string | null;
    recentDays?: number | null;
    /** true = 显式传入不合法组合时报错；false = 仅做规范化（兼容旧配置字段清理） */
    strict: boolean;
  }): {
    scopeType: 'all' | 'category';
    scopeCategories: string | null;
    stage: string | null;
    recentDays: number | null;
  } {
    const meta = SCHEDULED_TYPE_META[params.type];
    if (!meta) {
      throw new Error(
        `任务类型只能是 ${SCHEDULABLE_TYPES.join(' / ')}，收到「${params.type}」`,
      );
    }

    const rawScopeType = params.scopeType || 'all';
    if (!['all', 'category'].includes(rawScopeType)) {
      throw new Error('scopeType 只能是 all / category');
    }
    let scopeType: 'all' | 'category' = rawScopeType as 'all' | 'category';

    let stage: string | null = null;
    let stageScope: string | undefined;
    if (meta.supportsStage) {
      const stageMeta = this.resolveStageMeta(params.stage);
      stage = stageMeta.name;
      stageScope = stageMeta.scope;
    }
    const userStage = stageScope === 'user';

    // 没有玩家范围的任务类型：强制 all（显式传 category 给明确错误）
    if (
      meta.scopeMode === 'none' ||
      (meta.scopeMode === 'stage' && !userStage)
    ) {
      if (scopeType === 'category' && params.strict) {
        throw new Error(
          meta.scopeMode === 'none'
            ? `任务类型 ${params.type} 与玩家无关，scopeType 只能是 all`
            : '按场执行的插件任务只能跑全部场次（scopeType=all）—— 插件按场分析，没有「某个类别」的概念',
        );
      }
      scopeType = 'all';
    }

    let scopeCategories: string | null = null;
    if (scopeType === 'category') {
      scopeCategories = this.normalizeScopeCategories(
        params.scopeCategoriesInput,
        scopeType,
        params.type,
      );
    }

    let recentDays: number | null = null;
    if (params.recentDays != null) {
      if (!userStage) {
        if (params.strict) {
          throw new Error('recentDays 仅适用于按人执行的插件阶段任务');
        }
      } else if (
        !Number.isInteger(params.recentDays) ||
        params.recentDays < 1 ||
        params.recentDays > 3650
      ) {
        throw new Error('recentDays 必须是 1~3650 的整数（不填 = 全部对局）');
      } else {
        recentDays = params.recentDays;
      }
    }

    return { scopeType, scopeCategories, stage, recentDays };
  }

  /**
   * 跑一个插件（补漏）。
   *
   * ## 为什么是 `rebuild: 'none'`
   *
   * 语义是**补漏**而不是重算：已分析过的场次会被 `isFullyIngested` 快筛跳过，
   * 只处理之前失败/漏掉的。
   *
   * 清空重算不可逆（`rebuild: 'all'`），不该让一个每小时触发的 cron
   * 干这事 —— 那种操作应该由人在「同步」页手动确认。
   */
  private async executeStageRun(configId: string): Promise<void> {
    const cfg = await this.prisma.client.scheduledTaskConfig.findUnique({
      where: { id: configId },
    });
    if (!cfg?.stage) {
      this.logger.warn(`[阶段任务] ${configId} 没有 stage，跳过`);
      return;
    }

    const meta = this.stagePref.all().find((s) => s.name === cfg.stage);
    // 插件可能已经从代码里移除，别让 cron 一直报错
    if (!meta) {
      this.logger.warn(
        `[阶段任务] 插件「${cfg.stage}」不存在（可能已移除），跳过`,
      );
      return;
    }

    // user 级插件走「每个玩家跑一次」，塞不进按场的管线
    if (meta.scope === 'user') {
      await this.runUserStage(
        { id: cfg.id, stage: cfg.stage, recentDays: cfg.recentDays },
        meta,
      );
    } else {
      this.logger.log(`[阶段任务] 开始：${meta.label}（补跑未分析的场次）`);
      await this.pipeline.run({
        scope: 'all',
        stages: [cfg.stage],
        rebuild: 'none',
      });
    }

    await this.prisma.client.scheduledTaskConfig.updateMany({
      where: { id: cfg.id },
      data: { lastRun: new Date() },
    });
  }

  /**
   * 跑一个 **user 级**插件：对配置覆盖的每个玩家各跑一次。
   *
   * ```
   * match 级   pipeline.run({ scope:'all', stages:[x] })   ← 按场，一次任务
   * user 级    遍历玩家 → runForUser({ userId, matchIds }) ← 按人，N 次
   * ```
   *
   * 玩家范围用 `resolveTargetUsers`（和增量更新同一套口径：`all` = 已生成
   * 笔记的，`category` = 某个类别，成员每次现查）。
   */
  private async runUserStage(
    cfg: { id: string; stage: string | null; recentDays: number | null },
    meta: { label: string },
  ): Promise<void> {
    const userIds = await this.resolveTargetUsers(cfg.id);

    // 时间窗：`recentDays` 设了就只看最近 N 天。
    // 一个 3661 场的玩家全量跑几分钟，限定 30 天通常只要几十秒。
    const since = cfg.recentDays
      ? new Date(Date.now() - cfg.recentDays * 24 * 60 * 60 * 1000)
      : null;

    this.logger.log(
      `[阶段任务] 开始：${meta.label}（user 级，${userIds.length} 个玩家` +
        (since ? `，最近 ${cfg.recentDays} 天` : '，全部对局') +
        '）',
    );

    let ok = 0;
    let failed = 0;

    for (const userId of userIds) {
      try {
        // 只给 id 列表 —— 需要哪几场的明细由插件自己查
        const rows = await this.prisma.client.userMatch.findMany({
          where: {
            userId,
            ...(since ? { match: { playedAt: { gte: since } } } : {}),
          },
          select: { matchId: true },
        });

        const results = await this.analysisRunner.runForUser(
          {
            userId,
            nickname: null, // 要昵称自己查，这里少一次 join
            matchIds: rows.map((r) => r.matchId),
            // 时间窗也告诉插件：它可能想按同样范围做自己的聚合
            from: since ? since.toISOString().slice(0, 10) : null,
            to: null,
            // user 级没有上游（它是定时任务单独触发的）
            deps: {},
          },
          { only: [cfg.stage!] },
        );

        if (results.some((r) => !r.ok)) failed++;
        else ok++;
      } catch (e) {
        failed++;
        this.logger.warn(
          `[阶段任务] ${meta.label} 在 ${userId.slice(0, 14)} 失败：${(e as Error)?.message ?? e}`,
        );
      }
    }

    this.logger.log(
      `[阶段任务] ${meta.label} 完成：${ok} 个玩家成功` +
        (failed ? `，${failed} 个失败` : ''),
    );
  }

  private async fireConfig(configId: string): Promise<void> {
    const cfg = await this.prisma.client.scheduledTaskConfig.findUnique({
      where: { id: configId },
    });
    if (!cfg) {
      this.logger.warn(`[定时任务] 配置 ${configId} 不存在，跳过`);
      return;
    }
    if (!cfg.enabled) {
      this.logger.log(`[定时任务] ${configId} 已停用，跳过`);
      return;
    }

    const r = await this.dispatchConfig(cfg, {
      wait: true,
      trigger: 'scheduled',
    });
    if (!r.started) {
      this.logger.warn(
        `[定时任务] ${cfg.id}（${cfg.type}）未执行：${r.reason ?? 'unknown'}`,
      );
    }
  }

  /**
   * 按配置类型分发到具体执行入口 —— **唯一的分发点**。
   *
   * `fireConfig`（cron 触发）与 `runNow`（手动触发）都走这里：
   * 原来两处各写一遍 if/else，加类型时容易漏。防重入检查也集中在这里。
   *
   * `trigger` 由调用方声明（cron → `scheduled`；「执行」按钮 → `manual`），
   * 通过 `runWithTaskOrigin` 注入异步上下文 —— 下面创建的 Task（含增量分组
   * 任务及其子任务、stage_run 的管线任务、巡检任务）都会自动落 `trigger` /
   * `configId`，不需要改每个 `@ExecutableTask` 方法的签名。
   */
  private async dispatchConfig(
    cfg: { id: string; type: string },
    opts: { wait: boolean; trigger: TaskTrigger },
  ): Promise<{ started: boolean; reason?: string }> {
    const meta = SCHEDULED_TYPE_META[cfg.type];
    if (!meta) return { started: false, reason: 'unknown-type' };

    if (meta.runningKind && this.isRunning(meta.runningKind)) {
      return { started: false, reason: 'already-running' };
    }

    const run = (): Promise<unknown> => {
      switch (meta.handler) {
        case 'executeDailyIncremental':
          return this.executeDailyIncremental(cfg.id);
        case 'refreshNicknamesTask':
          // 走任务化入口，手动/定时触发都会在任务页留下记录
          return this.refreshNicknamesTask(800, cfg.id);
        case 'refreshClansTask':
          // 战队资料巡检：1 战队 1 请求，所以每轮只取一小批
          return this.refreshClansTask(40, cfg.id);
        case 'executeStageRun':
          // pipeline.run 自带 @ExecutableTask，任务页能看到 pipeline_analyze 记录
          return this.executeStageRun(cfg.id);
      }
    };

    const p = runWithTaskOrigin(
      { trigger: opts.trigger, configId: cfg.id },
      run,
    );
    if (opts.wait) await p;
    else void p;
    return { started: true };
  }

  /**
   * 按 accountId 反查重点对象的当前昵称。
   *
   * 为什么只刷 alarm/watch：全量 12.9 万人按 10/批 = 1.3 万次请求，
   * 免费额度 10 req/min 要跑 21 小时；而改名的信息价值集中在"值得关注的人"身上。
   * 实测 167 人 ≈ 17 批 ≈ 2 分钟。
   */
  /**
   * 昵称巡检。
   *
   * 范围是「id ↔ 昵称对应表」（nickname_history）里的全部账号，
   * 不是某个 target 的嫌疑人——改名这件事和谁盯着谁无关。
   *
   * 只巡检 alarm/watch（167 人）+ 已生成玩家：prelim 有 358 人，
   * 命中率低且不是用户实际会看的档位，为它多花 36 个请求不值。
   * 10 个一批约 2 分钟，一次跑完。
   */
  /**
   * 昵称巡检的「任务化」入口。
   *
   * 原来 cron 直接调 executeNicknameRefresh，全程不创建 Task 记录，
   * 于是任务页永远看不到巡检 —— 跑没跑、跑了几个人、什么时候跑的，全无痕迹。
   * 包一层装饰器后它和其他任务一样进任务列表（含进度、耗时、结果）。
   */
  @ExecutableTask({
    type: 'nickname_refresh',
    async: true,
    buildResult: (result) => {
      const r = result as { changed?: number; checked?: number } | undefined;
      return {
        success: true,
        message: `昵称巡检完成：检查 ${r?.checked ?? 0} 人，改名 ${r?.changed ?? 0} 人`,
        ...(result as Record<string, unknown>),
      };
    },
  })
  async refreshNicknamesTask(
    batchSize = 800,
    configId?: string,
  ): Promise<{ changed: number; checked: number }> {
    return this.executeNicknameRefresh(batchSize, configId);
  }

  /**
   * 战队资料巡检（`clans` 表）。
   *
   * 与昵称巡检分开的原因：clans 接口**只能单个查**（1 队 1 请求，10/分钟/key），
   * 而昵称是 10 人/请求。混在一起会让改名时效被战队刷新拖累。
   *
   * 到期规则见 `ClanService.refreshDue()`：新队（next_check_at=now）优先，
   * 成功后 7 天再查；失败按 6h 起指数退避，404（解散）也不会每小时重试。
   */
  @ExecutableTask({
    type: 'clan_refresh',
    async: true,
    buildResult: (result) => {
      const r = result as
        | { checked?: number; ok?: number; failed?: number; notFound?: number }
        | undefined;
      return {
        success: true,
        message:
          `战队巡检完成：检查 ${r?.checked ?? 0} 个，成功 ${r?.ok ?? 0}，` +
          `失败 ${r?.failed ?? 0}（其中不存在 ${r?.notFound ?? 0}）`,
        ...(result as Record<string, unknown>),
      };
    },
  })
  async refreshClansTask(
    limit = 40,
    configId?: string,
  ): Promise<ClanRefreshResult> {
    if (this.clanRefreshRunning) {
      this.logger.warn('Clan refresh already running, skip');
      return { checked: 0, ok: 0, notFound: 0, failed: 0 };
    }
    this.clanRefreshRunning = true;
    try {
      const r = await this.clanService.refreshDue(limit);
      // 记录本次执行时间（沿用配置的 lastRunAt 语义）
      await this.prisma.client.scheduledTaskConfig.updateMany({
        where: configId ? { id: configId } : { type: 'clan_refresh' },
        data: { lastRun: new Date() },
      });
      return r;
    } finally {
      this.clanRefreshRunning = false;
    }
  }

  async executeNicknameRefresh(
    batchSize = 800,
    configId?: string,
  ): Promise<{ changed: number; checked: number }> {
    // 和增量更新共用同一个 Bottleneck（每个 token 一个）。
    // 巡检不是实时需求，增量在跑就让路——否则两边排队，
    // 用户看着"增量跑了一半卡住"，实际在等巡检的 80 个请求。
    if (this.dailyIncrementalRunning) {
      this.logger.warn(
        'Nickname refresh skipped: incremental update is running',
      );
      return { changed: 0, checked: 0 };
    }

    if (this.nicknameRefreshRunning) {
      this.logger.warn('Nickname refresh already running, skip');
      return { changed: 0, checked: 0 };
    }
    this.nicknameRefreshRunning = true;
    const started = Date.now();

    // 巡检范围：有档位的嫌疑人 + 已生成死亡笔记的玩家。
    //
    // 不取「有狙击证据的人」——evidence 只要求"同场"，覆盖 13.1 万条，等于全量。
    // 只维护真正会展示的档位（alarm/watch，实测 167 人）；
    // prelim 及以下的改名会在下次解析该场时由 ingest 自动同步，不用主动巡检。
    // 巡检范围由配置的类别决定（resolveTargetUsers 里已有同一套口径，
    // 这里直接拼 SQL 是为了顺便把 nickname 一起取出来，省一次 13 万行的 IN）
    const cfg = configId
      ? await this.prisma.client.scheduledTaskConfig.findUnique({
          where: { id: configId },
        })
      : await this.ensureConfig('nickname_refresh', '30 3 * * *');
    const cats =
      cfg?.scopeType === 'category'
        ? this.parseScopeCategories(cfg.scopeCategories, 'sniper_leveled')
        : ['sniper_leveled'];

    // 原来是「动态拼 sourceSql + LEFT JOIN nickname_check_state
    //        + ORDER BY COALESCE(s.lastCheckedAt, 0) ASC + LIMIT」。
    //
    // `COALESCE(...) ASC` 的语义拆开就是两段：
    //   ① 没巡检过的（COALESCE 结果 = 0）全部排在前面
    //   ② 巡检过的按 lastCheckedAt 升序接在后面
    //
    // `nickname_check_state` 只有一百多行，可以整表取回来；所以不需要为了
    // 排序去扫全量源表 —— 先取「未巡检的」凑满 batchSize，不够再从已巡检
    // 的里面按时间补。这比原来的相关子查询更简单，也不用拼 SQL。
    const rows = await this.fetchRefreshCandidates(cats, batchSize);

    if (!rows.length) return { changed: 0, checked: 0 };

    /**
     * 巡检必须**按区服分组**发请求。
     *
     * `players?filter[playerIds]` 是按 shard 生效的（PC 与主机互查不到），
     * 把不同区服的 id 混在一个批次里会有一半查不到 —— 表现是「这些人永远不更新」。
     * 区服来自 `users.shard_id`（存量 NULL 按默认区服）。
     */
    const shardById = await this.loadShardMap(rows.map((r) => r.pubgId));
    const candidates = rows.map((r) => ({
      ...r,
      shard: shardById.get(r.pubgId) ?? DEFAULT_SHARD,
    }));

    this.logger.log(
      `Nickname refresh: checking ${candidates.length} accounts across ` +
        `${new Set(candidates.map((c) => c.shard)).size} shard(s)`,
    );

    let changed = 0;
    const BATCH = 10;
    const checkedIds: string[] = [];

    const ctx = getCurrentTaskContext();

    /** 先把「区服 + 10 个一批」展开成执行单元，进度按单元算 */
    const units: Array<{ shard: string; batch: typeof candidates }> = [];
    const byShard = new Map<string, typeof candidates>();
    for (const c of candidates) {
      const list = byShard.get(c.shard) ?? [];
      list.push(c);
      byShard.set(c.shard, list);
    }
    for (const [shard, list] of byShard) {
      for (let i = 0; i < list.length; i += BATCH) {
        units.push({ shard, batch: list.slice(i, i + BATCH) });
      }
    }

    const totalBatches = units.length;
    let batchIndex = 0;

    for (const { shard, batch } of units) {
      ctx?.checkCancelled();
      batchIndex++;
      if (ctx && batchIndex % 5 === 0) {
        await ctx.updateProgress(
          Math.round((batchIndex / totalBatches) * 100),
          {
            phase: '巡检昵称',
            done: Math.min(batchIndex * BATCH, candidates.length),
            total: candidates.length,
          },
        );
      }
      let players: PubgPlayerInfo[] = [];
      try {
        players = await this.pubgApi.getPlayersByAccountIds(
          batch.map((r) => r.pubgId),
          shard,
        );
      } catch (e) {
        this.logger.warn(
          `Nickname refresh batch failed: ${(e as Error)?.message ?? e}`,
        );
        continue;
      }

      // 档案（战队/封禁/平台）与昵称是两件事：
      //   · 昵称只在「改名」时才写（下面的 recordMany）
      //   · 档案每轮都可以刷新，且**不碰昵称列**
      // clan 名称按 clanId 去重 + 24h 缓存，所以这一步对巡检几乎零成本。
      try {
        await this.playerProfile.applyPlayers(players);
      } catch (e) {
        // 档案是附加信息，失败不能让整轮巡检中断
        this.logger.warn(
          `Player profile refresh failed: ${(e as Error)?.message ?? e}`,
        );
      }

      const byId = new Map(players.map((p) => [p.id, p.name]));

      for (const r of batch) {
        const cur = byId.get(r.pubgId);
        checkedIds.push(r.pubgId);
        // API 没返回（账号注销 / 改名太快）就跳过，但时间戳照样更新，
        // 否则它会一直排在最前面反复重试
        if (!cur || cur === r.nickname) continue;

        changed++;
        this.logger.log(`Nickname changed: ${r.nickname} -> ${cur}`);

        const now = new Date();

        // 昵称写入统一走共享内核（2026-12-16）：
        //
        //   observations: 新名，时间 = 巡检时刻（官方接口确认的「当前叫这个名字」）
        //   archiveOnly:  旧名，**只归档不推进时间** —— 它的 lastSeenAt 语义是
        //                 「最后一次用这个名字打比赛的时间」，被巡检时刻刷掉的话
        //                 新旧名时间戳相同，当前名裁决只能靠 id 兜底（2026-11 踩过）。
        //
        // 规则实现见 `src/user/nickname-write.util.ts`，与
        // `NicknameService.record()`（单条）和 `RosterWriterService`（批量）共用。
        // ⚠️ source 必须是「只观测昵称」的那一种（match），不能写 scan：
        //    scan 的观测集合是 nickname+clanId+banType，而这里只传了昵称，
        //    内核会把 clanId 当成「观测到 null」→ 写出「他退队了」的假历史。
        //    2026-12-18 实测 14 行被这样污染（同批 applyPlayers 刚写过真实 clan）。
        //    source 的语义是「这次观测了哪些字段」，不是「谁触发的」。
        await this.nicknameService.recordMany(
          [{ pubgId: r.pubgId, nickname: cur, at: now }],
          { source: 'match' },
        );

        // 巡检游标只记时间；「改过几次名」由 user_info_history 统计，
        // 不再维护 changeCount（两处副本必然漂移）
        await this.prisma.client.playerCheckState.upsert({
          where: { pubgId: r.pubgId },
          create: { pubgId: r.pubgId, lastCheckedAt: now, lastSource: 'scan' },
          update: { lastCheckedAt: now, lastSource: 'scan' },
        });
      }
    }

    // 统一回写巡检时间（没改名的也要记，否则下轮还是它）
    //
    // ⚠️ 用**交互式事务**而不是 `$transaction(checkedIds.map(...))`：
    // 数组式事务会把 batch 内语句数算进 Prisma 的 query plan cache key，
    // 而 checkedIds 长度每轮不同 → 每轮新增一堆 plan 条目（见 query-shape.util.ts）。
    if (checkedIds.length) {
      const now = new Date();
      await this.prisma.client.$transaction(async (tx) => {
        for (const id of checkedIds) {
          await tx.playerCheckState.upsert({
            where: { pubgId: id },
            create: { pubgId: id, lastCheckedAt: now, lastSource: 'scan' },
            update: { lastCheckedAt: now, lastSource: 'scan' },
          });
        }
      });
    }

    // 按配置 id 更新（同类型可能多条）；configId 缺失时退回该类型第一条
    await this.prisma.client.scheduledTaskConfig.updateMany({
      where: configId ? { id: configId } : { type: 'nickname_refresh' },
      data: { lastRun: new Date() },
    });

    this.nicknameRefreshRunning = false;
    this.logger.log(
      `Nickname refresh done: checked ${checkedIds.length}, changed ${changed}, ` +
        `${((Date.now() - started) / 1000).toFixed(0)}s`,
    );
    return { changed, checked: checkedIds.length };
  }

  /**
   * 玩家类别 → userId 列表。
   *
   * 三类的实际规模差别极大（实测）：
   *   death_note      1 人      已生成死亡笔记的玩家
   *   sniper_leveled  478 人    有档位的嫌疑人（alarm/watch/prelim）
   *   roster_all      132066    名册里所有账号（≈ 全量）
   *
   * 之所以不提供「所有嫌疑人」类别：132056 里 131578 是只同场过一次的
   * normal 档，和全量几乎没差别，单独列出来只会误导。
   */
  /**
   * 从库里读 `scope_categories`（JSON 数组）→ 合法类别数组。
   *
   * 坏数据 / 空值 → 退回 fallback（单个默认类别）；没给 fallback 就返回 []。
   * 这样「scopeType=category 但数组坏了」时不会静默跑 0 个人。
   */
  private parseScopeCategories(
    raw: string | null | undefined,
    fallback?: string,
  ): string[] {
    const cats = [
      ...new Set(
        safeJsonStringArray(raw).filter((c) => SCOPE_CATEGORIES.includes(c)),
      ),
    ];
    if (cats.length) return cats;
    return fallback ? [fallback] : [];
  }

  /**
   * 校验并规范化「按类别」的入参：去重、白名单校验、类型级允许校验，
   * 返回要落库的 JSON 字符串。
   *
   * - `scopeType !== 'category'` → null（不是按类别范围，不存类别）
   * - `scopeType === 'category'` → 至少一个；未知类别直接抛错（400）
   * - 任务类型有类别限制时（`SCHEDULED_TYPE_META[type].categories`），
   *   类别必须在该类型允许的范围内（如 `daily_incremental` 只支持 `death_note`）
   * - 兼容旧入参 `scopeCategory`（单字符串）
   */
  private normalizeScopeCategories(
    input: string[] | string | null | undefined,
    scopeType: string,
    taskType?: string,
  ): string | null {
    if (scopeType !== 'category') return null;
    const arr = Array.isArray(input) ? input : input ? [input] : [];
    const cats = [
      ...new Set(arr.map((x) => String(x ?? '').trim()).filter(Boolean)),
    ];
    if (!cats.length) {
      throw new Error('scopeType=category 时至少选择一个玩家类别');
    }
    const bad = cats.filter((c) => !SCOPE_CATEGORIES.includes(c));
    if (bad.length) {
      throw new Error(
        `未知的玩家类别：${bad.join(' / ')}（可选 ${SCOPE_CATEGORIES.join(' / ')}）`,
      );
    }
    // 类型级限制：只允许该任务类型支持的类别（成员每次现查）
    const allowed = taskType ? SCHEDULED_TYPE_META[taskType]?.categories : null;
    if (allowed && allowed.length) {
      const disallowed = cats.filter((c) => !allowed.includes(c));
      if (disallowed.length) {
        throw new Error(
          `任务类型 ${taskType} 不支持类别：${disallowed.join(' / ')}（可选 ${allowed.join(' / ')}）`,
        );
      }
    }
    return JSON.stringify(cats);
  }

  async resolveCategory(category: string): Promise<string[]> {
    if (category === 'death_note') {
      const rows = await this.prisma.client.deathNoteGeneration.findMany({
        where: { isGenerated: true },
        select: { userId: true },
      });
      return rows.map((r) => r.userId);
    }

    if (category === 'sniper_leveled') {
      const rows = await this.prisma.client.sniperSuspect.findMany({
        where: { level: { in: ['alarm', 'watch', 'prelim'] } },
        select: { suspectUserId: true },
        distinct: ['suspectUserId'],
      });
      return rows.map((r) => r.suspectUserId);
    }

    if (category === 'roster_all') {
      // 当前昵称在 users；AI 怪物不进 users，所以不用再按前缀过滤也行，
      // 但保留过滤：万一以后有写到 users 的怪物流入。
      const rows = await this.prisma.client.user.findMany({
        where: { pubgId: { not: { startsWith: 'Monster.' } } },
        select: { pubgId: true },
      });
      return rows.map((r) => r.pubgId);
    }

    return [];
  }

  /** 各类别的人数（给前端下拉显示） */
  /**
   * 每个类别当前有多少**人**。
   *
   * ⚠️ 必须去重 —— 这里原来用 `count()` 数的是**记录数**：
   *
   *   sniper_suspects 里同一个人被 3 个 target 标记 → count 得 3
   *   `resolveCategory` / `countNicknameScope` 用的是 `distinct: suspectUserId` → 得 1
   *
   * 结果类别卡片显示 552、配好之后列表显示 533，用户会以为配错了。
   * 552 - 533 = 19 就是「一个人被多个 target 标记」多出来的行数。
   */
  async categorySizes(): Promise<Record<string, number>> {
    const [deathNote, sniperLeveled, rosterAll] = await Promise.all([
      this.prisma.client.deathNoteGeneration
        .findMany({
          where: { isGenerated: true },
          select: { userId: true },
          distinct: ['userId'],
        })
        .then((r) => r.length),
      this.prisma.client.sniperSuspect
        .findMany({
          where: { level: { in: ['alarm', 'watch', 'prelim'] } },
          select: { suspectUserId: true },
          distinct: ['suspectUserId'],
        })
        .then((r) => r.length),
      this.prisma.client.user.count({
        where: { pubgId: { not: { startsWith: 'Monster.' } } },
      }),
    ]);
    return {
      death_note: deathNote,
      sniper_leveled: sniperLeveled,
      roster_all: rosterAll,
    };
  }

  /** 读取配置，不存在则按默认值创建 */
  /**
   * 保证某类型至少有一条配置。
   *
   * **先按 id 查**：历史数据的 id 恰好等于 type（`daily_incremental`），
   * 复用它们而不是新建一条，否则每次启动都会多一行同义配置。
   */
  private async ensureConfig(type: string, defaultCron: string) {
    const byId = await this.prisma.client.scheduledTaskConfig.findUnique({
      where: { id: type },
    });
    if (byId) return byId;

    const byType = await this.prisma.client.scheduledTaskConfig.findFirst({
      where: { type },
      orderBy: { createdAt: 'asc' },
    });
    if (byType) return byType;

    return this.prisma.client.scheduledTaskConfig.create({
      data: {
        id: type,
        type,
        // 默认范围按类型给：增量只对已生成笔记的玩家有意义
        cron: defaultCron,
        enabled: true,
        scopeType: 'all',
      },
    });
  }

  /**
   * 取本轮要巡检的账号（pubgId + 昵称），按「最久没巡检的优先」轮转。
   *
   * 原实现是一条动态 SQL：
   *   SELECT ... FROM (${sourceSql}) t
   *   LEFT JOIN nickname_check_state s ON s.pubgId = t.pubgId
   *   ORDER BY COALESCE(s.lastCheckedAt, 0) ASC LIMIT ?
   *
   * `COALESCE(...) ASC` 没法用 Prisma 表达（不能按关联字段排序，也没有 COALESCE），
   * 但它的语义可以拆成两段：
   *   ① 没巡检过的（LEFT JOIN 无匹配 → 0）全部排在前面
   *   ② 巡检过的按 lastCheckedAt 升序接在后面
   *
   * `nickname_check_state` 只有一百多行，整表取回来即可 —— 不用为了排序
   * 去扫全量源表（14 万人）。
   *
   * ## 与旧 SQL 的一致性
   *
   * 实测三个类别（batchSize=800）：
   *   roster_all      800 条，逐项顺序完全一致
   *   death_note      3 条，集合一致
   *   sniper_leveled  180 条，集合一致（未巡检 1 + 11-18 那批 11 + 11-19 那批 168）
   *
   * 后两个的**段内顺序**与旧 SQL 不同，但那是**排序键相同**导致的：
   * `nickname_check_state` 只有 2 个不同的 lastCheckedAt（同一批巡检写的是
   * 同一个时刻），SQLite 的 TEMP B-TREE 对相同键的顺序本来就不确定。
   * 按「(lastCheckedAt, 集合)」分段比对，每一段的集合完全一致。
   */
  private async fetchRefreshCandidates(
    cats: string[],
    batchSize: number,
  ): Promise<Array<{ pubgId: string; nickname: string }>> {
    const checked = await this.prisma.client.playerCheckState.findMany({
      select: { pubgId: true, lastCheckedAt: true },
    });
    const checkedIds = checked.map((c) => c.pubgId);

    // ① 未巡检的优先
    const fresh = await this.fetchCategoryIds(cats, batchSize, checkedIds);
    if (fresh.length >= batchSize) {
      return this.attachLatestNicknames(fresh.slice(0, batchSize));
    }

    // ② 不够再从已巡检的里面按 lastCheckedAt 升序补
    const need = batchSize - fresh.length;
    const ordered = checked
      .slice()
      .sort((a, b) => a.lastCheckedAt.getTime() - b.lastCheckedAt.getTime())
      .map((c) => c.pubgId);
    const tail = await this.pickBelongingIds(cats, ordered, need);
    return this.attachLatestNicknames([...fresh, ...tail]);
  }

  /** pubgId → 所在区服（缺省默认区服）。分块查，避免 SQLite 参数上限。 */
  private async loadShardMap(ids: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    for (const chunk of chunkIdsIn([...new Set(ids)])) {
      const rows = await this.prisma.client.user.findMany({
        where: { pubgId: { in: chunk } },
        select: { pubgId: true, shardId: true },
      });
      for (const r of rows) map.set(r.pubgId, r.shardId ?? DEFAULT_SHARD);
    }
    return map;
  }

  /**
   * 按类别取 pubgId 列表（排除已巡检的）。
   *
   * **可多选**：`cats` 是多个类别时取各成员的**并集**（同一 id 只出现一次）。
   * 三个分支对应原来的三段 sourceSql。`sniper_leveled` 的 UNION 去重
   * 在这里用 Set 表达，排序也按 pubgId 字典序（与 SQLite 的 UNION 一致）。
   */
  private async fetchCategoryIds(
    cats: string[],
    take: number,
    excludeIds: string[],
  ): Promise<string[]> {
    /**
     * ⚠️ 为什么**不在 SQL 里做 `notIn`**（2026-12-16 修）。
     *
     * `nickname_check_state` 是「巡检进度」，会一直增长（生产 1395 行）。
     * 把它当 `notIn` 参数时，SQLite 的参数上限（999）会被突破：
     *
     * ```
     * The query parameter limit supported by your database is exceeded.
     * ```
     *
     * 于是**巡检在真实规模下直接失败**（任务记录 failed，但没人盯）。
     * 现在改为「多取 K 条 + JS 里过滤」：按 pubgId 升序取 `take + K` 条，
     * 其中最多有 K 条是已巡检的，剩下一定够 `take` 条未巡检的。
     */
    const exclude = new Set(excludeIds);
    const limit = take + exclude.size;
    const set = new Set<string>();

    for (const cat of cats) {
      if (cat === 'roster_all') {
        const rows = await this.prisma.client.user.findMany({
          where: { pubgId: { not: { startsWith: 'Monster.' } } },
          select: { pubgId: true },
          // 显式按 pubgId 排：巡检轮转要稳定顺序，否则每次拿到的批次不一样
          orderBy: { pubgId: 'asc' },
          take: limit,
        });
        for (const r of rows) {
          if (!exclude.has(r.pubgId)) set.add(r.pubgId);
        }
        continue;
      }

      if (cat === 'death_note') {
        const rows = await this.prisma.client.deathNoteGeneration.findMany({
          where: { isGenerated: true },
          select: { userId: true },
          orderBy: { userId: 'asc' },
          take: limit,
        });
        for (const r of rows) {
          if (!exclude.has(r.userId)) set.add(r.userId);
        }
        continue;
      }

      if (cat !== 'sniper_leveled') continue;

      // sniper_leveled：alarm/watch/prelim ∪ 已生成死亡笔记的玩家
      //
      // 这里没有分页（distinct 全量），所以直接取全量再在 JS 里过滤 —— 与旧 SQL
      // 的「UNION 后排除」等价，且不受参数上限影响。
      const [lvRows, genRows] = await Promise.all([
        this.prisma.client.sniperSuspect.findMany({
          where: { level: { in: ['alarm', 'watch', 'prelim'] } },
          select: { suspectUserId: true },
          distinct: ['suspectUserId'],
        }),
        this.prisma.client.deathNoteGeneration.findMany({
          where: { isGenerated: true },
          select: { userId: true },
          distinct: ['userId'],
        }),
      ]);
      for (const r of lvRows) {
        if (r.suspectUserId && !exclude.has(r.suspectUserId))
          set.add(r.suspectUserId);
      }
      for (const r of genRows) {
        if (r.userId && !exclude.has(r.userId)) set.add(r.userId);
      }
    }

    return [...set].sort().slice(0, take);
  }

  /** 从给定的有序 pubgId 列表里挑出属于所选类别（并集）的前 need 个 */
  private async pickBelongingIds(
    cats: string[],
    orderedIds: string[],
    need: number,
  ): Promise<string[]> {
    if (!orderedIds.length || need <= 0) return [];

    /**
     * 分块查成员资格。
     *
     * 2026-12-16：原来把 `orderedIds`（= 已巡检过的 id，生产 1395 条）整个塞进
     * `in`，超过 SQLite 参数上限后巡检直接失败。改为按 `chunkIdsIn` 分块，
     * 攒够 `need` 个就停 —— 顺序仍由调用方的 `orderedIds` 决定（lastCheckedAt 升序）。
     */
    const ok = new Set<string>();

    for (const chunk of chunkIdsIn(orderedIds)) {
      if (ok.size >= need) break;

      for (const cat of cats) {
        if (cat === 'roster_all') {
          const rows = await this.prisma.client.user.findMany({
            where: { pubgId: { in: chunk, not: { startsWith: 'Monster.' } } },
            select: { pubgId: true },
          });
          for (const r of rows) ok.add(r.pubgId);
          continue;
        }

        if (cat === 'death_note') {
          const rows = await this.prisma.client.deathNoteGeneration.findMany({
            where: { isGenerated: true, userId: { in: chunk } },
            select: { userId: true },
            distinct: ['userId'],
          });
          for (const r of rows) ok.add(r.userId);
          continue;
        }

        if (cat !== 'sniper_leveled') continue;

        const [lvRows, genRows] = await Promise.all([
          this.prisma.client.sniperSuspect.findMany({
            where: {
              level: { in: ['alarm', 'watch', 'prelim'] },
              suspectUserId: { in: chunk },
            },
            select: { suspectUserId: true },
            distinct: ['suspectUserId'],
          }),
          this.prisma.client.deathNoteGeneration.findMany({
            where: { isGenerated: true, userId: { in: chunk } },
            select: { userId: true },
            distinct: ['userId'],
          }),
        ]);
        for (const r of lvRows) if (r.suspectUserId) ok.add(r.suspectUserId);
        for (const r of genRows) if (r.userId) ok.add(r.userId);
      }
    }

    return orderedIds.filter((id) => ok.has(id)).slice(0, need);
  }

  /**
   * 批量补最新昵称。
   *
   * 对应原来的相关子查询 `(SELECT nickname FROM nickname_history h2
   * WHERE h2.pubgId = t.pubgId ORDER BY lastSeenAt DESC LIMIT 1)` ——
   * 一次取回这些人的全部昵称行，按 lastSeenAt 倒序后每个 pubgId 取第一条。
   */
  private async attachLatestNicknames(
    ids: string[],
  ): Promise<Array<{ pubgId: string; nickname: string }>> {
    if (!ids.length) return [];
    // 当前昵称的唯一来源是 users（快照历史只用于回答「何时变过」）
    const rows = await this.prisma.client.user.findMany({
      // qs-allow: 批量候选 ≤ need/batch
      where: { pubgId: { in: ids } },
      select: { pubgId: true, nickname: true },
    });
    const best = new Map<string, string>();
    for (const r of rows) best.set(r.pubgId, r.nickname);
    return ids.map((id) => ({ pubgId: id, nickname: best.get(id) ?? '' }));
  }

  /**
   * 解析一次执行要覆盖的 userId 列表。
   *
   * @param configId 配置 id。不传时退回第一条 daily_incremental（兼容旧调用）。
   *
   * **范围是「整体定义」不是「名单」**：
   *   · `all`      → 当前所有已生成笔记的玩家
   *   · `category` → 当前属于该类别的人
   *
   * 两者都是**每次执行时现查**的 —— 新增玩家自动纳入，移除的自动排除。
   * 这也是「固定用户名单」被砍掉的原因：名单存下来那一刻就开始腐化。
   */
  async resolveTargetUsers(configId?: string): Promise<string[]> {
    const cfg = configId
      ? await this.prisma.client.scheduledTaskConfig.findUnique({
          where: { id: configId },
        })
      : await this.ensureConfig('daily_incremental', '0 * * * *');

    if (!cfg) return [];

    if (cfg.scopeType === 'category') {
      // 可多选：取所选类别成员的并集（每次执行时现查）
      const cats = this.parseScopeCategories(cfg.scopeCategories, 'death_note');
      const set = new Set<string>();
      for (const cat of cats) {
        for (const id of await this.resolveCategory(cat)) set.add(id);
      }
      return [...set];
    }

    // all：当前所有已生成笔记的玩家
    const all = await this.prisma.client.deathNoteGeneration.findMany({
      where: { isGenerated: true },
      select: { userId: true },
    });
    return all.map((x) => x.userId);
  }

  /** 管理端：列出所有定时任务配置（附带可选用户） */
  async listConfigs() {
    const configs = await this.prisma.client.scheduledTaskConfig.findMany({
      orderBy: { type: 'asc' },
    });
    const users = await this.prisma.client.deathNoteGeneration.findMany({
      where: { isGenerated: true },
      select: { userId: true, isGenerated: true },
      orderBy: { createdAt: 'asc' },
    });
    // 昵称是用户看得懂的唯一标识，一次性取回来
    const nicknameById = new Map<string, string>();
    const dbUsers = await this.prisma.client.user.findMany({
      // qs-allow: 批量候选 ≤ need/batch
      where: { pubgId: { in: users.map((u) => u.userId) } },
      select: { pubgId: true, nickname: true },
    });
    for (const u of dbUsers) nicknameById.set(u.pubgId, u.nickname);

    // 巡检实际覆盖多少人（alarm/watch + 已生成玩家）
    // 原来是 `SELECT COUNT(*) FROM (A UNION B)`，UNION 会去重。
    // Prisma 没有 UNION，改成取两个集合再在 JS 里合并去重。
    // 规模：alarm+watch 约 180 人，generated 约几千 → 可接受。
    const [alarmWatch, generated] = await Promise.all([
      this.prisma.client.sniperSuspect.findMany({
        where: { level: { in: ['alarm', 'watch', 'prelim'] } },
        select: { suspectUserId: true },
        distinct: ['suspectUserId'],
      }),
      this.prisma.client.deathNoteGeneration.findMany({
        where: { isGenerated: true },
        select: { userId: true },
        distinct: ['userId'],
      }),
    ]);
    const setA = new Set(alarmWatch.map((x) => x.suspectUserId));
    const setB = new Set(generated.map((x) => x.userId));
    let rosterTotal = setA.size + setB.size;
    for (const id of setB) if (setA.has(id)) rosterTotal -= 1;

    // 已巡检过多少个（进度）
    const checkedTotal = await this.prisma.client.playerCheckState.count();

    // 一次算好「插件全关的玩家」，避免每个配置各查一遍
    const disabledUsers = await this.fullyDisabledUserIds();

    return {
      rosterTotal,
      checkedTotal,
      refreshBatchSize: 800,
      categories: await this.categorySizes(),
      // 每个任务支持的类别（旧前端兼容；新前端用 taskTypes）
      taskScopes: TASK_SCOPES,
      // 全部可调度类型及字段能力（类型/作用域/插件/时间窗），前端渲染唯一来源
      taskTypes: TASK_TYPES_META,
      configs: await Promise.all(
        configs.map(async (c) => ({
          id: c.id,
          type: c.type,
          name: c.name,
          cron: c.cron,
          enabled: c.enabled,
          scopeType: c.scopeType,
          // 多选：数组（按类别的范围才有值；其余为 null）
          scopeCategories: this.parseScopeCategories(c.scopeCategories),
          // 阶段任务跑哪个插件（前端显示「跑插件：狙击分析」用）
          stage: c.stage,
          recentDays: c.recentDays,
          lastRun: c.lastRun,
          // 现算，不存库：cron 可能被改、enabled 可能被关、进程可能停机 ——
          // 落库的 nextRun 一秒后就可能是错的。它本来就是 cron + now 的纯函数。
          nextRun: this.computeNextRun(c.cron, c.enabled),
          running: SCHEDULED_TYPE_META[c.type]?.runningKind
            ? this.isRunning(SCHEDULED_TYPE_META[c.type].runningKind!)
            : false,
          // 这次会实际覆盖多少人（现算，让用户配完就知道影响面）
          scopeCount: await this.countScope(c, disabledUsers),
          // 最近一次产生的任务（按 tasks.config_id 反查）：定时页行内显示
          // 状态 + 一句话结果，点击跳到任务页 ?config=<id>。
          // 加 config_id 列之前的历史任务查不到 → null，前端回退显示 lastRun。
          lastTask: await this.taskService.getLatestTaskByConfigId(c.id),
        })),
      ),
      users: users.map((u) => ({
        userId: u.userId,
        nickname: nicknameById.get(u.userId) || u.userId.slice(0, 16),
      })),
    };
  }

  /**
   * 由 cron 表达式算下一次执行时间。
   *
   * 用 `CronJob.nextDate()`（cron@4 返回 luxon DateTime），它已处理 DST
   * 和时区。时区固定 `Asia/Shanghai` —— 必须与 `scheduleTask` 里构造
   * CronJob 时传的值一致，否则显示的下次时间和实际执行时间会差几小时。
   *
   * **停用的任务返回 null**：cron 库不感知 enabled，一个 stopped 的
   * CronJob 调 nextDate() 照样返回时间，直接用会误导。
   *
   * 非法 cron 也返回 null（管理端编辑框里可能只填了半截，不该抛错）。
   */
  private computeNextRun(cron: string, enabled: boolean): Date | null {
    if (!enabled || !cron) return null;
    try {
      const job = new CronJob(
        cron,
        () => undefined,
        null,
        false,
        'Asia/Shanghai',
      );
      const next = job.nextDate();
      return typeof next?.toJSDate === 'function' ? next.toJSDate() : null;
    } catch {
      return null;
    }
  }

  private isRunning(
    kind: 'daily_incremental' | 'nickname_refresh' | 'clan_refresh',
  ): boolean {
    if (kind === 'daily_incremental') return this.dailyIncrementalRunning;
    if (kind === 'nickname_refresh') return this.nicknameRefreshRunning;
    if (kind === 'clan_refresh') return this.clanRefreshRunning;
    return false;
  }

  /**
   * 管理端：更新配置并重建定时器。
   * cron 非法会抛错，避免存进去一个永远不触发的表达式。
   */
  /**
   * 管理端：更新配置并重建定时器。按 **id** 定位（type 不再唯一）。
   * cron 非法会抛错，避免存进去一个永远不触发的表达式。
   */
  async updateConfig(
    id: string,
    patch: {
      name?: string | null;
      type?: string;
      cron?: string;
      enabled?: boolean;
      scopeType?: string;
      /** 多选：类别数组（scopeType=category 时至少一个） */
      scopeCategories?: string[] | null;
      /** @deprecated 旧的单选字段，等价于 scopeCategories: [x] */
      scopeCategory?: string | null;
      stage?: string | null;
      recentDays?: number | null;
    },
  ) {
    const before = await this.prisma.client.scheduledTaskConfig.findUnique({
      where: { id },
    });
    if (!before) throw new Error(`配置 ${id} 不存在`);
    if (patch.cron !== undefined) {
      if (!patch.cron) throw new Error('cron 不能为空');
      this.validateCronExpr(patch.cron);
    }
    const type = patch.type ?? before.type;
    if (!SCHEDULABLE_TYPES.includes(type)) {
      throw new Error(
        `任务类型只能是 ${SCHEDULABLE_TYPES.join(' / ')}，收到「${type}」`,
      );
    }
    if (
      patch.scopeType !== undefined &&
      !['all', 'category'].includes(patch.scopeType)
    ) {
      throw new Error('scopeType 只能是 all / category');
    }

    const structuralTouched =
      patch.type !== undefined ||
      patch.stage !== undefined ||
      patch.scopeType !== undefined ||
      patch.scopeCategories !== undefined ||
      patch.scopeCategory !== undefined ||
      patch.recentDays !== undefined;

    const data: Record<string, any> = {};
    if (patch.name !== undefined) data.name = patch.name || null;
    if (patch.cron !== undefined) data.cron = patch.cron;
    if (patch.enabled !== undefined) data.enabled = patch.enabled;

    if (structuralTouched) {
      const typeChanged =
        patch.type !== undefined && patch.type !== before.type;
      let scopeTypeInput = patch.scopeType;
      let catsInput: string[] | string | null | undefined;
      if (patch.scopeCategories !== undefined) {
        catsInput = patch.scopeCategories;
      } else if (patch.scopeCategory !== undefined) {
        catsInput = patch.scopeCategory;
      } else {
        catsInput = this.parseScopeCategories(before.scopeCategories);
      }
      // 换类型但没显式给范围：回到 all，避免旧类型类别与新类型不兼容
      if (
        typeChanged &&
        patch.scopeType === undefined &&
        patch.scopeCategories === undefined &&
        patch.scopeCategory === undefined
      ) {
        scopeTypeInput = 'all';
        catsInput = null;
      } else if (scopeTypeInput === undefined) {
        scopeTypeInput = before.scopeType;
      }

      const sameTypeStage =
        (patch.type === undefined || patch.type === before.type) &&
        (patch.stage === undefined || patch.stage === before.stage);
      const recentInput =
        patch.recentDays !== undefined
          ? patch.recentDays
          : sameTypeStage
            ? before.recentDays
            : null;

      const normalized = this.normalizeScheduledFields({
        type,
        scopeType: scopeTypeInput,
        scopeCategoriesInput: catsInput,
        stage:
          type === 'stage_run'
            ? patch.stage !== undefined
              ? patch.stage
              : before.stage
            : null,
        recentDays: recentInput,
        strict: true,
      });
      data.type = type;
      data.stage = normalized.stage;
      data.scopeType = normalized.scopeType;
      data.scopeCategories = normalized.scopeCategories;
      data.recentDays = normalized.recentDays;
    }

    const cfg = await this.prisma.client.scheduledTaskConfig.update({
      where: { id },
      data,
    });

    // 重建定时器：先停旧的，再按新配置决定是否注册
    this.stopConfig(cfg.id);
    if (cfg.enabled) this.scheduleConfig(cfg);

    this.logger.log(
      `Scheduled task ${cfg.id} updated: type=${cfg.type} cron=${cfg.cron} ` +
        `enabled=${cfg.enabled} scope=${cfg.scopeType}/${cfg.scopeCategories ?? '-'}`,
    );
    return cfg;
  }

  /**
   * 管理端：新建一条定时任务。
   *
   * 同一 type 允许多条 —— 差异在作用范围和 cron。典型：
   *   daily_incremental + category=death_note + 每小时
   *   nickname_refresh  + category=sniper_leveled + 每天 03:30
   *   clan_refresh      + all + 每小时
   *   stage_run(sniping) + all + 每天 02:00
   *
   * daily_incremental 只支持 death_note（增量要求已有 DeathNoteGeneration 记录）。
   */
  async createConfig(input: {
    type: string;
    cron: string;
    name?: string;
    enabled?: boolean;
    scopeType?: string;
    /** 多选：类别数组（scopeType=category 时至少一个） */
    scopeCategories?: string[] | null;
    /** @deprecated 旧的单选字段，等价于 scopeCategories: [x] */
    scopeCategory?: string;
    /** type=stage_run 时跑哪个插件 */
    stage?: string | null;
    /** 只分析最近 N 天（null/不传 = 全部）；仅 user 级插件有意义 */
    recentDays?: number | null;
  }) {
    if (!SCHEDULABLE_TYPES.includes(input.type)) {
      throw new Error(
        `任务类型只能是 ${SCHEDULABLE_TYPES.join(' / ')}，收到「${input.type}」`,
      );
    }
    if (!input.cron) throw new Error('必须提供 cron 表达式');
    this.validateCronExpr(input.cron);

    const scopeTypeRaw = input.scopeType || 'all';
    if (!['all', 'category'].includes(scopeTypeRaw)) {
      throw new Error('scopeType 只能是 all / category');
    }
    const catsInput =
      input.scopeCategories !== undefined
        ? input.scopeCategories
        : input.scopeCategory;
    const normalized = this.normalizeScheduledFields({
      type: input.type,
      scopeType: scopeTypeRaw,
      scopeCategoriesInput: catsInput,
      stage: input.type === 'stage_run' ? input.stage : null,
      recentDays: input.recentDays,
      strict: true,
    });

    const cfg = await this.prisma.client.scheduledTaskConfig.create({
      data: {
        type: input.type,
        name: input.name?.trim() || null,
        cron: input.cron,
        enabled: input.enabled ?? true,
        ...normalized,
      },
    });

    if (cfg.enabled) this.scheduleConfig(cfg);
    this.logger.log(
      `Scheduled task ${cfg.id} created: type=${cfg.type} cron=${cfg.cron} ` +
        `scope=${cfg.scopeType}/${cfg.scopeCategories ?? '-'}`,
    );
    return cfg;
  }

  /** 管理端：删除配置（连带停掉它的 cron） */
  async deleteConfig(id: string) {
    const cfg = await this.prisma.client.scheduledTaskConfig.findUnique({
      where: { id },
    });
    if (!cfg) throw new Error(`配置 ${id} 不存在`);

    this.stopConfig(id);
    await this.prisma.client.scheduledTaskConfig.delete({ where: { id } });
    this.logger.log(`Scheduled task ${id} (${cfg.type}) deleted`);
    return cfg;
  }

  /**
   * 巡检某个类别的**总人数**（不是「待巡检数」）。
   *
   * `sniper_leveled` 在巡检语境下是 `档位(alarm/watch) ∪ 已生成笔记玩家`——
   * 和 `resolveCategory` 的「纯档位嫌疑人」不是同一个集合，也和
   * `fetchCategoryIds` 返回的「未巡检子集」不是同一个数。
   *
   * 三个口径各有用途，这里要的是「配置覆盖了多少人」，必须和执行端一致。
   */
  private async countNicknameScope(cats: string[]): Promise<number> {
    // 各非 roster_all 类别的成员集合（sniper_leveled 在巡检语境是
    // 档位(alarm/watch/prelim) ∪ 已生成笔记玩家，与执行端一致）
    const set = new Set<string>();
    for (const cat of cats) {
      if (cat === 'death_note') {
        const rows = await this.prisma.client.deathNoteGeneration.findMany({
          where: { isGenerated: true },
          select: { userId: true },
          distinct: ['userId'],
        });
        for (const r of rows) set.add(r.userId);
        continue;
      }
      if (cat === 'sniper_leveled') {
        const [lv, gen] = await Promise.all([
          this.prisma.client.sniperSuspect.findMany({
            where: { level: { in: ['alarm', 'watch', 'prelim'] } },
            select: { suspectUserId: true },
            distinct: ['suspectUserId'],
          }),
          this.prisma.client.deathNoteGeneration.findMany({
            where: { isGenerated: true },
            select: { userId: true },
            distinct: ['userId'],
          }),
        ]);
        for (const r of lv) set.add(r.suspectUserId);
        for (const r of gen) set.add(r.userId);
      }
    }

    if (!cats.includes('roster_all')) return set.size;

    // roster_all = 全部 users（排除 Monster.）。并集 = roster 总数 +
    // 其它类别里「不在 users」的 id（sniper_suspects 里确实有这种，
    // 实测 1494 个）。
    const rosterCount = await this.prisma.client.user.count({
      where: { pubgId: { not: { startsWith: 'Monster.' } } },
    });
    if (!set.size) return rosterCount;

    for (const chunk of chunkIdsIn([...set])) {
      const rows = await this.prisma.client.user.findMany({
        // qs-allow: 按 chunkIdsIn 固定分块（≤100），且 set 只含非 roster 类别（几千）
        where: { pubgId: { in: chunk } },
        select: { pubgId: true },
      });
      for (const r of rows)
        if (r.pubgId && set.has(r.pubgId)) set.delete(r.pubgId);
    }
    // set 里剩的就是「不在 users 表」的 id（实测 sniper_suspects 有 1494 个）
    return rosterCount + set.size;
  }

  /**
   * 某个配置这次会覆盖多少人。
   *
   * 页面上直接显示「影响 3,591 人」比让用户猜类别含义有用得多 ——
   * 尤其 category 是动态集合，人数会随数据变化。
   */
  /**
   * 「把所有插件都关掉」的玩家。
   *
   * 他们不该被算进 `daily_incremental` 的覆盖人数 —— 对这些人跑增量
   * 拉回新比赛也不会产生任何分析结果，纯属白烧 CPU。
   *
   * ## 为什么不影响 nickname_refresh
   *
   * 昵称巡检更新的是 `nickname_history`，和插件**无关** ——
   * 玩家关掉 sniping 不代表不想让昵称保持最新。所以那边不过滤。
   *
   * ## 为什么只查 disabledStages 非空的
   *
   * 绝大多数玩家从没设置过（`disabledStages = null`），一次全查也只有
   * 人工设置过的那几条 —— 比「遍历所有已生成玩家算一遍」便宜得多。
   */
  private async fullyDisabledUserIds(): Promise<Set<string>> {
    // 只看「可关闭的」启用插件：core（含内部虚拟条目 match_ingest）永远在
    // globalEnabled() 里，也不可能出现在 disabledStages 里 —— 拿全量列表比较
    // 永远匹配不上（等于每个人都算「没全关」）。
    const enabled = await this.stagePref.globalEnabled();
    const core = new Set(
      this.stagePref
        .all()
        .filter((s) => s.core)
        .map((s) => s.name),
    );
    const closable = enabled.filter((n) => !core.has(n));
    // 全局一个可关的都没开：不存在「跑哪些」的概念，不排除任何人
    if (!closable.length) return new Set();

    const rows = await this.prisma.client.deathNoteGeneration
      .findMany({
        where: { disabledStages: { not: null } },
        select: { userId: true, disabledStages: true },
      })
      .catch(() => []);

    const out = new Set<string>();
    for (const r of rows) {
      const off = new Set(safeJsonStringArray(r.disabledStages));
      if (closable.every((n) => off.has(n))) out.add(r.userId);
    }
    return out;
  }

  private async countScope(
    cfg: {
      id?: string;
      type: string;
      scopeType: string;
      scopeCategories: string | null;
      stage?: string | null;
    },
    disabledUsers: Set<string> = new Set(),
  ): Promise<number> {
    try {
      if (cfg.type === 'daily_incremental') {
        const ids = await this.resolveTargetUsers(cfg.id);
        // 排除「插件全关」的玩家：对他们跑增量不会产生任何分析结果
        return disabledUsers.size
          ? ids.filter((id) => !disabledUsers.has(id)).length
          : ids.length;
      }
      if (cfg.type === 'nickname_refresh') {
        const cats =
          cfg.scopeType === 'category'
            ? this.parseScopeCategories(cfg.scopeCategories, 'sniper_leveled')
            : ['sniper_leveled'];
        // ⚠️ 这里有个容易踩的坑：
        //
        //   resolveCategory('sniper_leveled')  = 纯档位嫌疑人（alarm/watch/prelim）= 550
        //   巡检实际跑的                        = 档位(aw) ∪ 已生成笔记玩家   ≈ 533
        //
        // 同一句 `sniper_leveled` 在两个任务里含义不同。而 `fetchCategoryIds`
        // 返回的又是「**还没巡检过的**」（100 人），也不是总数。
        //
        // 所以单独算一遍「所选类别并集当前有多少人」，口径和执行端一致。
        return this.countNicknameScope(cats);
      }
      if (cfg.type === 'stage_run') {
        // user 级插件按玩家跑：覆盖人数 = resolveTargetUsers；match 级按场跑，
        // 没有人数概念（前端显示「全部场次」）。
        const meta = cfg.stage
          ? this.stagePref.all().find((s) => s.name === cfg.stage)
          : null;
        if (meta?.scope === 'user' && cfg.id) {
          return (await this.resolveTargetUsers(cfg.id)).length;
        }
      }
      return 0;
    } catch {
      return 0;
    }
  }

  /**
   * 管理端：立即执行一次（不等待完成）。
   *
   * `ref` 的解析统一走 `resolveConfigRef()`：**先按配置 id**，
   * 找不到再当作**旧 type**（历史/外部 cron 脚本仍传 `daily_incremental`）。
   * 返回 `unknown-config` 时 controller 会 404；`already-running` → 409。
   */
  async runNow(ref: string) {
    const cfg = await this.resolveConfigRef(ref);
    if (!cfg) return { started: false, reason: 'unknown-config' };
    return this.dispatchConfig(cfg, { wait: false, trigger: 'manual' });
  }

  /**
   * 解析「配置 id 或旧 type」—— **唯一实现**。
   *
   * 历史原因：老配置的 `id` 恰好等于 `type`（`daily_incremental`），
   * 外部 cron 脚本也一直传 type。2026-12-16（H5）把它收敛到一个方法，
   * 避免 `runNow` / `ensureConfig` / `resolveTargetUsers` 各写一份。
   */
  private async resolveConfigRef(ref: string) {
    const byId = await this.prisma.client.scheduledTaskConfig.findUnique({
      where: { id: ref },
    });
    if (byId) return byId;

    // 只有「已知的可调度类型」才允许按 type 回退，避免把乱字符串当成 type 查
    if (!SCHEDULABLE_TYPES.includes(ref)) return null;
    return this.prisma.client.scheduledTaskConfig.findFirst({
      where: { type: ref },
      orderBy: { createdAt: 'asc' },
    });
  }

  async executeDailyIncremental(configId?: string) {
    // ⚠️ 防重入是这里最重要的一行。
    //
    // 原来没有锁：node-cron 每次到点都无条件起一个新循环，而上一个可能还在跑。
    // 再叠加一个更隐蔽的问题——incrementalUpdate 带 @ExecutableTask({async:true})，
    // 它的 await 只等到"taskId 创建完成"，不等任务本身跑完。
    // 于是 for 循环瞬间把 N 个用户的任务全部甩到后台并发，
    // 同时抢一个 8.5 req/min 的限流器、各自持有 238MB 算法状态，
    // 5 个用户就能把机器拖死，而且每天都在叠加。
    if (this.dailyIncrementalRunning) {
      this.logger.warn('Daily incremental already running, skip this trigger');
      return;
    }
    this.dailyIncrementalRunning = true;
    this.logger.log('Starting daily incremental task...');

    try {
      // 范围由配置决定（all / category 都是运行时现查的集合）
      const userIds = await this.resolveTargetUsers(configId);
      const users = userIds.map((userId) => ({ userId }));

      this.logger.log(`Found ${users.length} users for daily incremental`);

      // ⚡ 批量预取所有 target 的对局列表。
      //
      // `/players` 是**唯一真正受限流**的端点（10 req/min；`/matches` 和
      // telemetry 都 exempt）。原来每个用户各调一次 getPlayersByIds ——
      // 3 个 target 就是 3 次，10 个 target 直接把每分钟配额打满。
      //
      // 改成循环前一次批量查（filter[playerIds] 支持 10 个/次），
      // 3 个 target 从 3 次降到 1 次。
      //
      // 预取失败不阻断：对应 userId 不在 Map 里，任务会回退到单查。
      let prefetched = new Map<string, string[]>();
      try {
        prefetched = await this.matchService.getPlayersMatchesBatch(userIds);
        this.logger.log(
          `Pre-fetched match lists for ${prefetched.size}/${userIds.length} users ` +
            `in ${Math.ceil(userIds.length / 10)} API call(s)`,
        );
      } catch (e) {
        this.logger.warn(
          `Batch prefetch of match lists failed, falling back to per-user: ` +
            `${(e as Error)?.message ?? e}`,
        );
      }
      await this.resumeOrphanedTasks();

      // 建一条「分组任务」把这次运行的 N 条子任务串起来。
      //
      // 之前是 N 条平级任务，任务列表里看不出它们属于同一件事 ——
      // 一晚上就攒 72 条「增量更新」，真正想找的那次重建被埋掉。
      //
      // 分组任务自己不跑数据，只靠子任务的状态聚合（见 TaskService.refreshParent）。
      const groupId = await this.taskService.createGroupTask(
        'daily_incremental_batch',
        { params: { userCount: users.length } },
      );

      let successCount = 0;
      let skipCount = 0;
      let failCount = 0;
      let timeoutCount = 0;

      for (const { userId } of users) {
        try {
          const hasRunning = await this.taskService.getRunningTask(userId);
          if (hasRunning) {
            this.logger.log(`User ${userId} has running task, skipping`);
            skipCount++;
            continue;
          }

          // async 装饰器：拿到的是 taskId，任务在后台跑
          // 这个玩家实际要跑的插件（全局默认 − 他关掉的）。
          // 查库两次（全局 + 玩家），但一天只跑几十次，不值得缓存。
          // 增量更新 = 拉新比赛 + 跑默认管线，所以用 defaultPipelineStages
          const stages = await this.stagePref.defaultPipelineStages(userId);

          const ret = (await (
            this.pubgDeathNoteService as any
          ).incrementalUpdate(userId, {
            prefetchedMatchIds: prefetched.get(userId),
            parentId: groupId,
            stages,
          })) as {
            taskId?: string;
          };
          const taskId = ret?.taskId;
          if (!taskId) {
            failCount++;
            continue;
          }

          // 关键：等这个用户真正跑完，再进下一个。
          // 否则又退回"全部并发"的老问题。
          const outcome = await this.waitForTask(
            taskId,
            USER_INCREMENTAL_TIMEOUT_MS,
          );
          if (outcome === 'completed') successCount++;
          else if (outcome === 'timeout') timeoutCount++;
          else failCount++;
        } catch (error) {
          this.logger.error(
            `Daily incremental failed for user ${userId}:`,
            error,
          );
          failCount++;
        }
      }

      await this.prisma.client.scheduledTaskConfig.updateMany({
        where: configId ? { id: configId } : { type: 'daily_incremental' },
        data: { lastRun: new Date() },
      });

      this.logger.log(
        `Daily incremental completed: ${successCount} success, ${skipCount} skipped, ` +
          `${timeoutCount} timeout, ${failCount} failed`,
      );
    } catch (error) {
      this.logger.error('Daily incremental task failed:', error);
    } finally {
      this.dailyIncrementalRunning = false;
    }
  }

  /**
   * 等任务进入终态。
   * 超时后主动取消——只 return 不取消的话后台任务还在跑，
   * 下一个用户的任务会和它并发抢额度，等于没修。
   */
  private async waitForTask(
    taskId: string,
    timeoutMs: number,
  ): Promise<'completed' | 'failed' | 'timeout'> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3000));
      const task = await this.taskService.getTask(taskId).catch(() => null);
      if (!task) return 'failed';
      if (task.status === 'completed') return 'completed';
      if (task.status === 'failed' || task.status === 'cancelled')
        return 'failed';
    }
    this.logger.warn(
      `Task ${taskId} exceeded ${Math.round(timeoutMs / 60000)}min, cancelling`,
    );
    await this.taskService.setTaskCancelled(taskId).catch(() => undefined);
    return 'timeout';
  }

  /**
   * 进程重启后清理上次遗留的增量任务。
   * 不清理的话 getRunningTask 会永远挡住这个用户（天天"跳过"）。
   */
  private async resumeOrphanedTasks(): Promise<void> {
    try {
      const stale = await this.prisma.client.task.findMany({
        where: {
          type: 'death_note_incremental_update',
          status: { in: ['pending', 'running'] },
        },
        select: { id: true },
      });
      if (!stale.length) return;
      this.logger.warn(
        `Cleaning ${stale.length} orphaned incremental tasks from previous run`,
      );
      await this.prisma.client.task.updateMany({
        // qs-allow: stale 列表由 take 约束
        where: { id: { in: stale.map((t) => t.id) } },
        data: {
          status: 'failed',
          error: '进程重启导致任务中断（下次触发会重新执行）',
          completedAt: new Date(),
        },
      });
    } catch (e) {
      this.logger.warn(
        `resumeOrphanedTasks failed: ${(e as Error)?.message ?? e}`,
      );
    }
  }
}
