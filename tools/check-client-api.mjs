#!/usr/bin/env node
/**
 * 客户端全接口冒烟：模拟浏览器请求头，逐个接口 + 换参数 + 记录耗时。
 *
 * ## 为什么要有这个
 *
 * 客户端（小程序 / H5）用到的接口是**公开只读**的一组，它们最怕的不是逻辑错，
 * 而是「某个路由漏了 / 参数校验把 500 抛给用户 / limit 没上限」——
 * 2026-12-18 实测就发现三类：
 *
 * | 问题 | 现状 |
 * |---|---|
 * | `/sniping/id/:id/matches` 漏路由 | 已补（check-route-parity 守） |
 * | `startDate=bad` / `limit=9999` → **500** | 已改 400（校验保留） |
 * | `limit=9999` → 3.9MB 响应 | 已加 pageSize ≤ 50 校验 |
 *
 * 这个脚本把它们变成可复跑的东西：**每条用例带期望状态码**，
 * 并且打印耗时（超过阈值的会标 `!`，但不做严格断言 —— 机器差异太大）。
 *
 * ```bash
 * node tools/check-client-api.mjs          # 需服务已启动
 * ```
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:3000/api/v1';

/** 模拟浏览器会带上的头（服务端按 X-Timezone 算「哪一天」） */
const HEADERS = {
  accept: 'application/json',
  origin: 'http://localhost:3000',
  referer: 'http://localhost:3000/n/andySOSOS',
  'X-Timezone': 'Asia/Shanghai',
  'X-Client-Platform': 'h5',
};

let failed = 0;
const rows = [];
const ok = (name, cond, extra = '') => {
  if (!cond) failed++;
  return { name, cond, extra };
};

async function call(method, url, body, expect) {
  const t = Date.now();
  let res, text;
  try {
    res = await fetch(BASE + url, {
      method,
      headers: {
        ...HEADERS,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    text = await res.text();
  } catch (e) {
    rows.push({ method, url, status: 'ERR', ms: Date.now() - t, cond: false, note: String(e.message).slice(0, 60) });
    return null;
  }
  const ms = Date.now() - t;
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {
    /* 非 JSON（理论上不该有） */
  }
  const isOk = res.status >= 200 && res.status < 300;
  const envelope = isOk ? j && 'success' in j && 'data' in j : true;
  const cond = res.status === expect && envelope;
  rows.push({
    method,
    url,
    status: res.status,
    ms,
    bytes: text.length,
    cond,
    envelope,
    note: String(j?.message ?? '').slice(0, 40),
  });
  return j;
}

const enc = encodeURIComponent;
const NICK = process.env.CHECK_NICK ?? 'andySOSOS';

// ── 定位一个真实玩家（公开接口，不带 token）
const me = await call('GET', `/players/resolve?nickname=${enc(NICK)}`, undefined, 200);
const pubgId = me?.data?.pubgId;
if (!pubgId) {
  console.error('无法解析玩家，先确认服务在跑且有这个昵称：', NICK);
  process.exit(2);
}
const DN = `/death-note/id/${pubgId}`;
const SN = `/sniping/id/${pubgId}`;
const NOBODY = `ZZ_no_such_${Date.now().toString(36)}`;

// ── 用例：[方法, 路径, 期望状态, 可选 body]
const CASES = [
  // 玩家标识
  ['GET', `/players/resolve?nickname=${enc(NICK)}`, 200],
  ['GET', `/players/resolve?nickname=${enc(NICK)}&shard=steam`, 200],
  ['GET', `/players/resolve?nickname=${NOBODY}`, 404],
  ['GET', `/players/resolve?nickname=`, 400],
  ['POST', '/players/names', 200, { ids: [pubgId] }],
  ['POST', '/players/names', 200, { ids: [] }],
  ['POST', '/players/names', 200, { ids: Array.from({ length: 201 }, (_, i) => `account.fake_${i}`) }],

  // 死亡笔记
  ['GET', `${DN}/available-dates`, 200],
  ['GET', `${DN}/matches`, 200],
  ['GET', `${DN}/matches?page=2&limit=10`, 200],
  ['GET', `${DN}/matches?date=2026-12-03`, 200],
  ['GET', `${DN}/matches?date=2026-12-03&lifetime=1`, 200],
  ['GET', `${DN}/matches?startDate=2026-11-01&endDate=2026-11-30`, 200],
  ['GET', `${DN}/matches?date=2026-13-99`, 400],   // 正则通过但日期非法 → 400，不是 500
  ['GET', `${DN}/matches?date=2026-02-31`, 400],   // 会被 JS 进位成 03-03，必须拦
  ['GET', `${DN}/matches?startDate=2026-02-31&endDate=2026-03-01`, 400],
  ['GET', `${DN}/matches?startDate=bad&endDate=bad`, 400],
  ['GET', `${DN}/matches?limit=9999`, 400],
  ['GET', `${DN}/opponents?q=a`, 200],
  ['GET', `${DN}/opponents`, 200],
  ['GET', `${DN}/snipers`, 200],
  ['GET', `${DN}/victim/${enc('NlGchen')}`, 200],
  ['GET', `${DN}/victim/${NOBODY}`, 200],
  ['GET', `${DN}/killed-by/${enc('NlGchen')}`, 200],
  ['GET', `${DN}/match/a94950b4-d1a8-4ee8-b675-2bcb2c943231/kill-details`, 200],
  ['GET', `${DN}/match/bad-match-id/kill-details`, 200],
  ['GET', '/death-note/featured?limit=5', 200],

  // 狙击
  ['GET', `${SN}/status`, 200],
  ['GET', `${SN}/status?from=2026-11-01&to=2026-11-30`, 200],
  ['GET', `${SN}/board`, 200],
  ['GET', `${SN}/board?level=alarm&limit=20`, 200],
  ['GET', `${SN}/board?limit=999`, 200],
  ['GET', `${SN}/board?sort=llr&from=2026-11-01&to=2026-11-30`, 200],
  ['GET', `${SN}/matches?limit=20&offset=0`, 200],
  ['GET', `${SN}/matches?limit=200&offset=200`, 200],
  ['GET', `${SN}/matches?page=2&limit=20`, 200],
  ['GET', `${SN}/daily-ratio`, 200],
  ['GET', `${SN}/flagged-ids`, 200],
  ['GET', `${SN}/transitions?days=7`, 200],
  ['GET', `${SN}/transitions?days=999`, 400],
  ['GET', `${SN}/find?q=a`, 200],
  ['GET', `${SN}/suspect/account.b1a0753c8b3a464da64279e4f594379f`, 200],
  ['GET', `${SN}/suspect/${NOBODY}`, 404],
  ['GET', `${SN}/suspect/account.b1a0753c8b3a464da64279e4f594379f/evidence?limit=50`, 200],
  ['GET', `${SN}/match/a94950b4-d1a8-4ee8-b675-2bcb2c943231`, 200],
  ['GET', `${SN}/match/bad-match-id`, 200],

  // 其它
  ['GET', `/death-note/i18n/game-data`, 200],
  ['GET', `/plugins/client-tabs`, 200],
];

for (const [method, url, expect, body] of CASES) {
  await call(method, url, body, expect);
}

// ── 输出
for (const r of rows) {
  const flag = r.cond ? '✓' : '✗';
  const slow = typeof r.ms === 'number' && r.ms > 300 ? ' !慢' : '';
  console.log(
    `${flag} ${String(r.status).padEnd(3)} ${String(r.ms).padStart(5)}ms${slow.padEnd(4)} ${r.method.padEnd(4)} ${r.url.slice(0, 74).padEnd(74)}${r.bytes ? `${r.bytes}B` : ''}${r.cond ? '' : `  ← ${r.note}`}`,
  );
}

const slowRows = rows.filter((r) => typeof r.ms === 'number' && r.ms > 300).sort((a, b) => b.ms - a.ms);
if (slowRows.length) {
  console.log('\n慢接口（>300ms）：');
  for (const r of slowRows) console.log(`  ${String(r.ms).padStart(5)}ms ${r.method} ${r.url.slice(0, 70)}`);
}

const bad = rows.filter((r) => !r.cond);
console.log(`\n共 ${rows.length} 条用例，失败 ${bad.length}`);
console.log(failed === 0 && bad.length === 0 ? '全部通过' : '有失败项');
process.exit(failed === 0 && bad.length === 0 ? 0 : 1);