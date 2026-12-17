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

由两端各自的请求封装统一注入，调用点不处理：

| 端 | 注入点 |
|---|---|
| 客户端（H5 / 小程序） | `client-core/src/client.ts` 的 `ApiClient`（`getTimezone()` 来自平台实现） |
| 管理端 | `frontend/src/api/http.ts` 的 `apiFetch()` |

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

### 7.1 统一走请求封装（管理端 `apiFetch`）

```ts
import { apiFetch } from '@/api/http'

const res = await apiFetch('/death-note/...')   // 自动带 X-Timezone
```

> 客户端不用 `apiFetch`：那边走 `client-core` 的 `ApiClient`（见 §7.4）。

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

### 7.4 客户端（小程序 / H5）必须走中间层

`client-uni/`（uni-app）里的**所有**请求都必须经过
`client-core` 的 `ApiClient`，**禁止**直接 `fetch` / `uni.request` / `tt.request`：

```ts
import { fetchMatches } from '@core'        // ✅
await fetch('.../api/v1/...')               // ❌ 绕过中间层 = 没有时区头、没有降级、没有错误收敛
```

理由：小程序有时连不上后端（域名白名单 / 备案 / 端口），需要换云函数通路；
把 `fetch` 写死在页面里，就再也切不动了。详见 `client/miniapp.md`。

### 7.5.1 命名：DB 用 snake_case，代码用 camelCase

数据库里的**表名与列名一律 snake_case**（`pubg_id`、`first_seen_at`、`kill_events`）；
Prisma 模型字段保持 camelCase，用 `@map` / `@@map` 映射。

```prisma
model NicknameHistory {
  pubgId      String   @map("pubg_id")
  nickname    String
  firstSeenAt DateTime @map("first_seen_at")
  lastSeenAt  DateTime @map("last_seen_at")

  @@unique([pubgId, nickname])
  @@map("nickname_history")
}
```

为什么不是 camelCase（2026-12 统一过一次，128 列）：

- **PostgreSQL** 把未加引号的标识符折叠成小写 → 原生 SQL 写 `pubgId` 直接
  `column "pubgid" does not exist`；**Oracle** 折叠成大写，同理
- **MySQL / SQLite** 对列名大小写不敏感 → 本地永远跑得通，**换库那天才炸**
- 只有全小写 snake_case 在五种关系库里都不依赖引号规则

改列名/表名后必须扫一遍原生 SQL：`grep -rn '\$queryRaw\|\$executeRaw' src`，
逐个核对引用的列名（TypeScript 不检查它们）。

新增字段必须带 `@map`：`createdAt DateTime @default(now()) @map("created_at")`。

### 7.6 界面文案必须走 i18n

客户端有三套文案：**H5 用原版表述、小程序用保守表述**、另有英文
（`docs/client/i18n.md`）。**不要为了审核去改 `zh-CN.ts`** —— 那是原版口径。
**页面和组件里不许写中文字面量**，一律 `t('键')`：

```vue
<text>{{ t('kpi.kills') }}</text>              ✅
<text>击杀</text>                              ❌ 英文用户会看到中文，小程序也过不了审
```

- 三份语言包键集合由 TS 强制一致（`Record<MessageKey, string>`）
- 小程序过审版是**生成**的（`npm run i18n:mp` + 对照表 CSV），不要手改
- 代码标识（`kills` / `deaths` / `sniping`）不翻译，只翻「给人看的字」
- **`nickname_history` 不许再出现「当前」标志位**（`isCurrent` 已删）：
  当前昵称只在 `users.nickname`。历史表只追加，不裁决
- **`users.nickname` 是「当前昵称」的读权威**（一个账号一行）；`nickname_history`
  是追加式历史 + 兜底。不变量：

  ```
  users.nickname == nickname_history 里该 pubgId 按 (last_seen_at DESC, id DESC) 的第一行
  ```

- **写入只经共享内核**：`src/user/nickname-write.util.ts` 的 `planNicknameWrites()`。
  三个调用点：`NicknameService.record()/recordMany()`（单条/少量）、
  `RosterWriterService`（每场全场玩家，批量 SQL）、`ScheduledTask`（昵称巡检）。
  **不要**再在业务层直接写 `users` 或 `nickname_history`（历史教训见
  `coexistence-audit.md` H1：三套独立实现，改一处漏两处）
- **读**走 `NicknameService.currentNames()/currentName()`（内部 `loadCurrentNicknames`，
  users 优先、历史兜底）。直接 `prisma.user.findFirst({nickname})` 只允许出现在
  「按昵称反查 id」这种**不需要历史兜底**的场景（`getUserByNickname` / `getUserIdByNickname`）
- **校验**：`node tools/check-nickname-invariant.mjs`（全库一致性）、
  `node tools/check-nickname-equivalence.mjs`（批量 vs 逐条等价）
- **页面标题也要写**：每个页面 `usePageTitle(() => t('title.xxx', ...))`，
  不要指望 `pages.json` 的 `navigationBarTitleText`（它是静态 JSON，跟不了语言；
  H5 的 `<title>` 更是永远不变）

### 7.5 组件与视觉基线

两端各自一套设计系统，**不共用组件、不共用令牌**：

| | 客户端 | 管理端 |
|---|---|---|
| 视觉 | 深色 + 橙色（web：`assets/client.css` 的 `--c-*`；uni：`src/styles/tokens.scss`） | Sentry 浅色面（`styles/admin-tokens.css`） |
| 组件 | web：`components/ui/App*.vue`；uni：`src/components/Mp*.vue` | `components/admin/ui/Ad*.vue` |
| 作用域 | `body[data-area='client']`；uni 用 `page` | `.admin` + `body[data-area='admin']` |

管理端的规则（细节见 `admin/frontend.md §0`）：

1. **通用外观只写在组件里**。页面 scoped 样式只放「本页特有布局」。
   曾经每页各写一套按钮/卡片/表头，最后 class 名还在、规则没了，页面裸奔。
2. **页面里出现的每个 class 必须有定义**。要新写样式就用组件或
   `admin-base.css` 的原子类（`ad-toolbar` / `ad-eyebrow` / `ad-mono` / `ad-hint` …）。
3. **一种动作一种按钮**：一屏只有一个 `primary`；筛选选中用 `pressed`（紫），
   不要用 `primary`（近黑）——它们是两种语义。

## 8. 错误约定

### 8.1 失败用状态码表达

```
❌ 200 + { success: false, message: "..." }     ← 前端要判两次，漏一次就"假成功"
✅ 400 / 404 / 409 + { success:false, code, message, detail }
```

遗留的两处（`init`、`admin/scheduled` 的 update/run）已改成 4xx。**新接口不要再返回 200 表示失败。**

### 8.2 错误体形状

```json
{
  "success": false,
  "error": "TASK_RUNNING",
  "code": "TASK_RUNNING",
  "message": "该玩家已有任务在进行中",
  "detail": { "taskId": "cmwk4i…", "type": "sync_local_matches", "progress": 42 }
}
```

`error` 与 `code` 同值（前者给日志搜索用，后者给程序判断用），
带 `error` 还有一个工程原因：`main.ts` 的响应包装只对「有 `data` 或 `error`」的对象放行，
否则会被再包一层 `{success:true,data:...}`，把错误洗成成功。

### 8.3 已有错误码

| code | 状态 | 含义 | 前端该做什么 |
|---|---|---|---|
| `TASK_RUNNING` | 409 | 同一玩家/同名任务已在跑 | 提示进展 + 去任务中心，别让用户狂点 |
| `TASK_ALREADY_FINISHED` | 409 | 取消一个已结束的任务 | 收起「取消」按钮，刷新状态 |
| `TASK_NOT_FOUND` | 404 | taskId 不存在 | 当 404 处理 |
| `ALREADY_GENERATED` | 409 | 重复「生成」（应改增量） | 引导点「增量」 |
| `INIT_FAILED` | 400 | 新建玩家失败（昵称解析不到等） | 显示原因，改输入 |
| `INVALID_CONFIG` | 400 | cron / 作用范围不合法 | 聚焦到出错字段 |

### 8.4 前端约定

- 统一抛 `ApiError`（`frontend/src/api/errors.ts`）：`code` / `detail` / `status` 都在里面
- `conflictHint(e)` 把冲突码翻译成「下一步」的一句话，和原始 `message` 一起进 toast
- **不要把 `catch` 写成 `rows = []`**：请求失败与「没有数据」是两件事，
  前者要给错误提示 + 重试入口（本项目的 `PlayerDetailView` 踩过）

## 9. 环境变量放哪里

**唯一取值来源是 `.env`**（模板：`.env.example`）。`docker-compose.yml` 的
`environment` 只保留 5 项「容器身份」，原因不是洁癖：

```
优先级：compose environment  >  env_file(.env)  >  镜像 ENV
```

同一个变量两处都写 ⇒ 在服务器上改 `.env` **不生效**，而且 compose 是 git 跟踪的
（调参等于改代码仓）。之前 22 项里有 16 项和 `.env.example` 重复，就是踩这个。

### 9.1 分工

| 放哪 | 放什么 | 为什么 |
|---|---|---|
| `docker-compose.yml` | `NODE_ENV` / `TZ` / `DATABASE_URL` / `LOG_DIR` / `GAME_DATA_DIR` | 前两个是「容器身份」（`NODE_ENV` 决定 `.admin-token` 落 `/app/data` 还是 cwd）；后三个是**容器内路径**，必须 `/app/*`，和宿主机目录无关 |
| `.env` | 密钥 + 一切可调项 | 不进 git、一处生效、改完 `docker compose up -d` 就行 |
| 镜像 `ENV`（Dockerfile） | 结构性常量：`TZ`/`PORT`/`NODE_ENV`/`MALLOC_*` | 忘了配也能跑；`MALLOC_*` 只作用于 glibc 原生分配（Node 时代内存归还实测结论，见 architecture.md §4.5），Bun/JSC 堆不受其控制 |

容器路径那三项自 **2026-12-16** 起是**固定字面量**（不再写 `${VAR:-默认值}`）：
compose 会先拿项目目录的 `.env` 做插值，本地 `.env` 的 `DATABASE_URL=file:./dev.db`
会把容器内的 `/app/data/dev.db` 覆盖成容器 cwd 下的 `./dev.db` —— 库落在数据卷外面，
重启即丢。实测踩过（`docs/coexistence-audit.md` H13.3）。

因此 env 模板分成两份，互不复用：

| 模板 | 用于 | 关键差异 |
|---|---|---|
| `.env.example` | 本地开发 | `NODE_ENV=development`、`DATABASE_URL=file:./dev.db`、`LOG_DIR=./logs`、`GAME_DATA_DIR=./game-data` |
| `deploy/.env.docker.example` | 容器部署 | **只填密钥与调参**，不写路径/身份项（那 5 项由 compose 固定） |

### 9.0 只认一份 `.env`（2026-12-16 统一）

`bun` 会自动加载 `.env.local` / `.env.<NODE_ENV>` / `.env.<NODE_ENV>.local`，
而 Nest 的 `ConfigModule` 只读 `.env` —— 同一份配置在 Bun 直跑和 Node/Jest 下
可能不同（实测：存在 `.env.production.local` 时 Bun 读到它，Node 完全看不到，
`NODE_ENV` 因此不同，`.admin-token` 落到不同目录）。

现在的约束：

1. 所有 `bun` 启动脚本都带 `--env-file=.env`。实测该参数会**彻底屏蔽**其余层
   （且文件缺失不报错，裸机首次启动不需要预置 `.env`）。
2. `ConfigModule.forRoot({ envFilePath: '.env' })` 显式声明，双保险。
3. `.gitignore` 忽略 `.env.local` / `.env.development[.local]` / `.env.test[.local]` /
   `.env.production[.local]`，防止环境串扰。
4. `main.ts` 的 `ADMIN_TOKEN_FILE` 不再在模块顶层读 `NODE_ENV`（改函数内计算），
   启动时打一行脱敏诊断：运行时 / NODE_ENV / DB 路径形态 / token 来源；
   若检测到额外 env 文件存在则 `warn`。

### 9.2 新增一个变量

1. 加到 `.env.example`（带注释说明单位/取值/容器与本地差异）
2. 加到 `src/config/env.validation.ts` 的 `envSchema`（有默认值就给默认值）
3. **不要**动 `docker-compose.yml`
4. 跑 `bun tools/check-env-contract.mjs` —— 它会比对「Joi schema / `.env.example` /
   代码裸读的 `process.env.*`」三方键集合，并检查几个关键默认值是否一致
   （Joi 默认值会回写 `process.env`，两边不一致等于偷偷改行为）。

工具专用变量（`ADMIN_TOKEN` / `PROBE_TOKEN` / `BASE_URL` / `API_BASE` 等）不进
schema，但要在脚本里优先读与后端同名的 `ADMIN_API_TOKEN` / `API_BASE`，旧名兼容
并打 `[deprecated]` 提示（`tools/healthcheck.mjs`、`latency-probe.mjs`、
`test-api-contract.mjs` 已改）。

### 9.3 删掉过 7 个「假变量」

`DATABASE_MAX_CONNECTIONS`、`QUEUE_CONCURRENCY`、`RATE_LIMIT_TTL`、
`RATE_LIMIT_MAX`、`CORS_ORIGINS`、`LOG_LEVEL`、`CACHE_TTL` —— 只在 Joi schema
里声明，**代码一次都没读过**（`grep` 全仓 0 命中）。改了没反应、还以为生效了，
比不写更糟。注意 `CACHE_TTL` 特别有欺骗性：缓存 TTL 是 `constants.ts` 里的
`CACHE_TTL_SECONDS: 120` 常量，跟环境变量无关。

反向也补了一批「代码在读、但 `.env.example` 里根本没有」的：遥测 worker 四个
（`TELEMETRY_WORKER*`）、诊断开关两个（`READ_PROFILE` / `INGEST_PROFILE`）、
keyPool 的 `PUBG_API_QUOTA_PER_MINUTE` / `PUBG_API_MIN_INTERVAL_MS`。
没人写进模板 = 没人知道能调。

判断方法：`grep -rn "<VAR>" src --include=*.ts | grep -v env.validation` 为空 ⇒ 它没接线。

## 10. 内存与批量查询约定（2026-12-15 内存审计后）

### 10.1 禁止「长度随业务数据变化」的 Prisma 查询形状

Prisma 的 query plan cache key 由**参数化后的查询结构**生成：`in: [...]` 的占位符
个数、`OR: [...]` 的条数、`$transaction([...])` 的 batch 语句数都会进入 key。
长度每场不同 → 每场一个新 key → 缓存被挤出、反复编译，还留下 plan 占堆
（历史事故见 `architecture.md §8.5`，~1.7MB/场）。

规则（**零 raw SQL**，全部走 Prisma API）：

| 场景 | 做法 |
|---|---|
| `in: ids`（**可拆多次查询**） | `chunkIdsIn` / `chunkIntsIn`：固定分块 + 哨兵补齐，循环合并结果 |
| `in: ids`（**不能拆**：分页 / `orderBy` / `distinct` / 聚合） | `padIdsIn` / `padIntsIn`：补齐到固定长度，调用方保证 `length <= size` |
| `OR: [{...}]` | `chunkOrPairs`（固定分块 + 哨兵补齐） |
| 批量写 | **交互式事务** `$transaction(async tx => { for ... await tx.xxx() })`，**不要** `$transaction(opsArray)`（数组长度会进 key） |

哨兵值不会命中真实数据（字符串 id 非空，数字 id 为正数）。新增查询时先在
review 时问一句：**这条 SQL 的形状会不会随每场数据量变化？**

**命名约定**：分块循环里的变量用 `chunk` / `xxxChunk` / `batch` / `paddedXxx`，
扫描脚本据此识别「已定长」。

**确有上界**（当前页 ids、单日目录文件数、批量候选 ≤ batch）的查询，在该行上方写
`// qs-allow: 理由` 显式放行 —— 理由留在代码里，而不是靠记忆。

**自动检查**：

```bash
node tools/check-query-shape.mjs
```

新增长度不固定的 `in` / `OR` 且未分块/未放行 → 非 0 退出。

### 10.2 GC 责任：只在批量任务边界，插件不 GC

```
插件（数据层）     只丢自己的引用 / flush 落库          ← 不调用 forceGc
批量边界（helper） flush → release → forceGc → 采样      ← 唯一 GC 责任方
定时器 sweep       只清过期条目                          ← 不 GC
```

- 批量入口统一用 `src/analysis/batch-memory-cleanup.ts` 的
  `createBatchMemoryCleanup(...)`，配合 `TaskRunner.drain` 的 `batchBoundary` 选项；
  任务结束（成功/失败/取消）在 `finally` 里再做一次。
- **不要**在 `releaseResources()` / `releaseDetector()` / `sweepXxx()` 里顺手 `forceGc()`
  —— 会导致同一周期 full GC 两次、定时器也卡顿。
- 内存日志一律「先 GC 后采样」：`before = memoryUsage → flush → release → forceGc → after = memoryUsage`。
- 周期常量：pipeline 20 条、generation `DEATH_NOTE.BATCH_SIZE`(10) + 5s 冷却、
  reparse 20 条、sync 100 条。

### 10.3 大对象用 `try/finally` 释放

单场 30MB 遥测数组的 `events.length = 0`、detector 的 `state.suspects = {}`
必须在 `finally` 里做 —— 异常路径同样要释放，不能只在成功末尾。

### 10.4 重插件必须实现 releaseResources + memoryStats

判定标准：`costPerMatch >= 0.2`（与 pipeline 的「贵 stage」阈值一致）。
启动时 `AnalysisRunner` 会跑一次钩子审计（`analyzer-hooks.util.ts`）：
缺 `releaseResources` 或 `memoryStats` 会在启动日志里 `warn`，不会阻止启动。
轻插件（无跨场缓存）不要求实现。

### 10.5 可调开关

- `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE`（默认 200，`0` = 禁用缓存）。
  500 场 A/B：0 → 173s / 结束 plan 字符串 0.06MB；200 → 142~147s / 1.23MB（详见 `bun-benchmark.md §5.5`）。

## 11. 任务进度与重试（2026-12-16 起）

### 11.1 进度只存 `task_items`

**不要新建并行的进度表**（旧 `DeathNoteProgress` 已删除，见
`coexistence-audit.md` H2）。一个任务要断点续跑，就给它 `TaskRunner.enqueue`
出 `task_items`（每场/每个玩家一行），状态只有：

```
pending → running → done | failed | skipped
```

- **续跑**：汇总历史任务的 `task_items` —— `done/skipped` 视为已处理，
  `failed/pending` 继续跑（`generation.service.ts` 的 `collectResumeState`）
- **跳过** `skipped` 是主动行为（管线快筛 / 取消后收尾），**不参与重试**
- 判断「值不值得自动续跑」：**看有没有 `task_items`**。
  `isGenerated=false` 不够 —— `init` 新建的玩家也是 false，但不应替他自动下载几千场

### 11.2 重试走 `TaskRunner.retryFailed`，不要自己再跑一遍

```ts
drain(...) → stats.failed > 0
  → taskRunner.retryFailed(taskId)   // failed → pending
  → drain(...)                        // 最多 MAX_RETRY_COUNT 轮
```

理由：重试成功必须把 `task_items.status` 真正改回 `done`。在内存里
再调一次 `processSingleMatch`（2026-12-16 前的 `retryFailedMatches` 做法）
只会让「队列状态」和「实际结果」分叉，任务列表 / 续跑 / 统计各读各的。

### 11.3 回归脚本

```bash
npm run build && node tools/check-generation-queue.mjs
```

覆盖：失败→重试成功（TaskItem 终态 done）、永久失败、`retryFailed` 不重置
`skipped`、续跑跨任务聚合、刚 init 的玩家不被续跑。

## 12. 数据访问统一 `prisma.client.<model>`（2026-12-16 起）

`PrismaService` 原来既暴露 `.client`（完整 PrismaClient），又维护了 16 个
model 转发 getter（`.user` / `.task` / `.sniperSuspect` …），而新模型
（`taskItem` / `apiKey` / `gameGlossary`）根本没有 getter —— 「推荐写法」不明。
2026-12-16（coexistence-audit H7）已：

- 把全部调用点迁到 `this.prisma.client.<model>`（140 处），删掉旧 getter
- 删掉不可达的 PostgreSQL 适配层（`isPostgres` / `adaptPlaceholders`）；
  **本项目只支持 SQLite**，原生 SQL 用 `?` 占位符

**规则**：

```ts
// ✅ 唯一写法
this.prisma.client.task.findMany(...)

// ❌ 已删除
this.prisma.task.findMany(...)
```

原生 SQL 仍走 `rawQuery` / `rawExecute`（仅 SQLite，`?` 占位符）；
能放进 `$transaction([...])` 数组的 PrismaPromise 用 `this.prisma.client.$transaction`。

## 13. 游戏词表：DB 为准，JSON 只作种子/兜底（2026-12-16 明确）

`game_glossary`（SQLite 表）与 `src/game-data-i18n/game-data-i18n.json` 是**受控双源**：

| 角色 | 谁 | 规则 |
|---|---|---|
| **权威** | DB `game_glossary` | 运行时优先读它；管理端 `GET/PUT /pubg/i18n/game-dict` 改的也是它 |
| **种子 / 紧急兜底** | 镜像内的 `game-data-i18n.json` | DB 空（新库、测试环境）或读库失败时用；**不要**在代码里硬编码词条 |

约定：

- 改词条走管理端接口/DB，**不要**改 JSON 期望线上生效（JSON 是发布产物的一部分，改了要重新发版）
- Docker 镜像必须带这个 JSON（它同时是首次启动的种子）
- `GlossaryAnalyzer` 写的 `game_term_seen` 是**统计**，与词表内容无关，不要混在一起
- 「词表是数据不是代码」意味着：新增游戏名词不需要改 TS；需要改的是 DB / 种子 JSON

## 14. 包管理器与构建：后端 Bun 权威，前端 Node（2026-12-16）

| 范围 | 包管理器 | 锁文件 | 说明 |
|---|---|---|---|
| 后端（根目录） | **Bun** | `bun.lock`（入库） | 根 `package-lock.json` 已删除并 gitignore |
| 管理端 `frontend/` | npm | `frontend/package-lock.json` | Vite 工具链继续用 Node |
| 客户端 `client-uni/` | npm | `client-uni/package-lock.json` | uni-app 工具链继续用 Node |

规则：

- **后端装依赖只认 `bun install`**（CI / 镜像用 `bun install --frozen-lockfile`）。
  不要在根目录跑 `npm install` —— 它会重新生成 `package-lock.json`，与 `bun.lock` 形成双源。
- **Node 运行时仍然受支持**：`bun run build` 产出 `dist`，`bun run start:node` 用 `node dist/main` 启动
  （worker 会自动回退 `parser.worker.js`）。这是给「不想用 Bun 跑服务」的场景留的退路，
  不是主路径。
- **原生产物永远用 Bun 安装链路构建**（Dockerfile 的 builder / prod-deps 都是 `oven/bun`），
  前端两个 stage 仍 `node:24-slim` + `npm ci`。
- 依赖若带安装期脚本（`prisma` / `@prisma/engines` / `unrs-resolver`），必须列进
  `package.json` 的 `trustedDependencies`，否则 Bun 会拦脚本（`bun pm untrusted` 可查）。
  `puppeteer` **故意不 trust**：容器里 `PUPPETEER_SKIP_DOWNLOAD=1`，不需要 Chromium。
- 换依赖/升级版本后：`bun install` → 提交 `bun.lock`；再跑 `bun tools/check-env-contract.mjs`
  与 `bun run build` 确认没有只存在于 npm 树的隐式依赖。

## 15. 区服（shard）：玩家按族、比赛全局、战队按族（2026-12-16 实测）

支持的区服：`steam` / `kakao` / `psn` / `xbox`（Stadia 已停服）。常量在
`src/api-client/constants.ts` 的 `PUBG_SHARDS`。

### 15.1 语义（官方接口行为，已实测）

| 对象 | 行为 | 结论 |
|---|---|---|
| **玩家** `players?filter[...]` | PC（steam/kakao）互查；主机（psn/xbox）互查；跨族 404 | 查询必须带 shard |
| 玩家 `attributes.shardId` | 跟着查询路径变（steam 查→steam，kakao 查→kakao） | **不是**固有属性，别拿它当归属 |
| 同一 PC 账号 | steam/kakao 都能查到同一条记录，但**对局只属于一边**（另一边 matches=0） | 选错区服不报错、只是没数据 → 必须校验 |
| **比赛** `/matches/{id}` | 任意 shard 都能取；match 自带真实 `attributes.shardId` | 拉取不需要 shard；`matches.shard_id` 记真实归属 |
| **战队** `/clans/{id}` | PC 族互通、主机族互通；跨族 404；响应无 shard 字段 | 查询带 shard；缓存 key 用 `shard:clanId` |
| 遥测 | match 响应里是绝对 URL | 与 shard 无关 |

### 15.2 落库约定

```
users.shard_id      玩家「有对局的那个区服」（新建时校验/纠正），NULL 按默认区服
matches.shard_id    比赛真实归属（match 响应），只用于展示/筛选
clans.shard_id      该战队从哪个区服查到（当前在 users 上的档案列，后续迁到 clans 表）
tasks.params.shard  任务执行上下文（生成/增量/刷新）
```

- 配置 `PUBG_DEFAULT_SHARD` 只是**兜底**：存量数据、调用方没传 shard 时使用；
  旧名 `PUBG_API_REGION` 兼容一版。
- 巡检必须**按 `users.shard_id` 分组**发请求（把不同族的 id 混批会有一半查不到，
  且不会报错 —— 表现是「这些人永远不更新」）。

### 15.3 写入入口与纠正（P2）

- **只有「新建」需要用户选区服**：`POST /pubg/tasks/death-note/:nickname/init?shard=kakao`；
  入库后所有调用都用 `users.shard_id`，不再问用户。
- **同族纠正**：所选 shard 查得到人但最近对局为 0 → 自动试同族另一个
  （steam↔kakao / psn↔xbox）。那边有对局就以那边为准，响应里 `corrected=true`
  且 `message` 会写「已按对局纠正区服为 xxx」。
  两边都 0 场（新号 / 14 天没打）→ 尊重用户选择。
- **兜底重识别**：`POST /pubg/tasks/players/:pubgId/shard/redetect`（body 可带
  `{"shard":"kakao"}` 作为优先候选）—— 同族两边各查一次，取最近对局更多的。
- 管理端「新建」有区服下拉（默认配置值）；名册页展示每个玩家的区服列。

### 15.4 展示与链接（P3）

- **管理端**：死亡笔记列表 / 名册页都显示区服徽标（`DeathNoteOverview.shardId`、`RosterRow.shardId`）。
- **客户端（client-uni）**：
  - 会话里保存 `shard`（`session.setNickname(name, shard)`），与昵称一起落到本地存储
  - 分享链接与地址栏带 `?shard=`（`shareUrl`、`prettyUrlFor`）；旧链接不带 shard 时按默认区服
  - 请求层统一由 `withShard(path)` 追加 `?shard=`，页面只关心昵称
  - 页头副标题显示 `昵称 · 区服`
- **读接口现状**：库里同一昵称目前只对应一个区服，读路径按昵称聚合即可；
  **跨区同名消歧（409 + 候选）放到 P4**，与 `clans` / `player_clan_history` 改造一起做，
  避免现在把「按昵称查」全量改成「先解析 pubgId 再查」。
- **校验**：`node tools/check-shard-consistency.mjs`（取值合法、已生成玩家必须有区服、NULL 统计）。

## 16. 战队：`users.clan_id` 当前值 + `player_clan_history` 历史 + `clans` 资料（2026-12-16）

### 16.1 三张表各管什么

| 表 | 角色 | 谁写 |
|---|---|---|
| `users.clan_id` | **当前战队**（权威，一行一个账号） | 昵称巡检（`PlayerProfileService`） |
| `player_clan_history` | 玩家-战队**成员历史**（追加式，`unique(pubgId, clanId)`） | 同上（与昵称共用内核） |
| `clans` | **战队资料**（名称/tag/等级/人数，一份） | `clan_refresh` 巡检 |

不变量：

```
users.clan_id == player_clan_history 里该 pubgId 按 (last_seen_at DESC, id DESC) 的第一行
users.clan_id 非空 → clans 里必须存在该 clanId
```

校验：`node tools/check-clan-invariant.mjs`。

### 16.2 为什么拆成两个巡检

| 任务 | 成本 | 周期 |
|---|---|---|
| `nickname_refresh` | 10 人/请求，800 人/轮 | 每天 03:30 |
| `clan_refresh` | **1 战队/请求**（官方无批量接口） | 每小时 40 个（新队优先、7 天复查） |

- 昵称巡检发现新 `clanId` 只往 `clans` **插占位行**（`next_check_at = now`），不发请求
- `clan_refresh` 按 `next_check_at` 升序取到期行；成功后 7 天再查，失败 6h 起指数退避，404（解散）同样退避
- 混在一起的后果：改名时效会被战队刷新拖累（两个成本模型差 10 倍）

### 16.3 规则只有一处

`src/user/membership-write.util.ts` 的 `planMembershipWrites()` 是「当前值 + 追加式历史」的唯一实现，
昵称（`nickname-write.util.ts`）与战队（`clan-write.util.ts`）只做字段名映射。

- `firstSeenAt` 只前移、`lastSeenAt` 只后移
- 当前值取 `lastSeenAt` 最大（并列取 id 更大），与 SQL `ORDER BY last_seen_at DESC, id DESC` 恒等
- 退队：本次观测没有 clanId → `users.clan_id = NULL`，历史行保留
- 战队资料**不再存在 `users` 上**（原来同一战队每个玩家一份副本）

### 16.4 前端呈现（2026-12-17）

插件 `roster` 已更名 **`player_profile`（玩家档案）** —— 职责从「只采昵称」扩到
「昵称 + 当前战队 + 封禁状态」。旧名 `roster` 在任务参数里由
`AnalysisRunnerService` 的别名映射接住（core 插件不进白名单，库里无需迁移）。

**插件数据页 = 一插件一页**，一个插件的多个产出维度用**页内顶级 tab** 区分
（2026-12-17 修正：先拆成两个菜单页会让「插件 → 页面」变成一对多，规则没法写）。

| 页面 | 路由 | 维度（tab） | 数据来源 | 接口 |
|---|---|---|---|---|
| 玩家档案 | `/admin/data/players` | 玩家 / 战队 | `users` + `nickname_history` + `clans` | `GET /pubg/tasks/nicknames`、`GET /pubg/tasks/clans`、`GET /pubg/tasks/clans/:id/players` |

- 维度写进 URL：`?dim=clans`；两个维度各自有独立的 `search` / `page` / `clanSearch` /
  `clanPage` / `clanFilter`，互不污染
- **管理端不做旧链接兼容**（2026-12-17 明确）：路由改名/合并后直接删掉旧路径，
  不留 redirect。管理端是内部工具，没有外部分享链接；留着 redirect 只会让
  「一个页面有几个地址」这件事长期存在。客户端（`/n/*`、`/m/*`）相反 ——
  分享链接必须永久兼容，那条 301 不能删
- 战队 tab 的「库内玩家」≠ 官方 `memberCount`：前者是我们库里属于该战队的账号数
- 战队 tab「待同步」= `last_checked_at IS NULL`；「失败」= `fail_count > 0`（退避中）

## 17. 提交纪律：文档与代码必须同一次提交（2026-12-17 起）

**规矩：每次确认要提交代码时，先把相关文档更新到与代码行为一致，再一起提交。**

不是「有空补文档」，也不是「先提交代码、下个提交补文档」—— 后者必然演变成
「代码改了、文档永远落后一版」，本项目已经吃过这个亏（`docs/admin/frontend.md`
里的名册页在插件改名后还写着 `/admin/data/nicknames`、`docs/database.md` 里
完全没有 `clans` / `player_clan_history`）。

### 17.1 提交前清单

| # | 检查 | 对应文件 |
|---|---|---|
| 1 | 表结构变了？ | `docs/database.md`、`docs/admin/data.md` |
| 2 | 接口增删/字段变了？ | `docs/admin/api.md`、`docs/client/api.md` |
| 3 | 页面/路由/菜单变了？ | `docs/admin/frontend.md`、`docs/client/frontend.md` |
| 4 | 插件名/职责/契约变了？ | `docs/plugin-contract.md`、`docs/plugins.md`、`docs/player-profile.md` |
| 5 | 术语/任务类型变了？ | `src/task/task.meta.ts` + `node tools/gen-task-meta.mjs` |
| 6 | 新增约定/踩坑？ | `docs/conventions.md`、`docs/lessons.md` |
| 7 | 新增 tools 脚本？ | `tools/README.md`、`docs/README.md` 索引 |
| 8 | 有架构级决策？ | `docs/architecture.md`（含 Mermaid 图时同步 `architecture-diagrams.md`） |

### 17.2 机器能查的部分不要靠人记

```bash
node tools/gen-task-meta.mjs --check    # 任务元信息与前端生成物一致
node tools/check-i18n-terms.mjs         # 术语表前后端键一致（含 stage 名）
node tools/check-api-shape.mjs          # 响应信封
```

文档与代码的**语义**一致性没法全自动查，所以：

- 用**具体标识符**写文档（表名、路由、字段名、函数名），改名时 `grep` 就能发现；
- 不要写「见上方」「同前」这类指代 —— 移动章节后就失效；
- 图用 Mermaid 手写（不放生成图片），这样改一行文本就能改图，能随代码 diff 一起 review。

### 17.3 图放哪

| 图 | 位置 |
|---|---|
| 整体架构 / 进程 / 数据流 / ER | `docs/architecture-diagrams.md`、`docs/database.md` |
| 单个插件的表 + 流程 + 接口 + 页面 | `docs/<plugin>.md`（如 `docs/player-profile.md`） |
| 遥测读写 | `docs/telemetry-io.md` |

**一个插件一页**（含图），与「插件数据页一插件一页」的规则对齐。

## 18. 玩家/战队信息历史：当前值 + 快照式历史（2026-12-17）

### 18.1 两对表

| 当前值 | 历史 | 跟踪字段 |
|---|---|---|
| `users` | `user_info_history` | `nickname` / `clan_id` / `ban_type` / `shard_id` |
| `clans` | `clan_info_history` | `name` / `tag` / `level` / `member_count` |

**任何一项变化写一行快照**（不是「一个属性一张表」，也不是「每次巡检都留一行」）：

```
changes: {"nickname":{"from":"A","to":"B"},"clanId":{"from":null,"to":"clan.x"}}
```

- 基线行 `changes = '{}'`（首次入库）
- 没变化 → **不写**（只更新巡检游标）
- `observedAt` 是我们观测到的时刻，不是真实变化时刻

### 18.2 为什么不用「值 + 观测区间」

旧模型（`nickname_history` / `player_clan_history`）是 `unique(owner, value)` +
`first_seen_at` / `last_seen_at`。三个硬伤：

1. **区间会合并**：A→B→A 时 A 行变成 `[最早, 最晚]`，页面显示「A 用了整段时间」——错的
2. **表达不了「何时变的」**：只有「用过哪些」
3. **一个属性一张表**：加封禁历史就要再开一张表、再抄一遍写入规则

### 18.3 写入规则（唯一实现在 `src/user/info-history.util.ts`）

| 场景 | 行为 |
|---|---|
| 首次 | 写基线行 |
| 有变化 | 写一行（快照 = 新值，`changes` 带 `from/to`），同时更新当前值 |
| 无变化 | 不写 |
| **重放老比赛**（`at` 早于已有历史） | 只补一行「过去的事实」，**绝不更新当前值** |

空串一律归一成 `null`，否则 `''` 与 `null` 会被反复判成变化。

### 18.4 校验

```bash
bun run build && node tools/check-info-history.mjs
```

8 项：当前值 == 最新快照（昵称/战队/封禁）、每个账号有历史、首行是基线、
`changes` 合法 JSON、`clan_id` 可回溯、内核纯函数 8 个边界。

> 旧的 `check-nickname-invariant` / `check-clan-invariant` / `check-player-profile` /
> `check-nickname-equivalence` 已删除（区间断言失效、依赖已删表/已删内核）。
