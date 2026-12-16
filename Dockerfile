# ============================================================
# 镜像结构总览（单镜像：一个容器跑起来就是「先迁移、再起服务」）
#
#   frontend  管理端 SPA          → /app/public
#   client    客户端 H5（uni-app）→ /app/public/n
#   builder   后端依赖安装 + prisma generate（装 devDependencies；Bun）
#   prod-deps 运行期依赖（只有 dependencies，删掉运行期到不了的包；Bun）
#   runtime   最终镜像 = prod-deps + src/tsconfig + public + 迁移引擎  ← 默认/唯一目标
#             运行时为 Bun 1.4.5，直接执行 src/main.ts（不构建 dist）；
#             Node 24 只保留给前端两个 stage（vite / uni-app 工具链）
#
# 构建：docker build -t app .
# ============================================================

# ============================================================
# 1) 前端构建
#
# 单独一个 stage：前端 138M 依赖不进入后端构建层，
# 改后端代码时这一步的缓存依然有效。
# 产物输出到 /app/public（vite outDir = resolve(__dirname, '../public')）
# ============================================================
FROM node:24-slim AS frontend

WORKDIR /app/frontend

COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY frontend/ ./
RUN npm run build

# ============================================================
# 1b) 客户端构建（uni-app → H5）
#
# 客户端是 uni-app 一套代码（H5 + 小程序），H5 产物落到 public/n（入口就是 /n/）。
# 它需要 client-core（平台无关层）—— 通过 vite alias 引用，不进 node_modules。
# 产物路径由 package.json 的 `build:h5:server` 指定（UNI_OUTPUT_DIR=../public/n）。
# ============================================================
FROM node:24-slim AS client

WORKDIR /app/client-uni

COPY client-uni/package.json client-uni/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY client-core /app/client-core
COPY client-uni ./
RUN npm run build:h5:server

# ============================================================
# 2) 后端依赖 / Prisma client 生成
#
# 必须装 devDependencies —— prisma generate 需要 prisma CLI。
# 运行阶段由 Bun 直接执行 src/main.ts（原生转译 TS + emitDecoratorMetadata），
# 不再执行 `nest build`，运行镜像也不需要 dist。
# 这里**不再 prune**：运行镜像的 node_modules 由 2b) 单独安装。
# （prune 删不掉 prisma CLI，见 2b) 的说明）
# ============================================================
FROM docker.io/oven/bun:1.4.5-slim AS builder

WORKDIR /app

# puppeteer 只在本地调试用，跳过 Chromium 下载（几十 MB）
ENV PUPPETEER_SKIP_DOWNLOAD=1

# better-sqlite3 需要原生编译工具链
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# 先只拷依赖清单，让 bun install 的缓存不受源码改动影响。
# 后端包管理器是 Bun（bun.lock 为权威）；前端两个 stage 仍走 npm（Node 工具链）。
COPY package.json bun.lock ./
COPY prisma ./prisma/
RUN bun install --frozen-lockfile

COPY . .

RUN bunx prisma generate

# ============================================================
# 2b) 运行期依赖
#
# 为什么光靠 `bun install --production` 不够：
#   @prisma/client@7 对 prisma CLI 声明了 optional peerDependencies，
#   而 prisma 又在 devDependencies 里 —— npm 认为 prisma「从生产包可达」，
#   于是 `bun install --production` 也会把它当生产依赖装进来（peer 边）。
#   2026-12 实测：干净 prod-only 安装 274 个包 / 410MB，prisma / studio-core /
#   typescript 一个不少。
#   实测多带 119 个包 / 约 220~243MB：@prisma/studio-core 42M、prisma CLI 40M、
#   effect 26M、@prisma/engines 24M、@electric-sql/pglite 22M、typescript 22.5M、
#   @prisma/dev 18M…  全是 `prisma studio` / `prisma dev` 才用得上的。
#   ⇒ 用 tools/prune-prod-deps.mjs 遍历**已安装目录树**（不依赖锁文件），
#     从 dependencies + optionalDependencies 边重算运行期可达集并删掉其余。
#     2026-12 Bun 布局实测：删 131 个包 / 243.2MB，node_modules 127.5MB。
#
# 代价：镜像里没有 prisma CLI。迁移因此不走 CLI，而是由 tools/migrate-deploy.mjs
# 直接驱动 schema-engine 二进制 —— 仍然在容器启动时跑，单镜像不变。
# ============================================================
FROM docker.io/oven/bun:1.4.5-slim AS prod-deps

WORKDIR /app

ENV PUPPETEER_SKIP_DOWNLOAD=1

# better-sqlite3 要在这层编译好（工具链留在本 stage，不进运行镜像）
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock ./
COPY prisma ./prisma/
COPY tools/prune-prod-deps.mjs ./tools/
# --ignore-scripts：root 的 postinstall 是 `prisma generate`，而这一层没有 prisma CLI
# （devDependencies 不装）。client 生成物由 builder 生成后拷过来，见下方 COPY .prisma。
RUN bun install --frozen-lockfile --production --ignore-scripts \
 && bun tools/prune-prod-deps.mjs --apply

# `prisma generate` 的产物（prisma-client-js → node_modules/.prisma/client）
# 由 builder 生成后拷过来。里面自带 sqlite 的 wasm 查询编译器，约 9MB。
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma

# @prisma/client/runtime 里还留着 6 种数据库的 wasm 查询编译器（65MB，
# 每个还有 .js/.mjs 两份）。生成的 client 用的是 .prisma/client 下自己那份，
# runtime 目录里这些没有任何文件引用（grep 不到）→ 删掉，只保留真运行时代码。
# ⚠️ 升级 Prisma 大版本时这行要复查（文件名可能变）。
RUN rm -f node_modules/@prisma/client/runtime/query_compiler_* \
 && test -f node_modules/.prisma/client/query_compiler_fast_bg.wasm-base64.js

# ============================================================
# 3) 运行镜像（单镜像：启动时自动跑迁移）
#
# 只保留跑起来需要的东西：生产依赖、TS 源码与 tsconfig、迁移引擎、前端静态文件。
# 不装 python3/make/g++（构建期才需要），也不装 prisma CLI —— 迁移改用
# tools/migrate-deploy.mjs 直接驱动 schema-engine 二进制（运行镜像里那 23MB 的
# schema-engine-*）。仍然是启动时自动迁移，单镜像单容器不变。
#
# 运行时用官方 Bun 1.4.5 slim 镜像（Debian 13 / glibc 2.41）：
#   prod-deps 现在也用同一个镜像，better-sqlite3 原生模块与运行环境 ABI/glibc
#   完全一致（不再依赖「Debian 12 编译、Debian 13 加载」的向后兼容）。
#   安装 ca-certificates 供 PUBG API HTTPS 使用，openssl 供 schema-engine 使用。
# ============================================================
FROM docker.io/oven/bun:1.4.5-slim AS runtime

WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tzdata openssl \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /app/data /app/logs /app/game-data

COPY --from=prod-deps /app/node_modules ./node_modules
# 直接运行 TS 源码：src + tsconfig（Nest 依赖注入需要 emitDecoratorMetadata）；
# 不构建 dist，运行镜像里也没有 dist。
COPY --from=builder   /app/src          ./src
COPY --from=builder   /app/tsconfig.json ./tsconfig.json
# Bun 依据最近的 package.json 判断模块类型/包范围；体积很小，一并复制
COPY --from=builder   /app/package.json ./package.json
# 运行期不读 prisma/（client 是生成好的）；留着 schema + migrations 只有 400KB，
# 便于进容器排障时对齐版本。
COPY --from=builder   /app/prisma      ./prisma
# 迁移引擎：`prisma migrate deploy` 真正干活的就是这个 23MB 的 schema-engine 二进制
# （CLI 只负责把迁移目录读成结构体、走 stdio JSON-RPC 发给它）。
# 只要这一个文件，不要 @prisma/engines 整包的 dist/scripts。
COPY --from=builder   /app/node_modules/@prisma/engines/schema-engine-* ./engines/
# 迁移脚本：启动时先跑 migrate-deploy；老库上线前跑一次 baseline-migrations
COPY --from=builder   /app/tools/migrate-deploy.mjs   ./tools/
COPY --from=builder   /app/tools/baseline-migrations.mjs ./tools/
COPY --from=builder   /app/tools/lib       ./tools/lib

# 启动脚本：先 bun tools/migrate-deploy.mjs 迁移，再 exec bun src/main.ts
COPY docker/entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh
COPY --from=frontend  /app/public      ./public
# 客户端 H5 挂在 /n/（管理端是 / 的那份 index.html）
COPY --from=client    /app/public/n    ./public/n

ENV TZ=Asia/Shanghai
ENV NODE_ENV=production
ENV PORT=3000

# glibc 的内存归还策略（**只作用于 glibc 原生分配**，例如 better-sqlite3/SQLite
# 等原生库；Bun/JSC 堆由 JSC/mimalloc 管理，不受这三个变量控制）。
#
# Node 时代实测：容器 cgroup 按 RSS 记账，跑完一次重解析后 heapUsed 27MB、RSS 810MB，
# 中间是 glibc malloc arena 缓存的空闲块不自动归还。以下三个变量对原生分配仍有帮助：
#
#   ARENA_MAX=2            多线程各自 arena 是碎片主因，限到 2
#   MMAP_THRESHOLD=131072  128KB 以上一律走 mmap（默认会动态抬高阈值，
#                          导致 30MB 的 buffer 反而走 brk、free 后不归还）
#   TRIM_THRESHOLD=131072  堆顶空闲超 128KB 就收缩
#
# Node 实测（单场重解析后）：峰值 1349MB → 90 秒后回落到 428MB（归还 72%）。
# Bun 下的内存上限请交给容器 cgroup（compose mem_limit），不再有 V8 堆参数。
ENV MALLOC_ARENA_MAX=2 \
    MALLOC_MMAP_THRESHOLD_=131072 \
    MALLOC_TRIM_THRESHOLD_=131072

# 宿主机挂载：数据库、日志、遥测数据
VOLUME ["/app/data", "/app/logs", "/app/game-data"]

EXPOSE 3000

# 把各目录体积打进构建日志，方便盯住镜像膨胀（不写文件，层是空的）
RUN du -sh node_modules src prisma public engines

# 启动 = 先迁移、再起服务，和以前一模一样（单镜像、单容器、零额外步骤）。
# 迁移走 tools/migrate-deploy.mjs（驱动 schema-engine），失败就短路、容器起不来 ——
# 不会带着半旧表结构跑。细节见 ./docker-entrypoint.sh。
#
# 运行时内存 / GC 说明（Bun 1.4.5）：
#   - GC 由内建 Bun.gc(true) 完成（见 src/common/runtime.util.ts），不需要 --expose-gc；
#   - Bun/JSC 没有 --max-old-space-size，原 NODE_HEAP_MB / NODE_EXPOSE_GC 已移除，
#     启动脚本检测到旧变量会打印警告并忽略；
#   - 容器内存上限交给 cgroup（compose mem_limit），排查看 GET /pubg/api/memory：
#     Bun 下 node.heapSizeLimitMB / totalAvailableMB 为 null，以 rss / cgroup.anonMB 为准。
#
# 显式覆盖基础镜像的 ENTRYPOINT，避免 ./docker-entrypoint.sh 被 Bun 镜像默认入口包一层。
ENTRYPOINT ["./docker-entrypoint.sh"]
