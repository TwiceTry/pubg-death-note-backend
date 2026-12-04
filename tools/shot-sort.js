/** 排行榜排序下拉：窄屏 + 宽屏截图（点开面板后） */
const puppeteer = require('puppeteer');
const EXEC =
  '/home/twist/.cache/puppeteer/chrome-headless-shell/linux-131.0.6778.204/chrome-headless-shell-linux64/chrome-headless-shell';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const b = await puppeteer.launch({
    headless: 'shell',
    executablePath: EXEC,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  for (const [w, h, tag] of [
    [375, 812, 'p375'],
    [420, 900, 'p420'],
    [820, 900, 'p820'],
    [1280, 800, 'p1280'],
  ]) {
    const p = await b.newPage();
    await p.setViewport({ width: w, height: h, deviceScaleFactor: 2 });
    const errs = [];
    p.on('pageerror', (e) => errs.push(e.message));
    await p.goto('http://localhost:3000/n/andySOSOS/sniping/ranking', {
      waitUntil: 'load',
      timeout: 40000,
    });
    await sleep(9000);
    // 点开排序面板
    const clicked = await p.evaluate(() => {
      const btn = document.querySelector('.sort__btn');
      if (!btn) return false;
      btn.click();
      return true;
    });
    await sleep(700);
    const info = await p.evaluate(() => {
      const m = document.querySelector('.sort__menu');
      const btn = document.querySelector('.sort__btn');
      const r = m?.getBoundingClientRect();
      const rb = btn?.getBoundingClientRect();
      return {
        clicked: !!btn,
        btn: rb ? { x: Math.round(rb.x), y: Math.round(rb.y), w: Math.round(rb.width), h: Math.round(rb.height) } : null,
        menu: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null,
        items: [...document.querySelectorAll('.sort__item')].map((e) => e.innerText.trim()),
        btnText: btn?.innerText.replace(/\n/g, ' '),
      };
    });
    console.log(`[${w}px]`, JSON.stringify(info));
    await p.screenshot({ path: `/tmp/sort-${tag}.png`, fullPage: false });
    if (errs.length) console.log('  errors:', errs.slice(0, 2));
    await p.close();
  }
  await b.close();
})();
