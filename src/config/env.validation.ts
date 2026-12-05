// src/config/env.validation.ts
import * as Joi from 'joi';

/**
 * 环境变量校验。
 *
 * 2026-12-05 清理：删掉 6 个「只在这里声明、代码从没读过」的变量 ——
 * 留着比删掉更危险，改了没反应会以为生效了。`allowUnknown: true`，
 * 老的 .env 里留着它们也不会报错。
 *
 *   DATABASE_MAX_CONNECTIONS  better-sqlite3 是单连接，连接池概念已不存在
 *   QUEUE_CONCURRENCY         并发是 analysis-runner.service.ts 里的常量
 *   RATE_LIMIT_TTL / _MAX     没装 throttler；限流走 PUBG key 池（§4.2）
 *   CORS_ORIGINS              同域托管，没启用 CORS 中间件
 *   LOG_LEVEL                 logger 只打 level 标签，没有级别过滤
 *
 * 分工：可调项一律放 `.env`（唯一起值来源）；compose 的 environment 只放
 * 容器身份（NODE_ENV / TZ / DATABASE_URL / LOG_DIR / GAME_DATA_DIR）。
 */
export const envSchema = Joi.object({
  // 基础环境
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),
  PORT: Joi.number().default(3000),
  TZ: Joi.string().default('Asia/Shanghai').description('时区设置'),

  // PUBG 官方 API 配置
  PUBG_API_KEY_1: Joi.string().description('PUBG 开发者平台 API Key 1 (多个)'),
  PUBG_API_KEY_2: Joi.string().description('PUBG 开发者平台 API Key 2 (多个)'),
  PUBG_API_KEY_3: Joi.string().description('PUBG 开发者平台 API Key 3 (多个)'),
  PUBG_API_REGION: Joi.string()
    .default('steam')
    .description('PUBG API 区域 (steam, kakao, etc.)'),
  PUBG_API_TIMEOUT: Joi.number()
    .default(30000)
    .description('PUBG API 请求超时时间 (ms)'),
  PUBG_API_RETRY_COUNT: Joi.number()
    .default(3)
    .description('PUBG API 请求失败重试次数'),
  PUBG_TELEMETRY_TIMEOUT: Joi.number()
    .default(120000)
    .description('遥测文件下载超时时间 (ms)，走 CDN，给得比 API 宽'),

  // 数据库 (虽然是 SQLite 文件，但 Prisma 也需要 URL 格式)
  DATABASE_URL: Joi.string().required(),

  // 日志配置
  LOG_DIR: Joi.string().default('./logs').description('日志文件存储目录'),

  // 缓存配置
  CACHE_TTL: Joi.number().default(3600).description('缓存过期时间 (秒)'),

  // HTTP 响应压缩（main.ts 里读的是原始字符串，所以别加 .convert 之类）
  ENABLE_COMPRESSION: Joi.string()
    .valid('true', 'false')
    .default('true')
    .description('是否启用 gzip 压缩'),
  COMPRESSION_LEVEL: Joi.number()
    .min(1)
    .max(9)
    .default(6)
    .description('压缩级别 1-9，6 是 gzip 默认折中值'),

  // 管理端鉴权
  ADMIN_API_TOKEN: Joi.string()
    .optional()
    .description('管理端 API 鉴权 Token（未配置时自动生成随机 Token）'),

  // 对局数据配置
  GAME_DATA_DIR: Joi.string()
    .default('./game-data')
    .description('对局数据存储目录（包含对局详情和遥测数据）'),
});
