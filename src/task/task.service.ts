// src/task/task.service.ts
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { TaskType, TASK_TYPES, TaskTrigger } from './task.types';
import { getTaskOrigin } from './task-origin';
import { padIdsIn } from '../common/query-shape.util';
import { safeJsonParse } from '../common/safe-json';
import { DualOutputLoggerService } from '../common/dual-output-logger.service';
import { TASK } from '../constants';
import { taskProgress, TaskProgressDetail } from './task-progress.registry';
import { runWithTaskContext, type TaskContext } from './task.decorator';

export enum TaskStatus {
  PENDING = 'pending',
  RUNNING = 'running',
  COMPLETED = 'completed',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
}

export interface TaskResult {
  success: boolean;
  /**
   * 机器可读的结果码（如 `pipeline.done`）。
   *
   * `message` 是后端拼好的中文句子，**只留给日志与老前端**；界面显示走
   * `code + params` 由前端按语言拼 —— 否则一句话的语言就焊死在后端了。
   */
  code?: string;
  /** 结果码的参数（数量、场次等），由前端插值 */
  params?: Record<string, string | number>;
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

  /** 父任务 id。null = 顶层任务 */
  parentId: string | null;
  /** 子任务总数（分组任务用） */
  childCount: number;
  childDone: number;
  childFailed: number;

  /** 是否被暂停（暂停后不再取下一个工作项，队列保留） */
  paused: boolean;
  /** 是否已归档（超出按类型保留量、默认列表不显示） */
  archived: boolean;
  /** 触发来源：manual / scheduled / auto / resume */
  trigger: TaskTrigger;
  /** 定时配置 id（定时配置触发时有值） */
  configId: string | null;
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
      parentId: task.parentId ?? null,
      childCount: task.childCount ?? 0,
      childDone: task.childDone ?? 0,
      childFailed: task.childFailed ?? 0,
      paused: task.paused ?? false,
      archived: task.archived ?? false,
      // 旧行/未 select 的情况按默认值兜底，保证接口形状稳定
      trigger: (task.trigger as TaskTrigger | null) ?? 'manual',
      configId: task.configId ?? null,
    };
  }

  /**
   * 解析「这次创建任务」的来源（trigger / configId）。
   *
   * 优先级：
   * 1. 调用方显式传入
   * 2. 当前异步上下文里的来源（`dispatchConfig` 的定时/手动执行）
   * 3. 父任务行继承（子任务跟随父任务，哪怕创建时不在上下文里）
   * 4. 默认值 `manual` / `null`
   */
  private async resolveOrigin(opts: {
    parentId?: string;
    trigger?: TaskTrigger;
    configId?: string | null;
  }): Promise<{ trigger: TaskTrigger; configId: string | null }> {
    let trigger = opts.trigger;
    let configId = opts.configId;

    if (trigger === undefined || configId === undefined) {
      const origin = getTaskOrigin();
      if (trigger === undefined) trigger = origin?.trigger;
      if (configId === undefined) configId = origin?.configId ?? undefined;
    }

    if (opts.parentId && (trigger === undefined || configId === undefined)) {
      const parent = await this.prisma.client.task
        .findUnique({
          where: { id: opts.parentId },
          select: { trigger: true, configId: true },
        })
        .catch(() => null);
      if (parent) {
        if (trigger === undefined)
          trigger = (parent.trigger as TaskTrigger | null) ?? undefined;
        if (configId === undefined) configId = parent.configId ?? undefined;
      }
    }

    return {
      trigger: trigger ?? 'manual',
      configId: configId ?? null,
    };
  }

  /**
   * 创建新任务
   * @param type 任务类型
   * @param userId 关联的用户ID（可选）
   * @returns 任务ID
   */
  async createTask(
    type: TaskType,
    userId?: string,
    opts: {
      parentId?: string;
      trigger?: TaskTrigger;
      configId?: string | null;
    } = {},
  ): Promise<string> {
    const origin = await this.resolveOrigin(opts);
    const task = await this.prisma.client.task.create({
      data: {
        type,
        userId,
        status: TaskStatus.PENDING,
        progress: 0,
        parentId: opts.parentId ?? null,
        trigger: origin.trigger,
        configId: origin.configId,
      },
    });

    // 父任务的 childCount 要同步 —— 否则「3 个子任务只显示出 2 个」
    if (opts.parentId) await this.bumpParentChildCount(opts.parentId, 1);

    this.logger.task(
      `Created task ${task.id} with type ${type}${userId ? ` for user ${userId}` : ''}` +
        ` (trigger=${origin.trigger}${origin.configId ? `, config=${origin.configId}` : ''})`,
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

    if (status === TaskStatus.RUNNING) {
      if (!updateData.startedAt) updateData.startedAt = new Date();
      /**
       * 清掉上一轮的终态痕迹。
       *
       * 续跑会复用同一个任务记录：不清的话，一条「已完成 100%」的任务会同时挂着
       * 上次中断时的 `error: 服务重启，任务被中断` —— 列表里显示成「完成但报错」。
       */
      updateData.error = null;
      updateData.completedAt = null;
    }

    if (
      status === TaskStatus.COMPLETED ||
      status === TaskStatus.FAILED ||
      status === TaskStatus.CANCELLED
    ) {
      updateData.completedAt = new Date();
    }

    await this.prisma.client.task.update({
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

      // 子任务到终态 → 向上刷新父任务的聚合状态
      await this.notifyParent(taskId);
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

    await this.prisma.client.task.update({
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

    await this.prisma.client.task.update({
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
    const task = await this.prisma.client.task.findFirst({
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
    const result = await this.prisma.client.task.updateMany({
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
    const tasks = await this.prisma.client.task.findMany({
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
    const task = await this.prisma.client.task.findUnique({
      where: { id: taskId },
    });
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

    const updated = await this.prisma.client.task.update({
      where: { id: taskId },
      data: { paused },
    });
    return { ok: true, task: this.mapTaskToInfo(updated) };
  }

  /**
   * 建一个「分组任务」—— 只做聚合，不自己跑数据。
   *
   * 用途：把「一件事」和「它的执行单元」分开。比如定时增量对 3 个玩家
   * 各跑一次，原来是 3 条平级任务，列表里看不出它们属于同一件事。
   *
   * ## 为什么不用 `kind: 'group' | 'unit'`
   *
   * 有没有 children 就决定了。加个布尔标记会出现「有 children 但 kind=unit」
   * 这种自相矛盾的状态，还得额外维护一致性。
   */
  async createGroupTask(
    type: TaskType,
    opts: {
      params?: unknown;
      userId?: string;
      trigger?: TaskTrigger;
      configId?: string | null;
    } = {},
  ): Promise<string> {
    const origin = await this.resolveOrigin(opts);
    const task = await this.prisma.client.task.create({
      data: {
        type,
        userId: opts.userId ?? null,
        // 分组任务立刻进入 running —— 它没有「等待开始」的阶段，
        // 创建出来就是为了容纳子任务
        status: TaskStatus.RUNNING,
        progress: 0,
        startedAt: new Date(),
        heartbeat: new Date(),
        params: opts.params === undefined ? null : JSON.stringify(opts.params),
        trigger: origin.trigger,
        configId: origin.configId,
      },
    });
    this.logger.task(
      `Created group task ${task.id} (type=${type}, trigger=${origin.trigger}` +
        `${origin.configId ? `, config=${origin.configId}` : ''})`,
    );
    return task.id;
  }

  /**
   * 子任务新增/结束时维护父任务的 childCount。
   *
   * 用原子 `increment` 而不是「查一遍再写」—— 多个子任务可能并行创建。
   */
  private async bumpParentChildCount(
    parentId: string,
    delta: number,
  ): Promise<void> {
    await this.prisma.client.task
      .update({
        where: { id: parentId },
        data: { childCount: { increment: delta } },
      })
      .catch(() => undefined);
  }

  /**
   * 子任务到终态后，通知父任务重算聚合状态。
   *
   * **必须有两个入口调用它**：`updateTaskStatus`（失败/取消走这条）和
   * `setTaskResult`（成功走这条 —— 它为了整块写 result，直接改库绕过了
   * `updateTaskStatus`）。只加在 `updateTaskStatus` 里的话，成功结束的
   * 子任务不会触发父刷新，父任务会永远卡在 `childDone=0`。
   */
  private async notifyParent(taskId: string): Promise<void> {
    const self = await this.prisma.client.task
      .findUnique({ where: { id: taskId }, select: { parentId: true } })
      .catch(() => null);
    if (self?.parentId) await this.refreshParent(self.parentId);
  }

  /**
   * 重算父任务的 status / progress / childDone / childFailed。
   *
   * ## 两个刻意的决定
   *
   * **① 部分失败 → 父任务是 completed，不是 failed**
   *
   * 3 个玩家 2 成功 1 失败，父任务显示 `completed · 2 成功 1 失败`。
   * 如果标 failed，会让人以为「整件事没成」—— 实际上大部分成了。
   * 失败信息由 `childFailed` 承载，前端可以据此显示黄标。
   *
   * **② 进度用子任务进度的平均，不按 item 数加权**
   *
   * 一个玩家 3800 场、另一个 166 场。按 item 数加权的话，小玩家一秒跑完
   * 而大玩家还在 0%，父进度几乎不动，看不出「已经有进展了」。
   */
  async refreshParent(parentId: string): Promise<void> {
    const children = await this.prisma.client.task.findMany({
      where: { parentId },
      select: { status: true, progress: true },
    });
    if (!children.length) return;

    const total = children.length;
    const done = children.filter(
      (c) => c.status === TaskStatus.COMPLETED,
    ).length;
    const failed = children.filter(
      (c) => c.status === TaskStatus.FAILED,
    ).length;
    const cancelled = children.filter(
      (c) => c.status === TaskStatus.CANCELLED,
    ).length;
    const active = children.filter(
      (c) => c.status === TaskStatus.PENDING || c.status === TaskStatus.RUNNING,
    );

    let status: TaskStatus;
    if (active.length) {
      status = children.some((c) => c.status === TaskStatus.RUNNING)
        ? TaskStatus.RUNNING
        : TaskStatus.PENDING;
    } else if (failed + cancelled === total) {
      // 全军覆没才算失败
      status = failed === total ? TaskStatus.FAILED : TaskStatus.CANCELLED;
    } else {
      status = TaskStatus.COMPLETED;
    }

    const progress = Math.round(
      children.reduce((sum, c) => sum + (c.progress || 0), 0) / total,
    );

    const finished = !active.length;
    await this.prisma.client.task
      .update({
        where: { id: parentId },
        data: {
          status,
          progress: Math.max(0, Math.min(100, progress)),
          childCount: total,
          childDone: done,
          childFailed: failed,
          heartbeat: new Date(),
          ...(finished ? { completedAt: new Date() } : {}),
        },
      })
      .catch(() => undefined);

    // 多层嵌套：这一层聚合完，继续往上冒泡
    const parent = await this.prisma.client.task
      .findUnique({ where: { id: parentId }, select: { parentId: true } })
      .catch(() => null);
    if (parent?.parentId) await this.refreshParent(parent.parentId);
  }

  /** 某个任务的直接子任务（任务详情页展开用） */
  async listChildren(parentId: string): Promise<TaskInfo[]> {
    const rows = await this.prisma.client.task.findMany({
      where: { parentId },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((r) => this.mapTaskToInfo(r));
  }

  async requestCancel(
    taskId: string,
  ): Promise<
    | { ok: true; task: TaskInfo }
    | { ok: false; reason: 'not_found' | 'already_finished'; task?: TaskInfo }
  > {
    const task = await this.prisma.client.task.findUnique({
      where: { id: taskId },
    });
    if (!task) return { ok: false, reason: 'not_found' };

    const info = this.mapTaskToInfo(task);
    if (
      task.status !== TaskStatus.PENDING &&
      task.status !== TaskStatus.RUNNING
    ) {
      return { ok: false, reason: 'already_finished', task: info };
    }

    // 取消父任务时，正在跑的子任务也要停 —— 否则界面显示「已取消」，
    // 后台还在写数据。
    const children = await this.prisma.client.task.findMany({
      where: {
        parentId: taskId,
        status: { in: [TaskStatus.PENDING, TaskStatus.RUNNING] },
      },
      select: { id: true },
    });
    for (const c of children) {
      await this.prisma.client.task.update({
        where: { id: c.id },
        data: { status: TaskStatus.CANCELLED, completedAt: new Date() },
      });
      taskProgress.clear(c.id);
    }
    if (children.length) {
      this.logger.task(
        `Task ${taskId} cancelled ${children.length} child task(s) too`,
      );
    }

    const updated = await this.prisma.client.task.update({
      where: { id: taskId },
      data: { status: TaskStatus.CANCELLED, completedAt: new Date() },
    });
    taskProgress.clear(taskId);

    /**
     * 取消 = 用户明确不要了，剩下的工作项**不会有谁来消费**（消费循环随
     * AbortError 退出），所以在这里一次性收尾成 `skipped`。
     *
     * 不做这一步的后果是实测过的：两次被取消的全量重建留下了 7,484 条
     * 永久 pending —— 永远不执行、也没人清，`task_items` 里全是幽灵。
     *
     * 与「失败」区别对待：失败（尤其是进程重启造成的中断）**保留 pending**，
     * 那是续跑的凭据（`POST /tasks/:id/continue`）。
     */
    await this.skipPendingItems(taskId, '任务已取消，工作项未执行');
    for (const c of children) {
      await this.skipPendingItems(c.id, '父任务已取消，工作项未执行');
    }

    this.logger.task(`Task ${taskId} cancelled by admin request`);

    // 父任务被取消后，它的父也要刷新（多层）
    await this.notifyParent(taskId);

    return { ok: true, task: this.mapTaskToInfo(updated) };
  }

  /**
   * 获取任务状态
   * @param taskId 任务ID
   * @returns 任务状态
   */
  private async getTaskStatus(taskId: string): Promise<TaskStatus | null> {
    const task = await this.prisma.client.task.findUnique({
      where: { id: taskId },
      select: { status: true },
    });
    return (task?.status as TaskStatus | null) ?? null;
  }

  /**
   * 把任务剩下的 `pending` 工作项收尾成 `skipped`。
   *
   * 只在「这些工作项确定不会被执行」时调用：取消、以及启动时清理已取消任务的残留。
   * **失败的不要调** —— 失败任务的 pending 是续跑凭据。
   */
  async skipPendingItems(taskId: string, reason: string): Promise<number> {
    const r = await this.prisma.client.taskItem.updateMany({
      where: { taskId, status: 'pending' },
      data: { status: 'skipped', error: reason, finishedAt: new Date() },
    });
    if (r.count > 0) {
      this.logger.log(
        `任务 ${taskId}：${r.count} 个工作项标为跳过（${reason}）`,
      );
    }
    return r.count;
  }

  /**
   * 一次性补账：把**已取消**任务遗留的 pending 工作项收尾成 skipped。
   *
   * 只用于启动时兜底（旧版本取消时不收尾，实测留下 7,484 条）。幂等：
   * 之后再调用没有 pending 可改，返回 0。
   */
  async skipPendingItemsForClosedTasks(): Promise<number> {
    const rows = await this.prisma.client.task.findMany({
      where: { status: TaskStatus.CANCELLED },
      select: { id: true },
    });
    let total = 0;
    for (const r of rows) {
      total += await this.skipPendingItems(r.id, '任务已取消，工作项未执行');
    }
    return total;
  }

  /**
   * 在一个新上下文里执行「已存在的任务」（不创建任务记录）。
   *
   * 给续跑用：`executeTask` 负责状态流转与结果落库，但取消轮询与
   * AsyncLocalStorage 上下文原来只在装饰器里搭。这里把那段补齐，
   * 让 `pipeline.continueTask()` 内部的 `drain()` 能正常响应取消、上报进度。
   */
  async executeWithContext(
    taskId: string,
    fn: () => Promise<TaskResult>,
  ): Promise<void> {
    const abortController = new AbortController();
    const timer = setInterval(() => {
      this.isTaskCancelled(taskId)
        .then((cancelled) => {
          if (cancelled) {
            abortController.abort('Task was cancelled');
            clearInterval(timer);
          }
        })
        .catch(() => undefined);
    }, 1000);
    timer.unref?.();

    const context: TaskContext = {
      taskId,
      updateProgress: async (progress, detail) => {
        await this.updateProgress(taskId, progress, detail);
      },
      signal: abortController.signal,
      checkCancelled: () => {
        if (abortController.signal.aborted) {
          throw new DOMException('Task was cancelled', 'AbortError');
        }
      },
    };

    try {
      await runWithTaskContext(context, () => this.executeTask(taskId, fn));
    } finally {
      clearInterval(timer);
    }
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

    const staleTasks = await this.prisma.client.task.findMany({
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
      await this.prisma.client.task.updateMany({
        where: {
          // qs-allow: stale 列表由 take 约束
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
    const stalePending = await this.prisma.client.task.findMany({
      where: { status: TaskStatus.PENDING, createdAt: { lt: threshold } },
      select: { id: true },
    });
    if (stalePending.length > 0) {
      await this.prisma.client.task.updateMany({
        // qs-allow: stale 列表由 take 约束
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
    // 注意：这里是**真删**，连归档的一起清。
    //
    // 归档只负责「不在列表里出现」，不负责长期存储 —— `trimByType` 每天
    // 都可能归档一批，如果归档数据永不删除，`tasks` 表照样无限涨。
    // 所以保留策略是两段：
    //   30 天内   归档（不显示，但能查到）
    //   30 天后   真删
    const cutoff = new Date(Date.now() - retentionDays * 86_400_000);
    const r = await this.prisma.client.task.deleteMany({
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

  /**
   * 按「同类型保留最近 N 条」裁剪任务。
   *
   * `purgeOldTasks` 是按**时间**清（30 天前），但有些类型涨得比时间快 ——
   * `sync_local_matches` 每扫一次目录就一条，实测 371 条，24 小时就能攒出
   * 上百条。这些任务都没有 TaskItem（一次性执行），删掉不丢审计明细。
   *
   * **只对「无 items」的类型启用**：
   * `pipeline_analyze` 的 TaskItem 是「这次跑了哪 3,800 场」的记录，
   * 按条数裁剪会丢这段明细。它本身也只有 20 条，不需要裁剪。
   *
   * @param type  任务类型
   * @param keep  保留最近多少条
   * @returns 删除行数
   */
  async trimByType(type: TaskType, keep: number): Promise<number> {
    const stale = await this.prisma.client.task.findMany({
      where: {
        type,
        parentId: null, // 只裁顶层；子任务跟着父一起走
        archived: false, // 已经归档的不用再动
        status: {
          in: [TaskStatus.COMPLETED, TaskStatus.FAILED, TaskStatus.CANCELLED],
        },
      },
      orderBy: { createdAt: 'desc' },
      skip: keep,
      select: { id: true },
    });
    if (!stale.length) return 0;

    // **归档，不删除**。
    //
    // 原来这里是 deleteMany —— 数据真没了，只能靠备份找回。
    // 但这些任务本身是「什么时候扫过、扫出多少」的唯一记录，
    // 30 天保留期内还可能有排查价值。
    //
    // 真正的删除交给 `purgeOldTasks`（30 天前的一次性清掉），
    // 归档表不会无限涨。
    const r = await this.prisma.client.task.updateMany({
      // qs-allow: stale 列表由 take 约束
      where: { id: { in: stale.map((t) => t.id) } },
      data: { archived: true },
    });
    if (r.count > 0) {
      this.logger.log(
        `Archived ${r.count} old "${type}" task(s), kept latest ${keep} visible`,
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
      await this.prisma.client.task.update({
        where: { id: taskId },
        data: {
          status: TaskStatus.COMPLETED,
          progress: 100,
          completedAt: new Date(),
          error: null,
          result: JSON.stringify(result),
        },
      });
      // 成功路径绕过了 updateTaskStatus，必须在这里补一次父任务刷新
      await this.notifyParent(taskId);
    } else {
      await this.setTaskFailed(taskId, result.message);
    }
  }

  /**
   * 某个定时配置最近一次产生的任务（定时页「最近一次执行」用）。
   *
   * 按 `configId` 索引查；历史任务（加 configId 列之前创建的）没有 configId，
   * 查不到就返回 null，前端回退显示 `lastRun`。
   */
  async getLatestTaskByConfigId(configId: string): Promise<TaskInfo | null> {
    const task = await this.prisma.client.task.findFirst({
      // 只看顶层任务：定时增量会给每个玩家建子任务，它们也带同一个 configId
      // 且 createdAt 更晚 —— 不限制 parentId 会查到最后一个子任务而不是整批任务。
      where: { configId, parentId: null },
      orderBy: { createdAt: 'desc' },
    });
    return task ? this.mapTaskToInfo(task) : null;
  }

  /**
   * 获取任务详细信息
   * @param taskId 任务ID
   * @returns 任务信息
   */
  async getTask(taskId: string): Promise<TaskInfo | null> {
    const task = await this.prisma.client.task.findUnique({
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
  async getAllTasks(
    page = 1,
    limit = 20,
    types?: string[],
    status?: string,
    topLevelOnly = true,
    includeArchived = false,
    trigger?: string,
    configId?: string,
  ) {
    const where: any = {};

    // 默认不返回已归档的。
    //
    // 归档 = 「超出保留量但还想留个记录」的历史任务（见 trimByType）。
    // 它们占库不占界面 —— 想查的时候传 includeArchived=true。
    if (!includeArchived) where.archived = false;

    // 默认只返回顶层任务（parentId = null）。
    //
    // 子任务属于「某件事的内部执行单元」，混在列表里会重演分层前的问题：
    // 一次定时增量 3 个玩家 → 列表多 3 行看不出关系的东西。
    // 历史任务 parentId 全为 NULL，所以这个过滤对旧数据完全无感。
    if (topLevelOnly) where.parentId = null;

    if (types && types.length > 0) {
      // 补齐到 TASK_TYPES.length（哨兵不命中）：这里**不能拆块** ——
      // 外层有分页/orderBy，拆块会破坏全局排序。类型数量天然 ≤ TASK_TYPES.length。
      where.type = { in: padIdsIn(types, TASK_TYPES.length) };
    }
    // 按状态筛：1363 条历史失败会把正常任务淹掉，必须能只看某一类
    if (status && status !== 'all') {
      where.status = status;
    }
    // 按触发来源筛：区分手动 / 定时 / 自动 / 续跑
    if (trigger && trigger !== 'all') {
      where.trigger = trigger;
    }
    // 按定时配置筛：定时页点「最近一次执行」跳过来时只显示这个配置的任务
    if (configId) {
      where.configId = configId;
    }

    const [tasks, total] = await Promise.all([
      this.prisma.client.task.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.client.task.count({ where }),
    ]);

    // 各状态的条数（给页签上的数字用）。
    // 必须和列表用**同一个 where** —— 否则页签显示「失败 1363」点进去只有几条。
    //
    // 只去掉 status 条件（否则每个页签的数字都等于当前筛选结果），
    // 保留 parentId / type：数字要反映「当前类型下的各状态分布」。
    const countWhere: any = { ...where };
    delete countWhere.status;
    const grouped = await this.prisma.client.task.groupBy({
      by: ['status'],
      where: countWhere,
      _count: { _all: true },
    });
    const counts: Record<string, number> = {};
    for (const g of grouped) counts[g.status] = g._count._all;

    /**
     * 每条任务的**队列统计**（一次 groupBy 拿全本页）。
     *
     * 前端靠 `queue.pending` 决定要不要显示「续跑」按钮 —— 任务 `failed` 但队列里
     * 还有没跑的场次，才值得续。之前列表不返回这个字段，`TaskListView` 里那段
     * 「settled/total · 失败 n · 待处理 n」其实一直没渲染出来（取到 undefined）。
     */
    const queueByTask = new Map<string, Record<string, number>>();
    if (tasks.length) {
      const rows = await this.prisma.client.taskItem.groupBy({
        by: ['taskId', 'status'],
        // qs-allow: tasks 列表来自当前页
        where: { taskId: { in: tasks.map((t) => t.id) } },
        _count: { _all: true },
      });
      for (const r of rows as any[]) {
        const q = queueByTask.get(r.taskId) ?? {
          total: 0,
          done: 0,
          failed: 0,
          skipped: 0,
          pending: 0,
          running: 0,
        };
        q.total += r._count._all;
        if (r.status in q) q[r.status] += r._count._all;
        queueByTask.set(r.taskId, q);
      }
    }

    return {
      tasks: tasks.map((task) => ({
        ...this.mapTaskToInfo(task),
        queue: queueByTask.get(task.id) ?? null,
      })),
      total,
      counts,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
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
    return this.prisma.client.task.findMany({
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
