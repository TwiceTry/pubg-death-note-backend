import type { CloudCaller } from '@core';

/**
 * 云函数调用能力（抖音 / 微信各一份实现，用条件编译隔开）。
 *
 * 为什么单独一层：两个平台的云 API 长得像但初始化和回调不一样，
 * 而 `client-core` 里的 `createCloudTransport` 只接受一个
 * `(name, data) => Promise<result>` 的函数 —— 差异全在这里消化掉。
 */

let inited = false;
let cloudEnv: string | undefined;

export function configureCloud(env?: string) {
  cloudEnv = env;
}

/** 统一回调/promise 两种风格，并只取 `result` */
function callFunction(api: any, name: string, data: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    api.callFunction({
      name,
      data,
      success: (res: any) => resolve(res?.result ?? res),
      fail: (err: any) => reject(new Error(err?.errMsg || err?.message || '云函数调用失败')),
    });
  });
}

/**
 * 返回云函数调用器；当前平台没有云能力时返回 `undefined`
 * （中间层看到 undefined 就不会把 cloud 通路接进去）。
 */
export function createCloudCaller(): CloudCaller | undefined {
  // #ifdef MP-TOUTIAO
  if (typeof tt !== 'undefined' && tt.cloud && typeof tt.cloud.callFunction === 'function') {
    if (!inited) {
      try {
        tt.cloud.init?.({ env: cloudEnv || undefined });
      } catch {
        /* 老版本 SDK 的 init 参数不同，忽略 */
      }
      inited = true;
    }
    return (name, data) => callFunction(tt.cloud, name, data);
  }
  // #endif

  // #ifdef MP-WEIXIN
  if (typeof wx !== 'undefined' && wx.cloud && typeof wx.cloud.callFunction === 'function') {
    if (!inited) {
      try {
        wx.cloud.init({ env: cloudEnv || undefined, traceUser: true });
      } catch {
        /* 同上 */
      }
      inited = true;
    }
    return (name, data) => callFunction(wx.cloud, name, data);
  }
  // #endif

  // H5 / App 没有云开发能力（需要的话可以自己起一层服务端代理）
  return undefined;
}

/** 云能力是否可用（页面上给个提示用） */
export function hasCloud(): boolean {
  return !!createCloudCaller();
}
