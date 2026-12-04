/**
 * 检查客户端日历的四个导航按钮：**是否切换日期**、**是否真的把对应日期的数据拉过来**。
 *
 * 判定方法：每次点击后同时记录
 *   ① 地址栏的 `?date=`（选中日期）
 *   ② 页面上 KPI 的文字（击杀/死亡/场次）
 *   ③ 这段时间内打过的 `/api/` 请求
 *
 * 若 ① 变了而 ② 没变、且 ③ 没有新请求 → 就是「只改了高亮，没拉数据」。
 */
import puppeteer from 'puppeteer';

const EXEC =
  '/home/twist/.cache/puppeteer/chrome-headless-shell/linux-131.0.6778.204/chrome-headless-shell-linux64/chrome-headless-shell';
const URL = 'http://localhost:3000/n/andySOSOS';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const b = await puppeteer.launch({
  headless: 'shell',
  executablePath: EXEC,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const p = await b.newPage();
await p.setViewport({ width: 420, height: 1000, deviceScaleFactor: 1 });

const reqs = [];
p.on('request', (r) => {
  const u = r.url().replace('http://localhost:3000', '');
  if (u.startsWith('/api/')) reqs.push(u.split('?')[0]);
});

const snap = async (label) => {
  const before = reqs.length;
  await sleep(1600);
  const state = await p.evaluate(() => {
    const kpi = [...document.querySelectorAll('.kpi, .stat, [class*="kpi"]')]
      .map((e) => e.innerText.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, 6);
    const title = document.querySelector('.calendar-title')?.innerText?.trim() ?? '';
    const sel = document.querySelector('.calendar-day.is-selected, .calendar-day.selected')?.innerText?.trim() ?? '';
    const firstMatch = document.querySelector('.match, .kill-item, .card')?.innerText?.replace(/\s+/g, ' ').slice(0, 60) ?? '';
    return { date: new URLSearchParams(location.search).get('date'), kpi, title, sel, firstMatch };
  });
  console.log(
    `  ${label.padEnd(18)} date=${String(state.date).padEnd(11)} | 月标题「${state.title}」| 选中「${state.sel}」` +
      `\n     KPI: ${state.kpi.join(' / ')}` +
      `\n     首条对局: ${state.firstMatch} | 新增请求: ${reqs.slice(before).join(', ') || '(无)'}`,
  );
  return state;
};

await p.goto(URL, { waitUntil: 'load', timeout: 30000 });
await sleep(3000);
console.log('=== 初始 ===');
const s0 = await snap('打开页面');

console.log('\n=== ‹ 前一天（navigatePrev）===');
await p.click('.cal-nav:nth-of-type(2)').catch(() => p.evaluate(() => document.querySelectorAll('.cal-nav')[1]?.click()));
const s1 = await snap('点 ‹');

console.log('\n=== › 后一天（navigateNext）===');
await p.evaluate(() => document.querySelectorAll('.cal-nav')[2]?.click());
const s2 = await snap('点 ›');

console.log('\n=== « 向前翻（navigatePrevCycle）===');
await p.evaluate(() => document.querySelectorAll('.cal-nav')[0]?.click());
const s3 = await snap('点 «');

console.log('\n=== » 向后翻（navigateNextCycle）===');
await p.evaluate(() => document.querySelectorAll('.cal-nav')[3]?.click());
const s4 = await snap('点 »');

console.log('\n=== 直接点某一天（对照，应该会拉数据）===');
const clicked = await p.evaluate(() => {
  const days = [...document.querySelectorAll('.calendar-day')].filter((d) => !d.className.includes('other') && !d.className.includes('other-month'));
  const target = days.find((d) => !d.className.includes('is-selected')) ?? days[1];
  if (!target) return null;
  const label = target.innerText.trim();
  target.click();
  return label;
});
const s5 = await snap(`点日期 ${clicked}`);

await b.close();

const changed = (a, b2) => JSON.stringify(a) !== JSON.stringify(b2);
console.log('\n=== 结论 ===');
console.log(`‹ 改日期: ${changed(s0.date, s1.date)} | 改数据(KPI): ${changed(s0.kpi, s1.kpi)}`);
console.log(`› 改日期: ${changed(s1.date, s2.date)} | 改数据(KPI): ${changed(s1.kpi, s2.kpi)}`);
console.log(`« 改日期: ${changed(s2.date, s3.date)} | 改数据(KPI): ${changed(s2.kpi, s3.kpi)}`);
console.log(`» 改日期: ${changed(s3.date, s4.date)} | 改数据(KPI): ${changed(s3.kpi, s4.kpi)}`);
console.log(`点日期 改数据(KPI): ${changed(s4.kpi, s5.kpi)}`);
