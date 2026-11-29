'use strict';

/**
 * 云函数 api-proxy —— 小程序访问后端的唯一出口。
 *
 * ## 为什么要有它
 *
 * 小程序的网络请求只能打**已备案 + 已在后台加白名单**的域名。本项目的后端
 * 挂在非标准端口上（`:55510`，自签证书），小程序 `uni.request` 直接失败。
 * 云函数跑在平台自己的服务器上，没有这个限制 —— 于是让它代理一次。
 *
 * ## 协议（与 client-core/src/transport/cloud.ts 对应）
 *
 * 入参：
 * ```json
 * { "path": "/api/v1/death-note/nickname/xxx/matches",
 *   "method": "GET",
 *   "query": { "limit": 30 },
 *   "body": null,
 *   "headers": { "X-Timezone": "Asia/Shanghai" } }
 * ```
 * 出参：
 * ```json
 * { "status": 200, "data": { "success": true, "data": {...} } }
 * ```
 *
 * ## 安全
 *
 * · **白名单前缀**：只允许客户端的只读接口（`/api/v1/death-note|sniping|plugins`）。
 *   管理端接口（`/admin`）一律拒绝 —— 否则云函数就成了绕过 admin token 的后门。
 * · **不转发 cookie / authorization**：客户端接口本来就不需要鉴权。
 * · **不在云函数里存任何密钥**，后端地址走环境变量 `API_BASE`。
 *
 * ## 部署
 *
 * · 微信：`wx.cloud` 支持 Node 云函数，把本目录上传到云开发（函数名 `api-proxy`），
 *   在「云函数配置 → 环境变量」里设置 `API_BASE`。
 * · 抖音：开放平台「云函数」同样接收 `exports.main`，创建同名函数（`api-proxy`），
 *   在环境变量里配 `API_BASE`；如需域名白名单，把云函数的出口 IP 加进后端防火墙。
 */

/** 允许代理的路径前缀（客户端只读接口） */
const ALLOW_PREFIXES = [
  '/api/v1/death-note/',
  '/api/v1/sniping/',
  '/api/v1/plugins/',
];

/** 单次请求超时：小程序侧的 request 超时一般是 10~20s，云函数要更快失败 */
const UPSTREAM_TIMEOUT_MS = 15_000;

function isAllowed(path) {
  if (typeof path !== 'string' || !path.startsWith('/')) return false;
  return ALLOW_PREFIXES.some((p) => path === p.slice(0, -1) || path.startsWith(p));
}

function buildQueryString(query) {
  if (!query || typeof query !== 'object') return '';
  const parts = [];
  for (const key of Object.keys(query)) {
    const raw = query[key];
    if (raw === undefined || raw === null) continue;
    const value = Array.isArray(raw) ? raw.join(',') : String(raw);
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  return parts.join('&');
}

exports.main = async (event) => {
  const base = (process.env.API_BASE || '').replace(/\/+$/, '');
  if (!base) {
    return {
      status: 500,
      data: { success: false, message: '云函数未配置 API_BASE 环境变量' },
    };
  }

  const path = event && event.path;
  if (!isAllowed(path)) {
    return {
      status: 403,
      data: { success: false, message: `不允许的路径：${path}` },
    };
  }

  const method = String((event && event.method) || 'GET').toUpperCase();
  const qs = buildQueryString(event && event.query);
  const url = `${base}${path}${qs ? `?${qs}` : ''}`;

  const headers = { 'X-Client-Platform': 'cloudfunction' };
  const incoming = (event && event.headers) || {};
  // 只白名单转发时区头：其它头（cookie / token）一律丢弃
  if (incoming['X-Timezone'] || incoming['x-timezone']) {
    headers['X-Timezone'] = incoming['X-Timezone'] || incoming['x-timezone'];
  }
  if (event && event.body != null && method !== 'GET') {
    headers['Content-Type'] = 'application/json';
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS) : null;

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(event.body),
      signal: controller ? controller.signal : undefined,
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { success: false, message: `后端返回了非 JSON（${res.status}）` };
      }
    }
    return { status: res.status, data };
  } catch (e) {
    // 上游不可达：返回 status 0，中间层的 isTransportFailure 会据此判断
    return {
      status: 0,
      data: { success: false, message: `上游不可达：${(e && e.message) || e}` },
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
};
