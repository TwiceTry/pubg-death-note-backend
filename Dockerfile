# ============================================================
# 镜像结构总览（单镜像：一个容器跑起来就是「先迁移、再起服务」）
#
#   frontend  管理端 SPA          → /app/public
#   client    客户端 H5（uni-app）→ /app/public/n
#   builder   后端编译 + prisma generate（装 devDependencies）
#   prod-deps 运行期依赖（只有 dependencies，去掉运行期到不了的包）
#   runtime   最终镜像 = prod-deps + dist + public + 迁移引擎  ← 默认/唯一目标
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
# 2) 后端构建
#
# 必须装 devDependencies —— 编译要用 tsc / nest cli / prisma。
# 这里**不再 prune**：运行镜像的 node_modules 由 2b) 单独安装。
# （prune 删不掉 prisma CLI，见 2b) 的说明）
# ============================================================
FROM node:24-slim AS builder

WORKDIR /app

# puppeteer 只在本地调试用，跳过 Chromium 下载（几十 MB）
ENV PUPPETEER_SKIP_DOWNLOAD=1

# better-sqlite3 需要原生编译工具链
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

# 先只拷依赖清单，让 npm ci 的缓存不受源码改动影响
COPY package.json package-lock.json ./
COPY prisma ./prisma/
RUN npm ci --no-audit --no-fund

COPY . .

# nest build 的 assets 配置会复制 ../public，这里先占位。
# 真正的静态文件由上面的 frontend stage 产出，在运行镜像里单独 COPY。
RUN mkdir -p public

RUN npx prisma generate
RUN npm run build

# ============================================================
# 2b) 运行期依赖
#
# 为什么光靠 `npm prune --omit=dev` / `npm ci --omit=dev` 不够：
#   @prisma/client@7 对 prisma CLI 声明了 optional peerDependencies，
#   而 prisma 又在 devDependencies 里 —— npm 认为 prisma「从生产包可达」，
#   package-lock 里被打成 dev=false，prune 一律保留（`npm ci --omit=peer`
#   也拦不住，ci 是照 lock 装的 —— 2026-12-05 实测：容器里 node_modules 仍是
#   360MB，prisma / studio-core / typescript 一个不少）。
#   实测多带 131 个包 / 279MB：@prisma/studio-core 42M、prisma CLI 40M、
#   effect 26M、@prisma/engines 24M、@electric-sql/pglite 22M、typescript 22M、
#   @prisma/dev 18M…  全是 `prisma studio` / `prisma dev` 才用得上的。
#   ⇒ 用 tools/prune-prod-deps.mjs 按 lock 的 dependencies 边重算可达集，
#     删掉其余（本机实测：留下 177 个包，删掉 443MB）。
#
# 代价：镜像里没有 prisma CLI。迁移因此不走 CLI，而是由 tools/migrate-deploy.mjs
# 直接驱动 schema-engine 二进制 —— 仍然在容器启动时跑，单镜像不变。
# ============================================================
FROM node:24-slim AS prod-deps

WORKDIR /app

ENV PUPPETEER_SKIP_DOWNLOAD=1

# better-sqlite3 要在这层编译好（工具链留在本 stage，不进运行镜像）
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
COPY prisma ./prisma/
COPY tools/prune-prod-deps.mjs ./tools/
RUN npm ci --omit=dev --no-audit --no-fund \
 && node tools/prune-prod-deps.mjs --apply \
 && npm cache clean --force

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
# 只保留跑起来需要的东西：生产依赖、编译产物、前端静态文件。
# 不装 python3/make/g++（构建期才需要），也不装 prisma CLI —— 迁移改用
# tools/migrate-deploy.mjs 直接驱动 schema-engine 二进制（运行镜像里那 23MB 的
# schema-engine-*）。仍然是启动时自动迁移，单镜像单容器不变。
# ============================================================
FROM node:24-slim AS runtime

WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends tzdata openssl \
 && rm -rf /var/lib/apt/lists/*

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder   /app/dist        ./dist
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

# 启动脚本：把 node 参数收进环境变量（NODE_HEAP_MB / NODE_EXPOSE_GC），改配置不用重建镜像
COPY docker/entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x ./docker-entrypoint.sh
COPY --from=frontend  /app/public      ./public
# 客户端 H5 挂在 /n/（管理端是 / 的那份 index.html）
COPY --from=client    /app/public/n    ./public/n

ENV TZ=Asia/Shanghai
ENV NODE_ENV=production
ENV PORT=3000

# glibc 的内存归还策略。
#
# 容器里 cgroup 按 **RSS** 记账，而 process.memoryUsage() 里的 heapUsed
# 只统计 JS 对象 —— 实测跑完一次重解析后 heapUsed 27MB、RSS 810MB，
# 中间那 780MB 是 glibc malloc arena 缓存下来的空闲块，不会被自动归还。
# 不管的话，容器内存限制会被这些「已释放但没还给系统」的页吃满。
#
#   ARENA_MAX=2            多线程各自 arena 是碎片主因，限到 2
#   MMAP_THRESHOLD=131072  128KB 以上一律走 mmap（默认会动态抬高阈值，
#                          导致 30MB 的 buffer 反而走 brk、free 后不归还）
#   TRIM_THRESHOLD=131072  堆顶空闲超 128KB 就收缩
#
# 实测（单场重解析后）：峰值 1349MB → 90 秒后回落到 428MB（归还 72%）。
ENV MALLOC_ARENA_MAX=2 \
    MALLOC_MMAP_THRESHOLD_=131072 \
    MALLOC_TRIM_THRESHOLD_=131072

# 宿主机挂载：数据库、日志、遥测数据
VOLUME ["/app/data", "/app/logs", "/app/game-data"]

EXPOSE 3000

# 把各目录体积打进构建日志，方便盯住镜像膨胀（不写文件，层是空的）
RUN du -sh node_modules dist prisma public engines

# 启动 = 先迁移、再起服务，和以前一模一样（单镜像、单容器、零额外步骤）。
# 迁移走 tools/migrate-deploy.mjs（驱动 schema-engine），失败就短路、容器起不来 ——
# 不会带着半旧表结构跑。细节见 ./docker-entrypoint.sh。
#
# ⚠️ 两个 node 参数不是可有可无的，但**值要按机器调**，所以做成环境变量：
#
#   --expose-gc          代码里每 20 场会调 global.gc()（见 pipeline.service.ts，
#                        释放 detector 后强制回收）。**不带这个参数时 `global.gc`
#                        不存在，那次调用会静默跳过** —— 日志照样打印「GC 后」，
#                        但其实从来没 GC 过。开关：NODE_EXPOSE_GC（默认 1）
#   --max-old-space-size 不给上限时 V8 按「机器内存」推断老生代上限 —— 容器里读到的
#                        往往是宿主机总量（32G/64G），于是垃圾攒到 GB 级才回收，
#                        `docker stats` 就显示 2GB+。实测 120 场 heapUsed 峰值 133MB、
#                        RSS 峰值 560MB，1536 足够且封死无限增长。
#                        大小：NODE_HEAP_MB（默认 1536）
ENV NODE_HEAP_MB=1536 \
    NODE_EXPOSE_GC=1

CMD ["./docker-entrypoint.sh"]
