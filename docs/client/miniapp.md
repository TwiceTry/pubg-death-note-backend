# 客户端多端（小程序 + Web）与请求中间层

> 目标：**一套业务代码**，同时产出
> 电脑/手机浏览器（H5）、抖音小程序，后续再加微信小程序。
>
> 本文写的是「为什么这么分层」和「换通路/加平台时改哪里」，
> 页面设计与 web 端一致的细节见 `frontend.md`，接口清单见 `api.md`。

---

## 0. 结论先放这里

| 问题 | 答案 |
|---|---|
| 用什么框架 | uni-app（Vue 3 + Vite），一堆壳 |
| 业务代码放哪 | 仓库根 `client-core/`（**平台无关**） |
| 壳放哪 | `client-uni/`（只放平台实现 + 页面 + manifest） |
| 老的 web 客户端怎么办 | **已删除**：客户端只有这一份实现（git 历史里能翻回去） |
| 小程序连不上后端怎么办 | 请求中间层自动切云函数 `api-proxy` |
| 加微信小程序要写多少 | 一个 `manifest.json` 配置 + 一次 `build:mp-weixin`；业务代码零改动 |

---

## 1. 为什么拆两层

小程序和浏览器的差别不在「界面」，而在三件事：

| | 浏览器 | 抖音/微信小程序 |
|---|---|---|
| 网络 | `fetch` 打任意域名 | 只能打**已备案 + 已加白名单**的域名 |
| 全局对象 | `window` / `document` / `localStorage` / `navigator` | `uni.*`（`window` 不存在） |
| 路由 | URL 可以分享 | 没有可分享 URL，只能按钮转发 |

如果把这三件事混在业务代码里，加一个端就要把 store、api、组件全改一遍。
所以拆成：

```
client-core/                      业务：接口 / store / 格式化（不知道自己在哪跑）
  src/platform.ts                 ← 平台能力接口（时区/存储/剪贴板/toast）
  src/transport/{http,uni,cloud}  ← 请求中间层
  src/client.ts                   ApiClient：解包 + 时区头 + 重试 + 错误收敛
  src/runtime.ts                  装配入口 installClientRuntime()
  src/api/*, src/stores/*, src/utils/*

client-uni/                       壳：平台实现 + 页面（只认 @core 暴露的接口）
  src/platform/uni-platform.ts    实现 ClientPlatform
  src/platform/cloud.ts           tt.cloud / wx.cloud → CloudCaller
  src/bootstrap.ts                选通路模式并 install
  src/pages/*, src/components/*   页面与展示组件
  cloudfunctions/api-proxy/       云函数（三个端共用一份）
```

依赖方向只有一个：**壳 → core**。core 里出现 `uni.` / `tt.` / `wx.` / `window`
就是分层被破坏了。

---

## 2. 请求中间层（重点）

### 2.1 三层结构

```
api/death-note.ts         业务：只说「GET /death-note/nickname/x/matches」
      ↓
ApiClient                横切：X-Timezone、X-Client-Platform、解包、
                         重试、HTTP 状态 + 后端 code → ApiError
      ↓
Transport                通路：http(fetch) / uni(uni.request) / cloud(云函数)
      ↓
后端 /api/v1/*    或    云函数 api-proxy → 后端 /api/v1/*
```

业务代码**永远不知道**请求最终打给了谁。换通路 = 换一个 Transport。

### 2.2 四种通路模式

由 `VITE_TRANSPORT` 决定（不配就用平台默认值）：

| 模式 | 行为 | 典型用途 |
|---|---|---|
| `http` | 只直连后端 | 浏览器（默认） |
| `cloud` | 只走云函数 | 小程序 + 后端域名不可直连 |
| `http-then-cloud` | 先直连，失败切云函数 | 小程序默认（两种能力都有） |
| `cloud-then-http` | 先云函数，失败切直连 | 云函数额度有限、平时想省 |

默认值：H5 = `http`；小程序 = 有云能力时 `http-then-cloud`，否则 `http`。

### 2.3 什么时候才降级

**只有「请求没到达后端」才换通路**（`isTransportFailure`）：

- 网络异常 / 超时 / 连不上 → `status 0`
- 5xx（网关 502、后端挂了）

业务错误（404 玩家不存在、409 任务在跑、400 参数错）**不降级** ——
后端已经答复了，换云函数只会拿到同一句话，还把延迟翻倍。

### 2.4 熔断（不然每个请求都要多等一次超时）

`createFallbackTransport` 自带熔断：

```
连续失败 >= failureThreshold（默认 1）  → 熔断 60s，期内直接走备通路
熔断期结束后第一个请求 = 探针：成功则恢复主通路，失败继续熔断
```

没有熔断的话，主通路挂掉时**每一次**请求都要先等满 20s 超时才切，
用户看到的就是「整个应用都卡死」。

### 2.5 重试

`ApiClient` 对网络错误和 5xx 再试 1 次（400ms 退避）。业务错误不重试。

### 2.6 请求头

| 头 | 值 | 为什么 |
|---|---|---|
| `X-Timezone` | `Asia/Shanghai` / 系统 IANA 名 | 后端按它算「哪一天」，见 `conventions.md §3` |
| `X-Client-Platform` | `web` / `mp-toutiao` / `mp-weixin` | 出问题时一眼看出是哪个端在打 |

小程序里拿不到系统时区名（没有 `Intl`）时回退 `VITE_DEFAULT_TZ`
（默认 `Asia/Shanghai`，**必须与后端 `TZ` 一致**）。

---

## 3. 云函数 `api-proxy`

### 3.1 为什么必须有

本项目后端线上挂在非标准端口（`:55510`，自签证书），
小程序 `uni.request` 打不了；域名也没做备案白名单。
云函数跑在平台服务器上，没有这个限制，于是让它代理一跳：

```
小程序 --callFunction--> 云函数 api-proxy --HTTPS--> 后端 /api/v1/*
```

### 3.2 协议（`client-core/src/transport/cloud.ts` ↔ `cloudfunctions/api-proxy/index.js`）

入参：

```json
{ "path": "/api/v1/death-note/nickname/xxx/matches",
  "method": "GET",
  "query": { "limit": 30 },
  "body": null,
  "headers": { "X-Timezone": "Asia/Shanghai", "X-Client-Platform": "mp-toutiao" } }
```

出参（**保持后端原始响应体，不解包**）：

```json
{ "status": 200, "data": { "success": true, "data": { ... } } }
```

`status: 0` 表示上游不可达 —— 中间层据此判定「可以换通路」。

### 3.3 安全边界

- 云函数只允许 `/api/v1/{death-note,sniping,plugins}` 前缀
- 管理端接口（`/admin/*`）一律 403 —— 否则云函数就是绕过 `x-admin-token` 的后门
- 只白名单转发 `X-Timezone`，cookie / authorization 全部丢弃
- 云函数里不存任何密钥，后端地址走环境变量 `API_BASE`

### 3.4 部署

| 平台 | 步骤 |
|---|---|
| 微信 | 云开发 → 新建 Node 云函数 `api-proxy` → 上传 `cloudfunctions/api-proxy` → 环境变量 `API_BASE` |
| 抖音 | 开放平台 → 云函数 → 同上（两种平台都吃 `exports.main`） |

前端对应地配 `VITE_CLOUD_FUNCTION=api-proxy`（默认值就是它）。

---

## 4. 页面与 web 端的差异

页面逻辑、数据口径、视觉 token 与 web 端一一对应（同一份 store、同一批接口），
不同的只有「入口」和「容器」：

| | web 客户端 | 小程序客户端 |
|---|---|---|
| 当前玩家 | 深链 `?n=昵称`，其次本地存储 `pdn.nickname` | 本地存储 `pdn.nickname`（没有可分享 URL） |
| 分享 | 复制链接 | 复制链接（`/n/昵称`，与老链接同形），微信侧可后续换成卡片转发 |
| 导航 | `vue-router` | `pages.json` + `uni.navigateTo` / tabBar |
| 日期选择 | 月历网格（可跨月） | 横向日期条 + 「近 7/30 天」快捷 |
| 击杀明细 | 展开时懒加载 | 同（小程序的明细接口调用量更敏感） |

| 页面 | 干什么 |
|---|---|
| `pages/landing/landing` | **落地页（根路由 `/n/`）**：项目介绍 + 管理端配置的推荐玩家入口；昵称搜索暂时关闭 |
| — | 各页标题在运行时由 `usePageTitle()` 写（H5 写 `document.title`、小程序 `setNavigationBarTitle`），三套语言各一份；`pages.json` 的标题只是首帧兜底 |
| — | 外壳顶部条**只在 H5 出现**：`← 首页`（回落地页，即原「换人」）与 `分享链接 ↗`；小程序顶上左右是平台胶囊/原生返回，不放任何自己的东西 |
| `pages/index/index` | 死亡笔记：KPI + 快捷区间 + 月历 + 按天分组的对局（明细懒加载） |
| `pages/victim/victim` | 交手记录：双向击杀对比 + 昵称/曾用名联想 |
| `pages/sniping/sniping` | 同场统计：**按场逐局**展开（`MpMatchAnalysis`），日期条选范围 |
| `pages/sniping/ranking` | 同场排行：档位页签（全部/高度/中度/轻度）+ 排序下拉 + 榜单行 |
| `pages/sniping/suspect` | 嫌疑人详情：三个迹象 + 击杀往来 + 逐场证据（可跳回该场分析） |

> 榜单与「按场」是**两个独立页面**（不是同组件的两种视图）；`/sniping/matches`
> 这种旧地址由 `url-sync.ts` 重写到 `sniping`。

---

## 5. 构建与发布

```bash
cd client-uni
npm install
cp .env.example .env.local          # 填 VITE_API_BASE / VITE_TRANSPORT

npm run dev:h5                      # http://localhost:5180/n/
npm run dev:mp-toutiao              # dist/dev/mp-toutiao → 抖音开发者工具导入
npm run build:h5                    # dist/build/h5
npm run build:mp-toutiao            # dist/build/mp-toutiao
npm run build:mp-weixin             # dist/build/mp-weixin
```

仓库根还有快捷脚本：`npm run build:client:h5` / `:douyin` / `:weixin`。

- **H5**：`manifest.json → h5.router.base = /n/`，`h5.router.mode = history`
  —— **不要用 hash**：URL 里出现 `#` 会和老 web 端的 `/n/:nickname` 完全不是一回事，
  分享出去的链接也难看。history 模式需要服务端把所有 `/n/*` 都回 `public/n/index.html`
  （`src/main.ts` 里已经挂了 `GET /n/*splat`，直接刷新 `/n/pages/sniping/ranking` 也能开）。
  打 `npm run build:h5:server`（`UNI_OUTPUT_DIR=../public/n`）直接进后端的
  静态目录，和 `/api/v1` 同域 —— 浏览器端不需要任何跨域配置：

  | 路径 | 谁处理 |
  |---|---|
  | `/n/` | `public/n/index.html`（H5 客户端，base = `/n/`） |
  | `/admin/*` | `public/index.html`（管理端 SPA） |
  | `/n/昵称` | `public/n/index.html`。**地址栏就是这个形状**，启动时客户端把它翻译成内部路由再翻译回来 |
  | `/` | 302 → `/n/` |
  | `/m/*` | 301 → `/n/`（切换前的位置，保留兼容） |

  深链 `?n=` 由首页 `onLoad` 消费：读到就直接查这个人，读不到就用本地存储。
- **抖音**：开发者工具导入 `dist/build/mp-toutiao`，`manifest.json` 里填 `mp-toutiao.appid`。
  开发期可在工具里勾掉「域名校验」，线上必须配 request 合法域名或走云函数。
- **微信**：填 `mp-weixin.appid`，`VITE_CLOUD_ENV` 填云开发环境 id。

---

## 6. 验证手段（没有 IDE 也能验）

```bash
cd client-uni
npm run type-check     # vue-tsc，含 client-core
npm run build:h5       # 编译通过 = 模板/条件编译没写错
npm run smoke          # 中间层冒烟：解包 / 时区头 / 错误收敛 / 云函数协议 / 降级熔断
npm run card:preview   # 分享卡截图：浏览器跑同一份绘制函数 → dist/share-card-preview/*.jpg
```

`npm run smoke` 打的是真实后端（`SMOKE_BASE`，默认 `http://localhost:3000`），
覆盖的是「在 IDE 外最容易出错、也最容易被忽略」的那条链路。

`npm run card:preview` 是**没有开发者工具/没有 appid 时的分享卡验收**：它把
`client-core/src/share-card-paint.ts` 打成 IIFE 丢进 puppeteer 的 `<canvas>`，
同一个 `paintShareCard()`、同样的 600×480，导出的 JPEG 和真机产物尺寸一致。
字体来自 Google Fonts，断网时脚本会打印 `[warn]`（那时的图只能验布局）。
依赖本机 `chrome-headless-shell`；二进制缺库时用
`LD_LIBRARY_PATH=<libs> npm run card:preview`，或设 `PUPPETEER_EXECUTABLE_PATH`。

---

## 7. 踩过的坑

1. **两份 Vue 会让响应式静默失效**
   `client-core` 在 `client-uni/node_modules` 之外，它 `import 'vue'` 时 Node
   会往上找到仓库根的 `node_modules`。两份 Vue 同时存在 → `ref` 更新了但视图不刷新，
   而且**不报错**。解决办法：`vite.config.ts` 里 `resolve.dedupe: ['vue', 'pinia']`
   + `resolve.alias['@core']`。

2. **小程序没有 `Intl`**
   时区探测必须 try/catch 并回退 `VITE_DEFAULT_TZ`，否则启动就白屏。

3. **抖音/微信的 `showToast` 没有 `error` 图标**
   `icon: 'error'` 在抖音上不生效，统一退化成 `'none'`（见 `uni-platform.ts`）。

4. **`uni-app` 的 `App.vue` 不渲染内容**
   全局样式放它的 `<style>`，页面内容全在 `pages/*`；`main.ts` 必须导出
   `createApp()` 工厂，并把 `Pinia` 一起返回，否则小程序多页面之间 store 不共享。

5. **`uni.scss` 会被注入每一个组件**
   里面只能放变量和 mixin，写选择器会让每个组件的样式表都重复一份。

6. **sass 的 `legacy-js-api` 警告**
   uni-app 当前用的是旧 sass API，构建时的 DEPRECATION 警告是噪音，不影响产物。

7. **`rpx` 与设计稿**
   以 750 宽设计稿为准；web 端的 `px` 不要直接搬，否则小屏上会偏大。

8. **分享卡片的三个坑**（`imageUrl` 不吃 base64 / `onShareAppMessage` 必须同步 /
   canvas 2d 要 `scopes:['native']` 才吃字体）—— 见 §10.1，这三条都不会报错，
   只会静默退回默认截图或系统字体。

---

## 8. 加一个新平台（微信 / 支付宝 / App）的清单

1. `manifest.json` 加该平台配置 + appid
2. `platform/uni-platform.ts` 的 `detectPlatformName()` 加一个 `#ifdef` 分支
3. `platform/cloud.ts` 若有云能力，加一个 `callFunction` 分支
4. `pages.json` 一般不用改（页面路径与 tabBar 通用）
5. `npm run build:mp-xxx` 验证

**`client-core/` 一行都不用改** —— 这是分层的验收标准。

---

## 9. 现状：入口已切到 uni-app（老 web 代码仅作回滚）

**别急着删老实现。** uni-app 版目前只是「数据对齐」，**页面排布没对齐**：

| | 老 web（`frontend/`，已下线） | uni-app（`client-uni/`，线上 `/n/`） |
|---|---|---|
| 顶部 | 大标题 `PUBG DEATH NOTE`（Black Ops One 发光）+ 副标题 + 分享 | ✅ 已对齐（多一个「换人」按钮） |
| 导航 | 页内两个斜切 tab | ✅ 已对齐（`pages.json` 去掉了系统 tabBar） |
| 子页入口 | 「交手记录」「排行榜」整行横幅 | ✅ 已对齐 |
| 日期区 | 范围文案 + 快捷 chips + 同一张卡里的周/月历 | ✅ 已对齐（只有图标从 svg 换成 CSS 画） |
| KPI | 6 列网格（桌面 6 列 / 手机 4+2） | ✅ 已对齐（grid → flex，视觉一致） |
| 对局行 | 左蓝条 + 地图 + 模式 chip + 时间 + 击杀/死亡竖排 + 展开箭头 | ✅ 已对齐 |
| 单位/字体 | px + Roboto Condensed | ✅ 已改成 px + 同款字体（小程序 `loadFontFace`） |
| 狙击分析 / 排行榜 / 嫌疑人 / 交手记录 | — | ✅ 已对齐（排行榜是子页，入口在按场页横幅） |

### 9.1 为什么会偏

1. **没搬模板，只搬了数据层**：先读了 store/api，然后「按手机习惯重新设计」了页面
   —— 于是信息架构（tab 数量、子页入口、日期区的组织方式）全变了。
2. **单位换了**：老 CSS 是 px（桌面 900px 容器、手机 15px padding），我写成了 rpx，
   视觉比例整体放大约 2 倍。
3. **验收方式错**：只用「数据渲染出来了、没报错」判断完成，没做同视口 A/B 截图。

### 9.2 改法：逐字移植，A/B 截图验收

移植规则（机械性工作，不要自由发挥）：

| 老代码 | uni-app |
|---|---|
| `<div>` / `<span>` | `<view>` / `<text>` |
| `var(--c-brand)` / `var(--fs-body-sm)` | `$c-brand` / `$fs-body-sm`（`src/styles/tokens.scss`，编译期替换） |
| `px` | **保持 `px`**（老设计就是 px 排版；改 rpx 等于重新设计） |
| `body[data-area='client']` | `page` |
| `router-link` / `router.push` | `uni.navigateTo` / `uni.redirectTo` |
| `:hover` | 去掉（小程序没有 hover） |
| 自定义字体 | H5 用 `<link>`；小程序 `uni.loadFontFace`，失败回退同名栈 |

验收标准（缺一不可）：

1. 同一视口（375×812 与 1280×900）两张截图叠一起，**区块顺序、间距、字号、颜色一致**
2. 交互一致：日历周/月切换与区间选择、明细展开、子页返回位置
3. 老页面的隐藏信息（KPI 口径、空态文案、骨架屏）也要在，不许「简化」

清单见 `docs/client/port-checklist.md`。全部打勾后，才把 `/n/:nickname` 改成
由客户端接管（老链接原样可用），老实现已不再被路由引用。

## 10. 分享与「精准到达」

### 10.1 两端的分享机制根本不是一回事

| | H5 | 小程序 |
|---|---|---|
| 分享是什么 | 一条 URL | 一张**卡片**（标题 + 封面 + `path` + `query`） |
| 怎么发出去 | 复制链接 / 系统分享 | **只能由用户手势触发**：胶囊菜单「转发」，或页面上 `<button open-type="share">`。代码弹不出来 |
| 对方怎么进来 | 打开 URL | 冷启动到卡片里的 `path`，`query` 从 `onLoad(query)` 读 |
| 谁来定义内容 | 我们自己（`url-sync` 拼地址） | 页面的 `onShareAppMessage` 返回值 |

所以客户端只有一处分支（`MpShareButton.vue` + 各页 `onShareAppMessage`）：
**H5 复制链接，小程序发小程序卡片**。小程序端页脚有一枚 `分享小程序` 按钮，
同时 `uni.showShareMenu` 把胶囊菜单的转发入口打开。

**卡片封面在端上画**（canvas 2d → `canvasToTempFilePath`）：

```
MpShareCanvas.vue（隐藏 canvas） → share-card.ts 预渲染 → 本地临时文件路径 → imageUrl
```

- 数据 = 这个玩家**最新一天**：日期、场次、击杀、死亡、吃鸡、K/D。
  只用现有两个接口（`available-dates` 拿最新一天 → `matches?date=` 拿当天），
  **不新增后端接口**。
- 画图用 uni-app 的 canvas 2d（`type="2d"`），设计尺寸 750×600（5:4），
  按 0.8 输出 **600×480 JPEG q88 ≈ 27KB**。
- 字体：Black Ops One / Roboto Condensed，`fonts.ts` 里 `loadFontFace`
  统一加载（页面文字和 canvas 共用一份）。只有拉丁字符 —— 卡片文案刻意全英文，
  昵称本身也是拉丁。
- 缓存：`share-card.ts` 里按「昵称|日期」记住临时文件路径，同一次运行内不重画。

**三条硬约束（踩过才知道）**：

| 约束 | 说明 |
|---|---|
| `imageUrl` **不吃 base64** | 只认网络图和本地临时文件路径。`data:image/jpeg;base64,...` 会被**静默忽略**（不报错，卡片退回默认截图）—— 所以 base64 这一步没有意义，直接出临时文件 |
| `onShareAppMessage` **必须同步** | 不能在里面 await 画图。进页面（`MpShareCanvas` 挂载 + 昵称变化）就预渲染，回调里只做同步查表 |
| canvas 2d 是 **native 层** | `loadFontFace` 必须带 `scopes: ['webview','native']`，否则字体在页面上生效、在 canvas 里不生效，且不报错 |

- 导出时 `canvas` 节点和 `canvasId` 都传（微信认前者、抖音/部分版本认后者），
  失败再单独用 `canvasId` 重试一次。
- 拿不到节点 / 没有数据 / 导出失败 → 不设 `imageUrl`，平台退回默认截图。
- `shareCard()` 只做同步查表，查不到就不带封面 —— **不会**因为封面失败让分享入口报错。

**分层（为了能验收）**：

```
client-core/src/share-card-paint.ts   paintShareCard(ctx, stats)  ← 纯 canvas 2d，无平台 API
client-uni/src/share-card.ts          节点登记 / 取数 / canvasToTempFilePath / 缓存
client-uni/src/components/MpShareCanvas.vue   页面里那张隐藏 canvas
client-uni/scripts/render-share-card.mjs      浏览器里跑同一个 paintShareCard → JPEG
```

改间距/字号只需跑 `npm run card:preview` 看图，**不用扫码、不用 appid**；
真机只剩「导出临时文件 + 分享面板展示」一次验收。

### 10.2 参数约定（两端同名，`n` 是昵称）

| 参数 | 用在哪 | 例 |
|---|---|---|
| `n` | 所有页面 | `/n/andySOSOS`、卡片 `path=/pages/sniping/ranking&query=n=andySOSOS` |
| `date` | 死亡笔记 | `/n/andySOSOS?date=2026-11-27` → 直接打开那一天 |
| `suspect` | 嫌疑人详情 | `/n/andySOSOS/sniping/account.xxxx`；卡片 `query=n=…&suspect=account.xxxx` |
| `focus` | 按场看（从证据跳回） | `/pages/sniping/sniping?focus=<matchId>`（内部路由参数） |

**卡片必须带 `n`**：对方没有你的本地存储，不带昵称就是空白页。
每个页面的 `onLoad` 都调 `readNickFromQuery(query)` 写回 session。

### 10.3 踩过的坑：`onLoad` 与 `onShow` 会互相覆盖

深链 `/n/昵称?date=2026-11-27` 一开始总是落到「最新一天」。原因是两个生命周期
**同时**在开数据：`onLoad` 用带日期的 `open(nick, date)`，紧接着 `onShow`
发现 `store.nickname` 还是空（它由查询结果回填），就按「本地存储恢复」又
`open()` 了一次，第二次没带日期 → 覆盖成最新一天。

修法：一个 `booting` 闸门 —— `onLoad` 打开期间 `onShow` 直接返回。
另外 H5 的入口参数还有一层兜底（`takeEntryQuery()`），因为 uni 在
`history` 模式下偶尔给不到 `onLoad` 的 query。
