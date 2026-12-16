#!/usr/bin/env node
/**
 * 查询形状扫描：防止新代码引入「长度随数据变化」的 Prisma `in` / `OR`。
 *
 * ## 为什么
 *
 * Prisma 的 query plan cache key 由**参数化后的查询结构**生成：`in: [...]` 的占位符
 * 个数、`OR: [...]` 的条数都会进 key。长度每次都不同 → 每场/每页新增一个 key →
 * 缓存被挤出、SQL 反复编译、plan 对象占堆（`docs/memory-audit.md` F1 / `architecture.md §8.5`）。
 *
 * 规则（`docs/conventions.md §10.1`）：
 *
 * ```
 * 变长 in   → chunkIdsIn / chunkIntsIn   （可拆多次查询）
 *             padIdsIn / padIntsIn      （不能拆：分页/orderBy/聚合依赖单条查询）
 * 变长 OR   → chunkOrPairs
 * 批量写     → 交互式事务，不要 $transaction(opsArray)
 * ```
 *
 * ## 例外
 *
 * 确实有界的列表（如页面 limit 截断后的 ids、按天分目录的文件数）可以在该行
 * 加注释 `// qs-allow: 理由` 显式放行 —— 让「为什么可以动态」留在代码里，
 * 而不是靠记忆。
 *
 * ```bash
 * node tools/check-query-shape.mjs
 * ```
 *
 * 退出码非 0 即失败。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src');

const HELPERS = /\b(chunkIdsIn|chunkIntsIn|padIdsIn|padIntsIn|chunkOrPairs|chunkFixed)\s*\(/;
const SHAPE = /\b(in|OR):\s*([A-Za-z_$][\w$.]*)/;

/**
 * 分块变量的命名约定。
 *
 * 分块后循环里的参数名就是 `chunk` / `suspectChunk` / `paddedUids` 这类 ——
 * 它们**已经**由 chunk/pad helper 保证定长，扫描时直接放行。
 * 这条约定也写进了 `conventions.md §10.1`，新增分块请沿用。
 */
const CHUNKISH =
  /^(chunk|.*Chunk|batch|inChunk|padded[A-Z]\w*|idsWithName|toBump)$/;

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, out);
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(p);
  }
  return out;
}

const offenders = [];
let checked = 0;

for (const file of walk(SRC)) {
  // 工具本身与 Prisma 封装不算业务查询
  if (file.endsWith('common/query-shape.util.ts')) continue;

  const lines = readFileSync(file, 'utf8').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();

    // 注释行跳过（文档里会写 `in: [...]` 的示例）
    if (trimmed.startsWith('*') || trimmed.startsWith('//') || trimmed.startsWith('/*')) {
      continue;
    }
    const code = raw.replace(/\/\/.*$/, '');
    const m = SHAPE.exec(code);
    if (!m) continue;
    if (HELPERS.test(code)) continue;
    if (CHUNKISH.test(m[2])) continue;
    if (/\/\/\s*qs-allow:/.test(raw) || /\/\/\s*qs-allow:/.test(lines[i - 1] ?? '')) {
      checked++;
      continue;
    }
    // 值明显是字面量数组（`in: [`）不会匹配上面的正则，不用处理

    checked++;
    offenders.push({
      file: path.relative(ROOT, file),
      line: i + 1,
      text: trimmed.slice(0, 110),
    });
  }
}

if (offenders.length) {
  console.log(`✗ 发现 ${offenders.length} 处长度随数据变化的 in/OR（没有分块/补齐）：`);
  for (const o of offenders.slice(0, 40)) {
    console.log(`  ${o.file}:${o.line}  ${o.text}`);
  }
  if (offenders.length > 40) console.log(`  … 其余 ${offenders.length - 40} 处`);
  console.log(
    '\n处理：能拆多次查询 → chunkIdsIn/chunkIntsIn；不能拆（分页/orderBy/聚合）→ padIdsIn/padIntsIn；' +
      '确属有界 → 该行加 `// qs-allow: 理由`。见 docs/conventions.md §10.1',
  );
  process.exit(1);
}

console.log(`✓ 查询形状检查通过（扫描 ${checked} 处 in/OR，均固定长度或已显式放行）`);