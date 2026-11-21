import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * 请求级上下文。
 *
 * ## 为什么用 AsyncLocalStorage 而不是往每个方法传 tz 参数
 *
 * 「按哪个时区分天」这件事会影响 `TimeUtil.dayKey` 的**所有**调用点
 * （user-match / death-note / sniping / kill-event…）。如果改成显式传参，
 * 签名要一路往下改，而且漏传一个地方就会静默退回默认时区 ——
 * 这种 bug 不会报错，只会让某个页面的日期分组和别人不一样。
 *
 * AsyncLocalStorage 让「当前请求的时区」像隐式参数一样在整个异步调用链里
 * 可见，`TimeUtil` 内部读一下就行，**调用点零改动**。
 *
 * ## 为什么存 `string | null` 而不是带默认值
 *
 * 「前端没传」和「前端传了 Asia/Shanghai」在语义上是不同的：
 * 前者应该回退到服务端 `TZ` 配置（可能是别的值），后者是用户的明确声明。
 * 保留 null 才能在 `TimeUtil` 里区分这两种情况。
 */
export interface RequestContext {
  /** 请求声明的 IANA 时区；未声明或非法时为 null */
  timezone: string | null;
}

export const requestContext = new AsyncLocalStorage<RequestContext>();

/** 当前请求声明的时区（不在请求上下文里时返回 null） */
export function currentRequestTimezone(): string | null {
  return requestContext.getStore()?.timezone ?? null;
}
