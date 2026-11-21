import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { PubgDeathNoteService } from '../pubg/pubg-death-note.service';
import { DeathNoteProgressService } from '../pubg/pubg-death-note-progress.service';
import { DeathNoteGenerationService } from '../pubg/death-note-generation.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TaskService } from '../task/task.service';
import { cache } from './cache.utils';

@Injectable()
export class AppBootstrapService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly taskService: TaskService,
    private readonly pubgDeathNoteService: PubgDeathNoteService,
    private readonly progressService: DeathNoteProgressService,
    private readonly generationService: DeathNoteGenerationService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  async onModuleInit() {
    await this.cleanupStaleTasks();
    await this.purgeOldTasks();
    await this.resumeIncompleteTasks();
    this.startCacheSweeper();
    this.startTaskPurger();
  }

  /**
   * 每 60 秒清一次过期缓存。
   *
   * 只靠 get() 惰性删除不够：一个 key 没人再访问，它的过期数据就永远留着。
   * 死亡笔记缓存一条 1~4MB，实测打 12 个不同日期区间就涨 49MB 且不回落。
   */
  private startCacheSweeper(): void {
    const timer = setInterval(() => {
      const removed = cache.sweep();
      if (removed > 0) {
        const st = cache.stats();
        this.logger.log(
          `Cache swept ${removed} entries (now ${st.entries} entries, ~${Math.round(st.bytes / 1024 / 1024)}MB)`,
          'Bootstrap',
        );
      }
    }, 60000);
    timer.unref?.();
  }

  /**
   * 删掉 30 天前的历史任务记录。
   *
   * `death_note_incremental_update` 每小时一条 —— 一年 8760 行；加上各种
   * 重解析，`tasks` 会持续膨胀，管理端的分页 COUNT 和类型筛选都越来越贵。
   */
  private async purgeOldTasks(): Promise<void> {
    try {
      await this.taskService.purgeOldTasks(30);
    } catch (e) {
      this.logger.warn?.(
        `Purge old tasks failed: ${(e as Error)?.message ?? e}`,
        'Bootstrap',
      );
    }
  }

  /**
   * 每 6 小时清一次旧任务。
   *
   * 只在启动时清不够：服务连续跑几周，中间产生的增量更新任务就一直堆着。
   */
  private startTaskPurger(): void {
    const timer = setInterval(() => void this.purgeOldTasks(), 6 * 60 * 60 * 1000);
    timer.unref?.();
  }

  /**
   * 清理残留的运行中任务
   */
  private async cleanupStaleTasks(): Promise<void> {
    const cleanedCount = await this.taskService.cleanupStaleTasks();

    if (cleanedCount > 0) {
      this.logger.log(`Cleaned up ${cleanedCount} stale running tasks`, 'Bootstrap');
    }
  }

  /**
   * 恢复未完成的死亡笔记生成任务
   */
  private async resumeIncompleteTasks(): Promise<void> {
    const generations = await this.generationService.findAll();
    const incompleteGenerations = generations.filter(g => !g.isGenerated);

    if (incompleteGenerations.length === 0) {
      this.logger.log('No incomplete generations to resume', 'Bootstrap');
      return;
    }

    this.logger.log(`Found ${incompleteGenerations.length} incomplete generations, resuming...`, 'Bootstrap');

    for (const generation of incompleteGenerations) {
      try {
        await this.resumeSingleUser(generation.userId);
      } catch (error) {
        this.logger.error(`Failed to resume user ${generation.userId}:`, error, 'Bootstrap');
      }
    }
  }

  /**
   * 恢复单个用户的生成任务
   */
  private async resumeSingleUser(userId: string): Promise<void> {
    const progress = await this.progressService.getProgress(userId);

    if (!progress) {
      this.logger.warn(`No progress record for user ${userId}, waiting for user to retry`, 'Bootstrap');
      return;
    }

    const processedCount = progress.processedMatches.length;
    this.logger.log(`Resuming user ${userId}: ${processedCount} matches already processed`, 'Bootstrap');

    const hasRunning = await this.taskService.getRunningTask(userId);
    if (hasRunning) {
      this.logger.log(`User ${userId} already has running task, skipping`, 'Bootstrap');
      return;
    }

    await (this.pubgDeathNoteService as any).resumeGeneration(userId);
    this.logger.log(`Created resume task for user ${userId}`, 'Bootstrap');
  }
}
