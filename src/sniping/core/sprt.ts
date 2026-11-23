// research/sniping/src/sprt.ts
//
// 序贯似然比检验（SPRT / Wald 1947）与累积和（CUSUM / Page 1954）。
//
// 为什么用它替换"看最好的那个 session"：
//   1. 现在只取 contact 最多的一个时段，浪费了"他有 3 个时段各撞 3 局"的信息；
//   2. 逐局累积 log-LR 把弱证据加总，等价于把样本量从"一个时段"扩到"所有时段"；
//   3. 决策天然是三态的：越过上界→确认，越过下界→排除，两者之间→证据不足。
//      这正好对应「断崖 + 大量 insufficient」，而不是给每个人一个模糊分数。
//
// 模型：
//   H0（正常玩家）：每场同局中发生"接触"的概率 = p0
//   H1（狙击者）  ：每场同局中发生"接触"的概率 = p1 > p0
//   单场贡献：接触 log(p1/p0)，未接触 log((1-p1)/(1-p0))
//   累积   ：Λ_n = Σ 贡献，按时间顺序
//   边界   ：上界 B = log((1-β)/α)，下界 A = log(β/(1-α))
//
// 注意：p0/p1 是假设，必须显式参数化并做敏感性分析，不能藏在代码里。

/** 单场行为标记（原在 detector.ts，裁剪后内置，避免把实验工具模块带进产品） */
export interface MatchFlag {
  matchId: string;
  playedAt: string | null;
  sessionStart: string | null;
  contact: boolean;
  dropOverlap: boolean;
  proximitySeconds: number;
  damageS2V: number;
  kill: 'S>V' | 'V>S' | null;
  landingRank: number | null;
}

export interface SprtConfig {
  /** H0 下"同局发生接触"的概率 */
  p0: number;
  /** H1 下"同局发生接触"的概率 */
  p1: number;
  /** 误报率（把正常玩家判成狙击的概率） */
  alpha: number;
  /** 漏报率 */
  beta: number;
  /**
   * 落点重合通道的权重（0 = 只作展示，不进入判定）。
   * 因为落点与"接触"高度相关，直接把两个通道相加会重复计数（naive Bayes 过度自信），
   * 所以默认不参与判定，只作为人工复核的辅助线索。
   */
  dropWeight?: number;
  /** 落点重合的零概率 / 备择概率（仅 dropWeight>0 时使用） */
  q0?: number;
  q1?: number;
}

export interface SprtStep {
  idx: number;
  matchId: string;
  playedAt: string | null;
  sessionStart: string | null;
  contact: boolean;
  /** 本场对 log-LR 的贡献 */
  delta: number;
  /** 累积 log-LR */
  cumulative: number;
  /** 此刻的判定（达到边界就定格） */
  decision: 'alarm' | 'reject' | 'continue' | 'crossed';
}

export interface SprtResult {
  /** 序贯判定：一旦越过上界就定格（对应"直播中当场报警"） */
  verdict: 'alarm' | 'reject' | 'undecided';
  /**
   * 事后判定：用全部证据的最终 Λ 与边界比较。
   * 与 verdict 的区别：若先连中几场再"收手"，序贯会报警、事后可能回落到中间。
   * 追溯场景建议两个都给，让人决定采信哪个。
   */
  verdictFinal: 'alarm' | 'reject' | 'undecided';
  /** 累积 log-LR 的历史最大值（用来展示"曾经到过多高"） */
  maxCum: number;
  /** 达到边界的位置（1-based），未达到则 null */
  alarmAt: number | null;
  llr: number;
  llrContact: number;
  llrDrop: number;
  upper: number;
  lower: number;
  nMatches: number;
  kContact: number;
  contactRate: number;
  sessions: number;
  steps: SprtStep[];
  /** 平均每场的证据量（bits），用于判断"还要多少局才够" */
  bitsPerMatch: number;
}

/** 单场接触的 log-LR 增益（p1>p0 时为正） */
export function llrPerContact(cfg: SprtConfig): number {
  return Math.log(cfg.p1 / cfg.p0);
}

/** 单场未接触的 log-LR 增益（通常为负） */
export function llrPerMiss(cfg: SprtConfig): number {
  return Math.log((1 - cfg.p1) / (1 - cfg.p0));
}

export function boundaries(cfg: SprtConfig): { upper: number; lower: number } {
  return {
    upper: Math.log((1 - cfg.beta) / cfg.alpha),
    lower: Math.log(cfg.beta / (1 - cfg.alpha)),
  };
}

/**
 * 逐局累积 log-LR。
 * flags 必须按时间升序（detector 已排序）。
 */
export function runSprt(flags: MatchFlag[], cfg: SprtConfig): SprtResult {
  const { upper, lower } = boundaries(cfg);
  const gainHit = llrPerContact(cfg);
  const gainMiss = llrPerMiss(cfg);

  const dropWeight = cfg.dropWeight ?? 0;
  const q0 = cfg.q0 ?? 0.2;
  const q1 = cfg.q1 ?? 0.8;
  const dropHit = dropWeight * Math.log(q1 / q0);
  const dropMiss = dropWeight * Math.log((1 - q1) / (1 - q0));

  let cum = 0;
  let maxCum = Number.NEGATIVE_INFINITY;
  let llrContact = 0;
  let llrDrop = 0;
  let alarmAt: number | null = null;
  const steps: SprtStep[] = [];

  for (let i = 0; i < flags.length; i++) {
    const f = flags[i];
    const dc = f.contact ? gainHit : gainMiss;
    const dd = f.dropOverlap ? dropHit : dropMiss;
    llrContact += dc;
    llrDrop += dd;
    cum += dc + dd;
    if (cum > maxCum) maxCum = cum;

    let decision: SprtStep['decision'] = 'continue';
    if (alarmAt === null) {
      if (cum >= upper) {
        alarmAt = i + 1;
        decision = 'alarm';
      } else if (cum <= lower) {
        decision = 'reject';
      }
    } else {
      decision = 'crossed';
    }

    steps.push({
      idx: i + 1,
      matchId: f.matchId,
      playedAt: f.playedAt,
      sessionStart: f.sessionStart,
      contact: f.contact,
      delta: dc + dd,
      cumulative: cum,
      decision,
    });
  }

  const kContact = flags.filter((f) => f.contact).length;
  const nMatches = flags.length;
  const sessionSet = new Set(flags.map((f) => f.sessionStart).filter(Boolean));
  const llr = llrContact + llrDrop;

  let verdict: SprtResult['verdict'];
  if (alarmAt !== null) verdict = 'alarm';
  else if (llr <= lower) verdict = 'reject';
  else verdict = 'undecided';

  let verdictFinal: SprtResult['verdictFinal'];
  if (llr >= upper) verdictFinal = 'alarm';
  else if (llr <= lower) verdictFinal = 'reject';
  else verdictFinal = 'undecided';

  return {
    verdict,
    verdictFinal,
    maxCum: maxCum === Number.NEGATIVE_INFINITY ? 0 : maxCum,
    alarmAt,
    llr,
    llrContact,
    llrDrop,
    upper,
    lower,
    nMatches,
    kContact,
    contactRate: nMatches ? kContact / nMatches : 0,
    sessions: sessionSet.size,
    steps,
    bitsPerMatch: nMatches ? Math.abs(gainHit) * (kContact / nMatches) : 0,
  };
}

/**
 * 反推"还需要多少场才能判读"：
 * 距离上界还差多少 log-LR，除以"若真是狙击者，每场期望贡献"，得到期望场次。
 */
export function matchesNeeded(res: SprtResult, cfg: SprtConfig): number | null {
  if (res.verdict === 'alarm') return 0;
  const expectedGain =
    cfg.p1 * llrPerContact(cfg) + (1 - cfg.p1) * llrPerMiss(cfg);
  if (expectedGain <= 0) return null; // 参数下 H1 反而不如 H0，模型无意义
  return Math.max(0, Math.ceil((res.upper - res.llr) / expectedGain));
}

/** 由经验数据估计 p0：只取"最不可能是狙击"的那一档（单时段同局最少的候选） */
export function estimateP0FromFlags(rows: Array<{ flags: MatchFlag[] }>): {
  p0: number;
  n: number;
} {
  let k = 0;
  let n = 0;
  for (const r of rows) {
    for (const f of r.flags) {
      n++;
      if (f.contact) k++;
    }
  }
  return { p0: n ? k / n : 0, n };
}
