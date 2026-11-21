import { Injectable, OnModuleInit } from '@nestjs/common';
import { CronJob } from 'cron';
import { PrismaService } from '../prisma/prisma.service';
import { TaskService, TaskResult } from '../task/task.service';
import { PubgDeathNoteService } from '../pubg/pubg-death-note.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { PubgApiService } from '../pubg/pubg-api.service';
import { ExecutableTask, getCurrentTaskContext } from '../task/task.decorator';
import { refreshCurrentNicknameOps } from '../common/nickname-history.util';

/**
 * 单个用户的增量上限。超过就取消该任务继续下一个。
 * 27 场 × 2 请求 × 7 秒 ≈ 6.5 分钟是正常值，20 分钟足够覆盖异常慢的情况。
 */
/**
 * 每个定时任务支持的玩家范围。
 *
 * 不是所有任务都对所有类别有意义：
 *   增量更新只对「有死亡笔记的玩家」成立——其他人没有笔记可以增量
 *   昵称巡检对三类都成立，但 roster_all 一轮要 25 小时（见 README 里的额度账）
 *   重建狙击分析是全局操作，不需要选人
 */
const TASK_SCOPES: Record<string, { categories: string[]; userSelectable: boolean }> = {
  daily_incremental: { categories: ['death_note'], userSelectable: true },
  nickname_refresh: { categories: ['sniper_leveled', 'death_note', 'roster_all'], userSelectable: false },
};

const USER_INCREMENTAL_TIMEOUT_MS = 20 * 60 * 1000;

@Injectable()
export class ScheduledTaskService implements OnModuleInit {
  private cronJobs: Map<string, CronJob> = new Map();

  /** 防重入：上一次增量还没跑完就不再叠加新的 */
  private dailyIncrementalRunning = false;

  /** 巡检是否在跑（同样要防重入，且要让增量知道） */
  private nicknameRefreshRunning = false;

  constructor(
    private prisma: PrismaService,
    private taskService: TaskService,
    private pubgDeathNoteService: PubgDeathNoteService,
    private logger: DualOutputLoggerService,
    private pubgApi: PubgApiService,
  ) {}

  async onModuleInit() {
    await this.initializeScheduledTasks();
  }

  private async initializeScheduledTasks() {
    let config = await this.prisma.scheduledTaskConfig.findUnique({
      where: { type: 'daily_incremental' },
    });

    if (!config) {
      config = await this.prisma.scheduledTaskConfig.create({
        data: {
          id: 'daily_incremental',
          type: 'daily_incremental',
          // 每小时整点拉一次：单次处理量小、失败影响面小、
          // 也不会像每天一次那样堆到几小时跑不完
          cron: '0 * * * *',
          enabled: true,
        },
      });
    }

    if (config.enabled) {
      this.scheduleDailyIncremental(config.cron);
    }

    // 昵称巡检：独立配置，默认每天 03:00（错开 02:00 的增量任务）
    let nickCfg = await this.prisma.scheduledTaskConfig.findUnique({
      where: { type: 'nickname_refresh' },
    });
    if (!nickCfg) {
      nickCfg = await this.prisma.scheduledTaskConfig.create({
        data: { id: 'nickname_refresh', type: 'nickname_refresh', cron: '30 3 * * *', enabled: true },
      });
    }
    if (nickCfg.enabled) {
      this.scheduleNicknameRefresh(nickCfg.cron);
    }

    this.logger.log('Scheduled tasks initialized completed');
  }

  private scheduleDailyIncremental(cron: string) {
    this.cronJobs.get('daily_incremental')?.stop();
    const job = new CronJob(cron, async () => {
      await this.executeDailyIncremental();
    }, null, false, 'Asia/Shanghai');

    job.start();
    this.cronJobs.set('daily_incremental', job);

    this.logger.log(`Daily incremental task scheduled with cron: ${cron}`);
  }

  private scheduleNicknameRefresh(cron: string) {
    this.cronJobs.get('nickname_refresh')?.stop();
    const job = new CronJob(
      cron,
      async () => {
        await this.refreshNicknamesTask();
      },
      null,
      false,
      'Asia/Shanghai',
    );
    job.start();
    this.cronJobs.set('nickname_refresh', job);
    this.logger.log(`Nickname refresh scheduled with cron: ${cron}`);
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
  async refreshNicknamesTask(batchSize = 800): Promise<{ changed: number; checked: number }> {
    return this.executeNicknameRefresh(batchSize);
  }

  async executeNicknameRefresh(batchSize = 800): Promise<{ changed: number; checked: number }> {
    // 和增量更新共用同一个 Bottleneck（每个 token 一个）。
    // 巡检不是实时需求，增量在跑就让路——否则两边排队，
    // 用户看着"增量跑了一半卡住"，实际在等巡检的 80 个请求。
    if (this.dailyIncrementalRunning) {
      this.logger.warn('Nickname refresh skipped: incremental update is running');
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
    const cfg = await this.ensureConfig('nickname_refresh', '30 3 * * *');
    const cat = cfg.scopeType === 'category' ? cfg.scopeCategory || 'sniper_leveled' : 'sniper_leveled';

    let sourceSql: string;
    if (cat === 'roster_all') {
      sourceSql = `SELECT pubgId, nickname FROM nickname_history
                    WHERE isCurrent = 1 AND pubgId NOT LIKE 'Monster.%'`;
    } else if (cat === 'death_note') {
      sourceSql = `SELECT g.userId AS pubgId,
                          (SELECT nickname FROM nickname_history h2
                            WHERE h2.pubgId = g.userId ORDER BY lastSeenAt DESC LIMIT 1) AS nickname
                     FROM death_note_generations g WHERE g.isGenerated = 1`;
    } else {
      sourceSql = `SELECT t.pubgId AS pubgId,
                          (SELECT nickname FROM nickname_history h2
                            WHERE h2.pubgId = t.pubgId ORDER BY lastSeenAt DESC LIMIT 1) AS nickname
                     FROM (
                       SELECT suspectUserId AS pubgId FROM sniper_suspects
                         WHERE level IN ('alarm', 'watch')
                       UNION
                       SELECT userId AS pubgId FROM death_note_generations WHERE isGenerated = 1
                     ) t`;
    }

    const rows = (await this.prisma.rawQuery(
      `SELECT t.pubgId AS pubgId, t.nickname AS nickname
       FROM (${sourceSql}) t
       LEFT JOIN nickname_check_state s ON s.pubgId = t.pubgId
       ORDER BY COALESCE(s.lastCheckedAt, 0) ASC
       LIMIT ?`,
      batchSize,
    )) as Array<{ pubgId: string; nickname: string }>;

    if (!rows.length) return { changed: 0, checked: 0 };
    this.logger.log(`Nickname refresh: checking ${rows.length} accounts (rotating by lastCheckedAt)`);

    let changed = 0;
    const BATCH = 10;
    const checkedIds: string[] = [];

    const ctx = getCurrentTaskContext();
    const totalBatches = Math.ceil(rows.length / BATCH);
    let batchIndex = 0;

    for (let i = 0; i < rows.length; i += BATCH) {
      ctx?.checkCancelled();
      batchIndex++;
      if (ctx && batchIndex % 5 === 0) {
        await ctx.updateProgress(Math.round((batchIndex / totalBatches) * 100));
      }
      const batch = rows.slice(i, i + BATCH);
      let players: Array<{ id: string; name: string }> = [];
      try {
        players = await this.pubgApi.getPlayersByAccountIds(batch.map((r) => r.pubgId));
      } catch (e) {
        this.logger.warn(`Nickname refresh batch failed: ${(e as Error)?.message ?? e}`);
        continue;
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
        // 交互式事务：每一步单独执行，出错能准确定位到是哪个操作
        // （数组式 $transaction 里混用 raw 和 upsert 时，报错会归到第一个元素上，
        //  之前那个 "Argument nickname is missing" 就是这么误导的）
        await this.prisma.client.$transaction(async (tx) => {
          const now = new Date();

          // 1) 旧名归档：只确保记录存在，**不动 lastSeenAt**。
          //
          //    原来这里写 `update: { lastSeenAt: new Date() }`，把旧名的
          //    最后使用时间刷成了「巡检时刻」——但语义上它是「最后一次用这个
          //    昵称打比赛的时间」。刷成 now 的后果是：旧名和新名的时间戳完全相同，
          //    按时间裁决谁是当前昵称时就分不出高低，只能靠 id 兜底。
          await tx.nicknameHistory.upsert({
            where: { pubgId_nickname: { pubgId: r.pubgId, nickname: r.nickname } },
            create: {
              pubgId: r.pubgId,
              nickname: r.nickname,
              firstSeenAt: now,
              lastSeenAt: now,
            },
            update: {},
          });

          // 2) 新名：lastSeenAt = now（首次观察到的时刻）
          //    天然晚于旧名的最后一场比赛时间，所以下面的按时间裁决一定选它。
          await tx.nicknameHistory.upsert({
            where: { pubgId_nickname: { pubgId: r.pubgId, nickname: cur } },
            create: { pubgId: r.pubgId, nickname: cur, firstSeenAt: now, lastSeenAt: now },
            update: { lastSeenAt: now },
          });

          // 3) 按时间裁决当前昵称（与分析管线共用同一套规则）
          for (const op of await refreshCurrentNicknameOps(tx, r.pubgId)) {
            await op;
          }

          // 4) 榜单/证据里到处在用 suspects.nickname，必须同步
          await tx.$executeRawUnsafe(
            `UPDATE sniper_suspects SET nickname = ? WHERE suspectUserId = ?`,
            cur,
            r.pubgId,
          );

          // 5) 巡检状态
          await tx.nicknameCheckState.upsert({
            where: { pubgId: r.pubgId },
            create: {
              pubgId: r.pubgId,
              nickname: cur,
              changedAt: new Date(),
              changeCount: 1,
            },
            update: { nickname: cur, changedAt: new Date(), changeCount: { increment: 1 } },
          });
        });
      }
    }

    // 统一回写巡检时间（没改名的也要记，否则下轮还是它）
    if (checkedIds.length) {
      const now = new Date();
      await this.prisma.$transaction(
        checkedIds.map((id) =>
          this.prisma.nicknameCheckState.upsert({
            where: { pubgId: id },
            create: { pubgId: id, nickname: '', lastCheckedAt: now },
            update: { lastCheckedAt: now },
          }),
        ),
      );
    }

    await this.prisma.scheduledTaskConfig.update({
      where: { type: 'nickname_refresh' },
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
  async resolveCategory(category: string): Promise<string[]> {
    if (category === 'death_note') {
      const rows = await this.prisma.deathNoteGeneration.findMany({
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
      const rows = await this.prisma.client.nicknameHistory.findMany({
        where: { isCurrent: true, pubgId: { not: { startsWith: 'Monster.' } } },
        select: { pubgId: true },
      });
      return rows.map((r) => r.pubgId);
    }

    return [];
  }

  /** 各类别的人数（给前端下拉显示） */
  async categorySizes(): Promise<Record<string, number>> {
    const [deathNote, sniperLeveled, rosterAll] = await Promise.all([
      this.prisma.client.deathNoteGeneration.count({ where: { isGenerated: true } }),
      this.prisma.client.sniperSuspect.count({
        where: { level: { in: ['alarm', 'watch', 'prelim'] } },
      }),
      this.prisma.client.nicknameHistory.count({
        where: { isCurrent: true, pubgId: { not: { startsWith: 'Monster.' } } },
      }),
    ]);
    return { death_note: deathNote, sniper_leveled: sniperLeveled, roster_all: rosterAll };
  }

  /** 读取配置，不存在则按默认值创建 */
  private async ensureConfig(type: string, defaultCron: string) {
    let cfg = await this.prisma.scheduledTaskConfig.findUnique({ where: { type } });
    if (!cfg) {
      cfg = await this.prisma.scheduledTaskConfig.create({
        data: { id: type, type, cron: defaultCron, enabled: true, scopeType: 'all' },
      });
    }
    return cfg;
  }

  /**
   * 按配置的范围解析要执行哪些用户。
   * all      → 所有已生成死亡笔记的用户
   * selected → 只跑 scopeUsers 里列出的 userId
   */
  async resolveTargetUsers(type = 'daily_incremental'): Promise<string[]> {
    const cfg = await this.ensureConfig(type, '0 * * * *');

    // 按类别取（category 模式）
    if (cfg.scopeType === 'category') {
      return this.resolveCategory(cfg.scopeCategory || 'death_note');
    }

    const all = await this.prisma.deathNoteGeneration.findMany({
      where: { isGenerated: true },
      select: { userId: true },
    });
    const allIds = all.map((x) => x.userId);

    if (cfg.scopeType !== 'selected' || !cfg.scopeUsers) return allIds;

    let picked: string[] = [];
    try {
      const parsed = JSON.parse(cfg.scopeUsers);
      if (Array.isArray(parsed)) picked = parsed.filter((x) => typeof x === 'string');
    } catch {
      /* 配置坏了就退回全部，避免静默一个都不跑 */
      return allIds;
    }
    // 只保留仍然有效的（用户可能已被删除）
    const valid = new Set(allIds);
    return picked.filter((id) => valid.has(id));
  }

  /** 管理端：列出所有定时任务配置（附带可选用户） */
  async listConfigs() {
    await Promise.all([
      this.ensureConfig('daily_incremental', '0 * * * *'),
      this.ensureConfig('nickname_refresh', '30 3 * * *'),
    ]);
    const configs = await this.prisma.scheduledTaskConfig.findMany({ orderBy: { type: 'asc' } });
    const users = await this.prisma.deathNoteGeneration.findMany({
      where: { isGenerated: true },
      select: { userId: true, isGenerated: true },
      orderBy: { createdAt: 'asc' },
    });
    // 昵称是用户看得懂的唯一标识，一次性取回来
    const nicknameById = new Map<string, string>();
    const dbUsers = await this.prisma.user.findMany({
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
        where: { level: { in: ['alarm', 'watch'] } },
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
    const checkedTotal = await this.prisma.client.nicknameCheckState.count();

    return {
      rosterTotal,
      checkedTotal,
      refreshBatchSize: 800,
      categories: await this.categorySizes(),
      // 每个任务支持的类别（前端据此过滤下拉选项）
      taskScopes: TASK_SCOPES,
      configs: configs.map((c) => ({
        type: c.type,
        cron: c.cron,
        enabled: c.enabled,
        scopeType: c.scopeType,
        scopeCategory: c.scopeCategory,
        scopeUsers: c.scopeUsers ? (JSON.parse(c.scopeUsers) as string[]) : [],
        lastRun: c.lastRun,
        running: this.isRunning(c.type),
      })),
      users: users.map((u) => ({
        userId: u.userId,
        nickname: nicknameById.get(u.userId) || u.userId.slice(0, 16),
      })),
    };
  }

  private isRunning(type: string): boolean {
    if (type === 'daily_incremental') return this.dailyIncrementalRunning;
    if (type === 'nickname_refresh') return this.nicknameRefreshRunning;
    return false;
  }

  /**
   * 管理端：更新配置并重建定时器。
   * cron 非法会抛错，避免存进去一个永远不触发的表达式。
   */
  async updateConfig(
    type: string,
    patch: {
      cron?: string;
      enabled?: boolean;
      scopeType?: string;
      scopeCategory?: string;
      scopeUsers?: string[];
    },
  ) {
    if (patch.cron) {
      try {
        // 构造一次来校验语法，CronJob 会抛 invalid cron
        new CronJob(patch.cron, () => undefined, null, false, 'Asia/Shanghai');
      } catch {
        throw new Error(`cron 表达式无效：${patch.cron}`);
      }
    }
    if (patch.scopeType && !['all', 'category', 'selected'].includes(patch.scopeType)) {
      throw new Error('scopeType 只能是 all / category / selected');
    }
    if (
      patch.scopeCategory &&
      !['death_note', 'sniper_leveled', 'roster_all'].includes(patch.scopeCategory)
    ) {
      throw new Error('scopeCategory 只能是 death_note / sniper_leveled / roster_all');
    }

    const data: Record<string, any> = {};
    if (patch.cron !== undefined) data.cron = patch.cron;
    if (patch.enabled !== undefined) data.enabled = patch.enabled;
    if (patch.scopeType !== undefined) data.scopeType = patch.scopeType;
    if (patch.scopeCategory !== undefined) data.scopeCategory = patch.scopeCategory;
    if (patch.scopeUsers !== undefined) data.scopeUsers = JSON.stringify(patch.scopeUsers);

    const cfg = await this.prisma.scheduledTaskConfig.update({ where: { type }, data });

    // 重建定时器：先停旧的，再按新配置决定是否注册
    this.cronJobs.get(type)?.stop();
    this.cronJobs.delete(type);
    if (cfg.enabled) {
      if (type === 'daily_incremental') this.scheduleDailyIncremental(cfg.cron);
      else if (type === 'nickname_refresh') this.scheduleNicknameRefresh(cfg.cron);
    }

    this.logger.log(
      `Scheduled task ${type} updated: cron=${cfg.cron} enabled=${cfg.enabled} scope=${cfg.scopeType}`,
    );
    return cfg;
  }

  /** 管理端：立即执行一次（不等待完成） */
  async runNow(type: string) {
    if (type === 'daily_incremental') {
      if (this.dailyIncrementalRunning) return { started: false, reason: 'already-running' };
      void this.executeDailyIncremental();
      return { started: true };
    }
    if (type === 'nickname_refresh') {
      // 走任务化入口，手动触发也会在任务页留下记录
      void this.refreshNicknamesTask();
      return { started: true };
    }
    return { started: false, reason: 'unknown-type' };
  }

  async executeDailyIncremental() {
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
      const userIds = await this.resolveTargetUsers('daily_incremental');
      const users = userIds.map((userId) => ({ userId }));

      this.logger.log(`Found ${users.length} users for daily incremental`);
      await this.resumeOrphanedTasks();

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
          const ret = (await (this.pubgDeathNoteService as any).incrementalUpdate(userId)) as {
            taskId?: string;
          };
          const taskId = ret?.taskId;
          if (!taskId) {
            failCount++;
            continue;
          }

          // 关键：等这个用户真正跑完，再进下一个。
          // 否则又退回"全部并发"的老问题。
          const outcome = await this.waitForTask(taskId, USER_INCREMENTAL_TIMEOUT_MS);
          if (outcome === 'completed') successCount++;
          else if (outcome === 'timeout') timeoutCount++;
          else failCount++;
        } catch (error) {
          this.logger.error(`Daily incremental failed for user ${userId}:`, error);
          failCount++;
        }
      }

      await this.prisma.scheduledTaskConfig.update({
        where: { type: 'daily_incremental' },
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
      if (task.status === 'failed' || task.status === 'cancelled') return 'failed';
    }
    this.logger.warn(`Task ${taskId} exceeded ${Math.round(timeoutMs / 60000)}min, cancelling`);
    await this.taskService.setTaskCancelled(taskId).catch(() => undefined);
    return 'timeout';
  }

  /**
   * 进程重启后清理上次遗留的增量任务。
   * 不清理的话 getRunningTask 会永远挡住这个用户（天天"跳过"）。
   */
  private async resumeOrphanedTasks(): Promise<void> {
    try {
      const stale = await this.prisma.task.findMany({
        where: {
          type: 'death_note_incremental_update',
          status: { in: ['pending', 'running'] },
        },
        select: { id: true },
      });
      if (!stale.length) return;
      this.logger.warn(`Cleaning ${stale.length} orphaned incremental tasks from previous run`);
      await this.prisma.task.updateMany({
        where: { id: { in: stale.map((t) => t.id) } },
        data: {
          status: 'failed',
          error: '进程重启导致任务中断（下次触发会重新执行）',
          completedAt: new Date(),
        },
      });
    } catch (e) {
      this.logger.warn(`resumeOrphanedTasks failed: ${(e as Error)?.message ?? e}`);
    }
  }

}
