import { Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { DeathNoteGeneratorService } from '../death-note/generation/generation.service';
import { DeathNoteGenerationService } from '../death-note/generation/record.service';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TaskService } from '../task/task.service';
import { runWithTaskOrigin } from '../task/task-origin';
import { cache } from '../common/cache.utils';

@Injectable()
export class AppBootstrapService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly taskService: TaskService,
    private readonly pubgDeathNoteService: DeathNoteGeneratorService,
    private readonly generationService: DeathNoteGenerationService,
    private readonly logger: DualOutputLoggerService,
  ) {}

  async onModuleInit() {
    // 顺序很重要：先把上次残留的 running 标掉，再谈别的
    await this.failInterruptedTasks();
    // 旧版本「取消任务」不收尾工作项，这里补一次（幂等，之后 cancelTask 自己会做）
    const skipped = await this.taskService.skipPendingItemsForClosedTasks();
    if (skipped > 0) {
      this.logger.log(
        `清理已取消任务遗留的工作项：${skipped} 条标为跳过`,
        'Bootstrap',
      );
    }
    await this.cleanupStaleTasks();
    await this.purgeOldTasks();
    await this.resumeIncompleteTasks();
    this.startCacheSweeper();
    this.startTaskPurger();
  }

  /**
   * 启动时把所有「还在 running」的任务标为中断。
   *
   * ## 为什么不能只靠 `cleanupStaleTasks`
   *
   * 那个方法要求「心跳超过 5 分钟」。但重启的瞬间心跳才几秒前 ——
   * 于是刚被进程重启杀掉的任务**恰好逃过检查**，之后再也没有机会被清理
   * （`cleanupStaleTasks` 只在启动时跑一次）。
   *
   * 实测事故：2026-11-23 17:48 重启服务，一条 reparse_all 的心跳停在
   * 17:48:23，任务状态却一直是 running。用户在页面上看到「运行中 37%」，
   * 实际三个小时零推进 —— 因为消费循环随进程一起没了。
   *
   * ## 判据用什么
   *
   * **不用心跳，用「进程刚启动」这个事实**：
   * 单进程部署下，进程重启就意味着所有 in-process 的任务必然已死。
   * 这比「多久没心跳」更直接、更不可能误判。
   *
   * ## 队列保留
   *
   * 只改任务和工作项的状态，**不删 `task_items`** —— 里面的 pending
   * 是宝贵进度，重跑时可以据此跳过已完成的场次。
   */
  private async failInterruptedTasks(): Promise<void> {
    const taskResult = await this.prisma.client.task.updateMany({
      where: { status: { in: ['running', 'pending'] } },
      data: {
        status: 'failed',
        error: '服务重启，任务被中断（消费循环随进程结束）',
        completedAt: new Date(),
      },
    });

    // 工作项同理：标成 failed 而不是删掉，保留「做到哪了」的信息
    const itemResult = await this.prisma.client.taskItem.updateMany({
      where: { status: 'running' },
      data: {
        status: 'failed',
        error: '服务重启，工作项中断',
        finishedAt: new Date(),
      },
    });

    if (taskResult.count > 0 || itemResult.count > 0) {
      this.logger.log(
        `中断清理：${taskResult.count} 个任务 / ${itemResult.count} 个工作项标记为失败（队列保留可续跑）`,
        'Bootstrap',
      );
    }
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

      // 按条数裁剪「涨得比时间快」的类型。
      //
      // `purgeOldTasks` 只清 30 天前的，而 `sync_local_matches` 一天能攒上百条
      // （每扫一次目录一条），30 天窗口内就够把任务列表淹掉了。
      //
      // 只列无 TaskItem 的类型 —— 有明细的（如 pipeline_analyze）按时间清就好。
      const TRIM_RULES: Array<
        [Parameters<typeof this.taskService.trimByType>[0], number]
      > = [
        ['sync_local_matches', 20],
        ['nickname_refresh', 20],
        // 每小时一条：30 天各约 720 条，不裁会把任务列表淹掉
        ['clan_refresh', 20],
        ['daily_incremental_batch', 20],
      ];
      for (const [type, keep] of TRIM_RULES) {
        await this.taskService.trimByType(type, keep);
      }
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
    const timer = setInterval(
      () => void this.purgeOldTasks(),
      6 * 60 * 60 * 1000,
    );
    timer.unref?.();
  }

  /**
   * 清理残留的运行中任务
   */
  private async cleanupStaleTasks(): Promise<void> {
    const cleanedCount = await this.taskService.cleanupStaleTasks();

    if (cleanedCount > 0) {
      this.logger.log(
        `Cleaned up ${cleanedCount} stale running tasks`,
        'Bootstrap',
      );
    }
  }

  /**
   * 恢复未完成的死亡笔记生成任务
   */
  private async resumeIncompleteTasks(): Promise<void> {
    const generations = await this.generationService.findAll();
    const incompleteGenerations = generations.filter((g) => !g.isGenerated);

    if (incompleteGenerations.length === 0) {
      this.logger.log('No incomplete generations to resume', 'Bootstrap');
      return;
    }

    this.logger.log(
      `Found ${incompleteGenerations.length} incomplete generations, resuming...`,
      'Bootstrap',
    );

    for (const generation of incompleteGenerations) {
      try {
        await this.resumeSingleUser(generation.userId);
      } catch (error) {
        this.logger.error(
          `Failed to resume user ${generation.userId}:`,
          error,
          'Bootstrap',
        );
      }
    }
  }

  /**
   * 恢复单个用户的生成任务。
   *
   * 判据是「有没有生成任务留下的 `task_items`」（2026-12-16 起队列是唯一进度来源，
   * `DeathNoteProgress` 已删除）：
   * - 有 → 说明生成真的跑到一半，可以接着跑
   * - 没有 → 只是 `init` 建了记录还没开始生成，不能替用户自动开始（会凭空下载几千场）
   */
  private async resumeSingleUser(userId: string): Promise<void> {
    const resumable =
      await this.pubgDeathNoteService.hasResumableGeneration(userId);

    if (!resumable) {
      this.logger.warn(
        `No resumable task_items for user ${userId}, waiting for user to retry`,
        'Bootstrap',
      );
      return;
    }

    this.logger.log(`Resuming user ${userId} from task_items`, 'Bootstrap');

    const hasRunning = await this.taskService.getRunningTask(userId);
    if (hasRunning) {
      this.logger.log(
        `User ${userId} already has running task, skipping`,
        'Bootstrap',
      );
      return;
    }

    await runWithTaskOrigin({ trigger: 'resume' }, () =>
      (this.pubgDeathNoteService as any).resumeGeneration(userId),
    );
    this.logger.log(`Created resume task for user ${userId}`, 'Bootstrap');
  }
}
