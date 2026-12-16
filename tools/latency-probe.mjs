/**
 * HTTP 延迟探针：在批量任务跑着的时候，持续打一个轻量接口，统计 p50/p90/p99/max。
 *
 * 用来回答「批量解析到底让页面慢多少」——这比「事件循环阻塞了多少毫秒」更接近
 * 用户感受（阻塞只是机制，延迟才是结果）。
 *
 * ```bash
 * node tools/latency-probe.mjs --seconds 45 --path /api/v1/death-note/featured
 * ```
 *
 * 输出 JSON 时便于两次对照（worker 开 / 关）：
 * ```bash
 * node tools/latency-probe.mjs --seconds 45 --json > /tmp/lat-worker.json
 * ```
 */
const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const seconds = Number(arg('seconds', 30));
const gapMs = Number(arg('gap', 10));
/**
 * 可以给多个 `--path`，脚本会**轮转**着打，每个路径单独统计。
 *
 * 为什么必须多个：`/death-note/featured` 是缓存命中 5ms 的轻接口，拿它当代表
 * 会把问题盖住 —— 真正贵的是聚合查询（榜单、日历、对局列表）。
 */
const paths = [];
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--path') paths.push(argv[i + 1]);
}
if (!paths.length) {
  paths.push(
    '/api/v1/death-note/featured',
    '/api/v1/death-note/nickname/andySOSOS/available-dates',
    '/api/v1/sniping/nickname/andySOSOS/board?level=all',
  );
}
/**
 * 工具变量统一（2026-12-16）：优先 `ADMIN_API_TOKEN`（与后端一致），
 * 兼容旧的 `PROBE_TOKEN` 并打 deprecation 提示。
 */
const adminToken =
  process.env.ADMIN_API_TOKEN ?? process.env.PROBE_TOKEN ?? '';
if (!process.env.ADMIN_API_TOKEN && process.env.PROBE_TOKEN) {
  console.warn('[deprecated] PROBE_TOKEN → 请改用 ADMIN_API_TOKEN');
}
const targets = paths.map((p) => `http://localhost:3000${p}`);
const asJson = argv.includes('--json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((s.length * p) / 100))];
};

const samplesByPath = new Map(targets.map((t) => [t, []]));
const t0 = Date.now();
let i = 0;

while (Date.now() - t0 < seconds * 1000) {
  const target = targets[i++ % targets.length];
  const a = Number(process.hrtime.bigint()) / 1e6;
  try {
    const res = await fetch(target, {
      headers: adminToken ? { 'x-admin-token': adminToken } : undefined,
    });
    await res.arrayBuffer(); // 读干净，别把 body 挂着
  } catch {
    /* 记在延迟里：慢/失败都是体验 */
  }
  samplesByPath.get(target).push(Number(process.hrtime.bigint()) / 1e6 - a);
  if (gapMs) await sleep(gapMs);
}

const summarize = (target, samples) => ({
  path: target.replace('http://localhost:3000', ''),
  n: samples.length,
  p50: Math.round(pct(samples, 50)),
  p90: Math.round(pct(samples, 90)),
  p99: Math.round(pct(samples, 99)),
  max: Math.round(Math.max(0, ...samples)),
  mean: Math.round(samples.reduce((a, b) => a + b, 0) / Math.max(1, samples.length)),
  over300ms: samples.filter((x) => x > 300).length,
});

const out = {
  seconds,
  gapMs,
  rows: [...samplesByPath.entries()].map(([t, v]) => summarize(t, v)),
};

if (asJson) {
  console.log(JSON.stringify(out));
} else {
  console.log(`
${seconds}s，每 ${gapMs}ms 一次，${targets.length} 个接口轮转：`);
  console.log('| 接口 | 次数 | p50 | p90 | p99 | max | >300ms |');
  console.log('|---|---:|---:|---:|---:|---:|---:|');
  for (const r of out.rows) {
    console.log(
      `| ${r.path} | ${r.n} | ${r.p50}ms | ${r.p90}ms | **${r.p99}ms** | ${r.max}ms | ${r.over300ms} |`,
    );
  }
}
