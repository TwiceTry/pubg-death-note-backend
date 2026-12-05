#!/usr/bin/env node
/**
 * `prisma migrate deploy` 的等价物，**不需要 prisma CLI**。
 *
 * 为什么不用 CLI：`prisma` 那棵树 279MB，`@prisma/client` 对它有 optional peer，
 * 会被算进生产依赖；而它又砍不动（`prisma/build/cli.js` import 时就 require
 * `@prisma/studio-core` / `@prisma/dev`）。但真正干活的是
 * `@prisma/engines` 里的 **schema-engine 二进制**（23MB），CLI 只是把迁移目录读成
 * 结构体、通过 stdio JSON-RPC 发给它。这里就只做这一步。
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
 *                                 "content": { "tag": "ok", "value": <SQL> } } },
 *            ...（按目录名排序）
 *          ],
 *          "shadowDbInitScript": ""
 *        },
 *        "filters": [[], []]   // SchemaFilter（externalTables / externalEnums）
 *      }}
 *
 * 语义与 CLI 一致（都是引擎在跑）：`_prisma_migrations` 记账、校验和、失败的迁移会
 * 阻止后续、已应用的跳过 —— 不是自己实现的一套。
 *
 * ⚠️ 升级 Prisma 大版本后要复查这个协议：拿一份库副本跑一次
 * `DATABASE_URL=file:/tmp/copy.db node tools/migrate-deploy.mjs`，输出应与
 * `npx prisma migrate deploy` 一致（2026-12-05 实测：空库应用 45 个迁移后在同一处报
 * P3018 / 对已有库报 P3005，两边逐字相同）。
 *
 * 环境变量：DATABASE_URL（file: 相对路径按 prisma/ 目录解析，与 prisma.config.ts 一致）
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA = join(ROOT, 'prisma', 'schema.prisma');
const MIGRATIONS_DIR = join(ROOT, 'prisma', 'migrations');

/** 相对路径按 prisma/ 目录算（Prisma 5 的语义，PrismaService / prisma.config.ts 都这么做） */
function resolveDatabaseUrl() {
  const raw = process.env.DATABASE_URL || 'file:./dev.db';
  if (!raw.startsWith('file:')) return raw;
  const rest = raw.slice('file:'.length);
  return 'file:' + (isAbsolute(rest) ? rest : resolve(ROOT, 'prisma', rest));
}

function findSchemaEngine() {
  // 运行镜像里它被单独拷到 <root>/engines/（23MB，`@prisma/engines` 整包只留这个二进制）；
  // 本地开发时直接从 node_modules 里找同一份。
  for (const dir of [join(ROOT, 'engines'), join(ROOT, 'node_modules', '@prisma', 'engines')]) {
    if (!existsSync(dir)) continue;
    const bin = readdirSync(dir).find((f) => f.startsWith('schema-engine-'));
    if (bin) return join(dir, bin);
  }
  throw new Error(
    '找不到 schema-engine-* 二进制（运行镜像由 Dockerfile 从 builder 拷到 ./engines；本地开发从 node_modules/@prisma/engines）',
  );
}

/** 和 cli.js 里那个函数一致：读 lockfile + 每个迁移目录的 migration.sql */
async function buildMigrationList(baseDir, shadowDbInitScript) {
  const lockfile = {
    path: 'migration_lock.toml',
    content: await readFile(join(baseDir, 'migration_lock.toml'), 'utf-8').catch(
      () => '',
    ),
  };

  const entries = await readdir(baseDir, { withFileTypes: true }).catch((err) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });

  const migrationDirectories = [];
  for (const entry of entries.filter((e) => e.isDirectory())) {
    const content = await readFile(join(baseDir, entry.name, 'migration.sql'), 'utf-8')
      .then((value) => ({ tag: 'ok', value }))
      .catch((err) => ({ tag: 'error', value: err.message }));
    migrationDirectories.push({
      path: entry.name,
      migrationFile: { path: 'migration.sql', content },
    });
  }
  // 引擎按这个顺序应用，必须按目录名排序（= 时间戳顺序）
  migrationDirectories.sort((a, b) => a.path.localeCompare(b.path));

  return { baseDir, lockfile, migrationDirectories, shadowDbInitScript };
}

async function main() {
  if (!existsSync(SCHEMA)) throw new Error(`找不到 schema：${SCHEMA}`);
  const binary = findSchemaEngine();
  const url = resolveDatabaseUrl();

  console.log(`[migrate] 引擎 ${binary.split('/').pop()}`);
  console.log(`[migrate] 数据库 ${url}`);

  const child = spawn(
    binary,
    ['--datamodels', SCHEMA, '--datasource', JSON.stringify({ tag: 'Url', url })],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );

  const finish = (code) => {
    child.kill();
    process.exit(code);
  };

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
        console.log('[migrate] 引擎输出', line.slice(0, 300));
        continue;
      }
      // 引擎会反向发请求（method + id）：`print` 是它的进度输出，
      // **必须回一个 result**，否则它会一直等（实测：第一条迁移就卡死不动）。
      // 回包形状与 cli.js 里一致：{"id":<id>,"jsonrpc":"2.0","result":{}}
      if (message.method) {
        if (message.method === 'print' && message.params?.content) {
          console.log(`[migrate] ${message.params.content}`);
        }
        if (message.id !== undefined) {
          child.stdin.write(
            JSON.stringify({ id: message.id, jsonrpc: '2.0', result: {} }) + '\n',
          );
        }
        continue;
      }

      const resolvePending = message.id && pending.get(message.id);
      if (resolvePending) {
        pending.delete(message.id);
        resolvePending(message);
      }
    }
  });
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString().trim();
    if (text) console.error('[migrate] 引擎 stderr:', text.slice(0, 2000));
  });
  child.on('exit', (code) => {
    if (pending.size > 0) {
      console.error(`[migrate] 引擎提前退出（code=${code}）`);
      process.exit(1);
    }
  });

  let nextId = 1;
  const call = (method, params) => {
    const id = nextId++;
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((res) => pending.set(id, res));
  };

  const migrationsList = await buildMigrationList(MIGRATIONS_DIR, '');
  console.log(`[migrate] 迁移目录 ${migrationsList.migrationDirectories.length} 个`);

  const response = await call('applyMigrations', {
    migrationsList,
    filters: [[], []],
  });

  if (response.error) {
    // 引擎把「已应用的校验和不一致」「有迁移执行失败」都走这里报，真正的原因在 data 里
    const detail = response.error.data;
    console.error(`[migrate] 失败：${response.error.message ?? '(no message)'}`);
    if (detail?.message) console.error(`[migrate] 原因：${detail.message}`);
    if (detail?.meta) console.error(`[migrate] 附加：${JSON.stringify(detail.meta)}`);
    if (!detail?.message) console.error(`[migrate] 原始：${JSON.stringify(detail)}`);

    // 三种最常见的死法，直接把下一步贴出来，省得对着一行引擎错误发懵
    const msg = String(detail?.message ?? '');
    if (/found failed migrations|failed to apply/i.test(msg)) {
      console.error(
        '\n[migrate] 下一步：这个库里有一条失败的迁移记录，之后的启动都会被它卡住。\n' +
          '  · 库是新建的/可以丢 → 删掉库文件重来（rm data/dev.db*）\n' +
          '  · 库里有数据 → 从备份恢复后跑 tools/baseline-migrations.mjs --apply\n' +
          '    详见 docs/database.md §6.1',
      );
    } else if (/schema is not empty|P3005/i.test(msg)) {
      console.error(
        '\n[migrate] 下一步：这个库有表但没有 `_prisma_migrations` 记录（`db push` 建的）。\n' +
          '  跑一次基线化即可：node tools/baseline-migrations.mjs --apply',
      );
    }
    finish(1);
    return;
  }

  const applied = response.result?.appliedMigrationNames ?? [];
  if (applied.length === 0) {
    console.log('[migrate] 没有待应用的迁移（数据库已是最新）');
  } else {
    console.log(`[migrate] 已应用 ${applied.length} 个迁移：`);
    for (const name of applied) console.log(`  ✓ ${name}`);
  }
  finish(0);
}

main().catch((err) => {
  console.error('[migrate] 异常：', err instanceof Error ? err.message : err);
  process.exit(1);
});
