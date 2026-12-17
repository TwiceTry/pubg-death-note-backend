#!/usr/bin/env node
/**
 * 「业务代码里没有 raw SQL」守门（`docs/architecture.md §1.2`）。
 *
 * 2026-11 把 37 处业务 raw SQL 全部改成 Prisma ORM，目的是换数据库时
 * 业务代码零改动。但改完之后没有任何机制阻止**新增**——2026-12-17 我就在
 * 名册统计和插件总览里又写了 5 处 `$queryRawUnsafe` / `rawQuery`，
 * 直到 review 才被发现。
 *
 * 这个脚本把「存量例外」显式登记成白名单，新增即失败。
 *
 * ```bash
 * node tools/check-no-raw-sql.mjs
 * ```
 *
 * ## 白名单怎么加
 *
 * 只有**真的无法用 Prisma 表达**时才加，并且必须在代码里写清原因：
 * - 跨表 `COUNT(DISTINCT x)`（Prisma 没有 count-distinct）
 * - 两表之间没有 Prisma 关系（历史遗留的字符串关联），JOIN 比多次查询清楚
 *
 * 能用 ORM 表达的一律改掉 —— 常见的替代：
 * | 想要 | 用 |
 * |---|---|
 * | `COUNT(DISTINCT nickname) > 1` | 物化列（如 `users.nickname_changes`） |
 * | `IN (子查询)` | 拆成两次查询 + 分块 `in` |
 * | `SUM(CASE WHEN ...)` | 两次 `groupBy` 各带一个 where |
 * | `EXISTS (...)` | `relation filter some` |
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

/** 存量例外：文件 → 允许出现次数（每处都要有注释说明为什么不能改） */
const WHITELIST = {
  // 两表没有 Prisma 关系（字符串手工关联），三条 JOIN 一次查完更清楚
  'src/analysis/analysis-runner.service.ts': 1,
  // 跨表 COUNT(DISTINCT user_id) 与另一次计数对比，ORM 表达不了
  'src/match/pipeline.service.ts': 1,
  // killStats：两表 UNION 后按人聚合 + COUNT(DISTINCT match_id)
  'src/analysis/plugin-overview.service.ts': 2,
  // 术语回填：`INSERT ... ON CONFLICT DO UPDATE SET count = count + excluded.count`
  // 是原子累加，Prisma upsert 只能读-改-写（有竞态且逐条重编译）
  'src/analysis/plugins/glossary/glossary.analyzer.ts': 3,
};

/** 不算违规：PrismaService 自己就是包装层 */
const SKIP = new Set(['src/prisma/prisma.service.ts']);

const PATTERNS = [
  /\$queryRawUnsafe\s*[<(]/g,
  /\$executeRawUnsafe\s*[<(]/g,
  /\brawQuery\s*[<(]/g,
  /\brawExecute\s*\(/g,
];

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p));
    else if (name.endsWith('.ts')) out.push(p);
  }
  return out;
}

let failed = 0;
const rows = [];

for (const abs of walk(SRC)) {
  const rel = path.relative(ROOT, abs).split(path.sep).join('/');
  if (SKIP.has(rel)) continue;
  const text = readFileSync(abs, 'utf8');
  const lines = text.split('\n');

  let hits = 0;
  const where = [];
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text))) {
      // 忽略纯注释行（文档里会提到 rawQuery）
      const lineNo = text.slice(0, m.index).split('\n').length;
      const line = lines[lineNo - 1] ?? '';
      if (/^\s*(\*|\/\/|\/\*)/.test(line)) continue;
      hits++;
      where.push(lineNo);
    }
  }
  if (!hits) continue;
  rows.push({ rel, hits, where, allowed: WHITELIST[rel] ?? 0 });
}

for (const r of rows) {
  const okFile = r.hits <= r.allowed;
  console.log(
    `${okFile ? '✓' : '✗'} ${r.rel} — ${r.hits} 处（允许 ${r.allowed}）` +
      (r.hits ? ` 行 ${r.where.join(',')}` : ''),
  );
  if (!okFile) failed++;
}

// 白名单里登记了但代码里已经没有的，提示清理
for (const [rel, allowed] of Object.entries(WHITELIST)) {
  const found = rows.find((r) => r.rel === rel);
  if (!found || found.hits < allowed) {
    console.log(`· ${rel} 的白名单可下调（当前登记 ${allowed}，实际 ${found?.hits ?? 0}）`);
  }
}

const total = rows.reduce((n, r) => n + r.hits, 0);
const allowedTotal = Object.values(WHITELIST).reduce((n, v) => n + v, 0);
console.log(`\n业务代码 raw SQL：${total} 处（白名单上限 ${allowedTotal}）`);

if (failed) {
  console.log(`\n${failed} 个文件超出白名单 —— 新增的 raw SQL 请改成 ORM，`);
  console.log('确实无法表达时，在 WHITELIST 里登记并在代码里写清原因。');
  process.exit(1);
}
console.log('全部通过');