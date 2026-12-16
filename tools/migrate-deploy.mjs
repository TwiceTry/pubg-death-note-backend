#!/usr/bin/env node
/**
 * `prisma migrate deploy` 的等价物，**不需要 prisma CLI**。容器启动时自动跑。
 *
 * 为什么不用 CLI：`prisma` 那棵树约 220~243MB，`@prisma/client` 对它有 optional peer，
 * 会被算进生产依赖；而它又砍不动（`prisma/build/cli.js` import 时就 require
 * `@prisma/studio-core` / `@prisma/dev`）。但真正干活的是 `@prisma/engines` 里的
 * **schema-engine 二进制**（23MB），CLI 只是把迁移目录读成结构体、走 stdio
 * JSON-RPC 发给它。这里就只做这一步。
 *
 * 协议（从 cli.js 的 `applyMigrations` 调用反推，版本随 package-lock 固定）：
 *
 *   schema-engine --datamodels <schema.prisma> --datasource '{"tag":"Url","url":"file:..."}'
 *   → {"jsonrpc":"2.0","id":1,"method":"applyMigrations","params":{
 *        "migrationsList": {
 *          "baseDir":  <migrations 目录>,
 *          "lockfile": { "path": "migration_lock.toml", "content": <文件内容> },
 *          "migrationDirectories": [
 *            { "path": "<目录名>",
 *              "migrationFile": { "path": "migration.sql",
 *                                 "content": { "tag": "ok", "value": <SQL> } } }, …
 *          ],
 *          "shadowDbInitScript": ""
 *        },
 *        "filters": [[], []]   // SchemaFilter（externalTables / externalEnums）
 *      }}
 *
 * 引擎会反向发 `print` 请求（进度输出），**必须回一个 result**，否则它会一直等。
 *
 * ## 老库自动基线化
 *
 * 2026-12-05 之前的库都是 `prisma db push` 建的，没有 `_prisma_migrations` ——
 * 直接跑迁移会 `P3005 The database schema is not empty`。为了「`docker compose up -d`
 * 一条命令搞定」，这里遇到 P3005 会：
 *
 *   1. 检查库结构是否和 schema 对得上（表 + 列）
 *   2. 对得上 → 自动写基线记录（把现有迁移标记为已应用）→ 重开引擎重试一次
 *   3. 对不上 → 拒绝，并列出缺哪些表/列（**绝不**掩盖版本差异）
 *
 * 关掉这个行为：`AUTO_BASELINE=0`。
 * 有未完成/失败的迁移记录时**不会**自动修 —— 那必须人工判断（恢复备份或删库重来）。
 *
 * 环境变量：DATABASE_URL（file: 相对路径按 prisma/ 目录解析，与 prisma.config.ts 一致）
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  MIGRATIONS_DIR,
  ROOT,
  SCHEMA_FILE,
  inspectDatabase,
  readMigrations,
  resolveDbPath,
  writeBaseline,
} from './lib/migrations.mjs';

const SCHEMA = SCHEMA_FILE;

function findSchemaEngine() {
  // 运行镜像里它被单独拷到 <root>/engines/（23MB）；本地开发时从 node_modules 找同一份
  for (const dir of [join(ROOT, 'engines'), join(ROOT, 'node_modules', '@prisma', 'engines')]) {
    if (!existsSync(dir)) continue;
    const bin = readdirSync(dir).find((f) => f.startsWith('schema-engine-'));
    if (bin) return join(dir, bin);
  }
  throw new Error(
    '找不到 schema-engine-* 二进制（运行镜像由 Dockerfile 从 builder 拷到 ./engines；本地从 node_modules/@prisma/engines）',
  );
}

/** 和 cli.js 里那个函数一致：读 lockfile + 每个迁移目录的 migration.sql */
function buildMigrationList(baseDir) {
  const lockfile = {
    path: 'migration_lock.toml',
    content: readFileSync(join(baseDir, 'migration_lock.toml'), 'utf-8'),
  };
  const migrationDirectories = [];
  for (const name of readdirSync(baseDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)) {
    let content;
    try {
      content = { tag: 'ok', value: readFileSync(join(baseDir, name, 'migration.sql'), 'utf-8') };
    } catch (err) {
      content = { tag: 'error', value: err.message };
    }
    migrationDirectories.push({
      path: name,
      migrationFile: { path: 'migration.sql', content },
    });
  }
  migrationDirectories.sort((a, b) => a.path.localeCompare(b.path));
  return { baseDir, lockfile, migrationDirectories, shadowDbInitScript: '' };
}

/** 起一个引擎、发一次 applyMigrations、收工。返回结构化结果，不 process.exit。 */
async function applyOnce({ binary, dbUrl, migrationsList }) {
  const child = spawn(
    binary,
    ['--datamodels', SCHEMA, '--datasource', JSON.stringify({ tag: 'Url', url: dbUrl })],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  const log = (msg) => console.log(`[migrate] ${msg}`);
  let buffer = '';
  const pending = new Map();

  child.stdout.on('data', (chunk) => {
    if (process.env.MIGRATE_DEBUG) console.error('[raw]', chunk.toString().slice(0, 500));
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        log(`引擎输出 ${line.slice(0, 300)}`);
        continue;
      }
      // 引擎反向请求（method + id）：print 是进度，必须回 result
      if (message.method) {
        if (message.method === 'print' && message.params?.content) log(message.params.content);
        if (message.id !== undefined) {
          child.stdin.write(
            JSON.stringify({ id: message.id, jsonrpc: '2.0', result: {} }) + '\n',
          );
        }
        continue;
      }
      const resolve = message.id && pending.get(message.id);
      if (resolve) {
        pending.delete(message.id);
        resolve(message);
      }
    }
  });
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString().trim();
    if (text) console.error('[migrate] 引擎 stderr:', text.slice(0, 2000));
  });
  child.on('exit', (code) => {
    if (pending.size > 0) {
      for (const resolve of pending.values()) resolve({ crashed: code });
      pending.clear();
    }
  });

  let nextId = 1;
  const call = (method, params) => {
    const id = nextId++;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((resolve) => pending.set(id, resolve));
  };

  const response = await call('applyMigrations', { migrationsList, filters: [[], []] });
  child.kill();

  if (response.crashed !== undefined) {
    return { ok: false, reason: 'crash', message: `引擎退出（code=${response.crashed}）` };
  }
  if (response.error) {
    const detail = response.error.data ?? {};
    return {
      ok: false,
      reason: 'rpc',
      message: detail.message ?? response.error.message ?? '(no message)',
      detail,
    };
  }
  return { ok: true, applied: response.result?.appliedMigrationNames ?? [] };
}

async function main() {
  if (!existsSync(SCHEMA)) throw new Error(`找不到 schema：${SCHEMA}`);
  const binary = findSchemaEngine();
  const dbUrl = 'file:' + resolveDbPath();
  const migrations = readMigrations();
  const migrationsList = buildMigrationList(MIGRATIONS_DIR);

  console.log(`[migrate] 引擎 ${binary.split('/').pop()}`);
  console.log(`[migrate] 数据库 ${dbUrl}`);
  console.log(`[migrate] 迁移目录 ${migrationsList.migrationDirectories.length} 个`);

  let result = await applyOnce({ binary, dbUrl, migrationsList });

  // ---- 老库（有表、没迁移记录）：自动基线化一次再重试 --------------------
  const looksLikeUnbaselined = /schema is not empty|P3005|migrate-baseline/i.test(
    result.message ?? '',
  );
  if (!result.ok && result.reason === 'rpc' && looksLikeUnbaselined) {
    if (process.env.AUTO_BASELINE === '0') {
      console.error('[migrate] AUTO_BASELINE=0，不自动基线化。');
    } else {
      const dbPath = resolveDbPath();
      const state = inspectDatabase(Database, dbPath, migrations);
      console.log(
        `[migrate] 这个库有 ${state.businessTables} 张表但没有迁移记录（老库，db push 建的）`,
      );

      if (state.status === 'failed') {
        console.error(
          `[migrate] ✗ 库里有 ${state.failed} 条未完成的迁移记录，必须先人工处理` +
            '（恢复备份，或删库重来），不会自动修。',
        );
        process.exit(1);
      }
      if (state.status === 'drifted') {
        console.error('[migrate] ✗ 库结构和 schema 对不上，拒绝基线化（会把差异掩盖掉）：');
        if (state.missingTables.length > 0) {
          console.error(`  缺表：${state.missingTables.join(', ')}`);
        }
        if (state.missingColumns.length > 0) {
          console.error(`  缺列：${state.missingColumns.join('; ')}`);
        }
        console.error(
          '  这个库多半是旧版本代码建的。要么先用旧版本跑一次、要么人工补齐结构，再看差异：\n' +
            '  npx prisma migrate diff --from-url <库路径> --to-schema prisma/schema.prisma --script',
        );
        process.exit(1);
      }

      const count = writeBaseline(Database, dbPath, migrations);
      console.log(`[migrate] 已写入 ${count} 条基线记录（把现有迁移标记为已应用），重试迁移…`);
      result = await applyOnce({ binary, dbUrl, migrationsList });
    }
  }

  if (!result.ok) {
    console.error(`[migrate] ✗ 失败：${result.message}`);
    if (result.detail?.meta) console.error(`[migrate] 附加：${JSON.stringify(result.detail.meta)}`);
    if (/found failed migrations|failed to apply/i.test(result.message ?? '')) {
      console.error(
        '\n[migrate] 下一步：库里有一条失败的迁移记录，之后的启动都会被它卡住。\n' +
          '  · 库是新建的/可以丢 → 删掉库文件重来（rm data/dev.db*）\n' +
          '  · 库里有数据 → 从备份恢复后启动（会自动基线化）\n' +
          '  详见 docs/database.md §6.1',
      );
    }
    process.exit(1);
  }

  if (result.applied.length === 0) {
    console.log('[migrate] 没有待应用的迁移（数据库已是最新）');
  } else {
    console.log(`[migrate] 已应用 ${result.applied.length} 个迁移：`);
    for (const name of result.applied) console.log(`  ✓ ${name}`);
  }
}

main().catch((err) => {
  console.error('[migrate] ✗ 异常：', err instanceof Error ? err.message : err);
  process.exit(1);
});
