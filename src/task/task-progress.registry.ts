/**
 * 任务进度明细（进程内，易失）。
 *
 * ## 为什么不做成表字段
 *
 * `Task.progress` 只有一个 0-100 的百分比，UI 只能显示「42%」——
 * 40 分钟的同步跑到 42% 时，用户无法判断它在解析第几场、还是卡住了。
 * 真正需要的是 `{ phase: '解析比赛', done: 120, total: 3917 }`。
 *
 * 三种存法：
 *
 * | 做法 | 问题 |
 * |---|---|
 * | 给 Task 加 `phase/done/total` 三列 | 要写 migration，且这三列**只在一秒内有意义**，结束后就是垃圾数据 |
 * | 塞进 `result` 这个 TEXT 字段 | `result` 是「终态产物」，任务列表会读到半成品 JSON，语义被污染 |
 * | **进程内 Map** | 任务本身就跑在当前进程里；进程重启时任务会被心跳超时判失败，明细本来也没人看 |
 *
 * 所以用第三种：零迁移、零垃圾数据、语义干净。
 *
 * ## 代价
 *
 * 明细会丢：重启后 `/tasks/active` 里 `phase` 为空，但这时任务也已经被
 * `cleanupStaleTasks` 标成失败，前端显示的是失败原因，不会停留在「没有阶段的进度条」。
 */

export interface TaskProgressDetail {
  /** 人类可读的阶段名，如「解析比赛」「写击杀事件」 */
  phase: string;
  /** 已完成数量（场 / 批 / 人） */
  done?: number;
  /** 总数量，与 done 同单位 */
  total?: number;
  /** 更新时间戳（毫秒），用于判断明细是否已经陈旧 */
  at: number;
}

/** 上限保护：异常情况下（同一任务反复注册）也不该无限涨 */
const MAX_ENTRIES = 500;

class TaskProgressRegistry {
  private readonly map = new Map<string, TaskProgressDetail>();

  set(taskId: string, phase: string, done?: number, total?: number): void {
    this.map.set(taskId, { phase, done, total, at: Date.now() });
    if (this.map.size > MAX_ENTRIES) {
      // Map 迭代顺序 = 插入顺序，删最旧的几条即可
      const overflow = this.map.size - MAX_ENTRIES;
      let i = 0;
      for (const key of this.map.keys()) {
        if (i++ >= overflow) break;
        this.map.delete(key);
      }
    }
  }

  get(taskId: string): TaskProgressDetail | null {
    return this.map.get(taskId) ?? null;
  }

  clear(taskId: string): void {
    this.map.delete(taskId);
  }
}

export const taskProgress = new TaskProgressRegistry();
