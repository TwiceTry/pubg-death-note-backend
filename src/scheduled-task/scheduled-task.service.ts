import { Injectable, OnModuleInit } from '@nestjs/common';
import { CronJob } from 'cron';
import { PrismaService } from '../prisma/prisma.service';
import { TaskService, TaskResult } from '../task/task.service';
import { PubgDeathNoteService } from '../pubg/pubg-death-note.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { PubgApiService } from '../pubg/pubg-api.service';

@Injectable()
export class ScheduledTaskService implements OnModuleInit {
  private cronJobs: Map<string, CronJob> = new Map();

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
          cron: '0 2 * * *',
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
        data: { id: 'nickname_refresh', type: 'nickname_refresh', cron: '0 3 * * *', enabled: true },
      });
    }
    if (nickCfg.enabled) {
      this.scheduleNicknameRefresh(nickCfg.cron);
    }

    this.logger.log('Scheduled tasks initialized completed');
  }

  private scheduleDailyIncremental(cron: string) {
    const job = new CronJob(cron, async () => {
      await this.executeDailyIncremental();
    }, null, false, 'Asia/Shanghai');

    job.start();
    this.cronJobs.set('daily_incremental', job);

    this.logger.log(`Daily incremental task scheduled with cron: ${cron}`);
  }

  private scheduleNicknameRefresh(cron: string) {
    const job = new CronJob(
      cron,
      async () => {
        await this.executeNicknameRefresh();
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
  async executeNicknameRefresh(): Promise<{ changed: number; checked: number }> {
    const started = Date.now();
    const target = await this.prisma.sniperTarget.findFirst({ select: { id: true, nickname: true } });
    if (!target) return { changed: 0, checked: 0 };

    const rows = await this.prisma.sniperSuspect.findMany({
      where: { targetId: target.id, level: { in: ['alarm', 'watch'] } },
      select: { id: true, suspectUserId: true, nickname: true, level: true },
    });
    this.logger.log(`Nickname refresh: ${rows.length} suspects for ${target.nickname}`);

    let changed = 0;
    const BATCH = 10;
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH);
      let players: Array<{ id: string; name: string }> = [];
      try {
        players = await this.pubgApi.getPlayersByAccountIds(batch.map((r) => r.suspectUserId));
      } catch (e) {
        this.logger.warn(`Nickname refresh batch failed: ${(e as Error)?.message ?? e}`);
        continue;
      }
      const byId = new Map(players.map((p) => [p.id, p.name]));

      for (const r of batch) {
        const cur = byId.get(r.suspectUserId);
        if (!cur || cur === r.nickname) continue;
        changed++;
        this.logger.log(`Nickname changed: ${r.nickname} -> ${cur} (${r.level})`);
        await this.prisma.$transaction([
          // 旧名入历史，否则改完就永远找不回来了
          this.prisma.nicknameHistory.upsert({
            where: { pubgId_nickname: { pubgId: r.suspectUserId, nickname: r.nickname } },
            create: { pubgId: r.suspectUserId, nickname: r.nickname },
            update: { lastSeenAt: new Date() },
          }),
          this.prisma.sniperSuspect.update({ where: { id: r.id }, data: { nickname: cur } }),
          this.prisma.nicknameHistory.upsert({
            where: { pubgId_nickname: { pubgId: r.suspectUserId, nickname: cur } },
            create: { pubgId: r.suspectUserId, nickname: cur },
            update: { lastSeenAt: new Date() },
          }),
        ]);
      }
    }

    await this.prisma.scheduledTaskConfig.update({
      where: { type: 'nickname_refresh' },
      data: { lastRun: new Date() },
    });

    this.logger.log(
      `Nickname refresh done: checked ${rows.length}, changed ${changed}, ${((Date.now() - started) / 1000).toFixed(0)}s`,
    );
    return { changed, checked: rows.length };
  }

  async executeDailyIncremental() {
    this.logger.log('Starting daily incremental task...');

    try {
      const users = await this.prisma.deathNoteGeneration.findMany({
        where: {
          isGenerated: true,
        },
        select: { userId: true },
      });

      this.logger.log(`Found ${users.length} users for daily incremental`);

      let successCount = 0;
      let skipCount = 0;
      let failCount = 0;

      for (const { userId } of users) {
        try {
          const hasRunning = await this.taskService.getRunningTask(userId);
          if (hasRunning) {
            this.logger.log(`User ${userId} has running task, skipping`);
            skipCount++;
            continue;
          }

          await (this.pubgDeathNoteService as any).incrementalUpdate(userId);

          successCount++;
        } catch (error) {
          this.logger.error(`Daily incremental failed for user ${userId}:`, error);
          failCount++;
        }
      }

      await this.prisma.scheduledTaskConfig.update({
        where: { type: 'daily_incremental' },
        data: {
          lastRun: new Date(),
        },
      });

      this.logger.log(`Daily incremental completed: ${successCount} success, ${skipCount} skipped, ${failCount} failed`);
    } catch (error) {
      this.logger.error('Daily incremental task failed:', error);
    }
  }
}
