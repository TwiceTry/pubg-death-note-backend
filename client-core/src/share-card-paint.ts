/**
 * 分享卡片的**绘制**（纯函数，只依赖 canvas 2d 上下文）。
 *
 * 放在 client-core 而不是壳里，是为了让「同一份布局」能在三处跑：
 *
 * | 运行环境 | 谁提供 ctx |
 * |---|---|
 * | 抖音/微信小程序 | `canvas type="2d"` 的节点（`client-uni/src/share-card.ts`） |
 * | 浏览器预览（无 IDE 验收） | `<canvas>`（`client-uni/scripts/render-share-card.mjs` + puppeteer） |
 *
 * 这里不 import 任何平台 API，也不读写文件 —— 只画。
 *
 * ## 设计
 *
 * 逻辑尺寸 750×600（5:4），按 `SCALE` 输出 600×480：卡片在聊天列表里最大也就
 * 显示这么大，再大纯属浪费流量（600×480 JPEG ≈ 27KB）。
 *
 * ```
 * PUBG DEATH NOTE                        2026.11.29
 * ────────────────────────────────────────────────
 * andySOSOS
 * LATEST DAY
 *
 *   60         28         63        0.95
 *  MATCHES    KILLS     DEATHS       K/D
 * ────────────────────────────────────────────────
 * ▪ WINNER ×4                            OPEN FULL LOG ›
 * ```
 *
 * ## 字体
 *
 * 只用拉丁字体（Black Ops One / Roboto Condensed），卡片文案全英文：
 * CJK 字体动辄十几 MB，而 PUBG 昵称本身是拉丁。字体由调用方加载
 * （小程序 `loadFontFace`，浏览器 `<link>`），这里只写 font-family。
 */

/** 逻辑尺寸（设计稿） */
export const SHARE_CARD_W = 750;
export const SHARE_CARD_H = 600;
/** 输出缩放：750×600 → 600×480 */
export const SHARE_CARD_SCALE = 0.8;
/** 输出像素尺寸 */
export const SHARE_CARD_OUT_W = Math.round(SHARE_CARD_W * SHARE_CARD_SCALE);
export const SHARE_CARD_OUT_H = Math.round(SHARE_CARD_H * SHARE_CARD_SCALE);

const FONT_BODY = '"Roboto Condensed"';
const FONT_BRAND = '"Black Ops One"';

export interface ShareCardStats {
  nickname: string;
  /** `YYYY-MM-DD`，业务时区的那一天 */
  day: string;
  matches: number;
  kills: number;
  deaths: number;
  wins: number;
}

/**
 * 画一张卡片。
 *
 * 同一个 canvas 可能被反复画（换玩家 / 换天），所以第一件事是**重置 transform**，
 * 否则 `scale()` 会一层层累积、越画越大。
 */
export function paintShareCard(ctx: any, s: ShareCardStats): void {
  if (typeof ctx.setTransform === 'function') ctx.setTransform(1, 0, 0, 1, 0, 0);
  else if (typeof ctx.resetTransform === 'function') ctx.resetTransform();
  ctx.scale(SHARE_CARD_SCALE, SHARE_CARD_SCALE);

  const W = SHARE_CARD_W;
  const H = SHARE_CARD_H;

  /* ---------- 底色 + 橙色光晕 ---------- */
  ctx.fillStyle = '#0a0a0a';
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(W / 2, -80, 40, W / 2, -80, 620);
  glow.addColorStop(0, 'rgba(255,165,0,0.20)');
  glow.addColorStop(0.55, 'rgba(255,165,0,0.05)');
  glow.addColorStop(1, 'rgba(255,165,0,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // 右上角三道斜切色块 —— 呼应页面 tab 的平行四边形
  const bars: Array<[number, number, string]> = [
    [0, 20, 'rgba(255,165,0,0.09)'],
    [20, 11, 'rgba(255,165,0,0.05)'],
    [38, 6, 'rgba(255,165,0,0.03)'],
  ];
  for (const [dx, w, color] of bars) {
    ctx.beginPath();
    const x0 = W - 78 + dx;
    ctx.moveTo(x0 + 44, 0);
    ctx.lineTo(x0 + 44 + w, 0);
    ctx.lineTo(x0 + 44 + w - 60, H);
    ctx.lineTo(x0 + 44 - 60, H);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }

  /* ---------- 顶部：品牌 + 日期 ---------- */
  ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = 'rgba(255,165,0,0.55)';
  ctx.shadowBlur = 18;
  ctx.fillStyle = '#ffa500';
  ctx.font = `26px ${FONT_BRAND}`;
  spacedText(ctx, 'PUBG DEATH NOTE', 48, 78, 5);
  ctx.shadowBlur = 0;

  ctx.fillStyle = '#9a9a9a';
  ctx.font = `18px ${FONT_BODY}`;
  ctx.textAlign = 'right';
  ctx.fillText(s.day.replace(/-/g, '.'), W - 48, 76);
  ctx.textAlign = 'left';

  hairline(ctx, 48, 104, W - 96, 'rgba(255,165,0,0.32)');

  /* ---------- 昵称 ---------- */
  ctx.fillStyle = '#f2f2f2';
  ctx.font = `bold 52px ${FONT_BODY}`;
  ctx.fillText(fitText(ctx, s.nickname, W - 96), 48, 196);

  ctx.fillStyle = '#ffa500';
  ctx.fillRect(48, 214, 54, 4);

  ctx.fillStyle = '#6f6f6f';
  ctx.font = `15px ${FONT_BODY}`;
  spacedText(ctx, 'LATEST DAY', 48, 248, 3);

  /* ---------- 指标 ---------- */
  const cells: Array<{ label: string; value: string; color: string }> = [
    { label: 'MATCHES', value: String(s.matches), color: '#e6e6e6' },
    { label: 'KILLS', value: String(s.kills), color: '#2ed573' },
    { label: 'DEATHS', value: String(s.deaths), color: '#ff4757' },
    {
      label: 'K/D',
      value: (s.deaths > 0 ? s.kills / s.deaths : s.kills).toFixed(2),
      color: '#ffa500',
    },
  ];

  const colW = (W - 96) / cells.length;
  cells.forEach((c, i) => {
    const x = 48 + colW * i;
    ctx.fillStyle = c.color;
    ctx.font = `bold 58px ${FONT_BODY}`;
    ctx.fillText(c.value, x, 366);

    ctx.fillStyle = '#6f6f6f';
    ctx.font = `14px ${FONT_BODY}`;
    spacedText(ctx, c.label, x, 398, 2);
  });

  hairline(ctx, 48, 452, W - 96, 'rgba(255,255,255,0.10)');

  /* ---------- 底部：吃鸡次数 + 行动号召 ---------- */
  const chipY = 486;
  if (s.wins > 0) {
    const label = `WINNER × ${s.wins}`;
    ctx.font = `bold 16px ${FONT_BODY}`;
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(255,165,0,0.16)';
    roundRect(ctx, 48, chipY, tw + 28, 34, 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,165,0,0.45)';
    ctx.lineWidth = 1;
    roundRect(ctx, 48, chipY, tw + 28, 34, 4);
    ctx.stroke();
    ctx.fillStyle = '#ffd479';
    ctx.fillText(label, 62, chipY + 23);
  } else {
    ctx.font = `15px ${FONT_BODY}`;
    ctx.fillStyle = '#5c5c5c';
    ctx.fillText('NO CHICKEN DINNER', 48, chipY + 22);
  }

  ctx.font = `bold 17px ${FONT_BODY}`;
  ctx.fillStyle = '#ffa500';
  ctx.textAlign = 'right';
  ctx.fillText('OPEN FULL LOG ›', W - 48, chipY + 23);
  ctx.textAlign = 'left';

  ctx.fillStyle = 'rgba(255,255,255,0.22)';
  ctx.font = `13px ${FONT_BODY}`;
  spacedText(ctx, 'PUBG DEATH NOTE  /  TELEMETRY REPORT', 48, H - 36, 2);

  /* ---------- 最底部一条品牌色细线（裁切安全区） ---------- */
  ctx.fillStyle = 'rgba(255,165,0,0.25)';
  ctx.fillRect(0, H - 6, W, 6);
}

/* ------------------------------ 绘图小工具 ------------------------------ */

/** 带字距的文本（canvas 没有 letter-spacing） */
function spacedText(
  ctx: any,
  text: string,
  x: number,
  y: number,
  gap: number,
): void {
  let cx = x;
  for (const ch of text) {
    ctx.fillText(ch, cx, y);
    cx += ctx.measureText(ch).width + gap;
  }
}

/** 超宽文本按像素截断，补 `...` */
function fitText(ctx: any, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = text;
  while (out.length > 1 && ctx.measureText(out + '...').width > maxWidth) {
    out = out.slice(0, -1);
  }
  return out + '...';
}

function hairline(
  ctx: any,
  x: number,
  y: number,
  w: number,
  color: string,
): void {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, 1);
}

function roundRect(
  ctx: any,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
