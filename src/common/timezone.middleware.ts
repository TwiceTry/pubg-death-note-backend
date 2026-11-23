import { requestContext } from './request-context';

/**
 * 解析前端传来的 `X-Timezone`，放进请求上下文。
 *
 * ## 校验
 *
 * 用 `new Intl.DateTimeFormat('sv-SE', { timeZone: raw })` 当校验器 ——
 * 非法值（空串、`Not/AZone`、`../../etc/passwd`、带换行的注入）都会抛
 * `RangeError`，直接丢弃。**不用自己维护时区白名单**，ICU 就是权威名单。
 *
 * 顺便做归一化：ICU 会把别名映射到标准名（`PRC` → `Asia/Shanghai`、
 * `US/Eastern` → `America/New_York`）。归一化后的值才是稳定的缓存键。
 *
 * ## 注意：归一化结果跨浏览器不一致
 *
 * `Asia/Kolkata` 在 Chrome/Safari/Node 里归一成 `Asia/Calcutta`（老名字），
 * 在 Firefox 里保持 `Asia/Kolkata`。所以**不要拿"前端时区名 == 配置时区名"
 * 做判断**，只能拿它当查询参数用。
 *
 * ## 为什么把实际用的时区写回响应头
 *
 * 出问题时（"为什么我看到的天数和别人不一样"）能一眼看出后端到底用了什么时区，
 * 不用去翻日志。
 */
export function timezoneMiddleware(req: any, res: any, next: any): void {
  const raw = String(req.headers?.['x-timezone'] ?? '').trim();

  let tz: string | null = null;
  if (raw) {
    try {
      tz = new Intl.DateTimeFormat('sv-SE', { timeZone: raw }).resolvedOptions()
        .timeZone;
    } catch {
      // 非法时区：当作没传，回退到服务端配置
      tz = null;
    }
  }

  // 回写实际生效的时区（tz 为 null 时说明会用服务端默认值，这里不展开成具体名字，
  // 避免中间件去依赖 ConfigService）
  res.setHeader('X-Timezone-Used', tz ?? 'server-default');

  requestContext.run({ timezone: tz }, () => next());
}
