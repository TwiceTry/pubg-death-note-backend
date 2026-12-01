/**
 * 分享卡片「无 IDE / 无 appid」验收脚本。
 *
 * 用浏览器把 `client-core/src/share-card-paint.ts` 的同一个 `paintShareCard()`
 * 跑一遍，导出 600×480 JPEG —— 和真机上 canvas 的输出尺寸、字体、布局一致。
 *
 * 为什么要这么绕：小程序的 `canvasToTempFilePath`、`loadFontFace` 只能在真机/IDE
 * 里跑，但**布局和字体**是纯 canvas 2d 的事，浏览器里能 1:1 复现。
 * 于是真机只剩「导出 + 分享面板」一次验收，改一行间距不用再扫一次码。
 *
 * ```bash
 * cd client-uni
 * npm run card:preview          # → dist/share-card-preview/*.jpg
 * ```
 *
 * 注意：需要 Google Fonts 可达（Black Ops One / Roboto Condensed）。
 * 断网时会退化成系统字体，脚本会打印 `[warn]` —— 那时的图只能验布局、不能验字体。
 */
import { buildSync } from 'esbuild';
import { mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const here = dirname(fileURLToPath(import.meta.url));
const clientUni = resolve(here, '..');
const paintEntry = resolve(clientUni, '../client-core/src/share-card-paint.ts');
const outDir = resolve(clientUni, 'dist/share-card-preview');

/* ---------------------------- 1. 把绘制函数打成 IIFE ---------------------------- */

const bundled = buildSync({
  entryPoints: [paintEntry],
  bundle: true,
  format: 'iife',
  globalName: 'PDNShareCard',
  target: 'es2020',
  write: false,
  logLevel: 'warning',
}).outputFiles[0].text;

/* ---------------------------- 2. 三组样例数据 ---------------------------- */

const samples = [
  {
    name: 'typical',
    stats: {
      nickname: 'andySOSOS',
      day: '2026-11-29',
      matches: 60,
      kills: 28,
      deaths: 63,
      wins: 4,
    },
  },
  {
    name: 'long-nickname',
    stats: {
      nickname: 'IIIIIlllll_ThisNicknameIsWayTooLong_0001',
      day: '2026-11-29',
      matches: 12,
      kills: 0,
      deaths: 12,
      wins: 0,
    },
  },
  {
    name: 'zero-death',
    stats: {
      nickname: 'noDeath',
      day: '2026-11-29',
      matches: 3,
      kills: 9,
      deaths: 0,
      wins: 1,
    },
  },
];

/* ---------------------------- 3. 浏览器里画 + 截图 ---------------------------- */

const html = `<!doctype html>
<html><head><meta charset="utf-8">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Black+Ops+One&family=Roboto+Condensed:wght@400;700&display=block" rel="stylesheet">
<style>
  html,body{margin:0;padding:0;background:#0a0a0a}
  canvas{display:block;width:600px;height:480px}
</style>
</head><body>
<canvas id="card" width="600" height="480"></canvas>
<script>${bundled}</script>
</body></html>`;

mkdirSync(outDir, { recursive: true });

const browser = await puppeteer.launch({
  // 'shell' = chrome-headless-shell：比完整 Chrome 省资源，CI 里通常只装了这个。
  // 想用本机自己的 Chrome 就设 PUPPETEER_EXECUTABLE_PATH。
  headless: 'shell',
  ...(process.env.PUPPETEER_EXECUTABLE_PATH
    ? { executablePath: process.env.PUPPETEER_EXECUTABLE_PATH }
    : {}),
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none'],
});

try {
  const page = await browser.newPage();
  await page.setViewport({ width: 600, height: 480, deviceScaleFactor: 1 });
  await page.setContent(html, { waitUntil: 'load' });

  // 字体就绪（断网时不一定是真字体，下面会判断并提示）
  const fonts = await page.evaluate(async () => {
    const want = ['Black Ops One', 'Roboto Condensed'];
    // 触发一次 measure，逼浏览器真正加载
    const c = document.createElement('canvas').getContext('2d');
    for (const f of want) {
      c.font = `20px "${f}"`;
      c.measureText('x');
    }
    await document.fonts.ready;
    return want.map((f) => ({
      family: f,
      loaded: document.fonts.check(`20px "${f}"`),
    }));
  });

  const missing = fonts.filter((f) => !f.loaded).map((f) => f.family);
  if (missing.length) {
    console.warn(
      `[warn] 字体没加载到：${missing.join(', ')} —— 这张图只能验布局，字体是系统回退`,
    );
  }

  const handle = await page.$('#card');
  for (const { name, stats } of samples) {
    await page.evaluate((s) => {
      const canvas = document.getElementById('card');
      const ctx = canvas.getContext('2d');
      window.PDNShareCard.paintShareCard(ctx, s);
    }, stats);

    const file = join(outDir, `${name}.jpg`);
    const buf = await handle.screenshot({ type: 'jpeg', quality: 88 });
    writeFileSync(file, buf);
    console.log(
      `${name.padEnd(14)} ${stats.nickname.padEnd(40)} ${(statSync(file).size / 1024).toFixed(1)}KB  ${file}`,
    );
  }
} finally {
  await browser.close();
}
