#!/usr/bin/env node
/**
 * 迁移相关的共用逻辑（被 tools/migrate-deploy.mjs 和 tools/baseline-migrations.mjs 用）。
 *
 * 职责：
 *   · 从 package 里定位数据库文件（相对路径按 prisma/ 目录算，与 PrismaService 一致）
 *   · 读 prisma/migrations 下的迁移（名字 + sha256 校验和，与 Prisma 一致）
 *   · 解析 prisma/schema.prisma 的「表 → 列」形状（用于判断库有没有漂移）
 *   · 检查数据库处于哪种状态：空库 / 已基线化 / 有失败迁移 / 需要基线化 / 已漂移
 *   · 写基线记录（_prisma_migrations 建表 + 全部迁移标记为已应用）
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const MIGRATIONS_DIR = join(ROOT, 'prisma', 'migrations');
export const SCHEMA_FILE = join(ROOT, 'prisma', 'schema.prisma');
export const MIGRATIONS_TABLE = '_prisma_migrations';

/** 相对路径按 prisma/ 目录解析（Prisma 5 的语义；PrismaService / prisma.config.ts 都这么做） */
export function resolveDbPath(raw = process.env.DATABASE_URL || 'file:./dev.db') {
  if (!raw.startsWith('file:')) {
    throw new Error(`本项目只用 SQLite，DATABASE_URL 必须是 file: 形式，收到：${raw}`);
  }
  const rest = raw.slice('file:'.length);
  return isAbsolute(rest) ? rest : resolve(ROOT, 'prisma', rest);
}

export function readMigrations(dir = MIGRATIONS_DIR) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => {
      const abs = join(dir, name);
      return statSync(abs).isDirectory() && existsSync(join(abs, 'migration.sql'));
    })
    .sort()
    .map((name) => {
      const sql = readFileSync(join(dir, name, 'migration.sql'));
      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    });
}

const SCALAR_TYPES = new Set([
  'String',
  'Boolean',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'DateTime',
  'Json',
  'Bytes',
]);

/**
 * 解析 schema.prisma → Map<表名, Set<列名>>
 *
 * 够用就好：只认 model 块里的标量字段（关系字段不是列），@@map 覆盖表名，
 * 字段上的 @map 覆盖列名。
 */
export function readSchemaShape(file = SCHEMA_FILE) {
  const text = readFileSync(file, 'utf-8');
  const tables = new Map();
  // 注意：本仓库的 model 块**右花括号是缩进的**（`  }`），所以不能用 `^\}`
  for (const match of text.matchAll(/^model\s+(\w+)\s*\{([\s\S]*?)^[ \t]*\}/gm)) {
    const [, modelName, body] = match;
    const table = body.match(/@@map\("([^"]+)"\)/)?.[1] ?? modelName;
    const columns = new Set();
    for (const line of body.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('@@')) continue;
      const tokens = trimmed.split(/\s+/);
      if (tokens.length < 2) continue;
      const [, fieldType] = tokens;
      const bare = fieldType.replace(/[?[\]]/g, '');
      if (!SCALAR_TYPES.has(bare)) continue; // 关系字段 / 不认识的类型，不是列
      const column = trimmed.match(/@map\("([^"]+)"\)/)?.[1] ?? tokens[0];
      columns.add(column);
    }
    tables.set(table, columns);
  }
  return tables;
}

/**
 * 判断数据库状态。
 *
 * status:
 *   empty        —— 一张业务表都没有（新环境，正常迁移即可）
 *   ok           —— 已有迁移记录且没有失败的（正常增量）
 *   failed       —— 有迁移记录但存在未完成/失败的（必须人工处理，不能自动修）
 *   needs-baseline —— 表都在、结构对得上，但没有迁移记录（`db push` 建的老库）
 *   drifted      —— 缺表或缺列（库和代码不是同一版本，不能自动基线化）
 */
export function inspectDatabase(Database, dbPath, migrations = readMigrations()) {
  const db = new Database(dbPath, { readonly: true });
  try {
    const all = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name);
    const business = all.filter((t) => !t.startsWith('sqlite_') && t !== MIGRATIONS_TABLE);
    const hasMigrationsTable = all.includes(MIGRATIONS_TABLE);

    let applied = 0;
    let failed = 0;
    if (hasMigrationsTable) {
      applied = db
        .prepare(`SELECT COUNT(*) AS n FROM "${MIGRATIONS_TABLE}" WHERE finished_at IS NOT NULL`)
        .get().n;
      failed = db
        .prepare(`SELECT COUNT(*) AS n FROM "${MIGRATIONS_TABLE}" WHERE finished_at IS NULL`)
        .get().n;
    }

    // 和 schema 比：表在不在、列在不在
    const shape = readSchemaShape();
    const missingTables = [];
    const missingColumns = [];
    for (const [table, columns] of shape) {
      if (!business.includes(table)) {
        missingTables.push(table);
        continue;
      }
      const present = new Set(
        db.prepare(`PRAGMA table_info("${table}")`).all().map((c) => c.name),
      );
      const absent = [...columns].filter((c) => !present.has(c));
      if (absent.length > 0) missingColumns.push(`${table}(${absent.join(', ')})`);
    }

    let status;
    if (business.length === 0) status = 'empty';
    else if (failed > 0) status = 'failed';
    else if (applied > 0) status = 'ok';
    else if (missingTables.length > 0 || missingColumns.length > 0) status = 'drifted';
    else status = 'needs-baseline';

    return {
      status,
      businessTables: business.length,
      applied,
      failed,
      missingTables,
      missingColumns,
      pendingCount: migrations.length,
      hasMigrationsTable,
    };
  } finally {
    db.close();
  }
}

/** 把当前 prisma/migrations 全部标记为已应用（不动数据、不动表结构） */
export function writeBaseline(Database, dbPath, migrations = readMigrations()) {
  const db = new Database(dbPath);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS "${MIGRATIONS_TABLE}" (
      "id" TEXT PRIMARY KEY NOT NULL,
      "checksum" TEXT NOT NULL,
      "finished_at" DATETIME,
      "migration_name" TEXT NOT NULL,
      "logs" TEXT,
      "rolled_back_at" DATETIME,
      "started_at" DATETIME NOT NULL DEFAULT current_timestamp,
      "applied_steps_count" INTEGER NOT NULL DEFAULT 0
    )`);
    const now = Date.now(); // 引擎写的就是 epoch 毫秒
    const insert = db.prepare(
      `INSERT INTO "${MIGRATIONS_TABLE}"
         (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count)
       VALUES (?, ?, ?, ?, NULL, NULL, ?, 1)`,
    );
    db.transaction(() => {
      for (const m of migrations) insert.run(randomUUID(), m.checksum, now, m.name, now);
    })();
    return migrations.length;
  } finally {
    db.close();
  }
}
