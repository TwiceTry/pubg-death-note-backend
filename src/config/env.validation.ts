// src/config/env.validation.ts
import * as Joi from 'joi';

/**
 * 环境变量校验。
 *
 * 2026-12-05 清理：删掉 7 个「只在这里声明、代码从没读过」的变量 ——
 * 留着比删掉更危险，改了没反应会以为生效了。`allowUnknown: true`，
 * 老的 .env 里留着它们也不会报错。
 *
 *   DATABASE_MAX_CONNECTIONS  better-sqlite3 是单连接，连接池概念已不存在
 *   QUEUE_CONCURRENCY         并发是 analysis-runner.service.ts 里的常量
 *   RATE_LIMIT_TTL / _MAX     没装 throttler；限流走 PUBG key 池（§4.2）
 *   CORS_ORIGINS              同域托管，没启用 CORS 中间件
 *   LOG_LEVEL                 logger 只打 level 标签，没有级别过滤
 *   CACHE_TTL                 缓存 TTL 是 constants.ts 里的常量（120s），不读 env
 *
 * 反过来，代码在读但之前没进 schema 的（裸读 process.env → 只靠 allowUnknown 放行）
 * 也补齐了：遥测 worker 四个、诊断开关两个、keyPool 的配额与最小间隔。
 * 注意 @nestjs/config 会把校验结果（含 Joi 默认值）**回写 process.env**，
 * 所以这里的默认值必须和代码里的兜底一致，否则等于偷偷改了行为。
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
  // 另两种写法（优先级低于编号 Key）：逗号分隔 / 单个兜底
  PUBG_API_KEYS: Joi.string().description('逗号分隔的多个 Key'),
  PUBG_API_KEY: Joi.string().description('单个 Key（兜底写法）'),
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
  // keyPool 的两道闸：配额（players 端点实测 10 次/分钟）+ 最小请求间隔
  PUBG_API_QUOTA_PER_MINUTE: Joi.number()
    .default(10)
    .description('每个 Key 每分钟配额，keyPool 按它算放行间隔'),
  PUBG_API_MIN_INTERVAL_MS: Joi.number()
    .default(1000)
    .description('两次请求之间的最小间隔 (ms)'),

  // 数据库 (虽然是 SQLite 文件，但 Prisma 也需要 URL 格式)
  DATABASE_URL: Joi.string().required(),

  // 日志配置
  LOG_DIR: Joi.string().default('./logs').description('日志文件存储目录'),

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
  ADMIN_TOKEN_FILE: Joi.string()
    .optional()
    .description(
      'Token 落盘路径。默认：容器 production → /app/data/.admin-token；其它 → <cwd>/.admin-token',
    ),

  // 遥测解析 worker（默认关闭，走主线程直读；管理端也能切）
  TELEMETRY_WORKERS: Joi.number()
    .default(0)
    .description('worker 并发度，0 = 关闭（默认）'),
  TELEMETRY_WORKER_TIMEOUT_MS: Joi.number()
    .default(120000)
    .description('单场解析超时 (ms)'),
  TELEMETRY_WORKER_MAX_OLD_MB: Joi.number()
    .default(256)
    .description('每个 worker 的堆上限 (MB)'),
  TELEMETRY_WORKER_MAX_YOUNG_MB: Joi.number()
    .default(32)
    .description('每个 worker 的新生代上限 (MB)'),

  // 诊断开关（平时别开）
  READ_PROFILE: Joi.string().allow('', '0', '1').optional().description('=1 时遥测解析返回分段耗时'),
  INGEST_PROFILE: Joi.string().allow('', '0', '1').optional().description('=1 时狙击入库打分段耗时'),

  /**
   * Prisma 查询计划缓存上限（单条 / 批量各一个 LRU）。
   *
   * `0` = 禁用缓存（用 CPU 换内存）。默认 200 与 `PrismaService` 里的兜底一致 ——
   * 注意 Joi 的默认值会**回写 process.env**，两边不一致等于偷偷改行为。
   * 500 场 A/B：0 → 173s / plan 驻留 0.06MB；200 → 142~147s / 1.23MB
   * （见 `docs/bun-benchmark.md §5.5`）。
   */
  PRISMA_QUERY_PLAN_CACHE_MAX_SIZE: Joi.number()
    .integer()
    .min(0)
    .default(200)
    .description('Prisma 查询计划缓存上限（0 = 禁用）'),

  // 对局数据配置
  GAME_DATA_DIR: Joi.string()
    .default('./game-data')
    .description('对局数据存储目录（包含对局详情和遥测数据）'),
});
