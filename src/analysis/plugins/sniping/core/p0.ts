/**
 * 零假设表 v2：按「当场邻居数 × 对局模式」分箱，并向组均值 → 全局分层收缩。
 *
 * 为什么改（NOTES §50–§55）：
 *   v1 是单表 8 桶（nb 分箱），数据来自 2026-06~09。实测它在竞技对局上把 1,388 行
 *   预测成 17.2%、实际只有 2.9%（高估 6 倍），常规匹配也普遍高 1.3~2.5 倍。
 *   v2 用同一份数据重估，并给出「组 → 桶」两层收缩：小样本桶自动向组均值靠，
 *   没见过的组回落到全局，因此新增对局类型不需要再加第三张表。
 *
 * 数据来源：目标 #1 的 176,852 条**未标注**证据行（2026-12-03 重估，α=200）。
 * 每行注释里的 n / 实测率是拟合当时的样本量与观测值，改表时请同步更新注释。
 *
 * ⚠️ 这张表是**冻结**的：只在发版时用 `research/sniping/tools/gen-p0-table.js`
 *    重新生成（研究侧脚本，不在 `tools/`；口径见 `research/sniping/NOTES.md` §50–§55），
 *    不要在运行时按新数据重拟合 —— 否则同一场对局在不同时间处理会得到不同 p0，
 *    "解析不分先后、结果一致"（NOTES §59）的前提就被破坏了。
 */

/** 对局模式：竞技（competitive）与其他（official 等） */
export type P0Mode = 'official' | 'competitive';

/** 表版本：将来若再改表，改这里，便于日志与对比实验区分 */
export const P0_MODEL_VERSION = 'p0v2-2026-12';

/**
 * matchType → 模式。
 *
 * 目前分析器只放行 official / competitive（`RANKED_TYPE`），其余类型即使放进来，
 * 也会走 official 这一组；若以后要为某个新模式单独建组，在此加映射即可。
 */
export function p0ModeOf(matchType?: string | null): P0Mode {
  return matchType === 'competitive' ? 'competitive' : 'official';
}

type Bin = [number, number, number, number]; // [nbMin, nbMax, pTop1, pJoint]

/** [nbMin, nbMax, pTop1, pJoint] —— 已含向组均值的收缩 */
const P0_TABLE: Record<P0Mode, Bin[]> = {
  official: [
    [0, 30, 0.1246, 0.006193], // n=6,213  实测 top1 12.75% / joint 0.63%
    [30, 40, 0.081722, 0.003004], // n=20,346 实测 8.22% / 0.30%
    [40, 45, 0.031376, 0.004518], // n=35,371 实测 3.14% / 0.45%
    [45, 50, 0.028059, 0.003664], // n=50,481 实测 2.80% / 0.37%
    [50, 55, 0.022339, 0.003305], // n=34,809 实测 2.23% / 0.33%
    [55, 60, 0.015187, 0.003069], // n=15,673 实测 1.49% / 0.31%
    [60, 70, 0.012321, 0.001212], // n=9,463  实测 1.18% / 0.12%
    [70, Number.MAX_SAFE_INTEGER, 0.021391, 0.000938], // n=1,626 实测 1.97% / 0.06%
  ],
  competitive: [
    [0, 30, 0.033776, 0.004924], // n=551 实测 3.81% / 0.54%
    [30, 40, 0.022532, 0.003566], // n=837 实测 2.27% / 0.36%
    [40, 45, 0.02588, 0.005511], // n=471 实测 2.76% / 0.64%
    [45, 50, 0.013733, 0.00249], // n=482 实测 1.04% / 0.21%
    [50, 55, 0.00966, 0.001059], // n=459 实测 0.44% / 0.00%
    [55, 60, 0.016169, 0.002585], // n=70  实测 0.00% / 0.00%（小样本，收缩回组均值）
    // 60+ 无样本 → 落到下面 P0_GROUP.competitive
  ],
};

/** 组均值（收缩目标）：竞技 2,870 行 / 常规 173,982 行实测 */
const P0_GROUP: Record<P0Mode, [number, number]> = {
  official: [0.0353, 0.00356],
  competitive: [0.0218, 0.0035],
};

/** 全局兜底（未标注组，例如将来出现的第三种模式） */
export const P0_GLOBAL: [number, number] = [0.035063, 0.003562];

function pick(mode: P0Mode, nb: number): [number, number] {
  const table = P0_TABLE[mode] ?? P0_TABLE.official;
  for (const [lo, hi, pt, pj] of table)
    if (nb >= lo && nb < hi) return [pt, pj];
  return P0_GROUP[mode] ?? P0_GLOBAL;
}

/** 当场邻居数为 nb、该局为 mode 时，普通玩家命中 top1 的概率 */
export function p0Top1(nb: number, mode: P0Mode = 'official'): number {
  return pick(mode, nb)[0];
}

/** 同上，命中「top1 且伤害>=50」的概率 */
export function p0Joint(nb: number, mode: P0Mode = 'official'): number {
  return pick(mode, nb)[1];
}
