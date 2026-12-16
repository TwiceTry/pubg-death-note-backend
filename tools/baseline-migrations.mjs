#!/usr/bin/env node
/**
 * 手动基线化：把 `prisma/migrations/` 下的迁移全部标记为「已应用」。
 *
 * **正常情况下你不需要跑它** —— `tools/migrate-deploy.mjs`（容器启动时）碰到
 * 「有表、没迁移记录」的老库会自动基线化一次。这个脚本用于：
 *
 *   · 想在启动前先看看会写什么（默认 dry-run）
 *   · 自动路径被 `AUTO_BASELINE=0` 关掉了
 *   · 排障：想知道库和 schema 到底差在哪
 *
 * 用法：
 *   bun tools/baseline-migrations.mjs           # 只看
 *   bun tools/baseline-migrations.mjs --apply   # 真写
 *
 * 容器里（运行镜像为 Bun，无 node 命令）：
 *   docker compose run --rm --entrypoint bun pubg-death-note \
 *     tools/baseline-migrations.mjs --apply
 *
 * 安全边界：只有「schema 里的表 + 列都在库里」才允许写。缺表/缺列 → 拒绝
 * （那种情况说明库是旧版本代码建的，基线化会把差异掩盖成「已是最新」）。
 */
import { existsSync } from 'node:fs';
import Database from 'better-sqlite3';
import {
  inspectDatabase,
  readMigrations,
  resolveDbPath,
  writeBaseline,
} from './lib/migrations.mjs';

const apply = process.argv.includes('--apply');
const dbPath = resolveDbPath();

if (!existsSync(dbPath)) {
  console.error(`数据库文件不存在：${dbPath}`);
  process.exit(1);
}

const migrations = readMigrations();
const state = inspectDatabase(Database, dbPath, migrations);

console.log(`数据库：${dbPath}`);
console.log(`业务表 ${state.businessTables} 张；迁移目录 ${migrations.length} 个`);
console.log(`已有迁移记录：${state.applied} 条（未完成 ${state.failed} 条）`);
console.log(`状态：${state.status}`);

if (state.status === 'ok') {
  console.log('\n已经是最新的迁移记录，不需要基线化。');
  process.exit(0);
}
if (state.status === 'empty') {
  console.log('\n库是空的 —— 不需要基线化，直接启动即可（迁移会把表建好）。');
  process.exit(0);
}
if (state.status === 'failed') {
  console.error(
    `\n✗ 有 ${state.failed} 条未完成的迁移记录。必须先人工处理（恢复备份 / 删库重来），` +
      '基线化解决不了。',
  );
  process.exit(1);
}
if (state.status === 'drifted') {
  console.error('\n✗ 库结构和 schema 对不上，拒绝基线化（会把版本差异掩盖掉）：');
  if (state.missingTables.length > 0) console.error(`  缺表：${state.missingTables.join(', ')}`);
  if (state.missingColumns.length > 0) console.error(`  缺列：${state.missingColumns.join('; ')}`);
  console.error(
    '\n  先看清楚差在哪：\n' +
      '  npx prisma migrate diff --from-url <库路径> --to-schema prisma/schema.prisma --script',
  );
  process.exit(1);
}

// needs-baseline
if (!apply) {
  console.log(`\n[dry-run] 将把 ${migrations.length} 个迁移标记为已应用：`);
  for (const m of migrations) console.log(`  · ${m.name}`);
  console.log('\n确认无误后加 --apply 真写。');
  process.exit(0);
}

const count = writeBaseline(Database, dbPath, migrations);
console.log(`\n✓ 已写入 ${count} 条基线记录。现在启动迁移是 no-op，后续新迁移照常增量。`);
