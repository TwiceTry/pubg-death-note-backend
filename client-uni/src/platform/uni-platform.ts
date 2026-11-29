import {
  DEFAULT_TIMEZONE,
  createMemoryStorage,
  type ClientPlatform,
  type KeyValueStore,
  type PlatformName,
  type ToastLevel,
} from '@core';

/**
 * uni-app 壳对 `ClientPlatform` 的实现。
 *
 * 这一层是**唯一**可以直接摸 `uni.*` / `tt.*` / `wx.*` 的地方：
 * `client-core` 只认接口，方便以后加平台（微信 / 支付宝 / App）时只改这里。
 */

export interface UniPlatformOptions {
  name: PlatformName;
  isMiniProgram: boolean;
  /** 后端基地址；小程序没有 `location`，必须显式配置 */
  baseUrl?: string;
  defaultTimezone?: string;
}

/**
 * 判断当前编译目标。
 *
 * 用 uni-app 的条件编译（`// #ifdef`）而不是运行时探测：
 * 编译后每个平台只保留自己那一支，不会把平台判断代码带进包里，
 * 也不会因为 `tt` 不存在而在 H5 里抛 ReferenceError。
 */
export function detectPlatformName(): PlatformName {
  // #ifdef MP-TOUTIAO
  return 'mp-toutiao';
  // #endif
  // #ifdef MP-WEIXIN
  return 'mp-weixin';
  // #endif
  // #ifdef MP-ALIPAY
  return 'mp-alipay';
  // #endif
  // #ifdef MP-QQ
  return 'mp-qq';
  // #endif
  // #ifdef H5
  return 'web';
  // #endif
  // #ifdef APP-PLUS
  return 'app';
  // #endif
  return 'unknown';
}

/** 小程序 5MB / H5 localStorage：统一用 uni 的同步存储 API */
function createUniStorage(): KeyValueStore {
  try {
    if (typeof uni === 'undefined' || typeof uni.getStorageSync !== 'function') {
      return createMemoryStorage();
    }
    return {
      get(key) {
        try {
          const v = uni.getStorageSync(key);
          return v === '' || v === undefined || v === null ? null : String(v);
        } catch {
          return null;
        }
      },
      set(key, value) {
        try {
          uni.setStorageSync(key, value);
        } catch {
          /* 存储满了 / 隐私模式：静默失败，不影响业务 */
        }
      },
      remove(key) {
        try {
          uni.removeStorageSync(key);
        } catch {
          /* 同上 */
        }
      },
    };
  } catch {
    return createMemoryStorage();
  }
}

/** 业务时区：能拿到就用系统的 IANA 名，拿不到回退配置 */
function detectTimezone(fallback: string): string {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || fallback;
    }
  } catch {
    /* 小程序 JSCore 里 Intl 可能是残缺实现 */
  }
  return fallback;
}

function resolveBaseUrl(configured?: string): string {
  if (configured) return configured.replace(/\/+$/, '');
  const loc = (globalThis as any).location;
  if (loc && loc.origin) return String(loc.origin).replace(/\/+$/, '');
  return '';
}

export function createUniPlatform(opts: UniPlatformOptions): ClientPlatform {
  const tz = opts.defaultTimezone || DEFAULT_TIMEZONE;

  function copyText(text: string): Promise<void> {
    return new Promise((resolve, reject) => {
      try {
        uni.setClipboardData({
          data: text,
          success: () => resolve(),
          fail: (e: any) => reject(new Error(e?.errMsg || '复制失败')),
        });
      } catch (e) {
        reject(e as Error);
      }
    });
  }

  return {
    name: opts.name,
    isMiniProgram: opts.isMiniProgram,
    baseUrl: resolveBaseUrl(opts.baseUrl),
    timezone: () => detectTimezone(tz),
    storage: createUniStorage(),
    copyText,
    toast(message: string, level: ToastLevel = 'info') {
      try {
        uni.showToast({
          // 抖音/微信的 toast 只有 none/success/loading，error 会退化成 none
          icon: level === 'success' ? 'success' : 'none',
          title: String(message).slice(0, 60),
          duration: 2000,
        });
      } catch {
        /* toast 失败无所谓 */
      }
    },
    openLink(url: string) {
      // 小程序里没有「打开链接」这回事（除非 webview 页），统一退化成复制
      void copyText(url);
    },
    log(...args: unknown[]) {
      // eslint-disable-next-line no-console
      console.log('[client]', ...args);
    },
  };
}
