/**
 * `pubg-task` 三个 controller 共享的类型。
 *
 * 拆 controller 时（P1-6）把原来一个文件里的类型复制到了三处，
 * 这里收回来 —— 改一处就够，而且能看出「它们本来是一个东西」。
 */

/**
 * 异步任务创建后的返回值。
 *
 * 所有「点一下就去后台跑」的接口都返回它：调用方拿 `taskId` 去
 * `GET /pubg/tasks/:taskId` 轮询进度。
 */
export interface AsyncTaskResult {
  taskId: string;
}
