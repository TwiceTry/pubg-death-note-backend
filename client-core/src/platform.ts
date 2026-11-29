/**
 * 平台适配层 —— core 里**唯一**允许「问自己现在跑在哪」的地方。
 *
 * ## 为什么要这一层
 *
 * 合并前客户端是纯浏览器代码，随处 `window.location.origin` / `localStorage`
 * / `navigator.clipboard`。小程序里这三样全都没有（`window` 不存在、
 * 没有 localStorage、剪贴板要 `uni.setClipboardData`）。
 *
 * 如果把这些散落在 api / store / 组件里，每加一个运行端就要改一遍业务代码。
 * 所以 core 只认下面这个接口，具体实现由壳（`client-uni/src/platform/`）注入：
 *
 * ```
 * client-core（业务：api / store / 格式化）   ← 只依赖 ClientPlatform
 *        ↑ installClientRuntime({ platform })
 * 壳：H5 / 抖音小程序 / 微信小程序 / （将来）App
 * ```
 *
 * 加一个新平台 = 写一份 ClientPlatform 实现，业务代码一行不动。
 */

/** 运行端标识（日志、埋点、分享文案用） */
export type PlatformName =
  | 'web'
  | 'mp-toutiao'
  | 'mp-weixin'
  | 'mp-alipay'
  | 'mp-qq'
  | 'app'
  | 'unknown';

/** 是否小程序类运行端 */
export function isMiniProgramName(name: PlatformName): boolean {
  return name.startsWith('mp-');
}

/** 键值存储（H5 = localStorage，小程序 = uni.getStorageSync） */
export interface KeyValueStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export type ToastLevel = 'info' | 'success' | 'error';

/**
 * 平台能力。
 *
 * 注意这里**故意**不提供 `fetch` / `request` —— 网络请求统一走
 * `Transport`（见 `transport/types.ts`），因为「访问后端还是云函数」
 * 是中间层要做的决策，不该固化在平台能力里。
 */
export interface ClientPlatform {
  readonly name: PlatformName;
  /** 是否小程序（决定分享方式：链接 / 复制口令 / 转发） */
  readonly isMiniProgram: boolean;
  /**
   * 后端 HTTP 基地址，**结尾不带斜杠**，如 `https://example.com`。
   *
   * 云函数模式下这个值仍然有用：用来拼分享链接（`/n/昵称` 永远是 web 链接，
   * 用户点开才落到 web 端）。
   */
  readonly baseUrl: string;
  /** 请求头 `X-Timezone` 的值（IANA 名）；小程序拿不到时回退到配置 */
  timezone(): string;
  readonly storage: KeyValueStore;
  copyText(text: string): Promise<void>;
  toast(message: string, level?: ToastLevel): void;
  /** 打开/分享链接。小程序里通常是「复制链接」或跳 webview */
  openLink?(url: string): void;
  log?(...args: unknown[]): void;
}

/** 业务默认时区：与后端 `TZ` 配置保持一致（改后端时必须同步改这里） */
export const DEFAULT_TIMEZONE = 'Asia/Shanghai';

/** 内存版存储：给单测 / 不支持持久化的壳兜底 */
export function createMemoryStorage(): KeyValueStore {
  const map = new Map<string, string>();
  return {
    get: (k) => (map.has(k) ? (map.get(k) as string) : null),
    set: (k, v) => void map.set(k, v),
    remove: (k) => void map.delete(k),
  };
}

/** 复制文本的兜底实现：老浏览器 / 无剪贴板权限时走 `execCommand` */
export function legacyCopyText(text: string): Promise<void> {
  const doc = (globalThis as any).document;
  if (!doc) return Promise.reject(new Error('当前环境不支持复制'));
  const el = doc.createElement('textarea');
  el.value = text;
  el.setAttribute('readonly', '');
  el.style.position = 'fixed';
  el.style.opacity = '0';
  doc.body.appendChild(el);
  el.select();
  try {
    doc.execCommand('copy');
    return Promise.resolve();
  } catch (e) {
    return Promise.reject(e as Error);
  } finally {
    doc.body.removeChild(el);
  }
}
