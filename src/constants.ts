export const DEATH_NOTE = {
  MAX_RETRY_COUNT: 2,
  HEARTBEAT_INTERVAL: 10,
  HEARTBEAT_TIMEOUT_MS: 5 * 60 * 1000,
  DEFAULT_PAGE: 1,
  DEFAULT_PAGE_SIZE: 10,
  MAX_PAGE_SIZE: 50,
  CACHE_TTL_SECONDS: 300,

  /**
   * 批处理：每处理 N 场就释放一次内存并暂停。
   *
   * 背景：增量 27 场连续处理后 RSS 从 158MB 涨到 2214MB（系统可用只剩 1.68GB），
   * 每场的遥测 JSON（约 30MB）与算法状态（238MB）会同时驻留，V8 要等堆涨到高水位才 GC。
   * 分批后每批结束主动清理 + GC，峰值被压到单批规模。
   */
  BATCH_SIZE: 10,
  /**
   * 批间暂停：给 V8 留 GC 时间，同时降低触发 PUBG API 每分钟 60 次限流的概率
   *（每场 2 个请求，10 场 = 20 个）。
   */
  BATCH_COOLDOWN_MS: 5000,
} as const;

export const PUBG_API = {
  BASE_URL: 'https://api.pubg.com',
  RATE_LIMIT_PER_MINUTE: 60,
  RATE_LIMIT_PER_SECOND: 10,
  TIMEOUT_MS: 30000,
} as const;

export const MATCH = {
  DEFAULT_CACHE_TTL_MS: 24 * 60 * 60 * 1000,
  TELEMETRY_CHUNK_SIZE: 100,
} as const;

export const TASK = {
  STALE_TIMEOUT_MS: 5 * 60 * 1000,
  CLEANUP_INTERVAL_MS: 60 * 1000,
  MAX_CONCURRENT_PER_USER: 1,
  MAX_CONCURRENT_GLOBAL: 3,
} as const;
