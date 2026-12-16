#!/usr/bin/env node
/**
 * 算法双副本分叉巡检：`research/sniping/src`（前沿）vs `src/analysis/plugins/sniping/core`（生产）。
 *
 * ## 背景
 *
 * 研究侧跑实验/回放/参数搜索，需要比生产更快地改算法；生产侧只接受
 * 「复核过的稳定子集」。这**不是**同步副本，而是有意的分叉
 * （`docs/architecture.md`「算法双副本」一节）。
 *
 * ## 注意：`/research` 在 `.gitignore` 里
 *
 * 所以本脚本在**没有 research 目录**的机器（CI / 生产 clone）上必须能跑：
 * 目录不存在时打印说明并退出 0。研究目录里的 `tools/diff-core.mjs -v`
 * 是本地看逐行差异用的，不进仓库。
 *
 * ## 断言什么
 *
 * 1. **契约文件必须逐字节一致**：`interfaces.ts` / `types.ts` 定义信号结构
 *    与对外接口；两边不同 = 同一份遥测产出两种数据结构 → 失败。
 * 2. **生产侧不能悄悄多出算法文件**（未在 `PROD_ONLY_OK` 登记）→ 失败。
 * 3. 其余文件只报告漂移（研究领先是设计目标）。
 *
 * ```bash
 * node tools/check-algo-fork.mjs
 * ```
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESEARCH = path.join(ROOT, 'research/sniping/src');
const PROD = path.join(ROOT, 'src/analysis/plugins/sniping/core');

if (!existsSync(RESEARCH)) {
  console.log(
    '! 未找到 research/sniping/src（`/research` 被 .gitignore 排除），跳过算法分叉检查。',
  );
  console.log('  需要时把研究目录放回仓库根目录再跑。');
  process.exit(0);
}

/** 两边必须逐字节一致的契约文件 */
const CONTRACT = ['interfaces.ts', 'types.ts'];

/** 生产侧独有的文件 → 说明（不是错误，但要在 docs/architecture.md 登记） */
const PROD_ONLY_OK = new Map([
  ['p0.ts', '研究侧拆成 p0-hier.ts / p0-modes.ts（前沿细分）'],
]);

let failed = 0;
const fail = (msg) => {
  console.log(`✗ ${msg}`);
  failed++;
};

const tsFiles = (dir) =>
  readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'))
    .sort();

const researchFiles = tsFiles(RESEARCH);
const prodFiles = tsFiles(PROD);
const shared = researchFiles.filter((f) => prodFiles.includes(f));

const lineCount = (p) => readFileSync(p, 'utf8').split('\n').length;

/** 差异行数：任一侧独有的非空行计一次（与人工 diff 口径接近） */
function changedLines(a, b) {
  const norm = (p) =>
    readFileSync(p, 'utf8')
      .split('\n')
      .map((l) => l.replace(/\s+$/, ''))
      .filter(Boolean);
  const A = norm(a);
  const B = norm(b);
  const sa = new Set(A);
  const sb = new Set(B);
  let n = 0;
  for (const l of A) if (!sb.has(l)) n++;
  for (const l of B) if (!sa.has(l)) n++;
  return n;
}

console.log(
  '算法副本对照（research/sniping/src → src/analysis/plugins/sniping/core）\n',
);
console.log('| 文件 | research | 生产 | 差异行 |');
console.log('|---|---:|---:|---:|');
for (const f of shared) {
  const diff = changedLines(path.join(RESEARCH, f), path.join(PROD, f));
  console.log(
    `| ${f} | ${lineCount(path.join(RESEARCH, f))} | ${lineCount(path.join(PROD, f))} | ${diff} |`,
  );
  if (CONTRACT.includes(f) && diff !== 0) {
    fail(`契约文件 ${f} 两边不一致（${diff} 行）—— 信号结构/接口必须同一份`);
  }
}

const researchOnly = researchFiles.filter((f) => !prodFiles.includes(f));
const prodOnly = prodFiles.filter((f) => !researchFiles.includes(f));

if (researchOnly.length) {
  console.log(`\n仅研究侧（前沿实现，正常）：${researchOnly.join(', ')}`);
}
for (const f of prodOnly) {
  const note = PROD_ONLY_OK.get(f);
  if (note) console.log(`✓ 仅生产侧：${f} —— ${note}`);
  else fail(`生产侧出现研究侧没有的算法文件：${f}（第三份实现的苗头）`);
}

console.log(
  '\n分叉是有意的：研究=前沿、生产=稳定子集；同步方向只有 research → 生产。',
);

if (failed) {
  console.log(`\n失败：${failed} 项`);
  process.exit(1);
}
console.log('\n✓ 契约文件一致；其余漂移属于设计内');