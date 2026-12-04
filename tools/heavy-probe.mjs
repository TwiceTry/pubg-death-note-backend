/**
 * 重任务期间的前端响应探针（页面级 + 接口级，同进程同时测）。
 *
 * 为什么两个都要：
 * - 接口级（每 20 秒打 4 个接口）能看出**尾延迟**怎么变
 * - 页面级（每分钟真开一个页面）才知道**用户到底能不能用** ——
 *   一个 400ms 的接口延迟在页面上可能是「转圈 3 秒」或「空白页」
 *
 * ```bash
 * node tools/heavy-probe.mjs --minutes 60 --label worker-off --out /tmp/probe-off.jsonl
 * ```
 *
 * 结果写 JSONL（一行一条），结束时打印汇总表。
 */
import puppeteer from 'puppeteer';
import fs from 'node:fs';

const EXEC =
  '/home/twist/.cache/puppeteer/chrome-headless-shell/linux-131.0.6778.204/chrome-headless-shell-linux64/chrome-headless-shell';
const ROOT = 'http://localhost:3000';

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const minutes = Number(arg('minutes', 60));
const label = arg('label', 'run');
const out = arg('out', `/tmp/probe-${label}.jsonl`);
const adminToken = fs.readFileSync('.admin-token', 'utf8').trim();

/** 接口：覆盖「缓存命中的轻接口」和「聚合重的接口」 */
const APIS = [
  '/api/v1/death-note/featured',
  '/api/v1/death-note/nickname/andySOSOS/available-dates',
  '/api/v1/sniping/nickname/andySOSOS/board?level=all',
  '/api/v1/death-note/nickname/andySOSOS/matches?page=1&limit=10',
];

/** 页面：客户端两页 + 管理端两页，轮流开 */
const PAGES = [
  { name: 'client:home', path: '/n/andySOSOS', wait: '[class*="kpi"], .calendar-day' },
  { name: 'client:ranking', path: '/n/andySOSOS/sniping/ranking', wait: '.sort__btn, .card, [class*="empty"]' },
  { name: 'admin:home', path: '/admin', wait: '.ad-card' },
  { name: 'admin:data', path: '/admin/data/matches', wait: '.ad-card' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const percentile = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((s.length * p) / 100))]);
};

const browser = await puppeteer.launch({
  headless: 'shell',
  executablePath: EXEC,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
  // 探针自己别把页面拖慢：一次只开一个 page
});

// 管理端 token 先写进 localStorage
{
  const p = await browser.newPage();
  await p.goto(`${ROOT}/admin`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await p.evaluate((t) => localStorage.setItem('adminToken', t), adminToken);
  await p.close();
}

const stream = fs.createWriteStream(out, { flags: 'a' });
const apiSamples = new Map(APIS.map((a) => [a, []]));
const pageSamples = [];
const t0 = now();

let pageIdx = 0;
let apiTurn = 0;

while (now() - t0 < minutes * 60_000) {
  // ---- 接口：每轮打一个，循环轮转（避免把 CPU 抢走）----
  const api = APIS[apiTurn++ % APIS.length];
  const a0 = now();
  let status = 0;
  try {
    const res = await fetch(ROOT + api, { headers: { 'x-admin-token': adminToken } });
    status = res.status;
    await res.arrayBuffer();
  } catch {
    status = -1;
  }
  const apiMs = now() - a0;
  apiSamples.get(api).push(apiMs);
  stream.write(JSON.stringify({ t: now() - t0, kind: 'api', path: api, ms: apiMs, status }) + '\n');

  // ---- 页面：每 6 个接口样本（≈1.2 分钟）开一个页面 ----
  if (apiTurn % (APIS.length * 6) === 0) {
    const page = PAGES[pageIdx++ % PAGES.length];
    const p = await browser.newPage();
    await p.setViewport({ width: 420, height: 900 });
    const bad = [];
    p.on('requestfailed', (r) => {
      const u = r.url().replace(ROOT, '');
      if (u.startsWith('/api/')) bad.push(`${r.failure()?.errorText}`);
    });
    p.on('response', (r) => {
      const u = r.url().replace(ROOT, '');
      if (u.startsWith('/api/') && r.status() >= 500) bad.push(`HTTP ${r.status()}`);
    });
    const p0 = now();
    let ok = false;
    let note = '';
    try {
      await p.goto(ROOT + page.path, { waitUntil: 'load', timeout: 25000 });
      await p.waitForSelector(page.wait, { timeout: 12000 });
      ok = true;
    } catch (e) {
      note = /timeout/i.test(String(e)) ? 'timeout' : String(e).slice(0, 50);
    }
    const ms = now() - p0;
    await p.close();
    pageSamples.push({ page: page.name, ok, ms, bad: bad.length, note });
    stream.write(
      JSON.stringify({ t: now() - t0, kind: 'page', page: page.name, ok, ms, bad, note }) + '\n',
    );
  }

  await sleep(12000);
}

stream.end();
await browser.close();

const okPages = pageSamples.filter((x) => x.ok);
console.log(`\n=== ${label}（${minutes} 分钟）===`);
console.log('| 接口 | n | p50 | p90 | p99 | max | >300ms | 非 200 |');
console.log('|---|---:|---:|---:|---:|---:|---:|---:|');
for (const [path, arr] of apiSamples) {
  const short = path.replace('/api/v1', '');
  console.log(
    `| ${short} | ${arr.length} | ${percentile(arr, 50)}ms | ${percentile(arr, 90)}ms | ` +
      `${percentile(arr, 99)}ms | ${Math.max(0, ...arr)}ms | ${arr.filter((x) => x > 300).length} | — |`,
  );
}
console.log(
  `\n页面访问 ${pageSamples.length} 次，成功 ${okPages.length}，` +
    `中位 ${percentile(okPages.map((x) => x.ms), 50)}ms，最慢 ${Math.max(0, ...pageSamples.map((x) => x.ms))}ms`,
);
fs.writeFileSync(out.replace(/\.jsonl$/, '.summary.json'), JSON.stringify({ label, api: Object.fromEntries(apiSamples), pages: pageSamples }, null, 2));
