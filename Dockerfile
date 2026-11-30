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
# 这里必须装 devDependencies —— 编译要用 tsc / nest cli / prisma。
# 精简在最后一步：prune --omit=dev + 清 npm 缓存（同一层内完成，
# 否则缓存会留在层里，等于没删）。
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

# devDependencies 到这里就没用了。prune 与 clean 放在同一条 RUN，
# 分两条会把被删的文件留在上一层里，镜像不会变小。
RUN npm prune --omit=dev && npm cache clean --force

# ============================================================
# 3) 运行镜像
#
# 只保留跑起来需要的东西：生产依赖、编译产物、Prisma schema、前端静态文件。
# 不装 python3/make/g++（那是构建期才需要的）。
# ============================================================
FROM node:24-slim

WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends tzdata openssl \
 && rm -rf /var/lib/apt/lists/*

COPY --from=builder  /app/node_modules     ./node_modules
COPY --from=builder  /app/dist             ./dist
COPY --from=builder  /app/prisma           ./prisma
# 分享卡片封面要用的字体（assets/fonts/*.ttf）
COPY --from=builder  /app/assets           ./assets
# Prisma 7 的 migrate 子命令需要一个 config 文件来拿 datasource.url
# （schema 里已经没有 url 了），缺了它 CMD 里的 migrate deploy 会直接失败。
COPY --from=builder  /app/prisma.config.ts ./prisma.config.ts
COPY --from=frontend /app/public           ./public
# 客户端 H5 挂在 /m/（管理端是 / 的那份 index.html）
COPY --from=client   /app/public/n         ./public/n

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

CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main"]
