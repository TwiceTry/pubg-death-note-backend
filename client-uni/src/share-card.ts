import {
  fetchAvailableDates,
  fetchMatches,
  paintShareCard,
  SHARE_CARD_OUT_H,
  SHARE_CARD_OUT_W,
  type ShareCardStats,
} from '@core';
import { whenFontsReady } from './fonts';

/**
 * 小程序分享卡片的**端上**绘制与预渲染。
 *
 * ## 职责边界
 *
 * ```
 * client-core/src/share-card-paint.ts   纯绘制（canvas 2d，无平台 API）
 * client-uni/src/share-card.ts          ← 你在这里：节点登记 / 取数 / 导出 / 缓存
 * client-uni/src/components/MpShareCanvas.vue   页面里那张隐藏 canvas
 * ```
 *
 * 把「画」和「跑」拆开的收益：浏览器里可以用同一个 `paintShareCard()` 出图做
 * 像素级验收（`scripts/render-share-card.mjs`），不需要开发者工具、不需要 appid。
 *
 * ## 三个必须记住的约束
 *
 * 1. **`imageUrl` 不吃 base64**：只认网络图和本地临时文件路径，
 *    `data:image/jpeg;base64,...` 会被**静默忽略**（不报错，卡片退回默认截图）。
 * 2. **`onShareAppMessage` 是同步回调**：不能在里面 await 画图。
 *    必须进页面就预渲染好，回调里只做一次同步查表（`shareImageFor`）。
 * 3. **2d canvas 是原生层**：字体必须用 `loadFontFace` + `scopes:['native']`
 *    加载（见 `fonts.ts`），否则卡片上的字全变系统字体且不报错。
 *
 * ## 数据口径
 *
 * 这个玩家**最新一天**的场次 / 击败 / 死亡 / 吃鸡 / K/D。
 * 复用客户端已有的两个接口（`available-dates` + `matches?date=`），
 * 不新增后端接口。
 */

/** 页面里那张隐藏 canvas 的 id（`MpShareCanvas.vue`） */
export const SHARE_CANVAS_ID = 'pdn-share-canvas';

/* ------------------------------ canvas 节点登记 ------------------------------ */

let canvasNode: any = null;
let canvasCtx: any = null;
let nodeWaiters: Array<() => void> = [];

/** 由 `MpShareCanvas.vue` 在拿到节点后调用 */
export function registerShareCanvas(node: any, ctx: any): void {
  canvasNode = node;
  canvasCtx = ctx;
  // 输出尺寸由 canvas 的像素尺寸决定（CSS 尺寸只影响占位，保持很小）
  node.width = SHARE_CARD_OUT_W;
  node.height = SHARE_CARD_OUT_H;
  const waiters = nodeWaiters;
  nodeWaiters = [];
  waiters.forEach((fn) => fn());
}

/**
 * 页面卸载时调用：节点失效后不能再往上面画。
 *
 * 传 `node` 时只在「当前登记的正是这个节点」时才清空 —— 换页时新页面可能
 * 已经登记了自己的画布，旧页面的卸载回调不能把它清掉。
 */
export function releaseShareCanvas(node?: any): void {
  if (node && canvasNode !== node) return;
  canvasNode = null;
  canvasCtx = null;
}

function whenCanvasReady(timeoutMs = 3000): Promise<boolean> {
  if (canvasNode && canvasCtx) return Promise.resolve(true);
  return new Promise((resolve) => {
    let done = false;
    const wake = () => {
      if (done) return;
      done = true;
      resolve(!!(canvasNode && canvasCtx));
    };
    nodeWaiters.push(wake);
    setTimeout(wake, timeoutMs);
  });
}

/* ------------------------------ 数据 ------------------------------ */

const statsCache = new Map<string, ShareCardStats | null>();

/**
 * 取「最新一天」的战绩。
 *
 * `day` 传了就用那天（越小越好：只查一天，不查区间）；
 * 不传就先 `available-dates` 拿最新一天 —— 和首页打开时的口径一致。
 */
async function loadStats(
  nickname: string,
  day?: string,
): Promise<ShareCardStats | null> {
  const cacheKey = `${nickname}|${day || ''}`;
  if (statsCache.has(cacheKey)) return statsCache.get(cacheKey) ?? null;

  try {
    let date = day;
    if (!date) {
      const dates = await fetchAvailableDates(nickname);
      date = (dates?.dates || [])[0];
    }
    if (!date) {
      statsCache.set(cacheKey, null);
      return null;
    }

    const res = await fetchMatches(nickname, { date });
    const days = res?.days || [];
    const d = days.find((x) => x.date === date) || days[0];
    if (!d) {
      statsCache.set(cacheKey, null);
      return null;
    }

    const stats: ShareCardStats = {
      nickname: res.nickname || nickname,
      day: d.date,
      matches: d.matches?.length || 0,
      kills: d.kills || 0,
      deaths: d.deaths || 0,
      wins: (d.matches || []).filter((m) => !!m.won).length,
    };
    statsCache.set(cacheKey, stats);
    return stats;
  } catch (e) {
    // 拿不到数据就不画：让平台用默认截图，不要把分享入口搞挂
    console.warn('[share-card] 取战绩失败', e);
    // 失败不缓存（审计 C5）：否则一次网络抖动会永久显示空白卡
    statsCache.delete(cacheKey);
    return null;
  }
}

/* ------------------------------ 预渲染与查表 ------------------------------ */

/** key → 本地临时文件路径 */
const tempFiles = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();

const cacheKey = (nickname: string, day?: string) => `${nickname}|${day || ''}`;

/**
 * 同步取「已经画好的封面」。`onShareAppMessage` 里只能调这个。
 *
 * 带日期和不带日期都查一遍：页面上的日期参数只用于拼分享 path，
 * 图片内容永远是最新一天（和原来服务端那张图的口径一样）。
 */
export function shareImageFor(
  nickname: string,
  day?: string,
): string | undefined {
  if (!nickname) return undefined;
  return tempFiles.get(cacheKey(nickname, day)) ?? tempFiles.get(cacheKey(nickname));
}

/**
 * 预渲染分享卡（幂等，同一昵称+日期只跑一次）。
 *
 * 调用时机：页面 `onShow` / 昵称变化时。**不要**在分享回调里调用。
 * 返回本地临时文件路径；失败返回 null（调用方不需要处理）。
 */
export function prepareShareCard(
  nickname: string,
  day?: string,
): Promise<string | null> {
  const name = (nickname || '').trim();
  if (!name) return Promise.resolve(null);

  const key = cacheKey(name, day);
  const cached = tempFiles.get(key);
  if (cached) return Promise.resolve(cached);

  const running = inflight.get(key);
  if (running) return running;

  const task = (async () => {
    try {
      const [ready, stats] = await Promise.all([
        whenCanvasReady(),
        loadStats(name, day),
      ]);
      if (!ready || !stats || !canvasCtx) return null;

      await whenFontsReady();
      // 页面可能在这期间被卸载了
      if (!canvasCtx) return null;

      paintShareCard(canvasCtx, stats);
      const path = await exportTempFile();
      if (!path) return null;
      tempFiles.set(key, path);
      return path;
    } catch (e) {
      console.warn('[share-card] 生成封面失败', e);
      return null;
    } finally {
      inflight.delete(key);
    }
  })();

  inflight.set(key, task);
  return task;
}

/**
 * canvas → 本地临时文件。
 *
 * 两个参数都传：微信的 2d canvas 认 `canvas` 节点，抖音/部分版本认 `canvasId`。
 * 第一次失败再用 `canvasId` 单独重试一次（这个差异在模拟器和真机上还不一样）。
 */
function tryExport(opts: Record<string, any>): Promise<string> {
  return new Promise((resolve, reject) => {
    try {
      uni.canvasToTempFilePath({
        ...opts,
        success: (res: any) => {
          if (res?.tempFilePath) resolve(res.tempFilePath);
          else reject(new Error('empty tempFilePath'));
        },
        fail: reject,
      } as any);
    } catch (e) {
      reject(e);
    }
  });
}

async function exportTempFile(): Promise<string | null> {
  const box = {
    x: 0,
    y: 0,
    width: SHARE_CARD_OUT_W,
    height: SHARE_CARD_OUT_H,
    destWidth: SHARE_CARD_OUT_W,
    destHeight: SHARE_CARD_OUT_H,
    // JPEG：这张图是大面积深色 + 少量文字，PNG 会大 3~4 倍
    fileType: 'jpg' as const,
    quality: 0.88,
  };
  try {
    return await tryExport({ canvas: canvasNode, canvasId: SHARE_CANVAS_ID, ...box });
  } catch {
    try {
      return await tryExport({ canvasId: SHARE_CANVAS_ID, ...box });
    } catch (e) {
      console.warn('[share-card] canvasToTempFilePath 失败', e);
      return null;
    }
  }
}
