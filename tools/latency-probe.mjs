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
const target = `http://localhost:3000${arg('path', '/api/v1/death-note/featured')}`;
const asJson = argv.includes('--json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((s.length * p) / 100))];
};

const samples = [];
const t0 = Date.now();
let errors = 0;

while (Date.now() - t0 < seconds * 1000) {
  const a = Number(process.hrtime.bigint()) / 1e6;
  try {
    const res = await fetch(target);
    await res.arrayBuffer(); // 读干净，别把 body 挂着
    if (!res.ok) errors += 1;
  } catch {
    errors += 1;
  }
  samples.push(Number(process.hrtime.bigint()) / 1e6 - a);
  if (gapMs) await sleep(gapMs);
}

const out = {
  target,
  seconds,
  n: samples.length,
  errors,
  p50: Math.round(pct(samples, 50)),
  p90: Math.round(pct(samples, 90)),
  p99: Math.round(pct(samples, 99)),
  max: Math.round(Math.max(0, ...samples)),
  mean: Math.round(samples.reduce((a, b) => a + b, 0) / Math.max(1, samples.length)),
  over100ms: samples.filter((x) => x > 100).length,
  over300ms: samples.filter((x) => x > 300).length,
};

if (asJson) console.log(JSON.stringify(out));
else
  console.log(
    `请求 ${out.n} 次（${seconds}s，间隔 ${gapMs}ms）| p50 ${out.p50}ms · p90 ${out.p90}ms · ` +
      `p99 ${out.p99}ms · max ${out.max}ms | >100ms ${out.over100ms} 次 · >300ms ${out.over300ms} 次 | 失败 ${out.errors}`,
  );
