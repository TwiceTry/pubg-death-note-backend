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

COPY --from=builder  /app/node_modules ./node_modules
COPY --from=builder  /app/dist        ./dist
COPY --from=builder  /app/prisma      ./prisma
COPY --from=frontend /app/public      ./public

ENV TZ=Asia/Shanghai
ENV NODE_ENV=production
ENV PORT=3000

# 宿主机挂载：数据库、日志、遥测数据
VOLUME ["/app/data", "/app/logs", "/app/game-data"]

EXPOSE 3000

CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main"]
