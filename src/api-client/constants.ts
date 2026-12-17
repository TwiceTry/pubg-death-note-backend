// src/pubg/pubg.constants.ts

// ==========================================
// API 配置常量
// ==========================================

/**
 * 支持的区服（平台 shard）。
 *
 * ⚠️ 语义（2026-12-16 实测）：
 * - **玩家**查询按「族」生效：PC（steam/kakao）互相能查到；主机（psn/xbox）互相能查到；
 *   跨族查不到（404）。同一 PC 账号在 steam/kakao 下都能查到同一条记录，
 *   但对局只属于一个区服（另一边 matches 为空）。
 * - **比赛**是全局资源：同一个 matchId 用任意 shard 都能取，match 对象自带真实 shardId。
 * - **战队**按族生效（PC 战队用 steam/kakao 都能查，psn/xbox 404）。
 *
 * Stadia 已停服，不列入。
 */
export const PUBG_SHARDS = ['steam', 'kakao', 'psn', 'xbox'] as const;
export type PubgShard = (typeof PUBG_SHARDS)[number];

/** 配置缺失时的兜底区服 */
export const PUBG_DEFAULT_SHARD_FALLBACK: PubgShard = 'steam';

/**
 * PUBG API 批量查询限制：每次最多查询10个用户
 */
export const PUBG_API_MAX_BATCH_SIZE = 10;

/**
 * 默认 API 请求超时时间（毫秒）
 */
export const PUBG_API_DEFAULT_TIMEOUT = 30000;

/**
 * 默认 API 重试次数
 */
export const PUBG_API_DEFAULT_RETRY_COUNT = 3;

/**
 * 单个 API Token 最小请求间隔（毫秒）
 * PUBG API 限制每分钟最多10次请求，约6000ms间隔
 * 设置为7000ms以确保安全
 */
export const PUBG_API_MIN_REQUEST_INTERVAL = 7000;

// ==========================================
// 缓存配置常量
// ==========================================

/**
 * 用户信息缓存过期时间（毫秒）- 1天
 */
export const USER_CACHE_EXPIRY_MS = 24 * 60 * 60 * 1000;

/**
 * 赛季信息缓存过期时间（毫秒）- 30天
 */
export const SEASON_CACHE_EXPIRY_MS = 30 * 24 * 60 * 60 * 1000;

// ==========================================
// 验证规则常量
// ==========================================

/**
 * 用户ID前缀
 */
export const USER_ID_PREFIX = 'account.';

/**
 * 比赛ID最小长度
 */
export const MATCH_ID_MIN_LENGTH = 32;

/**
 * 用户昵称最小长度
 */
export const NICKNAME_MIN_LENGTH = 4;

/**
 * 用户昵称最大长度
 */
export const NICKNAME_MAX_LENGTH = 16;
