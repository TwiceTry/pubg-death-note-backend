# 通用约定

> 两端（客户端 / 管理端）共用的协议层规则。**新增接口必须遵守**，
> 否则前端要写特例分支，而那正是这个项目曾经混乱过的地方。
>
> 各端的具体接口见 `client/api.md`、`admin/api.md`。

---

## 1. 基础地址

```
http://<host>:3000/api/v1
```

所有路由在 `main.ts` 里通过 `app.setGlobalPrefix('api/v1')` 统一加前缀。
**controller 里不要自己写 `/api/v1`** —— 会变成双前缀（踩过，见下）。

## 2. 鉴权

| 标记 | 含义 | 调用方 |
|---|---|---|
| 🔓 | 公开 | 客户端页面直接调 |
| 🔒 | 需鉴权 | 仅管理端 |

管理端接口通过**请求头**传 Token：

```
x-admin-token: <ADMIN_API_TOKEN>
```

- Token 来自环境变量 `ADMIN_API_TOKEN`
- 缺失或不匹配 → `401 Unauthorized`
- 实现在 `AdminAuthGuard`

**为什么用请求头而不是 query**：不进浏览器历史、分享链接不会泄露 Token、
不影响 CDN 缓存键、不污染日志里的 URL 路径。

## 3. 时区

**前端每个请求都带浏览器时区**：

```
X-Timezone: Asia/Shanghai
```

由 `frontend/src/api/http.ts` 的 `apiFetch()` 统一注入，不需要各调用点处理。

**后端回写实际生效的时区**：

```
X-Timezone-Used: Asia/Shanghai | server-default
```

不传或传非法值时回退到服务端 `TZ` 配置，响应头写 `server-default`。

**校验不用白名单**：`new Intl.DateTimeFormat({ timeZone: raw })` 对非法值抛
`RangeError`，ICU 就是权威名单，顺带做了归一化（`PRC` → `Asia/Shanghai`）。

### 日期参数与日期字段

| 类型 | 格式 | 口径 |
|---|---|---|
| 请求参数 `from` / `to` / `date` | `YYYY-MM-DD` | **请求时区**的那一天 |
| 响应里的**时刻** | ISO 8601 带 `Z`（UTC） | 绝对时刻，前端按本地渲染 |
| 响应里的**日期分组键** | `YYYY-MM-DD` | **请求时区**的那一天 |

**关键**：日期分组键与日期参数必须是同一口径，否则跨天边界上会出现
「分组标 11-19，比赛在 11-18」。

后端的切天统一用 `TimeUtil.dayBounds(dateStr)`（闭区间）或 `dayRange`（半开区间），
**不要手写 `new Date(date + 'T00:00:00.000Z')`** —— 那是 UTC 切天。

## 4. 响应格式

响应包装**统一在 Express 中间件**完成（劫持 `res.json`），controller 里
只 return 业务对象，不要手动包 `{ success, data }`。

### 成功

```json
{ "success": true, "data": { /* ... */ } }
```

部分客户端接口直接返回业务对象（历史原因），需要 `success` 时中间件会补。

### 失败

由 NestJS 的异常层产生：

```json
{ "statusCode": 401, "message": "Invalid or missing admin token", "error": "Unauthorized" }
```

## 5. 列表与分页

### 分页响应：固定四个字段

```json
{
  "success": true,
  "data": {
    "items": [],
    "page": 1,
    "pageSize": 20,
    "total": 76,
    "totalPages": 4
  }
}
```

### 请求参数：`page` / `limit`

| 参数 | 说明 |
|---|---|
| `page` | 页码，默认 1 |
| `limit` | 每页条数（各接口有上限，服务端会夹紧） |

> **入参 `limit`、出参 `pageSize`** —— 前者是「要多少条」，后者是
> 「实际每页多少条」。不要混。

### 非分页列表

只返回 `{ items: [...] }`。

### 刻意保留语义名的例外

这些不是「同质可替换的列表」，改成 `items` 会丢信息：

| 字段 | 接口 | 原因 |
|---|---|---|
| `days` | `/death-note/nickname/:nickname/matches` | 按天分组，每项含当天全部对局 |
| `channels` | `/admin/logs/channels` | 固定枚举（4 个），不增长 |
| `badges` | `/sniping/nickname/:nickname/match-badges` | 以 matchId 为键的 map |
| `ids` | `/sniping/nickname/:nickname/flagged-ids` | id 集合 |

## 6. 错误码

| 状态码 | 含义 | 常见原因 |
|---|---|---|
| 200 | 成功 | — |
| 400 | 参数错误 | 频道名非法、日期格式错 |
| 401 | 未授权 | 缺少或错误的 `x-admin-token` |
| 404 | 资源不存在 | 昵称/DOM 未收录、日志文件不存在 |
| 500 | 服务端错误 | 数据库异常、外部 API 失败 |

## 7. 前端调用约定

### 7.1 统一走 `apiFetch`

```ts
import { apiFetch } from '@/api/http'

const res = await apiFetch('/death-note/...')   // 自动带 X-Timezone
```

`api.ts` 里的函数负责拼 `API_BASE` 和鉴权头，**内部必须调 `baseFetch`**
（即 `http.ts` 导出的那个），不能再调自己 —— 会无限递归。

> 踩过的坑：`admin.ts` 里有个本地 `apiFetch`（拼 `API_BASE` + admin token），
> 批量替换 `fetch` → `apiFetch` 时把它也换成了调自己。
> 另外 `scheduledFetch` 的 base 已是绝对路径（`/api/v1/admin/scheduled`），
> 用带 `API_BASE` 的封装会拼成 `/api/v1/pubg/api/v1/admin/scheduled/tasks` → 404。

### 7.2 响应解包

用 `pick()` / `unwrap()` 统一处理 `{ success, data }`，不要各处手写
`res.json().then(r => r.data)`。

### 7.3 空态分三种

| 空态 | 含义 | 展示 |
|---|---|---|
| **加载中** | 请求未返回 | 骨架 / spinner |
| **真空** | 请求成功但 0 条 | 「暂无数据」 |
| **错误** | 请求失败 | 错误信息 + 重试 |

三者不能混成一个「暂无数据」——用户分不清「没数据」和「加载失败」。
