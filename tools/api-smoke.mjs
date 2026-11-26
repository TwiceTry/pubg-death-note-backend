// 后端接口冒烟测试：每个接口多组参数，标注预期状态码。
//
// 安全原则：**不调用会真跑重活的接口**
//   · reparse/all、sync-local-matches、rebuild-sniping、kill-events/reparse
//     空 body 就会跑全量，一律跳过
//   · pause-all 会影响生产任务，跳过
//   · DELETE 类会删数据，只用不存在的 id 测 404
//
// 用法：node tools/api-smoke.mjs [--token xxx] [--verbose]

import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(import.meta.dirname, '..');
const TOKEN = (() => {
  const i = process.argv.indexOf('--token');
  if (i > 0) return process.argv[i + 1];
  try {
    return fs.readFileSync(path.join(ROOT, '.admin-token'), 'utf8').trim();
  } catch {
    return '';
  }
})();
const VERBOSE = process.argv.includes('--verbose');
const BASE = 'http://localhost:3000/api/v1';

// 基准数据（真实存在的）
const T = 'andySOSOS'; // 有 3202 场分析的 target
// 任务 id **不能硬编码** —— 数据清理（purgeOldTasks / 手工清理）之后
// 那个 id 就 404 了，冒烟会误报。改成启动时从列表里取第一条真实的。
let TASK = 'notexist123';
try {
  const r = await fetch(`${BASE}/pubg/tasks/list?page=1&limit=1`, {
    headers: { 'x-admin-token': TOKEN },
  });
  const d = await r.json();
  TASK = d?.data?.items?.[0]?.id ?? TASK;
} catch {
  /* 连不上就用不存在的 id，那条用例会明确失败 */
}
const MATCH = '34173c62-f1c2-426f-8f88-81f359d641c5';
const UID = 'account.0593fc928a4040e990806e03a898fc13';
const NO = 'NoSuchGuy98765'; // 确定不存在的昵称

const get = (p, q) => ({ m: 'GET', u: q ? `${p}?${q}` : p });
const post = (p, q) => ({ m: 'POST', u: q ? `${p}?${q}` : p });

// [说明, {m,u}, 预期状态码数组]
const CASES = [
  // ══ 客户端 · 狙击（11）═══════════════════════════════════
  ['sniping status 正常', get(`/sniping/nickname/${T}/status`), [200]],
  ['sniping status 带时间范围', get(`/sniping/nickname/${T}/status`, 'from=2026-01-01&to=2026-11-24'), [200]],
  // 不存在的人：200 + ready:false（不是 404 —— 客户端要靠这个判断「还没分析」）
  ['sniping status 不存在的人', get(`/sniping/nickname/${NO}/status`), [200]],
  ['sniping daily-ratio', get(`/sniping/nickname/${T}/daily-ratio`), [200]],
  // 同上：返回 { days: [] }
  ['sniping daily-ratio 不存在', get(`/sniping/nickname/${NO}/daily-ratio`), [200]],
  ['sniping find 关键词', get(`/sniping/nickname/${T}/find`, 'q=an'), [200]],
  ['sniping find 空关键词', get(`/sniping/nickname/${T}/find`, 'q='), [200, 400]],
  ['sniping matches 分页', get(`/sniping/nickname/${T}/matches`, 'page=1&pageSize=3'), [200]],
  ['sniping matches 大页码', get(`/sniping/nickname/${T}/matches`, 'page=9999&pageSize=10'), [200]],
  ['sniping matches 非法 pageSize', get(`/sniping/nickname/${T}/matches`, 'page=1&pageSize=10000'), [200, 400]],
  ['sniping flagged-ids', get(`/sniping/nickname/${T}/flagged-ids`, 'level=watch'), [200]],
  ['sniping flagged-ids 非法 level', get(`/sniping/nickname/${T}/flagged-ids`, 'level=xxx'), [200, 400]],
  ['sniping match-badges', get(`/sniping/nickname/${T}/match-badges`, `matchIds=${MATCH}`), [200]],
  ['sniping match-badges 空 matchIds', get(`/sniping/nickname/${T}/match-badges`, 'matchIds='), [200, 400]],
  ['sniping 单场详情', get(`/sniping/nickname/${T}/match/${MATCH}`), [200]],
  ['sniping 单场详情 不存在', get(`/sniping/nickname/${T}/match/nonexistent`), [200, 404]],
  ['sniping board 默认', get(`/sniping/nickname/${T}/board`), [200]],
  ['sniping board 带 level', get(`/sniping/nickname/${T}/board`, 'level=watch&page=1&pageSize=5'), [200]],
  ['sniping board 时间范围', get(`/sniping/nickname/${T}/board`, 'from=2026-10-01&to=2026-11-24&page=1&pageSize=5'), [200]],
  ['sniping suspect 不存在', get(`/sniping/nickname/${T}/suspect/no-such-user`), [200, 404]],
  ['sniping suspect evidence', get(`/sniping/nickname/${T}/suspect/no-such-user/evidence`), [200, 404]],
  ['sniping transitions', get(`/sniping/nickname/${T}/transitions`), [200]],
  ['sniping transitions 带时间', get(`/sniping/nickname/${T}/transitions`, 'from=2026-11-01&to=2026-11-24'), [200]],

  // ══ 客户端 · 死亡笔记（7）═════════════════════════════════
  ['dn 受害者视角', get(`/death-note/nickname/${T}/victim/${T}`), [200]],
  ['dn 凶手视角', get(`/death-note/nickname/${T}/killed-by/${T}`), [200]],
  ['dn 可用日期', get(`/death-note/nickname/${T}/available-dates`), [200]],
  ['dn 可用日期 不存在', get(`/death-note/nickname/${NO}/available-dates`), [200, 404]],
  ['dn 狙击者列表', get(`/death-note/nickname/${T}/snipers`), [200]],
  ['dn 单场击杀明细', get(`/death-note/nickname/${T}/match/${MATCH}/kill-details`), [200, 404]],
  ['dn matches 分页', get(`/death-note/nickname/${T}/matches`, 'page=1&pageSize=3'), [200]],
  ['dn matches 非法日期', get(`/death-note/nickname/${T}/matches`, 'from=abc'), [200, 400]],
  ['dn i18n 字典', get('/death-note/i18n/game-data'), [200]],

  // ══ 管理端 · 任务状态（13 中只读的 8）══════════════════════
  ['admin 任务列表', get('/pubg/tasks/list', 'page=1&pageSize=5'), [200]],
  ['admin 任务列表 空', get('/pubg/tasks/list'), [200]],
  ['admin 任务列表 按类型', get('/pubg/tasks/list', 'type=pipeline_analyze&page=1&pageSize=3'), [200]],
  ['admin 任务列表 非法分页', get('/pubg/tasks/list', 'page=-1&pageSize=0'), [200, 400]],
  ['admin 进行中', get('/pubg/tasks/active'), [200]],
  ['admin 最新任务', get('/pubg/tasks/latest'), [200]],
  ['admin 单个任务', get(`/pubg/tasks/${TASK}`), [200]],
  ['admin 单个任务 不存在', get('/pubg/tasks/notexist123'), [404, 500]],
  ['admin 任务类型清单', get('/pubg/tasks/types'), [200]],
  ['admin KPI 概览', get('/pubg/tasks/overview'), [200]],
  ['admin 嫌疑人下钻', get('/pubg/tasks/suspects', 'page=1&pageSize=5'), [200]],
  ['admin 嫌疑人下钻 带 target', get('/pubg/tasks/suspects', 'targetId=1&level=watch&page=1&pageSize=5'), [200]],
  ['admin 本地数据总览', get('/pubg/tasks/local-matches'), [200]],
  ['admin 名册分页', get('/pubg/tasks/nicknames', 'page=1&pageSize=5'), [200]],
  ['admin 名册 搜索', get('/pubg/tasks/nicknames', 'q=andy&page=1&pageSize=5'), [200]],

  // ══ 管理端 · 任务数据（8）═════════════════════════════════
  ['admin 某天明细', get('/pubg/tasks/local-matches/2026-11-23'), [200]],
  ['admin 某天明细 非法日期', get('/pubg/tasks/local-matches/abc'), [200, 400, 404]],
  ['admin 某天明细 未来', get('/pubg/tasks/local-matches/2099-01-01'), [200, 404]],
  ['admin 昵称历史', get(`/pubg/tasks/nicknames/${UID}/history`), [200]],
  ['admin 昵称历史 不存在', get('/pubg/tasks/nicknames/no.such.id/history'), [200, 404]],
  ['admin 玩家嫌疑人', get(`/pubg/tasks/player/${T}/suspects`, 'page=1&pageSize=5'), [200]],
  ['admin 用户任务', get(`/pubg/tasks/user/${UID}`), [200]],
  ['admin 用户最新任务', get(`/pubg/tasks/user/${UID}/latest`), [200, 404]],
  ['admin 按昵称查任务', get(`/pubg/tasks/users/nickname/${T}/task-status`), [200]],
  ['admin 玩家对局', get(`/pubg/tasks/player/${T}/matches`, 'page=1&pageSize=3'), [200]],
  ['admin 死记列表', get('/pubg/tasks/death-note/list', 'page=1&pageSize=5'), [200]],

  // ══ 管理端 · API 监控（4 个只读）═══════════════════════════
  ['api keys 列表', get('/pubg/api/keys'), [200]],
  ['api 内存诊断', get('/pubg/api/memory'), [200]],
  ['api 请求明细', get('/pubg/api/requests', 'limit=5'), [200]],
  ['api 端点统计', get('/pubg/api/stats'), [200]],

  // ══ 管理端 · 日志（2）════════════════════════════════════
  ['log 频道列表', get('/pubg/admin/logs/channels'), [200]],
  ['log 读日志', get('/pubg/admin/logs/read', 'channel=app&lines=5'), [200]],
  ['log 读日志 非法频道', get('/pubg/admin/logs/read', 'channel=nosuch'), [200, 400, 404]],

  // ══ 管理端 · 定时任务（1 个只读）═══════════════════════════
  ['sched 配置列表', get('/admin/scheduled/tasks'), [200]],

  // ══ 参数校验（触发型接口只用「不存在的资源」，确保不真跑）═══
  ['action 重解析不存在的人', post('/pubg/tasks/reparse/user/no.such.user.id'), [200, 400, 404]],
  ['action 重解析不存在的场', post('/pubg/tasks/telemetry/reparse/match/nonexistent'), [200, 400, 404]],
  ['action 生成不存在的玩家', post(`/pubg/tasks/death-note/generate/${NO}`), [200, 400, 404]],
  ['action 增量不存在的玩家', post(`/pubg/tasks/death-note/incremental/${NO}`), [200, 400, 404]],
  ['action 取消不存在的任务', post('/pubg/tasks/notexist123/cancel'), [404, 500]],
  ['action 暂停不存在的任务', post('/pubg/tasks/notexist123/pause'), [404, 500]],
  ['action 恢复不存在的任务', post('/pubg/tasks/notexist123/resume'), [404, 500]],
  ['action 删不存在的玩家', { m: 'DELETE', u: `/pubg/tasks/death-note/${NO}` }, [200, 400, 404]],
  ['action 改不存在的 key', { m: 'PATCH', u: '/pubg/api/keys/999999', body: { enabled: false } }, [404]],
  ['action 删不存在的 key', { m: 'DELETE', u: '/pubg/api/keys/999999' }, [404]],

  // ══ 鉴权（无 token 应 401）═════════════════════════════════
  ['鉴权 admin 无 token', { ...get('/pubg/tasks/list'), noAuth: true }, [401]],
  ['鉴权 client 无 token', { ...get(`/sniping/nickname/${T}/board`), noAuth: true, expectOk: true }, [200, 401]],
];

const results = [];
let pass = 0,
  fail = 0;

async function run([name, req, expect]) {
  const url = BASE + req.u;
  const headers = {};
  if (!req.noAuth) headers['x-admin-token'] = TOKEN;
  if (req.body) headers['content-type'] = 'application/json';

  const t0 = Date.now();
  let status = 0,
    size = 0,
    err = '';
  try {
    const res = await fetch(url, {
      method: req.m,
      headers,
      body: req.body ? JSON.stringify(req.body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    status = res.status;
    const text = await res.text();
    size = text.length;
    if (status >= 500) err = text.slice(0, 100);
  } catch (e) {
    err = String(e.message || e).slice(0, 80);
  }
  const ms = Date.now() - t0;
  const ok = expect.includes(status);
  if (ok) pass++;
  else fail++;
  results.push({ name, url: req.u, m: req.m, status, expect, ms, size, err, ok });
  return ok;
}

console.log(`\n  接口冒烟测试  ${CASES.length} 个用例\n  ${'─'.repeat(96)}`);

for (const c of CASES) {
  const ok = await run(c);
  const [name, req] = c;
  if (!ok || VERBOSE) {
    const mark = ok ? '✓' : '✗';
    console.log(
      `  ${mark} ${String(results.at(-1).status).padEnd(4)}${String(results.at(-1).ms + 'ms').padEnd(8)}${name}`,
    );
    if (!ok) {
      console.log(`        ${req.m} ${req.u}`);
      console.log(`        预期 ${results.at(-1).expect.join('/')}，实际 ${results.at(-1).status}`);
      if (results.at(-1).err) console.log(`        ${results.at(-1).err}`);
    }
  }
}

console.log(`  ${'─'.repeat(96)}`);
console.log(`  ${pass} 通过 / ${fail} 失败 / 共 ${CASES.length}\n`);

if (fail) {
  console.log('  ══ 失败明细 ══');
  for (const r of results.filter((x) => !x.ok)) {
    console.log(`  ✗ ${r.name}`);
    console.log(`     ${r.m} ${r.url}`);
    console.log(`     预期 ${r.expect.join('/')} → 实际 ${r.status} ${r.err}`);
  }
  process.exit(1);
}
