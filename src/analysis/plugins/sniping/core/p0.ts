/**
 * 零假设表 v3：按「当场邻居数 × 对局类型 × (solo | team)」分箱，并向组均值 → 全局分层收缩。
 *
 * 为什么改（research/sniping/ALGO-p0-v3.md，NOTES §68–§70）：
 *   v2 只按 match_type（official / competitive）分组，但 official 里混了 solo 和
 *   duo/squad：solo 的实测 top1 率 4.78%、team 只有 1.52%（3 倍多）。混合拟合导致
 *   对 solo 低估零假设、对 team 高估。v3 把分组键拆成：
 *     official/solo | official/team | competitive/team
 *   其余结构完全不变：邻居数 8 桶、α=200 两级收缩（桶→组均值→全局）、未建档的组
 *   （含缺 gameMode）回落到 P0_GLOBAL。
 *
 * 数据来源：目标 #1 的 192,040 条**未标注**证据行（2026-12-22 重估，α=200；
 * 已排除人工标注的 43 个 pid）。每行注释里的 n / 实测率是拟合当时的样本量与观测值，
 * 改表时请同步更新注释。
 *
 * ⚠️ 这张表是**冻结**的：只在发版时用 `research/sniping/tools/gen-p0-gm-table.js`
 *    重新生成（口径见 `research/sniping/NOTES.md` §68–§70），不要在运行时按新数据
 *    重拟合 —— 否则同一场对局在不同时间处理会得到不同 p0，
 *    "解析不分先后、结果一致"（NOTES §59）的前提就被破坏了。
 */

/** 零假设分组：对局类型 × (solo | team)，只给分析器放行的对局类型建档 */
export type P0Group = 'official/solo' | 'official/team' | 'competitive/team';

/** 表版本：将来若再改表，改这里，便于日志与对比实验区分 */
export const P0_MODEL_VERSION = 'p0v3-2026-12';

/**
 * (matchType, gameMode) → 零假设分组。
 *
 * - matchType 非 competitive 一律归 official（与分析器只放行这两类一致）；
 * - gameMode 以 solo 开头（含 solo-fpp）→ solo；其余（duo/squad/…）→ team；
 * - gameMode 缺失 → null（走 P0_GLOBAL 全局兜底，不会崩）；
 * - 未建档的组（如未来的 competitive/solo）→ null。
 */
export function p0GroupOf(
  matchType?: string | null,
  gameMode?: string | null,
): P0Group | null {
  const gm = String(gameMode ?? '');
  if (!gm) return null; // 缺 gameMode → 走到全局兜底
  const base = matchType === 'competitive' ? 'competitive' : 'official';
  const solo = /^solo/i.test(gm); // solo / solo-fpp 都算 solo
  const g = `${base}/${solo ? 'solo' : 'team'}` as P0Group;
  return g in P0_TABLE_V3 ? g : null; // 表里没有的组 → null → global
}

type Bin = [number, number, number, number]; // [nbMin, nbMax, pTop1, pJoint]

/** 全局兜底（192,040 行未标注：top1 3.42% / joint 0.36%） */
export const P0_GLOBAL: [number, number] = [0.034206, 0.003562];

/** 组均值（已向全局做 α=200 收缩；用作桶缺失时的先验） */
const P0_GROUP_MEAN: Record<P0Group, [number, number]> = {
  'official/solo': [0.047756, 0.005337], // n=111,615
  'official/team': [0.015224, 0.001014], // n=77,428
  'competitive/team': [0.02122, 0.003351], // n=2,997
};

/** [lo, hi, pTop1, pJoint] —— 已含「桶向组均值」的 α=200 收缩 */
const P0_TABLE_V3: Record<P0Group, Bin[]> = {
  'official/solo': [
    [0, 30, 0.124513, 0.010994], // n=2,262  raw 13.13% / 1.15%
    [30, 40, 0.177937, 0.00684], // n=7,997  raw 18.12% / 0.69%
    [40, 45, 0.039245, 0.005731], // n=27,206 raw 3.92% / 0.57%
    [45, 50, 0.035499, 0.004768], // n=40,296 raw 3.54% / 0.48%
    [50, 55, 0.032869, 0.00505], // n=23,578 raw 3.27% / 0.50%
    [55, 60, 0.028744, 0.00547], // n=7,125  raw 2.82% / 0.55%
    [60, 70, 0.035609, 0.003462], // n=2,708  raw 3.47% / 0.33%
    [70, Number.MAX_SAFE_INTEGER, 0.05529, 0.00166], // n=443    raw 5.87% / 0.00%
  ],
  'official/team': [
    [0, 30, 0.121834, 0.002995], // n=4,208  raw 12.69% / 0.31%
    [30, 40, 0.023883, 0.001018], // n=13,745 raw 2.40% / 0.10%
    [40, 45, 0.010389, 0.001489], // n=11,355 raw 1.03% / 0.15%
    [45, 50, 0.004876, 0.000748], // n=14,780 raw 0.47% / 0.07%
    [50, 55, 0.003549, 0.000696], // n=14,466 raw 0.34% / 0.07%
    [55, 60, 0.004696, 0.000997], // n=10,031 raw 0.45% / 0.10%
    [60, 70, 0.003222, 0.000283], // n=7,572  raw 0.29% / 0.03%
    [70, Number.MAX_SAFE_INTEGER, 0.007508, 0.000818], // n=1,271  raw 0.63% / 0.08%
  ],
  'competitive/team': [
    [0, 30, 0.032573, 0.004736], // n=575    raw 3.65% / 0.52%
    [30, 40, 0.021683, 0.003424], // n=872    raw 2.18% / 0.34%
    [40, 45, 0.026364, 0.005304], // n=492    raw 2.85% / 0.61%
    [45, 50, 0.012947, 0.002339], // n=514    raw 0.97% / 0.19%
    [50, 55, 0.009264, 0.000994], // n=474    raw 0.42% / 0.00%
    [55, 60, 0.015719, 0.002482], // n=70     raw 0.00% / 0.00%
    // nb ≥ 60：无样本，走 P0_GROUP_MEAN['competitive/team']
  ],
};

/** 查表顺序：桶 → 组均值 → 全局兜底（与 v2 一致） */
function pick(group: P0Group | null | undefined, nb: number): [number, number] {
  if (group) {
    const table = P0_TABLE_V3[group];
    if (table) {
      for (const [lo, hi, pt, pj] of table) {
        if (nb >= lo && nb < hi) return [pt, pj];
      }
      return P0_GROUP_MEAN[group];
    }
  }
  return P0_GLOBAL;
}

export function p0Top1(nb: number, group?: P0Group | null): number {
  return pick(group, nb)[0];
}

export function p0Joint(nb: number, group?: P0Group | null): number {
  return pick(group, nb)[1];
}
