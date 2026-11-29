// research/sniping/src/maxstat.ts
//
// 改动 6：max-statistic 置换 —— 给 top1 判据一个**有 FWER 保证**的阈值。
//
// 问题：现在 L2 用 `p < 0.001` 判定，这个 0.001 是拍的。它有两个毛病：
//   1. 没有考虑"我们看了多少个嫌疑人"（多重比较）；
//   2. 名义 α 与实际控制水平没有对应关系（前面已经踩过一次：Λ 的名义上界
//      实际落在经验分布的 p98.4，等于"按构造标 1.6% 的人"）。
//
// 解法（Nichols & Holmes 2002 的 max-statistic 置换，SPM 的标准做法）：
//   零假设下，每个嫌疑人的 top1Count 服从 Poisson-二项分布（逐场成功概率 = 1/邻居数）。
//   一次置换 = 对**每个**嫌疑人各抽一个 H0 下的 top1Count，各自算 p 值，
//   取全体最小值 m_b = min_s p_s。
//   重复 B 次得到 m 的零分布；阈值 t_α 取该分布的 α 分位。
//   由于每次取的是"全体最小"，t_α 天然控制**族系错误率 FWER ≤ α**。
//
// 这样阈值不再是人拍的，而是"在'没有任何狙击'的世界里，我们最可疑的那个人
// 能有多可疑"的 α 分位。

/** Poisson-二项分布的概率质量函数（逐次试验成功概率不同） */
export function poissonBinomPmf(ps: number[]): Float64Array {
  const n = ps.length;
  const dp = new Float64Array(n + 1);
  dp[0] = 1;
  let used = 0;
  for (const p of ps) {
    used++;
    // 原地倒序更新
    for (let j = used; j >= 1; j--) {
      dp[j] = dp[j] * (1 - p) + dp[j - 1] * p;
    }
    dp[0] *= 1 - p;
  }
  return dp;
}

/** 由 pmf 得到右尾：tail[k] = P(X >= k) */
export function tailFromPmf(pmf: Float64Array): Float64Array {
  const n = pmf.length - 1;
  const tail = new Float64Array(n + 2);
  tail[n + 1] = 0;
  for (let k = n; k >= 0; k--) tail[k] = tail[k + 1] + pmf[k];
  for (let k = 0; k <= n + 1; k++) tail[k] = Math.min(1, Math.max(0, tail[k]));
  return tail;
}

export interface SuspectInput {
  userId: string;
  nickname: string;
  /** 每场的零假设成功概率（1/邻居数） */
  ps: number[];
  /** 观测到的"全场最关注"次数 */
  k: number;
}

export interface MaxStatResult {
  /** 参与检验的嫌疑人数（族系大小 m） */
  familySize: number;
  rounds: number;
  /** 观测到的最小 p 值 */
  observedMinP: number;
  /** 0.05 / 0.01 的 FWER 阈值（min-p 的 α 分位） */
  threshold05: number;
  threshold01: number;
  /** 观测 min-p 的族系 p 值（置换比例） */
  familyP: number;
  /** 每个嫌疑人的单点 p 值（Poisson-二项精确尾） */
  perSuspect: Array<{
    userId: string;
    nickname: string;
    k: number;
    n: number;
    p: number;
    expected: number;
  }>;
  /** 零分布分位（用于展示"最可疑的无辜者能有多可疑"） */
  nullQuantiles: {
    p50: number;
    p75: number;
    p90: number;
    p95: number;
    p99: number;
  };
}

/**
 * max-statistic 置换：控制 FWER 的经验阈值。
 * @param suspects 族系（应只含满足"最少证据"门槛的嫌疑人）
 * @param rounds 置换次数（决定最小可分辨 p；建议 >= 2000）
 */
export function maxStatistic(
  suspects: SuspectInput[],
  rounds = 5000,
  seed = 20261108,
): MaxStatResult {
  const perSuspect: MaxStatResult['perSuspect'] = [];
  const tails: Float64Array[] = [];

  for (const s of suspects) {
    const pmf = poissonBinomPmf(s.ps);
    const tail = tailFromPmf(pmf);
    tails.push(tail);
    const expected = s.ps.reduce((a, b) => a + b, 0);
    perSuspect.push({
      userId: s.userId,
      nickname: s.nickname,
      k: s.k,
      n: s.ps.length,
      p: tail[Math.min(s.k, tail.length - 1)],
      expected,
    });
  }

  const observedMinP = perSuspect.reduce((a, b) => Math.min(a, b.p), 1);

  // 置换：每个嫌疑人各抽一个 H0 下的计数，取其 p 值，记录全体最小
  let x = seed;
  const rnd = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
  const mins: number[] = [];
  for (let b = 0; b < rounds; b++) {
    let minP = 1;
    for (let i = 0; i < suspects.length; i++) {
      const ps = suspects[i].ps;
      let kSim = 0;
      for (let j = 0; j < ps.length; j++) if (rnd() < ps[j]) kSim++;
      const p = tails[i][Math.min(kSim, tails[i].length - 1)];
      if (p < minP) minP = p;
    }
    mins.push(minP);
  }
  mins.sort((a, b) => a - b);

  const q = (p: number) =>
    mins[Math.min(mins.length - 1, Math.floor(mins.length * p))];
  const familyP =
    (1 + mins.filter((v) => v <= observedMinP).length) / (rounds + 1);

  return {
    familySize: suspects.length,
    rounds,
    observedMinP,
    threshold05: q(0.05),
    threshold01: q(0.01),
    familyP,
    perSuspect: perSuspect.sort((a, b) => a.p - b.p),
    nullQuantiles: {
      p50: q(0.5),
      p75: q(0.75),
      p90: q(0.9),
      p95: q(0.95),
      p99: q(0.99),
    },
  };
}

/** Benjamini–Hochberg q 值（用于与 FWER 方案对照） */
export function bhQ(pValues: number[]): number[] {
  const idx = pValues
    .map((p, i) => [p, i] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const m = pValues.length;
  const q = new Array(m).fill(1);
  let prev = 1;
  for (let i = m - 1; i >= 0; i--) {
    const [p, orig] = idx[i];
    prev = Math.min(prev, (p * m) / (i + 1));
    q[orig] = prev;
  }
  return q;
}
