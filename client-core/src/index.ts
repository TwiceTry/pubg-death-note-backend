/**
 * `@pdn/client-core` —— 客户端的平台无关层。
 *
 * ```
 * client-core/                    ← 你在这里（业务：接口调用、store、格式化）
 *   src/platform.ts                 平台能力接口（时区 / 存储 / 剪贴板 / toast）
 *   src/transport/                  请求中间层（http / uni.request / 云函数 / 自动降级）
 *   src/client.ts                   ApiClient：解包 + 时区头 + 重试 + 错误收敛
 *   src/runtime.ts                  装配入口 installClientRuntime()
 *   src/api/*                       后端接口（只写路径和参数）
 *   src/stores/*                    pinia store
 *   src/utils/*                     纯函数（时间 / 距离 / 模式解析）
 *
 * client-uni/                     ← uni-app 壳（H5 / 抖音小程序 / 微信小程序）
 *   src/platform/                   实现上面这些接口
 *   src/pages/*                     页面
 * ```
 *
 * 加一个新运行端（微信小程序 / 支付宝 / App）时：
 * 写一份 `ClientPlatform` 实现 + 在入口调 `installClientRuntime()`，本包不用改。
 */

export * from './errors';
export * from './platform';
export * from './runtime';
export * from './client';
export * from './types';

export * from './transport/types';
export * from './transport/http';
export * from './transport/uni';
export * from './transport/cloud';
export * from './transport/fallback';

export * from './api/death-note';
export * from './api/sniping';
export * from './api/map-deaths';
export * from './api/player-stats';
export * from './api/plugins';
export * from './api/identity';
export * from './api/name-batch';

export * from './stores/i18n';
export * from './stores/death-note';
export * from './stores/calendar';
export * from './stores/session';

export * from './utils/format';
export * from './utils/mode';
export * from './utils/sniping';

export * from './share-card-paint';

// 界面文案（i18n）：t() / setLocale / locale
export * from './i18n';
