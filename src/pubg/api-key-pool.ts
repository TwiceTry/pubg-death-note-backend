/**
 * PUBG API Key 池。
 *
 * 替代原来的「纯轮询 + 每个 key 一个限流器」：
 *
 * 原实现的问题
 *   ① 429 之后还在用同一个 key（tokenConfig 是闭包变量），
 *      睡 60 秒期间其余 key 全程空转 —— 多 key 等于没用
 *   ② 只用 minTime(7s) 近似配额（8.5 次/分钟），而 PUBG 是 10 次/分钟/key，
 *      突发请求会撞线，限额调整还得改代码
 *   ③ 401/403 的坏 key 一直参与轮询，每次白耗 3 次重试
 *
 * 现在按「剩余配额 + 冷却」调度：
 *   - 每个 key 记最近 60 秒的请求时间戳（滑窗），配额从配置读
 *   - 429 → 打冷却标记，优先用其他 key
 *   - 401/403 → 永久禁用（直到重启）
 *   - 全部不可用时给出「还要等多久」，由调用方决定等还是放弃
 */

const WINDOW_MS = 60_000;

export interface ApiKeyStats {
  /** 累计选择次数 */
  total: number;
  ok: number;
  fail: number;
  /** 429 次数 */
  limited: number;
  /** 401/403 次数 */
  authFail: number;
  lastUsedAt: number | null;
  lastError: string | null;
}

export interface ApiKeySnapshot {
  index: number;
  /** 稳定标识（env:N / db:N）。前端停用、删除时用它，不用 index */
  keyId?: string;
  /** 来源：环境变量 or 管理端添加 */
  source?: 'env' | 'manual';
  /** 管理端填的备注 */
  label?: string | null;
  /** 脱敏后的 token（前 8 位 + ...） */
  masked: string;
  disabled: boolean;
  disabledReason: string | null;
  /** 剩余冷却毫秒，0 表示可用 */
  cooldownMs: number;
  /** 本分钟已用次数 */
  usedInWindow: number;
  /** 本分钟配额 */
  quotaPerMinute: number;
  /** 本分钟剩余次数 */
  remaining: number;
  stats: ApiKeyStats;
}

interface KeyState {
  token: string;
  masked: string;
  disabled: boolean;
  disabledReason: string | null;
  cooldownUntil: number;
  /** 最近 60 秒的请求时间戳（升序） */
  window: number[];
  stats: ApiKeyStats;
  /** 稳定标识：env:N 或 db:N */
  keyId?: string;
  /** 来源：环境变量 or 管理端添加 */
  source?: 'env' | 'manual';
  label?: string | null;
}

export interface ApiKeyLease {
  index: number;
  token: string;
  masked: string;
}

export class ApiKeyPool {
  private keys: KeyState[] = [];

  constructor(
    tokens: string[],
    /** 每个 key 每分钟允许的请求数 */
    private readonly quotaPerMinute = 10,
  ) {
    this.keys = tokens.map((token, i) =>
      this.buildKey(`env:${i}`, token, 'env', null),
    );
  }

  /**
   * 构造一个 key 的内部状态。
   *
   * `keyId` 是**稳定标识**，不用数组下标 —— 删掉中间一个 key 时，
   * 后面所有的 index 都会变，前端拿旧 index 去停用会改错人。
   *   env 来的：env:0 / env:1 …（按环境变量顺序）
   *   手加的：db:12（数据库主键）
   */
  private buildKey(
    keyId: string,
    token: string,
    source: 'env' | 'manual',
    label: string | null,
  ): KeyState {
    return {
      keyId,
      token,
      masked: token.length > 8 ? `${token.slice(0, 8)}...` : '***',
      source,
      label,
      disabled: false,
      disabledReason: null,
      cooldownUntil: 0,
      window: [],
      stats: {
        total: 0,
        ok: 0,
        fail: 0,
        limited: 0,
        authFail: 0,
        lastUsedAt: null,
        lastError: null,
      },
    };
  }

  /**
   * 运行时追加一个 key（管理端「添加 API Key」走这里）。
   *
   * 已经存在同一个 token 时返回 false，避免重复计数导致配额翻倍。
   */
  addKey(keyId: string, token: string, label: string | null = null): boolean {
    if (this.keys.some((k) => k.token === token)) return false;
    this.keys.push(this.buildKey(keyId, token, 'manual', label));
    return true;
  }

  /**
   * 按 keyId 启用/停用。
   *
   * 停用而不是删除：保留统计信息（total/ok/fail）便于事后判断
   * 「这个 key 是不是被封了」。真正删除走 removeKey。
   */
  setEnabled(keyId: string, enabled: boolean): boolean {
    const k = this.keys.find((x) => (x as any).keyId === keyId);
    if (!k) return false;
    k.disabled = !enabled;
    k.disabledReason = enabled ? null : 'disabled by admin';
    return true;
  }

  /** 按 keyId 移除（仅手动添加的允许移除，env 的由部署配置决定） */
  removeKey(keyId: string): boolean {
    const i = this.keys.findIndex((x) => (x as any).keyId === keyId);
    if (i < 0) return false;
    if ((this.keys[i] as any).source === 'env') return false;
    this.keys.splice(i, 1);
    return true;
  }

  get size(): number {
    return this.keys.length;
  }

  /** 可用（未禁用且未冷却且有余量）的 key 数量 */
  availableCount(): number {
    const now = Date.now();
    let n = 0;
    for (const k of this.keys) {
      if (k.disabled || k.cooldownUntil > now) continue;
      this.prune(k, now);
      if (k.window.length < this.quotaPerMinute) n++;
    }
    return n;
  }

  /**
   * 取一个 key。
   *
   * 选法：剩余配额多的优先；配额相同则挑「窗口内最早用过」的，
   * 这样多个 key 的消耗会自然摊平，不会总压在第一个上。
   *
   * 返回 null 表示当前全部不可用，调用方应参考 waitMs() 决定等待策略。
   */
  acquire(): ApiKeyLease | null {
    const now = Date.now();
    let best = -1;
    let bestRemaining = 0;
    let bestOldest = Number.POSITIVE_INFINITY;

    for (let i = 0; i < this.keys.length; i++) {
      const k = this.keys[i];
      if (k.disabled) continue;
      if (k.cooldownUntil > now) continue;
      this.prune(k, now);
      const remaining = this.quotaPerMinute - k.window.length;
      if (remaining <= 0) continue;

      const oldest = k.window.length ? k.window[0] : 0;
      if (
        remaining > bestRemaining ||
        (remaining === bestRemaining && oldest < bestOldest)
      ) {
        best = i;
        bestRemaining = remaining;
        bestOldest = oldest;
      }
    }

    if (best === -1) return null;

    const k = this.keys[best];
    k.window.push(now);
    k.stats.total += 1;
    k.stats.lastUsedAt = now;
    return { index: best, token: k.token, masked: k.masked };
  }

  /**
   * 全部不可用时需要等多久（毫秒）。
   * 返回 0 表示现在就有可用的。
   */
  waitMs(): number {
    const now = Date.now();
    let minWait = Number.POSITIVE_INFINITY;

    for (const k of this.keys) {
      if (k.disabled) continue;
      this.prune(k, now);

      if (k.cooldownUntil > now) {
        minWait = Math.min(minWait, k.cooldownUntil - now);
        continue;
      }
      if (k.window.length >= this.quotaPerMinute) {
        // 等窗口里最早那条滑出去
        minWait = Math.min(minWait, k.window[0] + WINDOW_MS - now + 50);
        continue;
      }
      return 0;
    }

    // 全被禁用时没有「等」的意义，按一分钟兜底，避免死循环
    return Number.isFinite(minWait) ? Math.max(minWait, 100) : WINDOW_MS;
  }

  reportOk(index: number): void {
    const k = this.keys[index];
    if (k) k.stats.ok += 1;
  }

  reportFail(index: number, error: string): void {
    const k = this.keys[index];
    if (!k) return;
    k.stats.fail += 1;
    k.stats.lastError = error;
  }

  /** 429：按 Retry-After 打冷却，没给就保守一分钟 */
  reportRateLimited(index: number, retryAfterSec?: number): void {
    const k = this.keys[index];
    if (!k) return;
    const sec =
      Number.isFinite(retryAfterSec) && (retryAfterSec as number) > 0
        ? (retryAfterSec as number)
        : 60;
    k.cooldownUntil = Date.now() + sec * 1000;
    k.stats.limited += 1;
    k.stats.lastError = `429 (cooldown ${sec}s)`;
  }

  /** 401/403：key 本身有问题，直接踢出轮询 */
  reportAuthFail(index: number, reason: string): void {
    const k = this.keys[index];
    if (!k) return;
    k.disabled = true;
    k.disabledReason = reason;
    k.stats.authFail += 1;
    k.stats.lastError = reason;
  }

  snapshot(): ApiKeySnapshot[] {
    const now = Date.now();
    return this.keys.map((k, i) => {
      this.prune(k, now);
      return {
        index: i,
        keyId: (k as any).keyId,
        source: (k as any).source,
        label: (k as any).label ?? null,
        masked: k.masked,
        disabled: k.disabled,
        disabledReason: k.disabledReason,
        cooldownMs: Math.max(0, k.cooldownUntil - now),
        usedInWindow: k.window.length,
        quotaPerMinute: this.quotaPerMinute,
        remaining: Math.max(0, this.quotaPerMinute - k.window.length),
        stats: { ...k.stats },
      };
    });
  }

  private prune(k: KeyState, now: number): void {
    const cutoff = now - WINDOW_MS;
    if (k.window.length && k.window[0] < cutoff) {
      k.window = k.window.filter((t) => t >= cutoff);
    }
  }
}
