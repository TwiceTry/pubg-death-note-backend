/**
 * 品牌字体（Black Ops One / Roboto Condensed）的加载与就绪通知。
 *
 * ## 为什么单独拆出来
 *
 * 页面的文字渲染和小程序的 canvas 分享卡**都要这两款字体**，但要求不一样：
 *
 * | | 页面文字 | canvas 分享卡 |
 * |---|---|---|
 * | 加载方式 | H5 用 `<link>`，小程序 `loadFontFace` | 只能 `loadFontFace` |
 * | 作用域 | webview | **native**（2d canvas 是原生渲染层） |
 * | 时序 | 没加载完只是字重不同，不影响排版 | 没加载完就 `fillText`，**整张卡变成系统字体** |
 *
 * 第二条是最容易漏的：`wx/tt.loadFontFace` 的 `scopes` 默认只有 `['webview']`，
 * 而 canvas 2d 走 native，不显式声明的话字体在页面上生效、在 canvas 里不生效，
 * 而且**不报错**。
 *
 * 所以这里统一加载一次（`global: true` + `scopes: ['webview','native']`），
 * 并暴露一个 `whenFontsReady()` 给分享卡用：画之前 await 它，
 * 失败/超时也照画（退化成系统字体，好过白图）。
 */

export interface BrandFontFace {
  family: string;
  source: string;
  weight?: string;
}

export const BRAND_FONTS: BrandFontFace[] = [
  {
    family: 'Black Ops One',
    source:
      'url("https://fonts.gstatic.com/s/blackopsone/v20/UXW2yZndl7aq_4YQ6tcpuEGi4hZJ_P2bJw.woff2")',
  },
  {
    family: 'Roboto Condensed',
    source:
      'url("https://fonts.gstatic.com/s/robotocondensed/v25/ieVl2ZhZI2eCN5jzbjEETS9weq8-19K7DQ.woff2")',
    weight: '400',
  },
  {
    family: 'Roboto Condensed',
    source:
      'url("https://fonts.gstatic.com/s/robotocondensed/v25/ieVl2ZhZI2eCN5jzbjEETS9weq8-19K7DQ.woff2")',
    weight: '700',
  },
];

/** 字体全部失败时也不能把分享卡卡死：最多等这么久就照画 */
const FONT_TIMEOUT_MS = 2500;

let ready: Promise<void> | null = null;

/**
 * 加载品牌字体，返回「可以开始画 canvas 了」的 Promise（幂等）。
 *
 * H5 由 `public/index.html` 的 `<link>` 负责，这里直接 resolved。
 */
export function loadBrandFonts(): Promise<void> {
  if (ready) return ready;

  // 用局部变量赋值再统一写回 `ready`：
  // 这样源码里的两个条件编译分支都能通过类型检查（构建时只会留下一个）。
  let p: Promise<void>;

  // #ifndef MP
  p = Promise.resolve();
  // #endif

  // #ifdef MP
  p = new Promise<void>((resolve) => {
    let left = BRAND_FONTS.length;
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const one = () => {
      left -= 1;
      if (left <= 0) finish();
    };

    // 兜底：某些端 fail 不回调 / 断网时一直挂着，不能让分享卡永远出不来
    setTimeout(finish, FONT_TIMEOUT_MS);

    for (const f of BRAND_FONTS) {
      try {
        uni.loadFontFace({
          global: true,
          family: f.family,
          source: f.source,
          // native = canvas 2d 用的渲染层；少了它 canvas 里拿不到字体
          scopes: ['webview', 'native'],
          ...(f.weight ? { weight: f.weight } : {}),
          success: one,
          fail: one,
        } as any);
      } catch {
        one();
      }
    }
  });
  // #endif

  ready = p;
  return ready;
}

/** 等字体就绪（含超时兜底）；永远是 resolved，调用方不用 try/catch */
export function whenFontsReady(): Promise<void> {
  return loadBrandFonts().catch(() => undefined);
}
