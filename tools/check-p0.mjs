#!/usr/bin/env node
/**
 * 零假设表 v3 快照校验（research/sniping/ALGO-p0-v3.md §6）。
 *
 * 2026-12-22：p0 分组键从 match_type 改成 match_type × (solo|team)。
 * 这张表是**冻结**的（同一场对局不同时间处理必须得到同一 p0），任何无意改数
 * 都会让线上 LLR / 档位静默漂移 —— 用最小断言把关键值钉住。
 *
 * ```bash
 * bun tools/check-p0.mjs     # 直接 import TS 源码，需要 Bun
 * ```
 * 退出码非 0 即失败。
 */
if (!globalThis.Bun) {
  console.error('check-p0 需要 bun 运行（直接 import TS 源码）：bun tools/check-p0.mjs');
  process.exit(2);
}

const p0 = await import('../src/analysis/plugins/sniping/core/p0.ts');

let failed = 0;
const eq = (name, got, want) => {
  const ok = Object.is(got, want) || got === want;
  console.log(`${ok ? '✓' : '✗'} ${name} = ${JSON.stringify(got)}${ok ? '' : `（期望 ${JSON.stringify(want)}）`}`);
  if (!ok) failed++;
};

eq('P0_MODEL_VERSION', p0.P0_MODEL_VERSION, 'p0v3-2026-12');

// 分组函数
eq("p0GroupOf('official','solo')", p0.p0GroupOf('official', 'solo'), 'official/solo');
eq("p0GroupOf('official','solo-fpp')", p0.p0GroupOf('official', 'solo-fpp'), 'official/solo');
eq("p0GroupOf('official','squad')", p0.p0GroupOf('official', 'squad'), 'official/team');
eq("p0GroupOf('competitive','squad')", p0.p0GroupOf('competitive', 'squad'), 'competitive/team');
eq("p0GroupOf('official','')", p0.p0GroupOf('official', ''), null);
eq("p0GroupOf('official', null)", p0.p0GroupOf('official', null), null);
eq("p0GroupOf('competitive','solo')", p0.p0GroupOf('competitive', 'solo'), null);

// 查表：桶命中 / 半开区间 / 组均值回退 / 全局兜底
eq("p0Top1(20,'official/solo')", p0.p0Top1(20, 'official/solo'), 0.124513);
eq("p0Top1(42,'official/team')", p0.p0Top1(42, 'official/team'), 0.010389);
eq("p0Top1(42,'competitive/team')", p0.p0Top1(42, 'competitive/team'), 0.026364);
eq("p0Top1(20,'competitive/team')", p0.p0Top1(20, 'competitive/team'), 0.032573);
eq("p0Joint(20,'official/solo')", p0.p0Joint(20, 'official/solo'), 0.010994);
eq("p0Top1(20, null)", p0.p0Top1(20, null), 0.034206);
eq("p0Top1(20)", p0.p0Top1(20), 0.034206);
eq("p0Top1(65,'competitive/team')", p0.p0Top1(65, 'competitive/team'), 0.02122);
eq("p0Joint(65,'competitive/team')", p0.p0Joint(65, 'competitive/team'), 0.003351);
eq("p0Top1(30,'official/solo')", p0.p0Top1(30, 'official/solo'), 0.177937);
eq("p0Top1(29.9,'official/solo')", p0.p0Top1(29.9, 'official/solo'), 0.124513);
eq("p0Top1(80,'official/solo')", p0.p0Top1(80, 'official/solo'), 0.05529);
eq("p0Joint(20, null)", p0.p0Joint(20, null), 0.003562);

if (failed) {
  console.error(`\n✗ ${failed} 项失败`);
  process.exit(1);
}
console.log('\n全部通过：p0 表冻结值符合 ALGO-p0-v3 §6');
