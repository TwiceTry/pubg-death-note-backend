// research/sniping/src/online.ts
//
// 在线（增量）推理器 v2：加入【时间衰减】与【幂等】。
//
// 为什么必须衰减：
//   裸 SPRT 的 Λ 只增不减，跑一年后所有人都会越过上界 —— 等于把两年前的偶遇当罪证。
//   这里改为"指数遗忘的序贯检验"（fading-memory CUSUM 的常用做法）：
//       Λ_eff(t) = Λ_ref · 2^(-(t - t_ref)/halflife)
//   每次真正更新某人时，先把旧值"衰减推进"到当前时刻，再叠加本场的 ΔLLR；
//   读取时也按当前时刻折算。这样不需要每场扫全部嫌疑人（懒计算），
//   而语义上等价于"证据随时间变淡"。
//
// 统计上的代价（必须写明）：
//   加入衰减后它不再是严格的 SPRT，α/β 的名义保证失效。
//   阈值必须用带衰减的零模型重新标定（用回放+置换），不能直接沿用 4.50。
//
// 为什么必须幂等：
//   生产里任务会重试、消息会重复投递。同一场被 ingest 两次会把 ΔLLR 加两遍。
//   所以状态里记录已处理的 matchId 集合，重复的直接跳过。

import { MatchSignals, PosSample } from './types';
import { SNIPING, VERDICT_RULES } from './constants';
import { SprtConfig, boundaries, llrPerContact, llrPerMiss } from './sprt';
import { computeCoAliveSpec } from './coalive';
import type { SpecSig } from './coalive';

/**
 * Poisson-二项分布尾概率 P(X >= k)，其中第 i 次试验成功概率为 ps[i]。
 * 用于"每场邻居数不同"的场景：不能用固定 p 的二项分布。
 * 复杂度 O(n^2)，n 为场次（几十），可忽略。
 */
export function poissonBinomTail(k: number, ps: number[]): number {
  const n = ps.length;
  if (k <= 0) return 1;
  if (k > n) return 0;
  // dp[j] = P(前 i 次里恰好 j 次成功)
  let dp = new Array(n + 1).fill(0);
  dp[0] = 1;
  for (let i = 0; i < n; i++) {
    const p = ps[i];
    const next = new Array(n + 1).fill(0);
    for (let j = 0; j <= i; j++) {
      if (dp[j] === 0) continue;
      next[j] += dp[j] * (1 - p);
      next[j + 1] += dp[j] * p;
    }
    dp = next;
  }
  let tail = 0;
  for (let j = k; j <= n; j++) tail += dp[j];
  return Math.min(1, Math.max(0, tail));
}

/** 单场对某玩家的判定输入 */
export interface MatchContact {
  contact: boolean;
  dropOverlap: boolean;
  proximitySeconds: number;
  damageToTarget: number;
  killedTarget: boolean;
  /** 击杀发生时自己在圈外、目标在圈内 */
  outOfZoneKill?: boolean;
  /** 目标死后 25 秒内、200 米内用武器自杀 */
  suicideAfterTarget?: boolean;
  /** 目标死后 25 秒内、200 米内「还活着却登出」（比自杀更强的信号） */
  logoutAfterTarget?: boolean;
  /** 击杀目标时的距离（米）；非击杀为 null，用于远杀硬规则 */
  killDistM: number | null;
  killedByTarget: boolean;
  landingDistM: number | null;
  landingRank: number | null;
  /**
   * 本场与目标的「独立遭遇」次数：≤120m 的片段、片段 ≥20s、间隔 >90s 算分开。
   * 分开又重逢才是纠缠；一直贴在一起只算一次（NOTES §39）。
   */
  encounters?: number;
  /** 比目标晚落地多少秒（负数 = 先落）；缺落地时间时为 null */
  landingDelayS?: number | null;
}

/** 每个嫌疑人的累积状态（可直接持久化） */
/**
 * 经验零假设表：P(信号 | 普通玩家)，按"当场邻居数"分箱。
 *
 * 为什么不能直接用 1/邻居数：
 *   实测负类里 P(top1) 与 1/N 的关系是 U 形，且整体过散约 1.9 倍。
 *   邻居少的对局（2~40 人）里 P(top1) 高达 9~12%，而 1/N 只给 3~5%，
 *   用 1/N 会在这类对局里系统性夸大证据（见 NOTES §15）。
 *
 * 数据来源：人工标注之外的 63,651 条 (嫌疑人,对局) 记录（2026-06-20~09-14）。
 * 两个值分别是 P(top1) 与 P(top1 且 伤害>=50)。
 */
const EMPIRICAL_P0: Array<[number, number, number, number]> = [
  // [nbMin, nbMax, pTop1, pJoint] —— 单排口径实测（2026-06-20~09-14，5.3 万条负类行）
  [0, 30, 0.1389, 0.0125],
  [30, 40, 0.1939, 0.0063],
  [40, 45, 0.0403, 0.0054],
  [45, 50, 0.0385, 0.0047],
  [50, 55, 0.033, 0.0047],
  [55, 60, 0.0296, 0.0045],
  [60, 70, 0.0384, 0.005],
  [70, Number.MAX_SAFE_INTEGER, 0.0606, 0.002],
];

/** 当场邻居数为 nb 时，普通玩家命中 top1 的概率 */
export function p0Top1(nb: number): number {
  for (const [lo, hi, pt] of EMPIRICAL_P0) if (nb >= lo && nb < hi) return pt;
  return 0.04;
}

/** 当场邻居数为 nb 时，普通玩家命中"top1 且伤害>=50"的概率 */
export function p0Joint(nb: number): number {
  for (const [lo, hi, , pj] of EMPIRICAL_P0) if (nb >= lo && nb < hi) return pj;
  return 0.004;
}

/**
 * 单一嫌疑分数：P(θ > 基线)，θ = 他"每场把目标当成全场最关注对象"的真实概率。
 *
 * 为什么用 Beta-二项而不是 p 值：
 *   p 值只在场次足够多时才有分辨力（3 场全中才显著），2 场的候选人全被 tie 到 1.0，
 *   榜单里会排成一片。Beta 后验在 2 场时自动向基线收缩、场次多了由数据主导，
 *   所以**一张榜从小到大场次都能排**（实测 AP 48.6% vs p 值 46.7% vs 同场次数 41.0%）。
 *
 * 先验强度 5（等价于先看 5 场"平均水平"再相信数据）。
 */
export const PRIOR_STRENGTH = 5;

/** 档位阈值（单位 nats，人工标签实测标定，见 NOTES §24） */
export const LLR_ALARM = 30;
export const LLR_WATCH = 15;

/** 人群"落点重合"基础率（单排实测 8.63%），用于落点维度的零假设 */
const MU_DROP = 0.0863;

// Lanczos 近似的标准系数，末位精度损失对 LLR 计算无实际影响 ——
// 这些常量本身就是 double 能表达的最好近似，不需要精确十进制。
function lgamma(z: number): number {
  /* eslint-disable no-loss-of-precision */
  const g = [
    76.18009172947146, -86.50532032941677, 24.01409824083091,
    -1.231739572450155, 0.1208650973866179e-2, -0.5395239384953e-5,
  ];
  /* eslint-enable no-loss-of-precision */
  let y = z;
  let t = z + 5.5;
  t -= (z + 0.5) * Math.log(t);
  let sum = 1.000000000190015;
  for (let j = 0; j < 6; j++) sum += g[j] / ++y;
  // eslint-disable-next-line no-loss-of-precision
  return -t + Math.log((2.5066282746310005 * sum) / z);
}

function betacf(a: number, b: number, x: number): number {
  const MAXIT = 200;
  const EPS = 3e-12;
  const FPMIN = 1e-300;
  const qab = a + b;
  const qap = a + 1;
  const qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < FPMIN) d = FPMIN;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= MAXIT; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = 1 + aa / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < EPS) break;
  }
  return h;
}

/** 正则化不完全 Beta I_x(a,b) */
function ibeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    lgamma(a + b) -
      lgamma(a) -
      lgamma(b) +
      a * Math.log(x) +
      b * Math.log(1 - x),
  );
  if (x < (a + 1) / (a + b + 2)) return (bt * betacf(a, b, x)) / a;
  return 1 - (bt * betacf(b, a, 1 - x)) / b;
}

/**
 * 证据强度：后验均值 θ̂ 相对基线 μ 的**二项对数似然比**（单位 nats）。
 *
 * 为什么不用"倍数"：倍数 = θ̂/μ 会被小 μ 放大 ——
 * 联合维度的 μ≈0.0045，2 场命中 1 次就能算出 31 倍，把刚出现 2 场的人
 * 排到长期狙击者前面。似然比是"这个结果在 θ̂ 下比在 μ 下可能性大多少"，
 * 对 n 小天然给出小值（1/2 只有 1.3 nats，7/16 有 12 nats），量纲统一。
 */
export function postLlr(
  k: number,
  n: number,
  mu: number,
  strength = PRIOR_STRENGTH,
): number {
  if (n <= 0 || mu <= 0 || mu >= 1) return 0;
  const m = Math.min(
    Math.max((mu * strength + k) / (strength + n), 1e-6),
    1 - 1e-6,
  );
  const v = k * Math.log(m / mu) + (n - k) * Math.log((1 - m) / (1 - mu));
  return Math.max(0, v);
}

/** P(θ > 基线)，θ ~ Beta(mu*S + k, (1-mu)*S + n - k) */
export function postProbAbove(
  k: number,
  n: number,
  mu: number,
  strength = PRIOR_STRENGTH,
): number {
  if (n <= 0) return 0;
  const a = mu * strength + k;
  const b = (1 - mu) * strength + (n - k);
  return 1 - ibeta(mu, a, b);
}

export interface SuspectState {
  userId: string;
  nickname: string;

  /** 与目标同场且被解析的场次（生命周期统计，不衰减） */
  matches: number;
  /** 其中构成接触的场次 */
  contacts: number;
  dropOverlaps: number;
  proximitySeconds: number;
  damage: number;
  /** 对目标的击杀场次数（每场最多 +1，天然免疫复活赛同场连杀） */
  kills: number;
  /** 其中距离 >= FAR_KILL_M 的击杀场次数（硬规则用，不参与 LLR） */
  farKills?: number;
  /** 单局内与目标遭遇 ≥3 次的场次数（分开又重逢，NOTES §39） */
  encounter3Matches?: number;
  /** 跟跳次数：比目标晚 5~120s 落地且落点 ≤200m（NOTES §39） */
  followLandings?: number;
  /** 有落点时间可比的场次数（跟跳的分母） */
  landingSamples?: number;
  /**
   * 击杀目标时自己站在安全区外、目标在圈内的场次数。
   *
   * 实测极稀疏：60 场 5693 次击杀里只有 16 次（0.28%），所以不单独抬档，
   * 只给「已经有嫌疑的人」加一档（prelim → watch）。
   * 单独用它抬 normal 会误伤——被毒圈逼着往圈里打一枪也会落进这个判定。
   */
  outOfZoneKills?: number;
  /** 目标死后 25 秒内、200 米内用武器自杀的场次数 */
  suicideAfterTargets?: number;
  /** 目标死后 25 秒内、200 米内活着登出的场次数 */
  logoutAfterTargets?: number;
  deaths: number;

  /**
   * 衰减基准值：在 llrAt 时刻的 Λ。
   * 当前有效值 = llr · 2^(-(now - llrAt)/halflife)
   */
  llr: number;
  /**
   * 与该目标的全部同场时间（升序，毫秒）。
   *
   * 会话统计（sessionMatches / sessionContacts / maxSessionMatches）
   * 原来按处理顺序累加，先解析 11-13 还是先解析 11-11 会得到不同的值。
   * 改成存时间点、快照时按时间重算，就与解析顺序无关了。
   * 体积很小：绝大多数嫌疑人与目标只同场 1~2 次。
   */
  matchTimes?: Array<{ t: number; contact: boolean }>;
  /** llr 的参考时刻（毫秒） */
  llrAt: number;
  /**
   * 最后一次产生影响 LLR 的证据的比赛时间（取 max，可交换）。
   *
   * 有效值衰减用它而不是滚动推进的 llrAt：后者只在 now > llrAt 时前移，
   * 乱序解析时晚到的旧场次不会倒推，同一份数据换顺序会得到不同的 effLlr。
   */
  lastEvidenceAt?: number;
  /** 历史峰值（衰减后口径），用于展示"曾经到过多高" */
  peakLlr: number;

  // ---------- 定向性（specificity）计数器 ----------
  /** 与目标 100m 内累计共处秒数 */
  nearTargetSec: number;
  /** 与"场上其他人"累计共处秒数（分母） */
  nearOthersSec: number;
  /** 目标成为他"当场最关注的人"的次数 */
  top1Count: number;
  /** 参与定向性统计的场次（目标出现在其邻居列表中） */
  specMatches: number;
  /**
   * 每场的零假设概率 1/邻居数。
   * 各场邻居数不同，所以不能用一个固定 p 做二项检验，
   * 这里保留逐场概率，用 Poisson-二项分布精确计算尾概率。
   */
  pList: number[];
  /** Poisson-二项尾概率：P(X >= top1Count)，越小越异常 */
  specP: number;
  /**
   * 联合证据累计（维度 A × 维度 B）：
   *   本场命中 = (目标是他当场最关注的人) 且 (对目标伤害 >= dmgMin)
   *   本场零假设概率 = (1/邻居数) × pDmgGivenNear
   * jointP 用 Poisson-二项在 jointPList 上精确计算。
   */
  jointCount: number;
  jointMatches: number;
  jointPList: number[];
  jointP: number;

  /**
   * 时间上最早的 2 次同场样本（按 playedAt 升序，最多 2 条）。
   *
   * 原实现是「处理顺序的前 2 场」（`if (st.specMatches < 2)`），
   * 于是先解析 11-13 还是先解析 11-11 会得到不同的 earlyDropHits。
   * 改成显式保留最早两条，这个聚合就满足交换律：无论解析顺序如何，
   * 最终留下的都是同一个「最早两场」集合。
   */
  earlyDropSamples?: Array<{ t: number; drop: boolean }>;

  /**
   * 前 2 次同场里"落点重合"的次数（0~2）。
   *
   * 为什么单独记：单场 top1 的 LR 只有 5.5，两次都 top1 只覆盖 3% 的真狙击；
   * 而"落点重合"单场命中率 87%、负类 10%，两次都重合 → 正类 77% / 负类 1%。
   * 它只能做**预警**（弱信号、高命中），不能做确认。
   */
  earlyDropHits: number;

  /** 全部同场里"落点重合"的次数（第三个证据维度，实测 LR≈9） */
  dropHitCount: number;

  /**
   * 逐场"落点重合"的零假设概率 = 本场贴近者中落点重合的比例。
   * 用它替代全局常数 0.0863：热门跳点局该值高（0.28 → LR 仅 3），
   * 冷门跳点局该值低（0.048 → LR 达 14.5）。实测见 NOTES §21。
   */
  dropPList: number[];

  /** 与 dropPList 平行的逐场命中标记（1=落点重合，0=没有） */
  dropHitList?: number[];

  /** 通过"零时延对照"的场次（d(τ*) 明显小于 d(0)） */
  lagPassCount: number;
  /** 滞后比 d(τ*)/d(0) 的累计与样本数（用于展示平均值） */
  lagRatioSum: number;
  lagRatioN: number;

  // ---------- 改动 10：局部行为（"故意"的指纹） ----------
  /** 蹲守累计时长（秒） */
  dwellSec: number;
  /** 蹲守片段数（每段 >=20s） */
  dwellEpisodes: number;
  /** 蹲守的局内归一化份额累计（对目标 / 对所有人） */
  dwellShareSum: number;
  dwellShareN: number;
  /** 朝目标的最大接近速度（m/s，取全历史最大） */
  closingMax: number;
  /** 改动 3：累计"他朝目标移动"的米数与"目标朝他移动"的米数 */
  closeBySuspectTotal: number;
  closeByTargetTotal: number;
  /** "朝向目标移动"比例的累计与样本数 */
  towardSum: number;
  towardN: number;
  /** 目标急转后他也急转的次数 */
  turnFollow: number;

  /**
   * 被判"无异常"并归零的次数（体现"反复接触但每次都清白"）
   */
  rejections?: number;

  /** 当前时段计数 */
  sessionId: number;
  sessionMatches: number;
  sessionContacts: number;
  maxSessionMatches: number;

  firstSeenAt: string | null;
  lastSeenAt: string | null;
  /**
   * 第一次成为候选时的**场次序号**（`state.processed`）。
   *
   * 这里刻意**不存日期**：曾有一对 `firstCandidateDate` / `firstAlarmDate`
   * 把 `at`（ISO 时刻）另存一份，但从未被读取。需要日期时从 `matchTimes`
   * 的时刻现算即可 —— 存日期等于把时刻降级成一个精度更低、还会过期的副本。
   */
  firstCandidateAt: number | null;
  /** 第一次进 alarm 档时的**场次序号** */
  firstAlarmAt: number | null;
}

export interface OnlineState {
  targetUserId: string;
  targetNickname: string;
  /** 已处理的场次序号 */
  processed: number;
  /** 已 ingest 的 matchId（幂等去重） */
  ingested: string[];
  /** 目标当前的时段 id */
  sessionId: number;
  /** 目标上一场的时间（毫秒），用于切分时段 */
  lastMatchAt: number | null;
  /** 状态时钟：最近一次处理的对局时间（毫秒），衰减以它为基准 */
  clockAt: number | null;
  suspects: Record<string, SuspectState>;
  /**
   * 档位变更历史（只追加，不淘汰）。用于回答"他是从第几场开始被怀疑的"，
   * 也是人工复核时可审计的凭据。
   */
  transitions?: Array<{
    at: number;
    userId: string;
    nickname: string;
    from: string;
    to: string;
    score: number;
    matches: number;
  }>;
  config: SprtConfig;
  gapMinutes: number;
  /** Λ 的半衰期（天）。0 表示不衰减 */
  halflifeDays: number;
  /** 定向性判据：显著性阈值、最少场次、最少通过零时延对照的场次 */
  spec: { alpha: number; minMatches: number; minLagPass: number };
  /** 判定"贴近"的半径（米），默认 100；用于敏感性分析 */
  nearM: number;
  /**
   * 联合证据（维度 B）：在"目标是他当场最关注的人"的前提下，
   * 再看他对目标造成 >= dmgMin 伤害的概率。
   *
   * 为什么必须加这一维：纯局内排名统计量的 LR 上限 = 邻居数（≈45），
   * 因为零假设下"目标是 N 个邻居中的随机一个"，秩只能均匀分布在 1..N，
   * 任何纯秩函数都不可能超过 1/N 的证据强度。要突破必须叠加一个
   * **用人群基线做零假设**的维度——伤害的条件概率正是这种。
   *
   * pDmgGivenNear 由数据实测（见 NOTES §17）：
   *   曾贴近（100m>=60s）的 86 人中 16 人造成 >=50 伤害 = 18.6%
   */
  joint: { dmgMin: number; pDmgGivenNear: number; minHits: number };
  /** 可选的逐场轨迹（仅在 --trace 时填充），用于离线重算不同半衰期 */
  trace?: Record<string, Array<[number, 0 | 1, number]>>;
}

export type OnlineEvent =
  | {
      type: 'candidate';
      userId: string;
      nickname: string;
      matchIndex: number;
      at: string;
      sessionMatches: number;
      sessionContacts: number;
      llr: number;
    }
  | {
      type: 'alarm';
      userId: string;
      nickname: string;
      matchIndex: number;
      at: string;
      llr: number;
      matches: number;
      contacts: number;
      /** 目标成为他"当场最关注的人"的次数 */
      top1Count: number;
      /** 参与定向性统计的场次 */
      specMatches: number;
      /** Poisson-二项尾概率 */
      specP: number;
      /** 通过零时延对照的场次 */
      lagPassCount: number;
      /** 联合证据（top1 且 伤害>=50）的命中次数与检验场次 */
      jointCount: number;
      jointMatches: number;
      jointP: number;
    };

/** 读取用的快照（含衰减后的有效 Λ 与等级） */
export interface SuspectSnapshot extends SuspectState {
  effLlr: number;
  /** 单一嫌疑分数 P(θ>基线)，0~1；会饱和，仅用于档位与校准档 */
  score: number;
  /** 证据强度（二项对数似然比，nats），不饱和，用于排序与展示 */
  llr: number;
  /** 分解：全场最关注维度贡献 */
  llrTop1: number;
  /** 分解：联合维度（top1 且 伤害≥50）贡献 */
  llrJoint: number;
  /** 分解：落点重合维度贡献 */
  llrDrop: number;
  level: 'alarm' | 'prelim' | 'watch' | 'normal';
  /**
   * 档位原因（可解释性，规范 H5）：
   *   llr>=30 / llr>=15                  —— 统计证据
   *   strong_intent                      —— 圈外击杀 / 目标死后活着登出（只对已在观察名单的人生效）
   *   early_drop / kill_repeat / far_kill —— 观察名单的硬规则
   */
  levelReasons?: string[];
  /** 硬规则命中情况（仅展示；击杀类最高只到 prelim，互杀不再抬档） */
  ruleHits?: { killRepeat: boolean; farKills: boolean; mutualKill: boolean };
  /** 平均邻居数 */
  meanNeighbours: number;
  /** 平均零假设概率（1/邻居数 的均值） */
  meanP0: number;
  /** 对目标的关注份额 */
  shareTarget: number;
  /** 平均滞后比 d(τ*)/d(0)（<0.5 才算"跟随"；实测 PUBG 中不适用） */
  meanLagRatio: number | null;
  /** 平均"朝向目标移动"比例 */
  meanTowardRate: number | null;
  /** 平均蹲守份额（对目标 / 对所有人的蹲守时长） */
  meanDwellShare: number | null;
  /**
   * 接近份额：他贡献的缩近距离 / 双方总缩近距离。
   * 0.5 = 互相靠近；>0.5 = 主动方是他；<0.5 = 是他撞上去/你追他。
   */
  approachShare: number | null;
}

const toM = (dx: number, dy: number): number => Math.hypot(dx, dy) / 100;

function nearest(list: PosSample[], t: number, tol: number): PosSample | null {
  if (!list?.length) return null;
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  let best: PosSample | null = null;
  let diff = Infinity;
  for (const i of [lo - 1, lo, lo + 1]) {
    const c = list[i];
    if (!c) continue;
    const d = Math.abs(c.t - t);
    if (d < diff) {
      diff = d;
      best = c;
    }
  }
  return best && diff <= tol ? best : null;
}

/** 单场：算出所有与目标发生接触/落点重合的玩家（队友已排除） */
export function computeMatchContacts(
  signals: MatchSignals,
  targetId: string,
): Map<string, MatchContact> {
  const out = new Map<string, MatchContact>();
  const vp = signals.positions.get(targetId) || [];
  if (vp.length < 5) return out;
  const tol = SNIPING.POSITION_TOLERANCE_MS;
  const targetTeam = signals.teams.get(targetId) ?? null;

  const victimLanding = signals.landing.get(targetId);
  const landingDist = new Map<string, number>();
  if (victimLanding) {
    for (const [pid, xy] of signals.landing) {
      if (pid === targetId || pid.toLowerCase().startsWith('ai.')) continue;
      if (targetTeam !== null && signals.teams.get(pid) === targetTeam)
        continue;
      landingDist.set(pid, toM(xy.x - victimLanding.x, xy.y - victimLanding.y));
    }
  }
  const landingRank = new Map<string, number>();
  [...landingDist.entries()]
    .sort((a, b) => a[1] - b[1])
    .forEach(([pid], i) => landingRank.set(pid, i + 1));

  for (const [pid, series] of signals.positions) {
    if (pid === targetId) continue;
    if (targetTeam !== null && signals.teams.get(pid) === targetTeam) continue;

    let prox = 0;
    // 独立遭遇片段：≤NEAR_M 的连续采样，片段 ≥20s，片段间隔 >90s 视为分开。
    // 为什么要"分开再重逢"：一直贴在一起只说明同处一区；分开了又撞上才是纠缠（NOTES §39）。
    let episodes = 0;
    let epStart: number | null = null;
    let epLast: number | null = null;
    for (let i = 1; i < series.length; i++) {
      const a = series[i - 1];
      const b = series[i];
      const dt = (b.t - a.t) / 1000;
      if (dt <= 0 || dt > 30) continue;
      const v = nearest(vp, b.t, tol);
      if (!v) continue;
      if (toM(b.x - v.x, b.y - v.y) <= SNIPING.NEAR_M) {
        prox += dt;
        if (epLast !== null && b.t - epLast > 90_000) {
          if (epLast - (epStart as number) >= 20_000) episodes++;
          epStart = b.t;
        } else if (epStart === null) {
          epStart = b.t;
        }
        epLast = b.t;
      }
    }
    if (epStart !== null && epLast !== null && epLast - epStart >= 20_000)
      episodes++;

    // 落点跟随：只比距离会把"都跳 P 城"当成跟随，必须带上落地时间差
    const victimLandingAt = signals.landingAt?.get(targetId) ?? null;
    const myLandingAt = signals.landingAt?.get(pid) ?? null;
    const landingDelayS =
      victimLandingAt !== null && myLandingAt !== null
        ? Math.round((myLandingAt - victimLandingAt) / 1000)
        : null;

    const dmg = signals.damagePair.get(`${pid}>${targetId}`) || 0;
    // 取本场所有击杀记录：复活赛可能同场多次击杀，距离取最远那一枪
    const killRecs = signals.kills.filter(
      (k) => k.killer === pid && k.victim === targetId,
    );
    const killed = killRecs.length > 0;
    const killDistM = killRecs.length
      ? Math.max(...killRecs.map((k) => k.dist ?? 0))
      : null;
    const outOfZoneKill = killRecs.some((k) => k.killerOutsideZone);

    // 目标死亡后 25 秒内、200 米内的两种「反常收尾」：
    //   ① 还活着却登出  —— 权重高（正常人不会在还有队友要打的时候退）
    //   ② 用武器自杀    —— 权重低（含掉线的 isSuicide 更弱，这里只认带武器的）
    // 阈值来自实测（70 场 / 目标死亡 68 次 / 事件 11 次）：
    //   15s+200m → 3 次；20s+200m → 4 次；25s+200m → 5 次；
    //   继续放宽到 30s+300m、60s+500m 仍是 5 次（已饱和）。
    // 所以 25 秒是这个信号的自然边界——再往后不是"跟着你死"，只是巧合。
    const AFTER_TARGET_MS = 25_000;
    const AFTER_TARGET_M = 200;

    const targetDeaths = signals.kills.filter(
      (k) => k.victim === targetId && !k.isSuicide,
    );
    const myPos = signals.positions.get(pid) || [];

    const nearAfterTarget = (t: number): boolean => {
      if (!targetDeaths.length || !myPos.length) return false;
      for (const d of targetDeaths) {
        const dt = t - d.t;
        if (dt <= 0 || dt > AFTER_TARGET_MS) continue;
        const dp = nearest(vp, d.t, tol);
        const sp = nearest(myPos, t, tol);
        if (dp && sp && toM(dp.x - sp.x, dp.y - sp.y) <= AFTER_TARGET_M)
          return true;
      }
      return false;
    };

    // ① 活着登出：登出时自己还没死才算——死亡后退出观战是常态，不能算证据
    const logoutAfterTarget = (() => {
      const myLogouts = signals.logouts.filter((l) => l.id === pid);
      if (!myLogouts.length) return false;
      const myDeathT = signals.kills.find((k) => k.victim === pid)?.t ?? null;
      return myLogouts.some(
        (l) => (!myDeathT || l.t < myDeathT) && nearAfterTarget(l.t),
      );
    })();

    // ② 用武器自杀（不含单纯掉线）
    const suicideAfterTarget = (() => {
      const mine = signals.kills.filter(
        (k) => k.suicideWithWeapon && k.victim === pid,
      );
      return mine.some((k) => nearAfterTarget(k.t));
    })();
    const died = signals.kills.some(
      (k) => k.killer === targetId && k.victim === pid,
    );

    const dist = landingDist.get(pid) ?? null;
    const rank = landingRank.get(pid) ?? null;
    const dropOverlap =
      (rank !== null && rank <= VERDICT_RULES.DROP_TOP_RANK) ||
      (dist !== null && dist <= VERDICT_RULES.DROP_DISTANCE_M);
    const contact =
      killed ||
      dmg >= VERDICT_RULES.CONTACT_DAMAGE ||
      prox >= VERDICT_RULES.CONTACT_SECONDS;

    // 目标死后附近自杀的人往往没有过接触（他可能全程在远处，等你死了才凑过来），
    // 所以这条要单独放行，否则判定根本进不到下游
    if (
      !contact &&
      !dropOverlap &&
      !suicideAfterTarget &&
      !logoutAfterTarget &&
      prox < 10 &&
      dmg <= 0
    )
      continue;

    out.set(pid, {
      contact,
      dropOverlap,
      proximitySeconds: prox,
      damageToTarget: dmg,
      killedTarget: killed,
      killDistM,
      outOfZoneKill,
      suicideAfterTarget,
      logoutAfterTarget,
      killedByTarget: died,
      landingDistM: dist,
      landingRank: rank,
      encounters: episodes,
      landingDelayS,
    });
  }
  return out;
}

/** 在线检测器 */
export class OnlineDetector {
  private ingested: Set<string>;

  constructor(public state: OnlineState) {
    this.ingested = new Set(state.ingested || []);
    state.ingested = [...this.ingested];
  }

  static create(
    targetUserId: string,
    targetNickname: string,
    cfg: SprtConfig,
    opts: {
      gapMinutes?: number;
      halflifeDays?: number;
      specAlpha?: number;
      specMinMatches?: number;
      specMinLagPass?: number;
      nearM?: number;
      jointDmgMin?: number;
      pDmgGivenNear?: number;
      jointMinHits?: number;
    } = {},
  ): OnlineDetector {
    return new OnlineDetector({
      targetUserId,
      targetNickname,
      processed: 0,
      ingested: [],
      sessionId: 0,
      lastMatchAt: null,
      clockAt: null,
      suspects: {},
      config: cfg,
      gapMinutes: opts.gapMinutes ?? VERDICT_RULES.SESSION_GAP_MINUTES,
      halflifeDays: opts.halflifeDays ?? 30,
      spec: {
        // 阈值来源（见 NOTES.md §14）：
        //   单排口径、中段(7/15~9/14)调参、后段(9/15~10/24)冻结评估：
        //   alpha=5e-3 + 联合 3 命中 + minM=3 → 后段 36 个报警、精度 50%、召回 64%、延迟中位 5。
        //   更严的 2e-4 档：22 个报警、精度 68%、召回 54%（复核对数少但漏得多）。
        // 注意：max-statistic FWER 在"族系成员场次差异极大"时标定会退化
        //   （多数人只有 3 场，零分布离散，阈值跳到 5e-2），因此以样本外实测评优为准。
        alpha: opts.specAlpha ?? 5e-3,
        // 单排严格切分验证后定为 3（放宽口径，见 NOTES §14）：
        // minM=3 时候选池 561 人、召回 64%；minM=5 时 107 人、精度高但漏得多。
        minMatches: opts.specMinMatches ?? 3,
        minLagPass: opts.specMinLagPass ?? 0,
      },
      nearM: opts.nearM ?? 100,
      joint: {
        dmgMin: opts.jointDmgMin ?? 50,
        pDmgGivenNear: opts.pDmgGivenNear ?? 0.108,
        minHits: opts.jointMinHits ?? 3,
      },
    });
  }

  /** 衰减因子 */
  private decayFactor(dtMs: number): number {
    if (!this.state.halflifeDays || this.state.halflifeDays <= 0 || dtMs <= 0)
      return 1;
    return Math.pow(2, -dtMs / (this.state.halflifeDays * 86_400_000));
  }

  /** 把某人的 Λ 从 llrAt 衰减推进到 now，并更新参考时刻 */
  private bringForward(st: SuspectState, now: number): void {
    if (now > st.llrAt) {
      st.llr = st.llr * this.decayFactor(now - st.llrAt);
      st.llrAt = now;
    }
  }

  /** 读取时刻的有效 Λ（不修改状态） */
  effLlr(st: SuspectState, at?: number | null): number {
    const now = at ?? this.state.clockAt ?? st.llrAt;
    return st.llr * this.decayFactor(Math.max(0, now - st.llrAt));
  }

  /** 是否已处理过该场（幂等检查） */
  hasIngested(matchId: string): boolean {
    return this.ingested.has(matchId);
  }

  /**
   * 每场调用一次，返回本场产生的事件。
   * @returns [] 表示该场已处理过（幂等跳过）
   */
  /**
   * 吃一场对局。
   *
   * @param precomputed 可选的预计算结果（spec / contacts）。
   *   这两项是 O(P²) 的重计算，调用方（例如产品侧要同时生成逐场证据）
   *   若已经算过，传进来可省掉一整轮重复计算（实测省约 100ms/场）。
   */
  ingest(
    signals: MatchSignals,
    playedAtMs: number | null,
    matchId?: string,
    precomputed?: {
      spec?: Map<string, SpecSig>;
      contacts?: Map<string, MatchContact>;
    },
  ): OnlineEvent[] {
    const s = this.state;

    // ---------- 幂等 ----------
    const mid = matchId || signals.matchId;
    if (mid && this.ingested.has(mid)) return [];

    const events: OnlineEvent[] = [];
    const now = playedAtMs ?? s.clockAt ?? Date.now();
    const late = s.clockAt !== null && now < s.clockAt; // 迟到到达的旧对局

    s.processed++;
    if (mid) {
      this.ingested.add(mid);
      s.ingested.push(mid);
    }

    // ---------- 时段切分（迟到场次不改变时钟，只并入最近时段） ----------
    if (!late) {
      if (
        s.lastMatchAt === null ||
        now - s.lastMatchAt > s.gapMinutes * 60_000
      ) {
        // 只推进全局时段号，**不再遍历所有嫌疑人清零**。
        //
        // 原来这里要 for (Object.values(s.suspects)) —— 21.5 万个对象。
        // 改成「取用时惰性判断」：每个嫌疑人自己的 state.sessionId 记着
        // 上次活跃在哪个时段，见下方 st.sessionId !== s.sessionId 的处理。
        //
        // 等价性：某人换时段后若再不出现，他的 session 计数留在原值；
        // 下次出现时先被清零再 +1，结果与「当时全量清零」一致。
        // 而 snapshot 本来就按 matchTimes 重算会话统计（与顺序无关），
        // 增量值只服务 ingest 期间的 candidate 判定。
        s.sessionId++;
      }
      s.lastMatchAt = now;
      s.clockAt = now;
    }

    const at = playedAtMs ? new Date(playedAtMs).toISOString() : null;
    boundaries(s.config);
    const gainHit = llrPerContact(s.config);
    const gainMiss = llrPerMiss(s.config);

    const contacts =
      precomputed?.contacts ?? computeMatchContacts(signals, s.targetUserId);
    const targetTeam = signals.teams.get(s.targetUserId) ?? null;
    // 共同存活期的定向性信号 + 零时延对照（改动 8 + 改动 1）
    const spec =
      precomputed?.spec ??
      computeCoAliveSpec(signals, s.targetUserId, { nearM: s.nearM });

    // 本场跳点热门度：贴近者里有多少人也落在那儿（作为该场落点维度的零假设）
    let specCount = 0;
    let nearDropCount = 0;
    for (const [pid, v] of spec) {
      if (v.targetSec <= 0) continue;
      specCount++;
      if (contacts.get(pid)?.dropOverlap) nearDropCount++;
    }
    const dropRate = specCount > 0 ? nearDropCount / specCount : MU_DROP;

    for (const [pid, name] of signals.names) {
      if (pid === s.targetUserId) continue;
      if (targetTeam !== null && signals.teams.get(pid) === targetTeam)
        continue;

      // 每个同场玩家都必须记一次（无论有没有接触）：
      // 否则"miss"会被漏记，导致"撞了 100 次只接触 1 次"被算成 1/1 完美命中。
      // 这是 Λ 可信的前提。bot 不建档（数量大且无意义）。
      if (pid.toLowerCase().startsWith('ai.')) continue;
      const c = contacts.get(pid);
      const existed = s.suspects[pid];

      const st: SuspectState = existed || {
        userId: pid,
        nickname: name,
        matches: 0,
        contacts: 0,
        dropOverlaps: 0,
        proximitySeconds: 0,
        damage: 0,
        kills: 0,
        deaths: 0,
        llr: 0,
        llrAt: now,
        peakLlr: 0,
        nearTargetSec: 0,
        nearOthersSec: 0,
        top1Count: 0,
        specMatches: 0,
        pList: [],
        specP: 1,
        jointCount: 0,
        jointMatches: 0,
        jointPList: [],
        jointP: 1,
        earlyDropHits: 0,
        outOfZoneKills: 0,
        suicideAfterTargets: 0,
        logoutAfterTargets: 0,
        encounter3Matches: 0,
        followLandings: 0,
        landingSamples: 0,
        dropHitCount: 0,
        dropPList: [],
        lagPassCount: 0,
        lagRatioSum: 0,
        lagRatioN: 0,
        dwellSec: 0,
        dwellEpisodes: 0,
        dwellShareSum: 0,
        dwellShareN: 0,
        closingMax: 0,
        closeBySuspectTotal: 0,
        closeByTargetTotal: 0,
        towardSum: 0,
        towardN: 0,
        turnFollow: 0,
        sessionId: s.sessionId,
        sessionMatches: 0,
        sessionContacts: 0,
        maxSessionMatches: 0,
        firstSeenAt: at,
        lastSeenAt: at,
        firstCandidateAt: null,
        firstAlarmAt: null,
      };
      if (!existed) s.suspects[pid] = st;

      // 时段切换的惰性处理：这个嫌疑人上次活跃在旧时段，先清零会话计数。
      // 新建的 st 已经带当前 sessionId，不会触发。
      if (st.sessionId !== s.sessionId) {
        st.sessionMatches = 0;
        st.sessionContacts = 0;
        st.sessionId = s.sessionId;
      }

      // 先衰减推进，再叠加本场证据（顺序很重要）
      this.bringForward(st, now);
      // 证据时间取最大，与解析顺序无关
      if (!st.lastEvidenceAt || now > st.lastEvidenceAt)
        st.lastEvidenceAt = now;

      // 只在「不早于已记录时间」时覆盖：乱序解析时，晚到的旧场次
      // 不能把已记录的新昵称/新时间冲掉（可交换性的必要条件）。
      if (!st.lastSeenAt || !at || at >= st.lastSeenAt) {
        st.nickname = name || st.nickname;
        st.lastSeenAt = at;
      }
      st.matches++;
      // 只记录时间点；会话统计放到 snapshot 里按时间重算（顺序无关）
      if (now) {
        const times = st.matchTimes ?? (st.matchTimes = []);
        const isContactNow = !!c?.contact;
        if (times.length < 4000) times.push({ t: now, contact: isContactNow });
      }

      const isContact = !!c?.contact;
      if (isContact) {
        st.contacts++;
      }
      if (c) {
        if (c.dropOverlap) st.dropOverlaps++;
        st.proximitySeconds += c.proximitySeconds;
        st.damage += c.damageToTarget;
        if (c.killedTarget) {
          st.kills++;
          if ((c.killDistM ?? 0) >= VERDICT_RULES.FAR_KILL_M)
            st.farKills = (st.farKills ?? 0) + 1;
          if (c.outOfZoneKill) st.outOfZoneKills = (st.outOfZoneKills ?? 0) + 1;
          if (c.suicideAfterTarget)
            st.suicideAfterTargets = (st.suicideAfterTargets ?? 0) + 1;
          if (c.logoutAfterTarget)
            st.logoutAfterTargets = (st.logoutAfterTargets ?? 0) + 1;
        }
        if (c.killedByTarget) st.deaths++;
        // 「分开又重逢」与「跟跳」：只做证据展示，不参与 LLR（NOTES §39）
        if ((c.encounters ?? 0) >= 3)
          st.encounter3Matches = (st.encounter3Matches ?? 0) + 1;
        if (c.landingDelayS !== null && c.landingDelayS !== undefined) {
          st.landingSamples = (st.landingSamples ?? 0) + 1;
          if (
            c.landingDelayS >= 5 &&
            c.landingDelayS <= 120 &&
            (c.landingDistM ?? Infinity) <= 200
          ) {
            st.followLandings = (st.followLandings ?? 0) + 1;
          }
        }
      }

      if (s.trace) {
        const tr = s.trace[pid] || (s.trace[pid] = []);
        tr.push([now, isContact ? 1 : 0, s.sessionId]);
      }

      // ---------- 定向性累计（共同存活期 + 零时延对照）----------
      // 分母与分子放进同一个时钟：只用"目标与嫌疑人都存在"的采样时刻，
      // 避免目标先死导致后续时间稀释份额（Whitaker 2006 §6.4 的 event-dependent exposure）。
      const sig = spec.get(pid);
      if (sig && sig.neighbours > 0 && sig.targetSec > 0) {
        if (c?.dropOverlap) st.dropHitCount += 1;
        // 预警层：只统计「按比赛时间最早两次同场」的落点重合。
        // 用有序小集合（容量 2）而不是计数器，保证与解析顺序无关。
        if (now) {
          const samples = st.earlyDropSamples ?? (st.earlyDropSamples = []);
          const sample = { t: now, drop: !!c?.dropOverlap };
          if (samples.length < 2) {
            samples.push(sample);
            samples.sort((a, b) => a.t - b.t);
          } else if (now < samples[1].t) {
            samples[1] = sample;
            samples.sort((a, b) => a.t - b.t);
          }
          st.earlyDropHits = samples.filter((x) => x.drop).length;
        } else if (st.specMatches < 2 && c?.dropOverlap) {
          // 没有 playedAt 的老数据只能退回顺序计数（不可交换，但不影响新数据）
          st.earlyDropHits += 1;
        }
        st.nearTargetSec += sig.targetSec;
        st.nearOthersSec += sig.othersSec;
        st.specMatches += 1;
        // 经验零假设（按邻居数分箱），而非 1/N —— 见 EMPIRICAL_P0 的注释
        st.pList.push(p0Top1(sig.neighbours));
        if (!st.dropPList) st.dropPList = [];
        st.dropPList.push(dropRate);
        if (!st.dropHitList) st.dropHitList = [];
        st.dropHitList.push(c?.dropOverlap ? 1 : 0);
        if (sig.top1) st.top1Count += 1;

        // 注意：这里曾经有一段「逐日累计」（dayStats[at.slice(0,10)]），
        // 已删除。原因：
        //   · 从未被读取（只写不读）
        //   · key 用 `at.slice(0,10)` 是 **UTC 日期**，与项目其它分天（TZ 配置）
        //     口径不一致，将来谁去读就会拿到差一天的日期
        //   · 需要「哪天」时从 matchTimes 的毫秒时刻现算即可
        if (sig.lagRatio !== null) {
          st.lagRatioSum += sig.lagRatio;
          st.lagRatioN += 1;
        }
        if (sig.lagPass) st.lagPassCount += 1;

        // ---------- 联合证据（维度 A × B）：突破 LR=45 上限的唯一途径 ----------
        // 维度 A 是纯秩统计量（上限 1/N）；维度 B 用人群基线（伤害条件概率）。
        // 二者近似独立，联合 LR ≈ N × 1/pDmgGivenNear ≈ 45 × 5.4 ≈ 243。
        {
          const dmgToTarget = c?.damageToTarget ?? 0;
          const jointHit = sig.top1 && dmgToTarget >= s.joint.dmgMin;
          const pJoint = p0Joint(sig.neighbours);
          st.jointMatches += 1;
          st.jointPList.push(pJoint);
          if (jointHit) st.jointCount += 1;
        }

        // 改动 10：局部行为累计（与定向性同一批场次，口径一致）
        st.dwellSec += sig.dwellSec;
        st.dwellEpisodes += sig.dwellEpisodes;
        if (sig.dwellShare !== null) {
          st.dwellShareSum += sig.dwellShare;
          st.dwellShareN += 1;
        }
        if (sig.closingMax > st.closingMax) st.closingMax = sig.closingMax;
        st.closeBySuspectTotal += sig.closeBySuspect;
        st.closeByTargetTotal += sig.closeByTarget;
        if (sig.towardRate !== null) {
          st.towardSum += sig.towardRate;
          st.towardN += 1;
        }
        st.turnFollow += sig.turnFollow;
      }

      st.llr += isContact ? gainHit : gainMiss;

      // SPRT 语义：一旦累积量跌到下界，原假设被接受，本段检验"结案"。
      // 若不归零，长期累积的负值会让这个人对未来的证据免疫（永远报不出来）。
      // 归零 = 下一次同场重新开始积累，这既符合检验语义，也让状态有界。
      const lower = Math.log(s.config.beta / (1 - s.config.alpha));
      if (st.firstAlarmAt === null && st.llr <= lower) {
        st.rejections = (st.rejections || 0) + 1;
        st.llr = 0;
      }

      if (st.llr > st.peakLlr) st.peakLlr = st.llr;

      // L1：单场直播内 3 局同场 + 2 次接触
      if (
        st.firstCandidateAt === null &&
        st.sessionMatches >= VERDICT_RULES.SAME_MATCHES_IN_SESSION &&
        st.sessionContacts >= VERDICT_RULES.CONTACT_MATCHES
      ) {
        st.firstCandidateAt = s.processed;
        events.push({
          type: 'candidate',
          userId: pid,
          nickname: st.nickname,
          matchIndex: s.processed,
          at: at || '',
          sessionMatches: st.sessionMatches,
          sessionContacts: st.sessionContacts,
          llr: st.llr,
        });
      }

      // L2 确认：**定向性检验**取代原先的 Λ 阈值
      // H0：目标只是他邻居中的普通一个 => 每场成为第一名概率 = 1/邻居数
      // 用 Poisson-二项分布精确算 P(X >= top1Count)，因为每场邻居数不同
      if (
        st.specMatches >= s.spec.minMatches &&
        st.pList.length === st.specMatches
      ) {
        st.specP = poissonBinomTail(st.top1Count, st.pList);
      }

      // 联合证据独立判定：**不要求 specMatches >= 3**。
      // 单场联合 LR ≈ 45 × (1/0.186) ≈ 243，两场 p ≈ 1.7e-5，
      // 已经低于 FWER 0.01 阈值 4.4e-4，所以第 2 次联合命中就该报警。
      if (st.jointMatches >= 2) {
        st.jointP = poissonBinomTail(st.jointCount, st.jointPList);
      }

      {
        const lagOk = st.lagPassCount >= s.spec.minLagPass;
        const jointAlarm =
          st.jointMatches >= s.joint.minHits && st.jointP < s.spec.alpha;
        const rankAlarm =
          st.specMatches >= s.spec.minMatches && st.specP < s.spec.alpha;
        if (st.firstAlarmAt === null && (jointAlarm || rankAlarm) && lagOk) {
          st.firstAlarmAt = s.processed;
          events.push({
            type: 'alarm',
            userId: pid,
            nickname: st.nickname,
            matchIndex: s.processed,
            at: at || '',
            llr: this.effLlr(st, now),
            matches: st.matches,
            contacts: st.contacts,
            top1Count: st.top1Count,
            specMatches: st.specMatches,
            specP: st.specP,
            jointCount: st.jointCount,
            jointMatches: st.jointMatches,
            jointP: st.jointP,
            lagPassCount: st.lagPassCount,
          });
        }
      }
    }

    return events;
  }

  /** 按有效 Λ 排序的快照 */
  /**
   * 统一的证据强度计算（snapshot 与 ingest 共用，避免"排序一套、判定另一套"）。
   *   LLR = max(LLR_top1, LLR_joint) + LLR_drop
   */
  llrOf(st: SuspectState): number {
    const n = st.specMatches;
    if (!n) return 0;
    const muTop = st.pList.length
      ? st.pList.reduce((a, b) => a + b, 0) / st.pList.length
      : 1;
    const muJoint = st.jointPList.length
      ? st.jointPList.reduce((x, y) => x + y, 0) / st.jointPList.length
      : 1;
    const llrPos = Math.max(
      postLlr(st.top1Count, n, muTop),
      st.jointMatches >= 2
        ? postLlr(st.jointCount, st.jointMatches, muJoint)
        : 0,
    );
    const muDrop =
      st.dropPList && st.dropPList.length
        ? st.dropPList.reduce((x, y) => x + y, 0) / st.dropPList.length
        : MU_DROP;
    return llrPos + postLlr(st.dropHitCount ?? 0, n, Math.max(muDrop, 0.01));
  }

  /** 榜单快照：全量计算 + 排序取前 N */
  snapshot(limit = 25): SuspectSnapshot[] {
    const snaps: SuspectSnapshot[] = [];
    for (const st of Object.values(this.state.suspects)) {
      snaps.push(this.buildSnapshot(st));
    }
    // 榜单按倍数排序（不饱和），同倍数再看分数与份额
    snaps.sort(
      (a, b) =>
        b.llr - a.llr || b.score - a.score || b.shareTarget - a.shareTarget,
    );
    return snaps.slice(0, limit);
  }

  /**
   * 只对指定玩家做快照，不排序。
   *
   * persist 只需要「本场与目标接触过的那几十人」，但原来用的是
   * snapshot(1e9) —— 每场都把全部 13 万嫌疑人算一遍再 filter 掉 99.9%。
   * 单场耗时因此随重建进度线性上涨（284ms → 1830ms），总体是 O(n²)。
   */
  snapshotOf(pids: Set<string>): SuspectSnapshot[] {
    const out: SuspectSnapshot[] = [];
    for (const pid of pids) {
      const st = this.state.suspects[pid];
      if (st) out.push(this.buildSnapshot(st));
    }
    return out;
  }

  /** 单个嫌疑人的指标计算（snapshot 与 snapshotOf 共用） */
  private buildSnapshot(st: SuspectState): SuspectSnapshot {
    const at = this.state.clockAt;
    const meanP0 = st.pList.length
      ? st.pList.reduce((a, b) => a + b, 0) / st.pList.length
      : 1;
    const totalSec = st.nearTargetSec + st.nearOthersSec;
    // 单一分数：排名维度与联合维度取较高者（都是"高于基线"的后验概率）
    const muTop = meanP0;
    const muJoint = st.jointPList.length
      ? st.jointPList.reduce((x, y) => x + y, 0) / st.jointPList.length
      : 1;
    const score = Math.max(
      postProbAbove(st.top1Count, st.specMatches, muTop),
      st.jointMatches >= 2
        ? postProbAbove(st.jointCount, st.jointMatches, muJoint)
        : 0,
    );
    // 证据强度（nats）= 排名/联合维度取较高者 + 落点维度（可加，实测互不替代）
    // 落点基线 8.63%（人群），单次落点重合 LR≈9，是当前最强也最"零成本"的一维。
    const llrTop1 = postLlr(st.top1Count, st.specMatches, muTop);
    const llrJoint =
      st.jointMatches >= 2
        ? postLlr(st.jointCount, st.jointMatches, muJoint)
        : 0;
    const llrPos = Math.max(llrTop1, llrJoint);
    // 说明：llr 与 llrOf() 必须等价（档位与排序同一口径）
    // 落点维度的零假设用**逐场基准的均值**（不是全局常数，也不是逐场累加）。
    // 实测（NOTES §23）：逐场累加 AP 49.3 < 均值基线 AP 51.2 —— 因为个别 μ 极低的
    // 冷门局会把 LLR 抬得过高，等于放大噪声；用均值既保留了"按场热门度归一化"，
    // 又不让单场极端值主导。
    const muDrop =
      st.dropPList && st.dropPList.length
        ? st.dropPList.reduce((x, y) => x + y, 0) / st.dropPList.length
        : MU_DROP;
    const llrDrop = postLlr(
      st.dropHitCount ?? 0,
      st.specMatches,
      Math.max(muDrop, 0.01),
    );
    const llr = llrPos + llrDrop;
    // 有效值 = 完整 llr × 自最后证据起的衰减。
    // 用 lastEvidenceAt（max，可交换）而不是 st.llr 的滚动缓存——
    // 滚动值依赖推进顺序，同一份数据换解析顺序会得到不同结果。
    const evidenceAt = st.lastEvidenceAt ?? st.llrAt;
    const eff =
      llr * this.decayFactor(Math.max(0, (at ?? evidenceAt) - evidenceAt));
    // 档位统一按 llr 切（与排序同一口径）。阈值来自人工标签实测（NOTES §24）：
    //   llr>=30 → 11 人 / 精度 73% ；llr>=15 → 19 人 / 精度 58% / 召回 52%
    // 统计显著性（specP/jointP）保留为证据字段，不再单独决定档位。
    const scoreAlarm = llr >= LLR_ALARM;
    const watching = llr >= LLR_WATCH;

    // ---- 击杀类硬规则：**最高只到 prelim**（规范 H7，见 NOTES §37）----
    // 为什么不再抬到 watch：
    //   ① 边际贡献几乎为零：互杀命中 78 人，其中 52 已被其它规则覆盖；独有的 26 人里
    //      只有 1 个人工标注（§37.2）。它主要是在重复"打过架"，不是"在盯你"；
    //   ② 语义不同：击杀类规则衡量的是交手，LLR 衡量的是定向性。两者混在同一个
    //      "中度可疑"里，用户无法区分"统计显著"与"只是杀过两次"；
    //   ③ 原名"互相击杀 2 次"与实现（同局>=2 且双向各>=1 杀）不一致，文档已更正。
    // 保留价值：作为**观察名单**的入口（人工扫一眼），不参与排序、不单独定性。
    const killRepeat = (st.kills ?? 0) >= VERDICT_RULES.KILL_REPEAT_MIN;
    const hardFarKills = (st.farKills ?? 0) >= VERDICT_RULES.FAR_KILL_MIN_COUNT;
    const mutualKill =
      (st.matches ?? 0) >= VERDICT_RULES.MUTUAL_KILL_MIN_MATCHES &&
      (st.kills ?? 0) >= 1 &&
      (st.deaths ?? 0) >= 1;

    // 圈外击杀：只在「已经被盯上」的人身上加一档。
    // 单独拿它抬 normal 会误伤——被毒圈逼着反击一枪也会命中这个判定。
    // 两种「已观测者的补充证据」，权重从高到低：
    //   活着登出（正常人不会在队友还活着时退） = 圈外击杀（甘愿掉血追人）
    //   > 用武器自杀（含少量掉线噪音，不参与抬档）
    const strongEvidence =
      (st.outOfZoneKills ?? 0) >= 1 || (st.logoutAfterTargets ?? 0) >= 1;

    // 预警层：两次落点重合 / 击杀类硬规则 → 只进观察名单（不是告警）
    const earlyDrop = st.earlyDropHits >= 2;
    const prelimByRule = earlyDrop || killRepeat || hardFarKills;
    const prelim = !scoreAlarm && prelimByRule;
    // 强意图信号可以把"观察名单"升到 watch；normal 不动
    const strongUpgrade = prelim && strongEvidence;

    const levelReasons: string[] = [];
    if (scoreAlarm) levelReasons.push('llr>=30');
    else if (watching) levelReasons.push('llr>=15');
    if (strongUpgrade) levelReasons.push('strong_intent');
    else if (prelim) {
      if (earlyDrop) levelReasons.push('early_drop');
      if (killRepeat) levelReasons.push('kill_repeat');
      if (hardFarKills) levelReasons.push('far_kill');
    }

    const level: SuspectSnapshot['level'] = scoreAlarm
      ? 'alarm'
      : watching || strongUpgrade
        ? 'watch'
        : prelim
          ? 'prelim'
          : 'normal';
    // 会话统计：按时间排序后重算连续段（与解析顺序无关）
    const times = st.matchTimes ?? [];
    // 旧状态没有 matchTimes，退回已存的值（不清零，避免展示突然变成 0）
    let sessionMatches = st.sessionMatches;
    let sessionContacts = st.sessionContacts;
    let maxSessionMatches = st.maxSessionMatches;
    if (times.length) {
      const sortedT = [...times].sort((a, b) => a.t - b.t);
      const gapMs = (this.state.gapMinutes ?? 90) * 60_000;
      let curM = 0;
      let curC = 0;
      for (let i = 0; i < sortedT.length; i++) {
        if (i === 0 || sortedT[i].t - sortedT[i - 1].t > gapMs) {
          curM = 0;
          curC = 0;
        }
        curM++;
        if (sortedT[i].contact) curC++;
        if (curM > maxSessionMatches) maxSessionMatches = curM;
      }
      sessionMatches = curM;
      sessionContacts = curC;
    }

    return {
      ...st,
      sessionMatches,
      sessionContacts,
      maxSessionMatches,
      score,
      llr,
      llrTop1,
      llrJoint,
      llrDrop,
      effLlr: eff,
      meanNeighbours: meanP0 > 0 ? 1 / meanP0 : 0,
      meanP0,
      shareTarget: totalSec > 0 ? st.nearTargetSec / totalSec : 0,
      meanLagRatio: st.lagRatioN > 0 ? st.lagRatioSum / st.lagRatioN : null,
      meanTowardRate: st.towardN > 0 ? st.towardSum / st.towardN : null,
      meanDwellShare:
        st.dwellShareN > 0 ? st.dwellShareSum / st.dwellShareN : null,
      approachShare:
        st.closeBySuspectTotal + st.closeByTargetTotal > 0
          ? st.closeBySuspectTotal /
            (st.closeBySuspectTotal + st.closeByTargetTotal)
          : null,
      level,
      levelReasons,
      ruleHits: { killRepeat, farKills: hardFarKills, mutualKill },
    };
  }

  /**
   * 状态体积控制。清理条件（同时满足）：
   *   1. 从未被确认（firstAlarmAt 为空）
   *   2. 有效 Λ <= 0（当前没有任何证据）
   *   3. 超过 maxIdleDays 没再出现
   * 满足这三条的人已被 SPRT 判为"无异常"，删掉不影响判定，只是省空间。
   */
  prune(maxIdleDays = 30): number {
    const at = this.state.clockAt;
    if (at === null) return 0;
    let removed = 0;
    for (const [pid, st] of Object.entries(this.state.suspects)) {
      if (st.firstAlarmAt !== null) continue;
      const idle = st.lastSeenAt ? at - Date.parse(st.lastSeenAt) : Infinity;
      if (idle > maxIdleDays * 86_400_000 && this.effLlr(st, at) <= 0) {
        delete this.state.suspects[pid];
        removed++;
      }
    }
    return removed;
  }
}
