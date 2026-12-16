# PUBG Death Note

> **你的 PUBG 专属"死亡笔记"——记录每一场对局中的每一次击杀。**

## 项目亮点

- **你的 PUBG 死亡笔记**：自动记录每一场对局中的每一次击杀，生成专属"死亡笔记"，让对手无处遁形
- **反向验证，以彼之道还施彼身**：不仅能查自己击杀了谁，还能查谁击杀过你——输入对方昵称，一键还原对局真相
- **一键分享，社交利器**：专属链接 `/n/你的昵称`，支持 URL 参数直达特定页面和数据状态，分享给好友随时查看
- **狙击榜单**：自动统计与你互动频繁的玩家（相互击杀2次以上），一眼识别"老冤家"
- **疑似狙击标记**：在死亡笔记中自动标记狙击榜单中的玩家，快速定位恩怨局
- **AI 识别**：自动识别并标记 AI 玩家，区分真实对手与人机
- **日期范围选择**：支持单选日期和日期范围选择，可跨月查看特定时间段的对局数据

## 客户端界面

![客户端界面](./docs/screenshot.png)

## 功能特性

- **死亡笔记生成**：自动拉取并解析 PUBG 玩家对局数据，生成完整的击杀记录汇总
- **定时增量更新**：支持断点续传，按 cron 自动补充新对局数据
- **反向击杀查询**：在已有记录中查询自己是否被某个玩家击杀过
- **狙击榜单**：统计与你互动2次以上的玩家，按互动次数排序，支持展开查看详细对战记录
- **疑似狙击标记**：死亡笔记中自动为狙击榜单玩家打上 🎯 标记，恩怨局一目了然
- **AI 识别**：自动标记 AI 玩家，区分真实对手与人机
- **专属分享链接**：每个玩家拥有专属链接 `/n/玩家昵称`，支持 URL 参数直达特定页面和数据状态
- **日历视图**：按日期浏览击杀记录，支持单选日期和日期范围选择，可跨月选择
- **URL 参数直达**：分享链接可直达特定日期、日期范围、互动记录或狙击榜单页面
- **管理后台**：任务管理、数据同步、死亡笔记生成/增量更新/列表查看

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

客户端有独立的多端工程，一套业务代码编译到三个产物：

```bash
cd client-uni
npm install
cp .env.example .env.local     # 填 VITE_API_BASE（小程序必填）/ VITE_TRANSPORT

npm run dev:h5                 # 浏览器 http://localhost:5180/m/
npm run build:h5:server        # → ../public/n（后端直接托管，同域免跨域）
npm run build:mp-toutiao       # → dist/build/mp-toutiao（抖音开发者工具导入）
npm run build:mp-weixin        # → dist/build/mp-weixin
```

**客户端目前双轨**：线上仍是 `frontend/` 的 web 实现（`/n/:nickname`）；
uni-app 版（`/m/`）数据已通，但页面排布还没 1:1 对齐，移植清单见
`docs/client/port-checklist.md`。对齐后再切换并删除老实现。

- 业务代码在 `client-core/`（平台无关），壳在 `client-uni/`
- 请求统一走中间层，可在「直连后端 / 云函数 `api-proxy`」之间自动切换
- 分层、云函数协议、新增平台清单：`docs/client/miniapp.md`

### Docker 部署

```bash
# 1. 配置环境变量（用**容器专用**模板，不是本地那份）
cp deploy/.env.docker.example .env
vim .env  # 填入 PUBG_API_KEY_1

# 2. 构建并启动（容器启动时自动跑迁移，失败就不起服务；运行时为 Bun 1.4.5）
docker compose build
docker compose up -d

# 3. 查看日志
docker compose logs -f
```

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
> - `./data` 为空 → 启动时应用基线迁移，建出 24 张表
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
│   ├── main.ts                     # 应用入口
│   ├── app.module.ts               # 根模块
│   ├── common/                     # 共享工具（守卫、验证器、日志）
│   ├── config/                     # 环境变量验证
│   ├── constants.ts                # 全局常量
│   ├── death-note/                 # 客户端模块（查询、展示）
│   ├── prisma/                     # 数据库模块
│   ├── pubg/                       # PUBG 模块（API 调用、数据解析、任务管理）
│   │   ├── pubg-match.service.ts   # 比赛数据同步与遥测重解析
│   │   ├── pubg-death-note.service.ts  # 死亡笔记生成与增量更新
│   │   ├── kill-event.service.ts   # 击杀事件查询与狙击榜单统计
│   │   ├── pubg-user.service.ts    # 玩家查询
│   │   └── pubg-task.controller.ts # 管理后台任务接口
│   ├── scheduled-task/             # 定时任务（定时增量更新）
│   └── task/                       # 任务状态管理
│       ├── task.service.ts         # 任务 CRUD 与执行
│       └── task.decorator.ts       # @ExecutableTask 装饰器
├── frontend/                       # 管理端（Vue 3 + TypeScript + Vite），详见 frontend/README.md
├── client-core/                    # 客户端平台无关层（请求中间层 / 接口 / store），详见 docs/client/miniapp.md
├── client-uni/                     # 客户端（uni-app：H5 / 抖音 / 微信小程序）
├── public/                         # 构建产物：/admin = 管理端，/n = 客户端 H5
├── prisma/
│   ├── schema.prisma               # 数据库模型
│   └── migrations/                 # 数据库迁移
├── Dockerfile
├── docker-compose.yml
└── .env.example                    # 本地开发模板（容器部署见 deploy/.env.docker.example）
```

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
| `PUBG_API_KEY_1` | ✅ | PUBG 开发者 API Key |
| `PUBG_API_KEY_2` / `_3` | ❌ | 备用 API Key，轮询使用 |
| `PUBG_API_REGION` | ❌ | API 区域，默认 `steam` |
| `PUBG_API_TIMEOUT` / `PUBG_API_RETRY_COUNT` | ❌ | 默认 `30000` ms / `3` 次 |
| `PUBG_TELEMETRY_TIMEOUT` | ❌ | 遥测下载超时（走 CDN），默认 `120000` ms |
| `PUBG_API_QUOTA_PER_MINUTE` / `PUBG_API_MIN_INTERVAL_MS` | ❌ | keyPool 的两道闸，默认 `10` 次/分钟 / `1000` ms |
| `TELEMETRY_WORKERS` | ❌ | 遥测解析 worker 并发度，`0` = 关闭（默认，走主线程直读） |
| `TELEMETRY_WORKER_TIMEOUT_MS` / `_MAX_OLD_MB` / `_MAX_YOUNG_MB` | ❌ | 默认 `120000` / `256` / `32`，只在开了 worker 时有意义；**`_MAX_OLD_MB` / `_MAX_YOUNG_MB` 仅 Node 生效，Bun 忽略 worker `resourceLimits`** |
| `READ_PROFILE` / `INGEST_PROFILE` | ❌ | 排障用的分段耗时开关（`=1` 打开），平时别开 |
| `DATABASE_URL` | ✅ | SQLite 路径（容器里默认 `file:/app/data/dev.db`） |
| `PORT` | ❌ | 服务端口，默认 `3000` |
| `LOG_DIR` | ❌ | 日志目录（容器里默认 `/app/logs`） |
| `GAME_DATA_DIR` | ❌ | 对局/遥测数据目录（容器里默认 `/app/game-data`） |
| `ENABLE_COMPRESSION` / `COMPRESSION_LEVEL` | ❌ | gzip 开关 / 级别（1-9），默认 `true` / `6` |
| `ADMIN_API_TOKEN` | ❌ | 管理端 Token，不填则启动时随机生成并写 `.admin-token` |

> 2026-12-05 删掉了 7 个「声明了但代码从没读过」的变量：
> `DATABASE_MAX_CONNECTIONS`、`QUEUE_CONCURRENCY`、`RATE_LIMIT_TTL`、
> `RATE_LIMIT_MAX`、`CORS_ORIGINS`、`LOG_LEVEL`、`CACHE_TTL`
> （缓存 TTL 实际是 `constants.ts` 里的 120 秒常量）。别再加回来。

## URL 参数说明

分享链接支持 URL 参数，可直达特定页面和数据状态：

| URL 示例 | 说明 |
|----------|------|
| `/n/andySOSOS` | 死亡笔记默认页面 |
| `/n/andySOSOS?tab=deathnote` | 死亡笔记页面 |
| `/n/andySOSOS?tab=deathnote&date=2026-05-19` | 死亡笔记指定日期 |
| `/n/andySOSOS?tab=deathnote&startDate=2026-05-01&endDate=2026-05-19` | 死亡笔记日期范围 |
| `/n/andySOSOS?tab=victim` | 狙击榜单页面 |
| `/n/andySOSOS?tab=victim&view=sniper` | 狙击榜单页面 |
| `/n/andySOSOS?tab=victim&victim=FZY_DAPENSHEN` | 互动记录页面 |

**参数说明：**
- `tab`: 当前标签页 (`deathnote` 或 `victim`)
- `date`: 单选日期 (格式: `YYYY-MM-DD`)
- `startDate`: 日期范围开始日期
- `endDate`: 日期范围结束日期
- `victim`: 互动记录的目标玩家昵称
- `view`: 视图类型 (`sniper` 表示狙击榜单)

## 许可证

MIT
