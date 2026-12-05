#!/usr/bin/env node
/**
 * 给「表结构已经是最新、但没有 `_prisma_migrations` 记录」的老库做基线化。
 *
 * ## 背景
 *
 * 2026-12-05 之前的历史迁移链**不能从空库重放**（缺 `task_items` 的建表步骤），
 * 而现网/开发库都是 `prisma db push` 建出来的，压根没有 `_prisma_migrations` 表。
 * 于是启动迁移对老库报 `P3005 The database schema is not empty`、对空库报
 * `no such table: task_items` —— 两头都起不来。
 *
 * 现在那条链已经 squash 成一个基线迁移 `20261205000000_baseline`
 * （= `prisma migrate diff --from-empty` 的产物，历史迁移归档在
 * `prisma/migrations-archive/`）。于是只剩一件事：**告诉老库「基线已经应用过」**。
 * 这个脚本就干这个 —— 把 `prisma/migrations/` 下的迁移全部写进
 * `_prisma_migrations`（现在只有一条），之后启动迁移变成 no-op，
 * 后续新增的迁移正常增量应用。
 *
 * ## 它会先校验
 *
 * 只有「schema.prisma 里的表名 ⊆ 库里的表名」才允许写入 —— 否则说明库和代码
 * 不是同一个版本（少了某张表），基线化会把差异掩盖掉，比不做更糟。
 * ⚠️ 只比表名，不比列：列级差异它看不出来。
 *
 * ## 用法
 *
 *   DATABASE_URL=file:/app/data/dev.db node tools/baseline-migrations.mjs          # 只看
 *   DATABASE_URL=file:/app/data/dev.db node tools/baseline-migrations.mjs --apply  # 真写
 *
 * 容器里：
 *
 *   docker compose run --rm --entrypoint node pubg-death-note \
 *     tools/baseline-migrations.mjs --apply
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const apply = process.argv.includes('--apply');
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS_DIR = join(ROOT, 'prisma', 'migrations');
const SCHEMA = join(ROOT, 'prisma', 'schema.prisma');

/** 与 PrismaService / prisma.config.ts 一致：相对路径按 prisma/ 目录算 */
function resolveDbPath() {
  const raw = process.env.DATABASE_URL || 'file:./dev.db';
  if (!raw.startsWith('file:')) {
    throw new Error(`只支持 file: 形式的 SQLite 路径，收到：${raw}`);
  }
  const rest = raw.slice('file:'.length);
  return isAbsolute(rest) ? rest : resolve(ROOT, 'prisma', rest);
}

const dbPath = resolveDbPath();
if (!existsSync(dbPath)) {
  console.error(`数据库文件不存在：${dbPath}`);
  process.exit(1);
}

const schemaTables = new Set(
  [...readFileSync(SCHEMA, 'utf-8').matchAll(/@@map\("([^"]+)"\)/g)].map((m) => m[1]),
);

const migrations = readdirSync(MIGRATIONS_DIR)
  .filter((name) => {
    const dir = join(MIGRATIONS_DIR, name);
    return statSync(dir).isDirectory() && existsSync(join(dir, 'migration.sql'));
  })
  .sort();

const db = new Database(dbPath, { readonly: !apply });
const tables = new Set(
  db
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((r) => r.name),
);

console.log(`数据库：${dbPath}`);
console.log(`schema 里的表：${schemaTables.size} 个；库里：${tables.size} 个`);
console.log(`迁移目录：${migrations.length} 个`);

// ---- 1. 已经基线化过？---------------------------------------------------
let recorded = 0;
if (tables.has('_prisma_migrations')) {
  recorded = db.prepare('SELECT COUNT(*) AS n FROM "_prisma_migrations"').get().n;
  if (recorded > 0) {
    console.log(`已经基线化过（_prisma_migrations 有 ${recorded} 行），不需要再做。`);
    const failed = db
      .prepare('SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NULL')
      .all();
    if (failed.length > 0) {
      console.log('⚠️ 其中有未完成的迁移（failed）：', failed.map((f) => f.migration_name));
      console.log('   需要先处理掉这些记录（删除对应行后重试，或恢复备份），否则启动会一直报 failed migrations。');
    }
    db.close();
    process.exit(0);
  }
}

// ---- 2. 库里的表必须覆盖 schema 的表 -------------------------------------
const missing = [...schemaTables].filter((t) => !tables.has(t));
if (missing.length > 0) {
  console.error(
    `\n✗ 库缺少 ${missing.length} 张 schema 里的表：${missing.join(', ')}\n` +
      '  说明这个库和当前代码不是同一版本 —— 拒绝基线化（会把差异掩盖掉）。\n' +
      '  如果这是全新环境，先建表：`npx prisma db push`，再回来跑本脚本。',
  );
  db.close();
  process.exit(1);
}

// ---- 3. 写入 -------------------------------------------------------------
const now = Date.now(); // 引擎写的就是 epoch 毫秒
const rows = migrations.map((name) => ({
  name,
  checksum: createHash('sha256')
    .update(readFileSync(join(MIGRATIONS_DIR, name, 'migration.sql')))
    .digest('hex'),
}));

if (!apply) {
  console.log(`\n[dry-run] 将把 ${rows.length} 个迁移标记为已应用：`);
  for (const r of rows.slice(0, 3)) console.log(`  · ${r.name}`);
  console.log(`  · …（共 ${rows.length} 个）`);
  console.log('\n确认无误后加 --apply 真写。');
  db.close();
  process.exit(0);
}

db.exec(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "checksum" TEXT NOT NULL,
  "finished_at" DATETIME,
  "migration_name" TEXT NOT NULL,
  "logs" TEXT,
  "rolled_back_at" DATETIME,
  "started_at" DATETIME NOT NULL DEFAULT current_timestamp,
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0
)`);

const insert = db.prepare(
  `INSERT INTO "_prisma_migrations"
     (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
   VALUES (?, ?, ?, ?, NULL, NULL, ?, 1)`,
);
db.transaction(() => {
  for (const r of rows) insert.run(randomUUID(), r.checksum, now, r.name, now);
})();
db.close();

console.log(`\n✓ 已写入 ${rows.length} 条基线记录。现在启动迁移会是 no-op。`);
