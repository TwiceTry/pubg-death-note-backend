import { installClientRuntime, type TransportMode } from '@core';
import { setCandidateChooser } from '@core/api/identity';
import { configureCloud, createCloudCaller } from './platform/cloud';
import { createUniPlatform, detectPlatformName } from './platform/uni-platform';
import { loadBrandFonts } from './fonts';
import { bindLocaleStorage, initLocale } from '@core';

/**
 * 客户端装配入口 —— **每个端只差这里的一行配置**。
 *
 * ```
 * H5（电脑/手机浏览器）  platform=web       mode=http
 * 抖音小程序             platform=mp-toutiao mode=http-then-cloud
 * 微信小程序（后续）      platform=mp-weixin  mode=http-then-cloud
 * ```
 *
 * 具体走哪条通路由 `VITE_TRANSPORT` 覆盖，不配就用下面的默认值。
 * 也就是说：**换通路不用改代码，改 env 重新编译即可**。
 */

const VALID_MODES: TransportMode[] = ['http', 'cloud', 'http-then-cloud', 'cloud-then-http'];

function pickMode(requested: string | undefined, isMiniProgram: boolean, hasCloud: boolean): TransportMode {
  const wanted = (requested || '').trim() as TransportMode;
  if (VALID_MODES.includes(wanted)) {
    // 要了云函数但没有云能力 → 降级成直连，并在控制台说清楚，
    // 免得线上「配置看着没问题但一直失败」。
    if (wanted.includes('cloud') && !hasCloud) {
      console.warn(
        `[bootstrap] VITE_TRANSPORT=${wanted} 需要云函数，但当前平台拿不到 cloud 能力，已退回 http`,
      );
      return 'http';
    }
    return wanted;
  }

  // 默认策略：
  // · web 只有直连这一条路（fetch 打后端）
  // · 小程序先直连（域名已进白名单时最快），失败自动切云函数
  if (!isMiniProgram) return 'http';
  return hasCloud ? 'http-then-cloud' : 'http';
}

export interface BootstrapResult {
  platformName: string;
  mode: TransportMode;
  cloudAvailable: boolean;
}

let bootstrapped = false;

/** 幂等：uni-app 的 H5 端在热更新时可能重复执行入口 */
/** H5 的 `?lang=` 覆盖；小程序没有 URL，永远返回 undefined */
function readLangOverride(): string | undefined {
  // #ifdef H5
  try {
    const v = new URLSearchParams(window.location.search).get('lang');
    return v || undefined;
  } catch {
    return undefined;
  }
  // #endif
  return undefined;
}

export function bootstrap(): BootstrapResult {
  const name = detectPlatformName();
  const isMiniProgram = name.startsWith('mp-');
  const env = import.meta.env || ({} as ImportMetaEnv);

  configureCloud(env.VITE_CLOUD_ENV);
  const cloudCaller = createCloudCaller();

  const platform = createUniPlatform({
    name,
    isMiniProgram,
    baseUrl: env.VITE_API_BASE,
    defaultTimezone: env.VITE_DEFAULT_TZ,
  });

  const mode = pickMode(env.VITE_TRANSPORT, isMiniProgram, !!cloudCaller);

  // 小程序没有 location，baseUrl 只能从 env 来；漏配时请求会打到相对路径上，
  // 报出来的错很难懂（"request:fail"），所以这里提前吼一声。
  if (!platform.baseUrl) {
    console.warn(
      '[bootstrap] VITE_API_BASE 未配置：分享链接不可用' +
        (mode.includes('http') ? '，直连通路也无法工作（请求会打到相对路径）' : ''),
    );
  }

  installClientRuntime({
    platform,
    mode,
    // 小程序：允许 uni.request 直连后端（域名进了白名单才有用）
    uniRequest: isMiniProgram && typeof uni !== 'undefined' ? uni : undefined,
    cloud: cloudCaller
      ? { callFunction: cloudCaller, functionName: env.VITE_CLOUD_FUNCTION || 'api-proxy' }
      : undefined,
    timeoutMs: 20_000,
    retries: 1,
    log: (msg, payload) => {
      // 调试期全开；上线想静音就把这一行删掉
      // eslint-disable-next-line no-console
      console.log('[client-core]', msg, payload ?? '');
    },
  });

  // 小程序不能像 H5 那样 <link> 字体，只能用 loadFontFace 动态加载
  // （`scopes: ['native']` 让 canvas 分享卡也能用上，见 fonts.ts）。
  // 失败就回退到 tokens.scss 里同一份字体栈（视觉上略窄，但不影响排版）。
  void loadBrandFonts();

  // 界面文案的语言：小程序默认走「过审版」，H5 走标准中文，
  // H5 可用 `?lang=en|zh-CN|zh-CN-mp` 临时覆盖（验收/调试用，不落盘）。
  bindLocaleStorage(platform.storage);
  initLocale(name, readLangOverride());

  // 同名多人（跨区同名 / 当前名与曾用名重名）→ 让用户选。
  // 用 uni.showActionSheet（H5 与小程序都支持）；最多 6 项是 uni 的限制。
  setCandidateChooser(async (candidates) => {
    const list = candidates.slice(0, 6);
    return new Promise((resolve) => {
      uni.showActionSheet({
        itemList: list.map(
          (c) =>
            `${c.nickname}${c.matchedBy === 'history' ? '（曾用名）' : '（当前）'}${
              c.shardId ? ` · ${c.shardId}` : ''
            }`,
        ),
        success: (res) => resolve(list[res?.tapIndex ?? -1] ?? null),
        fail: () => resolve(null),
      });
    });
  });

  bootstrapped = true;
  return { platformName: name, mode, cloudAvailable: !!cloudCaller };
}

export function isBootstrapped(): boolean {
  return bootstrapped;
}
