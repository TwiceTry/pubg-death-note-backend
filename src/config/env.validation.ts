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
  /**
   * 默认区服。仅用于「调用方没有指定 shard」的场景（存量数据、后台任务兜底）；
   * 玩家记录自己的区服后，一律以 `users.shard_id` 为准。
   */
  PUBG_DEFAULT_SHARD: Joi.string()
    .valid('steam', 'kakao', 'psn', 'xbox')
    .default('steam')
    .description('默认区服（未显式指定时使用）'),
  /** @deprecated 旧名，等价于 PUBG_DEFAULT_SHARD；保留一版并启动告警 */
  PUBG_API_REGION: Joi.string().optional(),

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
  READ_PROFILE: Joi.string()
    .allow('', '0', '1')
    .optional()
    .description('=1 时遥测解析返回分段耗时'),
  INGEST_PROFILE: Joi.string()
    .allow('', '0', '1')
    .optional()
    .description('=1 时狙击入库打分段耗时'),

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

  // PUBG API 超时 / 重试 / key 池限速（与 .env.example 和代码兜底保持一致）
  PUBG_API_TIMEOUT: Joi.number()
    .integer()
    .min(1000)
    .default(30000)
    .description('单次 PUBG API 请求超时（毫秒）'),
  PUBG_API_RETRY_COUNT: Joi.number()
    .integer()
    .min(0)
    .max(10)
    .default(3)
    .description('PUBG API 失败重试次数'),
  PUBG_TELEMETRY_TIMEOUT: Joi.number()
    .integer()
    .min(1000)
    .default(120000)
    .description('遥测文件下载超时（毫秒）'),
  PUBG_API_QUOTA_PER_MINUTE: Joi.number()
    .integer()
    .min(1)
    .default(10)
    .description('每个 API Key 每分钟配额'),
  PUBG_API_MIN_INTERVAL_MS: Joi.number()
    .integer()
    .min(0)
    .default(1000)
    .description('同一 Key 两次请求的最小间隔（毫秒）'),

  // 数据库 / 日志 / API 请求记录
  DATABASE_URL: Joi.string()
    .default('file:./dev.db')
    .description('SQLite 文件路径'),
  LOG_DIR: Joi.string().default('./logs').description('日志目录'),
  LOG_MAX_FILE_MB: Joi.number()
    .min(1)
    .default(10)
    .description('单日志文件轮转大小（MB）'),
  LOG_RETENTION_DAYS: Joi.number()
    .integer()
    .min(1)
    .default(14)
    .description('日志保留天数'),
  LOG_MAX_FILES_PER_CHANNEL: Joi.number()
    .integer()
    .min(5)
    .default(60)
    .description('每个日志频道最多保留文件数'),
  LOG_MAX_CHANNEL_MB: Joi.number()
    .min(1)
    .default(100)
    .description('每个日志频道最大总大小（MB）'),
  LOG_CLEANUP_INTERVAL_MINUTES: Joi.number()
    .min(1)
    .default(60)
    .description('日志清理间隔（分钟）'),
  API_REQUEST_RING_SIZE: Joi.number()
    .integer()
    .min(50)
    .default(500)
    .description('API 请求明细内存环形缓冲条数'),
  API_RESPONSE_MAX_CHARS: Joi.number()
    .integer()
    .min(200)
    .default(4000)
    .description('API 请求/返回值记录的最大字符数'),
  API_REQUEST_RETENTION_DAYS: Joi.number()
    .min(1)
    .default(7)
    .description('API 请求明细内存保留天数'),

  // 定时增量
  DAILY_INCREMENTAL_TIMEOUT_MIN: Joi.number()
    .integer()
    .min(1)
    .default(60)
    .description('单个玩家定时增量任务的最长等待（分钟）'),

  // 批量内存清理（batch-memory-cleanup.ts 直接读 process.env，范围与代码夹紧一致）
  PIPELINE_CLEANUP_EVERY: Joi.number()
    .integer()
    .min(1)
    .max(20)
    .default(5)
    .description('遥测批量清理间隔（场，1-20）'),
  HEAVY_TELEMETRY_EVENTS: Joi.number()
    .integer()
    .min(1)
    .default(60000)
    .description('重负载场次的遥测事件数阈值'),

  // 对局数据配置
  GAME_DATA_DIR: Joi.string()
    .default('./game-data')
    .description('对局数据存储目录（包含对局详情和遥测数据）'),
});
