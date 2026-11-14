FROM node:24-slim AS builder

WORKDIR /app

# 跳过 Chromium 下载：puppeteer 只是本地调试用，服务端不需要
ENV PUPPETEER_SKIP_DOWNLOAD=1

COPY package*.json ./
COPY prisma ./prisma/

RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*

RUN npm install

COPY . .

RUN npx prisma generate
RUN npm run build

RUN npm prune --production

RUN cd frontend && npm install && npm run build && cd ..

# ============================================================

FROM node:24-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends tzdata openssl && rm -rf /var/lib/apt/lists/*

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/public ./public

ENV TZ=Asia/Shanghai
ENV NODE_ENV=production
ENV PORT=3000

VOLUME ["/app/data", "/app/logs", "/app/game-data"]

EXPOSE 3000

CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main"]
