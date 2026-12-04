/**
 * 嫌疑人详情「逐场记录」滚动条：窄屏 / 宽屏，各拍「顶部」「滚到底」两张。
 *
 * 依赖装法见 docs/architecture.md §8.5（解包到 ~/.cache/chrome-libs）。
 *   LD_LIBRARY_PATH=~/.cache/chrome-libs/root/usr/lib/x86_64-linux-gnu node tools/shot-timeline.js
 */
const puppeteer = require('puppeteer');

const EXEC =
  '/home/twist/.cache/puppeteer/chrome-headless-shell/linux-131.0.6778.204/chrome-headless-shell-linux64/chrome-headless-shell';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 真实路由是 /n/:nick/sniping/:suspectId */
const URL =
  'http://localhost:3000/n/andySOSOS/sniping/account.b1a0753c8b3a464da64279e4f594379f';

(async () => {
  const b = await puppeteer.launch({
    headless: 'shell',
    executablePath: EXEC,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });

  for (const [w, h, tag] of [
    [420, 900, 'narrow'],
    [1280, 900, 'wide'],
  ]) {
    const p = await b.newPage();
    await p.setViewport({ width: w, height: h, deviceScaleFactor: 2 });
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto(URL, { waitUntil: 'load', timeout: 40000 });

    try {
      await p.waitForSelector('.timeline', { timeout: 30000 });
    } catch {
      console.log(`[${w}px] 没等到 .timeline`, JSON.stringify(errs.slice(0, 2)));
      await p.close();
      continue;
    }

    const info = await p.evaluate(() => {
      const el = document.querySelector('.timeline');
      el.scrollIntoView({ block: 'center' });
      return {
        h: Math.round(el.clientHeight),
        scrollH: Math.round(el.scrollHeight),
        canScroll: el.scrollHeight > el.clientHeight,
        maxHeight: getComputedStyle(el).maxHeight,
        items: document.querySelectorAll('.tl-item').length,
      };
    });
    console.log(`[${w}px]`, JSON.stringify(info));
    await sleep(600);
    await p.screenshot({ path: `/tmp/tl-${tag}-top.png` });

    await p.evaluate(() => {
      const el = document.querySelector('.timeline');
      if (el) el.scrollTop = el.scrollHeight;
    });
    await sleep(600);
    await p.screenshot({ path: `/tmp/tl-${tag}-bottom.png` });
    await p.close();
  }

  await b.close();
  console.log('done');
})();
