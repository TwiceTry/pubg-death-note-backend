#!/usr/bin/env node
/**
 * 时间戳列类型审计。
 *
 * ## 为什么要这个脚本
 *
 * 这个坑踩过三次：
 *
 *   ① sniper_detector_stats.lastMatchAt
 *   ② sniper_detector_stats.clockAt
 *   ③ sniper_suspect_state.lastSeenAt
 *
 * 症状都是同一个：值写进去了（SQLite 的 INTEGER 是 64 位），但读出来报
 *
 *   ORM  → "does not fit in an INT column, try migrating to BIGINT"
 *   raw  → `Code: N/A / Message: N/A`     ← 完全看不出是类型问题
 *
 * 而第 ③ 次更隐蔽：那是个「冗余列」，正常查询路径根本不读它，
 * 直到某次整表 `SELECT` 才炸。
 *
 * ## 判断规则
 *
 *   ┌ 存「时间点」（毫秒时间戳，13 位，约 1.7e12）
 *   │   → 用 Prisma 的 `DateTime`（SQLite 里声明 DATETIME，存整数毫秒，
 *   │     Prisma 按 DateTime 读，不做 32 位检查）——**首选**
 *   │   → 或 `BigInt`（需要与算法层直接交换原始毫秒值时）
 *   ├ 存「耗时」（毫秒数，几毫秒~几秒）
 *   │   → `Int`，够用
 *   └ 存「计数 / 自增 ID / 百分比」
 *       → `Int`
 *
 * ## 检查两件事
 *
 *   ① 数据库里所有 INTEGER 列的实际最大值 —— 有没有已经超 32 位的
 *   ② schema 里名字像时间戳、类型却是 Int 的字段 —— 有没有漏网
 *
 * 用法：node tools/check-timestamps.mjs
 * 退出码：0 = 无问题，1 = 发现问题
 */

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3';

const INT_MAX = 2 ** 31 - 1;

// 名字像「时间点」的模式。注意排除「耗时」语义：
// responseTime / totalResponseTime / avgResponseTime 都是耗时毫秒，用 Int 正确。
const LOOKS_LIKE_TIMESTAMP = /(At|Time|Date|Timestamp)$/;
const IS_DURATION = /(ResponseTime|Duration|Elapsed|Cost|Latency)/i;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 定位数据库文件。
 *
 * Prisma 7 起 `new PrismaClient()` 必须带 driver adapter，且 Node 不会自动读 `.env`
 * （Bun 会）。这里与 `check-nickname-equivalence.mjs` 用同一套解析规则：
 * `DATABASE_URL` → 根 `.env` → 默认 `file:./dev.db`（相对 `prisma/`）。
 */
function resolveDbFile() {
  let raw = process.env.DATABASE_URL;
  if (!raw) {
    try {
      const m = readFileSync(path.join(ROOT, '.env'), 'utf8').match(
        /^\s*DATABASE_URL\s*=\s*(.+)$/m,
      );
      raw = m?.[1]?.trim().replace(/^["']|["']$/g, '');
    } catch {
      /* 没有 .env 就走默认值 */
    }
  }
  const p = (raw || 'file:./dev.db').replace(/^file:/, '');
  return path.isAbsolute(p) ? p : path.resolve(ROOT, 'prisma', p);
}

const dbFile = resolveDbFile();
if (!existsSync(dbFile)) {
  console.error(`数据库不存在：${dbFile}（先 npm run migrate:deploy）`);
  process.exit(2);
}

const prisma = new PrismaClient({
  adapter: new PrismaBetterSqlite3({ url: `file:${dbFile}` }),
});

function scanSchema() {
  const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');
  const lines = schema.split(/\r?\n/);
  const suspicious = [];
  let model = null;

  for (const line of lines) {
    const m = line.match(/^model\s+(\w+)\s*\{/);
    if (m) {
      model = m[1];
      continue;
    }
    if (/^\}/.test(line)) {
      model = null;
      continue;
    }
    if (!model) continue;

    // 字段名 类型 [修饰符]
    const f = line.match(/^\s+(\w+)\s+(Int|BigInt|DateTime|Float|String|Boolean)(\?)?/);
    if (!f) continue;
    const [, name, type] = f;

    if (type !== 'Int') continue;
    if (IS_DURATION.test(name)) continue;
    if (!LOOKS_LIKE_TIMESTAMP.test(name)) continue;

    suspicious.push({ model, name, type });
  }
  return suspicious;
}

async function scanDatabase() {
  const tables = await prisma.$queryRawUnsafe(
    `SELECT name FROM sqlite_master
      WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_prisma%'`,
  );

  const overflowing = [];
  const nonTimestampBigInt = [];

  for (const { name: table } of tables) {
    const cols = await prisma.$queryRawUnsafe(`PRAGMA table_info("${table}")`);
    for (const col of cols) {
      if (!/INT/i.test(col.type)) continue;
      let max;
      try {
        const r = await prisma.$queryRawUnsafe(
          `SELECT MAX(ABS("${col.name}")) m FROM "${table}" WHERE typeof("${col.name}")='integer'`,
        );
        max = r[0]?.m;
      } catch {
        continue; // 空表 / 列不存在等，跳过
      }
      if (max === null || max === undefined) continue;
      const n = Math.abs(Number(max));

      if (n > INT_MAX) {
        const isBigInt = /BIGINT/i.test(col.type);
        const entry = { table, column: col.name, declared: col.type, max: n };
        // BIGINT 列存大数是**对的**，只有 INTEGER 列超范围才是问题
        (isBigInt ? nonTimestampBigInt : overflowing).push(entry);
      }
    }
  }
  return { tables: tables.length, overflowing, bigintColumns: nonTimestampBigInt };
}

async function main() {
  console.log('\n时间戳列类型审计\n' + '─'.repeat(60));

  // ① schema 层：名字像时间戳但类型是 Int
  const suspicious = scanSchema();
  if (suspicious.length) {
    console.log('\n⚠ schema 里疑似「时间戳用了 Int」的字段：');
    for (const s of suspicious) {
      console.log(`    ${s.model}.${s.name}  → 建议改 DateTime 或 BigInt`);
    }
  } else {
    console.log('\n✓ schema：没有「名字像时间戳但类型是 Int」的字段');
  }

  // ② 数据层：实际值有没有超 32 位
  const { tables, overflowing, bigintColumns } = await scanDatabase();
  console.log(`\n扫描 ${tables} 张表的所有 INTEGER 列…`);

  if (overflowing.length) {
    console.log('\n✗ 以下 INTEGER 列已经存了超过 32 位的值：');
    for (const o of overflowing) {
      console.log(`    ${o.table}.${o.column}  (${o.declared})  max = ${o.max}`);
    }
    console.log('\n  → 改成 BigInt 并手写迁移重建表（SQLite 不支持 ALTER COLUMN TYPE）');
  } else {
    console.log('✓ 数据：没有 INTEGER 列存放超 32 位的值');
  }

  if (bigintColumns.length) {
    console.log('\n  以下 BIGINT 列存了大数（这是正确的）：');
    for (const b of bigintColumns) {
      console.log(`    ${b.table}.${b.column}  max = ${b.max}`);
    }
  }

  console.log('\n' + '─'.repeat(60));
  const failed = suspicious.length > 0 || overflowing.length > 0;
  console.log(failed ? '发现问题，见上。\n' : '全部通过。\n');
  return failed;
}

main()
  .then((failed) => {
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
