import { installClientRuntime, type TransportMode } from '@core';
import { configureCloud, createCloudCaller } from './platform/cloud';
import { createUniPlatform, detectPlatformName } from './platform/uni-platform';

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
/** 品牌字体：H5 由 index.html 的 <link> 负责，小程序走这里 */
function loadBrandFonts() {
  // #ifdef MP
  const faces = [
    {
      family: 'Black Ops One',
      source:
        'url("https://fonts.gstatic.com/s/blackopsone/v20/UXW2yZndl7aq_4YQ6tcpuEGi4hZJ_P2bJw.woff2")',
    },
    {
      family: 'Roboto Condensed',
      source:
        'url("https://fonts.gstatic.com/s/robotocondensed/v25/ieVl2ZhZI2eCN5jzbjEETS9weq8-19K7DQ.woff2")',
      weight: '400',
    },
    {
      family: 'Roboto Condensed',
      source:
        'url("https://fonts.gstatic.com/s/robotocondensed/v25/ieVl2ZhZI2eCN5jzbjEETS9weq8-19K7DQ.woff2")',
      weight: '700',
    },
  ];
  for (const f of faces) {
    try {
      uni.loadFontFace({
        global: true,
        family: f.family,
        source: f.source,
        ...(f.weight ? { weight: f.weight } : {}),
        fail: () => undefined,
      } as any);
    } catch {
      /* 平台不支持就静默回退 */
    }
  }
  // #endif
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

  // 小程序不能像 H5 那样 <link> 字体，只能用 loadFontFace 动态加载。
  // 失败就回退到 tokens.scss 里同一份字体栈（视觉上略窄，但不影响排版）。
  loadBrandFonts();

  bootstrapped = true;
  return { platformName: name, mode, cloudAvailable: !!cloudCaller };
}

export function isBootstrapped(): boolean {
  return bootstrapped;
}
