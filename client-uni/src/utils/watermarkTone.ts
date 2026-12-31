/**
 * 地图昵称水印的自适应配色。
 *
 * 思路：读取当前地图的 256px 缩略图（H5 canvas），按水印 4×10 网格采样
 * 「当前可视地图区域」中每个水印格子的平均亮度，自动选择：
 *   - 暗背景 → 白色文字
 *   - 亮背景 → 深色文字
 * 并按目标对比度（约 30/255 亮度差）自动计算透明度（限制在 13%~19%），
 * 保证截图里能看清玩家昵称，又不会盖住地图和死亡标记。
 *
 * 画布不可用 / 跨域失败（小程序或异常）时返回 null，组件回落 CSS 默认浅色。
 */
export const WATERMARK_COLS = 4;
export const WATERMARK_ROWS = 10;
export const WATERMARK_COUNT = WATERMARK_COLS * WATERMARK_ROWS;

export interface WatermarkCellTone {
  color: string;
  light: boolean;
}

export interface WatermarkLuma {
  w: number;
  h: number;
  data: Float32Array;
}

export interface WatermarkRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const SAMPLE_SIZE = 128;
const TARGET_CONTRAST = 30;
const MIN_ALPHA = 0.13;
const MAX_ALPHA = 0.19;

const lumaCache = new Map<string, WatermarkLuma | null>();

export function defaultWatermarkTone(): WatermarkCellTone {
  return { color: '', light: true };
}

export function loadWatermarkLuma(url: string): Promise<WatermarkLuma | null> {
  if (lumaCache.has(url)) return Promise.resolve(lumaCache.get(url) ?? null);
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      resolve(null);
      return;
    }
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = SAMPLE_SIZE;
        canvas.height = SAMPLE_SIZE;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          lumaCache.set(url, null);
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const px = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
        const data = new Float32Array(SAMPLE_SIZE * SAMPLE_SIZE);
        for (let i = 0, j = 0; i < px.length; i += 4, j++) {
          data[j] = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
        }
        const lum: WatermarkLuma = { w: SAMPLE_SIZE, h: SAMPLE_SIZE, data };
        lumaCache.set(url, lum);
        resolve(lum);
      } catch {
        lumaCache.set(url, null);
        resolve(null);
      }
    };
    img.onerror = () => {
      lumaCache.set(url, null);
      resolve(null);
    };
    img.src = url;
  });
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function toneForLuma(luma: number): WatermarkCellTone {
  if (luma < 128) {
    const alpha = Math.min(
      MAX_ALPHA,
      Math.max(MIN_ALPHA, TARGET_CONTRAST / Math.max(1, 255 - luma)),
    );
    return { color: `rgba(255,255,255,${alpha.toFixed(3)})`, light: true };
  }
  const alpha = Math.min(
    MAX_ALPHA,
    Math.max(MIN_ALPHA, TARGET_CONTRAST / Math.max(1, luma)),
  );
  return { color: `rgba(10,12,16,${alpha.toFixed(3)})`, light: false };
}

function avgLumaInRect(
  lum: WatermarkLuma,
  nx0: number,
  ny0: number,
  nx1: number,
  ny1: number,
): number {
  const W = lum.w;
  const H = lum.h;
  const x0 = Math.max(0, Math.min(W - 1, Math.floor(nx0 * W)));
  const x1 = Math.max(x0 + 1, Math.min(W, Math.ceil(nx1 * W)));
  const y0 = Math.max(0, Math.min(H - 1, Math.floor(ny0 * H)));
  const y1 = Math.max(y0 + 1, Math.min(H, Math.ceil(ny1 * H)));
  const stepX = Math.max(1, Math.floor((x1 - x0) / 4));
  const stepY = Math.max(1, Math.floor((y1 - y0) / 4));
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y += stepY) {
    for (let x = x0; x < x1; x += stepX) {
      sum += lum.data[y * W + x];
      count++;
    }
  }
  return count ? sum / count : 128;
}

/**
 * 根据当前可视地图区域（归一化 [0,1] 坐标）计算 40 个水印格子的颜色。
 * rect 为当前视口对应的地图归一化范围：放大/平移后只采样可见部分。
 */
export function buildWatermarkTones(
  lum: WatermarkLuma | null,
  rect: WatermarkRect,
): WatermarkCellTone[] {
  const rx0 = clamp01(Math.min(rect.x0, rect.x1));
  const rx1 = clamp01(Math.max(rect.x0, rect.x1));
  const ry0 = clamp01(Math.min(rect.y0, rect.y1));
  const ry1 = clamp01(Math.max(rect.y0, rect.y1));
  const dx = Math.max(1e-4, rx1 - rx0);
  const dy = Math.max(1e-4, ry1 - ry0);
  const out: WatermarkCellTone[] = [];
  for (let row = 0; row < WATERMARK_ROWS; row++) {
    for (let col = 0; col < WATERMARK_COLS; col++) {
      if (!lum) {
        out.push(defaultWatermarkTone());
        continue;
      }
      // 采样水印格子中央 70% 区域（旋转文字主要覆盖范围）
      const vx0 = (col + 0.15) / WATERMARK_COLS;
      const vx1 = (col + 0.85) / WATERMARK_COLS;
      const vy0 = (row + 0.15) / WATERMARK_ROWS;
      const vy1 = (row + 0.85) / WATERMARK_ROWS;
      const luma = avgLumaInRect(
        lum,
        rx0 + vx0 * dx,
        ry0 + vy0 * dy,
        rx0 + vx1 * dx,
        ry0 + vy1 * dy,
      );
      out.push(toneForLuma(luma));
    }
  }
  return out;
}
