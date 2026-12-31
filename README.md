# PUBG Death Note

> **你的 PUBG 专属"死亡笔记"——记录每一场对局中的每一次击杀。**

## 项目亮点

- **你的 PUBG 死亡笔记**：按天翻看每一场对局（地图 / 模式 / 名次 / 击杀），日历视图 + 单日 / 跨月日期选择
- **交手记录**：输入对方昵称，查你们互相杀过几次 —— `/n/<昵称>/victim`
- **狙击分析**：同场统计、逐场证据、可疑度档位 —— `/n/<昵称>/sniping`
- **排行榜**：谁最常盯着你？按可疑度排序、按档位查看 —— `/n/<昵称>/sniping/ranking`
- **嫌疑人详情**：单个嫌疑人的逐场证据；老 ID 链接自动换成当前昵称
- **专属分享链接**：`/n/<昵称>` 及其子页面都是可读路径，支持日期 / 场次 / 区服参数
- **多端可用**：同一套代码编译成 H5、抖音小程序、微信小程序
- **AI 识别**：自动标记 AI 玩家，区分真实对手与人机

## 功能特性

- **死亡笔记生成**：自动拉取并解析 PUBG 官方遥测数据，生成逐场击杀/死亡汇总；支持重跑、断点续传、增量更新
- **定时任务**：按 cron 自动做「定时增量 / 昵称巡检 / 战队巡检」等（管理端可配置、可手动触发）
- **玩家身份解析**：昵称 ↔ pubgId；同名 / 曾用名（历史重名）按场景消歧，必要时交给用户选
- **狙击分析插件**：`sniping`（同场 / 距离 / 可疑度 / 逐场证据）、`roster`（玩家档案 / 战队）、`kills`（击杀事件）、`glossary`（词表）
- **分析插件框架**：每个阶段一个 analyzer，加插件不改页面；契约见 `docs/plugin-contract.md`
- **多端客户端**：H5 + 抖音 / 微信小程序；请求中间层可在「直连后端 / 云函数 `api-proxy`」间切换
- **链接可读化**：`/n/<昵称>`、`/n/<昵称>/sniping/ranking` 等；旧位置 `/m/*` 301 到 `/n/*`
- **管理后台**：概览 / 玩家 / 任务 / 定时任务 / 数据（玩家档案、比赛、狙击、词表）/ 插件 / API 监控 / 日志 / 运行时设置
- **文档与自检**：`docs/` 有架构 / 接口 / 约定 / 踩坑记录（索引见 `docs/README.md`）；`tools/` 有 20+ 个自检与运维脚本

## 环境要求

- Node.js >= 24 + npm >= 10（构建、类型检查、Jest 与前端 Vite 工具链；本地开发启动服务）
- Bun >= 1.4.5（**生产运行时**、容器入口、迁移/健康检查/统计等运维脚本）
- （可选）Docker & Docker Compose

## 快速开始

### 本地开发

```bash
# 1. 安装后端依赖（Bun 为权威包管理器，bun.lock 已入库）
bun install

# 2. 配置环境变量
cp .env.example .env
# 编辑 .env，填入你的 PUBG_API_KEY_1

# 3. 初始化数据库
bun run migrate:deploy

# 4. 构建管理端（→ public/）与客户端 H5（→ public/n/）
#    前端沿用 Node 工具链（vite / uni-app），内部仍是 npm，不需要 Bun
bun run build:web
bun run build:client:h5

# 5. 启动服务（Bun 直接运行 TS 源码，无需先 build 后端）
bun run start:dev
```

> `start:dev` / `start:prod` 都会显式设 `NODE_ENV` 并带 `bun --env-file=.env`，
> 所以**只读根目录 `.env` 一份**（Bun 默认还会读 `.env.local` / `.env.<mode>`，
> 已被 `--env-file` 屏蔽）。验证环境变量接线：`bun tools/check-env-contract.mjs`。

启动后访问：
- 客户端: `http://localhost:3000/n/`（落地页：项目介绍 + 推荐玩家入口）
- 某个玩家的笔记: `http://localhost:3000/n/玩家昵称`
- 管理后台: `http://localhost:3000/admin/`

### 客户端多端（H5 / 抖音小程序 / 微信小程序）

**客户端只有一套实现**：`client-core/`（平台无关：接口 / store / transport / i18n）+ `client-uni/`（uni-app 壳）。
老 web 端（`frontend/src/views/client`）已于 2026-12 删除；H5 产物在 `public/n/`，由后端挂在 `/n/*`，
旧位置 `/m/*` 301 到 `/n/`（历史分享链接不失效）。

```bash
cd client-uni
npm install
cp .env.example .env.local     # 填 VITE_API_BASE（小程序必填）/ VITE_TRANSPORT

npm run dev:h5                 # 浏览器（H5，history 路由 base = /n/）
npm run build:h5:server        # → ../public/n（后端托管，同域免跨域）
npm run build:mp-toutiao       # → dist/build/mp-toutiao（抖音开发者工具导入）
npm run build:mp-weixin        # → dist/build/mp-weixin
```

> 也可从仓库根目录：`bun run client:dev` / `bun run build:client:h5|douyin|weixin` / `bun run client:smoke`。

**页面与地址**（H5 地址栏由 `client-uni/src/url-sync.ts` 双向映射成漂亮路径）：

| 页面 | 地址 | 说明 |
|---|---|---|
| 落地页 | `/n/` | 站点介绍 + 推荐玩家 |
| 死亡笔记 | `/n/<昵称>` | 日历 + 按天分组的对局（`?date=YYYY-MM-DD`） |
| 交手记录 | `/n/<昵称>/victim` | 互相击杀记录 |
| 狙击分析 | `/n/<昵称>/sniping` | 同场统计（`?focus=<matchId>` 自动展开该场） |
| 排行榜 | `/n/<昵称>/sniping/ranking` | 档位页签 + 按可疑度排序 |
| 嫌疑人详情 | `/n/<昵称>/sniping/<嫌疑人昵称>` | 逐场证据（旧 accountId 链接自动换名） |

- 请求统一走中间层（直连 / 云函数自动切换）；小程序域名单一入口方案见 `docs/client/miniapp.md`
- 分层、接口、页面细节见 `docs/client/miniapp.md`、`docs/client/api.md`、`docs/client/README.md`
- 昵称解析 / 同名消歧 / 候选选择见 `docs/player-identity.md`；跨区同名用 `?shard=` 区分

### Docker 部署

GitHub Actions 会在 push `main`、推 `v*` tag 或手动 `workflow_dispatch` 时构建镜像并推送到
GitHub Container Registry：`ghcr.io/twicetry/pubg-death-note-backend`（tag：`latest`、`main`、`sha-xxxx`）。
pull_request 只构建验证、不推送。仓库是公开的；首次发布后若 Packages 里该镜像仍是 Private，
到 GitHub → 仓库 → Packages → 镜像设置里改成 Public（或部署机先 `docker login ghcr.io`）。

```bash
# 1. 配置环境变量（用**容器专用**模板，不是本地那份）
cp deploy/.env.docker.example .env
vim .env  # 填入 PUBG_API_KEY_1

# 2A. 直接拉取发布镜像并启动（服务器部署推荐；容器启动时自动跑迁移，失败就不起服务）
docker compose pull
docker compose up -d

# 2B. 或者本地构建（改代码调试时）
docker compose build
docker compose up -d

# 3. 查看日志
docker compose logs -f
```

> 单独拉取也可 `docker pull ghcr.io/twicetry/pubg-death-note-backend:latest`；
> 指定版本可拉 `:main` 或 `:sha-<提交前 7 位>`。`docker compose pull` 拉的是 `latest`，
> 更新后 `docker compose up -d` 重建容器，数据仍在 `./data`、`./logs`、`./game-data`。

> 为什么不复用 `.env.example`：容器身份那 5 项（`NODE_ENV` / `TZ` /
> `DATABASE_URL` / `LOG_DIR` / `GAME_DATA_DIR`）由 `docker-compose.yml` 以**固定
> 字面量**给出，本地模板里的 `file:./dev.db` 一旦被 compose 插值就会把库带到数据卷
> 外面（重启即丢）。详见 `docs/conventions.md §9`。

**还是单镜像、单容器、一条命令** —— 迁移在容器启动时自动执行，和以前一样。
镜像构建：**后端两个 stage（builder / prod-deps）与最终运行镜像都基于
`oven/bun:1.4.5-slim`，依赖安装用 `bun install --frozen-lockfile`**；只有前端两个 stage
（Vite / uni-app）继续用 Node 24 + `npm ci`，因为那套工具链没有换成 Bun 的必要。
**后端运行时由 Bun 直接执行 `src/main.ts`，不需要 `nest build` / `dist`**
（`bun run build` 仅保留给类型检查、CI 与仍依赖 `dist` 的工具脚本）；本地直接跑生产：
`bun run start:prod`。Node 运行时仍受支持：`bun run build && bun run start:node`。

> **新环境和老库都是同一条命令**，没有额外步骤：
> - `./data` 为空 → 启动时应用基线迁移，建出 27 张表
> - 老库（有数据、没有 `_prisma_migrations`）→ 启动时检测到就**自动基线化**再继续，数据不动
>
> 唯一例外：库里有**失败**的迁移记录（上次启动中途被打断），不会自动修 —— 日志会说清
> 是删库重来还是恢复备份。详见 `docs/database.md §6.1`。

唯一变的是迁移不再调 `prisma` CLI（那棵树约 220~243MB，`@prisma/client` 的 optional peer 会把它
算成生产依赖，而 CLI 又砍不动：它 import 时就 require `@prisma/studio-core` /
`@prisma/dev`）。现在由 `tools/migrate-deploy.mjs` 直接驱动 **schema-engine 二进制**
（23MB，CLI 内部调的就是它），语义完全一致（`_prisma_migrations` 记账、校验和、
失败阻止后续）。镜像从 600MB 瘦到 299MB（2026-12 Bun 直跑 TS 完整构建实测，
核算见 `docs/architecture.md §4.7`）。

裸机部署也可以直接用（需 Bun >= 1.4.5，脚本内部用 Bun 执行迁移）：`DATABASE_URL=file:./dev.db npm run migrate:deploy`。

数据持久化在 `./data/`、`./logs/` 和 `./game-data/` 目录。

## 项目结构

```
├── src/
│   ├── main.ts / app.module.ts     # 应用入口 / 根模块
│   ├── admin/                      # 管理端接口（任务、缓存、日志、设置、插件管理）
│   ├── analysis/                   # 分析插件框架 + plugins/{sniping,kills,roster,glossary}
│   ├── api-client/                 # PUBG API Key 池、请求统计与 API 监控
│   ├── bootstrap/                  # 启动初始化（迁移基线、预热）
│   ├── common/                     # 管理员守卫、响应封装、时区中间件、日志、工具
│   ├── config/                     # 环境变量校验（Joi）
│   ├── death-note/                 # 死亡笔记：query（查询）/ generation（生成与任务）
│   ├── game-data-i18n/             # 游戏数据中文名（地图 / 武器 / 模式）
│   ├── i18n/                       # 术语表（任务类型 / 环节 / 档位）
│   ├── match/                      # 对局 / 遥测入库、击杀事件、数据路径
│   ├── prisma/                     # 数据库模块与查询形状工具
│   ├── scheduled-task/             # 定时任务（cron 配置与调度）
│   ├── system/                     # 运行时设置（worker 开关等）
│   ├── task/                       # 任务状态机、运行器、调度器、进度注册
│   ├── telemetry/                  # 遥测解析（zstd、worker 池）
│   └── user/                       # 昵称历史、身份解析（resolve / 候选）、玩家档案、战队
├── frontend/                       # 管理端（Vue 3 + TypeScript + Vite SPA），挂 /admin/*
├── client-core/                    # 客户端平台无关层（api / stores / transport / i18n）
├── client-uni/                     # 客户端壳（uni-app：H5 / 抖音 / 微信小程序）
├── public/                         # 构建产物：/admin = 管理端，/n = 客户端 H5
├── prisma/
│   ├── schema.prisma               # 数据库模型（27 张表）
│   └── migrations/                 # 数据库迁移（12 个）
├── tools/                          # 自检与运维脚本（check-* / migrate-deploy / healthcheck / stats …）
├── docs/                           # 文档（完整索引见 docs/README.md）
├── deploy/ · Dockerfile · docker-compose.yml
└── .env.example                    # 本地开发模板（容器部署见 deploy/.env.docker.example）
```

> 文档很多（架构 / 客户端 / 管理端 / 数据库 / 约定 / 踩坑），从 **`docs/README.md`** 的索引页开始看。

> 旧版根目录的 `build.sh` / `clean.sh` 已移除（2026-12-16）：`clean.sh` 会连带删除
> `game-data/`（PUBG 官方已不再保留的唯一遥测副本），误执行不可恢复。
> 现行唯一流程见下节「构建 / 启动 / 清理」。

## 环境变量

**只有一个取值来源：[.env.example](.env.example)**。`docker-compose.yml` 的
`environment` 只放「容器身份」那 5 项（`NODE_ENV` / `TZ` / `DATABASE_URL` /
`LOG_DIR` / `GAME_DATA_DIR`，且都是 `${VAR:-默认值}`），因为 compose 的
`environment` 优先级高于 `env_file` —— 同一个变量两处都写，改 `.env` 不生效。

| 变量 | 必填 | 说明 |
|------|------|------|
| `PUBG_API_KEY_1` | ✅ | PUBG 开发者 API Key（也可配 `PUBG_API_KEY_2` / `_3`，或逗号分隔的 `PUBG_API_KEYS`、单个兜底 `PUBG_API_KEY`） |
| `PUBG_DEFAULT_SHARD` | ❌ | 默认区服 `steam`（kakao / psn / xbox）；旧名 `PUBG_API_REGION` 仍接受但启动会告警 |
| `PUBG_API_TIMEOUT` / `PUBG_API_RETRY_COUNT` | ❌ | 默认 `30000` ms / `3` 次 |
| `PUBG_TELEMETRY_TIMEOUT` | ❌ | 遥测下载超时（走 CDN），默认 `120000` ms |
| `PUBG_API_QUOTA_PER_MINUTE` / `PUBG_API_MIN_INTERVAL_MS` | ❌ | keyPool 的两道闸，默认 `10` 次/分钟 / `1000` ms |
| `TELEMETRY_WORKERS` | ❌ | 遥测解析 worker 并发度，`0` = 关闭（默认，走主线程直读） |
| `TELEMETRY_WORKER_TIMEOUT_MS` / `_MAX_OLD_MB` / `_MAX_YOUNG_MB` | ❌ | 默认 `120000` / `256` / `32`，只在开了 worker 时有意义；**`_MAX_OLD_MB` / `_MAX_YOUNG_MB` 仅 Node 生效，Bun 忽略 worker `resourceLimits`** |
| `READ_PROFILE` / `INGEST_PROFILE` | ❌ | 排障用的分段耗时开关（`=1` 打开），平时别开 |
| `DATABASE_URL` | ✅ | SQLite 路径（容器里默认 `file:/app/data/dev.db`） |
| `PORT` | ❌ | 服务端口，默认 `3000` |
| `TZ` | ❌ | 业务时区，默认 `Asia/Shanghai`（按天分组 / 日历 / 时间展示都按它） |
| `NODE_ENV` | ❌ | `development` / `production` / `test` |
| `LOG_DIR` | ❌ | 日志目录（容器里默认 `/app/logs`） |
| `GAME_DATA_DIR` | ❌ | 对局/遥测数据目录（容器里默认 `/app/game-data`） |
| `ENABLE_COMPRESSION` / `COMPRESSION_LEVEL` | ❌ | gzip 开关 / 级别（1-9），默认 `true` / `6` |
| `ADMIN_API_TOKEN` | ❌ | 管理端 Token，不填则启动时随机生成并写 `.admin-token` |
| `ADMIN_TOKEN_FILE` | ❌ | Token 落盘路径；默认 production 容器 → `/app/data/.admin-token`，其它 → `<cwd>/.admin-token` |
| `PRISMA_QUERY_PLAN_CACHE_MAX_SIZE` | ❌ | Prisma 查询计划缓存上限，默认 `200` |

> 2026-12-05 删掉了 7 个「声明了但代码从没读过」的变量：
> `DATABASE_MAX_CONNECTIONS`、`QUEUE_CONCURRENCY`、`RATE_LIMIT_TTL`、
> `RATE_LIMIT_MAX`、`CORS_ORIGINS`、`LOG_LEVEL`、`CACHE_TTL`
> （缓存 TTL 实际是 `constants.ts` 里的 120 秒常量）。别再加回来。

## URL 说明

客户端（H5）只有一套页面，地址栏由 `client-uni/src/url-sync.ts` 映射为可读路径；
旧 web 版的 `?tab=` 参数已废弃，历史链接 `/m/*` 会 301 到 `/n/*`。

| 地址 | 说明 |
|------|------|
| `/n/` | 落地页（推荐玩家入口） |
| `/n/<昵称>` | 死亡笔记（`?date=YYYY-MM-DD` 指定某天） |
| `/n/<昵称>/victim` | 交手记录（互相击杀） |
| `/n/<昵称>/sniping` | 狙击 / 同场分析（`?focus=<matchId>` 自动展开该场） |
| `/n/<昵称>/sniping/ranking` | 排行榜（档位 + 可疑度排序） |
| `/n/<昵称>/sniping/<嫌疑人昵称>` | 嫌疑人逐场证据（旧 accountId 链接自动换名） |
| `/n/<任意路径>?shard=steam` | 跨区同名时用 `shard`（steam / kakao / psn / xbox）消歧 |
| `/admin/...` | 管理后台（需 Admin Token，见启动日志 / `.admin-token`） |

> 内部路由（`/n/pages/...`）只在 uni-app 路由匹配时短暂出现，页面 `onShow` 后会
> `replaceState` 成可读路径；浏览器后退/前进由 popstate 桥接回内部路由。

## 许可证

MIT
