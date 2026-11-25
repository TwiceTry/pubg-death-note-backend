// src/task/task.service.ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TaskType } from './task.types';
import { safeJsonParse } from '../common/safe-json';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TASK } from '../constants';
import { taskProgress, TaskProgressDetail } from './task-progress.registry';

export enum TaskStatus {
  PENDING = 'pending',
  RUNNING = 'running',
  COMPLETED = 'completed',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
}

export interface TaskResult {
  success: boolean;
  message: string;
  [key: string]: any;
}

export interface TaskInfo {
  id: string;
  type: string;
  userId: string | null;
  status: TaskStatus;
  progress: number;
  heartbeat: Date | null;
  /**
   * 任务参数（已解析成对象，没有则 null）。
   *
   * 目前只有 `pipeline_analyze` 会用：`{ scope, targetId, matchIds, stages,
   * skip, rebuild }`。任务列表靠它区分「这个解析管线到底跑了什么」——
   * 否则一排「解析管线」看不出谁是谁。
   */
  params: any;
  result: any;
  error: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

@Injectable()
export class TaskService {
  constructor(
    private prisma: PrismaService,
    private logger: DualOutputLoggerService,
  ) {}

  /**
   * 把库里的 `result`（TEXT，存的是 JSON 字符串）安全地解析出来。
   *
   * **为什么要 try/catch**：`result` 是自由 TEXT，任何一处写入塞了非 JSON
   * （历史上调试时手改过、或者将来某个任务忘了 `JSON.stringify`），
   * 裸 `JSON.parse` 会让整个任务列表接口 500 —— 而列表页完全无法自我恢复，
   * 因为获取列表这个动作本身就炸了。
   *
   * 一条脏数据不该拖垮整页。解析失败返回 null，前端显示「—」即可。
   * 实测当前 507 行全是合法 JSON，但这是运气，不是保证。
   */
  private parseResult(raw: string | null): any {
    return safeJsonParse<any>(raw, null);
  }

  /**
   * 将 Prisma Task 对象转换为 TaskInfo
   */
  private mapTaskToInfo(task: any): TaskInfo {
    return {
      id: task.id,
      type: task.type,
      userId: task.userId,
      status: task.status,
      progress: task.progress,
      heartbeat: task.heartbeat,
      params: safeJsonParse<any>(task.params, null),
      result: this.parseResult(task.result),
      error: task.error,
      startedAt: task.startedAt,
      completedAt: task.completedAt,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }

  /**
   * 创建新任务
   * @param type 任务类型
   * @param userId 关联的用户ID（可选）
   * @returns 任务ID
   */
  async createTask(type: TaskType, userId?: string): Promise<string> {
    const task = await this.prisma.task.create({
      data: {
        type,
        userId,
        status: TaskStatus.PENDING,
        progress: 0,
      },
    });

    this.logger.task(
      `Created task ${task.id} with type ${type}${userId ? ` for user ${userId}` : ''}`,
    );
    return task.id;
  }

  /**
   * 更新任务状态
   * @param taskId 任务ID
   * @param status 状态
   * @param progress 进度（可选）
   * @param error 错误信息（可选，当状态为 FAILED 时）
   */
  async updateTaskStatus(
    taskId: string,
    status: TaskStatus,
    progress?: number,
    error?: string,
  ): Promise<void> {
    if (await this.isTaskCancelled(taskId)) return;

    const updateData: any = { status };
    if (progress !== undefined) {
      updateData.progress = progress;
    }
    if (error) {
      updateData.error = error;
    }

    if (status === TaskStatus.RUNNING && !updateData.startedAt) {
      updateData.startedAt = new Date();
    }

    if (
      status === TaskStatus.COMPLETED ||
      status === TaskStatus.FAILED ||
      status === TaskStatus.CANCELLED
    ) {
      updateData.completedAt = new Date();
    }

    await this.prisma.task.update({
      where: { id: taskId },
      data: updateData,
    });

    // 终态之后阶段明细就没意义了，立刻释放
    if (
      status === TaskStatus.COMPLETED ||
      status === TaskStatus.FAILED ||
      status === TaskStatus.CANCELLED
    ) {
      taskProgress.clear(taskId);
    }
  }

  /**
   * 设置任务为待执行
   * @param taskId 任务ID
   */
  async setTaskPending(taskId: string): Promise<void> {
    await this.updateTaskStatus(taskId, TaskStatus.PENDING);
  }

  /**
   * 设置任务为运行中
   * @param taskId 任务ID
   * @param progress 进度（可选）
   */
  async setTaskRunning(taskId: string, progress?: number): Promise<void> {
    await this.updateTaskStatus(taskId, TaskStatus.RUNNING, progress);
  }

  /**
   * 设置任务为已完成
   * @param taskId 任务ID
   * @param progress 进度（可选）
   */
  async setTaskCompleted(taskId: string, progress?: number): Promise<void> {
    await this.updateTaskStatus(taskId, TaskStatus.COMPLETED, progress);
  }

  /**
   * 设置任务为失败
   * @param taskId 任务ID
   * @param error 错误信息
   */
  async setTaskFailed(taskId: string, error?: string): Promise<void> {
    await this.updateTaskStatus(taskId, TaskStatus.FAILED, undefined, error);
  }

  /**
   * 设置任务为已取消
   * @param taskId 任务ID
   */
  async setTaskCancelled(taskId: string): Promise<void> {
    await this.updateTaskStatus(taskId, TaskStatus.CANCELLED);
  }

  /**
   * 更新任务进度。
   *
   * @param detail 可选阶段明细（`phase` + `done/total`）。只写进程内注册表，
   *               不进库 —— 它只在一秒内有意义，落库只会变成垃圾数据。
   *               见 `task-progress.registry.ts` 的取舍说明。
   */
  async updateProgress(
    taskId: string,
    progress: number,
    detail?: { phase: string; done?: number; total?: number },
  ): Promise<void> {
    if (await this.isTaskCancelled(taskId)) return;

    if (detail)
      taskProgress.set(taskId, detail.phase, detail.done, detail.total);

    // 顺手续心跳。
    //
    // `heartbeat` 原来只在 `setTaskRunning` 时写一次，之后永不更新
    // （`updateHeartbeat()` 定义了但全项目没人调）。
    // 也就是说：一个正常跑 2 小时的任务，它的 heartbeat 一直是 2 小时前的值 ——
    // 任何一次 `cleanupStaleTasks()` 都会把它误判成「崩溃」并标 failed。
    //
    // 现在借着本来就要写的这条 UPDATE 一起刷新，不增加往返。
    // 调用方只要每处理一场就 `updateProgress`，心跳自然不会过期。
    // 兜底：NaN / Infinity 会被 JSON 序列化成 null，Prisma 报
    // `Argument 'progress' is missing`，把整个任务打成 failed。
    // 进度算错不该让任务失败 —— 退化成 0。
    const safeProgress = Number.isFinite(progress)
      ? Math.max(0, Math.min(100, progress))
      : 0;

    await this.prisma.task.update({
      where: { id: taskId },
      data: { progress: safeProgress, heartbeat: new Date() },
    });
  }

  /** 取某个任务的阶段明细（进程内，重启后为空） */
  getProgressDetail(taskId: string): TaskProgressDetail | null {
    return taskProgress.get(taskId);
  }

  /**
   * 更新任务心跳
   * @param taskId 任务ID
   */
  async updateHeartbeat(taskId: string): Promise<void> {
    if (await this.isTaskCancelled(taskId)) return;

    await this.prisma.task.update({
      where: { id: taskId },
      data: { heartbeat: new Date() },
    });
  }

  /**
   * 获取用户「未结束」的任务（pending 或 running）。
   *
   * **必须包含 pending**：装饰器是 `createTask(PENDING)` → `setTaskRunning`，
   * 两步之间有一个真实的时间窗（要建对象、注入上下文）。只查 RUNNING 时，
   * 在这个窗口里双击「增量」会创建出两个任务，随后两个都跑，
   * 同一批比赛被解析两遍。
   */
  async getRunningTask(userId: string): Promise<TaskInfo | null> {
    const task = await this.prisma.task.findFirst({
      where: {
        userId,
        status: { in: [TaskStatus.PENDING, TaskStatus.RUNNING] },
      },
      orderBy: { createdAt: 'desc' },
    });

    return task ? this.mapTaskToInfo(task) : null;
  }

  /**
   * 取消用户所有未结束的任务
   * @param userId 用户ID
   * @returns 取消的任务数量
   */
  async cancelRunningTasks(userId: string): Promise<number> {
    const result = await this.prisma.task.updateMany({
      where: {
        userId,
        status: { in: [TaskStatus.PENDING, TaskStatus.RUNNING] },
      },
      data: {
        status: TaskStatus.CANCELLED,
        completedAt: new Date(),
      },
    });
    return result.count;
  }

  /**
   * 所有未结束的任务（管理端「进行中任务」入口）。
   *
   * 前端原来只能拿着自己的 taskId 每秒轮询 `/tasks/:id`，一旦离开页面
   * 那个 setInterval 就被销毁 —— 40 分钟的同步切个页就再也看不到进度。
   * 有了这个接口，任务中心可以跨页面常驻。
   *
   * 附带进程内的阶段明细（`phase / done / total`），以及「心跳是否已经陈旧」，
   * 让前端能区分「在跑」和「卡住但还没到超时阈值」。
   */
  async getActiveTasks(): Promise<
    Array<
      TaskInfo & {
        phase?: string;
        done?: number;
        total?: number;
        elapsedMs: number;
        heartbeatAgeMs: number | null;
      }
    >
  > {
    const tasks = await this.prisma.task.findMany({
      where: { status: { in: [TaskStatus.PENDING, TaskStatus.RUNNING] } },
      orderBy: { createdAt: 'asc' },
      take: 50,
    });

    const now = Date.now();
    return tasks.map((task) => {
      const info = this.mapTaskToInfo(task);
      const detail = taskProgress.get(task.id);
      const startedAt = task.startedAt ?? task.createdAt;
      const heartbeat = task.heartbeat
        ? new Date(task.heartbeat).getTime()
        : null;
      return {
        ...info,
        phase: detail?.phase,
        done: detail?.done,
        total: detail?.total,
        elapsedMs: Math.max(0, now - new Date(startedAt).getTime()),
        heartbeatAgeMs:
          heartbeat === null ? null : Math.max(0, now - heartbeat),
      };
    });
  }

  /**
   * 请求取消一个任务。
   *
   * 只是把库里状态改成 `cancelled`，真正的停止由执行侧完成：
   *   · 装饰器每秒轮询一次 `isTaskCancelled` → `AbortController.abort()`
   *   · 业务循环里 `getCurrentTaskContext().checkCancelled()` 抛 AbortError
   *   · `executeTask` 捕获后看到已是 cancelled，就不再写结果
   *
   * 因此取消是**协作式**的：正在跑的那一场会跑完，下一场开始前停下。
   */
  /**
   * 暂停 / 继续。
   *
   * 与取消的**本质区别**：暂停是可逆的。
   *
   * · 取消 → `AbortController.abort()`，任务终止，不可恢复
   * · 暂停 → 只是把 `paused` 置位，`TaskRunner` 不再取下一个工作项；
   *          队列里的 pending 全部保留，随时可以继续
   *
   * 暂停语义：**当前工作项跑完再停**，不中断正在执行的那一场。
   * 中断 `JSON.parse` 没有意义（同步原子操作），而且写一半的状态会让
   * 下一步数据不一致。
   *
   * 状态写 DB 而不是内存：重启后暂停应该还在 —— 否则用户点过暂停的任务
   * 会因为进程重启自己又跑起来。
   */
  async setPaused(
    taskId: string,
    paused: boolean,
  ): Promise<{ ok: boolean; reason?: string; task?: TaskInfo }> {
    const task = await this.prisma.task.findUnique({ where: { id: taskId } });
    if (!task) return { ok: false, reason: 'not_found' };

    // 只有还在跑的才谈得上暂停；已完成/失败/取消的没有可暂停的东西
    if (
      task.status !== TaskStatus.PENDING &&
      task.status !== TaskStatus.RUNNING
    ) {
      return {
        ok: false,
        reason: 'not_running',
        task: this.mapTaskToInfo(task),
      };
    }

    const updated = await this.prisma.task.update({
      where: { id: taskId },
      data: { paused },
    });
    return { ok: true, task: this.mapTaskToInfo(updated) };
  }

  async requestCancel(
    taskId: string,
  ): Promise<
    | { ok: true; task: TaskInfo }
    | { ok: false; reason: 'not_found' | 'already_finished'; task?: TaskInfo }
  > {
    const task = await this.prisma.task.findUnique({ where: { id: taskId } });
    if (!task) return { ok: false, reason: 'not_found' };

    const info = this.mapTaskToInfo(task);
    if (
      task.status !== TaskStatus.PENDING &&
      task.status !== TaskStatus.RUNNING
    ) {
      return { ok: false, reason: 'already_finished', task: info };
    }

    const updated = await this.prisma.task.update({
      where: { id: taskId },
      data: { status: TaskStatus.CANCELLED, completedAt: new Date() },
    });
    taskProgress.clear(taskId);
    this.logger.task(`Task ${taskId} cancelled by admin request`);
    return { ok: true, task: this.mapTaskToInfo(updated) };
  }

  /**
   * 获取任务状态
   * @param taskId 任务ID
   * @returns 任务状态
   */
  private async getTaskStatus(taskId: string): Promise<TaskStatus | null> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
      select: { status: true },
    });
    return (task?.status as TaskStatus | null) ?? null;
  }

  /**
   * 检查任务是否已被取消
   * @param taskId 任务ID
   * @returns 是否已取消
   */
  async isTaskCancelled(taskId: string): Promise<boolean> {
    return (await this.getTaskStatus(taskId)) === TaskStatus.CANCELLED;
  }

  /**
   * 清理超时的运行任务
   * @param timeoutMs 超时时间（毫秒），默认 5 分钟
   * @returns 清理的任务数量
   */
  async cleanupStaleTasks(
    timeoutMs: number = TASK.STALE_TIMEOUT_MS,
  ): Promise<number> {
    const threshold = new Date(Date.now() - timeoutMs);

    const staleTasks = await this.prisma.task.findMany({
      where: {
        status: TaskStatus.RUNNING,
        OR: [
          { heartbeat: { lt: threshold } },
          {
            AND: [{ heartbeat: null }, { startedAt: { lt: threshold } }],
          },
        ],
      },
    });

    if (staleTasks.length > 0) {
      await this.prisma.task.updateMany({
        where: {
          id: { in: staleTasks.map((t) => t.id) },
        },
        data: {
          status: TaskStatus.FAILED,
          error: 'Task heartbeat timeout, possible crash',
          completedAt: new Date(),
        },
      });

      this.logger.log(`Cleaned up ${staleTasks.length} stale running tasks`);
    }

    // 卡住的 PENDING 也要清：它们从未开始（进程在入队后崩了），
    // 原来只处理 RUNNING，导致这类任务永远堆在开头的"进行中"里。
    // 判据用 createdAt —— pending 阶段还没有 startedAt。
    const stalePending = await this.prisma.task.findMany({
      where: { status: TaskStatus.PENDING, createdAt: { lt: threshold } },
      select: { id: true },
    });
    if (stalePending.length > 0) {
      await this.prisma.task.updateMany({
        where: { id: { in: stalePending.map((t) => t.id) } },
        data: {
          status: TaskStatus.FAILED,
          error: '任务在队列中滞留过久，可能服务重启导致丢失',
          completedAt: new Date(),
        },
      });
      this.logger.log(`Cleaned up ${stalePending.length} stale pending tasks`);
    }

    return staleTasks.length + stalePending.length;
  }

  /**
   * 完成任务并记录业务数据
   * @param taskId 任务ID
   * @param message 完成消息
   * @param data 业务数据（JSON 格式，可包含 matchCount 等）
   */
  /**
   * 删除过期的历史任务记录。
   *
   * ## 为什么要清
   *
   * `tasks` 会一直长：实测 5 天 560 行，其中 265 行是每小时的
   * `death_note_incremental_update`。按这个速度一年 4 万行 —— 单表本身
   * 不慢，但管理端「任务列表」的分页 COUNT 和类型筛都会越来越贵。
   *
   * ## 只删「已经结束」的
   *
   * `running` / `pending` 一律不动 —— 它们可能是正在跑的任务，
   * 也可能是卡死的（那种由 `cleanupStaleTasks` 先改成 failed，下次再清）。
   *
   * 时间基准用 `COALESCE(completedAt, updatedAt)`：
   *   · 正常结束的看 `completedAt`
   *   · 被取消/异常终止可能没有 `completedAt`，退到 `updatedAt`
   *
   * @param retentionDays 保留天数，默认 30
   * @returns 删除行数
   */
  async purgeOldTasks(retentionDays = 30): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
    const r = await this.prisma.task.deleteMany({
      where: {
        status: {
          in: [TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED],
        },
        OR: [
          { completedAt: { lt: cutoff } },
          { completedAt: null, updatedAt: { lt: cutoff } },
        ],
      },
    });
    if (r.count > 0) {
      this.logger.log(
        `Purged ${r.count} task records older than ${retentionDays} days`,
      );
    }
    return r.count;
  }

  async completeTaskWithData(
    taskId: string,
    message: string,
    data: Record<string, any>,
  ): Promise<void> {
    await this.setTaskResult(taskId, {
      success: true,
      message,
      data,
    });
  }

  /**
   * 设置任务结果（成功或失败）
   * @param taskId 任务ID
   * @param result 结果数据
   */
  async setTaskResult(taskId: string, result: TaskResult): Promise<void> {
    // 成功路径直接改库（不走 updateTaskStatus，要整块写 result），
    // 阶段明细得在这里单独释放，否则会一直留到进程重启。
    taskProgress.clear(taskId);

    if (result.success) {
      await this.prisma.task.update({
        where: { id: taskId },
        data: {
          status: TaskStatus.COMPLETED,
          progress: 100,
          completedAt: new Date(),
          result: JSON.stringify(result),
        },
      });
    } else {
      await this.setTaskFailed(taskId, result.message);
    }
  }

  /**
   * 获取任务详细信息
   * @param taskId 任务ID
   * @returns 任务信息
   */
  async getTask(taskId: string): Promise<TaskInfo | null> {
    const task = await this.prisma.task.findUnique({
      where: { id: taskId },
    });

    return task ? this.mapTaskToInfo(task) : null;
  }

  /**
   * 获取所有任务列表（分页）
   * @param page 页码（从1开始）
   * @param limit 每页数量
   * @param types 任务类型筛选（可选）
   */
  async getAllTasks(page = 1, limit = 20, types?: string[], status?: string) {
    const where: any = {};

    if (types && types.length > 0) {
      where.type = { in: types };
    }
    // 按状态筛：1363 条历史失败会把正常任务淹掉，必须能只看某一类
    if (status && status !== 'all') {
      where.status = status;
    }

    const [tasks, total] = await Promise.all([
      this.prisma.task.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.task.count({ where }),
    ]);

    // 各状态的条数（给页签上的数字用）
    const grouped = await this.prisma.task.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const counts: Record<string, number> = {};
    for (const g of grouped) counts[g.status] = g._count._all;

    return {
      tasks: tasks.map((task) => this.mapTaskToInfo(task)),
      total,
      counts,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * 获取全局最新任务（不关联用户，用于 reparse_all 等全局任务）
   * @param types 任务类型筛选（可选）
   */
  async getLatestGlobalTask(types?: string[]) {
    const where: any = {};

    if (types && types.length > 0) {
      where.type = { in: types };
    }

    const task = await this.prisma.task.findFirst({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return task ? this.mapTaskToInfo(task) : null;
  }

  /**
   * 根据用户ID和任务类型获取最新任务
   * @param userId 用户ID
   * @param types 任务类型列表（可选）
   * @returns 最新任务信息
   */
  async getLatestTaskByUserId(
    userId: string,
    types?: string[],
  ): Promise<TaskInfo | null> {
    const where: any = { userId };

    if (types && types.length > 0) {
      where.type = { in: types };
    }

    const task = await this.prisma.task.findFirst({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return task ? this.mapTaskToInfo(task) : null;
  }

  /**
   * 根据用户ID获取任务列表
   * @param userId 用户ID
   * @param types 任务类型列表（可选）
   * @returns 任务列表
   */
  async getTasksByUserId(
    userId: string,
    types?: string[],
  ): Promise<TaskInfo[]> {
    const where: any = { userId };

    if (types && types.length > 0) {
      where.type = { in: types };
    }

    const tasks = await this.prisma.task.findMany({
      where,
      orderBy: { createdAt: 'desc' },
    });

    return tasks.map((task) => this.mapTaskToInfo(task));
  }

  /**
   * 获取已完成的死亡笔记任务（用于计算预估耗时）
   * @returns 任务列表，包含开始时间、完成时间和结果
   */
  async getCompletedDeathNoteTasks(): Promise<
    Array<{
      startedAt: Date | null;
      completedAt: Date | null;
      result: string | null;
    }>
  > {
    return this.prisma.task.findMany({
      where: {
        status: TaskStatus.COMPLETED,
        type: { contains: 'death_note' },
      },
      select: {
        startedAt: true,
        completedAt: true,
        result: true,
      },
    });
  }

  /**
   * 异步执行任务
   * @param taskId 任务ID
   * @param taskFn 任务执行函数
   */
  async executeTask(
    taskId: string,
    taskFn: (taskId: string) => Promise<TaskResult>,
  ): Promise<void> {
    try {
      await this.setTaskRunning(taskId, 0);
      this.logger.task(`Task ${taskId} started`);

      const result = await taskFn(taskId);

      if (await this.isTaskCancelled(taskId)) {
        this.logger.task(
          `Task ${taskId} was cancelled, skipping result update`,
        );
        return;
      }

      await this.setTaskResult(taskId, result);
      this.logger.task(`Task ${taskId} completed successfully`);
    } catch (error) {
      if (await this.isTaskCancelled(taskId)) {
        this.logger.task(`Task ${taskId} was cancelled, skipping error update`);
        return;
      }

      const errorMessage =
        error instanceof Error ? error.message : String(error);
      await this.setTaskFailed(taskId, errorMessage);
      this.logger.task(`Task ${taskId} failed: ${errorMessage}`);
      this.logger.error(`Task ${taskId} failed: ${errorMessage}`);
    }
  }
}
