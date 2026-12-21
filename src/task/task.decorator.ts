/**
 * @module TaskDecorator
 * @description 任务执行装饰器，统一任务生命周期管理
 *
 * 核心功能：
 * - 自动创建任务记录并管理状态
 * - 提供任务上下文（进度更新、取消检查）
 * - 支持 AbortController 实现任务取消
 * - 通过 AsyncLocalStorage 使上下文全局可访问
 *
 * 使用示例：
 * ```typescript
 * @ExecutableTask({
 *   type: 'my_task',
 *   getUserId: (args) => args[0],
 *   buildResult: (result) => ({ success: true, data: result }),
 * })
 * async myTask(userId: string) {
 *   const ctx = getCurrentTaskContext();
 *   ctx?.updateProgress(50);
 *   ctx?.checkCancelled();
 *   return { data: 'done' };
 * }
 * ```
 */
import { AsyncLocalStorage } from 'async_hooks';
import { TaskService, TaskResult } from './task.service';
import { TaskType } from './task.types';
import {
  getGlobalScheduler,
  type TaskResource,
} from './task-scheduler.service';
import { resourceOf } from './task.meta';
import { cache } from '../common/cache.utils';

/**
 * 申请一个并发槽位。
 *
 * 调度器可能还没初始化（比如某些单测直接调方法），这时退化成「不限制」，
 * 返回一个空的释放函数 —— 不能因为缺调度器就让任务跑不起来。
 */
async function acquireSlot(resource: TaskResource): Promise<() => void> {
  const scheduler = getGlobalScheduler();
  if (!scheduler) return () => undefined;
  return scheduler.acquire(resource);
}

// ============================================================
// 类型定义
// ============================================================

/** 异步任务创建响应 */
export interface AsyncTaskResponse {
  taskId: string;
}

/**
 * 任务执行上下文
 * 在 @ExecutableTask 装饰的方法及其所有下游调用中可用
 */
export interface TaskContext {
  /** 任务唯一标识 */
  taskId: string;

  /**
   * 更新任务进度
   * @param progress 进度百分比，范围 0-100
   * @param detail 可选阶段明细：`{ phase: '解析比赛', done: 120, total: 3917 }`。
   *               只让前端能回答「在做什么 / 到第几个」，不进库。
   */
  updateProgress: (
    progress: number,
    detail?: { phase: string; done?: number; total?: number },
  ) => Promise<void>;

  /**
   * AbortSignal 实例
   * 可传递给 fetch、setTimeout 等原生 API 实现自动取消
   */
  signal: AbortSignal;

  /**
   * 检查任务是否被取消
   * 若已取消则抛出 AbortError 异常中断执行
   * 建议在循环或耗时操作前调用
   */
  checkCancelled: () => void;
}

/**
 * 装饰器配置选项
 */
export interface TaskDecoratorOptions {
  /** 任务类型标识，用于区分不同任务 */
  type: TaskType;

  /**
   * 从方法参数中提取 userId 的函数
   * 用于关联用户与任务
   * @param args 方法调用时的参数数组
   * @returns userId 或 undefined
   */
  getUserId?: (args: unknown[]) => string | undefined;

  /**
   * 从方法参数中提取父任务 id。
   *
   * 用于把一个任务挂到「分组任务」下面 —— 比如定时增量对 3 个玩家各跑一次，
   * 3 条子任务都挂同一个父任务，任务列表只显示父任务一行。
   *
   * 典型写法：
   * ```ts
   * getParentId: (args) => (args[1] as { parentId?: string })?.parentId
   * ```
   */
  getParentId?: (args: unknown[]) => string | undefined;

  /**
   * 是否检查用户是否有运行中的任务
   * 若为 true 且存在运行中任务则抛出异常
   * @default false
   */
  checkRunningTask?: boolean;

  /**
   * 是否强制取消用户运行中的任务并继续
   * 若为 true 则自动取消已有任务
   * @default false
   */
  forceCancelRunningTask?: boolean;

  /**
   * 是否异步执行
   * - true: 立即返回 { taskId }，任务在后台执行
   * - false: 等待任务完成并返回结果
   * @default false
   */
  async?: boolean;

  /**
   * 自定义任务成功结果构建函数
   * @param result 方法返回值
   * @param args 方法调用时的原始参数
   * @returns 任务结果对象
   */
  buildResult?: (result: unknown, args: unknown[]) => TaskResult;
}

// ============================================================
// 全局上下文存储
// ============================================================

/**
 * AsyncLocalStorage 实例
 * 用于在异步调用链中传递 TaskContext
 * 所有下游代码可通过 getCurrentTaskContext() 获取当前任务上下文
 */
const taskContextStorage = new AsyncLocalStorage<TaskContext>();

/**
 * 轮询间隔（毫秒）
 * 用于检测任务是否被取消
 */
const CANCEL_POLL_INTERVAL_MS = 1000;

/**
 * 判断是否为任务取消错误
 * 用于业务代码中区分"任务被取消"和"普通业务错误"
 */
export function isTaskCancelled(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') {
    return true;
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return true;
  }
  return false;
}

/**
 * 获取当前任务的上下文
 * 仅在 @ExecutableTask 装饰的方法调用链中有效
 * @returns 当前任务上下文，若无则返回 undefined
 */
export function getCurrentTaskContext(): TaskContext | undefined {
  return taskContextStorage.getStore();
}

/**
 * 在一个**新建的任务上下文**里执行函数。
 *
 * 装饰器路径会自己 `taskContextStorage.run(...)`；但「续跑」不受装饰器管辖
 * （任务记录已经存在，只是接着消费剩下的工作项），得自己把上下文搭起来 ——
 * 否则 `drain()` 里的取消检查与进度汇报全是空转（`getCurrentTaskContext()` 为
 * undefined，`?.` 一兜就静默跳过）。
 */
export function runWithTaskContext<T>(
  context: TaskContext,
  fn: () => Promise<T>,
): Promise<T> {
  return taskContextStorage.run(context, fn);
}

// ============================================================
// 装饰器实现
// ============================================================

/**
 * 任务执行装饰器
 *
 * 包装方法以自动管理任务生命周期：
 * 1. 创建任务记录
 * 2. 启动取消状态轮询
 * 3. 注入 TaskContext 到方法参数
 * 4. 执行方法并更新任务状态
 * 5. 清理轮询定时器
 *
 * @param options 装饰器配置
 * @returns 方法装饰器
 */
/**
 * 任务成功后让相关缓存失效。
 *
 * ## 为什么在任务出口统一做，而不是每个 service 自己清
 *
 * 缓存的是「按玩家 × 查询类型」的查询结果（`deathnote:<nickname>:...`），
 * 而写数据的入口有 11 个任务类型（同步、生成、增量、断点续跑、三种重解析…）。
 * 逐个在业务代码里清，漏一个就会出现「任务显示完成、页面还是旧数据」，
 * 而且这种不一致极难复现。
 *
 * ## 为什么不做「有新增才清」的精细判断
 *
 * 各任务 result 的字段名不统一（`newMatches` / `processedMatches` /
 * `successMatches` / `updatedMatches`），靠字段名判断「是否真的写了数据」
 * 容易漏判 —— 漏判的后果是用户看到旧数据、以为功能坏了。
 * 而清空 16 条缓存的成本是微秒级，多清一次的代价远小于漏清。
 *
 * 失败/取消的任务不走这里：已写入的部分由 TTL 兜底（见 CACHE_TTL_SECONDS）。
 */
function invalidateCachesAfterTask(type: TaskType): void {
  const removed = cache.invalidatePrefix('deathnote:');
  if (removed > 0) {
    // 不引入 logger 依赖（装饰器层拿不到实例），靠调用方可观测

    console.log(`[cache] 任务 ${type} 完成，失效 ${removed} 条死亡笔记缓存`);
  }
}

export function ExecutableTask(options: TaskDecoratorOptions) {
  return function (
    target: unknown,
    propertyKey: string,
    descriptor: PropertyDescriptor,
  ): void {
    const originalMethod = descriptor.value;

    descriptor.value = async function (
      this: {
        taskService?: TaskService;
        logger?: { log?: (message: string) => void };
      },
      ...args: unknown[]
    ): Promise<unknown> {
      const taskService = this.taskService as TaskService | undefined;

      if (!taskService) {
        throw new Error(
          'ExecutableTask requires taskService property on the class',
        );
      }

      const userId = options.getUserId?.(args);

      // 检查运行中任务
      if (options.checkRunningTask && userId) {
        const runningTask = await taskService.getRunningTask(userId);
        if (runningTask) {
          throw new Error('User already has a running task');
        }
      }

      // 强制取消运行中任务
      if (options.forceCancelRunningTask && userId) {
        const cancelledCount = await taskService.cancelRunningTasks(userId);
        if (cancelledCount > 0) {
          this.logger?.log?.(
            `Cancelled ${cancelledCount} running task(s) for user ${userId}`,
          );
        }
      }

      // 创建任务
      const taskId = await taskService.createTask(options.type, userId, {
        parentId: options.getParentId?.(args),
      });
      const abortController = new AbortController();

      // 后台轮询取消状态，自动触发 abort
      const cancelInterval = setInterval(() => {
        // 不用 async 回调：setInterval 期望 void。查询失败（DB 抖动）时
        // 不该让整个轮询停下来，记一条日志继续等下一轮。
        taskService
          .isTaskCancelled(taskId)
          .then((isCancelled) => {
            if (isCancelled) {
              abortController.abort('Task was cancelled');
              clearInterval(cancelInterval);
            }
          })
          .catch(() => undefined);
      }, CANCEL_POLL_INTERVAL_MS);

      // 构建任务上下文
      const context: TaskContext = {
        taskId,
        updateProgress: async (progress, detail) => {
          // 用 updateProgress 而不是 setTaskRunning：状态已经在 executeTask 里
          // 置成 running 了，这里再写一次状态是多余的 UPDATE，
          // 但会额外触发一次 cancelled 检查（保留在 updateProgress 内部）。
          await taskService.updateProgress(taskId, progress, detail);
        },
        signal: abortController.signal,
        checkCancelled: () => {
          if (abortController.signal.aborted) {
            throw new DOMException('Task was cancelled', 'AbortError');
          }
        },
      };

      // 使用 taskService.executeTask 统一执行流程
      const taskFn = async (_currentTaskId: string): Promise<TaskResult> => {
        // 在 AsyncLocalStorage 中执行，使所有下游代码可访问当前任务上下文
        return await taskContextStorage.run(context, async () => {
          const result = await originalMethod.call(this, ...args);

          // 构建任务结果
          const built = options.buildResult
            ? options.buildResult(result, args)
            : {
                success: true,
                message:
                  ((result as Record<string, unknown>)?.message as
                    string | undefined) || 'Task completed successfully',
                ...(result as Record<string, unknown>),
              };

          // 数据已经落库，让相关查询缓存立刻失效。
          // 放在这里而不是 executeTask 里：同步任务不经过 executeTask，
          // 而这两条路径都会经过 taskFn。
          if (built.success !== false) invalidateCachesAfterTask(options.type);

          return built;
        });
      };

      // ## 并发闸门
      //
      // 池满了任务就**停在 pending 状态**等 —— 这正好就是「排队」语义：
      // 用户点第二个重解析时，会看到它在「等待」，而不是和第一个抢 CPU。
      //
      // 放在 executeTask 之前，是因为 executeTask 的第一步就是 setTaskRunning；
      // 先拿到槽位再置 running，状态才是诚实的。
      const resource = resourceOf(options.type);

      // 异步执行：立即返回 taskId
      if (options.async) {
        void (async () => {
          const release = await acquireSlot(resource);
          try {
            await taskService.executeTask(taskId, taskFn);
          } finally {
            release();
            clearInterval(cancelInterval);
          }
        })();
        return { taskId };
      }

      // 同步执行：等待任务完成并返回结果
      const release = await acquireSlot(resource);
      try {
        const taskResult = await taskFn(taskId);
        await taskService.setTaskResult(taskId, taskResult);
        return { taskId, ...taskResult };
      } finally {
        release();
        clearInterval(cancelInterval);
      }
    };
  };
}
