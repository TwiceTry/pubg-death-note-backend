/**
 * 模拟真实用户访问（管理端 + 客户端），用来回答「解析任务跑着的时候页面到底能不能打开」。
 *
 * 和 `latency-probe.mjs` 的区别：那个测的是单个接口的毫秒数；这个测的是**页面级结果**——
 * 能不能拿到 HTML、能不能渲染出内容、有没有接口 4xx/5xx、有没有请求超时。
 *
 * ```bash
 * node tools/user-sim.mjs --rounds 6 --gap 15
 * ```
 *
 * 每轮依次打开下面几页，逐页记录：耗时、是否渲染出关键内容、失败请求、控制台报错。
 */

import puppeteer from 'puppeteer';
import fs from 'node:fs';

const EXEC =
  '/home/twist/.cache/puppeteer/chrome-headless-shell/linux-131.0.6778.204/chrome-headless-shell-linux64/chrome-headless-shell';
const ROOT = 'http://localhost:3000';
const adminToken = fs.readFileSync('.admin-token', 'utf8').trim();

const argv = process.argv.slice(2);
const arg = (n, d) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 ? argv[i + 1] : d;
};
const rounds = Number(arg('rounds', 5));
const gapSec = Number(arg('gap', 15));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 每页：路径 + 判定「真的渲染出来了」用的选择器 */
const PAGES = [
  { name: '客户端·笔记', path: '/n/andySOSOS', wait: '.kpi, .stat, .day, [class*="kpi"]' },
  { name: '客户端·狙击榜', path: '/n/andySOSOS/sniping/ranking', wait: '.card, .sort__btn' },
  { name: '客户端·嫌疑人', path: '/n/andySOSOS/sniping/account.b1a0753c8b3a464da64279e4f594379f', wait: '.timeline, .nick' },
  { name: '管理端·概览', path: '/admin', wait: '.ad-card' },
  { name: '管理端·数据', path: '/admin/data/matches', wait: '.ad-card' },
  { name: '管理端·玩家', path: '/admin/players', wait: '.ad-card, table' },
];

const browser = await puppeteer.launch({
  headless: 'shell',
  executablePath: EXEC,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

// 先拿一次 token 进 localStorage（同源）
{
  const p = await browser.newPage();
  await p.goto(`${ROOT}/admin`, { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
  await p.evaluate((t) => localStorage.setItem('adminToken', t), adminToken);
  await p.close();
}

const results = [];

for (let r = 1; r <= rounds; r++) {
  for (const page of PAGES) {
    const p = await browser.newPage();
    await p.setViewport({ width: 420, height: 900 });
    const bad = [];
    const errs = [];
    p.on('requestfailed', (req) => {
      const u = req.url().replace(ROOT, '');
      if (u.startsWith('/api/')) bad.push(`${req.failure()?.errorText} ${u}`);
    });
    p.on('response', (res) => {
      const u = res.url().replace(ROOT, '');
      if (u.startsWith('/api/') && res.status() >= 400) bad.push(`HTTP ${res.status()} ${u}`);
    });
    p.on('pageerror', (e) => errs.push(String(e.message).slice(0, 80)));

    const t0 = Date.now();
    let ok = false;
    let note = '';
    try {
      await p.goto(ROOT + page.path, { waitUntil: 'load', timeout: 25000 });
      await p.waitForSelector(page.wait, { timeout: 12000 });
      ok = true;
    } catch (e) {
      note = /timeout/i.test(String(e)) ? 'timeout' : String(e).slice(0, 60);
    }
    const ms = Date.now() - t0;
    const text = await p.evaluate(() => document.body?.innerText?.slice(0, 120) ?? '');
    await p.close();

    results.push({ round: r, page: page.name, ok, ms, bad: bad.slice(0, 3), errs: errs.slice(0, 2), note, text });
    console.log(
      `[轮${r}] ${ok ? '✓' : '✗'} ${page.name.padEnd(10)} ${String(ms).padStart(6)}ms` +
        (bad.length ? ` | 失败请求 ${bad.length}: ${bad[0]}` : '') +
        (note ? ` | ${note}` : '') +
        (!ok && text ? ` | 页面文本: ${text.replace(/\s+/g, ' ').slice(0, 60)}` : ''),
    );
  }
  if (r < rounds) await sleep(gapSec * 1000);
}

await browser.close();

const fail = results.filter((x) => !x.ok);
console.log(
  `\n合计 ${results.length} 次页面访问 | 成功 ${results.length - fail.length} | 失败 ${fail.length}` +
    (fail.length ? `\n失败页面: ${[...new Set(fail.map((f) => f.page))].join(', ')}` : ''),
);
fs.writeFileSync('/tmp/user-sim.json', JSON.stringify(results, null, 2));
