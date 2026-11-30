# 客户端（uni-app）

一套代码，三个产物：

| 目标 | 命令 | 产物目录 |
|---|---|---|
| 电脑 / 手机浏览器 | `npm run build:h5:server` | `../public/n`（后端入口 `/n/`） |
| 抖音小程序 | `npm run build:mp-toutiao` | `dist/build/mp-toutiao` |
| 微信小程序（后续） | `npm run build:mp-weixin` | `dist/build/mp-weixin` |

业务代码（接口 / store / 格式化）在仓库根目录的 **`client-core/`**，
本工程只放「平台相关」的东西（`platform/` 实现 + `pages/` 页面 + `manifest.json`）。
分层的理由见 `../docs/client/miniapp.md`。

## 开发

```bash
cd client-uni
npm install
cp .env.example .env.local     # 填 VITE_API_BASE / VITE_TRANSPORT

npm run dev:h5                 # 浏览器 http://localhost:5180/n/
npm run dev:mp-toutiao         # 产物在 dist/dev/mp-toutiao，用抖音开发者工具打开
```

H5 用 **history 路由**（不是 hash），base = `/n/`，所以线上入口就是老链接：

| 路径 | 说明 |
|---|---|
| `/n/昵称` | 死亡笔记（分享链接就是这个形状） |
| `/n/昵称/victim` | 交手记录 |
| `/n/昵称/sniping` | 狙击分析（按场） |
| `/n/昵称/sniping/ranking` | 排行榜 |
| `/n/昵称/sniping/<嫌疑人id>` | 嫌疑人详情 |
| `/n/pages/...` | 客户端内部路由（启动后地址栏会被 `url-sync.ts` 写回上面的老形状） |

uni 的路由不支持路径参数，所以 `src/url-sync.ts` 做了一层翻译：
启动时老链接 → 内部路由（`entry-path.ts`），页面 `onShow` 时内部路由 → 老链接（`replaceState`），
后退由 `installPopstateBridge` 翻回内部路由。

## 请求通路（重点）

所有请求都走 `client-core` 的中间层，**业务代码不关心**到底打了谁：

```
api/*.ts  →  ApiClient（解包 / 时区头 / 重试 / 错误收敛）  →  Transport
                                                              ├── http   : fetch（H5）
                                                              ├── uni    : uni.request（小程序直连）
                                                              └── cloud  : 云函数 api-proxy
```

选择由 `VITE_TRANSPORT` 决定：

| 值 | 含义 |
|---|---|
| `http` | 只直连后端（H5 默认） |
| `cloud` | 只走云函数 |
| `http-then-cloud` | 先直连，失败自动切云函数（小程序默认，需要云能力） |
| `cloud-then-http` | 先云函数，失败切直连 |

失败自动切只发生在「请求没到达后端」（超时 / 5xx / 连不上）；
业务错误（404 玩家不存在、409 任务在跑）不会重试换通路。

## 云函数

`cloudfunctions/api-proxy/` 是需要单独上传到平台的小程序云函数：

1. 微信：上传到云开发，函数名 `api-proxy`，环境变量 `API_BASE=https://你的后端`
2. 抖音：开放平台 → 云函数，同上
3. 前端 `.env.local` 里 `VITE_CLOUD_FUNCTION=api-proxy`（默认就是它）

云函数只允许 `/api/v1/{death-note,sniping,plugins}` 前缀，管理端接口不会透出。
