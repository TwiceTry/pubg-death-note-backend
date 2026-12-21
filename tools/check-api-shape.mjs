#!/usr/bin/env node
/**
 * 响应信封一致性检查（coexistence-audit H8）。
 *
 * ## 规律
 *
 * 所有正常响应都必须是 `{ success: boolean, data: ... }`：
 *
 * - controller 调 `successResponse()`（`src/common/api-response.ts`）或直接返回
 *   `{ success, data }`；`main.ts` 的全局 `res.json` 包装器看到 `data` 会原样放行
 * - **例外**：Nest 的异常响应带 `statusCode`，包装器有意放行（否则 500 会被包成
 *   `success:true`，前端只能靠 `body.success` 猜）
 *
 * 这个脚本起一个「**运行时**」视角：真的请求几个代表端点，断言信封结构。
 * 静态层面（不许再写 `private successResponse`、不许手写 `{success:true,...}`）
 * 靠 review + 本脚本配合。
 *
 * ```bash
 * node tools/check-api-shape.mjs                 # 默认 http://127.0.0.1:3000
 * BASE=http://host:3000 node tools/check-api-shape.mjs
 * ```
 *
 * 需要服务已启动、`.admin-token` 存在。退出码非 0 即失败。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const PREFIX = `${BASE}/api/v1`;

let token = '';
try {
  token = readFileSync(path.join(ROOT, '.admin-token'), 'utf8').trim();
} catch {
  console.error('缺少 .admin-token —— 先启动一次服务让它生成');
  process.exit(2);
}

let failed = 0;
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '✓' : '✗'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) failed++;
};

/** 正常端点：必须 `{success:boolean, data}` */
const ENDPOINTS = [
  ['GET', '/death-note/nickname/andySOSOS/available-dates', '客户端：可用日期'],
  ['GET', '/pubg/tasks/types', '任务类型元信息'],
  ['GET', '/pubg/tasks/list?limit=1', '任务列表'],
  ['GET', '/pubg/tasks/overview', '任务概览'],
  ['GET', '/pubg/tasks/nicknames?limit=1', '昵称历史列表'],
  ['GET', '/admin/scheduled/tasks', '定时任务配置'],
  ['GET', '/pubg/admin/logs/channels', '日志频道'],
  ['GET', '/plugins/client-tabs', '客户端插件页签'],
];

for (const [method, url, name] of ENDPOINTS) {
  let res;
  try {
    res = await fetch(`${PREFIX}${url}`, {
      method,
      headers: { 'x-admin-token': token },
    });
  } catch (e) {
    ok(`${name} 请求成功`, false, e?.message);
    continue;
  }
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    ok(`${name} 返回 JSON`, false, `HTTP ${res.status}，前 80 字：${text.slice(0, 80)}`);
    continue;
  }
  const hasEnvelope =
    typeof body?.success === 'boolean' && 'data' in body && !('statusCode' in body);
  ok(
    `${name}（${url}）是 {success,data}`,
    res.ok && hasEnvelope,
    `HTTP ${res.status} keys=${Object.keys(body ?? {}).slice(0, 6).join(',')}`,
  );
}

/**
 * 每个插件的 overview 都必须能返回非空 stats。
 *
 * 加这条的原因（2026-12-17）：重写历史模型时删了 `nickname_history`，
 * 但 `player_profile` 的总览还在查那张表 → 接口 500、页面总览整块空白，
 * 而当时的检查脚本只测了固定端点，没发现。
 *
 * 插件是「数据页」的唯一来源，一个插件总览挂掉就等于那个数据页废了，
 * 所以按插件名遍历（而不是写死三个名字），以后加插件自动被覆盖。
 */
{
  // 客户端页签只含「客户端可见」的插件（当前只有 sniping）；
  // 服务端插件（player_profile / kills）与内部虚拟条目（match_ingest）
  // 不在里面，这里按名字补齐。新增分析插件时同步这个列表 —— 这是唯一硬编码点。
  const tabsRes = await fetch(`${PREFIX}/plugins/client-tabs`, {
    headers: { 'x-admin-token': token },
  });
  const tabsBody = await tabsRes.json().catch(() => ({}));
  const names = [
    'match_ingest',
    'player_profile',
    'kills',
    'sniping',
    ...(tabsBody?.data?.tabs ?? []).map((x) => x?.key),
  ].filter((v, i, arr) => !!v && arr.indexOf(v) === i);

  for (const name of names) {
    const res = await fetch(`${PREFIX}/pubg/plugins/${name}/overview`, {
      headers: { 'x-admin-token': token },
    });
    const body = await res.json().catch(() => ({}));
    const stats = body?.data?.stats;
    ok(
      `插件总览可返回：${name}`,
      res.ok && body.success === true && Array.isArray(stats) && stats.length > 0,
      `HTTP ${res.status} stats=${Array.isArray(stats) ? stats.length : 'n/a'} ${body?.error ?? ''}`,
    );
  }
}

// 例外：Nest 异常响应必须是原样（带 statusCode），不能被包成 success
{
  const res = await fetch(`${PREFIX}/__definitely_not_a_route__`, {
    headers: { 'x-admin-token': token },
  });
  const body = await res.json().catch(() => ({}));
  ok(
    '404 走 Nest 异常格式（不被包成 success）',
    res.status === 404 && body.statusCode === 404 && body.success === undefined,
    `HTTP ${res.status} keys=${Object.keys(body).join(',')}`,
  );
}

console.log(`\n${failed === 0 ? '全部通过' : `${failed} 项失败`}`);
process.exit(failed === 0 ? 0 : 1);