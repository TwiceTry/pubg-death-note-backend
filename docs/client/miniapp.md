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
| 老的 web 客户端怎么办 | 保留在 `frontend/`，管理端继续用；客户端 web 逐步由新构建接管 |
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
| 当前玩家 | 路由参数 `/n/:nickname` | 本地存储 `pdn.nickname`（没有可分享 URL） |
| 分享 | 复制链接 | 复制链接（web 链接），微信侧可后续换成卡片转发 |
| 导航 | `vue-router` | `pages.json` + `uni.navigateTo` / tabBar |
| 日期选择 | 月历网格（可跨月） | 横向日期条 + 「近 7/30 天」快捷 |
| 击杀明细 | 展开时懒加载 | 同（小程序的明细接口调用量更敏感） |

| 小程序页面 | 对应 web 视图 |
|---|---|
| `pages/index/index` | `DeathNoteView`（死亡笔记） |
| `pages/victim/victim` | `VictimQueryView`（交手记录） |
| `pages/sniping/sniping` | `SnipingView`（榜单 / 按场两种视图） |
| `pages/sniping/suspect` | `SnipingSuspectView`（嫌疑人证据） |

---

## 5. 构建与发布

```bash
cd client-uni
npm install
cp .env.example .env.local          # 填 VITE_API_BASE / VITE_TRANSPORT

npm run dev:h5                      # http://localhost:5180/m/
npm run dev:mp-toutiao              # dist/dev/mp-toutiao → 抖音开发者工具导入
npm run build:h5                    # dist/build/h5
npm run build:mp-toutiao            # dist/build/mp-toutiao
npm run build:mp-weixin             # dist/build/mp-weixin
```

仓库根还有快捷脚本：`npm run build:client:h5` / `:douyin` / `:weixin`。

- **H5**：`manifest.json → h5.router.base = /m/`（hash 路由）。
  部署到反代上把 `/m/` 指向 `dist/build/h5` 即可；要和老客户端同域共存时
  老客户端继续吃 `/n/*`，新 H5 吃 `/m/*`。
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
```

`npm run smoke` 打的是真实后端（`SMOKE_BASE`，默认 `http://localhost:3000`），
覆盖的是「在 IDE 外最容易出错、也最容易被忽略」的那条链路。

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

---

## 8. 加一个新平台（微信 / 支付宝 / App）的清单

1. `manifest.json` 加该平台配置 + appid
2. `platform/uni-platform.ts` 的 `detectPlatformName()` 加一个 `#ifdef` 分支
3. `platform/cloud.ts` 若有云能力，加一个 `callFunction` 分支
4. `pages.json` 一般不用改（页面路径与 tabBar 通用）
5. `npm run build:mp-xxx` 验证

**`client-core/` 一行都不用改** —— 这是分层的验收标准。

---

## 9. 与老 web 客户端的关系

| | `frontend/`（老） | `client-uni/`（新） |
|---|---|---|
| 管理端 `/admin` | ✅ 唯一实现 | ❌ 不做（云函数也不透出 admin 接口） |
| 客户端 `/n/*` | ✅ 仍在线上 | ✅ 新实现，编译成 H5 |
| 技术栈 | Vue 3 + Vite SPA | uni-app（Vue 3） |
| 接口层 | `src/api/*` + `apiFetch` | `client-core/src/api/*` + 中间层 |

切换路径（后续）：把反代上 `/n/*` 指向 `dist/build/h5`，观察一段时间后
删除 `frontend/src/views/client/*` 与 `plugins/*` 的视图层（`frontend` 只留管理端）。
**在此之前，两端接口契约必须同步改**：`docs/client/api.md` 是唯一准绳。
