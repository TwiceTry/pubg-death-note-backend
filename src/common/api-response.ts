/**
 * HTTP 响应的**唯一信封函数**。
 *
 * ## 现状（2026-12-16，coexistence-audit H8）
 *
 * 返回值已经是最终结构 `{ success: true, data }` —— `main.ts` 的全局 `res.json`
 * 包装器看到 `data` 会原样放行（见那边的四条兼容分支），不会再套一层。
 *
 * 原来 4 个 controller 各自复制了一份 `private successResponse`（逻辑一模一样），
 * 另有若干 controller 直接写 `{ success: true, config }` 这种**半成品格式**，
 * 靠全局包装器剥 `success` 再塞进 `data`。两种写法并存时：
 *
 * · 读代码的人无法判断「我返回的对象会不会再被包一层」
 * · 新增字段时容易把 `data` 写进信封层级（前端 `pick()` 拿不到）
 *
 * 所以：**新代码只调这个函数**；`{ success, ... }` 手写格式不再允许。
 * 全局包装器的兼容分支只服务于尚未迁移的旧代码，迁移完即可删。
 *
 * ## message 的位置
 *
 * `data.message`，与旧行为逐字段一致（旧实现是 `{success, message, ...data}`
 * 再由中间件包成 `data: {message, ...data}`）。`data` 自己的 `message` 优先。
 */
export interface ApiSuccessEnvelope<T> {
  success: true;
  data: T;
}

/**
 * 包装成功响应。
 *
 * @param data    业务数据（本身不要再带 `success`）
 * @param message 可选提示语，落在 `data.message`；`data.message` 优先
 */
export function successResponse<T extends Record<string, any>>(
  data: T,
  message?: string,
): ApiSuccessEnvelope<T & { message?: string }> {
  const payload = {
    ...(message ? { message } : {}),
    ...data,
  } as T & { message?: string };
  return { success: true, data: payload };
}
