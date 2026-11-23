interface CacheEntry<T> {
  data: T;
  expiresAt: number;
  /** 估算的字节数，用于容量控制 */
  size: number;
}

/**
 * 单机内存缓存。
 *
 * ## 为什么需要容量上限
 *
 * 原来只在 `get()` 时惰性删除过期项 —— 也就是说**一个 key 一旦没人再访问，
 * 它的过期数据就永远留在内存里**。而这里缓存的是死亡笔记的查询结果
 * （按天分组的全部对局，一条 1~4MB），实测打 12 个不同的日期区间就涨了 49MB，
 * 且再等 3 分钟也不会回落。
 *
 * 现在两道闸：
 *   ① 写入时先 sweep 过期项，仍超上限则按「最久未使用」淘汰
 *   ② 由 AppBootstrapService 每 60 秒调一次 sweep()，兜住「没人访问」的情况
 */
export class SimpleCache {
  private store = new Map<string, CacheEntry<unknown>>();

  /** 最近一次命中的时间，用于 LRU 淘汰 */
  private touched = new Map<string, number>();

  constructor(
    /**
     * 最多保留多少个 key。
     *
     * 实测单条死亡笔记缓存约 1.6MB，32 条就是 50MB —— 而实际同时活跃的
     * 查询组合（一个玩家 × 几种时间范围）很少超过 10 个。
     * 16 条能覆盖两三个玩家来回切，再多就是纯占内存。
     */
    private readonly maxEntries = 16,
    /** 总字节上限（粗估），超过就按 LRU 淘汰 */
    private readonly maxBytes = 32 * 1024 * 1024,
  ) {}

  async get<T>(key: string): Promise<T | null> {
    const entry = this.store.get(key) as CacheEntry<T> | undefined;
    if (!entry) {
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.touched.delete(key);
      return null;
    }
    this.touched.set(key, Date.now());
    return entry.data;
  }

  async set<T>(key: string, data: T, ttlSeconds: number): Promise<void> {
    // 先清过期，避免「已经该走的还占着额度」
    this.sweep();

    const size = estimateSize(data);

    // 超上限就按 LRU 淘汰到放得下为止
    while (
      this.store.size > 0 &&
      (this.store.size >= this.maxEntries ||
        this.totalBytes() + size > this.maxBytes)
    ) {
      const victim = this.lruKey();
      if (!victim) break;
      this.store.delete(victim);
      this.touched.delete(victim);
    }

    this.store.set(key, {
      data,
      expiresAt: Date.now() + ttlSeconds * 1000,
      size,
    });
    this.touched.set(key, Date.now());
  }

  async invalidate(key: string): Promise<void> {
    this.store.delete(key);
    this.touched.delete(key);
  }

  async invalidatePattern(pattern: string): Promise<void> {
    for (const key of this.store.keys()) {
      if (key.includes(pattern)) {
        this.store.delete(key);
        this.touched.delete(key);
      }
    }
  }

  clear(): void {
    this.store.clear();
    this.touched.clear();
  }

  /**
   * 清理所有过期项，返回删除的条数。
   * 由定时器调用 —— 不能只靠 get() 惰性删除，那要求 key 还被访问。
   */
  sweep(): number {
    const now = Date.now();
    let removed = 0;
    for (const [key, entry] of this.store) {
      if (now > entry.expiresAt) {
        this.store.delete(key);
        this.touched.delete(key);
        removed++;
      }
    }
    return removed;
  }

  /**
   * 按 key 前缀失效，返回删除条数。
   *
   * 用于「数据变更后立刻让相关缓存失效」——比等 TTL 过期更及时。
   * 死亡笔记的 key 形如 `deathnote:<nickname>:<查询类型>`，
   * 一次增量更新可能影响所有玩家、所有日期组合，所以统一清前缀，
   * 而不是按 nickname 精确清（成本一样，覆盖面更稳）。
   */
  invalidatePrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        this.touched.delete(key);
        removed++;
      }
    }
    return removed;
  }

  /** 供诊断接口读取 */
  stats(): {
    entries: number;
    bytes: number;
    maxEntries: number;
    maxBytes: number;
  } {
    return {
      entries: this.store.size,
      bytes: this.totalBytes(),
      maxEntries: this.maxEntries,
      maxBytes: this.maxBytes,
    };
  }

  private totalBytes(): number {
    let n = 0;
    for (const e of this.store.values()) n += e.size;
    return n;
  }

  private lruKey(): string | null {
    let best: string | null = null;
    let oldest = Infinity;
    for (const [key, at] of this.touched) {
      if (at < oldest) {
        oldest = at;
        best = key;
      }
    }
    return best;
  }
}

/**
 * 粗估一个缓存对象占多少内存。
 *
 * 不用 JSON.stringify().length —— 那会先把整个对象序列化一遍（4MB 的对象
 * 每写一次缓存就多跑一次序列化，得不偿失）。这里按字段递归累加，
 * 只求量级正确，用来做容量判断。
 */
export function estimateSize(value: unknown, depth = 0): number {
  if (value === null || value === undefined) return 8;
  if (depth > 6) return 64;
  switch (typeof value) {
    case 'string':
      return 16 + value.length * 2;
    case 'number':
    case 'boolean':
    case 'bigint':
      return 8;
    case 'function':
      return 64;
    case 'object': {
      if (Array.isArray(value)) {
        // 空数组在死亡笔记的每场比赛里都有两个（killDetails / deathDetails），
        // 3450 场就是 6900 个空数组，按 32 字节计
        if (value.length === 0) return 32;
        let sum = 32;
        // 大数组只抽样前 20 个估算，再按比例放大
        const sample = Math.min(value.length, 20);
        for (let i = 0; i < sample; i++)
          sum += estimateSize(value[i], depth + 1);
        return Math.round((sum / sample) * value.length);
      }
      let sum = 32;
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        sum += 16 + k.length * 2 + estimateSize(v, depth + 1);
      }
      return sum;
    }
    default:
      return 16;
  }
}

export const cache = new SimpleCache();
