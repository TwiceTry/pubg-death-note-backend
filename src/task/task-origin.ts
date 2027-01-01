import { AsyncLocalStorage } from 'async_hooks';
import type { TaskTrigger } from './task.types';

/**
 * 任务来源上下文：记录「这次任务是谁触发的」。
 *
 * ## 为什么用 AsyncLocalStorage 而不是加方法参数
 *
 * 任务入口有十几处 `@ExecutableTask`（生成 / 增量 / 同步 / 重放 / 巡检 / 管线…），
 * 而「定时配置触发」只发生在 `ScheduledTaskService.dispatchConfig()` 这一层。
 * 如果靠参数传递，就要改十几处方法签名 + 每个 `args` 解构点，而且很容易漏 ——
 * 漏一处那张任务的来源徽标就永远是「手动」。
 *
 * 进程内异步上下文在 `runWithTaskOrigin(...)` 调用链中自动传递：
 *
 * ```
 * dispatchConfig(cfg, { trigger: 'scheduled' })
 *   └─ runWithTaskOrigin({ trigger:'scheduled', configId: cfg.id })
 *        ├─ createGroupTask(...)             → 读到 scheduled + configId
 *        └─ incrementalUpdate(...) @装饰器   → createTask 也读到 scheduled + configId
 * ```
 *
 * 装饰器只负责调 `createTask`，不需要感知来源；`createTask` 按
 * 「显式参数 > 来源上下文 > 父任务继承 > manual」的顺序落库。
 * 子任务若在无上下文的情况下创建（例如别的入口挂到分组任务下），仍能从
 * 父任务行继承 `trigger` / `configId`。
 */
export interface TaskOrigin {
  trigger: TaskTrigger;
  /** 定时配置 id（仅定时配置触发时有值；手动「立即执行」也会带上，便于回溯） */
  configId?: string | null;
}

const originStorage = new AsyncLocalStorage<TaskOrigin>();

/** 在指定的来源上下文里执行（后续创建的任务都会继承这个来源） */
export function runWithTaskOrigin<T>(origin: TaskOrigin, fn: () => T): T {
  return originStorage.run(origin, fn);
}

/** 当前异步上下文里的任务来源；没有（普通手动 API 调用）则 undefined */
export function getTaskOrigin(): TaskOrigin | undefined {
  return originStorage.getStore();
}
